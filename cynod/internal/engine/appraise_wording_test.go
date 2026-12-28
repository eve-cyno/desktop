package engine

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// TestAppraiseWordingMatchesDataModule: the plugin reads the text of `appraise_items`
// (plugins/fitmanager/src/adapters/dataapi.ts) and builds its test answers from
// test/fixtures/dataapi/appraise-pinned-wording.json. Every text of that fixture must occur
// verbatim in its file of the data module at the pinned version, and the fixture must name the
// version in go.mod (a tag or a pseudo-version). It fails, never skips, when the fixture or the module's file is missing.
// A bump of the data pin means reading tools/appraise_estimate.go again, then updating the fixture
// and the parser.
func TestAppraiseWordingMatchesDataModule(t *testing.T) {
	fixture := filepath.Join("..", "..", "..", "plugins", "fitmanager", "test", "fixtures", "dataapi", "appraise-pinned-wording.json")
	raw, err := os.ReadFile(fixture)
	require.NoError(t, err, "plugin fixture missing: %s", fixture)
	var fx struct {
		Source   struct{ Version string } `json:"_source"`
		Verbatim map[string]struct{ File, Text string }
	}
	require.NoError(t, json.Unmarshal(raw, &fx))
	require.NotEmpty(t, fx.Verbatim)

	out, err := exec.Command("go", "list", "-m", "-f", "{{.Version}} {{.Dir}}", "eve-cyno.dev/go/data").Output()
	require.NoError(t, err, "go list of the data module")
	parts := strings.SplitN(strings.TrimSpace(string(out)), " ", 2)
	require.Len(t, parts, 2, "the data module has no directory (not downloaded?)")
	version, dir := parts[0], parts[1]
	require.Equal(t, version, fx.Source.Version, "the fixture names another version of the data module than go.mod")

	files := map[string]string{}
	for id, v := range fx.Verbatim {
		src, ok := files[v.File]
		if !ok {
			b, err := os.ReadFile(filepath.Join(dir, filepath.FromSlash(v.File)))
			require.NoError(t, err, "the data module's %s is missing", v.File)
			src = string(b)
			files[v.File] = src
		}
		require.Contains(t, src, v.Text, "%s: the data module no longer says this in %s; the plugin parser and fixture must follow", id, v.File)
	}
}
