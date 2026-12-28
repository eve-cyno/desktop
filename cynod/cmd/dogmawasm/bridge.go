// Command dogmawasm runs the fitting engine inside a WebAssembly module. This file is the bridge core: it has no build
// tag, so it runs natively under go test and is the same code the js/wasm entry (main_js.go) wires to JavaScript.
//
// The engine speaks one JSON object per line (internal/rpc). The bridge turns that stream into "one request line in,
// one answer line out": a request goes through one ordered writer goroutine into the engine's input pipe; the engine's
// output is split into lines, events go to the event callback, every other line is the answer of the one request in
// flight. One request is in flight at a time (Go on wasm runs one goroutine at a time, so concurrent requests buy
// nothing); a second submission is refused with ErrBusy and the client queues.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"strings"
	"sync"
)

var (
	// ErrBusy: a request is in flight; the caller queues and retries after its answer.
	ErrBusy = errors.New("dogmawasm: busy: one request is in flight")
	// ErrFatal: the engine failed or ended; the bridge accepts nothing any more.
	ErrFatal = errors.New("dogmawasm: engine ended")
	// ErrClosed: Close was called.
	ErrClosed = errors.New("dogmawasm: closed")
	// ErrBadLine: the line holds a newline inside; it would reach the engine as two requests.
	ErrBadLine = errors.New("dogmawasm: request line holds a newline")
)

// cancelAnswer is the fixed answer to $/cancel. The engine never answers a notification, so forwarding it would leave
// the slot waiting for ever. Cancel is Worker termination on the client side.
const cancelAnswer = `{"id":0,"error":{"code":"not_permitted","message":"$/cancel is not supported: terminate the Worker instead"}}`

// RunFunc runs the engine on in and out until in ends. Production passes engine.Run with engine.Options{}.
type RunFunc func(ctx context.Context, in io.Reader, out io.Writer) error

// Bridge connects a RunFunc to Submit, Handle and the two callbacks.
type Bridge struct {
	run     RunFunc
	onEvent func(line string)
	onFatal func(reason string)

	pr *io.PipeReader
	pw *io.PipeWriter
	w  *orderedWriter

	ctx    context.Context
	cancel context.CancelFunc

	ready     chan struct{}
	readyOnce sync.Once

	mu     sync.Mutex
	slot   *Pending // the request in flight; nil when free
	fatal  bool
	closed bool
	once   sync.Once // Start
	fatal1 sync.Once // the fatal callback fires once
	done   chan struct{}
}

// NewBridge returns a bridge; Start launches the engine. Either callback may be nil. Both are called from goroutines
// other than the caller's, and must not call back into the bridge while holding a lock of their own.
func NewBridge(run RunFunc, onEvent func(line string), onFatal func(reason string)) *Bridge {
	pr, pw := io.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	return &Bridge{
		run: run, onEvent: onEvent, onFatal: onFatal,
		pr: pr, pw: pw, w: newOrderedWriter(pw),
		ctx: ctx, cancel: cancel,
		ready: make(chan struct{}), done: make(chan struct{}),
	}
}

// Start runs the engine in a goroutine; the call returns at once. A second call does nothing.
func (b *Bridge) Start() {
	b.once.Do(func() {
		go func() {
			defer close(b.done)
			_ = b.run(b.ctx, b.pr, &lineSplitter{emit: b.onLine})
			b.mu.Lock()
			closed := b.closed
			b.mu.Unlock()
			if !closed { // the Go main would end: nothing answers any more
				b.setFatal()
			}
		}()
	})
}

// Ready is closed when the engine has emitted engine.ready.
func (b *Bridge) Ready() <-chan struct{} { return b.ready }

// Close stops the engine (its input ends) and the writer. Not a fatal event. It does not wait for the engine.
func (b *Bridge) Close() {
	b.mu.Lock()
	if b.closed {
		b.mu.Unlock()
		return
	}
	b.closed = true
	p := b.slot
	b.slot = nil
	b.mu.Unlock()
	if p != nil {
		p.settle("", ErrClosed)
	}
	_ = b.pr.Close() // first: a writer blocked on an engine that no longer reads must fail, not hold Close
	_ = b.pw.Close()
	b.w.Close()
	b.cancel()
}

// Pending is the answer of one submitted request.
type Pending struct {
	ch chan result
}

type result struct {
	line string
	err  error
}

func (p *Pending) settle(line string, err error) {
	select {
	case p.ch <- result{line, err}:
	default:
	}
}

// Wait blocks until the engine answers, or fails with ErrFatal or ErrClosed.
func (p *Pending) Wait() (string, error) {
	r := <-p.ch
	return r.line, r.err
}

