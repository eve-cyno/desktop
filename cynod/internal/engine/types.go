package engine

import "encoding/json"

// Wire structs of the fit engine. JSON names are camelCase; ESI objects keep snake_case.
// Decoding of requests uses json.Decoder.DisallowUnknownFields.

// EngineFit is a fit as plugins and the engine exchange it. It is the shape of the plugin API.
type EngineFit struct {
	HullTypeID int      `json:"hullTypeId"`
	Modules    []Module `json:"modules"`
	Drones     []Drone  `json:"drones"`
	Cargo      []Stack  `json:"cargo"`
	Implants   []int    `json:"implants"`
}

// Module is one fitted module. Group is "high", "mid", "low", "rig", "subsystem" or "service"; State is "online",
// "offline" or "overheat"; Index is the slot position inside the group, or nil when the plugin gave none.
type Module struct {
	Group        string `json:"group"`
	Index        *int   `json:"index"`
	TypeID       int    `json:"typeId"`
	ChargeTypeID int    `json:"chargeTypeId,omitempty"`
	State        string `json:"state"`
	Mutated      bool   `json:"mutated,omitempty"`
}

// Drone is a drone stack; Active of Quantity drones are meant to be launched.
type Drone struct {
	TypeID   int `json:"typeId"`
	Quantity int `json:"quantity"`
	Active   int `json:"active"`
}

// Stack is a cargo stack.
type Stack struct {
	TypeID   int `json:"typeId"`
	Quantity int `json:"quantity"`
}

// Meta is the engine identity every result carries.
type Meta struct {
	Version     string `json:"version"`
	SDEVersion  string `json:"sdeVersion"`
	HashVersion int    `json:"hashVersion"`
}

// SkillInput is a union: kind allV, allZero or levels (Levels pairs of skill type id and level 0..5; a skill left
// out counts 0 under the default base). Base (plugin API 1.18.0, kind levels only) is "allZero" (the default, the
// behaviour of 1.16.0: a skill left out counts 0) or "allV" (a skill left out counts V; a listed pair, level 0
// included, overrides). Implants are the pilot's active implants as type ids (a fit's own implant lines never
// apply).
type SkillInput struct {
	Kind     string    `json:"kind"`
	Levels   []IntPair `json:"levels,omitempty"`
	Base     SkillBase `json:"base,omitempty"`
	Implants []int     `json:"implants,omitempty"`
}

// IntPair is a [typeId, level] pair of SkillInput.Levels. A slice, not [2]int: the decoder would read a short pair as
// level 0 and drop a long pair's rest. checkSkills requires exactly two entries.
type IntPair []int

// PricePair is a [typeId, isk] pair of SolveOptions.Prices; checkPrices requires exactly two entries.
type PricePair []float64

// Extras is the desktop-side file next to the data library's subset: names the subset lacks and the Alpha skill table.
type Extras struct {
	Format         int            `json:"format"`
	SDEVersion     string         `json:"sdeVersion"`
	Groups         map[int]string `json:"groups"`
	Categories     map[int]string `json:"categories"`
	MetaGroupNames map[int]string `json:"metaGroupNames"`
	MetaGroup      map[int]int    `json:"metaGroup"`   // typeId to meta group id; 1 when absent
	AlphaSkills    map[int]int    `json:"alphaSkills"` // skill typeId to the highest level an Alpha clone trains
	// Attrs (format 2) are the display labels of the attributes implants carry, plus every implant set key (empty name when the SDE names none).
	Attrs map[int]AttrDisplay `json:"attrs"`
}

// AttrDisplay is the player-facing label of one dogma attribute: SDE display name, unit id (0: none) and unit label.
type AttrDisplay struct {
	Name   string `json:"name"`
	UnitID int    `json:"unitId"`
	Unit   string `json:"unit"`
}

// Requests.

