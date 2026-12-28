package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
	"github.com/eve-cyno/desktop/cynod/internal/gamelog"
	"github.com/eve-cyno/desktop/cynod/internal/logs"
	"github.com/eve-cyno/desktop/cynod/internal/rpc"
)

// rpcHarness serves registerLogs over a pipe so a test can make several calls and read the events in between.
type rpcHarness struct {
	t    *testing.T
	w    *io.PipeWriter
	out  *lockedBuf
	next int
	root string
	log  string // the session file
}

func newLogsHarness(t *testing.T, preLines ...string) *rpcHarness {
	t.Helper()
	root := t.TempDir()
	dir := filepath.Join(root, "Gamelogs")
	require.NoError(t, os.MkdirAll(dir, 0o755))
	p := filepath.Join(dir, "20261016_120000_90000001.txt")
	hdr := "------------------------------------------------------------\r\n  Gamelog\r\n  Listener: Test Pilot\r\n" +
		"  Session Started: 2026.10.16 12:00:00\r\n------------------------------------------------------------\r\n"
	for _, l := range preLines {
		hdr += l + "\r\n"
	}
	require.NoError(t, os.WriteFile(p, []byte(hdr), 0o644))

	ctx, cancel := context.WithCancel(context.Background())
	out := &lockedBuf{}
	srv := rpc.NewServer(out)
	locate := func() []gamelog.Root { return []gamelog.Root{{Path: root, Gamelogs: true}} }
	registerLogs(ctx, srv, locate, func(int64) bool { return false })
	pr, pw := io.Pipe()
	done := make(chan struct{})
	go func() { defer close(done); _ = srv.Serve(ctx, pr) }()
	t.Cleanup(func() {
		_, _ = (&rpcHarness{w: pw, out: out}).raw(`{"id":9999,"method":"logs.stream","params":{"lines":false,"events":false}}`)
		cancel()
		_ = pw.Close()
		<-done
	})
	return &rpcHarness{t: t, w: pw, out: out, root: root, log: p, next: 1}
}

func (h *rpcHarness) raw(line string) (int, error) { return h.w.Write([]byte(line + "\n")) }

// call sends one request and waits for its response.
func (h *rpcHarness) call(method string, params any) (result any, code string) {
	h.t.Helper()
	id := h.next
	h.next++
	req := map[string]any{"id": id, "method": method}
	if params != nil {
		req["params"] = params
	}
	b, err := json.Marshal(req)
	require.NoError(h.t, err)
	_, err = h.raw(string(b))
	require.NoError(h.t, err)
	var got map[string]any
	require.Eventually(h.t, func() bool {
		for _, m := range h.lines() {
			if v, ok := m["id"].(float64); ok && int(v) == id {
				got = m
				return true
			}
		}
		return false
	}, 10*time.Second, 5*time.Millisecond)
	if e, ok := got["error"].(map[string]any); ok {
		return nil, e["code"].(string)
	}
	return got["result"], ""
}

func (h *rpcHarness) lines() []map[string]any {
	var out []map[string]any
	sc := bufio.NewScanner(strings.NewReader(h.out.String()))
	sc.Buffer(make([]byte, 1<<20), 8<<20)
	for sc.Scan() {
		var m map[string]any
		if json.Unmarshal(sc.Bytes(), &m) == nil {
			out = append(out, m)
		}
	}
	return out
}

// events returns the data of every event of that name, in order.
func (h *rpcHarness) events(name string) []map[string]any {
	var out []map[string]any
	for _, m := range h.lines() {
		if m["event"] == name {
			d, _ := m["data"].(map[string]any)
			out = append(out, d)
		}
	}
	return out
}

// order returns the names of the gamelog.* events in the order they were written.
func (h *rpcHarness) order() []string {
	var out []string
	for _, m := range h.lines() {
		if n, ok := m["event"].(string); ok && strings.HasPrefix(n, "gamelog.") {
			out = append(out, n)
		}
	}
	return out
}

func (h *rpcHarness) stream(lines, events bool) {
	h.t.Helper()
	res, code := h.call("logs.stream", map[string]any{"lines": lines, "events": events})
	require.Empty(h.t, code)
	require.Equal(h.t, true, res)
	time.Sleep(700 * time.Millisecond) // the tailer's first poll (200 ms) takes the end of the file; later lines are live
}

