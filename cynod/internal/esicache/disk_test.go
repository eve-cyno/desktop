package esicache

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"eve-cyno.dev/go/data/esi"
	"github.com/stretchr/testify/require"
)

var t0 = time.Date(2026, 10, 22, 12, 0, 0, 0, time.UTC)

// ticker is a clock that moves one second per reading: every use gets its own, ordered instant.
type ticker struct {
	mu sync.Mutex
	t  time.Time
}

func (c *ticker) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.t = c.t.Add(time.Second)
	return c.t
}

func ent(p, s, k string, n int) esi.PersistedEntry {
	return esi.PersistedEntry{Key: k, Partition: p, Scope: s, Status: 200,
		Header: http.Header{"Etag": {`"e1"`}, "Content-Type": {"application/json"}},
		Body:   bytes.Repeat([]byte("x"), n), ETag: `"e1"`,
		LastModified: t0.Add(-time.Hour), Expires: t0.Add(time.Minute), StoredAt: t0}
}

func newDisk(t *testing.T, dir string, total int64) (*Disk, *ticker, *[]string) {
	t.Helper()
	clk := &ticker{t: t0}
	var lines []string
	d, err := openWith(dir, Config{TotalBytes: total}, func(f string, a ...any) { lines = append(lines, fmt.Sprintf(f, a...)) }, clk.now)
	require.NoError(t, err)
	t.Cleanup(func() { _ = d.Close() }) // Windows cannot delete a directory whose root handle is still open
	return d, clk, &lines
}

// save stores e under the generations read just before, as the broker does.
func save(d *Disk, e esi.PersistedEntry) {
	d.Save(WithGeneration(context.Background(), d.Gen(e.Partition, e.Scope)), e)
}

func has(d *Disk, key string) bool { _, ok := d.Load(context.Background(), key); return ok }

func files(t *testing.T, dir string) (n int) {
	t.Helper()
	_ = filepath.WalkDir(dir, func(p string, e os.DirEntry, err error) error {
		if err == nil && !e.IsDir() {
			n++
		}
		return nil
	})
	return n
}

func TestDisk_SaveLoad(t *testing.T) {
	seedLegacy(t) // these tests store entries under character scopes to test the index
	d, _, _ := newDisk(t, t.TempDir(), 0)
	e := ent("plugin:a.b.c", "character:7", "k1", 100)
	save(d, e)
	got, ok := d.Load(context.Background(), "k1")
	require.True(t, ok)
	require.Equal(t, e.Body, got.Body)
	require.Equal(t, e.Header, got.Header)
	require.Equal(t, e.ETag, got.ETag)
	require.Equal(t, "plugin:a.b.c", got.Partition)
	require.Equal(t, "character:7", got.Scope)
	require.Equal(t, 200, got.Status)
	require.True(t, e.StoredAt.Equal(got.StoredAt) && e.Expires.Equal(got.Expires) && e.LastModified.Equal(got.LastModified))
	_, ok = d.Load(context.Background(), "nope")
	require.False(t, ok)
}

func TestDisk_SurvivesReopen(t *testing.T) {
	seedLegacy(t) // these tests store entries under character scopes to test the index
	dir := t.TempDir()
	d, _, _ := newDisk(t, dir, 0)
	save(d, ent("plugin:a.b.c", "", "k1", 50))
	save(d, ent("plugin:x.y.z", "character:1", "k2", 50))
	d2, _, _ := newDisk(t, dir, 0)
	n, b, p := d2.Stats()
	require.Equal(t, 2, n)
	require.Equal(t, 2, p)
	require.Greater(t, b, int64(100))
	require.True(t, has(d2, "k1") && has(d2, "k2"))
}

func TestDisk_EvictsLRUOverTotal(t *testing.T) {
	d, _, _ := newDisk(t, t.TempDir(), 4000) // a partition may hold 1000
	for i := 1; i <= 4; i++ {
		save(d, ent(fmt.Sprintf("plugin:p%d", i), "", fmt.Sprintf("k%d", i), 600))
	}
	require.True(t, has(d, "k1"), "k1 is used again, so k2 is now the least recently used")
	save(d, ent("plugin:p5", "", "k5", 600))
	_, total, _ := d.Stats()
	require.LessOrEqual(t, total, int64(4000))
	require.False(t, has(d, "k2"), "the least recently used entry goes")
	for _, k := range []string{"k1", "k3", "k4", "k5"} {
		require.True(t, has(d, k), k)
	}
}

