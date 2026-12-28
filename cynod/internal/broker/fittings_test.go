package broker

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io"
	"log"
	"log/slog"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/stretchr/testify/require"

	"eve-cyno.dev/go/data/esi"
	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

// The fake ESI of these tests is an httptest server; nothing here reaches the network. The character id is ESI's own
// example id, and the fittings are made up.

const (
	fitChar  = 90000001
	fitOther = 90000002
	fitName  = "Test fit alpha"
	fitDesc  = "made-up description"
)

var fitGranted = []string{FittingsWriteScope}

// fitItems is a small valid fitting.
func fitItems() []FittingItem {
	return []FittingItem{{TypeID: 2048, Flag: "HiSlot0", Quantity: 1}, {TypeID: 2205, Flag: "DroneBay", Quantity: 5}}
}

func saveParams(p SaveFittingParams) SaveFittingParams {
	if p.PluginID == "" {
		p.PluginID = "dev.example.a"
	}
	if p.PluginVersion == "" {
		p.PluginVersion = "1.2.3"
	}
	if p.CharacterID == 0 {
		p.CharacterID = fitChar
	}
	if p.Name == "" {
		p.Name = fitName
	}
	if p.ShipTypeID == 0 {
		p.ShipTypeID = 587
	}
	if p.Items == nil {
		p.Items = fitItems()
	}
	return p
}

func deleteParams(p DeleteFittingParams) DeleteFittingParams {
	if p.PluginID == "" {
		p.PluginID = "dev.example.a"
	}
	if p.PluginVersion == "" {
		p.PluginVersion = "1.2.3"
	}
	if p.CharacterID == 0 {
		p.CharacterID = fitChar
	}
	if p.FittingID == 0 {
		p.FittingID = 4242
	}
	return p
}

// fitRequest is what the fake ESI kept of one request.
type fitRequest struct {
	method, path, auth, ifNoneMatch, contentType, ua string
	body                                             []byte
}

// fakeESI answers every request with status and body (body "" means none) and records it. reads counts the GETs.
type fakeESI struct {
	mu     sync.Mutex
	seen   []fitRequest
	status atomic.Int32
	body   atomic.Value // string
	reads  atomic.Int32
}

func newFakeESI(t *testing.T, status int, body string) (*fakeESI, *httptest.Server) {
	t.Helper()
	f := &fakeESI{}
	f.status.Store(int32(status))
	f.body.Store(body)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		if r.Method == http.MethodGet { // a fittings read, cacheable for 300 s
			f.reads.Add(1)
			w.Header().Set("Expires", time.Now().Add(time.Hour).UTC().Format(http.TimeFormat))
			w.Header().Set("ETag", `"v1"`)
			_, _ = w.Write([]byte(`[]`))
			return
		}
		f.mu.Lock()
		f.seen = append(f.seen, fitRequest{method: r.Method, path: r.URL.Path, auth: r.Header.Get("Authorization"),
			ifNoneMatch: r.Header.Get("If-None-Match"), contentType: r.Header.Get("Content-Type"), ua: r.Header.Get("User-Agent"), body: raw})
		f.mu.Unlock()
		if b := f.body.Load().(string); b != "" {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(int(f.status.Load()))
			_, _ = w.Write([]byte(b))
			return
		}
		w.WriteHeader(int(f.status.Load()))
	}))
	t.Cleanup(srv.Close)
	return f, srv
}

func (f *fakeESI) writes() []fitRequest {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.seen)
}

func TestSaveFitting_Request(t *testing.T) {
	f, srv := newFakeESI(t, http.StatusCreated, `{"fitting_id":4242}`)
	b, err := New(fakeTokens{scopes: []string{FittingsWriteScope}}, srv.URL)
	require.NoError(t, err)

	id, err := b.SaveFitting(context.Background(), saveParams(SaveFittingParams{Description: fitDesc}), fitGranted)
	require.NoError(t, err)
	require.EqualValues(t, 4242, id)
	_, err = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{Description: fitDesc}), fitGranted)
	require.NoError(t, err)

	seen := f.writes()
	require.Len(t, seen, 2, "a write is never cached or shared: each call is one request")
	r := seen[0]
	require.Equal(t, http.MethodPost, r.method)
	require.Equal(t, "/characters/90000001/fittings", r.path, "no trailing slash")
	require.Equal(t, "Bearer access-token", r.auth, "the token comes from the vault")
	require.Empty(t, r.ifNoneMatch)
	require.Equal(t, "application/json", r.contentType)
	require.Contains(t, r.ua, "plugin/dev.example.a@1.2.3")
	require.Equal(t, `{"name":"Test fit alpha","description":"made-up description","ship_type_id":587,`+
		`"items":[{"type_id":2048,"flag":"HiSlot0","quantity":1},{"type_id":2205,"flag":"DroneBay","quantity":5}]}`, string(r.body))
}

// An empty description is sent as "" (ESI requires the field), and the body carries exactly ESI's four fields.
func TestSaveFitting_BodyFields(t *testing.T) {
	f, srv := newFakeESI(t, http.StatusCreated, `{"fitting_id":1}`)
	b, err := New(fakeTokens{scopes: fitGranted}, srv.URL)
	require.NoError(t, err)
	_, err = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), fitGranted)
	require.NoError(t, err)
	var m map[string]json.RawMessage
	require.NoError(t, json.Unmarshal(f.writes()[0].body, &m))
	keys := []string{}
	for k := range m {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	require.Equal(t, []string{"description", "items", "name", "ship_type_id"}, keys)
	require.JSONEq(t, `""`, string(m["description"]))
}

func TestSaveFitting_NotGranted(t *testing.T) {
	f, srv := newFakeESI(t, http.StatusCreated, `{"fitting_id":1}`)
	b, err := New(noTokens{t}, srv.URL)
	require.NoError(t, err)
	for _, granted := range [][]string{nil, {}, {"esi-fittings.read_fittings.v1"}, {WaypointScope}} {
		_, err = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), granted)
		require.Equal(t, apperr.ScopeMissing, apperr.CodeOf(err), "%v", granted)
		err = b.DeleteFitting(context.Background(), deleteParams(DeleteFittingParams{}), granted)
		require.Equal(t, apperr.ScopeMissing, apperr.CodeOf(err), "%v", granted)
	}
	require.Empty(t, f.writes(), "not in the manifest: no token is asked for and no request is made")
}

