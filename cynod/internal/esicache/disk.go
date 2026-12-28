// Package esicache is the persistent tier behind the ESI client's memory cache: an esi.Store on disk.
//
// Only public answers (empty scope) are stored; see memoryonly.go.
//
// Layout under the directory given to Open: v1/<sha256(partition)>/<sha256(key)>, one directory per partition and one
// file per entry. A file is a 4-byte big-endian header length, a JSON header (the entry without its body, plus the body
// length) and the body. The index is built at Open from the headers alone. Files are 0600 and directories 0700 (on
// Windows the user-profile ACL is the control); writes are atomic (temp file, rename). The least recently used entry
// goes first, with a cap per partition of a quarter of the total.
//
// Nothing scoped is on the disk (the purge at Open and Save see to that), so the forgets of one scope or one scope prefix
// find nothing to delete in a running process. They are kept as defense in depth: if the scope rule ever let one through,
// a character or plugin removal would still reach the file. ForgetPartition and Keep also serve the public answers of a
// removed plugin.
//
// Forgetting is guarded by generations: a forget bumps a counter, the caller puts the value it read at the start of its
// request into the context (WithGeneration) and Save drops an entry whose generation is older, so an in-flight request
// cannot write a removed character or plugin back.
package esicache

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"eve-cyno.dev/go/data/esi"
)

// DefaultTotalBytes is the cache cap when Config.TotalBytes is 0.
const DefaultTotalBytes = 256 << 20

const (
	version    = "v1"
	maxHeader  = 1 << 20   // a JSON header larger than this is corrupt
	logEvery   = time.Hour // at most one totals line per hour after evictions
	pluginPref = "plugin:"
	// hostPref is the host's own ESI identities (presence): Keep never drops them, whatever list it is given.
	hostPref = "plugin:eve-cyno.host."
)

// Variables for tests.
var (
	ioTimeout = 5 * time.Second // the longest a caller waits for the disk
	offFor    = 5 * time.Minute // after a timeout the store is off (Load misses, Save skips) for this long
)

// Protected reports a partition Keep never drops: the host's own (plugin:eve-cyno.host.*).
func Protected(partition string) bool { return strings.HasPrefix(partition, hostPref) }

// maxFiles is the most files the index holds; the scan at Open deletes the rest. A variable for tests.
var maxFiles = 20000

var (
	hexName = regexp.MustCompile(`^[0-9a-f]{64}$`)
	verName = regexp.MustCompile(`^v[0-9]+$`)
)

// Config sizes the cache.
type Config struct {
	// TotalBytes caps the bytes on disk; 0 (or less) means DefaultTotalBytes. A partition may hold TotalBytes/4.
	TotalBytes int64
}

type fileHeader struct {
	Key, Partition, Scope           string
	Status                          int
	Header                          http.Header
	ETag                            string
	LastModified, Expires, StoredAt time.Time
	BodyLen                         int
}

type item struct {
	key, partDir, name, partition, scope string
	size                                 int64
	last                                 time.Time
	fi                                   os.FileInfo // the identity of the indexed file; a different file at the path is not ours
}

type part struct {
	name  string
	bytes int64
	items map[string]*item
}

// Disk is an esi.Store. It is safe for concurrent use.
type Disk struct {
	root  string
	rt    *os.Root // every cache I/O goes through it: a path that leaves v1 (a swapped-in symlink) is refused
	total int64
	logf  func(string, ...any)
	now   func() time.Time

	mu       sync.Mutex
	items    map[string]*item // by key
	parts    map[string]*part // by directory name
	bytes    int64
	allGen   uint64
	partGen  map[string]uint64
	scopeGen map[[2]string]uint64
	anyGen   map[string]uint64 // a forget of one scope in every partition
	closed   bool
	purged   int               // scoped entries deleted at Open (only public answers are kept on disk)
	purgeErr int               // ... that could not be deleted (or whose directory could not be listed)
	stuck    []string          // paths of scoped files the purge could not delete: retried at the next forget and at Close
	credit   map[string]uint64 // Keep calls that named the partition: its generation does not move for them
	lastLog  time.Time
	offUntil time.Time // a disk timeout turned the store off until then

	// prefixGen counts the forgets of every scope with a prefix in one partition (ForgetScopePrefix): partition -> prefix -> count
	prefixGen map[string]map[string]uint64

	afterRename       func() // tests: runs in write between the rename and the index update
	beforeIO, afterIO func() // tests: run at the start and the end of every disk call, inside the bounded goroutine
}

