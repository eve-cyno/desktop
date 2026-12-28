package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"path/filepath"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
	"github.com/eve-cyno/desktop/cynod/internal/broker"
	"github.com/eve-cyno/desktop/cynod/internal/esicache"
	"github.com/eve-cyno/desktop/cynod/internal/rpc"
)

// baseBrokerOptions are the options every broker gets, product or test build; the caller adds the cache option to them.
func baseBrokerOptions(cfg appConfig) []broker.Option {
	return []broker.Option{broker.WithHostVersion(cfg.HostVersion)}
}

// esiCacheOptions opens the persistent ESI cache under <data dir>/esi-cache and returns the broker option that uses it.
// A cache that cannot be opened is logged and the broker runs on its memory cache alone.
// The returned closer (nil without a cache) releases the cache directory; serve closes it when it ends.
func esiCacheOptions(cfg appConfig) ([]broker.Option, io.Closer) {
	d, err := esicache.Open(filepath.Join(cfg.DataDir, "esi-cache"), esicache.Config{TotalBytes: cfg.ESICacheBytes},
		func(format string, args ...any) { slog.Info(fmt.Sprintf(format, args...)) })
	if err != nil {
		slog.Warn("esi-cache unavailable", "cause", pathFreeCause(err))
		return nil, nil
	}
	return []broker.Option{broker.WithStore(d)}, d
}

// removed forgets a removed character's cached ESI answers (vault.remove).
func (g *vaultGate) removed(id int64) {
	if g.onRemoved != nil {
		g.onRemoved(id)
	}
}

// registerESICache registers esi.forget and esi.keepPartitions and makes vault.remove forget the character. b may be nil
// (the broker could not be built): the methods then answer unsupported and vault.remove has nothing to forget.
func registerESICache(srv *rpc.Server, g *vaultGate, b *broker.Broker) {
	if b != nil {
		g.onRemoved = b.ForgetCharacter
	}
	// esi.forget {pluginId, characterIds?, mode?}: a plugin's whole partition, only those characters in it, or (mode
	// "characters") every character in it while its public answers stay. The host builds every field (grant store, registry).
	srv.Handle("esi.forget", func(_ context.Context, raw json.RawMessage) (any, error) {
		p, err := rpc.Params[struct {
			PluginID     string  `json:"pluginId"`
			CharacterIDs []int64 `json:"characterIds"`
			Mode         string  `json:"mode"`
		}](raw)
		if err != nil {
			return nil, err
		}
		if p.PluginID == "" {
			return nil, apperr.New(apperr.BadParams, "pluginId must be a non-empty string")
		}
		for _, id := range p.CharacterIDs {
			if id <= 0 {
				return nil, apperr.New(apperr.BadParams, "characterIds must be positive integers")
			}
		}
		switch {
		case p.Mode != "" && p.Mode != "characters":
			return nil, apperr.New(apperr.BadParams, "mode must be \"characters\" or absent")
		case p.Mode != "" && len(p.CharacterIDs) > 0:
			return nil, apperr.New(apperr.BadParams, "mode \"characters\" takes no characterIds")
		}
		if b == nil {
			return nil, apperr.New(apperr.Unsupported, "the ESI client is not available")
		}
		if p.Mode == "characters" {
			b.ForgetPluginCharacters(p.PluginID)
		} else {
			b.ForgetPlugin(p.PluginID, p.CharacterIDs...)
		}
		return true, nil
	})
	// esi.keepPartitions {pluginIds}: every other plugin's cached answers go (the host sends it after its first scan).
	srv.Handle("esi.keepPartitions", func(_ context.Context, raw json.RawMessage) (any, error) {
		p, err := rpc.Params[struct {
			PluginIDs *[]string `json:"pluginIds"`
		}](raw)
		if err != nil {
			return nil, err
		}
		if p.PluginIDs == nil {
			return nil, apperr.New(apperr.BadParams, "pluginIds must be an array of strings")
		}
		for _, id := range *p.PluginIDs {
			if id == "" {
				return nil, apperr.New(apperr.BadParams, "pluginIds must be non-empty strings")
			}
		}
		if b == nil {
			return nil, apperr.New(apperr.Unsupported, "the ESI client is not available")
		}
		return map[string]int{"removed": b.KeepPartitions(*p.PluginIDs)}, nil
	})
}
