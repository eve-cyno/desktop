package engine

import (
	"context"
	"encoding/json"
	"sort"
	"unicode/utf8"

	"eve-cyno.dev/go/data/fit"
)

// ESI limits.
const (
	esiMaxItems     = 512 // items ESI accepts in one fitting
	esiMaxName      = 50  // code points of a fitting name ESI accepts
	esiMaxDesc      = 500 // code points of a description ESI accepts
	esiDefaultName  = "EVE-Cyno fit"
	maxFromNameLen  = 256
	maxFromDescLen  = 4096
	maxFromItems    = 1024
	maxFlagLen      = 64
	maxToEsiName    = 1000
	maxToEsiDescLen = 10000
)

// l1Groups maps the data library's slot group spelling (fit.ParseSlotFlag) to the wire group.
var l1Groups = map[string]string{"hi": "high", "med": "mid", "low": "low", "rig": "rig", "subsystem": "subsystem"}

// groupRank orders the wire groups as the ESI flags and the data library do.
var groupRank = map[string]int{"high": 0, "mid": 1, "low": 2, "rig": 3, "subsystem": 4}

// handleFromEsi serves the fromEsi method. It walks the items itself (the library's FromESI compacts the indexes and drops
// unknown flags silently): a slot flag keeps its index, a charge in Cargo stays cargo (ESI keeps no pairing),
// drones are all active, and everything else goes to unmapped. fitting_id is ignored.
func handleFromEsi(ctx context.Context, e *Engine, raw json.RawMessage) (any, error) {
	var req FromESIReq
	if err := decodeParams(raw, &req); err != nil {
		return nil, err
	}
	out, err := e.fromEsi(req.Fitting)
	if err != nil {
		return nil, err
	}
	if out.Hash, out.DesignKey, err = e.hashes(out.Fit); err != nil {
		return nil, err
	}
	out.HashVersion = e.Meta.HashVersion
	return out, nil
}

// fromEsi converts an ESI fitting to a wire fit; the hash fields of the answer are the caller's.
func (e *Engine) fromEsi(ft ESIFitting) (FromESIResp, error) {
	if err := checkFromEsi(ft); err != nil {
		return FromESIResp{}, err
	}
	if cat := e.Store.GetCategoryID(ft.ShipTypeID); cat == nil || *cat != categoryShip {
		return FromESIResp{}, badParams("fitting.ship_type_id", "not a ship in this SDE")
	}
	out := FromESIResp{
		Fit:  EngineFit{HullTypeID: ft.ShipTypeID, Modules: []Module{}, Drones: []Drone{}, Cargo: []Stack{}, Implants: []int{}},
		Name: ft.Name, Description: ft.Description,
		Unmapped: []Unmapped{},
		Engine:   e.Meta,
	}
	taken := map[string]bool{}
	for _, it := range ft.Items {
		known := e.Store.GetTypeName(it.TypeID) != nil
		unmapped := func() { out.Unmapped = append(out.Unmapped, Unmapped{TypeID: it.TypeID, Flag: it.Flag}) }
		if !known {
			unmapped()
			continue
		}
		if g, idx, ok := fit.ParseSlotFlag(it.Flag); ok {
			if taken[it.Flag] || len(out.Fit.Modules) >= maxModules {
				unmapped()
				continue
			}
			taken[it.Flag] = true
			i := idx
			out.Fit.Modules = append(out.Fit.Modules, Module{Group: l1Groups[g], Index: &i, TypeID: it.TypeID, State: "online"})
			continue
		}
		switch it.Flag {
		case "DroneBay":
			if len(out.Fit.Drones) >= maxDrones {
				unmapped()
				continue
			}
			out.Fit.Drones = append(out.Fit.Drones, Drone{TypeID: it.TypeID, Quantity: it.Quantity, Active: it.Quantity})
		case "Cargo":
			if len(out.Fit.Cargo) >= maxCargo {
				unmapped()
				continue
			}
			out.Fit.Cargo = append(out.Fit.Cargo, Stack{TypeID: it.TypeID, Quantity: it.Quantity})
		default:
			unmapped()
		}
	}
	mods := out.Fit.Modules
	sort.SliceStable(mods, func(a, b int) bool {
		if ra, rb := groupRank[mods[a].Group], groupRank[mods[b].Group]; ra != rb {
			return ra < rb
		}
		return *mods[a].Index < *mods[b].Index
	})
	return out, nil
}