var _ esi.Store = (*Disk)(nil)

type genKey struct{}

// WithGeneration returns a context that carries the generation g (from Disk.Gen) read at the start of a request.
func WithGeneration(ctx context.Context, g uint64) context.Context {
	return context.WithValue(ctx, genKey{}, g)
}

func generation(ctx context.Context) (uint64, bool) {
	g, ok := ctx.Value(genKey{}).(uint64)
	return g, ok
}

func sum(s string) string { h := sha256.Sum256([]byte(s)); return hex.EncodeToString(h[:]) }

// Open scans dir (created 0700 when missing), deletes an unknown v<number> directory, indexes the entries of v1 from
// their headers and evicts down to the cap. logf (may be nil) gets the totals line; it never gets a key, id or path.
func Open(dir string, cfg Config, logf func(format string, args ...any)) (*Disk, error) {
	return openWith(dir, cfg, logf, time.Now)
}

func openWith(dir string, cfg Config, logf func(string, ...any), now func() time.Time) (*Disk, error) {
	if cfg.TotalBytes <= 0 {
		cfg.TotalBytes = DefaultTotalBytes
	}
	if logf == nil {
		logf = func(string, ...any) {}
	}
	d := &Disk{root: filepath.Join(dir, version), total: cfg.TotalBytes, logf: logf, now: now,
		items: map[string]*item{}, parts: map[string]*part{},
		partGen: map[string]uint64{}, credit: map[string]uint64{}, scopeGen: map[[2]string]uint64{}, anyGen: map[string]uint64{},
		prefixGen: map[string]map[string]uint64{}}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	if ents, err := os.ReadDir(dir); err == nil {
		for _, e := range ents {
			if e.Name() != version && verName.MatchString(e.Name()) {
				_ = os.RemoveAll(filepath.Join(dir, e.Name())) // another layout version: not ours to read
			}
		}
	}
	if err := os.MkdirAll(d.root, 0o700); err != nil {
		return nil, err
	}
	rt, err := os.OpenRoot(d.root)
	if err != nil {
		return nil, err
	}
	d.rt = rt
	d.scan()
	d.mu.Lock()
	drop := d.evictLocked()
	d.mu.Unlock()
	d.removeAll(drop)
	d.mu.Lock()
	d.lastLog = d.now()
	n, b, p := d.statsLocked()
	d.mu.Unlock()
	d.logf("esi-cache entries=%d bytes=%d partitions=%d", n, b, p)
	if d.purged > 0 || d.purgeErr > 0 {
		d.logf("esi-cache purged=%d purge_failed=%d (scoped entries)", d.purged, d.purgeErr)
	}
	return d, nil
}

