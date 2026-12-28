package x11

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

func TestCharacterFromTitle(t *testing.T) {
	for title, want := range map[string]string{
		"EVE - Pilot One":   "Pilot One",
		"EVE - Ąśka Test":   "Ąśka Test",
		"EVE":               "",
		"EVE - ":            "",
		"EVE-Cyno":          "",
		"Firefox — EVE - x": "",
	} {
		require.Equal(t, want, CharacterFromTitle(title), title)
	}
}

// The wire shape the host reads: "extra" only on an "other" window that carries one, and that window's title stays empty.
func TestWindowJSONExtra(t *testing.T) {
	other, err := json.Marshal(Window{ID: 3, Kind: "other", Title: PublicTitle("other", "secret.txt"), Extra: "obs"})
	require.NoError(t, err)
	require.Contains(t, string(other), `"extra":"obs"`)
	require.Contains(t, string(other), `"title":""`)
	require.NotContains(t, string(other), "secret")

	client, err := json.Marshal(Window{ID: 4, Kind: "client", Title: "EVE - A", Character: "A"})
	require.NoError(t, err)
	require.NotContains(t, string(client), `"extra"`)
}

func TestCheckListed(t *testing.T) {
	list := []Window{{ID: 10}, {ID: 0xFFFFFFFF}}
	require.NoError(t, CheckListed(10, list))
	require.NoError(t, CheckListed(0xFFFFFFFF, list))
	require.Equal(t, apperr.NotPermitted, apperr.CodeOf(CheckListed(11, list)))
	require.Equal(t, apperr.NotPermitted, apperr.CodeOf(CheckListed(10, nil)))
	require.Equal(t, apperr.BadParams, apperr.CodeOf(CheckListed(0x100000000, []Window{{ID: 0x100000000}})))
}
