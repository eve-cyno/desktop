//go:build livetest

// Opt-in LOCAL measurement, no network beyond loopback: the size and time of an esi.get answer carrying a 1000-entry
// asset page and of esi.lookup answers (1000 names, and 5000 names as one body) over cynod's stdio JSON-RPC, with a
// loopback httptest server as the upstream ESI. Run it through host/src/livetest-esi.ts. Output lines:
//
//	IPC <case> run=<i> bytes=<response line bytes> ms=<wall time of the call> upstream=<upstream body bytes>
//
// and, when EVE_CYNO_LIVETEST_DUMP names a directory, the last response line of each case as <case>.json there (the
// script times the host-side JSON parse on it).
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/broker"
	"github.com/eve-cyno/desktop/cynod/internal/vault"
)

const scopeAssets = "esi-assets.read_assets.v1"

type assetTokens struct{}

func (assetTokens) AccessToken(context.Context, int64) (string, []string, error) {
	return "tok", []string{scopeAssets}, nil
}

// assetPage is n realistic asset rows (a mix of hangar items, ships in space, containers, blueprint copies).
func assetPage(n int) []byte {
	flags := []string{"Hangar", "Cargo", "DroneBay", "Unlocked", "AutoFit", "HiSlot0", "FleetHangar"}
	rows := make([]map[string]any, n)
	for i := range rows {
		r := map[string]any{
			"item_id": 1040000000000 + int64(i)*7919, "type_id": 587 + (i*37)%40000, "location_id": 60003760 + int64(i%25),
			"location_flag": flags[i%len(flags)], "location_type": "station", "quantity": 1 + (i*13)%5000, "is_singleton": i%9 == 0,
		}
		if i%11 == 0 {
			r["is_blueprint_copy"] = true
		}
		if i%40 == 0 {
			r["location_type"], r["location_id"] = "item", 1040000000000+int64(i/40)*7919
		}
		rows[i] = r
	}
	b, _ := json.Marshal(rows)
	return b
}

// nameRows is n universe/names rows with realistic names (type, system, station, character and corporation names).
func nameRows(n int) []byte {
	cats := []string{"inventory_type", "solar_system", "station", "character", "corporation"}
	names := []string{"Large Shield Extender II", "Jita", "Jita IV - Moon 4 - Caldari Navy Assembly Plant", "Bythlak", "Eve University"}
	rows := make([]map[string]any, n)
	for i := range rows {
		rows[i] = map[string]any{"category": cats[i%5], "id": 10000000 + i*131, "name": fmt.Sprintf("%s %d", names[i%5], i)}
	}
	b, _ := json.Marshal(rows)
	return b
}

// bigRig is serveWith over a fake ESI, read through a reader with no 64 KiB line limit (rig's Scanner has one).
type bigRig struct {
	t    *testing.T
	in   io.WriteCloser
	out  *bufio.Reader
	next int64
}

func (r *bigRig) call(method string, params any) (line []byte, elapsed time.Duration) {
	r.next++
	b, err := json.Marshal(map[string]any{"id": r.next, "method": method, "params": params})
	require.NoError(r.t, err)
	start := time.Now()
	_, err = r.in.Write(append(b, '\n'))
	require.NoError(r.t, err)
	for {
		l, err := r.out.ReadBytes('\n')
		require.NoError(r.t, err)
		var m struct {
			ID *int64 `json:"id"`
		}
		if json.Unmarshal(l, &m) == nil && m.ID != nil && *m.ID == r.next {
			return l, time.Since(start)
		}
	}
}

func median(d []time.Duration) time.Duration {
	s := append([]time.Duration(nil), d...)
	for i := range s {
		for j := i + 1; j < len(s); j++ {
			if s[j] < s[i] {
				s[i], s[j] = s[j], s[i]
			}
		}
	}
	return s[len(s)/2]
}

