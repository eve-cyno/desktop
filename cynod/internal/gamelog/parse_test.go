package gamelog

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

const testTS = "[ 2026.08.28 16:23:51 ] "

type parseCase struct {
	name   string
	line   string
	want   Event // compared on the fields below only
	color  string
	phrase string
}

func parseCases() []parseCase {
	const ts = testTS
	return []parseCase{
		{"damage in with tags", ts + `(combat) <color=0xffcc0000><b>36</b> <color=0x77ffffff><font size=10>from</font> <b><color=0xffffffff>Anchoring Testbug</b><font size=10><color=0x77ffffff> - Hits`,
			Event{Kind: KindDamageIn, Amount: 36, Entity: "Anchoring Testbug", Quality: "hits", Category: "combat"}, "ffcc0000", "DamageIn.npc"},
		{"damage in with weapon", ts + "(combat) 50 from Garmur // Test Pilot FAKE.CO / - Heavy Missile - Wrecks",
			Event{Kind: KindDamageIn, Amount: 50, Entity: "Garmur // Test Pilot FAKE.CO /", EntityIsPlayer: true, Weapon: "Heavy Missile", Quality: "wrecks"}, "", "DamageIn.player"},
		{"damage in glances off", ts + "(combat) 12 from Anchoring Testbug - Glances Off",
			Event{Kind: KindDamageIn, Amount: 12, Entity: "Anchoring Testbug", Quality: "glances off"}, "", "DamageIn.npc"},
		{"damage in from a player (unverified)", ts + "(combat) 50 from Ąśka Test[BAD.] - Rifter - 200mm AutoCannon II - Hits",
			Event{Kind: KindDamageIn, Amount: 50, Entity: "Ąśka Test[BAD.]", EntityIsPlayer: true, Weapon: "200mm AutoCannon II", Quality: "hits"}, "", "DamageIn.player"},
		{"damage in from a player without a weapon", ts + "(combat) 50 from Test Pirate[BAD.] - Rifter - Hits",
			Event{Kind: KindDamageIn, Amount: 50, Entity: "Test Pirate[BAD.]", EntityIsPlayer: true, Quality: "hits"}, "", "DamageIn.player"},
		{"damage in from a player, ship missing", ts + "(combat) 50 from Test Pirate[BAD.] - Hits",
			Event{Kind: KindDamageIn, Amount: 50, Entity: "Test Pirate[BAD.]", EntityIsPlayer: true, Quality: "hits"}, "", "DamageIn.player"},
		{"damage out hyphen module", ts + "(combat) 295 to Sparkneedle Testbug - Coreli A-Type Pulse Laser - Penetrates",
			Event{Kind: KindDamageOut, Amount: 295, Entity: "Sparkneedle Testbug", Weapon: "Coreli A-Type Pulse Laser", Quality: "penetrates"}, "", "DamageOut"},
		{"damage out drone", ts + "(combat) 100 to Serpentis Testbaron - Vespa II - Smashes",
			Event{Kind: KindDamageOut, Amount: 100, Entity: "Serpentis Testbaron", Weapon: "Vespa II", Quality: "smashes"}, "", "DamageOut"},
		{"miss in", ts + "(combat) Strikeneedle Testbug misses you completely",
			Event{Kind: KindMissIn, Entity: "Strikeneedle Testbug"}, "", "MissIn"},
		{"miss out", ts + "(combat) Your Small Pulse Laser II misses Sparkneedle Testbug completely",
			Event{Kind: KindMissOut, Entity: "Sparkneedle Testbug", Weapon: "Small Pulse Laser II"}, "", "MissOut.plain"},
		{"miss out group", ts + "(combat) Your group of Heavy Missile Launcher misses Foo Testbug completely - Heavy Missile",
			Event{Kind: KindMissOut, Entity: "Foo Testbug", Weapon: "Heavy Missile"}, "", "MissOut.group"},
		{"rep out armor", ts + "(combat) 103 remote armor repaired to Deacon // Pilot FAKE.CO / - Coreli A-Type Small Remote Armor Repairer",
			Event{Kind: KindRemoteRepOut, Amount: 103, Resource: "armor", Entity: "Deacon // Pilot FAKE.CO /", EntityIsPlayer: true, Weapon: "Coreli A-Type Small Remote Armor Repairer"}, "", "RemoteRep.armor.out"},
		{"rep in armor", ts + "(combat) 103 remote armor repaired by Deacon // Pilot FAKE.CO / - Small Remote Armor Repairer",
			Event{Kind: KindRemoteRepIn, Amount: 103, Resource: "armor", Entity: "Deacon // Pilot FAKE.CO /", EntityIsPlayer: true, Weapon: "Small Remote Armor Repairer"}, "", "RemoteRep.in.armor"},
		{"rep in shield (unverified)", ts + "(combat) 40 remote shield boosted by Foo - Small Remote Shield Booster",
			Event{Kind: KindRemoteRepIn, Amount: 40, Resource: "shield", Entity: "Foo", Weapon: "Small Remote Shield Booster"}, "", "RemoteRep.in.shield"},
		{"rep out hull (unverified)", ts + "(combat) 30 remote hull repaired to Foo - Small Remote Hull Repairer",
			Event{Kind: KindRemoteRepOut, Amount: 30, Resource: "hull", Entity: "Foo", Weapon: "Small Remote Hull Repairer"}, "", "RemoteRep.hull"},
		{"rep out capacitor (unverified)", ts + "(combat) 25 remote capacitor transmitted to Foo - Small Remote Capacitor Transmitter",
			Event{Kind: KindRemoteRepOut, Amount: 25, Resource: "capacitor", Entity: "Foo", Weapon: "Small Remote Capacitor Transmitter"}, "", "RemoteRep.capacitor"},
		{"rep out shield to player (real shape)", ts + `(combat) <color=0xffccff66><b>533</b><color=0x77ffffff><font size=10> remote shield boosted to </font><b><color=0xffffffff><font size=10><color=0xFF7FFF1F> Test Pilot Alpha</color></font><font size=10><color=0xFFFEFF6F>[FAKE.]</color></font><font size=10><color=0xFFFFFFFF> - <b>Venture</b> - Medium Remote Shield Booster II`,
			Event{Kind: KindRemoteRepOut, Amount: 533, Resource: "shield", Entity: "Test Pilot Alpha[FAKE.]", EntityIsPlayer: true, Weapon: "Medium Remote Shield Booster II"}, "ffccff66", "RemoteRep.shield.out"},
		{"rep out to structure with a separator in its name", ts + "(combat) 532 remote shield boosted to Fakeville - Test Terminus 0514[FAKE.] - Metenox Moon Drill - Medium Remote Shield Booster II",
			Event{Kind: KindRemoteRepOut, Amount: 532, Resource: "shield", Entity: "Fakeville - Test Terminus 0514[FAKE.]", EntityIsPlayer: true, Weapon: "Medium Remote Shield Booster II"}, "", "RemoteRep.shield.out"},
		{"neut out", ts + "(combat) 66 GJ energy neutralized Starving Testbug - Starving Testbug",
			Event{Kind: KindNeutOut, Amount: 66, Entity: "Starving Testbug", Weapon: "Starving Testbug"}, "", "NeutOut"},
		{"neut in (unverified)", ts + "(combat) 66 GJ energy neutralized by Starving Testbug - Starving Testbug",
			Event{Kind: KindNeutIn, Amount: 66, Entity: "Starving Testbug", Weapon: "Starving Testbug"}, "", "NeutIn.by"},
		{"neut in by colour (real NPC shape)", ts + `(combat) <color=0xffe57f7f><b>153 GJ</b><color=0x77ffffff><font size=10> energy neutralized </font><b><color=0xffffffff>Drainer Test Troop</b><color=0x77ffffff><font size=10> - Drainer Test Troop</font>`,
			Event{Kind: KindNeutIn, Amount: 153, Entity: "Drainer Test Troop", Weapon: "Drainer Test Troop"}, "ffe57f7f", "NeutIn.colour"},
		{"neut other colour is out (unverified)", ts + `(combat) <color=0xff00FFFF><b>153 GJ</b><color=0x77ffffff><font size=10> energy neutralized </font><b><color=0xffffffff>Drainer Test Troop</b><color=0x77ffffff><font size=10> - Drainer Test Troop</font>`,
			Event{Kind: KindNeutOut, Amount: 153, Entity: "Drainer Test Troop", Weapon: "Drainer Test Troop"}, "ff00ffff", "NeutOut"},
		{"nos out (unverified)", ts + "(combat) +30 GJ energy drained from Foo - Small Energy Nosferatu",
			Event{Kind: KindNosOut, Amount: 30, Entity: "Foo", Weapon: "Small Energy Nosferatu"}, "", "NosOut"},
		{"nos in (unverified)", ts + "(combat) -30 GJ energy drained to Foo - Small Energy Nosferatu",
			Event{Kind: KindNosIn, Amount: 30, Entity: "Foo", Weapon: "Small Energy Nosferatu"}, "", "NosIn"},
		{"scram in", ts + "(combat) Warp scramble attempt from Anchoring Testbug to you!",
			Event{Kind: KindEwar, Ewar: "scramble", Direction: Incoming, Entity: "Anchoring Testbug"}, "", "WarpPoint.in"},
		{"disruption in player", ts + "(combat) Warp disruption attempt from Garmur // Pilot FAKE.CO / to you!",
			Event{Kind: KindEwar, Ewar: "disruption", Direction: Incoming, Entity: "Garmur // Pilot FAKE.CO /", EntityIsPlayer: true}, "", "WarpPoint.in"},
		{"scram out", ts + "(combat) Warp scramble attempt from you to Foo Testbug!",
			Event{Kind: KindEwar, Ewar: "scramble", Direction: Outgoing, Entity: "Foo Testbug"}, "", "WarpPoint.out"},
		{"jam in", ts + "(combat) You're jammed by Rook // Pilot FAKE.CO / - Radar ECM II",
			Event{Kind: KindEwar, Ewar: "jam", Direction: Incoming, Entity: "Rook // Pilot FAKE.CO /", EntityIsPlayer: true, Weapon: "Radar ECM II"}, "", "JamIn"},
		{"jam out", ts + "(combat) Garmur // Pilot FAKE.CO / jammed - Radar ECM II",
			Event{Kind: KindEwar, Ewar: "jam", Direction: Outgoing, Entity: "Garmur // Pilot FAKE.CO /", EntityIsPlayer: true, Weapon: "Radar ECM II"}, "", "JamOut"},
		{"jam in, dash form", ts + "(combat) You're jammed by Pilot[FAKE.] - Kitsune - Radar ECM II",
			Event{Kind: KindEwar, Ewar: "jam", Direction: Incoming, Entity: "Pilot[FAKE.]", EntityIsPlayer: true, Weapon: "Radar ECM II"}, "", "JamIn"},
		{"jam out, dash form", ts + "(combat) Pilot[FAKE.] - Anathema jammed - Radar ECM II",
			Event{Kind: KindEwar, Ewar: "jam", Direction: Outgoing, Entity: "Pilot[FAKE.]", EntityIsPlayer: true, Weapon: "Radar ECM II"}, "", "JamOut"},
		{"mining yield", ts + "(mining) You mined <b>63</b> units of <b>Veldspar</b>",
			Event{Kind: KindMiningYield, Amount: 63, Ore: "Veldspar", Category: "mining"}, "", "MiningYield"},
		{"mining crit (real shape)", ts + "(mining) Critical mining success! You mined an additional 21 units of Veldspar",
			Event{Kind: KindMiningYield, Crit: true, Amount: 21, Ore: "Veldspar"}, "", "MiningCrit"},
		{"mining residue", ts + "(mining) Additional 12 units depleted from asteroid as residue",
			Event{Kind: KindMiningResidue, Amount: 12}, "", "MiningResidue"},
		{"mining compress (owner capture 2026-12-14)", ts + "(notify) Successfully compressed Blue Ice into 9 Compressed Blue Ice.",
			Event{Kind: KindMiningCompress, Amount: 9, Ore: "Blue Ice", Category: "notify"}, "", "MiningCompress"},
		{"mining compress, grouped amount", ts + "(notify) Successfully compressed Veldspar into 1 234 Compressed Veldspar.",
			Event{Kind: KindMiningCompress, Amount: 1234, Ore: "Veldspar"}, "", "MiningCompress"},
		{"compress without Compressed product stays a notice", ts + "(notify) Successfully compressed Blue Ice into 9 Blue Ice.",
			Event{Kind: KindNotice, Category: "notify"}, "", ""},
		{"stop hold full", ts + "(notify) Your ORE Strip Miner has completed operations. Ship's cargo hold is full.",
			Event{Kind: KindMiningStop, Stop: HoldFull, Category: "notify", Weapon: "ORE Strip Miner"}, "", "StopHoldFull.cargo"},
		{"stop ore hold full (unverified)", ts + "(notify) Your Miner II has completed operations. Ship's ore hold is full.",
			Event{Kind: KindMiningStop, Stop: HoldFull, Weapon: "Miner II"}, "", "StopHoldFull.orehold"},
		{"stop pale shadow", ts + "(notify) Strip Miner I deactivates as it finds the resource it was harvesting a pale shadow of its former glory.",
			Event{Kind: KindMiningStop, Stop: AsteroidDepleted, Weapon: "Strip Miner I"}, "", "StopDepleted.shadow"},
		{"stop depleted (old wording)", ts + "(notify) The asteroid is depleted",
			Event{Kind: KindMiningStop, Stop: AsteroidDepleted}, "", "StopDepleted.old"},
		{"stop target lost designated", ts + "(notify) Targeting attempt failed as the designated object is no longer present",
			Event{Kind: KindMiningStop, Stop: TargetLost}, "", "StopTargetLost.designated"},
		{"stop target lost, mining module", ts + "(notify) Strip Miner I deactivates as the item it was targeted at is no longer present.",
			Event{Kind: KindMiningStop, Stop: TargetLost, Weapon: "Strip Miner I"}, "", "StopTargetLost.deactivates"},
		{"weapon deactivating is a generic notice", ts + "(notify) Scourge Fury Light Missile deactivates as the item it was targeted at is no longer present.",
			Event{Kind: KindNotice, Category: "notify"}, "", ""},
		{"jump notice", ts + "(None) Jumping from Testsys to Othersys",
			Event{Kind: KindNotice, Notice: NoticeJump, Category: "None"}, "", "Notice.Jump"},
		{"undock notice", ts + "(None) Undocking from Testsys VI - Moon 12 - Test Factory to Testsys solar system.",
			Event{Kind: KindNotice, Notice: NoticeUndock}, "", "Notice.Undock"},
		{"dock notice (unverified)", ts + "(None) Docking request accepted",
			Event{Kind: KindNotice, Notice: NoticeDock}, "", "Notice.Dock"},
		{"crit with grouped units", ts + "(mining) Critical mining success! You mined an additional 1 021 units of Veldspar",
			Event{Kind: KindMiningYield, Crit: true, Amount: 1021, Ore: "Veldspar"}, "", "MiningCrit"},
		{"grouped amount, space", ts + "(combat) 1 234 from Anchoring Testbug - Hits",
			Event{Kind: KindDamageIn, Amount: 1234, Entity: "Anchoring Testbug", Quality: "hits"}, "", "DamageIn.npc"},
		{"grouped amount, comma", ts + "(combat) 1,234 to Foo Testbug - Vespa II - Hits",
			Event{Kind: KindDamageOut, Amount: 1234, Entity: "Foo Testbug", Weapon: "Vespa II", Quality: "hits"}, "", "DamageOut"},
		{"grouped amount, dot and no-break space", ts + "(combat) 1.234 remote armor repaired to Foo - Small Remote Armor Repairer",
			Event{Kind: KindRemoteRepOut, Amount: 1234, Resource: "armor", Entity: "Foo", Weapon: "Small Remote Armor Repairer"}, "", "RemoteRep.armor.out"},
		{"grouped amount, no-break space", ts + "(combat) 12\u00a0345 from Anchoring Testbug - Hits",
			Event{Kind: KindDamageIn, Amount: 12345, Entity: "Anchoring Testbug", Quality: "hits"}, "", "DamageIn.npc"},
		{"npc module with brackets is no ticker", ts + "(combat) 50 from Foo Testbug - Some Module [II] - Hits",
			Event{Kind: KindDamageIn, Amount: 50, Entity: "Foo Testbug", Weapon: "Some Module [II]", Quality: "hits"}, "", "DamageIn.npc"},
		{"capture 1 player damage out, paren form", ts + "(combat) 412 to Test Pilot Charlie[TST.A](Anathema) - Heavy Neutron Blaster II - Hits",
			Event{Kind: KindDamageOut, Amount: 412, Entity: "Test Pilot Charlie[TST.A]", EntityIsPlayer: true, Weapon: "Heavy Neutron Blaster II", Quality: "hits"}, "", "DamageOut"},
		{"capture 1 player damage in, paren form", ts + "(combat) 412 from Test Pilot Charlie[TST.A](Anathema) - Heavy Neutron Blaster II - Hits",
			Event{Kind: KindDamageIn, Amount: 412, Entity: "Test Pilot Charlie[TST.A]", EntityIsPlayer: true, Weapon: "Heavy Neutron Blaster II", Quality: "hits"}, "", "DamageIn.player"},
		{"capture 1 player damage in, dash form gives the same entity", ts + "(combat) 412 from Test Pilot Charlie[TST.A] - Anathema - Heavy Neutron Blaster II - Hits",
			Event{Kind: KindDamageIn, Amount: 412, Entity: "Test Pilot Charlie[TST.A]", EntityIsPlayer: true, Weapon: "Heavy Neutron Blaster II", Quality: "hits"}, "", "DamageIn.player"},
		{"capture 2 nos out", ts + "(combat) +0 GJ energy drained from Test Pilot Delta[TST2] - Anathema - Medium Energy Nosferatu II",
			Event{Kind: KindNosOut, Entity: "Test Pilot Delta[TST2]", EntityIsPlayer: true, Weapon: "Medium Energy Nosferatu II"}, "", "NosOut"},
		{"capture 2 nos in", ts + "(combat) -35 GJ energy drained to Test Pilot Delta[TST2] - Anathema - Medium Energy Nosferatu II",
			Event{Kind: KindNosIn, Amount: 35, Entity: "Test Pilot Delta[TST2]", EntityIsPlayer: true, Weapon: "Medium Energy Nosferatu II"}, "", "NosIn"},
		{"capture 3 scramble out to a player", ts + "(combat) Warp scramble attempt from you to Test Pilot Delta[TST2] - Anathema",
			Event{Kind: KindEwar, Ewar: "scramble", Direction: Outgoing, Entity: "Test Pilot Delta[TST2]", EntityIsPlayer: true}, "", "WarpPoint.out"},
		{"capture 3 scramble in from a player", ts + "(combat) Warp scramble attempt from Test Pilot Delta[TST2] - Anathema to you!",
			Event{Kind: KindEwar, Ewar: "scramble", Direction: Incoming, Entity: "Test Pilot Delta[TST2]", EntityIsPlayer: true}, "", "WarpPoint.in"},
		{"capture 4 shield rep out", ts + "(combat) 35 remote shield boosted to Test Pilot Charlie[TST] - Osprey - Small Remote Shield Booster I",
			Event{Kind: KindRemoteRepOut, Amount: 35, Resource: "shield", Entity: "Test Pilot Charlie[TST]", EntityIsPlayer: true, Weapon: "Small Remote Shield Booster I"}, "", "RemoteRep.shield.out"},
		{"capture 4 armor rep out", ts + "(combat) 12 remote armor repaired to Test Pilot Charlie[TST] - Osprey - Small Ancillary Remote Armor Repairer",
			Event{Kind: KindRemoteRepOut, Amount: 12, Resource: "armor", Entity: "Test Pilot Charlie[TST]", EntityIsPlayer: true, Weapon: "Small Ancillary Remote Armor Repairer"}, "", "RemoteRep.armor.out"},
		{"capture 4 shield rep in", ts + "(combat) 35 remote shield boosted by Test Pilot Delta[TST2] - Osprey - Small Remote Shield Booster I",
			Event{Kind: KindRemoteRepIn, Amount: 35, Resource: "shield", Entity: "Test Pilot Delta[TST2]", EntityIsPlayer: true, Weapon: "Small Remote Shield Booster I"}, "", "RemoteRep.in.shield"},
		{"capture 4 armor rep in", ts + "(combat) 12 remote armor repaired by Test Pilot Delta[TST2] - Osprey - Small Ancillary Remote Armor Repairer",
			Event{Kind: KindRemoteRepIn, Amount: 12, Resource: "armor", Entity: "Test Pilot Delta[TST2]", EntityIsPlayer: true, Weapon: "Small Ancillary Remote Armor Repairer"}, "", "RemoteRep.in.armor"},
		{"capture 4 shield rep in, amount 0", ts + "(combat) 0 remote shield boosted by Test Pilot Delta[TST2] - Osprey - Small Remote Shield Booster I",
			Event{Kind: KindRemoteRepIn, Amount: 0, Resource: "shield", Entity: "Test Pilot Delta[TST2]", EntityIsPlayer: true, Weapon: "Small Remote Shield Booster I"}, "", "RemoteRep.in.shield"},
		{"rep in hull (unverified)", ts + "(combat) 30 remote hull repaired by Foo - Small Remote Hull Repairer",
			Event{Kind: KindRemoteRepIn, Amount: 30, Resource: "hull", Entity: "Foo", Weapon: "Small Remote Hull Repairer"}, "", "RemoteRep.in.hull"},
		{"rep in capacitor (unverified)", ts + "(combat) 25 remote capacitor transmitted by Foo - Small Remote Capacitor Transmitter",
			Event{Kind: KindRemoteRepIn, Amount: 25, Resource: "capacitor", Entity: "Foo", Weapon: "Small Remote Capacitor Transmitter"}, "", "RemoteRep.in.capacitor"},
		{"unknown combat", ts + "(combat) Never seen before",
			Event{Kind: KindUnknown, Category: "combat"}, "", ""},
		{"unknown notify is notice", ts + "(notify) Target is invulnerable",
			Event{Kind: KindNotice, Category: "notify"}, "", ""},
		{"no category", ts + "Something odd", Event{Kind: KindUnknown}, "", ""},
	}
}

