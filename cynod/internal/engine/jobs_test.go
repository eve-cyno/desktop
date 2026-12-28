package engine

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"math"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"eve-cyno.dev/go/data/fit"
	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/rpc"
)

// fakeSolver stands in for the pair solve: it answers at once (or, with a gate, once the gate opens or the job ends)
// with a status that cycles ok, ok_with_downgrades, no_candidate, uncertain over the pair index.
type fakeSolver struct {
	gate      chan struct{}
	ignoreCtx bool // wait for the gate even when the job ends: a pair that answers after the cancel
	panicAt   int  // a pair index that panics; -1 none
	calls     atomic.Int64
	running   chan int
	skipped   bool // the pair ends before the search (an unflyable hull): 2 evaluations, skippedSearch set
	cargo     int  // the pair's result fit carries this many cargo stacks
}

func newFakeSolver(gated bool) *fakeSolver {
	f := &fakeSolver{panicAt: -1, running: make(chan int, 1024)}
	if gated {
		f.gate = make(chan struct{})
	}
	return f
}

var fakeStatuses = []string{"ok", "ok_with_downgrades", "no_candidate", "uncertain"}

func (f *fakeSolver) solve(ctx context.Context, _ *job, k int) (SolveCore, error) {
	f.calls.Add(1)
	select {
	case f.running <- k:
	default:
	}
	if k == f.panicAt {
		panic("pair " + strconv.Itoa(k))
	}
	if f.gate != nil && f.ignoreCtx {
		<-f.gate
	} else if f.gate != nil {
		select {
		case <-f.gate:
		case <-ctx.Done():
			return SolveCore{}, ctx.Err()
		}
	}
	core := SolveCore{Status: fakeStatuses[k%len(fakeStatuses)], Changes: []SolveChange{}, Warnings: fakeWarnings(k), Evaluations: k + 1}
	if f.skipped {
		core.Status, core.Evaluations, core.skippedSearch = "no_candidate", 2, true
	}
	if f.cargo > 0 {
		core.Status = "ok"
		core.Fit = &EngineFit{HullTypeID: typeRifter, Modules: []Module{}, Drones: []Drone{}, Cargo: make([]Stack, f.cargo), Implants: []int{}}
	}
	return core, nil
}

// fakeWarnings: pair 0 an Officer warning, pair 1 a capacitor warning, the rest the empty list.
func fakeWarnings(k int) []SolveWarning {
	switch k {
	case 0:
		return []SolveWarning{{Code: "officer", Group: "high", Index: new(int), TypeID: 99, Message: "officer"}}
	case 1:
		return []SolveWarning{{Code: "capacitor", Message: "cap", Train: []SolveWarningTrain{{SkillTypeID: 3418, Level: 4}}}}
	}
	return []SolveWarning{}
}

