package engine

import (
	"context"
	"encoding/json"
	"math"
	"sort"
	"testing"

	"github.com/stretchr/testify/require"

	"eve-cyno.dev/go/data/dogma"
	"eve-cyno.dev/go/data/fit"
	"eve-cyno.dev/go/data/fit/gofa"
)

// The expected side of the differential tests: every number comes from calling the data library (fit, gofa) or reading SDE
// attributes of the loaded Store, never from Pyfa or eos.

// SDE attribute and effect ids the engine rules cite.
const (
	attrCPU, attrPG                  = 50, 30
	attrCalibrationUse               = 1153
	attrCalibrationCap               = 1132
	attrTurretCap, attrLauncherCap   = 102, 101
	attrSubTurrets, attrSubLaunchers = 1368, 1369
	attrDroneBandwidthUse            = 1272
	attrDroneBandwidthCap            = 1271
	attrDroneVolume                  = 161
	attrDroneBayCap                  = 283
	effTurret, effLauncher           = 42, 40
)

func wantStats(t *testing.T, e *Engine, f fit.Fit, defaultAmmo bool, active []int) fit.FitStats {
	t.Helper()
	g := gofa.New(e.Store)
	if defaultAmmo {
		g = g.WithDefaultAmmo()
	}
	s, err := g.Stats(context.Background(), f, fit.StatsOpts{ActiveDroneTypeIDs: active})
	require.NoError(t, err)
	return s
}

func requireStatsMatch(t *testing.T, want fit.FitStats, got FitStats) {
	t.Helper()
	d := 1e-9
	require.InDelta(t, want.DPS.Theoretical, got.DPS.Total, d, "dps.total")
	require.InDelta(t, want.DPS.Applied, got.DPS.Applied, d, "dps.applied")
	require.InDelta(t, want.Drones.DPS, got.DPS.Drones, d, "dps.drones")
	require.InDelta(t, want.DPS.Theoretical-want.Drones.DPS, got.DPS.Weapons, d, "dps.weapons")
	require.Len(t, got.DPS.PerWeapon, len(want.DPS.PerWeapon))
	for i, w := range want.DPS.PerWeapon {
		require.Equal(t, w.Weapon, got.DPS.PerWeapon[i].Weapon)
		require.InDelta(t, w.Theoretical, got.DPS.PerWeapon[i].Theoretical, d)
		require.InDelta(t, w.Applied, got.DPS.PerWeapon[i].Applied, d)
	}
	require.InDelta(t, want.Volley, got.Volley, d, "volley")
	res := func(r fit.ResistProfile) Resists { return Resists{EM: r.EM, Therm: r.Therm, Kin: r.Kin, Exp: r.Exp} }
	require.InDelta(t, want.Tank.TotalEHP, got.Tank.EHP, d, "tank.ehp")
	require.InDelta(t, want.Tank.ShieldHP, got.Tank.Shield.HP, d)
	require.InDelta(t, want.Tank.ArmorHP, got.Tank.Armor.HP, d)
	require.InDelta(t, want.Tank.HullHP, got.Tank.Hull.HP, d)
	require.InDelta(t, want.Tank.ActiveRepPerSec, got.Tank.ActiveRepPerSec, d)
	for name, pair := range map[string][2]Resists{
		"shield": {res(want.Tank.ShieldResists), got.Tank.Shield.Resists},
		"armor":  {res(want.Tank.ArmorResists), got.Tank.Armor.Resists},
		"hull":   {res(want.Tank.HullResists), got.Tank.Hull.Resists},
	} {
		require.InDelta(t, pair[0].EM, pair[1].EM, d, name)
		require.InDelta(t, pair[0].Therm, pair[1].Therm, d, name)
		require.InDelta(t, pair[0].Kin, pair[1].Kin, d, name)
		require.InDelta(t, pair[0].Exp, pair[1].Exp, d, name)
	}
	require.InDelta(t, want.Capacitor.Capacity, got.Capacitor.Capacity, d)
	require.InDelta(t, want.Capacitor.RechargeSec, got.Capacitor.RechargeSec, d)
	require.Equal(t, want.Capacitor.Stable, got.Capacitor.Stable)
	require.InDelta(t, want.Capacitor.StablePct, got.Capacitor.StablePct, d)
	if !want.Capacitor.Stable { // The library gives 0 for a stable cap; the wire form of that case is not fixed here
		require.NotNil(t, got.Capacitor.SecondsToEmpty)
		require.InDelta(t, want.Capacitor.SecondsToEmpty, *got.Capacitor.SecondsToEmpty, d)
	}
	require.InDelta(t, want.Navigation.MaxVelocity, got.Navigation.Speed, d)
	require.InDelta(t, want.Navigation.AlignTimeSec, got.Navigation.AlignTime, d)
	require.InDelta(t, want.Navigation.SignatureRadius, got.Navigation.SignatureRadius, d)
	require.InDelta(t, want.Targeting.LockRangeM, got.Targeting.LockRange, d)
	require.InDelta(t, want.Targeting.ScanResolution, got.Targeting.ScanResolution, d)
	require.Equal(t, want.Targeting.MaxLockedTargets, got.Targeting.MaxLockedTargets)
	require.InDelta(t, want.Targeting.SensorStrength, got.Targeting.SensorStrength, d)
	require.InDelta(t, want.Drones.DPS, got.Drones.DPS, d)
	require.InDelta(t, want.Drones.BandwidthUsed, got.Drones.BandwidthUsed, d)
	require.InDelta(t, want.Drones.BandwidthAvail, got.Drones.BandwidthAvail, d)
	require.InDelta(t, want.Drones.BayUsed, got.Drones.BayUsed, d)
	require.InDelta(t, want.Drones.BayAvail, got.Drones.BayAvail, d)
	require.Equal(t, want.Drones.InBay, got.Drones.InBay)
	require.Equal(t, want.Drones.Active, got.Drones.Active)
	require.Equal(t, want.Drones.MaxActive, got.Drones.MaxActive)
	if len(want.Drones.ActiveTypeIDs) == 0 {
		require.Empty(t, got.Drones.ActiveTypeIDs)
	} else {
		require.Equal(t, want.Drones.ActiveTypeIDs, got.Drones.ActiveTypeIDs)
	}
	require.Len(t, got.Range, len(want.Range))
	for i, r := range want.Range {
		require.Equal(t, r.Weapon, got.Range[i].Weapon)
		require.InDelta(t, r.OptimalM, got.Range[i].Optimal, d)
		require.InDelta(t, r.FalloffM, got.Range[i].Falloff, d)
	}
}

