// Node-only self-test of the host's gamelog pieces: node dist/selftest-gamelog.js
// TailLease (taillease.ts): the host's tail count (one `logs.stream {lines, events}` per change of the union of what pages need).
import { EventEmitter } from 'node:events';
import { TailLease } from './taillease';
import type { TailWant } from './taillease';
import { characterKey } from './windowsview';
import { VaultCache } from './vaultcache';
import { AFTER_CUT_MAX, BATCH_MAX, BATCH_MS, Batcher, FAMILY_OF, GamelogHub, REPLAY_TIMEOUT_MS, gameBatch, pickWire, toPluginEvent } from './gamelog';
import type { PageSub, Timers, WireEvent } from './gamelog';
import type { GameEvent, GameEventBatch, GameEventFamily } from '@eve-cyno/plugin-api';
import { selftest } from './selfcheck';

const suite = selftest('gamelog');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const j = (v: unknown) => JSON.stringify(v);

/** A cynod that records every `logs.stream` and can be told to fail or to be absent. */
class Fake {
  calls: TailWant[] = [];
  failWith: string | null = null;
  up = true;
  call = async <T>(method: string, params?: unknown): Promise<T> => {
    if (method !== 'logs.stream') throw new Error('unexpected ' + method);
    this.calls.push(params as TailWant);
    if (this.failWith) throw Object.assign(new Error('x'), { code: this.failWith });
    return true as T;
  };
}
function rig() {
  const events = new EventEmitter();
  const fake = new Fake();
  const logged: string[] = [];
  const lease = new TailLease({ events, cynod: () => fake.up ? fake : undefined, log: c => logged.push(c) });
  return { events, fake, logged, lease };
}

async function main() {
  // TL-union: the union of the owners' wants; one call per change
  {
    const t = rig();
    await t.lease.want('logs:a#main', { lines: true, events: false });
    await t.lease.want('gamelog:b#main', { lines: false, events: true });
    check('TL-union', j(t.fake.calls) === j([{ lines: true, events: false }, { lines: true, events: true }]), j(t.fake.calls));
    check('TL-current', j(t.lease.current()) === j({ lines: true, events: true }));
  }
  // TL-no-repeat: the same want twice sends once; a want inside the union sends nothing
  {
    const t = rig();
    await t.lease.want('logs:a#main', { lines: true, events: false });
    await t.lease.want('logs:a#main', { lines: true, events: false });
    await t.lease.want('logs:c#main', { lines: true, events: false });
    check('TL-no-repeat', t.fake.calls.length === 1, String(t.fake.calls.length));
  }
  // TL-zero-stops: both dropped sends the all-false stop; a drop that changes nothing sends nothing
  {
    const t = rig();
    await t.lease.want('logs:a#main', { lines: true, events: false });
    await t.lease.want('gamelog:b#main', { lines: false, events: true });
    t.lease.drop('logs:a#main');
    await new Promise(r => setTimeout(r, 5));
    t.lease.drop('gamelog:b#main');
    await new Promise(r => setTimeout(r, 5));
    t.lease.drop('gamelog:b#main'); // already gone
    await new Promise(r => setTimeout(r, 5));
    check('TL-zero-stops', j(t.fake.calls.at(-1)) === j({ lines: false, events: false }) && t.fake.calls.length === 4, j(t.fake.calls));
  }
  // TL-want-false: a want with both flags false is a drop
  {
    const t = rig();
    await t.lease.want('logs:a#main', { lines: true, events: false });
    await t.lease.want('logs:a#main', { lines: false, events: false });
    check('TL-want-false', j(t.lease.current()) === j({ lines: false, events: false }) && j(t.fake.calls.at(-1)) === j({ lines: false, events: false }));
  }
  // TL-restart-resends: cynod.started re-sends a non-empty union (a fresh cynod tails nothing) and nothing for an empty one
  {
    const t = rig();
    await t.lease.want('logs:a#main', { lines: true, events: false });
    const before = t.fake.calls.length;
    t.events.emit('cynod.started');
    await new Promise(r => setTimeout(r, 5));
    const afterStarted = t.fake.calls.length;
    const e = rig();
    e.events.emit('cynod.started');
    await new Promise(r => setTimeout(r, 5));
    check('TL-restart-resends', afterStarted === before + 1 && j(t.fake.calls.at(-1)) === j({ lines: true, events: false }) && e.fake.calls.length === 0, `${before} ${afterStarted} ${e.fake.calls.length}`);
  }
  // TL-drop-plugin: every owner of a plugin goes (both prefixes, every page), others stay
  {
    const t = rig();
    await t.lease.want('logs:a#main', { lines: true, events: false });
    await t.lease.want('gamelog:a#overlay:1', { lines: false, events: true });
    await t.lease.want('logs:ab#main', { lines: true, events: false }); // another plugin whose id starts with "a"
    t.lease.dropPlugin('a');
    check('TL-drop-plugin', j(t.lease.current()) === j({ lines: true, events: false }), j(t.lease.current()));
    t.lease.dropPlugin('ab');
    check('TL-drop-plugin-all', j(t.lease.current()) === j({ lines: false, events: false }));
    await new Promise(r => setTimeout(r, 5));
    check('TL-drop-plugin-stops', j(t.fake.calls.at(-1)) === j({ lines: false, events: false }), j(t.fake.calls));
  }
  // TL-failed-send: logs its code only, never throws into the caller, is retried on the next change and on the restart
  {
    const t = rig();
    t.fake.failWith = 'sidecar_down';
    let threw = false;
    try { await t.lease.want('logs:a#main', { lines: true, events: false }); } catch { threw = true; }
    check('TL-failed-send-quiet', !threw && t.logged.join() === 'sidecar_down' && t.fake.calls.length === 1, t.logged.join());
    t.fake.failWith = null;
    t.events.emit('cynod.started');
    await new Promise(r => setTimeout(r, 5));
    check('TL-failed-retry-restart', t.fake.calls.length === 2 && j(t.fake.calls[1]) === j({ lines: true, events: false }));
    const u = rig();
    u.fake.failWith = 'timeout';
    await u.lease.want('logs:a#main', { lines: true, events: false });
    u.fake.failWith = null;
    await u.lease.want('gamelog:a#main', { lines: false, events: true });
    check('TL-failed-retry-change', u.fake.calls.length === 2 && j(u.fake.calls[1]) === j({ lines: true, events: true }));
  }
  // TL-cynod-absent: no cynod at all resolves (never hangs, never throws) and logs a code; the restart sends it
  {
    const t = rig();
    t.fake.up = false;
    await t.lease.want('logs:a#main', { lines: true, events: false });
    check('TL-cynod-absent', t.fake.calls.length === 0 && t.logged.join() === 'unavailable', t.logged.join());
    t.fake.up = true;
    t.events.emit('cynod.started');
    await new Promise(r => setTimeout(r, 5));
    check('TL-absent-restart', t.fake.calls.length === 1);
  }
  // TL-serial: wants made while a send is in flight are sent after it, in order, and the last union wins
  {
    const t = rig();
    let release: () => void = () => {};
    const gate = new Promise<void>(r => { release = r; });
    const orig = t.fake.call;
    let first = true;
    t.fake.call = async <T>(m: string, p?: unknown): Promise<T> => { const r = await orig<T>(m, p); if (first) { first = false; await gate; } return r; };
    const p1 = t.lease.want('logs:a#main', { lines: true, events: false });
    const p2 = t.lease.want('gamelog:b#main', { lines: false, events: true });
    await new Promise(r => setTimeout(r, 5));
    check('TL-serial-waits', t.fake.calls.length === 1);
    release();
    await Promise.all([p1, p2]);
    check('TL-serial', j(t.fake.calls) === j([{ lines: true, events: false }, { lines: true, events: true }]), j(t.fake.calls));
  }
  // TL-no-copy: current() is a copy
  {
    const t = rig();
    const c = t.lease.current(); c.lines = true;
    check('TL-current-copy', t.lease.current().lines === false);
  }
  await hubChecks();
}

