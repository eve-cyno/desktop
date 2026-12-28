package engine

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"time"

	"eve-cyno.dev/go/data/fit/gofa"
	"eve-cyno.dev/go/data/fit/solve"
)

// The evaluation pool.
//
//   - W = min(8, max(1, NumCPU-1)) workers (gofa.DefaultWorkers).
//   - The queue unit is one evaluation. There are two queues, interactive and job; a free worker always takes the next
//     interactive unit first.
//   - Each solve is one coordinating goroutine (the request goroutine of `solve`, a pair goroutine of a job). It submits one
//     round's candidates as a batch through poolEvaluator, waits for all of them and reduces them in input order.
//   - The other interactive methods (evaluate, validate, ...) are single evaluations on their request goroutine under the
//     request semaphore, never in the pool.
//   - Memory: memcap.go keeps the Go soft limit at 3/4 of the cap; the pool adds no limit of its own. W bounds the
//     evaluations in flight.
//
// Why not gofa.Pool: it has the same two queues, but its unit is a Stats call only. The solver's Evaluation needs Stats
// and Resources of the same fit (solve.Evaluator), and solve.EngineEvaluator runs the Resources half on ad-hoc
// goroutines outside any queue. Over gofa.Pool, half of every solve's work would bypass the interactive-first rule and the
// W bound, so a running job could delay an interactive solve's Resources calls. Here a unit is the whole evaluation
// (poolEvaluator.evalOne) on one worker.

// errPoolPanic is do's error when a unit's fn panicked and the context did not end. It carries no panic value: the
// value could be request data.
var errPoolPanic = errors.New("engine: an evaluation unit panicked")

// queueKind names one of the pool's two queues.
type queueKind int

const (
	queueInteractive queueKind = iota // solve
	queueJob                          // job pairs
)

// pool is a fixed set of workers over two queues. It is safe for concurrent use.
type pool struct {
	workers int

	mu     sync.Mutex
	cond   *sync.Cond
	inter  []*poolUnit
	jobs   []*poolUnit
	closed bool
	wg     sync.WaitGroup
}

// poolBatch is one do call: its function, the units not yet settled and which units ran.
type poolBatch struct {
	ctx      context.Context
	fn       func(ctx context.Context, i int)
	ran      []bool      // written by the unit's worker before it settles; read after done
	panicked atomic.Bool // a unit's fn panicked: that unit is not ran, and do answers errPoolPanic
	pending  int         // guarded by pool.mu
	done     chan struct{}
}

// poolUnit is one queued evaluation of a batch.
type poolUnit struct {
	b *poolBatch
	i int
}

// newPool starts workers workers (at least 1).
func newPool(workers int) *pool {
	p := &pool{workers: max(workers, 1)}
	p.cond = sync.NewCond(&p.mu)
	for range p.workers {
		p.wg.Add(1)
		go p.work()
	}
	return p
}

// close stops the workers once the queues are empty and waits for them. A batch still queued runs first unless its
// context ends.
func (p *pool) close() {
	p.mu.Lock()
	p.closed = true
	p.mu.Unlock()
	p.cond.Broadcast()
	p.wg.Wait()
}

// queued counts the units waiting in both queues (tests).
func (p *pool) queued() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return len(p.inter) + len(p.jobs)
}

// do runs fn(ctx, i) for every i in [0, n) on the workers, from queue q, and returns once every unit is settled.
// Cancelling ctx drops the units no worker has taken: fn never runs for them and ran[i] stays false; units already
// running finish (fn sees ctx). The error is ctx.Err(). fn must write only its own index's slot.
func (p *pool) do(ctx context.Context, q queueKind, n int, fn func(ctx context.Context, i int)) (ran []bool, err error) {
	b := &poolBatch{ctx: ctx, fn: fn, ran: make([]bool, n), pending: n, done: make(chan struct{})}
	if n == 0 {
		return b.ran, ctx.Err()
	}
	units := make([]*poolUnit, n)
	for i := range units {
		units[i] = &poolUnit{b: b, i: i}
	}
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return b.ran, fmt.Errorf("engine: evaluation pool is closed")
	}
	if q == queueInteractive {
		p.inter = append(p.inter, units...)
	} else {
		p.jobs = append(p.jobs, units...)
	}
	p.mu.Unlock()
	p.cond.Broadcast()

	stop := context.AfterFunc(ctx, func() { p.drop(b) })
	defer stop()
	<-b.done
	if err := ctx.Err(); err != nil {
		return b.ran, err
	}
	if b.panicked.Load() {
		return b.ran, errPoolPanic
	}
	return b.ran, nil
}