func allModules(f fit.Fit) []fit.FitModule {
	var all []fit.FitModule
	for _, g := range [][]fit.FitModule{f.High, f.Mid, f.Low, f.Rig, f.Subsystem} {
		all = append(all, g...)
	}
	return all
}

func hasEffect(s *dogma.Store, typeID, effect int) bool {
	for _, id := range s.GetTypeEffectIDs(typeID) {
		if id == effect {
			return true
		}
	}
	return false
}

// wantResources builds the resource block from the library's report and the same SDE attributes the engine reads.
func wantResources(e *Engine, f fit.Fit, rep fit.Report) Resources {
	hull := e.Store.GetDogma(f.HullID)
	var r Resources
	r.CPU = FitUse{rep.CPUUsed, rep.CPUCap}
	r.PG = FitUse{rep.PGUsed, rep.PGCap}
	r.Slots = SlotUses{
		High: FitUse{float64(rep.Slots.Hi.Used), float64(rep.Slots.Hi.Cap)}, Mid: FitUse{float64(rep.Slots.Mid.Used), float64(rep.Slots.Mid.Cap)},
		Low: FitUse{float64(rep.Slots.Low.Used), float64(rep.Slots.Low.Cap)}, Rig: FitUse{float64(rep.Slots.Rig.Used), float64(rep.Slots.Rig.Cap)},
		Subsystem: FitUse{float64(rep.Slots.Subsystem.Used), float64(rep.Slots.Subsystem.Cap)},
	}
	r.Calibration.Capacity = hull[attrCalibrationCap]
	for _, m := range f.Rig {
		r.Calibration.Used += e.Store.GetDogma(m.TypeID)[attrCalibrationUse] * float64(max(m.Qty, 1))
	}
	r.Turrets.Capacity, r.Launchers.Capacity = hull[attrTurretCap], hull[attrLauncherCap]
	for _, m := range f.Subsystem {
		d := e.Store.GetDogma(m.TypeID)
		r.Turrets.Capacity += d[attrSubTurrets]
		r.Launchers.Capacity += d[attrSubLaunchers]
	}
	for _, m := range allModules(f) {
		n := float64(max(m.Qty, 1))
		if hasEffect(e.Store, m.TypeID, effTurret) {
			r.Turrets.Used += n
		}
		if hasEffect(e.Store, m.TypeID, effLauncher) {
			r.Launchers.Used += n
		}
	}
	r.DroneBandwidth.Capacity, r.DroneBay.Capacity = hull[attrDroneBandwidthCap], hull[attrDroneBayCap]
	// Bandwidth counts the launched drones only: in fit order, while the bandwidth lasts and fewer than the
	// all-V limit of 5 are out (the golden fits are flown at all V; no Drones skill bonus beyond V applies to them).
	const allVMaxActive = 5
	launched := 0
	for _, d := range f.Drones {
		dd := e.Store.GetDogma(d.TypeID)
		for i := 0; i < max(d.Qty, 1); i++ {
			if launched < allVMaxActive && r.DroneBandwidth.Used+dd[attrDroneBandwidthUse] <= r.DroneBandwidth.Capacity+1e-6 {
				r.DroneBandwidth.Used += dd[attrDroneBandwidthUse]
				launched++
			}
		}
		r.DroneBay.Used += float64(max(d.Qty, 1)) * dd[attrDroneVolume]
	}
	return r
}

