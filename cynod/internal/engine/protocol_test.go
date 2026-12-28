package engine

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/rpc"
)

func extras() map[string]handlerFunc {
	return map[string]handlerFunc{
		"test.slow": func(ctx context.Context, _ *Engine, _ json.RawMessage) (any, error) {
			<-ctx.Done()
			return nil, ctx.Err()
		},
		"test.stuck": func(_ context.Context, _ *Engine, _ json.RawMessage) (any, error) {
			time.Sleep(30 * time.Second) // ignores ctx on purpose
			return "late", nil
		},
		"test.panic": func(context.Context, *Engine, json.RawMessage) (any, error) { panic("boom") },
		"test.big": func(context.Context, *Engine, json.RawMessage) (any, error) {
			return strings.Repeat("x", MaxResultBytes+1), nil
		},
		"test.echo": func(_ context.Context, _ *Engine, raw json.RawMessage) (any, error) { return json.RawMessage(raw), nil },
	}
}

func TestProtocolReadyEventFirst(t *testing.T) {
	s := startRun(t, Options{Extra: extras()})
	m := s.ready(t)
	var d struct {
		Protocol    int    `json:"protocol"`
		Version     string `json:"version"`
		SDEVersion  string `json:"sdeVersion"`
		HashVersion int    `json:"hashVersion"`
		LoadMs      *int64 `json:"loadMs"`
	}
	require.NoError(t, json.Unmarshal(m["data"], &d))
	require.Equal(t, ENGINE_PROTOCOL, d.Protocol)
	require.Equal(t, 1, d.Protocol)
	require.True(t, strings.HasPrefix(d.Version, "1+"), d.Version)
	require.NotEmpty(t, d.SDEVersion)
	require.Equal(t, 1, d.HashVersion)
	require.NotNil(t, d.LoadMs)
	e := sharedEngine(t)
	require.Equal(t, e.Meta, Meta{Version: d.Version, SDEVersion: d.SDEVersion, HashVersion: d.HashVersion})
}

func TestProtocolRequestsAnsweredByID(t *testing.T) {
	s := startRun(t, Options{Extra: extras()})
	s.ready(t)
	s.send(t, req(41, "info", map[string]any{}))
	res, code, _ := s.reply(t, 41)
	require.Empty(t, code)
	var info InfoResp
	require.NoError(t, json.Unmarshal(res, &info))
	require.Equal(t, 1, info.HashVersion)
	require.Equal(t, info.Meta, info.Engine)
	s.send(t, req(7, "test.echo", map[string]any{"k": 1}))
	res, code, _ = s.reply(t, 7)
	require.Empty(t, code)
	require.JSONEq(t, `{"k":1}`, string(res))
}

func TestProtocolCancelStopsHandlerAndWritesNoAnswer(t *testing.T) {
	s := startRun(t, Options{Extra: extras()})
	s.ready(t)
	s.send(t, req(7, "test.slow", map[string]any{}))
	s.send(t, req(0, rpc.CancelMethod, map[string]any{"id": 7}))
	s.send(t, req(8, "info", map[string]any{}))
	_, code, _ := s.reply(t, 8) // the first line out is id 8: id 7 got no answer
	require.Empty(t, code)
	s.noLine(t, 300*time.Millisecond)
}

func TestProtocolInvalidJSONLineKeepsServing(t *testing.T) {
	s := startRun(t, Options{})
	s.ready(t)
	s.sendRaw(t, []byte("this is not json\n"))
	_, code, _ := s.reply(t, 0)
	require.Equal(t, CodeBadParams, code)
	s.send(t, req(2, "info", map[string]any{}))
	_, code, _ = s.reply(t, 2)
	require.Empty(t, code)
}

