package broker

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"testing"

	"github.com/eve-cyno/desktop/cynod/internal/config"
	"github.com/stretchr/testify/require"
)

var scopeRE = regexp.MustCompile(`^esi[-.][a-z0-9_.:-]+$`)

func TestRoutes_Invariants(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "host", "src", "schemas", "esi-scopes.json"))
	require.NoError(t, err)
	var lists struct {
		Version           string
		Standard, AllRead []string
		Registered        []string
	}
	require.NoError(t, json.Unmarshal(raw, &lists))
	require.NotEmpty(t, lists.Version)
	src, err := os.ReadFile("routes_gen.go")
	require.NoError(t, err)
	require.Contains(t, string(src), "document version "+lists.Version+", SHA-256 ", "routes_gen.go and esi-scopes.json come from different runs")

	require.NotEmpty(t, generatedRoutes)
	seen := map[string]bool{}
	for i, r := range generatedRoutes {
		require.Equal(t, "GET", r.Method)
		key := r.Method + " " + r.Template
		require.False(t, seen[key], "duplicate %s", key)
		seen[key] = true
		if i > 0 {
			require.Less(t, generatedRoutes[i-1].Template, r.Template, "routes are sorted by template")
		}
		require.Regexp(t, scopeRE, r.Scope, r.Template)
		require.Contains(t, lists.Registered, r.Scope, "a route needs a scope the app does not register: %s", r.Template)
	}

	// the seven UUID-parameter routes of the 2026-08-18 document must carry their UUID segments
	uuidRoutes := 0
	for _, r := range generatedRoutes {
		for _, n := range r.UUIDParams {
			require.Contains(t, r.Template, "{"+n+"}")
			uuidRoutes++
		}
	}
	require.GreaterOrEqual(t, uuidRoutes, 7)

	for name, l := range map[string][]string{"standard": lists.Standard, "allRead": lists.AllRead, "registered": lists.Registered} {
		require.True(t, slices.IsSorted(l), "%s is sorted", name)
		for _, s := range l {
			require.Regexp(t, scopeRE, s, name)
		}
	}
	require.Len(t, config.Scopes(), 11)
	for _, s := range config.Scopes() {
		require.Contains(t, lists.Standard, s)
		require.Contains(t, lists.AllRead, s)
	}
	require.Len(t, lists.Standard, 11)
	for _, s := range lists.AllRead {
		require.Contains(t, lists.Registered, s)
	}
	for _, s := range []string{"esi-fittings.write_fittings.v1", "esi-ui.open_window.v1", "esi-ui.write_waypoint.v1"} {
		require.Contains(t, lists.Registered, s)
		require.NotContains(t, lists.AllRead, s)
	}
}
