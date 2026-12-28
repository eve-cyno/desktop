// Command genroutes generates the ESI broker's route→scope table (cynod/internal/broker/routes_gen.go) and the
// scope lists the host reads (host/src/schemas/esi-scopes.json) from ESI's OpenAPI document. Run it by hand when
// the document changes; the build and the tests never touch the network.
//
//	go run ./tools/genroutes -out-go internal/broker/routes_gen.go -out-json ../host/src/schemas/esi-scopes.json
//	go run ./tools/genroutes -in openapi.json ...   (reads a saved document instead of fetching)
package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"go/format"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const (
	documentURL   = "https://esi.evetech.net/meta/openapi.json"
	compatibility = "2026-08-18" // esi.DefaultCompatibilityDate
	userAgent     = "EVE-Cyno-genroutes/1 (+https://eve-cyno.dev; eve:Bythlak)"
	maxDocument   = 32 << 20
)

// standard is the bundle requested at first sign-in, in its documented order; the generated JSON sorts it.
var standard = []string{
	"esi-location.read_location.v1", "esi-location.read_ship_type.v1", "esi-location.read_online.v1",
	"esi-skills.read_skills.v1", "esi-skills.read_skillqueue.v1",
	"esi-clones.read_clones.v1", "esi-clones.read_implants.v1",
	"esi-wallet.read_character_wallet.v1", "esi-assets.read_assets.v1",
	"esi-fittings.read_fittings.v1", "esi-characters.read_contacts.v1",
}

// perCharacter are the ESI scopes the host asks per character: a plugin that holds one as a granted
// scope, optional or required, gets it asked only of the characters the user turns it on for. The six corporation-role scopes of the
// Assets plugin, and write_fittings, which a character grants on its own for saving fittings.
// Also read_blueprints of the character (its own group, "blueprint details")
// and read_blueprints of the corporation (a seventh scope of "corporation data"), and
// structure_markets (its own group, "structure markets"), a registered portal read scope outside allRead, through perCharacterPortalRead.
// Each is a read scope of the document, a write scope on perCharacterWrite or a portal scope on perCharacterPortalRead, and none is in
// standard (a bundled scope is asked of everyone anyway). A change to this list needs an explicit maintainer decision.
var perCharacter = []string{
	"esi-characters.read_corporation_roles.v1", "esi-assets.read_corporation_assets.v1", "esi-corporations.read_divisions.v1",
	"esi-markets.read_corporation_orders.v1", "esi-industry.read_corporation_jobs.v1", "esi-wallet.read_corporation_wallets.v1",
	"esi-fittings.write_fittings.v1", "esi-characters.read_blueprints.v1", "esi-corporations.read_blueprints.v1",
	"esi-markets.structure_markets.v1",
}

// perCharacterWrite is the explicit allow-list of write scopes perCharacter may hold: only write_fittings.
// write_waypoint and open_window stay unmarked. Each entry must be one of writeScopes. Widening it is a maintainer decision.
var perCharacterWrite = []string{"esi-fittings.write_fittings.v1"}

// perCharacterPortalRead is the explicit allow-list of portal scopes perCharacter may hold although they are not read scopes by name: only structure_markets, the read of a structure's market, which no read bundle holds (only Everything). Each entry must
// be on portalScopes and not on writeScopes. search_structures, manage_planets and the other portal scopes stay unmarked. Widening it is a
// maintainer decision.
var perCharacterPortalRead = []string{"esi-markets.structure_markets.v1"}

// perCharacterGroups names the group of each perCharacter scope in the host's words (the Characters line, the turn-on button and the
// prompt note): a plugin gets one Characters line per group it holds.
var perCharacterGroups = map[string]string{
	"esi-characters.read_corporation_roles.v1": "corporation data", "esi-assets.read_corporation_assets.v1": "corporation data",
	"esi-corporations.read_divisions.v1": "corporation data", "esi-markets.read_corporation_orders.v1": "corporation data",
	"esi-industry.read_corporation_jobs.v1": "corporation data", "esi-wallet.read_corporation_wallets.v1": "corporation data",
	"esi-fittings.write_fittings.v1": "saving fittings", "esi-characters.read_blueprints.v1": "blueprint details",
	"esi-corporations.read_blueprints.v1": "corporation data", "esi-markets.structure_markets.v1": "structure markets",
}

// writeScopes are registered for the app although they are not read scopes; a plugin asks for one on demand.
var writeScopes = []string{"esi-fittings.write_fittings.v1", "esi-ui.open_window.v1", "esi-ui.write_waypoint.v1"}

// portalScopes are the scopes of routes the developer portal registration now holds that are not read scopes by name.
var portalScopes = []string{"esi-markets.structure_markets.v1", "esi-search.search_structures.v1", "esi-planets.manage_planets.v1",
	"esi-corporations.track_members.v1", "esi.activity.char:read", "esi.cosmetic.char:read"}

