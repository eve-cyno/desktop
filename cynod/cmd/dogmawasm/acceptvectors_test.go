package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"

	"eve-cyno.dev/go/data/fit/solve"
)

// The acceptance-rule test of the WASM step: the data module's own fit/solve tests cannot build for
// GOOS=js (their test packages import modernc.org/sqlite), so this desktop-owned test drives the pinned acceptance vectors
// through the fit/solve accept rules, natively and under js. It asserts what the pinned TestAccept_Vectors asserts
// (fit/solve/accept_test.go) over the bytes the production package embeds, and that those bytes equal the plugin's pinned copy.
// The fixture is read from the repository: the working directory of go test is this package directory, also under js.

type vecStats struct {
	DPS       float64 `json:"dps"`
	EHP       float64 `json:"ehp"`
	CapStable bool    `json:"capStable"`
	Valid     bool    `json:"valid"`
}

type vecFile struct {
	Version  int `json:"version"`
	Fallback []struct {
		Kind   solve.Kind   `json:"kind"`
		Policy solve.Policy `json:"policy"`
	} `json:"fallback"`
	Accept []struct {
		Name   string       `json:"name"`
		Kind   solve.Kind   `json:"kind"`
		Policy solve.Policy `json:"policy"`
		B1     vecStats     `json:"b1"`
		B2     vecStats     `json:"b2"`
		Cand   vecStats     `json:"cand"`
		Expect struct {
			Accepted  bool    `json:"accepted"`
			GatesMet  bool    `json:"gatesMet"`
			Objective float64 `json:"objective"`
		} `json:"expect"`
	} `json:"accept"`
	Percent []struct {
		Cand float64 `json:"cand"`
		Base float64 `json:"base"`
		Text string  `json:"text"`
	} `json:"percent"`
	CapWarn []struct {
		Name             string  `json:"name"`
		B2Stable         bool    `json:"b2CapStable"`
		Stable           bool    `json:"capStable"`
		Warn             bool    `json:"warn"`
		B2StablePct      float64 `json:"b2StablePct"`
		StablePct        float64 `json:"stablePct"`
		B2SecondsToEmpty float64 `json:"b2SecondsToEmpty"`
		SecondsToEmpty   float64 `json:"secondsToEmpty"`
	} `json:"capWarn"`
	Rank []struct {
		Name    string     `json:"name"`
		Kind    solve.Kind `json:"kind"`
		A       solve.Rank `json:"a"`
		B       solve.Rank `json:"b"`
		ABetter bool       `json:"aBetter"`
	} `json:"rank"`
}

func TestAcceptVectors_PinnedCopyEqualsEmbedded(t *testing.T) {
	fixture := filepath.Join("..", "..", "..", "plugins", "fitmanager", "test", "fixtures", "acceptance-vectors.json")
	want, err := os.ReadFile(fixture)
	require.NoError(t, err, "the plugin's pinned copy of the acceptance vectors is missing: %s", fixture)
	require.NotEmpty(t, solve.AcceptanceVectors)
	require.Equal(t, string(want), string(solve.AcceptanceVectors), "the embedded vectors differ from the plugin's pinned copy")
}

func TestAcceptVectors_Rules(t *testing.T) {
	var v vecFile
	require.NoError(t, json.Unmarshal(solve.AcceptanceVectors, &v))
	require.Equal(t, 1, v.Version)
	require.NotEmpty(t, v.Accept)
	require.NotEmpty(t, v.Percent)
	require.NotEmpty(t, v.Rank)
	require.Len(t, v.Fallback, 3)

	for _, c := range v.Fallback {
		require.Equal(t, c.Policy, solve.Fallback(c.Kind), string(c.Kind))
	}
	for _, c := range v.Accept {
		t.Run(c.Name, func(t *testing.T) {
			b1 := solve.Eval{DPS: c.B1.DPS, EHP: c.B1.EHP, CapStable: c.B1.CapStable, Valid: true}
			b2 := solve.Eval{DPS: c.B2.DPS, EHP: c.B2.EHP, CapStable: c.B2.CapStable, Valid: true}
			cand := solve.Eval{DPS: c.Cand.DPS, EHP: c.Cand.EHP, CapStable: c.Cand.CapStable, Valid: c.Cand.Valid}
			got := solve.Accept(c.Policy, b1, b2, cand)
			require.Equal(t, c.Expect.Accepted, got.Accepted, "accepted")
			require.Equal(t, c.Expect.GatesMet, got.GatesMet, "gatesMet")
			require.Equal(t, solve.Round9(c.Expect.Objective), solve.Round9(got.Objective), "objective")
		})
	}
	for _, c := range v.Percent {
		got, ok := solve.SignedPercent(c.Cand, c.Base)
		require.Equal(t, c.Text != "", ok, "%v/%v", c.Cand, c.Base)
		require.Equal(t, c.Text, got, "%v/%v", c.Cand, c.Base)
	}
	require.Len(t, v.CapWarn, 12)
	for _, c := range v.CapWarn {
		b2 := solve.Eval{CapStable: c.B2Stable, StablePct: c.B2StablePct, SecondsToEmpty: c.B2SecondsToEmpty}
		got := solve.Eval{CapStable: c.Stable, StablePct: c.StablePct, SecondsToEmpty: c.SecondsToEmpty}
		require.Equal(t, c.Warn, solve.CapacitorWarn(b2, got), c.Name)
	}
	for _, c := range v.Rank {
		require.Equal(t, c.ABetter, solve.Better(c.Kind, c.A, c.B), c.Name)
		if c.ABetter {
			require.False(t, solve.Better(c.Kind, c.B, c.A), c.Name+" (reverse)")
		}
	}
}