// testClock is the job table's injectable clock.
type testClock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *testClock) now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *testClock) add(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

// jobEngine is an engine whose pair solve is f (nil: the real one) and whose job clock is the returned one.
func jobEngine(t *testing.T, f *fakeSolver) (*Engine, *testClock) {
	t.Helper()
	e := loadEngine(t)
	clock := &testClock{t: time.Date(2026, 11, 9, 12, 0, 0, 0, time.UTC)}
	e.jobs.now = clock.now
	if f != nil {
		e.jobs.solvePair = f.solve
	}
	return e, clock
}

// ships returns n ship type ids of the pack, in search order.
func ships(t *testing.T, e *Engine, n int) []int {
	t.Helper()
	var out []int
	for _, s := range e.Search {
		if s.Category == "ship" && len(out) < n {
			out = append(out, s.TypeID)
		}
	}
	require.Len(t, out, n)
	return out
}

// jobSpec is a convert spec of the Rifter golden fit under nFits refs ("f0", "f1", ...) onto hulls.
func jobSpec(t *testing.T, e *Engine, nFits int, hulls []int, skills SkillInput) JobSpec {
	t.Helper()
	ef := toEngineFit(goldenFit(t, e, "rifter.eft"))
	sp := JobSpec{Kind: "convert", Hulls: hulls, Skills: skills, Policy: fallbackPolicy()}
	for i := range nFits {
		sp.Fits = append(sp.Fits, JobFit{Ref: "f" + strconv.Itoa(i), Fit: ef})
	}
	return sp
}

func startJob(t *testing.T, e *Engine, sp JobSpec) JobStartResp {
	t.Helper()
	var r JobStartResp
	invoke(t, e, "jobStart", JobStartReq{Spec: sp}, &r)
	return r
}

func jobStatus(t *testing.T, e *Engine, id string) JobStatus {
	t.Helper()
	var s JobStatus
	invoke(t, e, "jobStatus", JobIDReq{JobID: id}, &s)
	return s
}

func waitJobState(t *testing.T, e *Engine, id, state string) JobStatus {
	t.Helper()
	var s JobStatus
	require.Eventually(t, func() bool { s = jobStatus(t, e, id); return s.State == state }, 60*time.Second, time.Millisecond,
		"job %s never reached %s", id, state)
	return s
}

func jobPage(t *testing.T, e *Engine, id string, cursor *string, limit int) JobPageResp {
	t.Helper()
	var r JobPageResp
	invoke(t, e, "jobPage", JobPageReq{JobID: id, Cursor: cursor, Limit: limit}, &r)
	return r
}

func jobsHeld(t *testing.T, e *Engine) JobsHeldResp {
	t.Helper()
	var r JobsHeldResp
	invoke(t, e, "jobsHeld", struct{}{}, &r)
	return r
}

func str(s string) *string { return &s }

// The whole life of a job on the real solver: start answers at once, the pairs run, the status counts them, a page
// serves them, the acknowledgement drops them, and the ended job expires 30 minutes after its end.
func TestJobs_Lifecycle(t *testing.T) {
	e, _ := jobEngine(t, nil)
	hulls := []int{typeRifter, 585} // Rifter, Slasher
	r := startJob(t, e, jobSpec(t, e, 1, hulls, SkillInput{Kind: "allV"}))
	require.Len(t, r.JobID, 32)
	require.Equal(t, 2, r.Pairs)
	require.Positive(t, r.EstimateMs)
	require.Equal(t, e.Meta, r.Engine)

	s := waitJobState(t, e, r.JobID, "done")
	require.Equal(t, 2, s.Total)
	require.Equal(t, 2, s.Done)
	require.Equal(t, 2, s.Unread)
	require.Equal(t, 2, s.Counts.OK+s.Counts.OKWithDowngrades+s.Counts.NoCandidate+s.Counts.Uncertain)
	require.Equal(t, r.EstimateMs, s.EstimateMs)
	require.NotNil(t, s.EndedAt)
	require.NotNil(t, s.ExpiresAt)
	require.EqualValues(t, 30*60*1000, *s.ExpiresAt-*s.EndedAt)

	p := jobPage(t, e, r.JobID, nil, maxJobPageLimit)
	require.Len(t, p.Results, 2)
	seen := map[int]bool{}
	for _, res := range p.Results {
		require.Equal(t, "f0", res.Ref)
		seen[res.HullTypeID] = true
		require.NotEmpty(t, res.Solve.Status)
		require.LessOrEqual(t, res.Solve.Evaluations, 3000)
		if res.HullTypeID == typeRifter { // the fit's own hull under all V: the original, 0 changes
			require.Equal(t, "ok", res.Solve.Status)
			require.Empty(t, res.Solve.Changes)
		}
		if res.Solve.Fit != nil {
			require.Equal(t, res.HullTypeID, res.Solve.Fit.HullTypeID)
		}
	}
	require.Equal(t, map[int]bool{typeRifter: true, 585: true}, seen)

	ack := jobPage(t, e, r.JobID, &p.Cursor, 0)
	require.Empty(t, ack.Results)
	require.Equal(t, p.Cursor, ack.Cursor)
	require.Zero(t, jobStatus(t, e, r.JobID).Unread)
	require.Zero(t, jobsHeld(t, e).Held, "an ended job with nothing unread does not hold the engine")
}

// Acknowledged paging.
func TestJobs_AckPaging(t *testing.T) {
	f := newFakeSolver(false)
	e, _ := jobEngine(t, f)
	r := startJob(t, e, jobSpec(t, e, 7, []int{typeRifter}, SkillInput{Kind: "allV"}))
	waitJobState(t, e, r.JobID, "done")
	refs := func(p JobPageResp) []string {
		out := []string{}
		for _, x := range p.Results {
			out = append(out, x.Ref)
		}
		return out
	}

	first := jobPage(t, e, r.JobID, nil, 3)
	require.Len(t, first.Results, 3)
	require.NotEmpty(t, first.Cursor)
	again := jobPage(t, e, r.JobID, nil, 3)
	require.Equal(t, refs(first), refs(again), "a page that was not acknowledged is served again")
	require.Equal(t, first.Cursor, again.Cursor)
	require.Equal(t, 7, jobStatus(t, e, r.JobID).Unread, "serving acknowledges nothing")

	second := jobPage(t, e, r.JobID, &first.Cursor, 3)
	require.Len(t, second.Results, 3)
	require.Equal(t, 4, jobStatus(t, e, r.JobID).Unread, "naming the cursor acknowledged the first page")
	noCursor := jobPage(t, e, r.JobID, nil, 3)
	require.Equal(t, refs(second), refs(noCursor), "no cursor starts at the first unacknowledged result")

	last := jobPage(t, e, r.JobID, &second.Cursor, 3)
	require.Len(t, last.Results, 1)
	require.NotEmpty(t, last.Cursor, "the last page carries a cursor")
	empty := jobPage(t, e, r.JobID, &last.Cursor, 3)
	require.Empty(t, empty.Results)
	require.Equal(t, last.Cursor, empty.Cursor, "an empty page carries a cursor")
	require.Zero(t, jobStatus(t, e, r.JobID).Unread)
	all := append(append(refs(first), refs(second)...), refs(last)...)
	require.ElementsMatch(t, []string{"f0", "f1", "f2", "f3", "f4", "f5", "f6"}, all, "every pair once")
	require.Equal(t, last.Cursor, jobPage(t, e, r.JobID, &last.Cursor, 0).Cursor, "acknowledging twice is harmless")

	other := startJob(t, e, jobSpec(t, e, 2, []int{typeRifter}, SkillInput{Kind: "allV"}))
	waitJobState(t, e, other.JobID, "done")
	otherCursor := jobPage(t, e, other.JobID, nil, 1).Cursor
	salt, _, _ := strings.Cut(last.Cursor, ".")
	for name, c := range map[string]string{
		"unknown":          "zz.1",
		"malformed":        "nonsense",
		"another job's":    otherCursor,
		"before the ack":   first.Cursor,
		"never served":     salt + ".5",
		"leading zero":     salt + ".07",
		"negative":         salt + ".-1",
		"past the results": salt + ".99",
	} {
		ee := invokeErr(t, e, "jobPage", JobPageReq{JobID: r.JobID, Cursor: str(c), Limit: 1})
		require.Equal(t, CodeBadParams, ee.Code, name)
		require.True(t, strings.HasPrefix(ee.Message, "cursor: "), "%s: %s", name, ee.Message)
	}
}

// An ended job keeps its unacknowledged results for 30 minutes after its end, then it is a tombstone: expired, its
// total and unread kept, its results gone. At most 256 tombstones, the oldest dropped.
func TestJobs_RetentionToTombstone(t *testing.T) {
	f := newFakeSolver(false)
	e, clock := jobEngine(t, f)
	r := startJob(t, e, jobSpec(t, e, 3, []int{typeRifter}, SkillInput{Kind: "allV"}))
	waitJobState(t, e, r.JobID, "done")
	p := jobPage(t, e, r.JobID, nil, 1)
	jobPage(t, e, r.JobID, &p.Cursor, 0) // one read: 2 unread

	clock.add(jobRetention - time.Second)
	s := jobStatus(t, e, r.JobID)
	require.Equal(t, "done", s.State)
	require.Equal(t, 2, s.Unread)
	require.Equal(t, 1, jobsHeld(t, e).Held)

	clock.add(time.Second)
	s = jobStatus(t, e, r.JobID)
	require.Equal(t, "expired", s.State)
	require.Equal(t, 3, s.Total)
	require.Equal(t, 2, s.Unread)
	require.NotNil(t, s.ExpiresAt)
	page := jobPage(t, e, r.JobID, nil, 50)
	require.Empty(t, page.Results, "an expired job's results are gone")
	require.Equal(t, p.Cursor, page.Cursor, "the page stays at the last acknowledged position")
	// A cursor of an expired job must still be a position the job could have served: 1 (acknowledged) to 3 (1 + 2 unread).
	salt, _, _ := strings.Cut(p.Cursor, ".")
	for _, ok := range []string{"1", "2", "3"} {
		jobPage(t, e, r.JobID, str(salt+"."+ok), 0)
	}
	for _, bad := range []string{"0", "4", "999999"} {
		ee := invokeErr(t, e, "jobPage", JobPageReq{JobID: r.JobID, Cursor: str(salt + "." + bad), Limit: 0})
		require.Equal(t, CodeBadParams, ee.Code, bad)
		require.Contains(t, ee.Message, "cursor", bad)
	}
	h := jobsHeld(t, e)
	require.Zero(t, h.Held, "a tombstone never holds the engine")
	require.Equal(t, []JobHeld{{JobID: r.JobID, State: "expired", Unread: 2, ExpiresAt: s.ExpiresAt}}, h.Jobs)

	// 256 more tombstones push the first out.
	for i := range maxJobTombs {
		x := startJob(t, e, jobSpec(t, e, 1, []int{typeRifter}, SkillInput{Kind: "allV"}))
		waitJobState(t, e, x.JobID, "done")
		clock.add(time.Millisecond) // distinct end times: the oldest is well defined
		_ = i
	}
	clock.add(jobRetention)
	h = jobsHeld(t, e)
	require.Len(t, h.Jobs, maxJobTombs)
	for _, j := range h.Jobs {
		require.Equal(t, "expired", j.State)
		require.NotEqual(t, r.JobID, j.JobID)
	}
	ee := invokeErr(t, e, "jobStatus", JobIDReq{JobID: r.JobID})
	require.Equal(t, CodeNotFound, ee.Code, "the oldest tombstone was dropped")
}

// jobCancel ends a running job (its pairs stop, nothing after the cancel is kept) and a queued one (it never runs); an
// ended job stays as it is.
func TestJobs_Cancel(t *testing.T) {
	f := newFakeSolver(true)
	f.ignoreCtx = true
	e, _ := jobEngine(t, f)
	running := startJob(t, e, jobSpec(t, e, 3, []int{typeRifter}, SkillInput{Kind: "allV"}))
	waitJobState(t, e, running.JobID, "running")
	queued := startJob(t, e, jobSpec(t, e, 2, []int{typeRifter}, SkillInput{Kind: "allV"}))
	require.Equal(t, "queued", jobStatus(t, e, queued.JobID).State)

	var c JobStatus
	invoke(t, e, "jobCancel", JobIDReq{JobID: queued.JobID}, &c)
	require.Equal(t, "cancelled", c.State)
	require.Zero(t, c.Done)
	require.NotNil(t, c.EndedAt)

	invoke(t, e, "jobCancel", JobIDReq{JobID: running.JobID}, &c)
	require.Equal(t, "cancelled", c.State)
	calls := f.calls.Load()
	require.LessOrEqual(t, calls, int64(3), "only the cancelled job's pairs ran")
	close(f.gate) // the pairs that were running answer now, after the cancel

	// Jobs run one at a time: once the next one is done, the cancelled job's pairs have all returned.
	done := startJob(t, e, jobSpec(t, e, 1, []int{typeRifter}, SkillInput{Kind: "allV"}))
	waitJobState(t, e, done.JobID, "done")
	s := jobStatus(t, e, running.JobID)
	require.Equal(t, "cancelled", s.State)
	require.Zero(t, s.Done, "no result after the cancel is kept")
	require.Empty(t, jobPage(t, e, running.JobID, nil, 50).Results)

	invoke(t, e, "jobCancel", JobIDReq{JobID: done.JobID}, &c)
	require.Equal(t, "done", c.State, "an ended job is left as it is")
	require.Equal(t, 1, c.Done)
	require.EqualValues(t, calls+1, f.calls.Load(), "the cancelled queued job never ran")
}

// A $/cancel of an in-flight jobStart leaves no job.
func TestJobs_CancelOfStartLeavesNoJob(t *testing.T) {
	t.Run("before the answer", func(t *testing.T) {
		entered := make(chan string, 1)
		f := newFakeSolver(true)
		s := startRun(t, Options{jobs: func(jt *jobTable) {
			jt.solvePair = f.solve
			jt.afterQueue = func(ctx context.Context, id string) {
				entered <- id
				<-ctx.Done()
			}
		}})
		s.ready(t)
		e := loadEngine(t)
		s.send(t, req(5, "jobStart", JobStartReq{Spec: jobSpec(t, e, 1, []int{typeRifter}, SkillInput{Kind: "allV"})}))
		id := <-entered
		s.send(t, req(0, rpc.CancelMethod, map[string]any{"id": 5}))
		// The handler drops the job once it sees the cancel; every line out answers a later id: the start got no answer.
		empty := false
		for i := 0; i < 2000 && !empty; i++ {
			s.send(t, req(1000+i, "jobsHeld", map[string]any{}))
			res, code, msg := s.reply(t, 1000+i)
			require.Empty(t, code, msg)
			var h JobsHeldResp
			require.NoError(t, json.Unmarshal(res, &h))
			if empty = len(h.Jobs) == 0; !empty {
				time.Sleep(time.Millisecond)
			}
		}
		require.True(t, empty, "no job is left behind")
		s.send(t, req(7, "jobStatus", JobIDReq{JobID: id}))
		_, code, _ := s.reply(t, 7)
		require.Equal(t, CodeNotFound, code)
	})
	t.Run("after the handler returned", func(t *testing.T) {
		e, _ := jobEngine(t, newFakeSolver(true))
		sp := jobSpec(t, e, 1, []int{typeRifter}, SkillInput{Kind: "allV"})
		raw, err := json.Marshal(JobStartReq{Spec: sp})
		require.NoError(t, err)
		start := func(cause error) string {
			ctx, cancel := context.WithCancelCause(t.Context())
			res, err := handleJobStart(ctx, e, raw)
			require.NoError(t, err)
			cancel(cause) // rpc: the cancel came before the answer was written, or the request simply ended
			return res.(JobStartResp).JobID
		}
		dropped := start(rpc.ErrCancelled)
		kept := start(nil)
		require.Eventually(t, func() bool {
			_, err := invokeRaw(t, e, "jobStatus", JobIDReq{JobID: dropped})
			var ee *Error
			return errors.As(err, &ee) && ee.Code == CodeNotFound
		}, 10*time.Second, time.Millisecond, "the job of a start the host cancelled is dropped")
		require.NotEqual(t, "expired", jobStatus(t, e, kept).State, "an answered start keeps its job")
		h := jobsHeld(t, e)
		require.Len(t, h.Jobs, 1)
		require.Equal(t, kept, h.Jobs[0].JobID)
	})
}

// jobsHeld counts the jobs that hold the engine: queued, running, or ended with unacknowledged results within
// retention. Tombstones are listed but never counted.
func TestJobs_Held(t *testing.T) {
	f := newFakeSolver(false)
	e, clock := jobEngine(t, f)
	spec := func(n int) JobSpec { return jobSpec(t, e, n, []int{typeRifter}, SkillInput{Kind: "allV"}) }
	require.Equal(t, JobsHeldResp{Jobs: []JobHeld{}}, jobsHeld(t, e))

	tomb := startJob(t, e, spec(2))
	waitJobState(t, e, tomb.JobID, "done")
	clock.add(20 * time.Minute)
	unread := startJob(t, e, spec(2))
	waitJobState(t, e, unread.JobID, "done")
	read := startJob(t, e, spec(1))
	waitJobState(t, e, read.JobID, "done")
	p := jobPage(t, e, read.JobID, nil, 50)
	jobPage(t, e, read.JobID, &p.Cursor, 0)
	clock.add(11 * time.Minute) // the first job is 31 minutes past its end, the others 11

	f.gate = make(chan struct{}) // the next jobs block
	defer close(f.gate)
	running := startJob(t, e, spec(1))
	waitJobState(t, e, running.JobID, "running")
	queued := startJob(t, e, spec(1))

	h := jobsHeld(t, e)
	require.Equal(t, 3, h.Held, "queued, running, and ended with unread results")
	var got []string
	for _, j := range h.Jobs {
		got = append(got, j.JobID+" "+j.State+" "+strconv.Itoa(j.Unread))
		if j.State == "queued" || j.State == "running" {
			require.Nil(t, j.ExpiresAt, "no expiry before the end")
		} else {
			require.NotNil(t, j.ExpiresAt)
		}
	}
	require.Equal(t, []string{
		unread.JobID + " done 2", read.JobID + " done 0", running.JobID + " running 0", queued.JobID + " queued 0",
		tomb.JobID + " expired 2",
	}, got, "the jobs in start order, the tombstones last")
}

// jobsHeld and jobDrop bypass the request semaphore: with every slot taken they still answer.
func TestJobs_HeldBypassesSemaphore(t *testing.T) {
	holding := make(chan struct{}, 64)
	ex := extras()
	ex["test.hold"] = func(ctx context.Context, _ *Engine, _ json.RawMessage) (any, error) {
		holding <- struct{}{} // inside the semaphore
		<-ctx.Done()
		return nil, ctx.Err()
	}
	s := startRun(t, Options{Extra: ex})
	s.ready(t)
	n := concurrency()
	for i := range n {
		s.send(t, req(100+i, "test.hold", map[string]any{}))
	}
	for range n {
		<-holding
	}
	s.send(t, req(1, "test.echo", map[string]any{"k": 1}))
	s.noLine(t, 300*time.Millisecond) // the semaphore is full: echo waits
	s.send(t, req(2, "jobsHeld", map[string]any{}))
	res, code, msg := s.reply(t, 2)
	require.Empty(t, code, msg)
	require.JSONEq(t, `{"held":0,"jobs":[]}`, string(res))
	s.send(t, req(3, "jobDrop", JobIDReq{JobID: strings.Repeat("ab", 16)}))
	res, code, msg = s.reply(t, 3)
	require.Empty(t, code, msg)
	require.JSONEq(t, `{"jobId":"`+strings.Repeat("ab", 16)+`","dropped":false}`, string(res))
	s.send(t, req(0, rpc.CancelMethod, map[string]any{"id": 100}))
	_, code, _ = s.reply(t, 1) // a slot freed: echo answers
	require.Empty(t, code)
}

// jobDrop cancels and deletes a job at once, queued, running, ended or expired; an unknown id answers dropped false.
func TestJobs_Drop(t *testing.T) {
	f := newFakeSolver(true)
	e, clock := jobEngine(t, f)
	spec := func(n int) JobSpec { return jobSpec(t, e, n, []int{typeRifter}, SkillInput{Kind: "allV"}) }
	drop := func(id string) bool {
		var r JobDropResp
		invoke(t, e, "jobDrop", JobIDReq{JobID: id}, &r)
		require.Equal(t, id, r.JobID)
		return r.Dropped
	}
	notFound := func(id string) {
		ee := invokeErr(t, e, "jobStatus", JobIDReq{JobID: id})
		require.Equal(t, CodeNotFound, ee.Code)
	}

	running := startJob(t, e, spec(2))
	waitJobState(t, e, running.JobID, "running")
	queued := startJob(t, e, spec(1))
	next := startJob(t, e, spec(1))
	require.True(t, drop(queued.JobID))
	notFound(queued.JobID)
	require.True(t, drop(running.JobID))
	notFound(running.JobID)
	waitJobState(t, e, next.JobID, "running") // the runner moved on, past the dropped queued job
	close(f.gate)
	waitJobState(t, e, next.JobID, "done")
	require.True(t, drop(next.JobID), "an ended job")
	notFound(next.JobID)

	gone := startJob(t, e, spec(1))
	waitJobState(t, e, gone.JobID, "done")
	clock.add(jobRetention)
	require.Equal(t, "expired", jobStatus(t, e, gone.JobID).State)
	require.True(t, drop(gone.JobID), "a tombstone")
	notFound(gone.JobID)
	require.False(t, drop(strings.Repeat("0", 32)), "an unknown id")
	require.Equal(t, JobsHeldResp{Jobs: []JobHeld{}}, jobsHeld(t, e))
}

func TestJobs_Limits(t *testing.T) {
	f := newFakeSolver(true)
	e, _ := jobEngine(t, f)
	allV := SkillInput{Kind: "allV"}
	code := func(sp JobSpec) (string, string) {
		_, err := invokeRaw(t, e, "jobStart", JobStartReq{Spec: sp})
		var ee *Error
		require.ErrorAs(t, err, &ee)
		return ee.Code, ee.Message
	}

	t.Run("pairs", func(t *testing.T) {
		c, msg := code(jobSpec(t, e, 71, ships(t, e, 71), allV)) // 5,041 pairs
		require.Equal(t, CodeTooLarge, c, msg)
		require.Contains(t, msg, "5000 pairs")
	})
	t.Run("estimate", func(t *testing.T) {
		w := e.workers
		e.workers = 1
		defer func() { e.workers = w }()
		// One worker: 543 evaluations per pair x 9.4 ms = 5,104.2 ms a pair. 355 pairs are 1,811,991 ms, over 30 minutes;
		// 352 pairs (1,796,679 ms) fit.
		c, msg := code(jobSpec(t, e, 71, ships(t, e, 5), allV))
		require.Equal(t, CodeTooLarge, c, msg)
		require.Contains(t, msg, "estimate")
		r := startJob(t, e, jobSpec(t, e, 32, ships(t, e, 11), allV))
		require.EqualValues(t, 1796679, r.EstimateMs)
		// The runner reads e.workers when the job starts: end the job before the deferred restore writes it back.
		invoke(t, e, "jobCancel", JobIDReq{JobID: r.JobID}, &JobStatus{})
		waitJobState(t, e, r.JobID, "cancelled")
		require.True(t, drop(t, e, r.JobID))
	})
	t.Run("waiting", func(t *testing.T) {
		running := startJob(t, e, jobSpec(t, e, 1, []int{typeRifter}, allV))
		waitJobState(t, e, running.JobID, "running")
		var waiting []string
		for range maxJobsWaiting {
			waiting = append(waiting, startJob(t, e, jobSpec(t, e, 1, []int{typeRifter}, allV)).JobID)
		}
		c, msg := code(jobSpec(t, e, 1, []int{typeRifter}, allV))
		require.Equal(t, CodeRateLimited, c, msg)
		invoke(t, e, "jobCancel", JobIDReq{JobID: waiting[0]}, &JobStatus{})
		startJob(t, e, jobSpec(t, e, 1, []int{typeRifter}, allV)) // a place freed
	})
	t.Run("bad params", func(t *testing.T) {
		ok := jobSpec(t, e, 2, []int{typeRifter, 585}, allV)
		with := func(f func(sp *JobSpec)) JobSpec {
			sp := ok
			sp.Fits = append([]JobFit(nil), ok.Fits...)
			sp.Hulls = append([]int(nil), ok.Hulls...)
			f(&sp)
			return sp
		}
		for name, c := range map[string]struct {
			sp   JobSpec
			path string
		}{
			"kind":       {with(func(sp *JobSpec) { sp.Kind = "refit" }), "spec.kind"},
			"no fits":    {with(func(sp *JobSpec) { sp.Fits = nil }), "spec.fits"},
			"no hulls":   {with(func(sp *JobSpec) { sp.Hulls = nil }), "spec.hulls"},
			"empty ref":  {with(func(sp *JobSpec) { sp.Fits[1].Ref = "" }), "spec.fits[1].ref"},
			"long ref":   {with(func(sp *JobSpec) { sp.Fits[1].Ref = strings.Repeat("r", 129) }), "spec.fits[1].ref"},
			"ref twice":  {with(func(sp *JobSpec) { sp.Fits[1].Ref = sp.Fits[0].Ref }), "spec.fits[1].ref"},
			"hull twice": {with(func(sp *JobSpec) { sp.Hulls[1] = sp.Hulls[0] }), "spec.hulls[1]"},
			"not a ship": {with(func(sp *JobSpec) { sp.Hulls[1] = typeArbalestHML }), "spec.hulls[1]"},
			"fit":        {with(func(sp *JobSpec) { sp.Fits[1].Fit.HullTypeID = typeArbalestHML }), "spec.fits[1].fit.hullTypeId"},
			"skills":     {with(func(sp *JobSpec) { sp.Skills = SkillInput{Kind: "most"} }), "spec.skills.kind"},
			"policy":     {with(func(sp *JobSpec) { sp.Policy.From = "x" }), "spec.policy.from"},
			"pattern":    {with(func(sp *JobSpec) { sp.Options = &SolveOptions{DamagePattern: "x"} }), "spec.options.damagePattern"},
			"module group": {with(func(sp *JobSpec) {
				sp.Fits[0].Fit.Modules = []Module{{Group: "service", TypeID: typeHML2, State: "online"}}
			}), "spec.fits[0].fit.modules[0].group"},
		} {
			c2, msg := code(c.sp)
			require.Equal(t, CodeBadParams, c2, "%s: %s", name, msg)
			require.True(t, strings.HasPrefix(msg, c.path+": "), "%s: %q starts with %q", name, msg, c.path)
		}
		for _, m := range []string{"jobStatus", "jobCancel", "jobDrop"} {
			require.Equal(t, CodeBadParams, invokeErr(t, e, m, JobIDReq{JobID: "nope"}).Code, m)
			if m != "jobDrop" {
				require.Equal(t, CodeNotFound, invokeErr(t, e, m, JobIDReq{JobID: strings.Repeat("a", 32)}).Code, m)
			}
		}
		require.Equal(t, CodeNotFound, invokeErr(t, e, "jobPage", JobPageReq{JobID: strings.Repeat("a", 32), Limit: 1}).Code)
		for _, l := range []int{-1, 51} {
			ee := invokeErr(t, e, "jobPage", JobPageReq{JobID: strings.Repeat("a", 32), Limit: l})
			require.Equal(t, CodeBadParams, ee.Code)
			require.True(t, strings.HasPrefix(ee.Message, "limit: "), ee.Message)
		}
	})
	close(f.gate)
}

func drop(t *testing.T, e *Engine, id string) bool {
	t.Helper()
	var r JobDropResp
	invoke(t, e, "jobDrop", JobIDReq{JobID: id}, &r)
	return r.Dropped
}

// The engine never writes skills, implants or results to stderr: a job under a levels pilot with
// implants, its pages, a failing job (a panicking pair) and the job calls with bad input leave no level, skill id,
// implant id, ref or result on stderr or in the log.
func TestJobs_StderrHasNoLevels(t *testing.T) {
	var logBuf bytes.Buffer
	var logMu sync.Mutex
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(writerFunc(func(p []byte) (int, error) {
		logMu.Lock()
		defer logMu.Unlock()
		return logBuf.Write(p)
	}), &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(old) })
	oldStderr := os.Stderr
	r, w, err := os.Pipe()
	require.NoError(t, err)
	os.Stderr = w
	stderr := make(chan []byte, 1)
	go func() { b, _ := io.ReadAll(r); stderr <- b }()
	restored := false
	restore := func() []byte {
		if restored {
			return nil
		}
		restored = true
		os.Stderr = oldStderr
		_ = w.Close()
		return <-stderr
	}
	t.Cleanup(func() { restore() })

	const ref = "secret-ref-7f3a"
	skills := SkillInput{Kind: "levels", Levels: []IntPair{{3413, 3}, {3425, 2}, {3318, 4}, {3300, 5}, {3327, 1}}, Implants: []int{typeEE605, 999999991}}
	e := loadEngine(t)
	sp := jobSpec(t, e, 1, []int{typeRifter}, skills)
	sp.Fits[0].Ref = ref
	s := startJob(t, e, sp)
	waitJobState(t, e, s.JobID, "done")
	p := jobPage(t, e, s.JobID, nil, 50)
	require.Len(t, p.Results, 1)
	jobPage(t, e, s.JobID, &p.Cursor, 0)
	_, _ = invokeRaw(t, e, "jobPage", JobPageReq{JobID: s.JobID, Cursor: str("bogus.3413"), Limit: 1})

	f := newFakeSolver(false)
	f.panicAt = 0
	e.jobs.solvePair = f.solve
	failed := startJob(t, e, sp)
	waitJobState(t, e, failed.JobID, "failed")
	bad := sp
	bad.Skills = SkillInput{Kind: "levels", Levels: []IntPair{{3413, 3}, {3413, 4}}}
	_, _ = invokeRaw(t, e, "jobStart", JobStartReq{Spec: bad})

	out := restore()
	logMu.Lock()
	all := string(out) + logBuf.String()
	logMu.Unlock()
	for _, needle := range []string{"levels", "3413", "3425", "3318", "3300", "3327", strconv.Itoa(typeEE605), "999999991", ref, "dps", "ehp"} {
		require.NotContains(t, all, needle)
	}
}

