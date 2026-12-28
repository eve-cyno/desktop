package engine

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"runtime/debug"
	"sort"
	"strconv"
	"strings"
	"sync"

	"eve-cyno.dev/go/data/dogma"
	"eve-cyno.dev/go/data/fit"
	"eve-cyno.dev/go/data/fit/gofa"
	"eve-cyno.dev/go/data/fit/solve"
)

// SDE ids the engine reads itself (the method files cite these in their comments too).
const (
	categoryShip      = 6  // invCategories: Ship
	categorySkill     = 16 // invCategories: Skill
	categoryModule    = 7  // Module (rigs included)
	categoryCharge    = 8  // Charge
	categoryDrone     = 18 // Drone
	categoryImplant   = 20 // Implant
	categorySubsystem = 32 // Subsystem

	effectLauncher = 40 // effect launcherFitted: a missile launcher hardpoint
	effectTurret   = 42 // effect turretFitted: a turret hardpoint

	attrChargeSize = 128 // chargeSize

	// characterTypeID is the pilot item of subset format 2: a charID modifier targets it. It is not a thing to search or fit.
	characterTypeID = 1373
)

// chargeGroupAttrs are the module attributes naming the charge groups it takes (chargeGroup1..5).
var chargeGroupAttrs = [5]int{604, 605, 606, 609, 610}

// Engine is the loaded state every handler shares. The exported field names are the contract with the tests (they read
// Store, Extras and Meta); the SDE state is immutable after Load, so handlers need no lock. The solver's state is the
// exception: the evaluation pool and the catalog start on the first solve (sync.Once), and Close stops the pool.
type Engine struct {
	Store    *dogma.Store
	Gofa     *gofa.Engine // default ammo off
	GofaAmmo *gofa.Engine // default ammo on (Gofa.WithDefaultAmmo())
	Legality *fit.Legality
	Extras   Extras
	Meta     Meta

	// sub is the decoded subset the Store reads; the solver's catalog indexes the same one.
	sub *dogma.Subset
	// gofaPruned and gofaAmmoPruned are Gofa and GofaAmmo with skill pruning: the solver's evaluations (byte-equal to
	// the full engine, TestPrune_EqualsFull in the data repository).
	gofaPruned, gofaAmmoPruned *gofa.Engine
	// workers is W, the evaluation pool size: min(8, max(1, NumCPU-1)).
	workers int
	// meter is the running mean of one evaluation's time (info evalMs); a field, so two engines never share it.
	meter *evalMeter
	// convMean is the running mean of evaluations per finished convert pair, over convN pairs (evalmeter.go); guarded by convMu.
	convMu   sync.Mutex
	convMean float64
	convN    int

	poolOnce  sync.Once
	evalPool  *pool
	poolMu    sync.Mutex // guards closed against a pool start racing Close
	closed    bool
	catOnce   sync.Once
	catalogue *solve.Catalog
	// jobs is the job table (jobs.go); it has its own lock.
	jobs *jobTable

	// Search lists the published types the search and itemInfo methods serve, sorted by lower-cased name, then id.
	Search []SearchEntry
	// ImplantSets are the implant sets, built once at Load (implantsets.go); read-only after.
	ImplantSets []ImplantSetRow
	// Charges lists the published charges by group id, each list sorted by type id.
	Charges map[int][]ChargeEntry
	// skills is the set of skill type ids of the pack (SkillInput levels outside it are ignored and counted).
	skills map[int]bool
	// CursorTag is the first 8 hex digits of sha256(sdeVersion); a search cursor carries it.
	CursorTag string
}

// SearchEntry is one row of the search index.
type SearchEntry struct {
	TypeID   int
	Name     string
	Lower    string // lower-cased Name
	Category string // "ship", "module", "charge", "drone", "implant" or "subsystem"
	Group    int
	Slot     string // GetModuleSlot, "" when none
	MetaTier int    // extras meta group id, 1 when absent
	// ImplantSlot is attribute 331 (1 to 10) of an implant; 0 for every other entry and for Genolution AU-79 (79).
	ImplantSlot int
	// SubsystemSlot is attribute 1366 (125 to 128) of a subsystem module; 0 for every other entry.
	SubsystemSlot int
	Race          string // ships only: the SDE race name read from the racial ship skill the hull requires (see shipRace); "" when none
}

// ChargeEntry is a published charge. Size is nil when the charge has no chargeSize attribute (attr 128).
type ChargeEntry struct {
	TypeID int
	Size   *float64
}

