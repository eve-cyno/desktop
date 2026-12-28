package engine

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"eve-cyno.dev/go/data/fit/solve"

	"github.com/eve-cyno/desktop/cynod/internal/rpc"
)

// Jobs, the engine side. The engine knows
// no plugin: the host owns the job ids (ownership, one job per plugin, lost and expired records). The host tags each
// jobStart with an opaque owner, which only the cap on ended jobs reads.
//
//   - jobStart checks the spec, queues the job and answers its random 128-bit id at once. Jobs run one at a time in FIFO
//     order; a running job's pairs run on at most W pair goroutines, each a convert solve on the pool's job queue with
//     the 3,000-evaluation cap (solve.CapJob). Results are kept in the order they finish; each names its pair.
//   - Acknowledged paging: every jobPage answer carries a cursor, the position after its last result. The results before
//     a position leave the engine only when a later jobPage names that position's cursor; a call without a cursor starts
//     at the first unacknowledged result, so a page that was served but not acknowledged is served again. A cursor that
//     is malformed, of another job, never served, or before the acknowledged position is bad_params.
//   - Retention: an ended job (done, cancelled, failed) keeps its unacknowledged results until 30 minutes after it ended
//     (the table's clock is injectable). Then it becomes a tombstone (state expired, total, unread) for the engine
//     process's life; at most 256, the oldest dropped.
//   - Bounds: a running job has a deadline of maxJobMs (it ends failed, results kept, and names the 30-minute limit); at
//     most maxJobsEnded ended jobs hold results (past it the oldest of the owner holding the most becomes a tombstone,
//     so one plugin's unread jobs cannot evict another's results); one job's results are capped by
//     maxJobResultBytes (the job fails past it and keeps what it holds). The estimate reads max(running mean, 543):
//     pairs that end before the search (skippedSearch) are not in the mean.
//   - Limits: at most 5,000 pairs and an estimate of at most 30 minutes (too_large); at most 4 jobs waiting
//     engine-wide (rate_limited).
//   - jobsHeld and jobDrop are internal: the host calls them, no plugin can (they are not in FIT_METHODS or the preload).
//     They only read or change this table and are served without the request semaphore (Run).
//   - A $/cancel of an in-flight jobStart drops the job it created (rpc.ErrCancelled), so no orphan is left.
//   - Nothing here writes to stderr: skills, implants and results never reach a log (TestJobs_StderrHasNoLevels).

const (
	maxJobPairs      = 5000
	maxJobsWaiting   = 4
	maxJobMs         = 30 * 60 * 1000
	jobRetention     = 30 * time.Minute
	maxJobTombs      = 256
	maxJobPageLimit  = 50
	maxJobRefBytes   = 128
	maxJobOwnerBytes = 64
	// maxJobsEnded caps the ended jobs that still hold unacknowledged results, engine-wide: past it the oldest end of the
	// owner that holds the most becomes a tombstone (state expired) at once. maxJobResultBytes caps one job's results
	// (estimated, see resultBytes): a job that would pass it fails and keeps what it holds. Together they bound the memory
	// of finished work (4 x 48 MiB beside the running job), where a result carries a copy of the source fit's cargo and
	// implants. maxJobOwnerBytes caps the host's owner tag.
	maxJobsEnded      = 4
	maxJobResultBytes = 48 << 20
)

// The estimate's inputs. The first one, 141.3 evaluations per solve at 10 ms, ran 2.1 times too low
// against the measured 240-pair run, and the second, 300, was still too low once the Convert double search (classic
// universe, then wide; eve-cyno-data 4147b31, aa7f33b) went in. Measured (TestMeasure_Batch240 on d62bb886, W 8):
// 138.6 s wall, 130,360 evaluations over 240 pairs = 543.2 per pair (rounded to 543), 8.51 ms per evaluation per worker.
// Now: convertEvaluationsPerSolve (543, the seed of the running mean over the finished pairs' SolveCore.Evaluations)
// and defaultEvalMs (9.4, one evaluation on a busy pool). The estimate takes the larger of the running evalMs and 9.4:
// an idle pool is faster than the busy one a job makes. 5,000 pairs: 53.2 minutes on W 8, 106 on W 4, 425 on W 1
// (7.1 hours); with the measured 8.51 ms, W 8 is still 48 minutes. The 30-minute guard (maxJobMs) refuses all of them.
const (
	convertEvaluationsPerSolve = 543.0
	defaultEvalMs              = 9.4
	evalMeanWindow             = 200 // the pairs the running mean of evaluations per pair averages over, at most
	evalMeanSeedPairs          = 10  // the seed weighs as many pairs
)

