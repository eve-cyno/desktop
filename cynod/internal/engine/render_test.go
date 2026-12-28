package engine

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"eve-cyno.dev/go/data/fit"
)

func render(t *testing.T, e *Engine, ef EngineFit, name string) string {
	t.Helper()
	var r RenderResp
	invoke(t, e, "render", RenderReq{Fit: ef, Name: name, Format: "eft"}, &r)
	require.Equal(t, e.Meta, r.Engine)
	return r.Text
}

func TestRenderEqualsL1RenderEFTFullOverGoldenFits(t *testing.T) {
	e := sharedEngine(t)
	for _, name := range goldenNames() {
		t.Run(name, func(t *testing.T) {
			ef := toEngineFit(goldenFit(t, e, name))
			want := fit.RenderEFTFull(toL1(t, e, ef, "My fit"))
			require.Equal(t, want, render(t, e, ef, "My fit"))
			require.NotContains(t, want, "[Empty", "indexes are consecutive: no placeholder")
		})
	}
}

func TestRenderEmptyNameUsesL1Default(t *testing.T) {
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "rifter.eft"))
	got := render(t, e, ef, "")
	require.Equal(t, fit.RenderEFTFull(toL1(t, e, ef, "")), got)
	require.True(t, strings.HasPrefix(got, "[Rifter, EVE-Cyno fit]\n"), got)
}

func TestRenderPlaceholdersOnlyWhereIndexLeavesAGap(t *testing.T) {
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "rifter.eft"))
	var mods []Module
	for _, m := range ef.Modules {
		if m.Group == "high" && *m.Index == 1 {
			continue // second autocannon removed: indexes 0 and 2 remain
		}
		mods = append(mods, m)
	}
	ef.Modules = mods
	text := render(t, e, ef, "Gap")
	require.Contains(t, text, "200mm AutoCannon I, EMP S\n[Empty High slot]\nRocket Launcher I, Scourge Rocket")
	require.Equal(t, 1, strings.Count(text, "[Empty"), text)
	// A nil index means no position: the group is written compactly.
	for i := range ef.Modules {
		ef.Modules[i].Index = nil
	}
	require.NotContains(t, render(t, e, ef, "Gap"), "[Empty")
}

func TestRenderFormatOtherThanEFTIsBadParams(t *testing.T) {
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "rifter.eft"))
	for _, f := range []string{"xml", "", "EFT"} {
		ee := invokeErr(t, e, "render", RenderReq{Fit: ef, Name: "n", Format: f})
		require.Equal(t, CodeBadParams, ee.Code, f)
		require.True(t, strings.HasPrefix(ee.Message, "format: "), ee.Message)
	}
}

func TestRenderUnknownHullIsBadParams(t *testing.T) {
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "rifter.eft"))
	ef.HullTypeID = 1 // not a ship in the SDE subset
	ee := invokeErr(t, e, "render", RenderReq{Fit: ef, Name: "n", Format: "eft"})
	require.Equal(t, CodeBadParams, ee.Code)
	require.True(t, strings.HasPrefix(ee.Message, "fit.hullTypeId: "), ee.Message)
}
