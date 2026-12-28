//go:build windows || linux

package engine

import (
	"bufio"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"runtime/debug"
	"runtime/metrics"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

const jobChildEnv = "ENGINE_JOB_CHILD"

// runawayDeadline bounds the child. Past it the parent dumps what it can see of the child (runawayDump), kills it and
// fails, so the test ends in bounded time and the log shows where the child stood.
const runawayDeadline = 45 * time.Second

// TestJobChild is the body of the re-exec below; on its own it does nothing. It puts itself under the hard limit alone
// (no watchdog, no soft limit) and allocates far past it. Every line it writes goes to the parent's log as it comes:
// the setup, one line per allocation step and a progress line every 500 ms (runtime totals and, on Windows, the Job's
// own view: limit, flags, peak process memory, whether this process is in the Job, its private commit).
func TestJobChild(t *testing.T) {
	if os.Getenv(jobChildEnv) != "1" {
		t.Skip("child of TestJobLimitEndsARunawayWithExit2")
	}
	start := time.Now()
	say := func(format string, a ...any) {
		fmt.Fprintf(os.Stderr, "[%7.3fs] "+format+"\n", append([]any{time.Since(start).Seconds()}, a...)...)
	}
	gogc := debug.SetGCPercent(-1)
	debug.SetGCPercent(gogc)
	say("child: %s %s/%s cpus=%d procs=%d GOGC=%d memlimit=%d GOTRACEBACK=%q", runtime.Version(), runtime.GOOS,
		runtime.GOARCH, runtime.NumCPU(), runtime.GOMAXPROCS(0), gogc, debug.SetMemoryLimit(-1), os.Getenv("GOTRACEBACK"))
	report, err := runawayLimit(jobLimitBytes(16 << 20))
	if err != nil {
		say("hard limit: FAILED: %v", err)
		report = func() string { return "no hard limit" }
	} else {
		say("hard limit: set: %s", report())
	}
	var allocated atomic.Int64
	go func() {
		samples := []metrics.Sample{{Name: "/memory/classes/total:bytes"}, {Name: "/memory/classes/heap/released:bytes"}}
		for range time.Tick(500 * time.Millisecond) {
			metrics.Read(samples)
			say("progress: allocated=%d MiB runtime total=%d MiB released=%d MiB %s", allocated.Load()>>20,
				samples[0].Value.Uint64()>>20, samples[1].Value.Uint64()>>20, report())
		}
	}()
	var keep [][]byte
	for i := range 64 { // 1 GiB in 16 MiB steps, far past the 144 MiB limit
		say("step %d: 16 MiB more, have %d MiB", i, allocated.Load()>>20)
		b := make([]byte, 16<<20)
		for i := 0; i < len(b); i += 4096 {
			b[i] = 1
		}
		keep = append(keep, b)
		allocated.Add(16 << 20)
	}
	runtime.KeepAlive(keep)
	say("all 1 GiB allocated: the hard limit did not stop the runaway: %s", report())
	os.Exit(1) // reached only when the hard limit did not stop the runaway
}

// The backstop (layer 3) is real: a runaway that outgrows the hard limit dies in the Go runtime with "fatal error: out
// of memory", exit 2, which the host treats as an ordinary crash with back-off, like exit 3. On Windows the limit
// is the production Job object (newMemoryJob), and the exit needs its stack-overflow handler (exitOnStackOverflow):
// without it the child printed the fatal error and then hung in the runtime's exit path, 3 runs of 3. Linux ships no hard
// limit (the host polls VmRSS instead); there the child runs under RLIMIT_AS, which checks the harness and the same Go runtime path on every gate.
//
// The child's output is streamed into the log line by line (not collected at exit), process exit and pipe EOF are
// watched apart (a pipe held open by another process shows as such), and a child alive past runawayDeadline is dumped
// (Windows: each thread's PC and a scan of its stack, symbolized; Linux: thread states, then SIGQUIT) and killed.
func TestJobLimitEndsARunawayWithExit2(t *testing.T) {
	if raceDetector {
		t.Skip("the race detector's shadow memory does not fit a hard limit 144 MiB above the start")
	}
	start := time.Now()
	r, w, err := os.Pipe()
	require.NoError(t, err)
	defer r.Close()
	cmd := exec.Command(os.Args[0], "-test.run=^TestJobChild$", "-test.v")
	// GOTRACEBACK=single is the production setting (the host sets none). The Windows hang at exit was the same under system: both
	// print and call exit(2), neither crashes through the OS.
	cmd.Env = append(os.Environ(), jobChildEnv+"=1", "GOTRACEBACK=single")
	// On Linux, GOMAXPROCS=1 starts far fewer OS threads (one P removes the idle-P GC mark-worker threads; sysmon and syscall handoff can still start Ms) under the limit. The test binary links cgo, so a
	// new thread is a pthread_create with an 8 MiB stack (and glibc malloc arenas of 64 MiB), all counted by RLIMIT_AS,
	// while the heap reserves 64 MiB arenas. The first GC (at step 0) wakes idle Ps for its mark workers; with one P per
	// CPU the new threads took the headroom first in 3 to 5 runs of 100 on 32 CPUs ("runtime/cgo: pthread_create failed:
	// Resource temporarily unavailable", SIGABRT, exit 2, no "out of memory"), with GOMAXPROCS=128 in 99 of 100. A
	// harness artifact, not the product's: Linux ships no hard limit, and the Windows Job counts commit, not address
	// space. The last GOMAXPROCS in the environment wins, so an inherited one cannot undo this.
	if runtime.GOOS == "linux" {
		cmd.Env = append(cmd.Env, "GOMAXPROCS=1")
	}
	cmd.Stdout, cmd.Stderr = w, w
	require.NoError(t, cmd.Start())
	_ = w.Close() // the child holds the only write end now

	var mu sync.Mutex
	var lines []string
	logging := true
	stopLogging := func() { mu.Lock(); logging = false; mu.Unlock() }
	defer stopLogging() // a line that comes after the test ended is dropped, never logged
	eof := make(chan struct{})
	go func() {
		defer close(eof)
		sc := bufio.NewScanner(r)
		sc.Buffer(make([]byte, 64<<10), 1<<20)
		for sc.Scan() {
			mu.Lock()
			lines = append(lines, sc.Text())
			if logging {
				t.Logf("child %6.2fs| %s", time.Since(start).Seconds(), sc.Text())
			}
			mu.Unlock()
		}
	}()
	exited := make(chan error, 1)
	go func() { exited <- cmd.Wait() }()

	var waitErr error
	select {
	case waitErr = <-exited:
		t.Logf("child exited after %.2fs: %v", time.Since(start).Seconds(), waitErr)
	case <-time.After(runawayDeadline):
		t.Logf("child still running after %s; what it is doing:", runawayDeadline)
		runawayDump(t, cmd.Process.Pid)
		_ = cmd.Process.Kill()
		select {
		case err := <-exited:
			t.Logf("child ended after the kill: %v", err)
		case <-time.After(10 * time.Second):
			t.Log("child did not end within 10 s of the kill")
		}
		select {
		case <-eof:
		case <-time.After(5 * time.Second):
		}
		t.Fatalf("the runaway under the hard limit did not exit within %s (child log and dump above)", runawayDeadline)
	}
	select {
	case <-eof:
	case <-time.After(5 * time.Second):
		t.Log("the output pipe stayed open 5 s after the child exited: another process holds its write end")
	}
	stopLogging()
	mu.Lock()
	out := strings.Join(lines, "\n")
	mu.Unlock()
	var ee *exec.ExitError
	require.ErrorAs(t, waitErr, &ee, "the child must die, not exit 0 (log above)")
	require.Equal(t, 2, ee.ExitCode(), "exit code (log above)")
	require.Contains(t, out, "out of memory")
}
