package esicache

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"eve-cyno.dev/go/data/esi"
	"github.com/stretchr/testify/require"
)

// marker is the body every fixture answer carries, so a scan of the cache directory finds a leak by content too.
const marker = "SKILLS-IMPLANTS-MARKER"

// scopedPaths are authenticated routes; the rule is on the scope, so the list only drives the tests.
var scopedPaths = []string{
	"/characters/90000001/skills", "/characters/90000001/skillqueue", "/characters/90000001/attributes",
	"/characters/90000001/implants", "/characters/90000001/clones", "/characters/90000001/assets",
	"/characters/90000001/wallet", "/characters/90000001/orders/history", "/characters/90000001/contracts/601/items",
	"/characters/90000001/location", "/characters/90000001/online", "/characters/90000001/fittings",
	"/corporations/98000001/assets",
}

func cacheKeyFor(url, scope, partition string) string {
	return strings.Join([]string{"GET", scope, "2025-01-01", "|", url, "partition", partition}, "\x00")
}

// productRefuses is the product rule, kept for a test that switches it off with seedLegacy and back on.
var productRefuses = refuses

// seedLegacy lets one test write scoped entries to the disk, the way the build before the fix did, or test the index
// (forget, keep, eviction) with character scopes. The product rule is the default for every other test.
func seedLegacy(t *testing.T) {
	t.Helper()
	old := refuses
	refuses = func(string, string) bool { return false }
	t.Cleanup(func() { refuses = old })
}

func TestMemoryOnly(t *testing.T) {
	require.True(t, MemoryOnly("character:90000001"))
	require.True(t, MemoryOnly("corporation:98000001"))
	require.True(t, MemoryOnly("anything"))
	require.False(t, MemoryOnly(""))

	k := func(scope string) string { return cacheKeyFor("https://esi.evetech.net/status", scope, "plugin:x.y.z") }
	require.False(t, refuses("", k("")), "public")
	require.True(t, refuses("character:7", k("character:7")))
	require.True(t, refuses("", k("character:7")), "the key's scope alone refuses")
	require.True(t, refuses("character:7", k("")), "the entry's scope alone refuses")
	require.False(t, refuses("", "no separators"))
}

// readAllCacheBytes returns the bytes of every file under dir.
func readAllCacheBytes(t *testing.T, dir string) []byte {
	t.Helper()
	var all []byte
	require.NoError(t, filepath.WalkDir(dir, func(p string, e os.DirEntry, err error) error {
		if err != nil || e.IsDir() {
			return err
		}
		b, rerr := os.ReadFile(p)
		require.NoError(t, rerr)
		all = append(all, b...)
		return nil
	}))
	return all
}

func scopeOf(path string) string {
	if strings.HasPrefix(path, "/corporations/") {
		return "corporation:98000001"
	}
	return "character:90000001"
}

func TestDisk_ScopedAnswersNeverReachDisk_PublicOnesDo(t *testing.T) {
	dir := t.TempDir()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("ETag", `"v1"`)
		w.Header().Set("Expires", time.Now().Add(time.Minute).UTC().Format(http.TimeFormat))
		_, _ = w.Write([]byte(`{"marker":"` + marker + `","path":"` + r.URL.Path + `"}`))
	}))
	defer srv.Close()
	d, _, _ := newDisk(t, dir, 0)
	c, err := esi.New(esi.Config{BaseURL: srv.URL, Store: d})
	require.NoError(t, err)
	part := "plugin:dev.evecyno.fitmanager"
	for _, p := range scopedPaths {
		sc := scopeOf(p)
		ctx := WithGeneration(context.Background(), d.Gen(part, sc))
		r, err := c.Do(ctx, esi.Request{Path: p, AccessToken: "tok", Scope: sc, CachePartition: part})
		require.NoError(t, err)
		require.Contains(t, string(r.Body), marker)
	}
	require.Zero(t, files(t, dir), "no authenticated answer is a file")
	require.False(t, bytes.Contains(readAllCacheBytes(t, dir), []byte(marker)))
	n, _, _ := d.Stats()
	require.Zero(t, n)

	// Control: public routes on the same client and directory are stored, so the scan above can fail.
	for _, p := range []string{"/status", "/universe/types/587"} {
		ctx := WithGeneration(context.Background(), d.Gen(part, ""))
		_, err := c.Do(ctx, esi.Request{Path: p, CachePartition: part})
		require.NoError(t, err)
	}
	require.Equal(t, 2, files(t, dir))
	require.True(t, bytes.Contains(readAllCacheBytes(t, dir), []byte(marker)))
}

func TestDisk_ScopedConditionalRequestStillWorksInMemory(t *testing.T) {
	dir := t.TempDir()
	var inm atomic.Value
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("ETag", `"v1"`)
		w.Header().Set("Expires", time.Now().Add(-time.Minute).UTC().Format(http.TimeFormat)) // already stale: the next call revalidates
		if got := r.Header.Get("If-None-Match"); got != "" {
			inm.Store(got)
			w.WriteHeader(http.StatusNotModified)
			return
		}
		_, _ = w.Write([]byte(`{"marker":"` + marker + `"}`))
	}))
	defer srv.Close()
	d, _, _ := newDisk(t, dir, 0)
	c, err := esi.New(esi.Config{BaseURL: srv.URL, Store: d})
	require.NoError(t, err)
	req := esi.Request{Path: "/characters/90000001/assets", AccessToken: "tok", Scope: "character:90000001", CachePartition: "plugin:dev.evecyno.assets"}
	for i := 0; i < 2; i++ {
		r, err := c.Do(WithGeneration(context.Background(), d.Gen(req.CachePartition, req.Scope)), req)
		require.NoError(t, err)
		require.Contains(t, string(r.Body), marker, "call %d: the 304 is answered from the memory entry", i)
	}
	require.EqualValues(t, 2, hits.Load())
	require.Equal(t, `"v1"`, inm.Load(), "the second call was conditional")
	require.Zero(t, files(t, dir))
}

