package engine

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"eve-cyno.dev/go/data/fit"
)

func fromEsi(t *testing.T, e *Engine, ft ESIFitting) FromESIResp {
	t.Helper()
	var r FromESIResp
	invoke(t, e, "fromEsi", FromESIReq{Fitting: ft}, &r)
	require.Equal(t, e.Meta, r.Engine)
	return r
}

func toEsi(t *testing.T, e *Engine, ef EngineFit, name, desc string) ToESIResp {
	t.Helper()
	var r ToESIResp
	invoke(t, e, "toEsi", ToESIReq{Fit: ef, Name: name, Description: desc}, &r)
	require.Equal(t, e.Meta, r.Engine)
	return r
}

func TestEsiFromEsiKeepsIndexesFromFlagsAndListsUnmapped(t *testing.T) {
	e := sharedEngine(t)
	ac, rl, mab := idOf(t, e, "200mm AutoCannon I"), idOf(t, e, "Rocket Launcher I"), idOf(t, e, "1MN Afterburner I")
	hob, rocket := idOf(t, e, "Hobgoblin II"), idOf(t, e, "Scourge Rocket")
	fig := idOf(t, e, "Hammerhead II")
	items := []ESIItem{
		{TypeID: rl, Flag: "HiSlot2", Quantity: 1},
		{TypeID: ac, Flag: "HiSlot0", Quantity: 1},
		{TypeID: mab, Flag: "MedSlot1", Quantity: 1},
		{TypeID: hob, Flag: "DroneBay", Quantity: 5},
		{TypeID: rocket, Flag: "Cargo", Quantity: 100},
		{TypeID: fig, Flag: "FighterBay", Quantity: 3},
		{TypeID: ac, Flag: "ServiceSlot0", Quantity: 1},
		{TypeID: rocket, Flag: "Wardrobe", Quantity: 2},
	}
	hullID := idOf(t, e, "Rifter")
	id := 0
	r := fromEsi(t, e, ESIFitting{FittingID: &id, Name: "From ESI", Description: "desc", ShipTypeID: hullID, Items: items})
	require.Equal(t, "From ESI", r.Name)
	require.Equal(t, "desc", r.Description)
	require.Equal(t, hullID, r.Fit.HullTypeID)
	hi := modsOf(r.Fit, "high")
	require.Equal(t, []Module{
		{Group: "high", Index: ip(0), TypeID: ac, State: "online"},
		{Group: "high", Index: ip(2), TypeID: rl, State: "online"},
	}, hi, "slots ordered by flag, index from the flag (L1 FromESI would compact it)")
	mid := modsOf(r.Fit, "mid")
	require.Len(t, mid, 1)
	require.Equal(t, ip(1), mid[0].Index)
	require.Equal(t, []Drone{{TypeID: hob, Quantity: 5, Active: 5}}, r.Fit.Drones)
	require.Equal(t, []Stack{{TypeID: rocket, Quantity: 100}}, r.Fit.Cargo)
	require.Equal(t, []Unmapped{{TypeID: fig, Flag: "FighterBay"}, {TypeID: ac, Flag: "ServiceSlot0"}, {TypeID: rocket, Flag: "Wardrobe"}}, r.Unmapped)
	// The slot content agrees with the data library.
	l1 := fit.FromESI(hullID, []fit.ESIItem{{TypeID: rl, Flag: "HiSlot2", Quantity: 1}, {TypeID: ac, Flag: "HiSlot0", Quantity: 1}})
	require.Equal(t, l1.High[0].TypeID, hi[0].TypeID)
	require.Equal(t, l1.High[1].TypeID, hi[1].TypeID)
}

func TestEsiFromEsiChargesStayInCargoAndUnmappedIsEmptyNotNull(t *testing.T) {
	e := sharedEngine(t)
	f := goldenFit(t, e, "rifter.eft")
	items, _ := fit.ToESI(f)
	var wire []ESIItem
	for _, it := range items {
		wire = append(wire, ESIItem{TypeID: it.TypeID, Flag: it.Flag, Quantity: it.Quantity})
	}
	r := fromEsi(t, e, ESIFitting{Name: "n", ShipTypeID: f.HullID, Items: wire})
	require.NotNil(t, r.Unmapped)
	require.Empty(t, r.Unmapped)
	want := fit.FromESI(f.HullID, items)
	require.Len(t, r.Fit.Cargo, len(want.Cargo))
	for _, m := range modsOf(r.Fit, "high") {
		require.Zero(t, m.ChargeTypeID, "ESI keeps no charge pairing")
	}
}

