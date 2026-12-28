// Optional permissions end to end on the live fixture plugin: host/test/fixtures/plugins/dev.evecyno.optional, copied per case with
// the permissions the case needs, through the real loader, grant store, prompter, CSP and Privacy page. The Stage 1 checks (testmode-optprompt.ts,
// testmode-optprivacy.ts) drew synthetic views; these run the same states from a manifest. Parts: ui-prompt (install with a switch off, an optional-only
// update answered Not now, permissions.request from a press), ui-privacy (the switch on through the prompt, the switch off) and ui-shots (the frames of the
// prompt and of the Privacy page). Nothing here prints a name or an id.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { click, clickG, page, until } from './testmode-ui';
import { copyPlugin } from './testmodes';
import { dialogTools, optView } from './testmode-optprompt';
import { openPrivacy, HOST_BREAKS_JS } from './testmode-optprivacy';
import { ScriptedPrompter, ensureGrant } from './grants';
import type { Answer } from './grants';
import type { ProductHandle } from './testmode-tray';
import type { PermLine } from '../shared/hostui';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const J = JSON.stringify;

export const OPT_FIXTURE = path.join(__dirname, '..', 'test', 'fixtures', 'plugins', 'dev.evecyno.optional');
export const ORIGIN = 'https://optional.example.test';
const SK = 'esi-skills.read_skills.v1', IMP = 'esi-clones.read_implants.v1';
/** The fixture's own permissions (plugin.json). */
const BASE = { characters: 'all', esi: [SK], optional: { network: [ORIGIN], notifications: true } };

type Check = (name: string, ok: boolean, extra?: string) => void;
const LAN = { network: ['http://localhost:5000'], optional: { localNetwork: true } }, LAN_ENGINES = '^1.36';

type Opt = { boot: string; get: unknown; requests: string[]; violations: { uri: string; directive: string }[] } | null;

/** Copies of the fixture under ids of this run, and what their pages hold. */
export function liveFixture(h: ProductHandle, run: string) {
  const host = h.host;
  const dirs = new Map<string, string>();
  const write = (id: string, perms: Record<string, unknown>, version = '1.0.0'): void => {
    const f = path.join(dirs.get(id)!, 'plugin.json');
    const m = JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>;
    m.version = version; m.permissions = perms;
    fs.writeFileSync(f, JSON.stringify(m, null, 2));
  };
  const state = (id: string): Promise<Opt> => (host.evalIn(id, 'window.__opt ? JSON.parse(JSON.stringify(window.__opt)) : null') as Promise<Opt>).catch(() => null);
  return {
    /** A copy with `perms` (the fixture's own by default); '' when the loader refused it. */
    add(tag: string, perms: Record<string, unknown> = BASE, engines?: string): string {
      const id = `dev.evecyno.test.opl${tag}${run}`;
      dirs.set(id, copyPlugin(OPT_FIXTURE, id));
      write(id, perms);
      if (engines !== undefined) {
        const f = path.join(dirs.get(id)!, 'plugin.json');
        const m = JSON.parse(fs.readFileSync(f, 'utf8')) as { engines: Record<string, string> };
        m.engines['eve-cyno-api'] = engines;
        fs.writeFileSync(f, JSON.stringify(m, null, 2));
      }
      return host.registry.addPluginDir(dirs.get(id)!).ok ? id : '';
    },
    write,
    /** A decision made before the case, by a scripted prompter (no dialog). */
    preGrant: async (id: string, answer: Answer = { decision: 'allow' }): Promise<void> => { await ensureGrant(host.grants, new ScriptedPrompter([answer]), host.registry.manifestOf(id)!, {}); },
    state,
    probe: (id: string): Promise<{ r: string; blocked: boolean } | null> => (host.evalIn(id, 'window.__opt.probe()') as Promise<{ r: string; blocked: boolean }>).catch(() => null),
    /** The page is up and has read permissions.get. */
    ready: async (id: string): Promise<boolean> => await until(10_000, () => host.registry.state(id) === 'running' && host.isReady(id)) && await until(5_000, async () => ((await state(id))?.get ?? null) !== null),
  };
}

/** The plugin's main view, opened from its Home tile. */
async function openView(h: ProductHandle, id: string): Promise<boolean> {
  await click(h, '.rail .ri.host[title="Home"]');
  await until(3_000, () => page<boolean>(h, `!!document.querySelector('.tile[data-id="${id}"]')`));
  await page(h, `document.querySelector('.tile[data-id="${id}"]')?.click(); true`);
  return until(8_000, () => h.host.isViewShown(id) && !h.layer.isRaised('main'));
}