func (h *rpcHarness) append(lines ...string) {
	h.t.Helper()
	f, err := os.OpenFile(h.log, os.O_APPEND|os.O_WRONLY, 0)
	require.NoError(h.t, err)
	_, err = f.WriteString(strings.Join(lines, "\r\n") + "\r\n")
	require.NoError(h.t, err)
	require.NoError(h.t, f.Close())
}

func mine(sec, units int) string {
	return fmt.Sprintf("[ 2026.10.16 12:00:%02d ] (mining) You mined <b>%d</b> units of <b>Veldspar</b>", sec, units)
}

func (h *rpcHarness) waitCount(name string, n int) {
	h.t.Helper()
	require.Eventually(h.t, func() bool { return len(h.events(name)) >= n }, 5*time.Second, 10*time.Millisecond, name)
}

func (h *rpcHarness) settle() { time.Sleep(500 * time.Millisecond) }

func TestLogsStreamRPC(t *testing.T) {
	h := newLogsHarness(t)

	h.stream(true, false)
	h.append(mine(1, 11))
	h.waitCount("gamelog.line", 1)
	h.settle()
	require.Empty(t, h.events("gamelog.event"), "lines on, events off")

	h.stream(false, true) // replaces the set
	h.append(mine(2, 12))
	h.waitCount("gamelog.event", 1)
	h.settle()
	require.Len(t, h.events("gamelog.line"), 1, "lines went off")
	ev := h.events("gamelog.event")[0]
	require.Equal(t, "MiningYield", ev["kind"])
	require.EqualValues(t, 12, ev["amount"])

	h.stream(true, true)
	h.append(mine(3, 13))
	h.waitCount("gamelog.line", 2)
	h.waitCount("gamelog.event", 2)

	h.stream(false, false)
	h.append(mine(4, 14))
	h.settle()
	require.Len(t, h.events("gamelog.line"), 2)
	require.Len(t, h.events("gamelog.event"), 2)
}

func TestLogsSubscribeKeepsEvents(t *testing.T) {
	h := newLogsHarness(t)
	h.stream(false, true)
	res, code := h.call("logs.subscribe", map[string]any{"kind": "gamelog"})
	require.Empty(t, code)
	require.Equal(t, true, res)
	h.append(mine(1, 21))
	h.waitCount("gamelog.line", 1)
	h.waitCount("gamelog.event", 1)

	// the 1.0 path alone: lines on, no events
	h2 := newLogsHarness(t)
	_, code = h2.call("logs.subscribe", nil)
	require.Empty(t, code)
	time.Sleep(700 * time.Millisecond)
	h2.append(mine(1, 22))
	h2.waitCount("gamelog.line", 1)
	h2.settle()
	require.Empty(t, h2.events("gamelog.event"))
}

func TestGamelogReplayRPC(t *testing.T) {
	h := newLogsHarness(t, mine(1, 31), mine(2, 32), mine(3, 33))

	_, code := h.call("gamelog.replay", map[string]any{"replayId": "x"})
	require.Equal(t, apperr.BadParams, code)
	_, code = h.call("gamelog.replay", map[string]any{"replayId": "0123456789ABCDEF0123"})
	require.Equal(t, apperr.BadParams, code, "upper case is not an id")
	_, code = h.call("gamelog.replay", nil)
	require.Equal(t, apperr.BadParams, code)
	_, code = h.call("gamelog.replay", map[string]any{"replayId": "0123456789abcdef"})
	require.Equal(t, apperr.Unsupported, code, "off")

	h.stream(false, true)
	res, code := h.call("gamelog.replay", map[string]any{"replayId": "0123456789abcdef"})
	require.Empty(t, code)
	require.Equal(t, map[string]any{"folders": float64(1)}, res)
	h.waitCount("gamelog.replayEnd", 1)

	cut := h.events("gamelog.replayCut")
	require.Len(t, cut, 1)
	require.Equal(t, "0123456789abcdef", cut[0]["replayId"])
	require.EqualValues(t, 0, cut[0]["f"])
	evs := h.events("gamelog.replayEvents")
	require.Len(t, evs, 1)
	require.Equal(t, "0123456789abcdef", evs[0]["replayId"])
	require.Len(t, evs[0]["events"], 3)
	require.Equal(t, "0123456789abcdef", h.events("gamelog.replayEnd")[0]["replayId"])
	require.Equal(t, []string{"gamelog.replayCut", "gamelog.replayEvents", "gamelog.replayEnd"}, h.order())
}

