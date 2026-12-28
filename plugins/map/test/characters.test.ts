import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CharactersFeed, FOLLOW_POLL_MS, OTHERS_POLL_MS, REAUTH_RETRY_MS, RETRY_MS } from '../src/app/characters.js';
import type { FeedApi } from '../src/app/characters.js';
import { clock } from './clock.js';
import { bundled } from './bundled.js';

const u = bundled();
const JITA = 30000142, AMARR = 30002187;
const A = 90000101, B = 90000102;
const flush = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise<void>(r => setImmediate(r)); };
let undrawnId = 0; for (let i = 0; i < u.count; i++) if (!u.drawn[i]) { undrawnId = u.ids[i]; break; }

type Answer = { status: number; body: unknown } | { reject: { code?: string } };
function rig(opts: { chars?: { id: number; name: string }[]; noEsi?: boolean; noWindows?: boolean; listFails?: boolean; wins?: { id: number; kind: string; characterId?: number; active?: boolean }[]; answer?: (id: number) => Answer; portrait?: (id: number) => Promise<string | null> } = {}) {
  const cl = clock(); let now = 0;
  const calls: { id: number; path: string }[] = [];
  const pending: { id: number; resolve(v: { status: number; body: unknown }): void; reject(e: unknown): void }[] = [];
  let hold = false;
  let changed: ((w: never) => void) | null = null, active: ((e: { id: number | null }) => void) | null = null;
  let wins = opts.wins ?? [];
  let chars = opts.chars ?? [{ id: A, name: 'Aria One' }, { id: B, name: 'Aria Two' }];
  let answer = opts.answer ?? ((): Answer => ({ status: 200, body: { solar_system_id: JITA } }));
  const api: FeedApi = {
    characters: { list: async () => chars.map(c => ({ ...c })), ...(opts.portrait ? { portrait: (p: { characterId: number }) => opts.portrait!(p.characterId) } : {}) },
    ...(opts.noEsi ? {} : { esi: { get: (p: { characterId: number; path: string }) => {
      calls.push({ id: p.characterId, path: p.path });
      if (hold) return new Promise<{ status: number; body: unknown }>((resolve, reject) => { pending.push({ id: p.characterId, resolve, reject }); });
      const a = answer(p.characterId);
      return 'reject' in a ? Promise.reject(a.reject) : Promise.resolve(a);
    } } }),
    ...(opts.noWindows ? {} : { windows: { list: async () => { if (opts.listFails) throw new Error('no list'); return wins; }, subscribe: async () => true, onChanged: (h: (w: never) => void) => { changed = h; }, onActiveChanged: (h: (e: { id: number | null }) => void) => { active = h; } } }),
  };
  const feed = new CharactersFeed({ api, now: () => now, schedule: (fn, ms) => { const id = cl.set(fn, ms); return () => cl.clear(id); }, universe: () => u });
  const advance = async (ms: number): Promise<void> => { let left = ms; while (left > 0) { const step = Math.min(left, 1000); now += step; cl.advance(step); left -= step; await flush(); } };
  return { feed, calls, callsOf: (id: number) => calls.filter(c => c.id === id), pending, advance, setHold: (h: boolean) => { hold = h; }, setAnswer: (f: (id: number) => Answer) => { answer = f; },
    setWins: (w: typeof wins) => { wins = w; (changed as ((w: unknown) => void) | null)?.(w); }, fireActive: (id: number | null) => active?.({ id }), setChars: (c: typeof chars) => { chars = c; } };
}

test('CF-rows-distinct: same first name, a bidi name, vault order, ids distinct', async () => {
  const t = rig({ chars: [{ id: A, name: 'Aria One' }, { id: B, name: 'Aria Two' }, { id: 90000103, name: 'Evil‮gnp' }] });
  await t.feed.ready();
  const rows = t.feed.rows();
  assert.deepEqual(rows.map(r => r.id), [A, B, 90000103]);
  assert.equal(new Set(rows.map(r => r.id)).size, 3);
  assert.equal(rows[2].name, 'Evil‮gnp');   // text as sent: the view puts it in with textContent
});

test('CF-names-from-list: a window carries no name, the row name still comes from the list and the window only sets online', async () => {
  const t = rig({ wins: [{ id: 1, kind: 'client', characterId: A }] });
  await t.feed.ready();
  const [a, b] = t.feed.rows();
  assert.equal(a.name, 'Aria One'); assert.equal(a.online, true); assert.equal(b.online, false);
});

