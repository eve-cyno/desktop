package broker

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

func waypoint(p WaypointParams) WaypointParams {
	p.PluginID, p.PluginVersion = "dev.example.a", "1.2.3"
	if p.CharacterID == 0 {
		p.CharacterID = 90000001
	}
	if p.DestinationID == 0 {
		p.DestinationID = 30000142
	}
	return p
}

func codeOf(t *testing.T, err error) string {
	t.Helper()
	var e *apperr.Error
	require.True(t, errors.As(err, &e), "%v", err)
	return e.Code
}

func TestSetWaypoint_Request(t *testing.T) {
	var mu sync.Mutex
	var seen []*http.Request
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		seen = append(seen, r)
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srv.Close()
	b, err := New(fakeTokens{scopes: []string{WaypointScope}}, srv.URL)
	require.NoError(t, err)

	require.NoError(t, b.SetWaypoint(context.Background(), waypoint(WaypointParams{AddToBeginning: true}), []string{WaypointScope}))
	require.NoError(t, b.SetWaypoint(context.Background(), waypoint(WaypointParams{}), []string{WaypointScope}))

	require.Len(t, seen, 2, "no cache: each call is a request")
	r := seen[0]
	require.Equal(t, http.MethodPost, r.Method)
	require.Equal(t, "/ui/autopilot/waypoint", r.URL.Path, "no trailing slash")
	require.Equal(t, "30000142", r.URL.Query().Get("destination_id"))
	require.Equal(t, "false", r.URL.Query().Get("clear_other_waypoints"), "all three are required")
	require.Equal(t, "true", r.URL.Query().Get("add_to_beginning"))
	require.Equal(t, "Bearer access-token", r.Header.Get("Authorization"))
	require.Contains(t, r.Header.Get("User-Agent"), "plugin/dev.example.a@1.2.3")
	require.Equal(t, "false", seen[1].URL.Query().Get("add_to_beginning"))
}

func TestSetWaypoint_ScopeFromTheBroker(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srv.Close()

	b, err := New(noTokens{t}, srv.URL)
	require.NoError(t, err)
	err = b.SetWaypoint(context.Background(), waypoint(WaypointParams{}), []string{"esi-location.read_location.v1"})
	require.Equal(t, apperr.ScopeMissing, codeOf(t, err), "not in the manifest: no token is asked for")

	b, err = New(fakeTokens{scopes: []string{"esi-location.read_location.v1"}}, srv.URL)
	require.NoError(t, err)
	err = b.SetWaypoint(context.Background(), waypoint(WaypointParams{}), []string{WaypointScope})
	require.Equal(t, apperr.ScopeMissing, codeOf(t, err), "not on the token")
	require.Contains(t, err.Error(), "re-authorise")
	require.Zero(t, hits.Load())
}

func TestSetWaypoint_BadParams(t *testing.T) {
	b, err := New(noTokens{t}, "http://127.0.0.1:1")
	require.NoError(t, err)
	for _, p := range []WaypointParams{
		{PluginID: "BAD ID", PluginVersion: "1.2.3", CharacterID: 1, DestinationID: 1},
		{PluginID: "dev.example.a", PluginVersion: "no pe", CharacterID: 1, DestinationID: 1},
		{PluginID: "dev.example.a", PluginVersion: "1.2.3", CharacterID: 1, DestinationID: -1},
		{PluginID: "dev.example.a", PluginVersion: "1.2.3", CharacterID: -1, DestinationID: 1},
		{PluginID: "dev.example.a", PluginVersion: "1.2.3", CharacterID: 1, DestinationID: 1, CompatDate: "x"},
	} {
		require.Equal(t, apperr.BadParams, codeOf(t, b.SetWaypoint(context.Background(), p, []string{WaypointScope})), "%+v", p)
	}
}

func TestSetWaypoint_OneThrottleIsRetried(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if hits.Add(1) == 1 {
			w.Header().Set("Retry-After", "1")
			w.WriteHeader(420)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srv.Close()
	b, err := New(fakeTokens{scopes: []string{WaypointScope}}, srv.URL)
	require.NoError(t, err)
	require.NoError(t, b.SetWaypoint(context.Background(), waypoint(WaypointParams{}), []string{WaypointScope}))
	require.EqualValues(t, 2, hits.Load())
}

func TestSetWaypoint_RefusedByESI(t *testing.T) {
	for status, want := range map[int]string{
		http.StatusForbidden:           apperr.ScopeMissing,
		http.StatusUnauthorized:        apperr.ScopeMissing,
		http.StatusInternalServerError: apperr.Internal,
	} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(status)
			_, _ = w.Write([]byte(`{"error":"secret detail"}`))
		}))
		b, err := New(fakeTokens{scopes: []string{WaypointScope}}, srv.URL)
		require.NoError(t, err)
		err = b.SetWaypoint(context.Background(), waypoint(WaypointParams{}), []string{WaypointScope})
		srv.Close()
		require.Equal(t, want, codeOf(t, err), "%d", status)
		require.NotContains(t, err.Error(), "secret detail")
		require.NotContains(t, err.Error(), "90000001")
	}
}
