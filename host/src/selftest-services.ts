// Node-only self-test of the inter-plugin services broker (fake ports, fake clock, the real validator worker):
// node dist/selftest-services.js
import { emptyGranted } from './grants';
import { egressOf } from './egress-attest';
import { ALWAYS_GRANTED, grantedNamespaces } from './namespaces';
import type { Granted } from './grants';
import { parseManifest } from './manifest';
import type { ManifestV1 } from './manifest';
import { checkJson } from './jsonvalue';
import { TokenBuckets } from './tokenbucket';
import { DEFAULT_LIMITS, ServiceBroker } from './services';
import { resetValidatorBreakers, stopValidator } from './validator';
import { Dispatcher } from './hostapi/registry';
import type { PageRef } from './hostapi/registry';
import { registerCoreMethods } from './hostapi/methods';
import { permLines } from './permtext';
import { Contributions } from './contributions';
import { storageFor } from './storage';
import { GestureCredits, GestureGrants } from './gesture';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { selftest } from './selfcheck';

const suite = selftest('services');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

const ECHO = 'dev.evecyno.test.echo', CLIENT = 'dev.evecyno.test.echoclient';
const echoManifest = (over: { id?: string; version?: string } = {}): ManifestV1 => parseManifest({
  id: over.id ?? ECHO, name: 'Echo', version: '1.0.0', engines: { 'eve-cyno-api': '^1.0' }, main: 'index.html',
  contributes: { services: [{ id: 'test.echo', version: over.version ?? '1.0.0', methods: {
    echo: {
      params: { type: 'object', properties: { text: { type: 'string', maxLength: 200 } }, required: ['text'], additionalProperties: false },
      result: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
    },
    open: { params: { type: 'object' }, result: { type: 'object' } }, // admits any object, for tests of what the broker adds itself
  } }] },
});
const client = parseManifest({
  id: CLIENT, name: 'Echo client', version: '1.0.0', engines: { 'eve-cyno-api': '^1.0' }, main: 'index.html', permissions: { services: { 'test.echo': '^1' } },
});
const granted = (provider: string | null = ECHO, range = '^1'): Granted => ({ ...emptyGranted(), services: { 'test.echo': { range, provider } } });

// A fake clock: timers fire when `advance` passes them.
function clock() {
  let t = 0;
  const timers: { at: number; fn: () => void; live: boolean }[] = [];
  return {
    now: () => t,
    schedule: (fn: () => void, ms: number) => { const x = { at: t + ms, fn, live: true }; timers.push(x); return () => { x.live = false; }; },
    advance(ms: number) { t += ms; for (const x of timers) if (x.live && x.at <= t) { x.live = false; x.fn(); } },
  };
}
type Msg = { event: string; data: { callId: string; iface: string; method: string; params: { text?: string }; consumer: string } };
function setup(opts: { limits?: ConstructorParameters<typeof ServiceBroker>[0]['limits']; activateFails?: boolean; activateMs?: number; provider?: ManifestV1 | null } = {}) {
  const c = clock();
  const sent: Msg[] = [];
  const act = { count: 0 };
  const broker = new ServiceBroker({
    now: c.now, schedule: c.schedule, limits: opts.limits,
    activate: async () => { act.count++; if (opts.activateMs) await new Promise(r => c.schedule(() => r(undefined), opts.activateMs!)); if (opts.activateFails) throw new Error('boom'); return { send: m => { sent.push(m as Msg); } }; },
  });
  if (opts.provider !== null) broker.addProvider(opts.provider ?? echoManifest());
  return { broker, c, sent, act };
}
const settle = <T>(p: Promise<T>): Promise<{ ok: true; v: T } | { ok: false; code: string; message: string }> =>
  p.then(v => ({ ok: true as const, v }), (e: { code?: string; message?: string }) => ({ ok: false as const, code: e.code ?? 'other', message: e.message ?? '' }));
const until = async (f: () => boolean) => { for (let i = 0; i < 400 && !f(); i++) await new Promise(r => setTimeout(r, 5)); };
const codeOf = (r: { ok: boolean; code?: string }) => (r.ok ? 'ok' : r.code);
/** A settled call within `ms` of real time, else `{ ok: false, code: 'hung' }`: a check that waits on a call fails by its name instead of hanging. */
const within = <T>(p: Promise<{ ok: true; v: T } | { ok: false; code: string; message: string }>, ms = 2000) =>
  Promise.race([p, new Promise<{ ok: false; code: string; message: string }>(r => { const t = setTimeout(() => r({ ok: false, code: 'hung', message: '' }), ms); t.unref(); })]);

// SV-gesture (API 1.23.0): `services.call` with `gesture` through the real Dispatcher and core methods, a real broker, a real grant store and credit store on
// one fake clock. `builtIn` names the built-in plugins; `holdVault` holds `vault.list` (the first await of services.call) and `holdStart` the provider's
// start until released. The provider (ECHO) offers AI Chat's interface (the one a grant is for, GRANT_METHODS) and two others; the consumer (CLIENT) may call all three.
const svUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-gesture-'));
const AICHAT = 'evecyno.aichat', FIT_IF = 'evecyno.fit', MAP_IF = 'evecyno.map', IND_IF = 'evecyno.industry';
const anyObject = { params: { type: 'object' }, result: { type: 'object' } };
const textCall = {
  params: { type: 'object', properties: { text: { type: 'string', maxLength: 200 } }, required: ['text'], additionalProperties: false },
  result: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
};
const askProvider = (): ManifestV1 => parseManifest({
  id: ECHO, name: 'Echo', version: '1.0.0', engines: { 'eve-cyno-api': '^1.0' }, main: 'index.html',
  contributes: { services: [
    { id: AICHAT, version: '1.0.0', methods: { askStart: textCall, askReply: textCall, askStatus: anyObject, open: anyObject } },
    { id: FIT_IF, version: '1.0.0', methods: { toolsCall: anyObject } },
    { id: MAP_IF, version: '1.0.0', methods: { route: anyObject } },
    { id: IND_IF, version: '1.0.0', methods: { toolsCall: anyObject } },
  ] },
});
const askClient = parseManifest({
  id: CLIENT, name: 'Echo client', version: '1.0.0', engines: { 'eve-cyno-api': '^1.0' }, main: 'index.html', permissions: { services: { [AICHAT]: '^1', [FIT_IF]: '^1', [MAP_IF]: '^1' } },
});
const askGranted = (): Granted => ({ ...emptyGranted(), services: { [AICHAT]: { range: '^1', provider: ECHO }, [FIT_IF]: { range: '^1', provider: ECHO }, [MAP_IF]: { range: '^1', provider: ECHO }, [IND_IF]: { range: '^1', provider: ECHO } } });
/** A grant the way the broker makes one: a ticket of the consumer for the holder, minted for Fit's Ask. */
const mintFor = (g: GestureGrants, consumer: string, holder: string): string => {
  const t = g.reserve(consumer, holder);
  const x = g.mint(t, holder, AICHAT, 'askStart');
  if (x === undefined) throw new Error('mint refused');
  return x;
};
type Gate = { open: () => void; wait: Promise<void> | null };
const gate = (): Gate => ({ open: () => {}, wait: null });
const hold = (g: Gate): void => { g.wait = new Promise<void>(r => { g.open = () => { g.wait = null; r(); }; }); };
/** The waiting tickets of the rig's store each time one of its calls settled; every entry must be 0 (each ticket is minted or dropped). */
const waitingAfter: number[] = [];
function gestureRig(o: { builtIn?: (id: string) => boolean; firstParty?: (id: string) => boolean; activateFails?: boolean; characters?: 'all' | 'none'; log?: (l: string) => void } = {}) {
  const c = clock();
  const sent: Msg[] = [];
  const grants = new GestureGrants({ now: c.now });
  const credits = new GestureCredits(c.now);
  const builtIn = o.builtIn ?? (() => true);
  const act = { count: 0 };
  const startGate = gate();
  const broker = new ServiceBroker({
    now: c.now, schedule: c.schedule, grants, builtIn, ...(o.log ? { log: o.log } : {}), ...(o.firstParty ? { firstParty: o.firstParty } : {}),
    activate: async () => { act.count++; if (startGate.wait) await startGate.wait; if (o.activateFails) throw new Error('boom'); return { send: m => { sent.push(m as Msg); } }; },
  });
  broker.addProvider(askProvider());
  const d = new Dispatcher({ now: c.now });
  const vaultGate = gate();
  registerCoreMethods(d, {
    testBuild: false, onReport: () => {}, cynodEvents: new EventEmitter(), userData: svUserData, services: broker, mainCredits: () => credits, builtIn,
    contributions: new Contributions({ storage: m => storageFor(svUserData, m, emptyGranted()) }),
  });
  const reads = { n: 0 };
  const cy = { call: async <T>(method: string): Promise<T> => { if (method === 'vault.list') { reads.n++; if (vaultGate.wait) await vaultGate.wait; return [{ id: 1, name: 'One' }] as T; } return undefined as T; } };
  let n = 0;
  // `chars`: this call's own character grant (`all` reads the vault, the first await); after each call settles, the store's waiting tickets are recorded
  const call = (params: unknown, page?: PageRef, chars?: 'all' | 'none') => d.dispatch({ manifest: askClient, granted: { ...askGranted(), characters: chars ?? o.characters ?? 'none' }, cynod: cy, emit: () => {}, ...(page ? { page } : {}) }, { id: ++n, method: 'services.call', params })
    .finally(() => { waitingAfter.push(grants.counts().waiting); });
  const reply = (i: number, text = 'hi') => { const m = sent[i]; if (m) broker.result(ECHO, { callId: m.data.callId, result: { text } }); };
  const gestureOf = (i: number): unknown => (sent[i]?.data as unknown as { gesture?: unknown })?.gesture;
  const holdVault = () => hold(vaultGate);
  const holdStart = () => hold(startGate);
  return { c, sent, grants, credits, broker, act, call, reply, gestureOf, holdVault, vaultGate, holdStart, startGate, reads };
}
const TOKEN = /^ug_[0-9a-f]{32}$/;
/** Fit's Ask (`askStart`, or `method`) to AI Chat's interface, with `gesture` when given. */
const echo = (text = 'hi', gesture?: unknown, method = 'askStart') => ({ interface: AICHAT, method, params: { text }, ...(gesture !== undefined ? { gesture } : {}) });

