package engine

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
	"testing"

	"eve-cyno.dev/go/data/fit/gofa"
	"github.com/stretchr/testify/require"
)

func gunzip(t *testing.T, b []byte) []byte {
	t.Helper()
	r, err := gzip.NewReader(bytes.NewReader(b))
	require.NoError(t, err)
	out, err := io.ReadAll(r)
	require.NoError(t, err)
	return out
}

// manifest parses the MANIFEST format of pack.go: "<sha256>  <bytes>  <name>" lines and one "sdeVersion <v>" line.
func manifest(t *testing.T, m []byte) (files map[string][2]string, sdeVersion string) {
	t.Helper()
	files = map[string][2]string{}
	for _, ln := range strings.Split(strings.TrimSpace(string(m)), "\n") {
		f := strings.Fields(ln)
		switch {
		case len(f) == 2 && f[0] == "sdeVersion":
			sdeVersion = f[1]
		case len(f) == 3:
			files[f[2]] = [2]string{f[0], f[1]}
		default:
			t.Fatalf("MANIFEST line not understood: %q", ln)
		}
	}
	return files, sdeVersion
}

func TestEnginePackMatchesManifest(t *testing.T) {
	p, err := EmbeddedPack()
	require.NoError(t, err)
	files, ver := manifest(t, p.Manifest)
	require.NotEmpty(t, ver, "MANIFEST names the sdeVersion")
	for name, data := range map[string][]byte{"subset.json.gz": p.Subset, "extras.json.gz": p.Extras} {
		want, ok := files[name]
		require.True(t, ok, "MANIFEST lists %s", name)
		sum := sha256.Sum256(data)
		require.Equal(t, want[0], hex.EncodeToString(sum[:]), name+" sha256")
		require.Equal(t, want[1], strconv.Itoa(len(data)), name+" size")
	}
	require.NoError(t, p.Verify())
}

func TestEnginePackSubsetFormatAndVersions(t *testing.T) {
	p, err := EmbeddedPack()
	require.NoError(t, err)
	var sub struct {
		Format     int    `json:"format"`
		SDEVersion string `json:"sdeVersion"`
	}
	require.NoError(t, json.Unmarshal(gunzip(t, p.Subset), &sub))
	require.Equal(t, 2, sub.Format, "subset format 2 (character type, metaGroup, parent, attribute defaults)")
	require.NotEmpty(t, sub.SDEVersion)
	var ex Extras
	require.NoError(t, json.Unmarshal(gunzip(t, p.Extras), &ex))
	require.Equal(t, 2, ex.Format, "extras format")
	require.Equal(t, sub.SDEVersion, ex.SDEVersion, "extras and subset share one SDE build")
	_, ver := manifest(t, p.Manifest)
	require.Equal(t, sub.SDEVersion, ver)
	require.NotEmpty(t, ex.AlphaSkills, "the Alpha skill table is in the extras")
	require.NotEmpty(t, ex.Groups)
	require.NotEmpty(t, ex.Categories)
}

func TestEnginePackVerifyRejectsTampering(t *testing.T) {
	p, err := EmbeddedPack()
	require.NoError(t, err)
	require.NoError(t, p.Verify())

	bad := p
	bad.Subset = append(append([]byte{}, p.Subset...), 0)
	require.Error(t, bad.Verify(), "a changed subset fails the sha256 check")

	bad = p
	bad.Extras = append(append([]byte{}, p.Extras...), 0)
	require.Error(t, bad.Verify())

	bad = p
	bad.Manifest = []byte(strings.Replace(string(p.Manifest), "sdeVersion ", "sdeVersion X", 1))
	require.Error(t, bad.Verify(), "a MANIFEST sdeVersion that differs from the subset fails")

	bad = p
	bad.Manifest = nil
	require.Error(t, bad.Verify())
}

func TestEnginePackHashVersionParsesToOne(t *testing.T) {
	e := sharedEngine(t)
	require.Equal(t, 1, e.Meta.HashVersion)
	require.Equal(t, "h1", fmt.Sprintf("h%d", e.Meta.HashVersion))
	require.NotEmpty(t, e.Meta.SDEVersion)
	require.True(t, strings.HasPrefix(e.Meta.Version, "1+"), e.Meta.Version)
}

// Format 2 carries the character type (1373): without it a charID modifier would fall back to the ship.
func TestPack_Format2HasCharacter(t *testing.T) {
	e := sharedEngine(t)
	d := e.Store.GetDogma(characterTypeID)
	require.NotEmpty(t, d, "type 1373 is in the pack with its attributes")
	require.Contains(t, d, 192, "the character's maxLockedTargets (attribute 192)")
	manifest, err := os.ReadFile("sdepack/MANIFEST")
	require.NoError(t, err)
	require.Contains(t, string(manifest), "\nsdeVersion "+e.Meta.SDEVersion+"\n")
}

// The character is a modelling item, never a thing a pilot searches for or fits.
func TestPack_SearchNeverReturnsTheCharacter(t *testing.T) {
	e := sharedEngine(t)
	for _, c := range []string{"", "ship", "module", "charge", "drone", "implant", "subsystem"} {
		cursor := ""
		for {
			r := search(t, e, SearchReq{Category: c, Limit: 100, Cursor: cursor})
			require.NotContains(t, ids(r.Items), characterTypeID, "category %q", c)
			if r.Cursor == "" {
				break
			}
			cursor = r.Cursor
		}
	}
	for _, q := range []string{"character", "capsuleer", "1373"} {
		require.NotContains(t, ids(search(t, e, SearchReq{Query: q, Limit: 100}).Items), characterTypeID, q)
	}
	for _, se := range e.Search {
		require.NotEqual(t, characterTypeID, se.TypeID)
	}
}

func TestPack_ExtrasCarryAttrsAndSetKeys(t *testing.T) {
	p, err := EmbeddedPack()
	require.NoError(t, err)
	ex, err := readExtras(p.Extras)
	require.NoError(t, err)
	for _, k := range gofa.ImplantSetKeyAttrs {
		require.Contains(t, ex.Attrs, k, "set key %d", k)
	}
	for _, k := range []int{1550, 1552, 1553, 1554, 1569, 1570, 1571, 1572, 5798} {
		if ex.Attrs[k].Name == "" {
			continue
		}
		t.Logf("key %d is named %q", k, ex.Attrs[k].Name)
	}
}

func TestPack_ReadExtrasRefusesMissingAttrs(t *testing.T) {
	mk := func(attrs map[int]AttrDisplay) []byte {
		ex := Extras{Format: 2, SDEVersion: "1_x", Groups: map[int]string{1: "g"}, Categories: map[int]string{1: "c"},
			AlphaSkills: map[int]int{3300: 5}, Attrs: attrs}
		raw, err := json.Marshal(ex)
		require.NoError(t, err)
		var buf bytes.Buffer
		zw := gzip.NewWriter(&buf)
		_, _ = zw.Write(raw)
		require.NoError(t, zw.Close())
		return buf.Bytes()
	}
	full := map[int]AttrDisplay{}
	for _, k := range gofa.ImplantSetKeyAttrs {
		full[k] = AttrDisplay{}
	}
	_, err := readExtras(mk(full))
	require.NoError(t, err)

	_, err = readExtras(mk(nil))
	require.Error(t, err, "empty Attrs")

	part := map[int]AttrDisplay{}
	for k, v := range full {
		part[k] = v
	}
	delete(part, gofa.ImplantSetKeyAttrs[0])
	_, err = readExtras(mk(part))
	require.ErrorContains(t, err, "set key")
}