func TestDisk_OpenPurgesEveryScopedEntryFromEarlierRuns(t *testing.T) {
	dir := t.TempDir()
	seedLegacy(t) // the build before the fix wrote scoped answers
	d, _, _ := newDisk(t, dir, 0)
	var scoped []string
	for _, p := range scopedPaths {
		sc := scopeOf(p)
		k := cacheKeyFor("https://esi.evetech.net"+p, sc, "plugin:dev.evecyno.fitmanager")
		scoped = append(scoped, k)
		e := ent("plugin:dev.evecyno.fitmanager", sc, k, 50)
		e.Body = []byte(marker)
		save(d, e)
	}
	pub := cacheKeyFor("https://esi.evetech.net/universe/types/587", "", "plugin:dev.evecyno.fitmanager")
	save(d, ent("plugin:dev.evecyno.fitmanager", "", pub, 50))
	pub2 := cacheKeyFor("https://esi.evetech.net/status", "", "plugin:eve-cyno.host.x")
	save(d, ent("plugin:eve-cyno.host.x", "", pub2, 50))
	require.Equal(t, len(scopedPaths)+2, files(t, dir), "the fixture holds the leak")
	require.NoError(t, d.Close())
	refuses = productRefuses // the next process runs the product rule

	d2, _, lines := newDisk(t, dir, 0)
	require.Equal(t, 2, files(t, dir), "only the public entries are left")
	for _, k := range scoped {
		require.False(t, has(d2, k))
	}
	require.True(t, has(d2, pub))
	require.True(t, has(d2, pub2))
	n, _, _ := d2.Stats()
	require.Equal(t, 2, n)
	joined := strings.Join(*lines, "\n")
	require.Contains(t, joined, fmt.Sprintf("purged=%d purge_failed=0", len(scopedPaths)))
	for _, k := range scoped {
		require.NotContains(t, joined, k, "a log line never holds a key")
	}
	require.NotContains(t, joined, "90000001")
}

// seedScopedFile writes one scoped entry the way the build before the fix did and returns the cache dir and the file.
func seedScopedFile(t *testing.T) (dir, file string) {
	t.Helper()
	dir = t.TempDir()
	seedLegacy(t)
	d, _, _ := newDisk(t, dir, 0)
	k := cacheKeyFor("https://esi.evetech.net/characters/90000001/assets", "character:90000001", "plugin:a.b.c")
	save(d, ent("plugin:a.b.c", "character:90000001", k, 50))
	require.NoError(t, d.Close())
	refuses = productRefuses
	require.NoError(t, filepath.WalkDir(dir, func(p string, e os.DirEntry, err error) error {
		if err == nil && !e.IsDir() {
			file = p
		}
		return err
	}))
	require.NotEmpty(t, file)
	return dir, file
}

func skipIfPermsIgnored(t *testing.T, dir string) {
	t.Helper()
	if runtime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("directory permissions do not stop this user")
	}
	_ = dir
}

func TestDisk_PurgeThatCannotDeleteIsRetriedAtTheNextForget(t *testing.T) {
	dir, file := seedScopedFile(t)
	skipIfPermsIgnored(t, dir)
	pdir := filepath.Dir(file)
	require.NoError(t, os.Chmod(pdir, 0o500)) // listing works, deleting does not
	t.Cleanup(func() { _ = os.Chmod(pdir, 0o700) })

	d, _, lines := newDisk(t, dir, 0)
	require.FileExists(t, file, "the delete failed")
	require.Contains(t, strings.Join(*lines, "\n"), "purged=0 purge_failed=1")
	n, _, _ := d.Stats()
	require.Zero(t, n, "the file is not indexed")

	d.ForgetScope("plugin:x.y.z", "character:1") // still failing: the path stays on the list
	require.FileExists(t, file)
	require.NoError(t, os.Chmod(pdir, 0o700))
	d.ForgetScope("plugin:x.y.z", "character:1") // any forget retries it
	require.NoFileExists(t, file)
}

func TestDisk_PurgeThatCannotDeleteIsRetriedAtClose(t *testing.T) {
	dir, file := seedScopedFile(t)
	skipIfPermsIgnored(t, dir)
	pdir := filepath.Dir(file)
	require.NoError(t, os.Chmod(pdir, 0o500))
	t.Cleanup(func() { _ = os.Chmod(pdir, 0o700) })

	d, _, _ := newDisk(t, dir, 0)
	require.FileExists(t, file)
	require.NoError(t, os.Chmod(pdir, 0o700))
	require.NoError(t, d.Close())
	require.NoFileExists(t, file)
}

func TestDisk_PartitionDirThatCannotBeListedCountsAsPurgeFailed(t *testing.T) {
	dir, file := seedScopedFile(t)
	skipIfPermsIgnored(t, dir)
	pdir := filepath.Dir(file)
	require.NoError(t, os.Chmod(pdir, 0o000))
	t.Cleanup(func() { _ = os.Chmod(pdir, 0o700) })

	_, _, lines := newDisk(t, dir, 0)
	require.Contains(t, strings.Join(*lines, "\n"), "purge_failed=1")
}
