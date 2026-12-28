// Node-only self-test of the presence service, its name cache, its snapshot and the display formatters: node dist/selftest-presence.js
// Fake esiGet, fake clock and timers, temp files. No Electron, no network.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { installNameGuard } from './nameguard';
import { CALL_HOLD_MS, CallGate, HOST_ESI_ID, PRESENCE_SCOPES, PresenceService, hostEsiGet, nameEsiGet } from './presence';
import { presenceView } from './characters/model';
import { ESI_GET_HOST_LIMIT_MS } from './cynod';
import { NameCache, NAMES_MAX } from './presencenames';
import type { EsiGet, NameView } from './presencenames';
import { PresenceSnapshot, SNAPSHOT_EVERY_MS } from './presencesnap';
import type { PresenceRaw, QueueEntry } from './presencesnap';
import * as fmt from './presencefmt';
import { esiPausedNotice } from './hostnotices';
import type { VaultCharacter } from './vaultservice';
import { selftest } from './selfcheck';

const nameLeaks = installNameGuard();
const suite = selftest('presence');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'presence-'));
let fileN = 0;
const newFile = (name: string) => path.join(dir, `${++fileN}-${name}`);
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise<void>(r => setImmediate(r)); };

class World {
  t = 1_000_000;
  timers: { id: number; at: number; fn: () => void }[] = [];
  nextId = 1;
  calls: { t: number; cid: number | null; path: string }[] = [];
  chars: VaultCharacter[] = [];
  lists: (() => void)[] = [];
  /** Per path suffix: what the fake ESI answers. */
  answer: (cid: number | null, path: string) => { status: number; body: unknown } | { throw: { code: string } } = () => ({ status: 404, body: null });
  changes = 0;
  /** A path suffix whose answer waits for release(): a call that is in flight inside cynod. */
  hold: string | undefined;
  release: (() => void) | undefined;
  /** Every character route never answers (a cynod that hangs). */
  hangAll = false;
  readonly now = () => this.t;
  readonly timerApi = {
    set: (fn: () => void, ms: number) => { const id = this.nextId++; this.timers.push({ id, at: this.t + ms, fn }); return id; },
    clear: (id: unknown) => { this.timers = this.timers.filter(x => x.id !== id); },
  };
  readonly esiGet: EsiGet = async (cid, p) => {
    this.calls.push({ t: this.t, cid, path: p });
    if (this.hold && p.endsWith(this.hold)) await new Promise<void>(r => { this.release = r; });
    if (this.hangAll && p.startsWith('/characters/')) await new Promise<void>(() => {});
    const a = this.answer(cid, p);
    if ('throw' in a) throw a.throw;
    return a;
  };
  async advance(ms: number): Promise<void> {
    const target = this.t + ms;
    await flush();
    for (;;) {
      const due = this.timers.filter(x => x.at <= target).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      this.timers = this.timers.filter(x => x !== due);
      this.t = Math.max(this.t, due.at);
      due.fn();
      await flush();
    }
    this.t = target;
    await flush();
  }
  count(suffix: string, cid?: number): number {
    return this.calls.filter(c => c.path.endsWith(suffix) && (cid === undefined || c.cid === cid)).length;
  }
  char(id: number, over: Partial<VaultCharacter> = {}): VaultCharacter {
    const c: VaultCharacter = { id, name: id === 1 ? 'Pilot One' : 'Ąśka Test', scopes: [...PRESENCE_SCOPES], missing: [], refreshedAt: 0, needsReauth: false, ...over };
    this.chars.push(c);
    return c;
  }
  names(file = newFile('names.json'), esiGet: EsiGet = this.esiGet): { names: NameCache; gate: CallGate } {
    const gate = new CallGate(this.now, this.timerApi);
    return { names: new NameCache(file, nameEsiGet(gate, esiGet, () => this.svc?.allowsCalls() ?? false), this.now), gate };
  }
  /** `esiGet`: the service's call (default: the fake ESI itself); `log`: the service's log lines. */
  service(o: { snapFile?: string; names?: { names: NameCache; gate: CallGate }; esiGet?: EsiGet; log?: (s: string) => void } = {}): { svc: PresenceService; snap: PresenceSnapshot } {
    const n = o.names ?? this.names(undefined, o.esiGet);
    const snap = new PresenceSnapshot(o.snapFile ?? newFile('presence.json'), this.now);
    const svc = new PresenceService({
      esiGet: o.esiGet ?? this.esiGet, characters: () => this.chars, names: n.names, now: this.now, timers: this.timerApi, snapshot: snap,
      onChange: () => { this.changes++; }, onList: fn => { this.lists.push(fn); return () => { this.lists = this.lists.filter(f => f !== fn); }; }, gate: n.gate,
      ...(o.log ? { log: o.log } : {}),
    });
    this.svc = svc;
    return { svc, snap };
  }
  svc: PresenceService | undefined;
  fireList(): void { for (const f of [...this.lists]) f(); }
}

/** A friendly fake ESI: everything answers 200 with plausible bodies. */
const okAnswers = (online = true): World['answer'] => (_cid, p) => {
  if (p.endsWith('/online')) return { status: 200, body: { online, last_login: '2026-10-19T10:00:00Z', last_logout: '2026-10-17T10:00:00Z' } };
  if (p.endsWith('/location')) return { status: 200, body: { solar_system_id: 30000142 } };
  if (p.endsWith('/ship')) return { status: 200, body: { ship_type_id: 587, ship_item_id: 1, ship_name: 'x' } };
  if (p.endsWith('/wallet')) return { status: 200, body: 1_840_000_000.5 };
  if (p.endsWith('/skillqueue')) return { status: 200, body: [{ skill_id: 3300, finished_level: 5, queue_position: 0, start_date: '2026-10-19T00:00:00Z', finish_date: '2026-10-25T00:00:00Z' }] };
  if (p.startsWith('/universe/systems/')) return { status: 200, body: { name: 'Jita', security_status: 0.95, constellation_id: 20000020 } };
  if (p.startsWith('/universe/constellations/')) return { status: 200, body: { name: 'Kimotoro', region_id: 10000002 } };
  if (p.startsWith('/universe/regions/')) return { status: 200, body: { name: 'The Forge' } };
  if (p.startsWith('/universe/types/')) return { status: 200, body: { name: 'Rifter' } };
  return { status: 404, body: null };
};

