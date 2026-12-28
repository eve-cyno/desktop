package engine

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// procStatus returns the named fields of /proc/<pid>/status, in the order asked, as "Name=value".
func procStatus(pid string, names ...string) string {
	b, err := os.ReadFile("/proc/" + pid + "/status")
	if err != nil {
		return err.Error()
	}
	var out []string
	for _, n := range names {
		for _, l := range strings.Split(string(b), "\n") {
			if v, ok := strings.CutPrefix(l, n+":"); ok {
				out = append(out, n+"="+strings.Join(strings.Fields(v), ""))
			}
		}
	}
	return strings.Join(out, " ")
}

// runawayLimit is the Linux stand-in for the Job object: RLIMIT_AS at the current address space plus limitBytes, so a
// heap reservation past it fails as a Windows commit past the Job limit does.
func runawayLimit(limitBytes int64) (report func() string, err error) {
	f := strings.Fields(procStatus("self", "VmSize"))
	if len(f) != 1 || !strings.HasSuffix(f[0], "kB") {
		return nil, fmt.Errorf("no VmSize: %q", f)
	}
	kb, err := strconv.ParseInt(strings.TrimSuffix(strings.TrimPrefix(f[0], "VmSize="), "kB"), 10, 64)
	if err != nil {
		return nil, err
	}
	var lim syscall.Rlimit
	if err := syscall.Getrlimit(syscall.RLIMIT_AS, &lim); err != nil {
		return nil, err
	}
	lim.Cur = uint64(kb<<10 + limitBytes)
	if err := syscall.Setrlimit(syscall.RLIMIT_AS, &lim); err != nil {
		return nil, err
	}
	return func() string {
		return fmt.Sprintf("RLIMIT_AS=%d MiB %s", lim.Cur>>20, procStatus("self", "VmSize", "VmRSS", "Threads"))
	}, nil
}

// runawayDump logs the state of each thread of the child, then sends SIGQUIT for the Go runtime's goroutine dump (it
// streams into the log like any other child line) and gives it 3 s.
func runawayDump(t *testing.T, pid int) {
	p := strconv.Itoa(pid)
	t.Logf("dump: %s", procStatus(p, "State", "VmSize", "VmRSS", "Threads"))
	tasks, _ := filepath.Glob("/proc/" + p + "/task/*")
	for _, task := range tasks {
		stat, _ := os.ReadFile(task + "/stat")
		wchan, _ := os.ReadFile(task + "/wchan")
		t.Logf("dump: thread %s: stat %s wchan %s", filepath.Base(task), strings.TrimSpace(string(stat)), wchan)
	}
	_ = syscall.Kill(pid, syscall.SIGQUIT)
	time.Sleep(3 * time.Second)
}
