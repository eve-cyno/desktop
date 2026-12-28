//go:build !windows

package gamelog

import (
	"context"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// Opening a named pipe blocks for good: one in the folder must not stop every channel.
func TestListFilesSkipsPipes(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, syscall.Mkfifo(filepath.Join(dir, "Corp_20261101_120000_90000001.txt"), 0o600))
	files, err := ListFiles(dir, KindChatlog)
	require.NoError(t, err)
	require.Empty(t, files)
}

// A file the first poll cannot size is an old file, not a new one: when it opens, its history stays unread.
func TestTailerUnsizedFileIsNotReadFromTheStart(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root opens anything")
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "Test Intel_20260828_100000_90000001.txt")
	require.NoError(t, os.WriteFile(path, u16le("old line\r\n"), 0o000))
	tl := NewTailer(dir, KindChatlog, TailOptions{Interval: 2 * time.Millisecond})
	got := make(chan string, 4)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = tl.Run(ctx, func(l Line) { got <- l.Text }) }()
	time.Sleep(20 * time.Millisecond)
	require.NoError(t, os.Chmod(path, 0o600))
	time.Sleep(20 * time.Millisecond)
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0o600)
	require.NoError(t, err)
	defer f.Close()
	_, err = f.Write(u16le("new line\r\n"))
	require.NoError(t, err)
	select {
	case l := <-got:
		require.Equal(t, "new line", l)
	case <-time.After(5 * time.Second):
		t.Fatal("no line")
	}
}
