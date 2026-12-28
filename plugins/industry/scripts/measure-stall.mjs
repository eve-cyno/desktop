// Measures how long the Build or buy step (wizard step 6) holds the UI thread: an Avatar with the real wasm engine in a worker
// thread, a fake DOM and fake prices. A gap between two setImmediate callbacks is a stall; one over 50 ms counts as a long task.
// Development only: scripts/ is not part of the release archive. Build first, then run:
//   node plugins/industry/scripts/build.mjs && IO=1 node plugins/industry/scripts/measure-stall.mjs
// Options (environment): IO=1 gives the page an IntersectionObserver that reports nothing, so no finish date is asked for off
// screen; IO=0 (the default) plans every row. PILOTS (4), TARGET (11567), LAND_MS (15, time between two prices), PRELOADED=1 (all
// prices known), PROF=1 (CPU profile per action), BUILD (another build folder to measure, for a before and after comparison).
import { performance } from 'node:perf_hooks';
import inspector from 'node:inspector';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const HERE = dirname(fileURLToPath(import.meta.url));
const B = process.env.BUILD ?? join(HERE, '..', 'build');
const imp = (p) => import(pathToFileURL(`${B}/${p}`).href);
const { doc, mount } = await imp('test/fakedom.js');
const { FakeAssets } = await imp('test/fakes/assets.js');
const { FakeStorage } = await imp('test/fakes/storage.js');
const { Store } = await imp('src/store/store.js');
const { createAssetsSource } = await imp('src/assets/client.js');
const { mountWizard } = await imp('src/ui/wizard.js');
const { wizardCreate } = await imp('src/project/create.js');
// A build from before the yield existed has no such module; it is measured without one.
const { yieldTask } = await imp('src/ui/yield.js').catch(() => ({}));
const h = await import(pathToFileURL(join(HERE, '..', '..', '..', 'packages', 'industry-wasm', 'test', 'helpers', 'engine.mjs')).href);
if (h.missingDist() !== '') throw new Error(h.missingDist());
const PILOTS = Number(process.env.PILOTS ?? 4), PRELOADED = process.env.PRELOADED === '1', PROF = process.env.PROF === '1';
const LAND_MS = Number(process.env.LAND_MS ?? 15), TARGET = Number(process.env.TARGET ?? 11567);
const NOW = Date.parse('2026-12-22T12:00:00Z'), DAY = 86400;
const NAMED = [3380, 3388, 45746, 3402, 3403, 3409];
const HULL = [22242, 11433, ...Array.from({ length: 15 }, (_, i) => 11441 + i), 11529, 25538, 81896];
const IDS = Array.from({ length: PILOTS }, (_, i) => 90000001 + i);
globalThis.document = doc;
if (process.env.IO === '1') globalThis.IntersectionObserver = class { constructor(cb) { this.cb = cb; } observe() {} unobserve() {} disconnect() {} };
const { client: real } = await h.realClient();

// ---- heartbeat: a gap between two setImmediate callbacks is main-thread time nothing else could run in
let last = performance.now(); let gaps = []; let beatOn = true;
const beat = () => { const now = performance.now(); const g = now - last; if (g > 4) gaps.push({ at: last, ms: g }); last = now; if (beatOn) setImmediate(beat); };
setImmediate(beat);

// ---- engine wrapper
let inflight = 0, lastAct = performance.now(); let calls = []; let engBusy = 0, engFrom = 0; let draws = []; let wrapped = false;
const touch = () => { lastAct = performance.now(); };
const wrap = (name) => async (p) => { if (inflight === 0) engFrom = performance.now(); inflight++; touch(); const from = performance.now(); try { return await real[name](p); } finally { calls.push({ name, ms: performance.now() - from }); inflight--; if (inflight === 0) engBusy += performance.now() - engFrom; touch(); } };
const client = { search: wrap('search'), recipe: wrap('recipe'), catalog: wrap('catalog'), facilityTerms: wrap('facilityTerms'), assist: wrap('assist'), plan: wrap('plan') };