/** A real press in the plugin's page: the fixture asks for its origin on it. */
function press(h: ProductHandle, id: string): void {
  h.host.inputIn(id, { type: 'mouseDown', x: 20, y: 20, button: 'left', clickCount: 1 });
  h.host.inputIn(id, { type: 'mouseUp', x: 20, y: 20, button: 'left', clickCount: 1 });
}

/** The dialog of `id` is on screen, past its 500 ms arming. */
async function dialogOf(h: ProductHandle, id: string): Promise<boolean> {
  const ok = await until(10_000, () => h.prompts.current()?.pluginId === id) && await until(5_000, () => page<boolean>(h, `!!document.querySelector('.scrim .dlg')`));
  await sleep(650);
  return ok;
}

/** ui-prompt: a switched-off origin is in neither the grant nor the CSP), an optional-only update answered Not now, and permissions.request from a press. */
export async function optLivePromptChecks(c: { h: ProductHandle; check: Check; run: string }): Promise<void> {
  const { h, check } = c;
  const host = h.host;
  const live = liveFixture(h, c.run);
  const t = dialogTools({ h, pluginId: '' });
  const rows = () => t.q<{ b: string; tag: boolean; sw: boolean }[]>(`[...document.querySelectorAll('.dlg .req')].map(r => ({ b: r.querySelector('b').textContent, tag: !!r.querySelector('.tag'), sw: !!r.querySelector('.tog') }))`);

  // ---- the install: the origin's switch off, Allow; the plugin runs without it --------------------------------------------------------------------------------
  const A = live.add('a');
  void host.registry.activate(A).catch(() => {});
  const up = !!A && await dialogOf(h, A);
  const shown = await rows();
  await t.flip(0); // the optional rows come in the kind order: the origin, then notifications
  const labels = await t.labels();
  const allowed = await t.clickBtn('Allow with 1 off');
  const runs = allowed && await live.ready(A);
  const rec = host.grants.get(A);
  const st = await live.state(A);
  const probe = await live.probe(A);
  check('UI-prompt-opt-e2e-switch-off-runs (S7): the origin switched off at install: the plugin runs, its grant leaves the origin out, get() says declined, and the page\'s CSP refuses a fetch to it',
    up && J(shown.map(r => [r.tag, r.sw])) === J([[false, false], [false, false], [true, true], [true, true]]) && labels.at(-1) === 'Allow with 1 off' && runs
      && !!rec && !rec.granted.network.includes(ORIGIN) && J(rec.declined) === J({ network: [ORIGIN] }) && rec.granted.flags.notifications === true && rec.deniedVersion === undefined
      && J(st?.get) === J({ granted: { notifications: true }, declined: { network: [ORIGIN] } }) && probe?.blocked === true,
    J([up, shown, labels, runs, rec?.declined, rec?.granted.network, st?.get, probe]));
  await t.quiet();

  // ---- an in-place update whose only new item is optional: Not now; still running, nothing denied ------------------------------------------------------------
  const boot0 = (await live.state(A))?.boot;
  live.write(A, { ...BASE, optional: { ...BASE.optional, clipboard: ['read'] } }, '1.0.1');
  void host.registry.reload(A).catch(() => {});
  const upU = await dialogOf(h, A);
  const u = { kind: h.prompts.current()?.item.kind, labels: await t.labels(), rows: await rows(), lead: await t.text('.dlg .lead') };
  await t.clickBtn('Not now');
  const runsU = await live.ready(A) && await until(5_000, async () => (await live.state(A))?.boot !== boot0);
  const recU = host.grants.get(A);
  check('UI-prompt-opt-e2e-update-not-now: a version with a new optional item asks only for it (Not now, Allow); Not now keeps the plugin running, records the item declined, denies no version',
    upU && J(u.labels) === J(['Not now', 'Allow']) && J(u.rows.filter(x => x.b.startsWith('NEW:'))) === J([{ b: 'NEW: Read the clipboard when you turn it on', tag: true, sw: false }])
      && u.rows.some(x => x.b === 'Unchanged since 1.0.0') && u.lead.endsWith('It runs without them.') && runsU && host.registry.state(A) === 'running'
      && recU?.version === '1.0.1' && recU.deniedVersion === undefined && J(recU.declined) === J({ network: [ORIGIN], clipboard: ['read'] }) && !recU.granted.network.includes(ORIGIN),
    J([upU, u, runsU, recU?.version, recU?.deniedVersion, recU?.declined]));
  await t.quiet();

  // ---- permissions.request: a press asks; a second press while the question is open is rate_limited; Not now answers 'declined' -------------------------------
  const viewUp = await live.ready(A) && await openView(h, A);
  const boot1 = (await live.state(A))?.boot;
  // The credits the calls spend are counted where they are spent (os.mainCredits.consume), so the check does not depend on a credit's 1 s life.
  const spends = spendCounter(h, A);
  let r: { kind?: string; h2: string; labels: string[]; reqs?: string[] } = { h2: '', labels: [] };
  let second = false, upR = false, spent = -1;
  try {
    press(h, A); press(h, A); // two presses back to back: the second call reaches the host while the first one's question is in the plugin's grant queue
    second = await until(3_000, async () => { const q = (await live.state(A))?.requests ?? []; return q.length === 2 && q[1] !== 'pending'; });
    upR = await dialogOf(h, A);
    spent = spends.n(); // the first call spent one credit; the refused second spent none
    r = { kind: h.prompts.current()?.item.kind, h2: await t.text('.dlg h2'), labels: await t.labels(), reqs: (await live.state(A))?.requests };
  } finally { spends.stop(); }
  await t.clickBtn('Not now');
  const answered = await until(5_000, async () => (await live.state(A))?.requests[0] === 'declined');
  const after = await live.state(A);
  check('UI-prompt-opt-request: a press asks through the runtime prompt; a second call while it is open is rate_limited and keeps its gesture, the first spent one of os.mainCredits; Not now answers declined and changes nothing',
    viewUp && second && J(r.reqs) === J(['pending', 'ERR rate_limited']) && spent === 1 && upR && r.kind === 'runtime' && r.h2 === 'Fixture optional asks for optional.example.test' && J(r.labels) === J(['Not now', 'Allow'])
      && answered && after?.boot === boot1 && host.registry.state(A) === 'running' && J(host.grants.get(A)?.declined) === J({ network: [ORIGIN], clipboard: ['read'] }),
    J([viewUp, second, spent, upR, r, after?.requests]));
  await t.quiet();

  // ---- a prompt of the plugin waiting in the host's prompt queue (main.ts promptOpen: prompts.has) is an open question too ------------------------
  // The queue is held, so a synthetic prompt of A waits there (not in A's grant queue, and not on screen over its view); a press then asks for the origin: rate_limited,
  // its credit kept. Without the main.ts wiring the call would ask (its own prompt waits behind the hold) and stay pending.
  const boot2 = (await live.state(A))?.boot;
  const viewUp3 = await openView(h, A);
  const n0 = (await live.state(A))?.requests.length ?? 0;
  h.prompts.hold('test-prompt-open');
  const synth = optView({ h, pluginId: A }, { name: 'Fixture optional' });
  const synthAnswer = h.prompts.enqueue(A, synth, synth.id).catch(() => undefined);
  const spends3 = spendCounter(h, A);
  let third: string | undefined;
  let spent3 = -1;
  try {
    press(h, A);
    await until(3_000, async () => { const q = (await live.state(A))?.requests ?? []; return q.length === n0 + 1 && q[n0] !== 'pending'; });
    third = (await live.state(A))?.requests[n0];
    spent3 = spends3.n();
  } finally {
    spends3.stop();
    h.prompts.release('test-prompt-open');
  }
  const synthUp = await until(10_000, () => h.prompts.current()?.id === synth.id) && await until(5_000, () => page<boolean>(h, `!!document.querySelector('.scrim .dlg')`));
  await sleep(650);
  await t.clickBtn('Deny');
  await synthAnswer;
  await t.quiet();
  for (let i = 0; i < 3 && h.prompts.current() !== null; i++) { const c = h.prompts.current()!; h.prompts.answer(c.id, { decision: 'deny' }); await t.quiet(); } // a mutation's own ask, if one came
  check('UI-prompt-opt-request-prompt-open: a prompt of the plugin waiting in the host\'s prompt queue makes a request rate_limited, its credit kept',
    viewUp3 && third === 'ERR rate_limited' && spent3 === 0 && synthUp && (await live.state(A))?.boot === boot2 && host.registry.state(A) === 'running',
    J([viewUp3, third, spent3, synthUp]));
  await click(h, '.rail .ri.host[title="Home"]');
  await lanPromptChecks(c);
}

