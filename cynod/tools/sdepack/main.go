// Command sdepack writes the fit engine's SDE pack: subset.json.gz (the data library's subset, format 1),
// extras.json.gz (names the subset lacks and the Alpha skill table) and MANIFEST, into the engine's sdepack/ folder.
//
// It is a nested module so that the SQLite driver the SDE reader needs stays out of cynod's go.mod and binary.
//
//	go run . -sde <eve-cyno-web checkout>/data/sde/sde.sqlite -out ../../internal/engine/sdepack
//
// The gzip header carries no timestamp, so equal inputs give equal bytes.
package main

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"eve-cyno.dev/go/data/dogma"
	"eve-cyno.dev/go/data/fit/gofa"
	"eve-cyno.dev/go/data/sde"
)

// attrDisplay is the player-facing label of one dogma attribute (engine.AttrDisplay in types.go).
type attrDisplay struct {
	Name   string `json:"name"`
	UnitID int    `json:"unitId"`
	Unit   string `json:"unit"`
}

// implantCategory is the SDE category of implants; groups 303 (boosters) and 304 (DNA mutators) are left out of the attribute list.
const (
	implantCategory = 20
	boosterGroup    = 303
	mutatorGroup    = 304
)

// extras mirrors engine.Extras (cynod/internal/engine/types.go); the engine test reads the file back through it.
type extras struct {
	Format         int                 `json:"format"`
	SDEVersion     string              `json:"sdeVersion"`
	Groups         map[int]string      `json:"groups"`
	Categories     map[int]string      `json:"categories"`
	MetaGroupNames map[int]string      `json:"metaGroupNames"`
	MetaGroup      map[int]int         `json:"metaGroup"`
	AlphaSkills    map[int]int         `json:"alphaSkills"`
	Attrs          map[int]attrDisplay `json:"attrs"`
}

// factsSource is the part of *sde.SDE the extras need; a test supplies a failing one.
type factsSource interface {
	TypeFactsForChecked(ids []int) (map[int]sde.TypeFacts, error)
	AlphaCloneSkills() (map[int]int, error)
	AttributeDisplays(ids []int) (map[int]sde.AttrDisplay, error)
}

// implantAttrIDs returns every attribute carried by a published category-20 type outside groups 303 and 304, plus every
// gofa.ImplantSetKeyAttrs id, ascending and without duplicates. The set keys are always in: the pane shows a key row
// even when the SDE names no attribute for it.
func implantAttrIDs(types []dogma.SubsetType) []int {
	seen := map[int]bool{}
	for _, id := range gofa.ImplantSetKeyAttrs {
		seen[id] = true
	}
	for _, t := range types {
		if t.Category != implantCategory || t.Unpublished || t.Group == boosterGroup || t.Group == mutatorGroup {
			continue
		}
		for id := range t.Attrs {
			seen[id] = true
		}
	}
	ids := make([]int, 0, len(seen))
	for id := range seen {
		ids = append(ids, id)
	}
	sort.Ints(ids)
	return ids
}

// buildExtras reads the names, meta groups and the Alpha skill table. A failed query fails the build: a partial read
// would write a pack with missing names.
func buildExtras(s factsSource, ids []int, version string, attrIDs []int) (extras, error) {
	facts, err := s.TypeFactsForChecked(ids)
	if err != nil {
		return extras{}, fmt.Errorf("type facts: %w", err)
	}
	ex := extras{
		Format: 2, SDEVersion: version, Attrs: map[int]attrDisplay{},
		Groups: map[int]string{}, Categories: map[int]string{}, MetaGroupNames: map[int]string{}, MetaGroup: map[int]int{},
	}
	for id, f := range facts {
		if f.GroupID != 0 && f.Group != "" {
			ex.Groups[f.GroupID] = f.Group
		}
		if f.CategoryID != 0 && f.Category != "" {
			ex.Categories[f.CategoryID] = f.Category
		}
		// Meta group 1 is the reading for an absent entry, so it is not stored.
		if f.MetaGroupID > 1 {
			ex.MetaGroup[id] = f.MetaGroupID
			ex.MetaGroupNames[f.MetaGroupID] = f.MetaGroup
		}
	}
	if ex.AlphaSkills, err = s.AlphaCloneSkills(); err != nil {
		return extras{}, fmt.Errorf("alpha skills: %w", err)
	}
	disp, err := s.AttributeDisplays(attrIDs)
	if err != nil {
		return extras{}, fmt.Errorf("attribute displays: %w", err)
	}
	isKey := map[int]bool{}
	for _, id := range gofa.ImplantSetKeyAttrs {
		isKey[id] = true
	}
	for _, id := range attrIDs {
		d, ok := disp[id]
		switch {
		case isKey[id]:
			// A set key is always carried, with an empty name when the SDE has none.
			if !ok || d.Name == "" {
				ex.Attrs[id] = attrDisplay{}
			} else {
				ex.Attrs[id] = attrDisplay{Name: d.Name, UnitID: d.UnitID, Unit: d.Unit}
			}
		case ok && d.Published && d.Name != "":
			ex.Attrs[id] = attrDisplay{Name: d.Name, UnitID: d.UnitID, Unit: d.Unit}
		}
	}
	return ex, nil
}