type document struct {
	Info struct {
		Version string `json:"version"`
	} `json:"info"`
	Security   json.RawMessage                       `json:"security"`
	Paths      map[string]map[string]json.RawMessage `json:"paths"`
	Components struct {
		Schemas         map[string]schema    `json:"schemas"`
		Parameters      map[string]parameter `json:"parameters"`
		SecuritySchemes map[string]struct {
			Flows map[string]struct {
				Scopes map[string]string `json:"scopes"`
			} `json:"flows"`
		} `json:"securitySchemes"`
	} `json:"components"`
}

type operation struct {
	Security   []map[string][]string `json:"security"`
	Parameters []parameter           `json:"parameters"`
}

type parameter struct {
	Ref    string  `json:"$ref"`
	Name   string  `json:"name"`
	In     string  `json:"in"`
	Schema *schema `json:"schema"`
}

type schema struct {
	Ref    string `json:"$ref"`
	Type   string `json:"type"`
	Format string `json:"format"`
}

// route is one table entry. UUIDParams names the path parameters that are UUIDs; every other {…} segment is an integer.
type route struct {
	Method, Template, Scope string
	UUIDParams              []string
}

type result struct {
	Version, SHA256 string
	Routes          []route
	Standard        []string
	AllRead         []string
	Registered      []string
	PerCharacter    []string
	// PerCharacterGroups names the group of each PerCharacter scope in the host's words.
	PerCharacterGroups map[string]string
	GoSource           []byte
	JSONSource         []byte
}

func main() {
	var in, outGo, outJSON string
	flag.StringVar(&in, "in", "", "read this OpenAPI file instead of fetching the document")
	flag.StringVar(&outGo, "out-go", "", "write the Go route table here")
	flag.StringVar(&outJSON, "out-json", "", "write the scope lists here")
	flag.Parse()
	if outGo == "" || outJSON == "" {
		fmt.Fprintln(os.Stderr, "genroutes: -out-go and -out-json are required")
		os.Exit(2)
	}
	if err := run(in, outGo, outJSON); err != nil {
		fmt.Fprintln(os.Stderr, "genroutes:", err)
		os.Exit(1)
	}
}

func run(in, outGo, outJSON string) error {
	var raw []byte
	var err error
	if in != "" {
		raw, err = os.ReadFile(in)
	} else {
		raw, err = fetch()
	}
	if err != nil {
		return err
	}
	res, err := generate(raw)
	if err != nil {
		return err
	}
	if err := writeBoth(outGo, res.GoSource, outJSON, res.JSONSource); err != nil {
		return err
	}
	fmt.Printf("version %s\nsha256 %s\nroutes %d\nstandard %d\nallRead %d\nregistered %d\n",
		res.Version, res.SHA256, len(res.Routes), len(res.Standard), len(res.AllRead), len(res.Registered))
	return nil
}