func TestSaveFitting_TokenLacksScope(t *testing.T) {
	f, srv := newFakeESI(t, http.StatusCreated, `{"fitting_id":1}`)
	b, err := New(fakeTokens{scopes: []string{"esi-fittings.read_fittings.v1", WaypointScope}}, srv.URL)
	require.NoError(t, err)
	_, err = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), fitGranted)
	require.Equal(t, apperr.ScopeMissing, apperr.CodeOf(err))
	require.Contains(t, err.Error(), "re-authorise")
	require.NotContains(t, err.Error(), strconv.Itoa(fitChar))
	err = b.DeleteFitting(context.Background(), deleteParams(DeleteFittingParams{}), fitGranted)
	require.Equal(t, apperr.ScopeMissing, apperr.CodeOf(err))
	require.Empty(t, f.writes(), "the token lacks the scope: no request")
}

// A vault error keeps its code, but not its message: the vault's messages name the character.
func TestFittings_VaultErrorIsQuiet(t *testing.T) {
	f, srv := newFakeESI(t, http.StatusCreated, `{"fitting_id":1}`)
	b, err := New(errTokens{apperr.New(apperr.UnknownCharacter, "character %d is not in the vault", fitChar)}, srv.URL)
	require.NoError(t, err)
	_, err = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), fitGranted)
	require.Equal(t, apperr.UnknownCharacter, apperr.CodeOf(err))
	require.NotContains(t, err.Error(), strconv.Itoa(fitChar))
	err = b.DeleteFitting(context.Background(), deleteParams(DeleteFittingParams{}), fitGranted)
	require.Equal(t, apperr.UnknownCharacter, apperr.CodeOf(err))
	require.Empty(t, f.writes())
}

// A dead sign-in keeps its code (invalid_grant, invalid_token) and says the character must sign in again, so the host
// answers needs_reauth, not "try again later". The vault's message, which names the character, stays out.
func TestFittings_DeadSignInIsReauth(t *testing.T) {
	for _, code := range []string{apperr.InvalidGrant, apperr.InvalidToken} {
		f, srv := newFakeESI(t, http.StatusCreated, `{"fitting_id":1}`)
		b, err := New(errTokens{apperr.New(code, "character %d: token endpoint 400: secret-detail", fitChar)}, srv.URL)
		require.NoError(t, err)
		_, err = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), fitGranted)
		require.Equal(t, code, apperr.CodeOf(err))
		require.Contains(t, err.Error(), "must sign in again")
		require.NotContains(t, err.Error(), strconv.Itoa(fitChar))
		require.NotContains(t, err.Error(), "secret-detail")
		err = b.DeleteFitting(context.Background(), deleteParams(DeleteFittingParams{}), fitGranted)
		require.Equal(t, code, apperr.CodeOf(err))
		require.Contains(t, err.Error(), "must sign in again")
		require.Empty(t, f.writes())
	}
}

type errTokens struct{ err error }

func (e errTokens) AccessToken(context.Context, int64) (string, []string, error) {
	return "", nil, e.err
}

func TestSaveFitting_Validation(t *testing.T) {
	f, srv := newFakeESI(t, http.StatusCreated, `{"fitting_id":1}`)
	b, err := New(noTokens{t}, srv.URL)
	require.NoError(t, err)
	items := func(n int) []FittingItem {
		out := make([]FittingItem, n)
		for i := range out {
			out[i] = FittingItem{TypeID: 2048, Flag: "Cargo", Quantity: 1}
		}
		return out
	}
	withItem := func(it FittingItem) []FittingItem { return append(fitItems(), it) }
	cases := map[string]SaveFittingParams{
		"name of 0 runes":      saveParams(SaveFittingParams{Name: "", Items: fitItems()}),
		"name of 51 runes":     saveParams(SaveFittingParams{Name: strings.Repeat("a", 51)}),
		"name of 51 emoji":     saveParams(SaveFittingParams{Name: strings.Repeat("🚀", 51)}),
		"description of 501":   saveParams(SaveFittingParams{Description: strings.Repeat("ż", 501)}),
		"ship not positive":    saveParams(SaveFittingParams{ShipTypeID: -1}),
		"flag outside ESI":     saveParams(SaveFittingParams{Items: withItem(FittingItem{TypeID: 1, Flag: "Wardrobe", Quantity: 1})}),
		"flag Invalid":         saveParams(SaveFittingParams{Items: withItem(FittingItem{TypeID: 1, Flag: "Invalid", Quantity: 1})}),
		"flag HiSlot8":         saveParams(SaveFittingParams{Items: withItem(FittingItem{TypeID: 1, Flag: "HiSlot8", Quantity: 1})}),
		"flag RigSlot3":        saveParams(SaveFittingParams{Items: withItem(FittingItem{TypeID: 1, Flag: "RigSlot3", Quantity: 1})}),
		"flag SubSystemSlot4":  saveParams(SaveFittingParams{Items: withItem(FittingItem{TypeID: 1, Flag: "SubSystemSlot4", Quantity: 1})}),
		"flag lower case":      saveParams(SaveFittingParams{Items: withItem(FittingItem{TypeID: 1, Flag: "hislot0", Quantity: 1})}),
		"flag empty":           saveParams(SaveFittingParams{Items: withItem(FittingItem{TypeID: 1, Flag: "", Quantity: 1})}),
		"quantity 0":           saveParams(SaveFittingParams{Items: withItem(FittingItem{TypeID: 1, Flag: "Cargo", Quantity: 0})}),
		"quantity negative":    saveParams(SaveFittingParams{Items: withItem(FittingItem{TypeID: 1, Flag: "Cargo", Quantity: -3})}),
		"type 0":               saveParams(SaveFittingParams{Items: withItem(FittingItem{TypeID: 0, Flag: "Cargo", Quantity: 1})}),
		"513 items":            saveParams(SaveFittingParams{Items: items(513)}),
		"no items":             saveParams(SaveFittingParams{Items: []FittingItem{}}),
		"character negative":   saveParams(SaveFittingParams{CharacterID: -1}),
		"bad plugin id":        saveParams(SaveFittingParams{PluginID: "BAD ID"}),
		"bad plugin version":   saveParams(SaveFittingParams{PluginVersion: "no pe"}),
		"bad compat date":      saveParams(SaveFittingParams{CompatDate: "x"}),
		"secret in a bad flag": saveParams(SaveFittingParams{Items: withItem(FittingItem{TypeID: 1, Flag: "secret-flag", Quantity: 1})}),
	}
	// saveParams fills a zero name, so the empty name is set after it.
	empty := cases["name of 0 runes"]
	empty.Name = ""
	cases["name of 0 runes"] = empty
	set := func(name string, change func(*SaveFittingParams)) { // after saveParams, which fills zero fields
		p := saveParams(SaveFittingParams{})
		change(&p)
		cases[name] = p
	}
	const over = math.MaxInt32 + 1
	set("ship 0", func(p *SaveFittingParams) { p.ShipTypeID = 0 })
	set("ship over int32", func(p *SaveFittingParams) { p.ShipTypeID = over })
	set("character 0", func(p *SaveFittingParams) { p.CharacterID = 0 })
	set("character over int32", func(p *SaveFittingParams) { p.CharacterID = over })
	set("type -1", func(p *SaveFittingParams) { p.Items = withItem(FittingItem{TypeID: -1, Flag: "Cargo", Quantity: 1}) })
	set("type over int32", func(p *SaveFittingParams) { p.Items = withItem(FittingItem{TypeID: over, Flag: "Cargo", Quantity: 1}) })
	set("quantity over int32", func(p *SaveFittingParams) { p.Items = withItem(FittingItem{TypeID: 1, Flag: "Cargo", Quantity: over}) })
	set("blank name", func(p *SaveFittingParams) { p.Name = "   " })
	set("name of a tab", func(p *SaveFittingParams) { p.Name = "\t" })
	set("name with a tab", func(p *SaveFittingParams) { p.Name = "a\tb" })
	set("name with a new line", func(p *SaveFittingParams) { p.Name = "a\nb" })
	set("name with NUL", func(p *SaveFittingParams) { p.Name = "a\x00b" })
	set("name with DEL", func(p *SaveFittingParams) { p.Name = "a\x7fb" })
	set("name with a C1 control", func(p *SaveFittingParams) { p.Name = "a\u0085b" })
	for name, p := range cases {
		_, err := b.SaveFitting(context.Background(), p, fitGranted)
		require.Equal(t, apperr.BadParams, apperr.CodeOf(err), name)
		require.NotContains(t, err.Error(), "secret-flag", "a message names the field, never its value")
		require.NotContains(t, err.Error(), fitName)
	}
	for name, p := range map[string]DeleteFittingParams{
		"fitting 0":            {PluginID: "dev.example.a", PluginVersion: "1.2.3", CharacterID: fitChar, FittingID: 0},
		"character 0":          {PluginID: "dev.example.a", PluginVersion: "1.2.3", CharacterID: 0, FittingID: 4242},
		"fitting over int32":   deleteParams(DeleteFittingParams{FittingID: math.MaxInt32 + 1}),
		"character over int32": deleteParams(DeleteFittingParams{CharacterID: math.MaxInt32 + 1}),
		"fitting -1":           deleteParams(DeleteFittingParams{FittingID: -1}),
		"character -1":         deleteParams(DeleteFittingParams{CharacterID: -1}),
		"bad plugin id":        deleteParams(DeleteFittingParams{PluginID: "BAD ID"}),
		"bad compat date":      deleteParams(DeleteFittingParams{CompatDate: "x"}),
		"bad version":          deleteParams(DeleteFittingParams{PluginVersion: "no pe"}),
		"negative fitting":     deleteParams(DeleteFittingParams{FittingID: -4242}),
	} {
		require.Equal(t, apperr.BadParams, apperr.CodeOf(b.DeleteFitting(context.Background(), p, fitGranted)), name)
	}
	require.Empty(t, f.writes(), "a refused param makes no request")
}

