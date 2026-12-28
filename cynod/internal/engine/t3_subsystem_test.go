package engine

import (
	"testing"

	"github.com/stretchr/testify/require"
)

// A Tengu with the same Defensive subsystem twice and no Core must be refused by evaluate and validate with
// subsystemDuplicate and subsystemMissing (both hard), whatever the module order.
func TestT3DuplicateDefensiveAndMissingCoreAreViolations(t *testing.T) {
	e := sharedEngine(t)
	cov := idOf(t, e, "Tengu Defensive - Covert Reconfiguration")
	mod := func(g string, i int, name string) Module {
		return Module{Group: g, Index: ip(i), TypeID: idOf(t, e, name), State: "online"}
	}
	ef := EngineFit{
		HullTypeID: idOf(t, e, "Tengu"),
		Modules: []Module{
			mod("high", 0, "Heavy Missile Launcher II"),
			mod("mid", 0, "Medium Shield Extender I"),
			mod("low", 0, "Damage Control I"),
			{Group: "subsystem", Index: ip(0), TypeID: cov, State: "online"},
			{Group: "subsystem", Index: ip(1), TypeID: cov, State: "online"},
		},
		Drones: []Drone{}, Cargo: []Stack{}, Implants: []int{},
	}
	ev := evaluate(t, e, ef, nil)
	va := validate(t, e, ef)
	for name, vs := range map[string][]Violation{"evaluate": ev.Violations, "validate": va.Violations} {
		for _, code := range []string{"subsystemDuplicate", "subsystemMissing"} {
			v := violationOf(vs, code)
			require.NotNil(t, v, "%s: %s in %+v", name, code, vs)
			require.Equal(t, "hard", v.Severity, name+" "+code)
		}
	}
}
