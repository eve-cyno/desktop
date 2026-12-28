package engine

import (
	"context"
	"math/rand/v2"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"eve-cyno.dev/go/data/fit"
	"eve-cyno.dev/go/data/fit/gofa"
)

// blockWorkers takes every worker of p with one job-queue unit each, waiting on the returned release function. It returns
// once all of them run, so whatever the test queues next waits in the queues.
func blockWorkers(t *testing.T, p *pool) (release func()) {
	t.Helper()
	gate := make(chan struct{})
	var started sync.WaitGroup
	started.Add(p.workers)
	done := make(chan struct{})
	go func() {
		defer close(done)
		_, _ = p.do(context.Background(), queueJob, p.workers, func(context.Context, int) {
			started.Done()
			<-gate
		})
	}()
	started.Wait()
	var once sync.Once
	release = func() {
		once.Do(func() { close(gate); <-done })
	}
	t.Cleanup(release)
	return release
}

// waitQueued waits until the pool's queues hold n units.
func waitQueued(t *testing.T, p *pool, n int) {
	t.Helper()
	require.Eventually(t, func() bool { return p.queued() == n }, 10*time.Second, time.Millisecond)
}

// With job evaluations queued, a free worker takes the next interactive evaluation first.
func TestPool_InteractiveFirst(t *testing.T) {
	p := newPool(1)
	t.Cleanup(p.close)
	release := blockWorkers(t, p)

	var mu sync.Mutex
	var order []string
	rec := func(name string) func(context.Context, int) {
		return func(context.Context, int) {
			mu.Lock()
			order = append(order, name)
			mu.Unlock()
		}
	}
	var wg sync.WaitGroup
	wg.Go(func() { _, _ = p.do(context.Background(), queueJob, 3, rec("job")) })
	waitQueued(t, p, 3)
	wg.Go(func() { _, _ = p.do(context.Background(), queueInteractive, 2, rec("interactive")) })
	waitQueued(t, p, 5)
	release()
	wg.Wait()
	require.Equal(t, []string{"interactive", "interactive", "job", "job", "job"}, order)
}

// A batch's results come back in input order whatever the worker count and the completion order, and each equals the
// single evaluation of its request (Stats and Resources under the request's options).
func TestPool_ResultsInInputOrder(t *testing.T) {
	p := newPool(4)
	t.Cleanup(p.close)
	out := make([]int, 200)
	ran, err := p.do(t.Context(), queueInteractive, len(out), func(_ context.Context, i int) {
		time.Sleep(time.Duration(rand.IntN(200)) * time.Microsecond)
		out[i] = i * i
	})
	require.NoError(t, err)
	for i := range out {
		require.True(t, ran[i])
		require.Equal(t, i*i, out[i])
	}

	e := sharedEngine(t)
	var reqs []gofa.Request
	for _, name := range []string{"rifter.eft", "drake.eft", "vexor.eft"} {
		f := goldenFit(t, e, name)
		reqs = append(reqs,
			gofa.Request{Fit: f},
			gofa.Request{Fit: f, Opts: fit.StatsOpts{Skills: fit.SkillProfile{}, MissingAsZero: true}})
	}
	ev := &poolEvaluator{p: p, q: queueInteractive, g: e.GofaAmmo.WithPruning()}
	got, err := ev.EvaluateBatch(t.Context(), reqs)
	require.NoError(t, err)
	require.Len(t, got, len(reqs))
	for i, r := range reqs {
		require.NoError(t, got[i].Err, "request %d", i)
		st, err := e.GofaAmmo.Stats(t.Context(), r.Fit, r.Opts)
		require.NoError(t, err)
		res, err := e.GofaAmmo.Resources(t.Context(), r.Fit, r.Opts)
		require.NoError(t, err)
		require.Equal(t, st, got[i].Stats, "request %d stats", i)
		require.Equal(t, res, got[i].Resources, "request %d resources", i)
	}
}

// Cancelling a batch's context drops its queued evaluations: they never run, the call returns the context error at
// once, each dropped result carries it, and the pool keeps serving.
func TestPool_CancelDrops(t *testing.T) {
	p := newPool(1)
	t.Cleanup(p.close)
	release := blockWorkers(t, p)

	ctx, cancel := context.WithCancel(t.Context())
	var calls atomic.Int64
	type answer struct {
		ran []bool
		err error
	}
	ans := make(chan answer, 1)
	go func() {
		ran, err := p.do(ctx, queueInteractive, 5, func(context.Context, int) { calls.Add(1) })
		ans <- answer{ran, err}
	}()
	waitQueued(t, p, 5)
	cancel()
	var a answer
	select {
	case a = <-ans:
	case <-time.After(10 * time.Second):
		t.Fatal("a cancelled batch must return without waiting for a worker")
	}
	require.ErrorIs(t, a.err, context.Canceled)
	require.Equal(t, []bool{false, false, false, false, false}, a.ran)
	require.Zero(t, p.queued(), "the dropped units left the queue")

	// The evaluator gives a dropped request the context error.
	ev := &poolEvaluator{p: p, q: queueJob, g: sharedEngine(t).Gofa}
	ectx, ecancel := context.WithCancel(t.Context())
	type evAnswer struct {
		n   int
		err error
		ok  bool
	}
	evAns := make(chan evAnswer, 1)
	go func() {
		got, err := ev.EvaluateBatch(ectx, make([]gofa.Request, 3))
		ok := true
		for _, g := range got {
			ok = ok && g.Err != nil
		}
		evAns <- evAnswer{len(got), err, ok}
	}()
	waitQueued(t, p, 3)
	ecancel()
	ea := <-evAns
	require.ErrorIs(t, ea.err, context.Canceled)
	require.Equal(t, 3, ea.n)
	require.True(t, ea.ok, "every dropped request carries an error")

	release()
	require.Zero(t, calls.Load(), "no dropped unit ran")
	ran, err := p.do(t.Context(), queueJob, 2, func(context.Context, int) { calls.Add(1) })
	require.NoError(t, err)
	require.Equal(t, []bool{true, true}, ran)
	require.EqualValues(t, 2, calls.Load())
}

// A unit whose fn panics must not count as run (its result slot was never filled) and the batch must say so: do answers
// an error, and the panic value is in no message.
func TestPool_PanickedUnitIsNotRunAndIsAnError(t *testing.T) {
	p := newPool(2)
	defer p.close()
	ran, err := p.do(context.Background(), queueJob, 4, func(_ context.Context, i int) {
		if i == 2 {
			panic("SECRET-request-data")
		}
	})
	require.ErrorIs(t, err, errPoolPanic)
	require.NotContains(t, err.Error(), "SECRET")
	require.Equal(t, []bool{true, true, false, true}, ran)
	// The worker lives on, and a later batch is clean.
	ran, err = p.do(context.Background(), queueJob, 2, func(context.Context, int) {})
	require.NoError(t, err)
	require.Equal(t, []bool{true, true}, ran)
}

// Through the evaluator: every request of a batch whose unit panicked carries an error, never a zero Evaluation.
func TestPoolEvaluator_PanickedUnitCarriesAnError(t *testing.T) {
	p := newPool(1)
	defer p.close()
	x := &poolEvaluator{p: p, q: queueJob} // a nil engine: Stats panics on it, inside evalOne's own recovery
	out, _ := x.EvaluateBatch(context.Background(), make([]gofa.Request, 2))
	for i, ev := range out {
		require.Error(t, ev.Err, i)
		require.NotContains(t, ev.Err.Error(), "nil pointer", "the panic value is not in the message")
	}
}
