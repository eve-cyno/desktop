package broker

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/esicache"
)

const online = "esi-location.read_online.v1"

// storeRig is a fake ESI that counts hits (answers are fresh for an hour), plus a way to open a broker on a disk dir.
type storeRig struct {
	t    *testing.T
	srv  *httptest.Server
	hits atomic.Int32
	hold chan struct{} // when set, the fake waits on it before answering
	in   chan struct{} // gets a value when a held request has arrived
	dir  string
}

func newStoreRig(t *testing.T) *storeRig {
	r := &storeRig{t: t, dir: t.TempDir()}
	r.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		r.hits.Add(1)
		if r.hold != nil {
			r.in <- struct{}{}
			<-r.hold
		}
		w.Header().Set("ETag", `"v1"`)
		w.Header().Set("Expires", time.Now().Add(time.Hour).UTC().Format(http.TimeFormat))
		_, _ = w.Write([]byte(`{"online":true}`))
	}))
	t.Cleanup(r.srv.Close)
	return r
}

// open is a "process": a fresh disk index on the same directory and a fresh broker (empty memory cache).
func (r *storeRig) open() (*Broker, *esicache.Disk) {
	d, err := esicache.Open(r.dir, esicache.Config{}, nil)
	require.NoError(r.t, err)
	r.t.Cleanup(func() { _ = d.Close() })
	b, err := New(fakeTokens{scopes: []string{online}}, r.srv.URL, WithStore(d))
	require.NoError(r.t, err)
	return b, d
}

func (r *storeRig) get(b *Broker, plugin string, char int64) {
	r.t.Helper()
	path := "/status"
	if char != 0 {
		path = "/characters/" + itoa(char) + "/online"
	}
	_, err := b.Get(context.Background(), plugin1(plugin, GetParams{CharacterID: char, Path: path}), []string{online})
	require.NoError(r.t, err)
}

func itoa(n int64) string { return characterScope(n)[len("character:"):] }

func plugin1(id string, p GetParams) GetParams { return plugin(id, p) }

func TestStore_PersistsAcrossRestart(t *testing.T) {
	r := newStoreRig(t)
	b1, _ := r.open()
	r.get(b1, "dev.example.a", 0)
	r.get(b1, "dev.example.a", 7)
	require.EqualValues(t, 2, r.hits.Load())
	b2, d2 := r.open()
	n, _, _ := d2.Stats()
	require.Equal(t, 1, n, "only the public answer is on disk")
	r.get(b2, "dev.example.a", 0)
	require.EqualValues(t, 2, r.hits.Load(), "the second process serves the public answer from disk")
	r.get(b2, "dev.example.a", 7)
	require.EqualValues(t, 3, r.hits.Load(), "a character answer is never read from disk")
}

func TestForgetCharacter_MemoryAndDisk(t *testing.T) {
	r := newStoreRig(t)
	b, d := r.open()
	for _, pl := range []string{"dev.example.a", "dev.example.b"} {
		r.get(b, pl, 1)
		r.get(b, pl, 2)
	}
	require.EqualValues(t, 4, r.hits.Load())
	b.ForgetCharacter(1)
	n, _, _ := d.Stats()
	require.Zero(t, n, "character answers are never on disk")
	r.get(b, "dev.example.a", 2)
	r.get(b, "dev.example.b", 2)
	require.EqualValues(t, 4, r.hits.Load(), "character 2 stays cached in memory")
	r.get(b, "dev.example.a", 1)
	r.get(b, "dev.example.b", 1)
	require.EqualValues(t, 6, r.hits.Load(), "character 1 is gone from memory")
	b2, _ := r.open() // a new process has only the disk, which holds no character answer
	r.get(b2, "dev.example.a", 2)
	require.EqualValues(t, 7, r.hits.Load())
}

