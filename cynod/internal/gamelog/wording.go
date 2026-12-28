package gamelog

import "regexp"

// Wording is the language-specific part of the Gamelog parser: every phrase
// the English client prints, in one place, so other client languages can be
// added later by providing another Wording. All patterns run against the line
// body after pseudo-HTML tags are stripped and whitespace is collapsed.
//
// Status of each entry is given per field and mirrored by EnglishPhrases.
// "VERIFIED" means the shape was seen in real logs (2026-10-29 scan). "UNVERIFIED"
// means reconstructed from memory or from other tools' descriptions; check it
// against real logs with `cynod logs tail`.
type Wording struct {
	// DamageIn: "36 from Anchoring Damavik - Hits" and
	// "N from <attacker> - <weapon> - <quality>". VERIFIED for NPC attackers
	// (DamageIn.npc) and for players (DamageIn.player), both the dash form
	// "Name[TICKER] - Ship - Weapon - Quality" and the paren form
	// "Name[TICKER](Ship) - Weapon - Quality" (real log, 2026-10-29).
	DamageIn *regexp.Regexp
	// DamageOut: "295 to Sparkneedle Tessella - Small Focused Pulse Laser II - Penetrates".
	// The middle segment is the weapon or drone. VERIFIED.
	DamageOut *regexp.Regexp
	// Hit quality words, lower-case. UNVERIFIED beyond those seen in the scan;
	// the spelling of "glances off" is UNVERIFIED.
	Qualities []string

	// MissIn: "Strikeneedle Tessella misses you completely". VERIFIED (MissIn).
	MissIn *regexp.Regexp
	// MissOut: "Your group of <module> misses <entity> completely - <module>"
	// (MissOut.group) and "Your <weapon> misses ..." (MissOut.plain). Both UNVERIFIED:
	// the scan saw no outgoing miss.
	MissOut *regexp.Regexp

	// RemoteRep: "103 remote armor repaired to <entity> - <module>" (out) and
	// "... by <entity> ..." (in). Armor and shield ("boosted"), outgoing and
	// incoming, and capacitor "transmitted", either direction, are VERIFIED (logs
	// of 2026-10-29). Hull "repaired", either direction, is
	// UNVERIFIED; the pattern accepts any verb.
	RemoteRep *regexp.Regexp

	// NeutOut: "N GJ energy neutralized <entity> - <module>". The text has no
	// direction; the line colour decides (NeutInColor = incoming, VERIFIED as
	// NeutIn.colour). Any other colour is NeutOut, VERIFIED with the outgoing
	// colour ff7fffff (real log, 2026-10-29).
	NeutOut *regexp.Regexp
	// NeutIn: "N GJ energy neutralized by <entity>" (NeutIn.by). UNVERIFIED.
	NeutIn *regexp.Regexp
	// NosOut: "+N GJ energy drained from <entity> - <module>". VERIFIED (NosOut, real log, 2026-10-29).
	NosOut *regexp.Regexp
	// NosIn: "-N GJ energy drained to <entity> - <module>". VERIFIED (NosIn, real log, 2026-10-29).
	NosIn *regexp.Regexp

	// Warp scramble / disruption: "Warp scramble attempt from <A> to <B>!".
	// The target is named "<Listener>[TICKER] - <ship>", so direction comes from
	// the listener name (ParseAs). Incoming VERIFIED (WarpPoint.in); outgoing
	// VERIFIED (WarpPoint.out, real log, 2026-10-29).
	WarpPoint *regexp.Regexp
	// JamIn: "You're jammed by <entity> - <module>". VERIFIED (real log, 2026-10-29).
	JamIn *regexp.Regexp
	// JamOut: "<entity> jammed - <module>". VERIFIED (real log, 2026-10-29).
	JamOut *regexp.Regexp
	// Stasis webifier / damps / painters have no pattern: wording UNVERIFIED
	// and the multi-box doc notes webs only appear as range errors in (notify).

	// MiningYield: "You mined 63 units of Veldspar". VERIFIED.
	MiningYield *regexp.Regexp
	// MiningCrit: "Critical mining success! You mined an additional N units of
	// Ore"; the extra units are read with MiningUnits. VERIFIED.
	MiningCrit  *regexp.Regexp
	MiningUnits *regexp.Regexp
	// MiningResidue: "Additional 12 units depleted from asteroid as residue". VERIFIED (real log, 2026-10-29).
	MiningResidue *regexp.Regexp
	// MiningCompress: "Successfully compressed Blue Ice into 9 Compressed Blue
	// Ice." in (notify); captures the raw ore and the compressed units made.
	// VERIFIED (real log, 2026-12-14, ice only).
	MiningCompress *regexp.Regexp

	// Mining stop notifications, normally in (notify). Substring-style patterns.
	// Hold full: "...Ship's cargo hold is full." (also ore hold). Asteroid depleted:
	// "The asteroid is depleted". Target lost: "Targeting attempt failed as the
	// designated object is no longer present". Shape VERIFIED via other tools,
	// exact punctuation UNVERIFIED.
	StopHoldFull *regexp.Regexp
	// StopOreHold narrows StopHoldFull to the "ore hold" wording (UNVERIFIED id).
	StopOreHold *regexp.Regexp
	// StopDepletedShadow: "<module> deactivates as it finds the resource it was
	// harvesting a pale shadow of its former glory." VERIFIED. StopDepletedOld:
	// "The asteroid is depleted" UNVERIFIED.
	StopDepletedShadow *regexp.Regexp
	StopDepletedOld    *regexp.Regexp
	// StopTargetLostDesignated: "Targeting attempt failed as the designated
	// object is no longer present". VERIFIED.
	StopTargetLostDesignated *regexp.Regexp
	// StopTargetLostDeactivates: "<module> deactivates as the item it was
	// targeted at is no longer present"; counts only for a MiningModule.
	StopTargetLostDeactivates *regexp.Regexp
	MiningModule              *regexp.Regexp
	// StopModuleDone: "Your <module> has completed operations. ..." and
	// StopModuleDeactivates: "<module> deactivates ..." give the module name.
	StopModuleDone        *regexp.Regexp
	StopModuleDeactivates *regexp.Regexp

	// Session notices (category "None"): "Jumping from A to B" and "Undocking
	// from <station> to <system> solar system." VERIFIED; "Docking ..." is
	// UNVERIFIED (never seen).
	Jump   *regexp.Regexp
	Undock *regexp.Regexp
	Dock   *regexp.Regexp
	// PlayerEntity: legacy player forms "Ship // Character CORP /" and
	// "Name[TICKER](Ship)". The " // " form is UNVERIFIED. The paren form was seen
	// in player damage lines (real log, 2026-10-29); its entity ends at the
	// ticker, the ship is dropped, as in the dash form.
	PlayerEntity *regexp.Regexp
	// PlayerTicker: a player or structure carries "[TICKER]" (1-5 characters)
	// glued to its name (the character before "[" is not a space, so "Module [II]"
	// of an NPC line is no ticker); the entity ends there and the next " - "
	// segment (ship or structure type) is dropped. The parser also requires the
	// ticker to end an entity segment (followed by " - " or the end). VERIFIED.
	PlayerTicker *regexp.Regexp
	// NeutInColor: the lower-case 8-digit colour of an incoming neut line. VERIFIED.
	NeutInColor           string
	You                   *regexp.Regexp // the word the client uses for yourself
	EntitySeparator       string         // between entity and module/weapon
	NonCombatNoticeGroups []string       // categories treated as KindNotice when nothing else matched
}