func checkFromEsi(ft ESIFitting) error {
	switch {
	case ft.ShipTypeID < 1 || ft.ShipTypeID > maxTypeID:
		return badParams("fitting.ship_type_id", "not an integer from 1 to 2147483647")
	case len(ft.Items) > maxFromItems:
		return badParams("fitting.items", "at most %d entries", maxFromItems)
	case utf8.RuneCountInString(ft.Name) > maxFromNameLen:
		return badParams("fitting.name", "at most %d characters", maxFromNameLen)
	case utf8.RuneCountInString(ft.Description) > maxFromDescLen:
		return badParams("fitting.description", "at most %d characters", maxFromDescLen)
	case ft.FittingID != nil && *ft.FittingID < 0:
		return badParams("fitting.fitting_id", "not an integer from 0")
	}
	for i, it := range ft.Items {
		p := "fitting.items[" + itoa(i) + "]"
		switch {
		case it.TypeID < 1 || it.TypeID > maxTypeID:
			return badParams(p+".type_id", "not an integer from 1 to 2147483647")
		case len(it.Flag) < 1 || len(it.Flag) > maxFlagLen:
			return badParams(p+".flag", "not a string of 1 to %d characters", maxFlagLen)
		case it.Quantity < 1 || it.Quantity > maxTypeID:
			return badParams(p+".quantity", "not an integer from 1 to 2147483647")
		}
	}
	return nil
}

// truncate cuts s to n code points and reports whether it cut.
func truncate(s string, n int) (string, bool) {
	if utf8.RuneCountInString(s) <= n {
		return s, false
	}
	r := []rune(s)
	return string(r[:n]), true
}

// handleToEsi serves the toEsi method: the library's ToESI over the converted fit. Dropped modules are noSlotFlag (the library's
// overflow and every service-slot module), implants are implant, and items past ESI's 512 are tooMany (the tail of
// the list goes first, so cargo does).
func handleToEsi(ctx context.Context, e *Engine, raw json.RawMessage) (any, error) {
	var req ToESIReq
	if err := decodeParams(raw, &req); err != nil {
		return nil, err
	}
	out, err := e.toEsi(req)
	if err != nil {
		return nil, err
	}
	return out, nil
}

func (e *Engine) toEsi(req ToESIReq) (ToESIResp, error) {
	if utf8.RuneCountInString(req.Name) > maxToEsiName {
		return ToESIResp{}, badParams("name", "at most %d characters", maxToEsiName)
	}
	if utf8.RuneCountInString(req.Description) > maxToEsiDescLen {
		return ToESIResp{}, badParams("description", "at most %d characters", maxToEsiDescLen)
	}
	c, err := e.ToFit("fit", req.Fit, false)
	if err != nil {
		return ToESIResp{}, err
	}
	items, droppedL1 := fit.ToESI(c.Fit)
	out := ToESIResp{
		Body:    ESIBody{ShipTypeID: c.Fit.HullID, Items: []ESIItem{}},
		Dropped: []Dropped{},
		Engine:  e.Meta,
	}
	// The library lists overflowing modules first and the implants last.
	nMods := len(droppedL1) - len(c.Fit.Implants)
	for _, m := range droppedL1[:nMods] {
		out.Dropped = append(out.Dropped, Dropped{TypeID: m.TypeID, Reason: "noSlotFlag"})
	}
	for _, s := range c.Skipped {
		if s.Reason == SkipService {
			out.Dropped = append(out.Dropped, Dropped{TypeID: req.Fit.Modules[s.Pos].TypeID, Reason: "noSlotFlag"})
		}
	}
	for _, m := range droppedL1[nMods:] {
		out.Dropped = append(out.Dropped, Dropped{TypeID: m.TypeID, Reason: "implant"})
	}
	for i, it := range items {
		if i >= esiMaxItems {
			out.Dropped = append(out.Dropped, Dropped{TypeID: it.TypeID, Reason: "tooMany"})
			continue
		}
		out.Body.Items = append(out.Body.Items, ESIItem{TypeID: it.TypeID, Flag: it.Flag, Quantity: it.Quantity})
	}
	name := req.Name
	if name == "" {
		name = esiDefaultName
	}
	out.Body.Name, out.Truncated.Name = truncate(name, esiMaxName)
	out.Body.Description, out.Truncated.Description = truncate(req.Description, esiMaxDesc)
	return out, nil
}
