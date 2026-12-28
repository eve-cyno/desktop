package gamelog

// PhraseStatus says whether a phrase shape was seen in a real log.
type PhraseStatus string

const (
	// Verified: the shape appears in real logs (2026-10-29 scan).
	Verified PhraseStatus = "VERIFIED"
	// Unverified: reconstructed from other tools or guessed; a feature that
	// depends on it stays off by default.
	Unverified PhraseStatus = "UNVERIFIED"
)

// EnglishPhrases maps every phrase id the English parser sets in Event.Phrase
// to its status.
var EnglishPhrases = map[string]PhraseStatus{
	"DamageIn.npc":           Verified,
	"DamageIn.player":        Verified,
	"DamageOut":              Verified,
	"MissIn":                 Verified,
	"MissOut.group":          Unverified,
	"MissOut.plain":          Unverified,
	"RemoteRep.armor.out":    Verified,
	"RemoteRep.shield.out":   Verified,
	"RemoteRep.in.shield":    Verified,
	"RemoteRep.in.armor":     Verified,
	"RemoteRep.in.hull":      Unverified,
	"RemoteRep.in.capacitor": Verified,
	"RemoteRep.hull":         Unverified,
	"RemoteRep.capacitor":    Verified,
	"NeutIn.colour":          Verified,
	"NeutIn.by":              Unverified,
	"NeutOut":                Verified,
	"NosIn":                  Verified,
	"NosOut":                 Verified,
	"WarpPoint.in":           Verified,
	"WarpPoint.out":          Verified,
	"JamIn":                  Verified,
	"JamOut":                 Verified,
	"MiningYield":            Verified,
	"MiningCrit":             Verified,
	"MiningResidue":          Verified,
	"MiningCompress":         Verified, // seen in a real log 2026-12-14

	"StopHoldFull.cargo":         Verified,
	"StopHoldFull.orehold":       Unverified,
	"StopDepleted.shadow":        Verified,
	"StopDepleted.old":           Unverified,
	"StopTargetLost.designated":  Verified,
	"StopTargetLost.deactivates": Unverified,
	"Notice.Jump":                Verified,
	"Notice.Undock":              Verified,
	"Notice.Dock":                Unverified,
}