// scan builds the index from the headers. Only real directories and regular files with well-formed names count; a
// symbolic link or any other name is left alone and never followed. A file that does not parse is deleted.
func (d *Disk) scan() {
	pdirs, err := d.readDir(".")
	if err != nil {
		return
	}
	files := 0
	for _, pd := range pdirs {
		if !pd.IsDir() || !hexName.MatchString(pd.Name()) { // IsDir is false for a symlink to a directory
			continue
		}
		dirPath := pd.Name()
		ents, err := d.readDir(dirPath)
		if err != nil {
			d.purgeErr++ // its files may hold scoped answers we cannot see
			continue
		}
		for _, e := range ents {
			path := dirPath + "/" + e.Name()
			if strings.HasPrefix(e.Name(), ".tmp-") && e.Type().IsRegular() {
				_ = d.rt.Remove(path) // a write that never finished
				continue
			}
			if !e.Type().IsRegular() || !hexName.MatchString(e.Name()) {
				continue
			}
			files++
			if files > maxFiles {
				_ = d.rt.Remove(path)
				continue
			}
			info, err := e.Info()
			if err != nil {
				continue
			}
			h, err := d.readHeader(path, info)
			if err != nil || sum(h.Key) != e.Name() || sum(h.Partition) != pd.Name() {
				_ = d.rt.Remove(path)
				continue
			}
			if refuses(h.Scope, h.Key) { // written by a build that stored scoped answers
				if d.rt.Remove(path) == nil {
					d.purged++
				} else {
					d.purgeErr++
					d.stuck = append(d.stuck, path)
				}
				continue
			}
			d.addLocked(&item{key: h.Key, partDir: pd.Name(), name: e.Name(), partition: h.Partition, scope: h.Scope,
				size: info.Size(), last: info.ModTime(), fi: info})
		}
		_ = d.rt.Remove(dirPath) // only succeeds when empty
	}
}

// readDir lists a directory of the cache root.
func (d *Disk) readDir(rel string) ([]os.DirEntry, error) {
	f, err := d.rt.Open(rel)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return f.ReadDir(-1)
}

// openRegular opens rel (inside the root) for reading when it is still the regular file that info describes.
func (d *Disk) openRegular(rel string, info os.FileInfo) (*os.File, error) {
	if !info.Mode().IsRegular() {
		return nil, errForeign
	}
	f, err := d.rt.Open(rel)
	if err != nil {
		return nil, err
	}
	fi, err := f.Stat()
	if err != nil || !fi.Mode().IsRegular() || !os.SameFile(fi, info) {
		_ = f.Close()
		return nil, errForeign
	}
	return f, nil
}

var (
	errForeign = errors.New("not a regular entry file")
	errCorrupt = errors.New("corrupt entry file")
)

func parseHeader(r io.Reader, size int64) (fileHeader, error) {
	var h fileHeader
	var l [4]byte
	if _, err := io.ReadFull(r, l[:]); err != nil {
		return h, errCorrupt
	}
	hl := int64(binary.BigEndian.Uint32(l[:]))
	if hl == 0 || hl > maxHeader || 4+hl > size {
		return h, errCorrupt
	}
	buf := make([]byte, hl)
	if _, err := io.ReadFull(r, buf); err != nil {
		return h, errCorrupt
	}
	if err := json.Unmarshal(buf, &h); err != nil || h.BodyLen < 0 || int64(h.BodyLen) != size-4-hl {
		return h, errCorrupt
	}
	return h, nil
}

func (d *Disk) readHeader(rel string, info os.FileInfo) (fileHeader, error) {
	f, err := d.openRegular(rel, info)
	if err != nil {
		return fileHeader{}, err
	}
	defer f.Close()
	h, err := parseHeader(f, info.Size())
	return h, err
}

// pathOf is the entry's path relative to the cache root.
func (d *Disk) pathOf(it *item) string { return it.partDir + "/" + it.name }

// addLocked indexes it and returns the entry of the same key it replaced, if any.
func (d *Disk) addLocked(it *item) (old *item) {
	if old = d.items[it.key]; old != nil {
		d.dropLocked(old)
	}
	p := d.parts[it.partDir]
	if p == nil {
		p = &part{name: it.partition, items: map[string]*item{}}
		d.parts[it.partDir] = p
	}
	p.items[it.key] = it
	p.bytes += it.size
	d.items[it.key] = it
	d.bytes += it.size
	return old
}

func (d *Disk) dropLocked(it *item) {
	if d.items[it.key] != it {
		return
	}
	delete(d.items, it.key)
	d.bytes -= it.size
	if p := d.parts[it.partDir]; p != nil {
		delete(p.items, it.key)
		p.bytes -= it.size
		if len(p.items) == 0 {
			delete(d.parts, it.partDir)
		}
	}
}

