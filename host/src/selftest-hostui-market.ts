// Node-only self-test of the Marketplace host calls (hostui/market.ts): node dist/selftest-hostui-market.js
// The client is a fake with the MarketClient surface the module reads; the IPC and the webContents are fakes (as selftest-hostui.ts).
import { HostUiServer } from './hostui/server';
import type { IpcEvt } from './hostui/server';
import { registerMarket, registerMarketInstall, registerMarketSources, registerMarketUpdates, sourceRemovedNotice } from './hostui/market';
import type { MarketSourcesUiDeps, MarketUiSources, UpdatesSources } from './hostui/market';
import { OFFICIAL_SOURCE_NAME, REMOVED_SOURCE_TEXT, UNKNOWN_SOURCE_TEXT, addressOf, pluginSourceOf, sourceIndexOf, rowSourceOf } from './hostui/sourceview';
import { pluginRows } from './hostui/settings-plugins';
import type { PluginsUiDeps } from './hostui/settings-plugins';
import { HomeModel } from './hostui/home';
import { SourceStore, sourceKeyInfo, sourcesFile } from './market/sources';
import type { PrivateSource, TrialResult } from './market/sources';
import { firstRunEligible } from './market/sourceplugins';
import { MARKET_URL_PREFIX } from './market/indexformat';
import * as crypto from 'node:crypto';
import type { InstallState } from './market/installer';
import { MarketClient, type IndexState, type InstallGate, type MarketClientDeps } from './market/client';
import { UpdateCheckSwitch, marketThemeOf, wireUpdateCheck } from './market/wire';
import { MarketShots } from './market/shots';
import type { fetchBounded } from './fetchbounded';
import * as zlib from 'node:zlib';
import { DISCORD_URL } from './hostui/home';
import { GrantStore, ensureGrant, type Providers, type SourceIndex } from './grants';
import { PromptQueue, UiPrompter, productPromptView } from './prompts';
import { permSummary } from './permtext';
import type { ManifestV1, PermissionsV1 } from './manifest';
import type { ThemePackages } from './themes/packages';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Catalog, Listing, ListingShot, ListingVersion } from './market/indexformat';
import type {
  HostReply, MarketPage, MarketView, PluginUpdatesView, PromptView, SourceAddResult, SourceCheckResult, SourceEditResult, SourceFailure, SourceRemoveResult, SourcesView, SourceStateView, WindowId,
} from '../shared/hostui';
import { selftest } from './selfcheck';

const suite = selftest('hostui-market');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const code = (r: HostReply): string => (r.ok ? 'ok' : r.error.code);
const J = JSON.stringify;

const SHA = 'a'.repeat(64);
const ver = (version: string, extra: Partial<ListingVersion> = {}): ListingVersion => ({
  version, released: '2026-10-01T00:00:00Z', changes: `changes ${version}`,
  archive: { url: `https://plugins.eve-cyno.dev/v1/archives/x-${version}.zip`, sha256: SHA, size: 1234 },
  engines: '>=1.0.0', permissions: { characters: 'all', network: ['api.example.org'] }, ...extra,
});
const listing = (id: string, name: string, o: Partial<Listing> = {}): Listing => ({
  id, type: 'plugin', name, author: 'Some Author', firstParty: false, summary: `${name} summary`, description: `${name} description`,
  categories: ['intel'], source: 'https://example.org/src', versions: [ver('1.0.0'), ver('1.2.0'), ver('1.1.0')], ...o,
});
const catalog = (plugins: Listing[]): Catalog => ({ schema: 1, generated: '2026-10-01T00:00:00Z', plugins, revoked: [], dropped: 0, shotsDropped: 0 });
const held = { generated: '2026-10-01T00:00:00Z', expires: '2026-12-01T00:00:00Z', verifiedAt: 5, catalogSha256: SHA, catalogSize: 99 };

class FakeClient {
  cat: Catalog | null = null;
  st: IndexState = { phase: 'idle', held: null };
  fns: ((s: IndexState) => void)[] = [];
  checks = 0;
  gate: InstallGate = { ok: true };
  on = true;
  installGate(): InstallGate { return this.gate; }
  checksOn(): boolean { return this.on; }
  state(): IndexState { return this.st; }
  catalog(): Catalog | null { return this.cat; }
  visible(): boolean { return this.cat !== null; }
  onChange(fn: (s: IndexState) => void): () => void { this.fns.push(fn); return () => { this.fns = this.fns.filter(f => f !== fn); }; }
  async checkNow(): Promise<IndexState> { this.checks++; return this.st; }
  set(st: IndexState): void { this.st = st; for (const f of [...this.fns]) f(st); }
}

