// Package engine is the fit engine behind `cynod engine`: a second child process of the host that speaks the stdio
// RPC of internal/rpc over the embedded SDE subset.
package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"reflect"
	"runtime"
	"strings"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

// ENGINE_PROTOCOL is the handshake protocol number; the host refuses any other.
const ENGINE_PROTOCOL = 1

// MaxResultBytes is the largest result line the engine writes; above it a handler answers CodeTooLarge.
const MaxResultBytes = 4 << 20

// Error codes of the engine (apperr's bad_params and internal, plus too_large; the jobs add rate_limited and
// not_found, plugin API codes the host already knows).
const (
	CodeBadParams   = "bad_params"
	CodeTooLarge    = "too_large"
	CodeInternal    = "internal"
	CodeRateLimited = "rate_limited" // jobStart: maxJobsWaiting jobs already wait
	CodeNotFound    = "not_found"    // a job id the engine does not hold
)

// Error is an engine error with a wire code. Its text is the message alone: bad_params messages start with the
// field path ("fit.hullTypeId: not a ship in this SDE").
type Error struct {
	Code    string
	Message string
}

func (e *Error) Error() string { return e.Message }

// As lets apperr.CodeOf (and so rpc.Serve) read the wire code while Error stays the bare message: rpc sends
// err.Error() as the message, and apperr.Error would prefix it with the code.
func (e *Error) As(target any) bool {
	if t, ok := target.(**apperr.Error); ok {
		*t = &apperr.Error{Code: e.Code, Msg: e.Message}
		return true
	}
	return false
}

// badParams builds a bad_params error for a field path.
func badParams(path, format string, a ...any) error {
	return &Error{Code: CodeBadParams, Message: path + ": " + fmt.Sprintf(format, a...)}
}

// handlerFunc serves one method; raw is the request's params.
type handlerFunc func(ctx context.Context, e *Engine, raw json.RawMessage) (any, error)

// encodeResult encodes a handler result: non-finite floats become null, and a result over MaxResultBytes is an
// *Error with CodeTooLarge.
func encodeResult(v any) (json.RawMessage, error) {
	b, err := json.Marshal(v)
	var unsupported *json.UnsupportedValueError
	if errors.As(err, &unsupported) { // NaN or Inf somewhere: encode again with those floats as null
		b, err = json.Marshal(nullNonFinite(reflect.ValueOf(v)))
	}
	if err != nil {
		return nil, fmt.Errorf("engine: encode result: %w", err)
	}
	if len(b) > MaxResultBytes {
		return nil, &Error{Code: CodeTooLarge, Message: fmt.Sprintf("the result is larger than %d bytes", MaxResultBytes)}
	}
	return b, nil
}

// orderedObject is a JSON object that keeps its keys in struct order.
type orderedObject struct {
	keys []string
	vals []any
}

func (o orderedObject) MarshalJSON() ([]byte, error) {
	var sb strings.Builder
	sb.WriteByte('{')
	for i, k := range o.keys {
		if i > 0 {
			sb.WriteByte(',')
		}
		kb, _ := json.Marshal(k)
		sb.Write(kb)
		sb.WriteByte(':')
		vb, err := json.Marshal(o.vals[i])
		if err != nil {
			return nil, err
		}
		sb.Write(vb)
	}
	sb.WriteByte('}')
	return []byte(sb.String()), nil
}

// nullNonFinite copies v into a tree json.Marshal accepts, with NaN and Inf as nil. Structs keep field order, the
// json tag names, "-" and omitempty/omitzero; embedded structs without a tag are flattened as encoding/json does.
// Types with their own marshaler are left as they are.
func nullNonFinite(rv reflect.Value) any {
	if !rv.IsValid() {
		return nil
	}
	marshaler := reflect.TypeFor[json.Marshaler]()
	if rv.Type().Implements(marshaler) {
		if (rv.Kind() == reflect.Pointer || rv.Kind() == reflect.Interface) && rv.IsNil() {
			return nil
		}
		return rv.Interface()
	}
	switch rv.Kind() {
	case reflect.Float32, reflect.Float64:
		f := rv.Float()
		if math.IsNaN(f) || math.IsInf(f, 0) {
			return nil
		}
		return rv.Interface()
	case reflect.Pointer, reflect.Interface:
		if rv.IsNil() {
			return nil
		}
		return nullNonFinite(rv.Elem())
	case reflect.Slice:
		if rv.IsNil() {
			return nil
		}
		if rv.Type().Elem().Kind() == reflect.Uint8 {
			return rv.Interface()
		}
		fallthrough
	case reflect.Array:
		out := make([]any, rv.Len())
		for i := range out {
			out[i] = nullNonFinite(rv.Index(i))
		}
		return out
	case reflect.Map:
		if rv.IsNil() {
			return nil
		}
		out := make(map[string]any, rv.Len())
		for it := rv.MapRange(); it.Next(); {
			out[fmt.Sprint(it.Key().Interface())] = nullNonFinite(it.Value())
		}
		return out
	case reflect.Struct:
		var o orderedObject
		addFields(&o, rv)
		return o
	}
	return rv.Interface()
}

func addFields(o *orderedObject, rv reflect.Value) {
	rt := rv.Type()
	for i := range rt.NumField() {
		sf := rt.Field(i)
		tag := sf.Tag.Get("json")
		if tag == "-" || (!sf.IsExported() && !sf.Anonymous) {
			continue
		}
		name, opts, _ := strings.Cut(tag, ",")
		fv := rv.Field(i)
		if sf.Anonymous && name == "" && fv.Kind() == reflect.Struct {
			addFields(o, fv)
			continue
		}
		if !sf.IsExported() {
			continue
		}
		if name == "" {
			name = sf.Name
		}
		if (strings.Contains(opts, "omitempty") && isEmptyValue(fv)) || (strings.Contains(opts, "omitzero") && fv.IsZero()) {
			continue
		}
		o.keys = append(o.keys, name)
		o.vals = append(o.vals, nullNonFinite(fv))
	}
}

func isEmptyValue(v reflect.Value) bool {
	switch v.Kind() {
	case reflect.Array, reflect.Map, reflect.Slice, reflect.String:
		return v.Len() == 0
	case reflect.Pointer, reflect.Interface:
		return v.IsNil()
	}
	return v.IsZero()
}

// limited wraps h so at most max(2, NumCPU) handlers run at once; a request waiting for a slot stops when its
// context ends.
func limited(sem chan struct{}, h handlerFunc) handlerFunc {
	return func(ctx context.Context, e *Engine, raw json.RawMessage) (any, error) {
		select {
		case sem <- struct{}{}:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		defer func() { <-sem }()
		return h(ctx, e, raw)
	}
}

func concurrency() int { return max(2, runtime.NumCPU()) }
