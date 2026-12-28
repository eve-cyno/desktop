// --test=characters-seam (test builds only): the product started with the test seams of the characters layer: a scripted vault
// (`vaultCall` over hostapi/fakecynod.ts) and a fake ESI (`esiGet`). The later UI modes start their product the same way. No window opens
// (hidden start), no browser (the opener is stubbed), no real sign-in; the fake pilots are the ones nameguard knows.
import esiScopes from './schemas/esi-scopes.json';
import { CLIENT_ID, parseCallbackPort } from './authurl';
import { FakeCynod } from './hostapi/fakecynod';
import type { EsiGet } from './presence';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ProductHandle, StartProduct } from './testmode-tray';
import { copyPlugin, done, mkTemp } from './testmodes';

/**
 * A scripted `vault.beginAdd` answer the product accepts: the authorize URL carries the build's client id and loopback port (a fake with
 * other values is refused by the URL check, as a real one would be). The UI modes that run a round use it.
 */
export function scriptBeginAdd(fake: FakeCynod): void {
  const clientId = process.env.EVECYNO_CLIENT_ID || CLIENT_ID;
  const port = parseCallbackPort(process.env.EVECYNO_CALLBACK_PORT);
  let seq = 0;
  fake.beginAdd = () => {
    const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: `http://localhost:${port}/callback`, code_challenge_method: 'S256', code_challenge: 'x', state: 's' });
    return { attemptId: `seam${++seq}`, authorizeUrl: `https://login.eveonline.com/v2/oauth/authorize?${q}`, deadline: Date.now() + 180_000 };
  };
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
async function until(ms: number, f: () => boolean): Promise<boolean> {
  for (let t = 0; t < ms; t += 50) { if (f()) return true; await sleep(50); }
  return f();
}