// The limits themselves pass: 50 runes (also as 50 emoji), 500 runes, 512 items, every ESI flag.
func TestSaveFitting_LimitsPass(t *testing.T) {
	f, srv := newFakeESI(t, http.StatusCreated, `{"fitting_id":1}`)
	b, err := New(fakeTokens{scopes: fitGranted}, srv.URL)
	require.NoError(t, err)
	many := make([]FittingItem, FittingItemsMax)
	for i := range many {
		many[i] = FittingItem{TypeID: int64(1 + i), Flag: "Cargo", Quantity: 1}
	}
	flags := []FittingItem{}
	for _, fl := range []string{"Cargo", "DroneBay", "FighterBay"} {
		flags = append(flags, FittingItem{TypeID: 1, Flag: fl, Quantity: 1})
	}
	for prefix, n := range map[string]int{"HiSlot": 8, "MedSlot": 8, "LoSlot": 8, "RigSlot": 3, "SubSystemSlot": 4, "ServiceSlot": 8} {
		for i := 0; i < n; i++ {
			flags = append(flags, FittingItem{TypeID: 1, Flag: prefix + strconv.Itoa(i), Quantity: 1})
		}
	}
	require.Len(t, flags, 42, "the ESI document's enum without Invalid")
	for name, p := range map[string]SaveFittingParams{
		"name of 50":         saveParams(SaveFittingParams{Name: strings.Repeat("a", 50)}),
		"name of 50 emoji":   saveParams(SaveFittingParams{Name: strings.Repeat("🚀", 50)}),
		"description of 500": saveParams(SaveFittingParams{Description: strings.Repeat("ż", 500)}),
		"512 items":          saveParams(SaveFittingParams{Items: many}),
		"every flag":         saveParams(SaveFittingParams{Items: flags}),
		"one item":           saveParams(SaveFittingParams{Items: fitItems()[:1]}),
		"int32 ids": saveParams(SaveFittingParams{CharacterID: math.MaxInt32, ShipTypeID: math.MaxInt32,
			Items: []FittingItem{{TypeID: math.MaxInt32, Flag: "Cargo", Quantity: math.MaxInt32}}}),
		"name with inner spaces": saveParams(SaveFittingParams{Name: " a  b "}),
	} {
		_, err := b.SaveFitting(context.Background(), p, fitGranted)
		require.NoError(t, err, name)
	}
	require.Len(t, f.writes(), 8)
}

// statusCase is one ESI answer to a write and the error code it gives.
type statusCase struct {
	status int
	body   string
	code   string
}

// writeStatuses are the answers every write maps the same way; a delete adds 404 (not_found).
var writeStatuses = []statusCase{
	{400, `{"error":"Fitting has too many items"}`, apperr.Refused},
	{422, `{"error":"Invalid ship type"}`, apperr.Refused},
	{401, `{"error":"secret detail"}`, apperr.ScopeMissing},
	{403, `{"error":"secret detail"}`, apperr.ScopeMissing},
	{420, `{"error":"secret detail"}`, apperr.RateLimited},
	{429, `{"error":"secret detail"}`, apperr.RateLimited},
	{409, `{"error":"secret detail"}`, apperr.SentNoAnswer},
	{500, `{"error":"secret detail"}`, apperr.SentNoAnswer},
	{502, `<html>bad gateway</html>`, apperr.SentNoAnswer},
	{503, `{"error":"secret detail"}`, apperr.SentNoAnswer},
	{504, `{"error":"secret detail"}`, apperr.SentNoAnswer},
}

