package engine

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// session drives Run over in-memory pipes, as the host drives the engine process.
type session struct {
	in     *io.PipeWriter
	lines  chan []byte
	done   chan error
	cancel context.CancelFunc
}

// startRun starts Run in a goroutine. The pipes close when Run returns, so a writer never blocks forever.
func startRun(t *testing.T, opts Options) *session {
	t.Helper()
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	ctx, cancel := context.WithCancel(t.Context())
	s := &session{in: inW, lines: make(chan []byte, 64), done: make(chan error, 1), cancel: cancel}
	go func() {
		err := Run(ctx, inR, outW, opts)
		_ = outW.Close()
		_ = inR.CloseWithError(io.ErrClosedPipe)
		s.done <- err
	}()
	go func() {
		br := bufio.NewReaderSize(outR, 64*1024)
		for {
			b, err := br.ReadBytes('\n')
			if len(b) > 0 {
				s.lines <- b
			}
			if err != nil {
				close(s.lines)
				return
			}
		}
	}()
	t.Cleanup(func() { cancel(); _ = inW.Close() })
	return s
}

func (s *session) send(t *testing.T, v any) {
	t.Helper()
	b, err := json.Marshal(v)
	require.NoError(t, err)
	s.sendRaw(t, append(b, '\n'))
}

func (s *session) sendRaw(t *testing.T, b []byte) {
	t.Helper()
	errc := make(chan error, 1)
	go func() { _, err := s.in.Write(b); errc <- err }()
	select {
	case err := <-errc:
		require.NoError(t, err)
	case err := <-s.done:
		s.done <- err
		require.NoError(t, err, "Run ended before the request was read")
	case <-time.After(20 * time.Second):
		t.Fatal("write to the engine stdin blocked")
	}
}

// next returns the next output line decoded as a generic frame. It fails at once when Run has ended with an error.
func (s *session) next(t *testing.T) map[string]json.RawMessage {
	t.Helper()
	select {
	case b, ok := <-s.lines:
		require.True(t, ok, "engine output closed")
		var m map[string]json.RawMessage
		require.NoError(t, json.Unmarshal(b, &m), string(b))
		return m
	case err := <-s.done:
		s.done <- err
		require.NoError(t, err, "Run ended while a line was expected")
		t.Fatal("Run ended while a line was expected")
	case <-time.After(20 * time.Second):
		t.Fatal("no output line within 20s")
	}
	return nil
}

func (s *session) ready(t *testing.T) map[string]json.RawMessage {
	t.Helper()
	m := s.next(t)
	require.JSONEq(t, `"engine.ready"`, string(m["event"]))
	return m
}

// reply reads lines until the response with this id; events and other ids fail the test.
func (s *session) reply(t *testing.T, id int) (result json.RawMessage, errCode, errMsg string) {
	t.Helper()
	m := s.next(t)
	var got int
	require.NoError(t, json.Unmarshal(m["id"], &got), "frame has an id")
	require.Equal(t, id, got)
	if e, ok := m["error"]; ok {
		var pe struct{ Code, Message string }
		require.NoError(t, json.Unmarshal(e, &pe))
		return nil, pe.Code, pe.Message
	}
	return m["result"], "", ""
}

func req(id int, method string, params any) map[string]any {
	return map[string]any{"id": id, "method": method, "params": params}
}

// noLine fails when any output line arrives within d.
func (s *session) noLine(t *testing.T, d time.Duration) {
	t.Helper()
	select {
	case b := <-s.lines:
		t.Fatalf("unexpected output line: %s", b)
	case <-time.After(d):
	}
}
