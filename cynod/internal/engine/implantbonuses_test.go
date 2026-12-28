package engine

import (
	"testing"

	"github.com/stretchr/testify/require"
)

var crystalMid = []int{22107, 22108, 22111, 22109, 22110, 22112}

func implantBonuses(t *testing.T, e *Engine, ids ...int) ImplantBonusesResp {
	t.Helper()
	var r ImplantBonusesResp
	invoke(t, e, "implantBonuses", ImplantBonusesReq{Implants: ids}, &r)
	require.Equal(t, e.Meta, r.Engine)
	return r
}

func bonusRow(t *testing.T, it ImplantBonusItem, attr int) (ImplantBonusRow, bool) {
	t.Helper()
	for _, b := range it.Bonuses {
		if b.AttributeID == attr {
			return b, true
		}
	}
	return ImplantBonusRow{}, false
}

func itemOf(t *testing.T, r ImplantBonusesResp, id int) ImplantBonusItem {
	t.Helper()
	for _, it := range r.Items {
		if it.TypeID == id {
			return it
		}
	}
	require.Failf(t, "item not found", "%d", id)
	return ImplantBonusItem{}
}

func TestImplantBonusesParamBounds(t *testing.T) {
	e := sharedEngine(t)
	eleven := []int{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11}
	for name, req := range map[string]any{
		"none":        ImplantBonusesReq{Implants: []int{}},
		"null":        `{"implants":null}`,
		"missing":     `{}`,
		"eleven":      ImplantBonusesReq{Implants: eleven},
		"fraction":    `{"implants":[22107.5]}`,
		"string":      `{"implants":["22107"]}`,
		"zero":        ImplantBonusesReq{Implants: []int{0}},
		"negative":    ImplantBonusesReq{Implants: []int{-4}},
		"huge":        ImplantBonusesReq{Implants: []int{2147483648}},
		"unknown key": `{"implants":[22107],"x":1}`,
		"not object":  `[22107]`,
	} {
		require.Equal(t, CodeBadParams, invokeErr(t, e, "implantBonuses", req).Code, name)
	}
	// Ten ids pass; a duplicate is no param error, the engine lists it in ignored.
	ten := []int{22107, 22108, 22111, 22109, 22110, 22112, 31954, 31955, 31958, 31956}
	r := implantBonuses(t, e, ten...)
	require.Len(t, r.Items, 10-len(r.Ignored)-len(r.Unknown))
	d := implantBonuses(t, e, 22107, 22107)
	require.Len(t, d.Items, 1)
	require.Equal(t, []int{22107}, d.Ignored)
}

func TestImplantBonusesRowsFromRealPack(t *testing.T) {
	e := sharedEngine(t)
	r := implantBonuses(t, e, crystalMid...)
	require.Len(t, r.Items, 6)
	require.Empty(t, r.Unknown)
	require.Empty(t, r.Ignored)
	for i, it := range r.Items {
		require.Equal(t, crystalMid[i], it.TypeID, "request order")
		require.True(t, it.Modelled)
		require.NotNil(t, it.Slot)
		require.NotEmpty(t, it.Name)
		for j, b := range it.Bonuses {
			if j > 0 {
				require.Greater(t, b.AttributeID, it.Bonuses[j-1].AttributeID, "ascending")
			}
			for _, hidden := range []int{161, 331, 422, 633, 182, attrWedgeDisplay} {
				require.NotEqual(t, hidden, b.AttributeID, "attribute %d is no bonus row", hidden)
			}
			require.NotZero(t, b.Base, "zero values are absent")
			if !b.SetKey {
				require.NotEmpty(t, b.Name)
				require.NotContains(t, hiddenBonusUnits, derefInt(b.UnitID))
			}
		}
	}
	// The Alpha's key row is flagged; the set multiplier lands on its 548 bonus, not on the key.
	a := itemOf(t, r, 22107)
	k, ok := bonusRow(t, a, 838)
	require.True(t, ok)
	require.True(t, k.SetKey)
	sb, ok := bonusRow(t, a, 548)
	require.True(t, ok)
	require.Greater(t, sb.Value, sb.Base)
	// The set factor on 838 carries its family and all six members.
	require.Len(t, r.Sets, 1)
	require.Equal(t, 838, r.Sets[0].SetKey)
	require.Equal(t, "Crystal", r.Sets[0].Family)
	require.Len(t, r.Sets[0].TypeIDs, 6)
	require.Greater(t, r.Sets[0].Factor, 1.0)
	// A shown total is for a shown attribute and has a known combine word.
	require.NotEmpty(t, r.Totals)
	for _, tot := range r.Totals {
		require.Contains(t, []string{"sum", "percent", "product"}, tot.Combine)
		require.NotEmpty(t, tot.Name)
		require.NotEmpty(t, tot.TypeIDs)
		_, isKey := e.Extras.Attrs[tot.AttributeID]
		require.True(t, isKey)
	}
}