type ParseReq struct {
	Text string `json:"text"`
}
type RenderReq struct {
	Fit    EngineFit `json:"fit"`
	Name   string    `json:"name"`
	Format string    `json:"format"`
}
type HashReq struct {
	Fit EngineFit `json:"fit"`
}
type SearchReq struct {
	Query      string `json:"query,omitempty"`
	Category   string `json:"category,omitempty"`
	Slot       string `json:"slot,omitempty"`
	MetaGroups []int  `json:"metaGroups,omitempty"`
	FitsHull   int    `json:"fitsHull,omitempty"`
	// ImplantSlot filters implants by attribute 331 (1 to 10); a pointer, so an explicit 0 is bad_params, not "absent".
	ImplantSlot *int `json:"implantSlot,omitempty"`
	// SubsystemSlot filters subsystems by attribute 1366: core 125, defensive 126, offensive 127, propulsion 128. Without Slot it implies slot "subsystem".
	SubsystemSlot string `json:"subsystemSlot,omitempty"`
	Limit         int    `json:"limit"`
	Cursor        string `json:"cursor,omitempty"`
}
type RequiredSkillsReq struct {
	TypeIDs []int `json:"typeIds"`
}
type CanUseReq struct {
	Skills  SkillInput `json:"skills"`
	TypeIDs []int      `json:"typeIds"`
}
type ItemInfoReq struct {
	TypeIDs []int `json:"typeIds"`
}
type EvalOptions struct {
	DefaultAmmo   *bool  `json:"defaultAmmo,omitempty"`
	DamagePattern string `json:"damagePattern,omitempty"` // an id of fit.DamagePatternIDs; empty is uniform
	// DamageWeights is a custom incoming damage split instead of a preset (never both); checkDamage validates it.
	DamageWeights *DamageWeights `json:"damageWeights,omitempty"`
}

// DamageWeights is FitDamageWeights: the four weights of a custom incoming damage split (any non-negative scale; the
// data module normalises it). A field is nil when the request left it out, which checkDamage reports.
type DamageWeights struct {
	EM        *float64 `json:"em"`
	Thermal   *float64 `json:"thermal"`
	Kinetic   *float64 `json:"kinetic"`
	Explosive *float64 `json:"explosive"`
}
type EvalReq struct {
	Fit     EngineFit    `json:"fit"`
	Skills  SkillInput   `json:"skills"`
	Options *EvalOptions `json:"options,omitempty"`
}
type ValidateReq struct {
	Fit     EngineFit        `json:"fit"`
	Skills  SkillInput       `json:"skills"`
	Options *ValidateOptions `json:"options,omitempty"`
}

// ValidateOptions: Train asks for Train lines on the violations a higher skill level lifts (kind levels only).
type ValidateOptions struct {
	Train bool `json:"train,omitempty"`
}
type ESIItem struct {
	TypeID   int    `json:"type_id"`
	Flag     string `json:"flag"`
	Quantity int    `json:"quantity"`
}
type ESIFitting struct {
	FittingID   *int      `json:"fitting_id,omitempty"`
	Name        string    `json:"name"`
	Description string    `json:"description"`
	ShipTypeID  int       `json:"ship_type_id"`
	Items       []ESIItem `json:"items"`
}
type FromESIReq struct {
	Fitting ESIFitting `json:"fitting"`
}
type ToESIReq struct {
	Fit         EngineFit `json:"fit"`
	Name        string    `json:"name"`
	Description string    `json:"description"`
}

// Responses. Each carries Engine, as every result does.