async function presenceTests(): Promise<void> {
  // PR-no-call-without-scope
  {
    const w = new World(); w.answer = okAnswers();
    w.char(1, { scopes: PRESENCE_SCOPES.filter(s => s !== 'esi-wallet.read_character_wallet.v1') });
    const { svc } = w.service(); svc.start();
    await w.advance(6 * 60_000);
    const raw = svc.raw(1);
    check('PR-no-call-without-scope', w.count('/wallet') === 0 && w.count('/online') > 0 && raw.notShared.includes('wallet') && raw.wallet === undefined && !raw.notShared.includes('online'), `${w.count('/wallet')} ${raw.notShared}`);
  }
  // PR-reauth-stops-calls
  {
    const w = new World(); w.answer = okAnswers();
    w.char(1, { needsReauth: true });
    const { svc } = w.service(); svc.start();
    await w.advance(3 * 60_000);
    check('PR-reauth-stops-calls', w.calls.length === 0 && svc.raw(1).reauth, `${w.calls.length}`);
  }
  // PR-cadence and PR-gap-1s: 3 online characters, 10 minutes
  {
    const w = new World(); w.answer = okAnswers(true);
    w.char(1); w.char(2); w.char(3);
    const { svc } = w.service(); svc.start();
    await w.advance(10 * 60_000);
    const per = (s: string) => [1, 2, 3].map(id => w.count(s, id));
    const within = (xs: number[], lo: number, hi: number) => xs.every(x => x >= lo && x <= hi);
    const gaps = w.calls.slice(1).map((c, i) => c.t - w.calls[i].t);
    const loc1 = w.calls.filter(c => c.cid === 1 && c.path.endsWith('/location')).map(c => c.t);
    const locGaps = loc1.slice(1).map((t, i) => t - loc1[i]);
    check('PR-cadence', within(per('/online'), 10, 11) && within(per('/location'), 10, 11) && within(per('/ship'), 10, 11) && within(per('/wallet'), 2, 3) && within(per('/skillqueue'), 2, 3)
      && locGaps.every(g => g >= 59_000 && g <= 62_000), JSON.stringify([per('/online'), per('/location'), per('/ship'), per('/wallet'), per('/skillqueue'), locGaps.slice(0, 3)]));
    check('PR-gap-1s', w.calls.length > 50 && Math.min(...gaps) >= 1000, `n=${w.calls.length} min=${Math.min(...gaps)}`);
    check('PR-calls-use-host-paths', w.calls.every(c => !c.path.endsWith('/') && (c.cid === null ? c.path.startsWith('/universe/') : c.path.startsWith(`/characters/${c.cid}/`))), w.calls[0]?.path);
  }
  // PR-offline-place-once
  {
    const w = new World(); w.answer = okAnswers(false);
    w.char(1);
    const { svc } = w.service(); svc.start();
    await w.advance(10 * 60_000);
    check('PR-offline-place-once', w.count('/location') === 1 && w.count('/ship') === 1 && w.count('/online') >= 10, `${w.count('/location')} ${w.count('/ship')}`);
    check('PR-offline-not-stale-by-timer', !svc.stale(1, 'location') && !svc.stale(1, 'ship') && svc.stale(1, 'online') === false, '');
    svc.stop(); svc.start();
    await w.advance(2 * 60_000);
    check('PR-offline-place-not-reread-on-restore', w.count('/location') === 1 && w.count('/ship') === 1, `${w.count('/location')}`);
    const again = w.service(); again.svc.start(); // a new app start reads them once more
    await w.advance(2 * 60_000);
    check('PR-offline-place-once-per-app-start', w.count('/location') === 2, `${w.count('/location')}`);
  }
  // PR-stop-when-hidden
  {
    const w = new World(); w.answer = okAnswers();
    w.char(1);
    const { svc } = w.service(); svc.start();
    await w.advance(2 * 60_000);
    svc.stop();
    const n = w.calls.length;
    await w.advance(20 * 60_000);
    check('PR-stop-when-hidden', n > 0 && w.calls.length === n && w.timers.length === 0, `${n} ${w.calls.length}`);
  }
  // PR-paused-keeps-values
  {
    const w = new World(); w.answer = okAnswers();
    w.char(1);
    const { svc } = w.service(); svc.start();
    await w.advance(30_000);
    const before = w.calls.length;
    const until = w.t + 120_000;
    svc.paused(until);
    const walletBefore = svc.raw(1).wallet?.v;
    await w.advance(119_000);
    const quiet = w.calls.length === before && svc.state() === 'paused' && svc.raw(1).wallet?.v === walletBefore && walletBefore !== undefined;
    await w.advance(5_000);
    check('PR-paused-keeps-values', quiet && w.calls.length > before && svc.state() === 'ok', `${quiet} ${w.calls.length - before} ${svc.state()}`);
  }
  // PR-rate-limited-pauses
  {
    const w = new World(); w.answer = okAnswers();
    w.char(1);
    const { svc } = w.service(); svc.start();
    await w.advance(20_000);
    const ok = w.answer;
    w.answer = () => ({ throw: { code: 'rate_limited' } });
    svc.refresh();
    await w.advance(3_000);
    const n = w.calls.length;
    w.answer = ok;
    await w.advance(50_000);
    check('PR-rate-limited-pauses', svc.state() === 'paused' && w.calls.length === n && svc.raw(1).wallet !== undefined, `${svc.state()} ${w.calls.length - n}`);
  }
  // PR-sidecar-down
  {
    const w = new World(); w.answer = () => ({ throw: { code: 'sidecar_down' } });
    w.char(1);
    const { svc } = w.service(); svc.start();
    await w.advance(5_000);
    const down = svc.state() === 'unavailable';
    w.answer = okAnswers();
    await w.advance(70_000);
    check('PR-sidecar-down', down && svc.state() === 'ok', `${down} ${svc.state()}`);
  }
  // PR-stale-after-3x
  {
    const w = new World(); w.answer = okAnswers();
    w.char(1);
    const { svc } = w.service(); svc.start();
    await w.advance(10_000);
    const first = svc.raw(1).wallet?.v;
    w.answer = (c, p) => (p.endsWith('/wallet') ? { status: 500, body: null } : okAnswers()(c, p));
    await w.advance(10 * 60_000);
    const early = svc.stale(1, 'wallet');
    await w.advance(7 * 60_000);
    check('PR-stale-after-3x', first !== undefined && svc.raw(1).wallet?.v === first && !early && svc.stale(1, 'wallet') && !svc.stale(1, 'online'), `${early} ${svc.stale(1, 'wallet')}`);
  }
  // PR-scope-missing-marks
  {
    const w = new World();
    const ok = okAnswers(); let wallet: 'missing' | 'ok' = 'missing';
    w.answer = (c, p) => (p.endsWith('/wallet') && wallet === 'missing' ? { throw: { code: 'scope_missing' } } : ok(c, p));
    w.char(1);
    const { svc } = w.service(); svc.start();
    await w.advance(12 * 60_000);
    const marked = w.count('/wallet') === 1 && svc.raw(1).notShared.includes('wallet');
    wallet = 'ok';
    w.fireList(); // nothing about the character changed: the mark stays
    await w.advance(5 * 60_000);
    const stays = w.count('/wallet') === 1;
    w.chars[0].refreshedAt = 7; // the character signed in again
    w.fireList();
    await w.advance(5_000);
    check('PR-scope-missing-marks', marked && stays && w.count('/wallet') === 2 && !svc.raw(1).notShared.includes('wallet') && svc.raw(1).wallet !== undefined, `${marked} ${w.count('/wallet')}`);
  }
  // PR-invalid-grant-marks-reauth: cynod's own codes for a dead token 
  for (const code of ['invalid_grant', 'invalid_token']) {
    const w = new World();
    const ok = okAnswers(); let fail = true;
    w.answer = (c, p) => (fail ? { throw: { code } } : ok(c, p));
    w.char(1);
    const { svc } = w.service(); svc.start();
    await w.advance(10 * 60_000);
    const n = w.calls.length;
    const marked = svc.raw(1).reauth && n === 1;
    fail = false;
    w.chars[0].refreshedAt = 5; // the character signed in again
    w.fireList();
    await w.advance(5_000);
    check(`PR-${code}-marks-reauth`, marked && !svc.raw(1).reauth && w.calls.length > n, `${marked} ${n} ${w.calls.length}`);
  }
  // PR-keychain-unavailable-state: a locked keychain makes the state unavailable, no per-character mark
  {
    const w = new World(); w.answer = () => ({ throw: { code: 'keychain_unavailable' } });
    w.char(1);
    const { svc } = w.service(); svc.start();
    await w.advance(5_000);
    check('PR-keychain-unavailable-state', svc.state() === 'unavailable' && !svc.raw(1).reauth, svc.state());
  }
  // PR-no-call-after-change-in-gate: a call waiting in the gate is re-checked right before it goes out
  {
    const w = new World(); w.answer = okAnswers();
    w.char(1);
    const { svc } = w.service(); svc.start();
    await w.advance(10); // the online call went out; the next one waits in the gate for the 1 s gap
    const n = w.calls.length;
    w.chars[0].needsReauth = true;
    await w.advance(5_000);
    check('PR-no-call-after-reauth-in-gate', n === 1 && w.calls.length === 1, `${n} ${w.calls.length}`);
    const w2 = new World(); w2.answer = okAnswers();
    w2.char(1);
    const b = w2.service(); b.svc.start();
    await w2.advance(10);
    const n2 = w2.calls.length;
    b.svc.paused(w2.t + 30_000);
    await w2.advance(29_000);
    check('PR-no-call-after-pause-in-gate', n2 === 1 && w2.calls.length === 1, `${n2} ${w2.calls.length}`);
    await w2.advance(5_000);
    check('PR-pause-then-resumes', w2.calls.length > 1);
    const w3 = new World(); w3.answer = okAnswers();
    w3.char(1);
    const c = w3.service(); c.svc.start();
    await w3.advance(10);
    w3.chars[0].scopes = w3.chars[0].scopes.filter(x => x !== 'esi-wallet.read_character_wallet.v1' && x !== 'esi-skills.read_skillqueue.v1' && x !== 'esi-location.read_location.v1' && x !== 'esi-location.read_ship_type.v1');
    await w3.advance(20_000);
    check('PR-no-call-after-scope-loss-in-gate', w3.count('/wallet') === 0 && w3.count('/skillqueue') === 0 && w3.count('/location') === 0, `${w3.count('/wallet')}`);
  }
  // PR-removed-in-flight: the answer of a call whose character was removed meanwhile is dropped, nothing reaches the file
  {
    const w = new World(); w.answer = okAnswers(); w.hold = '/wallet';
    w.char(1);
    const file = newFile('presence.json');
    const { svc } = w.service({ snapFile: file }); svc.start();
    for (let i = 0; i < 30 && !w.calls.some(c => c.path.endsWith('/wallet')); i++) await w.advance(500);
    const inFlight = w.calls.some(c => c.path.endsWith('/wallet')) && w.release !== undefined;
    w.chars = [];
    w.fireList();
    w.release?.();
    await w.advance(2_000);
    svc.stop();
    const onDisk = fs.existsSync(file) ? Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).characters) : [];
    check('PR-removed-in-flight-dropped', inFlight && svc.raw(1).wallet === undefined && onDisk.length === 0, `${inFlight} ${onDisk}`);
  }
  // PR-revoked-scope-dropped: a field whose scope is gone leaves the view and the file
  {
    const w = new World(); w.answer = okAnswers();
    w.char(1);
    const file = newFile('presence.json');
    const { svc } = w.service({ snapFile: file }); svc.start();
    await w.advance(20_000);
    const had = svc.raw(1).wallet !== undefined;
    w.chars[0].scopes = w.chars[0].scopes.filter(x => x !== 'esi-wallet.read_character_wallet.v1');
    w.chars[0].refreshedAt = 9;
    w.fireList();
    svc.stop();
    const disk = JSON.parse(fs.readFileSync(file, 'utf8')).characters['1'];
    check('PR-revoked-scope-dropped', had && svc.raw(1).wallet === undefined && disk.wallet === undefined && disk.online !== undefined, `${had} ${Object.keys(disk)}`);
  }
  // PR-snapshot-start: values from the previous run show at once, stale, with their age, before any call
  {
    const w = new World(); w.answer = okAnswers();
    w.char(1);
    const file = newFile('presence.json');
    const a = w.service({ snapFile: file }); a.svc.start();
    await w.advance(20_000);
    a.svc.stop(); // flushes
    const at = a.svc.raw(1).wallet!.at;
    const calls = w.calls.length;
    await w.advance(3_600_000);
    const b = w.service({ snapFile: file });
    const raw = b.svc.raw(1);
    check('PR-snapshot-start', w.calls.length === calls && raw.wallet?.v === 1_840_000_000.5 && raw.wallet.at === at && raw.wallet.snap === true && b.svc.stale(1, 'wallet') && w.t - raw.wallet.at >= 3_600_000 && raw.location?.v.systemId === 30000142,
      `${w.calls.length - calls} ${JSON.stringify(raw.wallet)}`);
    b.svc.start();
    await w.advance(20_000);
    check('PR-snapshot-replaced-by-poll', !b.svc.stale(1, 'wallet') && b.svc.raw(1).wallet?.snap === undefined);
  }
  // PR-snapshot-throttle
  {
    const w = new World();
    const file = newFile('presence.json');
    let writes = 0;
    const snap = new PresenceSnapshot(file, w.now, (f, d) => { writes++; fs.writeFileSync(f, d); });
    for (let i = 0; i < 50; i++) { snap.put(1, { wallet: { v: i, at: w.t } }); w.t += 200; }
    const once = writes === 1;
    snap.flush();
    const two = writes === 2 && JSON.parse(fs.readFileSync(file, 'utf8')).characters['1'].wallet.v === 49;
    snap.flush();
    w.t += SNAPSHOT_EVERY_MS;
    snap.put(1, { wallet: { v: 50, at: w.t } });
    check('PR-snapshot-throttle', once && two && writes === 3, `${writes}`);
  }
  // PR-snapshot-drop-removed
  {
    const w = new World(); w.answer = okAnswers();
    w.char(1); w.char(2);
    const file = newFile('presence.json');
    const { svc } = w.service({ snapFile: file }); svc.start();
    await w.advance(20_000);
    svc.stop();
    const both = Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).characters).sort().join() === '1,2';
    w.chars = w.chars.filter(c => c.id !== 2);
    w.fireList();
    svc.start();
    await w.advance(SNAPSHOT_EVERY_MS + 61_000);
    const after = Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).characters).join();
    check('PR-snapshot-drop-removed', both && after === '1' && svc.raw(2).wallet === undefined, `${both} ${after}`);
  }
  // PR-snapshot-locked: a file that stays locked (Windows) leaves the service on memory; the house reader retries first
  {
    const w = new World(); w.answer = okAnswers();
    w.char(1);
    const file = newFile('presence.json');
    fs.writeFileSync(file, '{"version":1,"characters":{}}');
    let reads = 0;
    const io = { readFileSync: () => { reads++; throw Object.assign(new Error('x'), { code: 'EBUSY' }); }, win32: true, sleep: () => {} };
    let threw = false, writes = 0;
    try {
      const snap = new PresenceSnapshot(file, w.now, () => { writes++; }, io);
      const svc = new PresenceService({ esiGet: w.esiGet, characters: () => w.chars, names: w.names().names, now: w.now, timers: w.timerApi, snapshot: snap, onChange: () => {}, onList: () => () => {} });
      svc.start();
      await w.advance(70_000);
      svc.stop();
      check('PR-snapshot-locked', !threw && reads === 10 && writes === 0 && svc.raw(1).wallet !== undefined && fs.readFileSync(file, 'utf8').includes('characters'), `${reads} ${writes}`);
    } catch { threw = true; check('PR-snapshot-locked', false, 'threw'); }
    const snap = new PresenceSnapshot(newFile('presence.json'), w.now, () => { throw Object.assign(new Error('x'), { code: 'EBUSY' }); });
    let wthrew = false;
    try { snap.put(1, { wallet: { v: 1, at: 1 } }); snap.flush(); } catch { wthrew = true; }
    check('PR-snapshot-write-fails-quietly', !wthrew);
  }
  // PR-queue-order: the queue is ordered by queue_position, not by the array order
  {
    const w = new World();
    const ok = okAnswers();
    w.answer = (c, p) => (p.endsWith('/skillqueue') ? { status: 200, body: [
      { skill_id: 3301, finished_level: 2, queue_position: 1, start_date: '2026-10-25T00:00:00Z', finish_date: '2026-10-26T00:00:00Z' },
      { skill_id: 3300, finished_level: 5, queue_position: 0, start_date: '2026-10-19T00:00:00Z', finish_date: '2026-10-25T00:00:00Z' }] } : ok(c, p));
    w.char(1);
    const { svc } = w.service(); svc.start();
    await w.advance(20_000);
    check('PR-queue-order', svc.raw(1).queue?.v.map(e => e.skillId).join() === '3300,3301', JSON.stringify(svc.raw(1).queue?.v));
  }
  // PR-names-respect-stop: no name lookup goes out after stop(), and none during a pause
  {
    const w = new World(); w.answer = okAnswers();
    w.char(1);
    const { svc } = w.service(); svc.start();
    await w.advance(1_500); // lookups are queued behind the first answers
    svc.stop();
    const n = w.calls.length;
    await w.advance(60_000);
    check('PR-names-respect-stop', n > 0 && w.calls.length === n, `${n} ${w.calls.length}`);
    const w2 = new World(); w2.answer = okAnswers();
    w2.char(1);
    const b = w2.service(); b.svc.start();
    await w2.advance(1_500);
    b.svc.paused(w2.t + 40_000);
    const n2 = w2.calls.length;
    await w2.advance(39_000);
    check('PR-names-respect-pause', w2.calls.length === n2, `${n2} ${w2.calls.length}`);
    await w2.advance(120_000);
    check('PR-names-resume-after-pause', w2.calls.some(c => c.path.startsWith('/universe/regions/')), '');
  }
  // PR-names-rewarm: an offline character is read once; a name lookup refused by stop() or a pause is asked again later
  for (const how of ['stop-start', 'pause-end']) {
    const w = new World(); w.answer = okAnswers(false);
    w.char(1);
    const n = w.names();
    const { svc } = w.service({ names: n }); svc.start();
    await w.advance(2_500); // location and ship are read; their name lookups wait in the gate
    if (how === 'stop-start') svc.stop(); else svc.paused(w.t + 30_000);
    await w.advance(5_000);
    const refused = n.names.view().system(30000142)?.regionName === undefined;
    if (how === 'stop-start') svc.start();
    await w.advance(90_000);
    const v = n.names.view();
    check(`PR-names-rewarm-${how}`, refused && v.system(30000142)?.regionName === 'The Forge' && v.type(587) === 'Rifter' && w.count('/location') === 1 && w.count('/ship') === 1,
      `${refused} ${JSON.stringify(v.system(30000142))} ${v.type(587)} ${w.count('/location')}`);
  }
  // PR-rewarm-after-list (r2-m2): the rewarm at start asks for the names of the characters in the vault's list only, not of snapshot characters
  // the vault no longer holds; before the first list there is nobody to ask for, and the list asks.
  {
    const w = new World();
    w.answer = (cid, p) => p.endsWith('/ship') ? { status: 200, body: { ship_type_id: cid === 1 ? 587 : 588, ship_item_id: 1, ship_name: 'x' } } : okAnswers(false)(cid, p);
    w.char(1); w.char(2);
    const file = newFile('presence.json');
    const a = w.service({ snapFile: file }); a.svc.start();
    await w.advance(30_000);
    a.svc.stop();
    w.chars = [];
    const before = w.calls.length;
    const b = w.service({ snapFile: file }); b.svc.start();
    await w.advance(20_000);
    const early = w.calls.slice(before).filter(c => c.path.startsWith('/universe/')).length;
    w.chars.push({ id: 1, name: 'Pilot One', scopes: [...PRESENCE_SCOPES], missing: [], refreshedAt: 0, needsReauth: false });
    w.fireList();
    await w.advance(30_000);
    const after = w.calls.slice(before);
    check('PR-rewarm-after-list', early === 0 && after.some(c => c.path === '/universe/types/587') && !after.some(c => c.path === '/universe/types/588'), `${early} ${after.filter(c => c.path.startsWith('/universe/types/')).map(c => c.path)}`);
  }
  // PR-names-after-ratelimit (r2-m3): a pause the service set itself (a field call answered rate_limited) ends with the missing names asked again
  {
    const w = new World();
    w.answer = (cid, p) => { if (p.endsWith('/wallet')) return { throw: { code: 'rate_limited' } }; return okAnswers(false)(cid, p); };
    w.char(1);
    const n = w.names();
    const { svc } = w.service({ names: n }); svc.start();
    await w.advance(240_000);
    const v = n.names.view();
    check('PR-names-after-ratelimit', v.system(30000142)?.regionName === 'The Forge' && v.type(587) === 'Rifter' && w.count('/location') === 1, `${JSON.stringify(v.system(30000142))} ${v.type(587)} ${w.count('/location')}`);
  }
  // PR-name-5xx-retry (r2-m3): a name lookup that failed for an offline character (read once) is asked again after 10 minutes
  {
    const w = new World();
    let fail = true;
    w.answer = (cid, p) => (fail && p.startsWith('/universe/types/') ? { status: 503, body: null } : okAnswers(false)(cid, p));
    w.char(1);
    const n = w.names();
    const { svc } = w.service({ names: n }); svc.start();
    await w.advance(120_000);
    const first = n.names.view().type(587);
    fail = false;
    await w.advance(5 * 60_000); // 7 minutes after the failure
    const early = n.names.view().type(587);
    await w.advance(5 * 60_000); // 12 minutes
    check('PR-name-5xx-retry', first === undefined && early === undefined && n.names.view().type(587) === 'Rifter' && w.count('/location') === 1, `${first} ${early} ${n.names.view().type(587)} ${w.count('/location')}`);
  }
  // PR-host-esi-get: the call to cynod
  {
    const seen: { method: string; params: Record<string, unknown> }[] = [];
    let reply: unknown = { status: 200, body: { x: 1 }, cache: 'dropped' };
    const get = hostEsiGet(async (method, params) => { seen.push({ method, params: params as Record<string, unknown> }); if (reply instanceof Error) throw reply; return reply; }, '1.2.3');
    const a = await get(42, '/characters/42/wallet');
    const pub = await get(null, '/universe/types/587');
    check('PR-host-esi-get', seen.length === 2 && seen[0].method === 'esi.get' && seen[0].params.characterId === 42 && seen[0].params.pluginId === 'eve-cyno.host.presence'
      && seen[0].params.pluginVersion === '1.2.3' && seen[0].params.compatDate === '' && JSON.stringify(seen[0].params.granted) === JSON.stringify([...PRESENCE_SCOPES])
      && !('characterId' in seen[1].params) && seen[1].params.path === '/universe/types/587' && a.status === 200 && Object.keys(a).sort().join() === 'body,status' && pub.status === 200, JSON.stringify(seen[1]));
    reply = Object.assign(new Error('x'), { code: 'scope_missing' });
    let code = '';
    try { await get(42, '/characters/42/wallet'); } catch (e) { code = (e as { code?: string }).code ?? ''; }
    reply = null;
    const odd = await get(null, '/x');
    check('PR-host-esi-get-errors', code === 'scope_missing' && odd.status === 0, `${code} ${odd.status}`);
  }
  // PR-corrupt-snapshot-discarded: a corrupt cache is deleted, not kept (it holds wallet and location data)
  {
    const file = newFile('presence.json');
    fs.writeFileSync(file, '{"version":1,"characters":{"1":{"wallet":{"v":5,"at":1}');
    const w = new World();
    const snap = new PresenceSnapshot(file, w.now);
    const loaded = snap.load();
    const left = fs.readdirSync(dir).filter(f => f.startsWith(path.basename(file)));
    check('PR-corrupt-snapshot-discarded', loaded.size === 0 && left.length === 0, left.join());
    fs.writeFileSync(file, '[1,2]');
    new PresenceSnapshot(file, w.now).load();
    check('PR-wrong-shape-snapshot-discarded', fs.readdirSync(dir).filter(f => f.startsWith(path.basename(file))).length === 0);
  }
  // PR-host-id
  check('PR-host-id', HOST_ESI_ID === 'eve-cyno.host.presence' && PRESENCE_SCOPES.length === 5);
  const n = esiPausedNotice([{ pluginId: HOST_ESI_ID, until: 10_000 }], () => 'A plugin', 0);
  check('PR-notice-names-host', !!n && n.body.startsWith('EVE-Cyno paused') && !n.body.includes('A plugin'), n?.body.slice(0, 40));
}