// Plan rule: a non-key row is an attribute an effect of that implant reads; Volume (161) is never a row.
func TestImplantBonusesRowsAreReadByEffects(t *testing.T) {
	e := sharedEngine(t)
	n := 0
	for _, sw := range implantSweep(t) {
		for _, it := range sw.Wire.Items {
			reads := e.implantReads(it.TypeID, e.Store.GetDogma(it.TypeID))
			for _, b := range it.Bonuses {
				require.NotEqual(t, 161, b.AttributeID, "Volume is no bonus (%d)", it.TypeID)
				if !b.SetKey {
					n++
					require.True(t, reads[b.AttributeID], "attribute %d of %d is read by no effect", b.AttributeID, it.TypeID)
				}
			}
		}
	}
	require.Positive(t, n)
}

func derefInt(p *int) int {
	if p == nil {
		return 0
	}
	return *p
}

func TestImplantBonusesNamesAreEnglish(t *testing.T) {
	e := sharedEngine(t)
	r := implantBonuses(t, e, 22107)
	b, ok := bonusRow(t, r.Items[0], 548)
	require.True(t, ok, "Shield Boost Bonus is a bonus of the Crystal Alpha")
	require.Equal(t, "Shield Boost Bonus", b.Name)
	require.Equal(t, "%", b.Unit)
	require.NotNil(t, b.UnitID)
	require.Equal(t, 121, *b.UnitID)
}

// High-grade Grail Omega carries its key 1550 = 2.0; the SDE names no 1550, so the row has an empty name.
func TestImplantBonusesSetKeyRowOfGrailOmega(t *testing.T) {
	e := sharedEngine(t)
	r := implantBonuses(t, e, 31959)
	k, ok := bonusRow(t, itemOf(t, r, 31959), 1550)
	require.True(t, ok)
	require.True(t, k.SetKey)
	require.Equal(t, "", k.Name)
	require.Equal(t, 2.0, k.Base)
	require.Nil(t, k.UnitID)
}

// A set key with base 1 adds nothing and is hidden (Wedge Alpha 5798 = 1.0); 5799 is the real Wedge bonus; 5800 is never a row.
func TestImplantBonusesWedge(t *testing.T) {
	e := sharedEngine(t)
	r := implantBonuses(t, e, 88125, 88130)
	a := itemOf(t, r, 88125)
	_, key := bonusRow(t, a, 5798)
	require.False(t, key, "Base = 1 key row is hidden")
	_, ok := bonusRow(t, a, 5799)
	require.True(t, ok)
	o := itemOf(t, r, 88130)
	k, ok := bonusRow(t, o, 5798)
	require.True(t, ok)
	require.True(t, k.SetKey)
	require.Equal(t, 1.6, k.Base)
	_, w := bonusRow(t, o, 5800)
	require.False(t, w, "5800 is display-only")
}

func TestImplantBonusesSaviorTotal(t *testing.T) {
	e := sharedEngine(t)
	r := implantBonuses(t, e, 53890, 53891, 53892, 53893, 53894, 53895)
	found := false
	for _, tot := range r.Totals {
		if tot.AttributeID == 3024 {
			found = true
			require.NotEmpty(t, tot.TypeIDs)
		}
	}
	require.True(t, found, "Savior 3024 total")
}