// Job states (FitJobState; "lost" is the host's).
const (
	jobQueued    = "queued"
	jobRunning   = "running"
	jobDone      = "done"
	jobCancelled = "cancelled"
	jobFailed    = "failed"
	jobExpired   = "expired"
)

// jobFit is one fit of a job: its ref and its checked solve input.
type jobFit struct {
	ref string
	in  *solveInput
}

// job is one job of the table. Every field after seq is guarded by jobTable.mu.
type job struct {
	id, salt   string
	owner      string // the host's opaque tag of the starting plugin ("" when none was sent)
	seq        int64
	fits       []jobFit
	hulls      []int
	total      int
	estimateMs int64

	state       string
	failure     string // why a failed job failed: the pair, the error code and a fixed text (guarded)
	done        int
	counts      JobCounts
	resultBytes int          // the estimated size of the results the job holds (resultBytes); acknowledged ones are subtracted
	results     []JobResult  // the unacknowledged results: position base+i is results[i]
	base        int          // the acknowledged position
	issued      map[int]bool // the positions of the cursors served after base
	endedAt     time.Time
	ctx         context.Context
	cancel      context.CancelFunc
}

func (j *job) ended() bool {
	return j.state == jobDone || j.state == jobCancelled || j.state == jobFailed
}

// jobTomb is what is left of a job after its retention: its counts and its last cursor position, no result.
type jobTomb struct {
	id, salt   string
	base       int
	total      int
	done       int
	counts     JobCounts
	unread     int
	estimateMs int64
	endedAt    time.Time
}

// jobTable is the engine's job table and its runner.
type jobTable struct {
	e *Engine

	mu        sync.Mutex
	now       func() time.Time
	jobs      map[string]*job
	waiting   []*job // queued, FIFO
	tombs     map[string]*jobTomb
	tombOrder []string
	seq       int64
	closed    bool

	wake    chan struct{}
	ctx     context.Context
	stop    context.CancelFunc
	runOnce sync.Once
	wg      sync.WaitGroup

	// Limits; the constants above, tests lower them. jobTimeout is the running job's deadline (maxJobMs).
	maxEnded       int
	maxResultBytes int
	jobTimeout     time.Duration

	// solvePair solves pair k of j (fits outer, hulls inner); tests replace it.
	solvePair func(ctx context.Context, j *job, k int) (SolveCore, error)
	// afterQueue, when set (tests), runs in jobStart once the job is queued, before the answer, with the request's
	// context.
	afterQueue func(ctx context.Context, jobID string)
}

func newJobTable(e *Engine) *jobTable {
	ctx, stop := context.WithCancel(context.Background())
	t := &jobTable{e: e, now: time.Now, jobs: map[string]*job{}, tombs: map[string]*jobTomb{},
		wake: make(chan struct{}, 1), ctx: ctx, stop: stop,
		maxEnded: maxJobsEnded, maxResultBytes: maxJobResultBytes, jobTimeout: maxJobMs * time.Millisecond}
	t.solvePair = t.solveConvertPair
	return t
}

// close cancels every job and waits for the runner.
func (t *jobTable) close() {
	t.mu.Lock()
	t.closed = true
	for _, j := range t.jobs {
		if !j.ended() {
			t.endLocked(j, jobCancelled)
		}
	}
	t.waiting = nil
	t.mu.Unlock()
	t.stop()
	t.wg.Wait()
}

