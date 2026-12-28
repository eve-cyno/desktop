package engine

import (
	"testing"

	"github.com/stretchr/testify/require"

	"eve-cyno.dev/go/data/fit"
)

func hashOf(t *testing.T, e *Engine, ef EngineFit) HashResp {
	t.Helper()
	var r HashResp
	invoke(t, e, "hash", HashReq{Fit: ef}, &r)
	require.Equal(t, e.Meta, r.Engine)
	return r
}

func TestHashEqualsL1HashOverGoldenFits(t *testing.T) {
	e := sharedEngine(t)
	for _, name := range goldenNames() {
		t.Run(name, func(t *testing.T) {
			f := goldenFit(t, e, name)
			r := hashOf(t, e, toEngineFit(f))
			require.Equal(t, fit.Hash(f), r.Hash)
			require.Equal(t, 1, r.HashVersion)
			require.Regexp(t, `^h1:[0-9a-f]{64}$`, r.Hash)
		})
	}
}

func TestHashIgnoresModuleOrderInAGroupButNotState(t *testing.T) {
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "rifter.eft"))
	base := hashOf(t, e, ef).Hash
	swapped := ef
	swapped.Modules = append([]Module{}, ef.Modules...)
	swapped.Modules[0], swapped.Modules[2] = swapped.Modules[2], swapped.Modules[0] // same group (high)
	require.Equal(t, base, hashOf(t, e, swapped).Hash)
	off := ef
	off.Modules = append([]Module{}, ef.Modules...)
	off.Modules[0].State = "offline"
	require.NotEqual(t, base, hashOf(t, e, off).Hash)
}

// The `hashEsi` path: toEsi, then fromEsi, then hash, gives the library HashESI of the original fit.
func TestHashOfFromEsiOfToEsiEqualsL1HashESI(t *testing.T) {
	e := sharedEngine(t)
	for _, name := range goldenNames() {
		t.Run(name, func(t *testing.T) {
			f := goldenFit(t, e, name)
			ef := toEngineFit(f)
			var to ToESIResp
			invoke(t, e, "toEsi", ToESIReq{Fit: ef, Name: "n", Description: "d"}, &to)
			var from FromESIResp
			invoke(t, e, "fromEsi", FromESIReq{Fitting: ESIFitting{Name: to.Body.Name, Description: to.Body.Description, ShipTypeID: to.Body.ShipTypeID, Items: to.Body.Items}}, &from)
			require.Equal(t, fit.HashESI(f), hashOf(t, e, from.Fit).Hash)
		})
	}
}

// designKeyChain is the definition the plugin used before 1.15.0 (hashEsi): toEsi, then fromEsi with fitting_id 0, then hash.
func designKeyChain(t *testing.T, e *Engine, ef EngineFit) string {
	t.Helper()
	var to ToESIResp
	invoke(t, e, "toEsi", ToESIReq{Fit: ef, Name: "", Description: ""}, &to)
	var from FromESIResp
	invoke(t, e, "fromEsi", FromESIReq{Fitting: ESIFitting{FittingID: ip(0), Name: to.Body.Name, Description: to.Body.Description, ShipTypeID: to.Body.ShipTypeID, Items: to.Body.Items}}, &from)
	return hashOf(t, e, from.Fit).Hash
}

// manyCargo is a Rifter whose cargo overflows ESI's 512 items, so toEsi drops the tail as tooMany.
func manyCargo(t *testing.T, e *Engine) EngineFit {
	t.Helper()
	ef := toEngineFit(goldenFit(t, e, "rifter.eft"))
	for _, s := range e.Search {
		if len(ef.Cargo) >= 600 {
			break
		}
		ef.Cargo = append(ef.Cargo, Stack{TypeID: s.TypeID, Quantity: 1})
	}
	require.Len(t, ef.Cargo, 600)
	return ef
}

// designKey is what the plugin computes with three calls today; the hash result now carries it.
func TestHashDesignKeyEqualsTheThreeCallChain(t *testing.T) {
	e := sharedEngine(t)
	fits := map[string]EngineFit{"manyCargo": manyCargo(t, e)}
	for _, name := range goldenNames() {
		fits[name] = toEngineFit(goldenFit(t, e, name))
	}
	for name, ef := range fits {
		t.Run(name, func(t *testing.T) {
			r := hashOf(t, e, ef)
			require.Equal(t, designKeyChain(t, e, ef), r.DesignKey)
			require.Regexp(t, `^h1:[0-9a-f]{64}$`, r.DesignKey)
		})
	}
	// The overflow fit is the case where the library's HashESI differs from the chain: toEsi drops items past 512.
	ef := fits["manyCargo"]
	var to ToESIResp
	invoke(t, e, "toEsi", ToESIReq{Fit: ef}, &to)
	require.NotEmpty(t, to.Dropped)
	require.Equal(t, "tooMany", to.Dropped[len(to.Dropped)-1].Reason)
	c, err := e.ToFit("fit", ef, false)
	require.NoError(t, err)
	require.NotEqual(t, fit.HashESI(c.Fit), hashOf(t, e, ef).DesignKey)
}

// fromEsi returns the hashes of the fit it returns.
func TestFromEsiCarriesHashHashVersionAndDesignKey(t *testing.T) {
	e := sharedEngine(t)
	for _, name := range goldenNames() {
		t.Run(name, func(t *testing.T) {
			f := goldenFit(t, e, name)
			var to ToESIResp
			invoke(t, e, "toEsi", ToESIReq{Fit: toEngineFit(f)}, &to)
			var from FromESIResp
			invoke(t, e, "fromEsi", FromESIReq{Fitting: ESIFitting{Name: to.Body.Name, ShipTypeID: to.Body.ShipTypeID, Items: to.Body.Items}}, &from)
			h := hashOf(t, e, from.Fit)
			require.Equal(t, h.Hash, from.Hash)
			require.Equal(t, h.HashVersion, from.HashVersion)
			require.Equal(t, h.DesignKey, from.DesignKey)
			require.Equal(t, designKeyChain(t, e, from.Fit), from.DesignKey)
		})
	}
}