test('CF-empty-list', async () => { const t = rig({ chars: [] }); await t.feed.ready(); assert.deepEqual(t.feed.rows(), []); });

test('CF-follow-locates', async () => {
  const t = rig(); await t.feed.ready();
  t.feed.follow(A); await flush();
  const row = t.feed.rows()[0];
  assert.deepEqual(row.location, { kind: 'at', systemId: JITA });
  assert.equal(row.systemIdx, u.byId.get(JITA)); assert.equal(row.drawn, true);
  assert.equal(t.calls.length, 1); assert.equal(t.calls[0].path, `/characters/${A}/location`);   // the host's broker refuses a trailing slash (bad_params), which the map would read as an unknown location
  assert.equal(t.feed.rows()[1].systemIdx, null);   // the other character is never polled
});

test('CF-undrawn-system: an undrawn id and an unknown id do not throw', async () => {
  for (const id of [undrawnId, 99_999_999]) {
    const t = rig({ answer: () => ({ status: 200, body: { solar_system_id: id } }) }); await t.feed.ready();
    t.feed.follow(A); await flush();
    const r = t.feed.rows()[0];
    assert.equal(r.drawn, false);
    assert.equal(r.systemIdx, u.byId.get(id) ?? null);
  }
  assert.ok(undrawnId > 0, 'the pack has an undrawn system');
});

test('CF-removed-while-followed: the vault drops the character, follow ends and polling stops', async () => {
  const t = rig(); await t.feed.ready();
  t.feed.follow(A); await flush();
  const n = t.callsOf(A).length;
  t.setChars([{ id: B, name: 'Aria Two' }]);
  await t.advance(REAUTH_RETRY_MS + 1000);
  assert.equal(t.feed.rows().some(r => r.id === A), false);
  const after = t.callsOf(A).length;
  await t.advance(FOLLOW_POLL_MS * 5);
  assert.equal(t.callsOf(A).length, after, 'no poll after the character left');
  assert.ok(after >= n);
});

test('CF-stale-answer: an answer for the previous character is dropped', async () => {
  const t = rig(); await t.feed.ready();
  t.setHold(true);
  t.feed.follow(A); await flush();
  t.feed.follow(B); await flush();
  assert.equal(t.pending.length, 2);
  t.pending[0].resolve({ status: 200, body: { solar_system_id: AMARR } });   // A's late answer
  await flush();
  assert.equal(t.feed.rows()[0].systemIdx, null);
  t.pending[1].resolve({ status: 200, body: { solar_system_id: JITA } });
  await flush();
  assert.equal(t.feed.rows()[1].systemIdx, u.byId.get(JITA));
});

test('CF-reauth-stops-polling: one call, then none until REAUTH_RETRY_MS', async () => {
  const t = rig({ answer: () => ({ status: 403, body: {} }) }); await t.feed.ready();
  t.feed.follow(A); await flush();
  assert.equal(t.callsOf(A).length, 1);
  assert.deepEqual(t.feed.rows()[0].location, { kind: 'reauth' });
  await t.advance(REAUTH_RETRY_MS - 1000);
  assert.equal(t.callsOf(A).length, 1);
  await t.advance(2000);
  assert.equal(t.callsOf(A).length, 2);
});

test('CF-5xx-keeps-last: the system stays, kind is retry, the intervals follow RETRY_MS', async () => {
  let fail = false;
  const t = rig({ answer: () => (fail ? { status: 503, body: {} } : { status: 200, body: { solar_system_id: JITA } }) }); await t.feed.ready();
  t.feed.follow(A); await flush();
  fail = true;
  await t.advance(FOLLOW_POLL_MS);
  assert.deepEqual(t.feed.rows()[0].location, { kind: 'retry', reason: 'server' });
  assert.equal(t.feed.rows()[0].systemIdx, u.byId.get(JITA));
  const n = t.callsOf(A).length;
  await t.advance(RETRY_MS[0] - 1000); assert.equal(t.callsOf(A).length, n);
  await t.advance(1000); assert.equal(t.callsOf(A).length, n + 1);
  await t.advance(RETRY_MS[1] - 1000); assert.equal(t.callsOf(A).length, n + 1);
  await t.advance(1000); assert.equal(t.callsOf(A).length, n + 2);
});

