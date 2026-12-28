package rpc

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
	"github.com/stretchr/testify/require"
)

type syncBuf struct {
	mu sync.Mutex
	b  strings.Builder
}

func (s *syncBuf) Write(p []byte) (int, error) { s.mu.Lock(); defer s.mu.Unlock(); return s.b.Write(p) }
func (s *syncBuf) count() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return strings.Count(s.b.String(), "\n")
}
func (s *syncBuf) lines(t *testing.T) []map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []map[string]any
	sc := bufio.NewScanner(strings.NewReader(s.b.String()))
	for sc.Scan() {
		var m map[string]any
		require.NoError(t, json.Unmarshal(sc.Bytes(), &m), sc.Text())
		out = append(out, m)
	}
	return out
}

func TestServe_ResultErrorAndUnknownMethod(t *testing.T) {
	out := &syncBuf{}
	s := NewServer(out)
	s.Handle("echo", func(_ context.Context, p json.RawMessage) (any, error) {
		in, err := Params[struct{ X int }](p)
		return in.X, err
	})
	s.Handle("fail", func(context.Context, json.RawMessage) (any, error) {
		return nil, apperr.New(apperr.ScopeMissing, "no")
	})
	in := `{"id":1,"method":"echo","params":{"X":7}}` + "\n" +
		`{"id":2,"method":"fail"}` + "\n" +
		`{"id":3,"method":"nope"}` + "\n"
	require.NoError(t, s.Serve(context.Background(), strings.NewReader(in)))
	byID := map[float64]map[string]any{}
	for _, l := range out.lines(t) {
		byID[l["id"].(float64)] = l
	}
	require.Equal(t, float64(7), byID[1]["result"])
	require.Equal(t, apperr.ScopeMissing, byID[2]["error"].(map[string]any)["code"])
	require.Equal(t, apperr.NotPermitted, byID[3]["error"].(map[string]any)["code"])
}

func TestEmit_ConcurrentLinesStayWhole(t *testing.T) {
	out := &syncBuf{}
	s := NewServer(out)
	var wg sync.WaitGroup
	for i := 0; i < 100; i++ {
		wg.Add(1)
		go func(i int) { defer wg.Done(); s.Emit("tick", map[string]int{"i": i}) }(i)
	}
	wg.Wait()
	require.Len(t, out.lines(t), 100)
}

func TestServe_CancelsHandlersWhenInputCloses(t *testing.T) {
	s := NewServer(&syncBuf{})
	started := make(chan struct{})
	s.Handle("block", func(ctx context.Context, _ json.RawMessage) (any, error) {
		close(started)
		<-ctx.Done()
		return nil, ctx.Err()
	})
	done := make(chan error, 1)
	go func() {
		done <- s.Serve(context.Background(), strings.NewReader(`{"id":1,"method":"block"}`+"\n"))
	}()
	select {
	case err := <-done:
		require.NoError(t, err)
	case <-time.After(time.Second):
		t.Fatal("Serve did not return after the reader ended")
	}
	<-started
}

func TestServe_UnencodableResultStillAnswers(t *testing.T) {
	out := &syncBuf{}
	s := NewServer(out)
	s.Handle("bad", func(context.Context, json.RawMessage) (any, error) { return json.RawMessage("not json"), nil })
	require.NoError(t, s.Serve(context.Background(), strings.NewReader(`{"id":9,"method":"bad"}`+"\n")))
	lines := out.lines(t)
	require.Len(t, lines, 1)
	require.EqualValues(t, 9, lines[0]["id"])
	e := lines[0]["error"].(map[string]any)
	require.Equal(t, apperr.Internal, e["code"])
	require.Equal(t, "encode response failed", e["message"], "never the encoder's text, which can quote the result (M7)")
}