/** A fake cynod behind the host's own wrapper (hostEsiGet): the World's answers come back as cynod's `esi.get` sends them, a `throw` as its error reply. */
const viaCynod = (w: World): EsiGet => hostEsiGet(async (_m, params) => {
  const p = params as { characterId?: number; path: string };
  return w.esiGet(p.characterId ?? null, p.path);
}, '1.0.0');
const noNames: NameView = { system: () => undefined, type: () => undefined, station: () => undefined };
/** What the Characters page gets for a character: the model's own mapping over the service's answer. */
const viewOf = (svc: PresenceService, id: number, w: World) => presenceView(svc.raw(id), svc.state(), k => svc.stale(id, k), noNames, w.t, svc.pauseEnd());
const A = 91234567, B = 92345678; // ids no log line may carry
const line = (r: string) => `Could not read from ESI: ${r}. Retrying.`;

/**
 * The presence routes fail, are refused or never answer. The page must never stay on its loading form: it shows an error
 * (no value yet) or the last known values, and the service keeps asking with a back-off.
 */
async function failureTests(): Promise<void> {
  type Kind = { name: string; a?: ReturnType<World['answer']>; hang?: true; reason: string };
  const kinds: Kind[] = [
    { name: '404', a: { status: 404, body: { error: 'Not found' } }, reason: 'not found (404)' },
    { name: '403', a: { status: 403, body: { error: 'forbidden' } }, reason: 'access refused (403)' },
    { name: '500', a: { status: 500, body: null }, reason: 'ESI server error (500)' },
    { name: 'unreadable', a: { status: 200, body: { nothing: true } }, reason: 'an answer EVE-Cyno cannot read' },
    { name: 'bad_params', a: { throw: { code: 'bad_params' } }, reason: 'the request was not accepted' },
    { name: 'not_permitted', a: { throw: { code: 'not_permitted' } }, reason: 'the request was not permitted' },
    { name: 'network', a: { throw: { code: 'internal' } }, reason: 'the connection failed' },
    { name: 'timeout', a: { throw: { code: 'timeout' } }, reason: 'no answer in time' },
    { name: 'hang', hang: true, reason: 'no answer in time' },
  ];
  for (const k of kinds) {
    const w = new World();
    const ok = okAnswers();
    w.answer = (c, p) => (p.startsWith('/characters/') && k.a ? k.a : ok(c, p));
    w.hangAll = k.hang === true;
    w.char(A); w.char(B);
    const logs: string[] = [];
    const { svc } = w.service({ esiGet: viaCynod(w), log: s => logs.push(s) });
    svc.start();
    if (k.hang) {
      await w.advance(25_000);
      const early = [A, B].map(id => viewOf(svc, id, w).state);
      check('PF-hang-loading-while-the-first-call-may-still-answer', early.every(s => s === 'loading'), early.join());
      await w.advance(15_000);
    } else await w.advance(10_000);
    const vs = [A, B].map(id => viewOf(svc, id, w));
    check(`PF-${k.name}-error-not-loading: every character shows the reason, none the loading form`, vs.every(v => v.state === 'error' && v.error === line(k.reason)), JSON.stringify(vs.map(v => [v.state, v.error])));
    if (k.hang) check('PF-hang-gate-freed: the calls go on after a call got no answer', w.calls.filter(c => c.path.startsWith('/characters/')).length >= 2, `${w.calls.length}`);
    check(`PF-${k.name}-logged-once: one line per field, no id`, logs.length >= 1 && logs.length <= 5 && logs.every(l => /^presence: [a-z]+ read failed \([^)]+\)$/.test(l) && !l.includes(String(A)) && !l.includes(String(B))), JSON.stringify(logs));
    if (k.name !== '404') continue;
    // the retries go on, further apart each time, never further than the cap
    const t0 = w.t;
    await w.advance(40 * 60_000);
    const at = w.calls.filter(c => c.cid === A && c.path.endsWith('/online')).map(c => c.t);
    const gaps = at.slice(1).map((t, i) => t - at[i]);
    check('PF-backoff: a failing read is asked again later and later, at most 15 min apart', at.length >= 5 && at.length <= 10 && gaps[0] >= 59_000 && gaps.every((g, i) => i === 0 || g >= gaps[i - 1]) && gaps[gaps.length - 1] <= 15 * 60_000 + 1_000
      && gaps[gaps.length - 1] > 60_000 && w.t - at[at.length - 1] <= 15 * 60_000 + 1_000, JSON.stringify(gaps));
    check('PF-backoff-logged-once: forty minutes of retries add no line', logs.length <= 5, `${logs.length}`);
    check('PF-still-error: the reason stays while the reads fail', viewOf(svc, A, w).error === line(k.reason) && t0 < w.t);
    // the overview opens: one ask at once; ESI answers again
    w.answer = ok;
    svc.refresh();
    await w.advance(15_000);
    const back = viewOf(svc, A, w);
    check('PF-recovers: the next good answer clears the reason', back.state === 'ok' && back.error === null && back.online === true, JSON.stringify([back.state, back.error]));
  }
  // PF-failing (top bar, 2026-11-09): the service reports how many reads fail now and why (no id, no name); an answer takes the field out
  {
    const w = new World();
    const ok = okAnswers();
    w.answer = (c, p) => (p.startsWith('/characters/') ? { status: 404, body: null } : ok(c, p));
    w.char(A); w.char(B);
    const { svc } = w.service({ esiGet: viaCynod(w) });
    check('PF-failing-none-before-start', svc.failing().reads === 0);
    svc.start();
    await w.advance(10_000);
    const f = svc.failing();
    check('PF-failing: reads and characters counted, the reason in plain words', f.reads >= 2 && f.characters === 2 && f.reasons.length === 1 && f.reasons[0] === 'not found (404)', JSON.stringify(f));
    check('PF-failing: no id or name in the signal', !JSON.stringify(f).includes(String(A)) && !JSON.stringify(f).includes(String(B)));
    w.answer = (c, p) => (p.startsWith('/characters/') && p.endsWith('/wallet') ? { status: 500, body: null } : ok(c, p));
    svc.refresh();
    await w.advance(15_000);
    const g = svc.failing();
    check('PF-failing-recovers-per-field: a field that answered is out, one still failing stays', g.reads >= 1 && g.reads < f.reads && g.reasons.join() === 'ESI server error (500)', JSON.stringify(g));
    w.answer = ok;
    svc.refresh();
    await w.advance(15_000);
    check('PF-failing-ok-again: after the next good read nothing fails', svc.failing().reads === 0 && svc.failing().characters === 0, JSON.stringify(svc.failing()));
    w.answer = (c, p) => (p.startsWith('/characters/') ? { status: 404, body: null } : ok(c, p));
    svc.refresh();
    await w.advance(15_000);
    check('PF-failing-again', svc.failing().reads >= 2);
    // a read that failed and then stopped being read (re-authorisation needed, scope missing) fails no more: nothing retries it
    w.answer = (c, p) => (p.startsWith('/characters/') ? { throw: { code: 'invalid_grant' } } : ok(c, p));
    svc.refresh();
    await w.advance(15_000);
    check('PF-failing-reauth-not-counted: a failure before invalid_grant is not counted once the character needs re-authorising', svc.raw(A).reauth && svc.failing().reads === 0 && svc.failing().characters === 0, JSON.stringify([svc.raw(A).reauth, svc.failing()]));
    svc.stop();
    check('PF-failing-stopped: no read runs, so none fails now', svc.failing().reads === 0);
  }
  // PF-last-known: values from the last run stay, with their age; the reason says why they do not move
  {
    const file = newFile('presence.json');
    const w1 = new World(); w1.answer = okAnswers(); w1.char(A);
    const first = w1.service({ snapFile: file }); first.svc.start();
    await w1.advance(10_000); first.svc.stop();
    const w = new World(); w.t = w1.t + 3_600_000; w.answer = (c, p) => (p.startsWith('/characters/') ? { status: 404, body: null } : okAnswers()(c, p)); w.char(A);
    const { svc } = w.service({ snapFile: file, esiGet: viaCynod(w) }); svc.start();
    await w.advance(10_000);
    const v = viewOf(svc, A, w);
    check('PF-last-known: the snapshot\'s values stay, stale, with the reason', v.state === 'stale' && v.asOf !== null && v.asOf < w.t - 3_000_000 && v.wallet !== null && v.online === true && v.error === line('not found (404)'), JSON.stringify([v.state, v.error, v.wallet]));
  }
  // PF-online-fails-place-read: a failing online read does not hold back where the character is (it is read once, as without the online scope)
  {
    const w = new World(); const ok = okAnswers();
    w.answer = (c, p) => (p.endsWith('/online') ? { status: 503, body: null } : ok(c, p)); w.char(A);
    const { svc } = w.service({ esiGet: viaCynod(w) }); svc.start();
    await w.advance(15_000);
    const v = viewOf(svc, A, w);
    check('PF-online-fails-place-read', w.count('/location', A) === 1 && w.count('/ship', A) === 1 && v.state === 'ok' && svc.raw(A).location !== undefined && v.error === line('ESI server error (503)'), JSON.stringify([w.count('/location'), v.state, v.error]));
  }
  // PF-rate-limited: paused first (values and the pause end shown), the reason after the pause while nothing came in
  {
    const w = new World(); const ok = okAnswers();
    w.answer = (c, p) => (p.startsWith('/characters/') ? { throw: { code: 'rate_limited' } } : ok(c, p)); w.char(A);
    const { svc } = w.service({ esiGet: viaCynod(w) }); svc.start();
    await w.advance(5_000);
    const during = viewOf(svc, A, w);
    await w.advance(65_000); // the pause ends, the next ask is refused again: paused again
    const after = viewOf(svc, A, w);
    check('PF-rate-limited: paused with its end, never loading; the reason is kept', during.state === 'paused' && during.pausedUntil !== null && after.state !== 'loading' && after.error === line('too many requests'),
      JSON.stringify([during.state, after.state, after.error]));
  }
  // PF-scope-missing: cynod says the scope is missing for every route: "Not shared" everywhere, not loading
  {
    const w = new World(); const ok = okAnswers();
    w.answer = (c, p) => (p.startsWith('/characters/') ? { throw: { code: 'scope_missing' } } : ok(c, p)); w.char(A);
    const { svc } = w.service({ esiGet: viaCynod(w) }); svc.start();
    await w.advance(20_000);
    const v = viewOf(svc, A, w);
    check('PF-scope-missing: every field not shared, not loading', v.state === 'ok' && v.notShared.length === 5 && v.error === null, JSON.stringify([v.state, v.notShared]));
  }
  // PF-hold-above-host-limit: the service's own bound lets cynod's 30 s limit answer first
  check('PF-hold-above-host-limit', CALL_HOLD_MS > ESI_GET_HOST_LIMIT_MS && CALL_HOLD_MS <= ESI_GET_HOST_LIMIT_MS + 10_000, `${CALL_HOLD_MS}`);
}