test('CF-rate-limited: a rate_limited rejection keeps the last system and backs off', async () => {
  let limited = false;
  const t = rig({ answer: () => (limited ? { reject: { code: 'rate_limited' } } : { status: 200, body: { solar_system_id: JITA } }) }); await t.feed.ready();
  t.feed.follow(A); await flush();
  limited = true;
  await t.advance(FOLLOW_POLL_MS);
  assert.deepEqual(t.feed.rows()[0].location, { kind: 'retry', reason: 'rate' });
  assert.equal(t.feed.rows()[0].systemIdx, u.byId.get(JITA));
});

test('CF-offline-derived: no client window is offline and keeps its system; a login window is offline too', async () => {
  const t = rig({ wins: [{ id: 1, kind: 'client', characterId: A }] }); await t.feed.ready();
  t.feed.follow(A); await flush();
  assert.equal(t.feed.rows()[0].online, true);
  t.setWins([{ id: 2, kind: 'login' }]); await flush();
  const r = t.feed.rows()[0];
  assert.equal(r.online, false); assert.equal(r.systemIdx, u.byId.get(JITA));
});

test('CF-esi-path-no-trailing-slash: every ESI path the feed asks for passes the broker rule (no trailing slash, no query)', async () => {
  const t = rig({}); await t.feed.ready(); t.feed.follow(A); await t.advance(OTHERS_POLL_MS + 10_000);   // long enough for the followed poll and a pass over the other characters
  assert.ok(t.calls.length > 0);
  assert.ok(t.calls.some(c => c.id !== A), 'the pass over the other characters asked too');
  for (const c of t.calls) assert.match(c.path, /^\/[a-z0-9_\/-]*[a-z0-9_-]$/, c.path);
});

test('CF-active-at-start: the window that is active when the feed starts (or the list changes) sets the character, no activeChanged needed', async () => {
  const t = rig({ wins: [{ id: 1, kind: 'client', characterId: A, active: false }, { id: 2, kind: 'client', characterId: B, active: true }] }); await t.feed.ready();
  assert.equal(t.feed.activeCharacterId(), B);
  t.setWins([{ id: 1, kind: 'client', characterId: A, active: true }, { id: 2, kind: 'client', characterId: B, active: false }]); await flush();
  assert.equal(t.feed.activeCharacterId(), A);
  t.setWins([{ id: 1, kind: 'client', characterId: A }, { id: 2, kind: 'client', characterId: B }]); await flush();
  assert.equal(t.feed.activeCharacterId(), A);   // no window reports active (another application): the last character stays
});

test('CF-active-follows-window: a client window with a character sets it, null or no character keeps the last', async () => {
  const t = rig({ wins: [{ id: 1, kind: 'client', characterId: A }, { id: 2, kind: 'client', characterId: B }, { id: 3, kind: 'login' }] }); await t.feed.ready();
  t.fireActive(2); assert.equal(t.feed.activeCharacterId(), B);
  t.fireActive(null); assert.equal(t.feed.activeCharacterId(), B); assert.equal(t.feed.activeWithoutCharacter(), false);
  t.fireActive(3); assert.equal(t.feed.activeCharacterId(), B); assert.equal(t.feed.activeWithoutCharacter(), true);
  t.fireActive(1); assert.equal(t.feed.activeCharacterId(), A); assert.equal(t.feed.activeWithoutCharacter(), false);
});

test('CF-grant-esi-denied: rows list, location unknown, no call', async () => {
  const t = rig({ noEsi: true }); await t.feed.ready();
  assert.deepEqual(t.feed.grants(), { characters: true, esi: false, windows: true });
  t.feed.follow(A); await flush();
  assert.deepEqual(t.feed.rows()[0].location, { kind: 'unknown' });
  assert.equal(t.calls.length, 0);
});

test('CF-grant-windows-denied: online is true for every row and nothing says offline', async () => {
  const t = rig({ noWindows: true }); await t.feed.ready();
  assert.equal(t.feed.grants().windows, false);
  assert.ok(t.feed.rows().every(r => r.online));
});

test('CF-windows-list-fails: an unreadable window list is unknown, not offline: every row reads online; a later window event makes it known', async () => {
  const t = rig({ listFails: true, wins: [] }); await t.feed.ready();
  assert.ok(t.feed.rows().every(r => r.online), 'a failed read must not block sends');
  t.setWins([{ id: 1, kind: 'client', characterId: A }]);
  assert.deepEqual(t.feed.rows().map(r => r.online), [true, false]);
});