type writerFunc func(p []byte) (int, error)

func (f writerFunc) Write(p []byte) (int, error) { return f(p) }

// One fit the data engine refuses to expand (a 1,000-drone stack) in a job of otherwise good fits: jobStart answers
// too_large naming that fit, instead of the job failing at run time without a reason.
func TestJobs_OneTooLargeFitIsRefusedAtStart(t *testing.T) {
	f := newFakeSolver(true)
	e, _ := jobEngine(t, f)
	sp := jobSpec(t, e, 3, []int{typeRifter, 585}, SkillInput{Kind: "allV"})
	bad := sp.Fits[2].Fit
	bad.Drones = []Drone{{TypeID: idOf(t, e, "Hobgoblin I"), Quantity: 1000, Active: 0}}
	sp.Fits[2].Fit = bad
	ee := invokeErr(t, e, "jobStart", JobStartReq{Spec: sp})
	require.Equal(t, CodeTooLarge, ee.Code)
	require.Contains(t, ee.Message, "spec.fits[2].fit")
	require.Zero(t, f.calls.Load())
	require.Empty(t, jobsHeld(t, e).Jobs, "no job was made")
}

// checkFitSize copies the data engine's caps (unexported there): every boundary must agree with what Stats refuses.
func TestCheckFitSize_MatchesDataEngine(t *testing.T) {
	e := loadEngine(t)
	hob := idOf(t, e, "Hobgoblin I")
	gun := idOf(t, e, "125mm Gatling AutoCannon I")
	rig := idOf(t, e, "Small Core Defense Field Extender I")
	base := goldenFit(t, e, "rifter.eft")
	mods := func(id, n int) []fit.FitModule { return []fit.FitModule{{TypeID: id, Qty: n}} }
	cases := []struct {
		name string
		edit func(f *fit.Fit)
	}{
		{"drones 500", func(f *fit.Fit) { f.Drones = mods(hob, 500) }},
		{"drones 501", func(f *fit.Fit) { f.Drones = mods(hob, 501) }},
		{"drones 300+200", func(f *fit.Fit) { f.Drones = append(mods(hob, 300), mods(hob, 200)...) }},
		{"drones 300+201", func(f *fit.Fit) { f.Drones = append(mods(hob, 300), mods(hob, 201)...) }},
		{"drones qty 0", func(f *fit.Fit) { f.Drones = mods(hob, 0) }},
		{"high 16", func(f *fit.Fit) { f.High = mods(gun, 16) }},
		{"high 17", func(f *fit.Fit) { f.High = mods(gun, 17) }},
		{"mid 17", func(f *fit.Fit) { f.Mid = mods(gun, 17) }},
		{"low 17", func(f *fit.Fit) { f.Low = mods(gun, 17) }},
		{"rig 6", func(f *fit.Fit) { f.Rig = mods(rig, 6) }},
		{"rig 7", func(f *fit.Fit) { f.Rig = mods(rig, 7) }},
		{"subsystem 8", func(f *fit.Fit) { f.Subsystem = mods(gun, 8) }},
		{"subsystem 9", func(f *fit.Fit) { f.Subsystem = mods(gun, 9) }},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			f := base
			c.edit(&f)
			_, err := e.Gofa.Stats(context.Background(), f, fit.StatsOpts{})
			engineRefuses := errors.Is(err, fit.ErrFitTooLarge)
			ours := checkFitSize("fit", f)
			require.Equal(t, engineRefuses, ours != nil, "engine: %v; ours: %v", err, ours)
			if ours != nil {
				var ee *Error
				require.ErrorAs(t, ours, &ee)
				require.Equal(t, CodeTooLarge, ee.Code)
			}
		})
	}
}