// InfoResp has the Meta fields at the top level and again under Engine.
type InfoResp struct {
	Meta
	Engine Meta `json:"engine"`
	// The solver figures: the running mean of one evaluation, the pool size, the measured evaluations per solve, and the job cap.
	EvalMs              float64             `json:"evalMs"`
	Workers             int                 `json:"workers"`
	EvaluationsPerSolve EvaluationsPerSolve `json:"evaluationsPerSolve"`
	MaxJobMs            int64               `json:"maxJobMs"`
}
type Unresolved struct {
	Line int    `json:"line"`
	Text string `json:"text"`
}
type Parsed struct {
	// Line is the 1-based line of the fit's header in the pasted text. Hash, HashVersion and DesignKey are those of Fit (the hash
	// method's answer) and are left out when the hull did not resolve.
	Line        int          `json:"line"`
	Hash        string       `json:"hash,omitempty"`
	HashVersion int          `json:"hashVersion,omitempty"`
	DesignKey   string       `json:"designKey,omitempty"`
	Name        string       `json:"name"`
	Fit         EngineFit    `json:"fit"`
	Comments    []string     `json:"comments"`
	Unresolved  []Unresolved `json:"unresolved"`
	Warnings    []string     `json:"warnings"`
}
type ParseResp struct {
	Fits   []Parsed `json:"fits"`
	Engine Meta     `json:"engine"`
}
type RenderResp struct {
	Text   string `json:"text"`
	Engine Meta   `json:"engine"`
}
type HashResp struct {
	Hash        string `json:"hash"`
	HashVersion int    `json:"hashVersion"`
	// DesignKey is the hash of what an ESI fitting keeps of the fit: toEsi, then fromEsi (fitting_id 0), then hash. It is what the
	// plugin's hashEsi computed with three calls; items past ESI's 512 are dropped first, so it can differ from the data library's HashESI.
	DesignKey string `json:"designKey"`
	Engine    Meta   `json:"engine"`
}
type ItemRow struct {
	TypeID      int      `json:"typeId"`
	Name        string   `json:"name"`
	Group       string   `json:"group"`
	Slot        *string  `json:"slot"`
	MetaTier    int      `json:"metaTier"`
	CPU         float64  `json:"cpu"`
	PG          float64  `json:"pg"`
	Calibration *float64 `json:"calibration,omitempty"`
	// Race is a ship's SDE race name (Amarr, Caldari, Gallente, Minmatar); left out for other items and for hulls flown on no racial skill.
	Race string `json:"race,omitempty"`
	// HullSlots is a ship's high, mid, low and rig slot count together, from the hull's SDE attributes (a Tech 3 hull counts its rigs; its subsystems add
	// the rest); left out for every other item. 0 is a hull with no slot at all (a capsule), which the plugin leaves out of its Convert hull lists.
	HullSlots *int `json:"hullSlots,omitempty"`
	// ImplantSlot is an implant's slot (attribute 331, 1 to 10); left out for every other item and for AU-79.
	ImplantSlot *int `json:"implantSlot,omitempty"`
}
type SearchResp struct {
	Items  []ItemRow `json:"items"`
	Cursor string    `json:"cursor,omitempty"`
	Engine Meta      `json:"engine"`
}
type ItemInfo struct {
	TypeID        int     `json:"typeId"`
	Name          string  `json:"name"`
	Group         string  `json:"group"`
	Category      string  `json:"category"`
	Slot          *string `json:"slot"`
	Hardpoint     *string `json:"hardpoint"`
	RigSize       *int    `json:"rigSize"`
	ChargeTypeIDs []int   `json:"chargeTypeIds"`
	CanOverheat   bool    `json:"canOverheat"`
	MetaTier      int     `json:"metaTier"`
	AlphaLegal    bool    `json:"alphaLegal"`
	// ImplantSlot: an implant's slot (attribute 331, 1 to 10); null for every other type and for AU-79 (79).
	ImplantSlot *int `json:"implantSlot"`
}
type ItemInfoResp struct {
	Items   []ItemInfo `json:"items"`
	Unknown []int      `json:"unknown"`
	Engine  Meta       `json:"engine"`
}

// FitUse is a used/capacity pair.
type FitUse struct {
	Used     float64 `json:"used"`
	Capacity float64 `json:"capacity"`
}
type SlotUses struct {
	High      FitUse `json:"high"`
	Mid       FitUse `json:"mid"`
	Low       FitUse `json:"low"`
	Rig       FitUse `json:"rig"`
	Subsystem FitUse `json:"subsystem"`
	Service   FitUse `json:"service"`
}
type Resources struct {
	CPU            FitUse   `json:"cpu"`
	PG             FitUse   `json:"pg"`
	Calibration    FitUse   `json:"calibration"`
	Turrets        FitUse   `json:"turrets"`
	Launchers      FitUse   `json:"launchers"`
	DroneBandwidth FitUse   `json:"droneBandwidth"`
	DroneBay       FitUse   `json:"droneBay"`
	Slots          SlotUses `json:"slots"`
}
type Subject struct {
	TypeID int    `json:"typeId"`
	Group  string `json:"group,omitempty"`
	Index  *int   `json:"index,omitempty"`
}
type SkillNeed struct {
	TypeID int `json:"typeId"`
	Needs  int `json:"needs"`
	Has    int `json:"has"`
}
type ConsumerAmount struct {
	TypeID int     `json:"typeId"`
	Amount float64 `json:"amount"`
}