main().catch(e => { suite.count(false); console.log(`FAIL selftest-gamelog threw: ${String((e as Error)?.message ?? e)}`); }).then(() => {
  suite.end();
  if (process.exitCode) process.exit();
});

// ---- GamelogHub (gamelog.ts): keys, families, names rule, batching. Invented names only. ----
const HOST_KEY = Buffer.alloc(32, 7);
const VAULT = [{ id: 1, name: 'One' }, { id: 2, name: 'Pilot Two' }, { id: 3, name: 'Pilot Three' }];

/** Fake timers: nothing runs until `advance`. */
class FakeTimers implements Timers {
  t = 0;
  private seq = 0;
  private q = new Map<number, { at: number; fn: () => void }>();
  setTimeout(fn: () => void, ms: number): unknown { const h = ++this.seq; this.q.set(h, { at: this.t + ms, fn }); return h; }
  clearTimeout(h: unknown): void { this.q.delete(h as number); }
  now(): number { return this.t; }
  pending(): number { return this.q.size; }
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      let best: [number, { at: number; fn: () => void }] | undefined;
      for (const e of this.q) if (e[1].at <= end && (!best || e[1].at < best[1].at)) best = e;
      if (!best) break;
      this.q.delete(best[0]);
      this.t = Math.max(this.t, best[1].at);
      best[1].fn();
    }
    this.t = end;
  }
}

/** A cynod for the hub: vault.list, logs.stream and gamelog.characters. */
class HubCynod {
  streams: unknown[] = [];
  chars: unknown = [];
  vaultFails = false;
  replays: unknown[] = [];
  replayFails = '';
  call = async <T>(m: string, p?: unknown): Promise<T> => {
    if (m === 'vault.list') { if (this.vaultFails) throw new Error('x'); return VAULT as T; }
    if (m === 'logs.stream') { this.streams.push(p); return true as T; }
    if (m === 'gamelog.characters') return this.chars as T;
    if (m === 'gamelog.replay') {
      this.replays.push(p);
      if (this.replayFails) throw Object.assign(new Error('x'), { code: this.replayFails });
      return { folders: 1 } as T;
    }
    throw new Error('unexpected ' + m);
  };
}

async function hubRig(o: { vaultFails?: boolean } = {}) {
  const events = new EventEmitter();
  const cy = new HubCynod();
  cy.vaultFails = o.vaultFails === true;
  const vault = new VaultCache(events, () => cy);
  await vault.settled();
  const lease = new TailLease({ events, cynod: () => cy });
  const timers = new FakeTimers();
  const hub = new GamelogHub({ events, hostKey: () => HOST_KEY, vault, lease, cynod: () => cy, timers });
  const send = (w: unknown) => { events.emit('gamelog.event', w); };
  return { events, cy, vault, lease, timers, hub, send };
}

const wire = (o: Partial<WireEvent> = {}): WireEvent => ({ v: 1, f: 0, listener: 'Pilot One', characterId: 0, t: 1000, rx: 1001, kind: 'MiningYield', amount: 10, ...o });

type Pg = { s: PageSub; batches: GameEventBatch[] };
const nameLog: string[] = []; // everything a page was given, for NO-NAMES-IN-OUTPUT (the full `entity` of a no-data-out page is allowed)
function mkPage(page: string, pluginId: string, o: { sendsOut?: boolean; allows?: (id: number) => boolean; throws?: boolean } = {}): Pg {
  const batches: GameEventBatch[] = [];
  const sendsOut = o.sendsOut ?? false;
  const s: PageSub = {
    page: `${pluginId}#${page}`, pluginId, sendsOut, allows: o.allows ?? (() => true),
    emit: (e, d) => {
      if (o.throws) throw new Error('page is gone');
      if (e !== 'gamelog.events') return;
      batches.push(d as GameEventBatch);
      nameLog.push(JSON.stringify(d, (k, v) => (!sendsOut && k === 'entity' ? undefined : v)));
    },
  };
  return { s, batches };
}
const evsOf = (p: Pg): GameEvent[] => p.batches.flatMap(b => b.events);
const ALL_FAMILIES: GameEventFamily[] = ['combat', 'ewar', 'mining', 'notice'];
const nameLeaks = (log: string[], names: string[]): string[] => names.filter(n => log.some(s => s.includes(n)));

