package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
	"github.com/eve-cyno/desktop/cynod/internal/broker"
	"github.com/eve-cyno/desktop/cynod/internal/vault"
)

const scopeOnline = "esi-location.read_online.v1"

type fixedTokens struct{}

func (fixedTokens) AccessToken(context.Context, int64) (string, []string, error) {
	return "tok", []string{scopeOnline}, nil
}

// esiRig serves cynod over a fake ESI whose answers are fresh for an hour; hit(path) counts the requests that reached it.
type esiRig struct {
	*rig
	mu   sync.Mutex
	hits map[string]int
}

func (e *esiRig) hit(path string) int { e.mu.Lock(); defer e.mu.Unlock(); return e.hits[path] }

func startESIRig(t *testing.T) *esiRig {
	return startESIRigWith(t, vault.NewMemorySecrets(), t.TempDir())
}

// startESIRigWith serves over kc with dir as the data directory (a test may seed characters.json first).
func startESIRigWith(t *testing.T, kc vault.Secrets, dir string) *esiRig {
	e := &esiRig{hits: map[string]int{}}
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		e.mu.Lock()
		e.hits[r.URL.Path]++
		e.mu.Unlock()
		w.Header().Set("Expires", time.Now().Add(time.Hour).UTC().Format(http.TimeFormat))
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	t.Cleanup(up.Close)
	d := deps(kc)
	d.newBroker = func(_ broker.TokenSource, opts ...broker.Option) (*broker.Broker, error) {
		return broker.New(fixedTokens{}, up.URL, opts...)
	}
	e.rig = startServeIn(t, d, dir)
	return e
}

func (e *esiRig) get(plugin string, char int64) {
	e.t.Helper()
	path := "/status"
	if char != 0 {
		path = "/characters/" + itoa(char) + "/online"
	}
	res := e.call("esi.get", map[string]any{"characterId": char, "path": path, "pluginId": plugin, "pluginVersion": "1.0.0",
		"granted": []string{scopeOnline}})
	require.NotContains(e.t, res, "error", "%v", res["error"])
}

func itoa(n int64) string { return strconv.FormatInt(n, 10) }

func TestEsiForget_Characters(t *testing.T) {
	e := startESIRig(t)
	for _, pl := range []string{"dev.example.a", "dev.example.b"} {
		e.get(pl, 1)
		e.get(pl, 2)
	}
	e.get("dev.example.a", 0)
	require.Equal(t, 4, e.hit("/characters/1/online")+e.hit("/characters/2/online"))

	require.Equal(t, true, e.call("esi.forget", map[string]any{"pluginId": "dev.example.a", "characterIds": []int64{1}})["result"])
	before := e.hit("/characters/1/online")
	e.get("dev.example.a", 2)
	e.get("dev.example.a", 0)
	e.get("dev.example.b", 1)
	e.get("dev.example.b", 2)
	require.Equal(t, before, e.hit("/characters/1/online"), "everything else stayed cached")
	require.Equal(t, 2, e.hit("/characters/2/online"))
	e.get("dev.example.a", 1)
	require.Equal(t, before+1, e.hit("/characters/1/online"), "only that scope in that partition was forgotten")
}

func TestEsiForget_WholePartition(t *testing.T) {
	for name, params := range map[string]map[string]any{
		"absent": {"pluginId": "dev.example.a"},
		"empty":  {"pluginId": "dev.example.a", "characterIds": []int64{}},
		"null":   {"pluginId": "dev.example.a", "characterIds": nil},
	} {
		t.Run(name, func(t *testing.T) {
			e := startESIRig(t)
			e.get("dev.example.a", 1)
			e.get("dev.example.a", 0)
			e.get("dev.example.b", 1)
			require.Equal(t, true, e.call("esi.forget", params)["result"])
			e.get("dev.example.a", 1)
			e.get("dev.example.a", 0)
			e.get("dev.example.b", 1)
			require.Equal(t, 3, e.hit("/characters/1/online"), "plugin a refetched, plugin b did not")
			require.Equal(t, 2, e.hit("/status"))
		})
	}
}

