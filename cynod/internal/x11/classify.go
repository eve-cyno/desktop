package x11

import (
	"fmt"
	"path"
	"regexp"
	"slices"
	"sort"
	"strings"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

// EVEClasses are the window classes (or instances) of an EVE client: Proton under Steam, and a bare Wine exe.
var EVEClasses = []string{"steam_app_8500", "exefile.exe"}

// EVEImage is the process image base name of an EVE client on Windows.
const EVEImage = "exefile.exe"

const maxExtra = 8

var extraPattern = regexp.MustCompile(`^[A-Za-z0-9._-]{1,64}$`)

// IsEVEClass reports whether a window class or instance is one of EVEClasses (case-insensitive).
func IsEVEClass(s string) bool { return isEVEClass(s) }

// ClassMatches reports whether the class or instance is an EVE class or in extra, which is the only case where a
// window's title may be read at all.
func ClassMatches(class, instance string, extra []string) bool {
	return isEVEClass(class) || isEVEClass(instance) || matchExtra(extra, class, instance) != ""
}

// Match is what Classify decides about a listed window: its kind ("client", "login" or "other"), the character of a client,
// and for an "other" window the entry of extra that it matched, spelled as the user wrote it (never the title). EVE windows
// carry no entry.
type Match struct{ Kind, Character, Extra string }

// EVETitle reports whether a title is "EVE" or "EVE - <name>" (the cheap check before a process is opened).
func EVETitle(title string) bool {
	_, ok := byTitle(title)
	return ok
}

// PublicTitle is the title that may leave the sidecar: the titles of "other" windows never do.
func PublicTitle(kind, title string) string {
	if kind == "other" {
		return ""
	}
	return title
}

func isEVEClass(s string) bool {
	return s != "" && slices.ContainsFunc(EVEClasses, func(c string) bool { return strings.EqualFold(c, s) })
}

// matchExtra returns the first entry of extra, in the user's order and spelled as the user wrote it, that equals one of
// names (case-insensitive; an empty name never matches), or "" when none does.
func matchExtra(extra []string, names ...string) string {
	i := slices.IndexFunc(extra, func(e string) bool {
		return slices.ContainsFunc(names, func(n string) bool { return n != "" && strings.EqualFold(e, n) })
	})
	if i < 0 {
		return ""
	}
	return extra[i]
}

// byTitle applies the title rule to a window already known to be an EVE client window.
func byTitle(title string) (Match, bool) {
	if title == "EVE" {
		return Match{Kind: "login"}, true
	}
	if ch := CharacterFromTitle(title); ch != "" {
		return Match{Kind: "client", Character: ch}, true
	}
	return Match{}, false
}

// Classify decides whether a window is listed. An EVE class or instance needs the title "EVE" (login) or "EVE - <name>"
// (client); anything else with that class, such as the launcher, is not listed. A class or instance in extra is
// "other", whatever the title, carries no character and names the entry it matched.
func Classify(class, instance, title string, extra []string) (Match, bool) {
	if isEVEClass(class) || isEVEClass(instance) {
		return byTitle(title)
	}
	if e := matchExtra(extra, class, instance); e != "" {
		return Match{Kind: "other", Extra: e}, true
	}
	return Match{}, false
}

// ClassifyImage is Classify for Windows, where the process image decides: the base name of the path is compared with
// EVEImage. For "other", an extra entry matches the base name with or without ".exe", and comes back as the user wrote it.
func ClassifyImage(image, title string, extra []string) (Match, bool) {
	base := image
	if i := strings.LastIndexAny(image, `\/`); i >= 0 {
		base = image[i+1:]
	}
	base = path.Base(base)
	if strings.EqualFold(base, EVEImage) {
		return byTitle(title)
	}
	if e := matchExtra(extra, base, strings.TrimSuffix(base, path.Ext(base))); e != "" {
		return Match{Kind: "other", Extra: e}, true
	}
	return Match{}, false
}

// ValidExtra checks the host-supplied extra window classes: at most 8 entries, each 1-64 characters of [A-Za-z0-9._-],
// and none an EVE class (those are always listed under the title rule).
func ValidExtra(extra []string) error {
	if len(extra) > maxExtra {
		return apperr.New(apperr.BadParams, "at most %d extra window classes", maxExtra)
	}
	for _, e := range extra {
		if !extraPattern.MatchString(e) {
			return apperr.New(apperr.BadParams, "invalid extra window class")
		}
		if isEVEClass(e) {
			return apperr.New(apperr.BadParams, "extra window class is an EVE class")
		}
	}
	return nil
}

// Changed reports whether two snapshots differ: the window sets (compared by id, order ignored) or the active id.
func Changed(a, b Snapshot) bool {
	if a.Active != b.Active || len(a.Windows) != len(b.Windows) {
		return true
	}
	sa, sb := sortedByID(a.Windows), sortedByID(b.Windows)
	for i := range sa {
		if sa[i] != sb[i] {
			return true
		}
	}
	return false
}

func sortedByID(ws []Window) []Window {
	out := slices.Clone(ws)
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// FormatWindowLine is the CLI line of a window: id, kind and geometry, never a title or a character name.
func FormatWindowLine(w Window) string {
	return fmt.Sprintf("%d\t%s\t%dx%d+%d+%d", w.ID, w.Kind, w.W, w.H, w.X, w.Y)
}