func (d *Disk) statsLocked() (int, int64, int) { return len(d.items), d.bytes, len(d.parts) }

// Close releases the cache root (on Windows its open handle blocks deleting the directory). It is idempotent. After
// Close, Load misses and Save, the forgets and Keep do nothing.
func (d *Disk) Close() error {
	d.run(context.Background(), d.retryStuck) // a last try at the files the purge could not delete
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.closed {
		return nil
	}
	d.closed = true
	return d.rt.Close()
}

// Stats reports what the index holds: entries, bytes and partitions.
func (d *Disk) Stats() (entries int, bytes int64, partitions int) {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.statsLocked()
}

func (d *Disk) genLocked(p, s string) uint64 {
	all := d.allGen - d.credit[p] // a Keep that named p does not move its generation
	if Protected(p) {
		all = 0 // and Keep never touches the host's own
	}
	g := all + d.partGen[p] + d.scopeGen[[2]string{p, s}] + d.anyGen[s]
	for prefix, n := range d.prefixGen[p] {
		if strings.HasPrefix(s, prefix) {
			g += n
		}
	}
	return g
}

// Gen is the generation of a partition and scope: it grows whenever the partition, that scope in it, a prefix of that
// scope in it, that scope in every partition, or (Keep) every plugin partition is forgotten.
func (d *Disk) Gen(partition, scope string) uint64 {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.genLocked(partition, scope)
}

// retryStuck tries again to delete the scoped files that the purge at Open could not delete. Such a file is outside the
// index, so no forget would find it. A file that is gone counts as deleted; the rest stay on the list.
func (d *Disk) retryStuck() {
	d.mu.Lock()
	if d.closed || len(d.stuck) == 0 {
		d.mu.Unlock()
		return
	}
	paths := d.stuck
	d.stuck = nil
	d.mu.Unlock()
	var left []string
	for _, p := range paths {
		if err := d.rt.Remove(p); err != nil && !errors.Is(err, os.ErrNotExist) {
			left = append(left, p)
		}
	}
	if len(left) > 0 {
		d.mu.Lock()
		d.stuck = append(d.stuck, left...)
		d.mu.Unlock()
	}
}

// removeAll deletes files outside the lock (the paths come from the index; a link is removed, never followed).
func (d *Disk) removeAll(paths []string) {
	for _, p := range paths {
		_ = d.rt.Remove(p)
	}
}

// evictLocked removes the entries over the per-partition and total caps (least recently used first) from the index and
// returns their paths; the caller deletes the files after releasing the lock. A pass that finds a cap exceeded evicts
// down to 90 % of it, so a full cache does not sort on every Save. The newest entry of a partition is never its victim.
func (d *Disk) evictLocked() (paths []string) {
	pc := d.total / 4
	evict := func(it *item) { paths = append(paths, d.pathOf(it)); d.dropLocked(it) }
	oldestFirst := func(m map[string]*item) []*item {
		its := slices.Collect(maps.Values(m))
		slices.SortFunc(its, func(a, b *item) int { return a.last.Compare(b.last) })
		return its
	}
	for _, p := range d.parts {
		if p.bytes <= pc {
			continue
		}
		for _, it := range oldestFirst(p.items) {
			if p.bytes <= pc*9/10 || len(p.items) <= 1 {
				break
			}
			evict(it)
		}
	}
	if d.bytes > d.total || len(d.items) > maxFiles {
		for _, it := range oldestFirst(d.items) {
			if (d.bytes <= d.total*9/10 && len(d.items) <= maxFiles*9/10) || len(d.items) <= 1 {
				break
			}
			evict(it)
		}
	}
	return paths
}

