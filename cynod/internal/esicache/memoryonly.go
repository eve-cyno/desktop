package esicache

import "strings"

// Only public answers reach the disk. Every answer cached under a scope (a character or a corporation: skills,
// implants, assets, wallet, location, orders, contracts, fittings and the rest) stays in the esi client's memory tier
// and is never written to any file. A public answer has the
// empty scope. The rule is on the scope, not on a list of paths, so a route added later is covered without a change.

// MemoryOnly reports whether an answer cached under scope stays in memory.
func MemoryOnly(scope string) bool { return scope != "" }

// keyScope is the scope field of the esi client's cache key: method, scope, compatibility date, language, full URL,
// then the partition fields, joined by NUL bytes. A key that does not split has no scope field.
func keyScope(key string) (scope string, ok bool) {
	fields := strings.SplitN(key, "\x00", 3)
	if len(fields) < 3 {
		return "", false
	}
	return fields[1], true
}

// refuses reports whether the disk must not hold the entry: its scope, or the scope inside its key, is not public.
// Both are checked so that a mismatch between them can never put a scoped answer on the disk. A variable for tests,
// which seed a cache the way the build before the fix wrote it.
var refuses = func(scope, key string) bool {
	ks, _ := keyScope(key)
	return MemoryOnly(scope) || MemoryOnly(ks)
}
