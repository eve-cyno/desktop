package engine

import (
	"context"
	"encoding/json"

	"eve-cyno.dev/go/data/fit"
)

// handleHash serves the hash method: the library content hash of the converted fit, and its design key.
func handleHash(ctx context.Context, e *Engine, raw json.RawMessage) (any, error) {
	var req HashReq
	if err := decodeParams(raw, &req); err != nil {
		return nil, err
	}
	h, key, err := e.hashes(req.Fit)
	if err != nil {
		return nil, err
	}
	return HashResp{Hash: h, HashVersion: e.Meta.HashVersion, DesignKey: key, Engine: e.Meta}, nil
}

// hashes returns the library content hash of a wire fit and its design key.
func (e *Engine) hashes(ef EngineFit) (hash, designKey string, err error) {
	if hash, err = e.hashOnly(ef); err != nil {
		return "", "", err
	}
	if designKey, err = e.designKey(ef); err != nil {
		return "", "", err
	}
	return hash, designKey, nil
}

func (e *Engine) hashOnly(ef EngineFit) (string, error) {
	c, err := e.ToFit("fit", ef, false)
	if err != nil {
		return "", err
	}
	return fit.Hash(c.Fit), nil
}

// designKey is the hash of what an ESI fitting keeps of the fit: toEsi, fromEsi with fitting_id 0, then hash, the same three
// steps the plugin ran as hashEsi (so a fit past ESI's 512 items loses its tail first, which the library's fit.HashESI does not do).
func (e *Engine) designKey(ef EngineFit) (string, error) {
	to, err := e.toEsi(ToESIReq{Fit: ef})
	if err != nil {
		return "", err
	}
	zero := 0
	from, err := e.fromEsi(ESIFitting{FittingID: &zero, Name: to.Body.Name, Description: to.Body.Description, ShipTypeID: to.Body.ShipTypeID, Items: to.Body.Items})
	if err != nil {
		return "", err
	}
	return e.hashOnly(from.Fit)
}