// ---- fake prices (fake ESI): deterministic ladders, landing one type per LAND_MS with one prices:changed event each
const cells = new Map(), asked = new Set(), queue = [], listeners = new Set(); let events = 0, landing = false;
const sell = (t) => 1000n + BigInt((t * 7919) % 500000);
const mk = (t) => ({ typeId: t, state: 'depth', pending: false, depth: { ladder: [{ price: sell(t), qty: 10n ** 12n }], buyLadder: [{ price: sell(t) * 9n / 10n, qty: 10n ** 12n }], fetchedAt: new Date(NOW - 60000).toISOString(), expiresAt: new Date(NOW + 3600000).toISOString(), pages: 1 } });
const land = () => { const t = queue.shift(); if (t === undefined) { landing = false; return; } cells.set(t, mk(t)); events++; touch(); for (const f of [...listeners]) f([t]); setTimeout(land, LAND_MS); };
const prices = {
  request: async (ids) => { for (const t of ids) if (!asked.has(t)) { asked.add(t); if (PRELOADED) cells.set(t, mk(t)); else { cells.set(t, { typeId: t, state: 'queued', pending: true }); queue.push(t); } } if (!landing && queue.length > 0) { landing = true; touch(); setTimeout(land, LAND_MS); } },
  cell: (t) => cells.get(t) ?? (PRELOADED ? mk(t) : undefined),
  on: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
  readCount: (ids) => { const u = [...new Set(ids)]; let n = 0; for (const t of u) { const c = cells.get(t); if (PRELOADED || (c && !c.pending)) n++; } return { n, m: u.length }; },
};