func TestGamelogCharactersRPC(t *testing.T) {
	h := newLogsHarness(t)
	res, code := h.call("gamelog.characters", nil)
	require.Empty(t, code)
	require.Equal(t, []any{}, res, "an empty list, not null")

	h.stream(true, false)
	h.append(mine(1, 41), "[ 2026.10.16 12:00:02 ] (combat) something the parser does not know")
	require.Eventually(t, func() bool {
		res, _ := h.call("gamelog.characters", nil)
		l, _ := res.([]any)
		return len(l) == 1
	}, 5*time.Second, 50*time.Millisecond)
	res, _ = h.call("gamelog.characters", nil)
	c := res.([]any)[0].(map[string]any)
	require.EqualValues(t, 90000001, c["characterId"])
	require.Contains(t, c, "parsedShare")
	require.Contains(t, c, "eventLines")
	require.Contains(t, c, "lastLineAt")
}

// A Sink that blocks on a slow socket would block Stream.Set; the RPC sink queues and a writer goroutine emits.
func TestRPCSinkQueuesAndKeepsReplayOrder(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	release := make(chan struct{})
	var mu sync.Mutex
	var got []string
	emit := func(name string, _ any) {
		<-release
		mu.Lock()
		got = append(got, name)
		mu.Unlock()
	}
	s := newRPCSink(ctx, emit, 8)

	done := make(chan struct{})
	go func() {
		defer close(done)
		s.ReplayCut("r", 0)
		for i := 0; i < 1000; i++ {
			s.Line(logs.Line{Text: "x"})
			s.Event(gamelog.WireEvent{Kind: "MiningYield"})
		}
		s.ReplayEvents("r", 0, []gamelog.WireEvent{{Kind: "MiningYield"}})
		s.ReplayEnd("r")
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("the sink blocked on a stuck writer")
	}
	require.Greater(t, s.Dropped(), uint64(1900), "live items past the bound are dropped and counted")

	close(release)
	require.Eventually(t, func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(got) > 0 && got[len(got)-1] == "gamelog.replayEnd"
	},
		2*time.Second, 5*time.Millisecond)
	mu.Lock()
	defer mu.Unlock()
	require.Equal(t, "gamelog.replayCut", got[0])
	require.Equal(t, "gamelog.replayEvents", got[len(got)-2], "replay items are never dropped, and keep their order")
	// the writer may already hold one batch of up to max items while the queue refills to max
	require.LessOrEqual(t, len(got), 2*8+4, "the bound held")
}

func TestLogsEventsCLINoNames(t *testing.T) {
	dir := filepath.Join("..", "..", "internal", "gamelog", "testdata", "Gamelogs")
	files, err := filepath.Glob(filepath.Join(dir, "*.txt"))
	require.NoError(t, err)
	require.NotEmpty(t, files)

	var all []string // every raw line with its listener
	listeners := map[string]bool{}
	tail := func(_ context.Context, emit func(logs.Line)) error {
		for _, f := range files {
			b, err := os.ReadFile(f)
			require.NoError(t, err)
			listener := ""
			for _, l := range strings.Split(string(b), "\n") {
				l = strings.TrimRight(l, "\r")
				if strings.HasPrefix(strings.TrimSpace(l), "Listener:") {
					listener = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(l), "Listener:"))
					listeners[listener] = true
				}
				if strings.HasPrefix(l, "[") {
					all = append(all, l)
					emit(logs.Line{Character: listener, Text: l})
				}
			}
		}
		return nil
	}
	var out bytes.Buffer
	require.NoError(t, runLogsEvents(context.Background(), tail, &out))
	text := out.String()
	require.Contains(t, text, "MiningYield")
	require.NotEmpty(t, listeners)
	for n := range listeners {
		require.NotContains(t, text, n)
		require.NotContains(t, text, strings.Fields(n)[0]) // not even the first name
	}
	p := gamelog.NewEnglishParser()
	seen := 0
	for _, l := range all {
		if ev, ok := p.Parse(l); ok && ev.Entity != "" {
			seen++
			require.NotContains(t, text, ev.Entity)
		}
	}
	require.Greater(t, seen, 0, "the fixtures do carry entities")
	require.NotContains(t, text, "/")
	require.NotContains(t, text, string(filepath.Separator))
	require.NotContains(t, text, "testdata")
}

