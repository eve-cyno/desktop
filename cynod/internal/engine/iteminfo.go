package engine

import (
	"context"
	"encoding/json"
)

const (
	maxItemInfoIDs     = 512
	attrRigSize        = 1547 // rigSize
	effectCategoryOver = 5    // dgmEffects.effectCategory 5: an overload (overheat) effect
)

// handleItemInfo serves itemInfo: one row per distinct known type id in request order, unknown ids apart.
func handleItemInfo(_ context.Context, e *Engine, raw json.RawMessage) (any, error) {
	var req ItemInfoReq
	if err := decodeParams(raw, &req); err != nil {
		return nil, err
	}
	switch {
	case len(req.TypeIDs) > maxItemInfoIDs:
		return nil, &Error{Code: CodeTooLarge, Message: "typeIds: at most 512"}
	case len(req.TypeIDs) == 0:
		return nil, badParams("typeIds", "at least one entry")
	}
	for i, id := range req.TypeIDs {
		if id < 1 || id > maxTypeID {
			return nil, badParams("typeIds["+itoa(i)+"]", "not an integer from 1 to 2147483647")
		}
	}
	resp := ItemInfoResp{Items: []ItemInfo{}, Unknown: []int{}, Engine: e.Meta}
	seen := map[int]bool{}
	for _, id := range req.TypeIDs {
		if seen[id] {
			continue
		}
		seen[id] = true
		it, ok := e.itemInfo(id)
		if !ok {
			resp.Unknown = append(resp.Unknown, id)
			continue
		}
		resp.Items = append(resp.Items, it)
	}
	return resp, nil
}

func (e *Engine) itemInfo(id int) (ItemInfo, bool) {
	name := e.Store.GetTypeName(id)
	if name == nil {
		return ItemInfo{}, false
	}
	it := ItemInfo{TypeID: id, Name: *name, ChargeTypeIDs: e.ChargesFor(id), MetaTier: 1}
	if g := e.Store.GetGroupID(id); g != nil {
		it.Group = e.Extras.Groups[*g]
	}
	if c := e.Store.GetCategoryID(id); c != nil {
		it.Category = e.Extras.Categories[*c]
	}
	if m, ok := e.Extras.MetaGroup[id]; ok {
		it.MetaTier = m
	}
	it.Slot = e.Store.GetModuleSlot(id)
	if h := e.Hardpoint(id); h != "" {
		it.Hardpoint = &h
	}
	if it.Slot != nil && *it.Slot == "rig" { // a hull carries attr 1547 too (the size of rig it takes); only rigs report it
		if v, ok := e.Store.GetDogma(id)[attrRigSize]; ok {
			n := int(v)
			it.RigSize = &n
		}
	}
	for _, eff := range e.Store.GetTypeEffectIDs(id) {
		if e.Store.GetEffectCategory(eff) == effectCategoryOver {
			it.CanOverheat = true
			break
		}
	}
	if c := e.Store.GetCategoryID(id); c != nil && *c == categoryImplant {
		if n := e.implantSlotOf(id); n != 0 {
			it.ImplantSlot = &n
		}
	}
	it.AlphaLegal = e.Legality.IsAlphaLegalType(id)
	return it, true
}
