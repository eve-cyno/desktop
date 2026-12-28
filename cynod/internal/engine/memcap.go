package engine

import (
	"context"
	"log/slog"
	"runtime/debug"
	"runtime/metrics"
	"time"
)

// watchdogInterval is how often the watchdog reads the Go runtime's memory.
const watchdogInterval = 250 * time.Millisecond

// jobMargin is the least room between the cap and the Windows Job limit. The Job fails a commit at once, the
// watchdog only looks every watchdogInterval, and the pack load alone passes a small cap within milliseconds (it holds
// about 35 to 50 MiB at its peak with subset format 1; with format 2 it grows by 60 to 62 MiB, measured in a fresh product
// process 2026-12-05, against the 72 MiB TestMemcapJobMarginCoversThePackLoad allows: re-measure at every pack bump).
// With the Job at 1.25 x a 16 MiB cap (20 MiB), the Job won that race: the Go runtime died with "fatal error: out of memory" (exit 2), or did not exit within 30 s, instead of the watchdog's exit 3.
const jobMargin = 160 << 20

// jobLimitBytes is the Windows Job limit for a cap: capBytes + max(capBytes/4, jobMargin). The contract (also in
// docs/platform-notes.md, "Fit engine"): the watchdog ends an engine over its cap with exit 3; the Job is only the
// backstop for growth faster than the watchdog sees, and its death is a Go runtime fatal error, exit 2. On Windows that
// exit depends on exitOnStackOverflow (memcap_windows.go): the runtime's own exit hangs once the commit limit is spent.
// The host treats both as an ordinary crash with back-off, so a memcap death is never sticky.
func jobLimitBytes(capBytes int64) int64 { return capBytes + max(capBytes/4, jobMargin) }

// applyMemCap is layers 1 and 3 of the memory cap. It sets the Go soft limit to 3/4 of the cap,
// puts the process under the platform's hard limit (limit, platformLimit in production) where there is one, and starts
// a watchdog that calls exit(3) when the memory the runtime holds passes the cap. The returned function undoes the soft
// limit and stops the watchdog. capMB 0 means no cap.
func applyMemCap(ctx context.Context, capMB int, exit func(int), limit func(int64) (release func())) (release func()) {
	if capMB <= 0 {
		return func() {}
	}
	capBytes := int64(capMB) << 20
	old := debug.SetMemoryLimit(capBytes * 3 / 4)
	closeJob := limit(jobLimitBytes(capBytes))
	wctx, stop := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		watch(wctx, capBytes, exit)
	}()
	return func() {
		stop()
		<-done
		closeJob()
		debug.SetMemoryLimit(old)
	}
}

// watch polls the runtime's memory every watchdogInterval and calls exit(3) once it is over capBytes.
func watch(ctx context.Context, capBytes int64, exit func(int)) {
	samples := []metrics.Sample{{Name: "/memory/classes/total:bytes"}, {Name: "/memory/classes/heap/released:bytes"}}
	tick := time.NewTicker(watchdogInterval)
	defer tick.Stop()
	for {
		metrics.Read(samples)
		if samples[0].Value.Kind() == metrics.KindUint64 && samples[1].Value.Kind() == metrics.KindUint64 {
			if held := int64(samples[0].Value.Uint64() - samples[1].Value.Uint64()); held > capBytes {
				slog.Error("engine: memory cap exceeded", "heldBytes", held, "capBytes", capBytes)
				exit(3)
				return
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}
