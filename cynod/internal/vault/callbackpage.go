package vault

import (
	"bytes"
	"crypto/sha256"
	"embed"
	"encoding/base64"
	"html/template"
	"io"
	"math/rand/v2"
	"net/http"
	"regexp"
)

// The SSO callback page: what the browser tab shows when a sign-in round comes back to the loopback. It is
// one self-contained page (callback.html, ported from the design-system board desktop-sso-callback.html): its own style
// and script, the ship as an inline image, no network. On success a cyno lights and a ship jumps in on it; on an error
// the cyno goes out.

// The kinds of result the browser tab can show.
const (
	cbAdded          = "added"
	cbReauthorized   = "reauthorized"
	cbDuplicate      = "duplicate"       // the character is already in the vault; nothing was added
	cbUnchanged      = "unchanged"       // the character is already in the vault with more scopes; nothing was changed
	cbCancelled      = "cancelled"       // the user cancelled on the SSO page
	cbFailed         = "failed"          // code says why
	cbWrongCharacter = "wrong_character" // the round asked for another character
	cbInactive       = "inactive"        // an unknown, used or expired round
)

// callbackResult is what a redirect ends with, for the browser tab.
type callbackResult struct {
	kind string
	name string // the character's name, from the SSO (added, reauthorized, duplicate, unchanged)
	code string // failed: the SSO's error or a code from the closed set; it comes from outside, like the name
}

// callbackView is what callback.html renders. html/template escapes every field: Name and Code are never markup.
type callbackView struct {
	Mode    string       // the board's data-mode: jump (a ship jumps in), hold (the ship is already there) or out (the cyno goes out)
	CloseMS int          // after how long the page tries window.close()
	Title   string       // the headline as plain text, for text(); the window title is static, so the name never reaches it
	Name    string       // shown before Head when set
	Head    string       // the headline without the name and the code
	Code    string       // shown after Head, in parentheses, when set
	Detail  string       // the line under the headline, when set
	Ship    template.URL // the ship's data URI; empty when the cyno goes out
}

// view gives the copy and the mode of a result (board table "Copy and modes").
func (r callbackResult) view() callbackView {
	v := callbackView{Mode: "out", CloseMS: 8000, Name: r.name}
	switch r.kind {
	case cbAdded:
		v.Mode, v.CloseMS, v.Head = "jump", 4000, "added"
	case cbReauthorized:
		v.Mode, v.CloseMS, v.Head = "jump", 4000, "re-authorised"
	case cbDuplicate:
		v.Mode, v.Head, v.Detail = "hold", "is already in EVE-Cyno", "Press Add another character in EVE-Cyno to pick another."
	case cbUnchanged:
		v.Mode, v.Head, v.Detail = "hold", "is already in EVE-Cyno", "It has more permissions than this sign-in gave; nothing was changed."
	case cbCancelled:
		v.Head = "Sign-in cancelled"
	case cbFailed:
		v.Head, v.Code, v.Detail = "Sign-in failed", r.code, "Try again in EVE-Cyno."
		if r.code == "timeout" { // the round ended before the sign-in could be stored (RoundTimeout): plain words instead of the raw code
			v.Code, v.Detail = "", "The sign-in came back too late to be stored. Try again in EVE-Cyno."
		}
	case cbWrongCharacter:
		v.Head, v.Detail = "That is not the character EVE-Cyno asked for", "Press Re-authorise in EVE-Cyno and pick the right one."
	default:
		v.Head, v.Detail = "This sign-in link is not active any more", "Start again in EVE-Cyno."
	}
	v.Title = v.Head
	if v.Name != "" {
		v.Title = v.Name + " " + v.Title
	}
	if v.Code != "" {
		v.Title += " (" + v.Code + ")"
	}
	return v
}

// text is the page's message as plain text: the headline, the detail and the way out.
func (r callbackResult) text() string {
	v := r.view()
	s := v.Title + "."
	if v.Detail != "" {
		s += " " + v.Detail
	}
	return s + " You can close this tab."
}

var (
	//go:embed callback.html
	callbackHTML string
	//go:embed ships/*.webp
	shipFiles embed.FS

	callbackPage = template.Must(template.New("callback").Parse(callbackHTML))
	// callbackShips are the Black Ops renders of the landing video (eve-cyno-web/web/landing/ships), one picked per load.
	callbackShips = shipURIs("redeemer", "widow", "sin", "panther", "marshal")
	// callbackCSP allows nothing but the page's own style and script, by hash, and its inline ship.
	callbackCSP = policyFor(mustRender(callbackResult{kind: cbAdded, name: "x"}, 0))
)

func shipURIs(names ...string) []template.URL {
	out := make([]template.URL, len(names))
	for i, n := range names {
		b, err := shipFiles.ReadFile("ships/" + n + ".webp")
		if err != nil {
			panic(err)
		}
		// A data URI built here from an embedded file: trusted, so html/template keeps it in the src attribute.
		out[i] = template.URL("data:image/webp;base64," + base64.StdEncoding.EncodeToString(b))
	}
	return out
}

// renderCallback renders the page for r with ship i of callbackShips (a page whose cyno goes out has no ship).
func renderCallback(r callbackResult, ship int) ([]byte, error) {
	v := r.view()
	if v.Mode != "out" {
		v.Ship = callbackShips[ship]
	}
	var b bytes.Buffer
	if err := callbackPage.Execute(&b, v); err != nil {
		return nil, err
	}
	return b.Bytes(), nil
}

func mustRender(r callbackResult, ship int) []byte {
	b, err := renderCallback(r, ship)
	if err != nil {
		panic(err)
	}
	return b
}

var (
	inlineStyle  = regexp.MustCompile(`(?s)<style>(.*?)</style>`)
	inlineScript = regexp.MustCompile(`(?s)<script>(.*?)</script>`)
)

// policyFor builds the Content-Security-Policy of a rendered page. Neither the style nor the script holds a template
// action, so they are the same on every render; the hash is taken from a rendered page because html/template drops their
// comments.
func policyFor(page []byte) string {
	style, script := inlineStyle.FindSubmatch(page), inlineScript.FindSubmatch(page)
	if style == nil || script == nil {
		panic("vault: callback.html needs one inline style and one inline script")
	}
	hash := func(b []byte) string {
		s := sha256.Sum256(b)
		return "'sha256-" + base64.StdEncoding.EncodeToString(s[:]) + "'"
	}
	return "default-src 'none'; style-src " + hash(style[1]) + "; script-src " + hash(script[1]) +
		"; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
}

// ServeHTTP serves /callback on the loopback listener: it completes the round and answers with the callback page.
func (v *Vault) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/callback" {
		http.NotFound(w, r)
		return
	}
	res := v.handleRedirect(r.Context(), r.URL)
	h := w.Header()
	h.Set("Cache-Control", "no-store")
	h.Set("Referrer-Policy", "no-referrer") // the redirect's query holds the code and the state
	h.Set("X-Content-Type-Options", "nosniff")
	page, err := renderCallback(res, rand.IntN(len(callbackShips)))
	if err != nil { // not with the embedded template; the tab still gets the result
		h.Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = io.WriteString(w, res.text())
		return
	}
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Content-Security-Policy", callbackCSP)
	_, _ = w.Write(page)
}
