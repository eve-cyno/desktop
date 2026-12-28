//go:build !race

package engine

import (
	"strconv"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"eve-cyno.dev/go/data/fit/solve"
)

// Timing tests: -race slows evaluation several times, so this file builds without it only.
// test.sh runs cynod tests only under -race, so it never runs these; they are run on their own:
//
//	go -C cynod test -run Timing ./internal/engine/
//
// The slowest pairs were measured on 2026-11-09 over the 6 reference fits x the 8 reference profiles x refit, downgrade and
// convert onto Vexor, Thorax, Myrmidon, Brutix, Rifter and Megathron (384 solves through the solve method, 8 workers,
// 32-thread machine, no race):
//   - reference 3 (Cerberus) for `missiler`, convert to Rifter: 2.2 s, 732 evaluations, no_candidate (with the report);
//   - reference 5 (Megathron) for `fitIII`, downgrade: 1.7 s, 668 evaluations (the measured maximum).
//
// The bound is 30 s for an interactive solve. One worker is the 2-core case (W = max(1, NumCPU-1)).

// slowestSolves are the measured slowest requests.
func slowestSolves(t *testing.T, e *Engine) map[string]SolveReq {
	return map[string]SolveReq{
		"ref3 missiler convert to Rifter": {Kind: "convert", Fit: refFit(t, e, 3), Skills: profileSkills(t, "missiler"),
			Policy: fallbackPolicy(), Target: &SolveTarget{HullTypeID: typeRifter}},
		"ref5 fitIII downgrade": {Kind: "downgrade", Fit: refFit(t, e, 5), Skills: profileSkills(t, "fitIII"), Policy: fallbackPolicy()},
	}
}

// timedSolve runs one solve and returns its wall time.
func timedSolve(t *testing.T, e *Engine, r SolveReq) (time.Duration, SolveResp) {
	t.Helper()
	t0 := time.Now()
	res := solveAs(t, e, r)
	return time.Since(t0), res
}

func TestTiming_SolveUnder30s(t *testing.T) {
	for _, workers := range []int{0, 1} {
		e := loadEngine(t)
		if workers > 0 {
			e.workers = workers // before the pool starts
		}
		for name, r := range slowestSolves(t, e) {
			d, res := timedSolve(t, e, r)
			t.Logf("W %d, %s: %v, %d evaluations, %s", e.workers, name, d.Round(time.Millisecond), res.Evaluations, res.Status)
			require.LessOrEqual(t, res.Evaluations, solve.CapInteractive)
			require.Less(t, d, 30*time.Second, "W %d, %s", e.workers, name)
		}
	}
}

// An interactive solve while a convert job runs: the job's W pair goroutines keep the job queue full, interactive
// units go first, so the solve stays under 30 s.
func TestTiming_SolveDuringRunningJobUnder30s(t *testing.T) {
	e := loadEngine(t)
	// References 2, 5 and 6 for `fitIII` onto 8 hulls: 24 pairs of about a second each, longer than the solves below.
	sp := JobSpec{Kind: "convert", Hulls: []int{typeRifter, 585, typeVexor, 627, 24700, 16229, typeMegathron, 643},
		Skills: profileSkills(t, "fitIII"), Policy: fallbackPolicy()}
	for _, n := range []int{2, 5, 6} {
		sp.Fits = append(sp.Fits, JobFit{Ref: "ref" + strconv.Itoa(n), Fit: refFit(t, e, n)})
	}
	job := startJob(t, e, sp)
	require.Eventually(t, func() bool { p := e.pool(); return p != nil && p.queued() > 0 }, 30*time.Second, time.Millisecond,
		"the job's units fill the job queue")

	for name, r := range slowestSolves(t, e) {
		d, res := timedSolve(t, e, r)
		t.Logf("during a job, %s: %v, %d evaluations, %s", name, d.Round(time.Millisecond), res.Evaluations, res.Status)
		require.Less(t, d, 30*time.Second, name)
	}
	s := jobStatus(t, e, job.JobID)
	t.Logf("the job meanwhile: %s, %d of %d pairs", s.State, s.Done, s.Total)
	require.Equal(t, "running", s.State, "the job ran alongside the solves")
	invoke(t, e, "jobCancel", JobIDReq{JobID: job.JobID}, &JobStatus{})
}
