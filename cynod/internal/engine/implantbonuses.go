package engine

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"sort"
	"strconv"
	"strings"

	"eve-cyno.dev/go/data/fit"
	"eve-cyno.dev/go/data/fit/gofa"
)

const (
	maxImplantBonusIDs = 10   // one implant per slot
	attrWedgeDisplay   = 5800 // display-only on the Wedge Omega: no effect reads it

	// The dogma operations a total can carry (gofa.ImplantTotal.Op).
	opPreMul      = 0
	opModAdd      = 2
	opPostMul     = 4
	opPostPercent = 6
)

// hiddenBonusUnits are the unit ids whose attributes are no player-facing bonus: 115 groupID, 116 typeID, 119 attributeID,
// 136 slot, 137 boolean, 140 level.
var hiddenBonusUnits = map[int]bool{115: true, 116: true, 119: true, 136: true, 137: true, 140: true}

// ImplantBonusesReq is the params of implantBonuses: 1 to 10 implant type ids.
type ImplantBonusesReq struct {
	Implants []int `json:"implants"`
}

// ImplantBonusRow is one bonus of one implant: Base is the SDE value, Value the one resolved beside the other implants
// of the call (set bonuses applied). UnitID is null when the attribute has none.
type ImplantBonusRow struct {
	AttributeID int     `json:"attributeId"`
	Name        string  `json:"name"` // English SDE display name; "" for a set key the SDE does not name
	UnitID      *int    `json:"unitId"`
	Unit        string  `json:"unit"`
	Base        float64 `json:"base"`
	Value       float64 `json:"value"`
	SetKey      bool    `json:"setKey"`
}

// ImplantBonusItem is one implant of the answer, in request order. Slot is null for a type with none (AU-79).
type ImplantBonusItem struct {
	TypeID   int               `json:"typeId"`
	Name     string            `json:"name"`
	Slot     *int              `json:"slot"`
	Modelled bool              `json:"modelled"`
	Bonuses  []ImplantBonusRow `json:"bonuses"`
}

// ImplantBonusTotal is one shown attribute added up over its carriers; Combine is "sum", "percent" or "product".
type ImplantBonusTotal struct {
	AttributeID int     `json:"attributeId"`
	Name        string  `json:"name"`
	UnitID      *int    `json:"unitId"`
	Unit        string  `json:"unit"`
	Combine     string  `json:"combine"`
	Value       float64 `json:"value"`
	TypeIDs     []int   `json:"typeIds"`
	// Targets say what the total acts on (structured, no prose): the plugin words them. Several totals of one attribute
	// are told apart by it. Empty when no target is nameable.
	Targets []ImplantBonusTarget `json:"targets"`
}

// ImplantBonusTarget is one thing a total acts on. Kind is "ship", "pilot", "group" or "skill"; Name is the SDE group or
// skill type name for the last two and absent otherwise.
type ImplantBonusTarget struct {
	Kind string `json:"kind"`
	Name string `json:"name,omitempty"`
}

// ImplantBonusSet is the multiplier on the bonuses of one set key: the product of the chosen members' key values.
type ImplantBonusSet struct {
	SetKey  int     `json:"setKey"`
	Family  string  `json:"family"`
	TypeIDs []int   `json:"typeIds"`
	Factor  float64 `json:"factor"`
}

// ImplantBonusesResp is the answer of implantBonuses.
type ImplantBonusesResp struct {
	Items   []ImplantBonusItem  `json:"items"`
	Totals  []ImplantBonusTotal `json:"totals"`
	Sets    []ImplantBonusSet   `json:"sets"`
	Unknown []int               `json:"unknown"`
	Ignored []int               `json:"ignored"`
	Engine  Meta                `json:"engine"`
}

func unitIDPtr(id int) *int {
	if id == 0 {
		return nil
	}
	return &id
}

func combineName(op int) (string, bool) {
	switch op {
	case opModAdd:
		return "sum", true
	case opPostPercent:
		return "percent", true
	case opPreMul, opPostMul:
		return "product", true
	}
	return "", false
}

// handleImplantBonuses serves implantBonuses: what the given implants give, as the game lists it, resolved together.
func handleImplantBonuses(ctx context.Context, e *Engine, raw json.RawMessage) (any, error) {
	var req ImplantBonusesReq
	if err := decodeParams(raw, &req); err != nil {
		return nil, err
	}
	if n := len(req.Implants); n < 1 || n > maxImplantBonusIDs {
		return nil, badParams("implants", "1 to %d entries", maxImplantBonusIDs)
	}
	for i, id := range req.Implants {
		if id < 1 || id > maxTypeID {
			return nil, badParams("implants["+itoa(i)+"]", "not an integer from 1 to 2147483647")
		}
	}
	res, err := e.Gofa.ImplantBonuses(ctx, req.Implants)
	if err != nil {
		if cerr := ctx.Err(); cerr != nil {
			return nil, cerr
		}
		if errors.Is(err, fit.ErrFitTooLarge) {
			return nil, &Error{Code: CodeTooLarge, Message: "implants: " + err.Error()}
		}
		return nil, &Error{Code: CodeInternal, Message: "implantBonuses: " + err.Error()}
	}
	return e.implantBonusResp(res), nil
}