async function gestureChecks(): Promise<void> {
  const lines: string[] = [];
  const real = { log: console.log, warn: console.warn, error: console.error };
  const results: [string, boolean, string][] = [];
  const ck = (label: string, ok: boolean, extra = ''): void => { results.push([label, ok, extra]); };
  const minted: string[] = [];
  const spy = (...a: unknown[]): void => { lines.push(a.map(String).join(' ')); };
  console.log = spy; console.warn = spy; console.error = spy;
  try {
    {
      // a credited grant call between two built-in plugins: the provider's invoke carries a fresh grant held by the provider; one credit is spent; the consumer's reply has none
      const r = gestureRig();
      r.credits.grant(CLIENT); r.credits.grant(CLIENT);
      const p = r.call(echo('hi', 'grant'));
      await until(() => r.sent.length === 1);
      const g = r.gestureOf(0);
      r.reply(0);
      const rep = await p;
      if (typeof g === 'string') minted.push(g);
      const one = r.credits.consume(CLIENT), two = r.credits.consume(CLIENT);
      const spend = typeof g === 'string' ? r.grants.spend(ECHO, g) : { ok: false };
      ck('SV-gesture-grant: with a credit the provider\'s invoke carries a ug_ grant (held by the provider), exactly one of two credits is spent, the consumer\'s reply holds no grant',
        typeof g === 'string' && TOKEN.test(g) && one && !two && spend.ok && !JSON.stringify(rep).includes('ug_') && JSON.stringify(rep.result) === '{"text":"hi"}' && r.grants.counts().minted === 1,
        JSON.stringify({ g: typeof g, one, two, rep }));
      // the consumer cannot spend it, nor can a third plugin; a second credited call of the pair replaces it
      const r2 = gestureRig();
      r2.credits.grant(CLIENT);
      const p2 = r2.call(echo('a', 'grant')); await until(() => r2.sent.length === 1); const g1 = r2.gestureOf(0) as string; r2.reply(0, 'a'); await p2;
      r2.credits.grant(CLIENT);
      const p3 = r2.call(echo('b', 'grant')); await until(() => r2.sent.length === 2); const g2 = r2.gestureOf(1) as string; r2.reply(1, 'b'); await p3;
      minted.push(g1, g2);
      const old = r2.grants.spend(ECHO, g1), fresh = r2.grants.spend(ECHO, g2);
      ck('SV-gesture-replace: a newer credited grant call of the pair ends the older grant (`ended`) and the new one pays', TOKEN.test(g1) && TOKEN.test(g2) && g1 !== g2 && !old.ok && old.why === 'ended' && fresh.ok, JSON.stringify(old));
    }
    {
      // no credit: delivered without a grant, nothing fails; the pair's earlier grant still ends (the user acted again)
      const r = gestureRig();
      r.credits.grant(CLIENT);
      const p0 = r.call(echo('a', 'grant')); await until(() => r.sent.length === 1); const g0 = r.gestureOf(0) as string; r.reply(0, 'a'); await p0;
      minted.push(g0);
      const p = r.call(echo('b', 'grant'));
      await until(() => r.sent.length === 2);
      const hasField = 'gesture' in (r.sent[1]?.data ?? {});
      r.reply(1, 'b');
      const rep = await p;
      const old = r.grants.spend(ECHO, g0);
      ck('SV-gesture-no-credit: a grant call with no credit is delivered with no gesture field and answers normally; the grant given before ends',
        !hasField && JSON.stringify(rep.result) === '{"text":"b"}' && !old.ok && old.why === 'ended' && r.grants.counts().minted === 1, JSON.stringify({ hasField, rep, old }));
    }
    {
      // an overlay page's grant call: no grant, and its main-page credit is not spent
      const r = gestureRig();
      r.credits.grant(CLIENT);
      const p = r.call(echo('o', 'grant'), { key: 'overlay:3', overlayId: 3 });
      await until(() => r.sent.length === 1);
      const hasField = 'gesture' in (r.sent[0]?.data ?? {});
      r.reply(0, 'o'); const rep = await p;
      ck('SV-gesture-overlay: a call from an overlay page gets no grant and spends no main-page credit', !hasField && !rep.error && r.credits.has(CLIENT) && r.grants.counts().minted === 0, JSON.stringify({ hasField, rep }));
    }
    {
      // not built in: the consumer (no credit spent, no grant), the provider (no grant), neither (no grant)
      const cases: [string, (id: string) => boolean][] = [['consumer', id => id === ECHO], ['provider', id => id === CLIENT], ['neither', () => false]];
      const out: string[] = [];
      for (const [name, b] of cases) {
        const r = gestureRig({ builtIn: b });
        r.credits.grant(CLIENT);
        const p = r.call(echo('x', 'grant'));
        await until(() => r.sent.length === 1);
        const hasField = 'gesture' in (r.sent[0]?.data ?? {});
        r.reply(0, 'x'); const rep = await p;
        out.push(`${name}:${hasField}:${rep.error ? rep.error.code : 'ok'}:${r.grants.counts().minted}:${r.credits.has(CLIENT)}`);
      }
      ck('SV-gesture-not-built-in: a consumer that is not built in spends no credit and gives no grant; a provider that is not built in gets none; the call itself is delivered and answered',
        out.join() === 'consumer:false:ok:0:true,provider:false:ok:0:false,neither:false:ok:0:true', out.join());
    }
    {
      // revoke: ends the pair's grant with no credit, and the call goes on to the provider without a grant
      const r = gestureRig();
      r.credits.grant(CLIENT);
      const p0 = r.call(echo('a', 'grant')); await until(() => r.sent.length === 1); const g0 = r.gestureOf(0) as string; r.reply(0, 'a'); await p0;
      minted.push(g0);
      const p = r.call(echo('c', 'revoke'));
      await until(() => r.sent.length === 2);
      const hasField = 'gesture' in (r.sent[1]?.data ?? {});
      r.reply(1, 'c'); const rep = await p;
      const after = r.grants.spend(ECHO, g0);
      ck('SV-gesture-revoke: `revoke` needs no credit, ends the pair\'s grant (`ended`) and is delivered with no grant', !hasField && !rep.error && !after.ok && after.why === 'ended' && r.grants.counts().minted === 1, JSON.stringify({ hasField, after }));
      // a revoke from an overlay page ends it too (ending is always safe)
      r.credits.grant(CLIENT);
      const p1 = r.call(echo('d', 'grant')); await until(() => r.sent.length === 3); const g1 = r.gestureOf(2) as string; r.reply(2, 'd'); await p1;
      minted.push(g1);
      const p2 = r.call(echo('e', 'revoke'), { key: 'overlay:1', overlayId: 1 }); await until(() => r.sent.length === 4); r.reply(3, 'e'); await p2;
      const after2 = r.grants.spend(ECHO, g1);
      ck('SV-gesture-revoke-overlay: a revoke from an overlay page of the consumer ends the grant too', !after2.ok && after2.why === 'ended', JSON.stringify(after2));
    }
    {
      // A revoke whose pair no longer resolves (the provider switched off, the consent gone, the version out of range) is refused not_permitted and sends
      // nothing, but still ends the consumer's own grant and ticket for the provider of that interface; another consumer's grant to it and the consumer's grant
      // held by another plugin live on.
      const OTHER_HOLDER = 'dev.evecyno.test.otherholder', OTHER_CONSUMER = 'p.other';
      const out: string[] = [];
      for (const how of ['off', 'consent', 'range'] as const) {
        const r = gestureRig();
        const mine = mintFor(r.grants, CLIENT, ECHO), theirs = mintFor(r.grants, OTHER_CONSUMER, ECHO), elsewhere = mintFor(r.grants, CLIENT, OTHER_HOLDER);
        minted.push(mine, theirs, elsewhere);
        const ticket = r.grants.reserve(CLIENT, ECHO);
        let res: { ok: boolean; code?: string };
        if (how === 'off') {
          r.broker.setSwitchedOff(ECHO, true);
          const rep = await within(settle(r.call(echo('rv', 'revoke'))));
          res = rep.ok ? { ok: !(rep.v as { error?: unknown }).error, code: (rep.v as { error?: { code: string } }).error?.code } : { ok: false, code: rep.code };
        } else {
          const g: Granted = how === 'consent' ? { ...emptyGranted(), services: {} } : { ...askGranted(), services: { ...askGranted().services, [AICHAT]: { range: '^2', provider: ECHO } } };
          const rep = await within(settle(r.broker.call(CLIENT, g, AICHAT, 'askCancel', {}, 'main', undefined, { act: 'revoke', seq: r.grants.mark() })));
          res = rep.ok ? { ok: true } : { ok: false, code: rep.code };
        }
        const state = (t: string): string => { const s = r.grants.spend(ECHO, t); if (s.ok) s.release(); return s.ok ? 'live' : s.why; };
        const other = r.grants.spend(OTHER_HOLDER, elsewhere); if (other.ok) other.release();
        out.push(`${how}:${res.ok ? 'ok' : res.code}:${r.sent.length}:mine=${state(mine)}:theirs=${state(theirs)}:elsewhere=${other.ok ? 'live' : other.why}:ticket=${ticket.dead ? 'dead' : 'waiting'}`);
        r.grants.drop(ticket);
      }
      ck('SV-gesture-revoke-unresolved: a revoke refused because the pair no longer resolves (provider off, consent gone, version out of range) still ends the consumer\'s grant and ticket for that interface\'s provider, and no other consumer\'s grant nor its grant held by another plugin; nothing is sent',
        out.join() === ['off', 'consent', 'range'].map(h => `${h}:not_permitted:0:mine=ended:theirs=live:elsewhere=live:ticket=dead`).join(), out.join());
    }
    {
      // a call that fails validation, activation, or has no provider mints nothing (the counter), and sends nothing
      const v = gestureRig();
      v.credits.grant(CLIENT);
      const bad = await v.call({ interface: AICHAT, method: 'askStart', params: { text: 5 }, gesture: 'grant' });
      const a = gestureRig({ activateFails: true });
      a.credits.grant(CLIENT);
      const down = await a.call(echo('x', 'grant'));
      const u = gestureRig();
      u.credits.grant(CLIENT);
      const unknownM = await u.call({ interface: AICHAT, method: 'nope', params: {}, gesture: 'grant' });
      u.broker.setSwitchedOff(ECHO, true);
      const off = await u.call(echo('x', 'grant'));
      ck('SV-gesture-no-mint-on-failure: a call refused by validation, by a failed start, for an unknown method or a provider switched off mints no grant and sends nothing',
        bad.error?.code === 'bad_params' && down.error?.code === 'unavailable' && unknownM.error?.code === 'not_found' && off.error?.code === 'not_permitted'
        && v.grants.counts().minted === 0 && a.grants.counts().minted === 0 && u.grants.counts().minted === 0 && v.sent.length + a.sent.length + u.sent.length === 0,
        JSON.stringify([bad.error, down.error, unknownM.error, off.error]));
    }
    {
      // a bad gesture value is bad_params, spends nothing, sends nothing; a token in the field is not a way to hand one in
      const r = gestureRig();
      r.credits.grant(CLIENT);
      const vals: unknown[] = ['yes', true, 1, null, 'GRANT', 'ug_' + '0'.repeat(32), { act: 'grant' }];
      const codes: string[] = [];
      const bounded = (q: Promise<{ error?: { code: string } }>) => Promise.race([q, new Promise<{ error: { code: string } }>(res => { const t = setTimeout(() => res({ error: { code: 'hung' } }), 1000); t.unref(); })]);
      for (const g of vals) codes.push((await bounded(r.call({ interface: AICHAT, method: 'askStart', params: { text: 'x' }, gesture: g }))).error?.code ?? 'ok');
      ck('SV-gesture-bad-value: a gesture that is not `grant` or `revoke` (a string, a boolean, a number, null, upper case, a token, an object) is bad_params, spends no credit and sends nothing',
        codes.every(c2 => c2 === 'bad_params') && r.credits.has(CLIENT) && r.sent.length === 0 && r.act.count === 0, codes.join());
      // a token inside the params is the consumer's value: the invoke carries no `gesture` field for it
      const q = gestureRig();
      q.credits.grant(CLIENT);
      const p = q.call({ interface: AICHAT, method: 'open', params: { gesture: 'ug_' + 'f'.repeat(32) } });
      await until(() => q.sent.length === 1);
      const hasField = 'gesture' in (q.sent[0]?.data ?? {});
      if (q.sent[0]) q.broker.result(ECHO, { callId: q.sent[0].data.callId, result: {} });
      await bounded(p);
      ck('SV-gesture-param-not-a-grant: a token inside the params never becomes the invoke\'s gesture field', q.sent.length === 1 && !hasField, JSON.stringify(q.sent[0]?.data ?? null));
    }
    {
      // the credit is spent before the first await: a vault read that outlasts the credit's 1 s still mints; a press that is too old mints nothing
      const r = gestureRig({ characters: 'all' });
      r.credits.grant(CLIENT);
      r.holdVault();
      const p = r.call(echo('slow', 'grant'));
      r.c.advance(1500); // the credit would be gone by now
      r.vaultGate.open();
      await until(() => r.sent.length === 1);
      const g = r.gestureOf(0);
      r.reply(0, 'slow'); await p;
      if (typeof g === 'string') minted.push(g);
      const late = gestureRig();
      late.credits.grant(CLIENT);
      late.c.advance(1001);
      const q = late.call(echo('late', 'grant'));
      await until(() => late.sent.length === 1);
      const lateField = 'gesture' in (late.sent[0]?.data ?? {});
      late.reply(0, 'late'); await q;
      ck('SV-gesture-credit-in-turn: the credit is taken before services.call awaits (a 1.5 s vault read still mints); a press older than 1 s mints nothing', typeof g === 'string' && TOKEN.test(g) && !lateField,
        JSON.stringify({ g: typeof g, lateField }));
    }
    {
      // The broker's own checks, each alone (services.call already filters the first two; the broker must not rely on it): a credited act from an overlay page,
      // from a consumer that is not built in, and with no grant store mints nothing; a send that throws ends the grant it was about to carry.
      const direct = async (o: { builtIn?: (id: string) => boolean; page?: string; grants?: boolean; sendThrows?: boolean; method?: string; ticket?: 'none' | 'other' }) => {
        const c = clock();
        const grants = new GestureGrants({ now: c.now });
        const sent: Msg[] = [];
        let tries = 0;
        const broker = new ServiceBroker({
          now: c.now, schedule: c.schedule, validate: async () => ({ ok: true }), builtIn: o.builtIn ?? (() => true), ...(o.grants === false ? {} : { grants }),
          activate: async () => ({ send: m => { tries++; if (o.sendThrows) throw new Error('port gone'); sent.push(m as Msg); } }),
        });
        broker.addProvider(askProvider());
        const ticket = o.ticket === 'none' ? undefined : grants.reserve(o.ticket === 'other' ? 'p.other' : CLIENT, ECHO);
        const p = settle(broker.call(CLIENT, askGranted(), AICHAT, o.method ?? 'askStart', { text: 'x' }, o.page ?? 'main', { characterIds: [], builtIn: true, firstParty: false }, { act: 'grant', credited: true, ...(ticket ? { ticket } : {}) }));
        await until(() => sent.length === 1 || tries === 1);
        const field = 'gesture' in (sent[0]?.data ?? {});
        if (sent[0]) broker.result(ECHO, { callId: sent[0].data.callId, result: { text: 'x' } });
        const r = await within(p);
        return { field, minted: grants.counts().minted, live: grants.counts().live, code: codeOf(r), waiting: grants.counts().waiting };
      };
      const base = await direct({});
      const overlay = await direct({ page: 'overlay:2' });
      const notBuiltIn = await direct({ builtIn: id => id === ECHO });
      const noStore = await direct({ grants: false });
      const sendFails = await direct({ sendThrows: true });
      const status = await direct({ method: 'askStatus' }), noTicket = await direct({ ticket: 'none' }), otherTicket = await direct({ ticket: 'other' });
      ck('SV-gesture-broker-layers: the broker alone mints for a credited main-page act of two built-in plugins, and not for an overlay page, a consumer that is not built in, with no grant store, for a method no grant is for, with no ticket or with another consumer\'s ticket',
        base.field && base.minted === 1 && !overlay.field && overlay.minted === 0 && !notBuiltIn.field && notBuiltIn.minted === 0 && !noStore.field && overlay.code === 'ok' && notBuiltIn.code === 'ok' && noStore.code === 'ok'
        && !status.field && status.minted === 0 && status.code === 'ok' && !noTicket.field && noTicket.minted === 0 && !otherTicket.field && otherTicket.minted === 0,
        JSON.stringify({ base, overlay, notBuiltIn, noStore, status, noTicket, otherTicket }));
      ck('SV-gesture-send-fails: a send that throws ends the grant it was about to carry (none stays live) and the call ends unavailable', sendFails.minted === 1 && sendFails.live === 0 && sendFails.code === 'unavailable', JSON.stringify(sendFails));
      // the broker alone also leaves no ticket waiting, minted or not (the store it was not given excepted: it cannot drop that one)
      const layers = [base, overlay, notBuiltIn, sendFails, status, otherTicket].map(x => x.waiting);
      ck('SV-gesture-broker-drops: after each broker call no ticket of its store is left waiting (minted, refused, an overlay page, a plugin not built in, a failed send, another consumer\'s ticket)',
        layers.every(x => x === 0), layers.join());
    }
    {
      // An end that comes after the press but before the mint (the call waits on the provider's start, or on the vault read) leaves the invoke with
      // no grant. Each end of the store: the window closing, a revoke, endAll, endHolder, a reset of either plugin; a third plugin's ends touch nothing.
      type Rig = ReturnType<typeof gestureRig>;
      const ends: [string, (r: Rig, extra: Promise<unknown>[]) => void][] = [
        ['none', () => {}],
        ['window', r => r.grants.forgetConsumer(CLIENT)],
        ['revoke', (r, extra) => { extra.push(r.call(echo('rv', 'revoke'))); }],
        ['all', r => r.grants.endAll()],
        ['holder', r => r.grants.endHolder(ECHO)],
        ['resetC', r => r.grants.forgetPlugin(CLIENT)],
        ['resetH', r => r.grants.forgetPlugin(ECHO)],
        // another plugin's reset or AI settings change touches no ticket of this pair (the ticket names its holder from the press on)
        ['thirdReset', r => r.grants.forgetPlugin('dev.evecyno.test.third')],
        ['thirdHolder', r => r.grants.endHolder('dev.evecyno.test.third')],
      ];
      const out: string[] = [];
      for (const wait of ['start', 'vault'] as const) {
        for (const [name, end] of ends) {
          const r = gestureRig({ characters: wait === 'vault' ? 'all' : 'none' });
          r.credits.grant(CLIENT);
          if (wait === 'start') r.holdStart(); else r.holdVault();
          const p = r.call(echo('m1', 'grant'));
          await until(() => (wait === 'start' ? r.act.count === 1 : r.reads.n === 1));
          const extra: Promise<unknown>[] = [];
          end(r, extra);
          if (name === 'revoke' && wait === 'start') await until(() => r.act.count === 2); // the revoke's own call has passed its endPair
          r.vaultGate.open(); r.startGate.open();
          await until(() => r.sent.length === 1 + extra.length);
          const i = r.sent.findIndex(m => m.data.params?.text === 'm1');
          const g = r.gestureOf(i);
          if (typeof g === 'string') minted.push(g);
          r.sent.forEach((_, k) => r.reply(k, 'ok'));
          await within(settle(p)); await Promise.all(extra.map(x => within(settle(x))));
          out.push(`${wait}:${name}=${typeof g === 'string' && TOKEN.test(g) ? 'grant' : 'none'}`);
        }
      }
      const want = ['start', 'vault'].flatMap(w => ends.map(([n]) => `${w}:${n}=${n === 'none' || n.startsWith('third') ? 'grant' : 'none'}`)).join();
      ck('SV-gesture-end-in-flight: an end while the call waits on the provider\'s start or on the vault read (window closed, revoke, endAll, endHolder, a reset of the consumer or the provider) leaves the invoke with no gesture; with no end, or an end of a third plugin, it carries one',
        out.join() === want, out.join());
    }
    {
      // A grant-carrying call that fails after the send (the provider answers an error, the deadline passes, the provider goes) ends exactly the
      // grant it minted; another consumer's grant to the same provider lives on
      const out: string[] = [];
      for (const how of ['error', 'timeout', 'gone'] as const) {
        const r = gestureRig();
        const other = mintFor(r.grants, 'p.other', ECHO); minted.push(other);
        r.credits.grant(CLIENT);
        const p = r.call(echo('f', 'grant'));
        await until(() => r.sent.length === 1);
        const g = r.gestureOf(0);
        if (typeof g === 'string') minted.push(g);
        const callId = r.sent[0]?.data.callId ?? '';
        if (how === 'error') r.broker.result(ECHO, { callId, error: { code: 'bad_params', message: 'no' } });
        else if (how === 'timeout') r.c.advance(30_000);
        else r.broker.providerGone(ECHO);
        const rep = await within(settle(p));
        const code = rep.ok ? (rep.v as { error?: { code: string } }).error?.code ?? 'ok' : rep.code;
        const mine = typeof g === 'string' ? r.grants.spend(ECHO, g) : { ok: false as const, why: 'none' };
        const theirs = r.grants.spend(ECHO, other);
        out.push(`${how}:${code}:${mine.ok ? 'live' : mine.why}:${theirs.ok ? 'live' : theirs.why}`);
      }
      ck('SV-gesture-reply-fails: a grant-carrying call that fails after the send (an error reply, the deadline, the provider gone) ends its own grant (`ended`) and no other',
        out.join() === 'error:bad_params:ended:live,timeout:timeout:ended:live,gone:unavailable:ended:live', out.join());
    }
    {
      // A built-in `toolsCall` on Fit's interface logs `service: fit tool=<name> status=<s> class=<c> ms=<n>`: names, status, class and a time, never the
      // arguments or the result. A name outside the safe pattern logs `other`. A consumer that is not built in, and other methods, log nothing.
      const run = async (o: { builtIn?: (id: string) => boolean; firstParty?: (id: string) => boolean; iface?: string; method?: string; tool?: unknown; result?: unknown; fail?: boolean }): Promise<string[]> => {
        const logs: string[] = [];
        const r = gestureRig({ log: l => logs.push(l), ...(o.builtIn ? { builtIn: o.builtIn } : {}), ...(o.firstParty ? { firstParty: o.firstParty } : {}) });
        const p = r.call({ interface: o.iface ?? FIT_IF, method: o.method ?? 'toolsCall', params: { tool: o.tool ?? 'fit_evaluate', args: { fitRef: 'ARG-SENTINEL-1' } } });
        await until(() => r.sent.length === 1);
        const m = r.sent[0]!;
        if (o.fail) r.broker.result(ECHO, { callId: m.data.callId, error: { code: 'bad_params', message: 'boom' } });
        else r.broker.result(ECHO, { callId: m.data.callId, result: o.result ?? { status: 'ok', class: 'library', data: { x: 'RESULT-SENTINEL-2' } } });
        await p;
        return logs;
      };
      const ok1 = await run({});
      const bad = await run({ tool: 'Evil Name; DROP' });
      const longName = await run({ tool: 'a'.repeat(65) });
      const nonFit = await run({ builtIn: id => id === ECHO });
      const otherM = await run({ iface: MAP_IF, method: 'route' });
      const failed = await run({ fail: true });
      const ind = await run({ iface: IND_IF, tool: 'industry_plan', result: { status: 'ok', class: 'library', data: { x: 'RESULT-SENTINEL-2' } } });
      const indBad = await run({ iface: IND_IF, tool: 'Evil Name', fail: true });
      const indNon = await run({ iface: IND_IF, builtIn: id => id === ECHO });
      // Industry installs from the index as first party, never from a bundled root. Only the consumer is built in here.
      const consumerOnly = (id: string): boolean => id === CLIENT;
      const indFp = await run({ iface: IND_IF, tool: 'industry_plan', builtIn: consumerOnly, firstParty: id => id === ECHO });
      const indNeither = await run({ iface: IND_IF, builtIn: consumerOnly, firstParty: () => false });
      const indNoOpt = await run({ iface: IND_IF, builtIn: consumerOnly });
      const indFpConsumer = await run({ iface: IND_IF, builtIn: id => id === ECHO, firstParty: () => true });
      const fitFp = await run({ builtIn: consumerOnly, firstParty: id => id === ECHO });
      const shape = /^service: fit tool=fit_evaluate status=ok class=library ms=\d+$/;
      ck('SV-log-fit: a built-in toolsCall logs one line with the tool name, status, class and ms', ok1.length === 1 && shape.test(ok1[0]!), ok1.join(' | '));
      ck('SV-log-fit-other: a name outside the safe pattern (a space, a capital, 65 characters) logs `other`, never the text', bad.length === 1 && /^service: fit tool=other status=ok /.test(bad[0]!) && !bad[0]!.includes('Evil')
        && longName.length === 1 && /tool=other /.test(longName[0]!), `${bad.join()} | ${longName.join()}`);
      ck('SV-log-fit-no-payload: neither the arguments nor the result reach the line', ![...ok1, ...bad, ...failed].some(l => /SENTINEL|fitRef|"|\{/.test(l)), [...ok1, ...bad, ...failed].join(' | '));
      ck('SV-log-fit-failed: a failed call logs the error code and no status', failed.length === 1 && /^service: fit tool=fit_evaluate code=bad_params ms=\d+$/.test(failed[0]!), failed.join(' | '));
      ck('SV-log-industry: a built-in industry toolsCall logs `service: industry tool=<name> status=<s> class=<c> ms=<n>`, a failure the code, no payload; a non-built-in consumer logs nothing',
        ind.length === 1 && /^service: industry tool=industry_plan status=ok class=library ms=\d+$/.test(ind[0]!) && indBad.length === 1 && /^service: industry tool=other code=bad_params ms=\d+$/.test(indBad[0]!)
        && indNon.length === 0 && ![...ind, ...indBad].some(l => /SENTINEL|fitRef|"|\{/.test(l)), `${ind.join()} | ${indBad.join()} | ${indNon.join()}`);
      ck('SV-log-industry-first-party: a built-in consumer calling a first-party (not built-in) Industry provider logs the line, by name only',
        indFp.length === 1 && /^service: industry tool=industry_plan status=ok class=library ms=\d+$/.test(indFp[0]!) && !indFp.some(l => /SENTINEL|fitRef|"|\{/.test(l)), indFp.join(' | '));
      ck('SV-log-industry-neither: a provider neither built in nor first party, the first-party option absent, or a first-party consumer that is not built in log nothing; Fit keeps the built-in provider rule',
        indNeither.length === 0 && indNoOpt.length === 0 && indFpConsumer.length === 0 && fitFp.length === 0, `${indNeither.join()} | ${indNoOpt.join()} | ${indFpConsumer.join()} | ${fitFp.join()}`);
      ck('SV-log-fit-silent: a consumer that is not built in, and a method other than toolsCall, log nothing', nonFit.length === 0 && otherM.length === 0, `${nonFit.join()} | ${otherM.join()}`);
    }
    {
      // The grant is bound to Fit's Ask and Reply to AI Chat. A grant act on AI Chat calling Fit's interface, on Fit's askStatus, on Intel calling
      // the map spends no credit and carries no grant (the call itself goes through); askReply carries one.
      const cases: [string, string, string][] = [['fit-toolsCall', FIT_IF, 'toolsCall'], ['aichat-askStatus', AICHAT, 'askStatus'], ['map-route', MAP_IF, 'route'], ['aichat-askReply', AICHAT, 'askReply']];
      const out: string[] = [];
      for (const [name, iface, method] of cases) {
        const r = gestureRig();
        r.credits.grant(CLIENT);
        const p = r.call({ interface: iface, method, params: { text: 'b' }, gesture: 'grant' });
        await until(() => r.sent.length === 1);
        const g = r.gestureOf(0);
        if (typeof g === 'string') minted.push(g);
        r.reply(0, 'b');
        const rep = await p;
        out.push(`${name}:${typeof g === 'string' && TOKEN.test(g) ? 'grant' : 'none'}:${rep.error ? rep.error.code : 'ok'}:${r.credits.has(CLIENT) ? 'credit' : 'spent'}`);
      }
      ck('SV-gesture-bound-methods: only askStart and askReply on AI Chat\'s interface carry a grant; Fit\'s interface, askStatus and the map get none and spend no credit',
        out.join() === 'fit-toolsCall:none:ok:credit,aichat-askStatus:none:ok:credit,map-route:none:ok:credit,aichat-askReply:grant:ok:spent', out.join());
    }
    {
      // Fit's Cancel (a revoke) whose vault read is slow, then a new Ask: the Ask's grant is minted and delivered first; when the revoke reaches
      // the broker it ends only what an older act made, so the new Ask's grant stays live. The same for a grant act made with no press. And with both
      // waiting on the vault, the Ask's ticket survives.
      const lives: string[] = [];
      for (const first of ['revoke', 'grant'] as const) {
        const r = gestureRig();
        r.holdVault();
        const rv = r.call(echo('first', first), undefined, 'all'); // no credit yet: a `grant` here is an act without a press
        await until(() => r.reads.n === 1);
        r.credits.grant(CLIENT);
        const ask = r.call(echo('ask', 'grant'), undefined, 'none');
        await until(() => r.sent.length === 1);
        const g = r.gestureOf(0);
        if (typeof g === 'string') minted.push(g);
        r.reply(0, 'ask'); await within(settle(ask));
        r.vaultGate.open();
        await until(() => r.sent.length === 2);
        r.reply(1, 'first'); await within(settle(rv));
        const live = typeof g === 'string' ? r.grants.spend(ECHO, g) : { ok: false as const, why: 'none' };
        if (live.ok) live.release();
        lives.push(`${first}:${typeof g === 'string' && TOKEN.test(g) ? (live.ok ? 'live' : live.why) : 'none'}`);
      }
      const q = gestureRig({ characters: 'all' });
      q.holdVault();
      const rv2 = q.call(echo('cancel', 'revoke'));
      await until(() => q.reads.n === 1);
      q.credits.grant(CLIENT);
      const ask2 = q.call(echo('ask', 'grant'));
      await until(() => q.reads.n === 2);
      q.vaultGate.open();
      await until(() => q.sent.length === 2);
      const i = q.sent.findIndex(m => m.data.params?.text === 'ask');
      const g2 = q.gestureOf(i);
      if (typeof g2 === 'string') minted.push(g2);
      q.sent.forEach((_, k) => q.reply(k, 'ok'));
      await within(settle(ask2)); await within(settle(rv2));
      ck('SV-gesture-act-order: a revoke (or a grant act with no press) made before a new Ask but reaching the broker after it leaves the Ask\'s grant live, and the Ask\'s ticket too when both wait on the vault',
        lives.join() === 'revoke:live,grant:live' && typeof g2 === 'string' && TOKEN.test(g2), JSON.stringify({ lives, g2: typeof g2 }));
    }
    {
      // A grant minted through the broker pays for the holder's turns per ask (GestureGrants.useTurns, AiSettingsStore.askTurnsOf in the product),
      // read once at the mint: a change of the setting applies to the next grant, never to a live one.
      const ask = async (r: ReturnType<typeof gestureRig>, text: string): Promise<string> => {
        r.credits.grant(CLIENT);
        const n0 = r.sent.length;
        const p = r.call(echo(text, 'grant'));
        await until(() => r.sent.length === n0 + 1);
        const g = r.gestureOf(n0);
        r.reply(n0, text); await within(settle(p));
        if (typeof g !== 'string' || !TOKEN.test(g)) return ''; // no grant: every spend of it is refused `unknown`, and the check fails by its name
        minted.push(g);
        return g;
      };
      /** `n` spends of `g` by the holder, each released: 'ok' or the refusal. */
      const spendN = (r: ReturnType<typeof gestureRig>, g: string, n: number): string[] =>
        Array.from({ length: n }, () => { const x = r.grants.spend(ECHO, g); if (x.ok) { x.release(); return 'ok'; } return x.why; });
      const shape = (l: string[]): string => `${l.filter(x => x === 'ok').length} ok, then ${l.filter(x => x !== 'ok').join('/') || 'none'}`;
      {
        const r = gestureRig();
        const asked: string[] = [];
        r.grants.useTurns(id => { asked.push(id); return 6; });
        const g = await ask(r, 'six');
        const l = spendN(r, g, 8);
        ck('GG-turns-6: with the holder\'s turns at 6 a grant pays for 6 turns, the 7th spend and a replay are refused `spent`; the getter is asked once, for the holder (the provider), at the mint',
          shape(l) === '6 ok, then spent/spent' && asked.join() === ECHO, `${shape(l)} asked ${asked.join()}`);
      }
      {
        const r = gestureRig();
        r.grants.useTurns(id => (id === ECHO ? 16 : 6)); // the consumer's own number is never the one
        const g = await ask(r, 'sixteen');
        const l = spendN(r, g, 18);
        ck('GG-turns-16: with the holder\'s turns at 16 a grant pays for 16 turns and the 17th is refused `spent`', shape(l) === '16 ok, then spent/spent', shape(l));
      }
      {
        // up: minted at 16, the setting goes to 6 after 3 turns: the grant still pays its 16; the next ask's grant pays 6. Down: minted at 6, the setting goes
        // to 16: the 7th spend is still refused; the next grant pays 16. The getter is never asked at a spend.
        const r = gestureRig();
        let v = 16, calls = 0;
        r.grants.useTurns(() => { calls++; return v; });
        const a = await ask(r, 'a');
        const first = spendN(r, a, 3);
        v = 6;
        const rest = spendN(r, a, 15);
        const callsAfterSpends = calls;
        const b = await ask(r, 'b'); // the next ask (its credited call also ends the pair's older grant)
        const nextAsk = spendN(r, b, 7);
        const d = gestureRig();
        let w = 6;
        d.grants.useTurns(() => w);
        const c = await ask(d, 'c');
        w = 16;
        const down = spendN(d, c, 8);
        const e = await ask(d, 'e');
        const nextUp = spendN(d, e, 17);
        ck('GG-turns-fixed-at-mint: a grant keeps the turns it was minted with when the setting changes after the mint (16 then 6: 16 turns; 6 then 16: 6 turns); the next grant takes the new number; no spend asks the getter',
          shape([...first, ...rest]) === '16 ok, then spent/spent' && callsAfterSpends === 1 && calls === 2 && shape(nextAsk) === '6 ok, then spent'
            && shape(down) === '6 ok, then spent/spent' && shape(nextUp) === '16 ok, then spent', JSON.stringify([shape([...first, ...rest]), callsAfterSpends, calls, shape(nextAsk), shape(down), shape(nextUp)]));
      }
      {
        // a value that is not a whole number 1 to 30, and a getter that throws: 12 (never 0, never more)
        const bad: [string, () => number][] = [['31', () => 31], ['0', () => 0], ['-6', () => -6], ['6.5', () => 6.5], ['NaN', () => NaN], ['Infinity', () => Infinity],
          ['"6"', () => '6' as unknown as number], ['null', () => null as unknown as number], ['throws', () => { throw new Error('settings gone'); }]];
        const out: string[] = [];
        for (const [name, f] of bad) {
          const r = gestureRig();
          r.grants.useTurns(f);
          const g = await ask(r, name);
          out.push(`${name}:${shape(spendN(r, g, 13))}`);
        }
        ck('GG-turns-bad-value: a getter that gives 31 (was 99), 0, -6, 6.5, NaN, Infinity, "6" or null, or throws, counts as 12 (12 turns, the 13th refused `spent`)',
          out.every(x => x.endsWith(':12 ok, then spent')), out.join(' | '));
      }
    }
  } finally { console.log = real.log; console.warn = real.warn; console.error = real.error; }
  for (const [label, ok, extra] of results) check(label, ok, extra);
  check('SV-gesture-no-waiting-ticket: each time a call settled, no ticket of its store was left waiting (minted or dropped, never kept)', waitingAfter.length >= 30 && waitingAfter.every(x => x === 0),
    `${waitingAfter.length} calls, waiting ${waitingAfter.filter(x => x !== 0).join() || 'none'}`);
  check('SV-gesture-no-log: no console line during these calls holds a minted token or any ug_ token', minted.length >= 7 && !lines.some(l => /ug_[0-9a-f]{8}/.test(l) || minted.some(m => l.includes(m))), `${lines.length} line(s), ${minted.length} minted: ${lines.join(' | ').slice(0, 400)}`);
}

// SV-egress (API 1.33.0): the host attests with every call whether the consumer could send what it gets out of the app, and by which declared
// paths (`egress`, sorted): network (a required or optional origin), services (an interface consumed that the called provider does not serve), provides (it serves
// interfaces itself), ai, account; in-game chat is no path (2026-12-07). Read from the consumer's declared manifest, not its grant. The call runs the real Dispatcher and services.call to ECHO's MAP_IF.
const OTHER = 'dev.evecyno.test.other', OTHER_IF = 'test.other';
const otherProvider = (): ManifestV1 => parseManifest({
  id: OTHER, name: 'Other', version: '1.0.0', engines: { 'eve-cyno-api': '^1.0' }, main: 'index.html',
  contributes: { services: [{ id: OTHER_IF, version: '1.0.0', methods: { ping: anyObject } }] },
});
/** A consumer that calls ECHO's MAP_IF, with `perms` added to its permissions and `provides` its own interfaces. */
const egressClient = (perms: Record<string, unknown> = {}, provides: string[] = []): ManifestV1 => parseManifest({
  id: CLIENT, name: 'Echo client', version: '1.0.0', engines: { 'eve-cyno-api': '^1.17' }, main: 'index.html',
  permissions: { ...perms, services: { [MAP_IF]: '^1', ...((perms.services as Record<string, string> | undefined) ?? {}) } },
  ...(provides.length ? { contributes: { services: provides.map(id => ({ id, version: '1.0.0', methods: { ping: anyObject } })) } } : {}),
});
type EgressData = { canSendOut?: unknown; egress?: unknown };
async function egressOfCall(consumer: ManifestV1, extraGrant: Granted['services'] = {}): Promise<EgressData | undefined> {
  const c = clock();
  const sent: Msg[] = [];
  const broker = new ServiceBroker({ now: c.now, schedule: c.schedule, builtIn: () => true, activate: async () => ({ send: m => { sent.push(m as Msg); } }) });
  broker.addProvider(askProvider());
  broker.addProvider(otherProvider());
  const d = new Dispatcher({ now: c.now });
  registerCoreMethods(d, {
    testBuild: false, onReport: () => {}, cynodEvents: new EventEmitter(), userData: svUserData, services: broker, mainCredits: () => new GestureCredits(c.now), builtIn: () => true,
    contributions: new Contributions({ storage: m => storageFor(svUserData, m, emptyGranted()) }),
  });
  const cy = { call: async <T>(): Promise<T> => [] as T };
  // the grant holds only the called interface (and `extraGrant`): no network, no optional item granted, so a path read from the grant would not show
  const g: Granted = { ...emptyGranted(), services: { [MAP_IF]: { range: '^1', provider: ECHO }, ...extraGrant } };
  const p = settle(d.dispatch({ manifest: consumer, granted: g, cynod: cy, emit: () => {} }, { id: 1, method: 'services.call', params: { interface: MAP_IF, method: 'route', params: {} } }));
  await until(() => sent.length === 1);
  const m = sent[0];
  if (m) broker.result(ECHO, { callId: m.data.callId, result: {} });
  await within(p);
  return m?.data as unknown as EgressData | undefined;
}
async function egressChecks(): Promise<void> {
  const NET = 'https://example.org';
  const cases: [string, ManifestV1, Granted['services'], boolean, string[]][] = [
    ['none: consumes only the called provider, no network, ai, account or service of its own', egressClient(), {}, false, []],
    ['network alone (required origin)', egressClient({ network: [NET] }), {}, true, ['network']],
    ['optional-only network (declared, not granted, still counts)', egressClient({ optional: { network: [NET] } }), {}, true, ['network']],
    ['ai alone', egressClient({ ai: true }), {}, true, ['ai']],
    ['account alone', egressClient({ account: true }), {}, true, ['account']],
    ['provides alone (contributes.services of its own)', egressClient({}, ['test.mine']), {}, true, ['provides']],
    ['services from the called provider only (two of its interfaces): not egress', egressClient({ services: { [FIT_IF]: '^1' } }), { [FIT_IF]: { range: '^1', provider: ECHO } }, false, []],
    ['services from another provider: egress', egressClient({ services: { [OTHER_IF]: '^1' } }), { [OTHER_IF]: { range: '^1', provider: OTHER } }, true, ['services']],
    // 2026-12-07: the in-game chat permission (`logs: ['chatlogs']`) is no path, nor are game logs, clipboard and files
    ['chat alone (in-game chat, HT-M1): no path', egressClient({ logs: ['chatlogs'] }), {}, false, []],
    ['characters, game logs, clipboard and files: no path', egressClient({ characters: 'all', logs: ['gamelogs'], clipboard: ['read'], files: true }), {}, false, []],
    ['every path at once, sorted', egressClient({ network: [NET], ai: true, account: true, logs: ['chatlogs'], services: { [OTHER_IF]: '^1' } }, ['test.mine']),
      { [OTHER_IF]: { range: '^1', provider: OTHER } }, true, ['account', 'ai', 'network', 'provides', 'services']],
  ];
  for (const [label, consumer, extra, can, paths] of cases) {
    const d = await egressOfCall(consumer, extra);
    check(`SV-egress (${label}): the invoke carries canSendOut ${can} and egress ${JSON.stringify(paths)}`,
      d !== undefined && d.canSendOut === can && JSON.stringify(d.egress) === JSON.stringify(paths), JSON.stringify({ invoked: d !== undefined, canSendOut: d?.canSendOut ?? null, egress: d?.egress ?? null }));
  }
  // SV-egress-images (API 1.34.0, 2026-12-08): `images.typeIcon` is host egress to Fenris Creations' image server, not a plugin
  // way out. Every plugin can call it (ALWAYS_GRANTED, so also with an empty grant), and a manifest with no network still attests egress [].
  const bare = parseManifest({ id: 'dev.evecyno.test.bare', name: 'Bare', version: '1.0.0', engines: { 'eve-cyno-api': '^1.33' }, main: 'index.html' });
  const local = egressClient({ characters: 'all', esi: ['esi-skills.read_skills.v1'], clipboard: ['read'], files: true, optional: { notifications: true } });
  const noNet: [string, ManifestV1][] = [['no permissions at all', bare], ['consumes the called provider only', egressClient()], ['characters, esi, clipboard, files, optional notifications', local]];
  const asked = noNet.map(([label, m]) => `${label}: ${JSON.stringify(egressOf(m, () => false))}/${JSON.stringify(egressOf(m, iface => iface === MAP_IF))}`);
  check('SV-egress-images: a plugin with an empty grant has the `images` namespace (it can call images.typeIcon)',
    ALWAYS_GRANTED.includes('images') && grantedNamespaces(emptyGranted()).includes('images'), JSON.stringify(grantedNamespaces(emptyGranted())));
  check('SV-egress-images: egressOf of a manifest with no network stays [] although it can call images.typeIcon (the icon fetch is no path)',
    noNet.every(([, m]) => egressOf(m, iface => iface === MAP_IF).length === 0), asked.join(' | '));
}

async function main() {
  await gestureChecks();
  await egressChecks();
  {
    // The host attests the consumer's characters, built-in state and (API 1.32.0) first-party verdict with the call; nothing of the params can set them;
    // no attestation, no fields
    const { broker, sent } = setup();
    const p = settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'hi' }, 'main', { characterIds: [7, 9], builtIn: true, firstParty: false }));
    await until(() => sent.length === 1);
    const p2 = settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'hi' }, 'main', { characterIds: [], builtIn: false, firstParty: true }));
    await until(() => sent.length === 2);
    type Attested = { characterIds?: number[]; builtIn?: boolean; firstParty?: boolean; canSendOut?: boolean; egress?: string[]; params: unknown };
    const d = sent[0].data as unknown as Attested;
    const d2 = sent[1].data as unknown as Attested;
    check('S-H14-attested: both attests arrive as sent (characters, builtIn, firstParty)',
      JSON.stringify(d.characterIds) === '[7,9]' && d.builtIn === true && d.firstParty === false &&
      JSON.stringify(d2.characterIds) === '[]' && d2.builtIn === false && d2.firstParty === true, JSON.stringify([d, d2]));
    // API 1.33.0, fail closed: an attest without the consumer's manifest (`declared`) tells the provider every path, never "cannot send out"
    const ALL_FIVE = '["account","ai","network","provides","services"]';
    check('S-H14-egress-fail-closed: without `declared` the invoke fails closed (canSendOut true, egress every path)',
      d.canSendOut === true && JSON.stringify(d.egress) === ALL_FIVE && d2.canSendOut === true && JSON.stringify(d2.egress) === ALL_FIVE,
      JSON.stringify([{ canSendOut: d.canSendOut, egress: d.egress }, { canSendOut: d2.canSendOut, egress: d2.egress }]));
    broker.result(ECHO, { callId: sent[0].data.callId, result: { text: 'hi' } }); await p;
    broker.result(ECHO, { callId: sent[1].data.callId, result: { text: 'hi' } }); await p2;
    const plain = setup();
    const q = settle(plain.broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'hi' }));
    await until(() => plain.sent.length === 1);
    check('S-H14-absent-without-attest', !('characterIds' in plain.sent[0].data) && !('builtIn' in plain.sent[0].data) && !('firstParty' in plain.sent[0].data) &&
      !('canSendOut' in plain.sent[0].data) && !('egress' in plain.sent[0].data), JSON.stringify(plain.sent[0].data));
    plain.broker.result(ECHO, { callId: plain.sent[0].data.callId, result: { text: 'hi' } }); await q;
  }
  {
    const { broker, sent } = setup();
    const p = settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'hi' }));
    await until(() => sent.length === 1);
    broker.result(ECHO, { callId: sent[0].data.callId, result: { text: 'hi' } });
    const r = await p;
    check('S-ok', r.ok && JSON.stringify(r.v) === '{"text":"hi"}' && /^[0-9a-f]{32}$/.test(sent[0].data.callId) && sent[0].event === 'service.invoke', JSON.stringify(r));
  }
  {
    const { broker, act } = setup();
    const r = await settle(broker.call(CLIENT, { ...emptyGranted() }, 'test.echo', 'echo', { text: 'hi' }));
    const r2 = await settle(broker.call(CLIENT, granted(null), 'test.echo', 'echo', { text: 'hi' }));
    check('S-unconsented', codeOf(r) === 'not_permitted' && codeOf(r2) === 'not_permitted' && act.count === 0, `${codeOf(r)} ${codeOf(r2)}`);
    const other = await settle(broker.call(CLIENT, granted('dev.evecyno.other'), 'test.echo', 'echo', { text: 'hi' }));
    check('S-other-provider', codeOf(other) === 'not_permitted' && act.count === 0, codeOf(other));
    const proto = await settle(broker.call(CLIENT, emptyGranted(), '__proto__', 'echo', {}));
    check('S-proto-iface', codeOf(proto) === 'not_permitted');
  }
  {
    const { broker, act } = setup({ provider: echoManifest({ version: '2.0.0' }) });
    const r = await settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'hi' }));
    check('S-range', codeOf(r) === 'not_permitted' && act.count === 0 && Object.keys(broker.available(client, granted())).length === 0, codeOf(r));
    const ok = setup();
    check('S-available', JSON.stringify(ok.broker.available(client, granted())) === '{"test.echo":"1.0.0"}' && Object.keys(ok.broker.available(client, emptyGranted())).length === 0);
  }
  {
    const { broker, sent, act } = setup();
    const r = await settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 5 }));
    const r2 = await settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'x', extra: 1 }));
    const r3 = await settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'x'.repeat(201) }));
    check('S-bad-params', codeOf(r) === 'bad_params' && codeOf(r2) === 'bad_params' && codeOf(r3) === 'bad_params' && act.count === 0 && sent.length === 0, `${codeOf(r)} ${codeOf(r2)} ${codeOf(r3)}`);
    const nonJson = await settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: new Map([['a', 1]]) }));
    const date = await settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', new Date()));
    check('S-non-json', codeOf(nonJson) === 'bad_params' && codeOf(date) === 'bad_params' && act.count === 0, `${codeOf(nonJson)} ${codeOf(date)}`);
    const unknown = await settle(broker.call(CLIENT, granted(), 'test.echo', 'nope', {}));
    const protoM = await settle(broker.call(CLIENT, granted(), 'test.echo', 'constructor', {}));
    check('S-unknown-method', codeOf(unknown) === 'not_found' && codeOf(protoM) === 'not_found' && act.count === 0, `${codeOf(unknown)} ${codeOf(protoM)}`);
  }
  {
    const { broker, act } = setup();
    const r = await settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'x'.repeat(300 * 1024) }));
    check('S-too-large', codeOf(r) === 'too_large' && act.count === 0, codeOf(r));
  }
  {
    const { broker, c, sent } = setup();
    const p = settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'hi' }));
    await until(() => sent.length === 1);
    c.advance(29_999);
    broker.result(ECHO, { callId: 'unrelated', result: { text: 'x' } }); // unknown callId: dropped
    c.advance(1);
    const r = await p;
    check('S-timeout', codeOf(r) === 'timeout', codeOf(r));
    let threw = false;
    try { broker.result(ECHO, { callId: sent[0].data.callId, result: { text: 'late' } }); } catch { threw = true; }
    await new Promise(r2 => setTimeout(r2, 50));
    check('S-late-reply', !threw && codeOf(r) === 'timeout');
  }
  {
    const { broker, sent } = setup();
    const p = settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'hi' }));
    await until(() => sent.length === 1);
    broker.providerGone(ECHO);
    const r = await p;
    const again = setup();
    const p2 = settle(again.broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'hi' }));
    await until(() => again.sent.length === 1);
    again.broker.removeProvider(ECHO);
    const r2 = await p2;
    const r3 = await settle(again.broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'hi' }));
    check('S-crash', codeOf(r) === 'unavailable' && codeOf(r2) === 'unavailable' && codeOf(r3) === 'not_permitted', `${codeOf(r)} ${codeOf(r2)} ${codeOf(r3)}`);
    const dead = setup({ activateFails: true });
    const r4 = await settle(dead.broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'hi' }));
    check('S-activate-fails', codeOf(r4) === 'unavailable', codeOf(r4));
  }
  {
    const { broker, sent } = setup();
    const calls = Array.from({ length: 8 }, (_, i) => settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: `c${i}` })));
    await until(() => sent.length === 8);
    const ninth = await settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'c8' }));
    for (const m of sent) broker.result(ECHO, { callId: m.data.callId, result: { text: m.data.params.text! } });
    const done = await Promise.all(calls);
    const after = settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'again' }));
    await until(() => sent.length === 9);
    broker.result(ECHO, { callId: sent[8].data.callId, result: { text: 'again' } });
    check('S-inflight', codeOf(ninth) === 'rate_limited' && done.every(r => r.ok) && (await after).ok, codeOf(ninth));
  }
  {
    const { broker, c, sent } = setup({ limits: { maxInFlight: 100 } });
    // 20 calls in one fake millisecond, one after another: the pair's bucket is empty for the 21st.
    for (let i = 0; i < 20; i++) {
      const p = settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'r' }));
      await until(() => sent.length === i + 1);
      broker.result(ECHO, { callId: sent[i].data.callId, result: { text: 'r' } });
      if (!(await p).ok) { suite.count(false); console.log(`FAIL S-rate: call ${i} refused`); }
    }
    const over = await settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'r' }));
    c.advance(100); // 20 per second: two tokens back
    const back = settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'r' }));
    await until(() => sent.length === 21);
    broker.result(ECHO, { callId: sent[20].data.callId, result: { text: 'r' } });
    check('S-rate', codeOf(over) === 'rate_limited' && (await back).ok, codeOf(over));
  }
  {
    const { broker, sent } = setup();
    const p = settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'hi' }));
    await until(() => sent.length === 1);
    broker.result(ECHO, { callId: sent[0].data.callId, result: { text: 'SECRET-VALUE', extra: 'SECRET-VALUE' } });
    const r = await p;
    check('S-bad-result', codeOf(r) === 'internal' && !JSON.stringify(r).includes('SECRET-VALUE'), JSON.stringify(r));
    const q = setup();
    const p2 = settle(q.broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'hi' }));
    await until(() => q.sent.length === 1);
    q.broker.result(ECHO, { callId: q.sent[0].data.callId, result: { text: new Map() } as unknown });
    check('S-bad-result-nonjson', codeOf(await p2) === 'internal');
  }
  {
    const { broker, sent } = setup();
    const p = settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'hi' }));
    await until(() => sent.length === 1);
    broker.result('dev.evecyno.intruder', { callId: sent[0].data.callId, result: { text: 'forged' } });
    await new Promise(r => setTimeout(r, 50));
    let settled = false;
    void p.then(() => { settled = true; });
    await new Promise(r => setTimeout(r, 20));
    const pendingStill = !settled;
    broker.result(ECHO, { callId: sent[0].data.callId, result: { text: 'real' } });
    const r = await p;
    check('S-foreign-callid', pendingStill && r.ok && (r as { v: { text: string } }).v.text === 'real');
    const b = setup();
    const pb = settle(b.broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'hi' }));
    await until(() => b.sent.length === 1);
    const busyDuring = b.broker.busy(CLIENT) && b.broker.busy(ECHO) && !b.broker.busy('dev.evecyno.other');
    b.broker.result(ECHO, { callId: b.sent[0].data.callId, result: { text: 'x' } });
    await pb;
    check('S-busy', busyDuring && !b.broker.busy(CLIENT) && !b.broker.busy(ECHO));
  }
  {
    const { broker } = setup();
    let code = 'none';
    try { broker.addProvider(echoManifest({ id: 'dev.evecyno.test.echo2' })); } catch (e) { code = (e as { code?: string }).code ?? 'other'; }
    check('S-conflict', code === 'service_conflict', code);
    broker.addProvider(echoManifest()); // the same plugin again (reload, update) replaces itself
    check('S-reinstall-same-id', JSON.stringify(broker.available(client, granted())) === '{"test.echo":"1.0.0"}');
    check('S-providers-for', JSON.stringify(broker.providersFor(client)) === '{"test.echo":{"pluginId":"dev.evecyno.test.echo","hosts":[]}}');
    // A provider's hosts are its whole reach, the required origins and then the optional ones (an optional origin may be on at any time),
    // so a consumer's service line may overstate what the provider reaches, never understate it ("can reach no servers" for an all-optional provider).
    const prov = (network: string[] | undefined, optional: string[]): ManifestV1 => parseManifest({ id: ECHO, name: 'Echo', version: '1.0.0', engines: { 'eve-cyno-api': '^1.17' }, main: 'index.html',
      permissions: { ...(network ? { network } : {}), optional: { network: optional } }, contributes: { services: [{ id: 'test.echo', version: '1.0.0', methods: { open: { params: { type: 'object' }, result: { type: 'object' } } } }] } });
    broker.addProvider(prov(['https://a.example'], ['https://b.example']));
    const mixed = broker.providersFor(client)['test.echo']?.hosts ?? [];
    broker.addProvider(prov(undefined, ['https://b.example']));
    const only = broker.providersFor(client);
    const line = permLines(granted(), { background: false, provides: false, providers: only, providerNames: () => 'Echo', characterCount: () => 0, wasm: false }).find(l => l.kind === 'services');
    check('S-providers-optional-hosts: the provider\'s hosts are its required and optional origins; an all-optional provider is named with its origin, not "no servers"',
      JSON.stringify(mixed) === '["https://a.example","https://b.example"]' && JSON.stringify(only['test.echo']?.hosts) === '["https://b.example"]'
        && line?.detail === 'Echo can reach b.example, and sees what the plugin sends it.' && JSON.stringify(line.mono) === '["b.example"]', JSON.stringify([mixed, only, line]));
    // An http origin keeps its scheme and port, so it never reads as an https host.
    broker.addProvider(parseManifest({ id: ECHO, name: 'Echo', version: '1.0.0', engines: { 'eve-cyno-api': '^1.36' }, main: 'index.html',
      permissions: { network: ['http://nas:5000', 'https://c.example:8443'], optional: { localNetwork: true } }, contributes: { services: [{ id: 'test.echo', version: '1.0.0', methods: { open: { params: { type: 'object' }, result: { type: 'object' } } } }] } }));
    const lanProv = broker.providersFor(client);
    const lanLine = permLines(granted(), { background: false, provides: false, providers: lanProv, providerNames: () => 'Echo', characterCount: () => 0, wasm: false }).find(l => l.kind === 'services');
    check('S-providers-http-origin: a provider\'s http origin is shown with its scheme and port',
      JSON.stringify(lanProv['test.echo']?.hosts) === '["http://nas:5000","https://c.example:8443"]' && lanLine?.detail === 'Echo can reach http://nas:5000, c.example:8443, and sees what the plugin sends it.'
        && JSON.stringify(lanLine.mono) === '["http://nas:5000","c.example:8443"]', JSON.stringify([lanProv, lanLine]));
    broker.addProvider(echoManifest());
    broker.removeProvider(ECHO);
    broker.addProvider(echoManifest({ id: 'dev.evecyno.test.echo2' })); // a different provider after uninstall: needs new consent
    check('S-new-provider-needs-consent', Object.keys(broker.available(client, granted())).length === 0 &&
      JSON.stringify(broker.available(client, granted('dev.evecyno.test.echo2'))) === '{"test.echo":"1.0.0"}');
  }
  {
    const { broker, sent } = setup();
    // The params carry a forged `consumer` (the schema admits it); the provider sees the host's attestation next to it.
    const p = settle(broker.call(CLIENT, granted(), 'test.echo', 'open', { text: 'hi', consumer: 'dev.evil' }));
    await until(() => sent.length === 1);
    const m = sent[0];
    check('S-consumer-attested', m.data.consumer === CLIENT && (m.data.params as { consumer?: string }).consumer === 'dev.evil', JSON.stringify(m.data));
    broker.result(ECHO, { callId: m.data.callId, result: {} });
    await p;
  }
  {
    // Two consumers, eight calls each; the provider answers all sixteen at once. Result validation is per provider+consumer pair.
    const { broker, sent } = setup();
    const calls = ['dev.c1', 'dev.c2'].flatMap(c => Array.from({ length: 8 }, (_, i) => settle(broker.call(c, granted(), 'test.echo', 'echo', { text: `${c}-${i}` }))));
    await until(() => sent.length === 16);
    for (const m of sent) broker.result(ECHO, { callId: m.data.callId, result: { text: m.data.params.text! } });
    const rs = await Promise.all(calls);
    check('S-multi-consumer', sent.length === 16 && rs.every(r => r.ok), rs.map(codeOf).join(','));
  }
  {
    // The "service result refused" line names the reason in a fixed word, and nothing of the answer (a key of the answer can be a pilot's name).
    const lines: string[] = [];
    const warn = console.warn;
    console.warn = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
    const list = parseManifest({ id: ECHO, name: 'Echo', version: '1.0.0', engines: { 'eve-cyno-api': '^1.0' }, main: 'index.html', contributes: { services: [{ id: 'test.echo', version: '1.0.0', methods: {
      map: { params: { type: 'object' }, result: { type: 'object', additionalProperties: { type: 'integer' } } },
      uniq: { params: { type: 'object' }, result: { type: 'object', properties: { list: { type: 'array', uniqueItems: true } } } },
    } }] } });
    const { broker, sent } = setup({ provider: list });
    const answer = async (consumer: string, method: string, result: unknown) => {
      const n = sent.length;
      const p = settle(broker.call(consumer, granted(), 'test.echo', method, {}));
      await until(() => sent.length === n + 1);
      broker.result(ECHO, { callId: sent[n]!.data.callId, result });
      return p;
    };
    try {
      const r1 = await answer(CLIENT, 'map', { 'Pilot Secret': 'Hidden Value' });
      const r2 = await answer(CLIENT, 'map', { 'Pilot Secret': 'x'.repeat(300 * 1024) });
      check('S-refused-reason: the log names why an answer was refused (schema, too_large), the consumer gets the same words as before, and the log holds nothing of the answer',
        lines.join('|') === 'service result refused: test.echo.map (schema)|service result refused: test.echo.map (too_large)' && [r1, r2].every(r => !r.ok && r.code === 'internal' && r.message === 'service returned an invalid result'), lines.join('|'));
      // A hostile provider: an answer inside the size cap whose check never ends in time. It is cut off, its next answers to that consumer are refused at once, and another consumer is served.
      lines.length = 0;
      const burn = { list: Array.from({ length: 9000 }, (_, i) => ({ a: i })) };
      const h1 = await answer(CLIENT, 'uniq', burn);
      if (lines[0]?.endsWith('(starved)')) { lines.length = 0; await answer(CLIENT, 'uniq', burn); lines[0] = lines[0]!.replace('starved', 'check_budget'); } // a loaded machine: two of them open the breaker
      const h2 = await answer(CLIENT, 'uniq', { list: [1] });
      const other = await answer('dev.evecyno.test.other', 'uniq', { list: [1] });
      check('S-hostile-answer: an answer that burns its check is cut off and closes that provider and consumer pair only', !h1.ok && !h2.ok && other.ok
        && lines.join('|') === 'service result refused: test.echo.uniq (check_budget)|service result refused: test.echo.uniq (breaker)', lines.join('|'));
    } finally { console.warn = warn; resetValidatorBreakers(); }
  }
  {
    // One provider, two interfaces that both have a method `get`: the invoke names its interface.
    const two = parseManifest({
      id: ECHO, name: 'Two', version: '1.0.0', engines: { 'eve-cyno-api': '^1.0' }, main: 'index.html',
      contributes: { services: ['test.a', 'test.b'].map(id => ({ id, version: '1.0.0', methods: { get: { params: { type: 'object' }, result: { type: 'object', properties: { from: { type: 'string' } } } } } })) },
    });
    const { broker, sent } = setup({ provider: two });
    const g: Granted = { ...emptyGranted(), services: { 'test.a': { range: '^1', provider: ECHO }, 'test.b': { range: '^1', provider: ECHO } } };
    const pa = settle(broker.call(CLIENT, g, 'test.a', 'get', {}));
    const pb = settle(broker.call(CLIENT, g, 'test.b', 'get', {}));
    await until(() => sent.length === 2);
    for (const m of sent) broker.result(ECHO, { callId: m.data.callId, result: { from: m.data.iface } });
    const [ra, rb] = await Promise.all([pa, pb]);
    check('S-two-ifaces', sent.map(m => m.data.iface).sort().join() === 'test.a,test.b' && JSON.stringify((ra as { v: unknown }).v) === '{"from":"test.a"}' && JSON.stringify((rb as { v: unknown }).v) === '{"from":"test.b"}');
  }
  {
    // A consumer that reloads while it has calls pending: the new page starts with a fresh in-flight count.
    const { broker, sent } = setup();
    const old = Array.from({ length: 8 }, () => settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'old' })));
    await until(() => sent.length === 8);
    const full = await settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'x' }));
    broker.pageReloaded(CLIENT);
    const fresh = Array.from({ length: 8 }, () => settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'new' })));
    await until(() => sent.length === 16);
    for (const m of sent.slice(0, 8)) broker.result(ECHO, { callId: m.data.callId, result: { text: 'old' } });
    await Promise.all(old);
    const ninth = await settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'x' })); // the old calls' end must not have freed the new count
    for (const m of sent.slice(8)) broker.result(ECHO, { callId: m.data.callId, result: { text: 'new' } });
    check('S-reload-inflight', codeOf(full) === 'rate_limited' && (await Promise.all(fresh)).every(r => r.ok) && codeOf(ninth) === 'rate_limited', `${codeOf(full)} ${codeOf(ninth)}`);
  }
  {
    // A consumer reload ends the old page's calls at once (unavailable) and frees their slots: two new calls both succeed.
    const { broker, sent } = setup();
    const old = Array.from({ length: 8 }, () => settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'old' })));
    await until(() => sent.length === 8);
    broker.pageReloaded(CLIENT);
    const oldDone = await Promise.all(old);
    const fresh = [settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'a' })), settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'b' }))];
    await until(() => sent.length === 10);
    for (const m of sent) broker.result(ECHO, { callId: m.data.callId, result: { text: m.data.params.text! } }); // the old ids are dropped
    const rs = await Promise.all(fresh);
    check('S-reload-cancels', oldDone.every(r => codeOf(r) === 'unavailable') && rs.every(r => r.ok), `${oldDone.map(codeOf).join(',')} ${rs.map(codeOf).join(',')}`);
    // forgetConsumer (unload) does the same, and a call still starting when it happens is never sent.
    const u = setup({ activateMs: 1000 });
    const starting = settle(u.broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'x' }));
    await until(() => u.act.count === 1);
    u.broker.forgetConsumer(CLIENT);
    u.c.advance(1000);
    check('S-unload-cancels-unsent', codeOf(await starting) === 'unavailable' && u.sent.length === 0);
  }
  {
    // An overlay page that reloads or closes ends its own calls only, with `unavailable`, and frees their slots
    const { broker, sent, act } = setup();
    const g = granted();
    const mainCall = settle(broker.call(CLIENT, g, 'test.echo', 'echo', { text: 'main' }));
    const ov3 = settle(broker.call(CLIENT, g, 'test.echo', 'echo', { text: 'o3' }, 'overlay:3'));
    const ov4 = settle(broker.call(CLIENT, g, 'test.echo', 'echo', { text: 'o4' }, 'overlay:4'));
    await until(() => sent.length === 3);
    broker.pageGone(CLIENT, 'overlay:3');
    const r3 = await ov3;
    for (const m of sent) broker.result(ECHO, { callId: m.data.callId, result: { text: m.data.params.text! } }); // the ended call's id is dropped
    const rMain = await mainCall, r4 = await ov4;
    check('S-overlay-page-gone-ends-own-calls', codeOf(r3) === 'unavailable' && rMain.ok && r4.ok, `${codeOf(r3)} ${codeOf(rMain)} ${codeOf(r4)}`);
    // a call still validating or starting when its page goes is never sent
    const early = settle(broker.call(CLIENT, g, 'test.echo', 'echo', { text: 'x' }, 'overlay:9'));
    const before = act.count, nSent = sent.length;
    broker.pageGone(CLIENT, 'overlay:9');
    check('S-overlay-page-gone-unsent', codeOf(await early) === 'unavailable' && act.count === before && sent.length === nSent, `${act.count - before} activations`);
    // the slots of the ended calls are free again (8 in flight at most), and the page may call again after a reload
    const many = Array.from({ length: 8 }, () => settle(broker.call(CLIENT, g, 'test.echo', 'echo', { text: 'm' }, 'overlay:5')));
    await until(() => sent.length === nSent + 8);
    broker.pageGone(CLIENT, 'overlay:5');
    await Promise.all(many);
    const again = settle(broker.call(CLIENT, g, 'test.echo', 'echo', { text: 'again' }, 'overlay:5'));
    await until(() => sent.length === nSent + 9);
    broker.result(ECHO, { callId: sent[sent.length - 1].data.callId, result: { text: 'again' } });
    check('S-overlay-page-gone-frees-slots', (await Promise.all(many)).every(r => codeOf(r) === 'unavailable') && (await again).ok);
    broker.pageGone(CLIENT, 'overlay:77'); // an unknown page is a no-op
    // 'main' goes through pageReloaded
    const mc = settle(broker.call(CLIENT, g, 'test.echo', 'echo', { text: 'main2' }));
    await until(() => sent.length === nSent + 10);
    broker.pageGone(CLIENT, 'main');
    check('S-main-page-gone-is-reload', codeOf(await mc) === 'unavailable');
  }
  {
    // A call of a page that is gone (its params were still being validated) never starts the provider.
    const { broker, act, sent } = setup();
    const p = settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'x' }));
    broker.pageReloaded(CLIENT);
    check('S-old-page-no-start', codeOf(await p) === 'unavailable' && act.count === 0 && sent.length === 0, `${act.count} activations`);
    const q = settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'x' }));
    broker.forgetConsumer(CLIENT);
    check('S-unloaded-no-start', codeOf(await q) === 'unavailable' && act.count === 0);
  }
  {
    // A provider page that reloads: its pending calls end with `unavailable` at once.
    const { broker, sent } = setup();
    const p = settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'hi' }));
    await until(() => sent.length === 1);
    broker.pageReloaded(ECHO);
    check('S-provider-reload', codeOf(await p) === 'unavailable');
  }
  {
    // One deadline from the start of the call: 29 s of activation leaves 1 s for the reply.
    const { broker, c, sent, act } = setup({ activateMs: 29_000 });
    const p = settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'hi' }));
    await until(() => act.count === 1);
    c.advance(29_000);
    await until(() => sent.length === 1);
    c.advance(999);
    let early = false;
    void p.then(() => { early = true; });
    await new Promise(r => setTimeout(r, 20));
    c.advance(1);
    check('S-one-deadline', !early && codeOf(await p) === 'timeout');
  }
  {
    const { broker, act } = setup();
    const sparse = await settle(broker.call(CLIENT, granted(), 'test.echo', 'open', { list: [, 1] }));
    const proto = await settle(broker.call(CLIENT, granted(), 'test.echo', 'open', JSON.parse('{"__proto__":{"x":1}}')));
    // A huge payload is refused by size before it is walked: too_large, not bad_params.
    const huge = await settle(broker.call(CLIENT, granted(), 'test.echo', 'open', { text: 'x'.repeat(300 * 1024), m: new Map() }));
    check('S-json-edges', codeOf(sparse) === 'bad_params' && codeOf(proto) === 'bad_params' && codeOf(huge) === 'too_large' && act.count === 0, `${codeOf(sparse)} ${codeOf(proto)} ${codeOf(huge)}`);
  }
  {
    const { broker, sent } = setup();
    const run = async (error: { code: string; message: string }) => {
      const before = sent.length;
      const p = settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'hi' }));
      await until(() => sent.length === before + 1);
      broker.result(ECHO, { callId: sent[before].data.callId, error });
      return p;
    };
    const a = await run({ code: 'not_found', message: 'x'.repeat(500) });
    const b = await run({ code: 'timeout', message: 'pretend' });
    const c2 = await run({ code: 'not_permitted', message: 'pretend' });
    check('S-provider-errors', codeOf(a) === 'not_found' && (a as { message: string }).message.length === 200 && codeOf(b) === 'internal' && codeOf(c2) === 'internal', `${codeOf(a)} ${codeOf(b)} ${codeOf(c2)}`);
  }
  {
    // services.result is exempt from the per-plugin request bucket; any other method is not.
    const d = new Dispatcher({ now: () => 0 });
    d.register({ name: 'a.plain', feature: 'host', pick: () => ({}), run: async () => true });
    d.register({ name: 'a.exempt', feature: 'host', exemptRate: true, pick: () => ({}), run: async () => true });
    const ctx = { manifest: client, granted: emptyGranted(), cynod: { call: async () => undefined as never }, emit: () => {} };
    let plain = 0, exempt = 0;
    for (let i = 0; i < 300; i++) {
      if (!(await d.dispatch(ctx, { id: i, method: 'a.exempt' })).error) exempt++;
    }
    for (let i = 0; i < 300; i++) {
      if (!(await d.dispatch(ctx, { id: i, method: 'a.plain' })).error) plain++;
    }
    check('S-result-exempt-from-bucket', exempt === 300 && plain === 100, `${exempt} ${plain}`);
  }
  {
    // The exemption applies only after the namespace/grant check: an ungranted plugin gets the same replies, in the same order,
    // from an exempt method as from an unknown one (the first 100 not_permitted, then rate_limited).
    const d = new Dispatcher({ now: () => 0 });
    d.register({ name: 'a.exempt', feature: 'esi', exemptRate: true, pick: () => ({}), run: async () => true });
    const ctx = { manifest: client, granted: emptyGranted(), cynod: { call: async () => undefined as never }, emit: () => {} };
    const seq = async (method: string) => { const out: string[] = []; for (let i = 0; i < 150; i++) out.push(((await d.dispatch(ctx, { id: i, method })).error?.code ?? 'ok')); return out.join(); };
    const exempt = await seq('a.exempt');
    const d2 = new Dispatcher({ now: () => 0 });
    ctx.manifest = { ...client, id: 'dev.evecyno.other' } as typeof client;
    const unknownSeq = await (async () => { const out: string[] = []; for (let i = 0; i < 150; i++) out.push(((await d2.dispatch(ctx, { id: i, method: 'a.unknown' })).error?.code ?? 'ok')); return out.join(); })();
    check('S-result-exempt-after-grant', exempt === unknownSeq && exempt.includes('rate_limited') && exempt.startsWith('not_permitted'), exempt.slice(0, 60));
  }
  {
    // The shared pieces: one token-bucket helper and one JSON rule set (jsonvalue.ts), used by the dispatcher, the broker and storage.
    let t = 0;
    const b = new TokenBuckets(10, () => t);
    let first = 0;
    for (let i = 0; i < 30; i++) if (b.take('k')) first++;
    t += 500; // five tokens back
    let later = 0;
    for (let i = 0; i < 30; i++) if (b.take('k')) later++;
    b.take('other'); b.deleteWhere(k => k === 'other');
    check('S-token-bucket', first === 10 && later === 5 && b.size === 1, `${first} ${later} ${b.size}`);
    const sparse = [1, , 3]; // eslint-disable-line no-sparse-arrays
    const big = 1 << 30, ok = (v: unknown) => checkJson(v, big).ok;
    check('S-json-rules', ok({ a: [1, 'x', null, true] }) && !ok(JSON.parse('{"__proto__":1}')) && !ok(sparse) && !ok(new Date()) && !ok({ n: Infinity }) &&
      checkJson('x'.repeat(100), 50).ok === false && checkJson({ a: 1 }, 50).ok === true);
  }
  {
    // S-off (2026-11-12): a switched-off provider (the registry's `disabled`: by the user, its consent or a revocation; loader.ts setState) is not
    // listed: `available` leaves it out and a call gets the answer of no provider (`not_permitted`), starting nothing. Its registration stays: consent
    // (`providersFor`) and the interface conflict are as before, so a consumer's grant naming it does not change. Back on, it is listed and called again.
    // The registry side (setEnabled, a suspended or stopped provider woken by a call, consent-disabled, uninstall) is selftest-loader REG-svc-off-*.
    const { broker, sent, act } = setup();
    const none = setup({ provider: null });
    const rNone = await settle(none.broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'x' }));
    broker.setSwitchedOff(ECHO, true);
    const rOff = await within(settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'x' }))); // bounded: a call that reaches the provider waits for a reply
    check('S-off-not-listed: a switched-off provider is not in available()', JSON.stringify(broker.available(client, granted())) === '{}', JSON.stringify(broker.available(client, granted())));
    check('S-off-call-no-provider-answer: a call to it gets the answer of no provider and starts nothing', codeOf(rOff) === 'not_permitted' && codeOf(rOff) === codeOf(rNone) && act.count === 0 && sent.length === 0,
      `${codeOf(rOff)} ${codeOf(rNone)} ${act.count}`);
    let conflict = 'none';
    try { broker.addProvider(echoManifest({ id: 'dev.evecyno.test.echo2' })); } catch (e) { conflict = (e as { code?: string }).code ?? 'other'; }
    check('S-off-keeps-registration: providersFor still names it (consent) and another plugin still cannot take its interface',
      JSON.stringify(broker.providersFor(client)) === '{"test.echo":{"pluginId":"dev.evecyno.test.echo","hosts":[]}}' && conflict === 'service_conflict', conflict);
    broker.setSwitchedOff(ECHO, false);
    const p = settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'back' }));
    await until(() => sent.length === 1);
    if (sent[0]) broker.result(ECHO, { callId: sent[0].data.callId, result: { text: 'back' } });
    const rOn = await within(p);
    check('S-on-listed-again: switched on, it is listed and called again', JSON.stringify(broker.available(client, granted())) === '{"test.echo":"1.0.0"}' && rOn.ok && act.count === 1, codeOf(rOn));
    // A call in flight when the provider is switched off ends now, `unavailable`; a reload of the same plugin (addProvider) keeps it off
    const q = settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'late' }));
    await until(() => sent.length === 2);
    broker.setSwitchedOff(ECHO, true);
    const rFlight = await within(q); // bounded: a switch-off that leaves the call waiting fails here, by name, instead of hanging
    broker.addProvider(echoManifest());
    check('S-off-ends-calls-in-flight: a call in flight ends unavailable; a re-registration of a switched-off plugin stays unlisted',
      codeOf(rFlight) === 'unavailable' && JSON.stringify(broker.available(client, granted())) === '{}', `${codeOf(rFlight)} ${JSON.stringify(broker.available(client, granted()))}`);
    broker.removeProvider(ECHO);
    broker.addProvider(echoManifest());
    check('S-off-uninstall-forgets: an uninstalled plugin (removeProvider) installed again is listed', JSON.stringify(broker.available(client, granted())) === '{"test.echo":"1.0.0"}');
  }
  {
    // S-off-before-send: the provider is switched off in the moment between its start (activate resolved) and the send, a microtask: no `service.invoke` reaches it,
    // and the call ends `unavailable` at once (not after the timeout).
    const c = clock();
    const sent: Msg[] = [];
    const holder: { broker?: ServiceBroker; armed: boolean } = { armed: true }; // the first start only
    const broker = new ServiceBroker({
      now: c.now, schedule: c.schedule, validate: async () => ({ ok: true }),
      activate: async () => {
        if (holder.armed) { holder.armed = false; void Promise.resolve().then(() => holder.broker?.setSwitchedOff(ECHO, true)); }
        return { send: m => { sent.push(m as Msg); } };
      },
    });
    holder.broker = broker;
    broker.addProvider(echoManifest());
    const p = settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'x' }));
    let r = await within(p);
    if (r.ok === false && r.code === 'hung') { c.advance(DEFAULT_LIMITS.timeoutMs + 1); r = await within(p); } // the old way: the invoke was sent and only the timeout ended it
    check('S-off-before-send: switched off between the start and the send, the provider is sent nothing and the call ends unavailable at once',
      sent.length === 0 && codeOf(r) === 'unavailable', `${sent.length} invoke(s) sent, ${codeOf(r)}`);
    // and a result that arrives for a provider that is off resolves nothing
    broker.setSwitchedOff(ECHO, false);
    const n = sent.length;
    const p2 = settle(broker.call(CLIENT, granted(), 'test.echo', 'echo', { text: 'y' }));
    await until(() => sent.length === n + 1);
    const id2 = sent[n]?.data.callId;
    broker.setSwitchedOff(ECHO, true);
    if (id2) broker.result(ECHO, { callId: id2, result: { text: 'y' } });
    const r2 = await within(p2);
    check('S-off-result-ignored: a reply from a provider switched off meanwhile resolves nothing; the call ended unavailable', codeOf(r2) === 'unavailable', codeOf(r2));
  }
  await stopValidator();
  suite.end();
  process.exit();
}

void main();
