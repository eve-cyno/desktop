// Node-only self-test of the presentation model (appearance, tile summaries, permission lines): node dist/selftest-present.js
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ICONS, PALETTE, fnv1a32, iconFor, paletteClass } from './appearance';
import { emptyGranted } from './grants';
import type { Granted } from './grants';
import { parseManifest } from './manifest';
import { permLines, permSummary, scopeLabel, readObject, optionalOnly, capName, NAME_CAP } from './permtext';
import { MAX_TITLE, TileStore, cut } from './tiles';
import manifestSchema from './schemas/manifest.v1.json';
import labels from './schemas/scope-labels.json';
import scopes from './schemas/esi-scopes.json';
import { selftest } from './selfcheck';

const suite = selftest('present');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const codeOf = (fn: () => unknown): string => { try { fn(); return 'ok'; } catch (e) { return (e as { code?: string }).code ?? 'other'; } };
const man = (over: Record<string, unknown> = {}, contributes: Record<string, unknown> = {}) => parseManifest({
  id: 'dev.test.present', name: 'Present', version: '1.0.0', engines: { 'eve-cyno-api': '^1.0' }, main: 'index.html',
  contributes: { commands: [{ id: 'go', title: 'Go' }], ...contributes }, ...over,
});

// ---- appearance ----------------------------------------------------------------------------------------------------
{
  check('AP-nearest', paletteClass({ id: 'a.b.c', color: '#ff8000' }) === 'c-intel' && paletteClass({ id: 'a.b.c', color: '#7d8bff' }) === 'c-fleets' &&
    paletteClass({ id: 'a.b.c', color: '#00ff00' }) === 'c-abyss' && paletteClass({ id: 'a.b.c', color: '#FF8C3D' }) === 'c-intel');
  const id = 'dev.evecyno.hello';
  const want = PALETTE[fnv1a32(id) % 7].cls;
  check('AP-hash-stable', paletteClass({ id }) === paletteClass({ id }) && paletteClass({ id }) === want && fnv1a32('a') === 0xe40c292c, `${want} ${fnv1a32('a').toString(16)}`);
  const NAMES = 'radar flag vortex grid truck spark cpu rocket wrench chart coin map crosshair book clock box satellite asteroid planet factory compass plugin'.split(' ');
  check('AP-icon-known', NAMES.length === 22 && JSON.stringify([...ICONS].sort()) === JSON.stringify([...NAMES].sort()) && NAMES.every(n => iconFor({ icon: n }) === n), String(ICONS.length));
  check('AP-icon-unknown', iconFor({}) === 'plugin' && iconFor({ icon: 'starmap' }) === 'plugin' && iconFor({ icon: 'layers' }) === 'plugin' && iconFor({ icon: '' }) === 'plugin');
  const pat = (manifestSchema.properties.icon as { pattern?: string }).pattern;
  check('AP-icon-pattern', pat === '^[a-z]{1,24}$', String(pat));
  check('AP-manifest-fields', codeOf(() => man({ color: 'orange' })) === 'bad_manifest' && codeOf(() => man({ color: '#ff80' })) === 'bad_manifest' &&
    man({ color: '#FF8000' }).color === '#ff8000' && codeOf(() => man({ description: 'x'.repeat(201) })) === 'bad_manifest' &&
    codeOf(() => man({ description: 'two\nlines' })) === 'bad_manifest' && man({ description: ' Does things ' }).description === 'Does things');
}

// ---- manifest: tile action -----------------------------------------------------------------------------------------
{
  check('MAN-tile-action',
    codeOf(() => man({}, { tile: { action: { command: 'nope', label: 'Go' } } })) === 'bad_manifest' &&
    codeOf(() => man({}, { tile: { action: { command: 'go', label: 'x'.repeat(21) } } })) === 'bad_manifest' &&
    codeOf(() => man({}, { tile: { action: { command: 'go', label: 'x'.repeat(20) } } })) === 'ok' &&
    JSON.stringify(man({}, { tile: { action: { command: 'go', label: 'Go' } } }).contributes.tile) === '{"action":{"command":"go","label":"Go"}}');
}

