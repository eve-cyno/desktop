//go:build windows

package x11

import (
	"testing"
	"unsafe"

	"github.com/stretchr/testify/require"
)

// TestMonitorInfoLayout pins monitorInfo to the Win32 MONITORINFO layout: GetMonitorInfoW writes through the pointer, so a
// reordered or retyped field (for example RcMonitor and RcWork swapped, or an int64 in a rect) would corrupt the read silently.
func TestMonitorInfoLayout(t *testing.T) {
	var mi monitorInfo
	require.Equal(t, uintptr(16), unsafe.Sizeof(rect{}), "RECT is four LONGs")
	require.Equal(t, uintptr(0), unsafe.Offsetof(mi.CbSize), "cbSize")
	require.Equal(t, uintptr(4), unsafe.Offsetof(mi.RcMonitor), "rcMonitor")
	require.Equal(t, uintptr(20), unsafe.Offsetof(mi.RcWork), "rcWork")
	require.Equal(t, uintptr(36), unsafe.Offsetof(mi.DwFlags), "dwFlags")
	require.Equal(t, uintptr(40), unsafe.Sizeof(mi), "sizeof(MONITORINFO)")
}
