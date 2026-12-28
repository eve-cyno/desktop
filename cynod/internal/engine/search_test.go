package engine

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"sort"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func search(t *testing.T, e *Engine, r SearchReq) SearchResp {
	t.Helper()
	var out SearchResp
	invoke(t, e, "searchItems", r, &out)
	require.Equal(t, e.Meta, out.Engine)
	return out
}

func ids(rows []ItemRow) []int {
	out := make([]int, len(rows))
	for i, r := range rows {
		out[i] = r.TypeID
	}
	return out
}

// wantSearch applies the search filters to the pack's types and sorts by lower-cased name, then type id.
func wantSearch(t *testing.T, e *Engine, o *oracle, r SearchReq) []int {
	t.Helper()
	var got []int
	for _, ty := range o.types {
		if !o.searchable(ty) {
			continue
		}
		if r.Category != "" && ty.Category != searchCategories[r.Category] {
			continue
		}
		if r.Query != "" && !strings.Contains(strings.ToLower(ty.Name), strings.ToLower(r.Query)) {
			continue
		}
		if r.Slot != "" {
			if s := e.Store.GetModuleSlot(ty.ID); s == nil || *s != r.Slot {
				continue
			}
		}
		if len(r.MetaGroups) > 0 {
			ok := false
			for _, m := range r.MetaGroups {
				ok = ok || m == o.metaTier(ty.ID)
			}
			if !ok {
				continue
			}
		}
		got = append(got, ty.ID)
	}
	sort.SliceStable(got, func(i, j int) bool {
		a, b := strings.ToLower(o.byID[got[i]].Name), strings.ToLower(o.byID[got[j]].Name)
		if a != b {
			return a < b
		}
		return got[i] < got[j]
	})
	return got
}

func TestSearchFiltersMatchThePacksTypes(t *testing.T) {
	e, o := sharedEngine(t), loadOracle(t)
	cases := map[string]SearchReq{
		"query":           {Query: "autocannon", Limit: 200},
		"query lower":     {Query: "SCOURGE", Limit: 200},
		"category ship":   {Category: "ship", Limit: 200},
		"category drone":  {Category: "drone", Limit: 200},
		"category charge": {Category: "charge", Query: "emp s", Limit: 200},
		"slot":            {Slot: "rig", Limit: 200},
		"query and slot":  {Query: "afterburner", Slot: "mid", Limit: 200},
		"meta":            {Category: "module", Slot: "high", Query: "cannon", MetaGroups: []int{2}, Limit: 200},
		"meta two":        {Category: "module", Query: "afterburner", MetaGroups: []int{1, 2}, Limit: 200},
		"subsystem":       {Category: "subsystem", Limit: 200},
		"implant":         {Category: "implant", Query: "snake", Limit: 200},
	}
	for name, r := range cases {
		t.Run(name, func(t *testing.T) {
			want := wantSearch(t, e, o, r)
			require.NotEmpty(t, want, "the case matches something in the SDE")
			got := ids(search(t, e, r).Items)
			if len(want) > r.Limit {
				want = want[:r.Limit]
			}
			require.Equal(t, want, got)
		})
	}
}

func TestSearchRowFields(t *testing.T) {
	e, o := sharedEngine(t), loadOracle(t)
	r := search(t, e, SearchReq{Query: "small core defense field extender i", Limit: 5})
	require.NotEmpty(t, r.Items)
	row := r.Items[0]
	ty := o.byID[row.TypeID]
	require.Equal(t, ty.Name, row.Name)
	require.Equal(t, o.extras.Groups[ty.Group], row.Group)
	require.Equal(t, ptr("rig"), row.Slot)
	require.Equal(t, o.metaTier(ty.ID), row.MetaTier)
	require.InDelta(t, ty.Attrs[50], row.CPU, 1e-9)
	require.InDelta(t, ty.Attrs[30], row.PG, 1e-9)
	require.NotNil(t, row.Calibration)
	require.InDelta(t, ty.Attrs[1153], *row.Calibration, 1e-9)

	r = search(t, e, SearchReq{Query: "200mm autocannon i", Category: "module", Limit: 5})
	require.NotEmpty(t, r.Items)
	require.Equal(t, ptr("high"), r.Items[0].Slot)
	require.Nil(t, r.Items[0].Calibration, "only rigs carry a calibration cost")

	r = search(t, e, SearchReq{Query: "rifter", Category: "ship", Limit: 5})
	require.NotEmpty(t, r.Items)
	require.Nil(t, r.Items[0].Slot, "a hull has no module slot")
}