func TestDisk_PartitionCap(t *testing.T) {
	d, _, _ := newDisk(t, t.TempDir(), 4000) // a quarter: 1000
	for i := 1; i <= 5; i++ {
		save(d, ent("plugin:a.b.c", "", fmt.Sprintf("k%d", i), 300))
		_, b, _ := d.Stats()
		require.LessOrEqual(t, b, int64(1000), "after save %d", i)
	}
	require.True(t, has(d, "k5"), "the newest entry stays")
	require.False(t, has(d, "k1"), "the oldest of the partition goes")
	save(d, ent("plugin:a.b.c", "", "huge", 2000))
	require.False(t, has(d, "huge"), "an entry over the partition cap is not kept")
	require.True(t, has(d, "k5"), "and it evicts nothing")
}

func TestDisk_DefaultCap(t *testing.T) {
	require.EqualValues(t, 256<<20, DefaultTotalBytes)
	d, _, _ := newDisk(t, t.TempDir(), 0)
	require.EqualValues(t, DefaultTotalBytes, d.total)
	d, _, _ = newDisk(t, t.TempDir(), -5)
	require.EqualValues(t, DefaultTotalBytes, d.total)
}

func TestDisk_LogsTotals(t *testing.T) {
	seedLegacy(t) // these tests store entries under character scopes to test the index
	dir := t.TempDir()
	var lines []string
	logf := func(f string, a ...any) { lines = append(lines, fmt.Sprintf(f, a...)) }
	var cur = t0
	now := func() time.Time { return cur }
	d, err := openWith(dir, Config{TotalBytes: 4000}, logf, now)
	require.NoError(t, err)
	t.Cleanup(func() { _ = d.Close() })
	re := regexp.MustCompile(`^esi-cache entries=\d+ bytes=\d+ partitions=\d+$`)
	require.Len(t, lines, 1)
	require.Regexp(t, re, lines[0])
	require.Equal(t, "esi-cache entries=0 bytes=0 partitions=0", lines[0])

	for i := 1; i <= 5; i++ { // the fifth one evicts, within the hour of the open line
		cur = cur.Add(time.Second)
		save(d, ent(fmt.Sprintf("plugin:secret-plugin-%d", i), "character:90000001", fmt.Sprintf("secret-key-%d", i), 600))
	}
	require.Len(t, lines, 1, "an eviction within the hour logs nothing")
	cur = cur.Add(time.Hour)
	for i := 6; i <= 9; i++ { // evictions come in batches; one of these runs one
		save(d, ent(fmt.Sprintf("plugin:secret-plugin-%d", i), "character:90000001", fmt.Sprintf("secret-key-%d", i), 600))
	}
	require.Len(t, lines, 2, "evictions after an hour log once")
	require.Regexp(t, re, lines[1])
	n, b, p := d.Stats()
	require.Equal(t, fmt.Sprintf("esi-cache entries=%d bytes=%d partitions=%d", n, b, p), lines[1], "the line counts what is on disk after the pass")
	for _, l := range lines {
		require.NotContains(t, l, "secret")
		require.NotContains(t, l, dir)
		require.NotContains(t, l, "9000")
	}
}

func TestDisk_ForgetPartition(t *testing.T) {
	seedLegacy(t) // these tests store entries under character scopes to test the index
	d, _, _ := newDisk(t, t.TempDir(), 0)
	save(d, ent("plugin:a", "character:1", "a1", 10))
	save(d, ent("plugin:a", "", "a2", 10))
	save(d, ent("plugin:b", "character:1", "b1", 10))
	g := d.Gen("plugin:a", "character:1")
	d.ForgetPartition("plugin:a")
	require.Greater(t, d.Gen("plugin:a", "character:1"), g)
	require.False(t, has(d, "a1") || has(d, "a2"))
	require.True(t, has(d, "b1"))
	n, _, p := d.Stats()
	require.Equal(t, 1, n)
	require.Equal(t, 1, p)
}