// checkStatus runs one write against a fake ESI that answers c and checks the code, the message and the one request.
func checkStatus(t *testing.T, c statusCase, write func(*Broker) error) {
	t.Helper()
	f, srv := newFakeESI(t, c.status, c.body)
	b, err := New(fakeTokens{scopes: fitGranted}, srv.URL)
	require.NoError(t, err)
	err = write(b)
	require.Equal(t, c.code, apperr.CodeOf(err), "%d", c.status)
	for _, s := range []string{strconv.Itoa(fitChar), fitName, "4242"} {
		require.NotContains(t, err.Error(), s, "%d", c.status)
	}
	if c.code != apperr.Refused {
		require.NotContains(t, err.Error(), "secret detail", "%d: ESI's text reaches the caller only in a refusal", c.status)
	}
	if c.code == apperr.SentNoAnswer {
		require.Contains(t, err.Error(), "ESI answered "+strconv.Itoa(c.status))
		require.Contains(t, err.Error(), "may have been made")
	}
	require.Len(t, f.writes(), 1, "%d: one request, never sent again", c.status)
}

func TestSaveFitting_Status(t *testing.T) {
	for _, c := range append(slices.Clone(writeStatuses), statusCase{404, `{"error":"secret detail"}`, apperr.SentNoAnswer}) {
		checkStatus(t, c, func(b *Broker) error {
			_, err := b.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), fitGranted)
			return err
		})
	}
}

func TestSaveFitting_RefusedMessage(t *testing.T) {
	long := strings.Repeat("ż", 250)
	for _, c := range []struct{ body, want string }{
		{`{"error":"Fitting has too many items"}`, "Fitting has too many items"},
		{`{"error":"  bad\u0000 na\u0007me\nhere\u009b  "}`, "bad name" + "here"},
		{`{"error":"` + long + `"}`, strings.Repeat("ż", 200)},
		{`{"error":""}`, "ESI answered 400"},
		{`{"message":"other shape"}`, "ESI answered 400"},
		{`not json`, "ESI answered 400"},
	} {
		_, srv := newFakeESI(t, http.StatusBadRequest, c.body)
		b, err := New(fakeTokens{scopes: fitGranted}, srv.URL)
		require.NoError(t, err)
		_, err = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), fitGranted)
		require.Equal(t, apperr.Refused, apperr.CodeOf(err))
		var e *apperr.Error
		require.ErrorAs(t, err, &e)
		require.Equal(t, c.want, e.Msg, c.body)
		require.LessOrEqual(t, utf8.RuneCountInString(e.Msg), 200)
	}
}

func TestDeleteFitting_Request(t *testing.T) {
	f, srv := newFakeESI(t, http.StatusNoContent, "")
	b, err := New(fakeTokens{scopes: fitGranted}, srv.URL)
	require.NoError(t, err)
	require.NoError(t, b.DeleteFitting(context.Background(), deleteParams(DeleteFittingParams{}), fitGranted))
	seen := f.writes()
	require.Len(t, seen, 1)
	require.Equal(t, http.MethodDelete, seen[0].method)
	require.Equal(t, "/characters/90000001/fittings/4242", seen[0].path, "no trailing slash")
	require.Equal(t, "Bearer access-token", seen[0].auth)
	require.Empty(t, seen[0].body)

	for _, c := range append(slices.Clone(writeStatuses), statusCase{404, `{"error":"secret detail"}`, apperr.NotFound}) {
		checkStatus(t, c, func(b *Broker) error {
			return b.DeleteFitting(context.Background(), deleteParams(DeleteFittingParams{}), fitGranted)
		})
	}
}

// A 2xx without a usable fitting id leaves the outcome open: sent_no_answer, and not sent again.
func TestSaveFitting_CreatedWithoutID(t *testing.T) {
	for _, body := range []string{`{}`, `{"fitting_id":0}`, `{"fitting_id":-3}`, `{"fitting_id":4294967296}`, `not json`, ""} {
		f, srv := newFakeESI(t, http.StatusCreated, body)
		b, err := New(fakeTokens{scopes: fitGranted}, srv.URL)
		require.NoError(t, err)
		_, err = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), fitGranted)
		require.Equal(t, apperr.SentNoAnswer, apperr.CodeOf(err), body)
		require.Contains(t, err.Error(), "may have been saved")
		require.Len(t, f.writes(), 1)
	}
}

// One send, no retry: a 5xx, a throttle (also one that asks for a 1 s wait, which the read client waits out) and a
// connection closed after the body was read each see exactly one request.
func TestSaveFitting_NoRetry(t *testing.T) {
	for _, c := range []struct {
		name       string
		status     int
		retryAfter string
		code       string
	}{
		{"503", 503, "", apperr.SentNoAnswer},
		{"500 with Retry-After", 500, "1", apperr.SentNoAnswer},
		{"429", 429, "", apperr.RateLimited},
		{"429 for 1 s", 429, "1", apperr.RateLimited},
		{"420 for 1 s", 420, "1", apperr.RateLimited},
	} {
		var hits atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.ReadAll(r.Body)
			if hits.Add(1) > 1 { // a second request would succeed: the test sees it
				w.WriteHeader(http.StatusCreated)
				_, _ = w.Write([]byte(`{"fitting_id":9}`))
				return
			}
			if c.retryAfter != "" {
				w.Header().Set("Retry-After", c.retryAfter)
			}
			w.WriteHeader(c.status)
		}))
		b, err := New(fakeTokens{scopes: fitGranted}, srv.URL)
		require.NoError(t, err)
		_, err = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), fitGranted)
		require.Equal(t, c.code, apperr.CodeOf(err), c.name)
		require.EqualValues(t, 1, hits.Load(), c.name)
		hits.Store(0)
		err = b.DeleteFitting(context.Background(), deleteParams(DeleteFittingParams{}), fitGranted)
		if c.status == 429 || c.status == 420 {
			require.Equal(t, apperr.RateLimited, apperr.CodeOf(err), "%s: the throttle still blocks the route", c.name)
			require.LessOrEqual(t, hits.Load(), int32(1), c.name)
		} else {
			require.Equal(t, c.code, apperr.CodeOf(err), c.name)
			require.EqualValues(t, 1, hits.Load(), c.name)
		}
		srv.Close()
	}

	t.Run("connection closed after the body", func(t *testing.T) {
		var hits, reads atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.ReadAll(r.Body)
			if r.Method == http.MethodGet { // a fittings read, cacheable
				reads.Add(1)
				w.Header().Set("Expires", time.Now().Add(time.Hour).UTC().Format(http.TimeFormat))
				_, _ = w.Write([]byte(`[]`))
				return
			}
			hits.Add(1)
			conn, _, err := w.(http.Hijacker).Hijack() // the request arrived; the answer never does
			if err == nil {
				_ = conn.Close()
			}
		}))
		defer srv.Close()
		b, err := New(fakeTokens{scopes: []string{FittingsWriteScope, "esi-fittings.read_fittings.v1"}}, srv.URL)
		require.NoError(t, err)
		read := func() {
			_, err := b.Get(context.Background(), GetParams{PluginID: "dev.example.a", PluginVersion: "1.0.0", CharacterID: fitChar,
				Path: "/characters/90000001/fittings"}, []string{"esi-fittings.read_fittings.v1"})
			require.NoError(t, err)
		}
		read()
		read()
		require.EqualValues(t, 1, reads.Load(), "the second read is cached")
		_, err = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), fitGranted)
		require.Equal(t, apperr.SentNoAnswer, apperr.CodeOf(err))
		require.Contains(t, err.Error(), "may have been made")
		require.NotContains(t, err.Error(), strconv.Itoa(fitChar), "the client's error names the path; the message leaves it out")
		require.EqualValues(t, 1, hits.Load())
		read()
		require.EqualValues(t, 2, reads.Load(), "the request was sent: the cached read is gone")
		err = b.DeleteFitting(context.Background(), deleteParams(DeleteFittingParams{}), fitGranted)
		require.Equal(t, apperr.SentNoAnswer, apperr.CodeOf(err))
		require.NotContains(t, err.Error(), strconv.Itoa(fitChar))
		require.EqualValues(t, 2, hits.Load())
	})

	t.Run("a long throttle is not waited out", func(t *testing.T) {
		f, srv := newFakeESI(t, 429, `{"error":"x"}`)
		b, err := New(fakeTokens{scopes: []string{FittingsWriteScope, "esi-fittings.read_fittings.v1"}}, srv.URL)
		require.NoError(t, err)
		_, err = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), fitGranted)
		require.Equal(t, apperr.RateLimited, apperr.CodeOf(err))
		require.Len(t, f.writes(), 1)
		require.True(t, fittingsRead(t, b, f, "dev.example.a", fitChar))
		_, err = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), fitGranted)
		require.Equal(t, apperr.RateLimited, apperr.CodeOf(err), "ESI asked for a minute: the route is blocked, the client sends nothing")
		require.Contains(t, err.Error(), "nothing was sent")
		require.Len(t, f.writes(), 1)
		require.False(t, fittingsRead(t, b, f, "dev.example.a", fitChar), "nothing was sent: the cache stays")
	})
}

