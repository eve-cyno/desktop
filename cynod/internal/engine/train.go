package engine

import (
	"context"
	"math"
	"sort"

	"eve-cyno.dev/go/data/fit"
	"eve-cyno.dev/go/data/fit/gofa"
)

// maxTrainLines bounds the Train lines of one violation.
const maxTrainLines = 3

// trainAttrs are the dogma attributes whose modification by a skill's effects can move a resource: the hull's output
// and a module's load (CPU 48 / 50, powergrid 11 / 30, calibration 1132 / 1153).
var trainAttrs = map[string][2]int{"cpu": {48, 50}, "pg": {11, 30}, "calibration": {1132, 1153}}

// headroom is capacity minus use of the resource a violation code names.
func headroom(code string, r fit.Resources) float64 {
	switch code {
	case "cpu":
		return r.CPU.Cap - r.CPU.Used
	case "pg":
		return r.PG.Cap - r.PG.Used
	}
	return r.Calibration.Cap - r.Calibration.Used
}

// trainCandidates are the skills below V (in the pilot's levels) with an effect that modifies one of the attributes,
// in type id order.
func (e *Engine) trainCandidates(p pilot, attrs [2]int) []int {
	var out []int
	for _, id := range e.Store.GetSkillTypeIDs() {
		if p.opts.Skills[id] >= 5 {
			continue
		}
		hit := false
		for _, eff := range e.Store.GetTypeEffectIDs(id) {
			for _, m := range e.Store.GetEffectModifiers(eff) {
				if m.ModifiedAttr == attrs[0] || m.ModifiedAttr == attrs[1] {
					hit = true
				}
			}
		}
		if hit {
			out = append(out, id)
		}
	}
	return out
}

// addTrainLines fills Train on each CPU, powergrid and calibration violation: the skills (at most 3) whose training
// lifts the resource's headroom, each to the lowest level that closes the gap, or to V when none does, with the headroom
// that level gains. Training time is not computed. A candidate is one more evaluation of the fit, so this runs only on
// request, for the levels kind.
func (e *Engine) addTrainLines(ctx context.Context, ef EngineFit, c Converted, p pilot, rep *report) {
	e.addTrainLinesOn(ctx, e.gofaPruned, ef, c, p, rep)
}

// addTrainLinesOn is addTrainLines on engine g. The pruned engine (the solver's) drops the skills a fit does not depend
// on from every evaluation; its Resources equal the full engine's (TestValidate_TrainLinesPrunedEqualFull).
func (e *Engine) addTrainLinesOn(ctx context.Context, g *gofa.Engine, ef EngineFit, c Converted, p pilot, rep *report) {
	lf := launchedFit(ef, c)
	base, err := g.Resources(ctx, lf, p.opts)
	if err != nil {
		return
	}
	at := func(skill, level int) (fit.Resources, bool) {
		o := p.opts
		o.Skills = make(fit.SkillProfile, len(p.opts.Skills)+1)
		for k, v := range p.opts.Skills {
			o.Skills[k] = v
		}
		o.Skills[skill] = level
		r, err := g.Resources(ctx, lf, o)
		return r, err == nil
	}
	for i := range rep.Violations {
		v := &rep.Violations[i]
		attrs, ok := trainAttrs[v.Code]
		if !ok {
			continue
		}
		before := headroom(v.Code, base)
		var lines []TrainLine
		for _, skill := range e.trainCandidates(p, attrs) {
			if ctx.Err() != nil {
				return
			}
			cur := p.opts.Skills[skill]
			top, ok := at(skill, 5)
			if !ok || headroom(v.Code, top)-before <= 1e-9 {
				continue
			}
			level, gain := 5, headroom(v.Code, top)-before
			for l := cur + 1; l < 5; l++ {
				if r, ok := at(skill, l); ok && headroom(v.Code, r) >= 0 {
					level, gain = l, headroom(v.Code, r)-before
					break
				}
			}
			if math.IsNaN(gain) || math.IsInf(gain, 0) {
				continue
			}
			lines = append(lines, TrainLine{SkillTypeID: skill, Level: level, Gain: gain})
		}
		sort.SliceStable(lines, func(a, b int) bool { return lines[a].Gain > lines[b].Gain })
		if len(lines) > maxTrainLines {
			lines = lines[:maxTrainLines]
		}
		v.Train = lines
	}
}
