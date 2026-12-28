package engine

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"strings"

	"eve-cyno.dev/go/data/fit"
	"eve-cyno.dev/go/data/fit/gofa"
	"eve-cyno.dev/go/data/fit/solve"
)

// The solve method (FitSolveResult): the data repository's fit/solve search over the
// engine's subset, evaluated on the pool's interactive queue with the 1,500-evaluation cap (solve.CapInteractive). A
// no_candidate result carries the report (binding, closest, train) of solve.BuildReport.

// maxSolvePrices bounds options.prices (the open fit's items only: hull, at most 64 modules with their charges, 64 drone
// stacks).
const maxSolvePrices = 512

// solveInput is a checked solve request without the target: what one solve, or every pair of a job, shares.
type solveInput struct {
	kind    solve.Kind
	ef      EngineFit // the request's wire fit
	conv    Converted // its conversion; every module is placed (checkSolveFit)
	pilot   pilot
	policy  solve.Policy // the policy the solver uses (from "fallback": the engine's fallback for the kind)
	pattern string
	weights *fit.DamagePattern // custom damage weights (checkDamage); never together with pattern
	prices  map[int]float64
	g       *gofa.Engine // the pruned evaluation engine: default ammo on unless options.defaultAmmo is false
}

func handleSolve(ctx context.Context, e *Engine, raw json.RawMessage) (any, error) {
	var req SolveReq
	if err := decodeParams(raw, &req); err != nil {
		return nil, err
	}
	kind, err := checkKind("kind", req.Kind, true)
	if err != nil {
		return nil, err
	}
	target := 0
	switch {
	case kind == solve.KindConvert && req.Target == nil:
		return nil, badParams("target", "required for kind convert")
	case kind != solve.KindConvert && req.Target != nil:
		return nil, badParams("target", "only with kind convert")
	case req.Target != nil:
		if target, err = e.checkHull("target.hullTypeId", req.Target.HullTypeID); err != nil {
			return nil, err
		}
	}
	in, err := e.solveInput("", kind, req.Skills, req.Policy, req.Options)
	if err != nil {
		return nil, err
	}
	if in.ef, in.conv, err = e.checkSolveFit("fit", req.Fit); err != nil {
		return nil, err
	}
	core, closest, err := e.runSolve(ctx, queueInteractive, in, target, solve.CapInteractive)
	if err != nil {
		return nil, err
	}
	return SolveResp{SolveCore: core, Closest: closest, Engine: e.Meta}, nil
}

// checkKind maps a wire kind. With allKinds false only "convert" is accepted (a job).
func checkKind(path, k string, allKinds bool) (solve.Kind, error) {
	switch k {
	case "refit", "downgrade":
		if allKinds {
			return solve.Kind(k), nil
		}
	case "convert":
		return solve.KindConvert, nil
	}
	if !allKinds {
		return "", badParams(path, "not convert")
	}
	return "", badParams(path, "not one of refit, downgrade, convert")
}

// checkHull checks a hull type id: a ship (category 6) of this SDE.
func (e *Engine) checkHull(path string, id int) (int, error) {
	if id < 1 || id > maxTypeID {
		return 0, badParams(path, "not an integer from 1 to 2147483647")
	}
	if cat := e.Store.GetCategoryID(id); cat == nil || *cat != categoryShip {
		return 0, badParams(path, "not a ship in this SDE")
	}
	return id, nil
}

// solveInput checks the parts of a solve the request and a job spec share: skills, policy and options. prefix is the
// path of their parent ("" for solve, "spec." for a job). The caller sets the fit (checkSolveFit).
func (e *Engine) solveInput(prefix string, kind solve.Kind, s SkillInput, pol SolvePolicy, o *SolveOptions) (*solveInput, error) {
	if err := checkSkills(s); err != nil {
		if be, ok := err.(*Error); ok && prefix != "" {
			be.Message = prefix + be.Message
		}
		return nil, err
	}
	policy, err := checkPolicy(prefix+"policy", kind, pol)
	if err != nil {
		return nil, err
	}
	in := &solveInput{kind: kind, pilot: e.skillOpts(s), policy: policy, g: e.gofaAmmoPruned}
	if o != nil {
		if o.DefaultAmmo != nil && !*o.DefaultAmmo {
			in.g = e.gofaPruned
		}
		if in.pattern, in.weights, err = checkDamage(prefix, o.DamagePattern, o.DamageWeights); err != nil {
			return nil, err
		}
		if in.prices, err = checkPrices(prefix+"options.prices", o.Prices); err != nil {
			return nil, err
		}
	}
	return in, nil
}

