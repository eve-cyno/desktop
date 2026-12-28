package engine

import (
	"context"
	"encoding/json"
	"math"

	"eve-cyno.dev/go/data/fit"
	"eve-cyno.dev/go/data/fit/gofa"
)

// handleEvaluate serves the evaluate method: the data library's Stats over the converted fit (all-V), the shared resource and
// violation builder, and the flags.
func handleEvaluate(ctx context.Context, e *Engine, raw json.RawMessage) (any, error) {
	var req EvalReq
	if err := decodeParams(raw, &req); err != nil {
		return nil, err
	}
	if err := checkSkills(req.Skills); err != nil {
		return nil, err
	}
	pattern, weights := "", (*fit.DamagePattern)(nil)
	if req.Options != nil {
		var err error
		if pattern, weights, err = checkDamage("", req.Options.DamagePattern, req.Options.DamageWeights); err != nil {
			return nil, err
		}
	}
	p := e.skillOpts(req.Skills)
	c, err := e.ToFit("fit", req.Fit, true)
	if err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	g := e.GofaAmmo // options.defaultAmmo defaults to true
	if req.Options != nil && req.Options.DefaultAmmo != nil && !*req.Options.DefaultAmmo {
		g = e.Gofa
	}
	statsOpts := p.opts
	statsOpts.DamagePattern = pattern
	statsOpts.DamageWeights = weights
	st, err := g.Stats(ctx, launchedFit(req.Fit, c), statsOpts)
	if err != nil {
		return nil, &Error{Code: CodeInternal, Message: "stats: " + err.Error()}
	}
	rep := e.buildReport(ctx, req.Fit, c, p, req.Skills.resourceKind())
	stats := projectStats(st)
	fillBay(&stats.Drones, req.Fit, rep.Resources.DroneBay.Used)
	cl := &clamper{}
	clampStats(cl, &stats)
	if rep.Clamped { // the resource builder already zeroed its non-finite values
		cl.note("resources")
	}
	fl := e.flags(req.Fit, st)
	fl.Estimated = append(fl.Estimated, pilotEstimated(req.Skills)...)
	fl.Estimated = cl.addTo(fl.Estimated)
	return EvalResp{
		Engine: e.Meta, Skills: req.Skills.Kind, SkillsIgnored: p.ignored, Resources: rep.Resources, PerModule: rep.PerModule,
		Stats: stats, Violations: rep.Violations, Flags: fl,
	}, nil
}

// Finite-number contract (plugin API 1.14.0): every number the engine sends is finite except the documented nulls.
// The only null is capacitor.secondsToEmpty: it is undefined by nature when the capacitor is stable (the cap never
// empties). Every other float is finite; a non-finite one (the library divides by recharge, cycle time and resonance and guards
// each, so this is a last guard against a bad SDE row) becomes 0 and adds one flags.estimated entry for its block.
// encodeResult's null fallback must never fire for a stat.

// notComputable is the reason of the estimated flag a clamped value adds.
const notComputable = "not computable for this fit"

// clamper zeroes non-finite floats and records the blocks hit, once each, in first-hit order.
type clamper struct{ blocks []string }

func (c *clamper) note(block string) {
	for _, b := range c.blocks {
		if b == block {
			return
		}
	}
	c.blocks = append(c.blocks, block)
}

// fin zeroes *p when it is NaN or +-Inf and notes the block.
func (c *clamper) fin(block string, p *float64) {
	if math.IsNaN(*p) || math.IsInf(*p, 0) {
		*p = 0
		c.note(block)
	}
}

// addTo appends one estimated flag per noted block (the library never flags 'resources', and its reasons differ).
func (c *clamper) addTo(fl []EstimatedFlag) []EstimatedFlag {
	for _, b := range c.blocks {
		fl = append(fl, EstimatedFlag{Block: b, Reason: notComputable})
	}
	return fl
}

// use zeroes the non-finite parts of a used/capacity pair.
func (c *clamper) use(block string, u *FitUse) {
	c.fin(block, &u.Used)
	c.fin(block, &u.Capacity)
}