/** The localNetwork switch starts off; the payloads the page itself posts (the single dialog and the permissions window) grant it only when switched on. */
async function lanPromptChecks(c: { h: ProductHandle; check: Check; run: string }): Promise<void> {
  const { h, check } = c;
  const host = h.host;
  const live = liveFixture(h, c.run);
  const t = dialogTools({ h, pluginId: '' });
  for (const [tag, on] of [['lanoff', false], ['lanon', true]] as const) {
    const id = live.add(tag, LAN, LAN_ENGINES);
    void host.registry.activate(id).catch(() => {});
    const up = !!id && await dialogOf(h, id);
    const before = await t.labels();
    if (on) await t.flip(0);
    const after = await t.labels();
    const allowed = await t.clickBtn(on ? 'Allow' : 'Allow with 1 off');
    const runs = allowed && await live.ready(id);
    const rec = host.grants.get(id);
    check(`UI-prompt-lan-install-${on ? 'on' : 'untouched'}: the switch starts off; ${on ? 'turned on, Allow grants localNetwork' : 'left off, Allow records it off and declined'}`,
      up && J(before) === J(['Deny', 'Allow with 1 off']) && J(after) === J(['Deny', on ? 'Allow' : 'Allow with 1 off']) && runs && rec?.granted.flags.localNetwork === on &&
        J(rec?.declined) === J(on ? undefined : { localNetwork: true }), J([up, before, after, runs, rec?.granted.flags.localNetwork, rec?.declined]));
    await t.quiet();
  }

  // the plugin's own request, made from a press in its page: the run-time title, lead, summary and note 
  const req = live.add('lanreq', LAN, LAN_ENGINES);
  if (req) await live.preGrant(req);
  void host.registry.activate(req).catch(() => {});
  const viewUp = !!req && await live.ready(req) && await openView(h, req);
  await host.evalIn(req, `window.addEventListener('mousedown', e => { e.stopImmediatePropagation(); eveCyno.permissions.request({ localNetwork: true }).catch(() => {}); }, { capture: true, once: true }); true`);
  press(h, req);
  const asked = viewUp && await dialogOf(h, req);
  const said = { name: await t.text('.dlg .pbox b'), h2: await t.text('.dlg h2'), lead: await t.text('.dlg .lead'), sum: await t.text('.dlg .sum > span:not(.sl)'), note: await t.text('.dlg .note span'), labels: await t.labels() };
  check('UI-prompt-lan-request: the plugin\'s own ask has the board\'s title, lead, summary and note, and two answers',
    asked && said.h2 === `${said.name} asks for access to this computer and your local network` && said.lead === 'It asked while you were using it. It also runs without this permission.'
      && said.sum === 'Access to this computer and your local network' && said.note === `Allow restarts ${said.name}\u2019s page to use the new permission. Not now changes nothing.`
      && J(said.labels) === J(['Not now', 'Allow']), J([viewUp, asked, said]));
  await t.clickBtn('Not now');
  await t.quiet();

  // an http origin keeps its scheme in the run-time title
  const origin = 'http://192.168.1.20:8080';
  const hv = optView({ h, pluginId: `dev.evecyno.test.lanhttp${c.run}` }, { name: 'Lan Http', kind: 'runtime', by: 'plugin', optionalOnly: true,
    lines: [{ kind: 'network', title: `Contact ${origin}`, detail: 'x', mono: [], optional: { key: `network:${origin}` } }] });
  const answered = h.prompts.enqueue(hv.pluginId, hv, hv.id).then(() => true, () => false);
  const hvUp = await until(10_000, () => h.prompts.current()?.id === hv.id) && await until(5_000, () => page<boolean>(h, `!!document.querySelector('.scrim .dlg')`));
  await sleep(650);
  const h2 = await t.text('.dlg h2');
  check('UI-prompt-lan-http-title: the run-time title names an http origin with its scheme', hvUp && h2 === `Lan Http asks for ${origin}`, J([hvUp, h2]));
  await t.clickBtn('Not now');
  await Promise.race([answered, sleep(10_000)]);
  await t.quiet();

  // the permissions window: two members, the lan switch of one turned on in its opened row
  const line: PermLine = { kind: 'localNetwork', title: 'Allow access to this computer and your local network', detail: 'x', mono: [], optional: { key: 'localNetwork' }, startsOff: true };
  for (const [n, on] of [['off', false], ['on', true]] as const) {
    const ids = [`dev.evecyno.test.lanpw${n}a${c.run}`, `dev.evecyno.test.lanpw${n}b${c.run}`];
    const views = ids.map((pluginId, i) => optView({ h, pluginId }, { name: `Lan ${n} ${i}`, lines: i === 0 ? [line] : [{ kind: 'files', title: 'Save and open files you pick', detail: 'x', mono: [] }] }));
    const answers = views.map(v => h.prompts.enqueue(v.pluginId, v, v.id, { batchable: true }).then(a => a as { decision: string; turnedOn?: unknown; declined?: unknown }, () => undefined));
    const up = await until(10_000, () => page<boolean>(h, `document.querySelectorAll('.dlg .pa-row').length === 2`));
    await sleep(650);
    if (on) {
      await page(h, `document.querySelector('[data-fk="d:${views[0]!.id}"]')?.click(); true`);
      await sleep(100);
      await page(h, `document.querySelector('.dlg .tog[data-key="localNetwork"]')?.click(); true`);
      await sleep(100);
    }
    for (const v of views) await page(h, `document.querySelector('[data-fk="t:${v.id}"]')?.click(); true`);
    await sleep(100);
    const labels = await t.labels();
    await t.clickBtn('Allow selected (2)');
    // bounded: a window that never came up or never answered is a failed check, not a hung run
    const [a, b] = await Promise.race([Promise.all(answers), sleep(10_000).then(() => [undefined, undefined] as const)]);
    check(`UI-prompt-lan-window-${on ? 'on' : 'untouched'}: the permissions window's own payload ${on ? 'names localNetwork in turnedOn' : 'declines the untouched switch'}; the button counts both members`,
      up && labels.includes('Allow selected (2)') && a?.decision === 'allow' && b?.decision === 'allow' && b.turnedOn === undefined &&
        (on ? J(a.turnedOn) === J({ localNetwork: true }) && a.declined === undefined : a.turnedOn === undefined && J(a.declined) === J({ localNetwork: true })),
      J([up, labels, a, b]));
    await t.quiet();
  }
}