// Violation codes (wire): cpu pg calibration turrets launchers slots subsystemMissing subsystemDuplicate groupLimit
// alpha unknownItem notFittable charge droneBandwidth droneBay hullRestriction rigSize skill. Skill carries the missing
// skill of a "skill" violation; Train the skills that lift a resource violation (validate with options.train).
type Violation struct {
	Code      string           `json:"code"`
	Severity  string           `json:"severity"` // "hard" or "soft"
	Subject   *Subject         `json:"subject,omitempty"`
	Use       *FitUse          `json:"use,omitempty"`
	Skill     *SkillNeed       `json:"skill,omitempty"`
	Consumers []ConsumerAmount `json:"consumers,omitempty"`
	Train     []TrainLine      `json:"train,omitempty"`
}

// TrainLine says that raising a skill to Level lifts the violated resource's headroom by Gain (in the violation's unit).
type TrainLine struct {
	SkillTypeID int     `json:"skillTypeId"`
	Level       int     `json:"level"`
	Gain        float64 `json:"gain"`
}
type PerModule struct {
	TypeID int     `json:"typeId"`
	Group  string  `json:"group"`
	Index  *int    `json:"index"`
	CPU    float64 `json:"cpu"`
	PG     float64 `json:"pg"`
}
type WeaponDPS struct {
	Weapon      string  `json:"weapon"`
	Theoretical float64 `json:"theoretical"`
	Applied     float64 `json:"applied"`
}
type DPSBlock struct {
	Total     float64     `json:"total"`
	Weapons   float64     `json:"weapons"`
	Drones    float64     `json:"drones"`
	Applied   float64     `json:"applied"`
	PerWeapon []WeaponDPS `json:"perWeapon"`
}
type Resists struct {
	EM    float64 `json:"em"`
	Therm float64 `json:"therm"`
	Kin   float64 `json:"kin"`
	Exp   float64 `json:"exp"`
}
type Layer struct {
	HP      float64 `json:"hp"`
	Resists Resists `json:"resists"`
}
type TankBlock struct {
	EHP             float64 `json:"ehp"`
	Shield          Layer   `json:"shield"`
	Armor           Layer   `json:"armor"`
	Hull            Layer   `json:"hull"`
	ActiveRepPerSec float64 `json:"activeRepPerSec"`
	Repair          Repair  `json:"repair"`
}