func TestChatRPC(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, gamelog.ChatlogsDir)
	require.NoError(t, os.MkdirAll(dir, 0o755))
	at := time.Now().UTC().Truncate(time.Second) // a line older than the run is dropped, so this one is written now
	p := filepath.Join(dir, "Test Intel_"+at.Format("20060102_150405")+"_90000001.txt")
	u16 := func(s string) []byte {
		out := []byte{0xFF, 0xFE}
		for _, r := range s {
			out = append(out, byte(r), byte(r>>8))
		}
		return out
	}
	write := func(s string) {
		f, err := os.OpenFile(p, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
		require.NoError(t, err)
		_, err = f.Write(u16(s))
		require.NoError(t, err)
		require.NoError(t, f.Close())
	}
	write("\r\n  Channel Name:    Test Intel\r\n  Listener:        Test Pilot Alpha\r\n  Session started: " + at.Format("2006.01.02 15:04:05") + "\r\n")

	ctx, cancel := context.WithCancel(context.Background())
	out := &lockedBuf{}
	srv := rpc.NewServer(out)
	registerChat(ctx, srv, func() []gamelog.Root { return []gamelog.Root{{Path: root, Chatlogs: true}} })
	pr, pw := io.Pipe()
	done := make(chan struct{})
	go func() { defer close(done); _ = srv.Serve(ctx, pr) }()
	h := &rpcHarness{t: t, w: pw, out: out, next: 1}
	t.Cleanup(func() {
		_, _ = h.raw(`{"id":9999,"method":"chat.stream","params":{"channels":[]}}`)
		cancel()
		_ = pw.Close()
		<-done
	})

	got, code := h.call("chat.channels", map[string]any{})
	require.Empty(t, code)
	require.Equal(t, []any{"Test Intel"}, got)

	_, code = h.call("chat.stream", map[string]any{"channels": []string{"Test Intel"}})
	require.Empty(t, code)
	h.settle()
	write("[ " + at.Format("2006.01.02 15:04:05") + " ] Test Pilot Bravo > G95F-H +3\r\n")
	h.waitCount("chat.line", 1)
	ev := h.events("chat.line")[0]
	require.Equal(t, map[string]any{"channel": "Test Intel", "at": float64(at.UnixMilli()), "speaker": "Test Pilot Bravo", "text": "G95F-H +3"}, ev)

	state, code := h.call("chat.state", map[string]any{})
	require.Empty(t, code)
	list := state.([]any)
	require.Len(t, list, 1)
	row := list[0].(map[string]any)
	require.Equal(t, "Test Intel", row["channel"])
	require.Equal(t, ev["at"], row["lastLineAt"])
	require.Contains(t, row, "following")

	_, code = h.call("chat.stream", map[string]any{"channels": []string{""}})
	require.Equal(t, "bad_params", code)
	many := make([]string, 1025)
	for i := range many {
		many[i] = fmt.Sprint("channel ", i)
	}
	_, code = h.call("chat.stream", map[string]any{"channels": many})
	require.Equal(t, "bad_params", code)
	_, code = h.call("chat.stream", map[string]any{"channels": many[:33]})
	require.Empty(t, code, "the union of two plugins can hold more than one plugin's 32 picks")
	_, code = h.call("chat.stream", map[string]any{"channels": []string{strings.Repeat("я", 101)}})
	require.Equal(t, "bad_params", code)
	_, code = h.call("chat.stream", map[string]any{"channels": []string{strings.Repeat("я", 100)}})
	require.Empty(t, code, "characters count, not bytes")
}