// mode "characters": every character's answers of the plugin go, its public ones (and other plugins') stay.
func TestEsiForget_CharactersMode(t *testing.T) {
	for name, params := range map[string]map[string]any{
		"mode":             {"pluginId": "dev.example.a", "mode": "characters"},
		"mode, empty list": {"pluginId": "dev.example.a", "mode": "characters", "characterIds": []int64{}},
	} {
		t.Run(name, func(t *testing.T) {
			e := startESIRig(t)
			e.get("dev.example.a", 1)
			e.get("dev.example.a", 2)
			e.get("dev.example.a", 0)
			e.get("dev.example.b", 1)
			require.Equal(t, true, e.call("esi.forget", params)["result"])
			e.get("dev.example.a", 0)
			e.get("dev.example.b", 1)
			require.Equal(t, 1, e.hit("/status"), "the public answer stayed cached")
			require.Equal(t, 2, e.hit("/characters/1/online"), "and the other plugin's")
			e.get("dev.example.a", 1)
			e.get("dev.example.a", 2)
			require.Equal(t, 3, e.hit("/characters/1/online"), "the characters were forgotten")
			require.Equal(t, 2, e.hit("/characters/2/online"))
		})
	}
}

func TestEsiForget_BadParams(t *testing.T) {
	e := startESIRig(t)
	for name, params := range map[string]any{
		"no params":      nil,
		"empty id":       map[string]any{"pluginId": ""},
		"number id":      map[string]any{"pluginId": 5},
		"zero character": map[string]any{"pluginId": "dev.example.a", "characterIds": []int64{0}},
		"negative":       map[string]any{"pluginId": "dev.example.a", "characterIds": []int64{1, -3}},
		"string id":      map[string]any{"pluginId": "dev.example.a", "characterIds": []any{"1"}},
		"fraction":       map[string]any{"pluginId": "dev.example.a", "characterIds": []any{1.5}},
		"not an array":   map[string]any{"pluginId": "dev.example.a", "characterIds": 7},
		"unknown mode":   map[string]any{"pluginId": "dev.example.a", "mode": "public"},
		"mode number":    map[string]any{"pluginId": "dev.example.a", "mode": 1},
		"mode and ids":   map[string]any{"pluginId": "dev.example.a", "mode": "characters", "characterIds": []int64{1}},
	} {
		require.Equal(t, apperr.BadParams, errCode(e.call("esi.forget", params)), name)
	}
	for name, params := range map[string]any{
		"no params":    nil,
		"missing":      map[string]any{},
		"null":         map[string]any{"pluginIds": nil},
		"not strings":  map[string]any{"pluginIds": []any{1}},
		"empty string": map[string]any{"pluginIds": []string{"dev.example.a", ""}},
		"not an array": map[string]any{"pluginIds": "dev.example.a"},
	} {
		require.Equal(t, apperr.BadParams, errCode(e.call("esi.keepPartitions", params)), name)
	}
}

func TestEsiKeepPartitions(t *testing.T) {
	e := startESIRig(t)
	for _, pl := range []string{"dev.example.a", "dev.example.b", "dev.example.c"} {
		e.get(pl, 0)
	}
	res := e.call("esi.keepPartitions", map[string]any{"pluginIds": []string{"dev.example.a"}})
	require.Equal(t, map[string]any{"removed": float64(2)}, res["result"])
	e.get("dev.example.a", 0)
	require.Equal(t, 3, e.hit("/status"))
	e.get("dev.example.b", 0)
	require.Equal(t, 4, e.hit("/status"))
	res = e.call("esi.keepPartitions", map[string]any{"pluginIds": []string{}})
	require.Equal(t, map[string]any{"removed": float64(2)}, res["result"], "an empty list drops every plugin")
}

func TestEsiForget_UnsupportedWithoutBroker(t *testing.T) {
	d := deps(vault.NewMemorySecrets())
	d.newBroker = func(broker.TokenSource, ...broker.Option) (*broker.Broker, error) { return nil, context.Canceled }
	r := startServe(t, d)
	require.Equal(t, apperr.Unsupported, errCode(r.call("esi.forget", map[string]any{"pluginId": "dev.example.a"})))
	require.Equal(t, apperr.Unsupported, errCode(r.call("esi.keepPartitions", map[string]any{"pluginIds": []string{}})))
}