func TestServe_HandlerPanicBecomesInternalError(t *testing.T) {
	out := &syncBuf{}
	s := NewServer(out)
	s.Handle("boom", func(context.Context, json.RawMessage) (any, error) { panic("kaboom") })
	s.Handle("ok", func(context.Context, json.RawMessage) (any, error) { return 1, nil })
	in := `{"id":1,"method":"boom"}` + "\n" + `{"id":2,"method":"ok"}` + "\n"
	require.NoError(t, s.Serve(context.Background(), strings.NewReader(in)))
	byID := map[float64]map[string]any{}
	lines := out.lines(t)
	require.Len(t, lines, 2, "one response per request, no duplicates")
	for _, l := range lines {
		byID[l["id"].(float64)] = l
	}
	require.Equal(t, apperr.Internal, byID[1]["error"].(map[string]any)["code"])
	require.Equal(t, "handler panic", byID[1]["error"].(map[string]any)["message"], "never the panic value (M7 of the Fable review)")
	require.Equal(t, float64(1), byID[2]["result"], "other requests are unaffected")
}

// Serve must end shortly after ctx is cancelled even while the reader blocks (SIGTERM with the host's stdin still open),
// and a handler that is already running sees the cancelled ctx.
func TestServe_ReturnsOnCancelWhileReaderBlocks(t *testing.T) {
	pr, pw := io.Pipe()
	defer func() { _ = pw.Close() }()
	s := NewServer(&syncBuf{})
	seen := make(chan struct{})
	s.Handle("hang", func(ctx context.Context, _ json.RawMessage) (any, error) {
		close(seen)
		<-ctx.Done()
		return nil, ctx.Err()
	})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- s.Serve(ctx, pr) }()
	_, err := pw.Write([]byte(`{"id":1,"method":"hang"}` + "\n"))
	require.NoError(t, err)
	<-seen
	cancel()
	select {
	case err := <-done:
		require.NoError(t, err)
	case <-time.After(time.Second):
		t.Fatal("Serve did not return within 1s of ctx cancel while the reader blocked")
	}
}

// A handler that ignores its cancelled context must not hold cynod open: Serve returns within the grace after the cancellation.
func TestServeStopsWithStuckHandler(t *testing.T) {
	pr, pw := io.Pipe()
	defer func() { _ = pw.Close() }()
	s := NewServer(&syncBuf{})
	seen := make(chan struct{})
	release := make(chan struct{})
	defer close(release)
	s.Handle("stuck", func(context.Context, json.RawMessage) (any, error) {
		close(seen)
		<-release // never looks at ctx
		return nil, nil
	})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- s.Serve(ctx, pr) }()
	_, err := pw.Write([]byte(`{"id":1,"method":"stuck"}` + "\n"))
	require.NoError(t, err)
	<-seen
	cancel()
	select {
	case err := <-done:
		require.NoError(t, err)
	case <-time.After(2 * time.Second):
		t.Fatal("Serve did not return within 2s of ctx cancel while a handler ignored it")
	}
}

// A request already read when ctx is cancelled must not start a handler. Guard only: the window (a line and the
// cancellation becoming ready in the same instant) cannot be forced from outside, so this does not fail reliably
// without the ctx.Err() check in Serve.
func TestServe_NoHandlerStartsAfterCancel(t *testing.T) {
	var ran atomic.Int32
	s := NewServer(&syncBuf{})
	s.Handle("x", func(context.Context, json.RawMessage) (any, error) { ran.Add(1); return true, nil })
	ctx, cancel := context.WithCancel(context.Background())
	// the reader cancels before it hands over each line, so every line arrives with ctx already done
	require.NoError(t, s.Serve(ctx, readFunc(func(p []byte) (int, error) {
		cancel()
		return copy(p, `{"id":1,"method":"x"}`+"\n"), nil
	})))
	require.Zero(t, ran.Load())
}

type readFunc func([]byte) (int, error)

func (f readFunc) Read(p []byte) (int, error) { return f(p) }

type errReader struct {
	data string
	err  error
}