// solveConvertPair is the production pair solve: fit k / len(hulls) onto hull k % len(hulls), on the job queue.
func (t *jobTable) solveConvertPair(ctx context.Context, j *job, k int) (SolveCore, error) {
	f, hull := j.fits[k/len(j.hulls)], j.hulls[k%len(j.hulls)]
	core, _, err := t.e.runSolve(ctx, queueJob, f.in, hull, solve.CapJob)
	return core, err
}

func randomHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b) // crypto/rand.Read never fails (Go 1.24+)
	return hex.EncodeToString(b)
}

// sweepLocked turns the ended jobs past their retention into tombstones.
func (t *jobTable) sweepLocked() {
	now := t.now()
	var buried []*jobTomb
	for _, j := range t.jobs {
		if !j.ended() || now.Before(j.endedAt.Add(jobRetention)) {
			continue
		}
		buried = append(buried, t.buryLocked(j))
	}
	t.orderTombsLocked(buried)
}

// buryLocked replaces an ended job by its tombstone (the results go); orderTombsLocked then lists the new ones.
func (t *jobTable) buryLocked(j *job) *jobTomb {
	delete(t.jobs, j.id)
	b := &jobTomb{id: j.id, salt: j.salt, base: j.base, total: j.total, done: j.done, counts: j.counts,
		unread: len(j.results), estimateMs: j.estimateMs, endedAt: j.endedAt}
	t.tombs[j.id] = b
	return b
}

func (t *jobTable) orderTombsLocked(buried []*jobTomb) {
	sort.Slice(buried, func(a, b int) bool { // oldest end first, then id: the order the 256 cap drops them in
		if !buried[a].endedAt.Equal(buried[b].endedAt) {
			return buried[a].endedAt.Before(buried[b].endedAt)
		}
		return buried[a].id < buried[b].id
	})
	for _, b := range buried {
		t.tombOrder = append(t.tombOrder, b.id)
	}
	for len(t.tombOrder) > maxJobTombs {
		delete(t.tombs, t.tombOrder[0])
		t.tombOrder = t.tombOrder[1:]
	}
}

// capEndedLocked buries ended jobs that hold results while more than t.maxEnded do: each time the oldest job of
// the owner holding the most (on a tie, the oldest of those owners' jobs). An owner thus loses results to another owner
// only while it holds at least as many as any other.
func (t *jobTable) capEndedLocked() {
	byOwner := map[string][]*job{}
	n := 0
	for _, j := range t.jobs {
		if j.ended() && len(j.results) > 0 {
			byOwner[j.owner] = append(byOwner[j.owner], j)
			n++
		}
	}
	older := func(a, b *job) bool { // oldest end first, then start order
		if !a.endedAt.Equal(b.endedAt) {
			return a.endedAt.Before(b.endedAt)
		}
		return a.seq < b.seq
	}
	for _, held := range byOwner {
		sort.Slice(held, func(a, b int) bool { return older(held[a], held[b]) })
	}
	var buried []*jobTomb
	for ; n > t.maxEnded; n-- {
		var victim string
		found := false
		for owner, held := range byOwner {
			if len(held) == 0 {
				continue
			}
			if !found || len(held) > len(byOwner[victim]) || (len(held) == len(byOwner[victim]) && older(held[0], byOwner[victim][0])) {
				victim, found = owner, true
			}
		}
		buried = append(buried, t.buryLocked(byOwner[victim][0]))
		byOwner[victim] = byOwner[victim][1:]
	}
	t.orderTombsLocked(buried)
}

// endLocked ends a queued or running job in state s: no result is added after it.
func (t *jobTable) endLocked(j *job, s string) {
	if j.ended() {
		return
	}
	if j.state == jobQueued {
		j.fits, j.hulls = nil, nil // never ran: nothing reads them
		for i, w := range t.waiting {
			if w == j {
				t.waiting = append(t.waiting[:i], t.waiting[i+1:]...)
				break
			}
		}
	}
	j.state, j.endedAt = s, t.now()
	if j.cancel != nil {
		j.cancel()
	}
	t.capEndedLocked()
}

