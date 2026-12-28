package vault

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"html/template"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// The SSO callback page (design board desktop-sso-callback.html): every result kind is a self-contained HTML page
// under a strict policy. The name and the code come from outside (EVE, the redirect) and are text, never markup.

var (
	styleBlock  = regexp.MustCompile(`(?s)<style>(.*?)</style>`)
	scriptBlock = regexp.MustCompile(`(?s)<script>(.*?)</script>`)
	srcOrHref   = regexp.MustCompile(`(?i)\b(?:src|href)\s*=\s*"([^"]*)"`)
)

// serveCallback sends u to the vault's loopback handler as the browser would.
func serveCallback(t *testing.T, v *Vault, u *url.URL) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	v.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, u.String(), nil))
	return rec
}

func inlineHash(s string) string {
	sum := sha256.Sum256([]byte(s))
	return "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
}

// requireCallbackPage checks what every callback page must hold and returns its body.
func requireCallbackPage(t *testing.T, rec *httptest.ResponseRecorder, mode string, wants ...string) string {
	t.Helper()
	require.Equal(t, http.StatusOK, rec.Code)
	h := rec.Header()
	require.Equal(t, "text/html; charset=utf-8", h.Get("Content-Type"))
	require.Equal(t, "no-store", h.Get("Cache-Control"))
	require.Equal(t, "nosniff", h.Get("X-Content-Type-Options"))
	require.Equal(t, "no-referrer", h.Get("Referrer-Policy"))
	body := rec.Body.String()
	require.Less(t, len(body), 60*1024, "the page stays under 60 KB")
	// The FC disclaimer is on every result page (the legal footer's string, byte for byte).
	require.Contains(t, body, `<footer class="cb-legal" role="contentinfo">EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.</footer>`)

	// The policy allows nothing but this page's own style and script (by hash) and its inline image.
	csp := h.Get("Content-Security-Policy")
	for _, d := range []string{"default-src 'none'", "img-src data:", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"} {
		require.Contains(t, csp, d)
	}
	require.NotContains(t, csp, "unsafe")
	styles, scripts := styleBlock.FindAllStringSubmatch(body, -1), scriptBlock.FindAllStringSubmatch(body, -1)
	require.Len(t, styles, 1, "one inline style")
	require.Len(t, scripts, 1, "one inline script")
	require.Equal(t, 1, strings.Count(body, "<script"), "no other script element")
	require.Contains(t, csp, "style-src "+inlineHash(styles[0][1]))
	require.Contains(t, csp, "script-src "+inlineHash(scripts[0][1]))
	require.NotContains(t, body, " style=", "no style attribute: the policy would block it")

	// Self-contained: no address on the network, no link, every source is inline data.
	require.NotContains(t, body, "http://")
	require.NotContains(t, body, "https://")
	require.NotContains(t, body, "//fonts.")
	for _, m := range srcOrHref.FindAllStringSubmatch(body, -1) {
		require.True(t, strings.HasPrefix(m[1], "data:image/webp;base64,"), "inline source only, got %.40q", m[1])
	}

	require.Contains(t, body, `<main class="cb" data-mode="`+mode+`"`)
	require.Contains(t, body, `role="status"`)
	require.Contains(t, body, "You can close this tab.")
	require.Contains(t, body, "@media (prefers-reduced-motion: reduce)")
	require.Contains(t, body, "window.close()")
	require.NotContains(t, body, "90000001", "no character id on the page")
	for _, w := range wants {
		require.Contains(t, body, w)
	}
	if mode == "out" {
		require.NotContains(t, body, `class="cb-ship"`, "no ship when the cyno goes out")
	} else {
		require.Equal(t, 1, strings.Count(body, `<img alt="" src="data:image/webp;base64,`), "one ship")
	}
	return body
}

func TestCallbackPage_Added(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	_, cb := startRound(t, v, f)
	body := requireCallbackPage(t, serveCallback(t, v, cb), "jump",
		`<span class="cb-name">Ąśka Test</span> added`, `data-close="4000"`, "<title>EVE-Cyno sign-in</title>")
	require.NotContains(t, body, "re-authorised")
}