// checkSolveFit converts a fit for the solver. Every module must reach the solver's fit: one the SDE lacks, one whose
// slot differs from its group, or a service module is bad_params (evaluate reports them as violations and leaves them
// out; the solver would answer for a fit without them). It returns the fit with its conversion.
func (e *Engine) checkSolveFit(path string, ef EngineFit) (EngineFit, Converted, error) {
	c, err := e.ToFit(path, ef, true)
	if err != nil {
		return EngineFit{}, Converted{}, err
	}
	for _, s := range c.Skipped {
		p := path + ".modules[" + itoa(s.Pos) + "]"
		switch s.Reason {
		case SkipUnknown:
			return EngineFit{}, Converted{}, badParams(p+".typeId", "not in this SDE")
		case SkipService:
			return EngineFit{}, Converted{}, badParams(p+".group", "service modules cannot be solved")
		default:
			return EngineFit{}, Converted{}, badParams(p+".group", "not the slot of this type")
		}
	}
	if err := checkFitSize(path, c.Fit); err != nil {
		return EngineFit{}, Converted{}, err
	}
	return ef, c, nil
}

// The data engine's expansion caps (gofa: maxSlotUnits, maxDroneUnits, the subsystem and rig counts and
// maxExpandedItems; unexported there). TestCheckFitSize_MatchesDataEngine keeps them equal to what the engine refuses.
const (
	fitMaxSlotUnits = 16
	fitMaxDrones    = 500
	fitMaxSubsys    = 8
	fitMaxRigs      = 6
	fitMaxItems     = 700
)

// checkFitSize answers too_large for a fit the data engine would refuse to expand (fit.ErrFitTooLarge), without
// expanding it: a job must not start on a fit that fails at run time. Offline modules count too (the data engine skips
// them for some stats only), so the check is never looser than the engine.
func checkFitSize(path string, f fit.Fit) error {
	budget := fitMaxItems
	for _, g := range []struct {
		name  string
		mods  []fit.FitModule
		limit int
	}{
		{"high", f.High, fitMaxSlotUnits}, {"mid", f.Mid, fitMaxSlotUnits}, {"low", f.Low, fitMaxSlotUnits},
		{"subsystem", f.Subsystem, fitMaxSubsys}, {"rig", f.Rig, fitMaxRigs}, {"drone", f.Drones, fitMaxDrones},
	} {
		units := 0
		for _, m := range g.mods {
			n := max(m.Qty, 1)
			if n > g.limit-units {
				return &Error{Code: CodeTooLarge, Message: path + ": more than " + itoa(g.limit) + " " + g.name + " units"}
			}
			units += n
			per := 1
			if (g.name == "high" || g.name == "mid" || g.name == "low") && m.ChargeID != 0 {
				per = 2
			}
			if n > budget/per {
				return &Error{Code: CodeTooLarge, Message: path + ": more than " + itoa(fitMaxItems) + " items"}
			}
			budget -= n * per
		}
	}
	return nil
}

