package x11

import (
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

func TestPinLayerTypes(t *testing.T) {
	require.Equal(t, []string{"_KDE_NET_WM_WINDOW_TYPE_ON_SCREEN_DISPLAY"}, PinLayerTypes(true))
	require.Equal(t, []string{"_NET_WM_WINDOW_TYPE_NORMAL"}, PinLayerTypes(false))
}

func TestIsKWin(t *testing.T) {
	require.True(t, IsKWin("KWin"))
	require.False(t, IsKWin("Mutter (Muffin)"))
	require.False(t, IsKWin("GNOME Shell"))
	require.False(t, IsKWin(""))
}

func TestCheckOwnWindow(t *testing.T) {
	require.NoError(t, CheckOwnWindow(4242, true, 4242))
	for _, c := range []struct {
		name   string
		pid    uint
		has    bool
		parent int
	}{{"another process", 100, true, 4242}, {"no _NET_WM_PID", 0, false, 4242}, {"pid 0 is never ours", 0, true, 0}, {"orphaned host (parent 1)", 1, true, 1}} {
		err := CheckOwnWindow(c.pid, c.has, c.parent)
		require.Error(t, err, c.name)
		require.Equal(t, apperr.NotPermitted, apperr.CodeOf(err), c.name)
	}
}

func TestCheckWindowID(t *testing.T) {
	require.NoError(t, CheckWindowID(1))
	require.NoError(t, CheckWindowID(0xFFFFFFFF))
	for _, id := range []uint64{0, 0x100000000} {
		err := CheckWindowID(id)
		require.Error(t, err)
		require.Equal(t, apperr.BadParams, apperr.CodeOf(err))
	}
}

func TestCheckCoord(t *testing.T) {
	for _, v := range []int{-32768, -1, 0, 4096, 32767} {
		require.NoError(t, CheckCoord(v))
	}
	for _, v := range []int{-32769, 32768, 1 << 20} {
		require.Equal(t, apperr.BadParams, apperr.CodeOf(CheckCoord(v)))
	}
}