func TestCallbackPage_Reauthorized(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	id, cb := startRound(t, v, f)
	v.HandleRedirect(context.Background(), cb)
	mustWait(t, v, id)
	_, cb2 := startRoundExpect(t, v, f, 90000001)
	requireCallbackPage(t, serveCallback(t, v, cb2), "jump",
		`<span class="cb-name">Ąśka Test</span> re-authorised`, `data-close="4000"`)
}

func TestCallbackPage_Duplicate(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	id, cb := startRound(t, v, f)
	v.HandleRedirect(context.Background(), cb)
	mustWait(t, v, id)
	_, cb2 := startRound(t, v, f)
	requireCallbackPage(t, serveCallback(t, v, cb2), "hold",
		`<span class="cb-name">Ąśka Test</span> is already in EVE-Cyno`, `<p class="cb-d">Press Add another character in EVE-Cyno to pick another.</p>`,
		`data-close="8000"`)
}

func TestCallbackPage_Unchanged(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	f.scopes = []string{"a.v1", "b.v1"}
	id, cb := startRound(t, v, f)
	v.HandleRedirect(context.Background(), cb)
	mustWait(t, v, id)
	f.scopes = []string{"a.v1"}
	_, cb2 := startRound(t, v, f)
	requireCallbackPage(t, serveCallback(t, v, cb2), "hold",
		`<span class="cb-name">Ąśka Test</span> is already in EVE-Cyno`,
		`<p class="cb-d">It has more permissions than this sign-in gave; nothing was changed.</p>`)
}

func TestCallbackPage_Cancelled(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	_, cb := startRound(t, v, f)
	u, _ := url.Parse("http://localhost:47811/callback?error=access_denied&state=" + url.QueryEscape(cb.Query().Get("state")))
	body := requireCallbackPage(t, serveCallback(t, v, u), "out", `<h1 class="cb-h">Sign-in cancelled</h1>`, `data-close="8000"`)
	require.NotContains(t, body, `class="cb-d"`)
}

func TestCallbackPage_FailedWithTheSSOError(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	_, cb := startRound(t, v, f)
	u, _ := url.Parse("http://localhost:47811/callback?error=invalid_scope&state=" + url.QueryEscape(cb.Query().Get("state")))
	requireCallbackPage(t, serveCallback(t, v, u), "out",
		`Sign-in failed <span class="cb-code">(invalid_scope)</span>`, `<p class="cb-d">Try again in EVE-Cyno.</p>`,
		"<title>EVE-Cyno sign-in</title>")
}

func TestCallbackPage_FailedWithACode(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	_, cb := startRound(t, v, f)
	u, _ := url.Parse("http://localhost:47811/callback?code=nope&state=" + url.QueryEscape(cb.Query().Get("state")))
	requireCallbackPage(t, serveCallback(t, v, u), "out", `Sign-in failed <span class="cb-code">(sso_error)</span>`)
}

func TestCallbackPage_FailedWithKeychainUnavailable(t *testing.T) {
	f := newFakeSSO(t)
	sec := &switchSecrets{MemorySecrets: NewMemorySecrets()}
	v, _ := newTestVault(t, f, sec)
	sec.failSet = true
	_, cb := startRound(t, v, f)
	body := requireCallbackPage(t, serveCallback(t, v, cb), "out",
		`Sign-in failed <span class="cb-code">(keychain_unavailable)</span>`, `<p class="cb-d">Try again in EVE-Cyno.</p>`,
		`data-close="8000"`, "<title>EVE-Cyno sign-in</title>")
	require.NotContains(t, body, "Ąśka Test", "no name on a failed page")
	require.NotContains(t, body, "(timeout)", "the raw code is not shown")
}

func TestCallbackPage_FailedWithTimeout(t *testing.T) {
	shortLockFloor(t, 300*time.Millisecond) // the rotation holds the lock until open(), past the floor
	f, v, _, open := heldRotation(t)
	defer open()
	_, cb := startRound(t, v, f)
	late := v.now().Add(RoundTimeout - 200*time.Millisecond)
	v.setNow(func() time.Time { return late })
	rec := serveCallback(t, v, cb)
	body := requireCallbackPage(t, rec, "out",
		`Sign-in failed`, `<p class="cb-d">The sign-in came back too late to be stored. Try again in EVE-Cyno.</p>`,
		`data-close="8000"`, "<title>EVE-Cyno sign-in</title>")
	require.NotContains(t, body, "Ąśka Test", "no name on a failed page")
}

