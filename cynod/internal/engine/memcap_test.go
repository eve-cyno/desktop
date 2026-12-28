package engine

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"runtime"
	"runtime/debug"
	"runtime/metrics"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

const memcapChildEnv = "ENGINE_MEMCAP_CHILD"

// TestMemcapChild is the body of the re-exec below; on its own it does nothing.
func TestMemcapChild(t *testing.T) {
	if os.Getenv(memcapChildEnv) != "1" {
		t.Skip("child of TestMemcapReexecExits3")
	}
	pr, pw := io.Pipe()
	defer pw.Close()
	err := Run(context.Background(), pr, io.Discard, Options{MemCapMB: 16}) // loading the pack alone is over 16 MiB
	_ = err
	os.Exit(1) // reached only when the watchdog did not end the process with 3
}

// The contract on every OS: a capped engine whose pack load passes the cap ends with exit 3 from the watchdog. On
// Windows the child also runs under the real Job object (jobLimitBytes), which must not end it first.
func TestMemcapReexecExits3(t *testing.T) {
	cmd := exec.CommandContext(t.Context(), os.Args[0], "-test.run=^TestMemcapChild$", "-test.v")
	cmd.Env = append(os.Environ(), memcapChildEnv+"=1")
	done := make(chan error, 1)
	var out []byte
	go func() { var err error; out, err = cmd.CombinedOutput(); done <- err }()
	select {
	case err := <-done:
		var ee *exec.ExitError
		require.ErrorAs(t, err, &ee, "output: %s", out)
		require.Equal(t, 3, ee.ExitCode(), "output: %s", out)
	case <-time.After(60 * time.Second):
		_ = cmd.Process.Kill()
		t.Fatal("the capped engine did not exit within 60s")
	}
}

// limitRecorder stands in for the platform limit in an in-process Run. The real one must never run inside the test
// binary: on Windows it puts the whole process in a Job object, a process never leaves its job, and a 1 MiB cap made the
// Go runtime die with "fatal error: out of memory" (exit 2) and took every later engine test with it.
type limitRecorder struct{ bytes []int64 }

func (r *limitRecorder) limit(b int64) func() { r.bytes = append(r.bytes, b); return func() {} }

func TestMemcapWatchdogCallsExit(t *testing.T) {
	var code atomic.Int32
	code.Store(-1)
	exited := make(chan struct{})
	pr, pw := io.Pipe()
	defer pw.Close()
	ended := make(chan error, 1)
	var rec limitRecorder
	go func() {
		ended <- Run(t.Context(), pr, io.Discard, Options{MemCapMB: 1, limit: rec.limit, Exit: func(c int) {
			if code.CompareAndSwap(-1, int32(c)) {
				close(exited)
			}
		}})
	}()
	select {
	case err := <-ended:
		require.NoError(t, err, "Run returned before the watchdog tripped")
		<-exited
		require.Equal(t, int32(3), code.Load())
	case <-exited:
		require.Equal(t, int32(3), code.Load())
	case <-time.After(30 * time.Second):
		t.Fatal("watchdog did not call Exit with a 1 MiB cap")
	}
	require.Equal(t, []int64{jobLimitBytes(1 << 20)}, rec.bytes, "the platform limit went through the seam, once, not into the test process")
}

func TestMemcapZeroMeansNoCap(t *testing.T) {
	var called atomic.Bool
	s := startRun(t, Options{MemCapMB: 0, Exit: func(int) { called.Store(true) }})
	s.ready(t)
	time.Sleep(1500 * time.Millisecond)
	require.False(t, called.Load())
	s.send(t, req(1, "info", map[string]any{}))
	_, code, _ := s.reply(t, 1)
	require.Empty(t, code)
}

// The Windows Job limit stays a fixed margin above the cap, so the 250 ms watchdog, not the Job, ends a capped engine
// in normal growth: a Job death is a Go "fatal error: out of memory", exit 2.
func TestMemcapJobLimitLeavesTheWatchdogRoom(t *testing.T) {
	require.Equal(t, int64(16<<20+jobMargin), jobLimitBytes(16<<20), "a small cap gets the fixed margin")
	require.Equal(t, int64(1280<<20), jobLimitBytes(1024<<20), "the production cap keeps 1.25 x")
	for mb := int64(1); mb <= 8192; mb *= 2 {
		c := mb << 20
		require.GreaterOrEqual(t, jobLimitBytes(c)-c, int64(jobMargin), "cap %d MiB", mb)
		require.GreaterOrEqual(t, jobLimitBytes(c)-c, c/4, "cap %d MiB", mb)
	}
}