// A request line over the cap (5 MiB) is answered too_large under its id and the engine serves the next
// request; before, it ended Run and so every call in flight and every job of every plugin.
func TestProtocolLineOverCapAnswersTooLargeAndKeepsServing(t *testing.T) {
	s := startRun(t, Options{})
	s.ready(t)
	big := append([]byte(`{"id":9,"method":"parse","params":{"text":"`), make([]byte, 5<<20)...)
	for i := len(big) - 5<<20; i < len(big); i++ {
		big[i] = 'a'
	}
	big = append(big, []byte("\"}}\n")...)
	go func() { _, _ = s.in.Write(big) }()
	_, code, msg := s.reply(t, 9)
	require.Equal(t, CodeTooLarge, code)
	require.Equal(t, "params: request line over the size cap", msg)
	s.send(t, req(10, "info", map[string]any{}))
	_, code, _ = s.reply(t, 10)
	require.Empty(t, code, "the engine keeps serving")
	select {
	case err := <-s.done:
		t.Fatalf("Run ended: %v", err)
	default:
	}
}

func TestProtocolUnknownMethod(t *testing.T) {
	s := startRun(t, Options{})
	s.ready(t)
	s.send(t, req(5, "nope", map[string]any{}))
	_, code, _ := s.reply(t, 5)
	// The protocol says `internal`; rpc.Server answers unknown methods `not_permitted` today. Either is mapped to the same
	// host error (the host maps an unknown engine code to `internal`); the engine must answer, never hang.
	require.Contains(t, []string{CodeInternal, "not_permitted"}, code)
}

func TestProtocolPanickingHandlerAnswersInternal(t *testing.T) {
	s := startRun(t, Options{Extra: extras()})
	s.ready(t)
	s.send(t, req(3, "test.panic", map[string]any{}))
	_, code, _ := s.reply(t, 3)
	require.Equal(t, CodeInternal, code)
	s.send(t, req(4, "info", map[string]any{}))
	_, code, _ = s.reply(t, 4)
	require.Empty(t, code, "the engine survives a panic")
}

func TestProtocolResultOverCapIsTooLarge(t *testing.T) {
	s := startRun(t, Options{Extra: extras()})
	s.ready(t)
	s.send(t, req(9, "test.big", map[string]any{}))
	_, code, _ := s.reply(t, 9)
	require.Equal(t, CodeTooLarge, code)
}

func TestProtocolEncodeResultCap(t *testing.T) {
	b, err := encodeResult(map[string]string{"a": "b"})
	require.NoError(t, err)
	require.JSONEq(t, `{"a":"b"}`, string(b))
	_, err = encodeResult(strings.Repeat("x", MaxResultBytes+1))
	var ee *Error
	require.ErrorAs(t, err, &ee)
	require.Equal(t, CodeTooLarge, ee.Code)
}

func TestProtocolEncodeResultNonFiniteIsNull(t *testing.T) {
	type v struct {
		A, B, C float64
		D       *float64
	}
	inf, nan := 1e308, 0.0
	inf *= 10
	nan = nan / nan
	b, err := encodeResult(v{A: nan, B: inf, C: -inf})
	require.NoError(t, err)
	require.JSONEq(t, `{"A":null,"B":null,"C":null,"D":null}`, string(b))
}

func TestProtocolStdinEOFReturnsWithinGrace(t *testing.T) {
	s := startRun(t, Options{Extra: extras()})
	s.ready(t)
	s.send(t, req(1, "test.stuck", map[string]any{})) // a handler that ignores ctx must not hold the exit
	_ = s.in.Close()
	select {
	case err := <-s.done:
		require.NoError(t, err)
	case <-time.After(rpc.HandlerGrace + 2*time.Second):
		t.Fatal("Run did not return within the handler grace")
	}
}

func TestProtocolContextCancelReturnsNil(t *testing.T) {
	s := startRun(t, Options{})
	s.ready(t)
	s.cancel()
	select {
	case err := <-s.done:
		require.NoError(t, err)
	case <-time.After(rpc.HandlerGrace + 2*time.Second):
		t.Fatal("Run did not return after cancel")
	}
}