// searchCategoryNames maps SDE category ids to the wire category names of searchItems.
var searchCategoryNames = map[int]string{
	categoryShip: "ship", categoryModule: "module", categoryCharge: "charge",
	categoryDrone: "drone", categoryImplant: "implant", categorySubsystem: "subsystem",
}

// Load builds an Engine from a pack: it verifies the pack, decodes the subset and extras, and builds every index
// the methods share.
func Load(p Pack) (*Engine, error) {
	sdeVersion, err := p.verify()
	if err != nil {
		return nil, err
	}
	hv, err := hashVersionNumber(fit.HashVersion)
	if err != nil {
		return nil, err
	}
	zr, err := gzip.NewReader(bytes.NewReader(p.Subset))
	if err != nil {
		return nil, fmt.Errorf("engine: load subset: %w", err)
	}
	defer zr.Close()
	var sub dogma.Subset
	if err := json.NewDecoder(zr).Decode(&sub); err != nil {
		return nil, fmt.Errorf("engine: load subset: %w", err)
	}
	ex, err := readExtras(p.Extras)
	if err != nil {
		return nil, err
	}
	store := dogma.NewStore(&sub)
	al, err := fit.LoadAlphaAllowlist(alphaSkills(ex.AlphaSkills))
	if err != nil {
		return nil, fmt.Errorf("engine: load: %w", err)
	}
	plain := gofa.New(store)
	sum := sha256.Sum256([]byte(sdeVersion))
	e := &Engine{
		Store: store, Gofa: plain, GofaAmmo: plain.WithDefaultAmmo(),
		Legality:  fit.NewLegality(dogmaSkills{store}, al),
		Extras:    ex,
		Meta:      Meta{Version: engineVersion(), SDEVersion: sdeVersion, HashVersion: hv},
		Charges:   map[int][]ChargeEntry{},
		CursorTag: hex.EncodeToString(sum[:])[:8],
		sub:       &sub,
		workers:   gofa.DefaultWorkers(),
		meter:     &evalMeter{},
	}
	e.gofaPruned, e.gofaAmmoPruned = e.Gofa.WithPruning(), e.GofaAmmo.WithPruning()
	e.jobs = newJobTable(e)
	e.skills = make(map[int]bool)
	for _, id := range store.GetSkillTypeIDs() {
		e.skills[id] = true
	}
	e.buildIndexes(&sub)
	return e, nil
}

// pool returns the evaluation pool, started on first use. After Close it returns nil.
func (e *Engine) pool() *pool {
	e.poolMu.Lock()
	defer e.poolMu.Unlock()
	if e.closed {
		return nil
	}
	e.poolOnce.Do(func() { e.evalPool = newPool(e.workers) })
	return e.evalPool
}

// catalog returns the solver's view of the subset, built on first use.
func (e *Engine) catalog() *solve.Catalog {
	e.catOnce.Do(func() { e.catalogue = solve.NewCatalog(e.sub) })
	return e.catalogue
}

// Close cancels every job and waits for the job runner, then stops the evaluation pool once the evaluations already
// queued have settled; a solve or a jobStart after Close answers internal. Run calls it on the way out. It is safe to
// call twice.
func (e *Engine) Close() {
	e.jobs.close()
	e.poolMu.Lock()
	e.closed = true
	p := e.evalPool
	e.poolMu.Unlock()
	if p != nil {
		p.close()
	}
}