func TestForgetPlugin_PartitionAndCharacters(t *testing.T) {
	r := newStoreRig(t)
	b, d := r.open()
	for _, pl := range []string{"dev.example.a", "dev.example.b"} {
		r.get(b, pl, 1)
		r.get(b, pl, 2)
		r.get(b, pl, 0)
	}
	require.EqualValues(t, 6, r.hits.Load())

	b.ForgetPlugin("dev.example.a", 1) // only that scope in that partition
	n, _, _ := d.Stats()
	require.Equal(t, 2, n, "the disk holds only the two public answers")
	r.get(b, "dev.example.a", 2)
	r.get(b, "dev.example.a", 0)
	r.get(b, "dev.example.b", 1)
	require.EqualValues(t, 6, r.hits.Load())
	r.get(b, "dev.example.a", 1)
	require.EqualValues(t, 7, r.hits.Load())

	b.ForgetPluginCharacters("dev.example.a") // every character in that partition; its public answer stays
	n, _, _ = d.Stats()
	require.Equal(t, 2, n)
	r.get(b, "dev.example.a", 0)
	r.get(b, "dev.example.b", 1)
	r.get(b, "dev.example.b", 2)
	require.EqualValues(t, 7, r.hits.Load(), "the public answer and the other plugin stayed cached")
	r.get(b, "dev.example.a", 1)
	r.get(b, "dev.example.a", 2)
	require.EqualValues(t, 9, r.hits.Load(), "both characters were forgotten, in memory too")

	b.ForgetPlugin("dev.example.a") // the whole partition
	_, _, parts := d.Stats()
	require.Equal(t, 1, parts)
	r.get(b, "dev.example.a", 2)
	r.get(b, "dev.example.a", 0)
	require.EqualValues(t, 11, r.hits.Load())
	r.get(b, "dev.example.b", 2)
	require.EqualValues(t, 11, r.hits.Load(), "the other plugin keeps its answers")
}

func TestKeepPartitions(t *testing.T) {
	r := newStoreRig(t)
	b, d := r.open()
	for _, pl := range []string{"dev.example.a", "dev.example.b", "dev.example.c"} {
		r.get(b, pl, 0)
	}
	require.EqualValues(t, 3, r.hits.Load())
	require.Equal(t, 2, b.KeepPartitions([]string{"dev.example.a", "dev.example.gone"}))
	n, _, parts := d.Stats()
	require.Equal(t, 1, n)
	require.Equal(t, 1, parts)
	r.get(b, "dev.example.a", 0)
	require.EqualValues(t, 3, r.hits.Load(), "a kept plugin stays cached")
	r.get(b, "dev.example.b", 0)
	r.get(b, "dev.example.c", 0)
	require.EqualValues(t, 5, r.hits.Load(), "the others were dropped from memory too")
	require.Zero(t, b.KeepPartitions([]string{"dev.example.a", "dev.example.b", "dev.example.c"}))
}

func TestKeepPartitions_WithoutDisk(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		w.Header().Set("Expires", time.Now().Add(time.Hour).UTC().Format(http.TimeFormat))
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	b, err := New(fakeTokens{}, srv.URL)
	require.NoError(t, err)
	for _, pl := range []string{"dev.example.a", "dev.example.b"} {
		_, err := b.Get(context.Background(), plugin(pl, GetParams{Path: "/status"}), nil)
		require.NoError(t, err)
	}
	require.Equal(t, 1, b.KeepPartitions([]string{"dev.example.a"}))
	b.ForgetCharacter(1) // no disk: memory only, no panic
	b.ForgetPlugin("dev.example.a")
	b.ForgetPluginCharacters("dev.example.a")
}

// Without a disk, ForgetPluginCharacters drops the memory tier's character answers of the plugin and nothing else.
func TestForgetPluginCharacters_Memory(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		w.Header().Set("Expires", time.Now().Add(time.Hour).UTC().Format(http.TimeFormat))
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	b, err := New(fakeTokens{scopes: []string{online}}, srv.URL)
	require.NoError(t, err)
	get := func(pl string, char int64) {
		path := "/status"
		if char != 0 {
			path = "/characters/" + itoa(char) + "/online"
		}
		_, err := b.Get(context.Background(), plugin(pl, GetParams{CharacterID: char, Path: path}), []string{online})
		require.NoError(t, err)
	}
	get("dev.example.a", 0)
	get("dev.example.a", 1)
	get("dev.example.b", 1)
	require.EqualValues(t, 3, hits.Load())
	b.ForgetPluginCharacters("dev.example.a")
	get("dev.example.a", 0)
	get("dev.example.b", 1)
	require.EqualValues(t, 3, hits.Load(), "the public answer and the other plugin stayed in memory")
	get("dev.example.a", 1)
	require.EqualValues(t, 4, hits.Load(), "the character answer was dropped")
}

