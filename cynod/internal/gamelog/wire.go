package gamelog

// Source says which tailed file an event came from.
type Source struct {
	Folder      int
	Listener    string
	CharacterID int64
	Rx          int64
}

// WireEvent is the JSON v1 shape of a parsed event. It carries no raw text,
// no colour and no phrase id.
type WireEvent struct {
	V           int    `json:"v"`
	F           int    `json:"f"`
	Listener    string `json:"listener"`
	CharacterID int64  `json:"characterId"`
	T           int64  `json:"t"`
	Rx          int64  `json:"rx"`
	Kind        string `json:"kind"`

	Amount         int    `json:"amount,omitempty"`
	Resource       string `json:"resource,omitempty"`
	Entity         string `json:"entity,omitempty"`
	EntityIsPlayer bool   `json:"entityIsPlayer,omitempty"`
	Weapon         string `json:"weapon,omitempty"`
	Quality        string `json:"quality,omitempty"`
	Ore            string `json:"ore,omitempty"`
	Crit           bool   `json:"crit,omitempty"`
	Stop           string `json:"stop,omitempty"`
	Ewar           string `json:"ewar,omitempty"`
	Direction      string `json:"direction,omitempty"`
	Notice         string `json:"notice,omitempty"`
}

// ToWire converts a parsed event. It returns false for events that must never
// reach a plugin: Unknown, generic Notice (no typed marker), and Ewar other
// than a jam without a direction (neither side was the listener).
func ToWire(ev Event, src Source) (WireEvent, bool) {
	switch ev.Kind {
	case KindUnknown:
		return WireEvent{}, false
	case KindNotice:
		if ev.Notice == "" {
			return WireEvent{}, false
		}
	case KindEwar:
		if ev.Ewar != "jam" && ev.Direction == "" {
			return WireEvent{}, false
		}
	}
	kind := string(ev.Kind)
	switch ev.Kind {
	case KindRemoteRepIn:
		kind = "RepIn"
	case KindRemoteRepOut:
		kind = "RepOut"
	}
	w := WireEvent{
		V: 1, F: src.Folder, Listener: src.Listener, CharacterID: src.CharacterID,
		T: ev.Time.UnixMilli(), Rx: src.Rx, Kind: kind,
		Amount: ev.Amount, Resource: ev.Resource, Entity: ev.Entity, EntityIsPlayer: ev.EntityIsPlayer,
		Weapon: ev.Weapon, Quality: ev.Quality, Ore: ev.Ore, Crit: ev.Crit,
		Stop: string(ev.Stop), Ewar: ev.Ewar, Direction: string(ev.Direction), Notice: string(ev.Notice),
	}
	if ev.Kind == KindNotice {
		// System and station names are never forwarded.
		w.Entity, w.EntityIsPlayer = "", false
	}
	return w, true
}

// Recognised reports whether the parser matched a known phrase.
func Recognised(ev Event) bool { return ev.Phrase != "" }