// A pair that fails (here a panic, and an error the solve answers) fails the job, and jobStatus says why: the pair and the
// error's code with a fixed text. Neither the panic value nor the error's own message reaches the
// status: they are outside the host's closed error table and could carry the request's data.
func TestJobs_FailedJobStatusNamesTheReason(t *testing.T) {
	f := newFakeSolver(false)
	f.panicAt = 1
	e, _ := jobEngine(t, f)
	s := startJob(t, e, jobSpec(t, e, 2, []int{typeRifter}, SkillInput{Kind: "allV"}))
	st := waitJobState(t, e, s.JobID, "failed")
	require.Equal(t, "pair 1 (fits[1]): internal: a pair panicked", st.Failure)
	require.Empty(t, jobStatus(t, e, startJob(t, e, jobSpec(t, e, 1, []int{typeRifter}, SkillInput{Kind: "allV"})).JobID).Failure)

	for _, c := range []struct {
		err  error
		want string
	}{
		{&Error{Code: CodeTooLarge, Message: "fit: fit too large SECRET-1"}, "pair 0 (fits[0]): too_large: the fit is too large for the engine"},
		{&Error{Code: CodeBadParams, Message: "fit.modules[0].typeId: SECRET-2"}, "pair 0 (fits[0]): bad_params: the engine refused the fit"},
		{errors.New("SECRET-3 implant 22107"), "pair 0 (fits[0]): internal: the solve failed"},
		{&Error{Code: CodeRateLimited, Message: "SECRET-4"}, "pair 0 (fits[0]): internal: the solve failed"},
	} {
		e, _ = jobEngine(t, nil)
		e.jobs.solvePair = func(context.Context, *job, int) (SolveCore, error) { return SolveCore{}, c.err } // set before the first job starts the runner
		s = startJob(t, e, jobSpec(t, e, 1, []int{typeRifter}, SkillInput{Kind: "allV"}))
		got := waitJobState(t, e, s.JobID, "failed").Failure
		require.Equal(t, c.want, got)
		require.NotContains(t, got, "SECRET")
	}
}

