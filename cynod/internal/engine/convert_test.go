package engine

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestConvertToFitEqualsTheTestHelperOverGoldenFits(t *testing.T) {
	e := sharedEngine(t)
	for _, name := range goldenNames() {
		t.Run(name, func(t *testing.T) {
			ef := toEngineFit(goldenFit(t, e, name))
			c, err := e.ToFit("fit", ef, true)
			require.NoError(t, err)
			require.Empty(t, c.Skipped)
			require.Equal(t, toL1(t, e, ef, ""), c.Fit)
			require.Len(t, c.Placed, len(ef.Modules))
		})
	}
}

func TestConvertFromFitRoundTrip(t *testing.T) {
	e := sharedEngine(t)
	for _, name := range goldenNames() {
		f := goldenFit(t, e, name)
		require.Equal(t, toEngineFit(f), FromFit(f), name)
	}
}

func TestConvertSortsByIndexAndKeepsUnindexedLast(t *testing.T) {
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "rifter.eft"))
	hi := modsOf(ef, "high")
	require.GreaterOrEqual(t, len(hi), 2)
	ef.Modules = []Module{hi[1], hi[0]}
	ef.Modules[0].Index = nil
	c, err := e.ToFit("fit", ef, true)
	require.NoError(t, err)
	require.Equal(t, []int{1, 0}, c.Placed, "the indexed module first, the unindexed one after")
}

func TestConvertSemanticChecks(t *testing.T) {
	e := sharedEngine(t)
	good := toEngineFit(goldenFit(t, e, "rifter.eft"))
	cases := map[string]struct {
		mut  func(*EngineFit)
		want string
	}{
		"hull not a ship":    {func(f *EngineFit) { f.HullTypeID = f.Modules[0].TypeID }, "fit.hullTypeId: not a ship in this SDE"},
		"hull unknown":       {func(f *EngineFit) { f.HullTypeID = 999999999 }, "fit.hullTypeId: not a ship in this SDE"},
		"unknown charge":     {func(f *EngineFit) { f.Modules[0].ChargeTypeID = 999999999 }, "fit.modules[0].chargeTypeId: not in this SDE"},
		"bad group":          {func(f *EngineFit) { f.Modules[1].Group = "tower" }, "fit.modules[1].group: not one of high, mid, low, rig, subsystem, service"},
		"bad state":          {func(f *EngineFit) { f.Modules[0].State = "" }, "fit.modules[0].state: not one of online, offline, overheat"},
		"index twice":        {func(f *EngineFit) { f.Modules[1].Group, f.Modules[1].Index = f.Modules[0].Group, f.Modules[0].Index }, "fit.modules[1].index: used twice in the high group"},
		"drone active":       {func(f *EngineFit) { f.Drones = []Drone{{TypeID: 2488, Quantity: 1, Active: 2}} }, "fit.drones[0].active: not an integer from 0 to quantity"},
		"unknown cargo type": {func(f *EngineFit) { f.Cargo = []Stack{{TypeID: 999999999, Quantity: 1}} }, "fit.cargo[0].typeId: not in this SDE"},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			ef := good
			ef.Modules = append([]Module(nil), good.Modules...)
			c.mut(&ef)
			_, err := e.ToFit("fit", ef, true)
			require.Error(t, err)
			require.Equal(t, c.want, err.Error())
		})
	}
}

func TestConvertUnknownAndWrongGroupModules(t *testing.T) {
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "rifter.eft"))
	n := len(ef.Modules)
	dc := idOf(t, e, "Damage Control I")
	ef.Modules = append(ef.Modules,
		Module{Group: "mid", Index: ip(5), TypeID: 999999999, State: "online"},
		Module{Group: "high", Index: ip(7), TypeID: dc, State: "online"},
		Module{Group: "service", Index: ip(0), TypeID: dc, State: "online"})

	c, err := e.ToFit("fit", ef, true)
	require.NoError(t, err)
	require.Equal(t, []SkippedModule{{n, SkipUnknown}, {n + 1, SkipNotFittable}, {n + 2, SkipService}}, c.Skipped)
	require.Len(t, c.Placed, n)

	// Strict: an unknown module is bad_params, a wrong group is written as given.
	_, err = e.ToFit("fit", ef, false)
	require.EqualError(t, err, "fit.modules["+itoa(n)+"].typeId: not in this SDE")
	ef.Modules = append(ef.Modules[:n], ef.Modules[n+1:]...)
	c, err = e.ToFit("fit", ef, false)
	require.NoError(t, err)
	require.Equal(t, []SkippedModule{{n + 1, SkipService}}, c.Skipped)
	require.Len(t, c.Placed, n+1)
}

func TestConvertIDByNameMapsCanonicalNamesBack(t *testing.T) {
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "drake.eft"))
	c, err := e.ToFit("fit", ef, true)
	require.NoError(t, err)
	for _, m := range c.Fit.Mid {
		require.Equal(t, m.TypeID, c.IDByName[m.Name], m.Name)
	}
}

func TestLoadIndexes(t *testing.T) {
	e := sharedEngine(t)
	require.NotNil(t, e.Gofa)
	require.NotNil(t, e.GofaAmmo)
	require.NotNil(t, e.Legality)
	require.NotEmpty(t, e.Search)
	require.Len(t, e.CursorTag, 8)
	ac := idOf(t, e, "200mm AutoCannon I")
	require.Equal(t, "turret", e.Hardpoint(ac))
	require.NotEmpty(t, e.ChargesFor(ac))
	require.True(t, e.Legality.IsAlphaLegalType(idOf(t, e, "Rifter")))
}
