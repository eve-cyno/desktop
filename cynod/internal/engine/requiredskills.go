package engine

import (
	"context"
	"encoding/json"

	"eve-cyno.dev/go/data/fit"
)

// maxSkillQueryIDs bounds the type ids of requiredSkills and canUse.
const maxSkillQueryIDs = 512

// checkTypeIDs checks the shape of a type id list: at most 512, each a positive id.
func checkTypeIDs(ids []int) error {
	if len(ids) > maxSkillQueryIDs {
		return badParams("typeIds", "at most %d entries", maxSkillQueryIDs)
	}
	for i, id := range ids {
		if id < 1 {
			return badParams("typeIds["+itoa(i)+"]", "not a type id")
		}
	}
	return nil
}

// known reports whether the pack holds the type.
func (e *Engine) known(id int) bool { return e.Store.GetTypeName(id) != nil }

// wirePairs is a skill requirement list as [skillTypeId, level] pairs; never nil.
func wirePairs(in []fit.SkillLevelReq) [][2]int {
	out := make([][2]int, 0, len(in))
	for _, q := range in {
		out = append(out, [2]int{q.SkillTypeID, q.Level})
	}
	return out
}

// handleRequiredSkills serves requiredSkills: for each type, its own required skills and the transitive closure
// (the direct list first, then the prerequisites, each skill once at the highest level any path needs). A type id the
// pack does not hold is listed in unknown and has no item. Items follow the request order.
func handleRequiredSkills(ctx context.Context, e *Engine, raw json.RawMessage) (any, error) {
	var req RequiredSkillsReq
	if err := decodeParams(raw, &req); err != nil {
		return nil, err
	}
	if err := checkTypeIDs(req.TypeIDs); err != nil {
		return nil, err
	}
	known, unknown := e.splitKnown(req.TypeIDs)
	resp := RequiredSkillsResp{Items: make([]SkillReq, 0, len(known)), Unknown: unknown, Engine: e.Meta}
	for _, r := range fit.RequiredSkills(ctx, e.Store, known) {
		resp.Items = append(resp.Items, SkillReq{TypeID: r.TypeID, Direct: wirePairs(r.Direct), All: wirePairs(r.All)})
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return resp, nil
}

// handleCanUse serves canUse: whether a pilot (a SkillInput) can use each type. allV can use everything; for
// allZero and levels a skill that is not listed is level 0. Each unmet requirement of the type's own list is listed once (a missing prerequisite of a trained skill is no
// violation: the game checks only the item's own skills); the training list is requiredSkills' closure. Levels pairs for skills the pack does not know are ignored and counted.
func handleCanUse(ctx context.Context, e *Engine, raw json.RawMessage) (any, error) {
	var req CanUseReq
	if err := decodeParams(raw, &req); err != nil {
		return nil, err
	}
	if err := checkSkills(req.Skills); err != nil {
		return nil, err
	}
	if err := checkTypeIDs(req.TypeIDs); err != nil {
		return nil, err
	}
	p := e.skillOpts(req.Skills)
	known, unknown := e.splitKnown(req.TypeIDs)
	resp := CanUseResp{Items: make([]CanUse, 0, len(known)), Unknown: unknown, SkillsIgnored: p.ignored, Engine: e.Meta}
	for _, id := range known {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		r := fit.CanUse(ctx, e.Store, p.opts.Skills, id)
		item := CanUse{TypeID: id, OK: r.OK, Missing: make([]SkillNeed, 0, len(r.Missing))}
		for _, m := range r.Missing {
			item.Missing = append(item.Missing, SkillNeed{TypeID: m.TypeID, Needs: m.Needs, Has: m.Has})
		}
		resp.Items = append(resp.Items, item)
	}
	return resp, nil
}

// splitKnown separates the ids the pack holds from those it does not, both in request order.
func (e *Engine) splitKnown(ids []int) (known, unknown []int) {
	known, unknown = []int{}, []int{}
	for _, id := range ids {
		if e.known(id) {
			known = append(known, id)
		} else {
			unknown = append(unknown, id)
		}
	}
	return known, unknown
}
