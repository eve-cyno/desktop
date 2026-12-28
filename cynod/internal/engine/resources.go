package engine

import (
	"context"

	"eve-cyno.dev/go/data/fit"
)

// SDE attributes the resource builder reads itself (the same ids the data library cites in fit/hardpoints.go):
//
//	1132 upgradeCapacity     hull calibration output          1153 upgradeCost     a rig's calibration cost
//	102  turretSlotsLeft     hull turret hardpoints           101  launcherSlotsLeft  hull launcher hardpoints
//	1368 / 1369              hardpoints a T3 subsystem adds   effects 42 / 40       the module uses a hardpoint
//	1271 droneBandwidth      hull drone bandwidth             1272 droneBandwidthUsed one drone's bandwidth
//	283  droneCapacity       hull drone bay (m3)              161  volume             one drone's volume (m3)
//	1367 subsystemSlot       hull subsystem slot count
const (
	attrCalibrationOut     = 1132
	attrCalibrationCost    = 1153
	attrTurretSlots        = 102
	attrLauncherSlots      = 101
	attrTurretModifier     = 1368
	attrLauncherMod        = 1369
	attrHullDroneBW        = 1271
	attrDroneBandwidthUsed = 1272
	attrHullDroneBay       = 283
	attrVolume             = 161
	attrSubsystemSlots     = 1367
)

// violationCode maps a violation code of the data library to its wire code. The mapping is closed: ok is false for a code
// it does not know, and a Go test fails when the library gains one.
func violationCode(c fit.Code) (wire string, ok bool) {
	switch c {
	case fit.CodeCPUOver:
		return "cpu", true
	case fit.CodePGOver:
		return "pg", true
	case fit.CodeCalibrationOver:
		return "calibration", true
	case fit.CodeTurretHardpointOver:
		return "turrets", true
	case fit.CodeLauncherHardpointOver:
		return "launchers", true
	case fit.CodeSlotOverflow:
		return "slots", true
	case fit.CodeSubsystemMissing:
		return "subsystemMissing", true
	case fit.CodeSubsystemDuplicate:
		return "subsystemDuplicate", true
	case fit.CodeGroupLimit:
		return "groupLimit", true
	case fit.CodeAlphaIllegalModule, fit.CodeAlphaIllegalHull:
		return "alpha", true
	case fit.CodeUnknownModule:
		return "unknownItem", true
	case fit.CodeNotFittable:
		return "notFittable", true
	case fit.CodeChargeIllegal:
		return "charge", true
	case fit.CodeHullRestriction:
		return "hullRestriction", true
	case fit.CodeRigSize:
		return "rigSize", true
	case fit.CodeSkill:
		return "skill", true
	}
	return "", false
}

// report is what evaluate and validate share: resources, per-module load and violations.
type report struct {
	Resources  Resources
	PerModule  []PerModule
	Violations []Violation
	Clamped    bool // a non-finite figure was zeroed (clampReport)
}

// fixedResources hands fit.ValidateWith the resources already read.
type fixedResources fit.Resources

func (r fixedResources) Resources(context.Context, fit.Fit, fit.StatsOpts) (fit.Resources, error) {
	return fit.Resources(r), nil
}

