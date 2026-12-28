package engine

import (
	"encoding/json"
	"testing"
	"time"

	"eve-cyno.dev/go/data/fit/gofa"
	"github.com/stretchr/testify/require"
)

// runEvaluations runs n pruned evaluations of the Rifter golden fit through e's evaluator.
func runEvaluations(t *testing.T, e *Engine, n int) {
	t.Helper()
	p := newPool(2)
	t.Cleanup(p.close)
	f := goldenFit(t, e, "rifter.eft")
	reqs := make([]gofa.Request, n)
	for i := range reqs {
		reqs[i] = gofa.Request{Fit: f}
	}
	got, err := e.evaluator(p, queueInteractive, e.GofaAmmo.WithPruning()).EvaluateBatch(t.Context(), reqs)
	require.NoError(t, err)
	for _, g := range got {
		require.NoError(t, g.Err)
	}
}

func infoOf(t *testing.T, e *Engine) InfoResp {
	t.Helper()
	var r InfoResp
	invoke(t, e, "info", struct{}{}, &r)
	return r
}

func TestInfo_Fields(t *testing.T) {
	e := loadEngine(t)
	r := infoOf(t, e)
	require.Equal(t, defaultEvalMs, r.EvalMs)
	require.Equal(t, max(e.workers, 1), r.Workers)
	require.Equal(t, EvaluationsPerSolve{Refit: 32.4, Downgrade: 47.4, Convert: 543}, r.EvaluationsPerSolve)
	require.EqualValues(t, 30*60*1000, r.MaxJobMs)
}

func TestInfo_EvalMsMoves(t *testing.T) {
	e := loadEngine(t)
	require.Equal(t, defaultEvalMs, infoOf(t, e).EvalMs)
	runEvaluations(t, e, 49)
	require.Equal(t, defaultEvalMs, infoOf(t, e).EvalMs, "before 50 evaluations the default stands")
	runEvaluations(t, e, 251)
	got := infoOf(t, e).EvalMs
	require.NotEqual(t, defaultEvalMs, got)
	require.Greater(t, got, 0.0)
}

func TestInfo_EvalMsPerEngine(t *testing.T) {
	a, b := loadEngine(t), loadEngine(t)
	runEvaluations(t, a, 300)
	require.NotEqual(t, defaultEvalMs, infoOf(t, a).EvalMs)
	require.Equal(t, defaultEvalMs, infoOf(t, b).EvalMs, "engine b ran nothing")
}

func TestEvalMeter_Window(t *testing.T) {
	m := &evalMeter{}
	for range 200 {
		m.record(100 * time.Millisecond)
	}
	for range 200 {
		m.record(2 * time.Millisecond)
	}
	require.InDelta(t, 2.0, m.mean(10), 1e-9, "only the last 200 count")
}

func TestJobs_EstimateUsesRunningMean(t *testing.T) {
	e := loadEngine(t)
	before := e.jobEstimateMs(240)
	for range 200 {
		e.meter.record(40 * time.Millisecond)
	}
	require.Greater(t, e.jobEstimateMs(240), before*3)
}

func TestInfo_ReadyCarriesDefaults(t *testing.T) {
	s := startRun(t, Options{Extra: extras()})
	m := s.ready(t)
	var d infoFields
	require.NoError(t, json.Unmarshal(m["data"], &d))
	require.Equal(t, defaultEvalMs, d.EvalMs)
	require.Positive(t, d.Workers)
	require.Equal(t, 543.0, d.EvaluationsPerSolve.Convert)
	require.EqualValues(t, maxJobMs, d.MaxJobMs)
}