func TestSearchShipRowsCarryTheSDERaceNameFromTheRacialShipSkill(t *testing.T) {
	e := sharedEngine(t)
	race := func(name string) string {
		r := search(t, e, SearchReq{Query: name, Category: "ship", Limit: 200})
		for _, it := range r.Items {
			if it.Name == name {
				return it.Race
			}
		}
		t.Fatalf("no ship %q", name)
		return ""
	}
	for name, want := range map[string]string{"Rifter": "Minmatar", "Punisher": "Amarr", "Kestrel": "Caldari", "Tristan": "Gallente", "Ishtar": "Gallente", "Gila": "Caldari", "Orca": ""} {
		require.Equal(t, want, race(name), name)
	}
	r := search(t, e, SearchReq{Category: "module", Query: "i", Limit: 200})
	for _, it := range r.Items {
		require.Empty(t, it.Race, it.Name)
	}
	raw, err := json.Marshal(ItemRow{TypeID: 1, Name: "x"})
	require.NoError(t, err)
	require.NotContains(t, string(raw), "race", "a row with no race leaves the key out")
}

func TestSearchShipRowsCarryTheirHullSlotCount(t *testing.T) {
	e := sharedEngine(t)
	r := search(t, e, SearchReq{Category: "ship", Limit: 200})
	require.NotEmpty(t, r.Items)
	seen := 0
	for _, it := range r.Items {
		require.NotNil(t, it.HullSlots, it.Name)
		d := e.Store.GetDogma(it.TypeID)
		want := int(d[attrHullHighSlots] + d[attrHullMidSlots] + d[attrHullLowSlots] + d[attrHullRigSlots])
		require.Equal(t, want, *it.HullSlots, it.Name)
		seen++
	}
	require.Positive(t, seen)
	m := search(t, e, SearchReq{Category: "module", Query: "i", Limit: 20})
	for _, it := range m.Items {
		require.Nil(t, it.HullSlots, "only a hull has a slot count: "+it.Name)
	}
	raw, err := json.Marshal(ItemRow{TypeID: 1, Name: "x"})
	require.NoError(t, err)
	require.NotContains(t, string(raw), "hullSlots", "a row that is not a hull leaves the key out")
	zero := 0
	raw, err = json.Marshal(ItemRow{TypeID: 1, Name: "x", HullSlots: &zero})
	require.NoError(t, err)
	require.Contains(t, string(raw), `"hullSlots":0`, "a hull with no slot at all says 0")
}

func ptr[T any](v T) *T { return &v }

func TestSearchSortsByLowerCasedNameThenTypeID(t *testing.T) {
	e := sharedEngine(t)
	r := search(t, e, SearchReq{Category: "module", Query: "i", Limit: 200})
	require.Greater(t, len(r.Items), 100)
	for i := 1; i < len(r.Items); i++ {
		a, b := strings.ToLower(r.Items[i-1].Name), strings.ToLower(r.Items[i].Name)
		require.True(t, a < b || (a == b && r.Items[i-1].TypeID < r.Items[i].TypeID), "%q before %q", a, b)
	}
}