func (e *errReader) Read(p []byte) (int, error) {
	if e.data != "" {
		n := copy(p, e.data)
		e.data = e.data[n:]
		return n, nil
	}
	return 0, e.err
}

// A read error ends Serve and is returned (after the lines read before it were served).
func TestServe_ReturnsReaderError(t *testing.T) {
	boom := errors.New("boom")
	out := &syncBuf{}
	s := NewServer(out)
	s.Handle("x", func(context.Context, json.RawMessage) (any, error) { return 1, nil })
	err := s.Serve(context.Background(), &errReader{data: `{"id":1,"method":"x"}` + "\n", err: boom})
	require.ErrorIs(t, err, boom)
	require.Len(t, out.lines(t), 1)
}

// writeLines sends each line to the server's input, newline-terminated.
func writeLines(t *testing.T, w io.Writer, lines ...string) {
	t.Helper()
	for _, l := range lines {
		_, err := w.Write([]byte(l + "\n"))
		require.NoError(t, err)
	}
}

// $/cancel {id} ends that request's context (the host stopped waiting for it) and only that one, and the cancelled
// request gets no response, even when its handler then returns. A request the shutdown cancels still answers.
func TestServe_CancelEndsHandlerContext(t *testing.T) {
	pr, pw := io.Pipe()
	out := &syncBuf{}
	s := NewServer(out)
	started := make(chan struct{}, 2)
	ended := make(chan int, 2)
	s.Handle("hang", func(ctx context.Context, raw json.RawMessage) (any, error) {
		p, _ := Params[struct{ N int }](raw)
		started <- struct{}{}
		<-ctx.Done()
		ended <- p.N
		return "after the cancel", nil // a result, not ctx.Err(): the cancel alone must keep it from the host
	})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- s.Serve(ctx, pr) }()
	writeLines(t, pw, `{"id":1,"method":"hang","params":{"N":1}}`, `{"id":2,"method":"hang","params":{"N":2}}`)
	<-started
	<-started
	writeLines(t, pw, `{"id":0,"method":"$/cancel","params":{"id":1}}`)
	select {
	case n := <-ended:
		require.Equal(t, 1, n, "the cancel ended the other request")
	case <-time.After(time.Second):
		t.Fatal("$/cancel did not end the handler's context within 1s")
	}
	select {
	case n := <-ended:
		t.Fatalf("request %d ended without a cancel of its own", n)
	case <-time.After(50 * time.Millisecond):
	}
	cancel()
	require.NoError(t, <-done)
	_ = pw.Close()
	ids := map[float64]int{}
	for _, l := range out.lines(t) {
		ids[l["id"].(float64)]++
	}
	require.Equal(t, map[float64]int{2: 1}, ids, "no response for the cancelled id; one for the one the shutdown ended")
}

// $/cancel for an id that never ran or already answered, or with params that name no id, changes nothing and writes
// nothing.
func TestServe_CancelUnknownIgnored(t *testing.T) {
	pr, pw := io.Pipe()
	out := &syncBuf{}
	s := NewServer(out)
	s.Handle("echo", func(_ context.Context, p json.RawMessage) (any, error) {
		in, err := Params[struct{ X int }](p)
		return in.X, err
	})
	done := make(chan error, 1)
	go func() { done <- s.Serve(context.Background(), pr) }()
	writeLines(t, pw, `{"id":1,"method":"echo","params":{"X":1}}`)
	require.Eventually(t, func() bool { return out.count() == 1 }, time.Second, 5*time.Millisecond)
	writeLines(t, pw,
		`{"id":0,"method":"$/cancel","params":{"id":1}}`,  // already answered
		`{"id":0,"method":"$/cancel","params":{"id":99}}`, // never sent
		`{"id":0,"method":"$/cancel","params":{}}`,
		`{"id":0,"method":"$/cancel","params":{"id":"1"}}`,
		`{"id":0,"method":"$/cancel","params":[1]}`,
		`{"id":0,"method":"$/cancel"}`,
		`{"id":2,"method":"echo","params":{"X":2}}`)
	_ = pw.Close()
	require.NoError(t, <-done)
	lines := out.lines(t)
	require.Len(t, lines, 2, "only the two echo answers: %v", lines)
	require.EqualValues(t, 1, lines[0]["id"])
	require.EqualValues(t, 1, lines[0]["result"])
	require.EqualValues(t, 2, lines[1]["id"])
	require.EqualValues(t, 2, lines[1]["result"])
	require.Zero(t, inFlight(s))
}