// Repair is the repair summary, per second: local peak repair, the capacitor-limited sustained estimate, and what the fit
// repairs on others (capacitor in GJ, the rest in hit points).
type Repair struct {
	Shield    float64         `json:"shield"`
	Armor     float64         `json:"armor"`
	Hull      float64         `json:"hull"`
	Sustained RepairLayers    `json:"sustained"`
	Remote    RemoteRepairOut `json:"remote"`
}
type RepairLayers struct {
	Shield float64 `json:"shield"`
	Armor  float64 `json:"armor"`
	Hull   float64 `json:"hull"`
}
type RemoteRepairOut struct {
	Shield    float64 `json:"shield"`
	Armor     float64 `json:"armor"`
	Hull      float64 `json:"hull"`
	Capacitor float64 `json:"capacitor"`
}
type CapBlock struct {
	Capacity       float64  `json:"capacity"`
	RechargeSec    float64  `json:"rechargeSec"`
	Stable         bool     `json:"stable"`
	StablePct      float64  `json:"stablePct"`
	SecondsToEmpty *float64 `json:"secondsToEmpty"`
	// 1.21.0: the game's capacitor delta in GJ/s (negative when the capacitor drains) and as a percentage of the peak recharge.
	DeltaGJps float64 `json:"deltaGJps"`
	DeltaPct  float64 `json:"deltaPct"`
}
type NavBlock struct {
	Speed           float64 `json:"speed"`
	AlignTime       float64 `json:"alignTime"`
	SignatureRadius float64 `json:"signatureRadius"`
}
type TargetBlock struct {
	LockRange        float64 `json:"lockRange"`
	ScanResolution   float64 `json:"scanResolution"`
	MaxLockedTargets int     `json:"maxLockedTargets"`
	SensorStrength   float64 `json:"sensorStrength"`
}
type DroneBlock struct {
	DPS            float64 `json:"dps"`
	Volley         float64 `json:"volley"` // the launched drones' volley (plugin API 1.19.0); FitStats.Volley is the weapons'
	BandwidthUsed  float64 `json:"bandwidthUsed"`
	BandwidthAvail float64 `json:"bandwidthAvail"`
	BayUsed        float64 `json:"bayUsed"`
	BayAvail       float64 `json:"bayAvail"`
	InBay          int     `json:"inBay"`
	Active         int     `json:"active"`
	MaxActive      int     `json:"maxActive"`
	ActiveTypeIDs  []int   `json:"activeTypeIds"`
}
type RangeEntry struct {
	Weapon  string  `json:"weapon"`
	Optimal float64 `json:"optimal"`
	Falloff float64 `json:"falloff"`
}
type FitStats struct {
	DPS        DPSBlock     `json:"dps"`
	Volley     float64      `json:"volley"`
	Tank       TankBlock    `json:"tank"`
	Capacitor  CapBlock     `json:"capacitor"`
	Navigation NavBlock     `json:"navigation"`
	Targeting  TargetBlock  `json:"targeting"`
	Drones     DroneBlock   `json:"drones"`
	Range      []RangeEntry `json:"range"`
}
type EstimatedFlag struct {
	Block  string `json:"block"`
	Reason string `json:"reason"`
}
type UnmodelledFlag struct {
	What    string   `json:"what"`
	Affects []string `json:"affects"`
}
type Flags struct {
	Estimated  []EstimatedFlag  `json:"estimated"`
	Unmodelled []UnmodelledFlag `json:"unmodelled"`
}
type EvalResp struct {
	Engine Meta   `json:"engine"`
	Skills string `json:"skills"`
	// SkillsIgnored counts the levels pairs whose id is not a skill of the engine's SDE (a count only, never ids).
	SkillsIgnored int         `json:"skillsIgnored"`
	Resources     Resources   `json:"resources"`
	PerModule     []PerModule `json:"perModule"`
	Stats         FitStats    `json:"stats"`
	Violations    []Violation `json:"violations"`
	Flags         Flags       `json:"flags"`
}
type ValidateResp struct {
	Resources     Resources   `json:"resources"`
	Violations    []Violation `json:"violations"`
	SkillsIgnored int         `json:"skillsIgnored"`
	Engine        Meta        `json:"engine"`
}
type Unmapped struct {
	TypeID int    `json:"typeId"`
	Flag   string `json:"flag"`
}
type FromESIResp struct {
	Fit EngineFit `json:"fit"`
	// Hash, HashVersion and DesignKey are those of Fit (the hash method's answer).
	Hash        string     `json:"hash"`
	HashVersion int        `json:"hashVersion"`
	DesignKey   string     `json:"designKey"`
	Name        string     `json:"name"`
	Description string     `json:"description"`
	Unmapped    []Unmapped `json:"unmapped"`
	Engine      Meta       `json:"engine"`
}
type ESIBody struct {
	Name        string    `json:"name"`
	Description string    `json:"description"`
	ShipTypeID  int       `json:"ship_type_id"`
	Items       []ESIItem `json:"items"`
}
type Dropped struct {
	TypeID int    `json:"typeId"`
	Reason string `json:"reason"` // "noSlotFlag", "implant" or "tooMany"
}
type Truncated struct {
	Name        bool `json:"name"`
	Description bool `json:"description"`
}
type ToESIResp struct {
	Body      ESIBody   `json:"body"`
	Dropped   []Dropped `json:"dropped"`
	Truncated Truncated `json:"truncated"`
	Engine    Meta      `json:"engine"`
}

// SkillReq is the required skills of one type: Direct is its own list, All the closure with the prerequisites (direct
// first, each skill once at the highest level any path needs). Pairs are [skillTypeId, level].
type SkillReq struct {
	TypeID int      `json:"typeId"`
	Direct [][2]int `json:"direct"`
	All    [][2]int `json:"all"`
}
type RequiredSkillsResp struct {
	Items   []SkillReq `json:"items"`
	Unknown []int      `json:"unknown"`
	Engine  Meta       `json:"engine"`
}

