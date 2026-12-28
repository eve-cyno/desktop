package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/engine"
)

const wait = 60 * time.Second

// recorder collects the callbacks of a bridge.
type recorder struct {
	mu     sync.Mutex
	events []string
	fatal  []string
}

func (r *recorder) onEvent(l string) { r.mu.Lock(); r.events = append(r.events, l); r.mu.Unlock() }
func (r *recorder) onFatal(s string) { r.mu.Lock(); r.fatal = append(r.fatal, s); r.mu.Unlock() }
func (r *recorder) snapshot() (ev, fa []string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]string(nil), r.events...), append([]string(nil), r.fatal...)
}

// fakeRun is an engine stand-in: it emits engine.ready, records every input line in order and answers each with its id.
// A line "HOLD" is answered only after release is closed; "BADJSON" is answered like the engine's own invalid-JSON line.
func fakeRun(seen *[]string, mu *sync.Mutex, release chan struct{}) RunFunc {
	return func(ctx context.Context, in io.Reader, out io.Writer) error {
		_, _ = io.WriteString(out, `{"event":"engine.ready","data":{"protocol":1}}`+"\n")
		sc := bufio.NewScanner(in)
		sc.Buffer(make([]byte, 1<<20), 1<<24)
		for sc.Scan() {
			l := sc.Text()
			mu.Lock()
			*seen = append(*seen, l)
			mu.Unlock()
			var req struct {
				ID     int64  `json:"id"`
				Method string `json:"method"`
			}
			if json.Unmarshal([]byte(l), &req) != nil {
				_, _ = io.WriteString(out, `{"id":0,"error":{"code":"bad_params","message":"invalid JSON"}}`+"\n")
				continue
			}
			if req.Method == "note" { // an event in the middle of traffic
				_, _ = io.WriteString(out, `{"event":"engine.note","data":{}}`+"\n")
			}
			if req.Method == "hold" && release != nil {
				<-release
			}
			_, _ = fmt.Fprintf(out, `{"id":%d,"result":"ok"}`+"\n", req.ID)
		}
		return nil
	}
}

func newFake(t *testing.T, release chan struct{}) (*Bridge, *recorder, *[]string, *sync.Mutex) {
	t.Helper()
	var seen []string
	var mu sync.Mutex
	rec := &recorder{}
	b := NewBridge(fakeRun(&seen, &mu, release), rec.onEvent, rec.onFatal)
	b.Start()
	t.Cleanup(b.Close)
	select {
	case <-b.Ready():
	case <-time.After(wait):
		t.Fatal("no engine.ready")
	}
	return b, rec, &seen, &mu
}

func TestOrderedWriterWritesInSubmissionOrder(t *testing.T) {
	var buf bytes.Buffer
	var mu sync.Mutex
	w := newOrderedWriter(writerFunc(func(p []byte) (int, error) { mu.Lock(); defer mu.Unlock(); return buf.Write(p) }))
	for i := range 1000 {
		w.Push(fmt.Sprintf("line-%04d", i))
	}
	w.Close() // drains first
	mu.Lock()
	defer mu.Unlock()
	lines := strings.Split(strings.TrimSuffix(buf.String(), "\n"), "\n")
	require.Len(t, lines, 1000)
	for i, l := range lines {
		require.Equal(t, fmt.Sprintf("line-%04d", i), l)
	}
}

type writerFunc func(p []byte) (int, error)

func (f writerFunc) Write(p []byte) (int, error) { return f(p) }

func TestSequentialRequestsReachEngineInOrder(t *testing.T) {
	b, _, seen, mu := newFake(t, nil)
	for i := 1; i <= 200; i++ {
		got, err := b.Handle(fmt.Sprintf(`{"id":%d,"method":"x","params":{}}`, i))
		require.NoError(t, err)
		require.Equal(t, fmt.Sprintf(`{"id":%d,"result":"ok"}`, i), got)
	}
	mu.Lock()
	defer mu.Unlock()
	require.Len(t, *seen, 200)
	for i, l := range *seen {
		require.Equal(t, fmt.Sprintf(`{"id":%d,"method":"x","params":{}}`, i+1), l)
	}
}

func TestSecondSubmissionWhileInFlightIsBusy(t *testing.T) {
	release := make(chan struct{})
	b, _, _, _ := newFake(t, release)
	p, err := b.Submit(`{"id":1,"method":"hold","params":{}}`)
	require.NoError(t, err)
	_, err = b.Submit(`{"id":2,"method":"x","params":{}}`)
	require.ErrorIs(t, err, ErrBusy)
	close(release)
	got, err := p.Wait()
	require.NoError(t, err)
	require.Equal(t, `{"id":1,"result":"ok"}`, got)
	// the slot is free again
	got, err = b.Handle(`{"id":3,"method":"x","params":{}}`)
	require.NoError(t, err)
	require.Equal(t, `{"id":3,"result":"ok"}`, got)
}

