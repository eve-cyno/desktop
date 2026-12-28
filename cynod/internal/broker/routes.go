package broker

import (
	"slices"
	"strconv"
	"strings"
)

// route is one authenticated ESI route: the scope comes from the generated table (routes_gen.go), never from the plugin.
// UUIDParams names the {…} segments that are UUIDs; every other {…} segment is an integer.
type route struct {
	Method, Template, Scope string
	UUIDParams              []string
}

// matchRoute finds the table entry for a GET path. A path matches a template when the segment counts are equal, every
// literal segment is equal and every {…} segment is a decimal integer. charID is the value of {character_id}, 0 when the
// template has none. A path that matches no template is public.
func matchRoute(path string) (r route, charID int64, ok bool) {
	segs := strings.Split(strings.TrimPrefix(path, "/"), "/")
	for _, cand := range generatedRoutes {
		if id, hit := matchTemplate(cand.Template, cand.UUIDParams, segs); hit {
			return cand, id, true
		}
	}
	return route{}, 0, false
}

func matchTemplate(template string, uuids []string, segs []string) (charID int64, ok bool) {
	tsegs := strings.Split(strings.TrimPrefix(template, "/"), "/")
	if len(tsegs) != len(segs) {
		return 0, false
	}
	for i, t := range tsegs {
		if !strings.HasPrefix(t, "{") {
			if t != segs[i] {
				return 0, false
			}
			continue
		}
		if slices.Contains(uuids, strings.Trim(t, "{}")) {
			if !isUUID(segs[i]) {
				return 0, false
			}
			continue
		}
		if !isDecimal(segs[i]) {
			return 0, false
		}
		if t == "{character_id}" {
			id, err := strconv.ParseInt(segs[i], 10, 64)
			if err != nil {
				return 0, false
			}
			charID = id
		}
	}
	return charID, true
}

func isDecimal(s string) bool {
	if s == "" {
		return false
	}
	for _, c := range s {
		if c < '0' || c > '9' {
			return false
		}
	}
	return true
}

// isUUID reports whether s is a canonical 8-4-4-4-12 hexadecimal UUID, in either case.
func isUUID(s string) bool {
	if len(s) != 36 {
		return false
	}
	for i, c := range s {
		switch {
		case i == 8 || i == 13 || i == 18 || i == 23:
			if c != '-' {
				return false
			}
		case !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f' || c >= 'A' && c <= 'F'):
			return false
		}
	}
	return true
}