// start queues a checked job. It returns rate_limited when maxJobsWaiting jobs already wait.
func (t *jobTable) start(owner string, fits []jobFit, hulls []int, estimateMs int64) (*job, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.sweepLocked()
	if t.closed {
		return nil, &Error{Code: CodeInternal, Message: "jobs: the engine is stopping"}
	}
	if len(t.waiting) >= maxJobsWaiting {
		return nil, &Error{Code: CodeRateLimited, Message: "jobs: " + itoa(maxJobsWaiting) + " jobs already wait"}
	}
	t.seq++
	j := &job{id: randomHex(16), salt: randomHex(8), owner: owner, seq: t.seq, fits: fits, hulls: hulls, total: len(fits) * len(hulls),
		estimateMs: estimateMs, state: jobQueued, issued: map[int]bool{}, results: []JobResult{}}
	t.jobs[j.id] = j
	t.waiting = append(t.waiting, j)
	t.runOnce.Do(func() {
		t.wg.Add(1)
		go t.run()
	})
	select {
	case t.wake <- struct{}{}:
	default:
	}
	return j, nil
}

// drop cancels and deletes a job or a tombstone now. It reports whether the id was known.
func (t *jobTable) drop(id string) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	if j, ok := t.jobs[id]; ok {
		t.endLocked(j, jobCancelled)
		delete(t.jobs, id)
		return true
	}
	if _, ok := t.tombs[id]; ok {
		delete(t.tombs, id)
		for i, x := range t.tombOrder {
			if x == id {
				t.tombOrder = append(t.tombOrder[:i], t.tombOrder[i+1:]...)
				break
			}
		}
		return true
	}
	return false
}

// run is the runner: one job at a time, FIFO.
func (t *jobTable) run() {
	defer t.wg.Done()
	for {
		j := t.next()
		if j == nil {
			return
		}
		t.runJob(j)
	}
}

// next takes the first waiting job and marks it running; nil once the table is closed.
func (t *jobTable) next() *job {
	for {
		t.mu.Lock()
		if t.closed {
			t.mu.Unlock()
			return nil
		}
		if len(t.waiting) > 0 {
			j := t.waiting[0]
			t.waiting = t.waiting[1:]
			j.state = jobRunning
			j.ctx, j.cancel = context.WithTimeoutCause(t.ctx, t.jobTimeout, errJobDeadline)
			t.mu.Unlock()
			return j
		}
		t.mu.Unlock()
		select {
		case <-t.wake:
		case <-t.ctx.Done():
			return nil
		}
	}
}

// runJob runs every pair of j on at most W pair goroutines. A pair that fails (any error but the job's own end) fails
// the job; its other pairs stop.
func (t *jobTable) runJob(j *job) {
	defer j.cancel()
	var next atomic.Int64
	var wg sync.WaitGroup
	for range min(max(t.e.workers, 1), j.total) {
		wg.Go(func() {
			for {
				k := int(next.Add(1) - 1)
				if k >= j.total || j.ctx.Err() != nil {
					return
				}
				res, err := t.solveSafe(j, k)
				t.mu.Lock()
				switch {
				case j.state != jobRunning: // cancelled or dropped meanwhile: the result is not kept
				case errors.Is(context.Cause(j.ctx), errJobDeadline):
					t.failDeadlineLocked(j)
				case err != nil:
					j.failure = "pair " + itoa(k) + " (fits[" + itoa(k/len(j.hulls)) + "]): " + failureOf(err)
					t.endLocked(j, jobFailed)
				case j.resultBytes+resultBytes(res) > t.maxResultBytes:
					j.failure = "pair " + itoa(k) + " (fits[" + itoa(k/len(j.hulls)) + "]): the results passed the result size limit of " +
						itoa(t.maxResultBytes>>20) + " MiB; the results so far are kept"
					t.endLocked(j, jobFailed)
				default:
					j.resultBytes += resultBytes(res)
					j.results = append(j.results, JobResult{Ref: j.fits[k/len(j.hulls)].ref, HullTypeID: j.hulls[k%len(j.hulls)], Solve: res})
					j.done++
					j.counts.add(res.Status)
					if !res.skippedSearch { // a pair that ended before the search says nothing about the cost of one
						t.e.recordConvertEvaluations(res.Evaluations)
					}
				}
				t.mu.Unlock()
				if err != nil {
					return
				}
			}
		})
	}
	wg.Wait()
	t.mu.Lock()
	t.settleLocked(j)
	t.mu.Unlock()
}