func TestDisk_ForgetScope(t *testing.T) {
	seedLegacy(t) // these tests store entries under character scopes to test the index
	dir := t.TempDir()
	d, _, _ := newDisk(t, dir, 0)
	save(d, ent("plugin:a", "character:1", "a1", 10))
	save(d, ent("plugin:a", "character:2", "a2", 10))
	save(d, ent("plugin:b", "character:1", "b1", 10))
	save(d, ent("plugin:b", "", "b0", 10))
	g := d.Gen("plugin:a", "character:1")
	d.ForgetScope("plugin:a", "character:1")
	require.Greater(t, d.Gen("plugin:a", "character:1"), g)
	require.False(t, has(d, "a1"))
	require.True(t, has(d, "a2") && has(d, "b1") && has(d, "b0"), "only that scope in that partition")
	d.ForgetScope("", "character:1") // every partition
	require.False(t, has(d, "b1"))
	require.True(t, has(d, "a2") && has(d, "b0"))
	n, _, _ := d.Stats()
	require.Equal(t, 2, n)
	require.Equal(t, 2, files(t, dir))
}

// A plugin without characters loses its character answers and keeps its public ones (scope ""), its generation included.
func TestDisk_ForgetScopePrefix(t *testing.T) {
	seedLegacy(t) // these tests store entries under character scopes to test the index
	dir := t.TempDir()
	d, _, _ := newDisk(t, dir, 0)
	save(d, ent("plugin:a", "character:1", "a1", 10))
	save(d, ent("plugin:a", "character:22", "a22", 10))
	save(d, ent("plugin:a", "", "a0", 10))
	save(d, ent("plugin:b", "character:1", "b1", 10))
	g1, g9 := d.Gen("plugin:a", "character:1"), d.Gen("plugin:a", "character:9")
	g0, gb := d.Gen("plugin:a", ""), d.Gen("plugin:b", "character:1")
	inFlight := func(s string) context.Context { return WithGeneration(context.Background(), d.Gen("plugin:a", s)) }
	public, char := inFlight(""), inFlight("character:9")
	d.ForgetScopePrefix("plugin:a", "character:")
	require.Greater(t, d.Gen("plugin:a", "character:1"), g1)
	require.Greater(t, d.Gen("plugin:a", "character:9"), g9, "a character not cached yet is covered too")
	require.Equal(t, g0, d.Gen("plugin:a", ""), "the public scope keeps its generation")
	require.Equal(t, gb, d.Gen("plugin:b", "character:1"), "another partition keeps its generation")
	require.False(t, has(d, "a1") || has(d, "a22"))
	require.True(t, has(d, "a0") && has(d, "b1"), "public answers and other partitions stay")
	n, _, p := d.Stats()
	require.Equal(t, 2, n)
	require.Equal(t, 2, p)
	require.Equal(t, 2, files(t, dir))

	d.Save(char, ent("plugin:a", "character:9", "late9", 10))
	d.Save(public, ent("plugin:a", "", "late0", 10))
	require.False(t, has(d, "late9"), "a character answer in flight is not written back")
	require.True(t, has(d, "late0"), "a public answer in flight is still stored")
	d.ForgetScopePrefix("plugin:none", "character:") // an unknown partition: nothing to drop
	n, _, _ = d.Stats()
	require.Equal(t, 3, n)
}

func TestDisk_SaveAfterForgetDropped(t *testing.T) {
	seedLegacy(t) // these tests store entries under character scopes to test the index
	dir := t.TempDir()
	d, _, _ := newDisk(t, dir, 0)
	ctx := context.Background()
	const p, s = "plugin:a.b.c", "character:7"

	// control: a save under the current generation is kept
	save(d, ent(p, s, "ok", 10))
	require.True(t, has(d, "ok"))

	cases := map[string]func(){
		"scope":      func() { d.ForgetScope(p, s) },
		"any scope":  func() { d.ForgetScope("", s) },
		"characters": func() { d.ForgetScopePrefix(p, "character:") },
		"partition":  func() { d.ForgetPartition(p) },
		"keep (all)": func() { d.Keep(nil) },
	}
	for name, forget := range cases {
		t.Run(name, func(t *testing.T) {
			stale := WithGeneration(ctx, d.Gen(p, s)) // read at the start of an in-flight call
			forget()
			d.Save(stale, ent(p, s, "late-"+name, 10))
			require.False(t, has(d, "late-"+name))
			n, _, _ := d.Stats()
			require.Zero(t, n)
			require.Zero(t, files(t, dir), "nothing on disk")
			save(d, ent(p, s, "fresh-"+name, 10)) // a call that starts after the forget stores again
			require.True(t, has(d, "fresh-"+name))
			d.ForgetPartition(p)
		})
	}
}

