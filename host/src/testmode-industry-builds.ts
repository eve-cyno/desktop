/**
 * The step `industry-builds` (test.sh): the builds of tools/industry-eye/builds.json in the BUILT Industry plugin, in real Chromium, at 1280 px.
 *
 * Each build is restored from a draft written through the plugin's own store (facilities, targets, decisions, stock places, pilots, longest job). Job count and
 * time are read from the plan the screen draws and compared with the numbers below and with tools/industry-eye/builds-expected.mjs; costs come from that
 * derivation. Every one is then asserted on screen, on Build or buy and on Review. Revelation runs a second time with a failing industry jobs read (mode
 * `jobsfail` of the fake Assets) and running jobs that hold its pilots' slots: the screen says so and shows the figures of the plain run.
 * EVECYNO_BUILDS_PICTURES=1 also writes pictures of each screen to EVECYNO_BUILDS_OUT (default tmp/industry-builds-shots).
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Cynod } from './cynod';
import { done } from './testmodes';
import { waitFor } from './testmode-fitmanager';
import { ID, J, openIndustryWorld, sleep } from './testmode-industry-world';

/** The correct end of each plan in seconds, its job count and its total cost after stock in hundredths of ISK. Pinned: the derivation
 * runs on the engine under test, so without pins an engine fault would move the screen and the expected numbers together. */
const CORRECT: Record<string, { seconds: number; jobs: number; total: bigint }> = {
  avatar: { seconds: 7_432_241, jobs: 882, total: 64_236_723_172_599n },
  revelation: { seconds: 3_154_825, jobs: 64, total: 1_842_559_991_124n },
  ishtar: { seconds: 680_367, jobs: 42, total: 440_155_163_868n },
  rifter: { seconds: 90_444, jobs: 2, total: 1_845_255_100n },
  fermionic: { seconds: 1_075_680, jobs: 6, total: 152_324_043_550n },
};

const ROOT = path.resolve(__dirname, '..', '..');
/** The host compiles to CommonJS, which would turn import() into require(). */
const esm = new Function('p', 'return import(p)') as (p: string) => Promise<any>;
const load = (...p: string[]) => esm(pathToFileURL(path.join(ROOT, ...p)).href);

interface Plan { jobs: Array<{ id: string; characterId: number | null; end: number; seconds: number }>; priceMissing: string[]; slots: Record<string, unknown> }

const PILOTS = Array.from({ length: 22 }, (_, i) => 90000201 + i);
const PICTURES = !!process.env.EVECYNO_BUILDS_PICTURES;

// The screen's own formats (plugins/industry/src/ui: dom.ts, slots.ts, m7.ts, lane.ts), written again so that a fault there fails the step.
const commas = (s: string) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const iskShort = (hundredths: bigint) => {
  const a = Math.abs(Number(hundredths) / 100);
  const r = Number(a.toPrecision(3));
  if (Math.round(a) < 1e6) return `${commas(String(Math.round(a)))} ISK`;
  if (r >= 1e12) return `${commas(String(Math.round(a / 1e9)))} B ISK`;
  if (r >= 1e9) return `${(a / 1e9).toFixed(2)} B ISK`;
  return `${r / 1e6} M ISK`;
};
const iskExact = (hundredths: bigint) => `${commas(String(hundredths / 100n))}.${String(hundredths % 100n).padStart(2, '0')} ISK`;
const lengthText = (sec: number) => {
  if (sec >= 2 * 86_400) return `${Math.round(sec / 86_400)} d`;
  const min = Math.max(1, Math.round(sec / 60));
  if (min < 60) return `${min} min`;
  if (min < 1440) return `${Math.floor(min / 60)} h${min % 60 === 0 ? '' : ` ${min % 60} min`}`;
  return `${Math.floor(min / 1440)} d ${Math.floor((min % 1440) / 60)} h`;
};