// settleLocked ends a job whose pair goroutines are all done: failed when the deadline came between two pairs and pairs are
// still missing, done otherwise (a job with every pair stored is complete even when the deadline fires just before this).
func (t *jobTable) settleLocked(j *job) {
	if j.state == jobRunning && j.done < j.total && errors.Is(context.Cause(j.ctx), errJobDeadline) {
		t.failDeadlineLocked(j)
	}
	if j.state == jobRunning {
		t.endLocked(j, jobDone)
	}
	j.fits, j.hulls = nil, nil // no pair goroutine is left: an ended job must not hold the pilot's skills and implants for its retention
}

// errJobDeadline is the cause of a running job's context once it passed maxJobMs.
var errJobDeadline = errors.New("jobs: the running job passed its deadline")

// failDeadlineLocked ends a running job at its deadline as failed; its results so far stay.
func (t *jobTable) failDeadlineLocked(j *job) {
	if j.state != jobRunning {
		return
	}
	j.failure = "the job ran past the " + itoa(maxJobMs/60000) + "-minute limit and was stopped; the results so far are kept"
	t.endLocked(j, jobFailed)
}

// resultBytes estimates the memory of one job result: its fit (modules, drones, cargo, implants) and its lists. It is an
// estimate for the caps, not a measurement; the fit's cargo is the part that grows (1,024 stacks per result).
func resultBytes(r SolveCore) int {
	n := 512 + 96*len(r.Changes) + 96*len(r.Warnings) + 64*len(r.Train) + 64*len(r.Uncertain)
	if f := r.Fit; f != nil {
		n += 64*len(f.Modules) + 24*len(f.Drones) + 16*len(f.Cargo) + 8*len(f.Implants)
	}
	return n
}

// errPairPanicked is a pair's error when its solve panicked.
var errPairPanicked = errors.New("jobs: a pair panicked")

// solveSafe solves one pair; a panic is the pair's error (the job fails, the process lives). Nothing is logged: the
// panic value could carry the request's data.
func (t *jobTable) solveSafe(j *job, k int) (res SolveCore, err error) {
	defer func() {
		if p := recover(); p != nil {
			res, err = SolveCore{}, errPairPanicked
		}
	}()
	return t.solvePair(j.ctx, j, k)
}

// failureOf is the reason a pair's error gives for a failed job: its code and a fixed text. The
// error's own message never reaches the status: jobStatus passes the host's closed error table untouched, and a message
// from the solver or a panic could carry the request's data.
func failureOf(err error) string {
	var ee *Error
	switch {
	case errors.Is(err, errPairPanicked):
		return CodeInternal + ": a pair panicked"
	case errors.As(err, &ee) && ee.Code == CodeTooLarge:
		return CodeTooLarge + ": the fit is too large for the engine"
	case errors.As(err, &ee) && ee.Code == CodeBadParams:
		return CodeBadParams + ": the engine refused the fit"
	}
	return CodeInternal + ": the solve failed"
}

func (c *JobCounts) add(status string) {
	switch status {
	case string(solve.StatusOK):
		c.OK++
	case string(solve.StatusOKWithDowngrades):
		c.OKWithDowngrades++
	case string(solve.StatusNoCandidate):
		c.NoCandidate++
	case string(solve.StatusUncertain):
		c.Uncertain++
	}
}

func epochMs(t time.Time) *int64 {
	ms := t.UnixMilli()
	return &ms
}