// CanUse is the answer for one type: OK, and every unmet requirement of the closure (direct first).
type CanUse struct {
	TypeID  int         `json:"typeId"`
	OK      bool        `json:"ok"`
	Missing []SkillNeed `json:"missing"`
}
type CanUseResp struct {
	Items         []CanUse `json:"items"`
	Unknown       []int    `json:"unknown"`
	SkillsIgnored int      `json:"skillsIgnored"`
	Engine        Meta     `json:"engine"`
}

// Solve (plugin API 1.16.0: FitSolvePolicy, FitSolveOptions, FitSolveResult).

// SolveGate keeps a stat ("dps" or "ehp") at least AtLeast percent of the chosen baseline.
type SolveGate struct {
	Stat    string  `json:"stat"`
	AtLeast float64 `json:"atLeast"`
}

// SolvePolicy is FitSolvePolicy. From "fallback" means the engine's fallback rule for the kind; the result
// echoes the policy that was used.
type SolvePolicy struct {
	Gates           []SolveGate `json:"gates"`
	Baseline        string      `json:"baseline"` // "flown" or "designed"
	AllowT2toT1     bool        `json:"allowT2toT1"`
	AllowRigChanges bool        `json:"allowRigChanges"`
	From            string      `json:"from"` // "request" or "fallback"
}

// SolveOptions is FitSolveOptions: the evaluate options plus the prices the plugin holds ([typeId, isk] pairs, the open
// fit's items only).
type SolveOptions struct {
	DefaultAmmo   *bool          `json:"defaultAmmo,omitempty"`
	DamagePattern string         `json:"damagePattern,omitempty"`
	DamageWeights *DamageWeights `json:"damageWeights,omitempty"`
	Prices        []PricePair    `json:"prices,omitempty"`
}

// SolveTarget names the hull a convert moves the fit to.
type SolveTarget struct {
	HullTypeID int `json:"hullTypeId"`
}

type SolveReq struct {
	Kind    string        `json:"kind"` // "refit", "downgrade" or "convert"
	Fit     EngineFit     `json:"fit"`
	Skills  SkillInput    `json:"skills"`
	Policy  SolvePolicy   `json:"policy"`
	Target  *SolveTarget  `json:"target,omitempty"` // convert only
	Options *SolveOptions `json:"options,omitempty"`
}

// SolveNumbers is FitSolveNumbers.
type SolveNumbers struct {
	DPS       float64 `json:"dps"`
	EHP       float64 `json:"ehp"`
	CapStable bool    `json:"capStable"`
	Valid     bool    `json:"valid"`
}

// OptTypeID is an optional, nullable type id (FitSolveChange chargeFrom/chargeTo): left out when Set is false, null for
// ID 0.
type OptTypeID struct {
	Set bool
	ID  int
}

func (o OptTypeID) MarshalJSON() ([]byte, error) {
	if o.ID == 0 {
		return []byte("null"), nil
	}
	return []byte(itoa(o.ID)), nil
}

func (o *OptTypeID) UnmarshalJSON(b []byte) error {
	o.Set = true
	if string(b) == "null" {
		o.ID = 0
		return nil
	}
	return json.Unmarshal(b, &o.ID)
}

// SolveChange is FitSolveChange: one changed line against the request's fit. Group is the slot group or "drone"; Index
// the request module's index (null when it had none) or the drone stack's position in fit.drones. To null empties the
// line. ChargeFrom and ChargeTo are present when the charge changes. Quantity is a drone line's new quantity.
type SolveChange struct {
	Group      string    `json:"group"`
	Index      *int      `json:"index"`
	From       *int      `json:"from"`
	To         *int      `json:"to"`
	ChargeFrom OptTypeID `json:"chargeFrom,omitzero"`
	ChargeTo   OptTypeID `json:"chargeTo,omitzero"`
	Quantity   int       `json:"quantity,omitempty"`
	Downgrade  bool      `json:"downgrade"`
}

// SolveBaselines are designed (all V, no implants), flown (the pilot) and the one the policy used.
type SolveBaselines struct {
	Designed SolveNumbers `json:"designed"`
	Flown    SolveNumbers `json:"flown"`
	Used     string       `json:"used"`
}

