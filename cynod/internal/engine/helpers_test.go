package engine

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"github.com/stretchr/testify/require"

	"eve-cyno.dev/go/data/fit"
)

// goldenNames are the hand-written EFT fits in testdata/fits. comments_two_fits.eft holds two fits, so it is not a
// single-fit golden; goldenSingles lists the ones that parse to one fit.
func goldenNames() []string {
	return []string{"rifter.eft", "drake.eft", "tengu.eft", "vexor.eft", "ishtar.eft", "implant_mutated_offline.eft", "overfit.eft"}
}

func readGolden(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", "fits", name))
	require.NoError(t, err)
	return string(b)
}

// loadEngine loads the embedded pack. The engine closes (its evaluation pool stops) when the test ends.
func loadEngine(t *testing.T) *Engine {
	t.Helper()
	p, err := EmbeddedPack()
	require.NoError(t, err)
	e, err := Load(p)
	require.NoError(t, err)
	t.Cleanup(e.Close)
	return e
}

var (
	sharedOnce sync.Once
	sharedEng  *Engine
	sharedErr  error
)

// sharedEngine returns one engine for the whole test binary: Load costs about 1.2 s under -race and the package has
// 150 uses of it. Use it only in a test that never changes the engine (no e.workers, no jobs, no Close, nothing that reads
// the evaluation meter); a test that does uses loadEngine. The engine is never closed: its pool lives to the end of the
// process.
func sharedEngine(t *testing.T) *Engine {
	t.Helper()
	sharedOnce.Do(func() {
		var p Pack
		if p, sharedErr = EmbeddedPack(); sharedErr == nil {
			sharedEng, sharedErr = Load(p)
		}
	})
	require.NoError(t, sharedErr)
	return sharedEng
}

// goldenFit parses a golden file with the data library directly (the expected side of every differential test).
func goldenFit(t *testing.T, e *Engine, name string) fit.Fit {
	t.Helper()
	f, unresolved := fit.ParseEFT(readGolden(t, name), e.Store)
	require.Empty(t, unresolved, name)
	require.NotZero(t, f.HullID, name)
	return f
}

func ip(i int) *int { return &i }

func wireState(s string) string {
	if s == "" {
		return "online"
	}
	return s
}

// toEngineFit converts a library fit to the wire fit: slot lines of quantity n become n modules,
// the index is the position in the group, drones are all active, implants are type ids.
func toEngineFit(f fit.Fit) EngineFit {
	ef := EngineFit{HullTypeID: f.HullID, Modules: []Module{}, Drones: []Drone{}, Cargo: []Stack{}, Implants: []int{}}
	add := func(group string, ms []fit.FitModule) {
		i := 0
		for _, m := range ms {
			for range max(m.Qty, 1) {
				ef.Modules = append(ef.Modules, Module{Group: group, Index: ip(i), TypeID: m.TypeID, ChargeTypeID: m.ChargeID, State: wireState(m.State)})
				i++
			}
		}
	}
	add("high", f.High)
	add("mid", f.Mid)
	add("low", f.Low)
	add("rig", f.Rig)
	add("subsystem", f.Subsystem)
	for _, d := range f.Drones {
		ef.Drones = append(ef.Drones, Drone{TypeID: d.TypeID, Quantity: max(d.Qty, 1), Active: max(d.Qty, 1)})
	}
	for _, c := range f.Cargo {
		ef.Cargo = append(ef.Cargo, Stack{TypeID: c.TypeID, Quantity: max(c.Qty, 1)})
	}
	for _, m := range f.Implants {
		ef.Implants = append(ef.Implants, m.TypeID)
	}
	return ef
}

// invokeRaw calls a method through the registry and encodes the result as the engine writes it.
func invokeRaw(t *testing.T, e *Engine, method string, req any) (json.RawMessage, error) {
	t.Helper()
	h, ok := newHandlers()[method]
	if !ok {
		h, ok = newInternalHandlers()[method]
	}
	require.True(t, ok, "method %s is registered", method)
	var raw json.RawMessage
	switch v := req.(type) {
	case json.RawMessage:
		raw = v
	case string:
		raw = json.RawMessage(v)
	default:
		b, err := json.Marshal(req)
		require.NoError(t, err)
		raw = b
	}
	res, err := h(t.Context(), e, raw)
	if err != nil {
		return nil, err
	}
	return encodeResult(res)
}

// invoke calls a method and decodes the result into out; any error fails the test.
func invoke(t *testing.T, e *Engine, method string, req any, out any) {
	t.Helper()
	b, err := invokeRaw(t, e, method, req)
	require.NoError(t, err, method)
	require.NoError(t, json.Unmarshal(b, out), method)
}

// invokeErr calls a method that must fail with an engine *Error.
func invokeErr(t *testing.T, e *Engine, method string, req any) *Error {
	t.Helper()
	_, err := invokeRaw(t, e, method, req)
	require.Error(t, err, method)
	var ee *Error
	require.ErrorAs(t, err, &ee, method)
	return ee
}

// requireDeterministic: the same request twice on one engine and once on a second Load give equal bytes.
func requireDeterministic(t *testing.T, method string, req any) {
	t.Helper()
	requireDeterministicOn(t, loadEngine(t), loadEngine(t), method, req)
}

// requireDeterministicOn is requireDeterministic over two engines the caller loaded, so a test that checks many requests
// pays for two Loads (about 1.2 s each under -race) instead of two per request.
func requireDeterministicOn(t *testing.T, e1, e2 *Engine, method string, req any) {
	t.Helper()
	a, err := invokeRaw(t, e1, method, req)
	require.NoError(t, err)
	b, err := invokeRaw(t, e1, method, req)
	require.NoError(t, err)
	require.True(t, bytes.Equal(a, b), "%s: second call on one engine differs", method)
	c, err := invokeRaw(t, e2, method, req)
	require.NoError(t, err)
	require.True(t, bytes.Equal(a, c), "%s: result differs across two Load calls", method)
	require.NotContains(t, string(a), "NaN")
	require.NotContains(t, string(a), "Inf")
}

// idOf resolves one canonical type name through the loaded Store.
func idOf(t *testing.T, e *Engine, name string) int {
	t.Helper()
	id := e.Store.ResolveNames([]string{name})[name]
	require.NotZero(t, id, "type %q resolves", name)
	return id
}

// modsOf returns the modules of one group, in index order.
func modsOf(ef EngineFit, group string) []Module {
	var out []Module
	for _, m := range ef.Modules {
		if m.Group == group {
			out = append(out, m)
		}
	}
	return out
}

func mustJSON(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	require.NoError(t, err)
	return string(b)
}
