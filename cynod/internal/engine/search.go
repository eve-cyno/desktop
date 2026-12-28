package engine

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"
)

// SDE attributes the catalogue reads: 50 cpu, 30 power (base values), 1153 rig calibration cost, 1547 rigSize,
// 1380 fitsToShipType (a subsystem's hull); hull slot counts 14 hi, 13 mid, 12 low, 1137 rig, 1367 subsystem.
const (
	attrCPUUse            = 50
	attrPGUse             = 30
	attrFitsToShipType    = 1380
	attrSubsystemSlotKind = 1366 // subsystemSlot: 125 core, 126 defensive, 127 offensive, 128 propulsion
	attrHullHighSlots     = 14
	attrHullMidSlots      = 13
	attrHullLowSlots      = 12
	attrHullRigSlots      = 1137
	maxSearchQueryBytes   = 100
	maxSearchMetaGroups   = 16
	maxSearchCursorBytes  = 100
)

var (
	searchCategoryEnum = []string{"ship", "module", "charge", "drone", "implant", "subsystem"}
	searchSlotEnum     = []string{"high", "mid", "low", "rig", "subsystem", "service"}
	// subsystemSlotValues maps the wire names of the subsystemSlot filter to attribute 1366.
	subsystemSlotValues = map[string]int{"core": 125, "defensive": 126, "offensive": 127, "propulsion": 128}
)

// handleSearchItems serves searchItems: a filtered, paged walk over e.Search (already sorted by lower-cased name,
// then type id).
func handleSearchItems(_ context.Context, e *Engine, raw json.RawMessage) (any, error) {
	var req SearchReq
	if err := decodeParams(raw, &req); err != nil {
		return nil, err
	}
	if err := checkSearch(req); err != nil {
		return nil, err
	}
	offset, err := e.parseCursor(req.Cursor)
	if err != nil {
		return nil, err
	}
	var hull map[int]float64
	if req.FitsHull != 0 {
		if cat := e.Store.GetCategoryID(req.FitsHull); cat == nil || *cat != categoryShip {
			return nil, badParams("fitsHull", "not a ship in this SDE")
		}
		hull = e.Store.GetDogma(req.FitsHull)
	}
	query := strings.ToLower(req.Query)
	slot := req.Slot
	if slot == "" && req.SubsystemSlot != "" {
		slot = "subsystem" // subsystemSlot implies slot subsystem
	}

	resp := SearchResp{Items: []ItemRow{}, Engine: e.Meta}
	matched := 0
	for i := range e.Search {
		se := &e.Search[i]
		if req.Category != "" && se.Category != req.Category {
			continue
		}
		if query != "" && !strings.Contains(se.Lower, query) {
			continue
		}
		if slot != "" && se.Slot != slot {
			continue
		}
		if req.SubsystemSlot != "" && se.SubsystemSlot != subsystemSlotValues[req.SubsystemSlot] {
			continue
		}
		if req.ImplantSlot != nil && se.ImplantSlot != *req.ImplantSlot {
			continue
		}
		if len(req.MetaGroups) > 0 && !containsInt(req.MetaGroups, se.MetaTier) {
			continue
		}
		if hull != nil && !e.fitsHull(req.FitsHull, hull, se) {
			continue
		}
		matched++
		if matched <= offset {
			continue
		}
		if len(resp.Items) == req.Limit { // one more match than the page holds: there is a next page
			resp.Cursor = "c1." + strconv.Itoa(offset+req.Limit) + "." + e.CursorTag
			break
		}
		resp.Items = append(resp.Items, e.itemRow(se))
	}
	return resp, nil
}