/** Counts the main-page credits `id` spends from now until stop() (an own `consume` on the store; stop() takes it off again). */
function spendCounter(h: ProductHandle, id: string): { n(): number; stop(): void } {
  const store = h.host.os.mainCredits as unknown as { consume(pluginId: string): boolean };
  const real = store.consume.bind(store);
  let n = 0;
  store.consume = (pluginId: string): boolean => { const ok = real(pluginId); if (ok && pluginId === id) n++; return ok; };
  return { n: () => n, stop: () => { delete (store as Partial<typeof store>).consume; } };
}

/** ui-privacy: an optional origin switched on from Settings > Privacy goes through the prompt and restarts the page; switched off, it restarts the page with no prompt. */
export async function optLivePrivacyChecks(c: { h: ProductHandle; check: Check; run: string }): Promise<void> {
  const { h, check } = c;
  const host = h.host;
  const live = liveFixture(h, c.run);
  const t = dialogTools({ h, pluginId: '' });
  const P = live.add('p');
  await live.preGrant(P, { decision: 'allow', declined: { network: [ORIGIN] } });
  void host.registry.activate(P).catch(() => {});
  const ready = !!P && await live.ready(P);
  const boot0 = (await live.state(P))?.boot;
  const sw = `.spage .slab[data-plugin="${P}"] .tog[aria-label="optional.example.test"]`;
  const swState = () => t.q<string | null>(`document.querySelector(${J(sw)})?.getAttribute('aria-checked') ?? null`);
  const open = await openPrivacy(h) && await until(5_000, async () => (await swState()) === 'false');
  // the switch on: a click with a user activation (the host asks a gesture of a switch-on), then the prompt the user answers
  await clickG(h, sw);
  const up = await dialogOf(h, P);
  const ask = { h2: await t.text('.dlg h2'), labels: await t.labels() };
  await t.clickBtn('Allow');
  const restarted = await until(10_000, async () => { const s = await live.state(P); return !!s && s.boot !== boot0 && s.get !== null; });
  const on = await until(5_000, async () => (await swState()) === 'true');
  const st = await live.state(P);
  const rec = host.grants.get(P);
  check('UI-pv-opt-switch-on-prompt: a declined origin switched on with a gesture asks first; Allow grants it, restarts the page with it, and the row turns on',
    ready && open && up && ask.h2.startsWith('Allow Fixture optional to ') && ask.h2.endsWith('optional.example.test') && J(ask.labels) === J(['Not now', 'Allow']) && restarted && on
      && !!rec && rec.granted.network.includes(ORIGIN) && rec.declined === undefined && J(st?.get) === J({ granted: { network: [ORIGIN], notifications: true }, declined: {} }),
    J([ready, open, up, ask, restarted, on, rec?.declined, st?.get]));
  await t.quiet();

  // the switch off: no prompt, the record keeps the origin declined, the page restarts without it
  const boot1 = st?.boot;
  await click(h, sw);
  let prompted = false;
  const off = await until(10_000, async () => { if (h.prompts.current() !== null) prompted = true; const s = await live.state(P); return !!s && s.boot !== boot1 && s.get !== null && (await swState()) === 'false'; });
  const st2 = await live.state(P);
  const rec2 = host.grants.get(P);
  check('UI-pv-opt-switch-off: switching the origin off asks nothing, records it declined, restarts the page without it and turns the row off',
    off && !prompted && !!rec2 && !rec2.granted.network.includes(ORIGIN) && J(rec2.declined) === J({ network: [ORIGIN] }) && J(st2?.get) === J({ granted: { notifications: true }, declined: { network: [ORIGIN] } }),
    J([off, prompted, rec2?.declined, st2?.get]));
  await t.quiet();
  await lanPrivacyChecks(c);
}