func TestDisk_Keep(t *testing.T) {
	seedLegacy(t) // these tests store entries under character scopes to test the index
	dir := t.TempDir()
	d, _, _ := newDisk(t, dir, 0)
	save(d, ent("plugin:a", "", "a", 10))
	save(d, ent("plugin:b", "character:1", "b", 10))
	save(d, ent("plugin:c", "", "c", 10))
	save(d, ent("other:x", "", "x", 10))
	require.Equal(t, 2, d.Keep([]string{"plugin:a", "plugin:unknown"}))
	require.True(t, has(d, "a") && has(d, "x"), "kept partitions and non-plugin partitions survive")
	require.False(t, has(d, "b") || has(d, "c"))
	require.Equal(t, 2, files(t, dir))
}

func firstFile(t *testing.T, dir string) string {
	t.Helper()
	var out string
	_ = filepath.WalkDir(dir, func(p string, e os.DirEntry, err error) error {
		if err == nil && !e.IsDir() && out == "" {
			out = p
		}
		return nil
	})
	require.NotEmpty(t, out)
	return out
}

func TestDisk_CorruptFileDropped(t *testing.T) {
	for name, corrupt := range map[string]func(string){
		"truncated body": func(p string) { b, _ := os.ReadFile(p); require.NoError(t, os.WriteFile(p, b[:len(b)-5], 0o600)) },
		"garbage":        func(p string) { require.NoError(t, os.WriteFile(p, []byte("not an entry at all"), 0o600)) },
		"huge header":    func(p string) { require.NoError(t, os.WriteFile(p, []byte{0xff, 0xff, 0xff, 0xff, 1, 2}, 0o600)) },
		"empty":          func(p string) { require.NoError(t, os.WriteFile(p, nil, 0o600)) },
		"header length past the file": func(p string) {
			require.NoError(t, os.WriteFile(p, []byte{0, 0, 0, 100, 1, 2, 3, 4, 5, 6}, 0o600)) // 100 bytes of header, 10 in the file
		},
	} {
		t.Run(name+" at load", func(t *testing.T) {
			dir := t.TempDir()
			d, _, _ := newDisk(t, dir, 0)
			save(d, ent("plugin:a", "", "k", 100))
			require.True(t, has(d, "k"))
			corrupt(firstFile(t, dir))
			_, ok := d.Load(context.Background(), "k")
			require.False(t, ok)
			require.Zero(t, files(t, dir), "the corrupt file is removed")
			n, _, _ := d.Stats()
			require.Zero(t, n)
		})
		t.Run(name+" at open", func(t *testing.T) {
			dir := t.TempDir()
			d, _, _ := newDisk(t, dir, 0)
			save(d, ent("plugin:a", "", "k", 100))
			save(d, ent("plugin:a", "", "good", 100))
			corrupt(firstFile(t, dir))
			d2, _, _ := newDisk(t, dir, 0)
			n, _, _ := d2.Stats()
			require.LessOrEqual(t, n, 1, "the corrupt file is not indexed")
			require.Equal(t, n, files(t, dir), "and not left behind")
		})
	}
}

