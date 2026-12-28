package engine

import (
	"regexp"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// goName finds text that only Go knows: struct and package names, Go type names.
var goName = regexp.MustCompile(`Go struct|Go value|EvalReq|ValidateReq|EngineFit|SkillInput|engine\.|json:|\bint\b|\bfloat64\b|\[\]`)

func TestDecodeErrorsNameNoGoTypes(t *testing.T) {
	e := sharedEngine(t)
	cases := []struct{ name, method, body, want string }{
		{"string for number", "evaluate", `{"fit":{"hullTypeId":"x"},"skills":{"kind":"allV"}}`, "fit.hullTypeId: not a number"},
		{"fraction for integer", "evaluate", `{"fit":{"hullTypeId":1.5},"skills":{"kind":"allV"}}`, "fit.hullTypeId: not an integer"},
		{"number for string", "parse", `{"text":5}`, "text: not a string"},
		{"object for array", "itemInfo", `{"typeIds":{}}`, "typeIds: not an array"},
		{"string for object", "evaluate", `{"fit":"x","skills":{"kind":"allV"}}`, "fit: not an object"},
		{"unknown field", "parse", `{"text":"","extra":1}`, "extra: not a field of this method"},
		{"array element", "evaluate", `{"fit":{"hullTypeId":587,"modules":[{"group":"high","typeId":1},{"group":"high","typeId":"x"}]},"skills":{"kind":"allV"}}`, "fit.modules[1].typeId: not a number"},
		{"nested array element", "evaluate", `{"fit":{"hullTypeId":587},"skills":{"kind":"levels","levels":[[1,2],[3,"x"]]}}`, "skills.levels[1][1]: not a number"},
		{"nested unknown field", "evaluate", `{"fit":{"hullTypeId":587,"bogus":1},"skills":{"kind":"allV"}}`, "bogus: not a field of this method"},
		{"syntax", "parse", `{"text":`, "params: not valid JSON for this method"},
		{"top-level array", "parse", `[]`, "params: not an object"},
		{"trailing data", "parse", `{"text":""} 1`, "params: trailing data after the request"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			ee := invokeErr(t, e, c.method, c.body)
			require.Equal(t, CodeBadParams, ee.Code)
			require.Equal(t, c.want, ee.Message)
			require.False(t, goName.MatchString(ee.Message), ee.Message)
		})
	}
}

func TestSkillsLevelsOnlyWithKindLevels(t *testing.T) {
	e := sharedEngine(t)
	body := `{"fit":{"hullTypeId":587},"skills":{"kind":"allV","levels":[[3300,5]]}}`
	for _, m := range []string{"evaluate", "validate"} {
		ee := invokeErr(t, e, m, body)
		require.Equal(t, "skills.levels: only with kind levels", ee.Message, m)
	}
	require.NoError(t, checkSkills(SkillInput{Kind: "allV"}))
	require.Error(t, checkSkills(SkillInput{Kind: "allZero", Levels: []IntPair{}}))
}

// A pair of the wire has exactly two entries: a short or long one is bad_params naming the field, never level 0 or
// price 0 by default.
func TestPairsNeedExactlyTwoEntries(t *testing.T) {
	e := sharedEngine(t)
	fit := `"fit":{"hullTypeId":587}`
	cases := []struct{ name, method, body, want string }{
		{"short level pair", "evaluate", `{` + fit + `,"skills":{"kind":"levels","levels":[[3300,5],[3301]]}}`, "skills.levels[1]: not a type id and a level 0..5"},
		{"long level pair", "validate", `{` + fit + `,"skills":{"kind":"levels","levels":[[3300,5,1]]}}`, "skills.levels[0]: not a type id and a level 0..5"},
		{"empty level pair", "canUse", `{"typeIds":[587],"skills":{"kind":"levels","levels":[[]]}}`, "skills.levels[0]: not a type id and a level 0..5"},
		{"short price pair", "solve", `{"kind":"refit",` + fit + `,"skills":{"kind":"allV"},"policy":{"from":"fallback","baseline":"flown","gates":[],"allowT2toT1":true,"allowRigChanges":false},"options":{"prices":[[587]]}}`, "options.prices[0]: not a type id and a price"},
		{"long price pair", "solve", `{"kind":"refit",` + fit + `,"skills":{"kind":"allV"},"policy":{"from":"fallback","baseline":"flown","gates":[],"allowT2toT1":true,"allowRigChanges":false},"options":{"prices":[[587,1,2]]}}`, "options.prices[0]: not a type id and a price"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			ee := invokeErr(t, e, c.method, c.body)
			require.Equal(t, CodeBadParams, ee.Code)
			require.Equal(t, c.want, ee.Message)
		})
	}
}

// jobPage needs limit (0 to 50): a call without it is bad_params, not a page of 0.
func TestJobPageLimitIsRequired(t *testing.T) {
	e := sharedEngine(t)
	body := `{"jobId":"` + strings.Repeat("a", 32) + `"}`
	ee := invokeErr(t, e, "jobPage", body)
	require.Equal(t, CodeBadParams, ee.Code)
	require.Equal(t, "limit: required, an integer from 0 to 50", ee.Message)
	ee = invokeErr(t, e, "jobPage", `{"jobId":"`+strings.Repeat("a", 32)+`","limit":0}`)
	require.Equal(t, CodeNotFound, ee.Code, "limit 0 is a valid page size")
}
