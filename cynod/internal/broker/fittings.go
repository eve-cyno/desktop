package broker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"unicode"
	"unicode/utf8"

	"eve-cyno.dev/go/data/esi"
	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

// FittingsWriteScope is the scope of SaveFitting and DeleteFitting: the broker's own, never one a caller names.
const FittingsWriteScope = "esi-fittings.write_fittings.v1"

// The limits of POST /characters/{character_id}/fittings, from the ESI document
// (https://esi.evetech.net/meta/openapi.json, checked 2026-11-13, compatibility date 2020-01-01): name 1 to 50
// characters, description at most 500, items 1 to 512. ESI's maxLength counts characters, so these count runes.
const (
	FittingNameMax        = 50
	FittingDescriptionMax = 500
	FittingItemsMax       = 512
	refusedMessageMax     = 200 // runes of ESI's error text a refusal carries
	// maxFittingInt bounds every id and quantity of a fitting write: ESI's ids are 32-bit (the document types them int64).
	maxFittingInt = math.MaxInt32
)

// fittingFlags is the flag enum of an item of POST /characters/{character_id}/fittings in the ESI document (see the
// limits above). The document also lists "Invalid", which ESI discards on save; it is left out on purpose, so a line
// the host's confirmation shows is never dropped by ESI without a word. fit.toEsi never writes it.
var fittingFlags = func() map[string]bool {
	m := map[string]bool{"Cargo": true, "DroneBay": true, "FighterBay": true}
	for prefix, n := range map[string]int{"HiSlot": 8, "MedSlot": 8, "LoSlot": 8, "RigSlot": 3, "SubSystemSlot": 4, "ServiceSlot": 8} {
		for i := 0; i < n; i++ {
			m[prefix+strconv.Itoa(i)] = true
		}
	}
	return m
}()

// FittingItem is one item of a fitting, in ESI's shape.
type FittingItem struct {
	TypeID   int64  `json:"type_id"`
	Flag     string `json:"flag"`
	Quantity int64  `json:"quantity"`
}

// SaveFittingParams is one fitting to save. The route is built from CharacterID alone; there is no path, method or
// URL field, so the call is no general POST.
type SaveFittingParams struct {
	PluginID      string        `json:"pluginId"`
	PluginVersion string        `json:"pluginVersion"`
	CompatDate    string        `json:"compatDate"`
	CharacterID   int64         `json:"characterId"`
	Name          string        `json:"name"`
	Description   string        `json:"description"`
	ShipTypeID    int64         `json:"shipTypeId"`
	Items         []FittingItem `json:"items"`
}

// DeleteFittingParams is one fitting to delete. The route is built from the two integers alone.
type DeleteFittingParams struct {
	PluginID      string `json:"pluginId"`
	PluginVersion string `json:"pluginVersion"`
	CompatDate    string `json:"compatDate"`
	CharacterID   int64  `json:"characterId"`
	FittingID     int64  `json:"fittingId"`
}

// fittingBody is the request body ESI expects, in its field order.
type fittingBody struct {
	Name        string        `json:"name"`
	Description string        `json:"description"`
	ShipTypeID  int64         `json:"ship_type_id"`
	Items       []FittingItem `json:"items"`
}

// SaveFitting saves one fitting to the character's fittings in the game and returns ESI's fitting id. Like
// SetWaypoint it is a constant route, never in the route table, and nothing is cached.
//
// One send, no retry: the request goes through the broker's write client, which never retries, and the broker never
// sends it again. Every outcome after the send keeps its code, whatever the deadline did meanwhile; an outcome that is
// not a clear answer (a 5xx or another unexpected status, a transport error, the deadline or a cancel while the request
// was out, an unreadable answer, a 2xx without a fitting id) is sent_no_answer: the fitting may have been saved.
// Failures before the send are timeout (the deadline), bad_params, scope_missing, rate_limited, the vault's codes or
// internal (also a request the esi client refused before it reached the transport: sendMarker). Messages carry no
// character id and nothing of the fitting.
func (b *Broker) SaveFitting(ctx context.Context, p SaveFittingParams, granted []string) (int64, error) {
	ctx, cancel := context.WithTimeout(ctx, b.deadline)
	defer cancel()
	id, err := b.saveFitting(ctx, p, granted)
	return id, writeError(ctx, err)
}