func TestDisk_ForeignFilesIgnored(t *testing.T) {
	dir := t.TempDir()
	d, _, _ := newDisk(t, dir, 0)
	save(d, ent("plugin:a", "", "real", 100))
	n0, _, _ := d.Stats()
	require.Equal(t, 1, n0)

	outside := filepath.Join(t.TempDir(), "outside.bin")
	require.NoError(t, os.WriteFile(outside, []byte("secret outside file"), 0o600))
	outDir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(outDir, strings.Repeat("a", 64)), []byte("x"), 0o600))

	root := filepath.Join(dir, "v1")
	real := filepath.Dir(firstFile(t, root))
	// a symlink with a well-formed name inside a real partition dir, a stray oddly named file, a symlinked partition dir
	link := filepath.Join(real, strings.Repeat("b", 64))
	if err := os.Symlink(outside, link); err != nil {
		t.Skip("no symlinks:", err)
	}
	require.NoError(t, os.WriteFile(filepath.Join(real, "notes.txt"), []byte("mine"), 0o600))
	require.NoError(t, os.Symlink(outDir, filepath.Join(root, strings.Repeat("c", 64))))

	d2, _, _ := newDisk(t, dir, 0)
	n, _, p := d2.Stats()
	require.Equal(t, 1, n, "only the real entry is indexed")
	require.Equal(t, 1, p)
	require.True(t, has(d2, "real"))
	_, err := os.Lstat(link)
	require.NoError(t, err, "a symlink is skipped, not followed and not deleted")
	b, err := os.ReadFile(outside)
	require.NoError(t, err)
	require.Equal(t, "secret outside file", string(b))
	_, err = os.Stat(filepath.Join(outDir, strings.Repeat("a", 64)))
	require.NoError(t, err, "a symlinked partition directory is not walked or emptied")
	_, err = os.Stat(filepath.Join(real, "notes.txt"))
	require.NoError(t, err)

	// a forget must not follow either
	d2.ForgetPartition("plugin:a")
	require.False(t, has(d2, "real"))
	_, err = os.Stat(outside)
	require.NoError(t, err)
	_, err = os.Stat(filepath.Join(outDir, strings.Repeat("a", 64)))
	require.NoError(t, err)
}

func TestDisk_SymlinkedEntryNeverLoaded(t *testing.T) {
	dir := t.TempDir()
	d, _, _ := newDisk(t, dir, 0)
	save(d, ent("plugin:a", "", "k", 100))
	f := firstFile(t, dir)
	b, err := os.ReadFile(f)
	require.NoError(t, err)
	other := filepath.Join(t.TempDir(), "copy")
	require.NoError(t, os.WriteFile(other, b, 0o600))
	require.NoError(t, os.Remove(f))
	if err := os.Symlink(other, f); err != nil {
		t.Skip("no symlinks:", err)
	}
	require.False(t, has(d, "k"), "the entry file was swapped for a link to a valid-looking file")
	_, err = os.Stat(other)
	require.NoError(t, err, "the link's target is left alone")
}

func TestDisk_FileModes(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the user-profile ACL is the control on Windows")
	}
	dir := t.TempDir()
	d, _, _ := newDisk(t, dir, 0)
	save(d, ent("plugin:a", "", "k", 100))
	_ = filepath.WalkDir(filepath.Join(dir, "v1"), func(p string, e os.DirEntry, err error) error {
		require.NoError(t, err)
		fi, err := e.Info()
		require.NoError(t, err)
		if e.IsDir() {
			require.Equal(t, os.FileMode(0o700), fi.Mode().Perm(), p)
		} else {
			require.Equal(t, os.FileMode(0o600), fi.Mode().Perm(), p)
		}
		return nil
	})
}

func TestDisk_UnknownVersionDirRemoved(t *testing.T) {
	dir := t.TempDir()
	for _, n := range []string{"v0", "v2", "v10"} {
		require.NoError(t, os.MkdirAll(filepath.Join(dir, n, "sub"), 0o700))
		require.NoError(t, os.WriteFile(filepath.Join(dir, n, "sub", "f"), []byte("x"), 0o600))
	}
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "notes"), 0o700))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "vx"), []byte("x"), 0o600))
	d, _, _ := newDisk(t, dir, 0)
	save(d, ent("plugin:a", "", "k", 10))
	for _, n := range []string{"v0", "v2", "v10"} {
		_, err := os.Stat(filepath.Join(dir, n))
		require.True(t, os.IsNotExist(err), n)
	}
	_, err := os.Stat(filepath.Join(dir, "notes"))
	require.NoError(t, err, "only v<number> directories are ours")
	_, err = os.Stat(filepath.Join(dir, "vx"))
	require.NoError(t, err)
	_, err = os.Stat(filepath.Join(dir, "v1"))
	require.NoError(t, err)
}

func TestDisk_ScanStopsAtFileLimit(t *testing.T) {
	dir := t.TempDir()
	d, _, _ := newDisk(t, dir, 0)
	for i := 0; i < 8; i++ {
		save(d, ent("plugin:a", "", fmt.Sprintf("k%d", i), 10))
	}
	require.Equal(t, 8, files(t, dir))
	old := maxFiles
	maxFiles = 5
	defer func() { maxFiles = old }()
	d2, _, _ := newDisk(t, dir, 0)
	n, _, _ := d2.Stats()
	require.Equal(t, 5, n, "the scan indexes the limit and stops")
	require.Equal(t, 5, files(t, dir), "and deletes the 3 files over it")
}

