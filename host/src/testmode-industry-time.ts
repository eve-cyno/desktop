/**
 * The step `industry-time` (test.sh): how long the player waits in the BUILT Industry plugin on a large build, the Avatar of tools/industry-eye/builds.json with
 * its 22 pilots, in real Chromium at 1280 px, dark. Three waits, each measured three times on a fresh page; the median counts and fails over its limit:
 *   first   "Continue" on the draft until Build or buy is drawn and at rest
 *   change  "Longest job" 30 d to 7 d until the new plan is drawn and at rest
 *   review  "Next" on Build or buy until Review is drawn and at rest
 * The clock is performance.now() in the page, from the click to the first frame in which the figures are drawn, nothing is aria-busy, the busy line is empty
 * and no engine call runs. The finish dates the screen works out afterwards, in the background, are not part of the wait.
 *
 * What the page is patched with, and what that takes out of the numbers:
 * - Order books get no answer (before the plugin's gateway, so no token and no slot is taken): about 180 books, up to 250 of them asked at once, land while the page is
 *   open and make the plan again. The prices come from the hub table, so every line is priced. A player sees the first plan without them too; the redraws while they land are not timed.
 *   Holding them in the fake instead does not stay quiet: the plugin's gateway gives up on a call after 20 s, and each failed read makes the plan again.
 * - Review waits only for books that were read, have expired and are being read again: up to 3 s (Create 30 s). Here no book is ever read, so none can expire and
 *   Review does not wait. The step still cuts such a wait to 0.5 s, as a guard; a player with expired books waits up to 3 s more than the review number says.
 * - The engine's calls are wrapped to count the ones running. It adds no time.
 * Nothing else: the plugin's own debounce, busy line and call pacing are in the numbers. The plugin reads the skills of the 22 pilots three times over, all
 * pilots at once, each pilot with a bucket of its own, 4 calls out at once (reads of one pilot that overlap share one call), and Review waits for them. A player with 22 pilots waits the same.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Cynod } from './cynod';
import { done } from './testmodes';
import { waitFor } from './testmode-fitmanager';
import { J, openIndustryWorld, sleep } from './testmode-industry-world';

/**
 * Milliseconds: at least twice the slowest median of five runs of the step (2026-12-26, Industry 0.7.8 with a skill-read bucket per character, the laptop the gate
 * runs on, load average 2.9 to 5.7). Medians of the five runs: first 972, 855, 872, 850, 861; change 233, 220, 225, 211, 219; review 248, 241, 260, 239, 238.
 * The limit of `first` is 3000 (medians 850 to 972 ms; it was 11000 while the skill reads waited for refills). The limit of `review` is 1500, not twice the slowest median (520): a sixth run under load took 387 ms, and the fault this step guards against is 40 s, so the reserve is larger here.
 * Review was 39.5 s while the skill reads shared the public bucket; `review` is now the plan and the drawing alone, so its limit follows the others' size.
 * `change` is the one close to the engine: a plan call three times slower turns it red. `first` and `review` are mostly the plugin's own work.
 */
const LIMITS = { first: 3_000, change: 480, review: 1_500 };

const ROOT = path.resolve(__dirname, '..', '..');
/** The host compiles to CommonJS, which would turn import() into require(). */
const esm = new Function('p', 'return import(p)') as (p: string) => Promise<any>;
const load = (...p: string[]) => esm(pathToFileURL(path.join(ROOT, ...p)).href);

const PILOTS = Array.from({ length: 22 }, (_, i) => 90000201 + i);
const RUNS = 3;
/** The longest a wait is followed in the page, in milliseconds. A wait past it is a failure that names its own limit (the step has 230 s, the walk takes 25 s). */
const CAP = 60_000;
/** Testing the step itself: EVECYNO_TIME_PLANT=<what>:<ms> holds every plan call of that wait back by that long, so a slow wait can be proven to fail by name. */
const PLANT = /^(first|change|review):(\d+)$/.exec(process.env.EVECYNO_TIME_PLANT ?? '');

