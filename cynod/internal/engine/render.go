package engine

import (
	"context"
	"encoding/json"
	"strings"
	"unicode/utf8"

	"eve-cyno.dev/go/data/fit"
)

const maxRenderName = 200

// placeholderNames are the EFT words of the slot groups in "[Empty <Group> slot]".
var placeholderNames = map[string]string{"high": "High", "mid": "Med", "low": "Low", "rig": "Rig", "subsystem": "Subsystem"}

// handleRender serves the render method: the data library's RenderEFTFull over the converted fit. A gap in a group's indexes is
// written as an "[Empty <Group> slot]" line, so parse(render(x)) keeps the indexes. The library writes no [MUTATED] marker,
// so a mutated flag does not survive.
func handleRender(ctx context.Context, e *Engine, raw json.RawMessage) (any, error) {
	var req RenderReq
	if err := decodeParams(raw, &req); err != nil {
		return nil, err
	}
	if req.Format != "eft" {
		return nil, badParams("format", "only eft")
	}
	if utf8.RuneCountInString(req.Name) > maxRenderName {
		return nil, badParams("name", "at most %d characters", maxRenderName)
	}
	c, err := e.ToFit("fit", req.Fit, false)
	if err != nil {
		return nil, err
	}
	f := c.Fit
	f.Name = strings.NewReplacer("\r\n", " ", "\r", " ", "\n", " ").Replace(req.Name)
	// Placed lists the wire position of each module of f in library order; rebuild each group with placeholders.
	pos := 0
	fill := func(group string, ms []fit.FitModule) []fit.FitModule {
		out := make([]fit.FitModule, 0, len(ms))
		slot := 0
		for _, m := range ms {
			wm := req.Fit.Modules[c.Placed[pos]]
			pos++
			if wm.Index != nil {
				for ; slot < *wm.Index; slot++ {
					out = append(out, fit.FitModule{Name: "[Empty " + placeholderNames[group] + " slot]", Qty: 1})
				}
			}
			out = append(out, m)
			slot++
		}
		return out
	}
	f.High = fill("high", f.High)
	f.Mid = fill("mid", f.Mid)
	f.Low = fill("low", f.Low)
	f.Rig = fill("rig", f.Rig)
	f.Subsystem = fill("subsystem", f.Subsystem)
	return RenderResp{Text: fit.RenderEFTFull(f), Engine: e.Meta}, nil
}
