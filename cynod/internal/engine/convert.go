package engine

import (
	"sort"
	"strconv"

	"eve-cyno.dev/go/data/fit"
)

func itoa(i int) string { return strconv.Itoa(i) }

// Slot groups and module states of the wire format.
var slotGroups = []string{"high", "mid", "low", "rig", "subsystem", "service"}

const (
	maxModules  = 64
	maxDrones   = 64
	maxCargo    = 1024
	maxImplants = 32
	maxIndex    = 63
	maxTypeID   = 1<<31 - 1
)

// Why a wire module did not reach the library fit (the data module's fit.Fit).
const (
	SkipUnknown     = "unknown"     // type id not in this SDE: violation unknownItem
	SkipNotFittable = "notFittable" // GetModuleSlot differs from the module's group: violation notFittable
	SkipService     = "service"     // service slots have no representation in fit.Fit (slots.service is {0, 0})
)

// SkippedModule is a wire module that was left out of the library fit.
type SkippedModule struct {
	Pos    int // position in EngineFit.Modules
	Reason string
}

// Converted is the result of ToFit: the library fit plus what the methods need to map the library's results back to wire modules.
type Converted struct {
	Fit fit.Fit
	// Placed lists, in library fit order (high, mid, low, rig, subsystem; by index inside a group, modules without an
	// index after those with one, in request order), the position in EngineFit.Modules of every module in Fit.
	Placed []int
	// Skipped are the modules left out of Fit, in request order.
	Skipped []SkippedModule
	// IDByName maps the canonical type names written into Fit back to type ids (violation consumers carry names).
	IDByName map[string]int
}

// ToFit converts a wire fit to a library fit: one FitModule of quantity 1 per module, canonical
// names from the Store, state "" for online, drones and cargo as stacks, implants apart from cargo. path is the
// request field holding the fit ("fit"), used in error messages.
//
// The engine re-checks the SDE facts the host cannot: the hull must be a ship (category 6), drone, cargo, implant and
// charge type ids must exist. A module type id the SDE lacks, or a module whose slot differs from its group, is not an
// error when lenient is true (validate and evaluate report them as unknownItem and notFittable and skip them for
// stats); when lenient is false (render, hash, toEsi) an unknown module is bad_params and a wrong group is accepted,
// since those methods only write what they were given. Service modules are always skipped.
func (e *Engine) ToFit(path string, ef EngineFit, lenient bool) (Converted, error) {
	if err := e.checkShape(path, ef); err != nil {
		return Converted{}, err
	}
	c := Converted{IDByName: map[string]int{}}
	name := func(id int) string {
		n := ""
		if p := e.Store.GetTypeName(id); p != nil {
			n = *p
		}
		if n != "" {
			if old, ok := c.IDByName[n]; !ok || id < old {
				c.IDByName[n] = id
			}
		}
		return n
	}
	known := func(id int) bool { return e.Store.GetTypeName(id) != nil }

	if cat := e.Store.GetCategoryID(ef.HullTypeID); cat == nil || *cat != categoryShip {
		return Converted{}, badParams(path+".hullTypeId", "not a ship in this SDE")
	}
	f := fit.Fit{HullID: ef.HullTypeID, HullName: name(ef.HullTypeID)}

	type slotted struct {
		pos int
		m   fit.FitModule
		idx int // sort key: index, or maxIndex+1+order for a module without one
	}
	groups := map[string][]slotted{}
	for i, m := range ef.Modules {
		p := path + ".modules[" + itoa(i) + "]"
		if m.Group == "service" {
			c.Skipped = append(c.Skipped, SkippedModule{Pos: i, Reason: SkipService})
			continue
		}
		if !known(m.TypeID) {
			if !lenient {
				return Converted{}, badParams(p+".typeId", "not in this SDE")
			}
			c.Skipped = append(c.Skipped, SkippedModule{Pos: i, Reason: SkipUnknown})
			continue
		}
		if lenient {
			if s := e.Store.GetModuleSlot(m.TypeID); s == nil || *s != m.Group {
				c.Skipped = append(c.Skipped, SkippedModule{Pos: i, Reason: SkipNotFittable})
				continue
			}
		}
		fm := fit.FitModule{TypeID: m.TypeID, Name: name(m.TypeID), Qty: 1, State: stateToL1(m.State)}
		if m.ChargeTypeID != 0 {
			if !known(m.ChargeTypeID) {
				return Converted{}, badParams(p+".chargeTypeId", "not in this SDE")
			}
			fm.ChargeID, fm.Charge = m.ChargeTypeID, name(m.ChargeTypeID)
		}
		key := maxIndex + 1 + i
		if m.Index != nil {
			key = *m.Index
		}
		groups[m.Group] = append(groups[m.Group], slotted{pos: i, m: fm, idx: key})
	}
	for _, g := range slotGroups[:5] {
		list := groups[g]
		sort.SliceStable(list, func(a, b int) bool { return list[a].idx < list[b].idx })
		var mods []fit.FitModule
		for _, s := range list {
			mods = append(mods, s.m)
			c.Placed = append(c.Placed, s.pos)
		}
		switch g {
		case "high":
			f.High = mods
		case "mid":
			f.Mid = mods
		case "low":
			f.Low = mods
		case "rig":
			f.Rig = mods
		case "subsystem":
			f.Subsystem = mods
		}
	}
	for i, d := range ef.Drones {
		if !known(d.TypeID) {
			return Converted{}, badParams(path+".drones["+itoa(i)+"].typeId", "not in this SDE")
		}
		f.Drones = append(f.Drones, fit.FitModule{TypeID: d.TypeID, Name: name(d.TypeID), Qty: d.Quantity})
	}
	for i, s := range ef.Cargo {
		if !known(s.TypeID) {
			return Converted{}, badParams(path+".cargo["+itoa(i)+"].typeId", "not in this SDE")
		}
		f.Cargo = append(f.Cargo, fit.FitModule{TypeID: s.TypeID, Name: name(s.TypeID), Qty: s.Quantity})
	}
	for i, id := range ef.Implants {
		if !known(id) {
			return Converted{}, badParams(path+".implants["+itoa(i)+"]", "not in this SDE")
		}
		f.Implants = append(f.Implants, fit.FitModule{TypeID: id, Name: name(id), Qty: 1})
	}
	c.Fit = f
	return c, nil
}