// logAfterEviction writes the totals line when the previous line is at least an hour old.
func (d *Disk) logAfterEviction() {
	d.mu.Lock()
	now := d.now()
	if now.Sub(d.lastLog) < logEvery {
		d.mu.Unlock()
		return
	}
	d.lastLog = now
	n, b, p := d.statsLocked()
	d.mu.Unlock()
	d.logf("esi-cache entries=%d bytes=%d partitions=%d", n, b, p)
}

func (d *Disk) isClosed() bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.closed
}

// off reports whether a disk timeout has turned the store off.
func (d *Disk) off() bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.now().Before(d.offUntil)
}

// run executes fn, a disk call, and waits for it at most ioTimeout (and until ctx ends). A call stuck in the disk is
// left behind and its result dropped: the index is only ever changed under the lock, and a late Save re-checks its
// generation after the rename. A timeout turns the store off for offFor (Load misses, Save skips) with one log line.
func (d *Disk) run(ctx context.Context, fn func()) bool {
	if d.off() {
		return false
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		if d.beforeIO != nil {
			d.beforeIO()
		}
		fn()
		if d.afterIO != nil {
			d.afterIO()
		}
	}()
	t := time.NewTimer(ioTimeout)
	defer t.Stop()
	select {
	case <-done:
		return true
	case <-ctx.Done():
		return false
	case <-t.C:
	}
	d.mu.Lock()
	first := !d.now().Before(d.offUntil)
	d.offUntil = d.now().Add(offFor)
	n, b, p := d.statsLocked()
	d.mu.Unlock()
	if first {
		d.logf("esi-cache paused after a disk timeout entries=%d bytes=%d partitions=%d", n, b, p)
	}
	return false
}

// Load returns the entry stored under key. A missing, unreadable, corrupt, foreign or linked file is a miss; a
// corrupt file is deleted.
func (d *Disk) Load(ctx context.Context, key string) (esi.PersistedEntry, bool) {
	d.mu.Lock()
	it := d.items[key]
	closed := d.closed
	d.mu.Unlock()
	if it == nil || closed {
		return esi.PersistedEntry{}, false
	}
	var e esi.PersistedEntry
	var rerr error
	if !d.run(ctx, func() { e, rerr = d.read(it, key) }) {
		return esi.PersistedEntry{}, false
	}
	switch {
	case rerr == nil:
		d.mu.Lock()
		if d.items[key] == it {
			it.last = d.now()
		}
		d.mu.Unlock()
		return e, true
	case errors.Is(rerr, errCorrupt):
		// Decide under the lock, delete outside it (a hung disk must not block every caller), and only the very file that
		// was indexed: a same-key Save may have replaced it since.
		d.mu.Lock()
		own := d.items[key] == it && !d.closed
		if own {
			d.dropLocked(it)
		}
		d.mu.Unlock()
		if own {
			d.run(ctx, func() {
				if cur, err := d.rt.Lstat(d.pathOf(it)); err == nil && os.SameFile(cur, it.fi) {
					_ = d.rt.Remove(d.pathOf(it))
				}
			})
		}
	case errors.Is(rerr, errForeign), errors.Is(rerr, os.ErrNotExist):
		d.mu.Lock()
		d.dropLocked(it)
		d.mu.Unlock()
	}
	return esi.PersistedEntry{}, false
}

func (d *Disk) read(it *item, key string) (esi.PersistedEntry, error) {
	rel := d.pathOf(it)
	info, err := d.rt.Lstat(rel)
	if err != nil {
		return esi.PersistedEntry{}, err
	}
	if it.fi != nil && !os.SameFile(info, it.fi) { // a Save has put another file here and not indexed it yet
		return esi.PersistedEntry{}, errForeign
	}
	if info.Size() != it.size || info.Size() > d.total/4 { // not the file that was indexed: no allocation from its size
		return esi.PersistedEntry{}, errCorrupt
	}
	f, err := d.openRegular(rel, info)
	if err != nil {
		return esi.PersistedEntry{}, err
	}
	defer f.Close()
	h, err := parseHeader(f, info.Size())
	if err != nil {
		return esi.PersistedEntry{}, err
	}
	if h.Key != key || h.Partition != it.partition || h.Scope != it.scope {
		return esi.PersistedEntry{}, errCorrupt
	}
	body := make([]byte, h.BodyLen)
	if _, err := io.ReadFull(f, body); err != nil {
		return esi.PersistedEntry{}, errCorrupt
	}
	return esi.PersistedEntry{Key: h.Key, Partition: h.Partition, Scope: h.Scope, Status: h.Status, Header: h.Header,
		Body: body, ETag: h.ETag, LastModified: h.LastModified, Expires: h.Expires, StoredAt: h.StoredAt}, nil
}