func TestCallbackPage_WrongCharacter(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	f.charID = 90000002
	_, cb := startRoundExpect(t, v, f, 90000001)
	body := requireCallbackPage(t, serveCallback(t, v, cb), "out",
		`<h1 class="cb-h">That is not the character EVE-Cyno asked for</h1>`, `<p class="cb-d">Press Re-authorise in EVE-Cyno and pick the right one.</p>`)
	require.NotContains(t, body, f.name)
	require.NotContains(t, body, "90000002")
}

func TestCallbackPage_LinkNotActive(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	u, _ := url.Parse("http://localhost:47811/callback?code=good&state=nope")
	requireCallbackPage(t, serveCallback(t, v, u), "out",
		`<h1 class="cb-h">This sign-in link is not active any more</h1>`, `<p class="cb-d">Start again in EVE-Cyno.</p>`)
}

// A character name is EVE's text: on the page it is escaped and never runs; the title is static, so it never carries the name.
func TestCallbackPage_NameIsEscaped(t *testing.T) {
	f := newFakeSSO(t)
	f.name = `<script>alert(1)</script>`
	v, _ := newTestVault(t, f, NewMemorySecrets())
	_, cb := startRound(t, v, f)
	body := requireCallbackPage(t, serveCallback(t, v, cb), "jump",
		`<span class="cb-name">&lt;script&gt;alert(1)&lt;/script&gt;</span> added`,
		"<title>EVE-Cyno sign-in</title>")
	require.NotContains(t, body, "<script>alert(1)")
	require.NotContains(t, body[:strings.Index(body, "</title>")], "alert", "the name stays out of the title")
}

// The SSO error code comes from the redirect's query, which anyone can write: it is escaped like a name.
func TestCallbackPage_SSOErrorIsEscaped(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	_, cb := startRound(t, v, f)
	u, _ := url.Parse("http://localhost:47811/callback?error=" + url.QueryEscape(`"><img src=x onerror=alert(1)>`) +
		"&state=" + url.QueryEscape(cb.Query().Get("state")))
	body := requireCallbackPage(t, serveCallback(t, v, u), "out", `(&#34;&gt;&lt;img src=x onerror=alert(1)&gt;)`)
	require.NotContains(t, body, "<img src=x")
}

// inPage is a ship's data URI as html/template writes it in the src attribute: "+" becomes "&#43;" (the browser reads
// the same URI).
func inPage(s template.URL) string { return strings.ReplaceAll(string(s), "+", "&#43;") }

// Every ship and every kind stays under the cap; a page whose cyno goes out has no ship.
func TestCallbackPage_EveryShipUnderTheCap(t *testing.T) {
	require.Len(t, callbackShips, 5)
	kinds := []string{cbAdded, cbReauthorized, cbDuplicate, cbUnchanged, cbCancelled, cbFailed, cbWrongCharacter, cbInactive}
	for i := range callbackShips {
		for _, k := range kinds {
			page := string(mustRender(callbackResult{kind: k, name: "Vladimir Anatolyevich Kuznetsov-Orlov", code: "sso_error"}, i))
			require.Less(t, len(page), 60*1024, "ship %d, %s", i, k)
			require.Equal(t, k != cbCancelled && k != cbFailed && k != cbWrongCharacter && k != cbInactive,
				strings.Contains(page, inPage(callbackShips[i])), "ship %d, %s", i, k)
			require.Equal(t, callbackCSP, policyFor([]byte(page)), "the same style and script on every page")
		}
	}
}

// ServeHTTP picks the ship at random from the set.
func TestCallbackPage_ShipFromTheSet(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	for range 10 {
		_, cb := startRound(t, v, f)
		body := serveCallback(t, v, cb).Body.String()
		n := 0
		for _, s := range callbackShips {
			if strings.Contains(body, inPage(s)) {
				n++
			}
		}
		require.Equal(t, 1, n)
	}
}