func TestParse(t *testing.T) {
	p := NewEnglishParser()
	for _, tc := range parseCases() {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := p.Parse(tc.line)
			require.True(t, ok)
			require.Equal(t, tc.want.Kind, got.Kind)
			require.Equal(t, tc.want.Amount, got.Amount)
			require.Equal(t, tc.want.Entity, got.Entity)
			require.Equal(t, tc.want.EntityIsPlayer, got.EntityIsPlayer)
			require.Equal(t, tc.want.Weapon, got.Weapon)
			require.Equal(t, tc.want.Quality, got.Quality)
			require.Equal(t, tc.want.Resource, got.Resource)
			require.Equal(t, tc.want.Ore, got.Ore)
			require.Equal(t, tc.want.Crit, got.Crit)
			require.Equal(t, tc.want.Stop, got.Stop)
			require.Equal(t, tc.want.Notice, got.Notice)
			require.Equal(t, tc.want.Ewar, got.Ewar)
			require.Equal(t, tc.want.Direction, got.Direction)
			require.Equal(t, tc.color, got.Color)
			require.Equal(t, tc.phrase, got.Phrase)
			if tc.want.Category != "" {
				require.Equal(t, tc.want.Category, got.Category)
			}
			require.Equal(t, tc.line, got.Raw)
		})
	}
}