async function hubChecks() {
  const ID = 'dev.test.a', ID_B = 'dev.test.b';
  const sub = (t: Awaited<ReturnType<typeof hubRig>>, p: Pg, families: GameEventFamily[] = ALL_FAMILIES) => t.hub.subscribe(p.s, { families, replay: 'none' });
  /** Sends one wire event and returns what the page got from it. */
  const run = (t: Awaited<ReturnType<typeof hubRig>>, p: Pg, w: unknown): GameEvent[] => {
    const n = evsOf(p).length;
    t.send(w);
    t.timers.advance(BATCH_MS);
    return evsOf(p).slice(n);
  };

  // GL-key-*: the per-plugin key is the windows key
  {
    const t = await hubRig();
    const a = mkPage('main', ID), b = mkPage('main', ID_B);
    await sub(t, a); await sub(t, b);
    const ev = run(t, a, wire())[0], evOfPluginB = run(t, b, wire())[0];
    check('GL-key-same-as-windows', ev?.key === characterKey(HOST_KEY, ID, 'Pilot One') && evOfPluginB?.key === characterKey(HOST_KEY, ID_B, 'Pilot One') && evOfPluginB.key !== ev.key);
    const firstKey = ev.key, secondKey = run(t, a, wire({ t: 2000 }))[0]?.key;
    const t2 = await hubRig();
    const a2 = mkPage('main', ID);
    await sub(t2, a2);
    const keyFromANewHub = run(t2, a2, wire())[0]?.key;
    check('GL-key-stable', firstKey === secondKey && keyFromANewHub === firstKey);
  }
  // GL-no-listener-uses-vault, GL-listener-trimmed
  {
    const t = await hubRig();
    const a = mkPage('main', ID);
    await sub(t, a);
    const keyOf = (w: WireEvent) => run(t, a, w)[0]?.key;
    const byVault = run(t, a, wire({ listener: '', characterId: 1 }))[0];
    check('GL-no-listener-uses-vault', byVault?.key === characterKey(HOST_KEY, ID, 'One') && byVault.characterId === 1
      && run(t, a, wire({ listener: '', characterId: 9 })).length === 0 && run(t, a, wire({ listener: '', characterId: 0 })).length === 0 && run(t, a, wire({ listener: '  \t', characterId: 0 })).length === 0);
    check('GL-listener-trimmed', keyOf(wire({ listener: 'Pilot One  ' })) === keyOf(wire({ listener: 'Pilot One' })) && keyOf(wire({ listener: ' Pilot One' })) === keyOf(wire({ listener: 'Pilot One' })) && keyOf(wire({ listener: 'Pilot One' })) !== undefined);
    // a listener-less event while the vault is unknown has no name at all: dropped
    const u = await hubRig({ vaultFails: true });
    const ua = mkPage('main', ID);
    await sub(u, ua);
    check('GL-no-listener-vault-unknown-drops', run(u, ua, wire({ listener: '', characterId: 1 })).length === 0);
  }
  // GL-characterId-rule: the windows rule (vault character the grant allows), whatever the wire says
  {
    const t = await hubRig();
    const sel = mkPage('main', ID, { allows: id => id === 2 });
    await sub(t, sel);
    const evNone = run(t, sel, wire({ listener: 'Pilot One', characterId: 0 }))[0];
    const evNotInVault = run(t, sel, wire({ listener: 'Pilot One', characterId: 77 }))[0];
    const evSelected2 = run(t, sel, wire({ listener: 'Pilot Two', characterId: 2 }))[0];
    const evSelected2ByName = run(t, sel, wire({ listener: 'Pilot Two', characterId: 0 }))[0];
    const evSelectedOther = run(t, sel, wire({ listener: 'Pilot Three', characterId: 3 }))[0];
    const none = mkPage('main', ID_B, { allows: () => false });
    await sub(t, none);
    const evGrantNone = run(t, none, wire({ listener: 'Pilot Two', characterId: 2 }))[0];
    const all = mkPage('other', ID, { allows: () => true });
    await sub(t, all);
    const evMismatch = run(t, all, wire({ listener: 'Pilot Two', characterId: 3 }))[0]; // the id and the name disagree: neither is trusted
    const u = await hubRig({ vaultFails: true });
    const us = mkPage('main', ID, { allows: id => id === 2 });
    await sub(u, us);
    const evVaultUnknown = run(u, us, wire({ listener: 'Pilot Two', characterId: 2 }))[0];
    check('GL-characterId-rule', evNone !== undefined && !('characterId' in evNone) && !('characterId' in evNotInVault) && evSelected2.characterId === 2 && evSelected2ByName.characterId === 2
      && !('characterId' in evSelectedOther) && !('characterId' in evGrantNone) && !('characterId' in evMismatch) && evVaultUnknown !== undefined && !('characterId' in evVaultUnknown) && typeof evVaultUnknown.key === 'string');
  }
  // GL-family-filter: only the subscribed families, by FAMILY_OF
  {
    const t = await hubRig();
    const mining = mkPage('main', ID), combat = mkPage('main', ID_B);
    await sub(t, mining, ['mining']); await sub(t, combat, ['combat', 'notice']);
    for (const w of [wire({ kind: 'DamageIn', amount: 5 }), wire({ kind: 'MiningYield' }), wire({ kind: 'Notice', notice: 'Jump' }), wire({ kind: 'Ewar', ewar: 'jam', direction: 'in' })]) t.send(w);
    t.timers.advance(BATCH_MS);
    const kinds = (p: Pg) => evsOf(p).map(e => e.kind).join();
    const table = FAMILY_OF.MiningStop === 'mining' && FAMILY_OF.RepOut === 'combat' && FAMILY_OF.NosIn === 'ewar' && FAMILY_OF.NeutOut === 'ewar' && FAMILY_OF.Notice === 'notice' && FAMILY_OF.MiningCompress === 'mining' && Object.keys(FAMILY_OF).length === 16;
    check('GL-family-filter', kinds(mining) === 'MiningYield' && kinds(combat) === 'DamageIn,Notice' && table, `${kinds(mining)} | ${kinds(combat)}`);
  }
  // GL-unknown-never / GL-pick-bounds: every field typed and bounded, unknown kinds and extra keys refused
  {
    const w = wire();
    const full = wire({ amount: 5, resource: 'armor', entity: 'x'.repeat(128), weapon: 'w', quality: 'q', ore: 'o', crit: true, entityIsPlayer: true });
    const bad = (o: Record<string, unknown>) => pickWire({ ...full, ...o }) === null;
    check('GL-unknown-never', pickWire({ ...w, kind: 'Unknown' }) === null && pickWire({ ...w, text: 'x' }) === null && pickWire({ ...w, raw: 'x' }) === null && bad({ kind: 'toString' }) && bad({ kind: 'RemoteRepIn' }));
    const sorted = (x: unknown) => j(Object.entries(x as Record<string, unknown>).sort(([p], [q]) => p < q ? -1 : 1));
    check('GL-pick-ok', sorted(pickWire(full)) === sorted(full) && pickWire(w) !== null);
    check('GL-pick-bounds', bad({ entity: 'x'.repeat(129) }) && bad({ listener: 'x'.repeat(129) }) && bad({ weapon: 5 }) && bad({ v: 2 }) && bad({ amount: '5' }) && bad({ amount: -1 }) && bad({ amount: 1.5 })
      && bad({ entityIsPlayer: 'yes' }) && bad({ crit: 1 }) && bad({ characterId: 1.5 }) && bad({ characterId: -1 }) && bad({ t: NaN }) && bad({ t: undefined }) && bad({ rx: '1' }) && bad({ f: -1 })
      && bad({ resource: 'plasma' }) && bad({ stop: 'Bored' }) && bad({ ewar: 'x' }) && bad({ direction: 'up' }) && bad({ notice: 'Dance' }) && bad({ entity: null }));
    check('GL-pick-shape', [null, undefined, 5, 'x', [], [w]].every(r => pickWire(r) === null) && pickWire(JSON.parse('{"__proto__":{"x":1}}')) === null);
  }
  // GL-redact: the names rule
  {
    const t = await hubRig();
    const outP = mkPage('main', ID, { sendsOut: true }), noOutP = mkPage('main', ID_B);
    await sub(t, outP); await sub(t, noOutP);
    const E1 = 'Test Pirate[BAD.]', E2 = 'Rat Hauler';
    for (const w of [wire({ kind: 'DamageIn', amount: 5, entity: E1, entityIsPlayer: true }), wire({ kind: 'DamageIn', amount: 6, entity: E2 }), wire({ kind: 'MissIn', entity: E1, entityIsPlayer: true }), wire({ kind: 'MiningYield' })]) t.send(w);
    t.timers.advance(BATCH_MS);
    const o = evsOf(outP), n = evsOf(noOutP);
    const withEntity = o.filter(e => e.kind !== 'MiningYield');
    const refs = withEntity.map(e => e.entityRef).join();
    const players = withEntity.map(e => e.entityIsPlayer).join();
    check('GL-redact', withEntity.length === 3 && withEntity.every(e => !('entity' in e)) && refs === '1,2,1' && players === 'true,false,true' && n[0].entity === E1 && n[1].entity === E2 && !('entityRef' in n[0])
      && n.slice(0, 3).map(e => e.entityIsPlayer).join() === 'true,false,true' && !JSON.stringify(o).includes('Test Pirate') && !JSON.stringify(o).includes('Rat Hauler'));
    check('GL-redact-no-entity', !('entityRef' in o[3]) && !('entityIsPlayer' in o[3]) && !('entity' in n[3]) && !('entityIsPlayer' in n[3]));
    // toPluginEvent: anything but an explicit `sendsOut: false` redacts
    const wsent = toPluginEvent(wire({ kind: 'DamageIn', entity: E1, entityIsPlayer: true }), { key: 'k', sendsOut: undefined as unknown as boolean, ref: () => 7, replay: false });
    check('GL-redact-fail-closed', !('entity' in wsent) && wsent.entityRef === 7);
  }
  // GL-ref-per-page: one counter per page, reset by a new subscription (a reload)
  {
    const t = await hubRig();
    const a = mkPage('main', ID, { sendsOut: true }), b = mkPage('main', ID_B, { sendsOut: true });
    await sub(t, a);
    const dmg = (entity: string) => wire({ kind: 'DamageIn', amount: 1, entity });
    run(t, a, dmg('Test Pirate[BAD.]')); run(t, a, dmg('Rat Hauler')); run(t, a, dmg('Test Pirate[BAD.]'));
    const aRefs = evsOf(a).map(e => e.entityRef).join();
    await sub(t, b);
    run(t, b, dmg('Rat Hauler'));
    const bRefs = evsOf(b).map(e => e.entityRef).join();
    const a2 = mkPage('main', ID, { sendsOut: true }); // the page reloaded: a new subscription for the same page key
    await sub(t, a2);
    run(t, a2, dmg('Rat Hauler'));
    check('GL-ref-per-page', aRefs === '1,2,1' && bRefs === '1' && evsOf(a2).map(e => e.entityRef).join() === '1', `${aRefs} ${bRefs}`);
  }
  // GL-batch-*: 250 ms windows, at most 4 per second, the newest 500 kept
  {
    const timers = new FakeTimers();
    const emits: { at: number; events: GameEvent[]; dropped: number; replayEnd?: true }[] = [];
    const ge = (amount: number): GameEvent => ({ key: 'k', t: 1, rx: 1, kind: 'DamageIn', amount });
    const b = new Batcher(x => emits.push({ at: timers.t, ...x }), timers, gameBatch);
    b.push(ge(1)); timers.advance(100); b.push(ge(2)); b.push(ge(3)); timers.advance(149);
    const early = emits.length;
    timers.advance(1);
    check('GL-batch-250', early === 0 && emits.length === 1 && emits[0].at === 250 && emits[0].events.length === 3 && emits[0].dropped === 0 && BATCH_MS === 250 && BATCH_MAX === 500, j(emits.map(e => e.at)));
    timers.advance(1000);
    check('GL-batch-no-empty', emits.length === 1 && timers.pending() === 0);

    const t2 = new FakeTimers();
    const times: number[] = [];
    const b2 = new Batcher(() => times.push(t2.t), t2, gameBatch);
    for (let i = 0; i < 300; i++) { b2.push(ge(i)); t2.advance(10); }
    t2.advance(500);
    const emitsInOneSecond = Math.max(...times.map(x => times.filter(y => y >= x && y < x + 1000).length));
    check('GL-batch-4-per-s', times.length >= 10 && emitsInOneSecond <= 4, `${times.length} ${emitsInOneSecond}`);

    const t3 = new FakeTimers();
    const got: { events: GameEvent[]; dropped: number }[] = [];
    const b3 = new Batcher(x => got.push(x), t3, gameBatch);
    for (let i = 1; i <= 620; i++) b3.push(ge(i));
    t3.advance(BATCH_MS);
    const first = got[0];
    for (let i = 1; i <= 3; i++) b3.push(ge(i));
    t3.advance(BATCH_MS);
    for (let i = 1; i <= 5000; i++) b3.push(ge(i));
    t3.advance(BATCH_MS);
    check('GL-batch-cap-keeps-newest', first.events.length === 500 && first.dropped === 120 && first.events[0].amount === 121 && first.events[499].amount === 620 && got[1].dropped === 0 && got[1].events.length === 3
      && got[2].events.length === 500 && got[2].dropped === 4500 && got[2].events[499].amount === 5000, j(got.map(g => [g.events.length, g.dropped])));

    const t4 = new FakeTimers();
    let fired = 0;
    const b4 = new Batcher(() => { fired++; }, t4, gameBatch);
    b4.push(ge(1)); b4.stop(); t4.advance(1000);
    check('GL-batch-stop', fired === 0 && t4.pending() === 0);
  }
  // GL-hub-dropped: `dropped` counts the host's own cap only
  {
    const t = await hubRig();
    const a = mkPage('main', ID);
    await sub(t, a);
    for (let i = 1; i <= 700; i++) t.send(wire({ amount: i }));
    t.timers.advance(BATCH_MS);
    check('GL-hub-dropped', a.batches.length === 1 && a.batches[0].events.length === 500 && a.batches[0].dropped === 200 && a.batches[0].events[499].amount === 700);
  }
  // GL-no-wire-fields: nothing of the wire or a log line reaches a page
  {
    const t = await hubRig();
    const a = mkPage('main', ID), b = mkPage('main', ID_B, { sendsOut: true });
    await sub(t, a); await sub(t, b);
    const fields = { amount: 5, resource: 'armor', entity: 'Test Pirate[BAD.]', entityIsPlayer: true, weapon: 'Test Gun', quality: 'Hits', ore: 'Test Ore', crit: true, stop: 'HoldFull', ewar: 'scramble', direction: 'in', notice: 'Jump' };
    for (const k of ['DamageIn', 'RepOut', 'Ewar', 'MiningStop', 'Notice', 'NeutIn'] as const) t.send(wire({ kind: k, f: 3, listener: 'Pilot One', characterId: 1, ...fields } as Partial<WireEvent>));
    t.timers.advance(BATCH_MS);
    const all = [...evsOf(a), ...evsOf(b)];
    const allowed = new Set(['key', 'characterId', 't', 'rx', 'kind', 'amount', 'resource', 'entity', 'entityIsPlayer', 'entityRef', 'weapon', 'quality', 'ore', 'crit', 'stop', 'ewar', 'direction', 'notice', 'replay']);
    check('GL-no-wire-fields', all.length === 12 && all.every(e => !['f', 'v', 'listener', 'text', 'raw'].some(k => k in e) && Object.keys(e).every(k => allowed.has(k))));
    // amount: absent on the wire means 0 for kinds that carry one (Go omits zero); kinds without an amount stay without
    const z = (kind: WireEvent['kind']) => toPluginEvent(wire({ kind, amount: undefined }), { key: 'k', sendsOut: false, ref: () => 1, replay: false });
    check('GL-amount-default', z('DamageIn').amount === 0 && z('MiningYield').amount === 0 && z('NosOut').amount === 0 && !('amount' in z('MissIn')) && !('amount' in z('Ewar')) && !('amount' in z('Notice')));
    // API 1.35.0: MiningCompress passes with its raw ore and compressed-unit amount; an absent amount means 0
    const mc = pickWire({ ...wire({ kind: 'MiningCompress', amount: 9, ore: 'Blue Ice' }) });
    const mcE = mc === null ? null : toPluginEvent(mc, { key: 'k', sendsOut: false, ref: () => 1, replay: false });
    check('GL-mining-compress', mcE !== null && mcE.kind === 'MiningCompress' && mcE.amount === 9 && mcE.ore === 'Blue Ice' && z('MiningCompress').amount === 0, JSON.stringify(mcE));
    check('GL-replay-flag', toPluginEvent(wire(), { key: 'k', sendsOut: false, ref: () => 1, replay: true }).replay === true && !('replay' in toPluginEvent(wire(), { key: 'k', sendsOut: false, ref: () => 1, replay: false })));
  }
  // GL-subscribe-replaces: a second subscribe of a page replaces the first (families, batcher, counter)
  {
    const t = await hubRig();
    const a = mkPage('main', ID);
    await t.hub.subscribe(a.s, { families: ['mining'], replay: 'none' });
    t.send(wire({ kind: 'MiningYield' })); // pending in the first batcher
    const r = await t.hub.subscribe(a.s, { families: ['combat'], replay: 'none' });
    t.send(wire({ kind: 'MiningYield' })); t.send(wire({ kind: 'DamageIn', amount: 3 }));
    const pending = t.timers.pending();
    t.timers.advance(BATCH_MS);
    const pageFamiliesAfterSecondCall = evsOf(a).map(e => FAMILY_OF[e.kind]).join();
    check('GL-subscribe-replaces', pageFamiliesAfterSecondCall === 'combat' && pending === 1 && a.batches.length === 1 && j(r) === j({ families: ['combat'] }) && t.timers.pending() === 0, `${pageFamiliesAfterSecondCall} ${pending}`);
    check('GL-subscribe-dedupes', j(await t.hub.subscribe(a.s, { families: ['combat', 'combat', 'mining'], replay: 'none' })) === j({ families: ['combat', 'mining'] }));
  }
  // GL-forget-ends: a page or a plugin going away ends delivery and releases the tail
  {
    const t = await hubRig();
    const a = mkPage('main', ID), a2 = mkPage('overlay:1', ID), b = mkPage('main', ID_B);
    await sub(t, a); await sub(t, a2); await sub(t, b);
    const leaseOn = t.lease.current().events === true && j(t.cy.streams.at(-1)) === j({ lines: false, events: true });
    t.send(wire());
    t.hub.forgetPage(a.s.page);
    t.timers.advance(BATCH_MS);
    const afterPageForget = evsOf(a).length;
    const a2Before = evsOf(a2).length;
    t.hub.forget(ID);
    t.send(wire()); t.timers.advance(BATCH_MS);
    const afterForget = evsOf(a2).length - a2Before;
    const holds = [t.hub.holds(ID), t.hub.holds(ID_B)];
    t.hub.forget(ID_B);
    await new Promise(r => setTimeout(r, 5));
    check('GL-forget-ends', leaseOn && afterPageForget === 0 && afterForget === 0 && !holds[0] && holds[1] && !t.hub.holds(ID_B) && t.timers.pending() === 0 && t.lease.current().events === false && j(t.cy.streams.at(-1)) === j({ lines: false, events: false }), j(t.cy.streams));
    t.hub.forgetPage('nobody#main'); t.hub.forget('nobody'); // idempotent
    check('GL-forget-idempotent', true);
  }
  // GL-page-key: a page key of another plugin is refused (the pages map is keyed by it)
  {
    const t = await hubRig();
    const bad = mkPage('main', ID);
    bad.s.page = 'dev.test.other#main';
    let code = '';
    try { await sub(t, bad); } catch (e) { code = String((e as { code?: unknown }).code); }
    check('GL-page-key', code === 'bad_params' && !t.hub.holds(ID) && t.lease.current().events === false, code);
  }
  // GL-stale: a subscribe whose page went away meanwhile registers nothing and never drops the page's newer load
  {
    const t = await hubRig();
    const old = mkPage('main', ID);
    let stale = false;
    old.s.stale = () => stale;
    const p1 = t.hub.subscribe(old.s, { families: ALL_FAMILIES, replay: 'none' }).then(() => 'ok', (e: { code?: string }) => e.code ?? 'error');
    stale = true;
    const fresh = mkPage('main', ID);
    await sub(t, fresh);
    const r1 = await p1;
    const survived = t.hub.holds(ID) && t.lease.current().events === true;
    t.send(wire()); t.timers.advance(BATCH_MS);
    const gone = mkPage('main', ID_B);
    gone.s.stale = () => true;
    const r2 = await t.hub.subscribe(gone.s, { families: ALL_FAMILIES, replay: 'none' }).then(() => 'ok', (e: { code?: string }) => e.code ?? 'error');
    check('GL-stale', r1 === 'unavailable' && survived && evsOf(fresh).length === 1 && evsOf(old).length === 0 && r2 === 'unavailable' && !t.hub.holds(ID_B), `${r1} ${r2}`);
  }
  // GL-emit-throws: one page's failing emit does not stop the others
  {
    const t = await hubRig();
    const bad = mkPage('main', ID, { throws: true }), good = mkPage('main', ID_B);
    await sub(t, bad); await sub(t, good);
    t.send(wire()); t.timers.advance(BATCH_MS);
    t.send(wire()); t.timers.advance(BATCH_MS);
    check('GL-emit-throws', evsOf(good).length === 2);
  }
  // GL-characters: keyed list, no listener field, listener-less ids resolved through the vault, ids narrowed by the grant
  {
    const t = await hubRig();
    const KEY_ONE = characterKey(HOST_KEY, ID, 'Pilot One');
    t.cy.chars = [
      { characterId: 0, listener: 'Pilot One', lastLineAt: 5, parsedShare: 0.9, eventLines: 40 },
      { characterId: 9, listener: '', lastLineAt: 6, parsedShare: 1, eventLines: 0 },
    ];
    const list = await t.hub.characters(ID, () => true);
    check('GL-characters', j(list) === j([{ key: KEY_ONE, lastLineAt: 5, parsedShare: 0.9, eventLines: 40 }]), j(list));
    // lastLineAt 0 = header read, no timestamped line yet (documented contract): kept as 0, not dropped, not null
    t.cy.chars = [{ characterId: 0, listener: 'Pilot One', lastLineAt: 0, parsedShare: 1, eventLines: 0 }];
    const l0 = await t.hub.characters(ID, () => true);
    check('GL-characters-lastline-0', l0.length === 1 && l0[0].lastLineAt === 0, j(l0));
    t.cy.chars = [
      { characterId: 2, listener: 'Pilot Two', lastLineAt: 7, parsedShare: 0.5, eventLines: 20 },
      { characterId: 3, listener: 'Pilot Three', lastLineAt: 8, parsedShare: 1, eventLines: 3 },
      { characterId: 1, listener: '', lastLineAt: 9, parsedShare: 1, eventLines: 1 },
      { characterId: 4, listener: 'Pilot Four', lastLineAt: 'x', parsedShare: 1, eventLines: 1 },
      { characterId: 5, listener: 'Pilot Five', lastLineAt: 1, parsedShare: 2, eventLines: 1 },
    ];
    const l2 = await t.hub.characters(ID, id => id === 2);
    nameLog.push(j(list), j(l2));
    check('GL-characters-ids', l2.length === 3 && l2[0].characterId === 2 && l2[0].key === characterKey(HOST_KEY, ID, 'Pilot Two') && !('characterId' in l2[1]) && l2[2].key === characterKey(HOST_KEY, ID, 'One') && !('characterId' in l2[2]) && !JSON.stringify(l2).includes('listener'), j(l2));
    t.cy.chars = 'nope';
    const l3 = await t.hub.characters(ID, () => true);
    const idle = new GamelogHub({ events: new EventEmitter(), hostKey: () => HOST_KEY, vault: t.vault, lease: t.lease, cynod: () => undefined, timers: t.timers });
    let code = '';
    try { await idle.characters(ID, () => true); } catch (e) { code = String((e as { code?: unknown }).code); }
    check('GL-characters-bad-answer', l3.length === 0 && code === 'unavailable', code);
  }
  // GL-sendsout-live: `sendsOut` may be a getter read per event; a throw or anything but exactly false redacts (fail closed)
  {
    const t = await hubRig();
    let out: unknown = false;
    const live = mkPage('main', ID), thrower = mkPage('main', ID_B), plainF = mkPage('main', 'dev.test.c'), plainT = mkPage('main', 'dev.test.d', { sendsOut: true });
    live.s.sendsOut = () => out as boolean;
    thrower.s.sendsOut = () => { throw new Error('grant lookup failed'); };
    await sub(t, live); await sub(t, thrower); await sub(t, plainF); await sub(t, plainT);
    const dmg = (entity: string) => wire({ kind: 'DamageIn', amount: 1, entity, entityIsPlayer: true });
    t.send(dmg('Test Pirate[BAD.]')); // the getter says false: the name goes
    out = true;
    t.send(dmg('Test Pirate[BAD.]')); // flipped mid-stream, in the same window: the very next event is redacted
    out = 'no'; // not exactly false
    t.send(dmg('Rat Hauler'));
    out = undefined;
    t.send(dmg('Rat Hauler'));
    out = false;
    t.send(dmg('Rat Hauler'));
    t.timers.advance(BATCH_MS);
    const l = evsOf(live);
    check('GL-sendsout-live', l.length === 5 && l[0].entity === 'Test Pirate[BAD.]' && !('entityRef' in l[0]) && l.slice(1, 4).every(e => !('entity' in e) && e.entityIsPlayer !== undefined && typeof e.entityRef === 'number') && l[4].entity === 'Rat Hauler', j(l));
    check('GL-sendsout-throws', evsOf(thrower).length === 5 && evsOf(thrower).every(e => !('entity' in e) && typeof e.entityRef === 'number' && e.entityIsPlayer === true));
    check('GL-sendsout-plain', evsOf(plainF).every(e => typeof e.entity === 'string' && !('entityRef' in e)) && evsOf(plainT).every(e => !('entity' in e) && typeof e.entityRef === 'number'));
    const tp = (sendsOut: boolean | (() => boolean)) => toPluginEvent(wire({ kind: 'DamageIn', entity: 'Rat Hauler' }), { key: 'k', sendsOut: sendsOut as never, ref: () => 4, replay: false });
    check('GL-sendsout-to-plugin-event', 'entity' in tp(false) && !('entity' in tp(true)) && 'entity' in tp(() => false) && !('entity' in tp(() => true)) && !('entity' in tp(() => { throw new Error('x'); })) && tp(() => true).entityRef === 4);
  }
  // GL-notice-no-entity: a Notice never carries an entity, whatever the wire says (second line of defence behind cynod)
  {
    const t = await hubRig();
    const outP = mkPage('main', ID, { sendsOut: true }), noOutP = mkPage('main', ID_B);
    await sub(t, outP); await sub(t, noOutP);
    t.send(wire({ kind: 'Notice', notice: 'Jump', entity: 'Test System Alpha', entityIsPlayer: true }));
    t.timers.advance(BATCH_MS);
    const n = [...evsOf(outP), ...evsOf(noOutP)];
    check('GL-notice-no-entity', n.length === 2 && n.every(e => e.kind === 'Notice' && e.notice === 'Jump' && !('entity' in e) && !('entityIsPlayer' in e) && !('entityRef' in e)) && !JSON.stringify(n).includes('Test System'));
  }
  // GL-batch-clock-back: the spacing comes from the timer, not from the system clock; a clock stepped back an hour stalls nothing
  {
    const base = new FakeTimers();
    let skew = 0;
    const timers: Timers = { setTimeout: (f, ms) => base.setTimeout(f, ms), clearTimeout: h => base.clearTimeout(h), now: () => base.t - skew };
    const at: number[] = [];
    const b = new Batcher(() => at.push(base.t), timers, gameBatch);
    const ge = (amount: number): GameEvent => ({ key: 'k', t: 1, rx: 1, kind: 'DamageIn', amount });
    b.push(ge(1)); base.advance(250);
    skew = 3_600_000; // the clock jumps back one hour
    b.push(ge(2)); base.advance(249);
    const early = at.length;
    base.advance(1);
    skew = -3_600_000; // and forward
    b.push(ge(3)); base.advance(250);
    check('GL-batch-clock-back', early === 1 && j(at) === j([250, 500, 750]), j(at));
  }
  // ---- Replay: cut, pacing, losslessness, one page ----
  {
    type T = Awaited<ReturnType<typeof hubRig>>;
    const MINING: GameEventFamily[] = ['mining'];
    /** A page whose batches are timestamped by the fake clock. */
    const timed = (t: T, page: string, plugin: string, o: Parameters<typeof mkPage>[2] = {}) => {
      const p = mkPage(page, plugin, o), at: number[] = [];
      const orig = p.s.emit;
      p.s.emit = (e, d) => { at.push(t.timers.t); orig(e, d); };
      return { p, at };
    };
    const replaying = async (t: T, p: Pg, families: GameEventFamily[] = ALL_FAMILIES) => {
      await t.hub.subscribe(p.s, { families, replay: 'session' });
      return (t.cy.replays[t.cy.replays.length - 1] as { replayId: string }).replayId;
    };
    const cut = (t: T, id: string, f = 0) => t.events.emit('gamelog.replayCut', { replayId: id, f });
    const hist = (t: T, id: string, evs: WireEvent[], f = 0) => t.events.emit('gamelog.replayEvents', { replayId: id, f, events: evs });
    const end = (t: T, id: string) => t.events.emit('gamelog.replayEnd', { replayId: id });
    const hw = (i: number, o: Partial<WireEvent> = {}): WireEvent => wire({ amount: i, t: 1000 + i, ...o });
    const range = (from: number, n: number, o: Partial<WireEvent> = {}): WireEvent[] => Array.from({ length: n }, (_, i) => hw(from + i, o));
    const amounts = (evs: GameEvent[]): number[] => evs.map(e => e.amount ?? -1);

    // GR-history-then-live, GR-no-duplicate: live events before the cut are in the replay and are not delivered twice
    {
      const t = await hubRig();
      const { p, at } = timed(t, 'main', ID);
      const id = await replaying(t, p);
      check('GR-id-fresh', /^[0-9a-f]{16}$/.test(id) && t.cy.replays.length === 1 && t.hub.pendingReplays() === 1);
      for (let i = 1; i <= 4; i++) t.send(hw(i)); // live L1..L4 before the cut: the replay has them
      t.timers.advance(BATCH_MS * 3);
      const heldOk = p.batches.length === 0; // nothing leaves while the replay is open
      cut(t, id);
      t.send(hw(5)); // live after the cut
      hist(t, id, [...range(1, 4), ...range(100, 1696)]);
      end(t, id);
      t.timers.advance(BATCH_MS * 8);
      const label = (b: GameEventBatch) => (b.events[0]?.replay === true ? 'R' : 'L' + b.events[0]?.amount) + (b.replayEnd ? '|end' : '');
      const seq = p.batches.map(label).join(',');
      const all = evsOf(p), l4 = all.filter(e => e.amount === 4);
      check('GR-history-then-live', heldOk && seq === 'R,R,R,R|end,L5' && p.batches.slice(0, 4).every(b => b.events.every(e => e.replay === true)) && p.batches[4].events[0].replay === undefined, seq);
      check('GR-no-duplicate', l4.length === 1 && l4[0].replay === true && all.filter(e => e.amount === 1 || e.amount === 2 || e.amount === 3).every(e => e.replay === true));
      check('GR-lossless', j(p.batches.slice(0, 4).map(b => b.events.length)) === '[500,500,500,200]' && p.batches.every(b => b.dropped === 0) && at.slice(1, 4).every((x, i) => x - at[i] >= 250) && at[4] - at[3] >= 250, j(at));
      check('GR-done', t.hub.pendingReplays() === 0 && amounts(all.slice(0, 2000)).slice(0, 4).join() === '1,2,3,4');
    }
    // GR-lossless at 1203 events: sizes and gaps
    {
      const t = await hubRig();
      const { p, at } = timed(t, 'main', ID);
      const id = await replaying(t, p);
      cut(t, id);
      hist(t, id, range(1, 600)); hist(t, id, range(601, 603)); // two chunks, one stream
      end(t, id);
      t.timers.advance(BATCH_MS * 4);
      const sizes = p.batches.map(b => b.events.length).join(','), drops = p.batches.map(b => b.dropped).join(',');
      check('GR-lossless-1203', sizes === '500,500,203' && drops === '0,0,0' && at.slice(1).every((x, i) => x - at[i] >= 250) && p.batches[2].replayEnd === true && !p.batches[0].replayEnd, sizes + ' ' + j(at));
    }
    // GR-families: only the subscribed families; GR-empty: nothing to replay still ends
    {
      const t = await hubRig();
      const mining = timed(t, 'main', ID), none = timed(t, 'main', ID_B);
      const idM = await replaying(t, mining.p, MINING);
      const idN = await replaying(t, none.p);
      cut(t, idM); cut(t, idN);
      hist(t, idM, [hw(1, { kind: 'DamageIn' }), hw(2, { kind: 'MiningYield' }), hw(3, { kind: 'Notice', notice: 'Jump' }), hw(4, { kind: 'MiningStop', stop: 'HoldFull' }), hw(5, { kind: 'NeutIn' })]);
      end(t, idM); end(t, idN);
      t.timers.advance(BATCH_MS * 2);
      const kinds = evsOf(mining.p).map(e => e.kind);
      check('GR-families', kinds.length === 2 && kinds.every(k => FAMILY_OF[k] === 'mining') && evsOf(mining.p).every(e => e.replay === true), kinds.join());
      check('GR-empty', none.p.batches.length === 1 && j(none.p.batches[0]) === j({ events: [], dropped: 0, replayEnd: true }) && mining.p.batches.length === 1 && mining.p.batches[0].replayEnd === true);
    }
    // GR-timeout: cynod never ends; the hub does at 60 s. GR-folder-without-cut: that folder's held events are delivered afterwards
    {
      const t = await hubRig();
      const { p, at } = timed(t, 'main', ID);
      const id = await replaying(t, p);
      cut(t, id, 0);
      t.send(hw(1, { f: 1 })); // folder 1 never gets a cut
      t.timers.advance(REPLAY_TIMEOUT_MS - 1);
      const before = p.batches.length;
      t.timers.advance(1);
      const endAt = at[0];
      t.timers.advance(BATCH_MS * 2);
      const live = evsOf(p).filter(e => e.replay === undefined);
      check('GR-timeout', before === 0 && endAt >= REPLAY_TIMEOUT_MS && p.batches[0].replayEnd === true && p.batches[0].events.length === 0 && live.length === 1, `${before} ${endAt} ${live.length}`);
      check('GR-folder-without-cut', live[0]?.amount === 1 && live[0].replay === undefined && p.batches.length === 2 && at[1] - at[0] >= 250 && t.hub.pendingReplays() === 0);
      end(t, id); hist(t, id, [hw(9)]); t.timers.advance(BATCH_MS * 2); // a late end or history after the timeout changes nothing
      check('GR-late-ignored', p.batches.length === 2);
    }
    // GR-other-pages-unaffected: a live page next to a replaying one; replay events go to the asking page only
    {
      const t = await hubRig();
      const live = mkPage('live', ID_B), a = mkPage('main', ID);
      await t.hub.subscribe(live.s, { families: ALL_FAMILIES, replay: 'none' });
      const id = await replaying(t, a);
      cut(t, id);
      for (let i = 1; i <= 3; i++) { t.send(hw(i)); t.timers.advance(BATCH_MS); }
      hist(t, id, range(50, 10));
      end(t, id);
      t.timers.advance(BATCH_MS * 3);
      const liveEv = evsOf(live);
      check('GR-other-pages-unaffected', liveEv.filter(e => e.replay === true).length === 0 && liveEv.length === 3 && evsOf(a).filter(e => e.replay === true).length === 10 && evsOf(a).filter(e => e.replay === undefined).length === 3 && live.batches.length === 3);
    }
    // GR-ids: an unknown id, another page's id, a malformed message change nothing
    {
      const t = await hubRig();
      const a = mkPage('main', ID), b = mkPage('main', ID_B);
      const idA = await replaying(t, a), idB = await replaying(t, b);
      check('GR-ids-differ', idA !== idB && t.hub.pendingReplays() === 2);
      cut(t, idA); cut(t, idB);
      hist(t, 'ffffffffffffffff', [hw(1)]);
      hist(t, idA, [hw(2)]);
      t.events.emit('gamelog.replayEvents', 'nope'); t.events.emit('gamelog.replayEvents', { replayId: idA, events: 7 }); t.events.emit('gamelog.replayCut', null); t.events.emit('gamelog.replayEnd', { replayId: 5 });
      hist(t, idA, [{ v: 2 } as never, hw(3)]);
      end(t, idA); end(t, 'ffffffffffffffff');
      t.timers.advance(BATCH_MS * 2);
      check('GR-ids', j(amounts(evsOf(a))) === '[2,3]' && b.batches.length === 0 && t.hub.pendingReplays() === 1);
    }
    // GR-page-gone: forgetting the page (before the end, or while draining) stops everything, nothing is sent later
    {
      const t = await hubRig();
      const a = mkPage('main', ID), b = mkPage('main', ID_B);
      const idA = await replaying(t, a), idB = await replaying(t, b);
      cut(t, idA); cut(t, idB);
      hist(t, idA, range(1, 700)); hist(t, idB, range(1, 700));
      end(t, idA); end(t, idB);
      t.timers.advance(0);
      check('GR-draining', a.batches.length === 1 && b.batches.length === 1 && t.hub.pendingReplays() === 2);
      t.hub.forgetPage(a.s.page); t.hub.forget(ID_B);
      hist(t, idA, [hw(1)]); end(t, idA);
      t.timers.advance(BATCH_MS * 5);
      check('GR-page-gone', a.batches.length === 1 && b.batches.length === 1 && t.hub.pendingReplays() === 0 && t.timers.pending() === 0, String(t.timers.pending())); // no drain timer and no 60 s guard is left
      const c = mkPage('main', ID);
      await t.hub.subscribe(c.s, { families: ALL_FAMILIES, replay: 'none' }); // a reload with no replay while one was open
      check('GR-reload-without-replay', t.hub.pendingReplays() === 0);
    }
    // GR-unsupported: cynod refuses (stream off) or is absent: history is empty, live goes on at once
    {
      const t = await hubRig();
      t.cy.replayFails = 'unsupported';
      const { p } = timed(t, 'main', ID);
      await replaying(t, p);
      t.send(hw(7));
      t.timers.advance(BATCH_MS * 3);
      check('GR-unsupported', p.batches.length === 2 && j(p.batches[0]) === j({ events: [], dropped: 0, replayEnd: true }) && p.batches[1].events[0].amount === 7 && t.hub.pendingReplays() === 0);
      const idle = new GamelogHub({ events: t.events, hostKey: () => HOST_KEY, vault: t.vault, lease: t.lease, cynod: () => undefined, timers: t.timers });
      const q = mkPage('main', 'dev.test.z');
      await idle.subscribe(q.s, { families: ALL_FAMILIES, replay: 'session' });
      check('GR-no-cynod', q.batches.length === 1 && q.batches[0].replayEnd === true && idle.pendingReplays() === 0);
    }
    // GR-redact: the page's rules hold for replay events; one counter for replay and live; the getter is read when the event leaves
    {
      const t = await hubRig();
      let out = false;
      const a = mkPage('main', ID);
      a.s.sendsOut = () => out;
      const id = await replaying(t, a);
      cut(t, id);
      t.send(hw(9, { kind: 'DamageIn', entity: 'Test Pirate[BAD.]', entityIsPlayer: true }));
      hist(t, id, [hw(1, { kind: 'DamageIn', entity: 'Rat Hauler' }), hw(2, { kind: 'DamageIn', entity: 'Test Pirate[BAD.]', entityIsPlayer: true })]);
      out = true; // data-out gained while the replay waits
      end(t, id);
      t.timers.advance(BATCH_MS * 3);
      const ev = evsOf(a);
      check('GR-redact', ev.length === 3 && ev.every(e => !('entity' in e)) && ev[0].entityRef === 1 && ev[1].entityRef === 2 && ev[2].entityRef === 2 && ev[2].replay === undefined && ev[0].replay === true, j(ev));
    }
    // GR-one-per-page: a second replay of the same page waits for cynod to finish the first
    {
      const t = await hubRig();
      const a = mkPage('main', ID);
      const id1 = await replaying(t, a);
      const id2p = t.hub.subscribe(a.s, { families: ALL_FAMILIES, replay: 'session' });
      await id2p;
      await Promise.resolve();
      check('GR-one-per-page-waits', t.cy.replays.length === 1 && t.hub.pendingReplays() === 1);
      end(t, id1); // the first state is gone (replaced); cynod's end frees the page
      for (let i = 0; i < 5; i++) await Promise.resolve();
      const id2 = (t.cy.replays[1] as { replayId: string } | undefined)?.replayId;
      check('GR-one-per-page', t.cy.replays.length === 2 && id2 !== undefined && id2 !== id1);
      cut(t, id1); hist(t, id1, [hw(1)]); // the old id is dead
      cut(t, id2!); hist(t, id2!, [hw(2)]); end(t, id2!);
      t.timers.advance(BATCH_MS * 2);
      check('GR-reload-replaces', j(amounts(evsOf(a))) === '[2]' && evsOf(a)[0].replay === true && t.hub.pendingReplays() === 0);
    }
    // GR-after-cut-max: live events beyond AFTER_CUT_MAX are counted in `dropped`; held ones that a cut forgives are not
    {
      const t = await hubRig();
      const a = mkPage('main', ID);
      const id = await replaying(t, a);
      for (let i = 0; i < 2 * AFTER_CUT_MAX; i++) t.send(hw(i + 1, { f: 3 })); // held, past the eviction point; folder 3 is cut later: the replay has them
      cut(t, id, 3);
      for (let i = 0; i < AFTER_CUT_MAX + 5; i++) t.send(hw(i + 1, { f: 3 })); // after the cut: the oldest 5 are lost
      end(t, id);
      t.timers.advance(BATCH_MS * 3);
      const b0 = a.batches[0], l = a.batches[1];
      check('GR-after-cut-max', b0.replayEnd === true && b0.events.length === 0 && a.batches.length === 2 && l.events.length === BATCH_MAX && l.dropped === AFTER_CUT_MAX + 5 - BATCH_MAX && l.events[BATCH_MAX - 1].amount === AFTER_CUT_MAX + 5, `${a.batches.length} ${l?.events.length} ${l?.dropped}`);
    }
    // GR-held-evicted-no-cut: the same overflow, but the folder never gets a cut: the evicted held events are lost and counted
    {
      const t = await hubRig();
      const a = mkPage('main', ID);
      const id = await replaying(t, a);
      for (let i = 0; i < 2 * AFTER_CUT_MAX; i++) t.send(hw(i + 1, { f: 3 }));
      end(t, id);
      t.timers.advance(BATCH_MS * 3);
      const l = a.batches[1];
      check('GR-held-evicted-no-cut', a.batches.length === 2 && l.events.length === BATCH_MAX && l.dropped === 2 * AFTER_CUT_MAX - BATCH_MAX && l.events[BATCH_MAX - 1].amount === 2 * AFTER_CUT_MAX, `${a.batches.length} ${l?.events.length} ${l?.dropped}`);
    }
    // GR-events-before-cut: history for a folder with no cut yet is ignored (its held live events are not dropped, so it would duplicate them)
    {
      const t = await hubRig();
      const a = mkPage('main', ID);
      const id = await replaying(t, a);
      t.send(hw(1));
      hist(t, id, [hw(1)]); // no cut for folder 0 yet
      end(t, id);
      t.timers.advance(BATCH_MS * 3);
      const ev = evsOf(a);
      check('GR-events-before-cut', j(amounts(ev)) === '[1]' && ev[0].replay === undefined, j(ev));
    }
    // GR-stale-subscribe: a stale load starts no replay; an older stale load leaves a newer load's replay alone
    {
      const t = await hubRig();
      const s0 = mkPage('main', ID);
      s0.s.stale = () => true;
      let code = '';
      try { await t.hub.subscribe(s0.s, { families: ALL_FAMILIES, replay: 'session' }); } catch (e) { code = String((e as { code?: unknown }).code); }
      check('GR-stale-no-replay', code === 'unavailable' && t.cy.replays.length === 0 && t.hub.pendingReplays() === 0, code);
      const old = mkPage('main', ID), fresh = mkPage('main', ID);
      old.s.stale = () => true;
      const first = t.hub.subscribe(old.s, { families: ALL_FAMILIES, replay: 'session' }).then(() => '', e => String((e as { code?: unknown }).code));
      const second = t.hub.subscribe(fresh.s, { families: ALL_FAMILIES, replay: 'session' }); // the page reloaded while the old load waited for the tail
      const [oldCode] = await Promise.all([first, second]);
      const id = (t.cy.replays[0] as { replayId: string } | undefined)?.replayId ?? '';
      cut(t, id); hist(t, id, [hw(4)]); end(t, id);
      t.timers.advance(BATCH_MS * 2);
      check('GR-stale-older-load', oldCode === 'unavailable' && t.cy.replays.length === 1 && t.hub.pendingReplays() === 0 && j(amounts(evsOf(fresh))) === '[4]' && evsOf(fresh)[0].replay === true && evsOf(old).length === 0, `${oldCode} ${t.cy.replays.length}`);
    }
  }
  // NO-NAMES-IN-OUTPUT: no listener, vault name or (for a data-out page) entity in anything a page was given
  {
    const names = ['Pilot One', 'Pilot Two', 'Pilot Three', 'Pilot Four', 'Test Pirate', 'BAD.', 'Rat Hauler', 'Test System', 'listener'];
    check('NO-NAMES-IN-OUTPUT', nameLog.length > 5 && nameLeaks(nameLog, names).length === 0, nameLeaks(nameLog, names).length + ' leaks');
    check('NO-NAMES-probe', nameLeaks(['{"entity":"Test Pirate[BAD.]"}'], names).length === 2);
  }
}