func requireResourcesMatch(t *testing.T, want, got Resources) {
	t.Helper()
	pairs := map[string][2]FitUse{
		"cpu": {want.CPU, got.CPU}, "pg": {want.PG, got.PG}, "calibration": {want.Calibration, got.Calibration},
		"turrets": {want.Turrets, got.Turrets}, "launchers": {want.Launchers, got.Launchers},
		"droneBandwidth": {want.DroneBandwidth, got.DroneBandwidth}, "droneBay": {want.DroneBay, got.DroneBay},
		"slots.high": {want.Slots.High, got.Slots.High}, "slots.mid": {want.Slots.Mid, got.Slots.Mid},
		"slots.low": {want.Slots.Low, got.Slots.Low}, "slots.rig": {want.Slots.Rig, got.Slots.Rig},
		"slots.subsystem": {want.Slots.Subsystem, got.Slots.Subsystem}, "slots.service": {want.Slots.Service, got.Slots.Service},
	}
	for name, p := range pairs {
		require.InDelta(t, p[0].Used, p[1].Used, 1e-9, name+".used")
		require.InDelta(t, p[0].Capacity, p[1].Capacity, 1e-9, name+".capacity")
	}
}

// l1ToWire is the closed mapping of the library's violation codes to wire codes.
func l1ToWire() map[fit.Code]string {
	return map[fit.Code]string{
		fit.CodeCPUOver: "cpu", fit.CodePGOver: "pg", fit.CodeCalibrationOver: "calibration",
		fit.CodeTurretHardpointOver: "turrets", fit.CodeLauncherHardpointOver: "launchers", fit.CodeSlotOverflow: "slots",
		fit.CodeSubsystemMissing: "subsystemMissing", fit.CodeSubsystemDuplicate: "subsystemDuplicate",
		fit.CodeGroupLimit: "groupLimit", fit.CodeAlphaIllegalModule: "alpha", fit.CodeAlphaIllegalHull: "alpha",
		fit.CodeUnknownModule: "unknownItem", fit.CodeNotFittable: "notFittable", fit.CodeChargeIllegal: "charge",
		fit.CodeHullRestriction: "hullRestriction", fit.CodeRigSize: "rigSize", fit.CodeSkill: "skill",
	}
}

