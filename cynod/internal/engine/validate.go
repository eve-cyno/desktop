package engine

import (
	"context"
	"encoding/json"
)

// handleValidate serves the validate method: the resource and violation builder of evaluate, without Stats. With
// options.train and the levels kind, a resource violation carries the skills whose training lifts it.
func handleValidate(ctx context.Context, e *Engine, raw json.RawMessage) (any, error) {
	var req ValidateReq
	if err := decodeParams(raw, &req); err != nil {
		return nil, err
	}
	if err := checkSkills(req.Skills); err != nil {
		return nil, err
	}
	c, err := e.ToFit("fit", req.Fit, true)
	if err != nil {
		return nil, err
	}
	p := e.skillOpts(req.Skills)
	rep := e.buildReport(ctx, req.Fit, c, p, req.Skills.resourceKind())
	if req.Options != nil && req.Options.Train && req.Skills.Kind == "levels" {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		e.addTrainLines(ctx, req.Fit, c, p, &rep)
	}
	return ValidateResp{Resources: rep.Resources, Violations: rep.Violations, SkillsIgnored: p.ignored, Engine: e.Meta}, nil
}