// The notification is never answered: no output line carries id 0, whether the cancel found its request or not.
func TestServe_CancelWritesNoResponse(t *testing.T) {
	pr, pw := io.Pipe()
	out := &syncBuf{}
	s := NewServer(out)
	started := make(chan struct{})
	s.Handle("hang", func(ctx context.Context, _ json.RawMessage) (any, error) {
		close(started)
		<-ctx.Done()
		return nil, ctx.Err()
	})
	done := make(chan error, 1)
	go func() { done <- s.Serve(context.Background(), pr) }()
	writeLines(t, pw, `{"id":5,"method":"hang"}`)
	<-started
	writeLines(t, pw, `{"id":0,"method":"$/cancel","params":{"id":5}}`, `{"id":0,"method":"$/cancel","params":{"id":6}}`)
	_ = pw.Close()
	require.NoError(t, <-done)
	for _, l := range out.lines(t) {
		require.NotEqual(t, float64(0), l["id"], "a line answers the notification: %v", l)
		require.NotEqual(t, float64(5), l["id"], "a line answers the cancelled request: %v", l)
	}
}

// A cancel that races the handler's own end: never two responses for one id, never a panic, and no request is left in
// the cancel map, whatever way it ended (answered, cancelled, panicked, with or without a cancel).
func TestServe_CancelRacesCompletion(t *testing.T) {
	out := &syncBuf{}
	s := NewServer(out)
	s.Handle("quick", func(context.Context, json.RawMessage) (any, error) { return true, nil })
	s.Handle("boom", func(context.Context, json.RawMessage) (any, error) { panic("kaboom") })
	s.Handle("wait", func(ctx context.Context, _ json.RawMessage) (any, error) { <-ctx.Done(); return nil, ctx.Err() })
	var in strings.Builder
	const n = 300
	for i := 1; i <= n; i++ {
		method := "quick"
		switch {
		case i%3 == 0:
			method = "wait"
		case i%10 == 1:
			method = "boom"
		}
		fmt.Fprintf(&in, `{"id":%d,"method":%q}`+"\n", i, method)
		if method == "wait" || i%4 != 1 { // some quick and boom requests get no cancel: they must leave the map alone
			fmt.Fprintf(&in, `{"id":0,"method":"$/cancel","params":{"id":%d}}`+"\n", i)
		}
		if i%7 == 0 { // a second cancel for the same id
			fmt.Fprintf(&in, `{"id":0,"method":"$/cancel","params":{"id":%d}}`+"\n", i)
		}
	}
	require.NoError(t, s.Serve(context.Background(), strings.NewReader(in.String())))
	seen := map[float64]int{}
	for _, l := range out.lines(t) {
		id := l["id"].(float64)
		seen[id]++
		require.Equal(t, 1, seen[id], "two responses for id %v", id)
		require.NotZero(t, id)
		require.NotEqual(t, 0, int(id)%3, "a response for a wait request, which only the cancel could end (id %v)", id)
	}
	require.Zero(t, inFlight(s), "a finished request left its cancel entry behind")
}

// inFlight is the number of requests in the cancel map.
func inFlight(s *Server) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.calls)
}