// statusLocked is FitJobStatus of a job or a tombstone; ok is false for an unknown id.
func (t *jobTable) statusLocked(id string) (JobStatus, bool) {
	if j, ok := t.jobs[id]; ok {
		s := JobStatus{JobID: id, State: j.state, Total: j.total, Done: j.done, Counts: j.counts, Unread: len(j.results),
			EstimateMs: j.estimateMs, Failure: j.failure, Engine: t.e.Meta}
		if j.ended() {
			s.EndedAt, s.ExpiresAt = epochMs(j.endedAt), epochMs(j.endedAt.Add(jobRetention))
		}
		return s, true
	}
	if b, ok := t.tombs[id]; ok {
		return JobStatus{JobID: id, State: jobExpired, Total: b.total, Done: b.done, Counts: b.counts, Unread: b.unread,
			EstimateMs: b.estimateMs, EndedAt: epochMs(b.endedAt), ExpiresAt: epochMs(b.endedAt.Add(jobRetention)), Engine: t.e.Meta}, true
	}
	return JobStatus{}, false
}

func (t *jobTable) status(id string) (JobStatus, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.sweepLocked()
	s, ok := t.statusLocked(id)
	if !ok {
		return JobStatus{}, notFoundJob()
	}
	return s, nil
}

// cancelJob ends a queued or running job as cancelled; an ended job or a tombstone is left as it is.
func (t *jobTable) cancelJob(id string) (JobStatus, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.sweepLocked()
	if j, ok := t.jobs[id]; ok {
		t.endLocked(j, jobCancelled)
	}
	s, ok := t.statusLocked(id)
	if !ok {
		return JobStatus{}, notFoundJob()
	}
	return s, nil
}

func notFoundJob() error { return &Error{Code: CodeNotFound, Message: "jobId: no such job"} }

// cursorOf is the cursor of a position of the job with this salt: "<salt>.<position>".
func cursorOf(salt string, pos int) string { return salt + "." + strconv.Itoa(pos) }

// parseCursor reads a cursor of the job with this salt; ok is false for a malformed cursor or another job's.
func parseCursor(c, salt string) (pos int, s string, ok bool) {
	s, n, found := strings.Cut(c, ".")
	pos, err := strconv.Atoi(n)
	if !found || err != nil || s != salt || pos < 0 || n != strconv.Itoa(pos) {
		return 0, s, false
	}
	return pos, s, true
}

// page serves jobPage: cursor (nil: none) acknowledges the results before its position and the page starts there;
// without one it starts at the first unacknowledged result.
func (t *jobTable) page(id string, cursor *string, limit int) ([]JobResult, string, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.sweepLocked()
	j, live := t.jobs[id]
	if !live {
		b, ok := t.tombs[id]
		if !ok {
			return nil, "", notFoundJob()
		}
		// An expired job's results are gone: an empty page at its last position (jobStatus says expired).
		if cursor != nil {
			pos, _, ok := parseCursor(*cursor, b.salt)
			if !ok || pos < b.base || pos > b.base+b.unread { // the positions the job could have served
				return nil, "", badParams("cursor", "not a cursor of this job")
			}
		}
		return []JobResult{}, cursorOf(b.salt, b.base), nil
	}
	start := j.base
	if cursor != nil {
		pos, _, ok := parseCursor(*cursor, j.salt)
		switch {
		case !ok:
			return nil, "", badParams("cursor", "not a cursor of this job")
		case pos < j.base:
			return nil, "", badParams("cursor", "before the acknowledged position")
		case pos > j.base && !j.issued[pos]:
			return nil, "", badParams("cursor", "not a cursor this job served")
		}
		// Acknowledge: the results before pos leave the engine.
		for _, r := range j.results[:pos-j.base] {
			j.resultBytes -= resultBytes(r.Solve)
		}
		clear(j.results[:pos-j.base])
		j.results = j.results[pos-j.base:]
		for p := range j.issued {
			if p < pos {
				delete(j.issued, p)
			}
		}
		j.base, start = pos, pos
	}
	end := min(start+limit, j.base+len(j.results))
	out := append([]JobResult{}, j.results[start-j.base:end-j.base]...)
	j.issued[end] = true
	return out, cursorOf(j.salt, end), nil
}