const all = (await real.catalog()).skills.map((s) => s.typeId);
const esi = (id) => { const levels = new Map([...all, ...NAMED, ...HULL].map((s) => [s, 5])); for (const slot of [3387, 24625, 3406, 24624, 45748, 45749]) levels.delete(slot); if (IDS.indexOf(id) < 4) { levels.set(3387, 5); levels.set(24625, 2); levels.set(45748, 4); } return { skills: [...levels].map(([skill_id, active_skill_level]) => ({ skill_id, active_skill_level })) }; };
const store = await Store.open(new FakeStorage(), { now: () => NOW });
await store.putDraft({ v: 1, ord: 3, step: 6, savedAt: new Date(NOW).toISOString(), name: 'Capital', input: { targets: [{ typeId: TARGET, quantity: 1, goal: 'build' }] }, picks: { placeIds: [], characterIds: IDS, groupProfiles: {} }, assume: { longestJobS: 3 * DAY, fromSlots: true } });
const make = wizardCreate({ store, client, clock: { now: () => NOW } });
const fake = new FakeAssets();
const root = mount(doc.createElement('div')); root.setAttribute('id', 'in-root'); root.clientWidth = 1400;
const deps = { store, client, assets: createAssetsSource({ call: (p) => fake.call(p) }), clock: { now: () => NOW }, prices, characters: IDS.map((id, i) => ({ id, name: `Pilot ${String.fromCharCode(65 + i)}` })), esi: { skills: async (id) => esi(id) }, create: async (req) => make(req), ...(yieldTask === undefined ? {} : { breathe: yieldTask }) };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const quiet = async (ms, cap = 240000) => { const end = performance.now() + cap; for (;;) { if (inflight === 0 && queue.length === 0 && !landing && performance.now() - lastAct >= ms) return true; if (performance.now() > end) return false; await sleep(20); } };
const byT = (t) => root.querySelectorAll(`[data-t="${t}"]`);
const buttons = (scope, text) => scope.all().filter((k) => k.tag === 'button' && k.textContent === text && !k.hasAttribute('disabled'));
const session = new inspector.Session(); session.connect();
const post = (m, p) => new Promise((res, rej) => session.post(m, p, (e, r) => (e ? rej(e) : res(r))));
if (PROF) { await post('Profiler.enable'); await post('Profiler.setSamplingInterval', { interval: 250 }); }
const topOf = (profile) => {
  const self = new Map(); const dt = profile.timeDeltas; const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const t = new Map(); profile.samples.forEach((id, i) => t.set(id, (t.get(id) ?? 0) + (dt[i] ?? 0)));
  let idle = 0;
  for (const [id, us] of t) { const n = byId.get(id); const f = n.callFrame; const name = f.functionName || '(anon)'; if (name === '(idle)' || name === '(program)') { idle += us; continue; } const k = `${name} ${f.url.split('/').slice(-2).join('/')}:${f.lineNumber + 1}`; self.set(k, (self.get(k) ?? 0) + us); }
  // inclusive time of named roots
  const kidsOf = new Map(profile.nodes.map((n) => [n.id, n.children ?? []]));
  const incl = new Map(); const sum = (id) => { let s = t.get(id) ?? 0; for (const k of kidsOf.get(id)) s += sum(k); return s; };
  const WANT = new Set(['draw', 'read', 'unwrap', 'parseLine', 'refreshDays', 'paintItemDays', 'redrawM', 'drawAssume', 'buyCells', 'hintCell', 'treeRow', 'rawView', 'buildTree', 'drawLane', 'planHaul', 'underOf', 'structuredClone', 'figures', 'drawM1', 'render', 'keepFocus', 'buyTotals', 'itemText', 'row', 'el']);
  const walk = (id, inside) => { const n = byId.get(id); const name = n.callFrame.functionName; let ins = inside; if (WANT.has(name) && !inside.has(name)) { incl.set(name, (incl.get(name) ?? 0) + sum(id)); ins = new Set(inside); ins.add(name); } for (const k of kidsOf.get(id)) walk(k, ins); };
  walk(profile.nodes[0].id, new Set());
  const busy = [...self.values()].reduce((a, b) => a + b, 0);
  return { busyMs: busy / 1000, self: [...self].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, us]) => `${(us / 1000).toFixed(1)}ms ${k}`), incl: [...incl].sort((a, b) => b[1] - a[1]).map(([k, us]) => `${k}=${(us / 1000).toFixed(1)}`).join(' ') };
};
const out = [];
async function action(name, run, idleMs = 700) {
  await quiet(300); gaps = []; calls = []; draws = []; engBusy = 0; const ev0 = events;
  if (!wrapped) { const sb = byT('step-body')[0]; if (sb) { wrapped = true; const orig = sb.replaceChildren.bind(sb); sb.replaceChildren = (...k) => { draws.push(performance.now()); return orig(...k); }; } }
  touch();
  if (PROF) await post('Profiler.start');
  const t0 = performance.now(); let sync = 0; let found = true;
  try { const r = run(); sync = performance.now() - t0; if (r === false) found = false; else if (r && typeof r.then === 'function') await r; } catch (e) { found = false; console.log(`!! ${name}: ${e.message}`); }
  const ok = await quiet(idleMs); const t1 = lastAct;
  let prof = null; if (PROF) prof = topOf((await post('Profiler.stop')).profile);
  const win = gaps.filter((g) => g.at >= t0 - 1);
  const long = win.filter((g) => g.ms > 50).map((g) => `${g.ms.toFixed(0)}@${(g.at - t0).toFixed(0)}`);
  const plans = calls.filter((c) => c.name === 'plan');
  const rec = { name, found, settled: ok, syncMs: +sync.toFixed(1), untilQuietMs: +(t1 - t0).toFixed(0), draws: draws.length, firstDrawMs: draws.length ? +(draws[0] - t0).toFixed(0) : null, lastDrawMs: draws.length ? +(draws[draws.length - 1] - t0).toFixed(0) : null, planCalls: plans.length, engineBusyMs: +engBusy.toFixed(0), maxPlanMs: +Math.max(0, ...plans.map((c) => c.ms)).toFixed(0), priceEvents: events - ev0, maxGapMs: +Math.max(0, ...win.map((g) => g.ms)).toFixed(1), busyOver4Ms: +win.reduce((a, g) => a + g.ms, 0).toFixed(0), longTasks: long.length, long: long.slice(0, 14).join(' '), rows: byT('decision-item').length, groups: byT('decision-row').length, tree: byT('tree-row').length, mat: byT('mat-row').length, nodes: root.all().length };
  out.push(rec); console.log(JSON.stringify(rec)); if (prof) { console.log(`   busy=${prof.busyMs.toFixed(0)}ms incl: ${prof.incl}`); for (const l of prof.self) console.log(`   ${l}`); }
}
let view;
await action('open step (plan + price load + reprice)', async () => { view = mountWizard(root, deps); await view.ready; const c = byT('draft-continue'); if (c.length === 1) c[0].fire('click', {}); await sleep(50); const sb = byT('step-body')[0]; if (sb && !wrapped) { wrapped = true; const orig = sb.replaceChildren.bind(sb); sb.replaceChildren = (...k) => { draws.push(performance.now()); return orig(...k); }; } }, 4500);
if (process.env.INVENTORY === '1') {
  const cnt = new Map(); for (const k of root.all()) { const t = k.getAttribute('data-t'); if (t) cnt.set(t, (cnt.get(t) ?? 0) + 1); }
  console.log('hooks', JSON.stringify([...cnt]));
  const bt = new Map(); for (const k of root.all()) if (k.tag === 'button') bt.set(k.textContent, (bt.get(k.textContent) ?? 0) + 1);
  console.log('buttons', JSON.stringify([...bt].slice(0, 80)));
  console.log('text', root.textContent.slice(0, 1500));
}
const itemBuy = (i, text) => () => { const rows = byT('decision-item').filter((r) => buttons(r, text).length > 0 && buttons(r, 'Buy').length + buttons(r, 'Build').length === 2); const r = rows[Math.min(i, rows.length - 1)]; if (!r) return false; const b = buttons(r, text).find((x) => x.getAttribute('aria-pressed') === 'false'); if (!b) return false; b.fire('click', {}); };
const groupBtn = (i, text) => () => { const rows = byT('decision-row').filter((r) => buttons(r, text).some((x) => x.getAttribute('aria-pressed') === 'false')); const r = rows[Math.min(i, rows.length - 1)]; if (!r) return false; buttons(r, text).find((x) => x.getAttribute('aria-pressed') === 'false').fire('click', {}); };
const chip = (id) => () => { const b = byT('view-chip').find((x) => x.getAttribute('data-id') === id); if (!b) return false; b.fire('click', {}); };
const anyBtn = (text, n = 0) => () => { const b = buttons(root, text)[n]; if (!b) return false; b.fire('click', {}); };
const expand = (i) => () => { const b = byT('group-expand')[i]; if (!b) return false; b.fire('click', {}); };
await action('expand group 1', expand(0));
await action('expand group 2', expand(1));
await action('expand group 3', expand(2));
await action('Buy on one item', itemBuy(0, 'Buy'));
await action('Buy on a second item', itemBuy(3, 'Buy'));
await action('Undo (top change)', anyBtn('Undo'));
await action('Buy on a group', groupBtn(1, 'Buy'));
await action('view: Tree', chip('tree'));
await action('tree: Buy on one row', () => { const r = byT('tree-row').find((x) => buttons(x, 'Buy').some((b) => b.getAttribute('aria-pressed') === 'false')); if (!r) return false; buttons(r, 'Buy')[0].fire('click', {}); });
await action('tree: chevron', () => { const b = byT('row-toggle').find((x) => !x.hasAttribute('disabled')); if (!b) return false; b.fire('click', {}); });
await action('view: Raw materials', chip('raw'));
await action('view: By stage', chip('stage'));
const starts = (t) => () => { const b = root.all().find((k) => k.tag === 'button' && k.textContent.startsWith(t) && !k.hasAttribute('disabled') && k.getAttribute('aria-pressed') !== 'true'); if (!b) return false; b.fire('click', {}); };
await action('settings: price basis Jita buy', starts('Jita buy'), 1200);
await action('settings: longest job 7 d', starts('7 d'), 1200);
await action('settings: pace Fastest', starts('Fastest'), 1200);
await action('Undo (top change) 2', anyBtn('Undo'), 1200);
await action('Reset', () => { const b = root.all().find((k) => k.tag === 'button' && k.textContent.startsWith('Reset') && !k.hasAttribute('disabled')); if (!b) return false; b.fire('click', {}); }, 1500);
await action('3 Buy clicks 400 ms apart', async () => { for (let i = 0; i < 3; i++) { itemBuy(i * 2, 'Buy')(); await sleep(400); } });
await action('price move: 30 cells change (reprice)', async () => { const ids = [...asked].slice(0, 30); for (const t of ids) { const c = mk(t); c.depth.ladder[0].price += 500n; cells.set(t, c); events++; for (const f of [...listeners]) f([t]); await sleep(LAND_MS); } }, 4500);
beatOn = false; view.dispose(); real.dispose(); session.disconnect();
console.log('DONE');
setTimeout(() => process.exit(0), 200);
