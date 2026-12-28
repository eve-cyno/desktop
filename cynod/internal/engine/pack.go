package engine

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"

	"eve-cyno.dev/go/data/dogma"
	"eve-cyno.dev/go/data/fit/gofa"
)

//go:embed sdepack/subset.json.gz sdepack/extras.json.gz sdepack/MANIFEST
var packFS embed.FS

// Pack is the embedded SDE subset: the data library's subset (format 1, gzip), the extras file (format 2,
// gzip) and the MANIFEST. MANIFEST format: one line "<sha256 hex>  <bytes>  <name>" for each of subset.json.gz and
// extras.json.gz, then one line "sdeVersion <version>". The generator (cynod/tools/sdepack) writes all three.
type Pack struct {
	Subset   []byte
	Extras   []byte
	Manifest []byte
}

// extrasFormat is the only extras layout this build reads.
const extrasFormat = 2

// EmbeddedPack returns the files checked in under sdepack/.
func EmbeddedPack() (Pack, error) {
	var p Pack
	for name, dst := range map[string]*[]byte{"subset.json.gz": &p.Subset, "extras.json.gz": &p.Extras, "MANIFEST": &p.Manifest} {
		b, err := packFS.ReadFile("sdepack/" + name)
		if err != nil {
			return Pack{}, fmt.Errorf("engine: embedded pack: %w", err)
		}
		*dst = b
	}
	return p, nil
}

// Verify checks the pack: MANIFEST sha256 and sizes match, the subset is format 1, the extras sdeVersion equals the
// subset's and is not empty.
func (p Pack) Verify() error {
	_, err := p.verify()
	return err
}

// verify is Verify that also returns the pack's SDE version.
func (p Pack) verify() (string, error) {
	files, manVer, err := parseManifest(p.Manifest)
	if err != nil {
		return "", err
	}
	for name, data := range map[string][]byte{"subset.json.gz": p.Subset, "extras.json.gz": p.Extras} {
		want, ok := files[name]
		if !ok {
			return "", fmt.Errorf("engine: pack: MANIFEST does not list %s", name)
		}
		sum := sha256.Sum256(data)
		if hex.EncodeToString(sum[:]) != want.sum || strconv.Itoa(len(data)) != want.size {
			return "", fmt.Errorf("engine: pack: %s does not match MANIFEST", name)
		}
	}
	format, subVer, err := subsetHeader(p.Subset)
	if err != nil {
		return "", err
	}
	if format != dogma.SubsetFormat {
		return "", fmt.Errorf("engine: pack: subset format %d, this build reads %d", format, dogma.SubsetFormat)
	}
	if subVer == "" {
		return "", errors.New("engine: pack: the subset has no sdeVersion")
	}
	if manVer != subVer {
		return "", fmt.Errorf("engine: pack: MANIFEST sdeVersion %q differs from the subset's %q", manVer, subVer)
	}
	ex, err := readExtras(p.Extras)
	if err != nil {
		return "", err
	}
	if ex.SDEVersion != subVer {
		return "", fmt.Errorf("engine: pack: extras sdeVersion %q differs from the subset's %q", ex.SDEVersion, subVer)
	}
	return subVer, nil
}

type manifestEntry struct{ sum, size string }

func parseManifest(m []byte) (map[string]manifestEntry, string, error) {
	files := map[string]manifestEntry{}
	ver := ""
	for _, ln := range strings.Split(strings.TrimSpace(string(m)), "\n") {
		f := strings.Fields(ln)
		switch {
		case len(f) == 2 && f[0] == "sdeVersion":
			ver = f[1]
		case len(f) == 3:
			files[f[2]] = manifestEntry{sum: f[0], size: f[1]}
		default:
			return nil, "", fmt.Errorf("engine: pack: MANIFEST line not understood: %q", ln)
		}
	}
	if ver == "" {
		return nil, "", errors.New("engine: pack: MANIFEST has no sdeVersion")
	}
	return files, ver, nil
}

// subsetHeader reads "format" and "sdeVersion" from the start of the subset JSON without decoding the types.
func subsetHeader(gz []byte) (format int, sdeVersion string, err error) {
	zr, err := gzip.NewReader(bytes.NewReader(gz))
	if err != nil {
		return 0, "", fmt.Errorf("engine: pack: subset: %w", err)
	}
	defer zr.Close()
	dec := json.NewDecoder(zr)
	if tok, err := dec.Token(); err != nil || tok != json.Delim('{') {
		return 0, "", errors.New("engine: pack: subset is not a JSON object")
	}
	seen := 0
	for seen < 2 && dec.More() {
		k, err := dec.Token()
		if err != nil {
			return 0, "", fmt.Errorf("engine: pack: subset: %w", err)
		}
		switch k {
		case "format":
			err = dec.Decode(&format)
			seen++
		case "sdeVersion":
			err = dec.Decode(&sdeVersion)
			seen++
		default:
			var skip json.RawMessage
			err = dec.Decode(&skip)
		}
		if err != nil {
			return 0, "", fmt.Errorf("engine: pack: subset: %w", err)
		}
	}
	return format, sdeVersion, nil
}

func readExtras(gz []byte) (Extras, error) {
	var ex Extras
	zr, err := gzip.NewReader(bytes.NewReader(gz))
	if err != nil {
		return ex, fmt.Errorf("engine: pack: extras: %w", err)
	}
	defer zr.Close()
	b, err := io.ReadAll(zr)
	if err != nil {
		return ex, fmt.Errorf("engine: pack: extras: %w", err)
	}
	if err := json.Unmarshal(b, &ex); err != nil {
		return ex, fmt.Errorf("engine: pack: extras: %w", err)
	}
	if ex.Format != extrasFormat {
		return ex, fmt.Errorf("engine: pack: extras format %d, this build reads %d", ex.Format, extrasFormat)
	}
	if ex.SDEVersion == "" {
		return ex, errors.New("engine: pack: the extras have no sdeVersion")
	}
	if len(ex.AlphaSkills) == 0 || len(ex.Groups) == 0 || len(ex.Categories) == 0 {
		return ex, errors.New("engine: pack: the extras lack groups, categories or the Alpha skill table")
	}
	if len(ex.Attrs) == 0 {
		return ex, errors.New("engine: pack: the extras have no attribute labels")
	}
	for _, k := range gofa.ImplantSetKeyAttrs {
		if _, ok := ex.Attrs[k]; !ok {
			return ex, fmt.Errorf("engine: pack: the extras lack implant set key attribute %d", k)
		}
	}
	return ex, nil
}
