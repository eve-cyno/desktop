package engine

import (
	"bytes"
	"context"
	"encoding/json"
)

// handleInfo serves the info method: the engine's Meta at the top level and again under "engine". It
// takes no parameters; an empty object, null or no params are all accepted.
func handleInfo(_ context.Context, e *Engine, raw json.RawMessage) (any, error) {
	if t := bytes.TrimSpace(raw); len(t) > 0 && !bytes.Equal(t, []byte("null")) {
		var none struct{}
		if err := decodeParams(raw, &none); err != nil {
			return nil, err
		}
	}
	f := e.infoFields()
	return InfoResp{Meta: e.Meta, Engine: e.Meta, EvalMs: f.EvalMs, Workers: f.Workers, EvaluationsPerSolve: f.EvaluationsPerSolve, MaxJobMs: f.MaxJobMs}, nil
}