// SolveBinding is what stops a no_candidate solve. Code is a violation code ("pg", "cpu", "calibration", "slots",
// "turrets", "launchers", "droneBay", "droneBandwidth", "skill", ...), "gate", or one of the two the solver adds:
// "capacitor" (the fit is not capacitor stable while the original is) and "subsystems" (a convert onto another Tech 3
// hull: the solver never picks subsystems). Use and Unit come with a resource binding, Skill with a skill binding, and
// Stat, Reached and AtLeast (percent of the baseline) with a gate binding.
type SolveBinding struct {
	Code    string     `json:"code"`
	Use     *FitUse    `json:"use,omitempty"`
	Unit    string     `json:"unit,omitempty"` // "tf", "MW", "points", "Mbit/s" or "m3"
	Stat    string     `json:"stat,omitempty"`
	Reached *float64   `json:"reached,omitempty"`
	AtLeast *float64   `json:"atLeast,omitempty"`
	Skill   *SkillNeed `json:"skill,omitempty"`
}

// SolveOption is one of the at most 2 valid fits nearest the gates (closest).
type SolveOption struct {
	Fit     EngineFit     `json:"fit"`
	Changes []SolveChange `json:"changes"`
	Result  SolveNumbers  `json:"result"`
}

// SolveTrain is one skill to raise to Level; Lifts is "binding" or "gate".
type SolveTrain struct {
	SkillTypeID int    `json:"skillTypeId"`
	Level       int    `json:"level"`
	Lifts       string `json:"lifts"`
}

type SolveUncertain struct {
	What string `json:"what"`
}

// SolveWarningTrain is one skill line of a capacitor warning: raise SkillTypeID to Level.
type SolveWarningTrain struct {
	SkillTypeID int `json:"skillTypeId"`
	Level       int `json:"level"`
}

// SolveWarning is FitSolveWarning, a note on the chosen fit that does not change the status. Officer: Group, Index (the
// request module's own index, null when it had none), TypeID and Message. Capacitor: Message and Train (at most 3 lines).
// MarshalJSON writes the fields of the code only.
type SolveWarning struct {
	Code    string
	Group   string
	Index   *int
	TypeID  int
	Message string
	Train   []SolveWarningTrain
}

func (w SolveWarning) MarshalJSON() ([]byte, error) {
	if w.Code == "officer" {
		return json.Marshal(struct {
			Code    string `json:"code"`
			Group   string `json:"group"`
			Index   *int   `json:"index"`
			TypeID  int    `json:"typeId"`
			Message string `json:"message"`
		}{w.Code, w.Group, w.Index, w.TypeID, w.Message})
	}
	train := w.Train
	if train == nil {
		train = []SolveWarningTrain{}
	}
	return json.Marshal(struct {
		Code    string              `json:"code"`
		Message string              `json:"message"`
		Train   []SolveWarningTrain `json:"train"`
	}{w.Code, w.Message, train})
}

// SolveCore is FitSolveResult without engine and closest: the solve of a job result (FitJobResult.solve).
type SolveCore struct {
	Status        string           `json:"status"` // "ok", "ok_with_downgrades", "no_candidate" or "uncertain"
	Fit           *EngineFit       `json:"fit,omitempty"`
	Changes       []SolveChange    `json:"changes"`
	Baseline      SolveBaselines   `json:"baseline"`
	Result        *SolveNumbers    `json:"result,omitempty"`
	Binding       *SolveBinding    `json:"binding,omitempty"`
	Train         []SolveTrain     `json:"train,omitempty"`
	Warnings      []SolveWarning   `json:"warnings"` // always present, [] when none
	Uncertain     []SolveUncertain `json:"uncertain,omitempty"`
	Capped        bool             `json:"capped"`
	Evaluations   int              `json:"evaluations"`
	SkillsIgnored int              `json:"skillsIgnored"`
	Policy        SolvePolicy      `json:"policy"`

	// skippedSearch: the pair ended before the search (a hull the pilot cannot fly, a Tech 3 target, a fit with no
	// module), so its evaluations say nothing about the cost of a search. Not on the wire.
	skippedSearch bool
}

// SolveResp is FitSolveResult.
type SolveResp struct {
	SolveCore
	Closest []SolveOption `json:"closest,omitempty"`
	Engine  Meta          `json:"engine"`
}