func TestEventsGoToTheEventCallbackNotTheSlot(t *testing.T) {
	b, rec, _, _ := newFake(t, nil)
	got, err := b.Handle(`{"id":7,"method":"note","params":{}}`)
	require.NoError(t, err)
	require.Equal(t, `{"id":7,"result":"ok"}`, got)
	ev, _ := rec.snapshot()
	require.Equal(t, []string{
		`{"event":"engine.ready","data":{"protocol":1}}`,
		`{"event":"engine.note","data":{}}`,
	}, ev)
}

func TestCancelIsAnsweredLocallyAndNeverForwarded(t *testing.T) {
	b, _, seen, mu := newFake(t, nil)
	got, err := b.Handle(`{"id":0,"method":"$/cancel","params":{"id":5}}`)
	require.NoError(t, err)
	require.JSONEq(t, `{"id":0,"error":{"code":"not_permitted","message":"$/cancel is not supported: terminate the Worker instead"}}`, got)
	mu.Lock()
	require.Empty(t, *seen)
	mu.Unlock()
	// the slot stays free
	_, err = b.Handle(`{"id":1,"method":"x","params":{}}`)
	require.NoError(t, err)
}

func TestInvalidJSONGetsTheEnginesAnswer(t *testing.T) {
	b, _, _, _ := newFake(t, nil)
	got, err := b.Handle(`{not json`)
	require.NoError(t, err)
	require.Equal(t, `{"id":0,"error":{"code":"bad_params","message":"invalid JSON"}}`, got)
	got, err = b.Handle(`{"id":2,"method":"x","params":{}}`)
	require.NoError(t, err)
	require.Equal(t, `{"id":2,"result":"ok"}`, got)
}

func TestLineWithNewlineIsRefusedAndNeverWritten(t *testing.T) {
	b, _, seen, mu := newFake(t, nil)
	_, err := b.Submit("{\"id\":1}\n{\"id\":2}")
	require.ErrorIs(t, err, ErrBadLine)
	mu.Lock()
	require.Empty(t, *seen)
	mu.Unlock()
	// one trailing newline is tolerated
	got, err := b.Handle("{\"id\":3,\"method\":\"x\",\"params\":{}}\n")
	require.NoError(t, err)
	require.Equal(t, `{"id":3,"result":"ok"}`, got)
}

func TestEngineFailedEventIsFatalAndRejectsTheSlot(t *testing.T) {
	rec := &recorder{}
	run := func(ctx context.Context, in io.Reader, out io.Writer) error {
		_, _ = io.WriteString(out, `{"event":"engine.failed","data":{"reason":"pack"}}`+"\n")
		_, _ = io.Copy(io.Discard, in)
		return nil
	}
	b := NewBridge(run, rec.onEvent, rec.onFatal)
	b.Start()
	t.Cleanup(b.Close)
	require.Eventually(t, func() bool { _, f := rec.snapshot(); return len(f) == 1 }, wait, 5*time.Millisecond)
	_, f := rec.snapshot()
	require.Equal(t, []string{"engine"}, f)
	_, err := b.Submit(`{"id":1,"method":"x","params":{}}`)
	require.ErrorIs(t, err, ErrFatal)
}

func TestRunReturningIsFatalAndRejectsTheInFlightRequest(t *testing.T) {
	rec := &recorder{}
	stop := make(chan struct{})
	run := func(ctx context.Context, in io.Reader, out io.Writer) error {
		_, _ = io.WriteString(out, `{"event":"engine.ready","data":{}}`+"\n")
		<-stop
		return io.ErrUnexpectedEOF
	}
	b := NewBridge(run, rec.onEvent, rec.onFatal)
	b.Start()
	t.Cleanup(b.Close)
	<-b.Ready()
	p, err := b.Submit(`{"id":1,"method":"x","params":{}}`)
	require.NoError(t, err)
	close(stop)
	_, err = p.Wait()
	require.ErrorIs(t, err, ErrFatal)
	_, f := rec.snapshot()
	require.Equal(t, []string{"engine"}, f)
	_, err = b.Submit(`{"id":2,"method":"x","params":{}}`)
	require.ErrorIs(t, err, ErrFatal)
}

func TestCloseIsNotFatal(t *testing.T) {
	var seen []string
	var mu sync.Mutex
	rec := &recorder{}
	b := NewBridge(fakeRun(&seen, &mu, nil), rec.onEvent, rec.onFatal)
	b.Start()
	<-b.Ready()
	b.Close()
	time.Sleep(50 * time.Millisecond)
	_, f := rec.snapshot()
	require.Empty(t, f)
}

