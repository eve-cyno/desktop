package x11

import (
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

func TestClassify(t *testing.T) {
	cases := []struct {
		name                    string
		class, instance, title  string
		extra                   []string
		wantKind, wantCharacter string
		wantExtra               string
		wantOK                  bool
	}{
		{"client by class", "steam_app_8500", "", "EVE - Pilot One", nil, "client", "Pilot One", "", true},
		{"login by instance, upper case", "", "STEAM_APP_8500", "EVE", nil, "login", "", "", true},
		{"launcher is not listed", "steam_app_8500", "", "EVE Launcher", nil, "", "", "", false},
		{"other app with an EVE title", "firefox", "", "EVE - x", nil, "", "", "", false},
		{"exefile.exe instance", "", "exefile.exe", "EVE - A", nil, "client", "A", "", true},
		{"extra class", "obs", "", "anything", []string{"obs"}, "other", "", "obs", true},
		{"extra instance, case-insensitive", "x", "OBS", "anything", []string{"obs"}, "other", "", "obs", true},
		{"extra as the user wrote it", "obs", "obs", "anything", []string{"discord", "OBS"}, "other", "", "OBS", true},
		{"first matching entry in the user's order", "firefox", "Navigator", "anything", []string{"navigator", "Firefox"}, "other", "", "navigator", true},
		{"EVE class wins over extra", "steam_app_8500", "", "EVE - A", []string{"steam_app_8500"}, "client", "A", "", true},
		// EVE windows carry no extra entry, even when the other half of their WM_CLASS is in the list.
		{"client with an extra instance carries none", "steam_app_8500", "obs", "EVE - A", []string{"obs"}, "client", "A", "", true},
		{"login with an extra class carries none", "obs", "exefile.exe", "EVE", []string{"obs"}, "login", "", "", true},
		{"EVE launcher with an extra instance is not listed", "steam_app_8500", "obs", "EVE Launcher", []string{"obs"}, "", "", "", false},
	}
	for _, c := range cases {
		m, ok := Classify(c.class, c.instance, c.title, c.extra)
		require.Equal(t, c.wantOK, ok, c.name)
		require.Equal(t, c.wantKind, m.Kind, c.name)
		require.Equal(t, c.wantCharacter, m.Character, c.name)
		require.Equal(t, c.wantExtra, m.Extra, c.name)
	}
}

func TestClassifyImage(t *testing.T) {
	m, ok := ClassifyImage(`C:\Games\EVE\bin64\ExeFile.exe`, "EVE - A", nil)
	require.True(t, ok)
	require.Equal(t, Match{Kind: "client", Character: "A"}, m)

	_, ok = ClassifyImage(`C:\app\electron.exe`, "EVE - A", nil)
	require.False(t, ok)

	// The entry comes back as the user wrote it: without ".exe", with it, in another case.
	for _, entry := range []string{"obs64", "obs64.exe", "OBS64.EXE", "Obs64"} {
		m, ok = ClassifyImage(`C:\Program Files\obs\obs64.exe`, "Scene", []string{"discord", entry})
		require.True(t, ok, entry)
		require.Equal(t, Match{Kind: "other", Extra: entry}, m, entry)
	}

	// EVE windows carry none, whatever the list holds.
	m, ok = ClassifyImage(`C:\Games\EVE\bin64\exefile.exe`, "EVE", []string{"obs64", "exefile"})
	require.True(t, ok)
	require.Equal(t, Match{Kind: "login"}, m)
	m, ok = ClassifyImage(`C:\Games\EVE\bin64\exefile.exe`, "EVE - A", []string{"exefile"})
	require.True(t, ok)
	require.Equal(t, Match{Kind: "client", Character: "A"}, m)

	_, ok = ClassifyImage(`C:\Program Files\obs\obs64.exe`, "Scene", []string{"obs"})
	require.False(t, ok)
}

func TestValidExtra(t *testing.T) {
	require.NoError(t, ValidExtra(nil))
	require.NoError(t, ValidExtra([]string{"obs"}))
	require.Equal(t, apperr.BadParams, apperr.CodeOf(ValidExtra(make([]string, 9))))
	require.Equal(t, apperr.BadParams, apperr.CodeOf(ValidExtra([]string{"steam_app_8500"})))
	require.Equal(t, apperr.BadParams, apperr.CodeOf(ValidExtra([]string{"EXEFILE.EXE"})))
	require.Equal(t, apperr.BadParams, apperr.CodeOf(ValidExtra([]string{"a b"})))
	require.Equal(t, apperr.BadParams, apperr.CodeOf(ValidExtra([]string{""})))
}

func TestChanged(t *testing.T) {
	a := Snapshot{Windows: []Window{{ID: 1, X: 5}, {ID: 2}}, Active: 1}
	reordered := Snapshot{Windows: []Window{{ID: 2}, {ID: 1, X: 5}}, Active: 1}
	require.False(t, Changed(a, reordered))
	require.True(t, Changed(a, Snapshot{Windows: reordered.Windows, Active: 2}))
	require.True(t, Changed(a, Snapshot{Windows: []Window{{ID: 1, X: 6}, {ID: 2}}, Active: 1}))
	require.True(t, Changed(a, Snapshot{Windows: []Window{{ID: 1, X: 5}, {ID: 2, Minimized: true}}, Active: 1}))
	require.True(t, Changed(a, Snapshot{Windows: []Window{{ID: 1, X: 5}}, Active: 1}))
	// Changed must not reorder its arguments.
	require.Equal(t, uint64(1), a.Windows[0].ID)
}

func TestFormatWindowLineHasNoName(t *testing.T) {
	line := FormatWindowLine(Window{ID: 77, Kind: "client", Character: "Pilot One", Title: "EVE - Pilot One", X: 10, Y: 20, W: 800, H: 600})
	require.Equal(t, "77\tclient\t800x600+10+20", line)
	require.NotContains(t, line, "Pilot One")
	require.NotContains(t, line, "EVE - ")
}

func TestPublicTitle(t *testing.T) {
	require.Equal(t, "EVE - A", PublicTitle("client", "EVE - A"))
	require.Equal(t, "EVE", PublicTitle("login", "EVE"))
	require.Empty(t, PublicTitle("other", "secret document.txt"))
}

func TestEVETitle(t *testing.T) {
	require.True(t, EVETitle("EVE"))
	require.True(t, EVETitle("EVE - Pilot One"))
	require.False(t, EVETitle("EVE Launcher"))
	require.False(t, EVETitle(""))
}

func TestClassMatches(t *testing.T) {
	require.True(t, ClassMatches("steam_app_8500", "", nil))
	require.True(t, ClassMatches("x", "EXEFILE.EXE", nil))
	require.True(t, ClassMatches("obs", "", []string{"obs"}))
	require.False(t, ClassMatches("firefox", "Navigator", []string{"obs"}))
	require.True(t, IsEVEClass("Steam_App_8500"))
	require.False(t, IsEVEClass(""))
}