type directionCase struct {
	name     string
	line     string
	listener string
	kind     Kind
	ewar     string
	dir      Direction
	entity   string
	isPlayer bool
	phrase   string
}

func directionCases() []directionCase {
	const ts = testTS
	return []directionCase{
		{"scram names the listener", ts + "(combat) Warp scramble attempt from Elite Test Crusader to Test Pilot Alpha[FAKE.] - Venture!", "Test Pilot Alpha", KindEwar, "scramble", Incoming, "Elite Test Crusader", false, "WarpPoint.in"},
		{"disruption from the listener", ts + "(combat) Warp disruption attempt from Test Pilot Alpha[FAKE.] - Retribution to Test Pirate[BAD.] - Rifter", "test pilot alpha ", KindEwar, "disruption", Outgoing, "Test Pirate[BAD.]", true, "WarpPoint.out"},
		{"between two others: no direction", ts + "(combat) Warp scramble attempt from Elite Test Crusader to Someone Else[X] - Rifter!", "Test Pilot Alpha", KindEwar, "scramble", "", "", false, ""},
		{"no listener: 'you' still works", ts + "(combat) Warp scramble attempt from Anchoring Testbug to you!", "", KindEwar, "scramble", Incoming, "Anchoring Testbug", false, "WarpPoint.in"},
	}
}