export async function runCharactersSeamTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const check = (name: string, ok: boolean, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ': ' + extra : ''}`); if (!ok) failed.push(name); };
  const timer = setTimeout(() => done(false, 'timeout'), 60_000);
  try {
    const std = esiScopes.standard as string[];
    const stamp = { addedAt: '2026-01-01T00:00:00Z', refreshedAt: '2026-02-03T04:05:06Z' };
    const fake = new FakeCynod();
    fake.vaultFull = [{ id: 90000001, name: 'Pilot One', scopes: std, ...stamp }, { id: 90000002, name: 'Ąśka Test', scopes: std.slice(1), ...stamp }];
    scriptBeginAdd(fake);
    const asked: string[] = [];
    let esiBroken = true; // the owner-eye harness: every route answers 404 until the test lets ESI answer
    const esiGet: EsiGet = async (_c, p) => { asked.push(p); return esiBroken ? { status: 404, body: null } : { status: 200, body: p.endsWith('/online') ? { online: true } : p.endsWith('/wallet') ? 1 : {} }; };
    const opened: string[] = [];
    const h = await start({
      hidden: true, dirs: [mkTemp('evecyno-empty-')], esiGet, vaultCall: (m, p) => fake.call(m, p),
      openExternal: async u => { opened.push(u); }, characters: () => [],
    });
    // the vault service talks to the fake: the sidecar's own (empty) test vault is not read
    const ready = await until(10_000, () => h.charactersModel.view().characters.length === 2);
    check('SEAM-vault: the view lists the scripted characters', ready && fake.calls.some(c => c.method === 'vault.list'));
    const v = h.charactersModel.view();
    check('SEAM-vault: one is complete, one lacks a scope and offers re-authorisation', v.vault.available && !v.characters[0].needsReauth && v.characters[1].needsReauth && v.groups.length === 1 && v.groups[0].virtual);
    check('SEAM-vault: the re-authorisation queue holds the incomplete character', await until(5_000, () => h.vault.queue().length === 1 && h.status.rows().some(r => r.id === 'vault.reauth')));
    h.presence.start(); // a hidden start polls nothing by itself; the fake ESI answers once a consumer is there
    check('SEAM-esi: the presence service calls the fake ESI for the scripted character', await until(10_000, () => asked.some(p => p === '/characters/90000001/online')), asked.join());
    // Every presence route answers 404 (the owner-eye harness): the view says why instead of loading for ever
    const one = () => h.charactersModel.view().characters.find(c => c.id === 90000001)?.presence;
    check('SEAM-esi-404: a character whose reads fail shows the reason, not the loading form', await until(10_000, () => one()?.state === 'error'), JSON.stringify([one()?.state, one()?.error]));
    check('SEAM-esi-404: the reason in plain words', one()?.error === 'Could not read from ESI: not found (404). Retrying.', String(one()?.error));
    const esiRow = () => h.status.rows().find(r => r.id === 'host:esi');
    check('SEAM-esi-404-topbar: the top bar says some reads fail, in warn, with the counts and the reason', await until(5_000, () => esiRow()?.text === 'ESI: some reads failing' && esiRow()?.tone === 'warn' && /^\d+ ESI reads? failing for 1 character: not found \(404\)\. Retrying\.$/.test(esiRow()?.tooltip ?? '')), JSON.stringify(esiRow()));
    esiBroken = false; // ESI answers again; the service asks at once
    h.presence.refresh();
    check('SEAM-esi-recovers-topbar: after the next good reads the top bar is ok again', await until(15_000, () => esiRow()?.text === 'ESI ok' && esiRow()?.tone === 'ok'), JSON.stringify(esiRow()));
    h.presence.stop();
    h.vault.setState({ available: false, reason: 'keychain_unavailable' }); // a test drives the state itself: the sidecar's events are not followed
    check('SEAM-vault: and the state is the test\'s to set', h.charactersModel.view().vault.reason === 'keychain_unavailable' && h.charactersModel.view().characters.length === 0);
    h.vault.setState({ available: true });
    const round = await h.rounds.startAdd();
    check('SEAM-round: an add round opens on the fake without a browser of the sidecar', round !== null && fake.waits().length === 1 && opened.length === 1 && opened[0].startsWith('https://login.eveonline.com/'));
    fake.finishWait(round!.roundId, { code: 'skipped' });
    check('SEAM-round: and ends', await until(5_000, () => h.rounds.currentView() === null));
    check('SEAM-fake: every vault call went to the fake', fake.calls.some(c => c.method === 'vault.state') && fake.calls.some(c => c.method === 'vault.beginAdd'));
  } catch (e) {
    check('SEAM-run', false, String((e as Error)?.message ?? e));
  }
  clearTimeout(timer);
  done(failed.length === 0, failed.join(','));
}

/**
 * Assets corporation data: the plugin holds the seven corporation data scopes, blueprint details and structure
 * markets. Pilot 1 holds none (all off), pilot 2 the first six (corporation data "1 more permission needed", the other two off), pilot 3 all (all on); under All
 * read-only scopes only the structure markets line stays (m4-2b). Checks: the lines' class, icon, text and attributes; the
 * partial line opens the popup with the one missing scope; its Turn on asks that scope only (the dialog's Adds note), and the line waits as plain status text.
 * Shots in tmp/ui-settings-co/m4-*.png, compared by eye with the design. The output carries no pilot name.
 */
export async function m4LineChecks(c: Parameters<typeof optionalLineChecks>[0]): Promise<void> {
  const { h, fake, check, q } = c;
  const J = JSON.stringify;
  const CBP = 'esi-corporations.read_blueprints.v1', BP = 'esi-characters.read_blueprints.v1';
  const CORP6 = ['esi-characters.read_corporation_roles.v1', 'esi-assets.read_corporation_assets.v1', 'esi-corporations.read_divisions.v1',
    'esi-markets.read_corporation_orders.v1', 'esi-industry.read_corporation_jobs.v1', 'esi-wallet.read_corporation_wallets.v1'];
  const SM = 'esi-markets.structure_markets.v1'; // Assets corporation data
  const OPTIONAL = [...CORP6, BP, CBP, SM]; // the Assets manifest's order 
  const LABELS7 = 'Read your corporation roles, Read corporation assets, Read corporation divisions, Read corporation market orders, Read corporation industry jobs, Read corporation wallets, Read corporation blueprints';
  const id = `dev.evecyno.test.setbp${Date.now().toString(36)}`;
  const NAME = 'Assets';
  const shots = path.join(__dirname, '..', '..', 'tmp', 'ui-settings-co');
  fs.mkdirSync(shots, { recursive: true });
  const shot = async (name: string): Promise<void> => {
    const img = await h.mainWindow.hostView()!.webContents.capturePage();
    fs.writeFileSync(path.join(shots, `${name}.png`), img.toPNG());
  };
  // a line's text and its Turn on, by the page's focus keys (settings-characters.ts optLine: the character, the plugin, the group)
  const label = (n: number, group: string) => `.spage [data-focus="optline:${c.cid(n)}:${id}:${group}"]`;
  const turnOn = (n: number, group: string) => `.spage [data-focus="opt:${c.cid(n)}:${id}:${group}"]`;
  const GROUP = ['corporation data', 'blueprint details', 'structure markets'];
  const look = (n: number, k: number) => q<{ cls: string; icon: string; text: string; title: string; role: string | null; tab: string | null; pop: string | null; exp: string | null; turn: string | null } | null>(`(() => {
    const l = document.querySelector(${J(label(n, GROUP[k]))})?.parentElement; if (!l || !l.matches('.gr > .stl')) return null;
    const [t, b] = l.querySelectorAll(':scope > span');
    const who = document.querySelector(${J(`.spage .hr[data-id="${c.cid(n)}"] .gr b`)}).textContent;
    return { cls: l.className, icon: l.querySelector('use')?.getAttribute('href') ?? '', text: t.textContent, title: t.title, role: t.getAttribute('role'), tab: t.getAttribute('tabindex'),
      pop: t.getAttribute('aria-haspopup'), exp: t.getAttribute('aria-expanded'), turn: b ? (b.textContent === 'Turn on' ? (b.getAttribute('aria-label') ?? '').replace(who, '<pilot>') : 'bad') : null };
  })()`);
  const menuUp = () => q<boolean>(`!!document.querySelector('.menu .mh') && [...document.querySelectorAll('.menu')].some(m => m.textContent.includes('Adds'))`);
  const until = async (ms: number, f: () => Promise<boolean> | boolean): Promise<boolean> => { for (let t = 0; t < ms; t += 50) { if (await f()) return true; await sleep(50); } return f(); };
  const toPage = async (): Promise<boolean> => {
    await c.click('.rail .ri.host[title="Settings"]');
    await until(5_000, async () => (await c.route())?.startsWith('settings:') === true);
    await c.click('.snav .si[data-page="characters"]');
    return until(5_000, async () => (await c.route()) === 'settings:characters');
  };
  const before = fake.vaultFull ? [...fake.vaultFull] : [];
  try {
    const dir = copyPlugin(c.fixture, id);
    const f = path.join(dir, 'plugin.json');
    const m = JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>;
    m.name = NAME; m.engines = { 'eve-cyno-api': '^1.17' }; m.permissions = { characters: 'all', optional: { esi: OPTIONAL } };
    fs.writeFileSync(f, JSON.stringify(m, null, 2));
    const added = h.host.registry.addPluginDir(dir).ok === true;
    await h.host.registry.activate(id).catch(() => undefined);
    const granted = added && await until(10_000, () => OPTIONAL.every(sc => h.host.grants.get(id)?.granted.esi.includes(sc) === true));
    await h.vault.setBundle('standard');
    fake.vaultFull = before.map(x => (x.id === c.cid(2) ? { ...x, scopes: [...x.scopes, ...CORP6] } : x.id === c.cid(3) ? { ...x, scopes: [...x.scopes, ...OPTIONAL] } : x));
    await h.vault.init();
    const onPage = await toPage();
    const drawn = await until(8_000, async () => (await look(3, 1))?.cls === 'stl ok' && (await look(2, 0)) !== null);
    const [c1, b1, c2, b2, c3, b3] = [await look(1, 0), await look(1, 1), await look(2, 0), await look(2, 1), await look(3, 0), await look(3, 1)];
    const button = (l: typeof c1) => l !== null && l.cls === 'stl' && l.icon === '#i-key' && l.role === 'button' && l.tab === '0' && l.pop === 'menu' && l.exp === 'false';
    const plain = (l: typeof c1) => l !== null && l.cls === 'stl ok' && l.icon === '#i-check' && l.role === null && l.tab === null && l.pop === null && l.exp === null && l.turn === null;
    const order = await q<boolean>(`(() => { const ls = [...document.querySelectorAll(${J(`.spage .hr[data-id="${c.cid(1)}"] .gr > .stl > span[data-focus^="optline:${c.cid(1)}:${id}:"]`)})].map(e => e.dataset.focus.split(':').pop()); return ls.join() === 'corporation data,blueprint details,structure markets'; })()`);
    check('UI-m4-lines: per pilot a corporation data line, a blueprint details line and a structure markets line; off and "1 more permission needed" are menu buttons with Turn on, on is plain status text (m4-1, m4-3)',
      granted && onPage && drawn && order && button(c1) && c1!.text === `${NAME}: corporation data · off` && c1!.title === LABELS7 && c1!.turn === `Turn on corporation data from ${NAME} for <pilot>`
        && button(b1) && b1!.text === `${NAME}: blueprint details · off` && b1!.title === 'Read your blueprints' && b1!.turn === `Turn on blueprint details from ${NAME} for <pilot>`
        && button(c2) && c2!.text === `${NAME}: corporation data · 1 more permission needed` && c2!.title === LABELS7 && c2!.turn === `Turn on corporation data from ${NAME} for <pilot>`
        && button(b2) && plain(c3) && c3!.text === `${NAME}: corporation data · on` && plain(b3) && b3!.text === `${NAME}: blueprint details · on`,
      J([granted, onPage, drawn, c1, b1, c2, b2, c3, b3]));
    const [s1, s3] = [await look(1, 2), await look(3, 2)];
    check('UI-m4-sm-lines (m4-2): structure markets is a menu button with Turn on when off, titled Read markets in structures; plain status text when on',
      button(s1) && s1!.text === `${NAME}: structure markets · off` && s1!.title === 'Read markets in structures' && s1!.turn === `Turn on structure markets from ${NAME} for <pilot>`
        && plain(s3) && s3!.text === `${NAME}: structure markets · on`, J([s1, s3]));
    // the "1 more permission needed" line sits below the fold at 1280x800: bring it into the shot (and the popup next to it)
    await q<boolean>(`(document.querySelector(${J(label(2, GROUP[0]))})?.scrollIntoView({ block: 'center' }), true)`);
    await sleep(100);
    await shot('m4-lines-1280');
    // m4-3b: the partial line's popup lists only the missing scope
    const opened = await c.click(label(2, 'corporation data')) && await until(3_000, menuUp);
    const exp = (await look(2, 0))?.exp;
    const pop = await q<{ ids: string[]; btn: string }>(`(() => { const m = [...document.querySelectorAll('.menu')].find(x => x.textContent.includes('Adds')); return { ids: [...m.querySelectorAll('.pr span span')].map(e => e.textContent).filter(t => t.startsWith('esi-')), btn: m.querySelector('.btn')?.textContent.trim() ?? '' }; })()`);
    if (opened) await shot('m4-popup-1280');
    await q(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
    const closed = await until(3_000, async () => !(await menuUp()));
    check('UI-m4-popup: the "1 more permission needed" line opens what Turn on adds: only corporation blueprints, and Turn on; aria-expanded follows it',
      opened && exp === 'true' && J(pop.ids) === J([CBP]) && pop.btn === 'Turn on' && closed && (await look(2, 0))?.exp === 'false', J([opened, exp, pop, closed]));
    // Turn on from that line: the round adds corporation blueprints only; the line waits as plain status text
    const w0 = fake.waits().length;
    const started = await c.click(turnOn(2, 'corporation data')) && await until(8_000, async () => fake.waits().length === w0 + 1 && h.rounds.currentView() !== null && await q<boolean>(`!!document.querySelector('.scrim .dlg')`));
    const shown = started && await until(8_000, () => q<boolean>(`(document.querySelector('.scrim .dlg')?.innerText ?? '').includes('Adds for ')`));
    const rv = h.rounds.currentView();
    check('UI-m4-turnon: Turn on from that line asks only corporation blueprints; the dialog\'s Adds note names it alone; the reason is more access needed',
      started && shown && rv?.kind === 'reauth' && J(rv.adds) === J({ plugin: NAME, scopes: ['Read corporation blueprints'] }) && rv.reason === 'more access needed', J([started, shown, rv?.adds, rv?.reason]));
    if (started) await shot('m4-dialog-adds-1280');
    const wait = await until(5_000, async () => (await look(2, 0))?.cls === 'stl ice');
    const w = await look(2, 0);
    check('UI-m4-waiting: while the round is open the line waits as plain status text; blueprint details stays off with Turn on',
      wait && w !== null && w.icon === '#i-clock' && w.text === `${NAME}: corporation data · waiting for the sign-in` && w.role === null && w.pop === null && w.turn === null && button(await look(2, 1)), J(w));
    await h.rounds.cancel();
    await until(8_000, () => h.rounds.currentView() === null);
    await q(`(() => { const b = [...document.querySelectorAll('.scrim .dlg-f .btn')].find(x => ['Done', 'Cancel', 'Later'].includes(x.textContent.trim())); b?.click(); return true; })()`);
    await until(5_000, async () => !(await q<boolean>(`!!document.querySelector('.scrim')`)));
    check('UI-m4-cancelled: a cancelled turn-on leaves the line at "1 more permission needed" with Turn on', await until(5_000, async () => (await look(2, 0))?.text === `${NAME}: corporation data · 1 more permission needed` && (await look(2, 0))?.turn !== null));
    // m4-2b: All read-only scopes holds corporation data and blueprint details but not structure markets: only the structure markets line stays
    await h.vault.setBundle('allRead');
    const only = await until(8_000, async () => (await look(1, 2)) !== null && (await look(1, 0)) === null && (await look(1, 1)) === null);
    const sa = await look(1, 2);
    check('UI-m4-sm-allread (m4-2b): under All read-only scopes only the structure markets line is drawn, off with Turn on',
      only && button(sa) && sa!.text === `${NAME}: structure markets · off`, J([only, sa]));
    if (only) { await q<boolean>(`(document.querySelector(${J(label(1, GROUP[2]))})?.scrollIntoView({ block: 'center' }), true)`); await sleep(100); await shot('m4-allread-1280'); }
    await h.vault.setBundle('standard');
  } catch (e) {
    check('UI-m4-run', false, String((e as Error)?.message ?? e).slice(0, 300));
  } finally {
    fake.vaultFull = before;
    await h.host.registry.remove(id).catch(() => undefined);
    h.host.grants.revoke(id);
    await h.vault.init().catch(() => undefined);
  }
}

/**
 * The "corporation data" line of Settings > Characters, run by --test=ui-settings on its scripted vault. A
 * copy of the ui fixture lists the six per-character scopes as optional items and is allowed (the mode's prompter allows all). Checks: the off line and its Turn
 * on, the popup and aria-expanded, a Turn on round and the dialog's Adds note, the waiting line, the on line, both plain status text.
 * Shots in tmp/ui-settings-co/, compared by eye with the design. The output carries no pilot name.
 */
export async function optionalLineChecks(c: {
  h: ProductHandle; fake: FakeCynod; check: (name: string, ok: boolean, extra?: string) => void; q: <T>(js: string) => Promise<T>;
  click: (sel: string) => Promise<boolean>; route: () => Promise<string | undefined>; cid: (n: number) => number; fixture: string;
}): Promise<void> {
  const { h, fake, check, q } = c;
  const J = JSON.stringify;
  const CORP = ['esi-characters.read_corporation_roles.v1', 'esi-assets.read_corporation_assets.v1', 'esi-corporations.read_divisions.v1',
    'esi-markets.read_corporation_orders.v1', 'esi-industry.read_corporation_jobs.v1', 'esi-wallet.read_corporation_wallets.v1'];
  const LABELS = 'Read your corporation roles, Read corporation assets, Read corporation divisions, Read corporation market orders, Read corporation industry jobs, Read corporation wallets';
  const id = `dev.evecyno.test.setcorp${Date.now().toString(36)}`;
  const NAME = 'Corp Fixture';
  const shots = path.join(__dirname, '..', '..', 'tmp', 'ui-settings-co');
  fs.mkdirSync(shots, { recursive: true });
  const shot = async (name: string): Promise<void> => {
    const img = await h.mainWindow.hostView()!.webContents.capturePage();
    fs.writeFileSync(path.join(shots, `${name}.png`), img.toPNG());
  };
  const line = (n: number) => `.spage .hr[data-id="${c.cid(n)}"] .gr > .stl`;
  // what a line draws, without a name: its class, icon, text, and the attributes of its text span; `turn`: Turn on's accessible name matches the design's form
  const look = (n: number) => q<{ cls: string; icon: string; text: string; title: string; role: string | null; tab: string | null; pop: string | null; exp: string | null; turn: boolean | null } | null>(`(() => {
    const l = document.querySelector(${J(line(n))}); if (!l) return null;
    const [t, b] = l.querySelectorAll(':scope > span');
    return { cls: l.className, icon: l.querySelector('use')?.getAttribute('href') ?? '', text: t.textContent, title: t.title, role: t.getAttribute('role'), tab: t.getAttribute('tabindex'),
      pop: t.getAttribute('aria-haspopup'), exp: t.getAttribute('aria-expanded'),
      turn: b ? b.textContent === 'Turn on' && b.getAttribute('aria-label') === 'Turn on corporation data from ${NAME} for ' + document.querySelector(${J(`.spage .hr[data-id="${c.cid(n)}"] .gr b`)}).textContent : null };
  })()`);
  const menuUp = () => q<boolean>(`!!document.querySelector('.menu .mh') && [...document.querySelectorAll('.menu')].some(m => m.textContent.includes('Adds'))`);
  const until = async (ms: number, f: () => Promise<boolean> | boolean): Promise<boolean> => { for (let t = 0; t < ms; t += 50) { if (await f()) return true; await sleep(50); } return f(); };
  const toPage = async (): Promise<boolean> => {
    await c.click('.rail .ri.host[title="Settings"]');
    await until(5_000, async () => (await c.route())?.startsWith('settings:') === true);
    await c.click('.snav .si[data-page="characters"]');
    return until(5_000, async () => (await c.route()) === 'settings:characters');
  };
  const before = fake.vaultFull ? [...fake.vaultFull] : [];
  try {
    const dir = copyPlugin(c.fixture, id);
    const f = path.join(dir, 'plugin.json');
    const m = JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>;
    m.name = NAME; m.engines = { 'eve-cyno-api': '^1.17' }; m.permissions = { characters: 'all', optional: { esi: CORP } };
    fs.writeFileSync(f, JSON.stringify(m, null, 2));
    const added = h.host.registry.addPluginDir(dir).ok === true;
    await h.host.registry.activate(id).catch(() => undefined);
    const granted = added && await until(10_000, () => CORP.every(sc => h.host.grants.get(id)?.granted.esi.includes(sc) === true));
    await h.vault.setBundle('standard');
    // pilot 3 holds the six already (on); the others lack them (off)
    fake.vaultFull = before.map(x => (x.id === c.cid(3) ? { ...x, scopes: [...x.scopes, ...CORP] } : x));
    await h.vault.init();
    const vaultOn = await until(8_000, () => h.vault.characters().find(x => x.id === c.cid(3))?.optional.find(o => o.pluginId === id)?.on === true);
    const onPage = await toPage();
    const drawn = await until(8_000, async () => (await look(1)) !== null && (await look(3))?.cls === 'stl ok');
    const off = await look(1);
    check('UI-co-line-off: an off line under the row: key icon, the host text, a menu button, and Turn on named as the board names it', granted && onPage && drawn && off !== null
      && off.cls === 'stl' && off.icon === '#i-key' && off.text === `${NAME}: corporation data \u00b7 off` && off.title === LABELS && off.role === 'button' && off.tab === '0' && off.pop === 'menu'
      && off.exp === 'false' && off.turn === true, J([granted, onPage, drawn, off]));
    await shot('co-lines-1280');
    // the popup of an off line: what Turn on adds; aria-expanded follows it
    const opened = await c.click(`${line(1)} > span[role="button"]`) && await until(3_000, menuUp);
    const exp1 = (await look(1))?.exp;
    const pop = await q<{ ids: string[]; btn: string }>(`(() => { const m = [...document.querySelectorAll('.menu')].find(x => x.textContent.includes('Adds')); return { ids: [...m.querySelectorAll('.pr span span')].map(e => e.textContent).filter(t => t.startsWith('esi-')), btn: m.querySelector('.btn')?.textContent.trim() ?? '' }; })()`);
    if (opened) await shot('co-popup-1280');
    await q(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
    const closed = await until(3_000, async () => !(await menuUp()));
    check('UI-co-popup: the off line opens what Turn on adds (the six scopes, Turn on); aria-expanded is true while it is open and false after Escape',
      opened && exp1 === 'true' && J(pop.ids) === J(CORP) && pop.btn === 'Turn on' && closed && (await look(1))?.exp === 'false', J([opened, exp1, pop, closed]));
    // the on line: plain status text, no popup
    const on = await look(3);
    if (!vaultOn) check('UI-co-vault-on: the vault sees the six on the third pilot\'s token', false, J(h.vault.characters().find(x => x.id === c.cid(3))?.optional));
    const onClick = await c.click(`${line(3)} > span`) && await until(800, menuUp);
    check('UI-co-line-on: the on line is plain status text (ok, check icon, no role, no popup, no Turn on)', on !== null && on.cls === 'stl ok' && on.icon === '#i-check'
      && on.text === `${NAME}: corporation data \u00b7 on` && on.role === null && on.tab === null && on.pop === null && on.exp === null && on.turn === null && !onClick, J([on, onClick]));
    // Turn on: the dialog's round asks the six of that pilot, the Adds note names what it adds; the line waits, as plain status text
    const w0 = fake.waits().length;
    const started = await c.click(`${line(2)} > .lnk`) && await until(8_000, async () => fake.waits().length === w0 + 1 && h.rounds.currentView() !== null && await q<boolean>(`!!document.querySelector('.scrim .dlg')`));
    // the Adds note is drawn on the waiting screen, once the browser is open
    const shown = started && await until(8_000, () => q<boolean>(`(document.querySelector('.scrim .dlg')?.innerText ?? '').includes('Adds for ')`));
    const rv = h.rounds.currentView();
    const adds = await q<string>(`[...document.querySelectorAll('.scrim .dlg *')].map(e => e.textContent).find(t => /^Adds for /.test(t ?? '')) ?? ''`);
    check('UI-co-turnon-adds: Turn on opens that pilot\'s re-authorisation; the dialog names what it adds for the plugin; the reason is more access needed',
      started && shown && rv?.kind === 'reauth' && rv.adds?.plugin === NAME && J([...(rv.adds?.scopes ?? [])].sort()) === J(LABELS.split(', ').sort()) && rv.reason === 'more access needed'
        && adds === `Adds for ${NAME}: ${rv.adds?.scopes.join(', ')}. Every permission it holds stays.`, J([started, rv?.adds, rv?.reason, adds]));
    if (started) await shot('co-dialog-adds-1280');
    const wait = await until(5_000, async () => (await look(2))?.cls === 'stl ice');
    const w = await look(2);
    check('UI-co-line-waiting: while the round is open the line waits, as plain status text (ice, clock icon, no role, no Turn on)', wait && w !== null && w.icon === '#i-clock'
      && w.text === `${NAME}: corporation data \u00b7 waiting for the sign-in` && w.role === null && w.pop === null && w.exp === null && w.turn === null, J(w));
    await h.rounds.cancel();
    await until(8_000, () => h.rounds.currentView() === null);
    await q(`(() => { const b = [...document.querySelectorAll('.scrim .dlg-f .btn')].find(x => ['Done', 'Cancel', 'Later'].includes(x.textContent.trim())); b?.click(); return true; })()`);
    await until(5_000, async () => !(await q<boolean>(`!!document.querySelector('.scrim')`)));
    check('UI-co-cancelled-off: a cancelled turn-on leaves the line off with Turn on again', await until(5_000, async () => (await look(2))?.cls === 'stl' && (await look(2))?.turn === true));
  } catch (e) {
    check('UI-co-run', false, String((e as Error)?.message ?? e).slice(0, 300));
  } finally {
    fake.vaultFull = before;
    await h.host.registry.remove(id).catch(() => undefined);
    h.host.grants.revoke(id);
    await h.vault.init().catch(() => undefined);
  }
}
