package engine

// pilotEstimatedReason is the reason of the estimated flag every stat block carries under a pilot other than All skills V
// without implants: the skill-aware numbers are not yet checked against the game; the differential tests check
// them against an independent interpreter and the committed corpus numbers only.
const pilotEstimatedReason = "numbers under these skills are not yet checked against the game"

// pilotEstimatedBlocks are the stat blocks a skill level or an implant can change, in wire order.
var pilotEstimatedBlocks = []string{"dps", "drones", "tank", "capacitor", "navigation", "targeting", "range"}

// pilotEstimated is the estimated flags of a pilot: one per block under allZero, levels, or any implants; none for All
// skills V without implants ("Estimated" applies per block under a non-allV pilot until the in-game checks pass).
func pilotEstimated(s SkillInput) []EstimatedFlag {
	if (s.Kind == "allV" || s.baseAllV() && !hasLevelBelowV(s)) && len(s.Implants) == 0 {
		return nil
	}
	out := make([]EstimatedFlag, 0, len(pilotEstimatedBlocks))
	for _, b := range pilotEstimatedBlocks {
		out = append(out, EstimatedFlag{Block: b, Reason: pilotEstimatedReason})
	}
	return out
}

// hasLevelBelowV reports a listed pair under V (an unknown skill id included: the flag errs towards estimated).
func hasLevelBelowV(s SkillInput) bool {
	for _, l := range s.Levels {
		if len(l) == 2 && l[1] < 5 {
			return true
		}
	}
	return false
}