// The plain text of each kind (HandleRedirect) is the page's message: headline, detail, then the way out.
func TestCallbackPage_Text(t *testing.T) {
	for _, c := range []struct {
		r    callbackResult
		want string
	}{
		{callbackResult{kind: cbAdded, name: "A B"}, "A B added. You can close this tab."},
		{callbackResult{kind: cbReauthorized, name: "A B"}, "A B re-authorised. You can close this tab."},
		{callbackResult{kind: cbDuplicate, name: "A B"}, "A B is already in EVE-Cyno. Press Add another character in EVE-Cyno to pick another. You can close this tab."},
		{callbackResult{kind: cbUnchanged, name: "A B"}, "A B is already in EVE-Cyno. It has more permissions than this sign-in gave; nothing was changed. You can close this tab."},
		{callbackResult{kind: cbCancelled}, "Sign-in cancelled. You can close this tab."},
		{callbackResult{kind: cbFailed, code: "timeout"}, "Sign-in failed. The sign-in came back too late to be stored. Try again in EVE-Cyno. You can close this tab."},
		{callbackResult{kind: cbWrongCharacter}, "That is not the character EVE-Cyno asked for. Press Re-authorise in EVE-Cyno and pick the right one. You can close this tab."},
		{callbackResult{kind: cbInactive}, "This sign-in link is not active any more. Start again in EVE-Cyno. You can close this tab."},
	} {
		require.Equal(t, c.want, c.r.text())
	}
}

// The port is verbatim: the template's style and script are the board's cb-page-style and cb-page-script blocks, its
// beacon and mark are a board frame's, and the ships are the board's ship set.
func TestCallbackPage_MatchesTheBoard(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "docs", "open_design_sync", "desktop-sso-callback-html-2026-11-07.html"))
	require.NoError(t, err)
	board := string(raw)
	require.True(t, strings.HasPrefix(board, "<!-- source: claude-design-artifact design-system version "))
	block := func(re, s string) string {
		t.Helper()
		m := regexp.MustCompile(`(?s)` + re).FindStringSubmatch(s)
		require.NotNil(t, m, re)
		return m[1]
	}
	require.Equal(t, block(`<style id="cb-page-style">(.*?)</style>`, board), block(`<style>(.*?)</style>`, callbackHTML))
	require.Equal(t, block(`<script type="text/plain" id="cb-page-script">(.*?)</script>`, board), block(`<script>(.*?)</script>`, callbackHTML))
	for _, re := range []string{`(<div class="cb-stage" aria-hidden="true"><div class="cb-beacon">.*?</div>)`, `(<svg class="cb-mark".*?</svg>)`,
		`(<div class="cb-ship"><i class="cb-trail"></i><i class="cb-ball"></i><img alt="" src=")`, `(<p class="cb-close">You can close this tab.</p></div><footer class="cb-legal" role="contentinfo">.*?</footer></main>)`} {
		require.Equal(t, block(re, board), block(re, callbackHTML))
	}
	for i, s := range callbackShips {
		require.Contains(t, board, `<figure class="sso-ship"><img alt="" src="`+string(s)+`">`, "ship %d", i)
	}
}

// With CALLBACK_PAGE_DUMP set to a directory, writes one page per kind there, for a look in a browser.
func TestCallbackPage_Dump(t *testing.T) {
	dir := os.Getenv("CALLBACK_PAGE_DUMP")
	if dir == "" {
		t.Skip("set CALLBACK_PAGE_DUMP to a directory to write the pages")
	}
	for i, r := range []callbackResult{
		{kind: cbAdded, name: "Ąśka Test"}, {kind: cbReauthorized, name: "Ąśka Test"}, {kind: cbDuplicate, name: "Ąśka Test"},
		{kind: cbUnchanged, name: "Ąśka Test"}, {kind: cbCancelled}, {kind: cbFailed, code: "timeout"}, {kind: cbWrongCharacter},
		{kind: cbInactive}, {kind: cbAdded, name: `<script>alert(1)</script>`},
	} {
		name := r.kind
		if i == 8 {
			name = "added-injection"
		}
		require.NoError(t, os.WriteFile(filepath.Join(dir, name+".html"), mustRender(r, i%len(callbackShips)), 0o644))
	}
	require.NoError(t, os.WriteFile(filepath.Join(dir, "csp.txt"), []byte(callbackCSP), 0o644))
}

func TestCallbackPage_OtherPathIsNotFound(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	u, _ := url.Parse("http://localhost:47811/other")
	require.Equal(t, http.StatusNotFound, serveCallback(t, v, u).Code)
}