// Save stores e unless its context carries a generation older than the current one for e's partition and scope.
// It is best effort: a failed write leaves the memory cache as it is and stores nothing. The wait is bounded.
func (d *Disk) Save(ctx context.Context, e esi.PersistedEntry) {
	gen, guarded := generation(ctx)
	if refuses(e.Scope, e.Key) { // only public answers reach the disk
		return
	}
	if d.isClosed() || (guarded && gen < d.Gen(e.Partition, e.Scope)) {
		return
	}
	hdr, err := json.Marshal(fileHeader{Key: e.Key, Partition: e.Partition, Scope: e.Scope, Status: e.Status, Header: e.Header,
		ETag: e.ETag, LastModified: e.LastModified, Expires: e.Expires, StoredAt: e.StoredAt, BodyLen: len(e.Body)})
	if err != nil || len(hdr) > maxHeader {
		return
	}
	size := int64(4 + len(hdr) + len(e.Body))
	if size > d.total/4 {
		return // it could never fit its partition
	}
	buf := make([]byte, 0, size)
	buf = binary.BigEndian.AppendUint32(buf, uint32(len(hdr)))
	buf = append(append(buf, hdr...), e.Body...)
	it := &item{key: e.Key, partDir: sum(e.Partition), name: sum(e.Key), partition: e.Partition, scope: e.Scope, size: size}
	d.run(context.Background(), func() { d.write(it, buf, gen, guarded) })
}

func (d *Disk) write(it *item, data []byte, gen uint64, guarded bool) {
	var tmpName string
	var tmp *os.File
	var err error
	for range 2 { // a forget can remove the directory between the mkdir and the temp file
		if err = d.rt.Mkdir(it.partDir, 0o700); err != nil && !errors.Is(err, os.ErrExist) {
			return
		}
		var r [8]byte
		_, _ = rand.Read(r[:])
		tmpName = it.partDir + "/.tmp-" + hex.EncodeToString(r[:])
		if tmp, err = d.rt.OpenFile(tmpName, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600); err == nil {
			break
		}
	}
	if err != nil {
		return
	}
	_, werr := tmp.Write(data)
	cerr := tmp.Close()
	if werr != nil || cerr != nil || d.chmod(tmpName) != nil {
		_ = d.rt.Remove(tmpName)
		return
	}
	final := it.partDir + "/" + it.name
	if d.rt.Rename(tmpName, final) != nil {
		_ = d.rt.Remove(tmpName)
		return
	}
	if d.afterRename != nil {
		d.afterRename()
	}
	fi, err := d.rt.Lstat(final)
	d.mu.Lock()
	// The generation is checked before the closed state: a forget that ran while the file was being written, followed by a
	// Close, must not leave the file for the next Open to index.
	if guarded && gen < d.genLocked(it.partition, it.scope) {
		d.mu.Unlock()
		d.removeStale(final)
		return
	}
	if d.closed || err != nil {
		d.mu.Unlock()
		return
	}
	it.last = d.now()
	it.fi = fi
	old := d.addLocked(it)
	drop := d.evictLocked()
	d.mu.Unlock()
	if old != nil && old.partDir != it.partDir { // the same key under another partition: its file is now unreachable
		drop = append(drop, d.pathOf(old))
	}
	d.removeAll(drop)
	if len(drop) > 0 {
		d.logAfterEviction()
	}
}

