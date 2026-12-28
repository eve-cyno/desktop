//go:build measure && linux

package engine

import (
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// The engine's measurements. Never in the default run: they take minutes and need the memory cap around the
// process. Run:
//
//	systemd-run --user --scope -q -p MemoryMax=1200M -p MemorySwapMax=0 timeout 1200 \
//	  env GOWORK=<abs> go -C cynod test -tags measure -run TestMeasure -v ./internal/engine/

// peakRSSKiB reads the process's peak resident set (VmHWM) from /proc/self/status.
func peakRSSKiB(t *testing.T) int {
	t.Helper()
	b, err := os.ReadFile("/proc/self/status")
	require.NoError(t, err)
	for _, l := range strings.Split(string(b), "\n") {
		if v, ok := strings.CutPrefix(l, "VmHWM:"); ok {
			n, err := strconv.Atoi(strings.Fields(v)[0])
			require.NoError(t, err)
			return n
		}
	}
	t.Fatal("no VmHWM in /proc/self/status")
	return 0
}

// measureHulls returns n ships of the groups of Vexor (cruiser), Brutix (battlecruiser) and Rifter (frigate), by name.
func measureHulls(t *testing.T, e *Engine, n int) []int {
	t.Helper()
	groups := map[int]bool{}
	for _, s := range e.Search {
		if s.TypeID == typeVexor || s.TypeID == typeRifter || s.Name == "Brutix" {
			groups[s.Group] = true
		}
	}
	var out []int
	for _, s := range e.Search {
		if s.Category == "ship" && groups[s.Group] && len(out) < n {
			out = append(out, s.TypeID)
		}
	}
	require.Len(t, out, n)
	return out
}

// A 240-pair convert batch (the 6 reference fits x 40 hulls, profile fitIII) under --mem-cap-mb=1024: peak RSS and
// wall time, against the estimate the job start answered.
func TestMeasure_Batch240(t *testing.T) {
	release := applyMemCap(t.Context(), 1024, func(code int) { t.Errorf("memory watchdog exit(%d)", code) }, platformLimit)
	defer release()
	e := loadEngine(t)
	sp := JobSpec{Kind: "convert", Hulls: measureHulls(t, e, 40), Skills: profileSkills(t, "fitIII"), Policy: fallbackPolicy()}
	for n := 1; n <= 6; n++ {
		sp.Fits = append(sp.Fits, JobFit{Ref: "ref" + strconv.Itoa(n), Fit: refFit(t, e, n)})
	}
	idle := peakRSSKiB(t)
	t0 := time.Now()
	r := startJob(t, e, sp)
	require.Equal(t, 240, r.Pairs)
	var st JobStatus
	require.Eventually(t, func() bool { st = jobStatus(t, e, r.JobID); return st.State != "queued" && st.State != "running" },
		20*time.Minute, 200*time.Millisecond)
	wall := time.Since(t0)
	require.Equal(t, "done", st.State)
	peak := peakRSSKiB(t)
	t.Logf("240 pairs, W %d: wall %v, estimate %d ms, evalMs now %.2f", e.workers, wall.Round(time.Millisecond), r.EstimateMs, e.evalMs())
	t.Logf("counts %+v", st.Counts)
	var evals, pairs int
	var cursor *string
	for {
		pg := jobPage(t, e, r.JobID, cursor, maxJobPageLimit)
		for _, res := range pg.Results {
			evals += res.Solve.Evaluations
			pairs++
		}
		cursor = &pg.Cursor
		if len(pg.Results) == 0 {
			break
		}
	}
	require.Equal(t, 240, pairs)
	t.Logf("evaluations: %d over %d pairs = %.1f per pair (the estimate's seed is %.0f); %.2f ms per evaluation per worker", evals, pairs,
		float64(evals)/float64(pairs), convertEvaluationsPerSolve, float64(wall.Milliseconds())*float64(e.workers)/float64(evals))
	t.Logf("peak RSS %.1f MiB (%.1f MiB before the job: test binary, pack, engine); cap 1024 MiB", float64(peak)/1024, float64(idle)/1024)
}