export async function runIndustryBuildsTest(cynod: Cynod): Promise<void> {
  const out = process.env.EVECYNO_BUILDS_OUT || path.join(ROOT, 'tmp', 'industry-builds-shots');
  fs.mkdirSync(out, { recursive: true });
  const log = (line: string) => console.log(`industry-builds: ${line}`);
  const failures: string[] = [];
  const check = (ok: boolean, what: string) => { if (!ok) { failures.push(what); log(`FAIL ${what}`); } };
  const eq = (what: string, shown: unknown, wanted: unknown) => check(J(shown) === J(wanted), `${what}: shows ${J(shown)}, expected ${J(wanted)}`);
  let uncaught = 0;
  let finished = false;
  const finish = (why: string) => {
    if (finished) return;
    finished = true;
    const all = [...(why ? [why] : []), ...(uncaught ? [`${uncaught} uncaught errors`] : []), ...failures];
    done(all.length === 0, all.length <= 6 ? all.join('; ') : `${all.slice(0, 6).join('; ')}; and ${all.length - 6} more (FAIL lines in the log)`);
  };
  setTimeout(() => finish('the walk hit its time limit'), 165_000).unref();

  const started = Date.now();
  const since = (t: number) => `${((Date.now() - t) / 1000).toFixed(1)} s`;

  try {
    const { BUILDS, buildOf, expectedOf, schedule } = await load('tools', 'industry-eye', 'builds-expected.mjs');
    const { ladderOf, walkCost } = await load('tools', 'industry-eye', 'depth.mjs');
    const { priceOf } = await load('tools', 'industry-eye', 'server.mjs');
    const { realClient } = await load('packages', 'industry-wasm', 'test', 'helpers', 'engine.mjs');
    const engine = await realClient();
    const names = Object.keys(BUILDS.builds);
    eq('the builds with pinned numbers', names, Object.keys(CORRECT));
    const expected: Record<string, any> = {};
    const types = new Set<number>([34, 35, 36, 37, 38, 39, 40]);
    for (const name of names) {
      const e = await expectedOf(engine.client, name);
      expected[name] = e;
      eq(`${name}: the derivation's job count`, e.jobs.length, CORRECT[name]!.jobs);
      eq(`${name}: the derivation's total`, String(e.total), String(CORRECT[name]!.total));
      for (const n of e.answer.nodes) types.add(n.typeId);
      for (const j of e.jobs) types.add(j.blueprintTypeId);
      // With one pilot the derivation alone gives the time, so it holds the pinned time to account.
      const b = buildOf(name);
      if (b.pilots.length === 1) eq(`${name}: the derivation's end`, schedule(e, new Map(e.jobs.map((j: any) => [j.id, b.pilots[0].id]))).end, CORRECT[name]!.seconds);
    }
    log(`EXPECTED computed for ${names.join(', ')}; ${types.size} types; ${since(started)}`);

    const world = await openIndustryWorld(cynod, { pilots: PILOTS, width: 1280, height: 800, out, log, onUncaught: () => { uncaught++; } });
    const { eye, host, page, q, text, has, click, home, reload, assetsDo, assetsDir, rect, tap, next } = world;
    if ((await host.open(assetsDir, rect)) === null) throw new Error('the fake Assets plugin did not load');
    // Before the first hub read: the host reads the hub table once per 15 minutes.
    await eye({ hubTypes: [...types].sort((a, b) => a - b) });
    log(`WORLD open after ${since(started)}`);

    const all = (sel: string) => q<Array<{ text: string; title: string | null }>>(`[...document.querySelectorAll(${J(sel)})].map((n) => ({ text: n.innerText.replace(/\\s+/g, ' ').trim(), title: n.getAttribute('title') ?? n.querySelector('[title]')?.getAttribute('title') ?? null }))`).then((r) => r ?? []);
    const one = async (sel: string) => (await all(sel))[0] ?? { text: '', title: null };

    /** Drawn and at rest: nothing busy ("Updating the plan…" and the like are gone), every figure there, and none changed for 1.5 s. */
    const settled = async (what: string, sels: string[]) => {
      let last = '';
      let from = 0;
      await waitFor(what, 60_000, async () => {
        const sig = await q<string>(`(() => { if ((document.querySelector('[data-t="busy-text"]')?.textContent ?? '') !== '' || document.querySelector('.in-m1[aria-busy="true"]')) return ''; const els = ${J(sels)}.map((s) => [...document.querySelectorAll(s)].map((n) => n.innerText).join('|')); if (els.some((t) => t === '' || /—|Reading |Not priced/.test(t))) return ''; return els.join('§'); })()`) ?? '';
        if (sig !== last) { last = sig; from = Date.now(); return false; }
        return sig !== '' && Date.now() - from >= 1500;
      }).catch(async (err) => {
        for (const s of [...sels, '[data-t="busy-text"]']) log(`NOT AT REST ${s}: ${J((await all(s)).map((n) => n.text))}`);
        throw err;
      });
    };

    const shoot = async (name: string) => {
      if (!PICTURES) return;
      const img = await host.viewOf(ID)!.webContents.capturePage();
      if (!img.isEmpty()) fs.writeFileSync(path.join(out, `${name}.png`), img.toPNG());
      fs.writeFileSync(path.join(out, `${name}.txt`), `${await text()}\n`);
    };

    // The facility profiles of builds.json, written once; the plugin's storage keeps them across reloads.
    const facilityIds = await page<Record<string, string>>(`(async () => {
      const { Store } = await import('./store/store.js');
      const { uuid7 } = await import('./store/uuid7.js');
      const store = await Store.open(window.eveCyno.storage);
      const source = { label: 'user', systemId: 'user', structureTypeId: 'user', security: 'user' };
      const ids = {};
      for (const [key, f] of Object.entries(${J(BUILDS.facilities)})) { ids[key] = uuid7(); await store.putFacility({ id: ids[key], kind: 'structure', source, ...f }); }
      return ids;
    })()`);

    const figures: Record<string, string> = {};

    /** `books`: the order books are answered (the walk of the whole item is asserted on "Buying it instead"); with no depth type none is, as the other runs need no book. */
    const run = async (label: string, name: string, mode: 'ok' | 'jobsfail', books = false) => {
      const t0 = Date.now();
      const bare = new Set<string>();
      const readNames = async () => { for (const m of (await text()).match(/\bType \d+\b/g) ?? []) bare.add(m); };
      const build = buildOf(name);
      const home0 = BUILDS.facilities[build.manufacturing ?? build.reactions];
      await home();
      await eye({ skills: Object.fromEntries(build.pilots.map((p: any) => [p.id, [...p.levels]])) });
      const skillsSetAt = Date.now();
      // The target of a books run has a sell book in tiers (tools/industry-eye/depth.mjs); the books hold for the whole run.
      if (books) await eye({ ordersTtl: 3600, depthTypes: build.targets.map((t: any) => t.typeId) });

      // Stock of the build at its own facility; for jobsfail, long running jobs that hold its pilots' manufacturing slots.
      const stock = (build.stock ?? []).map((s: any) => ({ typeId: s.typeId, placeId: home0.structureId, holder: 'char', ownerKey: String(build.pilots[0].id), flagClass: 'hangar', quantity: s.quantity }));
      const places = [{ placeId: home0.structureId, name: home0.label, systemId: home0.systemId, kind: 'structure', holderKinds: ['char'] }];
      const now = Date.now();
      const running = mode !== 'jobsfail' ? [] : build.pilots.flatMap((p: any, i: number) => Array.from({ length: p.slots.manufacturing }, (_, k) => (
        { jobId: 800000 + i * 100 + k, activity: 1, blueprintTypeId: 691, productTypeId: 587, runs: 10, licensedRuns: 10, status: 'active', startAt: now - 3_600_000, endAt: now + 10 * 86_400_000, facilityId: home0.structureId, placeId: home0.structureId, holder: 'char', ownerKey: String(p.id), installedByCountedCharacter: true })));
      await assetsDo(`window.__mode = '${mode}'; window.__data = ${J({ stock, places, blueprints: [], jobs: running })}; 1`);

      const groups = Object.fromEntries([1, 3, 4, 5, 8, 11].flatMap((a) => {
        const key = a === 11 ? build.reactions : build.manufacturing;
        return key === undefined ? [] : [[`activity:${a}`, facilityIds[key]]];
      }));
      const draft = {
        v: 1, ord: 3, step: 6, savedAt: new Date().toISOString(), name: label,
        input: { targets: build.targets.map((t: any) => ({ ...t, goal: 'build' })), pi: 'bought', ...(build.buy === undefined ? {} : { decisions: Object.fromEntries(build.buy.map((k: string) => [k, { choice: 'buy', decidedBy: 'user' }])) }) },
        picks: { placeIds: build.stock === undefined ? [] : [home0.structureId], characterIds: build.pilots.map((p: any) => p.id), groupProfiles: groups },
        assume: { longestJobS: build.longestJobS, fromSlots: true, ...(build.invention === undefined ? {} : { invention: { ...build.invention, fromSkills: false } }) },
      };
      await page(`(async () => { const { Store } = await import('./store/store.js'); await (await Store.open(window.eveCyno.storage)).putDraft(${J(draft)}); return 1; })()`);
      await reload();
      await click('[data-t="nav-projects"]');
      await tap();
      // No order book is read: books that land while the page is open make the plan again (the Avatar has about 180). The hub table has the same
      // prices, so every line stays priced. A book call gets no answer before it takes a token or a slot of the plugin's gateway, so no price lands or fails.
      // "Buying it instead" alone needs a book, so it is asserted only in a run with books answered (`books`).
      if (!books) await page(`(async () => { const { EsiGateway } = await import('./prices/gateway.js'); const get = EsiGateway.prototype.get; EsiGateway.prototype.get = function (lane, params, o) { return /^\\/markets\\/\\d+\\/orders$/.test(params.path) ? new Promise(() => {}) : get.call(this, lane, params, o); }; return 1; })()`);
      // This lifts the plugin's own pacing of public calls (order books 250 at once, the others 20, then 1 a second). The 22 pilots' skills do not need it: each pilot has a bucket of its own. The broker still keeps its limit.
      await page(`(async () => { const { TokenBucket } = await import('./prices/bucket.js'); TokenBucket.prototype.take = () => true; return 1; })()`);
      // Review waits (up to 3 s, Create 30 s) only for hub books that expired and are being read again. None is ever read here, so there is no wait; the cut is a guard.
      await page(`(() => { if (!window.__cut) { window.__cut = 1; const set = window.setTimeout.bind(window); window.setTimeout = (fn, ms, ...a) => set(fn, (ms === 30000 || ms === 3000) && /liveAfterRead/.test(new Error().stack ?? '') ? 500 : ms, ...a); } return 1; })()`);
      // The inputs of the last plan call: which slots the plugin really planned with.
      await page(`(async () => { const { engine } = await import('./engine.js'); const c = await engine(); const o = c.plan.bind(c); c.plan = async (p) => { if (p?.snapshots?.slots) window.__params = p; return o(p); }; return 1; })()`);
      await sleep(Math.max(0, skillsSetAt + 5500 - Date.now())); // the skills the last page read live 5 s in the host
      await click('[data-t="new-project"]');
      await click('[data-t="draft-continue"]');

      const payTiles = ['[data-t="you-pay"]', '[data-t="done-in"]', ...(books ? ['[data-t="buy-instead"]'] : [])];
      const buildOrBuy = async () => {
        await waitFor(`${label}: Build or buy`, 60_000, () => has('[data-t="step-body"][data-id="6"] [data-t="decision-row"]'));
        await settled(`${label}: Build or buy at rest`, payTiles);
      };
      const tOpen = since(t0);
      await buildOrBuy();
      const tBuild = since(t0);
      if (mode === 'jobsfail') {
        await click('[data-t="back"]');
        await waitFor(`${label}: Who`, 60_000, () => has('[data-t="step-body"][data-id="5"] [data-t="pilot-pick"]'));
        await waitFor(`${label}: Who says the jobs read failed`, 15_000, async () => (await all('[data-t="msg-error"]')).some((m) => m.text.includes('Running jobs could not be read')));
        await shoot(`${label}-1-who`);
        await next(6);
        await buildOrBuy();
      }

      // The drawn plan is the last decided one with this build's fees: after it the screen also plans buy alternatives (finish dates).
      const e = expected[name];
      const shownJobs = Number(/(\d+) jobs ·/.exec((await one('[data-t="done-in"]')).text)?.[1]);
      const plan = await page<Plan | null>(`(() => {
        const decided = [...(window.__plans ?? [])].reverse().filter((x) => x.final && x.jobs.length > 0);
        const p = decided.find((x) => x.fees === '${e.fees}' && x.jobs.length === ${shownJobs}) ?? decided.find((x) => x.fees === '${e.fees}') ?? decided[0];
        if (!p) return null;
        return { jobs: p.jobs.map((j) => ({ id: String(j.id ?? j.jobId), characterId: j.characterId ?? null, end: j.end ?? 0, seconds: j.seconds })),
          priceMissing: p.warns.filter((w) => w.code === 'price_missing').map((w) => w.typeId), slots: window.__params?.snapshots?.slots ?? {} };
      })()`);
      if (plan === null) throw new Error(`${label}: no plan was drawn`);

      const end = plan.jobs.reduce((m, j) => Math.max(m, j.end), 0);
      const jobs = plan.jobs.length;
      eq(`${label} jobs`, jobs, e.jobs.length);
      eq(`${label} seconds`, end, CORRECT[name]!.seconds);
      eq(`${label}: unpriced types`, plan.priceMissing, []);
      eq(`${label}: planned slots`, Object.fromEntries(Object.entries(plan.slots).sort()), Object.fromEntries(build.pilots.map((p: any) => [String(p.id), p.slots])));
      if (end === CORRECT[name]!.seconds) {
        const pilotOf = new Map(plan.jobs.map((j) => [j.id, build.pilots.length === 1 ? build.pilots[0].id : j.characterId]));
        eq(`${label}: the derivation's end on the plan's pilots`, schedule(e, pilotOf).end, end);
      }

      // Build or buy. The date and the name of the longest job are not compared (the date moves).
      const buyTotal = await one('[data-t="total-buy"]');
      eq(`${label}: buy total`, buyTotal.title, iskExact(e.purchases));
      const youPay = await one('[data-t="you-pay"]');
      const covered = e.stockValue === 0n ? '' : ` Your stock covers ${iskShort(e.stockValue)} of it (counted free)`;
      eq(`${label}: You pay`, youPay.text.toLowerCase(), `you pay ${iskShort(e.total)} cost after stock ${iskShort(e.total)} · split${covered}`.toLowerCase());
      if (books) {
        // The whole item bought: its quantity walked down the tiers of its sell book, worked out here from the tiers alone, and the line under it.
        const whole = build.targets.reduce((sum: bigint, t: any) => sum + (walkCost(ladderOf(priceOf(t.typeId)), t.quantity) ?? 0n), 0n);
        const saves = e.total > whole ? `Buying saves ${iskShort(BigInt(e.total) - whole)}` : `Building saves ${iskShort(whole - BigInt(e.total))}`;
        eq(`${label}: Buying it instead`, (await one('[data-t="buy-instead"]')).text.toLowerCase(), `buying it instead ${iskShort(whole)} ${saves}`.toLowerCase());
        const flat = build.targets.reduce((sum: bigint, t: any) => sum + BigInt(t.quantity) * BigInt(Math.round(priceOf(t.typeId) * 100)), 0n);
        check(iskShort(flat) !== iskShort(whole), `${label}: the tiers make no difference to the flat price, so the walk is not proven`);
      }
      const doneIn = (await one('[data-t="done-in"]')).text;
      const longest = lengthText(Math.max(...e.jobs.map((j: any) => j.seconds)));
      const [head = '', tail = ''] = doneIn.toLowerCase().split(' · longest job ');
      check(head.startsWith(`done in ${lengthText(end)} · `.toLowerCase()) && head.endsWith(` ${jobs} jobs`) && tail.startsWith(`${longest}, the `.toLowerCase()),
        `${label}: Done in shows ${J(doneIn)}, expected "DONE IN ${lengthText(end)} · <date> ${jobs} jobs · longest job ${longest}, the <name>"`);
      // The selected Longest job preset counts the same jobs as the "Jobs" tile.
      const picks = await all('[data-t="maxjob-pick"]');
      const pressed = await all('[data-t="maxjob-pick"][aria-pressed="true"]');
      const button = Number(/(\d+) jobs?$/.exec(pressed[0]?.text ?? '')?.[1]);
      if (!picks.some((x) => x.text.startsWith(`${build.longestJobS / 86_400} d`))) eq(`${label}: a cap of ${lengthText(build.longestJobS)} is no preset, so no preset is selected`, pressed.length, 0);
      else eq(`${label}: selected Longest job button (the tile says ${jobs})`, button, jobs);
      await readNames();
      await shoot(`${label}-2-build-or-buy`);
      const onBuild = [youPay.text, doneIn, buyTotal.title ?? ''];

      await next(7);
      await waitFor(`${label}: Review`, 90_000, () => has('[data-t="review-summary"]'));
      const tNext = since(t0);
      await settled(`${label}: Review at rest`, ['[data-t="review-summary"] .in-tile', '[data-t="plan-state"]']);
      const tiles = await all('[data-t="review-summary"] .in-tile');
      eq(`${label}: Review tiles`, tiles.map((t) => t.text.toLowerCase()), [`jobs ${jobs}`, `cost after stock ${iskShort(e.total)}`, `fees (included) ${iskShort(e.fees)}`, `done in ${lengthText(end)}`].map((s) => s.toLowerCase()));
      eq(`${label}: Review exact costs`, tiles.slice(1, 3).map((t) => t.title), [iskExact(e.total), iskExact(e.fees)]);
      const state = (await one('[data-t="plan-state"]')).text;
      check(state.startsWith(`${jobs} jobs, `), `${label}: Review says ${J(state)}, expected ${jobs} jobs`);
      const unread = (await all('[data-t="review-check"]')).some((c) => c.text.includes('Running jobs could not be read, so the plan counts every slot as free'));
      eq(`${label}: Review notes the unread running jobs`, unread, mode === 'jobsfail');
      await readNames();
      eq(`${label}: items the screens show as "Type <id>"`, [...bare].sort(), []);
      await shoot(`${label}-3-review`);

      figures[label] = J([onBuild[0], onBuild[2], tiles, end, jobs]);
      log(`BUILD ${label}: ${jobs} jobs, ${end} s "${lengthText(end)}", button ${button}; opened ${tOpen}, at rest ${tBuild}, Review ${tNext}, done ${since(t0)}`);
    };

    for (const name of names) await run(name, name, 'ok');
    await run('revelation-jobsfail', 'revelation', 'jobsfail');
    eq('revelation-jobsfail: the figures of the run with no running jobs', figures['revelation-jobsfail'], figures.revelation);
    // The Rifter again with its order books answered, in tiers: "Buying it instead" is the whole hull bought down the book; the build's figures stay.
    await run('rifter-books', 'rifter', 'ok', true);
    eq('rifter-books: the figures of the run with no books', figures['rifter-books'], figures.rifter);
    await eye({ ordersTtl: 5, depthTypes: [] });
    await assetsDo(`window.__mode = 'ok'; 1`);
    log(`WALK ${since(started)}`);
    finish('');
  } catch (e) {
    log(`ERROR ${e instanceof Error ? e.stack : String(e)}`);
    finish(e instanceof Error ? e.message : String(e));
  }
}