func (d *Disk) chmod(rel string) error { return d.rt.Chmod(rel, 0o600) }

// removeStale deletes the file of a write that a forget overtook. When Close has released the root meanwhile, a short-lived
// root of its own does it (still inside the cache directory: a link is removed, never followed).
func (d *Disk) removeStale(rel string) {
	err := d.rt.Remove(rel)
	if err == nil || errors.Is(err, os.ErrNotExist) || !d.isClosed() {
		return
	}
	if rt, err := os.OpenRoot(d.root); err == nil {
		_ = rt.Remove(rel)
		_ = rt.Close()
	}
}

// ForgetPartition removes every entry of a partition (memory callers drop theirs separately).
func (d *Disk) ForgetPartition(p string) {
	d.mu.Lock()
	if d.closed {
		d.mu.Unlock()
		return
	}
	d.partGen[p]++
	dir := sum(p)
	if pt := d.parts[dir]; pt != nil {
		for _, it := range pt.items { // dropLocked deletes from pt.items: allowed while ranging
			d.dropLocked(it)
		}
	}
	d.mu.Unlock()
	_ = d.rt.RemoveAll(dir) // inside the root; a link is removed, never what it points to
	d.retryStuck()
}

// ForgetScope removes the entries of scope s in partition p; p "" means every partition.
func (d *Disk) ForgetScope(p, s string) {
	d.mu.Lock()
	if d.closed {
		d.mu.Unlock()
		return
	}
	if p == "" {
		d.anyGen[s]++
	} else {
		d.scopeGen[[2]string{p, s}]++
	}
	var paths []string
	for _, it := range d.items { // dropLocked deletes from d.items: allowed while ranging
		if it.scope == s && (p == "" || it.partition == p) {
			paths = append(paths, d.pathOf(it))
			d.dropLocked(it)
		}
	}
	d.mu.Unlock()
	d.removeAll(paths)
	d.retryStuck()
}

// ForgetScopePrefix removes the entries of partition p whose scope starts with prefix. The broker passes "character:":
// every character's answers of a plugin go, its public ones (scope "") stay.
func (d *Disk) ForgetScopePrefix(p, prefix string) {
	d.mu.Lock()
	if d.closed {
		d.mu.Unlock()
		return
	}
	if d.prefixGen[p] == nil {
		d.prefixGen[p] = map[string]uint64{}
	}
	d.prefixGen[p][prefix]++
	var paths []string
	if pt := d.parts[sum(p)]; pt != nil {
		for _, it := range pt.items { // dropLocked deletes from pt.items: allowed while ranging
			if strings.HasPrefix(it.scope, prefix) {
				paths = append(paths, d.pathOf(it))
				d.dropLocked(it)
			}
		}
	}
	d.mu.Unlock()
	d.removeAll(paths)
	d.retryStuck()
}

// Keep removes every plugin partition (name starting "plugin:") that is not in ps and returns how many it removed. The
// host's own partitions (plugin:eve-cyno.host.*) are never removed. It invalidates the generation of every call in
// flight except those of a named or host partition.
func (d *Disk) Keep(ps []string) int {
	d.mu.Lock()
	if d.closed {
		d.mu.Unlock()
		return 0
	}
	d.allGen++
	for _, p := range slices.Compact(slices.Sorted(slices.Values(ps))) {
		d.credit[p]++
	}
	var dirs []string
	for dir, pt := range d.parts {
		if strings.HasPrefix(pt.name, pluginPref) && !Protected(pt.name) && !slices.Contains(ps, pt.name) {
			dirs = append(dirs, dir)
		}
	}
	for _, dir := range dirs {
		for _, it := range d.parts[dir].items { // dropLocked deletes from it (and the part once empty): allowed while ranging
			d.dropLocked(it)
		}
	}
	d.mu.Unlock()
	for _, dir := range dirs {
		_ = d.rt.RemoveAll(dir)
	}
	d.retryStuck()
	return len(dirs)
}