// clampStats applies the finite-number contract to every float of the stats; secondsToEmpty is the one nullable.
func clampStats(c *clamper, s *FitStats) {
	for i := range s.DPS.PerWeapon {
		c.fin("dps", &s.DPS.PerWeapon[i].Theoretical)
		c.fin("dps", &s.DPS.PerWeapon[i].Applied)
	}
	c.fin("dps", &s.DPS.Total)
	c.fin("dps", &s.DPS.Weapons)
	c.fin("dps", &s.DPS.Drones)
	c.fin("dps", &s.DPS.Applied)
	c.fin("dps", &s.Volley)
	c.fin("tank", &s.Tank.EHP)
	c.fin("tank", &s.Tank.ActiveRepPerSec)
	for _, l := range []*Layer{&s.Tank.Shield, &s.Tank.Armor, &s.Tank.Hull} {
		c.fin("tank", &l.HP)
		c.fin("tank", &l.Resists.EM)
		c.fin("tank", &l.Resists.Therm)
		c.fin("tank", &l.Resists.Kin)
		c.fin("tank", &l.Resists.Exp)
	}
	c.fin("capacitor", &s.Capacitor.Capacity)
	c.fin("capacitor", &s.Capacitor.RechargeSec)
	c.fin("capacitor", &s.Capacitor.StablePct)
	c.fin("capacitor", &s.Capacitor.DeltaGJps)
	c.fin("capacitor", &s.Capacitor.DeltaPct)
	if v := s.Capacitor.SecondsToEmpty; v != nil && (math.IsNaN(*v) || math.IsInf(*v, 0)) {
		s.Capacitor.SecondsToEmpty = nil // unreachable: projectStats only sets a finite value
	}
	c.fin("navigation", &s.Navigation.Speed)
	c.fin("navigation", &s.Navigation.AlignTime)
	c.fin("navigation", &s.Navigation.SignatureRadius)
	c.fin("targeting", &s.Targeting.LockRange)
	c.fin("targeting", &s.Targeting.ScanResolution)
	c.fin("targeting", &s.Targeting.SensorStrength)
	c.fin("drones", &s.Drones.DPS)
	c.fin("drones", &s.Drones.BandwidthUsed)
	c.fin("drones", &s.Drones.BandwidthAvail)
	c.fin("drones", &s.Drones.BayUsed)
	c.fin("drones", &s.Drones.BayAvail)
	for i := range s.Range {
		c.fin("range", &s.Range[i].Optimal)
		c.fin("range", &s.Range[i].Falloff)
	}
}

// clampReport applies the contract to the resource builder's figures: resources, perModule and violation amounts.
// It reports whether any value was changed.
func clampReport(r *report) bool {
	c := &clamper{}
	for _, u := range []*FitUse{
		&r.Resources.CPU, &r.Resources.PG, &r.Resources.Calibration, &r.Resources.Turrets, &r.Resources.Launchers,
		&r.Resources.DroneBandwidth, &r.Resources.DroneBay, &r.Resources.Slots.High, &r.Resources.Slots.Mid,
		&r.Resources.Slots.Low, &r.Resources.Slots.Rig, &r.Resources.Slots.Subsystem, &r.Resources.Slots.Service,
	} {
		c.use("resources", u)
	}
	for i := range r.PerModule {
		c.fin("resources", &r.PerModule[i].CPU)
		c.fin("resources", &r.PerModule[i].PG)
	}
	for i := range r.Violations {
		if u := r.Violations[i].Use; u != nil {
			c.use("resources", u)
		}
		for j := range r.Violations[i].Consumers {
			c.fin("resources", &r.Violations[i].Consumers[j].Amount)
		}
	}
	return len(c.blocks) > 0
}

// maxLaunchedDrones is the library's limit of drones in space (gofa maxActiveDrones, unexported there).
const maxLaunchedDrones = 5

// launchedFit is c.Fit with each drone stack cut to min(active, 5), in fit order, stacks with none dropped. The library's
// launchedDrones then applies the 5-drone cap and the bandwidth skip-and-continue itself, exactly as for a fit
// with those stacks. The library allocates one item per drone, so a stack of 2^31-1 must never reach it: the cut bounds the
// list at 64 stacks x 5 = 320 items. The bay figures are filled from the engine's own sums (fillBay).
func launchedFit(ef EngineFit, c Converted) fit.Fit {
	f := c.Fit
	f.Drones = nil
	for i, d := range ef.Drones {
		n := min(d.Active, maxLaunchedDrones)
		if n <= 0 {
			continue
		}
		fm := c.Fit.Drones[i]
		fm.Qty = n
		f.Drones = append(f.Drones, fm)
	}
	return f
}

// fillBay sets the bay counters the library derives from the (cut) drone list from the full quantities: sums only, as int64.
func fillBay(d *DroneBlock, ef EngineFit, bayUsed float64) {
	var inBay int64
	for _, dr := range ef.Drones {
		inBay += int64(dr.Quantity)
	}
	d.InBay = int(min(inBay, math.MaxInt32))
	d.BayUsed = bayUsed
}

