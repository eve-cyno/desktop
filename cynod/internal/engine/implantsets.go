package engine

import (
	"bytes"
	"context"
	"encoding/json"
	"strconv"
	"strings"

	"eve-cyno.dev/go/data/fit/gofa"
)

// ImplantSetRow is one implant set at one grade on the wire.
//
// ID is "<set-key attribute id>:<grade>" with the grade in lower case: "838:mid", "1799:none". An ungraded set (the
// Genolution one, key 1799) has grade null and the id suffix "none"; the id is never empty after the colon, so a
// caller can split it on the first colon. Grade is "high", "mid", "low" or null; a grade word the SDE adds later
// that is none of the three would be sent in lower case as it is (gofa.ImplantSets keeps it).
type ImplantSetRow struct {
	ID      string             `json:"id"`
	Family  string             `json:"family"`
	Grade   *string            `json:"grade"`
	Name    string             `json:"name"`
	Slots   []int              `json:"slots"`
	Members []ImplantSetMember `json:"members"`
}

// ImplantSetMember is one implant of a set; Modelled is gofa.ImplantSetMember.Modelled (the engine applies its modifiers).
type ImplantSetMember struct {
	TypeID   int    `json:"typeId"`
	Name     string `json:"name"`
	Slot     int    `json:"slot"`
	Modelled bool   `json:"modelled"`
}

// ImplantSetsResp is the answer of implantSets.
type ImplantSetsResp struct {
	Sets   []ImplantSetRow `json:"sets"`
	Engine Meta            `json:"engine"`
}

// buildImplantSets derives the sets once, at Load, from the published category-20 types of the subset. The order is
// gofa.ImplantSets': family, then grade high, mid, low (ungraded last), then key.
func (e *Engine) buildImplantSets(ids []int, names map[int]string) {
	sets := gofa.ImplantSets(e.Store, ids, func(id int) string { return names[id] })
	e.ImplantSets = make([]ImplantSetRow, 0, len(sets))
	for _, s := range sets {
		row := ImplantSetRow{
			ID: strconv.Itoa(s.Key) + ":none", Family: s.Family, Name: s.Name,
			Slots: append([]int{}, s.Slots...), Members: make([]ImplantSetMember, 0, len(s.Members)),
		}
		if s.Grade != "" {
			g := strings.ToLower(s.Grade)
			row.Grade = &g
			row.ID = strconv.Itoa(s.Key) + ":" + g
		}
		for _, m := range s.Members {
			row.Members = append(row.Members, ImplantSetMember{TypeID: m.TypeID, Name: m.Name, Slot: m.Slot, Modelled: m.Modelled})
		}
		e.ImplantSets = append(e.ImplantSets, row)
	}
}

// handleImplantSets serves implantSets: the sets built at start. It takes no parameters; an empty object, null or no
// params are all accepted.
func handleImplantSets(_ context.Context, e *Engine, raw json.RawMessage) (any, error) {
	if t := bytes.TrimSpace(raw); len(t) > 0 && !bytes.Equal(t, []byte("null")) {
		var none struct{}
		if err := decodeParams(raw, &none); err != nil {
			return nil, err
		}
	}
	return ImplantSetsResp{Sets: e.ImplantSets, Engine: e.Meta}, nil
}

// implantSlotOf is the slot (attribute 331, 1 to 10) of an implant type, 0 for a type with none and for AU-79 (79).
func (e *Engine) implantSlotOf(id int) int {
	if s, ok := gofa.ImplantSlot(e.Store, id); ok {
		return s
	}
	return 0
}