// A redirect is never followed: a 302 would turn the DELETE into a GET (a "deleted" with nothing deleted) and a 307
// would send the POST again. Each write sees exactly one request and answers sent_no_answer; the target, had it been
// reached, would have answered a clear success.
func TestFittings_NoRedirect(t *testing.T) {
	for _, status := range []int{http.StatusFound, http.StatusTemporaryRedirect} {
		var hits atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.ReadAll(r.Body)
			hits.Add(1)
			if r.URL.Path == "/elsewhere" {
				switch r.Method {
				case http.MethodPost:
					w.WriteHeader(http.StatusCreated)
					_, _ = w.Write([]byte(`{"fitting_id":7}`))
				case http.MethodDelete:
					w.WriteHeader(http.StatusNoContent)
				default:
					_, _ = w.Write([]byte(`[]`))
				}
				return
			}
			w.Header().Set("Location", "/elsewhere")
			w.WriteHeader(status)
		}))
		b, err := New(fakeTokens{scopes: fitGranted}, srv.URL)
		require.NoError(t, err)
		_, err = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), fitGranted)
		require.Equal(t, apperr.SentNoAnswer, apperr.CodeOf(err), "save, %d", status)
		require.EqualValues(t, 1, hits.Load(), "save, %d: one request", status)
		hits.Store(0)
		err = b.DeleteFitting(context.Background(), deleteParams(DeleteFittingParams{}), fitGranted)
		require.Equal(t, apperr.SentNoAnswer, apperr.CodeOf(err), "delete, %d", status)
		require.EqualValues(t, 1, hits.Load(), "delete, %d: one request", status)
		srv.Close()
	}
}

// The deadline or a cancel while the request is out is sent_no_answer, after one request.
func TestSaveFitting_Timeout(t *testing.T) {
	var hits atomic.Int32
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer srv.Close()
	defer close(release)
	b, err := New(fakeTokens{scopes: fitGranted}, srv.URL, WithCallDeadline(100*time.Millisecond))
	require.NoError(t, err)
	_, err = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), fitGranted)
	require.Equal(t, apperr.SentNoAnswer, apperr.CodeOf(err), "%v", err)
	require.NotContains(t, err.Error(), strconv.Itoa(fitChar))
	require.EqualValues(t, 1, hits.Load())
	err = b.DeleteFitting(context.Background(), deleteParams(DeleteFittingParams{}), fitGranted)
	require.Equal(t, apperr.SentNoAnswer, apperr.CodeOf(err))
	require.EqualValues(t, 2, hits.Load(), "one request per call")

	b, err = New(fakeTokens{scopes: fitGranted}, srv.URL, WithCallDeadline(time.Minute))
	require.NoError(t, err)
	ctx, cancel := context.WithCancel(context.Background())
	go func() { // cancels once the request is upstream (the host's $/cancel, cynod's shutdown)
		for i := 0; i < 5000 && hits.Load() < 3; i++ {
			time.Sleep(time.Millisecond)
		}
		cancel()
	}()
	_, err = b.SaveFitting(ctx, saveParams(SaveFittingParams{}), fitGranted)
	require.Equal(t, apperr.SentNoAnswer, apperr.CodeOf(err), "a cancel after the send leaves the outcome open")
	require.ErrorIs(t, err, context.Canceled)
	require.EqualValues(t, 3, hits.Load())
}