// checkPolicy checks a FitSolvePolicy and returns the policy the solver uses: the request's, or for from "fallback" the
// engine's fallback for the kind (Fix: DPS and EHP at 98 % of the flown baseline; Downgrade and Convert: validity only; both allow T2 to
// T1 and forbid rig changes).
func checkPolicy(path string, kind solve.Kind, p SolvePolicy) (solve.Policy, error) {
	if p.From != solve.FromRequest && p.From != solve.FromFallback {
		return solve.Policy{}, badParams(path+".from", "not one of request, fallback")
	}
	if p.Baseline != solve.BaselineFlown && p.Baseline != solve.BaselineDesigned {
		return solve.Policy{}, badParams(path+".baseline", "not one of flown, designed")
	}
	gates := make([]solve.Gate, 0, len(p.Gates))
	seen := map[string]bool{}
	for i, g := range p.Gates {
		gp := path + ".gates[" + itoa(i) + "]"
		if g.Stat != solve.StatDPS && g.Stat != solve.StatEHP {
			return solve.Policy{}, badParams(gp+".stat", "not one of dps, ehp")
		}
		if seen[g.Stat] {
			return solve.Policy{}, badParams(gp+".stat", "listed twice")
		}
		seen[g.Stat] = true
		if math.IsNaN(g.AtLeast) || g.AtLeast < 0 || g.AtLeast > 100 {
			return solve.Policy{}, badParams(gp+".atLeast", "not a percentage from 0 to 100")
		}
		gates = append(gates, solve.Gate{Stat: g.Stat, AtLeast: g.AtLeast})
	}
	if p.From == solve.FromFallback {
		return solve.Fallback(kind), nil
	}
	return solve.Policy{Gates: gates, Baseline: p.Baseline, AllowT2toT1: p.AllowT2toT1, AllowRigChanges: p.AllowRigChanges, From: p.From}, nil
}

// checkPrices checks options.prices: at most 512 [typeId, isk] pairs, a type id once, a finite price of 0 or more.
func checkPrices(path string, in []PricePair) (map[int]float64, error) {
	if len(in) > maxSolvePrices {
		return nil, badParams(path, "at most %d entries", maxSolvePrices)
	}
	if len(in) == 0 {
		return nil, nil
	}
	out := make(map[int]float64, len(in))
	for i, p := range in {
		if len(p) != 2 {
			return nil, badParams(path+"["+itoa(i)+"]", "not a type id and a price")
		}
		id, isk := p[0], p[1]
		if id < 1 || id > maxTypeID || id != math.Trunc(id) {
			return nil, badParams(path+"["+itoa(i)+"]", "not a type id and a price")
		}
		if math.IsNaN(isk) || math.IsInf(isk, 0) || isk < 0 {
			return nil, badParams(path+"["+itoa(i)+"]", "not a type id and a price")
		}
		if _, dup := out[int(id)]; dup {
			return nil, badParams(path+"["+itoa(i)+"]", "type id listed twice")
		}
		out[int(id)] = isk
	}
	return out, nil
}

// runSolve runs one solve of in onto target (0: the fit's own hull) on queue q with the evaluation cap maxEvals, builds
// the no_candidate report, and maps both to the wire.
func (e *Engine) runSolve(ctx context.Context, q queueKind, in *solveInput, target, maxEvals int) (SolveCore, []SolveOption, error) {
	p := e.pool()
	if p == nil {
		return SolveCore{}, nil, &Error{Code: CodeInternal, Message: "solve: the engine is stopping"}
	}
	cat := e.catalog()
	ev := e.evaluator(p, q, in.g)
	r := solve.Request{
		Kind: in.kind, Fit: in.conv.Fit, Skills: in.pilot.opts.Skills, AbsentHullSkillAtI: in.pilot.opts.AbsentHullSkillAtI, Implants: in.pilot.opts.Implants, Policy: in.policy,
		TargetHull: target, DamagePattern: in.pattern, DamageWeights: in.weights, Prices: in.prices, MaxEvaluations: maxEvals,
	}
	res, err := solve.Solve(ctx, cat, ev, r)
	if err != nil {
		return SolveCore{}, nil, solveError(ctx, err)
	}
	var rep *solve.Report
	if res.Status == solve.StatusNoCandidate {
		if rep, err = solve.BuildReport(ctx, cat, ev, r, res); err != nil {
			return SolveCore{}, nil, solveError(ctx, err)
		}
	}
	core, closest := e.wireSolve(in, target, res, rep)
	if nc := res.NoCandidate; len(in.ef.Modules) == 0 || (nc != nil && (nc.Hull != nil || nc.NeedsSubsystems)) {
		core.skippedSearch = true
	}
	return core, closest, nil
}

// solveError maps a solver error: the context's own error, too_large for a fit the data engine refuses to expand, else
// internal.
func solveError(ctx context.Context, err error) error {
	if cerr := ctx.Err(); cerr != nil {
		return cerr
	}
	if errors.Is(err, fit.ErrFitTooLarge) {
		return &Error{Code: CodeTooLarge, Message: "fit: " + err.Error()}
	}
	return &Error{Code: CodeInternal, Message: err.Error()}
}

