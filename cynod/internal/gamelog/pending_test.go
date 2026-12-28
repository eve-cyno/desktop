package gamelog

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
	"unicode/utf16"

	"github.com/stretchr/testify/require"
)

func TestCapPending(t *testing.T) {
	short := make([]byte, maxPendingLine)
	require.Len(t, capPending(short), maxPendingLine, "up to the limit nothing goes")
	require.Empty(t, capPending(make([]byte, maxPendingLine+2)), "a long even tail goes whole")
	odd := make([]byte, maxPendingLine+1)
	odd[maxPendingLine] = 7
	require.Equal(t, []byte{7}, capPending(odd), "an odd byte stays, for UTF-16 alignment")
}

func u16le(s string) []byte {
	var out []byte
	for _, u := range utf16.Encode([]rune(s)) {
		out = append(out, byte(u), byte(u>>8))
	}
	return out
}

// A line with no end, however long, costs no more than the limit, and the line after it is read.
func TestTailerLineWithNoEnd(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "Test Intel_20260828_100000_90000001.txt")
	require.NoError(t, os.WriteFile(path, nil, 0o600))
	tl := NewTailer(dir, KindChatlog, TailOptions{Interval: 2 * time.Millisecond, FromStart: true})
	got := make(chan string, 4)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = tl.Run(ctx, func(l Line) { got <- l.Text }) }()
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0o600)
	require.NoError(t, err)
	defer f.Close()
	junk := u16le("x")
	for i := 0; i < 3*maxPendingLine/len(junk)/1024; i++ {
		_, err = f.Write(make([]byte, 1024*len(junk)))
		require.NoError(t, err)
	}
	_, err = f.Write(u16le("\r\nnext line\r\n"))
	require.NoError(t, err)
	require.Eventually(t, func() bool {
		select {
		case l := <-got:
			return l == "next line"
		default:
			return false
		}
	}, 5*time.Second, 5*time.Millisecond)
}
