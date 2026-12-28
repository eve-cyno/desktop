package engine

import "strings"

// The SDE has no invTypes.raceID, so a hull's race is read the way the data repo's sde.ShipRaceIDs does: from the racial
// ship skill it requires (requiredSkill1..4, attrs 182, 183, 184, 1285; "Gallente Cruiser" gives Gallente). A hull flown
// on two racial skills (Gila: Caldari and Gallente Cruiser) takes the lowest chrRaces id, so Gila is Caldari. Hulls
// flown on no racial skill (Orca, Praxis, ...) have no race.
var shipRaceAttrs = [...]int{182, 183, 184, 1285}

// shipRaces are the chrRaces rows a racial ship skill can name, in id order.
var shipRaces = [...]string{"Caldari", "Minmatar", "Amarr", "Gallente"} // ids 1, 2, 4, 8

// shipRace returns the race name of a hull from its attributes; skillNames maps skill type ids to names.
func shipRace(attrs map[int]float64, skillNames map[int]string) string {
	found := map[string]bool{}
	for _, a := range shipRaceAttrs {
		id, ok := attrs[a]
		if !ok {
			continue
		}
		name := skillNames[int(id)]
		for _, r := range shipRaces {
			if strings.HasPrefix(name, r+" ") {
				found[r] = true
			}
		}
	}
	for _, r := range shipRaces {
		if found[r] {
			return r
		}
	}
	return ""
}