func TestParseAsDirection(t *testing.T) {
	p := NewEnglishParser()
	for _, tc := range directionCases() {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := p.ParseAs(tc.line, tc.listener)
			require.True(t, ok)
			require.Equal(t, tc.kind, got.Kind)
			require.Equal(t, tc.ewar, got.Ewar)
			require.Equal(t, tc.dir, got.Direction)
			require.Equal(t, tc.entity, got.Entity)
			require.Equal(t, tc.isPlayer, got.EntityIsPlayer)
			require.Equal(t, tc.phrase, got.Phrase)
		})
	}
}

func TestParseTimeAndNonEvents(t *testing.T) {
	p := NewEnglishParser()
	ev, ok := p.Parse("\uFEFF[ 2026.08.28 16:23:51 ] (combat) 1 from X - Hits\r")
	require.True(t, ok)
	require.Equal(t, time.Date(2026, 8, 28, 16, 23, 51, 0, time.UTC), ev.Time)
	require.Equal(t, time.UTC, ev.Time.Location())

	for _, l := range []string{"", "  Gamelog", "  Listener: Foo", "-----------", "[ 2026.13.99 99:99:99 ] (combat) x"} {
		_, ok := p.Parse(l)
		require.False(t, ok, l)
	}
}

func TestStripTagsUnbalanced(t *testing.T) {
	require.Equal(t, "36 from Foo - Hits", StripTags("<color=0xffcc0000><b>36</b> <color=0x77ffffff><font size=10>from</font> <b>Foo</b><font size=10><color=0x77ffffff> - Hits"))
}

func TestPlayerHeuristic(t *testing.T) {
	p := NewEnglishParser()
	ev, _ := p.Parse("[ 2026.08.28 16:23:51 ] (combat) 5 from Foo[FAKE](Rifter) - Hits")
	require.True(t, ev.EntityIsPlayer)
	ev, _ = p.Parse("[ 2026.08.28 16:23:51 ] (combat) 5 from Anchoring Testbug - Hits")
	require.False(t, ev.EntityIsPlayer)
}

// The real outgoing scramble line ends in a space (the line is trimmed before it is matched).
func TestScrambleOutTrailingSpace(t *testing.T) {
	ev, ok := NewEnglishParser().Parse("[ 2026.08.28 16:23:51 ] (combat) Warp scramble attempt from you to Test Pilot Delta[TST2] - Anathema \r")
	require.True(t, ok)
	require.Equal(t, KindEwar, ev.Kind)
	require.Equal(t, Outgoing, ev.Direction)
	require.Equal(t, "Test Pilot Delta[TST2]", ev.Entity)
	require.True(t, ev.EntityIsPlayer)
}
