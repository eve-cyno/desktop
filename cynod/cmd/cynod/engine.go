package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"

	"github.com/eve-cyno/desktop/cynod/internal/engine"
)

// exitUsage is the engine usage-error exit code (sysexits EX_USAGE); the host treats it as a sticky failure.
const exitUsage = 64

// engineCmd is `cynod engine [--mem-cap-mb=N]`: the fit engine over stdin and stdout (stdout is the protocol
// channel; diagnostics go to errOut). It returns the process exit code: 0 after a stop (signal or stdin EOF), 1 for
// another failure, 3 over the memory cap (the watchdog exits the process itself), 4 for a pack or handshake failure,
// 64 (EX_USAGE) for a usage error. Exit 2 is left to the Go runtime (fatal errors, unrecovered panics exit 2), so the
// host can tell a crash from a rejected command line.
func engineCmd(ctx context.Context, args []string, in io.Reader, out, errOut io.Writer) int {
	fs := flag.NewFlagSet("engine", flag.ContinueOnError)
	fs.SetOutput(errOut)
	capMB := fs.Int("mem-cap-mb", 0, "memory cap in MiB (0: none)")
	if err := fs.Parse(args); err != nil {
		return exitUsage
	}
	if fs.NArg() > 0 || *capMB < 0 {
		fmt.Fprintln(errOut, "usage: cynod engine [--mem-cap-mb=N]")
		return exitUsage
	}
	err := engine.Run(ctx, in, out, engine.Options{MemCapMB: *capMB})
	switch {
	case err == nil:
		return 0
	case errors.Is(err, engine.ErrPack):
		fmt.Fprintln(errOut, "error:", err)
		return 4
	default:
		fmt.Fprintln(errOut, "error:", err)
		return 1
	}
}
