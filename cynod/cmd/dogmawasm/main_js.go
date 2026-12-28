//go:build js && wasm

package main

import (
	"context"
	"errors"
	"io"
	"runtime/debug"
	"syscall/js"

	"github.com/eve-cyno/desktop/cynod/internal/engine"
)

// main exposes dogmaHandle(line: string): Promise<string> and calls the globals dogmaOnEvent(line) and dogmaOnFatal(reason)
// when the Worker has set them (before go.run). The js.FuncOf callback never blocks: the slot is taken at once and the
// wait runs in its own goroutine. A request while another is in flight rejects with Error("busy").
func main() {
	// 1.25 x the peak linear memory the oracle test measured (176,160,768 bytes), rounded up to 16 MiB: the collector works before the client's
	// watermark (268,435,456 bytes, client.ts) recycles the Worker. Go never returns linear memory to the host.
	debug.SetMemoryLimit(234_881_024)
	g := js.Global()
	call := func(name string, arg string) {
		if f := g.Get(name); f.Type() == js.TypeFunction {
			f.Invoke(arg)
		}
	}
	b := NewBridge(func(ctx context.Context, in io.Reader, out io.Writer) error {
		return engine.Run(ctx, in, out, engine.Options{})
	}, func(line string) { call("dogmaOnEvent", line) }, func(reason string) { call("dogmaOnFatal", reason) })

	g.Set("dogmaHandle", js.FuncOf(func(this js.Value, args []js.Value) any {
		executor := js.FuncOf(func(_ js.Value, p []js.Value) any {
			resolve, reject := p[0], p[1]
			fail := func(msg string) { reject.Invoke(g.Get("Error").New(msg)) }
			if len(args) < 1 || args[0].Type() != js.TypeString {
				fail("dogmaHandle takes one string")
				return nil
			}
			pending, err := b.Submit(args[0].String())
			if err != nil {
				fail(errMessage(err))
				return nil
			}
			go func() {
				line, err := pending.Wait()
				if err != nil {
					fail(errMessage(err))
					return
				}
				resolve.Invoke(line)
			}()
			return nil
		})
		defer executor.Release()
		return g.Get("Promise").New(executor)
	}))
	b.Start()
	select {}
}

func errMessage(err error) string {
	switch {
	case errors.Is(err, ErrBusy):
		return "busy"
	case errors.Is(err, ErrFatal):
		return "fatal"
	case errors.Is(err, ErrClosed):
		return "closed"
	case errors.Is(err, ErrBadLine):
		return "bad_line"
	}
	return err.Error()
}