// ---- tiles ---------------------------------------------------------------------------------------------------------
type Fake = { t: number; timers: { id: number; at: number; fn: () => void }[]; store: (file?: string) => TileStore; advance(ms: number): void };
function fake(): Fake {
  const f: Fake = {
    t: 1_000_000, timers: [],
    store: (file = '') => new TileStore(file, {
      now: () => f.t,
      timers: {
        set: (fn, ms) => { const h = { id: f.timers.length + 1, at: f.t + ms, fn }; f.timers.push(h); return h; },
        clear: h => { f.timers = f.timers.filter(x => x !== h); },
      },
    }),
    advance(ms) {
      const end = f.t + ms;
      for (;;) {
        const due = f.timers.filter(x => x.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        f.timers = f.timers.filter(x => x !== due);
        f.t = due.at;
        due.fn();
      }
      f.t = end;
    },
  };
  return f;
}
{
  const long = 'x'.repeat(45);
  const s = fake().store();
  s.set('p', { title: long });
  const title = s.get('p')?.title ?? '';
  const flag = '😀'; // one code point, two UTF-16 units
  const s2 = fake().store();
  s2.set('p', { title: 'a'.repeat(38) + flag + 'b'.repeat(10) });
  const t2 = s2.get('p')?.title ?? '';
  const s3 = fake().store();
  s3.set('p', { title: 'a'.repeat(39) + flag + 'b' });
  const t3 = s3.get('p')?.title ?? '';
  check('TILE-cut', Array.from(title).length === MAX_TITLE && title.endsWith('…') && title === 'x'.repeat(39) + '…' &&
    Array.from(t2).length === 40 && t2.endsWith('…') && t2.includes(flag) && !/[\ud800-\udbff](?![\udc00-\udfff])/.test(t3) && t3 === 'a'.repeat(39) + '…' &&
    cut('short', 40) === 'short' && cut('x'.repeat(40), 40) === 'x'.repeat(40), `${title.length} ${Array.from(t2).length}`);
  const l = fake().store();
  l.set('p', { lines: ['a'.repeat(70), 'b', 'c'] });
  check('TILE-lines-max', codeOf(() => fake().store().set('p', { lines: ['1', '2', '3', '4'] })) === 'bad_params' &&
    codeOf(() => fake().store().set('p', { lines: 'x' as unknown as string[] })) === 'bad_params' && l.get('p')?.lines.length === 3 && Array.from(l.get('p')?.lines[0] ?? '').length === 60);
  check('TILE-control-chars', codeOf(() => fake().store().set('p', { lines: ['a\u0007'] })) === 'bad_params' &&
    codeOf(() => fake().store().set('p', { title: 'a\nb' })) === 'bad_params' && codeOf(() => fake().store().set('p', { badge: 'a‮b' })) === 'bad_params');
  check('TILE-severity-default', fake().store().get('p') === undefined && (() => { const k = fake().store(); k.set('p', { lines: ['x'] }); return k.get('p')?.severity === 'normal'; })() &&
    codeOf(() => fake().store().set('p', { severity: 'warn' })) === 'bad_params' && codeOf(() => fake().store().set('p', { severity: 'info' })) === 'bad_params' &&
    (() => { const k = fake().store(); k.set('p', { severity: 'alert', badge: '123456789' }); return k.get('p')?.severity === 'alert' && k.get('p')?.badge === '1234567…'; })());
}
{
  const f = fake();
  const s = f.store();
  const seen: string[] = [];
  s.onChange(id => seen.push(`${id}:${s.get(id)?.lines[0]}`));
  s.set('p', { lines: ['one'] });                       // t = 0: applied at once
  const first = s.get('p')?.asOf;
  f.advance(500); s.set('p', { lines: ['two'] });       // inside the window
  f.advance(1000); s.set('p', { lines: ['three'] });    // t = 1.5 s, still inside
  const at15 = s.get('p')?.lines[0];
  f.advance(499);
  const at1999 = s.get('p')?.lines[0];
  f.advance(1);
  const at2 = s.get('p')?.lines[0];
  const other = f.store(); other.set('q', { lines: ['x'] });
  f.advance(10); s.set('q', { lines: ['y'] });          // another plugin has its own window
  check('TILE-throttle-coalesce', first === new Date(1_000_000).toISOString() && at15 === 'one' && at1999 === 'one' && at2 === 'three' &&
    JSON.stringify(seen) === JSON.stringify(['p:one', 'p:three', 'q:y']) && s.get('p')?.asOf === new Date(1_002_000).toISOString(), JSON.stringify(seen));
  f.advance(2010);                                      // a quiet window: the next update applies at once
  s.set('p', { lines: ['four'] });
  check('TILE-throttle-after-quiet', s.get('p')?.lines[0] === 'four' && f.timers.length === 0 && seen.length === 4, JSON.stringify(seen));
  s.set('p', { lines: ['five'] });
  s.flush();                                            // quit: the pending value is applied
  check('TILE-flush-applies-pending', s.get('p')?.lines[0] === 'five');
}
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-tiles-'));
  try {
    const file = path.join(dir, 'tiles.json');
    const f = fake();
    const s = f.store(file);
    s.set('p', { title: 'Hostiles', lines: ['3 in Jita'], severity: 'attention', badge: '3' });
    check('TILE-write-throttled', !fs.existsSync(file));
    f.advance(5000);
    check('TILE-write-after-delay', fs.existsSync(file));
    f.advance(100); s.set('p', { lines: ['later'] }); s.flush();
    const back = fake().store(file);
    check('TILE-persist', JSON.stringify(back.get('p')) === JSON.stringify(s.get('p')) && !!back.get('p')?.asOf && back.get('p')?.lines[0] === 'later', JSON.stringify(back.get('p')));
    back.forget('p'); back.flush();
    check('TILE-forget', fake().store(file).get('p') === undefined && back.get('p') === undefined);
    fs.writeFileSync(file, '{ not json');
    const c = fake().store(file);
    check('TILE-corrupt', c.get('p') === undefined && !fs.existsSync(file) && fs.readdirSync(dir).some(n => n.startsWith('tiles.json.corrupt-')));
    fs.writeFileSync(file, JSON.stringify({ version: 1, tiles: { a: { lines: ['x'], severity: 'info', asOf: 'now' }, b: { lines: ['ok'], severity: 'normal', asOf: '2026-01-01T00:00:00.000Z' }, c: { lines: ['1', '2', '3', '4'], severity: 'normal', asOf: 'x' } } }));
    const d = fake().store(file);
    check('TILE-bad-entries-dropped', d.get('a') === undefined && d.get('c') === undefined && d.get('b')?.lines[0] === 'ok');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

{
  // A due file write must not apply a coalesced update early: it is applied at the end of its own 2 s window.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-tiles-'));
  try {
    const f = fake();
    const s = f.store(path.join(dir, 'tiles.json'));
    s.set('p', { lines: ['one'] });
    f.advance(3500); s.set('p', { lines: ['two'] });
    f.advance(500); s.set('p', { lines: ['three'] });   // t = 4.0 s; the write timer is due at 5.0 s
    f.advance(1000);                                    // t = 5.0 s
    const at50 = s.get('p')?.lines[0];
    f.advance(500);                                     // t = 5.5 s
    check('TILE-write-keeps-window', at50 === 'two' && s.get('p')?.lines[0] === 'three', `${at50} ${s.get('p')?.lines[0]}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// ---- permission lines ----------------------------------------------------------------------------------------------
const grant = (over: Omit<Partial<Granted>, 'flags'> & { flags?: Partial<Granted['flags']> } = {}): Granted => {
  const g = emptyGranted();
  return { ...g, ...over, flags: { ...g.flags, ...(over.flags ?? {}) } };
};
const ctx = (over: Partial<Parameters<typeof permLines>[1]> = {}) => ({
  background: false, provides: false, providers: {}, providerNames: (id: string) => `Plugin ${id}`, characterCount: (g: Granted) => g.selected.length, wasm: false, ...over,
});
{
  const lines = permLines(grant({
    characters: 'selected', selected: [1, 2], esi: ['esi-location.read_location.v1'], network: ['https://a.example'], flags: { overlays: true },
  }), ctx({ background: true }));
  check('PERM-order-and-copy',
    JSON.stringify(lines.map(l => l.kind)) === JSON.stringify(['characters', 'esi', 'network', 'overlays', 'background']) &&
    JSON.stringify(lines.map(l => l.title)) === JSON.stringify(['See 2 selected characters', 'Read EVE data through ESI', 'Contact 1 server', 'Draw windows over the game', 'Keep running when its view is closed']),
    JSON.stringify(lines.map(l => l.title)));
  const all = permLines(grant({
    characters: 'all', esi: ['esi-location.read_location.v1'], logs: ['gamelogs'], clipboard: ['read'], network: ['https://a.example', 'https://b.example'],
    flags: { windowThumbnails: true, overlays: true, hotkeys: true, notifications: true, ai: true, account: true, fit: true } as Partial<Granted['flags']>, storageMB: 10,
    services: { 'intel.hostiles': { range: '^1', provider: 'p' } },
  }), ctx({ background: true, providers: { 'intel.hostiles': { pluginId: 'p', hosts: ['https://a.example'] } } }));
  check('PERM-full-order', JSON.stringify(all.map(l => l.kind)) === JSON.stringify(['characters', 'esi', 'network', 'services', 'logs', 'clipboard', 'windowThumbnails', 'overlays', 'hotkeys', 'notifications', 'ai', 'account', 'fit', 'storage', 'background']) &&
    all[0].title === 'See all your characters' && all[2].title === 'Contact 2 servers' && all[4].title === 'Read game logs' && all[5].title === 'Read the clipboard when you turn it on' &&
    all[6].title === 'See your EVE windows' && all[8].title === 'Use global hotkeys' && all[9].title === 'Show notifications' && all.every(l => l.detail.length > 0));
  const CHAT = 'Read the chat channels you pick: the author and the text of every line. No other channel is read.';
  const chatOnly = permLines(grant({ logs: ['chatlogs'] }), ctx());
  check('PERM-chat-only', chatOnly.length === 1 && chatOnly[0].title === 'Read chat channels' && chatOnly[0].detail === CHAT, JSON.stringify(chatOnly));
  const both = permLines(grant({ logs: ['gamelogs', 'chatlogs'] }), ctx());
  check('PERM-chat-with-game-logs', JSON.stringify(both.map(l => l.title)) === JSON.stringify(['Read game logs', 'Read chat channels']));
  const named = permLines(grant({ logs: ['chatlogs'], network: ['https://a.example:8443'], services: { 'evecyno.map': { range: '^1', provider: 'p' } }, flags: { ai: true } }), ctx({ providerNames: () => 'Map' }));
  check('PERM-chat-names-the-way-out', named.find(l => l.title === 'Read chat channels')?.detail === `${CHAT} This plugin can also send data to a.example:8443, Map and your AI provider.`, JSON.stringify(named));
  const part = permLines(grant({ logs: ['chatlogs'] }), ctx({ whole: grant({ logs: ['chatlogs'], network: ['https://a.example'] }) }));
  // The consent line of a consumer of assets.owned says what it learns; other services keep the provider line
  {
    const prov = { 'assets.owned': { pluginId: 'dev.evecyno.assets', hosts: [] }, 'evecyno.map': { pluginId: 'p', hosts: [] } };
    const mk = (g: Granted, over = {}) => permLines(g, ctx({ providers: prov, providerNames: (id: string) => (id === 'dev.evecyno.assets' ? 'Assets' : 'Map'), ...over }));
    const own = mk(grant({ services: { 'assets.owned': { range: '^1', provider: 'dev.evecyno.assets' } } })).find(l => l.kind === 'services');
    check('PERM-H13-assets-owned', own?.title === 'Use a service from Assets' && own.detail === 'This plugin can ask Assets how many of each item your characters own and what they are worth, for the characters it may see. It never learns where things are.', JSON.stringify(own));
    const out = mk(grant({ network: ['https://data.eve-cyno.dev'], services: { 'assets.owned': { range: '^1', provider: 'dev.evecyno.assets' } } })).find(l => l.kind === 'services');
    check('PERM-H13-ways-out', out?.detail.endsWith(' What it learns could reach data.eve-cyno.dev.') === true && !out.detail.includes('Assets.'), out?.detail);
    const other = mk(grant({ services: { 'evecyno.map': { range: '^1', provider: 'p' } } })).find(l => l.kind === 'services');
    check('PERM-H13-other-service-unchanged', other?.detail === 'Map can reach no servers, and sees what the plugin sends it.', other?.detail);
    const stray = mk(grant({ services: { 'assets.owned': { range: '^1', provider: 'other.plugin' } } })).find(l => l.kind === 'services');
    check('PERM-H13-wrong-provider', stray?.detail.includes('another plugin provides it now') === true && stray.detail.includes('It never learns') === false, stray?.detail);
    // The wording belongs to the built-in provider, not to the interface: a third-party plugin that provides assets.owned (and is the installed, chosen provider) keeps the provider line
    const third = permLines(grant({ services: { 'assets.owned': { range: '^1', provider: 'other.plugin' } } }), ctx({ providers: { 'assets.owned': { pluginId: 'other.plugin', hosts: ['https://x.example'] } }, providerNames: () => 'Other' })).find(l => l.kind === 'services');
    check('PERM-H13-third-party-provider', third?.detail === 'Other can reach x.example, and sees what the plugin sends it.', third?.detail);
  }
  check('PERM-chat-whole-grant', part[0].detail === `${CHAT} This plugin can also send data to a.example.`);
  check('PERM-empty', permLines(grant(), ctx()).length === 0 && permLines(grant({ storageMB: 5 }), ctx()).length === 0 &&
    permSummary(lines) === 'See 2 selected characters · Read EVE data through ESI · Contact 1 server · Draw windows over the game · Keep running when its view is closed');
}
// the first-run wizard's row (2026-11-10): "Nothing required" for a plugin whose only items are optional, "Asks for nothing" only when it has no items at all
check('PERM-wizard-optional-only: no required line and an optional item is the optional-only row; a required line or no item at all is not',
  optionalOnly([], 2) && optionalOnly([], 1) && !optionalOnly([], 0) && !optionalOnly(permLines(grant({ flags: { windows: true } }), ctx()), 3) && !optionalOnly(permLines(grant({ flags: { windows: true } }), ctx()), 0));
// "Asked by <name>." (2026-11-10): the host passes the plugin's name capped at 40 characters, on one line
check('PERM-cap-name: a short name is kept; a 500-character one is 40 characters ending in an ellipsis; whitespace runs and newlines become one space; markup is left as text',
  capName('Fixture Characters') === 'Fixture Characters' && capName('x'.repeat(40)) === 'x'.repeat(40) && capName('y'.repeat(500)) === `${'y'.repeat(39)}\u2026` && [...capName('y'.repeat(500))].length === NAME_CAP
  && capName('a\n\n  b\tc') === 'a b c' && capName('<b>bold</b>') === '<b>bold</b>' && [...capName('\u{1F600}'.repeat(60))].length === NAME_CAP);
{
  const list = permLines(grant({ flags: { windows: true } }), ctx());
  const listOut = permLines(grant({ network: ['https://a.example'], flags: { windows: true } }), ctx()).find(l => l.kind === 'windows');
  check('PERM-windows-list: one row, no picture, the names fact only while nothing can leave', list.length === 1 && list[0].kind === 'windows' && list[0].title === 'See your EVE window list' &&
    /no picture/.test(list[0].detail) && /character names/.test(list[0].detail) && listOut !== undefined && !/character names/.test(listOut.detail), JSON.stringify(list));
  const bare = permLines(grant({ flags: { windowThumbnails: true } }), ctx())[0];
  const sent = permLines(grant({ network: ['https://a.example'], flags: { windowThumbnails: true } }), ctx()).find(l => l.kind === 'windowThumbnails');
  const prov = permLines(grant({ flags: { windowThumbnails: true } }), ctx({ provides: true }))[0];
  const ai = permLines(grant({ flags: { windowThumbnails: true, ai: true } }), ctx()).find(l => l.kind === 'windowThumbnails');
  check('PERM-names-fact-ai', ai !== undefined && !/character names/.test(ai.detail));
  const hk = permLines(grant({ flags: { hotkeys: true } }), ctx())[0];
  check('PERM-names-fact', /character names from window titles/.test(bare.detail) && sent !== undefined && !/character names/.test(sent.detail) && /character names/.test(hk.detail) && !/character names/.test(prov.detail));
}
{
  const l = permLines(grant({ services: { 'intel.hostiles': { range: '^1', provider: 'p' } } }),
    ctx({ providers: { 'intel.hostiles': { pluginId: 'p', hosts: ['https://a.example'] } }, providerNames: id => id === 'p' ? 'Hostile Radar' : 'wrong' }));
  const none = permLines(grant({ services: { 'intel.hostiles': { range: '^1', provider: 'p' } } }),
    ctx({ providers: { 'intel.hostiles': { pluginId: 'p', hosts: [] } }, providerNames: () => 'Hostile Radar' }));
  const g1 = grant({ services: { 'a.b': { range: '^1', provider: null } } });
  const unresolved = permLines(g1, ctx())[0];
  const mismatch = permLines(grant({ services: { 'a.b': { range: '^1', provider: 'p' } } }), ctx({ providers: { 'a.b': { pluginId: 'other', hosts: ['https://x.example'] } } }))[0];
  const gone = permLines(grant({ services: { 'a.b': { range: '^1', provider: 'p' } } }), ctx())[0];
  check('PERM-service-provider-gone', /was chosen; it is not installed now/.test(gone.detail) && !/provides it/.test(gone.detail) && gone.mono.length === 0, gone.detail);
  check('PERM-service-copy', unresolved.title === 'Use a service from a plugin not installed yet' && /was chosen; another plugin provides it now/.test(mismatch.detail) && !mismatch.detail.includes('not installed'), `${unresolved.title} | ${mismatch.detail}`);
  check('PERM-service-no-provider', /No installed plugin provides/.test(unresolved.detail) && !/no servers/.test(unresolved.detail) &&
    !mismatch.detail.includes('x.example') && mismatch.mono.length === 0, `${unresolved.detail} | ${mismatch.detail}`);
  check('PERM-service-provider', l.length === 1 && l[0].kind === 'services' && l[0].title === 'Use a service from Hostile Radar' &&
    l[0].detail.includes('Hostile Radar') && l[0].detail.includes('a.example') && !l[0].detail.includes('https://') && none[0].detail.includes('no servers'), l[0]?.detail);
}
{
  const write = 'esi-ui.write_waypoint.v1', read = 'esi-location.read_location.v1';
  const esi = permLines(grant({ characters: 'all', esi: [read, write] }), ctx()).filter(l => l.kind === 'esi');
  check('PERM-write-scope-apart',
    esi.length === 2 && esi[0]!.title === 'Read EVE data through ESI' && esi[1]!.title === 'Act in your EVE client through ESI' &&
    !esi[0]!.detail.includes('waypoint') && !esi[0]!.mono.includes(write) && esi[0]!.mono.includes(read) &&
    esi[1]!.detail.includes('Set autopilot waypoint') && esi[1]!.detail.includes('once per click') && esi[1]!.mono.join() === write, JSON.stringify(esi));
  const only = permLines(grant({ characters: 'all', esi: [write] }), ctx()).filter(l => l.kind === 'esi');
  check('PERM-write-scope-no-read-line', only.length === 1 && !only[0]!.title.startsWith('Read'), JSON.stringify(only));
}
{
  const scope = 'esi-wallet.read_character_wallet.v1';
  const line = permLines(grant({ characters: 'all', esi: [scope, 'esi-mail.read_mail.v1'] }), ctx()).find(x => x.kind === 'esi');
  check('PERM-scope-label', scopeLabel(scope) === 'Read your wallet' && scopeLabel('esi-mail.read_mail.v1') === 'Read your mail' &&
    scopeLabel('esi-fleets.read_fleet.v1') === 'Read your fleet' && scopeLabel('esi-zzz.read_thing.v1') === 'Read zzz thing' && scopeLabel('not-a-scope') === 'not-a-scope' &&
    line !== undefined && line.mono.includes(scope) && line.detail.includes("your wallet"), line?.detail);
  check('PERM-esi-no-repeated-verb', line?.detail.startsWith('Lets the plugin read, for its characters: your wallet, your mail.') === true && !line.detail.includes('Read ') && readObject('esi-assets.read_corporation_assets.v1') === 'corporation assets' && readObject('esi-search.search_structures.v1') === 'structures' && readObject('esi-ui.write_waypoint.v1') === 'set autopilot waypoint' && readObject('esi-corporations.track_members.v1') === 'track corporation members' && readObject('esi-ui.open_window.v1') === 'open windows in the game', line?.detail);
  const missing = scopes.standard.filter(s => !Object.hasOwn(labels, s));
  const fixtureScopes = new Set<string>();
  const root = path.join(__dirname, '..', 'test', 'fixtures', 'plugins');
  if (fs.existsSync(root)) for (const d of fs.readdirSync(root)) {
    try { for (const s of (JSON.parse(fs.readFileSync(path.join(root, d, 'plugin.json'), 'utf8')).permissions?.esi ?? []) as string[]) fixtureScopes.add(s); } catch { /* not a plugin dir */ }
  }
  const unlabelled = [...fixtureScopes].filter(s => !Object.hasOwn(labels, s));
  check('PERM-scope-table-complete', missing.length === 0 && unlabelled.length === 0 && Object.keys(labels).every(k => scopes.registered.includes(k)), `${missing} ${unlabelled}`);
  // The labels for the personal scopes the assets, market, contracts and industry plugins ask for; each key is a registered scope.
  const a1 = { 'esi-universe.read_structures.v1': 'Read structures you can dock at', 'esi-markets.read_character_orders.v1': 'Read your market orders',
    'esi-contracts.read_character_contracts.v1': 'Read your contracts', 'esi-industry.read_character_jobs.v1': 'Read your industry jobs' };
  check('PERM-scope-labels-a1', Object.entries(a1).every(([k, v]) => scopeLabel(k) === v && Object.hasOwn(labels, k) && scopes.registered.includes(k) && scopes.allRead.includes(k)),
    Object.keys(a1).filter(k => !Object.hasOwn(labels, k)).join());
}

// Every registered scope has a clean label (the fourth step's list shows up to 67 of them): in the table, no raw id, no repeated word, one label per scope.
{
  const bad = scopes.registered.filter(s => {
    const l = scopeLabel(s);
    const words = l.toLowerCase().split(/\s+/);
    return !Object.hasOwn(labels, s) || l === s || /[.:_]|esi/i.test(l) || new Set(words).size !== words.length;
  });
  const all = scopes.registered.map(scopeLabel);
  check('PERM-scope-labels-clean', bad.length === 0 && new Set(all).size === all.length, bad.join(' ') || 'duplicate labels');
}

// API 1.14.0 `fit`: one row after `files` (and so before `storage`), with fixed copy.
const fitOnly = permLines(grant({ flags: { fit: true } as Partial<Granted['flags']> }), ctx());
check('PERM-fit', fitOnly.length === 1 && (fitOnly[0].kind as string) === 'fit' && fitOnly[0].title === 'Use the fitting engine' &&
  fitOnly[0].detail === 'Uses the fitting engine on this computer. Nothing leaves the computer.', JSON.stringify(fitOnly));

suite.end();
process.exit();