// The estimate is pairs x evaluations per pair x ms per evaluation / W, with the seeds 543 (measured, 240 pairs:
// 130,360 evaluations) and 9.4. 5,000 pairs take 53.2 minutes on 8 workers, so the 30-minute guard refuses them
// (a 48-minute job, which 8.51 ms per evaluation would give, must not pass either).
func TestJobs_EstimateArithmetic(t *testing.T) {
	e := loadEngine(t)
	want := map[int]int64{1: 25521000, 4: 6380250, 8: 3190125}
	for w, ms := range want {
		e.workers = w
		require.Equal(t, ms, e.jobEstimateMs(5000), "5,000 pairs on %d workers", w)
	}
	require.Greater(t, want[8], int64(maxJobMs))
	require.Greater(t, int64(48*60*1000), int64(maxJobMs))
}

// 5,000 pairs on 8 workers are refused from the seed alone (no pair has finished); a 240-pair job's first estimate is
// within 15 % of the measured 138.6 s (TestMeasure_Batch240 on d62bb886).
func TestJobs_FirstEstimateFromTheSeed(t *testing.T) {
	e := loadEngine(t)
	e.workers = 8
	require.EqualValues(t, 543, e.convertEvaluations())
	require.Greater(t, e.jobEstimateMs(5000), int64(maxJobMs))
	require.InDelta(t, 138600, float64(e.jobEstimateMs(240)), 0.15*138600)
	_, err := handleJobStart(context.Background(), e, json.RawMessage(mustJSON(t, JobStartReq{Spec: jobSpec(t, e, 71, ships(t, e, 70), SkillInput{Kind: "allV"})})))
	var ee *Error
	require.ErrorAs(t, err, &ee)
	require.Equal(t, CodeTooLarge, ee.Code)
}

