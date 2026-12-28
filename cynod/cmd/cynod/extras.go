package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"regexp"
	"sort"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
	"github.com/eve-cyno/desktop/cynod/internal/broker"
	"github.com/eve-cyno/desktop/cynod/internal/gamelog"
	"github.com/eve-cyno/desktop/cynod/internal/logs"
	"github.com/eve-cyno/desktop/cynod/internal/portal"
	"github.com/eve-cyno/desktop/cynod/internal/rpc"
	"github.com/eve-cyno/desktop/cynod/internal/tray"
	"github.com/eve-cyno/desktop/cynod/internal/x11"
)

// registerExtras registers esi.get, logs, chat, windows and hotkeys. A broker that cannot be built answers esi.get with
// unsupported and leaves every other method alone. newBroker nil means broker.New. The returned func releases the
// persistent ESI cache (a no-op without one); serve calls it once it has returned.
func registerExtras(ctx context.Context, srv *rpc.Server, cfg appConfig, g *vaultGate, newBroker func(broker.TokenSource, ...broker.Option) (*broker.Broker, error)) (closeCache func()) {
	if newBroker == nil {
		newBroker = func(t broker.TokenSource, opts ...broker.Option) (*broker.Broker, error) {
			return broker.New(t, "", append(baseBrokerOptions(cfg), opts...)...)
		}
	}
	cacheOpts, cache := esiCacheOptions(cfg)
	closeCache = func() {}
	if cache != nil {
		closeCache = func() { _ = cache.Close() } // Close is idempotent; a call after it misses or skips safely
	}
	b, err := newBroker(g, cacheOpts...)
	if err != nil {
		slog.Error("broker", "err", err)
	} else {
		// One notice per pause; the plugin id is the only thing it carries. until is epoch milliseconds.
		b.OnPaused(func(id string, until time.Time) {
			srv.Emit("esi.paused", map[string]any{"pluginId": id, "until": until.UnixMilli()})
		})
	}
	registerESICache(srv, g, b)
	srv.Handle("esi.get", func(ctx context.Context, raw json.RawMessage) (any, error) {
		if b == nil {
			return nil, apperr.New(apperr.Unsupported, "the ESI client is not available")
		}
		p, err := rpc.Params[struct {
			broker.GetParams
			Granted []string `json:"granted"`
		}](raw)
		if err != nil {
			return nil, err
		}
		return b.Get(ctx, p.GetParams, p.Granted)
	})
	srv.Handle("esi.setWaypoint", func(ctx context.Context, raw json.RawMessage) (any, error) {
		if b == nil {
			return nil, apperr.New(apperr.Unsupported, "the ESI client is not available")
		}
		p, err := rpc.Params[struct {
			broker.WaypointParams
			Granted []string `json:"granted"`
		}](raw)
		if err != nil {
			return nil, err
		}
		if err := b.SetWaypoint(ctx, p.WaypointParams, p.Granted); err != nil {
			return nil, err
		}
		return true, nil
	})
	registerFittings(srv, b)
	srv.Handle("esi.lookup", func(ctx context.Context, raw json.RawMessage) (any, error) {
		if b == nil {
			return nil, apperr.New(apperr.Unsupported, "the ESI client is not available")
		}
		p, err := rpc.Params[struct {
			broker.LookupParams
			Granted []string `json:"granted"`
		}](raw)
		if err != nil {
			return nil, err
		}
		return b.Lookup(ctx, p.LookupParams, p.Granted)
	})
	locate := func() []gamelog.Root { return logs.Roots(cfg.LogsDir) } // locate runs on every call: a root can appear after start
	registerLogs(ctx, srv, locate, g.Has)
	registerChat(ctx, srv, locate)
	registerOS(ctx, srv, cfg.AppID)
	return closeCache
}

