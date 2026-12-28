package engine

import (
	"sync"
	"time"

	"eve-cyno.dev/go/data/fit/gofa"
)

// The running mean behind info's evalMs: the mean wall time of one pruned evaluation on one worker, over
// the last evalMeterWindow evaluations. Before evalMeterMin have run it answers a measured value. One meter belongs to
// one Engine (a field, never a package global), so two engines in one process keep separate means.
const (
	evalMeterWindow = 200
	evalMeterMin    = 50
)

// evalMeter is a ring of the last evalMeterWindow evaluation times. It is safe for concurrent use.
type evalMeter struct {
	mu   sync.Mutex
	ms   [evalMeterWindow]float64
	n    int // evaluations recorded, capped at evalMeterWindow
	next int
	sum  float64
}

// record adds one evaluation time. A nil meter ignores it.
func (m *evalMeter) record(d time.Duration) {
	if m == nil {
		return
	}
	v := float64(d) / float64(time.Millisecond)
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.n == evalMeterWindow {
		m.sum -= m.ms[m.next]
	} else {
		m.n++
	}
	m.ms[m.next] = v
	m.sum += v
	m.next = (m.next + 1) % evalMeterWindow
}

// mean is the mean over the window, or def while fewer than evalMeterMin evaluations have run.
func (m *evalMeter) mean(def float64) float64 {
	if m == nil {
		return def
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.n < evalMeterMin {
		return def
	}
	return m.sum / float64(m.n)
}

// EvaluationsPerSolve is the measured mean of evaluations per solve, by kind.
type EvaluationsPerSolve struct {
	Refit     float64 `json:"refit"`
	Downgrade float64 `json:"downgrade"`
	Convert   float64 `json:"convert"`
}

// evaluationsPerSolve is info's table: the measured refit and downgrade means; Convert is the engine's running mean (Engine.convertEvaluations).
var evaluationsPerSolve = EvaluationsPerSolve{Refit: 32.4, Downgrade: 47.4, Convert: convertEvaluationsPerSolve}

// recordConvertEvaluations adds the evaluations one finished convert pair took to the running mean (the seed
// weighs evalMeanSeedPairs pairs; the mean averages over at most evalMeanWindow pairs).
func (e *Engine) recordConvertEvaluations(n int) {
	e.convMu.Lock()
	defer e.convMu.Unlock()
	if e.convN == 0 { // the seed counts as evalMeanSeedPairs finished pairs
		e.convMean, e.convN = convertEvaluationsPerSolve, evalMeanSeedPairs
	}
	if e.convN < evalMeanWindow {
		e.convN++
	}
	e.convMean += (float64(n) - e.convMean) / float64(e.convN+1)
}

// convertEvaluations is the mean evaluations of a convert pair: the seed until a pair finished.
func (e *Engine) convertEvaluations() float64 {
	e.convMu.Lock()
	defer e.convMu.Unlock()
	if e.convN == 0 {
		return convertEvaluationsPerSolve
	}
	return e.convMean
}

// evalMs is the running mean of one evaluation in ms, the measured value until enough have run.
func (e *Engine) evalMs() float64 { return e.meter.mean(defaultEvalMs) }

// infoFields are the solver figures info and engine.ready carry.
type infoFields struct {
	EvalMs              float64             `json:"evalMs"`
	Workers             int                 `json:"workers"`
	EvaluationsPerSolve EvaluationsPerSolve `json:"evaluationsPerSolve"`
	MaxJobMs            int64               `json:"maxJobMs"`
}

func (e *Engine) infoFields() infoFields {
	return infoFields{EvalMs: e.evalMs(), Workers: max(e.workers, 1), EvaluationsPerSolve: e.evaluationsPerSolveNow(), MaxJobMs: maxJobMs}
}

// evaluator is the solver's Evaluator over the engine's pool; it feeds the engine's meter.
func (e *Engine) evaluator(p *pool, q queueKind, g *gofa.Engine) *poolEvaluator {
	return &poolEvaluator{p: p, q: q, g: g, m: e.meter}
}

func (e *Engine) evaluationsPerSolveNow() EvaluationsPerSolve {
	t := evaluationsPerSolve
	t.Convert = e.convertEvaluations()
	return t
}