// The real engine: answers through the bridge are byte-equal to the engine run directly on the same lines.
func TestRealEngineAnswersEqualDirectRun(t *testing.T) {
	lines := []string{
		`{"id":1,"method":"info","params":{}}`,
		`{"id":2,"method":"nope","params":{}}`,
		`{not json`,
		`{"id":3,"method":"parse","params":{"text":"[Rifter, x]\n"}}`,
	}
	direct := &lockedWriter{}
	pr, pw := io.Pipe()
	done := make(chan error, 1)
	go func() { done <- engine.Run(t.Context(), pr, direct, engine.Options{}) }()
	for i, l := range lines { // one at a time: the engine answers concurrent requests in any order
		_, _ = io.WriteString(pw, l+"\n")
		require.Eventually(t, func() bool { return strings.Count(direct.String(), "\n") >= 2+i }, wait, 5*time.Millisecond)
	}
	_ = pw.Close()
	require.NoError(t, <-done)
	out := strings.Split(strings.TrimSuffix(direct.String(), "\n"), "\n")[1:] // after engine.ready

	rec := &recorder{}
	b := NewBridge(func(ctx context.Context, in io.Reader, w io.Writer) error {
		return engine.Run(ctx, in, w, engine.Options{})
	}, rec.onEvent, rec.onFatal)
	b.Start()
	t.Cleanup(b.Close)
	select {
	case <-b.Ready():
	case <-time.After(wait):
		t.Fatal("no engine.ready")
	}
	for i, l := range lines {
		got, err := b.Handle(l)
		require.NoError(t, err)
		if i == 0 { // info carries run-specific timings and counters: compare the shape
			var a, c map[string]any
			require.NoError(t, json.Unmarshal([]byte(got), &a))
			require.NoError(t, json.Unmarshal([]byte(out[i]), &c))
			require.Equal(t, c["id"], a["id"])
			require.Contains(t, a, "result")
			continue
		}
		require.Equal(t, out[i], got, "line %d", i)
	}
	ev, f := rec.snapshot()
	require.Empty(t, f)
	require.Len(t, ev, 1)
	require.Contains(t, ev[0], `"event":"engine.ready"`)
}

type lockedWriter struct {
	mu sync.Mutex
	w  bytes.Buffer
}

func (l *lockedWriter) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.w.Write(p)
}
func (l *lockedWriter) String() string { l.mu.Lock(); defer l.mu.Unlock(); return l.w.String() }

// The engine decodes the method as JSON (rpc.go), so every spelling that decodes to "$/cancel" is a notification that gets no answer:
// the bridge must answer it locally, whatever the escapes. "~" stands for a backslash, swapped in at run time so no editor or tool layer
// can decode the escapes in this file (the test checks that the escaped vectors still hold a real backslash-u).
func TestIsCancelEveryJSONSpelling(t *testing.T) {
	bs := string(rune(92))
	vec := func(v string) string { return strings.ReplaceAll(v, "~", bs) }
	cancels := []struct {
		line    string
		escaped bool
	}{
		{`{"id":0,"method":"$/cancel","params":{"id":5}}`, false},
		{`{"id":0, "method" : "$/cancel" ,"params":{"id":5}}`, false},
		{`{"id":0,"method":"$~/cancel","params":{"id":5}}`, true},
		{`{"id":0,"method":"~u0024~u002f~u0063~u0061~u006e~u0063~u0065~u006c","params":{"id":5}}`, true},
		{`{"id":0,"~u006dethod":"$/cancel","params":{"id":5}}`, true},
		{`{"id":0,"METHOD":"$/cancel","params":{"id":5}}`, false},
		{`{"id":0,"Method":"$/cancel","params":{"id":5}}`, false},
		{`{"method":"parse","id":0,"method":"$/cance~u006c","params":{"id":5}}`, true},
	}
	for _, c := range cancels {
		l := vec(c.line)
		if c.escaped {
			require.Contains(t, l, bs, c.line)
		}
		if strings.Contains(c.line, "~u") {
			require.Contains(t, l, bs+"u", "a vector lost its backslash-u: "+c.line)
		}
		var r struct {
			Method string `json:"method"`
		}
		require.NoError(t, json.Unmarshal([]byte(l), &r), l)
		require.Equal(t, "$/cancel", r.Method, "the engine would not decode this as a cancel: "+l)
		require.True(t, isCancel(l), l)
	}
	for _, l := range []string{`{"id":1,"method":"parse","params":{"text":"$/cancel"}}`, `{"id":1,"method":"info"}`, `not json`, ``} {
		require.False(t, isCancel(l), l)
	}
}