export async function runIndustryTimeTest(cynod: Cynod): Promise<void> {
  const out = path.join(ROOT, 'tmp', 'industry-time');
  fs.mkdirSync(out, { recursive: true });
  const log = (line: string) => console.log(`industry-time: ${line}`);
  let uncaught = 0;
  let finished = false;
  const finish = (failures: string[]) => {
    if (finished) return;
    finished = true;
    const all = [...(uncaught ? [`${uncaught} uncaught errors`] : []), ...failures];
    done(all.length === 0, all.join('; '));
  };
  // A limit on the whole run only (test.sh gives the step 240 s): the step runs close to it, and a busy machine must not turn it red.
  setTimeout(() => finish(['the step hit its time limit']), 230_000).unref();
  const started = Date.now();
  const since = () => `${((Date.now() - started) / 1000).toFixed(1)} s`;

  try {
    const { BUILDS, buildOf, expectedOf } = await load('tools', 'industry-eye', 'builds-expected.mjs');
    const { realClient } = await load('packages', 'industry-wasm', 'test', 'helpers', 'engine.mjs');
    const build = buildOf('avatar');
    const e = await expectedOf((await realClient()).client, 'avatar');
    const types = new Set<number>([34, 35, 36, 37, 38, 39, 40]);
    for (const n of e.answer.nodes) types.add(n.typeId);
    for (const j of e.jobs) types.add(j.blueprintTypeId);

    const world = await openIndustryWorld(cynod, {
      pilots: PILOTS, width: 1280, height: 800, out, log, onUncaught: () => { uncaught++; },
      skills: Object.fromEntries(build.pilots.map((p: any) => [p.id, [...p.levels]])),
    });
    const { eye, host, page, q, has, click, reload, assetsDir, rect, next } = world;
    if ((await host.open(assetsDir, rect)) === null) throw new Error('the fake Assets plugin did not load');
    // Before the first hub read: the host reads the hub table once per 15 minutes.
    await eye({ hubTypes: [...types].sort((a, b) => a - b) });

    const facilityIds = await page<Record<string, string>>(`(async () => {
      const { Store } = await import('./store/store.js');
      const { uuid7 } = await import('./store/uuid7.js');
      const store = await Store.open(window.eveCyno.storage);
      const source = { label: 'user', systemId: 'user', structureTypeId: 'user', security: 'user' };
      const ids = {};
      for (const [key, f] of Object.entries(${J(BUILDS.facilities)})) { ids[key] = uuid7(); await store.putFacility({ id: ids[key], kind: 'structure', source, ...f }); }
      return ids;
    })()`);
    const groups = Object.fromEntries([1, 3, 4, 5, 8, 11].flatMap((a) => {
      const key = a === 11 ? build.reactions : build.manufacturing;
      return key === undefined ? [] : [[`activity:${a}`, facilityIds[key]]];
    }));
    const draft = {
      v: 1, ord: 3, step: 6, savedAt: new Date().toISOString(), name: 'avatar',
      input: { targets: build.targets.map((t: any) => ({ ...t, goal: 'build' })), pi: 'bought' },
      picks: { placeIds: [], characterIds: build.pilots.map((p: any) => p.id), groupProfiles: groups },
      assume: { longestJobS: 30 * 86_400, fromSlots: true },
    };

    /** A fresh page with the draft on the New project screen, patched as the header says. */
    const fresh = async () => {
      await reload();
      await page(`(async () => { const { Store } = await import('./store/store.js'); await (await Store.open(window.eveCyno.storage)).putDraft(${J(draft)}); return 1; })()`);
      await reload();
      await page(`(async () => { const { EsiGateway } = await import('./prices/gateway.js'); const get = EsiGateway.prototype.get; EsiGateway.prototype.get = function (lane, params, o) { return /^\\/markets\\/\\d+\\/orders$/.test(params.path) ? new Promise(() => {}) : get.call(this, lane, params, o); }; return 1; })()`);
      await page(`(() => { const set = window.setTimeout.bind(window); window.setTimeout = (fn, ms, ...a) => set(fn, (ms === 30000 || ms === 3000) && /liveAfterRead/.test(new Error().stack ?? '') ? 500 : ms, ...a); return 1; })()`);
      await page(`(async () => {
        const { engine } = await import('./engine.js');
        const c = await engine();
        window.__calls = { running: 0, plans: 0, planMs: 0, hold: 0, held: 0 };
        const names = new Set([...Object.keys(c), ...Object.getOwnPropertyNames(Object.getPrototypeOf(c))]);
        for (const k of names) {
          const o = c[k];
          if (k === 'constructor' || typeof o !== 'function') continue;
          c[k] = function (...a) {
            const t0 = performance.now();
            const over = () => { window.__calls.running--; if (k === 'plan') { window.__calls.plans++; window.__calls.planMs += performance.now() - t0; } };
            window.__calls.running++;
            let r;
            try { r = o.apply(c, a); } catch (err) { over(); throw err; }
            if (k === 'plan' && window.__calls.hold > 0 && r && typeof r.then === 'function') { window.__calls.held++; const hold = window.__calls.hold; r = r.then((v) => new Promise((res) => setTimeout(() => res(v), hold))); }
            if (r && typeof r.then === 'function') return r.finally(over);
            over();
            return r;
          };
        }
        return 1;
      })()`);
      await click('[data-t="nav-projects"]');
      await click('[data-t="new-project"]');
      await waitFor('the draft', 20_000, () => has('[data-t="draft-continue"]'));
    };

    const figuresOf = (sels: string[]) => q<string>(`${J(sels)}.map((s) => [...document.querySelectorAll(s)].map((n) => n.innerText.replace(/\\s+/g, ' ').trim()).join('|')).join(' § ')`);
    const BUILD_FIGURES = ['[data-t="you-pay"]', '[data-t="done-in"]'];
    const REVIEW_FIGURES = ['[data-t="review-summary"] .in-tile'];

    /** Clicks `sel` in the page and answers how long it took to the first frame at rest in which `drawn` holds; the engine's plan calls of that window with it. */
    const timed = async (what: string, sel: string, drawn: string, figures: string[], settle: boolean) => {
      // The step before has its background plans running; a click during one would pay for it.
      await waitFor(`${what}: an idle screen before the click`, 60_000, async () => (await q<boolean>(`window.__calls.running === 0 && !document.querySelector('[aria-busy="true"]') && !/Working out|…/.test(document.querySelector('[data-t="busy"]')?.textContent ?? '')`)) === true);
      const r = await page<{ ms: number; plans: number; planMs: number; held: number; why?: string }>(`new Promise((res) => {
        const button = document.querySelector(${J(sel)});
        if (!button || button.disabled) return res({ ms: -1, plans: 0, planMs: 0, held: 0, why: 'no button' });
        const figures = () => ${J(figures)}.map((s) => [...document.querySelectorAll(s)].map((n) => n.innerText).join('|'));
        const before = figures().join('§');
        const c = window.__calls;
        const plans = c.plans, planMs = c.planMs, held = c.held, t0 = performance.now();
        c.hold = ${J(PLANT !== null && PLANT[1] === what ? Number(PLANT[2]) : 0)};
        button.click();
        const frame = () => {
          const now = figures();
          const rest = c.running === 0 && c.plans > plans && !document.querySelector('[aria-busy="true"]') && (document.querySelector('[data-t="busy-text"]')?.textContent ?? '') === '';
          const filled = now.every((t) => t !== '' && !/—|Reading |Not priced/.test(t));
          if (rest && filled && (${drawn})) return res({ ms: performance.now() - t0, plans: c.plans - plans, planMs: c.planMs - planMs, held: c.held - held });
          if (performance.now() - t0 > ${CAP}) return res({ ms: -1, plans: c.plans - plans, planMs: 0, held: c.held - held, why: 'running ' + c.running + ', figures ' + now.join(' § ').slice(0, 300) });
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      })`);
      await page(`window.__calls.hold = 0`);
      if (r.ms < 0) throw new Error(`${what}: not drawn in ${CAP / 1000} s, over its limit of ${LIMITS[what as keyof typeof LIMITS]} ms (${r.why})`);
      // The clock stopped on the finished screen: the figures are the same 2 s later. Review is proven on the first round only (the step has 4 minutes);
      // the two waits before it always are, because the time they take before the Review click is time the skill reads have had.
      if (!settle) return r;
      const at = await figuresOf(figures);
      await sleep(2000);
      const later = await figuresOf(figures);
      // The finish date in "Done in" is a clock time and may step to the next minute; the length and the job count may not change.
      const firm = (s: string | null) => (s ?? '').replace(/(done in [^·]+·)[^§]*?(\d+ jobs)/i, '$1 $2');
      if (firm(at) !== firm(later)) throw new Error(`${what}: the clock stopped before the screen did: ${at} became ${later}`);
      return r;
    };

    const ms: Record<keyof typeof LIMITS, number[]> = { first: [], change: [], review: [] };
    /** A plan call held back in a window that is not the planted one: the plant would be measuring in the wrong place. */
    const leaks: string[] = [];
    const note = (key: keyof typeof LIMITS, r: { ms: number; plans: number; planMs: number; held: number }) => {
      ms[key].push(Math.round(r.ms));
      if (r.held > 0 && PLANT?.[1] !== key) leaks.push(`${key}: ${r.held} plan calls held back, but the plant is ${PLANT?.[0] ?? 'off'}`);
      log(`TIME ${key} ${Math.round(r.ms)} ms (${r.plans} plan calls, ${Math.round(r.planMs)} ms in them, ${r.held} held back)`);
    };
    for (let i = 0; i < RUNS; i++) {
      await fresh();
      note('first', await timed('first', '[data-t="draft-continue"]', `!!document.querySelector('[data-t="step-body"][data-id="6"] [data-t="decision-row"]')`, BUILD_FIGURES, true));
      const jobs30 = await figuresOf(['[data-t="done-in"]']);
      const jobs = Number(/(\d+) jobs/i.exec(jobs30 ?? '')?.[1]);
      if (!(jobs > 200)) throw new Error(`not the large build: Done in shows ${jobs30}`);
      note('change', await timed('change', '[data-t="maxjob-pick"][data-v="7"]', `now.join('§') !== before && document.querySelector('[data-t="maxjob-pick"][data-v="7"]')?.getAttribute('aria-pressed') === 'true'`, BUILD_FIGURES, true));
      note('review', await timed('review', '[data-t="next"]', `!!document.querySelector('[data-t="plan-state"]')?.textContent`, REVIEW_FIGURES, i === 0));
      if (i === 0) log(`SCREEN ${jobs30} -> Review ${await figuresOf(REVIEW_FIGURES)}`);
      // Two runs over a limit settle its median: more runs would only spend the step's time on waits that are already known to be too long.
      if ((Object.keys(LIMITS) as Array<keyof typeof LIMITS>).some((k) => ms[k].filter((m) => m > LIMITS[k]).length >= 2)) { log(`STOP after run ${i + 1}: a wait is over its limit twice`); break; }
    }

    const failures: string[] = [...leaks];
    for (const key of Object.keys(LIMITS) as Array<keyof typeof LIMITS>) {
      const median = [...ms[key]].sort((a, b) => a - b)[Math.floor(ms[key].length / 2)]!;
      log(`MEDIAN ${key} ${median} ms of ${ms[key].join(', ')}; limit ${LIMITS[key]} ms`);
      if (median > LIMITS[key]) failures.push(`${key}: ${median} ms, over the limit of ${LIMITS[key]} ms`);
    }
    log(`WALK ${since()}`);
    finish(failures);
  } catch (e) {
    log(`ERROR ${e instanceof Error ? e.stack : String(e)}`);
    finish([e instanceof Error ? e.message : String(e)]);
  }
}