// Before the send the deadline is a timeout and nothing is dropped: in the token step, and while the write client waits
// for a throttle to end.
func TestFittings_DeadlineBeforeTheSend(t *testing.T) {
	f, srv := newFakeESI(t, 201, `{"fitting_id":7}`)
	b, err := New(ctxTokens{}, srv.URL, WithCallDeadline(100*time.Millisecond))
	require.NoError(t, err)
	_, err = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), fitGranted)
	require.Equal(t, apperr.Timeout, apperr.CodeOf(err), "%v", err)
	err = b.DeleteFitting(context.Background(), deleteParams(DeleteFittingParams{}), fitGranted)
	require.Equal(t, apperr.Timeout, apperr.CodeOf(err), "%v", err)
	require.Empty(t, f.writes())

	entered := make(chan struct{}, 1)
	b, err = New(ctxTokens{entered}, srv.URL, WithCallDeadline(time.Minute))
	require.NoError(t, err)
	ctx, cancel := context.WithCancel(context.Background())
	go func() { <-entered; cancel() }()
	_, err = b.SaveFitting(ctx, saveParams(SaveFittingParams{}), fitGranted)
	require.Equal(t, apperr.SSOUnavailable, apperr.CodeOf(err), "a cancel before the send keeps the step's code")
	require.Empty(t, f.writes())

	// A 429 asking for 5 s blocks the route; the next call waits for it (within the client's 10 s) and meets the deadline.
	var hits atomic.Int32
	thr := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.ReadAll(r.Body)
		if r.Method == http.MethodGet {
			w.Header().Set("Expires", time.Now().Add(time.Hour).UTC().Format(http.TimeFormat))
			_, _ = w.Write([]byte(`[]`))
			return
		}
		hits.Add(1)
		w.Header().Set("Retry-After", "5")
		w.WriteHeader(http.StatusTooManyRequests)
	}))
	defer thr.Close()
	b, err = New(fakeTokens{scopes: []string{FittingsWriteScope, "esi-fittings.read_fittings.v1"}}, thr.URL, WithCallDeadline(150*time.Millisecond))
	require.NoError(t, err)
	_, err = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), fitGranted)
	require.Equal(t, apperr.RateLimited, apperr.CodeOf(err))
	_, err = b.Get(context.Background(), GetParams{PluginID: "dev.example.a", PluginVersion: "1.0.0", CharacterID: fitChar,
		Path: "/characters/90000001/fittings"}, []string{"esi-fittings.read_fittings.v1"})
	require.NoError(t, err)
	writes := b.fittingWrites(fitChar)
	_, err = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), fitGranted)
	require.Equal(t, apperr.Timeout, apperr.CodeOf(err), "%v", err)
	require.EqualValues(t, 1, hits.Load(), "the second call was never sent")
	require.Equal(t, writes, b.fittingWrites(fitChar), "nothing was sent: nothing is dropped")

	// A cancel while the client waits for the throttle: not sent, not rate_limited, the cancel underneath.
	b, err = New(fakeTokens{scopes: fitGranted}, thr.URL, WithCallDeadline(time.Minute))
	require.NoError(t, err)
	_, err = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), fitGranted)
	require.Equal(t, apperr.RateLimited, apperr.CodeOf(err))
	require.EqualValues(t, 2, hits.Load())
	writes = b.fittingWrites(fitChar)
	ctx, cancel = context.WithCancel(context.Background())
	defer cancel()
	time.AfterFunc(100*time.Millisecond, cancel) // the client waits up to 5 s for the throttle
	_, err = b.SaveFitting(ctx, saveParams(SaveFittingParams{}), fitGranted)
	require.Equal(t, apperr.Internal, apperr.CodeOf(err), "%v", err)
	require.ErrorIs(t, err, context.Canceled)
	require.Contains(t, err.Error(), "not sent")
	require.EqualValues(t, 2, hits.Load())
	require.Equal(t, writes, b.fittingWrites(fitChar), "nothing was sent: nothing is dropped")
}

// A write that fails inside the esi client before the request reaches the write
// client's transport sent nothing. It is not sent_no_answer (Fit would show "check the game"): it is internal, a
// failure before the send (timeout once the deadline has passed), its message says it was not sent, and the character's
// cached reads stay. Each step of the client before the send fails once: prepare (the compatibility date, the User-Agent
// suffix, the path) and building the HTTP request.
func TestFittings_FailureBeforeTheSendIsNotSent(t *testing.T) {
	notSent := func(t *testing.T, err error, f *fakeESI, b *Broker, what string) {
		t.Helper()
		require.Equal(t, apperr.Internal, apperr.CodeOf(err), "%s: %v", what, err)
		require.Contains(t, err.Error(), "not sent", what)
		require.NotContains(t, err.Error(), strconv.Itoa(fitChar), what)
		require.Empty(t, f.writes(), "%s: nothing reached ESI", what)
		require.Zero(t, b.fittingWrites(fitChar), "%s: nothing was sent, so nothing is dropped", what)
	}

	// prepare refuses a compatibility date that is in the future for the client's clock (a computer clock set back by
	// months). The broker's own check passes it: the default date is not after the default. The write client here is
	// the broker's (writeHTTPClient, no retry, no cache) with that clock; its own default date is an old one, as esi.New
	// checks that one against the clock too (every write names its date, so the default is never sent).
	t.Run("prepare: compatibility date", func(t *testing.T) {
		f, srv := newFakeESI(t, http.StatusCreated, `{"fitting_id":7}`)
		b, err := New(fakeTokens{scopes: []string{FittingsWriteScope, "esi-fittings.read_fittings.v1"}}, srv.URL)
		require.NoError(t, err)
		require.True(t, fittingsRead(t, b, f, "dev.example.a", fitChar))
		b.writes, err = esi.New(esi.Config{BaseURL: srv.URL, MaxConcurrent: MaxInFlight, MaxRetries: -1, CacheBytes: -1, CompatibilityDate: "2020-01-01",
			HTTPClient: writeHTTPClient(), Now: func() time.Time { return time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC) }})
		require.NoError(t, err)
		_, err = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), fitGranted)
		notSent(t, err, f, b, "save")
		err = b.DeleteFitting(context.Background(), deleteParams(DeleteFittingParams{}), fitGranted)
		notSent(t, err, f, b, "delete")
		require.False(t, fittingsRead(t, b, f, "dev.example.a", fitChar), "nothing was sent: the cached read stays")
	})

	// The other steps cannot fail through SaveFitting and DeleteFitting today (caller checks the plugin id and version,
	// the route is built from integers, the method is a constant), so the write step is driven directly with what each
	// step refuses.
	path := "/characters/" + strconv.Itoa(fitChar) + "/fittings"
	for _, c := range []struct{ name, version, method, path string }{
		{"prepare: User-Agent suffix", `1"2`, http.MethodPost, path},
		{"prepare: path", "1.2.3", http.MethodPost, strings.TrimPrefix(path, "/")},
		{"building the request", "1.2.3", "BAD METHOD", path},
	} {
		t.Run(c.name, func(t *testing.T) {
			f, srv := newFakeESI(t, http.StatusCreated, `{"fitting_id":7}`)
			b, err := New(fakeTokens{scopes: fitGranted}, srv.URL)
			require.NoError(t, err)
			_, err = b.writeFitting(context.Background(), "dev.example.a", c.version, esi.DefaultCompatibilityDate, fitChar, fitGranted,
				c.method, c.path, []byte(`{}`))
			notSent(t, err, f, b, c.name)
		})
	}
}

// The other side of that boundary: once the request reached the write client's transport, the transport may have
// written it, so a failure there leaves the outcome open even when nothing reached ESI (here the connection is refused:
// nothing listens any more).
func TestFittings_FailureInTheTransportStaysOpen(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	url := srv.URL
	srv.Close()
	b, err := New(fakeTokens{scopes: fitGranted}, url)
	require.NoError(t, err)
	_, err = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), fitGranted)
	require.Equal(t, apperr.SentNoAnswer, apperr.CodeOf(err), "%v", err)
	require.EqualValues(t, 1, b.fittingWrites(fitChar), "it may have been sent: the cached reads go")
	err = b.DeleteFitting(context.Background(), deleteParams(DeleteFittingParams{}), fitGranted)
	require.Equal(t, apperr.SentNoAnswer, apperr.CodeOf(err), "%v", err)
	require.EqualValues(t, 2, b.fittingWrites(fitChar))
}