// Jobs (plugin API 1.16.0: FitJobSpec, FitJobStatus, FitJobResult; jobsHeld and jobDrop are
// the host's internal calls).

// JobFit is one fit of a job spec; Ref is the plugin's name for it (1 to 128 bytes, once per spec).
type JobFit struct {
	Ref string    `json:"ref"`
	Fit EngineFit `json:"fit"`
}

// JobSpec is FitJobSpec: every fit converted onto every hull (pairs: fits outer, hulls inner).
type JobSpec struct {
	Kind    string        `json:"kind"` // "convert"
	Fits    []JobFit      `json:"fits"`
	Hulls   []int         `json:"hulls"`
	Skills  SkillInput    `json:"skills"`
	Policy  SolvePolicy   `json:"policy"`
	Options *SolveOptions `json:"options,omitempty"`
}

// JobStartReq is jobStart's params. Owner is the host's opaque tag of the plugin that starts the job (at most 64 bytes,
// never a plugin id the engine could read): the cap on ended jobs evicts per owner (jobTable.capEndedLocked). A plugin
// never sets it; the host adds it after its own checks.
type JobStartReq struct {
	Spec  JobSpec `json:"spec"`
	Owner string  `json:"owner,omitempty"`
}

type JobStartResp struct {
	JobID      string `json:"jobId"`
	Pairs      int    `json:"pairs"`
	EstimateMs int64  `json:"estimateMs"`
	Engine     Meta   `json:"engine"`
}

// JobIDReq is the params of jobStatus, jobCancel and jobDrop.
type JobIDReq struct {
	JobID string `json:"jobId"`
}

// JobCounts counts the pair results by status.
type JobCounts struct {
	OK               int `json:"ok"`
	OKWithDowngrades int `json:"ok_with_downgrades"`
	NoCandidate      int `json:"no_candidate"`
	Uncertain        int `json:"uncertain"`
}

// JobStatus is FitJobStatus. State is queued, running, done, cancelled, failed or expired; Unread counts the results
// not acknowledged yet. EndedAt and ExpiresAt (Unix ms) are set once the job ended. EstimateMs is the start estimate.
type JobStatus struct {
	JobID      string    `json:"jobId"`
	State      string    `json:"state"`
	Total      int       `json:"total"`
	Done       int       `json:"done"`
	Counts     JobCounts `json:"counts"`
	Unread     int       `json:"unread"`
	EstimateMs int64     `json:"estimateMs"`
	Failure    string    `json:"failure,omitempty"` // state failed: the pair and the error that ended the job
	EndedAt    *int64    `json:"endedAt,omitempty"`
	ExpiresAt  *int64    `json:"expiresAt,omitempty"`
	Engine     Meta      `json:"engine"`
}

// JobResult is FitJobResult: one pair's solve.
type JobResult struct {
	Ref        string    `json:"ref"`
	HullTypeID int       `json:"hullTypeId"`
	Solve      SolveCore `json:"solve"`
}

// JobPageReq: Cursor (left out: the first unacknowledged result) acknowledges the results before it; Limit is 0 to 50.
type JobPageReq struct {
	JobID  string  `json:"jobId"`
	Cursor *string `json:"cursor,omitempty"`
	Limit  int     `json:"limit"`
}

// JobPageResp always carries a cursor: the position after the page's last result.
type JobPageResp struct {
	Results []JobResult `json:"results"`
	Cursor  string      `json:"cursor"`
	Engine  Meta        `json:"engine"`
}

// JobHeld is one job of jobsHeld; ExpiresAt (Unix ms) is set once the job ended.
type JobHeld struct {
	JobID     string `json:"jobId"`
	State     string `json:"state"`
	Unread    int    `json:"unread"`
	ExpiresAt *int64 `json:"expiresAt,omitempty"`
}

// JobsHeldResp: Held counts the jobs that hold the engine (queued, running, or ended with unacknowledged results within
// retention); Jobs lists every job, tombstones (state expired) last, which Held never counts.
type JobsHeldResp struct {
	Held int       `json:"held"`
	Jobs []JobHeld `json:"jobs"`
}

// JobDropResp: Dropped is false for an id the engine does not hold.
type JobDropResp struct {
	JobID   string `json:"jobId"`
	Dropped bool   `json:"dropped"`
}