async function nameTests(): Promise<void> {
  // NC-chain
  {
    const w = new World(); w.answer = okAnswers();
    const file = newFile('names.json');
    const a = new NameCache(file, w.esiGet, w.now);
    const r = await a.system(30000142);
    check('NC-chain', r?.name === 'Jita' && r.regionName === 'The Forge' && r.security === 0.95 && w.calls.length === 3
      && w.calls[0].path === '/universe/systems/30000142' && w.calls[1].path === '/universe/constellations/20000020' && w.calls[2].path === '/universe/regions/10000002' && w.calls.every(c => c.cid === null),
      JSON.stringify(w.calls.map(c => c.path)));
    a.flush();
    const b = new NameCache(file, w.esiGet, w.now);
    const r2 = await b.system(30000142);
    const view = b.view().system(30000142);
    check('NC-cached-across-instances', r2?.regionName === 'The Forge' && w.calls.length === 3 && view?.name === 'Jita');
    await b.system(30000144); // same constellation and region: one call
    check('NC-chain-shares-hops', w.calls.length === 4, `${w.calls.length}`);
  }
  // NC-cap-5000: the 5001st entry drops the least recently used (a read counts as a use)
  {
    const w = new World(); w.answer = (_c, p) => ({ status: 200, body: { name: `t${p}` } });
    const nc = new NameCache(newFile('names.json'), w.esiGet, w.now);
    for (let i = 1; i <= NAMES_MAX; i++) await nc.type(i);
    const full = nc.size() === NAMES_MAX;
    nc.view().type(1); // entry 1 is used again, so entry 2 is now the oldest
    await nc.type(NAMES_MAX + 1);
    const calls = w.calls.length;
    const kept1 = nc.view().type(1) !== undefined;
    const dropped2 = nc.view().type(2) === undefined;
    check('NC-cap-5000', full && nc.size() === NAMES_MAX && kept1 && dropped2 && calls === NAMES_MAX + 1, `${full} ${nc.size()} ${kept1} ${dropped2}`);
    nc.flush();
  }
  // NC-name-cap: a stored name is at most 100 characters
  {
    const w = new World(); w.answer = () => ({ status: 200, body: { name: 'x'.repeat(300) } });
    const nc = new NameCache(newFile('names.json'), w.esiGet, w.now);
    check('NC-name-cap', (await nc.type(5))?.length === 100 && nc.view().type(5)?.length === 100);
  }
  // NC-transient-no-backoff: a rate-limited or paused lookup is asked again at once when it can go out
  {
    const w = new World(); w.answer = () => ({ throw: { code: 'rate_limited' } });
    const nc = new NameCache(newFile('names.json'), w.esiGet, w.now);
    await nc.type(5);
    w.answer = () => ({ status: 200, body: { name: 'Rifter' } });
    check('NC-transient-no-backoff', (await nc.type(5)) === 'Rifter' && w.calls.length === 2, `${w.calls.length}`);
  }
  // NC-locked: a locked names file is left alone for the session
  {
    const w = new World(); w.answer = okAnswers();
    const file = newFile('names.json'); fs.writeFileSync(file, '{"version":1,"entries":[]}');
    let writes = 0;
    const io = { readFileSync: () => { throw Object.assign(new Error('x'), { code: 'EACCES' }); }, win32: true, sleep: () => {} };
    const nc = new NameCache(file, w.esiGet, w.now, () => { writes++; }, io);
    await nc.type(1); nc.flush();
    check('NC-locked', writes === 0 && nc.view().type(1) !== undefined);
  }
  // NC-corrupt-discarded
  {
    const file = newFile('names.json');
    fs.writeFileSync(file, '{"entries":[["t:5",');
    const w = new World();
    const nc = new NameCache(file, w.esiGet, w.now);
    const left = fs.readdirSync(dir).filter(f => f.startsWith(path.basename(file)));
    check('NC-corrupt-discarded', nc.size() === 0 && left.length === 0, left.join());
  }
  // NC-structure-no-call
  {
    const w = new World(); w.answer = okAnswers();
    const nc = new NameCache(newFile('names.json'), w.esiGet, w.now);
    const r = await nc.station(1_040_000_000_001);
    check('NC-structure-no-call', r === null && w.calls.length === 0);
    w.answer = (_c, p) => ({ status: 200, body: { name: 'Jita IV' } });
    const s = await nc.station(60003760);
    check('NC-station-call', s === 'Jita IV' && w.calls.length === 1 && w.calls[0].path === '/universe/stations/60003760');
  }
  // NC-failure-not-repeated: a failed lookup is not retried at once
  {
    const w = new World(); w.answer = () => ({ status: 404, body: null });
    const nc = new NameCache(newFile('names.json'), w.esiGet, w.now);
    await nc.type(5); await nc.type(5);
    w.t += 6 * 60_000;
    await nc.type(5);
    check('NC-failure-backoff', w.calls.length === 2, `${w.calls.length}`);
  }
  // NC-writes-throttled
  {
    const w = new World(); w.answer = (_c, p) => ({ status: 200, body: { name: p } });
    let writes = 0;
    const nc = new NameCache(newFile('names.json'), w.esiGet, w.now, (f, d) => { writes++; fs.writeFileSync(f, d); });
    for (let i = 1; i <= 20; i++) { await nc.type(i); w.t += 100; }
    const once = writes === 1;
    nc.flush();
    check('NC-writes-throttled', once && writes === 2, `${writes}`);
  }
}