// Submit takes the slot and queues line for the engine; it never blocks. One trailing newline is dropped; a newline
// inside is ErrBadLine. $/cancel is answered locally and never reaches the engine.
func (b *Bridge) Submit(line string) (*Pending, error) {
	line = strings.TrimSuffix(line, "\n")
	if strings.Contains(line, "\n") {
		return nil, ErrBadLine
	}
	b.mu.Lock()
	if b.closed {
		b.mu.Unlock()
		return nil, ErrClosed
	}
	if b.fatal {
		b.mu.Unlock()
		return nil, ErrFatal
	}
	if b.slot != nil {
		b.mu.Unlock()
		return nil, ErrBusy
	}
	p := &Pending{ch: make(chan result, 1)}
	if isCancel(line) {
		b.mu.Unlock()
		p.settle(cancelAnswer, nil)
		return p, nil
	}
	b.slot = p
	b.mu.Unlock()
	b.w.Push(line)
	return p, nil
}

// Handle is Submit followed by Wait: one request line in, its answer line out.
func (b *Bridge) Handle(line string) (string, error) {
	p, err := b.Submit(line)
	if err != nil {
		return "", err
	}
	return p.Wait()
}

func isCancel(line string) bool {
	// A request line is up to 2-4 MiB: parse it as JSON only when it can decode to "$/cancel". The engine decodes JSON escapes, so a line that holds
	// neither the word "cancel" nor any \u escape cannot (\/ leaves the word intact); any other line is parsed.
	if !strings.Contains(line, "cancel") && !strings.Contains(line, `\u`) {
		return false
	}
	var r struct {
		Method string `json:"method"`
	}
	return json.Unmarshal([]byte(line), &r) == nil && r.Method == "$/cancel"
}

// onLine routes one output line of the engine.
func (b *Bridge) onLine(line string) {
	var h struct {
		Event *string          `json:"event"`
		ID    *json.RawMessage `json:"id"`
		Data  struct {
			Reason string `json:"reason"`
		} `json:"data"`
	}
	_ = json.Unmarshal([]byte(line), &h) // a line that is not an object has no event: it is an answer
	if h.Event != nil && h.ID == nil {
		if b.onEvent != nil {
			b.onEvent(line)
		}
		switch *h.Event {
		case "engine.ready":
			b.readyOnce.Do(func() { close(b.ready) })
		case "engine.failed":
			b.setFatal()
		}
		return
	}
	b.mu.Lock()
	p := b.slot
	b.slot = nil
	b.mu.Unlock()
	if p != nil {
		p.settle(line, nil)
	} // an answer with no request in flight is dropped
}

func (b *Bridge) setFatal() {
	b.mu.Lock()
	b.fatal = true
	p := b.slot
	b.slot = nil
	b.mu.Unlock()
	if p != nil {
		p.settle("", ErrFatal)
	}
	b.fatal1.Do(func() {
		if b.onFatal != nil {
			b.onFatal("engine")
		}
	})
}

// lineSplitter turns the engine's output stream into lines.
type lineSplitter struct {
	mu   sync.Mutex
	buf  []byte
	emit func(line string)
}

func (l *lineSplitter) Write(p []byte) (int, error) {
	l.mu.Lock()
	l.buf = append(l.buf, p...)
	var lines []string
	for {
		i := bytes.IndexByte(l.buf, '\n')
		if i < 0 {
			break
		}
		lines = append(lines, string(l.buf[:i]))
		l.buf = l.buf[i+1:]
	}
	l.mu.Unlock()
	for _, s := range lines {
		l.emit(s)
	}
	return len(p), nil
}

// orderedWriter writes pushed lines to w in push order, from one goroutine. Push never blocks (the queue is
// unbounded); the goroutine blocks on w, which on an io.Pipe means until the engine reads.
type orderedWriter struct {
	w      io.Writer
	mu     sync.Mutex
	cond   *sync.Cond
	q      []string
	closed bool
	done   chan struct{}
}

func newOrderedWriter(w io.Writer) *orderedWriter {
	o := &orderedWriter{w: w, done: make(chan struct{})}
	o.cond = sync.NewCond(&o.mu)
	go o.loop()
	return o
}

// Push queues line; the newline is added on write.
func (o *orderedWriter) Push(line string) {
	o.mu.Lock()
	if !o.closed {
		o.q = append(o.q, line)
		o.cond.Signal()
	}
	o.mu.Unlock()
}

// Close stops the goroutine after it has written what is queued, and waits for it. If w fails (the pipe is closed), the loop ends at once and the lines still queued are dropped.
func (o *orderedWriter) Close() {
	o.mu.Lock()
	o.closed = true
	o.cond.Signal()
	o.mu.Unlock()
	<-o.done
}

func (o *orderedWriter) loop() {
	defer close(o.done)
	for {
		o.mu.Lock()
		for len(o.q) == 0 && !o.closed {
			o.cond.Wait()
		}
		if len(o.q) == 0 {
			o.mu.Unlock()
			return
		}
		line := o.q[0]
		o.q = o.q[1:]
		o.mu.Unlock()
		if _, err := io.WriteString(o.w, line+"\n"); err != nil {
			return // the pipe is closed: the engine is gone
		}
	}
}