// lineSpots maps each solver line of a slot group (solve.LineRef: group and index in the converted fit's group) to its
// module's position in the request's fit.
func lineSpots(ef EngineFit, c Converted) map[solve.LineRef]int {
	out := make(map[solve.LineRef]int, len(c.Placed))
	n := map[string]int{}
	for _, pos := range c.Placed {
		g := ef.Modules[pos].Group
		out[solve.LineRef{Slot: g, Index: n[g]}] = pos
		n[g]++
	}
	return out
}

func idPtr(id int) *int {
	if id == 0 {
		return nil
	}
	return &id
}

// wireChanges maps the solver's changes to FitSolveChange: a module line's index is the request module's own (null when
// it had none), a drone line's its stack position.
func wireChanges(ef EngineFit, spots map[solve.LineRef]int, in []solve.LineChange) []SolveChange {
	out := make([]SolveChange, 0, len(in))
	for _, ch := range in {
		w := SolveChange{Group: ch.Group, From: idPtr(ch.From), To: idPtr(ch.To), Downgrade: ch.Downgrade}
		if ch.Group == solve.SlotDrone {
			idx := ch.Index // the stack's position, never null
			w.Index = &idx
			if ch.To != 0 {
				w.Quantity = ch.Quantity
			}
		} else if pos, ok := spots[solve.LineRef{Slot: ch.Group, Index: ch.Index}]; ok && ef.Modules[pos].Index != nil {
			idx := *ef.Modules[pos].Index
			w.Index = &idx
		}
		if ch.ChargeFrom != ch.ChargeTo {
			w.ChargeFrom, w.ChargeTo = OptTypeID{Set: true, ID: ch.ChargeFrom}, OptTypeID{Set: true, ID: ch.ChargeTo}
		}
		out = append(out, w)
	}
	return out
}

// solvedFit is the request's wire fit with the solver's changes applied. A changed module takes the new type (it is no
// longer mutated) and charge; an emptied line leaves. A drone stack takes the new type and quantity, its active count
// capped by the quantity. On another hull (convert) the modules come in line order and each group is renumbered from 0:
// the source's slot positions mean nothing there.
func solvedFit(ef EngineFit, c Converted, spots map[solve.LineRef]int, hull int, changes []solve.LineChange) EngineFit {
	mods := map[int]solve.LineChange{}
	drones := map[int]solve.LineChange{}
	for _, ch := range changes {
		if ch.Group == solve.SlotDrone {
			drones[ch.Index] = ch
		} else if pos, ok := spots[solve.LineRef{Slot: ch.Group, Index: ch.Index}]; ok {
			mods[pos] = ch
		}
	}
	out := EngineFit{HullTypeID: hull, Modules: []Module{}, Drones: []Drone{},
		Cargo: append([]Stack{}, ef.Cargo...), Implants: append([]int{}, ef.Implants...)}
	renumber := hull != ef.HullTypeID
	order := c.Placed
	if !renumber {
		order = make([]int, len(ef.Modules))
		for i := range order {
			order[i] = i
		}
	}
	next := map[string]int{}
	for _, pos := range order {
		m := ef.Modules[pos]
		if m.Index != nil {
			idx := *m.Index
			m.Index = &idx
		}
		if ch, ok := mods[pos]; ok {
			if ch.To == 0 {
				continue
			}
			if ch.To != m.TypeID {
				m.TypeID, m.Mutated = ch.To, false
			}
			m.ChargeTypeID = ch.ChargeTo
		}
		if renumber {
			idx := next[m.Group]
			next[m.Group]++
			m.Index = &idx
		}
		out.Modules = append(out.Modules, m)
	}
	for i, d := range ef.Drones {
		if ch, ok := drones[i]; ok {
			if ch.To == 0 {
				continue
			}
			d.TypeID = ch.To
			if ch.Quantity > 0 {
				d.Quantity = ch.Quantity
			}
			d.Active = min(d.Active, d.Quantity)
		}
		out.Drones = append(out.Drones, d)
	}
	return out
}