test('CF-windows-list-fails-late: a window event that arrived while the read was failing is not wiped', async () => {
  let fail: (() => void) | null = null, fire: ((w: unknown) => void) | null = null;
  const api: FeedApi = {
    characters: { list: async () => [{ id: A, name: 'Aria One' }, { id: B, name: 'Aria Two' }] },
    windows: { list: () => new Promise<never>((_, rej) => { fail = () => rej(new Error('late')); }), subscribe: async () => true, onChanged: (h: (w: never) => void) => { fire = h as (w: unknown) => void; }, onActiveChanged: () => {} },
  };
  const feed = new CharactersFeed({ api, now: () => 0, schedule: () => () => {}, universe: () => u });
  await flush(); fire!([{ id: 1, kind: 'client', characterId: A }]); fail!(); await feed.ready();
  assert.deepEqual(feed.rows().map(r => r.online), [true, false], 'the event made the list known; the failed read does not clear it');
});

test('CF-suspend-stops-polling: no call while suspended, one fresh read on resume', async () => {
  const t = rig(); await t.feed.ready();
  t.feed.follow(A); await flush();
  t.feed.suspend();
  const n = t.calls.length;
  await t.advance(FOLLOW_POLL_MS * 10);
  assert.equal(t.calls.length, n);
  t.feed.resume(); await flush();
  assert.equal(t.calls.length, n + 1);
});

test('CF-dispose: a pending answer after dispose is dropped', async () => {
  const t = rig(); await t.feed.ready();
  t.setHold(true); t.feed.follow(A); await flush();
  t.feed.dispose();
  t.pending[0].resolve({ status: 200, body: { solar_system_id: JITA } }); await flush();
  assert.equal(t.feed.rows()[0].systemIdx, null);
});

// ---- the other characters, slowly --------------------------------------------------------------------------------------------------------
const TEN = Array.from({ length: 10 }, (_, i) => ({ id: 90000200 + i, name: `Pilot ${String.fromCharCode(65 + i)}` }));

test('CF-others-slow: 10 characters, 10 minutes: each is read about 13 times, never two calls at once', async () => {
  const t = rig({ chars: TEN }); await t.feed.ready();
  await t.advance(600_000);
  for (const c of TEN) { const n = t.callsOf(c.id).length; assert.ok(n >= 12 && n <= 14, `${c.name}: ${n} calls`); }
  assert.ok(t.calls.length <= 140 + 10, `total ${t.calls.length}`);
  assert.ok(t.feed.rows().every(r => r.systemIdx !== null), 'every row got a system');
});

test('CF-others-one-in-flight: while one answer is pending the next call waits', async () => {
  const t = rig({ chars: TEN }); await t.feed.ready();
  t.setHold(true);
  await t.advance(OTHERS_POLL_MS);
  assert.equal(t.pending.length, 1, 'one call pending however long it takes');
  assert.equal(t.calls.length, 1);
});

test('CF-others-skip-reauth: a 403 holds that character for REAUTH_RETRY_MS, the others go on', async () => {
  const bad = TEN[0].id;
  const t = rig({ chars: TEN, answer: id => (id === bad ? { status: 403, body: {} } : { status: 200, body: { solar_system_id: JITA } }) }); await t.feed.ready();
  await t.advance(REAUTH_RETRY_MS - 1000);
  assert.equal(t.callsOf(bad).length, 1);
  assert.deepEqual(t.feed.rows().find(r => r.id === bad)!.location, { kind: 'reauth' });
  assert.ok(t.callsOf(TEN[1].id).length >= 6);
  await t.advance(OTHERS_POLL_MS * 2);
  assert.equal(t.callsOf(bad).length, 2);
});

test('CF-others-stop-on-suspend: no call while the page sleeps, polling resumes after', async () => {
  const t = rig({ chars: TEN }); await t.feed.ready();
  await t.advance(OTHERS_POLL_MS);
  t.feed.suspend();
  const n = t.calls.length;
  await t.advance(OTHERS_POLL_MS * 3);
  assert.equal(t.calls.length, n);
  t.feed.resume();
  await t.advance(OTHERS_POLL_MS);
  assert.ok(t.calls.length > n);
});