// buildReport runs fit.ValidateWith on the converted fit under the pilot's skills and implants, and builds the wire
// resources and violations from it plus the SDE attributes above. CPU, PG, calibration and the hardpoints are the
// dogma engine's resolved values (skills, hull role bonuses and rig drawbacks count), for all V too; when the engine
// cannot read the fit, the all-V constant model stays. ef is the request fit, c its lenient conversion, kind the
// skills kind. The skill violations (hull, modules, charges and drones against the pilot's levels) come after
// ValidateWith's own.
func (e *Engine) buildReport(ctx context.Context, ef EngineFit, c Converted, p pilot, kind string) report {
	var provider fit.ResourceProvider
	res, rerr := e.Gofa.Resources(ctx, launchedFit(ef, c), p.opts)
	if rerr == nil {
		provider = fixedResources(res)
	}
	rep := fit.ValidateWith(ctx, e.Store, provider, c.Fit, e.Legality, false, p.opts)
	hull := e.Store.GetDogma(ef.HullTypeID)

	var r Resources
	r.CPU = FitUse{rep.CPUUsed, rep.CPUCap}
	r.PG = FitUse{rep.PGUsed, rep.PGCap}
	slot := func(c fit.SlotCount) FitUse { return FitUse{float64(c.Used), float64(c.Cap)} }
	r.Slots = SlotUses{
		High: slot(rep.Slots.Hi), Mid: slot(rep.Slots.Mid), Low: slot(rep.Slots.Low),
		Rig: slot(rep.Slots.Rig), Subsystem: slot(rep.Slots.Subsystem),
	} // Service stays {0, 0}: service modules have no representation in fit.Fit.

	// Calibration: the rigs' cost against the hull's output.
	r.Calibration.Capacity = hull[attrCalibrationOut]
	for _, m := range c.Fit.Rig {
		r.Calibration.Used += e.Store.GetDogma(m.TypeID)[attrCalibrationCost]
	}
	// Hardpoints: the hull's plus the first fitted subsystem of each group (the data library's rule), against modules with
	// effect 42 / 40.
	r.Turrets.Capacity, r.Launchers.Capacity = hull[attrTurretSlots], hull[attrLauncherSlots]
	if hull[attrSubsystemSlots] > 0 {
		seen := map[int]bool{}
		for _, m := range c.Fit.Subsystem {
			if g := e.Store.GetGroupID(m.TypeID); g != nil {
				if seen[*g] {
					continue
				}
				seen[*g] = true
			}
			d := e.Store.GetDogma(m.TypeID)
			r.Turrets.Capacity += d[attrTurretModifier]
			r.Launchers.Capacity += d[attrLauncherMod]
		}
	}
	for _, grp := range [][]fit.FitModule{c.Fit.High, c.Fit.Mid, c.Fit.Low, c.Fit.Rig, c.Fit.Subsystem} {
		for _, m := range grp {
			switch e.Hardpoint(m.TypeID) {
			case "turret":
				r.Turrets.Used++
			case "launcher":
				r.Launchers.Used++
			}
		}
	}
	if rerr == nil { // the resolved values replace the constant model
		r.Calibration = FitUse{res.Calibration.Used, res.Calibration.Cap}
		r.Turrets = FitUse{res.Turrets.Used, res.Turrets.Cap}
		r.Launchers = FitUse{res.Launchers.Used, res.Launchers.Cap}
	}
	// Drones: bay volume of every drone, base SDE values. Bandwidth is the engine's launched set (the drones that fit
	// the bandwidth and the pilot's active-drone limit, like the game's fitting window), so drones that only sit in
	// the bay never show "over by". When the engine could not read the fit, the fallback sums Active x bandwidth over
	// every stack (every importer sets Active = Quantity, so that is the whole bay). Sums only (float64 of quantity
	// times attribute): nothing here loops per drone.
	r.DroneBandwidth.Capacity, r.DroneBay.Capacity = hull[attrHullDroneBW], hull[attrHullDroneBay]
	for _, d := range ef.Drones {
		dd := e.Store.GetDogma(d.TypeID)
		if rerr != nil {
			r.DroneBandwidth.Used += float64(d.Active) * dd[attrDroneBandwidthUsed]
		}
		r.DroneBay.Used += float64(d.Quantity) * dd[attrVolume]
	}
	if rerr == nil {
		r.DroneBandwidth = FitUse{res.DroneBandwidth.Used, res.DroneBandwidth.Cap}
	}

	// perModule: the resolved load per module, in library fit order, as Validate counts it (the constant model's when the
	// engine could not read the fit).
	per := make([]PerModule, 0, len(c.Placed))
	for i, pos := range c.Placed {
		m := ef.Modules[pos]
		var cpu, pg float64
		if rerr == nil && len(res.Modules) == len(c.Placed) && res.Modules[i].TypeID == m.TypeID {
			cpu, pg = res.Modules[i].CPU, res.Modules[i].PG
		} else {
			cpu, pg = fit.ModuleLoad(e.Store.GetGroupID(m.TypeID), e.Store.GetDogma(m.TypeID))
		}
		per = append(per, PerModule{TypeID: m.TypeID, Group: m.Group, Index: m.Index, CPU: cpu, PG: pg})
	}

	// The skill rule: the pilot's levels against the hull and every module, charge and drone. Hard.
	all := append([]fit.Violation(nil), rep.Violations...)
	all = append(all, fit.SkillViolations(ctx, e.Store, c.Fit, p.opts)...)

	viol := []Violation{}
	for _, v := range all {
		wire, ok := violationCode(v.Code)
		if !ok {
			continue // unreachable: the mapping test fails when the data library gains a code
		}
		w := Violation{Code: wire, Severity: "soft"}
		// Resource overages are hard under levels and under any implants (ValidateWith already hardens the latter): no
		// implant is left to close the 5 % gap. The soft band stays for allV and allZero without implants.
		if v.Severity == fit.Hard || (kind == "levels" && (v.Code == fit.CodeCPUOver || v.Code == fit.CodePGOver)) {
			w.Severity = "hard"
		}
		switch v.Code {
		case fit.CodeCPUOver, fit.CodePGOver, fit.CodeCalibrationOver:
			w.Use = &FitUse{v.Load, v.Capacity}
		case fit.CodeSlotOverflow, fit.CodeTurretHardpointOver, fit.CodeLauncherHardpointOver, fit.CodeGroupLimit:
			w.Use = &FitUse{float64(v.Count), float64(v.Limit)}
		}
		for _, cs := range v.Consumers {
			if id, ok := c.IDByName[cs.Name]; ok {
				w.Consumers = append(w.Consumers, ConsumerAmount{TypeID: id, Amount: cs.Load})
			}
		}
		w.Subject = e.firstListed(ef, v.Names)
		if v.Code == fit.CodeSkill && v.Skill != nil {
			w.Skill = &SkillNeed{TypeID: v.Skill.TypeID, Needs: v.Skill.Needs, Has: v.Skill.Has}
			w.Subject = e.skillSubject(ef, v.ItemTypeID)
		}
		viol = append(viol, w)
	}

	// Engine-side violations: modules left out of the library fit, and a drone volume over the bay.
	for _, s := range c.Skipped {
		var code string
		switch s.Reason {
		case SkipUnknown:
			code = "unknownItem"
		case SkipNotFittable:
			code = "notFittable"
		case SkipService:
			code = "notFittable" // no ship has service slots
		default:
			continue
		}
		m := ef.Modules[s.Pos]
		viol = append(viol, Violation{Code: code, Severity: "hard", Subject: &Subject{TypeID: m.TypeID, Group: m.Group, Index: m.Index}})
	}
	if r.DroneBay.Used > r.DroneBay.Capacity {
		use := r.DroneBay
		viol = append(viol, Violation{Code: "droneBay", Severity: "hard", Use: &use})
	}
	rp := report{Resources: r, PerModule: per, Violations: viol}
	rp.Clamped = clampReport(&rp)
	return rp
}

// firstListed is the subject of a violation: the first module of the request (in request order) whose canonical
// name the violation lists.
func (e *Engine) firstListed(ef EngineFit, names []string) *Subject {
	if len(names) == 0 {
		return nil
	}
	listed := map[string]bool{}
	for _, n := range names {
		listed[n] = true
	}
	for _, m := range ef.Modules {
		if n := e.Store.GetTypeName(m.TypeID); n != nil && listed[*n] {
			return &Subject{TypeID: m.TypeID, Group: m.Group, Index: m.Index}
		}
	}
	return nil
}

// skillSubject is where a skill violation points: the hull, the first module of the request whose type or charge is
// the item, or the item itself (a drone).
func (e *Engine) skillSubject(ef EngineFit, item int) *Subject {
	if item == ef.HullTypeID {
		return &Subject{TypeID: item}
	}
	for _, m := range ef.Modules {
		if m.TypeID == item || m.ChargeTypeID == item {
			return &Subject{TypeID: m.TypeID, Group: m.Group, Index: m.Index}
		}
	}
	return &Subject{TypeID: item}
}