func projectStats(s fit.FitStats) FitStats {
	res := func(r fit.ResistProfile) Resists { return Resists{EM: r.EM, Therm: r.Therm, Kin: r.Kin, Exp: r.Exp} }
	out := FitStats{
		DPS: DPSBlock{
			Total: s.DPS.Theoretical, Weapons: s.DPS.Theoretical - s.Drones.DPS, Drones: s.Drones.DPS, Applied: s.DPS.Applied,
			PerWeapon: make([]WeaponDPS, 0, len(s.DPS.PerWeapon)),
		},
		Volley: s.Volley,
		Tank: TankBlock{
			EHP:             s.Tank.TotalEHP,
			Shield:          Layer{HP: s.Tank.ShieldHP, Resists: res(s.Tank.ShieldResists)},
			Armor:           Layer{HP: s.Tank.ArmorHP, Resists: res(s.Tank.ArmorResists)},
			Hull:            Layer{HP: s.Tank.HullHP, Resists: res(s.Tank.HullResists)},
			ActiveRepPerSec: s.Tank.ActiveRepPerSec,
			Repair: Repair{
				Shield: s.Tank.Repair.Local.Shield, Armor: s.Tank.Repair.Local.Armor, Hull: s.Tank.Repair.Local.Hull,
				Sustained: RepairLayers{Shield: s.Tank.Repair.Sustained.Shield, Armor: s.Tank.Repair.Sustained.Armor, Hull: s.Tank.Repair.Sustained.Hull},
				Remote:    RemoteRepairOut{Shield: s.Tank.Repair.Remote.Shield, Armor: s.Tank.Repair.Remote.Armor, Hull: s.Tank.Repair.Remote.Hull, Capacitor: s.Tank.Repair.Remote.Capacitor},
			},
		},
		Capacitor:  CapBlock{Capacity: s.Capacitor.Capacity, RechargeSec: s.Capacitor.RechargeSec, Stable: s.Capacitor.Stable, StablePct: s.Capacitor.StablePct, DeltaGJps: s.Capacitor.DeltaGJps, DeltaPct: s.Capacitor.DeltaPct},
		Navigation: NavBlock{Speed: s.Navigation.MaxVelocity, AlignTime: s.Navigation.AlignTimeSec, SignatureRadius: s.Navigation.SignatureRadius},
		Targeting: TargetBlock{
			LockRange: s.Targeting.LockRangeM, ScanResolution: s.Targeting.ScanResolution,
			MaxLockedTargets: s.Targeting.MaxLockedTargets, SensorStrength: s.Targeting.SensorStrength,
		},
		Drones: DroneBlock{
			DPS: s.Drones.DPS, Volley: s.Drones.Volley, BandwidthUsed: s.Drones.BandwidthUsed, BandwidthAvail: s.Drones.BandwidthAvail,
			BayUsed: s.Drones.BayUsed, BayAvail: s.Drones.BayAvail, InBay: s.Drones.InBay, Active: s.Drones.Active,
			MaxActive: s.Drones.MaxActive, ActiveTypeIDs: append([]int{}, s.Drones.ActiveTypeIDs...),
		},
		Range: make([]RangeEntry, 0, len(s.Range)),
	}
	// The library gives 0 seconds for a stable capacitor; the wire form is null: the one nullable stat.
	if !s.Capacitor.Stable && !math.IsNaN(s.Capacitor.SecondsToEmpty) && !math.IsInf(s.Capacitor.SecondsToEmpty, 0) {
		v := s.Capacitor.SecondsToEmpty
		out.Capacitor.SecondsToEmpty = &v
	}
	for _, w := range s.DPS.PerWeapon {
		out.DPS.PerWeapon = append(out.DPS.PerWeapon, WeaponDPS{Weapon: w.Weapon, Theoretical: w.Theoretical, Applied: w.Applied})
	}
	for _, r := range s.Range {
		out.Range = append(out.Range, RangeEntry{Weapon: r.Weapon, Optimal: r.OptimalM, Falloff: r.FalloffM})
	}
	return out
}

// flags carries the library's per-block flags first, then the engine-side lines: pilot implants the engine cannot apply, and mutated rolls.
func (e *Engine) flags(ef EngineFit, s fit.FitStats) Flags {
	fl := Flags{Estimated: []EstimatedFlag{}, Unmodelled: []UnmodelledFlag{}}
	for _, f := range s.Flags.Estimated {
		fl.Estimated = append(fl.Estimated, EstimatedFlag{Block: string(f.Block), Reason: f.Reason})
	}
	for _, f := range s.Flags.NotModelled {
		affects := make([]string, 0, len(f.Affects))
		for _, b := range f.Affects {
			affects = append(affects, string(b))
		}
		fl.Unmodelled = append(fl.Unmodelled, UnmodelledFlag{What: f.What, Affects: affects})
	}
	// A fit's own implant lines never apply; the pilot's implants do, and one the engine cannot apply is
	// listed here, once.
	for _, id := range gofa.UnmodelledImplants(s) {
		fl.Unmodelled = append(fl.Unmodelled, UnmodelledFlag{What: "Implant " + itoa(id), Affects: []string{"dps", "tank", "capacitor", "navigation", "targeting"}})
	}
	for _, m := range ef.Modules {
		if m.Mutated {
			fl.Unmodelled = append(fl.Unmodelled, UnmodelledFlag{What: "Mutated module rolls", Affects: []string{"dps", "tank", "range"}})
			break
		}
	}
	return fl
}
