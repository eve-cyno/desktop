// Package rpc is cynod's stdio protocol: one JSON request per line in, one response or event per line out. The one
// notification, CancelMethod, has no response. Only the parent process holds the pipes, so there is no socket and no
// token.
package rpc

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"regexp"
	"strconv"
	"sync"
	"time"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

type request struct {
	ID     int64           `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}

type rpcError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type response struct {
	ID     int64     `json:"id"`
	Result any       `json:"result,omitempty"`
	Error  *rpcError `json:"error,omitempty"`
}

type event struct {
	Event string `json:"event"`
	Data  any    `json:"data"`
}

// MaxLineBytes is the longest request line Serve reads (the newline not counted). A longer line is answered too_large
// and skipped; the server goes on with the next line.
const MaxLineBytes = 4 << 20

// Handler serves one method.
type Handler func(ctx context.Context, params json.RawMessage) (any, error)

// CancelMethod is the host's notification {"id":0,"method":"$/cancel","params":{"id":N}}: the host stopped waiting for
// request N (its own limit for the call passed). Serve cancels that request's context and never answers N or the
// notification itself; an id that is not running is ignored.
const CancelMethod = "$/cancel"

// ErrCancelled is the cause (context.Cause) of a request context that a CancelMethod notification ended. A request that
// ends any other way (answered, or the whole server stopping) has another cause, so a handler that leaves work behind
// can undo it only when the host gave up on the request: its response is then never written.
var ErrCancelled = errors.New("rpc: the host cancelled the request")

// Server dispatches requests to handlers and writes responses and events.
type Server struct {
	mu       sync.Mutex // guards enc and calls: a response is checked against its cancel and written under one lock
	enc      *json.Encoder
	handlers map[string]Handler
	calls    map[int64]*call // the running requests by id, for $/cancel

	// afterMark, when set (tests), runs in cancelCall between marking a call cancelled and cancelling its context.
	afterMark func()
}

// call is one running request.
type call struct {
	cancel    context.CancelCauseFunc
	cancelled bool // a $/cancel named it: its response is dropped (guarded by Server.mu)
}

// NewServer writes to w (stdout in production; nothing else may write there).
func NewServer(w io.Writer) *Server {
	return &Server{enc: json.NewEncoder(w), handlers: map[string]Handler{}, calls: map[int64]*call{}}
}

// Handle registers a method. Call it before Serve.
func (s *Server) Handle(method string, h Handler) { s.handlers[method] = h }

// Emit writes one event line; safe for concurrent use. A failed write is logged, as every write is.
func (s *Server) Emit(name string, data any) { _ = s.write(event{Event: name, Data: data}) }

func (s *Server) write(v any) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.writeLocked(v)
}

// writeLocked encodes one line; the caller holds s.mu.
func (s *Server) writeLocked(v any) error {
	err := s.enc.Encode(v)
	if err != nil {
		slog.Error("rpc write", "err", err)
	}
	return err
}

// finish ends request c: it leaves the cancel map and its response r is written, unless a $/cancel named it first.
// The check and the write share one lock, so a cancel either comes before (no response) or finds nothing to cancel.
// When r cannot be encoded the host still gets an error for that id instead of silence, with a fixed text.
func (s *Server) finish(c *call, r response) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.calls[r.ID] == c { // a later request that reused the id owns the entry now
		delete(s.calls, r.ID)
	}
	if c.cancelled {
		return
	}
	if err := s.writeLocked(r); err != nil && r.Error == nil {
		_ = s.writeLocked(response{ID: r.ID, Error: &rpcError{Code: apperr.Internal, Message: "encode response failed"}}) // a fixed text: the encoder's can quote the result
	}
}

// cancelCall serves $/cancel: it cancels the running request the params name. Anything else (an id that is not
// running, params without a numeric id) is ignored; nothing is ever written.
func (s *Server) cancelCall(raw json.RawMessage) {
	p, err := Params[struct {
		ID *int64 `json:"id"`
	}](raw)
	if err != nil || p.ID == nil {
		return
	}
	// The context is cancelled under the lock that marks the call: a handler that finishes in between would otherwise
	// drop its response (finish) and end the context with plain context.Canceled first, leaving the work it made behind.
	s.mu.Lock()
	defer s.mu.Unlock()
	c := s.calls[*p.ID]
	if c == nil {
		return
	}
	c.cancelled = true
	delete(s.calls, *p.ID)
	if f := s.afterMark; f != nil {
		f()
	}
	c.cancel(ErrCancelled)
}

// Serve reads requests until r ends or ctx is cancelled; each request runs in its own goroutine, with its own context
// that a CancelMethod notification for its id cancels. A line over MaxLineBytes is answered too_large and skipped (one such line used to end Serve, and with it the fitting engine every plugin shares).
// A cancelled ctx (SIGTERM) returns nil even while r blocks; the reader goroutine then lingers until r closes.
// Running handlers get HandlerGrace to finish after the cancellation; a handler that ignores ctx (for example one blocked
// in a keychain call) is left behind, because the process is about to exit.
func (s *Server) Serve(ctx context.Context, r io.Reader) error {
	br := bufio.NewReaderSize(r, 64*1024)
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	var wg sync.WaitGroup
	lines := make(chan inLine)
	scanErr := make(chan error, 1)
	go func() {
		defer close(lines)
		for {
			l, err := readLine(br)
			if errors.Is(err, io.EOF) {
				scanErr <- nil
				return
			}
			if err != nil {
				scanErr <- err
				return
			}
			select {
			case lines <- l:
			case <-ctx.Done():
				return
			}
		}
	}()
	var serveErr error
loop:
	for {
		var l inLine
		select {
		case got, ok := <-lines:
			if !ok {
				break loop
			}
			l = got
		case <-ctx.Done():
			break loop
		}
		if ctx.Err() != nil { // select picks at random when a line and the cancellation are ready together
			break loop
		}
		if l.over { // the host gets an answer for that id (0 when the line does not start with one) instead of a dead server
			_ = s.write(response{ID: leadingID(l.line), Error: &rpcError{Code: apperr.TooLarge, Message: "params: request line over the size cap"}})
			continue
		}
		var req request
		if err := json.Unmarshal(l.line, &req); err != nil {
			_ = s.write(response{Error: &rpcError{Code: apperr.BadParams, Message: "invalid JSON"}})
			continue
		}
		if req.Method == CancelMethod { // a notification, served in order: the request it names was registered before
			s.cancelCall(req.Params)
			continue
		}
		h, ok := s.handlers[req.Method]
		if !ok {
			_ = s.write(response{ID: req.ID, Error: &rpcError{Code: apperr.NotPermitted, Message: "unknown method " + req.Method}})
			continue
		}
		hctx, hcancel := context.WithCancelCause(ctx)
		c := &call{cancel: hcancel}
		s.mu.Lock()
		s.calls[req.ID] = c // before the next line is read, so a $/cancel behind this request finds it
		s.mu.Unlock()
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer hcancel(nil) // after finish: context.Canceled, never ErrCancelled
			s.finish(c, run(hctx, h, req))
		}()
	}
	cancel() // the host is gone or SIGTERM: unblock pending handlers (for example vault.wait) so cynod exits and frees its port
	// A handler that ignores its context must not hold the process: after the grace it is left behind (the process is about to exit).
	handlersDone := make(chan struct{})
	go func() { wg.Wait(); close(handlersDone) }()
	select {
	case <-handlersDone:
	case <-time.After(HandlerGrace):
		slog.Warn("handlers still running after cancel; leaving them")
	}
	select {
	case serveErr = <-scanErr:
	default:
	}
	return serveErr
}

// inLine is one request line as read: over means it passed MaxLineBytes, and line then holds only its first bytes.
type inLine struct {
	line []byte
	over bool
}

// idPrefixBytes is how much of an over-long line is kept to find its id: `{"id":` and 19 digits fit with room for spaces.
const idPrefixBytes = 64

// readLine reads one line without its newline (and without a trailing CR, as bufio.ScanLines did). A line over
// MaxLineBytes is read to its end but not kept: only its first idPrefixBytes are, and over is set. A last line without a
// newline counts. io.EOF means no line is left; any other read error is returned as is, and the partial line is dropped.
func readLine(br *bufio.Reader) (inLine, error) {
	var l inLine
	read := false
	for {
		chunk, err := br.ReadSlice('\n')
		if err != nil && !errors.Is(err, bufio.ErrBufferFull) && !errors.Is(err, io.EOF) {
			return inLine{}, err
		}
		read = read || len(chunk) > 0
		body := chunk
		if err == nil {
			body = chunk[:len(chunk)-1]
		}
		// The \r of a CRLF line counts toward the cap (a CRLF line of exactly MaxLineBytes bytes is refused); the host writes LF only.
		switch {
		case l.over:
		case len(l.line)+len(body) > MaxLineBytes:
			l.over = true
			keep := min(idPrefixBytes, len(l.line)+len(body))
			if len(l.line) < keep {
				l.line = append(l.line, body[:keep-len(l.line)]...)
			}
			l.line = l.line[:keep]
		default:
			l.line = append(l.line, body...)
		}
		switch {
		case err == nil || (errors.Is(err, io.EOF) && read):
			if !l.over {
				l.line = bytes.TrimSuffix(l.line, []byte{'\r'})
			}
			return l, nil
		case errors.Is(err, io.EOF):
			return inLine{}, io.EOF
		}
	}
}

// leadingID reads the id at the start of a request line (`{"id":N`, the order the host writes); 0 when there is none.
func leadingID(b []byte) int64 {
	m := leadingIDRe.FindSubmatch(b)
	if m == nil {
		return 0
	}
	id, err := strconv.ParseInt(string(m[1]), 10, 64)
	if err != nil {
		return 0
	}
	return id
}

var leadingIDRe = regexp.MustCompile(`^\s*\{\s*"id"\s*:\s*(-?[0-9]+)[\s,}]`)

// run calls h and turns its outcome into the response for req. A handler panic (for example inside a window-system
// library) answers `internal` with a fixed text; it must not kill cynod.
func run(ctx context.Context, h Handler, req request) (r response) {
	defer func() {
		if p := recover(); p != nil {
			// Never the value, in the log or the answer: it could carry request data.
			slog.Error("handler panic", "method", req.Method, "type", fmt.Sprintf("%T", p))
			r = response{ID: req.ID, Error: &rpcError{Code: apperr.Internal, Message: "handler panic"}}
		}
	}()
	res, err := h(ctx, req.Params)
	if err != nil {
		return response{ID: req.ID, Error: &rpcError{Code: apperr.CodeOf(err), Message: err.Error()}}
	}
	return response{ID: req.ID, Result: res}
}

// HandlerGrace is how long Serve waits for handlers to finish after the cancellation.
const HandlerGrace = 1500 * time.Millisecond

// Params decodes a method's params; empty params decode to the zero value.
func Params[T any](raw json.RawMessage) (T, error) {
	var v T
	if len(raw) == 0 || string(raw) == "null" {
		return v, nil
	}
	if err := json.Unmarshal(raw, &v); err != nil {
		return v, apperr.New(apperr.BadParams, "%v", err)
	}
	return v, nil
}
