package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"time"

	"github.com/eve-cyno/desktop/cynod/internal/rpc"
)

// Options are the seams of Run; the zero value is production.
type Options struct {
	// MemCapMB is the process memory cap in MiB (layer 1 of the cap); 0 means no cap.
	MemCapMB int
	// Extra adds handlers next to the ten methods (tests only: slow, panicking and oversized handlers).
	Extra map[string]handlerFunc
	// Exit ends the process when the watchdog trips (3); nil means os.Exit.
	Exit func(code int)
	// jobs adjusts the loaded engine's job table before serving (tests: a fake pair solve, a hook in jobStart).
	jobs func(t *jobTable)
	// limit is the platform's hard limit (layer 3); nil means platformLimit. An in-process test must set it: on Windows
	// the real one puts the whole process, the test binary included, in a Job object for good.
	limit func(limitBytes int64) (release func())
}

// ErrPack means the pack failed to load or verify; the engine wrote engine.failed and the command exits 4.
var ErrPack = errors.New("engine: pack failed to load")

// Run loads the embedded pack, writes the engine.ready event, then serves requests from in to out until in ends or
// ctx is cancelled. It returns nil on a clean stop; a pack failure (ErrPack) or a read error is an error. An oversized
// request line is answered too_large and the engine goes on (rpc.Serve).
func Run(ctx context.Context, in io.Reader, out io.Writer, opts Options) error {
	exit := opts.Exit
	if exit == nil {
		exit = os.Exit
	}
	limit := opts.limit
	if limit == nil {
		limit = platformLimit
	}
	release := applyMemCap(ctx, opts.MemCapMB, exit, limit)
	defer release()
	srv := rpc.NewServer(out)
	start := time.Now()
	e, err := loadEmbedded()
	if err != nil {
		srv.Emit("engine.failed", map[string]string{"reason": "pack"})
		return fmt.Errorf("%w: %w", ErrPack, err)
	}
	defer e.Close()
	if opts.jobs != nil {
		opts.jobs(e.jobs)
	}
	handlers := newHandlers()
	for name, h := range opts.Extra {
		handlers[name] = h
	}
	sem := make(chan struct{}, concurrency())
	for name, h := range handlers {
		srv.Handle(name, serve(e, limited(sem, h)))
	}
	for name, h := range newInternalHandlers() { // outside the semaphore
		srv.Handle(name, serve(e, h))
	}
	f := e.infoFields()
	srv.Emit("engine.ready", map[string]any{
		"protocol": ENGINE_PROTOCOL, "version": e.Meta.Version, "sdeVersion": e.Meta.SDEVersion,
		"hashVersion": e.Meta.HashVersion, "loadMs": time.Since(start).Milliseconds(),
		"evalMs": f.EvalMs, "workers": f.Workers, "evaluationsPerSolve": f.EvaluationsPerSolve, "maxJobMs": f.MaxJobMs,
	})
	if err := srv.Serve(ctx, in); err != nil {
		return fmt.Errorf("engine: serve: %w", err)
	}
	return nil
}

func loadEmbedded() (*Engine, error) {
	p, err := EmbeddedPack()
	if err != nil {
		return nil, err
	}
	return Load(p)
}

// serve adapts a handler to the rpc layer: the result is encoded here, so the size cap and null floats apply to
// every method.
func serve(e *Engine, h handlerFunc) rpc.Handler {
	return func(ctx context.Context, raw json.RawMessage) (any, error) {
		res, err := h(ctx, e, raw)
		if err != nil {
			return nil, err
		}
		return encodeResult(res)
	}
}