// writeError: an outcome after the send keeps its code past the deadline; a failure before it becomes timeout.
func TestWriteError(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Nanosecond)
	defer cancel()
	<-ctx.Done()
	for _, code := range []string{apperr.Refused, apperr.NotFound, apperr.ScopeMissing, apperr.RateLimited, apperr.SentNoAnswer} {
		require.Equal(t, code, apperr.CodeOf(writeError(ctx, sent(code, nil, "x"))), code)
	}
	require.Equal(t, apperr.Timeout, apperr.CodeOf(writeError(ctx, apperr.New(apperr.RateLimited, "x"))))
	require.NoError(t, writeError(ctx, nil))
	require.Equal(t, apperr.RateLimited, apperr.CodeOf(writeError(context.Background(), apperr.New(apperr.RateLimited, "x"))))
}

// fittingsRead reads the character's fittings through Get, as the library does, and says whether ESI was asked.
func fittingsRead(t *testing.T, b *Broker, f *fakeESI, pluginID string, character int64) bool {
	t.Helper()
	before := f.reads.Load()
	path := "/characters/" + strconv.FormatInt(character, 10) + "/fittings"
	_, err := b.Get(context.Background(), GetParams{PluginID: pluginID, PluginVersion: "1.0.0", CharacterID: character, Path: path},
		[]string{"esi-fittings.read_fittings.v1"})
	require.NoError(t, err)
	return f.reads.Load() > before
}

// After any request that was sent, whatever its answer, the character's cached reads are gone in every plugin
// partition; another character's stay.
func TestFittings_DropReadCache(t *testing.T) {
	cases := []statusCase{{201, `{"fitting_id":7}`, ""}, {204, "", ""}, {404, `{"error":"x"}`, ""}}
	cases = append(cases, writeStatuses...)
	for _, c := range cases {
		for _, save := range []bool{true, false} {
			t.Run(fmt.Sprintf("%d save=%v", c.status, save), func(t *testing.T) {
				f, srv := newFakeESI(t, c.status, c.body)
				b, err := New(fakeTokens{scopes: []string{FittingsWriteScope, "esi-fittings.read_fittings.v1"}}, srv.URL)
				require.NoError(t, err)
				for _, id := range []string{"dev.example.a", "dev.example.b"} {
					require.True(t, fittingsRead(t, b, f, id, fitChar), "the first read asks ESI")
					require.False(t, fittingsRead(t, b, f, id, fitChar), "the second read is cached")
				}
				require.True(t, fittingsRead(t, b, f, "dev.example.a", fitOther))
				if save {
					_, _ = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), fitGranted)
				} else {
					_ = b.DeleteFitting(context.Background(), deleteParams(DeleteFittingParams{}), fitGranted)
				}
				require.Len(t, f.writes(), 1)
				for _, id := range []string{"dev.example.a", "dev.example.b"} {
					require.True(t, fittingsRead(t, b, f, id, fitChar), "plugin %s", id)
				}
				require.False(t, fittingsRead(t, b, f, "dev.example.a", fitOther), "another character's reads stay")
			})
		}
	}
}

// No request sent, nothing dropped: a refused param, a missing scope, a token without the scope, the rate share.
func TestFittings_RefusalsBeforeTheCallKeepTheCache(t *testing.T) {
	f, srv := newFakeESI(t, 201, `{"fitting_id":7}`)
	now := time.Unix(1_000_000, 0)
	var mu sync.Mutex
	clock := func() time.Time { mu.Lock(); defer mu.Unlock(); return now }
	b, err := New(fakeTokens{scopes: []string{"esi-fittings.read_fittings.v1"}}, srv.URL, WithClock(clock))
	require.NoError(t, err)
	require.True(t, fittingsRead(t, b, f, "dev.example.a", fitChar))
	_, err = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{ShipTypeID: -1}), fitGranted)
	require.Equal(t, apperr.BadParams, apperr.CodeOf(err))
	_, err = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), nil)
	require.Equal(t, apperr.ScopeMissing, apperr.CodeOf(err))
	_, err = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), fitGranted)
	require.Equal(t, apperr.ScopeMissing, apperr.CodeOf(err), "the token lacks the write scope")
	for b.budget.Take("dev.example.a", characterScope(fitChar)) == nil { // empty the share of the plugin and character
	}
	_, err = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), fitGranted)
	require.Equal(t, apperr.RateLimited, apperr.CodeOf(err))
	mu.Lock()
	now = now.Add(time.Second) // one token for the read
	mu.Unlock()
	require.False(t, fittingsRead(t, b, f, "dev.example.a", fitChar))
	require.Empty(t, f.writes())
	require.Zero(t, b.fittingWrites(fitChar))
}

// A read of the character that is out while a write is sent, and answers after it, does not leave its answer in the
// cache.
func TestFittings_ReadInFlightDuringWrite(t *testing.T) {
	var reads atomic.Int32
	readOut, release := make(chan struct{}, 1), make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			if reads.Add(1) == 1 {
				readOut <- struct{}{}
				<-release
			}
			w.Header().Set("Expires", time.Now().Add(time.Hour).UTC().Format(http.TimeFormat))
			_, _ = w.Write([]byte(`[]`))
			return
		}
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(`{"fitting_id":7}`))
	}))
	defer srv.Close()
	b, err := New(fakeTokens{scopes: []string{FittingsWriteScope, "esi-fittings.read_fittings.v1"}}, srv.URL)
	require.NoError(t, err)
	read := func() error {
		_, err := b.Get(context.Background(), GetParams{PluginID: "dev.example.a", PluginVersion: "1.0.0", CharacterID: fitChar,
			Path: "/characters/90000001/fittings"}, []string{"esi-fittings.read_fittings.v1"})
		return err
	}
	done := make(chan error, 1)
	go func() { done <- read() }()
	<-readOut // the read is at ESI
	_, err = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), fitGranted)
	require.NoError(t, err)
	close(release) // the read answers after the write dropped the cache
	require.NoError(t, <-done)
	require.NoError(t, read())
	require.EqualValues(t, 2, reads.Load(), "the answer from before the write was not kept")
	require.NoError(t, read())
	require.EqualValues(t, 2, reads.Load(), "a read after the write is cached as usual")
}

