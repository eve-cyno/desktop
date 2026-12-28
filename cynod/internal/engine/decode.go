package engine

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"reflect"
	"strconv"
	"strings"

	"eve-cyno.dev/go/data/fit"
)

// decodeParams decodes a request's params into v, refusing unknown fields (the host already refused them; the
// engine refuses too). Every failure is a bad_params error whose path is "params" or, for an unknown field, the
// field name in the message.
func decodeParams(raw json.RawMessage, v any) error {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return decodeError(err)
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return badParams("params", "trailing data after the request")
	}
	return nil
}

// decodeError maps a decoder failure to a bad_params message that names no Go type, struct or package: the JSON
// field path in the request's own spelling and the JSON kind it wants.
func decodeError(err error) error {
	var te *json.UnmarshalTypeError
	if errors.As(err, &te) {
		path := "params"
		if te.Field != "" {
			path = bracketPath(te.Field)
		}
		return badParams(path, "not %s", jsonKindOf(te))
	}
	if name, ok := strings.CutPrefix(err.Error(), "json: unknown field "); ok {
		if n, uerr := strconv.Unquote(name); uerr == nil {
			return badParams(n, "not a field of this method")
		}
	}
	return badParams("params", "not valid JSON for this method")
}

// bracketPath rewrites the decoder's dotted field path ("fit.modules.1.typeId") into the host's spelling
// ("fit.modules[1].typeId"): a purely numeric segment is an array index.
func bracketPath(field string) string {
	var b strings.Builder
	for i, seg := range strings.Split(field, ".") {
		if _, err := strconv.ParseUint(seg, 10, 31); err == nil && i > 0 {
			b.WriteString("[" + seg + "]")
			continue
		}
		if i > 0 {
			b.WriteByte('.')
		}
		b.WriteString(seg)
	}
	return b.String()
}

// jsonKindOf names the JSON kind the target type wants, with its article.
func jsonKindOf(te *json.UnmarshalTypeError) string {
	if te.Type == nil {
		return "a valid value"
	}
	switch te.Type.Kind() {
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64,
		reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		if strings.HasPrefix(te.Value, "number ") { // a number with a fraction or out of range
			return "an integer"
		}
		return "a number"
	case reflect.Float32, reflect.Float64:
		return "a number"
	case reflect.String:
		return "a string"
	case reflect.Bool:
		return "a boolean"
	case reflect.Slice, reflect.Array:
		return "an array"
	case reflect.Struct, reflect.Map, reflect.Pointer, reflect.Interface:
		return "an object"
	}
	return "a valid value"
}

// SkillBase is SkillInput.Base. A base that the request names as null, as the empty string or as any other JSON kind is not
// "absent" (the host refuses all of them with bad_params at skills.base), so the decoder keeps it as a value checkSkills
// refuses instead of folding it into the default. (A decoder type error would lose the field path: an Unmarshaler's error
// carries none.)
type SkillBase string

// skillBaseNamedEmpty is what a named base that is not a string, null and "" decode to: no valid base, and not "".
const skillBaseNamedEmpty SkillBase = "\x00"

// UnmarshalJSON reads a string; null, "" and any other JSON kind become skillBaseNamedEmpty.
func (b *SkillBase) UnmarshalJSON(data []byte) error {
	d := bytes.TrimSpace(data)
	switch {
	case bytes.Equal(d, []byte("null")):
		*b = skillBaseNamedEmpty
	case len(d) > 0 && d[0] == '"':
		var s string
		if err := json.Unmarshal(d, &s); err != nil {
			return err
		}
		if s == "" {
			s = string(skillBaseNamedEmpty)
		}
		*b = SkillBase(s)
	default:
		*b = skillBaseNamedEmpty
	}
	return nil
}

// Limits of a SkillInput (plugin API 1.16.0).
const (
	maxSkillPairs    = 1000
	maxSkillImplants = 10
)