// registerFittings registers the two fitting writes. Each takes its broker params flattened plus granted (the
// plugin's manifest scopes, supplied by the host) and builds the ESI route from the character and fitting ids alone:
//
//	esi.saveFitting   {pluginId, pluginVersion, compatDate, characterId, name, description, shipTypeId,
//	                   items: [{type_id, flag, quantity}], granted} -> {fittingId}
//	esi.deleteFitting {pluginId, pluginVersion, compatDate, characterId, fittingId, granted} -> true
//
// Each is sent once, never retried. After the send: refused (ESI 400 or 422, ESI's text), not_found (a delete, 404),
// scope_missing (401, 403), rate_limited (420, 429), and sent_no_answer for every outcome without a clear answer (a 5xx
// or another status, a transport error, the deadline or a cancel while the request was out, a 2xx without a fitting
// id): the change may have been made. Before the send: bad_params, scope_missing, rate_limited, the vault's codes,
// timeout and internal; nothing reached ESI.
func registerFittings(srv *rpc.Server, b *broker.Broker) {
	srv.Handle("esi.saveFitting", func(ctx context.Context, raw json.RawMessage) (any, error) {
		if b == nil {
			return nil, apperr.New(apperr.Unsupported, "the ESI client is not available")
		}
		p, err := rpc.Params[struct {
			broker.SaveFittingParams
			Granted []string `json:"granted"`
		}](raw)
		if err != nil {
			return nil, err
		}
		id, err := b.SaveFitting(ctx, p.SaveFittingParams, p.Granted)
		if err != nil {
			return nil, err
		}
		return map[string]int64{"fittingId": id}, nil
	})
	srv.Handle("esi.deleteFitting", func(ctx context.Context, raw json.RawMessage) (any, error) {
		if b == nil {
			return nil, apperr.New(apperr.Unsupported, "the ESI client is not available")
		}
		p, err := rpc.Params[struct {
			broker.DeleteFittingParams
			Granted []string `json:"granted"`
		}](raw)
		if err != nil {
			return nil, err
		}
		if err := b.DeleteFitting(ctx, p.DeleteFittingParams, p.Granted); err != nil {
			return nil, err
		}
		return true, nil
	})
}

// replayIDRE is the shape of a replay id: 16 to 32 lower-case hex digits.
var replayIDRE = regexp.MustCompile(`^[0-9a-f]{16,32}$`)

// logQueueMax is the most live items (lines, events) the RPC sink holds for its writer.
const logQueueMax = 4096

type sinkItem struct {
	name string
	data any
}

// rpcSink is the logs.Sink that feeds the RPC server. Its methods only queue: a writer goroutine does the Emit, so a
// slow host never blocks a tailer or a replay, and with them Stream.Set. The queue is one FIFO, so the order of a
// folder's cut, live events and replay chunks is kept. Live items (lines, events) past max are dropped and counted;
// replay items are never dropped (a replay is lossless), but they sit in the same queue, so push compares len(s.q), which
// includes replay chunks, against max: a long replay in the queue makes live items drop. The replay's volume is bounded by its read limit.
type rpcSink struct {
	emit    func(string, any)
	what    string // names the queue in the overflow log
	max     int
	wake    chan struct{}
	dropped atomic.Uint64

	mu sync.Mutex
	q  []sinkItem
}

// newRPCSink starts the writer; it ends with ctx.
func newRPCSink(ctx context.Context, emit func(string, any), max int) *rpcSink {
	return newNamedSink(ctx, "gamelog", emit, max)
}

func newNamedSink(ctx context.Context, what string, emit func(string, any), max int) *rpcSink {
	s := &rpcSink{emit: emit, what: what, max: max, wake: make(chan struct{}, 1)}
	go s.run(ctx)
	return s
}

// Dropped is the number of live items dropped on overflow since the sink was made.
func (s *rpcSink) Dropped() uint64 { return s.dropped.Load() }