func wireNumbers(n solve.Numbers) SolveNumbers {
	return SolveNumbers{DPS: n.DPS, EHP: n.EHP, CapStable: n.CapStable, Valid: n.Valid}
}

func wirePolicy(p solve.Policy) SolvePolicy {
	gates := make([]SolveGate, 0, len(p.Gates))
	for _, g := range p.Gates {
		gates = append(gates, SolveGate{Stat: g.Stat, AtLeast: g.AtLeast})
	}
	return SolvePolicy{Gates: gates, Baseline: p.Baseline, AllowT2toT1: p.AllowT2toT1, AllowRigChanges: p.AllowRigChanges, From: p.From}
}

// mutatedRolls is the unmodelled entry of a kept mutated module (evaluate's flags carry the same words).
const mutatedRolls = "Mutated module rolls"

// wireSolve maps a solve result (and its report) to the wire. A chosen fit that keeps a mutated module is uncertain: the
// rolls are not modelled and they move DPS and tank (the engine's own flag; the solver sees only the data engine's).
func (e *Engine) wireSolve(in *solveInput, target int, res *solve.Result, rep *solve.Report) (SolveCore, []SolveOption) {
	hull := in.ef.HullTypeID
	if target != 0 {
		hull = target
	}
	spots := lineSpots(in.ef, in.conv)
	core := SolveCore{
		Status:   string(res.Status),
		Changes:  wireChanges(in.ef, spots, res.Changes),
		Warnings: wireWarnings(in.ef, spots, res.Warnings),
		Baseline: SolveBaselines{Designed: wireNumbers(res.Baseline.Designed), Flown: wireNumbers(res.Baseline.Flown),
			Used: res.Baseline.Used},
		Capped: res.Capped, Evaluations: res.Evaluations, SkillsIgnored: in.pilot.ignored, Policy: wirePolicy(res.Policy),
	}
	if res.Fit != nil {
		f := solvedFit(in.ef, in.conv, spots, hull, res.Changes)
		core.Fit = &f
	}
	if res.Result != nil {
		n := wireNumbers(*res.Result)
		core.Result = &n
	}
	for _, u := range res.Uncertain {
		if id, ok := strings.CutPrefix(u, gofa.UnmodelledImplantPrefix); ok {
			u = "Implant " + id // evaluate's unmodelled entry for an implant the engine cannot apply
		}
		core.Uncertain = append(core.Uncertain, SolveUncertain{What: u})
	}
	if core.Fit != nil {
		for _, m := range core.Fit.Modules {
			if m.Mutated {
				core.Uncertain = append(core.Uncertain, SolveUncertain{What: mutatedRolls})
				core.Status = string(solve.StatusUncertain)
				break
			}
		}
	}
	var closest []SolveOption
	if rep != nil {
		core.Binding = wireBinding(rep.Binding)
		lifts := "binding"
		if rep.Binding.Code == solve.BindGate {
			lifts = "gate"
		}
		for _, t := range rep.Train {
			core.Train = append(core.Train, SolveTrain{SkillTypeID: t.SkillID, Level: t.To, Lifts: lifts})
		}
		for _, o := range rep.Closest {
			closest = append(closest, SolveOption{Fit: solvedFit(in.ef, in.conv, spots, hull, o.Changes),
				Changes: wireChanges(in.ef, spots, o.Changes), Result: wireNumbers(o.Result)})
		}
	}
	return core, closest
}

// wireWarnings maps the solver's warnings to FitSolveWarning, in the solver's order. An Officer warning names the request's
// own module like a change does (index null when it had none, a drone line's stack position); a capacitor warning carries
// its train lines as skill and level only. The result is never nil.
func wireWarnings(ef EngineFit, spots map[solve.LineRef]int, in []solve.Warning) []SolveWarning {
	out := make([]SolveWarning, 0, len(in))
	for _, w := range in {
		ww := SolveWarning{Code: w.Code, Message: w.Message}
		switch w.Code {
		case solve.WarnOfficer:
			ww.Group, ww.TypeID = w.Group, w.TypeID
			if w.Group == solve.SlotDrone {
				idx := w.Index
				ww.Index = &idx
			} else if pos, ok := spots[solve.LineRef{Slot: w.Group, Index: w.Index}]; ok && ef.Modules[pos].Index != nil {
				idx := *ef.Modules[pos].Index
				ww.Index = &idx
			}
		case solve.WarnCapacitor:
			ww.Train = make([]SolveWarningTrain, 0, len(w.Train))
			for _, t := range w.Train {
				ww.Train = append(ww.Train, SolveWarningTrain{SkillTypeID: t.SkillID, Level: t.To})
			}
		}
		out = append(out, ww)
	}
	return out
}