// checkShape re-checks the parts of the input rules that need no SDE (the host checks them first; a direct caller of
// the engine gets the same messages).
func (e *Engine) checkShape(path string, ef EngineFit) error {
	switch {
	case ef.HullTypeID < 1 || ef.HullTypeID > maxTypeID:
		return badParams(path+".hullTypeId", "not an integer from 1 to 2147483647")
	case len(ef.Modules) > maxModules:
		return badParams(path+".modules", "at most %d entries", maxModules)
	case len(ef.Drones) > maxDrones:
		return badParams(path+".drones", "at most %d entries", maxDrones)
	case len(ef.Cargo) > maxCargo:
		return badParams(path+".cargo", "at most %d entries", maxCargo)
	case len(ef.Implants) > maxImplants:
		return badParams(path+".implants", "at most %d entries", maxImplants)
	}
	usedIdx := map[string]map[int]bool{}
	for i, m := range ef.Modules {
		p := path + ".modules[" + itoa(i) + "]"
		if !contains(slotGroups, m.Group) {
			return badParams(p+".group", "not one of high, mid, low, rig, subsystem, service")
		}
		if m.State != "online" && m.State != "offline" && m.State != "overheat" {
			return badParams(p+".state", "not one of online, offline, overheat")
		}
		if m.TypeID < 1 || m.TypeID > maxTypeID {
			return badParams(p+".typeId", "not an integer from 1 to 2147483647")
		}
		if m.ChargeTypeID < 0 || m.ChargeTypeID > maxTypeID {
			return badParams(p+".chargeTypeId", "not an integer from 1 to 2147483647")
		}
		if m.Index != nil {
			if *m.Index < 0 || *m.Index > maxIndex {
				return badParams(p+".index", "not null or an integer from 0 to %d", maxIndex)
			}
			if usedIdx[m.Group] == nil {
				usedIdx[m.Group] = map[int]bool{}
			}
			if usedIdx[m.Group][*m.Index] {
				return badParams(p+".index", "used twice in the %s group", m.Group)
			}
			usedIdx[m.Group][*m.Index] = true
		}
	}
	for i, d := range ef.Drones {
		p := path + ".drones[" + itoa(i) + "]"
		switch {
		case d.TypeID < 1 || d.TypeID > maxTypeID:
			return badParams(p+".typeId", "not an integer from 1 to 2147483647")
		case d.Quantity < 1 || d.Quantity > maxTypeID:
			return badParams(p+".quantity", "not an integer from 1 to 2147483647")
		case d.Active < 0 || d.Active > d.Quantity:
			return badParams(p+".active", "not an integer from 0 to quantity")
		}
	}
	for i, s := range ef.Cargo {
		p := path + ".cargo[" + itoa(i) + "]"
		switch {
		case s.TypeID < 1 || s.TypeID > maxTypeID:
			return badParams(p+".typeId", "not an integer from 1 to 2147483647")
		case s.Quantity < 1 || s.Quantity > maxTypeID:
			return badParams(p+".quantity", "not an integer from 1 to 2147483647")
		}
	}
	for i, id := range ef.Implants {
		if id < 1 || id > maxTypeID {
			return badParams(path+".implants["+itoa(i)+"]", "not an integer from 1 to 2147483647")
		}
	}
	return nil
}

// FromFit converts a library fit to the wire fit: a slot line of quantity n becomes n modules, the index is the module's
// position in its group, drones are all active, cargo and implants keep their type ids. Mutated is never set (the library's Fit
// cannot carry it). Slices are never nil.
func FromFit(f fit.Fit) EngineFit {
	ef := EngineFit{HullTypeID: f.HullID, Modules: []Module{}, Drones: []Drone{}, Cargo: []Stack{}, Implants: []int{}}
	add := func(group string, ms []fit.FitModule) {
		i := 0
		for _, m := range ms {
			for range max(m.Qty, 1) {
				idx := i
				ef.Modules = append(ef.Modules, Module{Group: group, Index: &idx, TypeID: m.TypeID, ChargeTypeID: m.ChargeID, State: stateToWire(m.State)})
				i++
			}
		}
	}
	add("high", f.High)
	add("mid", f.Mid)
	add("low", f.Low)
	add("rig", f.Rig)
	add("subsystem", f.Subsystem)
	for _, d := range f.Drones {
		q := max(d.Qty, 1)
		ef.Drones = append(ef.Drones, Drone{TypeID: d.TypeID, Quantity: q, Active: q})
	}
	for _, c := range f.Cargo {
		ef.Cargo = append(ef.Cargo, Stack{TypeID: c.TypeID, Quantity: max(c.Qty, 1)})
	}
	for _, m := range f.Implants {
		ef.Implants = append(ef.Implants, m.TypeID)
	}
	return ef
}

func stateToL1(s string) string {
	if s == "online" {
		return ""
	}
	return s
}

func stateToWire(s string) string {
	if s == "" {
		return "online"
	}
	return s
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}
