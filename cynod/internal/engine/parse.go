package engine

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"

	"eve-cyno.dev/go/data/fit"
)

// maxParseText is the longest text parse accepts: 1 MiB of UTF-8.
const maxParseText = 1 << 20

// fenceRE reads a Markdown code fence line: three backticks and an optional language tag, nothing else.
var fenceRE = regexp.MustCompile("^```[\\w-]*$")

// emptySlotRE reads an EFT placeholder such as "[Empty High slot]"; the group word is mapped by emptyGroup.
var emptySlotRE = regexp.MustCompile(`(?i)^\[empty\s+(high|hi|med|mid|medium|low|rig|sub\w*)\s+slot\]$`)

// handleParse serves the parse method: it splits the text into EFT blocks at header lines and reads every block
// line by line through the data library's lenient line reader (fit.ParseEFTLines), so the quirks of the format live in one place.
// What the library's ParseEFT cannot give is kept here: 1-based line numbers over the whole text, "[Empty <Group> slot]"
// placeholders that set the slot index, comments, and warnings.
func handleParse(ctx context.Context, e *Engine, raw json.RawMessage) (any, error) {
	var req ParseReq
	if err := decodeParams(raw, &req); err != nil {
		return nil, err
	}
	if len(req.Text) > maxParseText {
		return nil, &Error{Code: CodeTooLarge, Message: "text: at most 1 MiB"}
	}
	resp := ParseResp{Fits: []Parsed{}, Engine: e.Meta}
	var cur *parseBuilder
	size := 0 // lower bound of the encoded result so far; once it passes MaxResultBytes the answer is too_large
	finish := func() error {
		p := cur.finish()
		if size += minEncodedSize(p); size > MaxResultBytes {
			return &Error{Code: CodeTooLarge, Message: fmt.Sprintf("the result is larger than %d bytes", MaxResultBytes)}
		}
		resp.Fits = append(resp.Fits, p)
		return nil
	}
	var early []string         // comments before the first header belong to the first fit
	var earlyLost []Unresolved // so do the other lines before it, in front of that fit's own unresolved lines; a text with no header gives no fit (Fits is empty, not an error), so these lines go nowhere
	for i, ln := range strings.Split(req.Text, "\n") {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		line := i + 1
		t := strings.TrimSpace(ln)
		switch {
		case t == "" || fenceRE.MatchString(t):
			continue
		case strings.HasPrefix(t, "//"):
			c := strings.TrimSpace(t[2:])
			if cur == nil {
				early = append(early, c)
			} else {
				cur.p.Comments = append(cur.p.Comments, c)
			}
			continue
		}
		if m := emptySlotRE.FindStringSubmatch(t); m != nil {
			if cur != nil {
				cur.skip(emptyGroup(m[1]))
			}
			continue
		}
		if hb := fit.ParseEFTLines(t); hb.Hull != "" {
			if cur != nil {
				if err := finish(); err != nil {
					return nil, err
				}
			}
			cur = e.newParseBuilder(hb.Hull, hb.Name, t, line)
			if len(resp.Fits) == 0 {
				cur.p.Comments = append(cur.p.Comments, early...)
				cur.p.Unresolved = append(append([]Unresolved{}, earlyLost...), cur.p.Unresolved...)
			}
			continue
		}
		if cur != nil {
			cur.addLine(t, line)
		} else {
			earlyLost = append(earlyLost, Unresolved{Line: line, Text: t})
		}
	}
	if cur != nil {
		if err := finish(); err != nil {
			return nil, err
		}
	}
	return resp, nil
}

// minEncodedSize is a LOWER bound of the JSON bytes one parsed fit takes in the result, so the cap check never
// refuses a result that would fit: the fixed keys of an empty fit (137 bytes, 130 used), the real length of
// the hashes, and per module, drone, cargo stack and implant the shortest encoding it can have. JSON escaping and
// longer numbers only add to this. A cargo stack is at least {"typeId":1,"quantity":1} (25 bytes) plus its comma; the
// missing last comma is covered by the slack in the fixed part (130 vs 137).
func minEncodedSize(p Parsed) int {
	n := 130 + len(p.Name) + len(p.Hash) + len(p.DesignKey)
	if p.Hash != "" {
		n += 41 // "hash":"",  "hashVersion":1,  "designKey":"",
	}
	n += 50*len(p.Fit.Modules) + 36*len(p.Fit.Drones) + 26*len(p.Fit.Cargo) + 2*len(p.Fit.Implants)
	for _, c := range p.Comments {
		n += len(c) + 3
	}
	for _, u := range p.Unresolved {
		n += len(u.Text) + 20
	}
	for _, w := range p.Warnings {
		n += len(w) + 3
	}
	return n
}

func emptyGroup(word string) string {
	switch strings.ToLower(word) {
	case "high", "hi":
		return "high"
	case "med", "mid", "medium":
		return "mid"
	case "low":
		return "low"
	case "rig":
		return "rig"
	}
	return "subsystem"
}

// parseBuilder collects one fit while its lines are read.
type parseBuilder struct {
	e    *Engine
	p    Parsed
	next map[string]int // next free index per slot group
}