async function main(): Promise<void> {
  const handlers = new Map<string, (e: IpcEvt, ...a: unknown[]) => unknown>();
  const srv = new HostUiServer({ handle: (ch, fn) => { handlers.set(ch, fn); } });
  const events: { ev: string; data: unknown; wc: number }[] = [];
  const wc = (id: number) => ({ id, send: (_c: string, ev: string, data: unknown) => { events.push({ ev, data, wc: id }); } });
  srv.attach(wc(1), 'main');
  srv.attach(wc(2), 'popout:a' as WindowId);
  srv.attach(wc(3), 'view:characters' as WindowId);
  const call = (id: number, m: string, p?: unknown) => handlers.get('host:call')!({ sender: { id }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, m, p ?? {}, false) as Promise<HostReply>;

  const client = new FakeClient();
  const reg = new Map<string, string>(); // id -> installed version
  const builtIn = new Set<string>();
  const builtInAsked = new Set<string>();
  const stop = registerMarket(srv, {
    client, installedVersion: id => reg.get(id) ?? null, builtIn: (id, type) => { builtInAsked.add(`${id}:${type}`); return builtIn.has(id); },
  });

  // HU-market-gating
  const popViews = await Promise.all([call(2, 'market.view'), call(2, 'market.entry', { id: 'a.one' }), call(2, 'market.check'), call(3, 'market.view')]);
  check('HU-market-gating: view, entry and check from a pop-out (or a view window) are not_permitted, and check makes no request',
    popViews.every(r => code(r) === 'not_permitted') && client.checks === 0, popViews.map(code).join());
  client.cat = catalog([listing('a.one', 'Alpha')]);
  check('HU-market-gating: entry with a non-string id is bad_params (also missing, empty, an object)',
    code(await call(1, 'market.entry', { id: 7 })) === 'bad_params' && code(await call(1, 'market.entry', {})) === 'bad_params'
    && code(await call(1, 'market.entry', { id: '' })) === 'bad_params' && code(await call(1, 'market.entry', { id: {} })) === 'bad_params' && code(await call(1, 'market.entry', 5)) === 'bad_params');
  check('HU-market-gating: an id that is not in the catalog is not_found (also __proto__)',
    code(await call(1, 'market.entry', { id: 'nope.x' })) === 'not_found' && code(await call(1, 'market.entry', { id: '__proto__' })) === 'not_found');
  client.cat = null;
  check('HU-market-gating: entry without a catalog is not_found', code(await call(1, 'market.entry', { id: 'a.one' })) === 'not_found');
  const chk = await call(1, 'market.check');
  check('HU-market-check: from the main window it calls checkNow once and answers the state without catalog hash or size',
    chk.ok && client.checks === 1 && (chk.result as IndexState).phase === 'idle', JSON.stringify(chk));

  // HU-market-check-manual: the Marketplace's "Check now" sends nothing within 30 s of a check that ended well; Retry (no flag) always checks
  const before = client.checks;
  client.st = { phase: 'ok', held, checkedAt: Date.now() - 1_000 };
  const mFresh = await call(1, 'market.check', { manual: true });
  const mFreshN = client.checks - before;
  const mPlain = await call(1, 'market.check', {});
  client.st = { phase: 'ok', held, checkedAt: Date.now() - 31_000 };
  const mOld = await call(1, 'market.check', { manual: true });
  client.st = { phase: 'error', reason: 'offline', held, checkedAt: Date.now() - 1_000 };
  const mErr = await call(1, 'market.check', { manual: true });
  const mSpam = await Promise.all([1, 2, 3].map(() => call(1, 'market.check', { manual: true })));
  check('HU-market-check-manual: a manual check within 30 s of a good one sends nothing and answers the state; a plain check, an old one and a failed one do check',
    mFresh.ok && mFreshN === 0 && (mFresh.result as IndexState).phase === 'ok' && mPlain.ok && client.checks - before === 6 && mOld.ok && mErr.ok && mSpam.every(r => r.ok), `${mFreshN} ${client.checks - before}`);
  client.st = { phase: 'idle', held: null };
  client.checks = before;

  // HU-market-view-visible
  const v0 = await call(1, 'market.view');
  check('HU-market-view-visible: false before a catalog, with no cards and no categories',
    v0.ok && !(v0.result as MarketView).visible && (v0.result as MarketView).cards.length === 0 && (v0.result as MarketView).categories.length === 0, JSON.stringify(v0));
  client.cat = catalog([
    listing('c.three', 'charlie', { categories: ['tools', 'intel'] }), listing('a.one', 'Alpha', { categories: ['intel'] }),
    listing('b.two', 'Bravo', { categories: ['fleet'], type: 'theme', versions: [ver('2.0.0', { permissions: undefined })] }),
  ]);
  client.st = { phase: 'ok', held, checkedAt: 7 };
  const v1 = await call(1, 'market.view');
  const view1 = v1.ok ? v1.result as MarketView : null;
  check('HU-market-view-visible: true after a catalog; cards sorted by name (case-insensitive); categories only those used, in catalog order',
    view1 !== null && view1.visible && view1.cards.map(c => c.id).join() === 'a.one,b.two,c.three' && view1.categories.join() === 'intel,fleet,tools', JSON.stringify(view1?.categories));
  const a = view1?.cards[0];
  check('HU-market-view-visible: the card version is the highest semver of the listing; permSummary comes from its permissions; a theme has an empty permSummary',
    a?.version === '1.2.0' && a.permSummary.length > 0 && /character/i.test(a.permSummary) && view1?.cards[1].permSummary === '' && view1?.cards[1].version === '2.0.0', JSON.stringify(a));
  check('HU-market-view-visible: update and revoked stay null/false without the deps; builtIn false; the state is shown with times only',
    view1 !== null && view1.cards.every(c => c.update === null && !c.revoked && !c.builtIn) && view1.state.phase === 'ok' && view1.state.held.generated === held.generated && !('catalogSha256' in view1.state.held), JSON.stringify(view1?.state));
  client.cat = catalog([listing('a.one', 'Alpha', { versions: [ver('1.0.0-beta.1'), ver('1.0.0-beta.2')] })]);
  const vb = await call(1, 'market.view');
  check('HU-market-view-visible: a pre-release ordering follows semver (beta.2 above beta.1)', vb.ok && (vb.result as MarketView).cards[0].version === '1.0.0-beta.2');
  client.cat = catalog([listing('c.three', 'charlie', { categories: ['tools', 'intel'] }), listing('a.one', 'Alpha'), listing('b.two', 'Bravo', { categories: ['fleet'], source: null })]);

  // HU-market-entry
  const e1 = await call(1, 'market.entry', { id: 'a.one' });
  const page = e1.ok ? e1.result as MarketPage : null;
  check('HU-market-entry: a page carries description, source, released, changes (of the newest version) and the permission lines',
    page !== null && page.description === 'Alpha description' && page.source === 'https://example.org/src' && page.released === '2026-10-01T00:00:00Z' && page.changes === 'changes 1.2.0'
    && page.lines.length >= 1 && page.lines.some(l => l.kind === 'characters') && page.lines.some(l => l.kind === 'network') && page.version === '1.2.0', JSON.stringify(page));
  const e2 = await call(1, 'market.entry', { id: 'b.two' });
  check('HU-market-entry: a listing without a source has source null', e2.ok && (e2.result as MarketPage).source === null, JSON.stringify(e2));

  // HU-market-installed
  reg.set('a.one', '1.0.0'); builtIn.add('c.three');
  const v2 = await call(1, 'market.view');
  const cards2 = v2.ok ? (v2.result as MarketView).cards : [];
  const e3 = await call(1, 'market.entry', { id: 'a.one' });
  check('HU-market-installed: installed is the registry version (null when not registered); builtIn from the dep; the page agrees',
    cards2.find(c => c.id === 'a.one')?.installed === '1.0.0' && cards2.find(c => c.id === 'b.two')?.installed === null && cards2.find(c => c.id === 'c.three')?.builtIn === true
    && cards2.find(c => c.id === 'a.one')?.builtIn === false && e3.ok && (e3.result as MarketPage).installed === '1.0.0', JSON.stringify(cards2.map(c => [c.id, c.installed, c.builtIn])));
  check('HU-market-builtin-type: builtIn is asked with the listing type (a theme listing of a bundled theme package is built in, m3)',
    builtInAsked.has('b.two:theme') && builtInAsked.has('a.one:plugin') && builtInAsked.has('c.three:plugin'), J([...builtInAsked]));

  // HU-market-changed
  events.length = 0;
  client.set({ phase: 'checking', held });
  const ch = events.filter(e => e.ev === 'market.changed');
  check('HU-market-changed: an index state change emits market.changed to the main window only, with the new view',
    ch.length === 1 && ch[0].wc === 1 && (ch[0].data as MarketView).state.phase === 'checking' && (ch[0].data as MarketView).cards.length === 3, JSON.stringify(ch.map(e => e.wc)));
  check('HU-market-changed: one listener while running', client.fns.length === 1);
  stop();
  events.length = 0;
  client.set({ phase: 'ok', held, checkedAt: 9 });
  check('HU-market-changed: after stop no event and no listener is left', events.filter(e => e.ev === 'market.changed').length === 0 && client.fns.length === 0, `${events.length} ${client.fns.length}`);


  // HU-market-deps: the optional deps fill update and revoked (the revocation of the installed version), and the page says why
  const hs2 = new Map<string, (e: IpcEvt, ...a: unknown[]) => unknown>();
  const srv2 = new HostUiServer({ handle: (ch, fn) => { hs2.set(ch, fn); } });
  srv2.attach(wc(1), 'main');
  const c2 = (m: string, p?: unknown) => hs2.get('host:call')!({ sender: { id: 1 }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, m, p ?? {}, false) as Promise<HostReply>;
  const asked: string[] = [];
  registerMarket(srv2, {
    client, installedVersion: id => (id === 'a.one' ? '1.1.0' : null), builtIn: () => false, updateFor: id => (id === 'a.one' ? '1.2.0' : null),
    revocationOf: (id, v) => { asked.push(`${id}@${v}`); return id === 'a.one' && v === '1.1.0' ? { reason: 'bad build', date: '2026-10-02' } : null; },
  });
  const dv = await c2('market.view');
  const dc = dv.ok ? (dv.result as MarketView).cards : [];
  const dp = await c2('market.entry', { id: 'a.one' });
  check('HU-market-deps: update and revoked come from the deps (revocation asked for the installed version); the page carries reason and date',
    dc.find(c => c.id === 'a.one')?.update === '1.2.0' && dc.find(c => c.id === 'a.one')?.revoked === true && dc.find(c => c.id === 'b.two')?.revoked === false && asked.includes('a.one@1.1.0')
    && dp.ok && (dp.result as MarketPage).revokedReason === 'bad build' && (dp.result as MarketPage).revokedDate === '2026-10-02', JSON.stringify(dc.map(c => [c.id, c.update, c.revoked])));

  // HU-market-no-urls
  const vj = JSON.stringify((await call(1, 'market.view')));
  const pj = JSON.stringify(await call(1, 'market.entry', { id: 'a.one' }));
  const cj = JSON.stringify(await call(1, 'market.check'));
  const ej = JSON.stringify(events);
  check('HU-market-no-urls: the view, the page and the check carry no archive URL, no sha256 and no catalog hash',
    [vj, pj, cj].every(j => !j.includes('archives/') && !j.includes(SHA) && !/sha256|catalogSize|"size"/i.test(j) && !j.includes('plugins.eve-cyno.dev')) && ej.indexOf(SHA) < 0, vj.slice(0, 200));

  await gateChecks();
  await switchEventChecks();
  await themeChecks();
  await tagChecks();
  await chatBuiltInChecks();
  await chatFirstPartyChecks();
  await promptLineChecks();
  await optionalLineChecks();
  await installChecks();
  await sourceCallChecks();
  await sourceListingChecks();
  await sourceRevokedChecks();
  await sourcePromptChecks();
  await sourceInstallChecks();
  await sourceUpdateChecks();
  await sourceRowChecks();
  await shotChecks();
  suite.end();
  process.exit();
}
// ---- the gate, the switch and the head's expiry ------------------------------------------------------------------

function mkServer(): { srv: HostUiServer; call: (m: string, p?: unknown, gesture?: unknown, from?: number) => Promise<HostReply>; events: { ev: string; data: unknown; wc: number }[] } {
  const hs = new Map<string, (e: IpcEvt, ...a: unknown[]) => unknown>();
  const srv = new HostUiServer({ handle: (ch, fn) => { hs.set(ch, fn); } });
  const events: { ev: string; data: unknown; wc: number }[] = [];
  const wc = (id: number) => ({ id, send: (_c: string, ev: string, data: unknown) => { events.push({ ev, data, wc: id }); } });
  srv.attach(wc(1), 'main');
  srv.attach(wc(2), 'popout:a' as WindowId);
  const call = (m: string, p: unknown = {}, gesture: unknown = false, from = 1) =>
    hs.get('host:call')!({ sender: { id: from }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, m, p, gesture) as Promise<HostReply>;
  return { srv, call, events };
}

async function gateChecks(): Promise<void> {
  const { srv, call, events } = mkServer();
  const client = new FakeClient();
  client.cat = catalog([listing('a.one', 'Alpha')]);
  const EXP = '2026-12-01T00:00:00Z';
  client.st = { phase: 'ok', held: { ...held, expires: EXP }, checkedAt: 1 };
  let now = Date.parse(EXP) - 2_000;
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const live = () => timers.filter(t => t.live);
  const fire = () => { for (const t of live()) { t.live = false; t.fn(); } };
  const stop = registerMarket(srv, {
    client, installedVersion: () => null, builtIn: () => false, now: () => now,
    later: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return () => { t.live = false; }; },
  });
  const view = async (): Promise<MarketView> => { const r = await call('market.view'); return r.ok ? r.result as MarketView : ({} as MarketView); };
  const v0 = await view();
  check('HU-market-gate: the view carries the host gate (open) and the update-check switch (on)', v0.gate === 'open' && v0.checksOn === true, J([v0.gate, v0.checksOn]));
  const seen: string[] = [];
  for (const g of [{ ok: false, reason: 'verify_failed' }, { ok: false, reason: 'rollback' }, { ok: false, reason: 'stale' }, { ok: false, reason: 'none' },
    { ok: false, reason: 'bad_index' }, { ok: false, reason: 'too_large' }] as InstallGate[]) {
    client.gate = g;
    seen.push((await view()).gate);
  }
  client.on = false;
  const v1 = await view();
  check('HU-market-gate: each closed gate is named as the client says (verify_failed, rollback, stale, none, bad_index, too_large); the switch off is checksOn false',
    J(seen) === J(['verify_failed', 'rollback', 'stale', 'none', 'bad_index', 'too_large']) && v1.checksOn === false, J([seen, v1.checksOn]));
  client.gate = { ok: true }; client.on = true;
  check('HU-market-expiry: a timer is armed for the instant the held head expires (one, 1 ms past expires)', live().length === 1 && live()[0].ms === 2_001, J(live().map(t => t.ms)));
  events.length = 0;
  now = Date.parse(EXP) + 1;
  client.gate = { ok: false, reason: 'stale' }; // the client reads its clock: past expires the gate is stale
  fire();
  const ch = events.filter(e => e.ev === 'market.changed');
  check('HU-market-expiry: at expiry market.changed goes to the main window once with the gate now stale; no timer is left for an expired head',
    ch.length === 1 && ch[0].wc === 1 && (ch[0].data as MarketView).gate === 'stale' && live().length === 0, J([ch.map(e => e.wc), live().length]));
  // a head valid for 60 days: the timer is capped (setTimeout's 2^31-1 ms) and armed again when it fires early, without an event
  client.gate = { ok: true };
  const far = new Date(now + 60 * 86_400_000).toISOString();
  events.length = 0;
  client.set({ phase: 'ok', held: { ...held, expires: far }, checkedAt: 2 });
  const capped = live().length === 1 && live()[0].ms === 2_147_483_647;
  const n0 = events.filter(e => e.ev === 'market.changed').length;
  now += 2_147_483_647;
  fire();
  check('HU-market-expiry: a far expiry is capped at 2^31-1 ms; an early wake-up sends nothing and arms again',
    capped && n0 === 1 && events.filter(e => e.ev === 'market.changed').length === 1 && live().length === 1, J([capped, n0, events.length, live().map(t => t.ms)]));
  client.set({ phase: 'idle', held: null });
  const none = live().length === 0;
  client.set({ phase: 'ok', held: { ...held, expires: far }, checkedAt: 3 });
  stop();
  check('HU-market-expiry: nothing is armed without a held head; stop cancels the timer', none && live().length === 0, J([none, live().length]));
}

// ---- the update-check switch reaches the page at once: the real MarketClient, unconfigured (no request) -------------
async function switchEventChecks(): Promise<void> {
  const { srv, call, events } = mkServer();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-hum-'));
  try {
    let on = true;
    const client = new MarketClient({
      dir: path.join(dir, 'market'), keys: [], indexUrl: null, prefix: 'https://plugins.eve-cyno.dev/v1/', allowLoopbackHttp: false, userAgent: 'EVE-Cyno/0.9.0',
      fetch: (async () => { throw new Error('no request in this test'); }) as unknown as MarketClientDeps['fetch'], checkOn: () => on, now: () => Date.now(), later: () => () => {},
    });
    const stop = registerMarket(srv, { client, installedVersion: () => null, builtIn: () => false });
    client.start();
    const v0 = await call('market.view');
    events.length = 0;
    on = false;
    client.checkChanged();
    const offEv = events.filter(e => e.ev === 'market.changed');
    on = true;
    client.checkChanged();
    const onEv = events.filter(e => e.ev === 'market.changed').slice(offEv.length);
    stop();
    client.stop();
    check('HU-market-switch-event: "Check for updates" going off and on sends market.changed to the main window each time, with checksOn as it now is',
      v0.ok && (v0.result as MarketView).checksOn === true && offEv.length === 1 && offEv[0].wc === 1 && (offEv[0].data as MarketView).checksOn === false
      && onEv.length === 1 && (onEv[0].data as MarketView).checksOn === true, J({ off: offEv.map(e => [e.wc, (e.data as MarketView).checksOn]), on: onEv.map(e => (e.data as MarketView).checksOn) }));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// ---- a theme package's card: installed from the added theme packages, with its theme count ------------------------
async function themeChecks(): Promise<void> {
  const { srv, call } = mkServer();
  const client = new FakeClient();
  client.cat = catalog([
    listing('t.added', 'T Added', { type: 'theme', categories: ['themes'], versions: [ver('2.1.0', { permissions: undefined })] }),
    listing('t.other', 'T Other', { type: 'theme', categories: ['themes'], versions: [ver('1.0.0', { permissions: undefined })] }),
    listing('p.same', 'P Same', { versions: [ver('1.0.0')] }),
  ]);
  client.st = { phase: 'ok', held, checkedAt: 1 };
  // the registry knows a plugin `t.other` (an id a theme listing also uses) and `p.same`; the added theme packages are t.added 2.0.0 (4 themes) and p.same
  const reg = new Map([['t.other', '9.9.9'], ['p.same', '1.0.0']]);
  const added = new Map([['t.added', { version: '2.0.0', themes: 4 }], ['p.same', { version: '5.0.0', themes: 1 }]]);
  const asked: string[] = [];
  registerMarket(srv, {
    client, installedVersion: id => reg.get(id) ?? null, builtIn: () => false, updateFor: id => (id === 't.added' ? '2.1.0' : null),
    revocationOf: (id, v) => { asked.push(`${id}@${v}`); return null; },
    themePackage: id => added.get(id) ?? null,
  });
  const r = await call('market.view');
  const cards = r.ok ? (r.result as MarketView).cards : [];
  const card = (id: string) => cards.find(c => c.id === id);
  const p = await call('market.entry', { id: 't.added' });
  const page = p.ok ? p.result as MarketPage : null;
  check('HU-market-theme-installed: a theme listing is installed when its package was added (its version, never the registry\'s); the plugin card keeps the registry\'s',
    card('t.added')?.installed === '2.0.0' && card('t.other')?.installed === null && card('p.same')?.installed === '1.0.0' && page?.installed === '2.0.0'
      && asked.includes('t.added@2.0.0') && !asked.includes('t.other@9.9.9'), J({ cards: cards.map(c => [c.id, c.installed]), asked }));
  check('HU-market-theme-count: the card and the page of an added theme package carry its theme count; a theme listing not added and a plugin carry none',
    (card('t.added') as { themes?: number } | undefined)?.themes === 4 && page?.themes === 4 && !('themes' in (card('t.other') ?? {})) && !('themes' in (card('p.same') ?? {})),
    J(cards.map(c => [c.id, (c as { themes?: number }).themes])));
  // main.ts's dep: only an added package answers (a bundled one of the same id never does), with its valid themes counted
  type Pkg = { id: string; source: 'added' | 'bundled'; version: string; themes: unknown[] };
  const list: Pkg[] = [{ id: 'b.only', source: 'bundled', version: '1.0.0', themes: [1, 2] }, { id: 'a.pkg', source: 'added', version: '3.1.0', themes: [1, 2, 3] },
    { id: 'both', source: 'bundled', version: '1.0.0', themes: [1] }, { id: 'both', source: 'added', version: '2.0.0', themes: [1, 2] }];
  const of = marketThemeOf(() => ({ packages: { list: () => list as unknown as ReturnType<ThemePackages['list']> } }));
  check('HU-market-theme-of: marketThemeOf answers the added package only (version and theme count), null for a bundled-only or unknown id',
    J(of('a.pkg')) === J({ version: '3.1.0', themes: 3 }) && of('b.only') === null && J(of('both')) === J({ version: '2.0.0', themes: 2 }) && of('nope') === null,
    J([of('a.pkg'), of('b.only'), of('both'), of('nope')]));
}

// ---- the card's short tags -----------------------------------------------------------------------------------------
async function tagChecks(): Promise<void> {
  const { srv, call } = mkServer();
  const client = new FakeClient();
  const perms = (p: PermissionsV1): ListingVersion[] => [ver('1.0.0', { permissions: p })];
  client.cat = catalog([
    listing('a.all', 'A All', { versions: perms({ characters: 'all', esi: ['esi-skills.read_skills.v1', 'esi-wallet.read_character_wallet.v1'], network: ['https://a.example.org'], logs: ['gamelogs'], clipboard: ['read'], ai: true }) }),
    listing('b.sel', 'B Sel', { versions: perms({ characters: 'selected', esi: ['esi-skills.read_skills.v1'], network: ['https://a.example.org', 'https://b.example.org'], services: { 'x.svc': '^1' } }) }),
    listing('c.flags', 'C Flags', { versions: perms({ windowThumbnails: true, overlays: true, hotkeys: true, notifications: true, account: true, storage: { quotaMB: 50 } }) }),
    listing('d.none', 'D None', { versions: perms({}) }),
    listing('e.theme', 'E Theme', { type: 'theme', versions: [ver('1.0.0', { permissions: undefined })] }),
  ]);
  client.st = { phase: 'ok', held, checkedAt: 1 };
  registerMarket(srv, { client, installedVersion: () => null, builtIn: () => false });
  const r = await call('market.view');
  const tags = r.ok ? (r.result as MarketView).cards.map(c => [c.id, c.permTags]) : [];
  check('HU-market-tags: the card carries the short tags of the boards (counts by kind, in the order of the permission lines); none for no permission or a theme',
    J(tags) === J([
      ['a.all', ['all characters', '2 scopes', '1 host', 'logs', 'clipboard', 'AI']],
      ['b.sel', ['characters', '1 scope', '2 hosts', '1 service']],
      ['c.flags', ['windows', 'overlays', 'hotkeys', 'notifications', 'account', '50 MB']],
      ['d.none', []], ['e.theme', []],
    ]), J(tags));
}

// A listing that can send out shows Chat logs only when it is built in (the card and the detail lines ask requested() with the listing's built-in answer)
async function chatBuiltInChecks(): Promise<void> {
  const { srv, call } = mkServer();
  const client = new FakeClient();
  const P: PermissionsV1 = { characters: 'all', network: ['https://a.example.org'], logs: ['chatlogs'] };
  client.cat = catalog([listing('f.intel', 'F Intel', { versions: [ver('1.0.0', { permissions: P })] }), listing('g.third', 'G Third', { versions: [ver('1.0.0', { permissions: P })] })]);
  client.st = { phase: 'ok', held, checkedAt: 1 };
  registerMarket(srv, { client, installedVersion: () => null, builtIn: id => id === 'f.intel' });
  const r = await call('market.view');
  const tags = r.ok ? (r.result as MarketView).cards.map(c => [c.id, c.permTags.includes('logs')]) : [];
  check('HU-market-chat-builtin: a built-in listing with a host shows its chat logs tag, a third-party one does not', J(tags) === J([['f.intel', true], ['g.third', false]]), J(tags));
}

// Decided 2026-11-20: the official index's first-party listing of dev.evecyno.intel shows Chat logs (the tag and the detail
// line), as its install prompt asks for them (firstpartyallow.ts over the listing, the installer's firstPartyOf). Another first-party id, the same id not marked
// first-party, and a private source's listing that claims first-party show none.
async function chatFirstPartyChecks(): Promise<void> {
  const { srv, call } = mkServer();
  const client = new FakeClient();
  const P: PermissionsV1 = { characters: 'selected', network: ['https://data.eve-cyno.dev'], logs: ['chatlogs'], services: { 'evecyno.map': '^1' } };
  const at = (id: string, name: string, firstParty: boolean, o: Partial<Listing> = {}): Listing => listing(id, name, { firstParty, versions: [ver('1.0.0', { permissions: P })], ...o });
  client.cat = catalog([at('dev.evecyno.intel', 'Intel', true), at('dev.evecyno.other', 'Other', true)]);
  client.st = { phase: 'ok', held, checkedAt: 1 };
  const notFp = new FakeClient();
  notFp.cat = catalog([at('dev.evecyno.intel', 'Intel', false)]);
  notFp.st = { phase: 'ok', held, checkedAt: 1 };
  const A = '00000000000000a1';
  const a = new SrcClient();
  a.cat = catalog([{ ...at('dev.evecyno.intel', 'Intel', true), sourceId: A } as Listing]);
  a.st = { phase: 'ok', held, checkedAt: 1 };
  const sources: MarketUiSources = { sourceIds: () => [A], client: id => (id === A ? a : undefined) as never, source: id => (id === A ? { name: 'Brask Logistics' } : undefined), onChange: () => () => {}, boundSource: () => undefined };
  registerMarket(srv, { client, installedVersion: () => null, builtIn: () => false, sources });
  const v = rs<MarketView>(await call('market.view'));
  const tag = (id: string, src?: string): boolean | null => { const c = v?.cards.find(x => x.id === id && x.sourceId === src); return c ? c.permTags.includes('logs') : null; };
  const chatLine = async (p: Record<string, unknown>): Promise<boolean | null> => { const r = await call('market.entry', p); return r.ok ? (r.result as MarketPage).lines.some(l => l.mono.includes('chatlogs')) : null; };
  const official = { tag: tag('dev.evecyno.intel'), line: await chatLine({ id: 'dev.evecyno.intel' }) };
  const other = { tag: tag('dev.evecyno.other'), line: await chatLine({ id: 'dev.evecyno.other' }) };
  const priv = { tag: tag('dev.evecyno.intel', A), line: await chatLine({ id: 'dev.evecyno.intel', sourceId: A }) };
  check('HU-market-chat-first-party: the official first-party Intel listing shows the chat logs tag and line', official.tag === true && official.line === true, J(official));
  check('HU-market-chat-first-party-other-id: another first-party id with the same permissions shows neither', other.tag === false && other.line === false, J(other));
  check('HU-market-chat-first-party-private: a private source\'s Intel listing that claims first-party shows neither', priv.tag === false && priv.line === false, J(priv));
  const s2 = mkServer();
  registerMarket(s2.srv, { client: notFp, installedVersion: () => null, builtIn: () => false });
  const v2 = rs<MarketView>(await s2.call('market.view'));
  const e2 = await s2.call('market.entry', { id: 'dev.evecyno.intel' });
  const nf = { tag: v2?.cards.find(c => c.id === 'dev.evecyno.intel')?.permTags.includes('logs') ?? null, line: e2.ok ? (e2.result as MarketPage).lines.some(l => l.mono.includes('chatlogs')) : null };
  check('HU-market-chat-first-party-not-marked: the official Intel listing not marked first-party shows neither', nf.tag === false && nf.line === false, J(nf));
}

// ---- the page's permission lines are the prompt's (permLines context) -----------------------------------------------------
async function promptLineChecks(): Promise<void> {
  const { srv, call } = mkServer();
  const client = new FakeClient();
  const P: PermissionsV1 = { characters: 'all', network: ['https://api.example.com'], services: { 'acme.prices': '^1', 'acme.none': '^2' }, notifications: true, windowThumbnails: true };
  client.cat = catalog([listing('acme.buyer', 'Buyer', { versions: [ver('1.0.0', { permissions: P })] })]);
  client.st = { phase: 'ok', held, checkedAt: 1 };
  const provider: ManifestV1 = { id: 'acme.prov', name: 'Price Source', version: '1.0.0', engines: { 'eve-cyno-api': '^1.0.0' }, main: 'index.html', activationEvents: ['onStartup'], permissions: {}, contributes: {} };
  const providers: Providers = { 'acme.prices': { pluginId: 'acme.prov', hosts: ['https://prices.example.org'] } };
  const asked: string[][] = [];
  registerMarket(srv, {
    client, installedVersion: () => null, builtIn: () => false,
    providersFor: p => { asked.push(Object.keys(p.services ?? {})); return providers; }, providerName: id => (id === 'acme.prov' ? provider.name : id),
  });
  const r = await call('market.entry', { id: 'acme.buyer' });
  const page = r.ok ? r.result as MarketPage : null;
  // the install prompt of the same manifest, as main.ts builds it (productPromptView over the staged manifest, the same providers)
  const staged: ManifestV1 = { id: 'acme.buyer', name: 'Buyer', version: '1.0.0', engines: { 'eve-cyno-api': '^1.0.0' }, main: 'index.html', activationEvents: ['onStartup'], permissions: P, contributes: {} };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-hum-'));
  try {
    const store = new GrantStore(path.join(dir, 'grants.json'));
    store.load();
    const q = new PromptQueue<PromptView>();
    const views: PromptView[] = [];
    q.onCurrent(c => { if (c) { views.push(c.item); q.answer(c.id, { decision: 'deny' }); } });
    let seq = 0;
    const view = productPromptView({ reserve: () => `p${++seq}`, manifestOf: id => (id === 'acme.prov' ? provider : undefined), isViewShown: () => false, colorClass: () => 'c-x' });
    await ensureGrant(store, new UiPrompter({ queue: q, view }), staged, providers, undefined, { recordDeny: false, source: 'market' });
    const pl = views[0]?.lines ?? [];
    check('HU-market-prompt-lines: the page shows the lines the install prompt shows (title, detail, servers), the installed provider of a service named',
      page !== null && pl.length > 0 && J(page.lines) === J(pl) && page.lines.some(l => l.title === 'Use a service from Price Source') && J(asked[0]) === J(['acme.prices', 'acme.none']),
      J({ page: page?.lines.map(l => l.title), prompt: pl.map(l => l.title) }));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// ---- optional items: a listing's optional items are lines of their own, each tagged, as the install prompt draws them ----
async function optionalLineChecks(): Promise<void> {
  const { srv, call } = mkServer();
  const client = new FakeClient();
  const SK = 'esi-skills.read_skills.v1', IMP = 'esi-clones.read_implants.v1', IMG = 'https://images.example.com';
  const P = { characters: 'all', esi: [SK], network: ['https://api.example.com'], optional: { esi: [IMP], network: [IMG], notifications: true } } as PermissionsV1;
  client.cat = catalog([listing('opt.lst', 'Opt Listing', { versions: [ver('1.0.0', { permissions: P, engines: '^1.17' })] })]);
  client.st = { phase: 'ok', held, checkedAt: 1 };
  registerMarket(srv, { client, installedVersion: () => null, builtIn: () => false });
  const r = await call('market.entry', { id: 'opt.lst' });
  const page = r.ok ? r.result as MarketPage : null;
  const v = await call('market.view');
  const card = v.ok ? (v.result as MarketView).cards[0] : undefined;
  // the install prompt of the same manifest (productPromptView over the staged manifest), every switch on
  const staged: ManifestV1 = { id: 'opt.lst', name: 'Opt Listing', version: '1.0.0', engines: { 'eve-cyno-api': '^1.17.0' }, main: 'index.html', activationEvents: ['onStartup'], permissions: P, contributes: {} };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-hum-'));
  try {
    const store = new GrantStore(path.join(dir, 'grants.json'));
    store.load();
    const q = new PromptQueue<PromptView>();
    const views: PromptView[] = [];
    q.onCurrent(c => { if (c) { views.push(c.item); q.answer(c.id, { decision: 'deny' }); } });
    let seq = 0;
    const view = productPromptView({ reserve: () => `p${++seq}`, manifestOf: () => undefined, isViewShown: () => false, colorClass: () => 'c-x' });
    await ensureGrant(store, new UiPrompter({ queue: q, view }), staged, {}, undefined, { recordDeny: false, source: 'market' });
    const pl = views[0]?.lines ?? [];
    const keys = (page?.lines ?? []).flatMap(l => (l.optional ? [l.optional.key] : []));
    check('HM-opt-lines: the page shows the install prompt\'s lines; each optional item is its own line with its key (the Optional tag), after the required ones',
      page !== null && pl.length > 0 && J(page.lines) === J(pl) && J(keys) === J([`esi:${IMP}`, `network:${IMG}`, 'notifications'])
        && page.lines.findIndex(l => l.optional !== undefined) === page.lines.length - 3 && !page.lines.slice(0, -3).some(l => l.mono.includes(IMP) || l.mono.includes('images.example.com')),
      J({ page: page?.lines.map(l => [l.title, l.optional?.key ?? '']), prompt: pl.map(l => l.title) }));
    // the card's short tags count what the plugin can have, the optional items too (they may overstate, never understate)
    check('HM-opt-tags: the card\'s tags and summary count the optional items too', J(card?.permTags) === J(['all characters', '2 scopes', '2 hosts', 'notifications'])
      && (card?.permSummary ?? '').length > 0 && card?.permSummary === permSummary(page?.lines ?? []), J([card?.permTags, card?.permSummary]));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// ---- market.install and market.openSource: a user gesture, the main window, the catalog's https: source only ----------------

class FakeInstaller {
  calls: string[] = [];
  withSource: (string | undefined)[] = [];
  fns: ((s: InstallState) => void)[] = [];
  async install(id: string, sourceId?: string): Promise<InstallState> { this.calls.push(id); this.withSource.push(sourceId); return { id, phase: 'installed', version: '1.2.0' }; }
  onState(fn: (s: InstallState) => void): () => void { this.fns.push(fn); return () => { this.fns = this.fns.filter(f => f !== fn); }; }
  emit(s: InstallState): void { for (const f of [...this.fns]) f(s); }
}

async function installChecks(): Promise<void> {
  const hs = new Map<string, (e: IpcEvt, ...a: unknown[]) => unknown>();
  const srv = new HostUiServer({ handle: (ch, fn) => { hs.set(ch, fn); } });
  const events: { ev: string; data: unknown; wc: number }[] = [];
  const wc = (id: number) => ({ id, send: (_c: string, ev: string, data: unknown) => { events.push({ ev, data, wc: id }); } });
  srv.attach(wc(1), 'main');
  srv.attach(wc(2), 'popout:a' as WindowId);
  const call = (id: number, m: string, p: unknown, gesture: unknown) =>
    hs.get('host:call')!({ sender: { id }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, m, p, gesture) as Promise<HostReply>;
  const client = new FakeClient();
  const raw = (id: string, source: unknown): Listing => listing(id, id, { source: source as string | null });
  client.cat = catalog([
    raw('a.one', 'https://example.org/src'), raw('b.none', null), raw('c.http', 'http://example.org/src'), raw('d.js', 'javascript:alert(1)'),
    raw('e.file', 'file:///etc/passwd'), raw('f.cred', 'https://user:pw@example.org/src'), raw('g.data', 'data:text/html,hi'), raw('h.bad', 'not a url'),
  ]);
  const installer = new FakeInstaller();
  const opened: string[] = [];
  const stop = registerMarketInstall(srv, { client, installer, open: async url => { opened.push(url); } });

  // HU-install-gesture
  const noGesture = await Promise.all([call(1, 'market.install', { id: 'a.one' }, false), call(1, 'market.install', { id: 'a.one' }, undefined), call(1, 'market.install', { id: 'a.one' }, 'true')]);
  check('HU-install-gesture: market.install without a gesture (false, missing, not a boolean) is not_permitted and installs nothing',
    noGesture.every(r => code(r) === 'not_permitted') && installer.calls.length === 0, noGesture.map(code).join());
  const fromPop = await call(2, 'market.install', { id: 'a.one' }, true);
  check('HU-install-gesture: market.install from a pop-out is not_permitted, even with a gesture', code(fromPop) === 'not_permitted' && installer.calls.length === 0, code(fromPop));
  const badIds = await Promise.all([{}, { id: 7 }, { id: '' }, { id: 'x'.repeat(257) }, 5, null].map(p => call(1, 'market.install', p, true)));
  check('HU-install-gesture: market.install with a missing or non-string id is bad_params', badIds.every(r => code(r) === 'bad_params') && installer.calls.length === 0, badIds.map(code).join());
  const ok = await call(1, 'market.install', { id: 'a.one' }, true);
  check('HU-install-gesture: with a gesture from the main window the installer runs once and its final state is the answer',
    ok.ok && J(ok.result) === J({ id: 'a.one', phase: 'installed', version: '1.2.0' }) && J(installer.calls) === J(['a.one']), JSON.stringify(ok));
  events.length = 0;
  installer.emit({ id: 'a.one', phase: 'downloading', received: 1, total: 2 });
  const st = events.filter(e => e.ev === 'market.install.state');
  check('HU-install-state: an installer state reaches the main window only, as market.install.state',
    st.length === 1 && st[0].wc === 1 && J(st[0].data) === J({ id: 'a.one', phase: 'downloading', received: 1, total: 2 }), J(events));

  // HU-open-source
  const og = await Promise.all([call(1, 'market.openSource', { id: 'a.one' }, false), call(2, 'market.openSource', { id: 'a.one' }, true)]);
  check('HU-open-source: without a gesture, or from a pop-out, market.openSource is not_permitted and opens nothing', og.every(r => code(r) === 'not_permitted') && opened.length === 0, og.map(code).join());
  const page = await Promise.all([
    call(1, 'market.openSource', { id: 'a.one', url: 'https://evil.example/' }, true), call(1, 'market.openSource', { url: 'https://evil.example/' }, true),
    call(1, 'market.openSource', { id: 'https://evil.example/' }, true),
  ]);
  check('HU-open-source: a page-supplied URL is refused (an extra url field is bad_params; an id that is a URL is not_found); nothing is opened',
    code(page[0]) === 'bad_params' && code(page[1]) === 'bad_params' && code(page[2]) === 'not_found' && opened.length === 0, page.map(code).join());
  const good = await call(1, 'market.openSource', { id: 'a.one' }, true);
  check('HU-open-source: with a gesture the catalog entry\'s https: source is opened, exactly that URL', good.ok && J(opened) === J(['https://example.org/src']), J(opened));
  opened.length = 0;
  const notHttps = await Promise.all(['b.none', 'c.http', 'd.js', 'e.file', 'f.cred', 'g.data', 'h.bad', 'z.missing'].map(id => call(1, 'market.openSource', { id }, true)));
  check('HU-open-source: no source, a non-https catalog URL (http:, javascript:, file:, data:, credentials, not a URL) or an unknown id opens nothing',
    opened.length === 0 && notHttps.every(r => !r.ok) && code(notHttps[0]) === 'not_found' && code(notHttps[7]) === 'not_found'
    && notHttps.slice(1, 7).every(r => code(r) === 'not_permitted'), `${notHttps.map(code).join()} opened=${J(opened)}`);

  // HU-report: "Report on Discord" names no plugin; a gesture, the main window, no params; only the fixed invite opens
  opened.length = 0;
  const rep = await Promise.all([call(1, 'market.report', {}, false), call(2, 'market.report', {}, true), call(1, 'market.report', { id: 'a.one' }, true), call(1, 'market.report', 5, true)]);
  check('HU-report: without a gesture, from a pop-out, or with any param market.report opens nothing',
    code(rep[0]) === 'not_permitted' && code(rep[1]) === 'not_permitted' && code(rep[2]) === 'bad_params' && code(rep[3]) === 'bad_params' && opened.length === 0, rep.map(code).join());
  const repOk = await call(1, 'market.report', {}, true);
  check('HU-report: with a gesture from the main window it opens the project\'s Discord invite, once', repOk.ok && J(opened) === J([DISCORD_URL]), J(opened));

  // the stop function removes the installer listener
  check('HU-install-state: one installer listener while running', installer.fns.length === 1);
  stop();
  events.length = 0;
  installer.emit({ id: 'a.one', phase: 'checking' });
  check('HU-install-state: after stop no event and no listener is left', events.length === 0 && installer.fns.length === 0);
}

// ---- The private sources' calls (market.sources.*), the cards, pages, prompts and rows that name a source -------------------------------------------

const mkKey = (): string => Buffer.concat([Buffer.from('Ed', 'latin1'), crypto.randomBytes(8), crypto.randomBytes(32)]).toString('base64');
class SrcClient {
  cat: Catalog | null = null;
  st: IndexState = { phase: 'idle', held: null };
  gate: InstallGate = { ok: true };
  state(): IndexState { return this.st; }
  catalog(): Catalog | null { return this.cat; }
  visible(): boolean { return this.cat !== null; }
  installGate(): InstallGate { return this.gate; }
}
const rs = <T>(r: HostReply): T => (r.ok ? r.result : null) as T;
const reasonOf = (r: HostReply): string => (r.ok ? 'ok' : r.error.code);
const SOURCE_ERR = { field: 'indexUrl' };
void SOURCE_ERR;

type Harness = {
  call: (m: string, p?: unknown, gesture?: unknown, from?: number) => Promise<HostReply>; store: SourceStore; dir: string;
  trials: { url: string; keys: string[] }[]; trial: { v: TrialResult }; clients: Map<string, SrcClient>; checkNow: string[]; adds: { input: unknown; o: unknown }[];
  refreshes: { n: number }; orphans: { v: { same: string[]; rotated: { id: string; keyIds: string[]; keys: { keyId: string; fingerprint: string }[] }[] } }; off: { v: string[] | null }; notices: { title: string; body: string }[];
  changed: { n: number }; clock: { v: number }; on: { v: boolean }; busy: { v: boolean }; rekeyFail: { v: string | undefined };
};
function srcHarness(): Harness {
  const { srv, call } = mkServer();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-hus-'));
  const store = new SourceStore(sourcesFile(dir), { testBuild: false, officialPrefix: MARKET_URL_PREFIX });
  const h = { call, store, dir, trials: [], trial: { v: { ok: true, listings: 3 } as TrialResult }, clients: new Map<string, SrcClient>(), checkNow: [], adds: [], refreshes: { n: 0 },
    orphans: { v: { same: [], rotated: [] } }, off: { v: [] as string[] | null }, notices: [], changed: { n: 0 }, clock: { v: 1_000_000 }, on: { v: true }, busy: { v: false },
    rekeyFail: { v: undefined } } as unknown as Harness;
  const officialClient = new SrcClient();
  const held = (): void => { if (h.busy.v) throw Object.assign(new Error('busy'), { code: 'busy' }); };
  const d: MarketSourcesUiDeps = {
    store: { ...store, list: () => store.list(), get: (id: string) => store.get(id), status: () => store.status(), setAside: () => store.setAside(), bindingOf: (id: string) => store.bindingOf(id),
      check: (i: unknown, e?: unknown) => { held(); return store.check(i as never, e as never); } } as never,
    sources: {
      client: (id: string) => h.clients.get(id) as never,
      trial: async (url: string, keys: readonly string[]) => { h.trials.push({ url, keys: [...keys] }); return h.trial.v; },
      checkNow: async (id: unknown) => { h.checkNow.push(String(id)); },
    },
    plugins: {
      add: (input: never, o: never) => {
        held(); h.adds.push({ input, o });
        const source = store.add(input); h.clients.set(source.id, new SrcClient());
        const restore = (o as { restore?: boolean } | undefined)?.restore === true;
        return { source, restored: restore ? h.orphans.v.rotated.map(x => x.id) : [], rotated: restore ? [] : h.orphans.v.rotated };
      },
      remove: (id: string) => { held(); const marker = store.remove(id); h.clients.delete(id); return { marker, off: h.off.v }; },
      changeKey: (id: string, keys: string[]) => { held(); const source = store.setKeys(id, keys); return h.rekeyFail.v !== undefined ? { source, rebound: [], failed: h.rekeyFail.v } : { source, rebound: [] }; },
      orphansFor: () => h.orphans.v, refresh: () => { h.refreshes.n++; },
    } as never,
    official: { client: officialClient as never, address: 'plugins.eve-cyno.dev/v1' }, checksOn: () => h.on.v,
    nameOf: id => ({ 'com.brask.jf': 'JF Transport', 'com.brask.moon': 'Moon Planner' } as Record<string, string>)[id] ?? id,
    notice: n => { h.notices.push(n); }, changed: () => { h.changed.n++; }, now: () => h.clock.v,
  };
  registerMarketSources(srv, d);
  return h;
}
const body = (r: HostReply): unknown => (r.ok ? r.result : r.error);

async function sourceCallChecks(): Promise<void> {
  const h = srcHarness();
  const K1 = mkKey(), K2 = mkKey();
  const draft = (o: Record<string, unknown> = {}) => ({ name: 'Brask Logistics', indexUrl: 'https://plugins.brask.example/eve-cyno/index.json', keys: [K1], ...o });
  try {
    // HU-src-gating
    const pop = await Promise.all(['market.sources.list', 'market.sources.check', 'market.sources.add', 'market.sources.edit', 'market.sources.remove'].map(m => h.call(m, draft(), true, 2)));
    check('HU-src-gating: every market.sources call from a pop-out is not_permitted', pop.every(r => reasonOf(r) === 'not_permitted'), pop.map(reasonOf).join());
    const noGesture = await Promise.all([h.call('market.sources.add', draft(), false), h.call('market.sources.add', draft(), undefined), h.call('market.sources.edit', { id: '0123456789abcdef', keys: [K1] }, false),
      h.call('market.sources.remove', { id: '0123456789abcdef' }, 'true')]);
    check('HU-src-gating: add, edit and remove without a user gesture are not_permitted; nothing is fetched, kept or changed',
      noGesture.every(r => reasonOf(r) === 'not_permitted') && h.trials.length === 0 && h.store.list().length === 0 && h.adds.length === 0, noGesture.map(reasonOf).join());
    const noG = await Promise.all([h.call('market.sources.list'), h.call('market.sources.check', draft())]);
    check('HU-src-gating: list and check need no gesture', noG.every(r => r.ok), noG.map(reasonOf).join());
    h.trials.length = 0;

    // HU-src-list
    const l0 = await h.call('market.sources.list');
    const v0 = l0.ok ? l0.result as SourcesView : null;
    check('HU-src-list: empty: the official row (name, address, state, gate), no private row, the limit 8, every 4 hours, nothing set aside, not busy, checks on',
      v0 !== null && v0.official.name === OFFICIAL_SOURCE_NAME && v0.official.address === 'plugins.eve-cyno.dev/v1' && v0.official.state.phase === 'idle' && v0.official.gate === 'open'
      && v0.sources.length === 0 && v0.limit === 8 && v0.everyHours === 4 && !v0.setAside && !v0.busy && v0.checksOn, J(body(l0)));

    // HU-src-add-bad-params
    const bad = await Promise.all([
      h.call('market.sources.add', 5, true), h.call('market.sources.add', draft({ extra: 1 }), true), h.call('market.sources.add', draft({ name: 7 }), true),
      h.call('market.sources.add', draft({ indexUrl: undefined }), true), h.call('market.sources.add', draft({ keys: 'x' }), true), h.call('market.sources.add', draft({ keys: [1] }), true),
      h.call('market.sources.add', draft({ keys: Array(17).fill(K1) }), true), h.call('market.sources.add', draft({ name: 'a'.repeat(5000) }), true), h.call('market.sources.add', draft({ restore: 'yes' }), true),
      h.call('market.sources.check', { indexUrl: 'x' }, false), h.call('market.sources.check', { id: 'nope' }, false), h.call('market.sources.check', { id: '0123456789abcdef', other: 1 }, false),
    ]);
    check('HU-src-add-bad-params: a malformed draft (not an object, an extra field, a name or address that is not text, keys that are not a list of text or more than 16, text over 4096 characters, restore not a boolean) is bad_params; nothing is fetched',
      bad.every(r => reasonOf(r) === 'bad_params') && h.trials.length === 0, bad.map(reasonOf).join());

    // HU-src-add-refusals: the rules come first and the host's finished line is in the result; nothing is fetched
    const refused = await h.call('market.sources.add', { name: 'EVE-Cyno Marketplace', indexUrl: 'https://Plugins.Brask.example/eve-cyno/index.json', keys: [K1, K1] }, true);
    const rv = refused.ok ? refused.result as SourceFailure : null;
    const lines = rv && 'refusals' in rv ? rv.refusals.map(x => `${x.field}:${x.code}:${x.text}`) : [];
    check('HU-src-add-refusals: each failing field answers its code and the finished line; the not-canonical address shows the normalised form as text; the duplicate key says the two are the same; nothing is fetched or kept',
      J(lines) === J([
        'name:name_reserved:That name is too close to a name EVE-Cyno uses. Use the name of the group.',
        'indexUrl:url_not_canonical:Use the address in this form: https://plugins.brask.example/eve-cyno/index.json.',
        'keys:key_duplicate:These two keys are the same. Paste a different standby key, or leave it empty.',
      ]) && h.trials.length === 0 && h.store.list().length === 0, J(lines));

    // HU-src-add-failures: the trial's failures, each with its line from the boards; nothing is kept
    const fails: [string, string][] = [
      ['unreachable', 'Could not reach the source. Check the address and your connection, then try again.'],
      ['not_verified', 'The list is not signed by this key. Nothing was added. Ask the operators for the right key.'],
      ['private_network', 'This address points to a private or local network. EVE-Cyno connects only to public addresses. Nothing was added.'],
      ['checks_off', 'Update checks are off. This applies to every source.'],
    ];
    for (const [reason, line] of fails) {
      h.trial.v = { ok: false, reason } as TrialResult;
      const r = await h.call('market.sources.add', draft(), true);
      check(`HU-src-add-failure ${reason}: the board's line, nothing kept, no source-plugins call`,
        r.ok && J(r.result) === J({ ok: false, reason, text: line }) && h.store.list().length === 0 && h.adds.length === 0, J(body(r)));
    }
    h.trial.v = { ok: true, listings: 3 };
    h.trials.length = 0;

    // HU-src-add-ok
    const refreshed0 = h.refreshes.n, changed0 = h.changed.n;
    const ok = await h.call('market.sources.add', draft({ name: '  Brask Logistics  ', keys: [K1, K2] }), true);
    const av = ok.ok ? ok.result as SourceAddResult : null;
    const row = av && av.ok ? av.source : null;
    check('HU-src-add-ok: the trial ran with the normalised address and keys, the source is kept under the trimmed name, the row answers its address, full address and both keys (key id, fingerprint in lower-case hex)',
      row !== null && h.trials.length === 1 && h.trials[0].url === 'https://plugins.brask.example/eve-cyno/index.json' && h.trials[0].keys.length === 2 && row.name === 'Brask Logistics'
      && row.address === 'plugins.brask.example/eve-cyno' && row.indexUrl === 'https://plugins.brask.example/eve-cyno/index.json' && row.keys.length === 2
      && row.keys[0].keyId === sourceKeyInfo(K1).keyId && /^[0-9a-f]{64}$/.test(row.keys[0].fingerprint) && row.keys[0].fingerprint === sourceKeyInfo(K1).fingerprint
      && /^[0-9A-F]{16}$/.test(row.keys[0].keyId) && J(h.store.list().map(x => x.name)) === J(['Brask Logistics']), J(body(ok)));
    check('HU-src-add-ok: SourcePlugins.refresh runs after the add and the home grid is told', h.refreshes.n === refreshed0 + 1 && h.changed.n === changed0 + 1);
    const again = await h.call('market.sources.add', draft({ name: 'Other' }), true);
    const av2 = again.ok ? again.result as SourceFailure : null;
    check('HU-src-add-taken: the same address again is refused with url_taken and the other source\'s name in quotes; no second source',
      av2 !== null && 'refusals' in av2 && av2.refusals.some(x => x.code === 'url_taken' && x.text === 'This address is already added as “Brask Logistics”.') && h.store.list().length === 1, J(body(again)));

    // HU-src-restore: the rotated-key confirmation passes through; the check names the old key ids
    const OLDK = { keyId: 'D1BA144B5DDDDAD6', fingerprint: 'ab'.repeat(32) };
    const brask = h.store.list()[0];
    h.store.remove(brask.id);
    h.orphans.v = { same: [], rotated: [{ id: 'com.brask.jf', keyIds: ['D1BA144B5DDDDAD6'], keys: [OLDK] }, { id: 'com.brask.moon', keyIds: ['D1BA144B5DDDDAD6'], keys: [OLDK] }] };
    const chk = await h.call('market.sources.check', draft({ keys: [K2] }));
    const cv = chk.ok ? chk.result as SourceCheckResult : null;
    check('HU-src-check-restore: the Add dialog\'s check answers the key id and fingerprint, the listing count, "not reviewed", and the plugins a rotated key leaves off with the old key ids; nothing is saved',
      cv !== null && cv.ok && cv.keys.length === 1 && cv.keys[0].keyId === sourceKeyInfo(K2).keyId && cv.listings === 3 && cv.reviewed === false
      && J(cv.restore) === J({ plugins: [{ id: 'com.brask.jf', name: 'JF Transport' }, { id: 'com.brask.moon', name: 'Moon Planner' }], keys: [OLDK] }) && h.store.list().length === 0, J(body(chk)));
    check('HM-rotated-key-shows-fingerprints: the old keys of a rotated restore come with their fingerprints (the confirmation shows id and fingerprint)', cv?.ok === true && J(cv.restore?.keys) === J([OLDK]), J(body(chk)));
    const notYet = await h.call('market.sources.add', draft({ keys: [K2] }), true);
    const ny = notYet.ok ? notYet.result as SourceAddResult : null;
    check('HU-src-add-restore-not-confirmed: without `restore` the rotated plugins stay off and are named', ny !== null && ny.ok && J(ny.rotated) === J(['com.brask.jf', 'com.brask.moon']) && ny.restored.length === 0
      && J(h.adds[h.adds.length - 1].o) === J({}), J(body(notYet)));
    h.store.remove(h.store.list()[0].id);
    const yes = await h.call('market.sources.add', draft({ keys: [K2], restore: true }), true);
    const yv = yes.ok ? yes.result as SourceAddResult : null;
    check('HU-src-add-restore-confirmed: `restore: true` reaches SourcePlugins.add and the plugins come back', yv !== null && yv.ok && yv.restored.length === 2 && J(h.adds[h.adds.length - 1].o) === J({ restore: true }), J(body(yes)));
    h.orphans.v = { same: [], rotated: [] };

    // HU-src-check-nothing-saved / failures use the same lines
    const before = h.store.list().length;
    h.trial.v = { ok: false, reason: 'not_verified' };
    const cf = await h.call('market.sources.check', draft({ name: 'Another', indexUrl: 'https://src.other.example/index.json' }));
    check('HU-src-check-failure: a failed trial answers the same line and saves nothing', cf.ok && J(cf.result) === J({ ok: false, reason: 'not_verified', text: fails[1][1] }) && h.store.list().length === before, J(body(cf)));
    h.trial.v = { ok: true, listings: 3 };

    // HU-src-edit (Change key)
    const src = h.store.list()[0];
    const E = { id: src.id };
    const eBad = await Promise.all([h.call('market.sources.edit', { ...E, keys: 'x' }, true), h.call('market.sources.edit', { id: 'nope', keys: [K1] }, true), h.call('market.sources.edit', { ...E, keys: [K1], name: 'x' }, true)]);
    const eMissing = await h.call('market.sources.edit', { id: '0123456789abcdef', keys: [K1] }, true);
    check('HU-src-edit: a bad id, keys or an extra field is bad_params; an id that is no source is not_found', eBad.every(r => reasonOf(r) === 'bad_params') && reasonOf(eMissing) === 'not_found', `${eBad.map(reasonOf).join()} ${reasonOf(eMissing)}`);
    const trials0 = h.trials.length;
    const eRef = await h.call('market.sources.edit', { ...E, keys: ['not a key'] }, true);
    check('HU-src-edit: a key that is no minisign key is refused with its line and nothing is fetched', eRef.ok && J(((eRef.result as SourceFailure) as { refusals: { text: string }[] }).refusals.map(x => x.text)) === J(['That is not a complete minisign public key. Paste the whole line.']) && h.trials.length === trials0, J(body(eRef)));
    h.trial.v = { ok: false, reason: 'not_verified' };
    const eNo = await h.call('market.sources.edit', { ...E, keys: [K1] }, true);
    check('HU-src-edit: the new key is checked against a list fetched now (the source\'s address); a list that does not verify keeps the old key with Change key\'s line',
      eNo.ok && J(eNo.result) === J({ ok: false, reason: 'not_verified', text: 'The list fetched just now is not signed by this key. The old key stays in use.' }) && h.store.get(src.id)!.keys.join() === src.keys.join()
      && h.trials[h.trials.length - 1].url === src.indexUrl && J(h.trials[h.trials.length - 1].keys) === J([K1]), J(body(eNo)));
    h.trial.v = { ok: true, listings: 3 };
    const eOk = await h.call('market.sources.edit', { ...E, keys: [K1] }, true);
    const ev = eOk.ok ? eOk.result as SourceEditResult : null;
    check('HU-src-edit: a verified new key is kept (same id, name and address) and the row answers it', ev !== null && ev.ok && ev.source.id === src.id && ev.source.keys[0].keyId === sourceKeyInfo(K1).keyId && h.store.get(src.id)!.keys.length === 1, J(body(eOk)));
    // The key is kept but the install records could not be rewritten (SourcePlugins tries again): the answer says so
    h.rekeyFail.v = 'ENOSPC';
    const eRek = await h.call('market.sources.edit', { ...E, keys: [K2] }, true);
    h.rekeyFail.v = undefined;
    const rk = eRek.ok ? eRek.result as SourceEditResult & { failed?: string } : null;
    check('HU-src-edit-rekey-failed: a key kept whose records were not rewritten answers ok with `failed` (its code); a full rewrite carries no `failed`',
      rk !== null && rk.ok && rk.source.keys[0].keyId === sourceKeyInfo(K2).keyId && rk.failed === 'ENOSPC' && ev !== null && ev.ok && !('failed' in ev), J(body(eRek)));
    const kCheck = await h.call('market.sources.check', { ...E, keys: [K2] });
    check('HU-src-edit-check: Change key\'s check answers the new key id and fingerprint and the count, saving nothing', kCheck.ok && (kCheck.result as { ok: boolean; keys: { keyId: string }[] }).ok && (kCheck.result as { keys: { keyId: string }[] }).keys[0].keyId === sourceKeyInfo(K2).keyId && h.store.get(src.id)!.keys.length === 1, J(body(kCheck)));

    // HU-src-check-now: one source, with the Marketplace's 30 s rule
    const c1 = h.clients.get(src.id)!;
    const n0 = h.checkNow.length;
    const now1 = await h.call('market.sources.check', E);
    c1.st = { phase: 'ok', held, checkedAt: h.clock.v - 1000 };
    const now2 = await h.call('market.sources.check', E);
    h.clock.v += 31_000;
    const now3 = await h.call('market.sources.check', E);
    const nv = now2.ok ? now2.result as SourceStateView : null;
    check('HU-src-check-now: a check now asks the source once; within 30 s of a good check it sends nothing and answers the state; later it checks again; an id that is no source is not_found',
      now1.ok && now3.ok && h.checkNow.length === n0 + 2 && h.checkNow[n0] === src.id && nv !== null && nv.id === src.id && nv.name === src.name && nv.state.phase === 'ok' && nv.gate === 'open'
      && reasonOf(await h.call('market.sources.check', { id: '0123456789abcdef' })) === 'not_found', `${h.checkNow.length - n0} ${J(body(now2))}`);

    // HU-src-remove
    const rBad = await Promise.all([h.call('market.sources.remove', {}, true), h.call('market.sources.remove', { id: 'zz' }, true), h.call('market.sources.remove', { id: src.id, x: 1 }, true)]);
    const rMissing = await h.call('market.sources.remove', { id: '0123456789abcdef' }, true);
    check('HU-src-remove: a bad id or an extra field is bad_params; an id that is no source is not_found; nothing is removed', rBad.every(r => reasonOf(r) === 'bad_params') && reasonOf(rMissing) === 'not_found' && h.store.get(src.id) !== undefined);
    h.off.v = ['com.brask.jf', 'com.brask.moon'];
    const rOk = await h.call('market.sources.remove', { id: src.id }, true);
    const rv2 = rOk.ok ? rOk.result as SourceRemoveResult : null;
    check('HU-src-remove: the source is removed with its marker; the answer names the plugins turned off; one host notice with the board\'s words',
      rv2 !== null && rv2.name === src.name && J(rv2.off) === J([{ id: 'com.brask.jf', name: 'JF Transport' }, { id: 'com.brask.moon', name: 'Moon Planner' }]) && h.store.get(src.id) === undefined && h.store.bindingOf(src.id) === 'removed'
      && J(h.notices) === J([{ title: '“Brask Logistics” was removed.', body: '2 plugins are turned off: JF Transport, Moon Planner. Their data is kept.' }]), J(h.notices));
    check('HU-src-remove-notice-copy: one plugin reads "1 plugin is turned off: X. Its data is kept."; none posts no notice; a quote mark in the name turns into a closing quote; more than five names are cut',
      J(sourceRemovedNotice('Vael Industries', ['Market Watch'])) === J({ title: '“Vael Industries” was removed.', body: '1 plugin is turned off: Market Watch. Its data is kept.' })
      && sourceRemovedNotice('X', []) === null && sourceRemovedNotice('Brask "Logistics"', ['A'])!.title === '“Brask ”Logistics”” was removed.'
      && sourceRemovedNotice('X', ['a', 'b', 'c', 'd', 'e', 'f', 'g'])!.body === '7 plugins are turned off: a, b, c, d, e and 2 more. Their data is kept.');
    h.off.v = [];
    const nBefore = h.notices.length;
    const second = h.store.list()[0] ?? h.store.add({ name: 'Vael Industries', indexUrl: 'https://market.vael.example/index.json', keys: [mkKey()] });
    await h.call('market.sources.remove', { id: second.id }, true);
    check('HU-src-remove: a source with no installed plugin posts no notice', h.notices.length === nBefore);
    const refreshedAfter = h.refreshes.n;
    h.busy.v = true;
    const busyAdd = await h.call('market.sources.add', draft({ name: 'Late', indexUrl: 'https://late.example/index.json' }), true);
    h.busy.v = false;
    check('HU-src-busy: a store held by another process is unavailable (not a refusal), nothing is kept', reasonOf(busyAdd) === 'unavailable' && h.store.list().length === 0 && refreshedAfter >= 0, J(body(busyAdd)));
  } finally { fs.rmSync(h.dir, { recursive: true, force: true }); }
}

// ---- cards, pages, the install and open-source calls and the update rows of a private source ------------------------------------------------------------
async function sourceListingChecks(): Promise<void> {
  const { srv, call } = mkServer();
  const client = new FakeClient();
  client.cat = catalog([listing('off.tools', 'Official Tool'), listing('shared.id', 'Shared Official')]);
  client.st = { phase: 'ok', held, checkedAt: 1 };
  const A = '00000000000000a1', B = '00000000000000b2', GONE = '00000000000000c3';
  const names = new Map([[A, 'Brask Logistics'], [B, 'Vael Industries']]);
  const a = new SrcClient(), b = new SrcClient();
  a.cat = catalog([{ ...listing('com.brask.jf', 'JF Transport'), sourceId: A } as Listing, { ...listing('shared.id', 'Shared Brask'), sourceId: A } as Listing]);
  a.st = { phase: 'ok', held, checkedAt: 1 };
  b.cat = null; b.st = { phase: 'error', reason: 'verify_failed', held: null, checkedAt: 2 }; b.gate = { ok: false, reason: 'verify_failed' };
  const bound = new Map<string, string | null | 'busy'>();
  const reg = new Map<string, string>();
  const builtInIds = new Set<string>();
  const subs: (() => void)[] = [];
  const sources: MarketUiSources = {
    sourceIds: () => [A, B], client: id => (id === A ? a : id === B ? b : undefined) as never, source: id => (names.has(id) ? { name: names.get(id)! } : undefined),
    onChange: fn => { subs.push(fn); return () => { subs.splice(subs.indexOf(fn), 1); }; }, boundSource: id => bound.get(id),
  };
  const stop = registerMarket(srv, { client, installedVersion: id => reg.get(id) ?? null, builtIn: id => builtInIds.has(id), sources, updateFor: id => (id === 'com.brask.jf' ? '1.2.0' : null) });
  const v = await call('market.view');
  const view = v.ok ? v.result as MarketView : null;
  const card = (id: string, src?: string) => view?.cards.find(c => c.id === id && c.sourceId === src);
  check('HU-src-cards: the private source\'s cards join the official ones, each with its sourceId and sourceName; official cards carry neither',
    view !== null && view.cards.length === 4 && card('com.brask.jf', A)?.sourceName === 'Brask Logistics' && card('off.tools', undefined) !== undefined && !('sourceId' in (card('off.tools') ?? {})) && !('sourceName' in (card('off.tools') ?? {})),
    J(view?.cards.map(c => [c.id, c.sourceId])));
  check('HU-src-cards-order: sorted by name, then id, then source', J(view?.cards.map(c => c.name)) === J(['JF Transport', 'Official Tool', 'Shared Brask', 'Shared Official']), J(view?.cards.map(c => c.name)));
  check('HU-src-view-sources: each private source\'s own state and gate are listed (a source that failed shows its gate); the official state stays the view\'s',
    view !== null && J(view.sources) === J([{ id: A, name: 'Brask Logistics', state: { phase: 'ok', held: { generated: held.generated, expires: held.expires, verifiedAt: 5 }, checkedAt: 1 }, gate: 'open' },
      { id: B, name: 'Vael Industries', state: { phase: 'error', reason: 'verify_failed', held: null, checkedAt: 2 }, gate: 'verify_failed' }]) && view.gate === 'open', J(view?.sources));
  check('HU-src-cards: a private card shows an update the catalog offers only for its own listing', card('com.brask.jf', A)?.update === '1.2.0', J(card('com.brask.jf', A)));
  // id_taken
  bound.set('shared.id', A); reg.set('shared.id', '1.0.0');
  const v2 = await call('market.view');
  const c2 = v2.ok ? (v2.result as MarketView).cards : [];
  const off = c2.find(c => c.id === 'shared.id' && c.sourceId === undefined), prv = c2.find(c => c.id === 'shared.id' && c.sourceId === A);
  check('HU-src-id-taken: an id installed from a private source is "installed from" it on the official listing (no installed version, no update); on its own source\'s listing it is installed',
    off?.idTaken?.by === 'Brask Logistics' && off.installed === null && off.update === null && prv?.idTaken === undefined && prv?.installed === '1.0.0', J([off, prv?.installed]));
  bound.set('shared.id', null);
  const c3 = rs<MarketView>(await call('market.view')).cards;
  check('HU-src-id-taken: an id installed from the official index is taken on the private listing, named "EVE-Cyno Marketplace"', c3.find(c => c.id === 'shared.id' && c.sourceId === A)?.idTaken?.by === OFFICIAL_SOURCE_NAME && c3.find(c => c.id === 'shared.id' && !c.sourceId)?.idTaken === undefined);
  bound.set('shared.id', GONE);
  const c4 = rs<MarketView>(await call('market.view')).cards;
  bound.set('shared.id', 'busy');
  const c5 = rs<MarketView>(await call('market.view')).cards;
  check('HU-src-id-taken: an id bound to a source that is gone (removed or unknown) reads taken with no name; records that are held read taken (in doubt)',
    c4.every(c => c.id !== 'shared.id' || J(c.idTaken) === J({ by: null, origin: 'source' })) && c5.every(c => c.id !== 'shared.id' || J(c.idTaken) === J({ by: null, origin: 'source' })));
  // A private card of an id installed from another origin (bundled, manual, official) is taken, never "Installed"
  const aCat = a.cat;
  a.cat = catalog([...['bund.id', 'man.id', 'off.id'].map(id => ({ ...listing(id, id), sourceId: A } as Listing))]);
  builtInIds.add('bund.id');
  const cb = rs<MarketView>(await call('market.view')).cards.find(c => c.id === 'bund.id' && c.sourceId === A);
  check('HM-private-card-bundled-id-taken: a private card of a bundled id is idTaken, not installed', cb?.idTaken !== undefined && J(cb.idTaken) === J({ by: null, origin: 'bundled' }) && cb.installed === null && cb.update === null && cb.builtIn === false, J(cb));
  reg.set('man.id', '0.9.0');
  const cm = rs<MarketView>(await call('market.view')).cards.find(c => c.id === 'man.id' && c.sourceId === A);
  check('HM-private-card-manual-id-taken: a private card of a manually installed id (no binding) is idTaken', cm?.idTaken !== undefined && J(cm.idTaken) === J({ by: null, origin: 'manual' }) && cm.installed === null, J(cm));
  reg.set('off.id', '2.0.0'); bound.set('off.id', null);
  const co = rs<MarketView>(await call('market.view')).cards.find(c => c.id === 'off.id' && c.sourceId === A);
  check('HM-private-card-official-id-taken: a private card of an official id is idTaken, named "EVE-Cyno Marketplace"', co?.idTaken?.by === OFFICIAL_SOURCE_NAME && co.idTaken.origin === 'official' && co.installed === null, J(co));
  bound.delete('off.id'); reg.delete('off.id'); reg.delete('man.id'); builtInIds.delete('bund.id'); a.cat = aCat;
  bound.delete('shared.id'); reg.delete('shared.id');
  // entry
  const e1 = await call('market.entry', { id: 'com.brask.jf', sourceId: A });
  const e2 = await call('market.entry', { id: 'com.brask.jf' });
  const e3 = await call('market.entry', { id: 'com.brask.jf', sourceId: B });
  const e4 = await call('market.entry', { id: 'shared.id', sourceId: A });
  const e5 = await call('market.entry', { id: 'com.brask.jf', sourceId: 'zz' });
  check('HU-src-entry: the page of a private listing is asked with its sourceId and carries the source; without it the official catalog is searched (not_found); a source with no catalog is not_found; a bad sourceId is bad_params',
    e1.ok && (e1.result as MarketPage).sourceName === 'Brask Logistics' && (e1.result as MarketPage).sourceId === A && reasonOf(e2) === 'not_found' && reasonOf(e3) === 'not_found'
    && e4.ok && (e4.result as MarketPage).name === 'Shared Brask' && reasonOf(e5) === 'bad_params', [e1, e2, e3, e4, e5].map(reasonOf).join());
  // visible and events
  client.cat = null; client.st = { phase: 'idle', held: null };
  check('HU-src-visible: the marketplace is visible while any source holds a verified catalog, the official one empty', rs<MarketView>(await call('market.view')).visible === true);
  a.cat = null;
  check('HU-src-visible: and not when none does', rs<MarketView>(await call('market.view')).visible === false);
  const ev0 = events0(srv);
  void ev0;
  check('HU-src-onchange: one listener on the sources while running; stop removes it', subs.length === 1);
  stop();
  check('HU-src-onchange: after stop no listener is left', subs.length === 0);
}
function events0(_s: HostUiServer): number { return 0; }

// A card's and a page's "revoked" read the index the listing comes from. A listing that is not installed asks with
// `from` (its source, or null the official index); an installed one with its own binding (`from` undefined). The fake applies the rule of
// market/revocation.ts Revocations.revocationOf (the official index reaches every plugin; a source only its own); selftest-revoke tests that rule.
async function sourceRevokedChecks(): Promise<void> {
  const { srv, call } = mkServer();
  const client = new FakeClient();
  client.cat = catalog([listing('shared.id', 'Shared Official'), listing('off.bad', 'Official Bad')]);
  client.st = { phase: 'ok', held, checkedAt: 1 };
  const A = '00000000000000a1', B = '00000000000000b2';
  const names = new Map([[A, 'Brask Logistics'], [B, 'Vael Industries']]);
  const a = new SrcClient(), b = new SrcClient();
  a.cat = catalog([{ ...listing('com.brask.jf', 'JF Transport'), sourceId: A } as Listing, { ...listing('shared.id', 'Shared Brask'), sourceId: A } as Listing,
    { ...listing('off.bad', 'Brask Bad'), sourceId: A } as Listing]);
  a.st = { phase: 'ok', held, checkedAt: 1 };
  b.cat = catalog([{ ...listing('shared.id', 'Shared Vael'), sourceId: B } as Listing]);
  b.st = { phase: 'ok', held, checkedAt: 1 };
  const bound = new Map<string, string | null>();
  const reg = new Map<string, string>();
  const sources: MarketUiSources = {
    sourceIds: () => [A, B], client: id => (id === A ? a : id === B ? b : undefined) as never, source: id => (names.has(id) ? { name: names.get(id)! } : undefined),
    onChange: () => () => undefined, boundSource: id => bound.get(id),
  };
  const official = new Map<string, string>([['off.bad@1.2.0', 'official reason']]);
  const bySource = new Map<string, string>([[`${A}:com.brask.jf@1.2.0`, 'brask reason'], [`${A}:shared.id@1.0.0`, 'brask installed reason'], [`${A}:shared.id@1.2.0`, 'brask listed reason']]);
  const asked: string[] = [];
  const revocationOf = (id: string, v: string, from?: string | null): { reason: string; date: string } | null => {
    asked.push(`${id}@${v}:${from === undefined ? 'bound' : String(from)}`);
    const o = official.get(`${id}@${v}`);
    if (o !== undefined) return { reason: o, date: '2026-11-01' };
    if (from === null) return null;
    const sides = from !== undefined ? [from] : bound.get(id) ? [bound.get(id)!] : [];
    for (const s of sides) { const r = bySource.get(`${s}:${id}@${v}`); if (r !== undefined) return { reason: r, date: '2026-11-02' }; }
    return null;
  };
  const stop = registerMarket(srv, { client, installedVersion: id => reg.get(id) ?? null, builtIn: () => false, sources, revocationOf });
  const cards = async () => rs<MarketView>(await call('market.view')).cards;
  const card = (cs: MarketView['cards'], id: string, src?: string) => cs.find(c => c.id === id && c.sourceId === src);
  const page = async (id: string, src?: string) => rs<MarketPage>(await call('market.entry', { id, ...(src !== undefined ? { sourceId: src } : {}) }));
  // nothing installed: each listing asks with the index it comes from
  const c1 = await cards();
  const p1 = await page('com.brask.jf', A);
  check('HU-src-revoked-own: a private listing that is not installed shows its own source\'s revocation (card and page)',
    card(c1, 'com.brask.jf', A)?.revoked === true && p1.revoked === true && p1.revokedReason === 'brask reason', J([card(c1, 'com.brask.jf', A), p1.revokedReason]));
  check('HU-src-revoked-official-reach: the official index\'s revocation marks the official card and a private card of the same id (Q7)',
    card(c1, 'off.bad')?.revoked === true && card(c1, 'off.bad', A)?.revoked === true, J(c1.filter(c => c.id === 'off.bad')));
  check('HU-src-revoked-from: a listing not installed asks with `from` = its source, the official one with null', asked.includes(`com.brask.jf@1.2.0:${A}`) && asked.includes('shared.id@1.2.0:null')
    && asked.includes(`shared.id@1.2.0:${B}`), J(asked));
  // shared.id installed from A at 1.0.0 (A revoked that version): only A's card shows it; the official and B's cards (taken) do not
  bound.set('shared.id', A); reg.set('shared.id', '1.0.0');
  asked.length = 0;
  const c2 = await cards();
  const pOff = await page('shared.id'), pB = await page('shared.id', B), pA = await page('shared.id', A);
  check('HU-src-revoked-other-index: A\'s revocation of the copy installed from A marks neither the official card nor B\'s card of the same id (card and page)',
    card(c2, 'shared.id')?.revoked === false && card(c2, 'shared.id', B)?.revoked === false && pOff.revoked === false && pOff.revokedReason === undefined
    && pB.revoked === false && pB.revokedReason === undefined, J([card(c2, 'shared.id'), card(c2, 'shared.id', B), pOff.revokedReason, pB.revokedReason]));
  check('HU-src-revoked-installed: the installed card of A asks with the binding at the installed version and shows A\'s revocation',
    card(c2, 'shared.id', A)?.installed === '1.0.0' && card(c2, 'shared.id', A)?.revoked === true && pA.revokedReason === 'brask installed reason' && asked.includes('shared.id@1.0.0:bound'), J([card(c2, 'shared.id', A), asked]));
  stop();
}

async function sourceInstallChecks(): Promise<void> {
  const { srv, call } = mkServer();
  const A = '00000000000000a1';
  const a = new SrcClient();
  a.cat = catalog([{ ...listing('com.brask.jf', 'JF Transport', { source: 'https://brask.example/jf' }), sourceId: A } as Listing]);
  const off = new FakeClient();
  off.cat = catalog([listing('off.tools', 'Official Tool', { source: 'https://example.org/off' })]);
  const installer = new FakeInstaller();
  const opened: string[] = [];
  registerMarketInstall(srv, { client: off, sources: { client: id => (id === A ? a : undefined) as never }, installer, open: async url => { opened.push(url); } });
  await call('market.install', { id: 'off.tools' }, true);
  await call('market.install', { id: 'com.brask.jf', sourceId: A }, true);
  check('HU-src-install: an official id installs from the official index (no source), a private listing installs from its source', J(installer.calls) === J(['off.tools', 'com.brask.jf']) && J(installer.withSource) === J([undefined, A]), J(installer.withSource));
  const bad = await call('market.install', { id: 'com.brask.jf', sourceId: 'zz' }, true);
  check('HU-src-install: a sourceId that is not 16 hex digits is bad_params and installs nothing', reasonOf(bad) === 'bad_params' && installer.calls.length === 2);
  const o1 = await call('market.openSource', { id: 'com.brask.jf', sourceId: A }, true);
  const o2 = await call('market.openSource', { id: 'com.brask.jf' }, true);
  check('HU-src-open-source: a private listing opens its own source page; the same id without a sourceId is looked up in the official catalog only (not_found)',
    o1.ok && opened[0] === 'https://brask.example/jf' && reasonOf(o2) === 'not_found', `${opened.join()} ${reasonOf(o1)} ${reasonOf(o2)}`);
}

async function sourceUpdateChecks(): Promise<void> {
  const { srv, call } = mkServer();
  const A = '00000000000000a1';
  const state: IndexState = { phase: 'ok', held: null, checkedAt: 1 } as never;
  const row = (id: string, sourceId?: string) => ({ id, type: 'plugin' as const, name: id, colorClass: 'c-x', from: '1.0.0', to: '1.1.0', review: false, skipped: false, phase: 'available' as const, ...(sourceId ? { sourceId } : {}) });
  const updates = { view: () => ({ index: state, auto: true, rows: [row('com.brask.jf', A), row('off.tools')], upToDate: 1 }), update: async () => row('com.brask.jf', A), setAuto: () => undefined, onChange: () => () => undefined };
  const sources: UpdatesSources = { sourceOf: id => (id === 'com.brask.jf' ? { id: A, name: 'Brask Logistics' } : undefined), states: () => [{ id: A, name: 'Brask Logistics', state: state, gate: 'open' }] as never };
  registerMarketUpdates(srv, { updates: updates as never, sources });
  const v = rs<PluginUpdatesView>(await call('market.updates'));
  const r1 = v.rows.find(r => r.id === 'com.brask.jf'), r2 = v.rows.find(r => r.id === 'off.tools');
  check('HU-src-updates: an update row of a private source names it (sourceId, sourceName); an official row carries neither; the view lists the sources\' lines',
    r1?.sourceId === A && r1.sourceName === 'Brask Logistics' && r2 !== undefined && !('sourceId' in r2) && !('sourceName' in r2) && v.sources?.length === 1 && v.sources[0].name === 'Brask Logistics', J(v));
  const u = rs<{ sourceName?: string }>(await call('market.update', { id: 'com.brask.jf' }, true));
  check('HU-src-updates: the answer of an update names the source too', u.sourceName === 'Brask Logistics', J(u));
  registerMarketUpdates(mkServer().srv, { updates: updates as never });
  const plain = rs<PluginUpdatesView>(await (async () => { const m = mkServer(); registerMarketUpdates(m.srv, { updates: updates as never }); return m.call('market.updates'); })());
  check('HU-src-updates: without private sources the view has no sources key and no row names one', !('sources' in plain) && plain.rows.every(r => !('sourceName' in r)), J(plain));
}

async function sourcePromptChecks(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-hup-'));
  try {
    const staged: ManifestV1 = { id: 'acme.buyer', name: 'Buyer', version: '1.0.0', engines: { 'eve-cyno-api': '^1.0.0' }, main: 'index.html', activationEvents: ['onStartup'], permissions: { characters: 'all', notifications: true } as PermissionsV1, contributes: {} };
    // The host decides what the Source row says: a private source (by name, the not-reviewed kind), the official index (its name), or nothing at all.
    const cases: [string, SourceIndex | undefined, Pick<PromptView, 'sourceKind' | 'sourceName'>][] = [
      ['names the private source', { kind: 'private', name: 'Brask Logistics' }, { sourceKind: 'private', sourceName: 'Brask Logistics' }],
      ['of the official index names it', { kind: 'official' }, { sourceKind: 'official', sourceName: OFFICIAL_SOURCE_NAME }],
      ['with no sourceIndex names no index (never the official one by default)', undefined, {}],
    ];
    for (const [label, index, want] of cases) {
      const store = new GrantStore(path.join(dir, `g-${index?.kind ?? 'none'}.json`));
      store.load();
      const q = new PromptQueue<PromptView>();
      const views: PromptView[] = [];
      q.onCurrent(c => { if (c) { views.push(c.item); q.answer(c.id, { decision: 'deny' }); } });
      let seq = 0;
      const view = productPromptView({ reserve: () => `p${++seq}`, manifestOf: () => undefined, isViewShown: () => false, colorClass: () => 'c-x' });
      await ensureGrant(store, new UiPrompter({ queue: q, view }), staged, {}, undefined, { recordDeny: false, source: 'market', ...(index ? { sourceIndex: index } : {}) });
      const got = views[0] ? { ...('sourceKind' in views[0] ? { sourceKind: views[0].sourceKind } : {}), ...('sourceName' in views[0] ? { sourceName: views[0].sourceName } : {}) } : null;
      check(`HU-src-prompt: the install prompt ${label}`, views.length === 1 && J(got) === J(want), J(views[0]));
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

async function sourceRowChecks(): Promise<void> {
  const D = ['revoked', 'source_removed', 'source_unknown', 'source_busy'] as const;
  const base = { userOff: false, granted: false };
  check('HU-src-first-run: eligible when nothing holds the plugin; not when the user turned it off, it has a grant, or a revocation or any source hold keeps it off',
    firstRunEligible({ ...base, disabledBy: undefined }) && !firstRunEligible({ ...base, userOff: true, disabledBy: undefined }) && !firstRunEligible({ ...base, granted: true, disabledBy: undefined })
    && firstRunEligible({ ...base, disabledBy: 'consent' }) && firstRunEligible({ ...base, disabledBy: 'user' }) && D.every(x => !firstRunEligible({ ...base, disabledBy: x })), D.map(x => firstRunEligible({ ...base, disabledBy: x })).join());
  const rec = (source?: string, sourceUrl?: string) => ({ get: (id: string) => (id === 'p' ? { source, sourceUrl } : undefined) }) as never;
  const store = (known: Record<string, string>, binding: string | undefined, boom = false) => ({
    get: (id: string) => { if (boom) throw new Error('x'); return known[id] ? { id, name: known[id] } : undefined; }, bindingOf: () => binding,
  }) as never;
  const A = '00000000000000a1';
  check('HU-src-plugin-source: bound to a listed source: its id and name', J(pluginSourceOf('p', { records: rec(A, 'https://x.example/a/index.json'), store: store({ [A]: 'Brask' }, undefined) })) === J({ id: A, name: 'Brask' }));
  check('HU-src-plugin-source: a removed or unknown source reads as off with the record\'s address (no scheme, no index.json)',
    J(pluginSourceOf('p', { records: rec(A, 'https://x.example/a/index.json'), store: store({}, 'removed') })) === J({ off: 'removed', address: 'x.example/a' })
    && J(pluginSourceOf('p', { records: rec(A, 'https://x.example/index.json'), store: store({}, 'unknown') })) === J({ off: 'unknown', address: 'x.example' }));
  check('HU-src-plugin-source: an official plugin, no record, a source with no verdict (held store) or a read that throws shows nothing',
    pluginSourceOf('p', { records: rec(undefined), store: store({}, undefined) }) === undefined && pluginSourceOf('q', { records: rec(A), store: store({}, 'removed') }) === undefined
    && pluginSourceOf('p', { records: rec(A, 'https://x.example/index.json'), store: store({}, undefined) }) === undefined && pluginSourceOf('p', { records: rec(A), store: store({}, undefined, true) }) === undefined);
  // Every row of Settings > Plugins names where it came from: a private source's name, the official index, "Installed from a file", "From folder"; a bundled plugin names none
  const row = (id: string, kind: 'market' | 'manual' | 'bundled' | undefined, o: { folder?: boolean; rec?: ReturnType<typeof rec>; st?: ReturnType<typeof store> } = {}) =>
    rowSourceOf(id, { records: o.rec ?? rec(undefined), store: o.st ?? store({}, undefined), kind: () => kind, fromFolder: () => o.folder === true });
  check('HU-src-row-source: official, a file copy and the folder plugin have their lines; a bundled plugin and an unknown kind none',
    J(row('p', 'market')) === J({ id: 'official', name: OFFICIAL_SOURCE_NAME }) && J(row('p', 'manual')) === J({ id: 'file', name: 'Installed from a file' })
    && J(row('p', 'manual', { folder: true })) === J({ id: 'folder', name: 'From folder' }) && row('p', 'bundled') === undefined && row('p', undefined) === undefined);
  check('HU-src-row-source: a private source (listed or off) keeps its own line; a bound plugin of a source with no verdict is not called official',
    J(row('p', 'market', { rec: rec(A, 'https://x.example/a/index.json'), st: store({ [A]: 'Brask' }, undefined) })) === J({ id: A, name: 'Brask' })
    && J(row('p', 'market', { rec: rec(A, 'https://x.example/a/index.json'), st: store({}, 'removed') })) === J({ off: 'removed', address: 'x.example/a' })
    && row('p', 'market', { rec: rec(A, 'https://x.example/a/index.json'), st: store({}, undefined) }) === undefined);
  check('HU-src-row-source: a throw shows nothing', rowSourceOf('p', { records: rec(undefined), store: store({}, undefined), kind: () => { throw new Error('x'); }, fromFolder: () => false }) === undefined);
  // The registry's prompts name the index from the install record and the store; a source no longer listed by a fixed text, never as the official index.
  const PR = (name: string) => J({ kind: 'private', name });
  check('HU-src-prompt-index: an official record names the official index; a listed source its name; a removed one "a removed source"; anything else "an unknown source"',
    J(sourceIndexOf('p', { records: rec(undefined), store: store({}, undefined) })) === J({ kind: 'official' })
    && J(sourceIndexOf('p', { records: rec(A, 'https://x.example/index.json'), store: store({ [A]: 'Brask' }, 'bound') })) === PR('Brask')
    && J(sourceIndexOf('p', { records: rec(A, 'https://x.example/index.json'), store: store({}, 'removed') })) === PR(REMOVED_SOURCE_TEXT)
    && J(sourceIndexOf('p', { records: rec(A, 'https://x.example/index.json'), store: store({}, 'unknown') })) === PR(UNKNOWN_SOURCE_TEXT)
    && J(sourceIndexOf('p', { records: rec(A, 'https://x.example/index.json'), store: store({}, 'busy') })) === PR(UNKNOWN_SOURCE_TEXT)
    && J(sourceIndexOf('p', { records: rec(A, 'https://x.example/index.json') })) === PR(UNKNOWN_SOURCE_TEXT)
    && J(sourceIndexOf('q', { records: rec(undefined), store: store({}, undefined) })) === PR(UNKNOWN_SOURCE_TEXT)
    && J(sourceIndexOf('p', { records: rec(A), store: store({}, undefined, true) })) === PR(UNKNOWN_SOURCE_TEXT)
    && REMOVED_SOURCE_TEXT === 'a removed source' && UNKNOWN_SOURCE_TEXT === 'an unknown source');
  check('HU-src-address: addressOf drops the scheme and index.json; garbage is empty', addressOf('https://plugins.brask.example/eve-cyno/index.json') === 'plugins.brask.example/eve-cyno' && addressOf('nope') === '' && addressOf(undefined) === '');
}

// ---- market.shot and market.shotsAllow  -------------------------------------------------------------------

const sha256 = (b: Buffer): string => crypto.createHash('sha256').update(b).digest('hex');
/** valid.png with one ancillary tEXt chunk after IHDR that pads the file to exactly `total` bytes. */
function paddedPng(total: number): Buffer {
  const base = fs.readFileSync(path.resolve(__dirname, '../test/fixtures/shots/valid.png'));
  const at = 8 + 12 + 13;
  const data = Buffer.alloc(total - base.length - 12, 0x61);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write('tEXt', 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([base.subarray(0, at), head, data, crc, base.subarray(at)]);
}

async function shotChecks(): Promise<void> {
  const small = fs.readFileSync(path.resolve(__dirname, '../test/fixtures/shots/valid.png'));
  const big = paddedPng(1_048_576);
  const shotOf = (b: Buffer, caption: string): ListingShot => ({ url: `${MARKET_URL_PREFIX}shots/${sha256(b)}.png`, sha256: sha256(b), size: b.length, width: 320, height: 320, caption });
  const sSmall = shotOf(small, 'Small'), sBig = shotOf(big, 'Big');
  const served = new Map<string, Buffer>([[sSmall.url, small], [sBig.url, big]]);
  const fetched: string[] = [];
  const fetch = (async (url: string) => {
    fetched.push(url);
    const b = served.get(url);
    return b ? { ok: true, status: 200, body: Buffer.from(b), etag: null } : { ok: false, error: 'http_status', status: 404 };
  }) as unknown as typeof fetchBounded;
  const client = new FakeClient();
  const withShots = listing('s.shots', 'Shots', { source: null, versions: [ver('1.0.0', { screenshots: [sSmall, sBig] })] });
  client.cat = catalog([withShots]);
  client.st = { phase: 'ok', held, checkedAt: 1 };
  const A = '00000000000000a1';
  const priv = new SrcClient();
  priv.cat = catalog([{ ...listing('p.shots', 'Private', { versions: [ver('1.0.0', { screenshots: [sSmall] })] }), sourceId: A } as Listing]);
  priv.st = { phase: 'ok', held, checkedAt: 1 };
  const sources: MarketUiSources = { sourceIds: () => [A], client: id => (id === A ? priv : undefined) as never, source: id => (id === A ? { name: 'Priv' } : undefined), onChange: () => () => undefined, boundSource: () => undefined };
  const made: string[] = []; // every temp dir goes in the sweep's evecyno-selftest-* family and is removed even when a check throws
  const mk = (): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-selftest-hostui-shots-')); made.push(d); return d; };
  try {
    const dir = mk();
    let on = false;
    const shots = new MarketShots({ fetch, dir, now: Date.now, userAgent: 'EVE-Cyno/0.0.0-test', allowLoopbackHttp: false, checkOn: () => on, catalog: () => client.cat, log: () => undefined });
    const { srv, call } = mkServer();
    const stop = registerMarket(srv, { client, installedVersion: () => null, builtIn: () => false, sources, shots });
    const R = (r: HostReply): { state?: string; url?: string } => (r.ok ? r.result as { state?: string; url?: string } : {});

    const bad = await Promise.all([{ id: 's.shots', index: '1' }, { id: 's.shots', index: 5 }, { id: 's.shots', index: -1 }, { id: 's.shots', index: 1.5 }, { index: 0 }, { id: '', index: 0 }, { id: 7, index: 0 }, { id: 'x'.repeat(257), index: 0 }, { id: 's.shots' }, 5]
      .map(p => call('market.shot', p)));
    check('HU-shot-bad-params: a string, 5, -1 or 1.5 for the index, a missing, empty, 257-character or non-string id, no index and a non-object are bad_params', bad.every(r => code(r) === 'bad_params'), bad.map(code).join());
    const badAllow = await Promise.all([{}, { id: '' }, { id: 7 }, 5].map(p => call('market.shotsAllow', p, true)));
    check('HU-shot-bad-params: market.shotsAllow checks its id the same way', badAllow.every(r => code(r) === 'bad_params'), badAllow.map(code).join());
    const nf = await Promise.all([call('market.shot', { id: 'nope.x', index: 0 }), call('market.shot', { id: 's.shots', index: 2 }), call('market.shot', { id: 's.shots', index: 0, sourceId: A }),
      call('market.shot', { id: 'p.shots', index: 0 }), call('market.shot', { id: 'p.shots', index: 0, sourceId: A }), call('market.shot', { id: '__proto__', index: 0 }), call('market.shotsAllow', { id: 'p.shots' }, true), call('market.shotsAllow', { id: 'nope.x' }, true), call('market.shotsAllow', { id: 's.shots', sourceId: A }, true)]);
    check('HU-shot-not-found: an unknown id, an index past the list, any sourceId and a private-source listing are not_found (also for shotsAllow)', nf.every(r => code(r) === 'not_found'), nf.map(code).join());
    const allowSrcOrder = [code(await call('market.shotsAllow', { id: 's.shots', sourceId: A }, true, 2)), code(await call('market.shotsAllow', { id: 's.shots', sourceId: A })), code(await call('market.shotsAllow', { id: '', sourceId: A }, true))];
    check('HU-shot-allow-sourceid-order: shotsAllow with a sourceId checks main window, gesture and params before not_found', allowSrcOrder.join() === 'not_permitted,not_permitted,bad_params', allowSrcOrder.join());
    check('HU-shot-main-only: both calls from a pop-out are not_permitted', code(await call('market.shot', { id: 's.shots', index: 0 }, false, 2)) === 'not_permitted' && code(await call('market.shotsAllow', { id: 's.shots' }, true, 2)) === 'not_permitted');
    check('HU-shot-allow-gesture: market.shotsAllow without a gesture is not_permitted', code(await call('market.shotsAllow', { id: 's.shots' })) === 'not_permitted' && code(await call('market.shotsAllow', { id: 's.shots' }, 'yes')) === 'not_permitted');
    const nFetch0 = fetched.length;
    const forged = await call('market.shot', { id: 's.shots', index: 0, allowed: true });
    check('HU-shot-allowed-from-session-only: with checks off an `allowed: true` param is ignored: off, and no fetch', R(forged).state === 'off' && fetched.length === nFetch0, J(forged));
    const al = await call('market.shotsAllow', { id: 's.shots' }, true);
    const after = await call('market.shot', { id: 's.shots', index: 0 });
    check('HU-shot-allow-then-fetch: after shotsAllow with a gesture the same call fetches and answers a data: URL', al.ok && R(after).state === 'ok' && R(after).url === `data:image/png;base64,${small.toString('base64')}` && fetched.length === nFetch0 + 1, J(after).slice(0, 80));
    const bigR = R(await call('market.shot', { id: 's.shots', index: 1 }));
    const b64 = bigR.url?.startsWith('data:image/png;base64,') ? bigR.url.slice('data:image/png;base64,'.length) : '';
    check('HU-shot-max-size: a 1,048,576-byte shot gives 1,398,104 base64 characters that decode byte for byte', big.length === 1_048_576 && b64.length === 1_398_104 && Buffer.from(b64, 'base64').equals(big), `${big.length} ${b64.length}`);

    client.on = false;
    const v = await call('market.entry', { id: 's.shots' });
    const page = v.ok ? v.result as MarketPage : null;
    const text = J(page);
    check('HU-shot-page: pageOf lists caption, width and height of each shot and shotsOff, and never a URL, a sha256 or a size',
      page !== null && J(page.shots) === J([{ caption: 'Small', width: 320, height: 320 }, { caption: 'Big', width: 320, height: 320 }]) && page.shotsOff === true
      && !text.includes('http') && !text.includes('sha256') && !text.includes(sSmall.sha256) && !text.includes(sBig.sha256) && !text.includes('"size"'), text.slice(0, 300));
    const pv = await call('market.entry', { id: 'p.shots', sourceId: A });
    const ppage = pv.ok ? pv.result as MarketPage : null;
    check('HU-shot-page-private: a private-source page has shots: []', ppage !== null && J(ppage.shots) === '[]', J(ppage?.shots));
    client.on = false;
    const offPage = await call('market.entry', { id: 's.shots' });
    check('HU-shot-page-off: shotsOff is true while update checks are off and false while on', offPage.ok && (offPage.result as MarketPage).shotsOff === true && (await (async () => { client.on = true; const r = await call('market.entry', { id: 's.shots' }); return r.ok && (r.result as MarketPage).shotsOff === false; })()));
    stop();

    // A switch change through wireUpdateCheck clears the allowed set at once, a double toggle included.
    const dir2 = mk();
    const sw = new UpdateCheckSwitch(() => false);
    const fns = new Set<(on: boolean) => void>();
    const updater = { onCheck: (fn: (on: boolean) => void) => { fns.add(fn); return () => { fns.delete(fn); }; } };
    const setCheck = (b: boolean): void => { for (const fn of [...fns]) fn(b); };
    const fetched2: string[] = [];
    const fetch2 = (async (url: string) => { fetched2.push(url); return { ok: true, status: 200, body: Buffer.from(small), etag: null }; }) as unknown as typeof fetchBounded;
    const shots2 = new MarketShots({ fetch: fetch2, dir: dir2, now: Date.now, userAgent: 'EVE-Cyno/0.0.0-test', allowLoopbackHttp: false, checkOn: () => sw.on(), catalog: () => client.cat, log: () => undefined });
    const off = wireUpdateCheck({ check: sw, updater, market: { checkChanged: () => undefined }, updates: null, shots: shots2 });
    const h2 = mkServer();
    const stop2 = registerMarket(h2.srv, { client, installedVersion: () => null, builtIn: () => false, shots: shots2 });
    setCheck(false);
    await h2.call('market.shotsAllow', { id: 's.shots' }, true);
    setCheck(true);
    setCheck(false);
    const cleared = await h2.call('market.shot', { id: 's.shots', index: 0 });
    check('HU-shot-switch-clears: allow, then the switch on and off: the next call is off again and nothing was fetched', R(cleared).state === 'off' && fetched2.length === 0, J(cleared).slice(0, 80));
    await h2.call('market.shotsAllow', { id: 's.shots' }, true);
    const again = await h2.call('market.shot', { id: 's.shots', index: 0 });
    check('HU-shot-switch-clears: an allow after the change works again', R(again).state === 'ok' && fetched2.length === 1);
    off();
    // A throwing market or updates listener never leaves the screenshot allowances in place: the shots are told first.
    const fns3 = new Set<(on: boolean) => void>();
    const sw3 = new UpdateCheckSwitch(() => false);
    let told3 = 0;
    const off3 = wireUpdateCheck({ check: sw3, updater: { onCheck: fn => { fns3.add(fn); return () => { fns3.delete(fn); }; } }, market: { checkChanged: () => { throw new Error('boom'); } }, updates: null, shots: { checkChanged: () => { told3++; } } });
    try { for (const fn of [...fns3]) fn(true); } catch { /* the throw is the market's; only the shots call matters */ }
    check('HU-shot-switch-clears: a throwing market.checkChanged still clears the shots', told3 === 1, String(told3));
    off3();
    stop2();
  } finally {
    for (const d of made) fs.rmSync(d, { recursive: true, force: true });
  }
}

void main();