func fetch() ([]byte, error) {
	req, err := http.NewRequest(http.MethodGet, documentURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("X-Compatibility-Date", compatibility)
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Accept", "application/json")
	resp, err := (&http.Client{Timeout: 60 * time.Second}).Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%s answered %d", documentURL, resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, maxDocument))
}

// generate turns an OpenAPI document into the two generated files. It is pure and deterministic.
func generate(raw []byte) (*result, error) {
	var doc document
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, fmt.Errorf("the document is not JSON: %w", err)
	}
	if doc.Info.Version == "" || len(doc.Paths) == 0 {
		return nil, errors.New("the document has no info.version or no paths")
	}
	sum := sha256.Sum256(raw)
	res := &result{Version: doc.Info.Version, SHA256: hex.EncodeToString(sum[:])}

	all := map[string]bool{}
	for _, s := range doc.Components.SecuritySchemes["OAuth2"].Flows {
		for scope := range s.Scopes {
			all[scope] = true
		}
	}
	if len(bytes.TrimSpace(doc.Security)) > 0 && string(bytes.TrimSpace(doc.Security)) != "null" {
		return nil, errors.New("the document has a top-level security block; every route would need a scope the table cannot show")
	}
	for tmpl, item := range doc.Paths {
		var shared struct {
			Parameters []parameter `json:"parameters"`
		}
		if raw, ok := item["parameters"]; ok {
			if err := json.Unmarshal(raw, &shared.Parameters); err != nil {
				return nil, fmt.Errorf("%s: parameters: %w", tmpl, err)
			}
		}
		for method, rawOp := range item {
			if !isMethod(method) {
				continue
			}
			var op operation
			if err := json.Unmarshal(rawOp, &op); err != nil {
				return nil, fmt.Errorf("%s %s: %w", strings.ToUpper(method), tmpl, err)
			}
			scope, err := operationScope(op)
			if err != nil {
				return nil, fmt.Errorf("%s %s: %w", strings.ToUpper(method), tmpl, err)
			}
			if scope == "" {
				continue
			}
			all[scope] = true
			if strings.EqualFold(method, "get") {
				uuids, err := pathParams(&doc, tmpl, append(append([]parameter(nil), shared.Parameters...), op.Parameters...))
				if err != nil {
					return nil, fmt.Errorf("GET %s: %w", tmpl, err)
				}
				res.Routes = append(res.Routes, route{Method: "GET", Template: tmpl, Scope: scope, UUIDParams: uuids})
			}
		}
	}
	if len(res.Routes) == 0 {
		return nil, errors.New("the document yields no authenticated GET route")
	}
	sort.Slice(res.Routes, func(i, j int) bool {
		if res.Routes[i].Template != res.Routes[j].Template {
			return res.Routes[i].Template < res.Routes[j].Template
		}
		return res.Routes[i].Method < res.Routes[j].Method
	})

	reg := map[string]bool{}
	for s := range all {
		if strings.Contains(s, ".read_") {
			res.AllRead = append(res.AllRead, s)
			reg[s] = true
		}
	}
	for _, s := range append(append([]string(nil), writeScopes...), portalScopes...) {
		if !all[s] {
			return nil, fmt.Errorf("the document does not list the write scope %s", s)
		}
		reg[s] = true
	}
	res.Standard = append([]string(nil), standard...)
	for _, s := range res.Standard {
		if !contains(res.AllRead, s) {
			return nil, fmt.Errorf("the standard scope %s is not a read scope of the document", s)
		}
	}
	for _, s := range perCharacterWrite {
		if !contains(writeScopes, s) {
			return nil, fmt.Errorf("the per-character write scope %s is not a registered write scope", s)
		}
	}
	for _, s := range perCharacterPortalRead {
		switch {
		case contains(writeScopes, s):
			return nil, fmt.Errorf("the per-character portal read scope %s is a write scope", s)
		case !contains(portalScopes, s):
			return nil, fmt.Errorf("the per-character portal read scope %s is not a registered portal scope", s)
		}
	}
	seen := map[string]bool{}
	res.PerCharacterGroups = map[string]string{}
	for _, s := range perCharacter {
		switch {
		case seen[s]:
			return nil, fmt.Errorf("the per-character scope %s is listed twice", s)
		case contains(res.Standard, s):
			return nil, fmt.Errorf("the per-character scope %s is in the standard bundle", s)
		case !contains(res.AllRead, s) && !contains(perCharacterWrite, s) && !contains(perCharacterPortalRead, s):
			return nil, fmt.Errorf("the per-character scope %s is not a read scope of the document and not on the per-character write or portal-read allow-list", s)
		case strings.TrimSpace(perCharacterGroups[s]) == "":
			return nil, fmt.Errorf("the per-character scope %s has no group name", s)
		}
		seen[s] = true
		res.PerCharacter = append(res.PerCharacter, s)
		res.PerCharacterGroups[s] = perCharacterGroups[s]
	}
	for s := range perCharacterGroups {
		if !seen[s] {
			return nil, fmt.Errorf("perCharacterGroups names a group for %s, which is not a per-character scope", s)
		}
	}
	for s := range reg {
		res.Registered = append(res.Registered, s)
	}
	sort.Strings(res.AllRead)
	sort.Strings(res.Registered)
	sort.Strings(res.Standard)
	sort.Strings(res.PerCharacter)

	var err error
	if res.GoSource, err = renderGo(res); err != nil {
		return nil, err
	}
	if res.JSONSource, err = renderJSON(res); err != nil {
		return nil, err
	}
	return res, nil
}

// operationScope returns the one scope an operation needs: "" for a public operation. An operation that lists
// several scopes or several OAuth2 alternatives cannot be put in the table, so the generator refuses it.
func operationScope(op operation) (string, error) {
	var scopes []string
	for _, entry := range op.Security {
		if s, ok := entry["OAuth2"]; ok {
			scopes = append(scopes, s...)
		}
	}
	switch len(scopes) {
	case 0:
		for _, entry := range op.Security {
			if _, ok := entry["OAuth2"]; ok {
				return "", errors.New("lists an OAuth2 entry with no scope")
			}
		}
		return "", nil
	case 1:
		return scopes[0], nil
	default:
		return "", fmt.Errorf("needs %d scopes (%s); the table holds one", len(scopes), strings.Join(scopes, ", "))
	}
}

func isMethod(m string) bool {
	switch strings.ToLower(m) {
	case "get", "put", "post", "delete", "options", "head", "patch", "trace":
		return true
	}
	return false
}