// held serves jobsHeld: held counts the jobs that hold the engine (queued, running, or ended with unacknowledged results
// within retention); the list has every job, tombstones last, which held never counts.
func (t *jobTable) held() JobsHeldResp {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.sweepLocked()
	live := make([]*job, 0, len(t.jobs))
	for _, j := range t.jobs {
		live = append(live, j)
	}
	sort.Slice(live, func(a, b int) bool { return live[a].seq < live[b].seq })
	out := JobsHeldResp{Jobs: []JobHeld{}}
	for _, j := range live {
		h := JobHeld{JobID: j.id, State: j.state, Unread: len(j.results)}
		if j.ended() {
			h.ExpiresAt = epochMs(j.endedAt.Add(jobRetention))
			if len(j.results) > 0 {
				out.Held++
			}
		} else {
			out.Held++
		}
		out.Jobs = append(out.Jobs, h)
	}
	for _, id := range t.tombOrder {
		b := t.tombs[id]
		out.Jobs = append(out.Jobs, JobHeld{JobID: id, State: jobExpired, Unread: b.unread, ExpiresAt: epochMs(b.endedAt.Add(jobRetention))})
	}
	return out
}

// Handlers.

// checkJobID checks the shape of a job id: 32 lower-case hex digits.
func checkJobID(id string) error {
	if len(id) != 32 {
		return badParams("jobId", "not a job id")
	}
	for _, c := range id {
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return badParams("jobId", "not a job id")
		}
	}
	return nil
}

// jobEstimateMs is the wall-time estimate of a job of n convert pairs on W workers.
func (e *Engine) jobEstimateMs(n int) int64 {
	return int64(math.Ceil(float64(n) * math.Max(e.convertEvaluations(), convertEvaluationsPerSolve) * math.Max(e.evalMs(), defaultEvalMs) / float64(max(e.workers, 1))))
}

