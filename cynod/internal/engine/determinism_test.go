package engine

import (
	"testing"
)

// Fixed requests per method over every golden fit; requireDeterministic compares bytes within one engine and across
// two Load calls, and rejects NaN and Inf in the output.
func TestDeterminismEveryMethodOverGoldenFits(t *testing.T) {
	e := loadEngine(t)
	e1, e2 := loadEngine(t), loadEngine(t) // one pair for all the requests, not two Loads per request
	for _, name := range goldenNames() {
		t.Run(name, func(t *testing.T) {
			f := goldenFit(t, e, name)
			ef := toEngineFit(f)
			skills := SkillInput{Kind: "allV"}
			requireDeterministicOn(t, e1, e2, "parse", ParseReq{Text: readGolden(t, name)})
			requireDeterministicOn(t, e1, e2, "render", RenderReq{Fit: ef, Name: "n", Format: "eft"})
			requireDeterministicOn(t, e1, e2, "hash", HashReq{Fit: ef})
			requireDeterministicOn(t, e1, e2, "evaluate", EvalReq{Fit: ef, Skills: skills})
			requireDeterministicOn(t, e1, e2, "validate", ValidateReq{Fit: ef, Skills: skills})
			requireDeterministicOn(t, e1, e2, "toEsi", ToESIReq{Fit: ef, Name: "n", Description: "d"})
		})
	}
}

func TestDeterminismSearchAndItemInfo(t *testing.T) {
	e1, e2 := loadEngine(t), loadEngine(t)
	requireDeterministicOn(t, e1, e2, "searchItems", SearchReq{Query: "autocannon", Limit: 50})
	requireDeterministicOn(t, e1, e2, "searchItems", SearchReq{Category: "module", Slot: "high", Limit: 200})
	requireDeterministicOn(t, e1, e2, "itemInfo", ItemInfoReq{TypeIDs: []int{587, 2929, 999999999}})
	requireDeterministicOn(t, e1, e2, "info", struct{}{})
}