func TestDisk_SaveErrorKeepsMemory(t *testing.T) {
	dir := t.TempDir()
	d, _, _ := newDisk(t, dir, 0)
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("ETag", `"v1"`)
		w.Header().Set("Expires", time.Now().Add(time.Minute).UTC().Format(http.TimeFormat))
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()
	c, err := esi.New(esi.Config{BaseURL: srv.URL, Store: d})
	require.NoError(t, err)
	// break the store: a plain file sits where the partition directory would be, so every write fails
	require.NoError(t, os.WriteFile(filepath.Join(dir, "v1", sum("plugin:a.b.c")), []byte("not a directory"), 0o600))

	req := esi.Request{Path: "/status", CachePartition: "plugin:a.b.c"}
	r1, err := c.Do(context.Background(), req)
	require.NoError(t, err)
	require.Equal(t, 200, r1.Status)
	r2, err := c.Do(context.Background(), req)
	require.NoError(t, err)
	require.True(t, r2.FromCache, "the failed disk write leaves the memory entry")
	require.EqualValues(t, 1, hits.Load())
	n, _, _ := d.Stats()
	require.Zero(t, n)
}

func TestDisk_ServesAcrossRestartThroughClient(t *testing.T) {
	dir := t.TempDir()
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("ETag", `"v1"`)
		w.Header().Set("Expires", time.Now().Add(time.Minute).UTC().Format(http.TimeFormat))
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()
	req := esi.Request{Path: "/status", CachePartition: "plugin:a.b.c"}
	for i := 0; i < 2; i++ {
		d, _, _ := newDisk(t, dir, 0)
		c, err := esi.New(esi.Config{BaseURL: srv.URL, Store: d})
		require.NoError(t, err)
		r, err := c.Do(context.Background(), req)
		require.NoError(t, err)
		require.JSONEq(t, `{"ok":true}`, string(r.Body))
	}
	require.EqualValues(t, 1, hits.Load(), "the second process is served from disk")
}

func TestDisk_ConcurrentUse(t *testing.T) {
	d, _, _ := newDisk(t, t.TempDir(), 20000)
	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 40; i++ {
				p := fmt.Sprintf("plugin:p%d", i%3)
				save(d, ent(p, fmt.Sprintf("character:%d", i%2), fmt.Sprintf("k%d-%d", g, i%7), 200))
				d.Load(context.Background(), fmt.Sprintf("k%d-%d", g, i%7))
				if i%13 == 0 {
					d.ForgetScope("", "character:1")
				}
				if i%17 == 0 {
					d.ForgetPartition(p)
				}
			}
		}()
	}
	wg.Wait()
	n, _, _ := d.Stats()
	require.Equal(t, n, files(t, filepath.Join(d.root)))
}

func TestDisk_KeepNeverDropsHostPartitions(t *testing.T) {
	seedLegacy(t) // these tests store entries under character scopes to test the index
	d, _, _ := newDisk(t, t.TempDir(), 0)
	const host = "plugin:eve-cyno.host.presence"
	save(d, ent(host, "character:1", "h", 10))
	save(d, ent("plugin:a", "", "a", 10))
	save(d, ent("plugin:b", "", "b", 10))
	hg, ag, bg := d.Gen(host, "character:1"), d.Gen("plugin:a", ""), d.Gen("plugin:b", "")
	require.Equal(t, 1, d.Keep([]string{"plugin:a"}), "only b goes")
	require.True(t, has(d, "h") && has(d, "a"))
	require.False(t, has(d, "b"))
	require.Equal(t, hg, d.Gen(host, "character:1"), "no generation moves for a host partition")
	require.Equal(t, ag, d.Gen("plugin:a", ""), "nor for a named one")
	require.Greater(t, d.Gen("plugin:b", ""), bg)
	require.Zero(t, d.Keep(nil)-1, "an empty list drops the others but never the host's")
	require.True(t, has(d, "h"))
	require.False(t, has(d, "a"))
	require.True(t, Protected(host))
	require.False(t, Protected("plugin:eve-cyno.hostile.x"))
	// an in-flight write of the host partition survives a Keep
	stale := WithGeneration(context.Background(), d.Gen(host, ""))
	d.Keep(nil)
	d.Save(stale, ent(host, "", "h2", 10))
	require.True(t, has(d, "h2"))
}

