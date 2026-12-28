package engine

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// TestAcceptanceVectorsMatchPlugin: the plugin's test fixture is a byte copy of the data module's
// fit/solve/testdata/acceptance-vectors.json at the pinned version. It fails, never
// skips, when the fixture or the module's file is missing. A bump of the data pin means copying the
// file into plugins/fitmanager/test/fixtures/ again.
func TestAcceptanceVectorsMatchPlugin(t *testing.T) {
	fixture := filepath.Join("..", "..", "..", "plugins", "fitmanager", "test", "fixtures", "acceptance-vectors.json")
	want, err := os.ReadFile(fixture)
	require.NoError(t, err, "plugin fixture missing: copy fit/solve/testdata/acceptance-vectors.json of the pinned data module to %s", fixture)
	require.NotEmpty(t, want)

	out, err := exec.Command("go", "list", "-m", "-f", "{{.Dir}}", "eve-cyno.dev/go/data").Output()
	require.NoError(t, err, "go list of the data module")
	dir := strings.TrimSpace(string(out))
	require.NotEmpty(t, dir, "the data module has no directory (not downloaded?)")
	got, err := os.ReadFile(filepath.Join(dir, "fit", "solve", "testdata", "acceptance-vectors.json"))
	require.NoError(t, err, "the data module's acceptance-vectors.json is missing")
	require.Equal(t, string(got), string(want), "plugin fixture differs from the data module's copy at the pinned version")
}