func (e *Engine) implantBonusResp(res gofa.ImplantBonusResult) ImplantBonusesResp {
	keys := map[int]bool{}
	for _, k := range gofa.ImplantSetKeyAttrs {
		keys[k] = true
	}
	resp := ImplantBonusesResp{
		Items: []ImplantBonusItem{}, Totals: []ImplantBonusTotal{}, Sets: []ImplantBonusSet{},
		Unknown: nonNil(res.Unknown), Ignored: nonNil(res.Ignored), Engine: e.Meta,
	}
	shown := map[int]bool{}
	for _, it := range res.Items {
		item := ImplantBonusItem{TypeID: it.TypeID, Modelled: it.Modelled, Bonuses: []ImplantBonusRow{}}
		if n := e.Store.GetTypeName(it.TypeID); n != nil {
			item.Name = *n
		}
		if it.Slot != 0 {
			s := it.Slot
			item.Slot = &s
		}
		reads := e.implantReads(it.TypeID, it.Base)
		attrs := make([]int, 0, len(it.Base))
		for a := range it.Base {
			attrs = append(attrs, a)
		}
		sort.Ints(attrs)
		for _, a := range attrs {
			base := it.Base[a]
			d, ok := e.Extras.Attrs[a]
			isKey := keys[a]
			switch {
			case a == attrWedgeDisplay, !ok, base == 0, hiddenBonusUnits[d.UnitID]:
				continue
			case isKey && base == 1:
				continue
			case !isKey && (d.Name == "" || !reads[a]):
				continue
			}
			shown[a] = true
			val, has := it.Value[a]
			if !has {
				val = base
			}
			item.Bonuses = append(item.Bonuses, ImplantBonusRow{
				AttributeID: a, Name: d.Name, UnitID: unitIDPtr(d.UnitID), Unit: d.Unit, Base: base, Value: val, SetKey: isKey,
			})
		}
		resp.Items = append(resp.Items, item)
	}
	for _, t := range res.Totals {
		c, ok := combineName(t.Op)
		if !ok || !shown[t.Attr] {
			continue
		}
		d := e.Extras.Attrs[t.Attr]
		resp.Totals = append(resp.Totals, ImplantBonusTotal{
			AttributeID: t.Attr, Name: d.Name, UnitID: unitIDPtr(d.UnitID), Unit: d.Unit, Combine: c, Value: t.Value,
			TypeIDs: nonNil(t.TypeIDs), Targets: e.implantTargets(t.Targets),
		})
	}
	for _, s := range res.Sets {
		resp.Sets = append(resp.Sets, ImplantBonusSet{SetKey: s.Key, Family: e.setFamily(s.Key), TypeIDs: nonNil(s.TypeIDs), Factor: s.Factor})
	}
	return resp
}

// implantTargets maps the engine's targets of one total to the wire: a required skill wins, then a group, then the
// ship or pilot domain; any other domain without group or skill is dropped. De-duplicated, in the engine's order.
func (e *Engine) implantTargets(in []gofa.ImplantTarget) []ImplantBonusTarget {
	out := []ImplantBonusTarget{}
	for _, t := range in {
		var w ImplantBonusTarget
		switch {
		case t.SkillTypeID >= 0:
			n := e.Store.GetTypeName(t.SkillTypeID)
			if n == nil {
				continue
			}
			w = ImplantBonusTarget{Kind: "skill", Name: *n}
		case t.GroupID >= 0:
			n := e.Extras.Groups[t.GroupID]
			if n == "" {
				continue
			}
			w = ImplantBonusTarget{Kind: "group", Name: n}
		case t.Domain == "shipID":
			w = ImplantBonusTarget{Kind: "ship"}
		case t.Domain == "charID":
			w = ImplantBonusTarget{Kind: "pilot"}
		default:
			continue
		}
		if !slices.Contains(out, w) {
			out = append(out, w)
		}
	}
	return out
}

// implantReads are the attributes of held that an effect of the implant reads as the modifying source (a non-overload
// effect, as gofa.ImplantBonuses counts carriers). Only these are bonuses: volume, mass, level and the like are not.
func (e *Engine) implantReads(typeID int, held map[int]float64) map[int]bool {
	out := map[int]bool{}
	for _, eff := range e.Store.GetTypeEffectIDs(typeID) {
		if e.Store.GetEffectCategory(eff) == effectCategoryOver {
			continue
		}
		for _, m := range e.Store.GetEffectModifiers(eff) {
			if _, ok := held[m.ModifyingAttr]; ok {
				out[m.ModifyingAttr] = true
			}
		}
	}
	return out
}

// setFamily is the family of the sets that carry key, "" when none does.
func (e *Engine) setFamily(key int) string {
	prefix := strconv.Itoa(key) + ":"
	i := slices.IndexFunc(e.ImplantSets, func(r ImplantSetRow) bool { return strings.HasPrefix(r.ID, prefix) })
	if i < 0 {
		return ""
	}
	return e.ImplantSets[i].Family
}

func nonNil(s []int) []int {
	if s == nil {
		return []int{}
	}
	return s
}