// drop takes the batch's queued units off both queues and settles them unrun.
func (p *pool) drop(b *poolBatch) {
	p.mu.Lock()
	defer p.mu.Unlock()
	dropped := 0
	filter := func(q []*poolUnit) []*poolUnit {
		kept := q[:0]
		for _, u := range q {
			if u.b == b {
				dropped++
				continue
			}
			kept = append(kept, u)
		}
		clear(q[len(kept):])
		return kept
	}
	p.inter = filter(p.inter)
	p.jobs = filter(p.jobs)
	b.pending -= dropped
	if dropped > 0 && b.pending == 0 { // else a worker settles the last unit and closes done
		close(b.done)
	}
}

// next blocks for the next unit, interactive first. ok is false once the pool is closed and both queues are empty.
func (p *pool) next() (u *poolUnit, ok bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for {
		switch {
		case len(p.inter) > 0:
			u, p.inter[0], p.inter = p.inter[0], nil, p.inter[1:]
			return u, true
		case len(p.jobs) > 0:
			u, p.jobs[0], p.jobs = p.jobs[0], nil, p.jobs[1:]
			return u, true
		case p.closed:
			return nil, false
		}
		p.cond.Wait()
	}
}

func (p *pool) work() {
	defer p.wg.Done()
	for {
		u, ok := p.next()
		if !ok {
			return
		}
		p.run(u)
	}
}

// run runs one unit and settles it. A unit whose context already ended does not run. A panic in fn is fn's to report
// (poolEvaluator recovers its own); here it only must not end the worker, and the batch must not count the unit as run.
func (p *pool) run(u *poolUnit) {
	b := u.b
	if b.ctx.Err() == nil {
		func() {
			defer func() {
				if recover() != nil {
					b.ran[u.i] = false // not a result: do answers errPoolPanic and the caller marks the slot
					b.panicked.Store(true)
				}
			}()
			b.ran[u.i] = true
			b.fn(b.ctx, u.i)
		}()
	}
	p.mu.Lock()
	b.pending--
	last := b.pending == 0
	p.mu.Unlock()
	if last {
		close(b.done)
	}
}

// poolEvaluator is the solver's Evaluator over the pool (solve.Evaluator): one unit per request, on queue q, evaluated
// with g (a pruned engine: the results equal the full engine's, TestPrune_EqualsFull in the data repository).
type poolEvaluator struct {
	p *pool
	q queueKind
	g *gofa.Engine
	m *evalMeter // the engine's running mean of evaluation time; nil in tests that do not read it
}

// EvaluateBatch implements solve.Evaluator: one Evaluation per request, in input order. A request the context dropped
// before it ran carries the context error, and so does the call.
func (x *poolEvaluator) EvaluateBatch(ctx context.Context, reqs []gofa.Request) ([]solve.Evaluation, error) {
	out := make([]solve.Evaluation, len(reqs))
	ran, err := x.p.do(ctx, x.q, len(reqs), func(ctx context.Context, i int) { out[i] = x.evalOne(ctx, reqs[i]) })
	for i := range out {
		if !ran[i] {
			out[i].Err = ctx.Err()
			if out[i].Err == nil {
				out[i].Err = err
			}
		}
	}
	return out, err
}

// evalOne is one evaluation: Stats, then Resources of the same fit under the same options. A panic becomes the request's
// error.
func (x *poolEvaluator) evalOne(ctx context.Context, r gofa.Request) (ev solve.Evaluation) {
	defer func() {
		if recover() != nil {
			ev = solve.Evaluation{Err: errors.New("engine: evaluation panicked")} // the value could be request data
		}
	}()
	start := time.Now()
	defer func() { x.m.record(time.Since(start)) }()
	ev.Stats, ev.Err = x.g.Stats(ctx, r.Fit, r.Opts)
	if ev.Err != nil {
		return ev
	}
	ev.Resources, ev.Err = x.g.Resources(ctx, r.Fit, r.Opts)
	return ev
}