// A host that reuses a running request's id (it should not) cannot lose the later request's cancel: the earlier one
// ending leaves the later one's entry in place.
func TestServe_CancelReusedID(t *testing.T) {
	pr, pw := io.Pipe()
	out := &syncBuf{}
	s := NewServer(out)
	release := make(chan struct{})
	secondStarted := make(chan struct{})
	secondEnded := make(chan struct{})
	s.Handle("first", func(context.Context, json.RawMessage) (any, error) {
		<-release
		return 1, nil
	})
	s.Handle("second", func(ctx context.Context, _ json.RawMessage) (any, error) {
		close(secondStarted)
		<-ctx.Done()
		close(secondEnded)
		return nil, ctx.Err()
	})
	done := make(chan error, 1)
	go func() { done <- s.Serve(context.Background(), pr) }()
	writeLines(t, pw, `{"id":5,"method":"first"}`, `{"id":5,"method":"second"}`)
	<-secondStarted
	close(release)
	require.Eventually(t, func() bool { return out.count() == 1 }, time.Second, time.Millisecond, "the first one answers")
	require.Equal(t, 1, inFlight(s), "the second one is still in the map")
	writeLines(t, pw, `{"id":0,"method":"$/cancel","params":{"id":5}}`)
	select {
	case <-secondEnded:
	case <-time.After(time.Second):
		t.Fatal("the cancel did not reach the request that holds the id")
	}
	_ = pw.Close()
	require.NoError(t, <-done)
}

// A $/cancel ends the request's context with the cause ErrCancelled, so a handler that left work behind (the engine's
// jobStart) can tell "the host gave up on this request" from the request's ordinary end. When the response is written
// first, the cancel finds nothing and the context ends with plain context.Canceled.
func TestServe_CancelCause(t *testing.T) {
	pr, pw := io.Pipe()
	out := &syncBuf{}
	s := NewServer(out)
	started := make(chan struct{}, 2)
	causes := make(chan error, 2)
	s.Handle("hang", func(ctx context.Context, _ json.RawMessage) (any, error) {
		started <- struct{}{}
		<-ctx.Done()
		causes <- context.Cause(ctx)
		return nil, ctx.Err()
	})
	s.Handle("quick", func(ctx context.Context, _ json.RawMessage) (any, error) {
		context.AfterFunc(ctx, func() { causes <- context.Cause(ctx) })
		return true, nil
	})
	done := make(chan error, 1)
	go func() { done <- s.Serve(context.Background(), pr) }()
	writeLines(t, pw, `{"id":1,"method":"hang"}`)
	<-started
	writeLines(t, pw, `{"id":0,"method":"$/cancel","params":{"id":1}}`)
	require.ErrorIs(t, <-causes, ErrCancelled)

	writeLines(t, pw, `{"id":2,"method":"quick"}`)
	cause := <-causes
	require.ErrorIs(t, cause, context.Canceled)
	require.NotErrorIs(t, cause, ErrCancelled, "an answered request was not cancelled by the host")
	require.Eventually(t, func() bool { return out.count() == 1 }, time.Second, 5*time.Millisecond)
	writeLines(t, pw, `{"id":0,"method":"$/cancel","params":{"id":2}}`) // after the answer: nothing to cancel
	_ = pw.Close()
	require.NoError(t, <-done)
}

// A $/cancel marks its call cancelled and then cancels the context. A handler that finishes between the two must still
// see the cause ErrCancelled: finish drops its response, and the deferred cancel must not get in first with a plain
// context.Canceled (the engine's jobStart would keep an orphan job).
func TestServe_CancelCauseWhenHandlerFinishesMidCancel(t *testing.T) {
	pr, pw := io.Pipe()
	out := &syncBuf{}
	s := NewServer(out)
	release := make(chan struct{})
	var hctx atomic.Pointer[context.Context]
	causes := make(chan error, 1)
	s.Handle("slow", func(ctx context.Context, _ json.RawMessage) (any, error) {
		hctx.Store(&ctx)
		context.AfterFunc(ctx, func() { causes <- context.Cause(ctx) })
		<-release
		return "late", nil
	})
	s.afterMark = func() { // the handler finishes while the cancel is half done
		close(release)
		time.Sleep(200 * time.Millisecond)
	}
	done := make(chan error, 1)
	go func() { done <- s.Serve(context.Background(), pr) }()
	writeLines(t, pw, `{"id":1,"method":"slow"}`)
	require.Eventually(t, func() bool { return hctx.Load() != nil }, time.Second, time.Millisecond)
	writeLines(t, pw, `{"id":0,"method":"$/cancel","params":{"id":1}}`)
	select {
	case c := <-causes:
		require.ErrorIs(t, c, ErrCancelled)
	case <-time.After(2 * time.Second):
		t.Fatal("context never ended")
	}
	_ = pw.Close()
	require.NoError(t, <-done)
	require.Zero(t, out.count(), "a cancelled request gets no response")
}