// An answer that is on its way when its character or plugin is forgotten must not reach the disk.
func TestStore_ForgetDuringFlightNotPersisted(t *testing.T) {
	cases := map[string]struct {
		char   int64
		forget func(*Broker)
	}{
		"character":         {1, func(b *Broker) { b.ForgetCharacter(1) }},
		"plugin partition":  {1, func(b *Broker) { b.ForgetPlugin("dev.example.a") }},
		"plugin character":  {1, func(b *Broker) { b.ForgetPlugin("dev.example.a", 1) }},
		"plugin characters": {1, func(b *Broker) { b.ForgetPluginCharacters("dev.example.a") }},
		"public, partition": {0, func(b *Broker) { b.ForgetPlugin("dev.example.a") }},
		"keep":              {1, func(b *Broker) { b.KeepPartitions(nil) }},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			r := newStoreRig(t)
			r.hold, r.in = make(chan struct{}), make(chan struct{}, 1)
			b, d := r.open()
			done := make(chan struct{})
			go func() { defer close(done); r.get(b, "dev.example.a", c.char) }()
			<-r.in // the request is at the fake ESI
			c.forget(b)
			close(r.hold)
			<-done
			n, _, _ := d.Stats()
			require.Zero(t, n, "nothing was written back")
			b2, d2 := r.open()
			n, _, _ = d2.Stats()
			require.Zero(t, n, "and nothing is on disk after a restart")
			_ = b2
		})
	}
}

func TestStore_ForgetOtherCharacterDuringFlightKeepsAnswer(t *testing.T) {
	r := newStoreRig(t)
	r.hold, r.in = make(chan struct{}), make(chan struct{}, 1)
	b, d := r.open()
	done := make(chan struct{})
	go func() { defer close(done); r.get(b, "dev.example.a", 0) }()
	<-r.in
	b.ForgetCharacter(2)
	b.ForgetPlugin("dev.example.b")
	close(r.hold)
	<-done
	n, _, _ := d.Stats()
	require.Equal(t, 1, n)
}

// A plugin's public answer on its way when its characters are forgotten still reaches the disk.
func TestStore_ForgetCharactersDuringFlightKeepsPublicAnswer(t *testing.T) {
	r := newStoreRig(t)
	r.hold, r.in = make(chan struct{}), make(chan struct{}, 1)
	b, d := r.open()
	done := make(chan struct{})
	go func() { defer close(done); r.get(b, "dev.example.a", 0) }()
	<-r.in
	b.ForgetPluginCharacters("dev.example.a")
	close(r.hold)
	<-done
	n, _, _ := d.Stats()
	require.Equal(t, 1, n)
}

// The host's own ESI identity (presence) is never dropped by keepPartitions, even with an empty list.
func TestKeepPartitions_KeepsHostPartition(t *testing.T) {
	r := newStoreRig(t)
	b, d := r.open()
	r.get(b, "eve-cyno.host.presence", 0)
	r.get(b, "dev.example.a", 0)
	require.EqualValues(t, 2, r.hits.Load())
	require.Equal(t, 1, b.KeepPartitions(nil))
	n, _, parts := d.Stats()
	require.Equal(t, 1, n)
	require.Equal(t, 1, parts)
	r.get(b, "eve-cyno.host.presence", 0)
	require.EqualValues(t, 2, r.hits.Load(), "the host's answers stay, in memory and on disk")
	b2, _ := r.open()
	r.get(b2, "eve-cyno.host.presence", 0)
	require.EqualValues(t, 2, r.hits.Load())
	r.get(b, "dev.example.a", 0)
	require.EqualValues(t, 3, r.hits.Load())
}

func TestKeepPartitions_KeepsHostPartitionInMemory(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		w.Header().Set("Expires", time.Now().Add(time.Hour).UTC().Format(http.TimeFormat))
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	b, err := New(fakeTokens{}, srv.URL)
	require.NoError(t, err)
	get := func(pl string) {
		_, err := b.Get(context.Background(), plugin(pl, GetParams{Path: "/status"}), nil)
		require.NoError(t, err)
	}
	get("eve-cyno.host.presence")
	get("dev.example.a")
	require.Equal(t, 1, b.KeepPartitions(nil))
	get("eve-cyno.host.presence")
	require.EqualValues(t, 2, hits.Load())
	get("dev.example.a")
	require.EqualValues(t, 3, hits.Load())
}