// DeleteFitting deletes one of the character's fittings in the game. The same rules as SaveFitting apply; a 404 is
// not_found.
func (b *Broker) DeleteFitting(ctx context.Context, p DeleteFittingParams, granted []string) error {
	ctx, cancel := context.WithTimeout(ctx, b.deadline)
	defer cancel()
	return writeError(ctx, b.deleteFitting(ctx, p, granted))
}

// writeError is err as the caller gets it: an outcome after the send stands; a failure before it is a timeout once
// the deadline has passed (deadlineError).
func writeError(ctx context.Context, err error) error {
	if err == nil {
		return nil
	}
	var s sentError
	if errors.As(err, &s) {
		return err
	}
	return deadlineError(ctx, err)
}

// validID reports an id or a quantity ESI can hold: 1 to maxFittingInt.
func validID(n int64) bool { return n > 0 && n <= maxFittingInt }

// checkFitting validates a fitting against ESI's limits. A message names the field, never its value.
func checkFitting(p SaveFittingParams) error {
	if strings.TrimSpace(p.Name) == "" || strings.IndexFunc(p.Name, unicode.IsControl) >= 0 {
		return apperr.New(apperr.BadParams, "the name must not be blank or hold control characters")
	}
	if utf8.RuneCountInString(p.Name) > FittingNameMax {
		return apperr.New(apperr.BadParams, "the name must be at most %d characters", FittingNameMax)
	}
	if utf8.RuneCountInString(p.Description) > FittingDescriptionMax {
		return apperr.New(apperr.BadParams, "the description must be at most %d characters", FittingDescriptionMax)
	}
	if !validID(p.ShipTypeID) {
		return apperr.New(apperr.BadParams, "invalid ship type")
	}
	if len(p.Items) < 1 || len(p.Items) > FittingItemsMax {
		return apperr.New(apperr.BadParams, "a fitting holds 1 to %d items", FittingItemsMax)
	}
	for i, it := range p.Items {
		if !validID(it.TypeID) || !validID(it.Quantity) {
			return apperr.New(apperr.BadParams, "item %d: invalid type or quantity", i)
		}
		if !fittingFlags[it.Flag] {
			return apperr.New(apperr.BadParams, "item %d: not an ESI fitting flag", i)
		}
	}
	return nil
}

func (b *Broker) saveFitting(ctx context.Context, p SaveFittingParams, granted []string) (int64, error) {
	compatDate, err := caller(p.PluginID, p.PluginVersion, p.CompatDate)
	if err != nil {
		return 0, err
	}
	if !validID(p.CharacterID) {
		return 0, apperr.New(apperr.BadParams, "invalid character")
	}
	if err := checkFitting(p); err != nil {
		return 0, err
	}
	body, err := json.Marshal(fittingBody{Name: p.Name, Description: p.Description, ShipTypeID: p.ShipTypeID, Items: p.Items})
	if err != nil {
		return 0, err
	}
	path := "/characters/" + strconv.FormatInt(p.CharacterID, 10) + "/fittings"
	resp, err := b.writeFitting(ctx, p.PluginID, p.PluginVersion, compatDate, p.CharacterID, granted, http.MethodPost, path, body)
	if err != nil {
		return 0, err
	}
	if resp.Status >= 200 && resp.Status < 300 {
		var out struct {
			FittingID int64 `json:"fitting_id"`
		}
		if json.Unmarshal(resp.Body, &out) != nil || !validID(out.FittingID) {
			return 0, sent(apperr.SentNoAnswer, nil, "ESI answered %d without a fitting id; the fitting may have been saved", resp.Status)
		}
		return out.FittingID, nil
	}
	return 0, statusError(resp, false)
}

func (b *Broker) deleteFitting(ctx context.Context, p DeleteFittingParams, granted []string) error {
	compatDate, err := caller(p.PluginID, p.PluginVersion, p.CompatDate)
	if err != nil {
		return err
	}
	if !validID(p.CharacterID) || !validID(p.FittingID) {
		return apperr.New(apperr.BadParams, "invalid character or fitting")
	}
	path := "/characters/" + strconv.FormatInt(p.CharacterID, 10) + "/fittings/" + strconv.FormatInt(p.FittingID, 10)
	resp, err := b.writeFitting(ctx, p.PluginID, p.PluginVersion, compatDate, p.CharacterID, granted, http.MethodDelete, path, nil)
	if err != nil {
		return err
	}
	if resp.Status >= 200 && resp.Status < 300 {
		return nil
	}
	return statusError(resp, true)
}

