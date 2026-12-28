package gamelog

import (
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Kind classifies a parsed Gamelog line.
type Kind string

// Event kinds.
const (
	KindDamageIn      Kind = "DamageIn"
	KindDamageOut     Kind = "DamageOut"
	KindMissIn        Kind = "MissIn"
	KindMissOut       Kind = "MissOut"
	KindRemoteRepIn   Kind = "RemoteRepIn"
	KindRemoteRepOut  Kind = "RemoteRepOut"
	KindNeutIn        Kind = "NeutIn"
	KindNeutOut       Kind = "NeutOut"
	KindNosIn         Kind = "NosIn"
	KindNosOut        Kind = "NosOut"
	KindEwar          Kind = "Ewar"
	KindMiningYield   Kind = "MiningYield"
	KindMiningResidue Kind = "MiningResidue"
	KindMiningStop    Kind = "MiningStop"
	// KindMiningCompress is a (notify) line saying raw ore or ice in the hold
	// was compressed: Ore is the raw name, Amount the compressed units made.
	KindMiningCompress Kind = "MiningCompress"
	// KindNotice is a (notify)/(question)/(hint)/(info) line that is not a
	// recognised event. Kept apart from KindUnknown so Unknown stays a useful
	// "formats to fix" list.
	KindNotice  Kind = "Notice"
	KindUnknown Kind = "Unknown"
)

// NoticeKind is the typed marker of a KindNotice line.
type NoticeKind string

// Notice markers. A generic notify line keeps Notice == "".
const (
	NoticeJump   NoticeKind = "Jump"
	NoticeDock   NoticeKind = "Dock"
	NoticeUndock NoticeKind = "Undock"
)

// StopReason says why mining stopped.
type StopReason string

const (
	HoldFull         StopReason = "HoldFull"
	AsteroidDepleted StopReason = "AsteroidDepleted"
	TargetLost       StopReason = "TargetLost"
)

// Direction is the direction of an Ewar event relative to the listener.
type Direction string

const (
	Incoming Direction = "in"
	Outgoing Direction = "out"
)

// Event is one parsed Gamelog line. Only the fields relevant to Kind are set.
type Event struct {
	Time     time.Time // UTC, 1 s resolution
	Category string    // combat, notify, mining, ...
	Kind     Kind
	Raw      string // the original line
	Text     string // body with tags stripped

	Amount int    // damage, rep, GJ, or mined units
	Entity string // the other party (attacker, target, rep partner, ...)
	// EntityIsPlayer is a heuristic: players carry ship/corp markers, NPCs are
	// bare names. Only meaningful when Entity is set.
	EntityIsPlayer bool
	Weapon         string // weapon or module name
	Quality        string // hit quality, lower-case: "hits", "penetrates", ...
	Resource       string // remote rep: armor, shield, hull, structure, capacitor
	Ore            string
	Crit           bool       // MiningYield: critical success bonus line
	Stop           StopReason // MiningStop
	Ewar           string     // scramble, disruption, jam
	Direction      Direction  // Ewar
	// Color is the first <color=0xAARRGGBB> of the body, lower-case, "" when none.
	Color string
	// Phrase is the phrase id (see EnglishPhrases) that classified the line; ""
	// for Unknown, generic Notice and lines without an id yet.
	Phrase string
	// Notice is set only with Kind == KindNotice and a typed marker.
	Notice NoticeKind
}

var (
	tagRE   = regexp.MustCompile(`<[^>]*>`)
	spaceRE = regexp.MustCompile(`\s+`)
	colorRE = regexp.MustCompile(`<color=0x([0-9a-fA-F]{8})>`)
	lineRE  = regexp.MustCompile(`^\[ (\d{4}\.\d{2}\.\d{2} \d{2}:\d{2}:\d{2}) \] (?:\((\w+)\) )?(.*)$`)
)

// Parser parses Gamelog lines for one client language.
type Parser struct{ w Wording }

// NewParser creates a parser from a wording table.
func NewParser(w Wording) *Parser { return &Parser{w: w} }

// NewEnglishParser creates a parser for the English client.
func NewEnglishParser() *Parser { return NewParser(English()) }

// StripTags removes pseudo-HTML tags and collapses whitespace. Tags in
// Gamelogs are unbalanced, so this is a tolerant regex, not an XML parser.
func StripTags(s string) string {
	return strings.TrimSpace(spaceRE.ReplaceAllString(tagRE.ReplaceAllString(s, ""), " "))
}

// Parse parses one line. ok is false when the line has no "[ timestamp ]"
// prefix (header lines, blanks); every timestamped line yields an Event, with
// KindUnknown when the body is not recognised.
func (p *Parser) Parse(line string) (Event, bool) { return p.ParseAs(line, "") }

// ParseAs parses one line for a listener. The listener counts as "you" when it
// equals the entity's name part (before "["), compared case-insensitively after
// trimming; this decides the direction of warp scramble/disruption lines.
func (p *Parser) ParseAs(line, listener string) (Event, bool) {
	line = strings.TrimSpace(strings.TrimPrefix(line, "\uFEFF"))
	m := lineRE.FindStringSubmatch(line)
	if m == nil {
		return Event{}, false
	}
	ts, err := time.ParseInLocation("2006.01.02 15:04:05", m[1], time.UTC)
	if err != nil {
		return Event{}, false
	}
	ev := Event{Time: ts, Category: m[2], Raw: line, Text: StripTags(m[3]), Kind: KindUnknown}
	if c := colorRE.FindStringSubmatch(m[3]); c != nil {
		ev.Color = strings.ToLower(c[1])
	}
	p.classify(&ev, strings.TrimSpace(listener))
	if ev.Kind == KindUnknown && p.isNoticeCategory(ev.Category) {
		ev.Kind = KindNotice
	}
	return ev, true
}

func (p *Parser) isNoticeCategory(c string) bool {
	for _, g := range p.w.NonCombatNoticeGroups {
		if strings.EqualFold(g, c) {
			return true
		}
	}
	return false
}

// splitSegments splits "Entity - Module - Quality" style tails on the spaced
// separator; module names contain plain hyphens.
func (p *Parser) splitSegments(s string) []string {
	return strings.Split(s, p.w.EntitySeparator)
}

// legacyParen reports the old "Name[TICKER](Ship)" form (a ticker and a
// parenthesised ship in the first segment, not the " // " form), which keeps
// the first-segment rule.
func (p *Parser) legacyParen(first string) bool {
	return p.w.PlayerTicker.MatchString(first) && p.w.PlayerEntity.MatchString(first) && !strings.Contains(first, " // ")
}

// splitTail splits a tail into the entity and the remaining segments.
//
// When the tail holds a PlayerTicker the entity is the text up to and including
// the first ticker (so it may hold " - ", as structure names do), it is a
// player, and the next segment (ship or structure type) is dropped. Otherwise
// the first segment is the entity (an NPC). The older " // " and
// "Name[TICKER](Ship)" forms keep the first-segment rule.
func (p *Parser) splitTail(s string) (entity string, isPlayer bool, rest []string) {
	sep := p.w.EntitySeparator
	segs := p.splitSegments(s)
	first := strings.TrimSpace(segs[0])
	if loc := p.tickerEnd(s); loc != nil && !p.legacyParen(first) {
		entity = strings.TrimSpace(s[:loc[1]])
		after := s[loc[1]:]
		if strings.HasPrefix(after, sep) {
			parts := strings.Split(after[len(sep):], sep)
			// "Name[T] - Hits": no ship segment, keep the quality word.
			if !(len(parts) == 1 && p.isQuality(parts[0])) {
				parts = parts[1:]
			}
			rest = parts
		}
		return entity, true, rest
	}
	isPlayer = !p.w.You.MatchString(first) && p.w.PlayerEntity.MatchString(first)
	if p.legacyParen(first) {
		// "Name[TICKER](Ship)": the entity ends at the ticker, as in the dash
		// form, so one player is one entity whatever the form.
		for _, loc := range p.w.PlayerTicker.FindAllStringIndex(first, -1) {
			if strings.HasPrefix(first[loc[1]:], "(") {
				first = strings.TrimSpace(first[:loc[1]])
				break
			}
		}
	}
	return first, isPlayer, segs[1:]
}

// tickerEnd finds the first ticker that ends an entity segment (followed by the
// separator or the end of the text), so a bracket inside an NPC module name
// ("Some Module [II] - Hits") is not read as a ticker.
func (p *Parser) tickerEnd(s string) []int {
	for _, loc := range p.w.PlayerTicker.FindAllStringIndex(s, -1) {
		after := s[loc[1]:]
		if after == "" || strings.HasPrefix(after, p.w.EntitySeparator) {
			return loc
		}
	}
	return nil
}

func (p *Parser) setEntity(ev *Event, s string) []string {
	entity, isPlayer, rest := p.splitTail(s)
	ev.Entity, ev.EntityIsPlayer = entity, isPlayer
	return rest
}

func (p *Parser) isQuality(s string) bool {
	s = strings.ToLower(strings.TrimSpace(s))
	for _, q := range p.w.Qualities {
		if q == s {
			return true
		}
	}
	return false
}

// atoi parses an amount, dropping digit-grouping separators.
func atoi(s string) int {
	s = strings.Map(func(r rune) rune {
		if r >= '0' && r <= '9' {
			return r
		}
		return -1
	}, s)
	n, _ := strconv.Atoi(s)
	return n
}

// namePart is the text before the first "[" (the character name of a
// "Name[TICKER] - Ship" side), trimmed.
func namePart(s string) string {
	if i := strings.Index(s, "["); i >= 0 {
		s = s[:i]
	}
	return strings.TrimSpace(s)
}

// isListener reports whether a side of a line names the listener: "you" or the
// listener's name.
func (p *Parser) isListener(side, listener string) bool {
	side = strings.TrimSpace(side)
	if p.w.You.MatchString(side) {
		return true
	}
	return listener != "" && strings.EqualFold(namePart(side), listener)
}

func (p *Parser) classify(ev *Event, listener string) {
	t := ev.Text
	w := p.w

	// Session notices carry no data beyond the marker.
	switch {
	case w.Jump.MatchString(t):
		ev.Kind, ev.Notice, ev.Phrase = KindNotice, NoticeJump, "Notice.Jump"
		return
	case w.Undock.MatchString(t):
		ev.Kind, ev.Notice, ev.Phrase = KindNotice, NoticeUndock, "Notice.Undock"
		return
	case w.Dock.MatchString(t):
		ev.Kind, ev.Notice, ev.Phrase = KindNotice, NoticeDock, "Notice.Dock"
		return
	}

	// Mining stop notifications can arrive in any category.
	if p.classifyStop(ev) {
		return
	}

	if m := w.MiningYield.FindStringSubmatch(t); m != nil {
		ev.Kind, ev.Amount, ev.Ore, ev.Phrase = KindMiningYield, atoi(m[1]), strings.TrimSpace(m[2]), "MiningYield"
		return
	}
	if w.MiningCrit.MatchString(t) {
		ev.Kind, ev.Crit, ev.Phrase = KindMiningYield, true, "MiningCrit"
		if m := w.MiningUnits.FindStringSubmatch(t); m != nil {
			ev.Amount, ev.Ore = atoi(m[1]), strings.TrimSpace(m[2])
		}
		return
	}
	if m := w.MiningCompress.FindStringSubmatch(t); m != nil {
		ev.Kind, ev.Ore, ev.Amount, ev.Phrase = KindMiningCompress, strings.TrimSpace(m[1]), atoi(m[2]), "MiningCompress"
		return
	}
	if m := w.MiningResidue.FindStringSubmatch(t); m != nil {
		ev.Kind, ev.Amount, ev.Phrase = KindMiningResidue, atoi(m[1]), "MiningResidue"
		return
	}

	if m := w.RemoteRep.FindStringSubmatch(t); m != nil {
		ev.Kind = KindRemoteRepOut
		ev.Amount, ev.Resource = atoi(m[1]), m[2]
		switch {
		case m[4] == "by":
			ev.Kind, ev.Phrase = KindRemoteRepIn, "RemoteRep.in."+remoteRepResource(m[2])
		case m[2] == "armor" || m[2] == "shield":
			ev.Phrase = "RemoteRep." + m[2] + ".out"
		case m[2] == "capacitor":
			ev.Phrase = "RemoteRep.capacitor"
		default:
			ev.Phrase = "RemoteRep.hull"
		}
		p.entityModule(ev, m[5])
		return
	}
	if m := w.NeutIn.FindStringSubmatch(t); m != nil {
		ev.Kind, ev.Amount, ev.Phrase = KindNeutIn, atoi(m[1]), "NeutIn.by"
		p.entityModule(ev, m[2])
		return
	}
	if m := w.NeutOut.FindStringSubmatch(t); m != nil {
		// The text carries no direction; the line colour does.
		if ev.Color == w.NeutInColor {
			ev.Kind, ev.Phrase = KindNeutIn, "NeutIn.colour"
		} else {
			ev.Kind, ev.Phrase = KindNeutOut, "NeutOut"
		}
		ev.Amount = atoi(m[1])
		p.entityModule(ev, m[2])
		return
	}
	if m := w.NosOut.FindStringSubmatch(t); m != nil {
		ev.Kind, ev.Amount, ev.Phrase = KindNosOut, atoi(m[1]), "NosOut"
		p.entityModule(ev, m[2])
		return
	}
	if m := w.NosIn.FindStringSubmatch(t); m != nil {
		ev.Kind, ev.Amount, ev.Phrase = KindNosIn, atoi(m[1]), "NosIn"
		p.entityModule(ev, m[2])
		return
	}

	if m := w.WarpPoint.FindStringSubmatch(t); m != nil {
		ev.Kind, ev.Ewar = KindEwar, strings.ToLower(m[1])
		from, to := m[2], strings.TrimSpace(m[3])
		switch {
		case p.isListener(to, listener):
			ev.Direction, ev.Phrase = Incoming, "WarpPoint.in"
			p.setEntity(ev, from)
		case p.isListener(from, listener):
			ev.Direction, ev.Phrase = Outgoing, "WarpPoint.out"
			p.setEntity(ev, to)
		}
		// Neither side is the listener: no direction, no entity.
		return
	}
	if m := w.JamIn.FindStringSubmatch(t); m != nil {
		ev.Kind, ev.Ewar, ev.Direction, ev.Phrase = KindEwar, "jam", Incoming, "JamIn"
		p.entityModule(ev, m[1])
		return
	}
	if m := w.JamOut.FindStringSubmatch(t); m != nil {
		ev.Kind, ev.Ewar, ev.Direction, ev.Phrase = KindEwar, "jam", Outgoing, "JamOut"
		p.setEntity(ev, m[1])
		ev.Weapon = m[2]
		return
	}

	if m := w.MissOut.FindStringSubmatch(t); m != nil {
		ev.Kind, ev.Weapon, ev.Phrase = KindMissOut, m[2], "MissOut.plain"
		if m[1] != "" {
			ev.Phrase = "MissOut.group"
		}
		p.setEntity(ev, m[3])
		if m[4] != "" {
			ev.Weapon = m[4]
		}
		return
	}
	if m := w.MissIn.FindStringSubmatch(t); m != nil {
		ev.Kind, ev.Phrase = KindMissIn, "MissIn"
		p.setEntity(ev, m[1])
		ev.Weapon = m[2]
		return
	}

	if m := w.DamageIn.FindStringSubmatch(t); m != nil {
		ev.Kind, ev.Amount = KindDamageIn, atoi(m[1])
		p.damageTail(ev, m[2])
		ev.Phrase = "DamageIn.npc"
		if ev.EntityIsPlayer {
			ev.Phrase = "DamageIn.player"
		}
		return
	}
	if m := w.DamageOut.FindStringSubmatch(t); m != nil {
		ev.Kind, ev.Amount, ev.Phrase = KindDamageOut, atoi(m[1]), "DamageOut"
		p.damageTail(ev, m[2])
		return
	}
}

// entityModule sets Entity and Weapon from "Entity - Module".
func (p *Parser) entityModule(ev *Event, s string) {
	if rest := p.setEntity(ev, s); len(rest) > 0 {
		ev.Weapon = strings.TrimSpace(strings.Join(rest, p.w.EntitySeparator))
	}
}

// damageTail parses "Entity [- Weapon] - Quality".
func (p *Parser) damageTail(ev *Event, s string) {
	rest := p.setEntity(ev, s)
	if n := len(rest); n > 0 && p.isQuality(rest[n-1]) {
		ev.Quality = strings.ToLower(strings.TrimSpace(rest[n-1]))
		rest = rest[:n-1]
	}
	if len(rest) > 0 {
		ev.Weapon = strings.TrimSpace(strings.Join(rest, p.w.EntitySeparator))
	}
}

// classifyStop recognises mining stop lines; the module goes to Weapon.
func (p *Parser) classifyStop(ev *Event) bool {
	t, w := ev.Text, p.w
	module := func(re *regexp.Regexp) {
		if m := re.FindStringSubmatch(t); m != nil {
			ev.Weapon = strings.TrimSpace(m[1])
		}
	}
	switch {
	case w.StopDepletedShadow.MatchString(t):
		ev.Kind, ev.Stop, ev.Phrase = KindMiningStop, AsteroidDepleted, "StopDepleted.shadow"
		module(w.StopModuleDeactivates)
	case w.StopDepletedOld.MatchString(t):
		ev.Kind, ev.Stop, ev.Phrase = KindMiningStop, AsteroidDepleted, "StopDepleted.old"
	case w.StopTargetLostDesignated.MatchString(t):
		ev.Kind, ev.Stop, ev.Phrase = KindMiningStop, TargetLost, "StopTargetLost.designated"
	case w.StopTargetLostDeactivates.MatchString(t):
		m := w.StopTargetLostDeactivates.FindStringSubmatch(t)
		if !w.MiningModule.MatchString(m[1]) {
			return false // a weapon or other module: a generic notice
		}
		ev.Kind, ev.Stop, ev.Phrase, ev.Weapon = KindMiningStop, TargetLost, "StopTargetLost.deactivates", strings.TrimSpace(m[1])
	case w.StopHoldFull.MatchString(t):
		ev.Kind, ev.Stop, ev.Phrase = KindMiningStop, HoldFull, "StopHoldFull.cargo"
		if w.StopOreHold.MatchString(t) {
			ev.Phrase = "StopHoldFull.orehold"
		}
		module(w.StopModuleDone)
	default:
		return false
	}
	return true
}

// remoteRepResource maps the matched resource word to the incoming phrase suffix
// (structure is hull).
func remoteRepResource(r string) string {
	if r == "structure" {
		return "hull"
	}
	return r
}