// wantViolations maps a library report to wire violations: code table, severity, `use` from
// Load/Capacity (cpu, pg, calibration) or Count/Limit (slots, turrets, launchers, groupLimit), `consumers` by
// canonical name, `subject` the first module (in fit order) whose name the violation lists.
func wantViolations(t *testing.T, e *Engine, ef EngineFit, rep fit.Report) []Violation {
	t.Helper()
	var out []Violation
	for _, v := range rep.Violations {
		code, ok := l1ToWire()[v.Code]
		require.True(t, ok, "L1 code %s has a wire code", v.Code)
		w := Violation{Code: code, Severity: "soft"}
		if v.Severity == fit.Hard {
			w.Severity = "hard"
		}
		switch v.Code {
		case fit.CodeCPUOver, fit.CodePGOver, fit.CodeCalibrationOver:
			w.Use = &FitUse{v.Load, v.Capacity}
		case fit.CodeSlotOverflow, fit.CodeTurretHardpointOver, fit.CodeLauncherHardpointOver, fit.CodeGroupLimit:
			w.Use = &FitUse{float64(v.Count), float64(v.Limit)}
		}
		if len(v.Consumers) > 0 {
			names := make([]string, len(v.Consumers))
			for i, c := range v.Consumers {
				names[i] = c.Name
			}
			ids := e.Store.ResolveNames(names)
			for _, c := range v.Consumers {
				w.Consumers = append(w.Consumers, ConsumerAmount{TypeID: ids[c.Name], Amount: c.Load})
			}
		}
		listed := map[string]bool{}
		for _, n := range v.Names {
			listed[n] = true
		}
	find:
		for _, m := range ef.Modules {
			if n := e.Store.GetTypeName(m.TypeID); n != nil && listed[*n] {
				w.Subject = &Subject{TypeID: m.TypeID, Group: m.Group, Index: m.Index}
				break find
			}
		}
		out = append(out, w)
	}
	return out
}

func requireViolationsMatch(t *testing.T, want, got []Violation) {
	t.Helper()
	require.Len(t, got, len(want))
	for i, w := range want {
		g := got[i]
		require.Equal(t, w.Code, g.Code, "violation %d code", i)
		require.Equal(t, w.Severity, g.Severity, "violation %d (%s) severity", i, w.Code)
		require.Equal(t, w.Subject, g.Subject, "violation %d (%s) subject", i, w.Code)
		require.Equal(t, w.Consumers, g.Consumers, "violation %d (%s) consumers", i, w.Code)
		if w.Use != nil {
			require.NotNil(t, g.Use, "violation %d (%s) use", i, w.Code)
			require.InDelta(t, w.Use.Used, g.Use.Used, 1e-9)
			require.InDelta(t, w.Use.Capacity, g.Use.Capacity, 1e-9)
		}
	}
}

// engineSideCodes are the violations the engine adds on top of the library's report.
func isEngineSide(code string) bool {
	return code == "unknownItem" || code == "notFittable" || code == "droneBay"
}

func withoutEngineSide(vs []Violation) []Violation {
	out := []Violation{}
	for _, v := range vs {
		if !isEngineSide(v.Code) {
			out = append(out, v)
		}
	}
	return out
}

func finite(f float64) bool { return !math.IsNaN(f) && !math.IsInf(f, 0) }

// toL1 converts a wire fit to a library fit with canonical names, one FitModule per module (the conversion every
// method that calls the data library uses).
func toL1(t *testing.T, e *Engine, ef EngineFit, name string) fit.Fit {
	t.Helper()
	nm := func(id int) string {
		n := e.Store.GetTypeName(id)
		require.NotNil(t, n, "type %d has a name", id)
		return *n
	}
	f := fit.Fit{HullID: ef.HullTypeID, HullName: nm(ef.HullTypeID), Name: name}
	state := func(s string) string {
		if s == "online" {
			return ""
		}
		return s
	}
	for _, m := range ef.Modules {
		fm := fit.FitModule{TypeID: m.TypeID, Name: nm(m.TypeID), Qty: 1, State: state(m.State)}
		if m.ChargeTypeID != 0 {
			fm.ChargeID, fm.Charge = m.ChargeTypeID, nm(m.ChargeTypeID)
		}
		switch m.Group {
		case "high":
			f.High = append(f.High, fm)
		case "mid":
			f.Mid = append(f.Mid, fm)
		case "low":
			f.Low = append(f.Low, fm)
		case "rig":
			f.Rig = append(f.Rig, fm)
		case "subsystem":
			f.Subsystem = append(f.Subsystem, fm)
		}
	}
	for _, d := range ef.Drones {
		f.Drones = append(f.Drones, fit.FitModule{TypeID: d.TypeID, Name: nm(d.TypeID), Qty: d.Quantity})
	}
	for _, c := range ef.Cargo {
		f.Cargo = append(f.Cargo, fit.FitModule{TypeID: c.TypeID, Name: nm(c.TypeID), Qty: c.Quantity})
	}
	for _, id := range ef.Implants {
		f.Implants = append(f.Implants, fit.FitModule{TypeID: id, Name: nm(id), Qty: 1})
	}
	return f
}