// A running mean below the busy-pool figure does not lower the estimate (an idle pool is faster than a busy one); a
// slower one raises it. The evaluations per pair follow the pairs that finish.
func TestJobs_EstimateFollowsTheRun(t *testing.T) {
	e := loadEngine(t)
	e.workers = 1
	base := e.jobEstimateMs(100)
	require.EqualValues(t, 510420, base)
	for range 200 {
		e.meter.record(2 * time.Millisecond)
	}
	require.Equal(t, base, e.jobEstimateMs(100), "a faster mean than the seed is not trusted")
	for range 200 {
		e.meter.record(18800 * time.Microsecond)
	}
	require.InDelta(t, 2*float64(base), float64(e.jobEstimateMs(100)), 2)
	for range 400 {
		e.recordConvertEvaluations(1086)
	}
	require.InDelta(t, 1086, e.convertEvaluations(), 22)
	require.InDelta(t, 4*float64(base), float64(e.jobEstimateMs(100)), 0.02*4*float64(base))
}

// The running mean of evaluations per pair still follows the pairs that searched (info shows it), but the guard's figure
// never goes below the seed.
func TestJobs_FinishedPairsFeedTheEvaluationMean(t *testing.T) {
	f := newFakeSolver(false)
	e, _ := jobEngine(t, f)
	e.workers = 8
	require.EqualValues(t, 543, e.convertEvaluations())
	s := startJob(t, e, jobSpec(t, e, 4, []int{typeRifter}, SkillInput{Kind: "allV"}))
	waitJobState(t, e, s.JobID, "done")
	require.Less(t, e.convertEvaluations(), 543.0, "the fake pairs report 1 to 4 evaluations")
	require.Greater(t, e.convertEvaluations(), 350.0, "the seed weighs ten pairs")
	require.Greater(t, e.jobEstimateMs(5000), int64(maxJobMs), "the guard never reads under the seed")
	require.EqualValues(t, math.Ceil(5000*543*defaultEvalMs/8), e.jobEstimateMs(5000))
}

