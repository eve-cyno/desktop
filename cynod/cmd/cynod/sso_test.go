package main

import (
	"bytes"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/vault"
)

// The operator command line is the one place a character name is printed.
func TestSsoListShowsReauth(t *testing.T) {
	var b bytes.Buffer
	ssoList(&b, []vault.Character{
		{ID: 1, Name: "Pilot One", Scopes: []string{"a"}, RefreshedAt: time.Unix(0, 0).UTC()},
		{ID: 2, Name: "Ąśka Test", Scopes: []string{"a", "b"}, RefreshedAt: time.Unix(0, 0).UTC(), NeedsReauth: true},
	})
	lines := bytes.Split(bytes.TrimSpace(b.Bytes()), []byte("\n"))
	require.Len(t, lines, 2)
	require.NotContains(t, string(lines[0]), "needsReauth")
	require.Contains(t, string(lines[1]), "needsReauth")
	require.Contains(t, string(lines[1]), "Ąśka Test", "the operator command line prints names")
}