// English returns the wording of the English client.
func English() Wording {
	// Digit grouping: space, no-break space, narrow no-break space, comma, dot.
	const num = `(\d{1,3}(?:[ \x{00A0}\x{202F},.]\d{3})+|\d+)`
	const n = `[+-]?` + num
	return Wording{
		DamageIn:  regexp.MustCompile(`^` + n + ` from (.+)$`),
		DamageOut: regexp.MustCompile(`^` + n + ` to (.+)$`),
		Qualities: []string{"hits", "glances off", "glances", "grazes", "penetrates", "smashes", "wrecks"},

		MissIn:  regexp.MustCompile(`^(.+?) misses you completely(?: - (.+))?$`),
		MissOut: regexp.MustCompile(`^Your (group of )?(.+?) misses (.+?) completely(?: - (.+))?$`),

		RemoteRep: regexp.MustCompile(`^` + n + ` remote (armor|shield|hull|structure|capacitor) (\w+) (to|by) (.+)$`),

		NeutIn:  regexp.MustCompile(`^` + n + ` GJ energy neutralized by (.+)$`),
		NeutOut: regexp.MustCompile(`^` + n + ` GJ energy neutralized (.+)$`),
		NosOut:  regexp.MustCompile(`^` + n + ` GJ energy drained from (.+)$`),
		NosIn:   regexp.MustCompile(`^` + n + ` GJ energy drained to (.+)$`),

		WarpPoint: regexp.MustCompile(`(?i)^Warp (scramble|disruption) attempt from (.+?) to (.+?)!?$`),
		JamIn:     regexp.MustCompile(`^You're jammed by (.+)$`),
		JamOut:    regexp.MustCompile(`^(.+?) jammed - (.+)$`),

		MiningYield:    regexp.MustCompile(`^You mined ` + n + ` units? of (.+?)\.?$`),
		MiningCrit:     regexp.MustCompile(`(?i)critical mining success`),
		MiningUnits:    regexp.MustCompile(num + ` units? of ([^.]+)`),
		MiningResidue:  regexp.MustCompile(`(?i)^Additional ` + n + ` units? depleted from asteroid as residue`),
		MiningCompress: regexp.MustCompile(`^Successfully compressed (.+?) into ` + n + ` Compressed .+?\.?$`),

		StopHoldFull:              regexp.MustCompile(`(?i)hold is full`),
		StopOreHold:               regexp.MustCompile(`(?i)ore hold`),
		StopDepletedShadow:        regexp.MustCompile(`(?i)deactivates as it finds the resource it was harvesting a pale shadow of its former glory`),
		StopDepletedOld:           regexp.MustCompile(`(?i)asteroid is depleted`),
		StopTargetLostDesignated:  regexp.MustCompile(`(?i)designated object is no longer present`),
		StopTargetLostDeactivates: regexp.MustCompile(`(?i)^(.+?) deactivates as the item it was targeted at is no longer present`),
		MiningModule:              regexp.MustCompile(`(?i)\b(?:miner|mining|harvester|scoop)\b`),
		StopModuleDone:            regexp.MustCompile(`(?i)^Your (.+?) has completed operations`),
		StopModuleDeactivates:     regexp.MustCompile(`(?i)^(.+?) deactivates `),

		Jump:   regexp.MustCompile(`^Jumping from .+ to .+$`),
		Undock: regexp.MustCompile(`^Undocking from .+ to .+ solar system\.?$`),
		Dock:   regexp.MustCompile(`(?i)^Docking\b`),

		// Players and structures carry "[TICKER]"; NPCs are bare names. The
		// older " // " and "Name[TICKER](Ship)" forms stay as alternatives.
		PlayerEntity:    regexp.MustCompile(` // |\[[^\]]+\]\(.+\)$`),
		PlayerTicker:    regexp.MustCompile(`[^\s\[]\[[^\]\s]{1,5}\]`),
		NeutInColor:     "ffe57f7f",
		You:             regexp.MustCompile(`(?i)^you$`),
		EntitySeparator: " - ",

		NonCombatNoticeGroups: []string{"notify", "question", "hint", "info", "None"},
	}
}