// Pairs that end before the search do not enter the mean: 240 of them leave the guard's figure at the seed and the
// 4,970-pair job is still refused.
func TestJobs_PairsEndedBeforeTheSearchLeaveTheGuardAtTheSeed(t *testing.T) {
	f := newFakeSolver(false)
	f.skipped = true
	e, _ := jobEngine(t, f)
	e.workers = 8
	s := startJob(t, e, jobSpec(t, e, 6, ships(t, e, 40), SkillInput{Kind: "allZero"}))
	require.Equal(t, 240, s.Pairs)
	waitJobState(t, e, s.JobID, "done")
	require.EqualValues(t, 240, f.calls.Load())
	require.EqualValues(t, 543, e.convertEvaluations(), "no skipped pair is counted")
	require.GreaterOrEqual(t, e.jobEstimateMs(5000), int64(math.Ceil(5000*convertEvaluationsPerSolve*defaultEvalMs/8)))
	_, err := handleJobStart(context.Background(), e, json.RawMessage(mustJSON(t, JobStartReq{Spec: jobSpec(t, e, 71, ships(t, e, 70), SkillInput{Kind: "allV"})})))
	var ee *Error
	require.ErrorAs(t, err, &ee)
	require.Equal(t, CodeTooLarge, ee.Code)
}

// The real solver marks a pair on a hull the pilot cannot fly as ended before the search.
func TestJobs_UnflyableHullPairsAreMarkedSkipped(t *testing.T) {
	e := loadEngine(t)
	hulls := ships(t, e, 3)
	s := startJob(t, e, jobSpec(t, e, 1, hulls, SkillInput{Kind: "allZero"}))
	waitJobState(t, e, s.JobID, "done")
	require.EqualValues(t, 543, e.convertEvaluations(), "an unflyable pair is not a searched one")
}

// A running job has a hard deadline: it ends as failed, keeps its results and names the 30-minute limit.
func TestJobs_RunningJobEndsAtTheDeadline(t *testing.T) {
	f := newFakeSolver(true)
	e, _ := jobEngine(t, f)
	e.workers = 1
	e.jobs.jobTimeout = 150 * time.Millisecond
	s := startJob(t, e, jobSpec(t, e, 3, []int{typeRifter}, SkillInput{Kind: "allV"}))
	waitJobState(t, e, s.JobID, "running")
	f.gate <- struct{}{} // pair 0 answers; pair 1 waits for the deadline
	st := waitJobState(t, e, s.JobID, "failed")
	require.Contains(t, st.Failure, "30-minute limit")
	require.Equal(t, 1, st.Done)
	require.Len(t, jobPage(t, e, s.JobID, nil, 50).Results, 1, "the results so far stay")
}

// The ended jobs the engine keeps are capped, and so is one job's result size (scaled down from 48 MiB per job).
func TestJobs_EndedJobsAndResultSizeAreCapped(t *testing.T) {
	f := newFakeSolver(false)
	f.cargo = 1024
	e, _ := jobEngine(t, f)
	e.workers = 1
	e.jobs.maxEnded = 2
	one := resultBytes(SolveCore{Fit: &EngineFit{Cargo: make([]Stack, 1024)}})
	require.Greater(t, one, 16*1024, "a result with 1,024 stacks weighs that much")
	e.jobs.maxResultBytes = 10*one + one/2
	var ids []string
	for range 4 {
		s := startJob(t, e, jobSpec(t, e, 1, []int{typeRifter}, SkillInput{Kind: "allV"}))
		waitJobState(t, e, s.JobID, "done")
		ids = append(ids, s.JobID)
	}
	held := 0
	for _, id := range ids {
		if st := jobStatus(t, e, id); st.State != "expired" {
			held++
		} else {
			require.Equal(t, 1, st.Unread, "the evicted job keeps its count")
		}
	}
	require.Equal(t, 2, held, "at most maxEnded ended jobs hold results, the oldest are evicted")
	require.Equal(t, "expired", jobStatus(t, e, ids[0]).State)
	require.Equal(t, "done", jobStatus(t, e, ids[3]).State)

	big := startJob(t, e, jobSpec(t, e, 20, []int{typeRifter}, SkillInput{Kind: "allV"}))
	st := waitJobState(t, e, big.JobID, "failed")
	require.Contains(t, st.Failure, "result size limit")
	e.jobs.mu.Lock()
	b := e.jobs.jobs[big.JobID].resultBytes
	n := len(e.jobs.jobs[big.JobID].results)
	e.jobs.mu.Unlock()
	require.LessOrEqual(t, b, e.jobs.maxResultBytes)
	require.Equal(t, 10, n, "the results under the limit are kept")
}

// An ended job keeps its results but not its input (the pilot's skills and implants live in the fits) for the 30 minutes
// of its retention; a job cancelled before it ran lets go at once.
func TestJobs_EndedJobDropsItsInput(t *testing.T) {
	f := newFakeSolver(true)
	e, _ := jobEngine(t, f)
	sk := SkillInput{Kind: "allV"}
	inputOf := func(id string) (int, int) {
		e.jobs.mu.Lock()
		defer e.jobs.mu.Unlock()
		return len(e.jobs.jobs[id].fits), len(e.jobs.jobs[id].hulls)
	}
	running := startJob(t, e, jobSpec(t, e, 2, []int{typeRifter}, sk))
	waitJobState(t, e, running.JobID, "running")
	queued := startJob(t, e, jobSpec(t, e, 2, []int{typeRifter}, sk))
	nf, _ := inputOf(running.JobID)
	require.Equal(t, 2, nf, "a running job needs its input")
	nf, _ = inputOf(queued.JobID)
	require.Equal(t, 2, nf)
	invoke(t, e, "jobCancel", JobIDReq{JobID: queued.JobID}, &JobStatus{})
	nf, nh := inputOf(queued.JobID)
	require.Zero(t, nf+nh, "cancelled before it ran")
	close(f.gate)
	waitJobState(t, e, running.JobID, "done")
	require.Eventually(t, func() bool { a, b := inputOf(running.JobID); return a+b == 0 }, 5*time.Second, time.Millisecond)
	require.Len(t, jobPage(t, e, running.JobID, nil, 50).Results, 2, "the results stay")
}