// The waypoint's budget rule: the rate share per plugin and character, the error budget per plugin.
func TestFittings_Budget(t *testing.T) {
	f, srv := newFakeESI(t, 201, `{"fitting_id":7}`)
	now := time.Unix(1_000_000, 0)
	var mu sync.Mutex
	clock := func() time.Time { mu.Lock(); defer mu.Unlock(); return now }
	b, err := New(fakeTokens{scopes: fitGranted}, srv.URL, WithClock(clock))
	require.NoError(t, err)
	save := func(plugin string, character int64) error {
		_, err := b.SaveFitting(context.Background(), saveParams(SaveFittingParams{PluginID: plugin, CharacterID: character}), fitGranted)
		return err
	}
	for i := 0; i < ShareBurst-1; i++ {
		require.NoError(t, save("dev.example.a", fitChar))
	}
	require.NoError(t, b.DeleteFitting(context.Background(), deleteParams(DeleteFittingParams{}), fitGranted), "a delete spends the same share")
	require.Equal(t, apperr.RateLimited, apperr.CodeOf(save("dev.example.a", fitChar)))
	require.Equal(t, apperr.RateLimited, apperr.CodeOf(b.DeleteFitting(context.Background(), deleteParams(DeleteFittingParams{}), fitGranted)))
	require.NoError(t, save("dev.example.a", fitOther), "another character of the same plugin has its own bucket")
	require.NoError(t, save("dev.example.b", fitChar), "another plugin is unaffected")
	require.Len(t, f.writes(), ShareBurst+2, "a call over the share makes no request")
	mu.Lock()
	now = now.Add(time.Second)
	mu.Unlock()
	require.NoError(t, save("dev.example.a", fitChar), "one token comes back per second")

	// The error budget: ErrorBudget failed writes pause the plugin; the next one is rate_limited without a request.
	f2, srv2 := newFakeESI(t, 503, `{"error":"x"}`)
	b2, err := New(fakeTokens{scopes: fitGranted}, srv2.URL, WithClock(clock))
	require.NoError(t, err)
	for i := 0; i < ErrorBudget; i++ {
		mu.Lock()
		now = now.Add(time.Second) // the share refills; the errors stay in the window
		mu.Unlock()
		_, err := b2.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), fitGranted)
		require.Equal(t, apperr.SentNoAnswer, apperr.CodeOf(err))
	}
	_, err = b2.SaveFitting(context.Background(), saveParams(SaveFittingParams{}), fitGranted)
	require.Equal(t, apperr.RateLimited, apperr.CodeOf(err))
	require.Contains(t, err.Error(), PausedMessage)
	require.Len(t, f2.writes(), ErrorBudget)
}

// Nothing of a write reaches cynod's log: not the fitting, not the character, not ESI's text.
func TestFittings_NoLog(t *testing.T) {
	var buf bytes.Buffer
	var mu sync.Mutex
	w := writerFunc(func(p []byte) (int, error) { mu.Lock(); defer mu.Unlock(); return buf.Write(p) })
	oldSlog, oldFlags, oldOut := slog.Default(), log.Flags(), log.Writer()
	slog.SetDefault(slog.New(slog.NewTextHandler(w, &slog.HandlerOptions{Level: slog.LevelDebug})))
	log.SetOutput(w)
	t.Cleanup(func() { slog.SetDefault(oldSlog); log.SetOutput(oldOut); log.SetFlags(oldFlags) })

	for _, status := range []int{201, 204, 400, 403, 404, 429, 500} {
		_, srv := newFakeESI(t, status, `{"fitting_id":5,"error":"echo Test fit alpha"}`)
		b, err := New(fakeTokens{scopes: fitGranted}, srv.URL)
		require.NoError(t, err)
		_, _ = b.SaveFitting(context.Background(), saveParams(SaveFittingParams{Description: fitDesc}), fitGranted)
		_ = b.DeleteFitting(context.Background(), deleteParams(DeleteFittingParams{}), fitGranted)
	}
	mu.Lock()
	out := buf.String()
	mu.Unlock()
	for _, s := range []string{fitName, fitDesc, strconv.Itoa(fitChar), "4242", "2048"} {
		require.NotContains(t, out, s)
	}
}

type writerFunc func([]byte) (int, error)

func (f writerFunc) Write(p []byte) (int, error) { return f(p) }

// The broker's writes are a closed set: every POST, PUT, PATCH and DELETE (constant or string) in a non-test file of
// the package sits in setWaypoint, lookup, saveFitting or deleteFitting. writeFitting takes its method from the last two.
func TestNoGeneralWrite(t *testing.T) {
	allowed := []string{"setWaypoint", "lookup", "saveFitting", "deleteFitting"}
	files, err := filepath.Glob("*.go")
	require.NoError(t, err)
	fset := token.NewFileSet()
	found := map[string]int{}
	for _, name := range files {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		src, err := os.ReadFile(name)
		require.NoError(t, err)
		f, err := parser.ParseFile(fset, name, src, 0)
		require.NoError(t, err)
		for _, decl := range f.Decls {
			fn, isFunc := decl.(*ast.FuncDecl)
			ast.Inspect(decl, func(n ast.Node) bool {
				write := ""
				switch x := n.(type) {
				case *ast.SelectorExpr:
					if id, ok := x.X.(*ast.Ident); ok && id.Name == "http" &&
						slices.Contains([]string{"MethodPost", "MethodPut", "MethodPatch", "MethodDelete"}, x.Sel.Name) {
						write = x.Sel.Name
					}
				case *ast.BasicLit:
					if x.Kind == token.STRING {
						if v, err := strconv.Unquote(x.Value); err == nil &&
							slices.Contains([]string{"POST", "PUT", "PATCH", "DELETE"}, strings.ToUpper(v)) {
							write = v
						}
					}
				}
				if write == "" {
					return true
				}
				where := "package level"
				if isFunc {
					where = fn.Name.Name
				}
				require.Contains(t, allowed, where, "%s: %s outside the broker's constant writes", fset.Position(n.Pos()), write)
				found[where]++
				return true
			})
		}
	}
	for _, fn := range allowed {
		require.Positive(t, found[fn], "%s sends no write any more: update this test", fn)
	}
	for _, typ := range []any{WaypointParams{}, SaveFittingParams{}, DeleteFittingParams{}, FittingItem{}} {
		raw, err := json.Marshal(typ)
		require.NoError(t, err)
		var m map[string]any
		require.NoError(t, json.Unmarshal(raw, &m))
		for k := range m {
			require.NotContains(t, []string{"path", "method", "url", "route", "scope"}, strings.ToLower(k), "%T", typ)
		}
	}
}

func TestFittingsScopeIsRegistered(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "host", "src", "schemas", "esi-scopes.json"))
	require.NoError(t, err)
	var lists struct{ Registered, AllRead []string }
	require.NoError(t, json.Unmarshal(raw, &lists))
	require.Contains(t, lists.Registered, FittingsWriteScope)
	require.NotContains(t, lists.AllRead, FittingsWriteScope)
	require.Equal(t, "esi-fittings.write_fittings.v1", FittingsWriteScope)
}