const packLoadChildEnv = "ENGINE_PACKLOAD_CHILD"

// packLoadLine is how TestMemcapPackLoadChild reports to its parent: the bytes the runtime held right before the pack
// load and the most it added during it.
const packLoadLine = "packload base=%d grew=%d\n"

// TestMemcapPackLoadChild is the body of the re-exec in TestMemcapJobMarginCoversThePackLoad; on its own it does nothing.
func TestMemcapPackLoadChild(t *testing.T) {
	if os.Getenv(packLoadChildEnv) != "1" {
		t.Skip("child of TestMemcapJobMarginCoversThePackLoad")
	}
	runtime.GC()
	debug.FreeOSMemory()
	samples := []metrics.Sample{{Name: "/memory/classes/total:bytes"}, {Name: "/memory/classes/heap/released:bytes"}}
	held := func() int64 {
		metrics.Read(samples)
		return int64(samples[0].Value.Uint64() - samples[1].Value.Uint64())
	}
	base := held()
	done := make(chan error, 1)
	go func() { _, err := loadEmbedded(); done <- err }()
	var peak int64
	for {
		peak = max(peak, held())
		select {
		case err := <-done:
			require.NoError(t, err)
			peak = max(peak, held())
			fmt.Printf(packLoadLine, base, peak-base)
			return
		case <-time.After(time.Millisecond):
		}
	}
}

// The margin covers the whole pack load at least twice: what the pack load adds to what the runtime holds stays under
// half of jobMargin. If the pack grows past that, a small cap races the Job again. The load grows with each pack (about
// 35 to 50 MiB with subset format 1; 55 to 60 MiB with format 2, 2026-11-09, which took jobMargin from 128 to 160 MiB),
// so re-measure it at every pack bump.
//
// Measured 2026-12-05 on Linux (pack sdeVersion 3682781_20261110): the product build (-trimpath, no tags, no race) grows
// by 60.0 to 61.6 MiB over a 5.3 to 6.0 MiB start (6 runs), and `cynod engine` peaks at 69.6 to 71.9 MiB RSS through
// engine.ready (5 runs); this test alone under -race grows 60.3 to 60.8 MiB over 6.4 MiB. That is about 61 of the 72 MiB
// the bound allows, 85 %. In the whole package the earlier tests left 66 to 67 MiB live (no longer 20 to 23 MiB), and the
// same load over that leftover grew 72.9 to 73.5 MiB (GC pacing scales with the live heap), which failed the bound
// although the product had not changed. So the load is measured in a fresh re-exec'd child, as the engine's own process
// is: the child reports its baseline, which must stay small, and its growth.
func TestMemcapJobMarginCoversThePackLoad(t *testing.T) {
	cmd := exec.CommandContext(t.Context(), os.Args[0], "-test.run=^TestMemcapPackLoadChild$", "-test.v")
	cmd.Env = append(os.Environ(), packLoadChildEnv+"=1")
	out, err := cmd.CombinedOutput()
	require.NoError(t, err, "output: %s", out)
	var base, grew int64
	found := false
	for line := range strings.Lines(string(out)) {
		if _, err := fmt.Sscanf(line, packLoadLine, &base, &grew); err == nil {
			found = true
			break
		}
	}
	require.True(t, found, "no pack-load line in the child's output: %s", out)
	t.Logf("held before the pack load: %.1f MiB, growth: %.1f MiB", float64(base)/(1<<20), float64(grew)/(1<<20))
	require.Less(t, base, int64(16<<20), "the child is a fresh process; a large baseline means the measurement is not isolated")
	// The 8 MiB slack stands for the engine's own startup baseline, which the growth measurement leaves out, so the bound
	// still means "the whole process stays under jobMargin/2".
	require.Less(t, grew+8<<20, int64(jobMargin/2), "the pack load adds %d MiB", grew>>20)
}
