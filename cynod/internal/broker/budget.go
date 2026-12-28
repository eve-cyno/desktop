package broker

import (
	"context"
	"net/http"
	"sync"
	"time"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

// Per-plugin limits. The share keeps one plugin from using ESI's whole rate; the error budget keeps a plugin that
// asks for bad ids from pushing the shared error limit down for everyone.
//
// The region order books have a larger burst, because a plugin that prices a plan needs one call per type (about 170 for a
// large one). ESI allows it: their group, market-order, has 12000 tokens per 15 minutes and source IP, and a successful
// call costs 2. All plugins share that allowance, so they also share one bucket: at most 500 + 3*900 = 3200 calls in 15
// minutes, 6400 tokens when all succeed (a 4xx costs 5; ErrorBudget bounds those). The other public routes keep the small
// share, because many of their groups are far smaller: 30 tokens for activity, 150 for industry, incursion, insurance,
// factional-warfare, meta and paragon-hub, 300 for military-campaign, 600 for sovereignty and status. A few are as large
// (skinr and freelance-job, 12000), but no plugin needs a burst there. The routes without a group (universe types and
// names) fall under ESI's shared error limit.
// MaxInFlight does not grow with the burst: with 8 calls in flight ESI answered 504 (measured 2026-12-27). It holds per
// plugin, so two plugins that read order books at the same time can still reach those 8 together.
const (
	ShareBurst  = 20 // tokens a (plugin, character) bucket and a plugin's "public" bucket hold
	ShareRate   = 1  // tokens per second, of every bucket of one plugin
	MaxInFlight = 4  // esi.get and esi.lookup calls of one plugin inside the broker at once

	MarketOrderBurst       = 250 // tokens a plugin's marketOrderBucket holds
	MarketOrderSharedBurst = 500 // tokens the marketOrderBucket of all plugins together holds
	MarketOrderSharedRate  = 3   // tokens per second of the shared one

	ErrorBudget = 30               // non-2xx answers within ErrorWindow that pause a plugin
	ErrorWindow = 60 * time.Second // the rolling window of the error budget
	PauseFor    = 60 * time.Second // how long a plugin stays paused
	// StructureDenyBudget is the 403s on /universe/structures/{structure_id} and /markets/structures/{structure_id}
	// (structureDenyTemplates, one shared window) within ErrorWindow that pause a plugin. Those 403s are normal answers (the
	// character cannot dock there, or cannot see that market), so they stay out of ErrorBudget; they still count in this
	// own window, so a plugin cannot spam them and push ESI's shared error limit down for everyone. A lookup rate of
	// about 5 a minute never reaches it.
	StructureDenyBudget = 20
)

// PausedMessage is the message of the rate_limited error a paused plugin gets.
const PausedMessage = "paused after too many ESI errors"

// publicBucket and marketOrderBucket name a plugin's buckets for calls without a character: marketOrderBucket the calls on
// marketOrdersRoute, publicBucket all others.
const (
	publicBucket      = "public"
	marketOrderBucket = "market-order"
)

type bucket struct {
	tokens, size, rate float64 // rate is in tokens per second
	at                 time.Time
}

func newBucket(size, rate float64, now time.Time) *bucket {
	return &bucket{tokens: size, size: size, rate: rate, at: now}
}

func (bk *bucket) refill(now time.Time) {
	if d := now.Sub(bk.at); d > 0 {
		bk.tokens = min(bk.size, bk.tokens+d.Seconds()*bk.rate)
		bk.at = now
	}
}

func (bk *bucket) refund() { bk.tokens = min(bk.size, bk.tokens+1) }

type pluginState struct {
	buckets     map[string]*bucket
	errors      []time.Time
	denied      []time.Time // structure 403s, a window of their own
	slots       chan struct{}
	pausedUntil time.Time
}

// Budget holds the rate share and the error budget of every plugin. The zero value is not usable; use newBudget.
type Budget struct {
	mu      sync.Mutex
	now     func() time.Time
	plugins map[string]*pluginState
	// marketOrders is the bucket all plugins share for marketOrderBucket calls.
	marketOrders *bucket
	// onPause runs once per pause, outside the lock.
	onPause func(plugin string, until time.Time)
}

func newBudget(now func() time.Time) *Budget {
	if now == nil {
		now = time.Now
	}
	return &Budget{now: now, plugins: map[string]*pluginState{},
		marketOrders: newBucket(MarketOrderSharedBurst, MarketOrderSharedRate, now())}
}

func (b *Budget) state(plugin string) *pluginState {
	s := b.plugins[plugin]
	if s == nil {
		s = &pluginState{buckets: map[string]*bucket{}, slots: make(chan struct{}, MaxInFlight)}
		b.plugins[plugin] = s
	}
	return s
}

// Take spends one token of the plugin's bucket ("character:<id>", publicBucket or marketOrderBucket), and for
// marketOrderBucket one of the shared bucket too. An empty bucket is rate_limited, and then neither loses a token. The
// message is the same for both: plugins match it to wait and ask again.
func (b *Budget) Take(plugin, bucketName string) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	now := b.now()
	s := b.state(plugin)
	bk := s.buckets[bucketName]
	if bk == nil {
		size := ShareBurst
		if bucketName == marketOrderBucket {
			size = MarketOrderBurst
		}
		bk = newBucket(float64(size), ShareRate, now)
		s.buckets[bucketName] = bk
	}
	bk.refill(now)
	shared := bucketName == marketOrderBucket
	if shared {
		b.marketOrders.refill(now)
	}
	if bk.tokens < 1 || shared && b.marketOrders.tokens < 1 {
		return apperr.New(apperr.RateLimited, "plugin rate share exhausted")
	}
	bk.tokens--
	if shared {
		b.marketOrders.tokens--
	}
	return nil
}