func checkSearch(r SearchReq) error {
	switch {
	case r.Limit < 1 || r.Limit > 200:
		return badParams("limit", "not an integer from 1 to 200")
	case len(r.Query) > maxSearchQueryBytes:
		return badParams("query", "at most %d bytes", maxSearchQueryBytes)
	case r.Category != "" && !contains(searchCategoryEnum, r.Category):
		return badParams("category", "not one of ship, module, charge, drone, implant, subsystem")
	case r.Slot != "" && !contains(searchSlotEnum, r.Slot):
		return badParams("slot", "not one of high, mid, low, rig, subsystem, service")
	case r.SubsystemSlot != "" && subsystemSlotValues[r.SubsystemSlot] == 0:
		return badParams("subsystemSlot", "not one of core, defensive, offensive, propulsion")
	case r.ImplantSlot != nil && (*r.ImplantSlot < 1 || *r.ImplantSlot > 10):
		return badParams("implantSlot", "not an integer from 1 to 10")
	case len(r.MetaGroups) > maxSearchMetaGroups:
		return badParams("metaGroups", "at most %d entries", maxSearchMetaGroups)
	case r.FitsHull < 0:
		return badParams("fitsHull", "not an integer of at least 1")
	case len(r.Cursor) > maxSearchCursorBytes:
		return badParams("cursor", "not one this engine issued")
	}
	for i, m := range r.MetaGroups {
		if m < 1 {
			return badParams("metaGroups["+itoa(i)+"]", "not an integer of at least 1")
		}
	}
	return nil
}

// parseCursor reads "c1.<offset>.<tag>"; anything else, or a tag of another SDE build, is bad_params.
func (e *Engine) parseCursor(c string) (int, error) {
	if c == "" {
		return 0, nil
	}
	bad := badParams("cursor", "not one this engine issued")
	parts := strings.Split(c, ".")
	if len(parts) != 3 || parts[0] != "c1" || parts[2] != e.CursorTag {
		return 0, bad
	}
	n, err := strconv.Atoi(parts[1])
	if err != nil || n < 0 || strconv.Itoa(n) != parts[1] {
		return 0, bad
	}
	return n, nil
}

// fitsHull is the rule of fitsHull: items with a slot need the hull to have a slot of that group, a turret or
// launcher item needs hardpoints, a subsystem needs the hull named by its fitsToShipType (attr 1380). Hulls with
// subsystem slots (T3) get their high, mid and low slots and hardpoints from subsystems, so those count as open.
// Hull restrictions are not checked here; the rig size of a rig must be the hull's. Items without a slot (hulls, charges, drones, implants) pass.
func (e *Engine) fitsHull(hullID int, hull map[int]float64, se *SearchEntry) bool {
	if se.Slot == "" {
		return true
	}
	t3 := hull[attrSubsystemSlots] > 0
	switch se.Slot {
	case "high":
		if hull[attrHullHighSlots] <= 0 && !t3 {
			return false
		}
	case "mid":
		if hull[attrHullMidSlots] <= 0 && !t3 {
			return false
		}
	case "low":
		if hull[attrHullLowSlots] <= 0 && !t3 {
			return false
		}
	case "rig":
		if hull[attrHullRigSlots] <= 0 {
			return false
		}
		// A rig fits a hull of its own rig size only (a capital rig is not offered for a frigate).
		if size, ok := e.Store.GetDogma(se.TypeID)[attrRigSize]; ok && size != hull[attrRigSize] {
			return false
		}
	case "subsystem":
		return int(e.Store.GetDogma(se.TypeID)[attrFitsToShipType]) == hullID
	default:
		return false
	}
	switch e.Hardpoint(se.TypeID) {
	case "turret":
		return hull[attrTurretSlots] > 0 || t3
	case "launcher":
		return hull[attrLauncherSlots] > 0 || t3
	}
	return true
}

// itemRow builds a row from the base SDE values.
func (e *Engine) itemRow(se *SearchEntry) ItemRow {
	d := e.Store.GetDogma(se.TypeID)
	row := ItemRow{TypeID: se.TypeID, Name: se.Name, Group: e.Extras.Groups[se.Group], MetaTier: se.MetaTier, CPU: d[attrCPUUse], PG: d[attrPGUse], Race: se.Race}
	if se.Category == "ship" {
		n := int(d[attrHullHighSlots] + d[attrHullMidSlots] + d[attrHullLowSlots] + d[attrHullRigSlots])
		row.HullSlots = &n
	}
	if se.Slot != "" {
		s := se.Slot
		row.Slot = &s
	}
	if se.ImplantSlot != 0 {
		n := se.ImplantSlot
		row.ImplantSlot = &n
	}
	if se.Slot == "rig" {
		if c, ok := d[attrCalibrationCost]; ok {
			row.Calibration = &c
		}
	}
	return row
}

func containsInt(list []int, v int) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}