// buildIndexes fills the search and charge indexes from the published types of the subset.
func (e *Engine) buildIndexes(sub *dogma.Subset) {
	skillNames := map[int]string{}
	var implantIDs []int
	implantNames := map[int]string{}
	for i := range sub.Types {
		if sub.Types[i].Category == categorySkill {
			skillNames[sub.Types[i].ID] = sub.Types[i].Name
		}
	}
	for i := range sub.Types {
		t := &sub.Types[i]
		if t.Unpublished {
			continue
		}
		if t.Category == categoryCharge {
			ce := ChargeEntry{TypeID: t.ID}
			if s, ok := t.Attrs[attrChargeSize]; ok {
				ce.Size = &s
			}
			e.Charges[t.Group] = append(e.Charges[t.Group], ce)
		}
		cat, ok := searchCategoryNames[t.Category]
		if !ok {
			continue
		}
		se := SearchEntry{TypeID: t.ID, Name: t.Name, Lower: strings.ToLower(t.Name), Category: cat, Group: t.Group, MetaTier: 1}
		if s := e.Store.GetModuleSlot(t.ID); s != nil {
			se.Slot = *s
		}
		if se.Slot == "subsystem" {
			se.SubsystemSlot = int(e.Store.GetDogma(t.ID)[attrSubsystemSlotKind])
		}
		if m, ok := e.Extras.MetaGroup[t.ID]; ok {
			se.MetaTier = m
		}
		if t.Category == categoryImplant {
			se.ImplantSlot = e.implantSlotOf(t.ID)
			implantIDs = append(implantIDs, t.ID)
			implantNames[t.ID] = t.Name
		}
		if t.Category == categoryShip {
			se.Race = shipRace(t.Attrs, skillNames)
		}
		e.Search = append(e.Search, se)
	}
	sort.Slice(e.Search, func(a, b int) bool {
		x, y := e.Search[a], e.Search[b]
		if x.Lower != y.Lower {
			return x.Lower < y.Lower
		}
		return x.TypeID < y.TypeID
	})
	for _, list := range e.Charges {
		sort.Slice(list, func(a, b int) bool { return list[a].TypeID < list[b].TypeID })
	}
	e.buildImplantSets(implantIDs, implantNames)
}

// Hardpoint reports "turret" (effect 42), "launcher" (effect 40) or "" for a type.
func (e *Engine) Hardpoint(typeID int) string {
	for _, id := range e.Store.GetTypeEffectIDs(typeID) {
		switch id {
		case effectTurret:
			return "turret"
		case effectLauncher:
			return "launcher"
		}
	}
	return ""
}

// ChargesFor lists the published charges a module takes: the charge's group is one of the module's chargeGroup1..5
// (attrs 604, 605, 606, 609, 610) and, when both declare a chargeSize (attr 128), the sizes are equal. Capacity is
// not checked, as in the data library. Sorted by type id; never nil.
func (e *Engine) ChargesFor(moduleID int) []int {
	d := e.Store.GetDogma(moduleID)
	size, hasSize := d[attrChargeSize]
	out := []int{}
	seen := map[int]bool{}
	for _, a := range chargeGroupAttrs {
		g, ok := d[a]
		if !ok || seen[int(g)] {
			continue
		}
		seen[int(g)] = true
		for _, c := range e.Charges[int(g)] {
			if c.Size != nil && hasSize && *c.Size != size {
				continue
			}
			out = append(out, c.TypeID)
		}
	}
	sort.Ints(out)
	return out
}

// dogmaSkills adapts a Store to fit.LegalitySDE with the required-skill attribute pairs (skill id, level):
// 182/277, 183/278, 184/279 (requiredSkill1..3), 1285/1286, 1289/1287, 1290/1288 (requiredSkill4..6).
type dogmaSkills struct{ s *dogma.Store }

func (r dogmaSkills) GetRequiredSkillsFromDogma(typeID int) [][2]int {
	d := r.s.GetDogma(typeID)
	var out [][2]int
	for _, p := range [][2]int{{182, 277}, {183, 278}, {184, 279}, {1285, 1286}, {1289, 1287}, {1290, 1288}} {
		if s, ok := d[p[0]]; ok && s != 0 {
			out = append(out, [2]int{int(s), int(d[p[1]])})
		}
	}
	return out
}

// alphaSkills is the extras' Alpha skill table as an fit.AlphaSkillSource.
type alphaSkills map[int]int

func (a alphaSkills) AlphaCloneSkills() (map[int]int, error) { return a, nil }

// hashVersionNumber reads the number after the "h" of the data library's hash prefix ("h1" gives 1).
func hashVersionNumber(prefix string) (int, error) {
	n, err := strconv.Atoi(strings.TrimPrefix(prefix, "h"))
	if err != nil || !strings.HasPrefix(prefix, "h") || n < 1 {
		return 0, fmt.Errorf("engine: hash version %q does not parse", prefix)
	}
	return n, nil
}

// engineVersion is "<protocol>+<eve-cyno.dev/go/data version>", "<protocol>+dev" when the build does not say.
func engineVersion() string {
	v := "dev"
	if bi, ok := debug.ReadBuildInfo(); ok {
		for _, d := range bi.Deps {
			if d.Path == "eve-cyno.dev/go/data" && d.Version != "" {
				v = d.Version
				if d.Replace != nil && d.Replace.Version != "" {
					v = d.Replace.Version
				}
			}
		}
	}
	return strconv.Itoa(ENGINE_PROTOCOL) + "+" + v
}