// Record counts one ESI answer. A non-2xx status is an error; the ErrorBudget-th within ErrorWindow pauses the plugin.
func (b *Budget) Record(plugin string, status int) {
	if status >= 200 && status < 300 || status == http.StatusNotModified {
		return
	}
	b.record(plugin, false)
}

// RecordStructureDenied counts a 403 on a structure route (structureDenyTemplates) in its own window, not in the
// ErrorBudget one. The StructureDenyBudget-th within ErrorWindow pauses the plugin exactly like the main budget does.
func (b *Budget) RecordStructureDenied(plugin string) {
	b.record(plugin, true)
}

func (b *Budget) record(plugin string, structureDenied bool) {
	b.mu.Lock()
	now := b.now()
	s := b.state(plugin)
	if now.Before(s.pausedUntil) {
		b.mu.Unlock()
		return
	}
	cut := now.Add(-ErrorWindow)
	window, limit := &s.errors, ErrorBudget
	if structureDenied {
		window, limit = &s.denied, StructureDenyBudget
	}
	kept := (*window)[:0]
	for _, t := range *window {
		if t.After(cut) {
			kept = append(kept, t)
		}
	}
	*window = append(kept, now)
	var fire func()
	if len(*window) >= limit {
		s.errors, s.denied = nil, nil
		s.pausedUntil = now.Add(PauseFor)
		if cb := b.onPause; cb != nil {
			until := s.pausedUntil
			fire = func() { cb(plugin, until) }
		}
	}
	b.mu.Unlock()
	if fire != nil {
		fire()
	}
}

// Paused reports whether the plugin is paused, and until when.
func (b *Budget) Paused(plugin string) (time.Time, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	s := b.plugins[plugin]
	if s == nil || !b.now().Before(s.pausedUntil) {
		return time.Time{}, false
	}
	return s.pausedUntil, true
}

// Acquire takes one of the plugin's MaxInFlight slots, waiting in order until one frees or ctx ends. The caller calls
// the returned function when its call is done. Waiting comes before Paused and Take, so a call that waited sees a pause
// that began meanwhile.
func (b *Budget) Acquire(ctx context.Context, plugin string) (func(), error) {
	b.mu.Lock()
	slots := b.state(plugin).slots
	b.mu.Unlock()
	select {
	case slots <- struct{}{}:
		return func() { <-slots }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// Refund gives back what Take spent (both tokens of a marketOrderBucket call), for an answer that came from the
// cache with no request sent.
func (b *Budget) Refund(plugin, bucketName string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if bk := b.state(plugin).buckets[bucketName]; bk != nil {
		bk.refund()
		if bucketName == marketOrderBucket {
			b.marketOrders.refund()
		}
	}
}