// checkSkills checks the shape of a SkillInput: the kind, the levels (at most 1000 pairs, a type id once, a level 0..5)
// and the implants (at most 10 type ids). Whether an id is a skill the engine knows is not a shape error: skillOpts
// ignores and counts it.
func checkSkills(s SkillInput) error {
	switch s.Kind {
	case "allV", "allZero", "levels":
	default:
		return badParams("skills.kind", "not one of allV, allZero, levels")
	}
	if s.Kind != "levels" && s.Levels != nil {
		return badParams("skills.levels", "only with kind levels")
	}
	if s.Base != "" && s.Kind != "levels" { // the kind first, as the host does: a named base on another kind is refused whatever its value
		return badParams("skills.base", "only with kind levels")
	}
	switch s.Base {
	case "", "allV", "allZero":
	default:
		return badParams("skills.base", "not one of allV, allZero")
	}
	if len(s.Levels) > maxSkillPairs {
		return badParams("skills.levels", "at most %d entries", maxSkillPairs)
	}
	seen := make(map[int]bool, len(s.Levels))
	for i, p := range s.Levels {
		if len(p) != 2 || p[0] < 1 || p[1] < 0 || p[1] > 5 {
			return badParams("skills.levels["+itoa(i)+"]", "not a type id and a level 0..5")
		}
		if seen[p[0]] {
			return badParams("skills.levels["+itoa(i)+"]", "type id listed twice")
		}
		seen[p[0]] = true
	}
	if len(s.Implants) > maxSkillImplants {
		return badParams("skills.implants", "at most %d entries", maxSkillImplants)
	}
	for i, id := range s.Implants {
		if id < 1 {
			return badParams("skills.implants["+itoa(i)+"]", "not a type id")
		}
	}
	return nil
}

// baseAllV reports a levels input on the allV base (plugin API 1.18.0).
func (s SkillInput) baseAllV() bool { return s.Kind == "levels" && s.Base == "allV" }

// resourceKind is the kind that picks the severity of CPU and powergrid overages and the train lines: levels on the
// allZero base is "levels" (hard overages); on the allV base it behaves as allV (the 5 % soft band), so
// {kind:'levels', levels:[], base:'allV'} equals {kind:'allV'}.
func (s SkillInput) resourceKind() string {
	if s.baseAllV() {
		return "allV"
	}
	return s.Kind
}

// pilot is a SkillInput turned into the options the data engine reads.
type pilot struct {
	opts    fit.StatsOpts
	ignored int // pairs of levels whose id is not a skill of this SDE, plus the implant ids the SDE does not know
}

// Wire form of the levels input (plugin API 1.18.0):
//
//	{"kind":"levels","levels":[[typeId,level],...],"base":"allV"}
//
// base is optional: "allZero" (default, byte-identical to 1.16.0) counts a skill left out as 0; "allV" counts it as V
// and the listed pairs override (level 0 too). Any other value, or a non-string, is bad_params at skills.base. The
// reported skills kind stays "levels". An allV base has no partial profile in the data engine (a nil profile is all V,
// a non-nil one needs MissingAsZero), so skillOpts builds the full explicit map from the pack's skill table with the
// overrides applied and passes it through the levels path (MissingAsZero); when no override is below V the profile is
// nil, exactly allV.
//
// skillOpts maps a checked SkillInput to StatsOpts. allV is a nil profile (every skill V); allZero an empty profile
// with MissingAsZero and no raise of an absent hull skill; levels the listed skills with MissingAsZero and AbsentHullSkillAtI, so a skill left out counts 0, never V (an absent hull or subsystem skill counts I). A pair whose
// id is not a skill of the loaded SDE (a skill newer than the pack) is dropped and counted. Implants pass through; an
// id the SDE does not know is counted too and still comes back from the engine as an unmodelled entry.
func (e *Engine) skillOpts(s SkillInput) pilot {
	var p pilot
	p.opts.Implants = append([]int(nil), s.Implants...)
	for _, id := range s.Implants {
		if !e.known(id) {
			p.ignored++
		}
	}
	switch s.Kind {
	case "allZero":
		p.opts.Skills, p.opts.MissingAsZero = fit.SkillProfile{}, true
	case "levels":
		// a real character: a hull or subsystem skill it does not have at all counts level I, like the game (the raise is not
		// for allZero, which is every skill at 0)
		p.opts.Skills, p.opts.MissingAsZero, p.opts.AbsentHullSkillAtI = fit.SkillProfile{}, true, true
		if s.baseAllV() {
			for id := range e.skills {
				p.opts.Skills[id] = 5
			}
		}
		for _, l := range s.Levels {
			if len(l) != 2 { // checkSkills refuses these before any handler gets here
				continue
			}
			if !e.skills[l[0]] {
				p.ignored++
				continue
			}
			p.opts.Skills[l[0]] = l[1]
		}
		if s.baseAllV() {
			below := false
			for _, lv := range p.opts.Skills {
				if lv < 5 {
					below = true
					break
				}
			}
			if !below { // nothing under V: the plain allV profile
				p.opts.Skills, p.opts.MissingAsZero, p.opts.AbsentHullSkillAtI = nil, false, false
			}
		}
	}
	return p
}
