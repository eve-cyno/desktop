package engine

import (
	"context"
	"encoding/json"
	"fmt"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func parseText(t *testing.T, e *Engine, text string) ParseResp {
	t.Helper()
	var r ParseResp
	invoke(t, e, "parse", ParseReq{Text: text}, &r)
	return r
}

// withoutMutated clears the flag the data library's Fit cannot carry, so the rest of a converted fit can be compared whole.
func withoutMutated(ef EngineFit) EngineFit {
	out := ef
	out.Modules = append([]Module{}, ef.Modules...)
	for i := range out.Modules {
		out.Modules[i].Mutated = false
	}
	return out
}

func TestParseEveryGoldenFitEqualsL1(t *testing.T) {
	e := sharedEngine(t)
	for _, name := range goldenNames() {
		t.Run(name, func(t *testing.T) {
			f := goldenFit(t, e, name)
			r := parseText(t, e, readGolden(t, name))
			require.Len(t, r.Fits, 1)
			got := r.Fits[0]
			require.Equal(t, f.Name, got.Name)
			require.Equal(t, toEngineFit(f), withoutMutated(got.Fit))
			require.NotNil(t, got.Comments)
			require.Empty(t, got.Unresolved)
			require.Equal(t, e.Meta, r.Engine)
		})
	}
}

func TestParseMutatedFlagsFollowTheLines(t *testing.T) {
	e := sharedEngine(t)
	text := readGolden(t, "implant_mutated_offline.eft")
	r := parseText(t, e, text)
	require.Len(t, r.Fits, 1)
	var mutated []int
	for _, m := range r.Fits[0].Fit.Modules {
		if m.Mutated {
			mutated = append(mutated, m.TypeID)
		}
	}
	require.Equal(t, []int{idOf(t, e, "200mm AutoCannon I"), idOf(t, e, "1MN Afterburner I")}, mutated)
	hi := modsOf(r.Fits[0].Fit, "high")
	require.True(t, hi[0].Mutated)
	require.False(t, hi[1].Mutated)
}

func TestParseOfflineOverheatAndImplants(t *testing.T) {
	e := sharedEngine(t)
	r := parseText(t, e, readGolden(t, "implant_mutated_offline.eft"))
	f := r.Fits[0].Fit
	states := map[int]string{}
	for _, m := range f.Modules {
		states[m.TypeID] = m.State
	}
	require.Equal(t, "offline", states[idOf(t, e, "Warp Scrambler I")])
	require.Equal(t, "overheat", states[idOf(t, e, "Small Armor Repairer I")])
	require.Equal(t, "online", states[idOf(t, e, "Damage Control I")])
	require.Equal(t, []int{idOf(t, e, "Mid-grade Snake Alpha")}, f.Implants)
	for _, c := range f.Cargo {
		require.NotEqual(t, idOf(t, e, "Mid-grade Snake Alpha"), c.TypeID, "an implant line is not cargo")
	}
}

func TestParseTwoFitsSplitNamesAndComments(t *testing.T) {
	e := sharedEngine(t)
	r := parseText(t, e, readGolden(t, "comments_two_fits.eft"))
	require.Len(t, r.Fits, 2)
	require.Equal(t, "First with comments", r.Fits[0].Name)
	require.Equal(t, "Second with comments", r.Fits[1].Name)
	require.Equal(t, idOf(t, e, "Rifter"), r.Fits[0].Fit.HullTypeID)
	require.Equal(t, idOf(t, e, "Drake"), r.Fits[1].Fit.HullTypeID)
	// Comments go to the current fit without the prefix; lines before the first header belong to the first fit.
	require.Equal(t, []string{"note before the first header", "first fit note", "second fit follows"}, r.Fits[0].Comments)
	require.Equal(t, []string{"second fit note"}, r.Fits[1].Comments)
	require.Len(t, modsOf(r.Fits[1].Fit, "high"), 2)
	require.Empty(t, r.Fits[0].Unresolved)
	require.Empty(t, r.Fits[1].Unresolved)
}

func TestParseUnresolvedLinesAreOneBasedOverTheWholeText(t *testing.T) {
	e := sharedEngine(t)
	text := "[Rifter, A]\n200mm AutoCannon I\n\n[Drake, B]\nNo Such Module Zed\nHeavy Missile Launcher II\n"
	r := parseText(t, e, text)
	require.Len(t, r.Fits, 2)
	require.Empty(t, r.Fits[0].Unresolved)
	require.Equal(t, []Unresolved{{Line: 5, Text: "No Such Module Zed"}}, r.Fits[1].Unresolved)
	require.Len(t, modsOf(r.Fits[1].Fit, "high"), 1, "the resolved neighbour stays")
}

func TestParseUnknownHullIsHullZeroWithTheHeaderLine(t *testing.T) {
	e := sharedEngine(t)
	r := parseText(t, e, "[Not A Real Hull, Foo]\n200mm AutoCannon I\n")
	require.Len(t, r.Fits, 1)
	require.Zero(t, r.Fits[0].Fit.HullTypeID)
	require.Contains(t, r.Fits[0].Unresolved, Unresolved{Line: 1, Text: "[Not A Real Hull, Foo]"})
}

func TestParseEmptySlotPlaceholdersSetTheIndex(t *testing.T) {
	e := sharedEngine(t)
	text := "[Rifter, Gaps]\n[Empty High slot]\n200mm AutoCannon I\n[Empty High slot]\nRocket Launcher I\n\n[Empty Med slot]\n1MN Afterburner I\n"
	r := parseText(t, e, text)
	hi := modsOf(r.Fits[0].Fit, "high")
	require.Len(t, hi, 2)
	require.Equal(t, ip(1), hi[0].Index)
	require.Equal(t, ip(3), hi[1].Index)
	mid := modsOf(r.Fits[0].Fit, "mid")
	require.Len(t, mid, 1)
	require.Equal(t, ip(1), mid[0].Index)
	require.Empty(t, r.Fits[0].Unresolved, "a placeholder is not an unresolved line")
}

func TestParseWarningTexts(t *testing.T) {
	e := sharedEngine(t)
	r := parseText(t, e, readGolden(t, "implant_mutated_offline.eft"))
	require.Equal(t, []string{
		"Line 2: 200mm AutoCannon I is mutated; the rolled attributes are not modelled.",
		"Line 6: 1MN Afterburner I is mutated; the rolled attributes are not modelled.",
	}, r.Fits[0].Warnings)
	r = parseText(t, e, "[Rifter, C]\n200mm AutoCannon I, No Such Charge Zed\n")
	require.Contains(t, r.Fits[0].Warnings, "Line 2: the charge is not known; the module was kept without it.")
	m := modsOf(r.Fits[0].Fit, "high")
	require.Len(t, m, 1)
	require.Zero(t, m[0].ChargeTypeID)
	require.Empty(t, r.Fits[0].Unresolved, "an unknown charge is a warning only, not an unresolved line")
}

func TestParseRenderRoundTripIsIdentity(t *testing.T) {
	e := sharedEngine(t)
	for _, name := range goldenNames() {
		t.Run(name, func(t *testing.T) {
			p := parseText(t, e, readGolden(t, name))
			x := withoutMutated(p.Fits[0].Fit) // [MUTATED] is not rendered by the data library
			var rr RenderResp
			invoke(t, e, "render", RenderReq{Fit: x, Name: p.Fits[0].Name, Format: "eft"}, &rr)
			back := parseText(t, e, rr.Text)
			require.Len(t, back.Fits, 1)
			require.Equal(t, x, withoutMutated(back.Fits[0].Fit))
			require.Equal(t, p.Fits[0].Name, back.Fits[0].Name)
		})
	}
}

func TestParseTextOverOneMiBIsTooLarge(t *testing.T) {
	e := sharedEngine(t)
	ee := invokeErr(t, e, "parse", ParseReq{Text: strings.Repeat("a", 1<<20+1)})
	require.Equal(t, CodeTooLarge, ee.Code)
	require.True(t, strings.HasPrefix(ee.Message, "text: "), ee.Message)
}

func TestParseStopsOnCancelledContext(t *testing.T) {
	e := sharedEngine(t)
	var sb strings.Builder
	for i := range 4000 {
		fmt.Fprintf(&sb, "[Rifter, F%d]\n200mm AutoCannon I, EMP S\n\n", i)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	start := time.Now()
	_, err := newHandlers()["parse"](ctx, e, []byte(fmt.Sprintf(`{"text":%q}`, sb.String())))
	require.Error(t, err)
	require.ErrorIs(t, err, context.Canceled)
	require.Less(t, time.Since(start), 2*time.Second)
}

func TestParseReturnsLinesItWouldOtherwiseDrop(t *testing.T) {
	e := sharedEngine(t)
	// Line 1 sits before the first header; line 4 is a bracket line and line 5 a backtick line the data library skips.
	r := parseText(t, e, "stray words\n[Rifter, F]\n200mm AutoCannon I, EMP S\n[Something odd]\n`quoted`\n")
	require.Len(t, r.Fits, 1)
	require.Equal(t, []Unresolved{
		{Line: 1, Text: "stray words"},
		{Line: 4, Text: "[Something odd]"},
		{Line: 5, Text: "`quoted`"},
	}, r.Fits[0].Unresolved)
	// A comment before the header is still a comment, and an Empty slot placeholder is still not unresolved.
	r = parseText(t, e, "// hi\n[Rifter, F]\n[Empty High slot]\n[Empty Low slot]\n")
	require.Empty(t, r.Fits[0].Unresolved)
	// Lines before a header that names no ship stay in line order before the header's own entry.
	r = parseText(t, e, "junk\n[Nonesuch, X]\n")
	require.Equal(t, []Unresolved{{Line: 1, Text: "junk"}, {Line: 2, Text: "[Nonesuch, X]"}}, r.Fits[0].Unresolved)
	// A second fit never inherits lines before the first header.
	r = parseText(t, e, "junk\n[Rifter, A]\n\n[Rifter, B]\n")
	require.Len(t, r.Fits[0].Unresolved, 1)
	require.Empty(t, r.Fits[1].Unresolved)
}

// A fence line is three backticks and an optional language tag only; any other backtick-led line is content and,
// when it names nothing, comes back unresolved.
func TestParseSkipsOnlyFenceLines(t *testing.T) {
	e := sharedEngine(t)
	text := "```text\n[Rifter, A]\n200mm AutoCannon I\n```Hobgoblin I x5```\n```\n"
	r := parseText(t, e, text)
	require.Len(t, r.Fits, 1)
	require.Equal(t, []Unresolved{{Line: 4, Text: "```Hobgoblin I x5```"}}, r.Fits[0].Unresolved)
	require.Len(t, modsOf(r.Fits[0].Fit, "high"), 1)
}

// Each parsed fit carries the 1-based line of its header and, when the hull resolved, hash, hashVersion and designKey.
func TestParseCarriesLineAndHashes(t *testing.T) {
	e := sharedEngine(t)
	text := "// c\n[Rifter, A]\n200mm AutoCannon I\n\n[Nonesuch, B]\n[Rifter, C]\n"
	r := parseText(t, e, text)
	require.Len(t, r.Fits, 3)
	require.Equal(t, []int{2, 5, 6}, []int{r.Fits[0].Line, r.Fits[1].Line, r.Fits[2].Line})
	for _, i := range []int{0, 2} {
		h := hashOf(t, e, r.Fits[i].Fit)
		require.Equal(t, h.Hash, r.Fits[i].Hash)
		require.Equal(t, h.HashVersion, r.Fits[i].HashVersion)
		require.Equal(t, h.DesignKey, r.Fits[i].DesignKey)
		require.Equal(t, designKeyChain(t, e, r.Fits[i].Fit), r.Fits[i].DesignKey)
	}
	require.Zero(t, r.Fits[1].Fit.HullTypeID)
	raw, err := invokeRaw(t, e, "parse", ParseReq{Text: text})
	require.NoError(t, err)
	var keys struct {
		Fits []map[string]json.RawMessage `json:"fits"`
	}
	require.NoError(t, json.Unmarshal(raw, &keys))
	for _, k := range []string{"line", "hash", "hashVersion", "designKey"} {
		require.Contains(t, keys.Fits[0], k)
		require.Contains(t, keys.Fits[2], k)
	}
	require.Contains(t, keys.Fits[1], "line")
	for _, k := range []string{"hash", "hashVersion", "designKey"} {
		require.NotContains(t, keys.Fits[1], k, "an unresolved hull has no hash")
	}
}

func TestParseDesignKeyOfAFitPastTheEsiItemCap(t *testing.T) {
	e := sharedEngine(t)
	ef := manyCargo(t, e)
	var rendered RenderResp
	invoke(t, e, "render", RenderReq{Fit: ef, Name: "Big", Format: "eft"}, &rendered)
	r := parseText(t, e, rendered.Text)
	require.Len(t, r.Fits, 1)
	require.Equal(t, designKeyChain(t, e, r.Fits[0].Fit), r.Fits[0].DesignKey)
}

// A text without a header line gives no fit. The lines before the first header go to the first fit,
// so without any header there is nothing to attach them to: Fits is an empty (non-nil) list and no error.
func TestParseTextWithoutAHeaderGivesNoFits(t *testing.T) {
	e := sharedEngine(t)
	r := parseText(t, e, "1MN Afterburner II\nWarp Scrambler II\n")
	require.NotNil(t, r.Fits)
	require.Empty(t, r.Fits)
	raw, err := json.Marshal(r)
	require.NoError(t, err)
	require.Contains(t, string(raw), `"fits":[]`)
}

// A legal 1 MiB paste of header-only fits cannot fit in a 4 MiB result; parse must say so early instead of
// hashing and encoding all ~100k fits (559 MiB allocated per parse when it did not).
func TestParseHugeFitCountIsTooLargeWithBoundedAllocation(t *testing.T) {
	e := sharedEngine(t)
	text := strings.Repeat("[Rifter,]\n", (1<<20)/len("[Rifter,]\n"))
	require.LessOrEqual(t, len(text), maxParseText)
	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)
	_, err := invokeRaw(t, e, "parse", ParseReq{Text: text})
	runtime.ReadMemStats(&after)
	var ee *Error
	require.ErrorAs(t, err, &ee)
	require.Equal(t, CodeTooLarge, ee.Code)
	alloc := after.TotalAlloc - before.TotalAlloc
	t.Logf("allocated %d MiB", alloc>>20)
	// The race detector inflates TotalAlloc about 6x (measured: new code 51 MiB without race, 295-300 MiB with
	// race; pre-bound code 558 MiB without race, 2446 MiB with race). No test in the package runs in parallel,
	// so the number is this parse only. 64 MiB without race; 512 MiB with race leaves 1.7x headroom over the
	// new code and stays 4.8x under what the unbounded parse allocates.
	limit := uint64(64 << 20)
	if raceDetector {
		limit = 512 << 20
	}
	require.Less(t, alloc, limit)
}

// A large paste whose result fits under the cap still parses in full, and the early check never undercuts the real size.
func TestParseLargePasteUnderTheCapStillParses(t *testing.T) {
	e := sharedEngine(t)
	text := strings.Repeat("[Rifter, F]\n200mm AutoCannon I, EMP S\n\n", 5000)
	r := parseText(t, e, text)
	require.Len(t, r.Fits, 5000)
	b, err := json.Marshal(r)
	require.NoError(t, err)
	require.Less(t, len(b), MaxResultBytes)
}

// minEncodedSize must never exceed the real JSON of a fit, whatever mix of fields it counts (the
// cargo constant was once 28 where the smallest real stack takes 26 with its comma). Each fit below is as small as it can be.
func TestMinEncodedSizeNeverExceedsTheRealEncoding(t *testing.T) {
	mk := func(f func(p *Parsed)) Parsed {
		p := Parsed{
			Line:       1,
			Fit:        EngineFit{HullTypeID: 1, Modules: []Module{}, Drones: []Drone{}, Cargo: []Stack{}, Implants: []int{}},
			Comments:   []string{},
			Unresolved: []Unresolved{},
			Warnings:   []string{},
		}
		f(&p)
		return p
	}
	const n = 1000
	cases := map[string]Parsed{
		"empty, hull 0": mk(func(p *Parsed) { p.Fit.HullTypeID = 0 }),
		"hash fields":   mk(func(p *Parsed) { p.Hash, p.HashVersion, p.DesignKey = "h", 1, "d" }),
		"cargo": mk(func(p *Parsed) {
			for i := 0; i < n; i++ {
				p.Fit.Cargo = append(p.Fit.Cargo, Stack{TypeID: 1, Quantity: 1})
			}
		}),
		"modules": mk(func(p *Parsed) {
			for i := 0; i < n; i++ {
				p.Fit.Modules = append(p.Fit.Modules, Module{Group: "rig", TypeID: 1, State: "online"})
			}
		}),
		"drones": mk(func(p *Parsed) {
			for i := 0; i < n; i++ {
				p.Fit.Drones = append(p.Fit.Drones, Drone{TypeID: 1, Quantity: 1})
			}
		}),
		"implants": mk(func(p *Parsed) {
			for i := 0; i < n; i++ {
				p.Fit.Implants = append(p.Fit.Implants, 1)
			}
		}),
		"unresolved": mk(func(p *Parsed) {
			for i := 0; i < n; i++ {
				p.Unresolved = append(p.Unresolved, Unresolved{Line: 1, Text: ""})
			}
		}),
		"warnings": mk(func(p *Parsed) {
			for i := 0; i < n; i++ {
				p.Warnings = append(p.Warnings, "")
			}
		}),
		"comments": mk(func(p *Parsed) {
			for i := 0; i < n; i++ {
				p.Comments = append(p.Comments, "")
			}
		}),
		"one of each comma-counted field": mk(func(p *Parsed) {
			p.Fit.Cargo = append(p.Fit.Cargo, Stack{TypeID: 1, Quantity: 1})
			p.Fit.Implants = append(p.Fit.Implants, 1)
			p.Comments = append(p.Comments, "")
			p.Warnings = append(p.Warnings, "")
		}),
	}
	for name, p := range cases {
		b, err := json.Marshal(p)
		require.NoError(t, err, name)
		require.LessOrEqual(t, minEncodedSize(p), len(b), name)
	}
}

// A counter-example to a cruder bound: 145 fits of 1024 Isogen cargo stacks each are a 1,040,810-byte paste whose result
// (about 4,055,219 bytes) is under the cap, so parse must answer it.
func TestParseCargoHeavyPasteUnderTheCapIsNotTooLarge(t *testing.T) {
	e := sharedEngine(t)
	text := strings.Repeat("[Rifter,]\n"+strings.Repeat("Isogen\n", 1024), 145)
	require.LessOrEqual(t, len(text), maxParseText)
	r := parseText(t, e, text)
	require.Len(t, r.Fits, 145)
	b, err := json.Marshal(r)
	require.NoError(t, err)
	require.Less(t, len(b), MaxResultBytes)
}