func main() {
	in := flag.String("sde", "", "SDE SQLite file")
	out := flag.String("out", "", "output folder")
	version := flag.String("version", "", "SDE build id (default: contents of <sde>.build)")
	flag.Parse()
	if err := run(*in, *out, *version); err != nil {
		slog.Error("sdepack failed", "err", err)
		os.Exit(1)
	}
}

func run(in, out, version string) error {
	if in == "" || out == "" {
		return errors.New("both -sde and -out are required")
	}
	if version == "" {
		b, err := os.ReadFile(in + ".build")
		if err != nil {
			return fmt.Errorf("read build id: %w", err)
		}
		version = strings.TrimSpace(string(b))
	}
	if version == "" {
		return errors.New("the SDE build id is empty")
	}
	s, err := sde.OpenWithReload(in, 0)
	if err != nil {
		return fmt.Errorf("open sde: %w", err)
	}
	defer s.Close()

	sub, err := s.ExportSubset(version)
	if err != nil {
		return fmt.Errorf("export subset: %w", err)
	}
	var subRaw bytes.Buffer
	if err := sub.WriteJSON(&subRaw); err != nil {
		return fmt.Errorf("write subset: %w", err)
	}

	ids := make([]int, 0, len(sub.Types))
	for _, t := range sub.Types {
		ids = append(ids, t.ID)
	}
	ex, err := buildExtras(s, ids, version, implantAttrIDs(sub.Types))
	if err != nil {
		return err
	}
	var exRaw bytes.Buffer
	enc := json.NewEncoder(&exRaw) // map keys are sorted by encoding/json
	if err := enc.Encode(&ex); err != nil {
		return fmt.Errorf("encode extras: %w", err)
	}

	files := map[string][]byte{}
	for name, raw := range map[string][]byte{"subset.json.gz": subRaw.Bytes(), "extras.json.gz": exRaw.Bytes()} {
		gz, err := gzipBytes(raw)
		if err != nil {
			return err
		}
		files[name] = gz
	}
	names := make([]string, 0, len(files))
	for n := range files {
		names = append(names, n)
	}
	sort.Strings(names)
	var man strings.Builder
	for _, n := range names {
		sum := sha256.Sum256(files[n])
		fmt.Fprintf(&man, "%s  %d  %s\n", hex.EncodeToString(sum[:]), len(files[n]), n)
	}
	fmt.Fprintf(&man, "sdeVersion %s\n", version)
	files["MANIFEST"] = []byte(man.String())

	if err := os.MkdirAll(out, 0o755); err != nil {
		return err
	}
	for n, b := range files {
		if err := os.WriteFile(filepath.Join(out, n), b, 0o644); err != nil {
			return err
		}
		slog.Info("wrote", "file", n, "bytes", len(b))
	}
	slog.Info("pack written", "sdeVersion", version, "types", len(sub.Types), "rawSubset", subRaw.Len(), "rawExtras", exRaw.Len())
	return nil
}

// gzipBytes compresses at the best level with an empty header (no mtime, no name), so the output is reproducible.
func gzipBytes(raw []byte) ([]byte, error) {
	var buf bytes.Buffer
	w, err := gzip.NewWriterLevel(&buf, gzip.BestCompression)
	if err != nil {
		return nil, err
	}
	if _, err := w.Write(raw); err != nil {
		return nil, err
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