// A partition directory swapped for a symlink after Open is not followed by any later call.
func TestDisk_SwappedPartitionDirNotFollowed(t *testing.T) {
	seedLegacy(t) // these tests store entries under character scopes to test the index
	if runtime.GOOS == "windows" {
		t.Skip("symlinks need privileges on Windows")
	}
	dir := t.TempDir()
	d, _, _ := newDisk(t, dir, 0)
	save(d, ent("plugin:a", "character:1", "k", 100))
	pd := filepath.Dir(firstFile(t, dir))
	b, err := os.ReadFile(firstFile(t, dir))
	require.NoError(t, err)
	name := filepath.Base(firstFile(t, dir))

	outside := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(outside, name), b, 0o600)) // a valid-looking copy of the entry
	require.NoError(t, os.Rename(pd, pd+".aside"))
	require.NoError(t, os.Symlink(outside, pd))

	require.False(t, has(d, "k"), "Load must not read through the swapped directory")
	save(d, ent("plugin:a", "character:1", "k2", 100))
	d.ForgetScope("plugin:a", "character:1")
	d.ForgetPartition("plugin:a")
	ents, err := os.ReadDir(outside)
	require.NoError(t, err)
	require.Len(t, ents, 1, "nothing was written to or removed from the link's target")
	require.Equal(t, name, ents[0].Name())
}

// Load trusts the indexed size: a file replaced by a bigger well-formed one is corrupt, not read whole.
func TestDisk_LoadRejectsFileOfAnotherSize(t *testing.T) {
	dir := t.TempDir()
	d, _, _ := newDisk(t, dir, 0)
	e := ent("plugin:a", "", "k", 100)
	save(d, e)
	f := firstFile(t, dir)
	hdr, err := json.Marshal(fileHeader{Key: e.Key, Partition: e.Partition, Scope: e.Scope, Status: 200, StoredAt: t0, BodyLen: 500})
	require.NoError(t, err)
	big := binary.BigEndian.AppendUint32(nil, uint32(len(hdr)))
	big = append(append(big, hdr...), bytes.Repeat([]byte("y"), 500)...) // well-formed, key matches, larger than indexed
	require.NoError(t, os.WriteFile(f, big, 0o600))
	_, ok := d.Load(context.Background(), "k")
	require.False(t, ok)
	require.Zero(t, files(t, dir), "dropped as corrupt")
}

func fmtLine(f string, a ...any) string { return fmt.Sprintf(f, a...) }

func TestDisk_CloseIsIdempotentAndUseAfterCloseIsSafe(t *testing.T) {
	seedLegacy(t) // these tests store entries under character scopes to test the index
	dir := t.TempDir()
	d, _, _ := newDisk(t, dir, 0)
	save(d, ent("plugin:a", "character:1", "k", 10))
	save(d, ent("plugin:b", "", "k2", 10))
	g := d.Gen("plugin:a", "character:1")
	require.NoError(t, d.Close())
	require.NoError(t, d.Close(), "idempotent")
	_, ok := d.Load(context.Background(), "k")
	require.False(t, ok)
	save(d, ent("plugin:a", "", "new", 10))
	d.ForgetPartition("plugin:a")
	d.ForgetScope("", "character:1")
	d.ForgetScopePrefix("plugin:a", "character:")
	require.Zero(t, d.Keep(nil))
	d.Stats()
	require.Equal(t, g, d.Gen("plugin:a", "character:1"), "a closed cache moves nothing")
	require.Equal(t, 2, files(t, dir), "and writes nothing")
	d2, _, _ := newDisk(t, dir, 0)
	require.True(t, has(d2, "k") && has(d2, "k2") && !has(d2, "new"))
}