// wireBinding maps the report's binding to FitSolveResult.binding; nil when the search evaluated nothing it can name
// (solve.BindNone). TestSolve_BindingCodesMapped holds the mapping closed over the report's codes.
func wireBinding(b solve.Binding) *SolveBinding {
	use := &FitUse{Used: b.Use, Capacity: b.Capacity}
	switch b.Code {
	case solve.BindPG, solve.BindCPU, solve.BindCalibration:
		return &SolveBinding{Code: b.Code, Use: use, Unit: b.Unit}
	case solve.BindDroneBay:
		return &SolveBinding{Code: "droneBay", Use: use, Unit: b.Unit}
	case solve.BindDroneBW:
		return &SolveBinding{Code: "droneBandwidth", Use: use, Unit: b.Unit}
	case solve.BindSlot:
		return &SolveBinding{Code: "slots", Use: use}
	case solve.BindHardpoint:
		code, _ := violationCode(fit.Code(b.Violation)) // turrets or launchers
		return &SolveBinding{Code: code, Use: use}
	case solve.BindSkill:
		w := &SolveBinding{Code: "skill"}
		if b.Skill != nil {
			w.Skill = &SkillNeed{TypeID: b.Skill.TypeID, Needs: b.Skill.Needs, Has: b.Skill.Has}
		}
		return w
	case solve.BindGate:
		reached, atLeast := b.Reached, b.AtLeast
		return &SolveBinding{Code: "gate", Stat: b.Stat, Reached: &reached, AtLeast: &atLeast}
	case solve.BindCap:
		return &SolveBinding{Code: "capacitor"}
	case solve.BindSubsystems:
		return &SolveBinding{Code: "subsystems"}
	case solve.BindOther:
		if code, ok := violationCode(fit.Code(b.Violation)); ok {
			w := &SolveBinding{Code: code}
			if b.Violation == string(fit.CodeGroupLimit) {
				w.Use = use
			}
			return w
		}
	}
	return nil
}

// checkDamage checks the damage options of evaluate, solve and a job spec: a preset id or custom weights, never both.
// prefix is the path of the options' parent ("" for evaluate and solve, "spec." for a job). It returns the id ("" is
// uniform) and the weights (nil when none), which the data module normalises.
func checkDamage(prefix, id string, w *DamageWeights) (string, *fit.DamagePattern, error) {
	if w == nil {
		if id != "" {
			if _, ok := fit.LookupDamagePattern(id); !ok {
				return "", nil, badParams(prefix+"options.damagePattern", "not one of %s", strings.Join(fit.DamagePatternIDs(), ", "))
			}
		}
		return id, nil, nil
	}
	path := prefix + "options.damageWeights"
	if id != "" {
		return "", nil, badParams(path, "not together with options.damagePattern")
	}
	var v [4]float64
	sum := 0.0
	for i, f := range []struct {
		name string
		p    *float64
	}{{"em", w.EM}, {"thermal", w.Thermal}, {"kinetic", w.Kinetic}, {"explosive", w.Explosive}} {
		if f.p == nil {
			return "", nil, badParams(path+"."+f.name, "missing")
		}
		x := *f.p
		if math.IsNaN(x) || math.IsInf(x, 0) || x < 0 {
			return "", nil, badParams(path+"."+f.name, "not a finite number of at least 0")
		}
		v[i] = x
		sum += x
	}
	if sum <= 0 || math.IsInf(sum, 0) {
		return "", nil, badParams(path, "the weights must sum to more than 0")
	}
	return "", &fit.DamagePattern{EM: v[0], Therm: v[1], Kin: v[2], Exp: v[3]}, nil
}