/** The Local network row of Settings > Privacy. Turned on it asks (one question, no switch) and Allow grants it; turned off it asks nothing. */
async function lanPrivacyChecks(c: { h: ProductHandle; check: Check; run: string }): Promise<void> {
  const { h, check } = c;
  const host = h.host;
  const live = liveFixture(h, c.run);
  const t = dialogTools({ h, pluginId: '' });
  const L = live.add('lanpv', LAN, LAN_ENGINES);
  await live.preGrant(L);
  void host.registry.activate(L).catch(() => {});
  const ready = !!L && await live.ready(L);
  const before = host.grants.get(L);
  const card = `.spage .slab[data-plugin="${L}"]`;
  const sw = `${card} .tog[aria-label="Allow access to this computer and your local network"]`;
  const swState = () => t.q<string | null>(`document.querySelector(${J(sw)})?.getAttribute('aria-checked') ?? null`);
  const status = () => t.q<string[]>(`[...document.querySelectorAll(${J(`${card} .stl`)})].map(s => s.textContent.trim())`);
  const open = await openPrivacy(h) && await until(5_000, async () => (await swState()) === 'false');
  const lbl = await t.q<string | null>(`document.querySelector(${J(sw)})?.closest('.pr2')?.querySelector('.lbl')?.textContent ?? null`);
  await clickG(h, sw);
  const up = await dialogOf(h, L);
  const ask = { h2: await t.text('.dlg h2'), labels: await t.labels(), sw: await t.q<number>(`document.querySelectorAll('.dlg .req .tog').length`), mono: await t.q<string[]>(`[...document.querySelectorAll('.dlg .req .m')].map(m => m.textContent)`) };
  await t.clickBtn('Allow');
  const on = await until(10_000, async () => (await swState()) === 'true');
  const onLine = await until(5_000, async () => (await status()).includes('Allowed. Fixture optional restarted its page to use it.'));
  const rec = host.grants.get(L);
  check('UI-pv-lan-switch-on: turned on it asks in one question with no switch and the hosts with their http scheme; Allow grants it and the card says it restarted',
    ready && before?.granted.flags.localNetwork === false && open && lbl === 'Local network' && up && ask.h2 === 'Allow Fixture optional to access this computer and your local network' &&
      J(ask.labels) === J(['Not now', 'Allow']) && ask.sw === 0 && J(ask.mono) === J(['http://localhost:5000']) && on && onLine && rec?.granted.flags.localNetwork === true && rec.declined === undefined,
    J([ready, open, lbl, up, ask, on, await status(), rec?.granted.flags.localNetwork, rec?.declined]));
  await t.quiet();
  await click(h, sw);
  let prompted = false;
  const off = await until(10_000, async () => { if (h.prompts.current() !== null) prompted = true; return (await swState()) === 'false'; });
  const offLine = await until(5_000, async () => (await status()).includes('Off. Fixture optional restarted its page without it.'));
  const rec2 = host.grants.get(L);
  check('UI-pv-lan-switch-off: turned off it asks nothing, records it declined and the card says only that the page restarted without it',
    off && !prompted && offLine && !(await status()).includes('Fixture optional runs without the permissions that are off.') && rec2?.granted.flags.localNetwork === false && J(rec2.declined) === J({ localNetwork: true }), J([off, prompted, await status(), rec2?.declined]));
}

