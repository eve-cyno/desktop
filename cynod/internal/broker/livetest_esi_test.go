//go:build livetest

// Opt-in live check of the real ESI: ONE public, unauthenticated request. It is not part of the default gate (the build
// tag) and it refuses to run without EVE_CYNO_LIVETEST_ESI=1; run it through host/src/livetest-esi.ts
// (npm --prefix host run livetest:esi).
//
// It sends GET /status through Broker.Get (the code a plugin call runs) with the default compatibility date and the
// broker's real User-Agent, and prints which of Expires, Cache-Control, Date, ETag, Last-Modified and X-Pages the answer
// carries and the expiresAt the broker computes from them. A transport wrapper counts the requests and refuses a second
// one, so nothing here can send more than one. No token, no account, no character.
package broker

import (
	"context"
	"errors"
	"net/http"
	"os"
	"sort"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"eve-cyno.dev/go/data/esi"
	"github.com/stretchr/testify/require"
)

// onceTransport lets exactly one request through and records both sides of it.
type onceTransport struct {
	sent    atomic.Int32
	reqUA   string
	reqDate string
	resp    http.Header
	status  int
}

func (o *onceTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if o.sent.Add(1) > 1 {
		return nil, errors.New("livetest: a second request is refused")
	}
	o.reqUA, o.reqDate = r.Header.Get("User-Agent"), r.Header.Get("X-Compatibility-Date")
	resp, err := http.DefaultTransport.RoundTrip(r)
	if err == nil {
		o.resp, o.status = resp.Header.Clone(), resp.StatusCode
	}
	return resp, err
}

func TestLiveESI_PublicStatusHeaders(t *testing.T) {
	if os.Getenv("EVE_CYNO_LIVETEST_ESI") != "1" {
		t.Skip("set EVE_CYNO_LIVETEST_ESI=1 to send the one public request")
	}
	b, err := New(nil, "", WithHostVersion("livetest"))
	require.NoError(t, err)
	tr := &onceTransport{}
	// Same configuration as New, plus the counting transport (New has no transport option).
	c, err := esi.New(esi.Config{MaxConcurrent: maxConcurrent, Version: "desktop-livetest", Contact: "eve:Bythlak",
		HTTPClient: &http.Client{Transport: tr, Timeout: 30 * time.Second}})
	require.NoError(t, err)
	b.client = c

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	res, err := b.Get(ctx, GetParams{Path: "/status", PluginID: "dev.eve-cyno.livetest", PluginVersion: "0.0.0"}, nil)
	require.NoError(t, err)
	require.EqualValues(t, 1, tr.sent.Load(), "exactly one request")

	t.Logf("LIVE date=%s", time.Now().UTC().Format(time.RFC3339))
	t.Logf("LIVE request User-Agent=%q X-Compatibility-Date=%q", tr.reqUA, tr.reqDate)
	t.Logf("LIVE status=%d bodyBytes=%d", tr.status, len(res.Body))
	for _, h := range []string{"Expires", "Cache-Control", "Date", "ETag", "Last-Modified", "X-Pages"} {
		if v := tr.resp.Values(h); len(v) > 0 {
			t.Logf("LIVE header %s=%q", h, strings.Join(v, ", "))
		} else {
			t.Logf("LIVE header %s=<absent>", h)
		}
	}
	names := make([]string, 0, len(tr.resp))
	for k := range tr.resp {
		names = append(names, k)
	}
	sort.Strings(names)
	t.Logf("LIVE all response header names: %s", strings.Join(names, ", "))
	if res.ExpiresAt != nil {
		t.Logf("LIVE broker expiresAt=%d (%s)", *res.ExpiresAt, time.UnixMilli(*res.ExpiresAt).UTC().Format(time.RFC3339))
	} else {
		t.Logf("LIVE broker expiresAt=null")
	}
	t.Logf("LIVE broker lastModified=%v etag=%v pages=%v fromCache=%v", res.LastModified != nil, res.ETag != nil, res.Pages != nil, res.FromCache)
}