func TestSearchLimitIsRespectedAndBounded(t *testing.T) {
	e := sharedEngine(t)
	require.Len(t, search(t, e, SearchReq{Category: "module", Limit: 1}).Items, 1)
	require.Len(t, search(t, e, SearchReq{Category: "module", Limit: 37}).Items, 37)
	for _, l := range []int{0, -1, 201} {
		ee := invokeErr(t, e, "searchItems", SearchReq{Limit: l})
		require.Equal(t, CodeBadParams, ee.Code)
		require.True(t, strings.HasPrefix(ee.Message, "limit: "), ee.Message)
	}
}

func TestSearchCursorRoundTrip(t *testing.T) {
	e, o := sharedEngine(t), loadOracle(t)
	req := SearchReq{Category: "module", Query: "launcher", Limit: 5}
	all := wantSearch(t, e, o, req)
	require.Greater(t, len(all), 12)
	p1 := search(t, e, req)
	require.Equal(t, all[:5], ids(p1.Items))
	sum := sha256.Sum256([]byte(e.Meta.SDEVersion))
	require.Equal(t, "c1.5."+hex.EncodeToString(sum[:])[:8], p1.Cursor)
	req.Cursor = p1.Cursor
	p2 := search(t, e, req)
	require.Equal(t, all[5:10], ids(p2.Items))
	// Walk to the end: the last page carries no cursor.
	seen := append(ids(p1.Items), ids(p2.Items)...)
	cur := p2.Cursor
	for cur != "" {
		req.Cursor = cur
		p := search(t, e, req)
		seen = append(seen, ids(p.Items)...)
		cur = p.Cursor
	}
	require.Equal(t, all, seen)
}

func TestSearchForeignCursorIsBadParams(t *testing.T) {
	e := sharedEngine(t)
	for _, c := range []string{"garbage", "c1.5.deadbeef", "c1.x.00000000", "c2.5.00000000", "c1.-1.00000000"} {
		ee := invokeErr(t, e, "searchItems", SearchReq{Category: "module", Limit: 5, Cursor: c})
		require.Equal(t, CodeBadParams, ee.Code, c)
		require.Equal(t, "cursor: not one this engine issued", ee.Message, c)
	}
}

func TestSearchLeavesOutUnpublishedTypes(t *testing.T) {
	e, o := sharedEngine(t), loadOracle(t)
	published := map[string]bool{}
	for _, ty := range o.types {
		if !ty.Unpublished {
			published[strings.ToLower(ty.Name)] = true
		}
	}
	checked := 0
	for _, ty := range o.types {
		if !ty.Unpublished || !(ty.Category == 7 || ty.Category == 6) || published[strings.ToLower(ty.Name)] {
			continue
		}
		for _, row := range search(t, e, SearchReq{Query: ty.Name, Limit: 200}).Items {
			require.NotEqual(t, ty.ID, row.TypeID, "unpublished %q is listed", ty.Name)
		}
		if checked++; checked == 5 {
			break
		}
	}
	require.NotZero(t, checked, "the subset holds unpublished module or ship types to check")
}