func TestImplantBonusesUnknownIgnoredAndDeterminism(t *testing.T) {
	e := sharedEngine(t)
	// 670 is a ship (no implant); 22107 and 22108 hold slots 1 and 2; the second Alpha-slot implant is ignored.
	r := implantBonuses(t, e, 22107, 670, 31954)
	require.Equal(t, []int{670}, r.Unknown)
	require.Equal(t, []int{31954}, r.Ignored)
	require.Len(t, r.Items, 1)
	// Empty lists are arrays on the wire, not null.
	raw, err := invokeRaw(t, e, "implantBonuses", ImplantBonusesReq{Implants: []int{22107}})
	require.NoError(t, err)
	require.Contains(t, string(raw), `"unknown":[]`)
	require.Contains(t, string(raw), `"ignored":[]`)
	raw2, err := invokeRaw(t, e, "implantBonuses", ImplantBonusesReq{Implants: []int{22107}})
	require.NoError(t, err)
	require.Equal(t, raw, raw2)
	requireDeterministic(t, "implantBonuses", ImplantBonusesReq{Implants: crystalMid})
}

// targetsOf are the targets of every total of attr, one slice per total.
func targetsOf(r ImplantBonusesResp, attr int) [][]ImplantBonusTarget {
	var out [][]ImplantBonusTarget
	for _, tot := range r.Totals {
		if tot.AttributeID == attr {
			out = append(out, tot.Targets)
		}
	}
	return out
}

func TestImplantBonusTargetsKindMapping(t *testing.T) {
	e := sharedEngine(t)
	skill := func(id int) ImplantBonusTarget {
		n := e.Store.GetTypeName(id)
		require.NotNil(t, n, id)
		return ImplantBonusTarget{Kind: "skill", Name: *n}
	}
	// The pair: SM-701 acts on the ship, DD-1001 on the drone skills; one attribute, two totals.
	r := implantBonuses(t, e, 27105, 54543)
	got := targetsOf(r, 337)
	require.Len(t, got, 2)
	require.Contains(t, got, []ImplantBonusTarget{{Kind: "ship"}})
	require.Contains(t, got, []ImplantBonusTarget{skill(3436), skill(23069)})
	for _, g := range got {
		for _, tg := range g {
			require.NotEmpty(t, tg.Kind)
		}
	}
	// Alone each gives one total.
	require.Equal(t, [][]ImplantBonusTarget{{{Kind: "ship"}}}, targetsOf(implantBonuses(t, e, 27105), 337))
}

// TestImplantBonusTargetsScopes runs every implant of the pack alone: no skill or group target loses its name (bar group
// 475), and the pack holds all four kinds.
func TestImplantBonusTargetsScopes(t *testing.T) {
	e := sharedEngine(t)
	kinds := map[string]int{}
	exGroup, exPilot := 0, 0
	for _, sw := range implantSweep(t) {
		if sw.Slot == 0 {
			continue
		}
		for _, tot := range sw.Raw.Totals {
			for _, tg := range tot.Targets {
				if tg.SkillTypeID >= 0 {
					require.NotNil(t, e.Store.GetTypeName(tg.SkillTypeID), "skill %d of %d", tg.SkillTypeID, sw.TypeID)
				} else if tg.GroupID >= 0 {
					if e.Extras.Groups[tg.GroupID] == "" {
						// Group 475 (Microwarpdrive, unpublished) holds no type of the subset, so the pack has no name for it: the
						// target is left out (24663). A second hole is a pack gap worth a regeneration.
						require.Equal(t, 475, tg.GroupID, "group %d of %d has no name in the pack", tg.GroupID, sw.TypeID)
					}
				}
			}
		}
		for _, tot := range sw.Wire.Totals {
			for _, tg := range tot.Targets {
				kinds[tg.Kind]++
				if tg.Kind == "group" && exGroup == 0 {
					exGroup = sw.TypeID
				}
				if tg.Kind == "pilot" && exPilot == 0 {
					exPilot = sw.TypeID
				}
			}
		}
	}
	t.Logf("kinds %v group example %d pilot example %d", kinds, exGroup, exPilot)
	for _, k := range []string{"ship", "pilot", "group", "skill"} {
		require.Positive(t, kinds[k], k)
	}
}
