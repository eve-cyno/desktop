package engine

import (
	"os"
	"os/exec"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// The engine has no network, no process spawning: its dependency closure holds none of them. The closure is
// listed for every shipped OS, not only the one running the test: build-tagged files differ per OS (memcap_windows.go
// once pulled net in through golang.org/x/sys/windows, and only the Windows gate saw it).
func TestEngineImportsNoNetworkOrProcess(t *testing.T) {
	for _, goos := range []string{"linux", "windows", "darwin"} {
		t.Run(goos, func(t *testing.T) {
			cmd := exec.CommandContext(t.Context(), "go", "list", "-deps", "-f", "{{.ImportPath}}", ".")
			cmd.Env = append(os.Environ(), "GOWORK=off", "GOOS="+goos, "GOARCH=amd64", "CGO_ENABLED=0")
			out, err := cmd.Output()
			require.NoError(t, err)
			deps := map[string]bool{}
			for _, d := range strings.Fields(string(out)) {
				deps[d] = true
			}
			for _, banned := range []string{"net", "net/http", "os/exec"} {
				require.False(t, deps[banned], "the engine must not depend on %s (GOOS=%s)", banned, goos)
			}
			require.True(t, deps["embed"], "the pack is embedded with go:embed (this keeps the check from passing on the stub)")
		})
	}
}