function fmtTests(): void {
  const T = Date.parse('2026-10-20T12:00:00Z');
  const names = {
    system: (id: number) => (id === 30000142 ? { name: '1DQ1-A', regionName: 'Delve', security: -0.3 } : id === 30000144 ? { name: 'Jita', regionName: 'The Forge', security: 0.95 } : undefined),
    type: (id: number) => (id === 587 ? 'Rifter' : id === 3300 ? 'Gunnery' : undefined),
    station: (id: number) => (id === 60003760 ? 'Jita IV - Moon 4 - Caldari Navy Assembly Plant' : undefined),
  };
  const raw = (o: Partial<PresenceRaw> = {}): PresenceRaw => ({ notShared: [], reauth: false, ...o });
  const eq = (label: string, got: unknown, want: unknown) => check(label, got === want, `${JSON.stringify(got)} !== ${JSON.stringify(want)}`);
  eq('FMT-wallet-B', fmt.wallet(1_840_000_000), '1.84 B ISK');
  eq('FMT-wallet-B-trim', fmt.wallet(1_100_000_000), '1.1 B ISK');
  eq('FMT-wallet-M', fmt.wallet(612_000_000), '612 M ISK');
  eq('FMT-wallet-M-1dec', fmt.wallet(9_740_000), '9.7 M ISK');
  eq('FMT-wallet-K', fmt.wallet(850_000), '850 K ISK');
  eq('FMT-wallet-small', fmt.wallet(512), '512 ISK');
  eq('FMT-wallet-rounds-up-to-next-unit', fmt.wallet(999_999_999), '1 B ISK');
  eq('FMT-duration-d-h', fmt.duration(187_200_000), '2 d 4 h');
  eq('FMT-duration-h', fmt.duration(32_400_000), '9 h');
  eq('FMT-duration-h-min', fmt.duration(11_520_000), '3 h 12 min');
  eq('FMT-duration-min', fmt.duration(45 * 60_000), '45 min');
  eq('FMT-duration-lt-1', fmt.duration(30_000), '<1 min');
  const online = (b: boolean, out?: string) => ({ v: { online: b, lastLogout: out }, at: T });
  eq('FMT-location-station', fmt.location(raw({ location: { v: { systemId: 30000144, stationId: 60003760 }, at: T } }), names, T), 'Jita IV - Moon 4 - Caldari Navy Assembly Plant');
  eq('FMT-location-space', fmt.location(raw({ location: { v: { systemId: 30000142 }, at: T }, online: online(true) }), names, T), '1DQ1-A, Delve');
  eq('FMT-location-abyssal', fmt.location(raw({ location: { v: { systemId: 12000123 }, at: T } }), names, T), 'Abyssal space');
  eq('FMT-location-offline', fmt.location(raw({ location: { v: { systemId: 30000142 }, at: T }, online: online(false, '2026-10-18T12:00:00Z') }), names, T), '1DQ1-A, Delve, last seen 2 d ago');
  eq('FMT-location-structure', fmt.location(raw({ location: { v: { systemId: 30000144, structureId: 1_040_000_000_001 }, at: T } }), names, T), 'Jita, in a structure');
  eq('FMT-location-unknown-name', fmt.location(raw({ location: { v: { systemId: 30009999 }, at: T } }), names, T), '');
  eq('FMT-security-high', fmt.securityTag(0.46, 30000144), 'high-sec');
  eq('FMT-security-low', fmt.securityTag(0.44, 30000144), 'low-sec');
  eq('FMT-security-null', fmt.securityTag(-0.3, 30000142), 'null-sec');
  eq('FMT-security-zero', fmt.securityTag(0, 30000142), 'null-sec');
  eq('FMT-security-wormhole', fmt.securityTag(-0.99, 31000005), 'wormhole');
  const q = (days: number): QueueEntry[] => [{ skillId: 3300, level: 5, start: new Date(T - 86_400_000).toISOString(), finish: new Date(T + days * 86_400_000).toISOString() }];
  const e41 = fmt.queueText(q(41), T), e30h = fmt.queueText(q(1.25), T), eNone = fmt.queueText([], T);
  check('FMT-queue', e41.text === '41 d queue' && !e41.warn && e30h.text === 'Queue empty in 1 d 6 h' && e30h.warn && eNone.text === 'No skill in training' && eNone.warn, JSON.stringify([e41, e30h, eNone]));
  const sk = fmt.skill(q(2), names, T);
  check('FMT-skill', sk?.text === 'Gunnery V' && sk.left === '2 d' && fmt.skill([], names, T) === null, JSON.stringify(sk));
  eq('FMT-skill-unknown-name', fmt.skill([{ skillId: 9, level: 3, finish: new Date(T + 3_600_000).toISOString() }], names, T)?.text, 'Skill III');
  eq('FMT-wallet-under-1000-floors', fmt.wallet(999.6), '999 ISK');
  eq('FMT-security-0.0', fmt.securityTag(0.0, 30000142), 'null-sec');
  eq('FMT-security-0.04-low', fmt.securityTag(0.04, 30000142), 'low-sec');
  eq('FMT-security-0.05-low', fmt.securityTag(0.05, 30000142), 'low-sec');
  eq('FMT-security-0.44-low', fmt.securityTag(0.44, 30000142), 'low-sec');
  eq('FMT-security-0.45-high', fmt.securityTag(0.45, 30000142), 'high-sec');
  eq('FMT-security-0.5-high', fmt.securityTag(0.5, 30000142), 'high-sec');
  eq('FMT-security-negative-null', fmt.securityTag(-0.01, 30000142), 'null-sec');
  eq('FMT-meter', Math.round(fmt.meter(q(1), T) * 100), 50);
  eq('FMT-meter-empty', fmt.meter([], T), 0);
  eq('FMT-ship', fmt.ship(raw({ ship: { v: { typeId: 587 }, at: T }, location: { v: { systemId: 30000142 }, at: T } }), names), 'Rifter');
  eq('FMT-ship-where', fmt.ship(raw({ ship: { v: { typeId: 587 }, at: T }, location: { v: { systemId: 30000144, stationId: 60003760 }, at: T } }), names, true), 'Rifter, docked');
  eq('FMT-onlineFor', fmt.onlineFor('2026-10-20T08:48:00Z', T), '3 h 12 min online');
  eq('FMT-initials', fmt.initials('Kara Voss'), 'KV');
  eq('FMT-initials-one-word', fmt.initials('kara'), 'K');
  eq('FMT-initials-three-words', fmt.initials('anna maria lopez'), 'AM');
}

(async () => {
  fmtTests();
  await presenceTests();
  await failureTests();
  await nameTests();
})().then(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  const leaks = nameLeaks();
  check('PR-no-names-in-output', leaks.length === 0, leaks.join('; '));
  suite.end();
}).catch(e => { console.log(`FAIL PR-uncaught: ${e instanceof Error ? e.stack : String(e)}`); process.exit(1); });