// oracle reads the embedded pack files directly (not through Load), so search and itemInfo expectations do not
// depend on the engine's own indexes.
type oracle struct {
	types  []dogma.SubsetType
	byID   map[int]dogma.SubsetType
	extras Extras
}

func loadOracle(t *testing.T) *oracle {
	t.Helper()
	p, err := EmbeddedPack()
	require.NoError(t, err)
	var sub dogma.Subset
	require.NoError(t, json.Unmarshal(gunzip(t, p.Subset), &sub))
	o := &oracle{types: sub.Types, byID: map[int]dogma.SubsetType{}}
	for _, ty := range sub.Types {
		o.byID[ty.ID] = ty
	}
	require.NoError(t, json.Unmarshal(gunzip(t, p.Extras), &o.extras))
	return o
}

func (o *oracle) metaTier(id int) int {
	if m, ok := o.extras.MetaGroup[id]; ok {
		return m
	}
	return 1
}

var searchCategories = map[string]int{"ship": 6, "module": 7, "charge": 8, "drone": 18, "implant": 20, "subsystem": 32}

func (o *oracle) searchable(ty dogma.SubsetType) bool {
	if ty.Unpublished {
		return false
	}
	for _, c := range searchCategories {
		if ty.Category == c {
			return true
		}
	}
	return false
}

// chargesFor is the rule of itemInfo: published charges whose group is one of the module's
// chargeGroup1..5 and whose chargeSize matches when both have it. Sorted by type id.
func (o *oracle) chargesFor(moduleID int) []int {
	m := o.byID[moduleID]
	groups := map[int]bool{}
	for _, a := range []int{604, 605, 606, 609, 610} {
		if g, ok := m.Attrs[a]; ok {
			groups[int(g)] = true
		}
	}
	out := []int{}
	if len(groups) == 0 {
		return out
	}
	size, hasSize := m.Attrs[128]
	for _, ty := range o.types {
		if ty.Unpublished || ty.Category != 8 || !groups[ty.Group] {
			continue
		}
		if cs, ok := ty.Attrs[128]; ok && hasSize && cs != size {
			continue
		}
		out = append(out, ty.ID)
	}
	sort.Ints(out)
	return out
}

// requiredSkills adapts a Store to fit.LegalitySDE with its attribute pairs.
type requiredSkills struct{ s *dogma.Store }

func (r requiredSkills) GetRequiredSkillsFromDogma(typeID int) [][2]int {
	d := r.s.GetDogma(typeID)
	var out [][2]int
	for _, p := range [][2]int{{182, 277}, {183, 278}, {184, 279}, {1285, 1286}, {1289, 1287}, {1290, 1288}} {
		if s, ok := d[p[0]]; ok && s != 0 {
			out = append(out, [2]int{int(s), int(d[p[1]])})
		}
	}
	return out
}

type alphaSrc map[int]int

func (a alphaSrc) AlphaCloneSkills() (map[int]int, error) { return a, nil }

func (o *oracle) legality(t *testing.T, s *dogma.Store) *fit.Legality {
	t.Helper()
	al, err := fit.LoadAlphaAllowlist(alphaSrc(o.extras.AlphaSkills))
	require.NoError(t, err)
	return fit.NewLegality(requiredSkills{s}, al)
}