func TestSearchFitsHull(t *testing.T) {
	e, o := sharedEngine(t), loadOracle(t)
	drake, tengu, rifter := idOf(t, e, "Drake"), idOf(t, e, "Tengu"), idOf(t, e, "Rifter")
	require.Zero(t, o.byID[drake].Attrs[102], "Drake has no turret hardpoint (SDE fact)")

	hiForDrake := search(t, e, SearchReq{Category: "module", Slot: "high", FitsHull: drake, Limit: 200})
	require.NotEmpty(t, hiForDrake.Items)
	for _, row := range hiForDrake.Items {
		require.False(t, hasEffect(e.Store, row.TypeID, effTurret), "%s needs a turret hardpoint", row.Name)
	}
	hiForRifter := search(t, e, SearchReq{Category: "module", Slot: "high", Query: "autocannon", FitsHull: rifter, Limit: 200})
	require.NotEmpty(t, hiForRifter.Items, "Rifter has turret hardpoints")

	// A rig fits the rig size of the hull only: the frigate Rifter is offered frigate rigs, never a capital rig, while the unfiltered list has both.
	rigsForRifter := search(t, e, SearchReq{Category: "module", Slot: "rig", FitsHull: rifter, Limit: 200})
	require.NotEmpty(t, rigsForRifter.Items)
	for _, row := range rigsForRifter.Items {
		require.Equal(t, o.byID[rifter].Attrs[1547], o.byID[row.TypeID].Attrs[1547], "%s: rig size of the Rifter", row.Name)
	}
	allRigs := search(t, e, SearchReq{Category: "module", Slot: "rig", Limit: 200})
	sizes := map[float64]bool{}
	for _, row := range allRigs.Items {
		sizes[o.byID[row.TypeID].Attrs[1547]] = true
	}
	require.Greater(t, len(sizes), 1, "the unfiltered list holds rigs of several sizes")

	subs := search(t, e, SearchReq{Category: "subsystem", FitsHull: tengu, Limit: 200})
	require.NotEmpty(t, subs.Items)
	for _, row := range subs.Items {
		require.Equal(t, float64(tengu), o.byID[row.TypeID].Attrs[1380], row.Name)
	}
	require.Empty(t, search(t, e, SearchReq{Category: "subsystem", FitsHull: rifter, Limit: 200}).Items)
	// Without a hull filter the subsystem list is longer.
	require.Greater(t, len(search(t, e, SearchReq{Category: "subsystem", Limit: 200}).Items), len(subs.Items))
}

func TestSearchSubsystemSlotFilter(t *testing.T) {
	e, o := sharedEngine(t), loadOracle(t)
	tengu, rifter := idOf(t, e, "Tengu"), idOf(t, e, "Rifter")
	want := map[string]float64{"core": 125, "defensive": 126, "offensive": 127, "propulsion": 128}
	total := 0
	for name, attr := range want {
		// No Slot and no Category: subsystemSlot implies slot subsystem.
		r := search(t, e, SearchReq{SubsystemSlot: name, Limit: 200})
		require.NotEmpty(t, r.Items, name)
		total += len(r.Items)
		for _, row := range r.Items {
			require.Equal(t, attr, o.byID[row.TypeID].Attrs[1366], "%s: %s", name, row.Name)
			require.NotNil(t, row.Slot, row.Name)
			require.Equal(t, "subsystem", *row.Slot, row.Name)
		}
		// Combined with fitsHull: only the Tengu's own subsystems of that kind; none for a non-T3 hull.
		h := search(t, e, SearchReq{SubsystemSlot: name, FitsHull: tengu, Limit: 200})
		require.NotEmpty(t, h.Items, name)
		require.Less(t, len(h.Items), len(r.Items), name)
		for _, row := range h.Items {
			require.Equal(t, attr, o.byID[row.TypeID].Attrs[1366], row.Name)
			require.Equal(t, float64(tengu), o.byID[row.TypeID].Attrs[1380], row.Name)
		}
		require.Empty(t, search(t, e, SearchReq{SubsystemSlot: name, FitsHull: rifter, Limit: 200}).Items, name)
	}
	require.Equal(t, len(search(t, e, SearchReq{Category: "subsystem", Limit: 200}).Items), total, "the four kinds partition the subsystems")
	// An explicit slot other than subsystem leaves nothing.
	require.Empty(t, search(t, e, SearchReq{SubsystemSlot: "core", Slot: "high", Limit: 200}).Items)
}

func TestSearchSubsystemSlotBadParams(t *testing.T) {
	e := sharedEngine(t)
	for _, v := range []string{`"Core"`, `"high"`, `"x"`, `1`, `125`} {
		ee := invokeErr(t, e, "searchItems", `{"limit":5,"subsystemSlot":`+v+`}`)
		require.Equal(t, CodeBadParams, ee.Code, v)
		require.Contains(t, ee.Message, "subsystemSlot", v)
	}
}