// writeFitting runs the checks every fitting write shares after its params (manifest scope, the plugin's slot, pause
// and rate share, the token and its scope), then sends the request once through the write client. The caller has
// checked the plugin and its params and built method, path and body from them. The request may have left once it
// reached the write client's transport (sendMarker); from then on the character's cached reads are dropped
// (dropAfterWrite), whatever the answer, and a failure is sent_no_answer. A failure before that sent nothing.
func (b *Broker) writeFitting(ctx context.Context, pluginID, version, compatDate string, characterID int64, granted []string,
	method, path string, body []byte) (*esi.Response, error) {
	if !slices.Contains(granted, FittingsWriteScope) {
		return nil, apperr.New(apperr.ScopeMissing, "the plugin's manifest does not list %s", FittingsWriteScope)
	}
	release, err := b.budget.Acquire(ctx, pluginID)
	if err != nil {
		return nil, err
	}
	defer release()
	if _, paused := b.budget.Paused(pluginID); paused {
		return nil, apperr.New(apperr.RateLimited, "%s", PausedMessage)
	}
	bucket := characterScope(characterID)
	if err := b.budget.Take(pluginID, bucket); err != nil {
		return nil, err
	}
	tok, scopes, err := b.tokens.AccessToken(ctx, characterID)
	if err != nil {
		// A dead sign-in (the SSO refused the refresh token, or the token it gave failed its checks) keeps its code,
		// invalid_grant or invalid_token, as esi.get's does: the host answers needs_reauth for it (the user signs the
		// character in again), not "try again later".
		if c := apperr.CodeOf(err); c == apperr.InvalidGrant || c == apperr.InvalidToken {
			return nil, quiet(err, c, "the character must sign in again; re-authorise it")
		}
		return nil, quiet(err, "", "the character's token is not available")
	}
	if !slices.Contains(scopes, FittingsWriteScope) {
		return nil, apperr.New(apperr.ScopeMissing, "the character has not granted %s; re-authorise it", FittingsWriteScope)
	}
	reached := new(atomic.Bool)
	resp, err := b.writes.Do(context.WithValue(ctx, sentKey{}, reached), esi.Request{
		Method: method, Path: path, Body: body, AccessToken: tok, Scope: bucket,
		UserAgentSuffix: userAgentSuffix(pluginID, version), CachePartition: "plugin:" + pluginID, CompatibilityDate: compatDate,
	})
	if err != nil {
		if !reached.Load() {
			// Nothing reached the transport, so nothing was sent: the client's admission said no (ESI's
			// limits, or the deadline or a cancel while waiting for them), or its checks or the building of the request
			// failed (a compatibility date in the future for this computer's clock, for one).
			if errors.Is(err, esi.ErrBackedOff) && ctx.Err() == nil {
				return nil, quiet(err, apperr.RateLimited, "ESI asked to slow down; nothing was sent")
			}
			return nil, quiet(err, "", "the fitting call was not sent")
		}
		b.dropAfterWrite(characterID)
		return nil, sent(apperr.SentNoAnswer, err, "the request was sent and no answer came; the change may have been made")
	}
	b.budget.Record(pluginID, resp.Status)
	b.dropAfterWrite(characterID)
	return resp, nil
}

// sentKey is the context key of a fitting write's send mark: the *atomic.Bool that sendMarker sets.
type sentKey struct{}

// sendMarker is the transport of the write client (writeHTTPClient): it sets the send mark of a request (sentKey in
// its context) before it hands the request to the transport underneath. Up to that call the esi client and
// http.Client only check and build the request (esi's prepare, http.NewRequestWithContext, the client's own checks),
// so nothing can have left. From it on the transport may write the request, also when it then fails (a refused
// connection, the deadline): the outcome is open. The mark is that boundary.
type sendMarker struct{ next http.RoundTripper }

func (m sendMarker) RoundTrip(r *http.Request) (*http.Response, error) {
	if mark, ok := r.Context().Value(sentKey{}).(*atomic.Bool); ok {
		mark.Store(true)
	}
	return m.next.RoundTrip(r)
}

