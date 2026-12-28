//go:build linux

package x11

import (
	"bufio"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"

	"github.com/jezek/xgbutil/xwindow"
	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

// The window the refusal tests aim at belongs to a separate process of this test binary (its pid is not our parent's, and it sets no
// _NET_WM_PID): never the root window or the window manager's. The helper creates a private unmapped window, prints its id and waits for stdin to close.
func TestHelperOwnWindow(t *testing.T) {
	if os.Getenv("X11_TEST_HELPER") != "1" {
		t.Skip("helper process only")
	}
	c, err := Connect()
	if err != nil {
		fmt.Println("0")
		return
	}
	w, err := xwindow.Create(c.X, c.X.RootWin())
	if err != nil {
		fmt.Println("0")
		return
	}
	fmt.Println(uint32(w.Id))
	_, _ = bufio.NewReader(os.Stdin).ReadString('\n') // lives until the parent closes stdin
}

func TestOwnWindowMethodsRefuseForeignWindow(t *testing.T) {
	c, err := Connect()
	if err != nil {
		t.Skip("no X display")
	}
	cmd := exec.Command(os.Args[0], "-test.run=^TestHelperOwnWindow$")
	cmd.Env = append(os.Environ(), "X11_TEST_HELPER=1")
	in, err := cmd.StdinPipe()
	require.NoError(t, err)
	out, err := cmd.StdoutPipe()
	require.NoError(t, err)
	require.NoError(t, cmd.Start())
	defer func() { _ = in.Close(); _ = cmd.Wait() }()
	line, err := bufio.NewReader(out).ReadString('\n')
	require.NoError(t, err)
	id, err := strconv.ParseUint(strings.TrimSpace(line), 10, 32)
	require.NoError(t, err)
	if id == 0 {
		t.Skip("helper could not create a window")
	}
	const parent = 4242 // not the helper's pid, and the helper's window carries no _NET_WM_PID anyway
	_, _, _, _, err = c.Position(id, parent)
	require.Equal(t, apperr.NotPermitted, apperr.CodeOf(err))
	require.Equal(t, apperr.NotPermitted, apperr.CodeOf(c.MoveTo(id, 10, 10, parent)))
	_, err = c.SetPinLayer(id, true, parent)
	require.Equal(t, apperr.NotPermitted, apperr.CodeOf(err))
}