/** ui-shots, once per size: the prompt frames from the fixture (install, a switch off, only optional new, required and optional new, the runtime ask, the reset row). */
export async function optLivePromptShots(c: { h: ProductHandle; check: Check; run: string; mainShot: (name: string) => Promise<void>; narrow: boolean }): Promise<void> {
  const { h, check } = c;
  const host = h.host;
  const size = c.narrow ? '960x600' : '1280x800';
  const tag = c.narrow ? 'n' : 'w';
  const live = liveFixture(h, `${tag}${c.run}`);
  const t = dialogTools({ h, pluginId: '' });
  const shot = async (id: string, name: string, then?: () => Promise<void>): Promise<void> => {
    const up = await dialogOf(h, id);
    if (then) await then();
    check(`SHOT-prompt-opt-live-${name}-${size}`, up);
    if (up) await c.mainShot(`prompt-opt-live-${name}`);
  };
  // The install (characters, the required scope, the two optional rows), then the origin's switch off
  const I = live.add('i');
  void host.registry.activate(I).catch(() => {});
  await shot(I, 'install');
  await shot(I, 'off', async () => { await t.flip(0); });
  await t.clickBtn('Deny'); await t.quiet();
  // An installed copy updated in place, with only an optional item new (Not now), then with a required scope and an optional one new (Don't allow)
  const U = live.add('u');
  await live.preGrant(U);
  void host.registry.activate(U).catch(() => {});
  await live.ready(U);
  live.write(U, { ...BASE, optional: { ...BASE.optional, clipboard: ['read'] } }, '1.0.1');
  void host.registry.reload(U).catch(() => {});
  await shot(U, 'only');
  await t.clickBtn('Not now'); await t.quiet();
  await live.ready(U);
  live.write(U, { ...BASE, esi: [SK, IMP], optional: { ...BASE.optional, clipboard: ['read'], esi: ['esi-location.read_location.v1'] } }, '1.1.0');
  void host.registry.reload(U).catch(() => {});
  await shot(U, 'required');
  await t.clickBtn('Don\'t allow'); await t.quiet();
  // The runtime ask from a press in the page
  const R = live.add('r');
  await live.preGrant(R, { decision: 'allow', declined: { network: [ORIGIN] } });
  void host.registry.activate(R).catch(() => {});
  if (await live.ready(R) && await openView(h, R)) press(h, R);
  await shot(R, 'runtime');
  await t.clickBtn('Not now'); await t.quiet();
  await click(h, '.rail .ri.host[title="Home"]');
  // a plugin that could see names (overlays: character names, reset.ts couldSeeNames) and had no way out gets the optional origin: the reset row shows
  // while the origin is on and goes when it is off
  const S = live.add('s', { characters: 'all', overlays: true });
  await live.preGrant(S);
  void host.registry.activate(S).catch(() => {});
  await until(10_000, () => host.registry.state(S) === 'running');
  // two new optional items, so each has its switch (a single new optional item is asked with Not now and Allow, no switch); only the origin is a way out
  live.write(S, { characters: 'all', overlays: true, optional: { network: [ORIGIN], notifications: true } }, '1.0.1');
  void host.registry.reload(S).catch(() => {});
  const resetRow = `(() => { const r = [...document.querySelectorAll('.dlg .req')].find(x => x.querySelector('b').textContent === 'Its stored data is cleared'); return !!r && getComputedStyle(r).display !== 'none'; })()`;
  await shot(S, 'reset-on', async () => { check(`SHOT-prompt-opt-live-reset-on-row-${size}`, await t.q<boolean>(resetRow)); });
  await shot(S, 'reset-off', async () => { await t.flip(0); await sleep(100); check(`SHOT-prompt-opt-live-reset-off-row-${size}`, !(await t.q<boolean>(resetRow))); });
  await t.clickBtn('Not now'); await t.quiet();
}