// vault.remove forgets the character's cached ESI answers in every partition; its own result stays.
func TestVaultRemove_ForgetsCharacter(t *testing.T) {
	e := startESIRig(t)
	e.waitState("")
	for _, pl := range []string{"dev.example.a", "dev.example.b"} {
		e.get(pl, 1)
		e.get(pl, 2)
	}
	require.Equal(t, 2, e.hit("/characters/1/online"))
	// The test vault holds no character, so Remove answers its usual error; the cached answers of a character the vault
	// does not hold go regardless (they belong to nobody).
	res := e.call("vault.remove", map[string]any{"characterId": 1})
	require.Equal(t, apperr.UnknownCharacter, errCode(res), "the vault's own answer is unchanged")
	for _, pl := range []string{"dev.example.a", "dev.example.b"} {
		e.get(pl, 1)
		e.get(pl, 2)
	}
	require.Equal(t, 4, e.hit("/characters/1/online"), "character 1 is refetched in both partitions")
	require.Equal(t, 2, e.hit("/characters/2/online"), "character 2 is not")
}

// noDelete is a keychain that refuses to delete a character's token while refuse is set (the probe's own key still goes).
type noDelete struct {
	*vault.MemorySecrets
	refuse *atomic.Bool
}

func (n noDelete) Delete(k string) error {
	if n.refuse.Load() && strings.HasPrefix(k, "character:") {
		return errors.New("the keychain refused")
	}
	return n.MemorySecrets.Delete(k)
}

// A vault.remove that fails (the keychain keeps the token, so the character stays) keeps the character's cached answers
// too; one that succeeds drops them.
func TestVaultRemove_FailedRemoveKeepsTheCache(t *testing.T) {
	dir := t.TempDir()
	stamp := time.Now().UTC().Format(time.RFC3339)
	require.NoError(t, os.WriteFile(filepath.Join(dir, "characters.json"), []byte(`[{"id":1,"name":"Fixture","scopes":["`+scopeOnline+
		`"],"addedAt":"`+stamp+`","refreshedAt":"`+stamp+`"}]`), 0o600))
	kc := noDelete{vault.NewMemorySecrets(), &atomic.Bool{}}
	kc.refuse.Store(true)
	require.NoError(t, kc.Set("character:1", "r1"))
	e := startESIRigWith(t, kc, dir)
	e.waitState("")
	e.get("dev.example.a", 1)
	res := e.call("vault.remove", map[string]any{"characterId": 1})
	require.Equal(t, apperr.KeychainUnavailable, errCode(res), "%v", res)
	e.get("dev.example.a", 1)
	require.Equal(t, 1, e.hit("/characters/1/online"), "a failed remove kept the character, and its cached answer")
	kc.refuse.Store(false)
	require.Equal(t, true, e.call("vault.remove", map[string]any{"characterId": 1})["result"])
	e.get("dev.example.a", 1)
	require.Equal(t, 2, e.hit("/characters/1/online"), "a remove that worked dropped the cached answer")
}

// The open-failure warning names the cause, never the path (it would carry the OS user name).
func TestEsiCacheOptions_OpenFailureLogsNoPath(t *testing.T) {
	var buf strings.Builder
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	defer slog.SetDefault(old)
	blocker := filepath.Join(t.TempDir(), "secret-user-name")
	require.NoError(t, os.WriteFile(blocker, []byte("a file, not a directory"), 0o600))
	opts, closer := esiCacheOptions(appConfig{DataDir: filepath.Join(blocker, "cynod")})
	require.Nil(t, opts, "no cache: the broker runs on memory alone")
	require.Nil(t, closer)
	require.Contains(t, buf.String(), "esi-cache unavailable")
	require.NotContains(t, buf.String(), "secret-user-name")
	require.NotContains(t, buf.String(), string(filepath.Separator)+"cynod")
}