func (s *rpcSink) push(name string, data any, live bool) {
	s.mu.Lock()
	if live && len(s.q) >= s.max {
		s.mu.Unlock()
		s.dropped.Add(1)
		return
	}
	s.q = append(s.q, sinkItem{name, data})
	s.mu.Unlock()
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func (s *rpcSink) run(ctx context.Context) {
	var reported uint64
	for {
		select {
		case <-ctx.Done():
			return
		case <-s.wake:
		}
		s.mu.Lock()
		batch := s.q
		s.q = nil
		s.mu.Unlock()
		for _, it := range batch {
			if ctx.Err() != nil {
				return
			}
			s.emit(it.name, it.data)
		}
		if d := s.dropped.Load(); d != reported {
			slog.Warn("queue overflow, live items dropped", "queue", s.what, "dropped", d-reported) // a count: a line never reaches the log
			reported = d
		}
	}
}

func (s *rpcSink) Line(l logs.Line)          { s.push("gamelog.line", l, true) }
func (s *rpcSink) Event(e gamelog.WireEvent) { s.push("gamelog.event", e, true) }
func (s *rpcSink) ReplayCut(id string, f int) {
	s.push("gamelog.replayCut", map[string]any{"replayId": id, "f": f}, false)
}
func (s *rpcSink) ReplayEvents(id string, f int, evs []gamelog.WireEvent) {
	s.push("gamelog.replayEvents", map[string]any{"replayId": id, "f": f, "events": evs}, false)
}
func (s *rpcSink) ReplayEnd(id string) {
	s.push("gamelog.replayEnd", map[string]any{"replayId": id}, false)
}

// registerLogs registers the log methods: logs.localCharacters, logs.stream {lines, events} (replaces the wanted set),
// logs.subscribe (the 1.0 path: lines on, events unchanged), gamelog.replay {replayId} and gamelog.characters.
func registerLogs(ctx context.Context, srv *rpc.Server, locate func() []gamelog.Root, inVault func(int64) bool) {
	stream := logs.NewStream(ctx, locate, newRPCSink(ctx, srv.Emit, logQueueMax))
	var setMu sync.Mutex // subscribe reads the wanted set and writes it back
	srv.Handle("logs.localCharacters", func(context.Context, json.RawMessage) (any, error) {
		return logs.LocalCharacters(locate(), inVault)
	})
	srv.Handle("logs.stream", func(_ context.Context, raw json.RawMessage) (any, error) {
		w, err := rpc.Params[logs.Want](raw)
		if err != nil {
			return nil, err
		}
		setMu.Lock()
		defer setMu.Unlock()
		stream.Set(w)
		return true, nil
	})
	srv.Handle("logs.subscribe", func(context.Context, json.RawMessage) (any, error) {
		setMu.Lock()
		defer setMu.Unlock()
		w := stream.Want()
		w.Lines = true
		stream.Set(w)
		return true, nil
	})
	srv.Handle("gamelog.replay", func(_ context.Context, raw json.RawMessage) (any, error) {
		p, err := rpc.Params[struct {
			ReplayID string `json:"replayId"`
		}](raw)
		if err != nil {
			return nil, err
		}
		if !replayIDRE.MatchString(p.ReplayID) {
			return nil, apperr.New(apperr.BadParams, "replayId must be 16 to 32 lower-case hex digits")
		}
		n, err := stream.Replay(p.ReplayID)
		if errors.Is(err, logs.ErrNotStreaming) {
			return nil, apperr.New(apperr.Unsupported, "the log stream is off")
		}
		if err != nil {
			return nil, err
		}
		return map[string]int{"folders": n}, nil
	})
	srv.Handle("gamelog.characters", func(context.Context, json.RawMessage) (any, error) {
		return stream.Characters(), nil
	})
}

const (
	maxChatUnion = 1024 // 32 picks each for 32 plugins with nothing in common
	maxChatName  = 100  // characters, as the host's picks
)

// checkChatPicks validates chat.stream: the host holds the picks, this is the last check before a folder is read. The list
// is the union over every subscribed plugin, so its bound is wider than the 32 picks one plugin can hold.
func checkChatPicks(channels []string) error {
	if len(channels) > maxChatUnion {
		return apperr.New(apperr.BadParams, "at most %d channels", maxChatUnion)
	}
	for _, c := range channels {
		if c == "" || utf8.RuneCountInString(c) > maxChatName {
			return apperr.New(apperr.BadParams, "a channel name is 1 to %d characters", maxChatName)
		}
	}
	return nil
}

// registerChat registers the chat log methods: chat.stream {channels} (replaces the picks; empty stops), chat.channels
// (the names seen, for the picker, no content), chat.state and the event chat.line. Chat text never reaches a log.
func registerChat(ctx context.Context, srv *rpc.Server, locate func() []gamelog.Root) {
	sink := newNamedSink(ctx, "chat", srv.Emit, logQueueMax)
	stream := logs.NewChatStream(ctx, locate, func(l logs.ChatLine) { sink.push("chat.line", l, true) })
	srv.Handle("chat.stream", func(_ context.Context, raw json.RawMessage) (any, error) {
		p, err := rpc.Params[struct {
			Channels []string `json:"channels"`
		}](raw)
		if err != nil {
			return nil, err
		}
		if err := checkChatPicks(p.Channels); err != nil {
			return nil, err
		}
		stream.Set(p.Channels)
		return true, nil
	})
	srv.Handle("chat.channels", func(context.Context, json.RawMessage) (any, error) { return stream.Channels() })
	srv.Handle("chat.state", func(context.Context, json.RawMessage) (any, error) { return stream.State(), nil })
}

// runLogsEvents is `cynod logs events`: one "<phrase> <kind>" line per recognised line, then one count per phrase when
// tail returns. A phrase id and a kind are fixed words; no name, entity or path is ever printed.
func runLogsEvents(ctx context.Context, tail func(context.Context, func(logs.Line)) error, out io.Writer) error {
	p := gamelog.NewEnglishParser()
	counts := map[string]int{}
	err := tail(ctx, func(l logs.Line) {
		ev, ok := p.ParseAs(l.Text, l.Character)
		if !ok || ev.Phrase == "" {
			return
		}
		counts[ev.Phrase]++
		fmt.Fprintf(out, "%s %s\n", ev.Phrase, ev.Kind)
	})
	phrases := make([]string, 0, len(counts))
	for ph := range counts {
		phrases = append(phrases, ph)
	}
	sort.Strings(phrases)
	for _, ph := range phrases {
		fmt.Fprintf(out, "count %s %d\n", ph, counts[ph])
	}
	return err
}

const (
	maxMinimizeIDs = 64
	maxShortcuts   = 32
	minWatchMs     = 50
	maxWatchMs     = 60_000
)

// watchInterval validates the intervalMs of windows.watch: 0 stops the poll, otherwise 50 ms to 60 s.
func watchInterval(ms int) (time.Duration, error) {
	if ms == 0 {
		return 0, nil
	}
	if ms < minWatchMs || ms > maxWatchMs {
		return 0, apperr.New(apperr.BadParams, "intervalMs must be 0 or %d-%d", minWatchMs, maxWatchMs)
	}
	return time.Duration(ms) * time.Millisecond, nil
}

func registerOS(ctx context.Context, srv *rpc.Server, appID string) {
	conn, err := x11.Connect()
	if err != nil {
		slog.Warn("x11", "err", err)
		conn = nil
	}
	// need returns the connection, or the error every window method answers when there is none.
	need := func() (*x11.Conn, error) {
		if conn == nil {
			return nil, apperr.New(apperr.Unsupported, "no window connection")
		}
		return conn, nil
	}
	// listed validates extra, takes a snapshot and checks that every id is in it (a plugin-reachable id is never trusted).
	listed := func(extra []string, ids ...uint64) (*x11.Conn, x11.Snapshot, error) {
		c, err := need()
		if err != nil {
			return nil, x11.Snapshot{}, err
		}
		if err := x11.ValidExtra(extra); err != nil {
			return nil, x11.Snapshot{}, err
		}
		snap, err := c.Snapshot(extra)
		if err != nil {
			return nil, x11.Snapshot{}, err
		}
		for _, id := range ids {
			if err := x11.CheckListed(id, snap.Windows); err != nil {
				return nil, x11.Snapshot{}, err
			}
		}
		return c, snap, nil
	}

	srv.Handle("windows.snapshot", func(_ context.Context, raw json.RawMessage) (any, error) {
		p, err := rpc.Params[struct {
			Extra []string `json:"extra"`
		}](raw)
		if err != nil {
			return nil, err
		}
		_, snap, err := listed(p.Extra)
		return snap, err
	})

	var watchMu sync.Mutex
	var watchExtra []string
	watcher := x11.NewWatcher(func() (x11.Snapshot, error) {
		watchMu.Lock()
		extra := watchExtra
		watchMu.Unlock()
		return conn.Snapshot(extra)
	}, func(s x11.Snapshot) { srv.Emit("windows.snapshot", s) })
	go func() { <-ctx.Done(); watcher.Stop() }()
	srv.Handle("windows.watch", func(_ context.Context, raw json.RawMessage) (any, error) {
		p, err := rpc.Params[struct {
			IntervalMs int      `json:"intervalMs"`
			Extra      []string `json:"extra"`
		}](raw)
		if err != nil {
			return nil, err
		}
		d, err := watchInterval(p.IntervalMs)
		if err != nil {
			return nil, err
		}
		if err := x11.ValidExtra(p.Extra); err != nil {
			return nil, err
		}
		if _, err := need(); err != nil {
			return nil, err
		}
		watchMu.Lock()
		watchExtra = p.Extra
		watchMu.Unlock()
		watcher.SetInterval(d)
		return true, nil
	})

	// hotkeys.keypadGrabs {grabs: [{id, keysym, ctrl, alt, shift}]}: the whole set of keypad chords cynod holds on X11 (KP_0-KP_9,
	// grabbed only with NumLock on, so with NumLock off the key goes to the focused window). Each call replaces the set; an empty
	// one releases every grab. A press is the event hotkey.keypad {id}. The grab connection opens with the first non-empty set.
	var grabMu sync.Mutex
	var grabber keypadGrabber
	context.AfterFunc(ctx, func() { // serve ended: the grabs go with the connection
		grabMu.Lock()
		defer grabMu.Unlock()
		if grabber != nil {
			grabber.Close()
			grabber = nil
		}
	})
	srv.Handle("hotkeys.keypadGrabs", func(_ context.Context, raw json.RawMessage) (any, error) {
		p, err := rpc.Params[struct {
			Grabs []x11.KeypadGrab `json:"grabs"`
		}](raw)
		if err != nil {
			return nil, err
		}
		if err := x11.CheckKeypadGrabs(p.Grabs); err != nil {
			return nil, err
		}
		grabMu.Lock()
		defer grabMu.Unlock()
		if grabber != nil {
			select {
			case <-grabber.Done(): // its X connection is gone, and its grabs with it: this set opens a new one
				grabber.Close()
				grabber = nil
			default:
			}
		}
		if grabber == nil {
			if len(p.Grabs) == 0 {
				return map[string]any{"grabs": []x11.KeypadResult{}}, nil
			}
			if ctx.Err() != nil { // serve ended (checked under grabMu, as the closer runs): nobody would close a connection opened now
				return nil, apperr.New(apperr.Internal, "cynod is stopping")
			}
			g, err := newKeypadGrabber(func(id string) { srv.Emit("hotkey.keypad", map[string]any{"id": id, "at": time.Now().UnixMilli()}) })
			if err != nil {
				return nil, err
			}
			grabber = g
		}
		return map[string]any{"grabs": grabber.Set(p.Grabs)}, nil
	})
	srv.Handle("keys.down", func(_ context.Context, raw json.RawMessage) (any, error) {
		p, err := rpc.Params[struct {
			Keysym uint32 `json:"keysym"`
		}](raw)
		if err != nil {
			return nil, err
		}
		c, err := need()
		if err != nil {
			return nil, err
		}
		return c.KeyDown(p.Keysym)
	})
	srv.Handle("windows.focus", func(_ context.Context, raw json.RawMessage) (any, error) {
		p, err := rpc.Params[struct {
			ID    uint64   `json:"id"`
			Extra []string `json:"extra"`
		}](raw)
		if err != nil {
			return nil, err
		}
		c, _, err := listed(p.Extra, p.ID)
		if err != nil {
			return nil, err
		}
		return true, c.Focus(p.ID)
	})
	srv.Handle("windows.minimize", func(_ context.Context, raw json.RawMessage) (any, error) {
		p, err := rpc.Params[struct {
			IDs   []uint64 `json:"ids"`
			Extra []string `json:"extra"`
		}](raw)
		if err != nil {
			return nil, err
		}
		if len(p.IDs) > maxMinimizeIDs {
			return nil, apperr.New(apperr.BadParams, "at most %d ids", maxMinimizeIDs)
		}
		c, _, err := listed(p.Extra, p.IDs...)
		if err != nil {
			return nil, err
		}
		for _, id := range p.IDs {
			if err := c.Minimize(id); err != nil {
				return nil, err
			}
		}
		return true, nil
	})
	// windows.setBounds {items: [{id, x, y, w, h}], extra} moves and resizes listed EVE windows (client and login) to outer rectangles
	// in physical pixels; the host calls it only on a user act. One snapshot is taken: an id it does not list is "gone" in that item's
	// answer, and a listed "other" window refuses the whole call (not_permitted) before any window moves. A minimized, maximized or
	// full-screen window is left as it is; nothing is activated or raised. Answers [{id, moved, reason?}] in the items' order.
	srv.Handle("windows.setBounds", func(_ context.Context, raw json.RawMessage) (any, error) {
		p, err := rpc.Params[struct {
			Items []x11.BoundsItem `json:"items"`
			Extra []string         `json:"extra"`
		}](raw)
		if err != nil {
			return nil, err
		}
		if err := x11.CheckBoundsItems(p.Items); err != nil {
			return nil, err
		}
		c, snap, err := listed(p.Extra)
		if err != nil {
			return nil, err
		}
		return x11.MoveListed(snap, p.Items, c.MoveState, c.MoveResize)
	})
	srv.Handle("windows.focusOther", func(_ context.Context, raw json.RawMessage) (any, error) {
		p, err := rpc.Params[struct {
			ID    uint64   `json:"id"`
			Extra []string `json:"extra"`
		}](raw)
		if err != nil {
			return nil, err
		}
		if err := x11.ValidExtra(p.Extra); err != nil {
			return nil, err
		}
		c, err := need()
		if err != nil {
			return nil, err
		}
		return true, c.FocusOther(p.ID, p.Extra)
	})
	// windows.setPinLayer is a host method: the host's own windows only (not_permitted for any other process's window), never reachable by a
	// plugin (no hostapi entry). Answers false, and changes nothing, when the window manager is not KWin.
	srv.Handle("windows.setPinLayer", func(_ context.Context, raw json.RawMessage) (any, error) {
		p, err := rpc.Params[struct {
			ID uint64 `json:"id"`
			On bool   `json:"on"`
		}](raw)
		if err != nil {
			return nil, err
		}
		if err := x11.CheckWindowID(p.ID); err != nil {
			return nil, err
		}
		c, err := need()
		if err != nil {
			return nil, err
		}
		return c.SetPinLayer(p.ID, p.On, os.Getppid())
	})
	// windows.position and windows.moveTo serve the host-driven title bar drag of a pin-layer window (host's own windows only).
	srv.Handle("windows.position", func(_ context.Context, raw json.RawMessage) (any, error) {
		p, err := rpc.Params[struct {
			ID uint64 `json:"id"`
		}](raw)
		if err != nil {
			return nil, err
		}
		if err := x11.CheckWindowID(p.ID); err != nil {
			return nil, err
		}
		c, err := need()
		if err != nil {
			return nil, err
		}
		x, y, w, h, err := c.Position(p.ID, os.Getppid())
		return map[string]int{"x": x, "y": y, "w": w, "h": h}, err
	})
	srv.Handle("windows.moveTo", func(_ context.Context, raw json.RawMessage) (any, error) {
		p, err := rpc.Params[struct {
			ID uint64 `json:"id"`
			X  *int   `json:"x"`
			Y  *int   `json:"y"`
		}](raw)
		if err != nil {
			return nil, err
		}
		if p.X == nil || p.Y == nil {
			return nil, apperr.New(apperr.BadParams, "x and y are required")
		}
		if err := x11.CheckWindowID(p.ID); err != nil {
			return nil, err
		}
		if err := x11.CheckCoord(*p.X); err != nil {
			return nil, err
		}
		if err := x11.CheckCoord(*p.Y); err != nil {
			return nil, err
		}
		c, err := need()
		if err != nil {
			return nil, err
		}
		return true, c.MoveTo(p.ID, *p.X, *p.Y, os.Getppid())
	})
	registerHotkeys(ctx, srv, appID)
	registerTray(srv)
}

// checkShortcuts validates a portalBind request: 1-32 shortcuts, each with an id, no id twice.
func checkShortcuts(list []portal.Shortcut) error {
	if len(list) == 0 || len(list) > maxShortcuts {
		return apperr.New(apperr.BadParams, "1-%d shortcuts", maxShortcuts)
	}
	seen := map[string]bool{}
	for _, s := range list {
		if s.ID == "" {
			return apperr.New(apperr.BadParams, "shortcut without id")
		}
		if seen[s.ID] {
			return apperr.New(apperr.BadParams, "duplicate shortcut id")
		}
		seen[s.ID] = true
	}
	return nil
}

// keypadGrabber is x11.Grabber as hotkeys.keypadGrabs uses it; the tests bring a fake.
type keypadGrabber interface {
	Set([]x11.KeypadGrab) []x11.KeypadResult
	Done() <-chan struct{}
	Close()
}

var newKeypadGrabber = func(onPress func(id string)) (keypadGrabber, error) {
	g, err := x11.NewGrabber(onPress)
	if err != nil {
		return nil, err // never a nil *Grabber inside the interface
	}
	return g, nil
}

// probes are the two D-Bus questions of the Settings page; the tests replace them.
var probes = struct {
	portalVersion func(context.Context) (uint32, error)
	trayPresent   func(context.Context) (bool, error)
}{portal.SessionVersion, tray.SessionPresent}

// registerTray answers tray.watcher: whether a status notifier host is registered. An unreadable watcher is an error (unknown), not false.
func registerTray(srv *rpc.Server) {
	srv.Handle("tray.watcher", func(ctx context.Context, _ json.RawMessage) (any, error) {
		present, err := probes.trayPresent(ctx)
		if err != nil {
			return nil, err
		}
		return map[string]bool{"present": present}, nil
	})
}

// registerHotkeys answers the portal methods. One session at most is bound: hotkeys.portalBind replaces it, hotkeys.portalUnbind
// ends it (the host calls it when no portal chord is left).
func registerHotkeys(life context.Context, srv *rpc.Server, appID string) {
	var binder portal.Binder
	srv.Handle("hotkeys.portalInfo", func(ctx context.Context, _ json.RawMessage) (any, error) {
		v, err := probes.portalVersion(ctx)
		if err != nil {
			var ae *apperr.Error
			if errors.As(err, &ae) {
				return nil, err
			}
			v = 0 // no portal on this desktop: nothing to configure
		}
		return map[string]uint32{"version": v}, nil
	})
	srv.Handle("hotkeys.portalConfigure", func(ctx context.Context, _ json.RawMessage) (any, error) {
		sess := binder.Current()
		if sess == nil {
			return nil, apperr.New(apperr.Unsupported, "no bound portal session")
		}
		if err := sess.Configure(ctx); err != nil {
			return nil, err
		}
		return true, nil
	})
	srv.Handle("hotkeys.portalBind", func(ctx context.Context, raw json.RawMessage) (any, error) {
		p, err := rpc.Params[struct {
			Shortcuts []portal.Shortcut `json:"shortcuts"`
		}](raw)
		if err != nil {
			return nil, err
		}
		if err := checkShortcuts(p.Shortcuts); err != nil {
			return nil, err
		}
		// The bound session is replaced (its held keys released first); a later bind or an unbind overtakes this one (not_permitted).
		sess, err := binder.Bind(func() (*portal.Session, error) {
			// ctx (this request) bounds the dialog wait, and ends when the host is gone; life bounds the bound session.
			return portal.Bind(ctx, life, appID, p.Shortcuts, func(id string, pressed bool) {
				name := "hotkey.deactivated"
				if pressed {
					name = "hotkey.activated"
				}
				srv.Emit(name, map[string]any{"id": id, "at": time.Now().UnixMilli()})
			})
		})
		if err != nil {
			return nil, err
		}
		out := make([]map[string]string, 0, len(sess.Assigned))
		for _, a := range sess.Assigned {
			out = append(out, map[string]string{"id": a.ID, "trigger": a.Trigger})
		}
		return map[string]any{"shortcuts": out}, nil
	})
	// hotkeys.portalUnbind {}: ends the bound session (Session.Close), so the desktop no longer takes its keys. true also without one.
	srv.Handle("hotkeys.portalUnbind", func(context.Context, json.RawMessage) (any, error) {
		binder.Unbind()
		return true, nil
	})
}

func extraCmd(ctx context.Context, cfg appConfig, cmd string, args []string) error {
	switch {
	case cmd == "logs" && len(args) > 0 && args[0] == "chars":
		v, err := openVault(cfg)
		if err != nil {
			return err
		}
		list, err := logs.LocalCharacters(logs.Roots(cfg.LogsDir), v.Has)
		if err != nil {
			return err
		}
		authorised := 0
		for _, c := range list {
			if c.Authorised {
				authorised++
			}
		}
		fmt.Printf("characters=%d authorised=%d\n", len(list), authorised) // counts only: names and ids stay out of output
		return nil
	case cmd == "logs" && len(args) > 0 && args[0] == "tail":
		return logs.Tail(ctx, logs.Roots(cfg.LogsDir), func(l logs.Line) { fmt.Println(l.Text) })
	case cmd == "logs" && len(args) > 0 && args[0] == "events":
		return runLogsEvents(ctx, func(ctx context.Context, emit func(logs.Line)) error {
			return logs.Tail(ctx, logs.Roots(cfg.LogsDir), emit)
		}, os.Stdout)
	}
	return osCmd(ctx, cmd, args)
}

func osCmd(ctx context.Context, cmd string, args []string) error {
	if cmd != "windows" || len(args) == 0 {
		return fmt.Errorf("unknown command %q", cmd)
	}
	x11.EnableDPIAwareness() // physical pixels, as in serve
	conn, err := x11.Connect()
	if err != nil {
		return err
	}
	switch args[0] {
	case "list":
		snap, err := conn.Snapshot(nil)
		for _, w := range snap.Windows {
			fmt.Println(x11.FormatWindowLine(w))
		}
		return err
	case "focus":
		if len(args) < 2 {
			return fmt.Errorf("usage: windows focus <id>")
		}
		id, err := strconv.ParseUint(args[1], 10, 64)
		if err != nil {
			return err
		}
		return conn.Focus(id)
	}
	return fmt.Errorf("unknown windows command %q", args[0])
}