/** ui-shots: the Privacy frames from fixture copies (the slab, Notifications and Clipboard rows, an optional scope while Characters is revoked, narrow). */
export async function optLivePrivacyShots(c: { h: ProductHandle; check: Check; run: string; mainShot: (name: string) => Promise<void>; setSize: (w: number, hh: number) => Promise<boolean> }): Promise<void> {
  const { h, check } = c;
  const host = h.host;
  const live = liveFixture(h, `v${c.run}`);
  // REQ is long enough to need two lines in a card of the three-column grid (a required host wraps inside its column too)
  const REQ = 'https://required-server.example.test', SECOND = 'https://second.example.test';
  // a required server, two optional origins (one on, one declined)
  const V = live.add('h', { network: [REQ], optional: { network: [ORIGIN, SECOND] } });
  await live.preGrant(V, { decision: 'allow', declined: { network: [SECOND] } });
  // Notifications on and Clipboard declined; and Clipboard granted (its watch switch on a row of its own)
  const N = live.add('n', { optional: { notifications: true, clipboard: ['read'] } });
  await live.preGrant(N, { decision: 'allow', declined: { clipboard: ['read'] } });
  const C = live.add('c', { optional: { clipboard: ['read'] } });
  await live.preGrant(C);
  // An optional scope granted and one declined, then Characters revoked
  const K = live.add('k', { characters: 'all', esi: [SK], optional: { esi: [IMP, 'esi-location.read_location.v1'] } });
  await live.preGrant(K, { decision: 'allow', declined: { esi: ['esi-location.read_location.v1'] } });
  await host.registry.revoke(K, 'characters').catch(() => undefined);
  const slab = (id: string) => `.spage .slab[data-plugin="${id}"]`;
  const exists = (sel: string) => page<boolean>(h, `!!document.querySelector(${J(sel)})`);
  check('SHOT-pv-opt-live-size', await c.setSize(1280, 800));
  check('SHOT-pv-opt-live-open', await openPrivacy(h));
  const shot = async (name: string, ids: string[], ready: string): Promise<void> => {
    const ok = await until(5_000, () => exists(ready));
    await page(h, `document.querySelector(${J(slab(ids[0]))})?.scrollIntoView({ block: 'start' }); true`);
    await sleep(250);
    check(`SHOT-pv-opt-live-${name}`, ok && !!ids.every(Boolean));
    if (ok) await c.mainShot(`pv-opt-live-${name}`);
  };
  // In the three-column grid at 1280x800 (and the 106 px label column a Notifications row sets on every card) no value runs under its row's switch or
  // Revoke: the right edge of everything in the value (host names, the Optional tag, the state word) is left of the control's left edge.
  const overlaps = (): Promise<string[]> => page<string[]>(h, `(() => {
    const out = [];
    for (const id of ${J([V, N, C])}) for (const row of document.querySelectorAll('.spage .slab[data-plugin="' + id + '"] .pr2.ctl')) {
      const ctl = row.querySelector(':scope > .tog, :scope > .lnk');
      const val = row.querySelector(':scope > span:not(.lbl):not(.lnk):not(.tog):not(.chips2)');
      if (!ctl || !val) continue;
      const range = document.createRange(); range.selectNodeContents(val);
      const right = Math.max(0, ...[...range.getClientRects()].map(r => r.right));
      const left = ctl.getBoundingClientRect().left;
      if (right > left - 1) out.push(row.querySelector('.lbl').textContent + ':' + val.textContent.trim().slice(0, 40) + ':' + Math.round(right - left));
    }
    return out;
  })()`);
  const over = await until(5_000, () => exists(`${slab(V)} .tog`)) ? await overlaps() : ['no rows'];
  check('SHOT-pv-opt-live-rows-fit: at 1280x800 no value runs under its switch or Revoke', over.length === 0, over.join(' | '));
  // Seen in Latte (2026-11-09): the long names break after a dot or a hyphen, never inside a label ("optional.example.tes" over "t"); a name that fits is never split
  const brk = await page<{ rows: number; lines: number; multi: number; bad: string[] }>(h, HOST_BREAKS_JS);
  check('SHOT-pv-opt-live-host-breaks: at 1280x800 a host name too wide for its column breaks after a dot or a hyphen, never inside a label; a name that fits is never split', brk.lines >= 1 && brk.bad.length === 0, J(brk));
  await shot('rows', [V], `${slab(V)} .tog`);
  await shot('notify-clipboard', [N, C], `${slab(C)} .tog`);
  await shot('characters-revoked', [K], `${slab(K)} .tog[aria-disabled="true"]`);
  check('SHOT-pv-opt-live-narrow-size', await c.setSize(960, 600));
  await shot('narrow', [V], `${slab(V)} .tog`);
  await c.setSize(1280, 800);
}
