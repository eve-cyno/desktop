package gamelog

import (
	"os"
	"regexp"
	"sort"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// gameEventsSection returns the text of the "### Game events" section of the user guide: from its heading to the next heading of the same
// or a higher level.
func gameEventsSection(t *testing.T) string {
	t.Helper()
	b, err := os.ReadFile("../../../docs/user-guide.md")
	require.NoError(t, err)
	lines := strings.Split(string(b), "\n")
	start := -1
	for i, l := range lines {
		if strings.TrimRight(l, " \t\r") == "### Game events" {
			start = i + 1
			break
		}
	}
	require.GreaterOrEqual(t, start, 0, "docs/user-guide.md has no '### Game events' section")
	end := len(lines)
	for i := start; i < len(lines); i++ {
		if strings.HasPrefix(lines[i], "## ") || strings.HasPrefix(lines[i], "### ") {
			end = i
			break
		}
	}
	return strings.Join(lines[start:end], "\n")
}

// TestUserGuideListsUnverified pins the user guide to the phrase table: every UNVERIFIED phrase id of EnglishPhrases is named in backticks in the
// "Game events" section, and no VERIFIED id is (a verified phrase needs no warning; listing it would teach the reader to ignore the list).
func TestUserGuideListsUnverified(t *testing.T) {
	section := gameEventsSection(t)
	listed := map[string]bool{}
	for _, m := range regexp.MustCompile("`([^`\n]+)`").FindAllStringSubmatch(section, -1) {
		listed[m[1]] = true
	}
	var missing, extra []string
	for id, st := range EnglishPhrases {
		switch st {
		case Unverified:
			if !listed[id] {
				missing = append(missing, id)
			}
		case Verified:
			if listed[id] {
				extra = append(extra, id)
			}
		}
	}
	sort.Strings(missing)
	sort.Strings(extra)
	require.Empty(t, missing, "UNVERIFIED phrase ids missing from the user guide's 'Game events' section")
	require.Empty(t, extra, "VERIFIED phrase ids listed in the user guide's 'Game events' section")
}