// dropAfterWrite drops the character's cached reads in every partition after a fitting write that was sent, whatever
// its outcome, so the next read (the library, the count of saved fittings) asks ESI. The esi client forgets by
// partition and scope only, so this is every cached answer of the character, not only GET
// /characters/{id}/fittings. ForgetCharacter also forgets the character's scope on the disk tier (which stores no
// character answers) and bumps its generation there, so an answer in flight is not written to disk.
//
// A read of the character that is in flight meanwhile can finish after this forget and store an answer from before
// the write in the memory cache. The write count stops that: get compares it before and after its request and forgets
// again when it moved (fittingWrites). Left open: a shared read whose callers have all left (each reached its deadline)
// can still store its answer if it lands at that moment, and ESI's own cache (300 s on this route) can answer a fresh
// read with the list from before the write.
func (b *Broker) dropAfterWrite(characterID int64) {
	b.writeMu.Lock()
	if b.writeCount == nil {
		b.writeCount = map[int64]uint64{}
	}
	b.writeCount[characterID]++
	b.writeMu.Unlock()
	b.ForgetCharacter(characterID)
}

// fittingWrites is how many fitting writes of the character have been sent since cynod started.
func (b *Broker) fittingWrites(characterID int64) uint64 {
	b.writeMu.Lock()
	defer b.writeMu.Unlock()
	return b.writeCount[characterID]
}

// statusError maps a non-2xx answer to a fitting write; every result is an outcome after the send (sentError). 400 and
// 422 are refused with ESI's text, a 404 to a delete is not_found, 401 and 403 scope_missing, 420 and 429
// rate_limited (in these ESI did not run the request), and anything else sent_no_answer (a 3xx too: the write client
// follows no redirect, writeHTTPClient).
func statusError(resp *esi.Response, isDelete bool) error {
	switch {
	case resp.Status == http.StatusBadRequest || resp.Status == http.StatusUnprocessableEntity:
		return sent(apperr.Refused, nil, "%s", refusedMessage(resp))
	case resp.Status == http.StatusNotFound && isDelete:
		return sent(apperr.NotFound, nil, "the fitting is not among the character's fittings")
	case resp.Status == http.StatusUnauthorized || resp.Status == http.StatusForbidden:
		return sent(apperr.ScopeMissing, nil, "ESI refused the fitting call; re-authorise the character")
	case resp.Status == 420 || resp.Status == http.StatusTooManyRequests:
		return sent(apperr.RateLimited, nil, "ESI asked to slow down")
	}
	// The body stays here: its meaning is unknown.
	return sent(apperr.SentNoAnswer, nil, "ESI answered %d; the change may have been made", resp.Status)
}

// refusedMessage is ESI's error text with control characters stripped, cut to refusedMessageMax runes, or the status
// when ESI sent none.
func refusedMessage(resp *esi.Response) string {
	var e struct {
		Error string `json:"error"`
	}
	_ = json.Unmarshal(resp.Body, &e) // not JSON: no text
	text := strings.TrimSpace(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, e.Error))
	if text == "" {
		return "ESI answered " + strconv.Itoa(resp.Status)
	}
	if utf8.RuneCountInString(text) > refusedMessageMax {
		text = strings.TrimSpace(string([]rune(text)[:refusedMessageMax]))
	}
	return text
}

// sentError is the outcome of a fitting write that was sent: a code and a message over the error underneath, if any.
// writeError leaves it as it is, so a deadline that passed meanwhile does not turn it into timeout. The message leaves
// the cause out: the client's errors name the path, which holds the character id.
type sentError struct {
	code  *apperr.Error
	cause error
}

func (e sentError) Error() string { return e.code.Error() }
func (e sentError) Unwrap() []error {
	if e.cause == nil {
		return []error{e.code}
	}
	return []error{e.code, e.cause}
}

func sent(code string, cause error, format string, a ...any) error {
	return sentError{&apperr.Error{Code: code, Msg: fmt.Sprintf(format, a...)}, cause}
}

// quietError is a code and a fixed message over the error underneath (errors.Is and errors.As still reach it), for a
// failure before the send. The message leaves the cause out: the vault's and the client's errors name the character or
// the path, which holds its id.
type quietError struct {
	code  *apperr.Error
	cause error
}

func (e quietError) Error() string   { return e.code.Error() }
func (e quietError) Unwrap() []error { return []error{e.code, e.cause} }

// quiet wraps err in a quietError with code and msg; code "" keeps err's own code (Internal when it has none).
func quiet(err error, code, msg string) error {
	if code == "" {
		code = apperr.CodeOf(err)
	}
	return quietError{&apperr.Error{Code: code, Msg: msg}, err}
}
