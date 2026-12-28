package main

import (
	"compress/gzip"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"eve-cyno.dev/go/data/dogma"
	"eve-cyno.dev/go/data/fit/gofa"
	"eve-cyno.dev/go/data/sde"
)

// fakeFacts is a factsSource whose type-facts query fails.
type fakeFacts struct{ err error }

func (f fakeFacts) TypeFactsForChecked(ids []int) (map[int]sde.TypeFacts, error) {
	return map[int]sde.TypeFacts{ids[0]: {GroupID: 1, Group: "g"}}, f.err
}
func (f fakeFacts) AlphaCloneSkills() (map[int]int, error) { return map[int]int{3300: 5}, nil }
func (f fakeFacts) AttributeDisplays(ids []int) (map[int]sde.AttrDisplay, error) {
	out := map[int]sde.AttrDisplay{}
	for _, id := range ids {
		switch {
		case id == 1550 || id == 5798: // SDE has no name or no row
		case id == 9999: // unpublished
			out[id] = sde.AttrDisplay{Name: "Hidden", Published: false}
		default:
			out[id] = sde.AttrDisplay{Name: "n", UnitID: 104, Unit: "x", Published: true}
		}
	}
	return out, nil
}

// A partial facts read must never become a pack: the generator fails and names the cause.
func TestSdepack_FailsOnFactsError(t *testing.T) {
	_, err := buildExtras(fakeFacts{err: errors.New("disk I/O error")}, []int{34, 35}, "1_20260101", nil)
	if err == nil {
		t.Fatal("buildExtras returned no error for a failed facts query")
	}
	if !strings.Contains(err.Error(), "disk I/O error") {
		t.Fatalf("the error does not carry the cause: %v", err)
	}
	ex, err := buildExtras(fakeFacts{}, []int{34, 35}, "1_20260101", implantAttrIDs([]dogma.SubsetType{{Category: 20, Group: 300, Attrs: map[int]float64{9999: 1, 2000: 1}}, {Category: 20, Group: 303, Attrs: map[int]float64{3000: 1}}}))
	if err != nil || ex.Groups[1] != "g" || ex.AlphaSkills[3300] != 5 {
		t.Fatalf("a good read gave %+v, %v", ex, err)
	}
	if ex.Format != 2 {
		t.Fatalf("format %d", ex.Format)
	}
	for _, k := range gofa.ImplantSetKeyAttrs {
		if _, ok := ex.Attrs[k]; !ok {
			t.Fatalf("set key %d missing", k)
		}
	}
	if len(gofa.ImplantSetKeyAttrs) != 27 {
		t.Fatalf("%d set keys", len(gofa.ImplantSetKeyAttrs))
	}
	if ex.Attrs[1550].Name != "" || ex.Attrs[5798] != (attrDisplay{}) {
		t.Fatalf("unnamed keys must be empty: %+v %+v", ex.Attrs[1550], ex.Attrs[5798])
	}
	if ex.Attrs[2000].Name != "n" || ex.Attrs[2000].UnitID != 104 || ex.Attrs[2000].Unit != "x" {
		t.Fatalf("carried attr: %+v", ex.Attrs[2000])
	}
	if _, ok := ex.Attrs[9999]; ok {
		t.Fatal("unpublished attr kept")
	}
	if _, ok := ex.Attrs[3000]; ok {
		t.Fatal("booster-group attr kept")
	}
}

// The real pack: run the generator on the data repo's SDE (skipped when it is absent), read extras.json.gz back
// and check the 27 set keys; the nine the SDE does not name carry an empty name.
func TestSdepack_RealSDEExtrasCarryAllSetKeys(t *testing.T) {
	in := os.Getenv("SDEPACK_SDE")
	if in == "" {
		in = filepath.Join("..", "..", "..", "..", "eve-cyno-data", "data", "sde", "sde.sqlite")
	}
	if _, err := os.Stat(in); err != nil {
		t.Skip("no SDE at " + in)
	}
	out := t.TempDir()
	if err := run(in, out, "test_1"); err != nil {
		t.Fatal(err)
	}
	f, err := os.Open(filepath.Join(out, "extras.json.gz"))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	zr, err := gzip.NewReader(f)
	if err != nil {
		t.Fatal(err)
	}
	var ex extras
	if err := json.NewDecoder(zr).Decode(&ex); err != nil {
		t.Fatal(err)
	}
	if ex.Format != 2 || len(ex.Attrs) == 0 {
		t.Fatalf("format %d, %d attrs", ex.Format, len(ex.Attrs))
	}
	if len(gofa.ImplantSetKeyAttrs) != 27 {
		t.Fatalf("%d set keys", len(gofa.ImplantSetKeyAttrs))
	}
	for _, k := range gofa.ImplantSetKeyAttrs {
		if _, ok := ex.Attrs[k]; !ok {
			t.Fatalf("set key %d missing", k)
		}
	}
	unnamed := map[int]bool{1550: true, 1552: true, 1553: true, 1554: true, 1569: true, 1570: true, 1571: true, 1572: true, 5798: true}
	for _, k := range gofa.ImplantSetKeyAttrs {
		if unnamed[k] != (ex.Attrs[k].Name == "") {
			t.Fatalf("key %d name %q, unnamed=%v", k, ex.Attrs[k].Name, unnamed[k])
		}
	}
}