func (e *Engine) newParseBuilder(hull, name, header string, line int) *parseBuilder {
	b := &parseBuilder{e: e, next: map[string]int{}}
	b.p = Parsed{
		Line:       line,
		Name:       name,
		Fit:        EngineFit{Modules: []Module{}, Drones: []Drone{}, Cargo: []Stack{}, Implants: []int{}},
		Comments:   []string{},
		Unresolved: []Unresolved{},
		Warnings:   []string{},
	}
	if id := e.Store.ResolveNames([]string{hull})[hull]; id != 0 {
		if cat := e.Store.GetCategoryID(id); cat != nil && *cat == categoryShip {
			b.p.Fit.HullTypeID = id
		}
	}
	if b.p.Fit.HullTypeID == 0 {
		b.p.Unresolved = append(b.p.Unresolved, Unresolved{Line: line, Text: header})
	}
	return b
}

// finish returns the fit. When the hull resolved it carries the hashes of the hash method; a fit the engine cannot convert
// (never a parsed one, whose items all came from the SDE) is returned without them rather than failing the whole parse.
func (b *parseBuilder) finish() Parsed {
	if b.p.Fit.HullTypeID != 0 {
		if h, key, err := b.e.hashes(b.p.Fit); err == nil {
			b.p.Hash, b.p.HashVersion, b.p.DesignKey = h, b.e.Meta.HashVersion, key
		}
	}
	return b.p
}

// skip leaves one slot of the group empty (a placeholder line).
func (b *parseBuilder) skip(group string) {
	if b.next[group] <= maxIndex {
		b.next[group]++
	}
}

func (b *parseBuilder) unresolved(line int, text string) {
	b.p.Unresolved = append(b.p.Unresolved, Unresolved{Line: line, Text: text})
}

// resolve finds an item by name; a name without a tech-tier suffix tries " I", then " II" (the data library's rule).
func (b *parseBuilder) resolve(name string) (int, string) {
	if id := b.e.Store.ResolveNames([]string{name})[name]; id != 0 {
		return id, name
	}
	for _, suffix := range []string{" I", " II"} {
		if id := b.e.Store.ResolveNames([]string{name + suffix})[name+suffix]; id != 0 {
			return id, name + suffix
		}
	}
	return 0, ""
}

// addLine reads one module, drone, charge, cargo or implant line.
func (b *parseBuilder) addLine(t string, line int) {
	blk := fit.ParseEFTLines("[x, y]\n" + t)
	if len(blk.Lines) == 0 { // The library skips "[…]" and backtick-led lines; the text is still the caller's
		b.unresolved(line, t)
		return
	}
	l := blk.Lines[0]
	id, canon := b.resolve(l.Name)
	if id == 0 {
		b.unresolved(line, t)
		return
	}
	if l.Qty > maxTypeID {
		b.unresolved(line, t)
		return
	}
	f := &b.p.Fit
	group := ""
	if s := b.e.Store.GetModuleSlot(id); s != nil {
		group = slotGroupOf(*s)
	}
	switch {
	case group != "":
		if len(f.Modules)+l.Qty > maxModules || b.next[group]+l.Qty > maxIndex+1 {
			b.unresolved(line, t)
			return
		}
		chargeID := 0
		if l.Charge != "" {
			if chargeID = b.e.Store.ResolveNames([]string{l.Charge})[l.Charge]; chargeID == 0 {
				b.p.Warnings = append(b.p.Warnings, fmt.Sprintf("Line %d: the charge is not known; the module was kept without it.", line))
			}
		}
		if l.Mutated {
			b.p.Warnings = append(b.p.Warnings, fmt.Sprintf("Line %d: %s is mutated; the rolled attributes are not modelled.", line, canon))
		}
		state := stateToWire(l.State)
		for range l.Qty {
			idx := b.next[group]
			b.next[group]++
			f.Modules = append(f.Modules, Module{Group: group, Index: &idx, TypeID: id, ChargeTypeID: chargeID, State: state, Mutated: l.Mutated})
		}
	case b.e.Store.IsDrone(id):
		if len(f.Drones) >= maxDrones {
			b.unresolved(line, t)
			return
		}
		f.Drones = append(f.Drones, Drone{TypeID: id, Quantity: l.Qty, Active: l.Qty})
	case b.e.Store.IsImplant(id):
		if len(f.Implants) >= maxImplants {
			b.unresolved(line, t)
			return
		}
		f.Implants = append(f.Implants, id)
	default:
		if len(f.Cargo) >= maxCargo {
			b.unresolved(line, t)
			return
		}
		f.Cargo = append(f.Cargo, Stack{TypeID: id, Quantity: l.Qty})
	}
}

// slotGroupOf maps the Store's slot spelling to a wire group; "" means the item takes no fitting slot.
func slotGroupOf(s string) string {
	switch strings.ToLower(s) {
	case "high", "hi":
		return "high"
	case "mid", "med", "medium":
		return "mid"
	case "low":
		return "low"
	case "rig":
		return "rig"
	case "subsystem":
		return "subsystem"
	}
	return ""
}