func handleJobStart(ctx context.Context, e *Engine, raw json.RawMessage) (any, error) {
	var req JobStartReq
	if err := decodeParams(raw, &req); err != nil {
		return nil, err
	}
	if len(req.Owner) > maxJobOwnerBytes {
		return nil, badParams("owner", "at most %d bytes", maxJobOwnerBytes)
	}
	sp := req.Spec
	if _, err := checkKind("spec.kind", sp.Kind, false); err != nil {
		return nil, err
	}
	switch {
	case len(sp.Fits) == 0:
		return nil, badParams("spec.fits", "at least one entry")
	case len(sp.Hulls) == 0:
		return nil, badParams("spec.hulls", "at least one entry")
	case len(sp.Fits) > maxJobPairs || len(sp.Hulls) > maxJobPairs || len(sp.Fits)*len(sp.Hulls) > maxJobPairs:
		return nil, &Error{Code: CodeTooLarge, Message: "spec: at most " + itoa(maxJobPairs) + " pairs (fits x hulls)"}
	}
	tmpl, err := e.solveInput("spec.", solve.KindConvert, sp.Skills, sp.Policy, sp.Options)
	if err != nil {
		return nil, err
	}
	hulls := make([]int, len(sp.Hulls))
	seenHull := map[int]bool{}
	for i, h := range sp.Hulls {
		p := "spec.hulls[" + itoa(i) + "]"
		if _, err := e.checkHull(p, h); err != nil {
			return nil, err
		}
		if seenHull[h] {
			return nil, badParams(p, "listed twice")
		}
		seenHull[h], hulls[i] = true, h
	}
	fits := make([]jobFit, len(sp.Fits))
	seenRef := map[string]bool{}
	for i, f := range sp.Fits {
		p := "spec.fits[" + itoa(i) + "]"
		if f.Ref == "" || len(f.Ref) > maxJobRefBytes {
			return nil, badParams(p+".ref", "not a string of 1 to %d bytes", maxJobRefBytes)
		}
		if seenRef[f.Ref] {
			return nil, badParams(p+".ref", "listed twice")
		}
		seenRef[f.Ref] = true
		in := *tmpl
		if in.ef, in.conv, err = e.checkSolveFit(p+".fit", f.Fit); err != nil {
			return nil, err
		}
		fits[i] = jobFit{ref: f.Ref, in: &in}
	}
	pairs := len(fits) * len(hulls)
	est := e.jobEstimateMs(pairs)
	if est > maxJobMs {
		return nil, &Error{Code: CodeTooLarge, Message: "spec: the estimate (" + strconv.FormatInt(est, 10) + " ms) is over " + itoa(maxJobMs) + " ms"}
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	j, err := e.jobs.start(req.Owner, fits, hulls, est)
	if err != nil {
		return nil, err
	}
	// A $/cancel of this request, even one that comes after this handler returned but before the answer is written,
	// drops the job: the host never sees its id. The request's ordinary end has another cause.
	context.AfterFunc(ctx, func() {
		if errors.Is(context.Cause(ctx), rpc.ErrCancelled) {
			e.jobs.drop(j.id)
		}
	})
	if f := e.jobs.afterQueue; f != nil {
		f(ctx, j.id)
	}
	if err := ctx.Err(); err != nil {
		e.jobs.drop(j.id)
		return nil, err
	}
	return JobStartResp{JobID: j.id, Pairs: pairs, EstimateMs: est, Engine: e.Meta}, nil
}

func handleJobStatus(_ context.Context, e *Engine, raw json.RawMessage) (any, error) {
	var req JobIDReq
	if err := decodeParams(raw, &req); err != nil {
		return nil, err
	}
	if err := checkJobID(req.JobID); err != nil {
		return nil, err
	}
	return e.jobs.status(req.JobID)
}

func handleJobPage(_ context.Context, e *Engine, raw json.RawMessage) (any, error) {
	var req JobPageReq
	if err := decodeParams(raw, &req); err != nil {
		return nil, err
	}
	var keys map[string]json.RawMessage // the host requires limit; a missing one is not a page of 0
	_ = json.Unmarshal(raw, &keys)
	if _, ok := keys["limit"]; !ok {
		return nil, badParams("limit", "required, an integer from 0 to %d", maxJobPageLimit)
	}
	if err := checkJobID(req.JobID); err != nil {
		return nil, err
	}
	if req.Limit < 0 || req.Limit > maxJobPageLimit {
		return nil, badParams("limit", "not an integer from 0 to %d", maxJobPageLimit)
	}
	res, cursor, err := e.jobs.page(req.JobID, req.Cursor, req.Limit)
	if err != nil {
		return nil, err
	}
	return JobPageResp{Results: res, Cursor: cursor, Engine: e.Meta}, nil
}

func handleJobCancel(_ context.Context, e *Engine, raw json.RawMessage) (any, error) {
	var req JobIDReq
	if err := decodeParams(raw, &req); err != nil {
		return nil, err
	}
	if err := checkJobID(req.JobID); err != nil {
		return nil, err
	}
	return e.jobs.cancelJob(req.JobID)
}

// handleJobsHeld is internal (the host's idle check): no params.
func handleJobsHeld(_ context.Context, e *Engine, raw json.RawMessage) (any, error) {
	if t := bytes.TrimSpace(raw); len(t) > 0 && !bytes.Equal(t, []byte("null")) {
		var none struct{}
		if err := decodeParams(raw, &none); err != nil {
			return nil, err
		}
	}
	return e.jobs.held(), nil
}

// handleJobDrop is internal (the host's purge): cancel and delete a job now. An unknown id answers dropped false.
func handleJobDrop(_ context.Context, e *Engine, raw json.RawMessage) (any, error) {
	var req JobIDReq
	if err := decodeParams(raw, &req); err != nil {
		return nil, err
	}
	if err := checkJobID(req.JobID); err != nil {
		return nil, err
	}
	return JobDropResp{JobID: req.JobID, Dropped: e.jobs.drop(req.JobID)}, nil
}