// The panic value of a handler could carry request data (skills, implants): the log names its type, never the value.
func TestServe_PanicLogHasNoValue(t *testing.T) {
	var logs syncBuf
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	defer slog.SetDefault(old)
	s := NewServer(&syncBuf{})
	s.Handle("boom", func(context.Context, json.RawMessage) (any, error) { panic("SECRET-implant-1234") })
	s.Handle("boomErr", func(context.Context, json.RawMessage) (any, error) { panic(errors.New("SECRET-skill-5678")) })
	in := `{"id":1,"method":"boom"}` + "\n" + `{"id":2,"method":"boomErr"}` + "\n"
	require.NoError(t, s.Serve(context.Background(), strings.NewReader(in)))
	got := logs.b.String()
	require.Contains(t, got, "handler panic")
	require.NotContains(t, got, "SECRET")
}

// A request line over MaxLineBytes is answered too_large, under the id at its start when there is one,
// and Serve goes on with the next line instead of ending. A long line without an id gets id 0, as invalid JSON does; a
// long last line without a newline is answered too. A line of exactly MaxLineBytes is still served.
func TestServe_OverlongLineAnswersTooLargeAndKeepsServing(t *testing.T) {
	out := &syncBuf{}
	s := NewServer(out)
	s.Handle("echo", func(_ context.Context, p json.RawMessage) (any, error) { return len(p), nil })
	s.Handle("ok", func(context.Context, json.RawMessage) (any, error) { return 1, nil })
	long := func(prefix string, n int) string { // a request of exactly n bytes: prefix, a string of a's, then `"}}`
		return prefix + strings.Repeat("a", n-len(prefix)-3) + `"}}`
	}
	fits := long(`{"id":4,"method":"echo","params":{"x":"`, MaxLineBytes)
	require.Len(t, fits, MaxLineBytes)
	in := long(` {"id" : 5,"method":"echo","params":{"x":"`, MaxLineBytes+1) + "\n" +
		`{"id":6,"method":"ok"}` + "\n" +
		long(`{"method":"echo","params":{"x":"`, 5<<20) + "\n" +
		fits + "\n" +
		`{"id":7,"method":"ok"}` + "\n" +
		long(`{"id":8,"method":"echo","params":{"x":"`, 2*MaxLineBytes)
	require.NoError(t, s.Serve(context.Background(), strings.NewReader(in)))
	lines := out.lines(t)
	require.Len(t, lines, 6, "one answer per line")
	byID := map[float64]map[string]any{}
	for _, l := range lines {
		byID[l["id"].(float64)] = l
	}
	for _, id := range []float64{5, 0, 8} {
		e, ok := byID[id]["error"].(map[string]any)
		require.True(t, ok, "id %v: %v", id, byID[id])
		require.Equal(t, apperr.TooLarge, e["code"], "id %v", id)
		require.Equal(t, "params: request line over the size cap", e["message"], "id %v", id)
	}
	require.Equal(t, float64(1), byID[6]["result"], "the line after an over-long one is served")
	require.Equal(t, float64(MaxLineBytes-len(`{"id":4,"method":"echo","params":`)-1), byID[4]["result"], "a line of exactly the cap is served")
	require.Equal(t, float64(1), byID[7]["result"])
}