// pathParams resolves the schema of every {…} segment of tmpl (the parameter and its schema may each be a $ref) and
// returns the names of the UUID ones. An integer parameter is the default kind; any other type is an error.
func pathParams(doc *document, tmpl string, params []parameter) ([]string, error) {
	byName := map[string]*schema{}
	for _, p := range params {
		for hops := 0; p.Ref != ""; hops++ {
			name, ok := strings.CutPrefix(p.Ref, "#/components/parameters/")
			target, found := doc.Components.Parameters[name]
			if !ok || !found || hops > 8 {
				return nil, fmt.Errorf("unresolvable parameter reference %q", p.Ref)
			}
			p = target
		}
		if p.In == "path" {
			byName[p.Name] = p.Schema
		}
	}
	var uuids []string
	for _, seg := range strings.Split(tmpl, "/") {
		if !strings.HasPrefix(seg, "{") {
			continue
		}
		name := strings.Trim(seg, "{}")
		sc, ok := byName[name]
		if !ok || sc == nil {
			return nil, fmt.Errorf("path parameter %s has no schema", name)
		}
		r := *sc
		for hops := 0; r.Ref != ""; hops++ {
			target, found := doc.Components.Schemas[strings.TrimPrefix(r.Ref, "#/components/schemas/")]
			if !strings.HasPrefix(r.Ref, "#/components/schemas/") || !found || hops > 8 {
				return nil, fmt.Errorf("path parameter %s: unresolvable schema reference %q", name, r.Ref)
			}
			r = target
		}
		switch {
		case r.Type == "integer":
		case r.Type == "string" && r.Format == "uuid":
			uuids = append(uuids, name)
		default:
			return nil, fmt.Errorf("path parameter %s has the unsupported type %q (format %q); the matcher knows integer and uuid", name, r.Type, r.Format)
		}
	}
	return uuids, nil
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

func renderGo(res *result) ([]byte, error) {
	var b bytes.Buffer
	fmt.Fprintf(&b, "// Code generated by genroutes; DO NOT EDIT.\n// Source: ESI OpenAPI document version %s, SHA-256 %s.\n\npackage broker\n\n", res.Version, res.SHA256)
	b.WriteString("// generatedRoutes is every authenticated GET route of ESI and the scope it needs, sorted by template.\nvar generatedRoutes = []route{\n")
	for _, r := range res.Routes {
		if len(r.UUIDParams) > 0 {
			fmt.Fprintf(&b, "\t{Method: %q, Template: %q, Scope: %q, UUIDParams: []string{%q}},\n", r.Method, r.Template, r.Scope, strings.Join(r.UUIDParams, `", "`))
			continue
		}
		fmt.Fprintf(&b, "\t{Method: %q, Template: %q, Scope: %q},\n", r.Method, r.Template, r.Scope)
	}
	b.WriteString("}\n")
	out, err := format.Source(b.Bytes())
	if err != nil {
		return nil, fmt.Errorf("the generated Go does not format: %w", err)
	}
	return out, nil
}

func renderJSON(res *result) ([]byte, error) {
	out, err := json.MarshalIndent(struct {
		Version    string   `json:"version"`
		Standard   []string `json:"standard"`
		AllRead    []string `json:"allRead"`
		Registered []string `json:"registered"`
		// perCharacter and perCharacterGroups (scope to group name, keys sorted): the host's per-character ask.
		PerCharacter       []string          `json:"perCharacter"`
		PerCharacterGroups map[string]string `json:"perCharacterGroups"`
	}{res.Version, res.Standard, res.AllRead, res.Registered, res.PerCharacter, res.PerCharacterGroups}, "", "  ")
	if err != nil {
		return nil, err
	}
	return append(out, '\n'), nil
}

// writeBoth writes each file to a temporary file next to its target and renames both only after both were written,
// so a failed write never leaves one output updated and the other stale.
func writeBoth(pathA string, dataA []byte, pathB string, dataB []byte) error {
	tmpA, err := writeTemp(pathA, dataA)
	if err != nil {
		return err
	}
	tmpB, err := writeTemp(pathB, dataB)
	if err != nil {
		_ = os.Remove(tmpA)
		return err
	}
	if err := os.Rename(tmpA, pathA); err != nil {
		_ = os.Remove(tmpA)
		_ = os.Remove(tmpB)
		return err
	}
	if err := os.Rename(tmpB, pathB); err != nil {
		_ = os.Remove(tmpB)
		return err
	}
	return nil
}

func writeTemp(target string, data []byte) (string, error) {
	f, err := os.CreateTemp(filepath.Dir(target), filepath.Base(target)+".tmp*")
	if err != nil {
		return "", err
	}
	_, werr := f.Write(data)
	cerr := f.Close()
	if err := errors.Join(werr, cerr); err != nil {
		_ = os.Remove(f.Name())
		return "", err
	}
	return f.Name(), os.Chmod(f.Name(), 0o644)
}