// A slow Load that finds a file of another size must not delete the file a same-key Save has put there meanwhile.
func TestDisk_SizeMismatchDoesNotDeleteReplacedEntry(t *testing.T) {
	dir := t.TempDir()
	d, _, _ := newDisk(t, dir, 0)
	save(d, ent("plugin:a", "", "k", 100))
	var hold atomic.Bool
	arrived, release := make(chan struct{}, 1), make(chan struct{})
	d.beforeIO = func() {
		if hold.Load() {
			arrived <- struct{}{}
			<-release
		}
	}
	hold.Store(true)
	done := make(chan bool)
	go func() { _, ok := d.Load(context.Background(), "k"); done <- ok }() // holds the old item, paused before its read
	<-arrived
	hold.Store(false)
	save(d, ent("plugin:a", "", "k", 300)) // same path, new item, another size
	close(release)
	require.False(t, <-done, "the stale read is a miss")
	require.Equal(t, 1, files(t, dir), "but the fresh file was not deleted")
	got, ok := d.Load(context.Background(), "k")
	require.True(t, ok)
	require.Len(t, got.Body, 300)
}

// A Load that holds the old item while a same-key Save sits between its rename and its index update must not delete the
// file the Save has just put there, and must not present it as the old entry (same size or not).
func TestDisk_LoadInSaveWindowDoesNotDeleteNewFile(t *testing.T) {
	for name, n := range map[string]int{"another size": 300, "same size": 100} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			d, _, _ := newDisk(t, dir, 0)
			save(d, ent("plugin:a", "", "k", 100))
			var loaded atomic.Bool
			var inWindow atomic.Bool
			d.afterRename = func() { // runs on the Save's I/O goroutine: only record here
				if loaded.CompareAndSwap(false, true) {
					_, ok := d.Load(context.Background(), "k")
					inWindow.Store(ok)
				}
			}
			save(d, ent("plugin:a", "", "k", n))
			require.True(t, loaded.Load())
			require.False(t, inWindow.Load(), "the old item does not describe the new file")
			require.Equal(t, 1, files(t, dir), "the new file survived")
			got, ok := d.Load(context.Background(), "k")
			require.True(t, ok)
			require.Len(t, got.Body, n)
		})
	}
}

// A truly corrupt file is deleted outside the lock; a same-key Save that lands between the verdict and the delete must
// keep its file.
func TestDisk_CorruptDeleteSkipsFileReplacedMeanwhile(t *testing.T) {
	dir := t.TempDir()
	d, _, _ := newDisk(t, dir, 0)
	save(d, ent("plugin:a", "", "k", 100))
	f := firstFile(t, dir)
	b, err := os.ReadFile(f)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(f, b[:len(b)-5], 0o600)) // corrupt in place
	var calls atomic.Int32
	arrived, release := make(chan struct{}, 1), make(chan struct{})
	d.beforeIO = func() {
		if calls.Add(1) == 2 { // the delete's turn (the first is the read)
			arrived <- struct{}{}
			<-release
		}
	}
	done := make(chan bool)
	go func() { _, ok := d.Load(context.Background(), "k"); done <- ok }()
	<-arrived
	save(d, ent("plugin:a", "", "k", 300))
	close(release)
	require.False(t, <-done)
	require.Equal(t, 1, files(t, dir), "the fresh file was not deleted")
	got, ok := d.Load(context.Background(), "k")
	require.True(t, ok)
	require.Len(t, got.Body, 300)
}

// A Save whose rename lands after a forget and a Close: the forgotten entry must not stay on disk, so the next Open cannot
// index it. Without the forget the entry is a valid answer and stays (the control).
func TestDisk_StaleWriteAfterCloseRemoved(t *testing.T) {
	seedLegacy(t) // these tests store entries under character scopes to test the index
	for name, forget := range map[string]bool{"forgotten": true, "control": false} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			d, _, _ := newDisk(t, dir, 0)
			const p, s = "plugin:a.b.c", "character:7"
			var once atomic.Bool
			d.beforeIO = func() { // after Save's own generation check, before its write
				if forget && once.CompareAndSwap(false, true) {
					d.ForgetPartition(p)
				}
			}
			d.afterRename = func() { _ = d.Close() } // the rename has landed; the index update finds the cache closed
			save(d, ent(p, s, "late", 10))
			d2, _, _ := newDisk(t, dir, 0)
			n, _, _ := d2.Stats()
			if forget {
				require.Zero(t, files(t, dir), "the forgotten file did not survive")
				require.Zero(t, n)
				require.False(t, has(d2, "late"))
			} else {
				require.Equal(t, 1, n)
				require.True(t, has(d2, "late"))
			}
		})
	}
}