func TestLiveIPC_AssetPageAndLookupSize(t *testing.T) {
	if os.Getenv("EVE_CYNO_LIVETEST_ESI") != "1" {
		t.Skip("set EVE_CYNO_LIVETEST_ESI=1 (run through host/src/livetest-esi.ts)")
	}
	var lookupRows atomic.Int32
	lookupRows.Store(1000)
	var upstreamBytes atomic.Int64
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body []byte
		switch {
		case strings.HasSuffix(r.URL.Path, "/assets"):
			w.Header().Set("X-Pages", "3")
			body = assetPage(1000)
		case r.URL.Path == "/universe/names":
			_, _ = io.Copy(io.Discard, r.Body)
			body = nameRows(int(lookupRows.Load()))
		default:
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Expires", time.Now().Add(time.Hour).UTC().Format(http.TimeFormat))
		upstreamBytes.Store(int64(len(body)))
		_, _ = w.Write(body)
	}))
	defer up.Close()

	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	d := deps(vault.NewMemorySecrets())
	d.newBroker = func(_ broker.TokenSource, opts ...broker.Option) (*broker.Broker, error) {
		return broker.New(assetTokens{}, up.URL, opts...)
	}
	d.in, d.out = inR, outW
	cfg := appConfig{ClientID: "test-client", DataDir: t.TempDir(), LogsDir: t.TempDir(), KeychainService: "eve-cyno-desktop-test-run", AppID: "dev.test"}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- serveWith(ctx, cfg, d); outW.Close() }()
	t.Cleanup(func() { cancel(); inW.Close(); <-done })
	r := &bigRig{t: t, in: inW, out: bufio.NewReaderSize(outR, 1<<20)}

	const runs = 5
	granted := []string{scopeAssets}
	base := map[string]any{"pluginId": "dev.eve-cyno.livetest", "pluginVersion": "0.0.0", "granted": granted}
	with := func(extra map[string]any) map[string]any {
		m := map[string]any{}
		for k, v := range base {
			m[k] = v
		}
		for k, v := range extra {
			m[k] = v
		}
		return m
	}
	ids := func(n int) []int64 {
		out := make([]int64, n)
		for i := range out {
			out[i] = int64(10000000 + i*131)
		}
		return out
	}
	dump := os.Getenv("EVE_CYNO_LIVETEST_DUMP")
	measure := func(name string, wantRows int, method string, mk func(i int) map[string]any) {
		var ds []time.Duration
		var last []byte
		for i := 0; i < runs; i++ {
			line, el := r.call(method, mk(i))
			require.NotContains(t, string(line[:min(len(line), 200)]), `"error"`, "%s: %s", name, line[:min(len(line), 300)])
			ds = append(ds, el)
			last = line
			t.Logf("IPC %s run=%d bytes=%d ms=%.2f upstream=%d", name, i, len(line), float64(el.Microseconds())/1000, upstreamBytes.Load())
		}
		t.Logf("IPC %s MEDIAN rows=%d bytes=%d ms=%.2f", name, wantRows, len(last), float64(median(ds).Microseconds())/1000)
		if dump != "" {
			require.NoError(t, os.WriteFile(filepath.Join(dump, name+".json"), last, 0o600))
		}
	}
	// A distinct character per run: the response cache would answer a repeat without a request.
	measure("assets_page_1000", 1000, "esi.get", func(i int) map[string]any {
		c := int64(90000001 + i)
		return with(map[string]any{"characterId": c, "path": "/characters/" + strconv.FormatInt(c, 10) + "/assets", "query": map[string]any{"page": 1}})
	})
	lookup := func(n int) func(int) map[string]any {
		return func(i int) map[string]any {
			return with(map[string]any{"kind": "universe_names", "ids": ids(n)})
		}
	}
	lookupRows.Store(1000)
	measure("lookup_names_1000", 1000, "esi.lookup", lookup(1000))
	// What one body of 5000 names would be: the fake upstream answers 5000 rows to a call of 1000 ids (a real call is capped).
	lookupRows.Store(5000)
	measure("lookup_names_5000_one_body", 5000, "esi.lookup", lookup(1000))
	lookupRows.Store(1000)
	// Five capped calls in a row, as a plugin would page 5000 names.
	var five []time.Duration
	var fiveBytes int
	for i := 0; i < runs; i++ {
		start := time.Now()
		fiveBytes = 0
		for k := 0; k < 5; k++ {
			// A fresh plugin id per run: one plugin's rate share (public bucket) is smaller than the 25 calls made so far.
			m := lookup(1000)(i)
			m["pluginId"] = "dev.eve-cyno.livetest" + string(rune('a'+i))
			line, _ := r.call("esi.lookup", m)
			require.NotContains(t, string(line[:min(len(line), 200)]), `"error"`, "5x1000: %s", line[:min(len(line), 300)])
			fiveBytes += len(line)
		}
		five = append(five, time.Since(start))
	}
	t.Logf("IPC lookup_names_5x1000 MEDIAN rows=5000 bytes=%d ms=%.2f", fiveBytes, float64(median(five).Microseconds())/1000)
}