// A job result keeps the warnings of its pair's solve, the empty list included; a real pair solve always has the key.
func TestJobs_ResultsCarryWarnings(t *testing.T) {
	e, _ := jobEngine(t, newFakeSolver(false))
	r := startJob(t, e, jobSpec(t, e, 3, []int{typeRifter}, SkillInput{Kind: "allV"}))
	waitJobState(t, e, r.JobID, "done")
	raw, err := invokeRaw(t, e, "jobPage", JobPageReq{JobID: r.JobID, Limit: maxJobPageLimit})
	require.NoError(t, err)
	var page struct {
		Results []struct {
			Ref   string
			Solve struct {
				Warnings json.RawMessage `json:"warnings"`
			} `json:"solve"`
		} `json:"results"`
	}
	require.NoError(t, json.Unmarshal(raw, &page))
	require.Len(t, page.Results, 3)
	got := map[string]string{}
	for _, res := range page.Results {
		got[res.Ref] = string(res.Solve.Warnings)
	}
	require.Equal(t, map[string]string{
		"f0": `[{"code":"officer","group":"high","index":0,"typeId":99,"message":"officer"}]`,
		"f1": `[{"code":"capacitor","message":"cap","train":[{"skillTypeId":3418,"level":4}]}]`,
		"f2": `[]`,
	}, got)
}

// A real pair solve of a job puts `warnings` on its result.
func TestJobs_RealPairHasWarningsKey(t *testing.T) {
	e, _ := jobEngine(t, nil)
	r := startJob(t, e, jobSpec(t, e, 1, []int{typeRifter}, SkillInput{Kind: "allV"}))
	waitJobState(t, e, r.JobID, "done")
	raw, err := invokeRaw(t, e, "jobPage", JobPageReq{JobID: r.JobID, Limit: maxJobPageLimit})
	require.NoError(t, err)
	require.Contains(t, string(raw), `"warnings":[]`)
}

// A job whose every pair is stored is done even when the deadline fires just before the end check.
func TestJobs_CompleteJobIsNotFailedByALateDeadline(t *testing.T) {
	e, _ := jobEngine(t, newFakeSolver(false))
	jt := e.jobs
	ctx, cancel := context.WithCancelCause(context.Background())
	cancel(errJobDeadline)
	j := &job{id: "x", state: jobRunning, total: 2, done: 2, ctx: ctx, cancel: func() {}, issued: map[int]bool{}}
	jt.mu.Lock()
	jt.settleLocked(j)
	jt.mu.Unlock()
	require.Equal(t, jobDone, j.state)
	require.Empty(t, j.failure)
	j2 := &job{id: "y", state: jobRunning, total: 2, done: 1, ctx: ctx, cancel: func() {}, issued: map[int]bool{}}
	jt.mu.Lock()
	jt.settleLocked(j2)
	jt.mu.Unlock()
	require.Equal(t, jobFailed, j2.state, "an unfinished job still fails at the deadline")
}

// The result size cap counts the results the job holds: a host that drains the job steadily passes more than the cap in
// total, an undrained job still fails at the cap.
func TestJobs_ResultSizeCapCountsHeldResultsOnly(t *testing.T) {
	f := newFakeSolver(true)
	f.cargo = 1024
	e, _ := jobEngine(t, f)
	e.workers = 1
	one := resultBytes(SolveCore{Fit: &EngineFit{Cargo: make([]Stack, 1024)}})
	e.jobs.maxResultBytes = 3*one + one/2
	s := startJob(t, e, jobSpec(t, e, 10, []int{typeRifter}, SkillInput{Kind: "allV"}))
	var cursor *string
	got := 0
	for range 10 {
		f.gate <- struct{}{}
		require.Eventually(t, func() bool { return jobStatus(t, e, s.JobID).Done == got+1 }, 5*time.Second, time.Millisecond)
		p := jobPage(t, e, s.JobID, cursor, 50)
		got += len(p.Results)
		cursor = &p.Cursor
	}
	jobPage(t, e, s.JobID, cursor, 50) // acknowledges the last page
	st := waitJobState(t, e, s.JobID, "done")
	require.Equal(t, 10, st.Done)
	require.Greater(t, 10*one, e.jobs.maxResultBytes, "the total passed the cap")
	e.jobs.mu.Lock()
	require.Zero(t, e.jobs.jobs[s.JobID].resultBytes, "everything is acknowledged")
	e.jobs.mu.Unlock()

	f2 := newFakeSolver(false)
	f2.cargo = 1024
	e2, _ := jobEngine(t, f2)
	e2.workers = 1
	e2.jobs.maxResultBytes = 3*one + one/2
	big := startJob(t, e2, jobSpec(t, e2, 10, []int{typeRifter}, SkillInput{Kind: "allV"}))
	require.Contains(t, waitJobState(t, e2, big.JobID, "failed").Failure, "result size limit")
}

// The cap on ended jobs that hold results is engine-wide, so one plugin's unread jobs used to evict another
// plugin's results. The host tags each jobStart with an opaque owner; past the cap the oldest job of the owner holding the most
// goes, so an owner loses results to another only while it holds at least as many as any other owner.
func TestJobs_EndedCapEvictsFromTheOwnerHoldingMost(t *testing.T) {
	e, clock := jobEngine(t, newFakeSolver(false))
	e.workers = 1
	e.jobs.maxEnded = 3
	start := func(owner string) string {
		t.Helper()
		var r JobStartResp
		invoke(t, e, "jobStart", map[string]any{"spec": jobSpec(t, e, 1, []int{typeRifter}, SkillInput{Kind: "allV"}), "owner": owner}, &r)
		waitJobState(t, e, r.JobID, "done")
		clock.add(time.Second)
		return r.JobID
	}
	b1 := start("o2") // the other plugin's job ends first: the oldest of all
	var a []string
	for range 5 {
		a = append(a, start("o1"))
	}
	require.Equal(t, "done", jobStatus(t, e, b1).State, "another owner's results stay")
	require.Equal(t, 1, jobStatus(t, e, b1).Unread)
	for i, id := range a {
		want := "expired"
		if i >= 3 {
			want = "done"
		}
		require.Equal(t, want, jobStatus(t, e, id).State, "o1 job %d", i)
	}
	// A tie between the owners holding the most: the oldest of their jobs goes.
	b2 := start("o2") // o1 holds 2, o2 holds 2: over the cap, the oldest of the two owners' jobs is b1
	require.Equal(t, "expired", jobStatus(t, e, b1).State)
	require.Equal(t, "done", jobStatus(t, e, a[3]).State)
	require.Equal(t, "done", jobStatus(t, e, b2).State)

	ee := invokeErr(t, e, "jobStart", map[string]any{"spec": jobSpec(t, e, 1, []int{typeRifter}, SkillInput{Kind: "allV"}), "owner": strings.Repeat("o", 65)})
	require.Equal(t, CodeBadParams, ee.Code)
	require.Equal(t, "owner: at most 64 bytes", ee.Message)
}