// Hand corrections. The engine reads CPU and PG from resolved attributes; fit.ModuleLoad is the all-V
// constant model. On the golden fits the two differ only where a rig drawback or a hull/subsystem bonus changes a
// module's load, and the corrections below are the hand formula for exactly those cases, from SDE attributes of the
// Store (base x (1 + percent / 100)), so the expectation does not come from the code under test:
//
//   - A rig of group "Projectile Burst Aerator" (type 31668) has a drawback of attribute 1138 (+10 % PG on projectile
//     weapons); a pilot with Jury Rigging V takes half of it (-10 % per level, EVE University, "Rig": drawbacks), so
//     each such rig multiplies the PG of every 200mm AutoCannon I by 1 + 1138 / 100 x 0.5. Rig drawbacks do not stack
//     with a penalty (three rigs: 1.05^3).
//   - Tengu Offensive - Accelerated Ejection Bay (45601) has attribute 2669 = -25: -25 % CPU and PG on missile
//     launchers (effect 6900), so each Heavy Missile Launcher II draws 0.75 of its all-V constant load.
const (
	typeBurstAerator   = 31668
	typeEjectionBay    = 45601
	attrRigDrawback    = 1138
	attrLauncherCutPct = 2669
	juryRiggingV       = 0.5
)

// handFactors are the CPU and PG multipliers of a module type in a fit.
func handFactors(e *Engine, f fit.Fit, typeID int) (cpuF, pgF float64) {
	cpuF, pgF = 1, 1
	name := ""
	if n := e.Store.GetTypeName(typeID); n != nil {
		name = *n
	}
	for _, r := range f.Rig {
		if r.TypeID == typeBurstAerator && name == "200mm AutoCannon I" {
			for range max(r.Qty, 1) {
				pgF *= 1 + e.Store.GetDogma(typeBurstAerator)[attrRigDrawback]/100*juryRiggingV
			}
		}
	}
	for _, sub := range f.Subsystem {
		if sub.TypeID == typeEjectionBay && name == "Heavy Missile Launcher II" {
			cut := 1 + e.Store.GetDogma(typeEjectionBay)[attrLauncherCutPct]/100
			cpuF *= cut
			pgF *= cut
		}
	}
	return cpuF, pgF
}

// handModuleLoad is a module's CPU and PG on the golden fits: the constant model with the hand corrections; an offline
// module (state "offline") is 0 and 0.
func handModuleLoad(e *Engine, f fit.Fit, typeID int, state string) (cpu, pg float64) {
	if state == "offline" {
		return 0, 0 // an offline module uses no CPU and no powergrid (data 190a5aa)
	}
	cpu, pg = fit.ModuleLoad(e.Store.GetGroupID(typeID), e.Store.GetDogma(typeID))
	cf, pf := handFactors(e, f, typeID)
	return cpu * cf, pg * pf
}

// handResources hands ValidateWith the hull outputs of the constant model and the hand-corrected loads, in written order.
type handResources struct {
	cpuCap, pgCap float64
	f             fit.Fit
	e             *Engine
}

func (h handResources) Resources(context.Context, fit.Fit, fit.StatsOpts) (fit.Resources, error) {
	var r fit.Resources
	r.CPU.Cap, r.PG.Cap = h.cpuCap, h.pgCap
	for _, g := range []struct {
		slot string
		mods []fit.FitModule
	}{{"hi", h.f.High}, {"mid", h.f.Mid}, {"low", h.f.Low}, {"rig", h.f.Rig}, {"subsystem", h.f.Subsystem}} {
		for _, m := range g.mods {
			for range max(m.Qty, 1) {
				cpu, pg := handModuleLoad(h.e, h.f, m.TypeID, m.State)
				r.Modules = append(r.Modules, fit.ModuleResources{Slot: g.slot, TypeID: m.TypeID, CPU: cpu, PG: pg})
			}
		}
	}
	return r, nil
}

// wantReport is the expected side of resources and violations on a golden fit: the library's Validate (all-V, no Alpha) for the
// slots, caps and every non-load rule, with the CPU and PG loads and their violations re-run on the hand-corrected
// module loads (handFactors).
func wantReport(t *testing.T, e *Engine, o *oracle, f fit.Fit) fit.Report {
	t.Helper()
	lg := o.legality(t, e.Store)
	base := fit.Validate(context.Background(), e.Store, f, lg, false)
	return fit.ValidateWith(context.Background(), e.Store, handResources{cpuCap: base.CPUCap, pgCap: base.PGCap, f: f, e: e}, f, lg, false, fit.StatsOpts{})
}
