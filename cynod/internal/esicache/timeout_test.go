package esicache

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// A disk call that hangs costs one bounded wait, then the store is off for a while (miss, skip) with one log line; a late
// finish of the stuck call changes nothing it should not.
func TestDisk_TimeoutTurnsStoreOff(t *testing.T) {
	seedLegacy(t) // these tests store entries under character scopes to test the index
	oldT, oldOff := ioTimeout, offFor
	ioTimeout, offFor = 50*time.Millisecond, time.Minute
	defer func() { ioTimeout, offFor = oldT, oldOff }()

	dir := t.TempDir()
	cur := t0
	var lines []string
	d, err := openWith(dir, Config{}, func(f string, a ...any) { lines = append(lines, fmtLine(f, a...)) }, func() time.Time { return cur })
	require.NoError(t, err)
	t.Cleanup(func() { _ = d.Close() })
	save(d, ent("plugin:a", "", "k", 10))
	require.True(t, has(d, "k"))

	var hang atomic.Bool
	var calls atomic.Int32
	block := make(chan struct{})
	var finished atomic.Int32 // disk calls that have ended
	d.beforeIO = func() {
		if hang.Load() {
			calls.Add(1)
			<-block
		}
	}
	d.afterIO = func() { finished.Add(1) }

	hang.Store(true)
	start := time.Now()
	_, ok := d.Load(context.Background(), "k")
	require.False(t, ok)
	require.Less(t, time.Since(start), 2*time.Second, "the wait is bounded")
	require.EqualValues(t, 1, calls.Load())
	require.Len(t, lines, 2, "open line, then one timeout line")
	require.Regexp(t, `^esi-cache paused after a disk timeout entries=\d+ bytes=\d+ partitions=\d+$`, lines[1])

	start = time.Now()
	_, ok = d.Load(context.Background(), "k")
	require.False(t, ok)
	save(d, ent("plugin:a", "", "k2", 10))
	require.Less(t, time.Since(start), 40*time.Millisecond, "off: no wait")
	require.EqualValues(t, 1, calls.Load(), "off: no disk call was started")
	require.Len(t, lines, 2, "and no further line")

	// back on after the off period
	cur = cur.Add(2 * time.Minute)
	hang.Store(false)
	require.True(t, has(d, "k"))

	// a Save stuck in the disk while its character is forgotten is dropped when it finally finishes
	hang.Store(true)
	save(d, ent("plugin:b", "character:1", "late", 10)) // times out, goroutine blocked before writing
	cur = cur.Add(2 * time.Minute)
	hang.Store(false)
	d.ForgetScope("", "character:1")
	// the two stuck calls (the Load and the Save) are the only disk calls in flight: wait for both to end
	base := finished.Load()
	close(block)
	require.Eventually(t, func() bool { return finished.Load() >= base+2 }, 5*time.Second, time.Millisecond, "stuck calls never finished")
	require.False(t, has(d, "late"))
	n, _, _ := d.Stats()
	require.Equal(t, 1, n, "only k is left")
}