test('CF-others-budget: all 10 failing 403 for an hour: each is called once per REAUTH_RETRY_MS', async () => {
  const t = rig({ chars: TEN, answer: () => ({ status: 403, body: {} }) }); await t.feed.ready();
  await t.advance(3_600_000);
  for (const c of TEN) assert.ok(t.callsOf(c.id).length <= 13, `${c.name}: ${t.callsOf(c.id).length}`);
  assert.ok(t.calls.length <= 130);   // 10 characters x (1 + 12 retries per hour); the broker allows 30 non-2xx in 60 s per plugin
});

test('CF-others-skip-followed: the followed character is read by the fast loop only', async () => {
  const t = rig({ chars: TEN }); await t.feed.ready();
  t.feed.follow(TEN[0].id); await flush();
  const before = t.callsOf(TEN[0].id).length;
  await t.advance(FOLLOW_POLL_MS * 4 + 1000);
  const mine = t.callsOf(TEN[0].id).length - before;
  assert.ok(mine >= 4 && mine <= 5, `fast loop only: ${mine}`);
});

// ---- portraits for the thumbnails ---------------------------------------------------------------------------------------------------------
test('CF-portrait-lazy-once: asked only on demand, once per id, one in flight', async () => {
  const asked: number[] = []; let open = 0, maxOpen = 0;
  const t = rig({ portrait: async id => { asked.push(id); open++; maxOpen = Math.max(maxOpen, open); await Promise.resolve(); open--; return 'data:image/png;base64,AA=='; } });
  await t.feed.ready();
  assert.deepEqual(asked, [], 'nothing before a row asks');
  t.feed.wantPortrait(A); t.feed.wantPortrait(A); t.feed.wantPortrait(B);
  await flush();
  assert.deepEqual(asked, [A, B]);
  assert.equal(maxOpen, 1);
  assert.equal(t.feed.rows().find(r => r.id === A)!.portrait, 'data:image/png;base64,AA==');
});

test('CF-portrait-data-url-only: anything else counts as a failure', async () => {
  const t = rig({ portrait: async id => (id === A ? 'https://evil.example/x.png' : 'javascript:alert(1)') });
  await t.feed.ready();
  t.feed.wantPortrait(A); t.feed.wantPortrait(B); await flush();
  assert.deepEqual(t.feed.rows().map(r => r.portrait), [null, null]);
});

test('CF-portrait-failure-retried-after-list-change: a rejection is null until the vault changes', async () => {
  let fail = true;
  const t = rig({ portrait: async () => { if (fail) throw new Error('x'); return 'data:image/png;base64,AA=='; } });
  await t.feed.ready();
  t.feed.wantPortrait(A); await flush();
  assert.equal(t.feed.rows()[0].portrait, null);
  t.feed.wantPortrait(A); await flush();
  assert.equal(t.feed.rows()[0].portrait, null, 'not asked again by itself');
  fail = false; t.setChars([{ id: A, name: 'Aria One' }, { id: B, name: 'Aria Two' }, { id: 90000103, name: 'New' }]);
  await t.advance(REAUTH_RETRY_MS + 1000);
  t.feed.wantPortrait(A); await flush();
  assert.equal(t.feed.rows()[0].portrait, 'data:image/png;base64,AA==');
});

test('CF-others-backoff: a 503 holds that character, and many characters never go closer than the floor', async () => {
  const many = Array.from({ length: 50 }, (_, i) => ({ id: 90000300 + i, name: `P${i}` }));
  const t = rig({ chars: many, answer: () => ({ status: 503, body: {} }) }); await t.feed.ready();
  await t.advance(60_000);
  assert.ok(t.calls.length <= 30, `${t.calls.length} failing calls in 60 s`);
});

test('CF-refresh: a new character and the window list are read again on demand, and the listeners hear of it', async () => {
  const t = rig({ wins: [{ id: 1, kind: 'client', characterId: A }] });
  await t.feed.ready();
  let heard = 0; t.feed.onChange(() => { heard++; });
  t.setChars([{ id: A, name: 'Aria One' }, { id: B, name: 'Aria Two' }, { id: 90000103, name: 'Aria Three' }]);
  await t.feed.refresh();
  assert.deepEqual(t.feed.rows().map(r => r.id), [A, B, 90000103]);
  assert.equal(t.feed.rows()[0].online, true);
  assert.ok(heard >= 1);
});

test('CF-refresh: a feed without the window or character grants refreshes without error', async () => {
  const t = rig({ noWindows: true }); await t.feed.ready();
  await t.feed.refresh();
  assert.equal(t.feed.rows().length, 2);
});
