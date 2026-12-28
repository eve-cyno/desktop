package engine

import (
	"encoding/json"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func implantSets(t *testing.T, e *Engine) ImplantSetsResp {
	t.Helper()
	var r ImplantSetsResp
	invoke(t, e, "implantSets", struct{}{}, &r)
	require.Equal(t, e.Meta, r.Engine)
	return r
}

func setByID(t *testing.T, r ImplantSetsResp, id string) ImplantSetRow {
	t.Helper()
	for _, s := range r.Sets {
		if s.ID == id {
			return s
		}
	}
	require.Failf(t, "set not found", "%s", id)
	return ImplantSetRow{}
}

// The embedded pack holds 56 set-grade entries with 334 implants.
func TestImplantSetsCountsFromRealPack(t *testing.T) {
	r := implantSets(t, sharedEngine(t))
	require.Len(t, r.Sets, 56)
	members, ids := 0, map[string]bool{}
	for _, s := range r.Sets {
		members += len(s.Members)
		require.False(t, ids[s.ID], "unique id %s", s.ID)
		ids[s.ID] = true
		require.NotEmpty(t, s.Members, s.ID)
		require.NotEmpty(t, s.Family, s.ID)
		require.NotEmpty(t, s.Name, s.ID)
		require.True(t, sort.IntsAreSorted(s.Slots), s.ID)
		for _, m := range s.Members {
			require.GreaterOrEqual(t, m.Slot, 1, s.ID)
			require.LessOrEqual(t, m.Slot, 10, s.ID)
			require.Contains(t, s.Slots, m.Slot, s.ID)
		}
	}
	require.Equal(t, 334, members)
}

// Ids are "<key>:<grade>"; grade is "high", "mid", "low" or null (id suffix "none"); sets sort by family, then grade high, mid, low.
func TestImplantSetsIdsGradesAndOrder(t *testing.T) {
	r := implantSets(t, sharedEngine(t))
	rank := map[string]int{"high": 0, "mid": 1, "low": 2}
	ungraded := 0
	for i, s := range r.Sets {
		key, grade, ok := strings.Cut(s.ID, ":")
		require.True(t, ok, s.ID)
		require.NotEmpty(t, key, s.ID)
		if s.Grade == nil {
			ungraded++
			require.Equal(t, "none", grade, s.ID)
			require.Equal(t, s.Family, s.Name, s.ID)
		} else {
			require.Equal(t, *s.Grade, grade, s.ID)
			require.Contains(t, rank, *s.Grade, s.ID)
			require.Equal(t, strings.ToUpper((*s.Grade)[:1])+(*s.Grade)[1:]+"-grade "+s.Family, s.Name, s.ID)
		}
		if i == 0 {
			continue
		}
		p := r.Sets[i-1]
		if p.Family == s.Family && p.Grade != nil && s.Grade != nil {
			require.Less(t, rank[*p.Grade], rank[*s.Grade], "%s before %s", p.ID, s.ID)
		}
		require.LessOrEqual(t, p.Family, s.Family, "family order at %s", s.ID)
	}
	require.Equal(t, 1, ungraded, "Genolution is the only ungraded set")
}

// Crystal: High, Mid, Low in this order, slots 1 to 6, one member per slot; Genolution has slots 1 to 4.
func TestImplantSetsCrystalAndGenolution(t *testing.T) {
	r := implantSets(t, sharedEngine(t))
	var crystal []ImplantSetRow
	for _, s := range r.Sets {
		if s.Family == "Crystal" {
			crystal = append(crystal, s)
		}
	}
	require.Len(t, crystal, 3)
	require.Equal(t, []string{"high", "mid", "low"}, []string{*crystal[0].Grade, *crystal[1].Grade, *crystal[2].Grade})
	for _, s := range crystal {
		require.Equal(t, []int{1, 2, 3, 4, 5, 6}, s.Slots, s.ID)
		require.Len(t, s.Members, 6, s.ID)
		for _, m := range s.Members {
			require.True(t, strings.Contains(m.Name, "Crystal"), m.Name)
			require.True(t, m.Modelled, m.Name)
		}
	}
	g := setByID(t, r, "1799:none")
	require.Equal(t, "Genolution", g.Family)
	require.Nil(t, g.Grade)
	require.Equal(t, []int{1, 2, 3, 4}, g.Slots)
	require.Len(t, g.Members, 4)
}

// The sets are built once at start: the handler hands out the same slice, and two engines agree byte for byte.
func TestImplantSetsBuiltOnceFastAndDeterministic(t *testing.T) {
	e := sharedEngine(t)
	n := len(e.ImplantSets)
	require.Equal(t, 56, n)
	first, err := invokeRaw(t, e, "implantSets", struct{}{})
	require.NoError(t, err)
	start := time.Now()
	for range 200 {
		_, err = invokeRaw(t, e, "implantSets", `{}`)
		require.NoError(t, err)
	}
	require.Less(t, time.Since(start), 5*time.Second, "200 calls, no derivation per call")
	again, err := invokeRaw(t, e, "implantSets", `null`)
	require.NoError(t, err)
	require.JSONEq(t, string(first), string(again))
	other := loadEngine(t)
	b, err := invokeRaw(t, other, "implantSets", struct{}{})
	require.NoError(t, err)
	require.JSONEq(t, string(first), string(b))
	require.Equal(t, e.ImplantSets, other.ImplantSets)
	require.Less(t, len(first), 4<<20)
}

func TestImplantSetsRejectsParams(t *testing.T) {
	ee := invokeErr(t, sharedEngine(t), "implantSets", `{"x":1}`)
	require.Equal(t, CodeBadParams, ee.Code)
}

func searchImplants(t *testing.T, e *Engine, slot int) []ItemRow {
	t.Helper()
	var out []ItemRow
	cursor := ""
	for {
		var r SearchResp
		invoke(t, e, "searchItems", SearchReq{Category: "implant", ImplantSlot: &slot, Limit: 200, Cursor: cursor}, &r)
		out = append(out, r.Items...)
		if r.Cursor == "" {
			return out
		}
		cursor = r.Cursor
	}
}

func TestSearchImplantSlotFilterAndRowField(t *testing.T) {
	e := sharedEngine(t)
	for slot := 1; slot <= 10; slot++ {
		rows := searchImplants(t, e, slot)
		require.NotEmpty(t, rows, "slot %d", slot)
		for _, row := range rows {
			require.NotNil(t, row.ImplantSlot, row.Name)
			require.Equal(t, slot, *row.ImplantSlot, row.Name)
			it := itemInfo(t, e, row.TypeID).Items[0]
			require.Equal(t, row.ImplantSlot, it.ImplantSlot, row.Name)
		}
	}
	// Every set member turns up under its slot.
	r := implantSets(t, e)
	inSlot := map[int]map[int]bool{}
	for slot := 1; slot <= 6; slot++ {
		inSlot[slot] = map[int]bool{}
		for _, row := range searchImplants(t, e, slot) {
			inSlot[slot][row.TypeID] = true
		}
	}
	for _, s := range r.Sets {
		for _, m := range s.Members {
			if m.Slot <= 6 {
				require.True(t, inSlot[m.Slot][m.TypeID], "%s in slot %d", m.Name, m.Slot)
			}
		}
	}
	// The filter works without a category; a row without it carries no field.
	var all SearchResp
	slot := 3
	invoke(t, e, "searchItems", SearchReq{ImplantSlot: &slot, Limit: 5}, &all)
	require.NotEmpty(t, all.Items)
	var ship SearchResp
	invoke(t, e, "searchItems", SearchReq{Query: "rifter", Category: "ship", Limit: 1}, &ship)
	require.Nil(t, ship.Items[0].ImplantSlot)
	b, err := json.Marshal(ship.Items[0])
	require.NoError(t, err)
	require.NotContains(t, string(b), "implantSlot")
}

func TestSearchImplantSlotBadParams(t *testing.T) {
	e := sharedEngine(t)
	for _, v := range []string{"0", "11", "-1", "79", "1.5", `"3"`} {
		ee := invokeErr(t, e, "searchItems", `{"limit":5,"implantSlot":`+v+`}`)
		require.Equal(t, CodeBadParams, ee.Code, v)
		require.Contains(t, ee.Message, "implantSlot", v)
	}
}

// Genolution 'Auroral' AU-79 has slot 79: no implantSlot, in no filter, in no set. A non-implant answers null.
func TestItemInfoImplantSlotAU79AndNonImplant(t *testing.T) {
	e := sharedEngine(t)
	au := one(t, e, "Genolution 'Auroral' AU-79")
	require.Equal(t, "Implant", au.Category)
	require.Nil(t, au.ImplantSlot)
	for slot := 1; slot <= 10; slot++ {
		for _, row := range searchImplants(t, e, slot) {
			require.NotEqual(t, au.TypeID, row.TypeID)
		}
	}
	for _, s := range implantSets(t, e).Sets {
		for _, m := range s.Members {
			require.NotEqual(t, au.TypeID, m.TypeID)
		}
	}
	var r SearchResp
	invoke(t, e, "searchItems", SearchReq{Query: "AU-79", Category: "implant", Limit: 5}, &r)
	require.Len(t, r.Items, 1)
	require.Nil(t, r.Items[0].ImplantSlot)

	raw, err := invokeRaw(t, e, "itemInfo", ItemInfoReq{TypeIDs: []int{au.TypeID, idOf(t, e, "Rifter")}})
	require.NoError(t, err)
	var m struct {
		Items []map[string]any `json:"items"`
	}
	require.NoError(t, json.Unmarshal(raw, &m))
	for _, it := range m.Items {
		v, has := it["implantSlot"]
		require.True(t, has, "implantSlot is always on the wire")
		require.Nil(t, v)
	}
	crystal := one(t, e, "High-grade Crystal Alpha")
	require.NotNil(t, crystal.ImplantSlot)
	require.Equal(t, 1, *crystal.ImplantSlot)
}