func TestEsiToEsiBodyEqualsL1ToESI(t *testing.T) {
	e := sharedEngine(t)
	for _, name := range goldenNames() {
		t.Run(name, func(t *testing.T) {
			f := goldenFit(t, e, name)
			r := toEsi(t, e, toEngineFit(f), "Name", "Desc")
			items, dropped := fit.ToESI(f)
			want := make([]ESIItem, len(items))
			for i, it := range items {
				want[i] = ESIItem{TypeID: it.TypeID, Flag: it.Flag, Quantity: it.Quantity}
			}
			require.Equal(t, want, r.Body.Items)
			require.Equal(t, f.HullID, r.Body.ShipTypeID)
			require.Equal(t, "Name", r.Body.Name)
			require.Equal(t, "Desc", r.Body.Description)
			require.Equal(t, Truncated{}, r.Truncated)
			require.Len(t, r.Dropped, len(dropped))
			for _, d := range r.Dropped {
				require.Contains(t, []string{"noSlotFlag", "implant", "tooMany"}, d.Reason)
			}
		})
	}
}

func TestEsiToEsiDroppedReasons(t *testing.T) {
	e := sharedEngine(t)
	f := goldenFit(t, e, "implant_mutated_offline.eft")
	r := toEsi(t, e, toEngineFit(f), "n", "d")
	snake := idOf(t, e, "Mid-grade Snake Alpha")
	require.Contains(t, r.Dropped, Dropped{TypeID: snake, Reason: "implant"})
	// A ninth high module has no flag.
	ef := toEngineFit(goldenFit(t, e, "rifter.eft"))
	ac := idOf(t, e, "200mm AutoCannon I")
	ef.Modules = nil
	for i := range 9 {
		ef.Modules = append(ef.Modules, Module{Group: "high", Index: ip(i), TypeID: ac, State: "online"})
	}
	ef.Cargo, ef.Drones, ef.Implants = []Stack{}, []Drone{}, []int{}
	r = toEsi(t, e, ef, "n", "d")
	require.Equal(t, []Dropped{{TypeID: ac, Reason: "noSlotFlag"}}, r.Dropped)
	require.Len(t, r.Body.Items, 8)
}

func TestEsiToEsiMoreThan512ItemsGivesTooMany(t *testing.T) {
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "rifter.eft"))
	rocket := idOf(t, e, "Scourge Rocket")
	items, _ := fit.ToESI(toL1(t, e, withCargo(ef, 0, rocket), ""))
	ef = withCargo(ef, 513-len(items), rocket)
	r := toEsi(t, e, ef, "n", "d")
	require.Len(t, r.Body.Items, 512)
	require.Equal(t, []Dropped{{TypeID: rocket, Reason: "tooMany"}}, r.Dropped, "cargo goes first")
	ef = withCargo(ef, 512-len(items), rocket)
	require.Empty(t, toEsi(t, e, ef, "n", "d").Dropped, "exactly 512 items fit")
}

func withCargo(ef EngineFit, n, typeID int) EngineFit {
	ef.Cargo = nil
	for range n {
		ef.Cargo = append(ef.Cargo, Stack{TypeID: typeID, Quantity: 1})
	}
	if ef.Cargo == nil {
		ef.Cargo = []Stack{}
	}
	return ef
}

func TestEsiToEsiTruncatesNameAndDescriptionByCodePoints(t *testing.T) {
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "rifter.eft"))
	r := toEsi(t, e, ef, strings.Repeat("é", 60), strings.Repeat("ü", 600))
	require.Equal(t, strings.Repeat("é", 50), r.Body.Name)
	require.Equal(t, strings.Repeat("ü", 500), r.Body.Description)
	require.Equal(t, Truncated{Name: true, Description: true}, r.Truncated)
	r = toEsi(t, e, ef, strings.Repeat("a", 50), strings.Repeat("b", 500))
	require.Equal(t, Truncated{}, r.Truncated, "at the limit nothing is cut")
	r = toEsi(t, e, ef, "", "")
	require.Equal(t, "EVE-Cyno fit", r.Body.Name, "L1's default name")
	require.False(t, r.Truncated.Name)
}
