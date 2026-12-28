package gamelog

import (
	"testing"

	"github.com/stretchr/testify/require"
)

// The Abyss Overlay (plugins/abyss) names the Drifter NPCs "Karybdis Tyrannos" and "Scylla Tyrannos". Both log forms reach the plugin: the plain
// name, and the name with a corporation marker, which this parser reports as a player. The plugin keeps the two names only; this test pins what
// the parser hands over for both forms and for a name that is only similar.
func TestParseDrifterNameForms(t *testing.T) {
	p := NewEnglishParser()
	for _, tc := range []struct {
		name, line, entity string
		player             bool
		kind               Kind
	}{
		{"plain damage in", testTS + "(combat) 120 from Karybdis Tyrannos - Hits", "Karybdis Tyrannos", false, KindDamageIn},
		{"marked damage in", testTS + "(combat) 120 from Karybdis Tyrannos[ABC] - Hits", "Karybdis Tyrannos[ABC]", true, KindDamageIn},
		{"marked with ship", testTS + "(combat) 120 from Karybdis Tyrannos[ABC](Ship) - Hits", "Karybdis Tyrannos[ABC]", true, KindDamageIn},
		{"plain miss in", testTS + "(combat) Scylla Tyrannos misses you completely", "Scylla Tyrannos", false, KindMissIn},
		{"marked miss in", testTS + "(combat) Scylla Tyrannos[ABC] misses you completely", "Scylla Tyrannos[ABC]", true, KindMissIn},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := p.Parse(tc.line)
			require.True(t, ok)
			require.Equal(t, tc.kind, got.Kind)
			require.Equal(t, tc.entity, got.Entity)
			require.Equal(t, tc.player, got.EntityIsPlayer)
		})
	}
}
