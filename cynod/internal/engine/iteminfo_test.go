package engine

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func itemInfo(t *testing.T, e *Engine, typeIDs ...int) ItemInfoResp {
	t.Helper()
	var r ItemInfoResp
	invoke(t, e, "itemInfo", ItemInfoReq{TypeIDs: typeIDs}, &r)
	require.Equal(t, e.Meta, r.Engine)
	return r
}

func one(t *testing.T, e *Engine, name string) ItemInfo {
	t.Helper()
	r := itemInfo(t, e, idOf(t, e, name))
	require.Len(t, r.Items, 1, name)
	return r.Items[0]
}

func TestItemInfoRifterHull(t *testing.T) {
	e, o := sharedEngine(t), loadOracle(t)
	it := one(t, e, "Rifter")
	ty := o.byID[it.TypeID]
	require.Equal(t, "Rifter", it.Name)
	require.Equal(t, o.extras.Groups[ty.Group], it.Group)
	require.Equal(t, "Frigate", it.Group)
	require.Equal(t, o.extras.Categories[ty.Category], it.Category)
	require.Equal(t, "Ship", it.Category)
	require.Nil(t, it.Slot)
	require.Nil(t, it.Hardpoint)
	require.Nil(t, it.RigSize)
	require.NotNil(t, it.ChargeTypeIDs)
	require.Empty(t, it.ChargeTypeIDs)
	require.False(t, it.CanOverheat)
	require.Equal(t, o.metaTier(it.TypeID), it.MetaTier)
	require.True(t, it.AlphaLegal)
}

func TestItemInfoAutoCannonSlotHardpointAndCharges(t *testing.T) {
	e, o := sharedEngine(t), loadOracle(t)
	t1, t2 := one(t, e, "200mm AutoCannon I"), one(t, e, "200mm AutoCannon II")
	for _, it := range []ItemInfo{t1, t2} {
		require.Equal(t, ptr("high"), it.Slot, it.Name)
		require.Equal(t, ptr("turret"), it.Hardpoint, it.Name)
		require.Equal(t, o.chargesFor(it.TypeID), it.ChargeTypeIDs, it.Name)
		require.True(t, it.CanOverheat, it.Name)
		require.Contains(t, it.ChargeTypeIDs, idOf(t, e, "EMP S"), it.Name)
		require.NotContains(t, it.ChargeTypeIDs, idOf(t, e, "Scourge Rocket"), it.Name)
	}
	require.Contains(t, t2.ChargeTypeIDs, idOf(t, e, "Hail S"))
	require.NotContains(t, t1.ChargeTypeIDs, idOf(t, e, "Hail S"), "the L1 E18 case: Hail S is for the T2 gun only")
	require.Equal(t, 2, t2.MetaTier, "Tech II (SDE fact)")
	require.True(t, t1.MetaTier != t2.MetaTier)
	require.IsNonDecreasing(t, t1.ChargeTypeIDs)
}

func TestItemInfoLauncherAndRigAndOverheat(t *testing.T) {
	e := sharedEngine(t)
	rl := one(t, e, "Rocket Launcher I")
	require.Equal(t, ptr("launcher"), rl.Hardpoint)
	require.Contains(t, rl.ChargeTypeIDs, idOf(t, e, "Scourge Rocket"))
	rig := one(t, e, "Small Core Defense Field Extender I")
	require.Equal(t, ptr("rig"), rig.Slot)
	require.Equal(t, ptr(1), rig.RigSize, "small rig (SDE fact)")
	require.Nil(t, rig.Hardpoint)
	med := one(t, e, "Medium Core Defense Field Extender I")
	require.Equal(t, ptr(2), med.RigSize, "medium rig (SDE fact)")
	require.False(t, rig.CanOverheat, "a passive rig does not overheat")
	require.Equal(t, ptr("subsystem"), one(t, e, "Tengu Defensive - Amplification Node").Slot)
}

func TestItemInfoAlphaLegalFollowsTheExtrasSkillTable(t *testing.T) {
	e, o := sharedEngine(t), loadOracle(t)
	leg := o.legality(t, e.Store)
	require.True(t, one(t, e, "200mm AutoCannon I").AlphaLegal, "a T1 frigate gun")
	require.False(t, one(t, e, "800mm Repeating Cannon II").AlphaLegal, "a T2 gun above the Alpha caps")
	for _, n := range []string{"Rifter", "Drake", "Tengu", "Hammerhead II", "Heavy Missile Launcher II", "Damage Control I", "Mid-grade Snake Alpha", "800mm Repeating Cannon II"} {
		it := one(t, e, n)
		require.Equal(t, leg.IsAlphaLegalType(it.TypeID), it.AlphaLegal, n)
	}
}

func TestItemInfoUnknownIDsAndDuplicates(t *testing.T) {
	e := sharedEngine(t)
	rifter, drake := idOf(t, e, "Rifter"), idOf(t, e, "Drake")
	r := itemInfo(t, e, drake, 999999999, rifter, drake, 888888888, 999999999)
	require.Equal(t, []int{drake, rifter}, []int{r.Items[0].TypeID, r.Items[1].TypeID}, "request order, once each")
	require.Len(t, r.Items, 2)
	require.Equal(t, []int{999999999, 888888888}, r.Unknown)
	r = itemInfo(t, e, rifter)
	require.NotNil(t, r.Unknown)
	require.Empty(t, r.Unknown)
}

func TestItemInfoLimits(t *testing.T) {
	e := sharedEngine(t)
	many := make([]int, 513)
	for i := range many {
		many[i] = i + 1
	}
	ee := invokeErr(t, e, "itemInfo", ItemInfoReq{TypeIDs: many})
	require.Equal(t, CodeTooLarge, ee.Code)
	require.Equal(t, "typeIds: at most 512", ee.Message)
	require.Len(t, itemInfo(t, e, many[:512]...).Unknown, 512-countKnown(t, e, many[:512]))
	for _, bad := range [][]int{{}, {0}, {-5}} {
		ee := invokeErr(t, e, "itemInfo", ItemInfoReq{TypeIDs: bad})
		require.Equal(t, CodeBadParams, ee.Code)
		require.True(t, strings.HasPrefix(ee.Message, "typeIds"), ee.Message)
	}
}

func countKnown(t *testing.T, e *Engine, ids []int) int {
	t.Helper()
	n := 0
	for _, id := range ids {
		if e.Store.GetTypeName(id) != nil {
			n++
		}
	}
	return n
}
