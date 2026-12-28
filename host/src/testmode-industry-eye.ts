/**
 * Screenshot walk of the Industry plugin (`scripts/owner-eye.sh industry [out-dir]`, not a test.sh step).
 *
 * The shipped plugin runs in the real PluginHost with the real cynod. SSO and ESI are fakes (tools/fake-sso behind
 * tools/industry-eye), Assets is a small fake plugin written here, the Data API hub table is served by the same shim.
 * Every state of the UX review protocol is captured in both schemes into out-dir, with index.md (what each screen must
 * show, or why the state was not reached) and log.txt. EVECYNO_EYE_PARTS=a,b runs only those groups and keeps the earlier rows and PNGs of the others in the same folder.
 * EVECYNO_EYE_LONGTASKS=1 also writes one `LONGTASK start=<ms> ms=<ms>` line to log.txt for each main-thread task over 50 ms in the plugin page
 * (start counts from the page load); without it nothing is added to the page.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import type { Cynod } from './cynod';
import { done } from './testmodes';
import { waitFor } from './testmode-fitmanager';
import { ASSETS, AVATAR, ID, J, JITA_STATION, PARTS_TYPE, SOTIYO_PLACE, TATARA_PLACE, isk, openIndustryWorld, sleep } from './testmode-industry-world';

/** Order-insensitive JSON: object keys sorted recursively, arrays kept in order. For comparing a rebuilt basis with a stored one. */
const canonJ = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => x !== null && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x);
/** EVECYNO_EYE_SIZE=<w>x<h> sets the walk's normal window size (default 1280x800); malformed input warns once and falls back. */
const EYE_SIZE: [number, number] = (() => {
  const raw = process.env.EVECYNO_EYE_SIZE;
  if (!raw) return [1280, 800];
  const m = /^(\d{2,5})x(\d{2,5})$/.exec(raw.trim());
  if (!m) { console.warn(`EYE_SIZE ignored: "${raw}" is not <w>x<h>, using 1280x800`); return [1280, 800]; }
  return [Number(m[1]), Number(m[2])];
})();
// The owner4 part signs in the four pilots named Pilot A-D (tools/fake-sso) instead, so no other name is on its shots.
const OWNER4 = process.env.EVECYNO_EYE_PARTS === 'owner4';
const PILOTS = OWNER4 ? [90000204, 90000205, 90000206, 90000207] : [90000201, 90000202, 90000203];

/** The protocol's Industry states (docs/analysis/41, ids I-<TASK>-<nn>-<state>) and what each screen must show. */
const STATES: Array<[string, string]> = [
  ['I-PRJ-01-first-empty', '"No projects yet" and New project'],
  ['I-PRJ-02-no-active', '"No active projects" with Open Planned'],
  ['I-PRJ-03-planned', 'Planned tab, chips Planned and Paused'],
  ['I-PRJ-04-active', 'Avatar chip Running and a next-step line'],
  ['I-PRJ-05-done-many', 'Done tab: Delivered and Done (manual), many rows'],
  ['I-PRJ-06-priority', 'priority dialog'],
  ['I-PRJ-07-priority-empty', '"No projects to order"'],
  ['I-PRJ-08-paused', 'Paused chip and Resume'],
  ['I-PRJ-09-delete', 'delete dialog'],
  ['I-PRJ-10-export', 'export panel'],
  ['I-PRJ-11-import', 'import panel with pasted text'],
  ['I-PRJ-12-store-warn', 'storage warning'],
  ['I-PRJ-13-store-full', 'storage full'],
  ['I-NEW-01-engine-loading', 'wizard while the engine loads'],
  ['I-NEW-02-what', 'step What with Avatar picked'],
  ['I-NEW-03-where', 'step Where with facility choices'],
  ['I-NEW-04-blueprints', 'step Blueprints: ME/TE, two missing'],
  ['I-NEW-05-who', 'step Who: pilots, one lacking reaction skills'],
  ['I-NEW-06-review', 'step Review'],
  ['I-NEW-07-created', 'Build page of the new project'],
  ['I-NEW-08-tree-large', '"Large tree: N rows are drawn at a time."'],
  ['I-NEW-09-draft-restored', 'draft bar with Continue and Discard'],
  ['I-NEW-10-recipe-error', '"The recipe cannot be read"'],
  ['I-BOB-01-plan', 'build or buy: decisions, time view, fees'],
  ['I-BOB-02-price-loading', 'price progress line'],
  ['I-BOB-03-unpriced', 'no-price line with "N of M"'],
  ['I-BOB-04-basis-age', 'Build or buy: My market read-only with "Change in Assumptions", and the price age (T12b made the picker read-only; the wizard basis select is gone, IND-REVIEW F9)'],
  ['I-BOB-05-gantt-split', 'time view with split reaction bars'],
  ['I-BOB-06-market-down', 'market unavailable text'],
  ['I-BOB-07-prices-page', 'project Prices page'],
  ['I-BOB-08-my-market', 'a structure picked as Home through the bound picker in the Assumptions drawer (IND-M1: assume-open, Home structure field); the My market picker of the Prices tab is read-only since T12b'],
  ['I-IR-01-prices-no-product', 'The Prices page shows the My market picker (select) with no product searched'],
  ['I-IR-02-rifter-plan', 'F8 after T12b: Build or buy shows My market read-only ("Change in Assumptions", no picker); the F8 order check (picker above the first decision row) no longer applies'],
  ['I-IR-03-rifter-trio', 'F9 after T12b: the S, B, M comparison (B and M cost, market total) after Amarr is set as Home in the Assumptions drawer (assume-open, Home structure field, the bound picker)'],
  ['I-IR-04-rifter-review', 'Review head "Price (S, B, M)" and the price-basis line'],
  ['I-IR-05-where-blocked', 'Where: "None of your places can build" the Avatar stage, with the Sotiyo hint'],
  ['I-IR-06-bob-blocked', 'Build or buy: a decision row with "Blocked:" note, Edit places and no duration for the blocked stage'],
  ['I-IR-07-review-blocked', 'Review: one blocked-step message per stage group, stage chip Blocked, Create on with partial-plan (the parts are planned), Done in names the blocked hull as not counted, assumed and outside chips folded, Duration on one line'],
  ['I-IR-08-review-names', 'Review: the outside names open in place (focus kept, button reads Hide names), then the assumed names open too and both lists stay, assumed first'],
  ['I-STK-01-stock-step', 'step Stock: stock per place, partial'],
  ['I-STK-02-stock-loading', 'stock skeleton'],
  ['I-STK-03-sharing-off', '"Sharing is off in Assets"'],
  ['I-STK-04-no-assets', '"Assets is not available to Industry."'],
  ['I-STK-05-materials', 'Materials: In stock and Set aside for'],
  ['I-STK-06-shortfall', 'shortfall warning with change priority'],
  ['I-STK-07-haul', 'haul list'],
  ['I-STK-08-multibuy', 'multibuy copied toast or copy fallback'],
  ['I-FAC-01-list', 'four facilities'],
  ['I-FAC-02-consent', 'optional structure/corporation ESI prompt'],
  ['I-FAC-03-corp-reading', 'corporation structures being read'],
  ['I-FAC-04-corp-list', 'corporation structures panel'],
  ['I-FAC-05-corp-failed', 'corporation read failed'],
  ['I-FAC-06-corp-none', 'no corporation structures / NPC corporation'],
  ['I-FAC-07-rigs', 'rig slots with the rig picker open'],
  ['I-FAC-08-rigs-not-given', '"ESI does not give the rigs" note'],
  ['I-FAC-09-npc', 'NPC station editor'],
  ['I-TRK-01-job-ask', '"Is this your job?"'],
  ['I-TRK-02-steps', 'next steps after linking'],
  ['I-TRK-03-today', 'Today panel on the Projects home'],
  ['I-TRK-04-jobs', 'Jobs view with data ages'],
  ['I-TRK-05-unmatched', 'unmatched job'],
  ['I-TRK-06-jobs-error', '"Jobs are not readable"'],
  ['I-TRK-07-open-work', 'Tree with Only open work'],
  ['I-TRK-08-replan', '"The plan no longer matches" with Re-plan'],
  ['I-SCH-01-slots', 'slots per pilot'],
  ['I-SCH-02-slots-loading', 'the used-structures read in progress ("Reading structures..."), Facilities'],
  ['I-SCH-03-assist', 'assist proposals'],
  ['I-SCH-04-assist-skill', 'assist blocked by a missing skill'],
  ['I-SCH-05-assist-off', 'no Assist tab when Assist is off'],
  ['I-SCH-06-timeline', 'timeline with a job under one day'],
  ['I-S0-01-avatar-30d', 'Avatar, Longest job 30 days (the default): Build or buy Assumptions row and totals, no over-cap line'],
  ['I-S0-02-avatar-7d', 'Avatar, Longest job 7 days: the over-cap line names how many jobs run longer and the longest one'],
  ['I-S0-03-avatar-1d', 'Avatar, Longest job 1 day: the over-cap line, or the job-limit message when the cap cannot be kept'],
  ['I-S0-04-rcf-split', 'Reinforced Carbon Fiber x840,000, both pilots In, slot limits set: the plan splits into jobs (Review jobs and Done in)'],
  ['I-S0-05-rcf-1h', 'Reinforced Carbon Fiber x840,000 with Longest job 1 hour: jobs under 1 hour or the job-limit message, never a silently missing step'],
  ['I-S0-06-t2-blueprints', 'Tech II target x100 (Damage Control II): Blueprints step with the copy label and no ME/TE for the copy'],
  ['I-S0-07-t2-plan', 'Tech II target x100: Build or buy with invention jobs in the plan'],
  ['I-S0-08-totals-review', 'Review: Cost after stock (what you pay) beside the Build or buy totals'],
  ['I-S0-09-assume-home', 'Wizard Assumptions: Home changed through the bound picker (Home market row marked changed)'],
  ['I-S0-10-assume-slots', 'Wizard Assumptions: Slots per pilot edited (Slots per pilot row marked changed)'],
  ['I-S0-11-created-has', 'Projects > Defaults pointer: the new project exists and Defaults stay unchanged (store probe lines)'],
  ['I-S0-12-haul-form', 'Hauling Edit in the wizard: four values in the form'],
  ['I-S0-13-haul-saved', 'Hauling rate changed and saved: the change line and the new total'],
  ['I-S0-14-haul-undo', 'Undo after the hauling change: the old value and the old total are back'],
  ['I-S0-15-haul-off', 'One hauling field cleared and saved: "Hauling not included"'],
  ['I-S0-16-reset-row', 'Reset on a changed row restores the current default'],
  ['I-S0-17-ro-market-bob', 'Build or buy: My market read-only with "Change in Assumptions"'],
  ['I-S0-18-ro-market-review', 'Review: My market read-only with "Change in Assumptions (Build or buy)"'],
  ['I-S0-19-haul-filled', 'Build or buy with hauling on and no Home: every row source reads "<Hub> + haul", landed prices in the rows'],
  ['I-M1-pay-total', 'Build or buy: "You pay" and "Cost after stock" both equal the plan total'],
  ['I-S0-22-home-structure', 'Home = a structure with the market scope: rows with "Home N" and a smaller haul'],
  ['I-S0-23-home-station', 'Home = a station: sources per row, hauling on the Jita part only'],
  ['I-S0-24-home-off', 'Home off (drawer, Use the home market unchecked): every row reads "Jita + haul"'],
  ['I-S0-25-haul-empty', 'Hauling cleared (all four drawer fields empty, change line names Hauling): "Hauling not included", rows without "+ haul", prices not above the haul-on ones'],
  ['I-S0-26-jita-buy-undo', 'Saved project, sell to buy then Undo: the total is back exactly'],
  ['I-S0-27-sell-buy-sell', 'Sell, buy, sell with Home and hauling on: same total, Hauling line unchanged'],
  ['I-S0-28-home-change', 'Saved project: Home changed through the picker, the change line, Undo restores the total'],
  ['I-S0-29-haul-edit', 'Saved project hauling Edit: four values, rate change with the change line, Undo, a cleared field'],
  ['I-S0-30-ro-market-pages', 'My market read-only: project Prices, Materials, Build "Change for this project in Assumptions"; the Prices tab keeps the My market picker'],
  ['I-S0-31-busy-lock', 'While a change runs the rows and Undo are disabled; Custom hours waits for Apply; a preset applies at once'],
  ['I-S0-32-slots-no-job', 'Slots change with no started job: no question, the change line, Undo with no question'],
  ['I-S0-33-slots-started', 'Slots change with a started job: "1 job of this plan is already started or delivered; ..." with Change and Cancel'],
  ['I-S0-34-undo-ask', 'Undo with a job only the new revision has, linked: the same sentence; Cancel keeps the Undo'],
  ['I-S0-35-defaults-edit', 'Projects > Defaults edited (side, hauling, slots, Home): an existing project unchanged'],
  ['I-S0-36-defaults-new-project', 'A new project starts with the edited defaults'],
  ['I-S0-37-v1-project', 'An old v1 project: "Hauling not included", "Use my defaults", then the change line with the new total'],
  ['I-S0-38-v1-undo', 'Undo after "Use my defaults": basis and total back, slots and longest job untouched'],
  ['I-S0-39-newer-store', 'A schema 6 store: "This data was saved by a newer version of Industry. Update Industry to open it. Nothing was changed." with Try again'],
];

/** States no fake can reach, with the reason (the protocol lists the same ones). */
const KNOWN_GAPS: Record<string, string> = {
  'I-NEW-10-recipe-error': 'unreachable: the target search asks the engine for buildable items only, so no type without a recipe can be picked',
  'I-PRJ-12-store-warn': 'dropped by the brief (S2 storage fill): unreachable',
  'I-PRJ-13-store-full': 'dropped by the brief (S2 storage fill): unreachable',
  'I-S0-33-slots-started': 'unreachable: the product counts a job_linked fact only for a job key of the head Track plan or in basis.carried (replan.ts keysN), and no page or stored revision of the walk names this project\'s full job keys <typeId>:<activity>:<ordinal> (the Timeline rows give the node key only; jobFloors is empty until a re-plan writes one); a guessed key is not counted and no question appears',
  'I-S0-34-undo-ask': 'unreachable: the Undo of a change is offered only on the page that made it, and the page sees an appended job link only after a reload that drops the change line; no fake can link a job inside the page without the Track runner',
};

/** A shortened ISK figure as the page shows it ("+41.6 M ISK", "1,234 ISK", "2.5 B"): its value and half of its last shown digit. */
function shortIsk(t: string): { v: number; tol: number } | null {
  const m = /([0-9][0-9,]*(?:\.([0-9]+))?)\s*([KMB])?/i.exec(t);
  if (!m) return null;
  const mult = ({ K: 1e3, M: 1e6, B: 1e9 } as Record<string, number>)[(m[3] ?? '').toUpperCase()] ?? 1;
  return { v: Number(m[1].replace(/,/g, '')) * mult, tol: 0.5 * Math.pow(10, -(m[2]?.length ?? 0)) * mult };
}

const LONGTASK_JS = `(() => {
  if (globalThis.__eyeLongTasks) return;
  globalThis.__eyeLongTasks = new PerformanceObserver((l) => { for (const e of l.getEntries()) console.info('LONGTASK start=' + Math.round(e.startTime) + ' ms=' + Math.round(e.duration)); });
  globalThis.__eyeLongTasks.observe({ type: 'longtask', buffered: true });
})()`;

/** Logs the long tasks of every page this view loads, only with EVECYNO_EYE_LONGTASKS=1. */
export function watchLongTasks(
  wc: { on(ev: string, cb: (...args: unknown[]) => void): unknown; executeJavaScript(js: string): Promise<unknown> },
  log: (line: string) => void,
  raw: string | undefined = process.env.EVECYNO_EYE_LONGTASKS,
): void {
  if (raw !== '1') return;
  const observe = () => { wc.executeJavaScript(LONGTASK_JS).catch(() => undefined); };
  wc.on('console-message', (...args) => {
    const message = typeof args[2] === 'string' ? args[2] : String((args[0] as { message?: unknown }).message ?? '');
    if (message.startsWith('LONGTASK ')) log(message);
  });
  wc.on('dom-ready', observe);
  observe();
}

export async function runIndustryEyeTest(cynod: Cynod) {
  const out = path.resolve(process.env.EVECYNO_OWNER_EYE_OUT || path.join(__dirname, '..', 'tmp', 'owner-eye-industry'));
  fs.mkdirSync(out, { recursive: true });
  const log = (l: string) => { fs.appendFileSync(path.join(out, 'log.txt'), l + '\n'); console.log('EYE ' + l); };
  const rows = new Map<string, { files: string[]; reached: boolean; note: string }>();
  const only = (process.env.EVECYNO_EYE_PARTS ?? '').split(',').filter(Boolean);
  let seq = 0;
  const earlier: string[] = []; // the observation lines of the previous index.md (partial run)
  const index = path.join(out, 'index.md');
  if (only.length && fs.existsSync(index)) {
    const old = fs.readFileSync(index, 'utf8').split('\n');
    for (const l of old) {
      if (!l.startsWith('|')) { if (l && !l.startsWith('#')) earlier.push(l); continue; }
      const [, id = '', , files = '', yes, note = ''] = l.split('|').map(c => c.trim());
      if (STATES.some(st => st[0] === id) && !KNOWN_GAPS[id] && note !== 'not run') rows.set(id, { files: files.split('<br>').filter(Boolean), reached: yes === 'yes', note });
    }
    for (const f of fs.readdirSync(out)) seq = Math.max(seq, Number(/^(\d+)-/.exec(f)?.[1] ?? 0));
  } else {
    for (const f of fs.readdirSync(out)) if (/^(\d+-|fail-).*\.(png|txt)$/.test(f) || f === 'index.md' || f === 'log.txt') fs.rmSync(path.join(out, f));
  }
  // Forgets the earlier result of a state that runs again.
  const drop = (id: string) => {
    for (const f of [...(rows.get(id)?.files ?? []), `fail-${id}.png`]) { fs.rmSync(path.join(out, f), { force: true }); fs.rmSync(path.join(out, f.replace(/\.png$/, '.txt')), { force: true }); }
    rows.delete(id);
  };
  let uncaught = 0;
  let finished = false;
  const probes: string[] = []; // observations outside the protocol's states, appended to index.md
  const failures: string[] = []; // walk assertions that failed; they mark the run FAILED at the end, never abort it
  const fail = (why: string) => { failures.push(why); log(`ASSERT-FAIL ${why}`); };
  // A failed assert that is a product defect, not a harness one: it also lands in index.md as a FINDING: line.
  const finding = (why: string) => { probes.push(`FINDING: ${why}`); fail(why); };
  // cynod pauses the plugin's ESI reads for a minute once its error budget is spent ("paused after too many ESI errors"): that is the failure.
  // "plugin rate share exhausted" is one of the broker's per-plugin shares (order books; the rest), refused and retried by the gateway after a reload: info only.
  const realWarn = console.warn;
  let rateLimited = 0;
  let shareRefused = 0, shareTotal = 0;
  console.warn = (...args: unknown[]) => {
    const line = args.map(String).join(' ');
    if (line.startsWith('host method refused:') && line.includes(` plugin=${ID} `) && line.includes('code=rate_limited')) {
      if (line.includes('paused after too many ESI errors')) rateLimited++;
      else if (line.includes('plugin rate share exhausted')) { shareRefused++; shareTotal++; }
    }
    realWarn(...args);
  };

  const finish = (ok: boolean, why: string) => {
    if (finished) return;
    finished = true;
    console.warn = realWarn;
    const lines = ['# Industry owner-eye walk', '', '| State | Must show | Files | Reached live | Note |', '| --- | --- | --- | --- | --- |'];
    let reached = 0, gaps = 0, unexplained = 0;
    for (const [id, must] of STATES) {
      const r = rows.get(id);
      const gap = KNOWN_GAPS[id];
      if (r?.reached) reached++; else gaps++;
      if (!r?.reached && !gap && !r?.note) unexplained++;
      lines.push(`| ${id} | ${must} | ${r?.files.join('<br>') ?? ''} | ${r?.reached ? 'yes' : 'no'} | ${[r?.note, r?.reached ? '' : gap].filter(Boolean).join('; ') || (r?.reached ? '' : 'not run')} |`);
    }
    const again = new Set(probes.filter(Boolean).map(p => p.split(':')[0]));
    const kept = earlier.filter(l => !again.has(l.split(':')[0])).flatMap(l => ['', l]);
    fs.writeFileSync(index, [...lines, ...kept, ...probes].join('\n') + '\n');
    const pngs = fs.readdirSync(out).filter(f => /^\d+-.*\.png$/.test(f)).length;
    log(`COVERAGE states=${STATES.length} reached=${reached} gaps=${gaps} pngs=${pngs} uncaught=${uncaught}`);
    done(ok && uncaught === 0 && unexplained === 0, why || (uncaught ? `${uncaught} uncaught errors` : unexplained ? `${unexplained} states without a reason` : ''));
  };
  const limit = setTimeout(() => { log('TIMEOUT'); finish(false, 'the walk hit its time limit'); }, Number(process.env.EVECYNO_EYE_LIMIT_MS) || 7_200_000);
  process.on('uncaughtException', e => { uncaught++; log(`UNCAUGHT main ${e.stack ?? e}`); });
  process.on('unhandledRejection', e => { uncaught++; log(`UNCAUGHT main-rejection ${e instanceof Error ? e.stack : String(e)}`); });

  let datasetSkewMs = 0;
  try {
    const world = await openIndustryWorld(cynod, {
      pilots: PILOTS, width: EYE_SIZE[0], height: EYE_SIZE[1], out, log,
      // The broker reads the hub table at most once per table period; the prepass widens the table, so the walk moves this clock forward to open the floor again.
      now: () => Date.now() + datasetSkewMs,
      onUncaught: () => { uncaught++; },
      onView: wc => watchLongTasks(wc, log),
      beforeReload: () => {
        // The share refusals of the page that ends here, as info.
        if (shareRefused > 0) { log(`INFO ${shareRefused} "plugin rate share exhausted" lines before this reload`); probes.push('', `I-S0 info: ${shareRefused} "plugin rate share exhausted" lines in the page that ended at a reload (the gateway retries them)`); }
        shareRefused = 0;
      },
    });
    const {
      shim, eye, host, assetsDir, answer, rect, size,
      page, q, text, inner, has, says, hooks, see, click, setValue, realClick, scrollTo, resize, setScheme,
      ready, reload, assetsDo, home, tab, openProject, newProject, next, pickTarget,
      tap, settle, toBuild, toReview, buyTotalIsk, reviewTileIsk,
    } = world;
    const grab = async (file: string) => {
      for (let i = 0; i < 20; i++) {
        const img = await host.viewOf(ID)!.webContents.capturePage();
        if (!img.isEmpty()) {
          fs.writeFileSync(path.join(out, file), img.toPNG());
          // The privacy dump: the view's visible text beside every picture, same base name.
          fs.writeFileSync(path.join(out, file.replace(/\.png$/, '.txt')), await text() + '\n');
          return;
        }
        await sleep(100);
      }
      throw new Error(`no picture for ${file}`);
    };
    const shoot = async (id: string, suffix: string) => {
      const nn = String(++seq).padStart(2, '0');
      const files: string[] = [];
      for (const s of ['dark', 'light'] as const) {
        await setScheme(s);
        const file = `${nn}-${id}${suffix}-${s}.png`;
        await grab(file);
        files.push(file);
      }
      await setScheme('dark');
      return files;
    };
    /** Extra shots a step takes inside its act (a mid-step state); the step lists them with its own files. */
    const extra: string[] = [];
    const shootExtra = async (id: string, suffix: string) => { extra.push(...await shoot(id, suffix)); };
    /** An open Assumptions drawer shows its body. A body lower than its content and than 300 px is the collapsed drawer. */
    const drawerBody = async (id: string): Promise<void> => {
      const d = await q<{ h: number; full: number }>(`(() => { const b = document.querySelector('[data-t="assume-drawer"] .in-db'); return b ? { h: b.clientHeight, full: b.scrollHeight } : null; })()`);
      if (d !== null && d.h < d.full && d.h < 300) fail(`${id} ${size[0]}x${size[1]}: the Assumptions drawer shows ${d.h}px of its ${d.full}px body`);
      // A transform, contain or filter on any ancestor would make the fixed drawer behave like an absolute one again.
      const trap = await q<string>(`(() => { for (let e = document.querySelector('[data-t="assume-drawer"]')?.parentElement; e; e = e.parentElement) { const s = getComputedStyle(e); if (s.transform !== 'none' || s.contain !== 'none' || s.filter !== 'none') return e.tagName + '.' + e.className; } return ''; })()`);
      if (trap) fail(`${id}: ${trap} holds the Assumptions drawer inside itself (transform, contain or filter)`);
    };
    type Opts = { narrow?: boolean; vnarrow?: boolean; scroll?: string; note?: string; differs?: string };
    /** One state: drive to it, wait for its check, shoot it (and its narrow passes). A state whose check never holds is missing, not shot. */
    const step = async (id: string, act: () => Promise<void>, o: Opts = {}): Promise<boolean> => {
      drop(id);
      extra.length = 0;
      try {
        await act();
        await sleep(400);
        await scrollTo(o.scroll ?? '');
        await sleep(200);
        await drawerBody(id);
        const files = [...extra.splice(0), ...await shoot(id, '')];
        for (const [on, w] of [[o.narrow, 560], [o.vnarrow, 440]] as const) {
          if (!on) continue;
          await resize(w, 760);
          await scrollTo(o.scroll ?? '');
          await drawerBody(id);
          files.push(...await shoot(id, w === 560 ? '@narrow' : '@vnarrow'));
          const over = await q<number>('document.documentElement.scrollWidth - document.documentElement.clientWidth');
          if (over !== null && over > 0) fail(`${id} ${w}px: the page overflows sideways by ${over}px`);
          const root = await q<number>(`(() => { const r = document.querySelector('#in-root'); return r ? r.scrollWidth - r.clientWidth : null; })()`);
          const nm = await q<number | string>(`(() => { const w = [...document.querySelectorAll('.in-name')].map(e => e.getBoundingClientRect().width); return w.length ? Math.min(...w) : 'none'; })()`);
          const cw = await q<number>(`(() => { const r = document.querySelector('#in-root'); return r ? r.clientWidth : null; })()`);
          const bm = await q<string>('getComputedStyle(document.body).margin');
          log(`WIDTH ${id} ${w}px overflow=${over} root=${root} name=${nm} cw=${cw} bm=${bm}`);
          await resize(EYE_SIZE[0], EYE_SIZE[1]);
        }
        // `differs`: the screen is shot but it is not what the protocol names, so the state does not count as reached.
        rows.set(id, o.differs === undefined ? { files, reached: true, note: o.note ?? '' } : { files, reached: false, note: `product differs: ${o.differs}` });
        log(`SHOT ${id}`);
        return true;
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        log(`MISS ${id}: ${why}`);
        log(`PAGE ${(await text()).replace(/\s+/g, ' ').slice(0, 700)}`);
        log(`HOOKS ${await hooks()}`);
        try { await grab(`fail-${id}.png`); } catch { /* the log has the text */ }
        rows.set(id, { files: [], reached: false, note: why.replace(/\|/g, '/').slice(0, 200) });
        if (size[0] !== EYE_SIZE[0] || size[1] !== EYE_SIZE[1]) await resize(EYE_SIZE[0], EYE_SIZE[1]).catch(() => undefined);
        return false;
      }
    };
    const part = async (name: string, f: () => Promise<void>) => {
      if (only.length && !only.includes(name)) return;
      log(`PART ${name}`);
      try { await f(); } catch (e) { log(`PART-FAIL ${name}: ${e instanceof Error ? e.stack : e}`); log(`HOOKS ${await hooks()}`); }
    };

    // ---- An empty profile ----------------------------------------------------------------------------------------
    await part('s0', async () => {
      await step('I-PRJ-01-first-empty', () => see('first run', 20_000, '[data-t="msg-empty"]', 'No projects yet', 'New project'), { narrow: true });
      await step('I-PRJ-07-priority-empty', async () => { await click('[data-t="change-priority"]', '', 4000); await see('priority empty', 10_000, '[data-t="priority-empty"]', 'No projects to order'); },);
      if (await has('[data-t="priority-close"]')) await click('[data-t="priority-close"]');
    });

    // ---- the main seed -----------------------------------------------------------------------------------------------------
    const { seeded, nodes, stock, places, blueprints, jobs } = await world.seedS1();
    const skills: Record<string, Array<[number, number]>> = {};
    const full: Array<[number, number]> = [[3380, 5], [3388, 5], [3387, 5], [24625, 4], [45746, 4], [45748, 4], [45749, 3], [3406, 5], [22242, 4], [3400, 5], [3402, 5]];
    skills[PILOTS[0]!] = full;
    skills[PILOTS[1]!] = full.filter(([s]) => ![45746, 45748, 45749].includes(s));
    skills[PILOTS[2]!] = [[3380, 3], [3387, 2]];
    const unpricedBuilt = nodes.filter(n => n.kind === 'manufacturing' && n.typeId !== AVATAR).slice(0, 3).map(n => n.typeId);
    // The host reads the hub table at most every 15 minutes, so the types of the step-0 plans (s0-types.json, written by the step0plan prepass) are priced in the first table.
    const s0File = path.resolve(__dirname, '..', '..', 'tools', 'industry-eye', 's0-types.json');
    const s0Types: number[] = fs.existsSync(s0File) ? JSON.parse(fs.readFileSync(s0File, 'utf8')) : [];
    // The blueprint ids price the reaction formulas.
    const s1Prices = { hubTypes: [...new Set([...seeded.types, ...(seeded.a?.jobs.map(j => j.blueprintTypeId) ?? []), ...s0Types])], unpriced: [...seeded.types.slice(-2), ...unpricedBuilt] };
    await eye({ skills, ...s1Prices });
    await reload();

    // ---- no Assets plugin, before the fake one is opened -----------------------------------------------------
    await part('noassets', async () => {
      await step('I-STK-04-no-assets', async () => { await newProject(); await pickTarget('Avatar', AVATAR); for (const n of [2, 3, 4]) await next(n); await see('no assets', 60_000, '', 'Assets is not available to Industry'); });
      if (await has('[data-t="cancel"]')) await click('[data-t="cancel"]');
    });
    if ((await host.open(assetsDir, rect)) === null) return finish(false, 'the fake Assets plugin did not load');
    await assetsDo(`window.__data = ${J({ stock, places, blueprints, jobs })}; 1`);
    await reload();

    // ---- project lists ------------------------------------------------------------------------------------------------
    await part('lists', async () => {
      // The seed has two active projects; for this one state both are paused (through the plugin's own store), then resumed.
      const setActive = async (status: string) => {
        await page(`(async () => { const { Store } = await import('./store/store.js'); const s = await Store.open(window.eveCyno.storage); for (const id of ${J([seeded.ids.A, seeded.ids.B])}) await s.setStatus(id, ${J(status)}); return 1; })()`);
        await reload();
      };
      await step('I-PRJ-02-no-active', async () => { await setActive('paused'); await tab('active'); await see('no active', 30_000, '[data-t="open-planned"]', 'No active projects'); });
      await setActive('active');
      await step('I-PRJ-03-planned', async () => { await tab('planned'); await see('planned', 30_000, '[data-t="project-card"]', 'Planned', 'Paused'); }, { narrow: true });
      await step('I-PRJ-05-done-many', async () => { await tab('done'); await see('done', 30_000, '[data-t="project-card"]', 'Delivered', 'Done (manual)'); });
      await step('I-PRJ-06-priority', async () => { await tab('planned'); await click('[data-t="change-priority"]'); await see('priority', 10_000, '[data-t="priority-editor"]', 'Capital Construction Parts'); });
      if (await has('[data-t="priority-cancel"]')) await click('[data-t="priority-cancel"]');
      const cardB = `[data-t="project-card"][data-id="${seeded.ids.B}"]`;
      await step('I-PRJ-08-paused', async () => { await tab('planned'); await click(`${cardB} [data-t="project-pause"]`); await see('B paused', 15_000, `${cardB} [data-t="card-state"][data-s="paused"]`, 'Paused'); await see('B resume', 15_000, `${cardB} [data-t="project-resume"]`); });
      await home(); await click('[data-t="tab-planned"]');
      await click(`${cardB} [data-t="project-resume"]`, '', 5000).catch(e => log(`NOTE resume: ${e.message}`));
      await step('I-PRJ-09-delete', async () => { await tab('done'); await click('[data-t="project-delete"]'); await see('delete dialog', 10_000, '[data-t="delete-confirm"]', 'Delete'); });
      if (await has('[data-t="delete-cancel"]')) await click('[data-t="delete-cancel"]');
    });

    // ---- tracking: link jobs through the UI ask ------------------------------------------------------------------------
    await part('tracking', async () => {
      // On the Build page the ask sits in its step's row; a step with no row there is asked from the Jobs view's dialog.
      await step('I-TRK-01-job-ask', async () => {
        await openProject('Avatar');
        const onBuild = await waitFor('the ask on Build', 20_000, () => has('[data-t="job-ask"]')).then(() => true, () => false);
        if (!onBuild) { await click('[data-t="proj-nav-jobs"]'); await click('[data-t="job-ask"]', 'Link to a step', 30_000); }
        await see('job ask', 30_000, onBuild ? '[data-t="job-ask"]' : '[data-t="ask-dialog"]', onBuild ? 'your job' : '');
      }, { narrow: true, scroll: '[data-t="job-ask"], [data-t="ask-dialog"]' });
      let linked = 0;
      for (let i = 0; i < 12; i++) {
        try { await click('[data-t="job-confirm"]', '', 4000); linked++; await sleep(500); } catch { break; }
      }
      log(`LINKED ${linked} jobs`);
      await step('I-TRK-02-steps', async () => { await openProject('Avatar', 'build'); await see('steps', 60_000, '[data-t="step-row"]'); await waitFor('the steps in the order Deliver, Start, Haul, Buy, Blocked', 30_000, async () => (await q<boolean>(`(() => { const order = ['deliver', 'start', 'haul', 'buy', 'blocked']; const g = [...document.querySelectorAll('[data-t="step-row"]')].map(r => order.indexOf(r.getAttribute('data-group'))); return new Set(g).size > 1 && g.every((v, i) => v >= 0 && (i === 0 || v >= g[i - 1])); })()`)) === true); }, { narrow: true });
      await step('I-PRJ-04-active', async () => { await tab('active'); await see('running', 60_000, '[data-t="card-next"]', 'Avatar', 'Running'); }, { narrow: true });
      await step('I-TRK-03-today', async () => { await tab('active'); await see('today', 60_000, '[data-t="today-panel"]', 'Today, across projects'); }, { scroll: '[data-t="today-panel"]' });
      const jobsTab = async () => { await openProject('Avatar', 'jobs'); await click('[data-t="view-tab"][data-id="jobs"]'); };
      await step('I-TRK-04-jobs', async () => { await jobsTab(); await see('jobs', 60_000, '[data-t="job-row"]', '3 min'); }, { narrow: true });
      await step('I-TRK-05-unmatched', async () => { await jobsTab(); await see('unmatched', 60_000, '[data-t="job-unmatched"]'); }, { scroll: '[data-t="job-unmatched"]' });
      await step('I-TRK-07-open-work', async () => { await openProject('Avatar', 'tree'); await click('[data-t="filter-chip"], [data-t="scope-toggle"] button', 'open work'); await see('open work', 60_000, '[data-t="tree-row"]'); await waitFor('the Only open work chip pressed', 10_000, async () => (await q<string>(`document.querySelector('[data-t="filter-chip"][aria-pressed="true"]').textContent`)) === 'Only open work'); });
    });

    // ---- schedule ------------------------------------------------------------------------------------------------------
    await part('schedule', async () => {
      const view = async (v: string) => { await openProject('Avatar', 'jobs'); await click(`[data-t="view-tab"][data-id="${v}"]`); };
      await step('I-SCH-01-slots', async () => { await view('slots'); await see('slots', 60_000, '[data-t="slot-row"]'); }, { narrow: true, vnarrow: true });
      await step('I-SCH-06-timeline', async () => { await view('timeline'); await sleep(2000); await see('timeline', 60_000, '[data-t="tl-row"]'); await waitFor('a job under one day (its bar starts and ends on the same date)', 30_000, async () => (await q<boolean>(`[...document.querySelectorAll('[data-t="tl-row"] [data-t="slack"] span:first-child')].some(s => /^(\\w+ \\d+) to \\1$/.test(s.textContent))`)) === true); log(`PROBE timeline ${await inner('[data-t="finish-estimate"], [data-t="critical-path"], [data-t="slack-note"]')}`); }, { narrow: true });
      await step('I-SCH-03-assist', async () => { await view('assist'); await see('assist', 150_000, '[data-t="assist-list"], [data-t="assist-finish"], [data-t="unplaced-list"]'); await sleep(3000); log(`PROBE assist ${await inner('[data-t="assist-finish"]')}`); }, { narrow: true });
      // A job is unplaced only when no pooled pilot has its skills, so for this state nobody has the reaction skills.
      // ESI answers live 5 s in the fake, so wait past that before the reload reads them again.
      const noReactions = Object.fromEntries(Object.entries(skills).map(([c, rows]) => [c, rows.filter(([id]) => ![45746, 45748, 45749].includes(id))]));
      await eye({ skills: noReactions });
      await sleep(6000);
      await reload();
      await step('I-SCH-04-assist-skill', async () => { await view('assist'); await see('assist skill', 150_000, '[data-t="unplaced-list"]', 'skill'); }, { scroll: '[data-t="unplaced-list"]' });
      await eye({ skills });
      await sleep(6000);
      await reload();
    });

    // ---- materials and prices of a project -----------------------------------------------------------------------------
    await part('materials', async () => {
      await step('I-STK-05-materials', async () => { await openProject('Avatar', 'materials'); await see('materials', 90_000, '[data-t="mat-row"]', 'Set aside for'); }, { narrow: true, vnarrow: true });
      await step('I-STK-07-haul', async () => { await openProject('Avatar', 'materials'); await see('haul', 90_000, '[data-t="section-move"]'); }, { scroll: '[data-t="section-move"]' });
      await step('I-STK-08-multibuy', async () => { await openProject('Avatar', 'materials'); await click('[data-t="copy-multibuy"]', '', 60_000); await see('multibuy', 10_000, '[data-t="toast"], [data-t="copy-fallback"]'); }, { scroll: '[data-t="section-buy"]' });
      await step('I-STK-06-shortfall', async () => { await openProject('Capital Construction Parts', 'materials'); await see('shortfall', 90_000, '[data-t="shortfall-warn"]'); }, { scroll: '[data-t="shortfall-warn"]' });
      await step('I-BOB-07-prices-page', async () => { await openProject('Avatar', 'prices'); await see('project prices', 90_000, '[data-t="price-search"]'); await sleep(2000); }, { narrow: true });
      await step('I-NEW-08-tree-large', async () => { await openProject('Avatar', 'tree'); await see('large tree', 90_000, '[data-t="large-tree-note"]', 'rows are drawn at a time'); }, { narrow: true, vnarrow: true });
    });

    // ---- price and stock failures in the wizard ------------------------------------------------------------------------
    await part('degraded', async () => {
      const toStep = async (n: number) => { await newProject(); await pickTarget('Avatar', AVATAR); for (let s = 2; s <= n; s++) await next(s); };
      await step('I-BOB-02-price-loading', async () => { await eye({ delayMs: 8_000, delayPath: '/markets/10000002/orders/' }); await reload(); await toStep(6); await see('price progress', 90_000, '[data-t="price-progress"]', 'read from the order book'); });
      await eye({ delayMs: 0, delayPath: '' });
      await step('I-BOB-06-market-down', async () => { await eye({ market: 'down' }); await reload(); await toStep(6); await see('market down', 60_000, '[data-t="hub-failed"]', 'Hub prices not read', 'prices could not be read'); });
      await eye({ market: 'ok' });
      await step('I-STK-02-stock-loading', async () => { await assetsDo(`window.__mode = 'slow'; 1`); await reload(); await toStep(3); await click('[data-t="next"]', '', 90_000); await see('stock loading', 5000, '[data-t="step-body"][data-id="4"] [data-t="msg-loading"]'); });
      await step('I-STK-03-sharing-off', async () => { await assetsDo(`window.__mode = 'off'; 1`); await reload(); await toStep(4); await see('sharing off', 60_000, '[data-t="stock-state"]', 'Sharing is off in Assets'); });
      await step('I-TRK-06-jobs-error', async () => { await assetsDo(`window.__mode = 'jobsfail'; 1`); await reload(); await openProject('Avatar', 'jobs'); await click('[data-t="view-tab"][data-id="jobs"]'); await see('jobs error', 60_000, '[data-t="msg-error"]', 'Jobs could not be read'); });
      await assetsDo(`window.__mode = 'ok'; 1`);
    });

    // ---- the wizard ----------------------------------------------------------------------------------------------------
    await part('wizard', async () => {
      // without the Marketplace shot (below) the shim has no order-book file (`depthFile`), so the plan reads ~150 order books one by one; the plugin drops each one after its Expires, so they must outlive the read
      await eye({ ordersTtl: 300 });
      await reload();
      // The Marketplace shot (scripts/market-shots.sh sets EVECYNO_EYE_SHOT=1) wants a stored market, so that the plan shows no "No market is set" hint (Jita is the default hub, a pick of it stores nothing, so Amarr), and every item priced.
      if (process.env.EVECYNO_EYE_SHOT === '1') {
        // every item has an order book, so no cost cell stays "-"; the books come from the public file, as players get them
        await eye({ unpriced: [], depthFile: 'ok' });
        await reload();
        // The Prices tab picker is read-only, so Amarr is stored through the plugin's own store (Projects > Defaults sets it in the product).
        await page(`(async () => { const { Store } = await import('./store/store.js'); const s = await Store.open(window.eveCyno.storage); await s.setMarket({ v: 1, kind: 'hub', hub: 'amarr' }); return 1; })()`);
        await reload();
        await sleep(1500);
      }
      // The loading skeleton is gone before a shot can be taken (a shot takes both schemes), and the fakes cannot hold the engine back.
      drop('I-NEW-01-engine-loading');
      rows.set('I-NEW-01-engine-loading', { files: [], reached: false, note: 'not reached: the engine loads faster than a shot takes, so only the loaded wizard can be captured' });
      await step('I-NEW-02-what', async () => { await newProject(); await pickTarget('Avatar', AVATAR); await see('what', 30_000, '[data-t="target-row"][aria-selected="true"]', 'What do you want to build', 'Avatar'); }, { narrow: true, vnarrow: true });
      await step('I-NEW-03-where', async () => { await next(2); await see('where', 120_000, '[data-t="facility-pick"]', 'Where do you build', 'Fixture Sotiyo'); await sleep(1500); }, { narrow: true });
      await step('I-NEW-04-blueprints', async () => { await next(3); await see('blueprints', 90_000, '[data-t="bp-row"]', 'not in your assets'); });
      await step('I-STK-01-stock-step', async () => { await next(4); await see('stock', 90_000, '[data-t="stock-place"]', 'Fixture Sotiyo'); await sleep(1000); }, { narrow: true });
      await step('I-BOB-01-plan', async () => { await next(5); await next(6); await see('plan', 120_000, '[data-t="decision-row"]'); await sleep(5000);
        // The shot waits for the whole order book read: no progress line, no estimate chip, no unread cost cell.
        if (process.env.EVECYNO_EYE_SHOT === '1') await waitFor('every price read', 900_000, async () => !(await has('[data-t="price-progress"]')) && !(await has('[data-t="estimate-chip"]')));
      }, { narrow: true, vnarrow: true });
      await step('I-BOB-04-basis-age', async () => { await see('read-only market', 60_000, '[data-t="my-market-mount"][data-id="draft-build"]', 'Change in Assumptions'); await see('age', 480_000, '[data-t="price-age"]'); await waitFor('price read ended', 480_000, async () => !(await has('[data-t="price-progress"]'))); { const tb = (await inner('[data-t="total-buy"]')).replace(/\s+/g, ' ').trim(); const yp = String(await q<string | null>(`document.querySelector('[data-t="you-pay"] .in-n')?.textContent ?? null`)); probes.push('', `I-BOB-04 You pay "${yp}", total-buy "${tb.slice(0, 80)}"`); if (/\d/.test(tb) && !/—/.test(tb) && !/\d/.test(yp)) fail('I-BOB-04: the prices are read and Build or buy has a total, but You pay shows no figure'); } probes.push('', `I-BOB-04 price-age (F5): ${await inner('[data-t="price-age"]')}`, `I-BOB-04 My market (T12b, read-only): ${await inner('[data-t="my-market-ro"]')} | ${await inner('[data-t="my-market-hint"]')}; picker select present: ${await has('select[data-t="my-market"]')}`); }, { scroll: '[data-t="my-market-mount"]', note: 'T12b made the picker read-only; the basis select is gone since IND-REVIEW F9, the plan is priced at hub sell' });
      if (process.env.EVECYNO_EYE_SHOT === '1') {
        drop('I-BOB-03-unpriced');
        rows.set('I-BOB-03-unpriced', { files: [], reached: false, note: 'not reached: the Marketplace shot prices every item; the walk without it has this state' });
      } else await step('I-BOB-03-unpriced', async () => {
        // the line sits under an item row, so every closed group is opened first
        for (let i = 0; i < 12 && await has('[data-t="group-expand"][aria-expanded="false"]'); i++) { await click('[data-t="group-expand"][aria-expanded="false"]'); await sleep(500); }
        await see('unpriced', 60_000, '[data-t="noprice-line"]');
      }, { scroll: '[data-t="noprice-line"]' });
      // The Time view (gantt-open) is gone from the wizard, so that state has no screen to reach.
      drop('I-BOB-05-gantt-split');
      rows.set('I-BOB-05-gantt-split', { files: [], reached: false, note: 'not reached: IND-M1 removed the Time view; the pace controls replace it' });
      await step('I-NEW-09-draft-restored', async () => { await click('[data-t="cancel"]'); await home(); await click('[data-t="new-project"]'); await see('draft', 20_000, '[data-t="draft-restored"]', 'You have a draft', 'Avatar'); });
      if (await has('[data-t="draft-discard"]')) await click('[data-t="draft-discard"]');
      await step('I-NEW-05-who', async () => { await newProject(); await pickTarget('Avatar', AVATAR); await next(2); await next(3); await next(4); await next(5); await see('who', 90_000, '[data-t="pilot-pick"]', 'Fixture'); await sleep(3000); });
      await step('I-NEW-06-review', async () => { await next(6); await next(7); await see('review', 90_000, '[data-t="review-summary"]'); await sleep(2000); }, { narrow: true });
      await step('I-NEW-07-created', async () => { await newProject(); await pickTarget('Rifter', 587); for (const n of [2, 3, 4, 5, 6, 7]) await next(n); await click('[data-t="create"]', '', 90_000); await see('created', 90_000, '[data-t="project-card"]', 'Rifter'); probes.push('', 'I-NEW-07: Create returns to the Projects list, not to the Build page the protocol names; the shot is the Build page opened from that list.'); await openProject('Rifter', 'build'); await sleep(2000); }, { differs: 'Create returns to the Projects list, not to the Build page; the shot is the Build page opened from that list' });
      await eye({ ordersTtl: 5 });
    });

    // ---- facilities ----------------------------------------------------------------------------------------------------
    await part('facilities', async () => {
      await reload();
      const facilities = async () => { await home(); await click('[data-t="nav-facilities"]'); await waitFor('the facility list', 30_000, () => has('[data-t="profile-row"]')); };
      const profile = async (label: string) => { await facilities(); await click('[data-t="profile-row"]', label); await sleep(500); };
      await step('I-FAC-01-list', async () => { await facilities(); await see('list', 30_000, '[data-t="profile-list"]', 'Fixture Sotiyo', 'Fixture Tatara', 'Bare Raitaru', 'Jita'); }, { narrow: true });
      let code = '';
      await step('I-PRJ-10-export', async () => { await profile('Fixture Sotiyo'); await click('[data-t="export-profile"]'); await see('export', 15_000, '[data-t="export-code"]'); code = String(await q<string>(`(() => { const e = document.querySelector('[data-t="export-code"]'); return e.value ?? e.textContent; })()`) ?? ''); }, { scroll: '[data-t="export-panel"]' });
      await step('I-PRJ-11-import', async () => { await facilities(); await click('[data-t="import-open"]'); await setValue('[data-t="import-code"]', code); await click('[data-t="import-preview"]', '', 3000).catch(() => undefined); await see('import', 15_000, '[data-t="import-panel"]', 'Fixture Sotiyo'); }, { scroll: '[data-t="import-panel"]' });
      await step('I-FAC-07-rigs', async () => { await profile('Fixture Sotiyo'); await click('[data-t="rig-slot"] button', 'Change'); await see('rig picker', 15_000, '[data-t="rig-picker"]'); }, { narrow: true, scroll: '[data-t="rig-picker"]' });
      await step('I-FAC-09-npc', async () => { await profile('Jita'); await see('npc', 15_000, '[data-t="station-select"], [data-t="npc-facts"]', 'Jita'); });
      // the protocol's "used-reading" is the Facilities panel that lists structures from the industry jobs Assets reports
      await step('I-SCH-02-slots-loading', async () => { await assetsDo(`window.__mode = 'slow'; 1`); await reload(); await facilities(); await click('[data-t="used-open"]'); if (await has('[data-t="used-allow"]')) await click('[data-t="used-allow"]'); await see('used reading', 5000, '[data-t="used-reading"]'); }, { scroll: '[data-t="used-panel"]' });
      await assetsDo(`window.__mode = 'ok'; 1`);
      const corp = async () => { await reload(); await facilities(); await click('[data-t="corp-import"]'); };
      await step('I-FAC-02-consent', async () => { await corp(); await see('consent', 15_000, '[data-t="corp-prompt"]'); }, { scroll: '[data-t="corp-panel"]' });
      // Allow grants the structure list and keeps the assets scope declined, so later imports still ask for it and read no rigs.
      answer.declined = { esi: ['esi-assets.read_corporation_assets.v1'] };
      if (await has('[data-t="corp-allow"]')) { await realClick('[data-t="corp-allow"]'); await sleep(3000); }
      const allow = async () => {
        const asked = await waitFor('the consent question', 3000, () => has('[data-t="corp-allow"]')).then(() => true, () => false);
        if (asked) await realClick('[data-t="corp-allow"]');
      };
      await step('I-FAC-03-corp-reading', async () => { await eye({ corp: 'ok', delayMs: 15_000, delayPath: '/corporations/' }); await corp(); await allow(); await see('corp reading', 10_000, '[data-t="corp-reading"]'); }, { scroll: '[data-t="corp-panel"]' });
      await eye({ delayMs: 0, delayPath: '' });
      await step('I-FAC-04-corp-list', async () => { await corp(); await allow(); await see('corp list', 30_000, '[data-t="corp-row"]', 'Fixture'); }, { scroll: '[data-t="corp-panel"]' });
      await step('I-FAC-08-rigs-not-given', async () => { await profile('Fixture Athanor'); await see('rigs not given', 8000, '[data-t="rigs-not-given"]'); }, { scroll: '[data-t="rigs-not-given"]' });
      // ESI answers live 5 s in the fake, so wait past that before a changed mode can be seen
      await step('I-FAC-05-corp-failed', async () => { await eye({ corp: 'fail' }); await sleep(6000); await corp(); await allow(); await see('corp failed', 30_000, '[data-t="corp-failed"], [data-t="corp-retry"]'); }, { scroll: '[data-t="corp-panel"]' });
      await step('I-FAC-06-corp-none', async () => { await eye({ corp: 'npc' }); await sleep(6000); await corp(); await allow(); await see('corp none', 30_000, '[data-t="corp-none"], [data-t="corp-npc"]'); }, { scroll: '[data-t="corp-panel"]' });
      await eye({ corp: 'ok' });
      // change a facility of A (remove the Sotiyo rig), then open A: the plan no longer matches
      await step('I-TRK-08-replan', async () => {
        await profile('Fixture Sotiyo');
        await click('[data-t="rig-remove"]');
        if (await has('[data-t="rig-remove-yes"]')) await click('[data-t="rig-remove-yes"]');
        await sleep(2000);
        await openProject('Avatar', 'build');
        await see('replan', 60_000, '[data-t="replan-prompt"]', 'no longer matches');
      }, { scroll: '[data-t="replan-prompt"]' });
    });

    // ---- My market -----------------------------------------------------------------------------------------------------
    await part('market', async () => {
      await reload();
      await step('I-IR-01-prices-no-product', async () => { await home(); await click('[data-t="nav-prices"]'); await see('the My market picker without a product', 60_000, 'select[data-t="my-market"]'); probes.push('', `I-IR-01 My market (picker back on the Prices tab, fb7b901f7): picker select present: ${await has('select[data-t="my-market"]')}; read-only value present: ${await has('[data-t="my-market-ro"]')}`); }, { vnarrow: true });
      await step('I-BOB-08-my-market', async () => {
        // The Prices tab no longer picks; a structure Home is picked in the wizard's Assumptions (Home market, Change).
        await newProject(); await pickTarget('Rifter', 587);
        for (const n of [2, 3, 4, 5, 6]) await next(n);
        await see('plan', 120_000, '[data-t="decision-row"]');
        await see('setup line', 60_000, '[data-t="setup-line"]');
        // The drawer opens from the prices row; typing a name in the Home structure field opens the bound picker.
        if (!(await has('[data-t="assume-drawer"]'))) await click('[data-t="assume-open"]', '', 30_000);
        await waitFor('the drawer', 30_000, () => has('[data-t="assume-drawer"]'));
        if (!(await has('[data-t="assume-home-picker"] select[data-t="my-market"]'))) await setValue('[data-t="home-structure"]', 'Sotiyo', 'change');
        await waitFor('the bound picker', 60_000, () => has('[data-t="assume-home-picker"] select[data-t="my-market"]'));
        const options = await q<string>(`[...document.querySelectorAll('[data-t="assume-home-picker"] [data-t="my-market"] option')].map(o => o.value + '=' + o.textContent).join(' | ')`);
        log(`MARKET options ${options}`);
        await q<boolean>(`(() => { const s = document.querySelector('[data-t="assume-home-picker"] [data-t="my-market"]'); const o = [...s.options].find(o => /structure/i.test(o.textContent)); if (!o) return false; s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        await sleep(1000);
        await see('structure market', 20_000, '[data-t="mm-structure-pick"], [data-t="mm-state"]');
      }, { scroll: '[data-t="assume-home-picker"]', note: 'T12b: the old Prices-tab pick no longer exists; the structure pick is the bound picker in the Assumptions drawer (IND-M1)' });
      if (await has('[data-t="cancel"]')) await click('[data-t="cancel"]');
    });

    // ---- a Rifter plan with the market picker, then its Review --------------------------------------------------
    await part('rifter', async () => {
      // The live plugin loads the store once and never syncs with another Store instance, so clear the stored market (any market, set by an earlier part or run) before the reload() that starts it.
      const clearedAtStart = await page<string>(`(async () => { const { Store } = await import('./store/store.js'); const s = await Store.open(window.eveCyno.storage); const had = JSON.stringify(s.getMarket()); await s.clearMarket(); return had + ' -> ' + JSON.stringify(s.getMarket()); })()`);
      log(`IR03 stored market cleared before the reload: ${clearedAtStart}`);
      await reload();
      await eye({ hubPct: { amarr: 80 } });
      const openHome = async () => { if (!(await has('[data-t="assume-drawer"]'))) await click('[data-t="assume-open"]', '', 30_000); if (!(await has('[data-t="assume-home-picker"] select[data-t="my-market"]'))) await setValue('[data-t="home-structure"]', 'Amarr', 'change'); await waitFor('the bound picker', 60_000, () => has('[data-t="assume-home-picker"] select[data-t="my-market"]')); };
      const pickAmarr = () => q<boolean>(`(() => { const s = document.querySelector('[data-t="assume-home-picker"] select[data-t="my-market"]'); const o = [...s.options].find(o => /Amarr/i.test(o.textContent)); if (!o) return false; s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
      const T = async (sel: string) => String(await q<string>(`[...document.querySelectorAll(${J(sel)})].map(n => n.textContent.trim()).join(' | ')`) ?? '');
      await step('I-IR-02-rifter-plan', async () => {
        await newProject(); await pickTarget('Rifter', 587);
        for (const n of [2, 3, 4, 5, 6]) await next(n);
        await see('plan', 120_000, '[data-t="decision-row"]');
        await see('read-only market', 60_000, '[data-t="my-market-mount"][data-id="draft-build"]', 'Change in Assumptions');
        await sleep(3000);
        const hasSelect = await has('select[data-t="my-market"]');
        probes.push('', `I-IR-02 My market (T12b, read-only): ${await T('[data-t="my-market-ro"]')} | ${await T('[data-t="my-market-hint"]')}; picker select in the mount: ${hasSelect}`, `I-IR-02 price-age (F5): ${await T('[data-t="price-age"]')}`);
        if (hasSelect) throw new Error('T12b: the Build or buy My market mount still has a picker select');
      }, { narrow: true, vnarrow: true, scroll: '[data-t="my-market-mount"]', note: 'T12b: read-only; the DOM-order check (F8) of the old picker is gone with it' });
      await step('I-IR-03-rifter-trio', async () => {
        const snap = async (tag: string) => {
          const o = { cbm: await T('[data-t="cost-buy-m"]'), tm: await T('[data-t="total-market"]'), tb: await T('[data-t="total-buy"]'), age: await T('[data-t="price-age"]'), planState: await T('[data-t="plan-state"]'), loading: await has('[data-t="msg-loading"]') };
          log(`IR03 ${tag}: ${J(o)}`);
          return o;
        };
        await see('B cost', 60_000, '[data-t="cost-buy-b"]');
        await q<boolean>(`(() => { const r = document.querySelector('[data-t="decision-row"]'); window.__row0 = r; return !!r; })()`);
        // The part cleared the stored market before its reload(), so the live control starts without one; a picker that already names Amarr would make the pick below a no-op.
        await openHome();
        const pre = await q<string>(`(() => { const s = document.querySelector('[data-t="assume-home-picker"] select[data-t="my-market"]'); const o = s && s.options[s.selectedIndex]; return o ? o.textContent.trim() : ''; })()`);
        log(`IR03 picker before the pick: "${pre}"`);
        if (/Amarr/i.test(String(pre))) throw new Error(`I-IR-03: the picker already shows Amarr ("${pre}") before the pick, so the pick would change nothing`);
        const before = await snap('before');
        if ((await pickAmarr()) !== true) throw new Error('no Amarr option in My market (Build or buy)');
        await sleep(1500);
        await see('M cost', 120_000, '[data-t="cost-buy-m"]');
        await see('market total', 120_000, '[data-t="total-market"]');
        await waitFor('the read-only market names Amarr', 20_000, async () => /Amarr/i.test(await T('[data-t="my-market-ro"]')));
        log('IR03 waiting for M to leave its reading state');
        await waitFor('M has left its reading state', 20_000, async () => { const d = await q<string | null>(`document.querySelector('[data-t="cost-buy-m"]')?.getAttribute('data-s') ?? null`); const t = await T('[data-t="cost-buy-m"]'); return d !== 'estimate' && !/…|reading/i.test(t); });
        const mS = await q<string | null>(`document.querySelector('[data-t="cost-buy-m"]')?.getAttribute('data-s') ?? null`);
        const mT = await T('[data-t="cost-buy-m"]');
        log(`IR03 M after the wait: data-s=${mS} text=${mT}`);
        if (mS === 'estimate' || /…|reading/i.test(mT)) throw new Error(`I-IR-03: M still reading after the wait (data-s=${mS}, text "${mT}")`);
        if (mS === 'off' && !/^M?\s*—$/.test(mT.trim())) throw new Error(`I-IR-03: M is off with text "${mT}"`);
        if (/^M?\s*—$/.test(mT.trim()) && mS !== 'off') throw new Error(`I-IR-03: M shows a dash with data-s=${mS}; a dash is accepted only when no orders are found there ("off")`);
        await sleep(2000);
        const after = await snap('after');
        const same = await q<boolean>(`!!window.__row0 && window.__row0.isConnected`);
        log(`IR03 first decision-row node kept after the pick (no re-plan redraw): ${same}; total-buy unchanged: ${before.tb === after.tb}`);
        probes.push('', `I-IR-03 (F9) before: ${J(before)}`, `I-IR-03 (F9) after: ${J(after)}; total-buy unchanged ${before.tb === after.tb}; decision-row node kept ${same} (px-legend is Review-only: the S, B, M legend sits under the Review buy table, see I-IR-04)`);
        if (before.tb !== after.tb) probes.push(`I-IR-03 FINDING: total-buy changed on a Home pick (${before.tb} -> ${after.tb})`);
      }, { vnarrow: true, scroll: '[data-t="cost-buy-m"]' });
      await step('I-IR-04-rifter-review', async () => {
        await next(7);
        await see('review', 90_000, '[data-t="review-summary"]', 'Price (S · B · M)');
        await see('basis line', 30_000, '[data-t="price-basis-line"]');
        await see('legend', 30_000, '[data-t="px-legend"]', 'S ', ' B ', ' M ');
        probes.push('', `I-IR-04 px-legend: ${await T('[data-t="px-legend"]')}`);
        await sleep(2000);
        probes.push('', `I-IR-04 basis line: ${await T('[data-t="price-basis-line"]')}; head text has "Price (S · B · M)"`);
        log(`IR04 basis line: ${await T('[data-t="price-basis-line"]')}`);
      }, { narrow: true, vnarrow: true });
      if (await has('[data-t="cancel"]')) await click('[data-t="cancel"]');
      // Later parts expect no stored market: clear it through the plugin's own store (the Amarr pick above stored one).
      const cleared = await page<string>(`(async () => { const { Store } = await import('./store/store.js'); const s = await Store.open(window.eveCyno.storage); const had = JSON.stringify(s.getMarket()); await s.clearMarket(); return had + ' -> ' + JSON.stringify(s.getMarket()); })()`);
      log(`IR market cleared: ${cleared}`);
      await eye({ hubPct: { amarr: 100 } });
      await reload();
    });

    // ---- Part 1: the numbers of the plans, Home, slots per pilot, the hauling form, the read-only market -------
    // ---- four screenshots: the drawer (1280 and 2480 wide), four pilots side by side, You pay with "Not priced" ------------
    if (OWNER4) await part('owner4', async () => {
      // Full industry skills for all four, so each has ten manufacturing slots.
      await eye({ skills: Object.fromEntries(PILOTS.map(c => [c, full])), ordersTtl: 600 });
      // The seeded projects would hold the slots and the stock of the one shown here.
      await page(`(async () => { const { Store } = await import('./store/store.js'); const s = await Store.open(window.eveCyno.storage); for (const id of ${J(Object.values(seeded.ids))}) await s.setStatus(id, 'archived'); return 1; })()`);
      const price = async (unpriced: number[]) => {
        await eye({ hubTypes: s1Prices.hubTypes, unpriced });
        datasetSkewMs += 3 * 3_600_000; // the host reads the hub table at most once per table period
        await sleep(6000);
        await reload();
      };
      const toPlan = async () => {
        await newProject(); await pickTarget('Avatar', AVATAR);
        for (const n of [2, 3, 4, 5, 6]) await next(n);
        await see('plan', 150_000, '[data-t="decision-row"]');
        await waitFor('every price read', 600_000, async () => !(await has('[data-t="price-progress"]')) && !(await has('[data-t="msg-loading"]')));
        await sleep(3000);
      };
      const youPay = async (file: string) => {
        await scrollTo('[data-t="you-pay"]'); await sleep(500);
        await grab(file);
        log(`OWNER4 ${file} you-pay "${await inner('[data-t="you-pay"]')}"`);
      };

      // A bought mineral has no sell order: the total is a dash and the tile says why.
      await price([37, 38]);
      await step('I-OWN-04-not-priced', async () => {
        await toPlan(); await youPay('4-you-pay-not-priced.png');
        // A second draw of the tiles (the Split button), to tell a late redraw from a missing reason.
        await sleep(15_000);
        for (let i = 0; i < 2; i++) { await click('[data-t="pay-split"]', '', 30_000); await sleep(500); }
        await youPay('4b-you-pay-redrawn.png');
      });

      await price([]);
      await step('I-OWN-01-drawer', async () => {
        await toPlan();
        await youPay('0-you-pay-priced.png');
        await scrollTo('');
        await click('[data-t="assume-open"]', '', 30_000);
        await waitFor('the drawer', 30_000, () => has('[data-t="assume-drawer"]'));
        await sleep(1000);
        await drawerBody('I-OWN-01');
        await grab('1-drawer-1280.png');
        await resize(2480, 1300); await sleep(1500);
        await drawerBody('I-OWN-02');
        await grab('2-drawer-2480.png');
        await resize(EYE_SIZE[0], EYE_SIZE[1]);
        await click('[data-t="drawer-close"]', '', 30_000);
      });

      await step('I-OWN-03-side-by-side', async () => {
        // No running job, so the four pilots' slots are free for the new project's own jobs.
        await assetsDo(`window.__data = ${J({ stock, places, blueprints, jobs: [] })}; 1`);
        await reload(); await toPlan();
        await next(7); await see('review', 150_000, '[data-t="review-summary"]');
        await sleep(2000); await resize(1280, 1300); await sleep(1500); await grab('3-review.png');
        // The slot lane and the start list of the Review show which pilot installs how many jobs of one item.
        for (const by of ['pilot', 'item']) {
          await click(`[data-t="slots-by-${by}"]`, '', 30_000);
          await sleep(500); await scrollTo('[data-t="time-lane"]'); await sleep(1000);
          await grab(`3-side-by-side-by-${by}.png`);
        }
        await scrollTo(''); await resize(EYE_SIZE[0], EYE_SIZE[1]);
        await click('[data-t="create"]', '', 90_000);
        await see('created', 90_000, '[data-t="project-card"]', 'Avatar');
        for (const v of ['jobs', 'assist', 'slots', 'timeline']) {
          // The seeded Avatar projects are archived but keep their cards: open the one that is not seeded.
          await home();
          await waitFor('the new Avatar card', 30_000, async () => {
            for (const t of ['active', 'planned']) {
              await click(`[data-t="tab-${t}"]`);
              await sleep(200);
              if (await q<boolean>(`(() => { const old = ${J(Object.values(seeded.ids))}; const e = [...document.querySelectorAll('[data-t="project-card"]')].find(c => !old.includes(c.dataset.id) && c.querySelector('[data-t="card-title"]')?.textContent.trim() === 'Avatar'); if (!e) return false; e.querySelector('[data-t="card-title"]').click(); return true; })()`)) return true;
            }
            return false;
          });
          await waitFor('the new Avatar page', 30_000, () => has('[data-t="proj-nav"]'));
          await click('[data-t="proj-nav-jobs"]');
          await sleep(500);
          await click(`[data-t="view-tab"][data-id="${v}"]`);
          if (v === 'slots') await see(v, 90_000, '[data-t="slot-row"]');
          if (v === 'timeline') await see(v, 90_000, '[data-t="tl-row"]');
          await sleep(8000);
          await resize(1280, 1300); await sleep(1500);
          await grab(`3-${v}.png`);
          await resize(EYE_SIZE[0], EYE_SIZE[1]);
        }
      });
    });

    await part('step0plan', async () => {
      const T = async (sel: string) => String(await q<string>(`[...document.querySelectorAll(${J(sel)})].map(n => n.textContent.trim()).join(' | ')`) ?? '');
      const flat = (t: string) => t.replace(/\s+/g, ' ').trim();
      const defaultsOf = (d: object) => page<string>(`(async () => { const { Store } = await import('./store/store.js'); const s = await Store.open(window.eveCyno.storage); await s.setSettings({ ...s.getSettings(), defaults: ${J(d)} }); return JSON.stringify(s.getSettings().defaults); })()`);
      const readStore = () => page<string>(`(async () => { const { Store } = await import('./store/store.js'); const s = await Store.open(window.eveCyno.storage); return JSON.stringify({ market: s.getMarket(), defaults: s.getSettings().defaults ?? null }); })()`);
      const planNote = (tag: string) => q<string>(`(() => {
        // The drawn plan is the last engine answer whose job count is the one the Review line shows ("N jobs, M steps"); the last decided call can be a cap what-if.
        const shown = Number(/(\\d+) jobs/.exec(document.querySelector('[data-t="plan-state"]')?.textContent ?? '')?.[1] ?? NaN);
        const P = (window.__plans || []).filter(p => p.jobs.length === shown); const x = P[P.length - 1]; if (!x) return JSON.stringify({ note: ${J(`${tag}: no engine answer with the drawn`)} + ' ' + shown + ' jobs (' + (window.__plans || []).length + ' answers seen)', longest: null, perRun: 0 });
        const act = { 1: 'manufacturing', 3: 'science', 4: 'science', 5: 'science', 8: 'science', 11: 'reactions' };
        const by = {}; let longest = 0, perRun = 0, invention = 0, copy = 0;
        for (const j of x.jobs) {
          const id = String(j.characterId ?? 'none'); const k = act[j.activity] ?? 'other';
          const st = j.start ?? j.startAt ?? 0, en = j.end ?? j.endAt ?? 0;
          const b = (by[id] = by[id] || { jobs: 0, ev: { manufacturing: [], science: [], reactions: [], other: [] } });
          b.jobs++; b.ev[k].push([st, 1], [en, -1]);
          const sec = j.seconds ?? (en - st); if (sec > longest) { longest = sec; perRun = sec / Math.max(1, j.runs ?? 1); }
          if (j.activity === 8) invention++; if (j.activity === 5) copy++;
        }
        const peak = (ev) => { ev.sort((a, c) => a[0] - c[0] || a[1] - c[1]); let n = 0, m = 0; for (const [, d] of ev) { n += d; m = Math.max(m, n); } return m; };
        const per = Object.entries(by).map(([id, b]) => id + ': ' + b.jobs + ' jobs, peak mfg ' + peak(b.ev.manufacturing) + ' sci ' + peak(b.ev.science) + ' rea ' + peak(b.ev.reactions) + ' of slots ' + JSON.stringify((x.slots || {})[id] ?? null)).join('; ');
        return JSON.stringify({ longest, perRun, note: ${J(tag)} + ': jobs ' + x.jobs.length + ', longest job ' + longest + ' s (one run ' + Math.round(perRun) + ' s), invention jobs ' + invention + ', copy jobs ' + copy + '; per pilot ' + per });
      })()`);
      // a job may run one run past the cap, so the longest job is checked against cap + one run's seconds.
      const planOf = async (tag: string, capS?: number) => {
        const r = JSON.parse(String(await planNote(tag))) as { note: string; longest: number | null; perRun: number };
        const note = capS === undefined ? r.note : `${r.note}; cap ${capS} s`;
        log(`S0 ${note}`);
        probes.push('', `I-S0 ${note}`);
        if (capS !== undefined && r.longest !== null && r.longest > capS + r.perRun + 1) finding(`${tag}: the longest job is ${r.longest} s, over the ${capS} s cap plus one run (${Math.round(r.perRun)} s)`);
        return note;
      };
      // The plan the panel draws (see planNote), with its cost totals as strings in hundredths of ISK and its warnings; null when no engine answer has the drawn job count.
      type Drawn = { buy: string | null; fees: string | null; total: string | null; incomplete: boolean | null; warns: { code: string; typeId: string | null; jobId: string | null; node: string | null; detail: string | null }[]; noFee: string[]; indexMap: Record<string, string[]>; jobs: number };
      const drawn = async (): Promise<Drawn | null> => JSON.parse(String(await q<string>(`(() => {
        const shown = Number(/(\\d+) jobs/.exec(document.querySelector('[data-t="plan-state"]')?.textContent ?? '')?.[1] ?? NaN);
        const P = (window.__plans || []).filter(p => p.jobs.length === shown); const x = P[P.length - 1]; if (!x) return 'null';
        return JSON.stringify({ buy: x.buy, fees: x.fees, total: x.total, incomplete: x.incomplete, warns: x.warns, noFee: x.noFee, indexMap: x.indexMap, jobs: x.jobs.length });
      })()`))) as Drawn | null;
      // a replan that failed leaves "could not be re-planned" in the progress host.
      const noReplanError = async (tag: string) => { const t = flat(await T('[data-t="msg-error"]')) + ' ' + flat(await q<string>(`document.body.textContent ?? ''`) ?? ''); const m = /(could not be re-planned|larger than the client takes)/i.exec(t); if (m) finding(`${tag}: Build or buy shows "${m[1]}"`); };
      // The Build or buy total is a number (it is absent when a bought type has no price).
      const totalBuyPriced = async (tag: string) => { for (let i = 0; i < 30 && !/\d/.test(flat(await T('[data-t="total-buy"]'))); i++) await sleep(1500); const t = flat(await T('[data-t="total-buy"]')); if (!/\d/.test(t) || /—/.test(t)) fail(`${tag}: Build or buy total is not priced ("${t.slice(0, 100)}")`); };
      // After the reload the price cells fill from the hub table and the order books (one call each, 250 at once, then 1 per second). The cell state is not on the page, so "no price cell queued or pending" is read as: the Build or buy total has a figure (it is absent while any bought type has no sell price) and no S cell of a decision row reads a dash. Up to `ms`.
      const dashedS = () => q<number>(`[...document.querySelectorAll('[data-t="decision-row"] [data-t="px-sell"]')].filter(n => n.textContent.includes('—')).length`);
      const pricesSettled = async (tag: string, ms = 300_000) => {
        const t0 = Date.now();
        while (Date.now() - t0 < ms && (!/\d/.test(flat(await T('[data-t="total-buy"]'))) || (await dashedS() ?? 0) > 0)) await sleep(1500);
        const waited = Math.round((Date.now() - t0) / 1000);
        log(`S0 ${tag} prices settled after ${waited} s, ${await dashedS()} S dashes left`);
        probes.push(`I-S0 ${tag}: waited ${waited} s for the price cells; S cells still "—": ${await dashedS()}`);
      };
      // Probe (never fails the run): the bought types of the drawn plan that have no sell price, from the engine's price_missing warnings (ids only).
      const unpricedProbe = async (tag: string) => {
        const p = await drawn();
        const ids = [...new Set((p?.warns ?? []).filter(w => w.code === 'price_missing').map(w => w.typeId))].sort();
        probes.push(`FINDING: ${tag} info: ${ids.length} bought types read S "—" in the plan (price_missing): [${ids.join(', ')}]; S cells dashed on screen ${await dashedS()}`);
      };

      const buyLine = async () => `total-buy "${flat(await T('[data-t="total-buy"]'))}"; total-alt "${flat(await T('[data-t="total-alt"]'))}"; over-cap "${flat(await T('[data-t="assume-overcap"]'))}"; job-limit "${flat(await T('[data-t="assume-capjobs"]'))}"; longest row "${flat(await T('[data-t="assume-row"][data-id="longest"]'))}"`;
      const reviewLine = async () => `Review tiles "${flat(await T('[data-t="review-summary"]'))}"; haul "${flat(await T('[data-t="haul-tile"]'))}"; plan-state "${flat(await T('[data-t="plan-state"]'))}"`;
      // A press that the page drops while it is busy replanning (Save does) is repeated until its form is gone.
      const pressUntilGone = async (sel: string, label: string, gone: string, stop = '') => {
        for (let i = 0; i < 40; i++) {
          if (!(await has(gone)) || (stop !== '' && await has(stop))) return;
          await q<boolean>(`(() => { const e = [...document.querySelectorAll(${J(sel)})].find(x => !x.disabled && x.textContent.includes(${J(label)})); if (!e) return false; e.click(); return true; })()`);
          await sleep(2500);
        }
        throw new Error(`${gone} still there after pressing ${sel}`);
      };
      // The Longest job picks (data-v days) and the Custom field sit in the pace block; the drawer opens from the prices row.
      const cap = async (days: number) => { await click(`[data-t="maxjob-pick"][data-v="${days}"]`, '', 30_000); await settle(); };
      const customCap = async (value: string, unit: 'd' | 'h') => {
        await click('[data-t="maxjob-custom"]', '', 30_000);
        await waitFor('the Custom field', 15_000, () => has('[data-t="custom-value"]'));
        // the unit is set without an event, the value's change then commits once
        await q<boolean>(`(() => { const u = document.querySelector('[data-t="custom-unit"]'); u.value = ${J(unit)}; return true; })()`);
        await setValue('[data-t="custom-value"]', value, 'change');
        await settle();
      };
      const openDrawer = async () => { if (!(await has('[data-t="assume-drawer"]'))) await click('[data-t="assume-open"]', '', 30_000); await waitFor('the drawer', 30_000, () => has('[data-t="assume-drawer"]')); };
      const closeDrawer = async () => { if (await has('[data-t="assume-drawer"]')) { await click('[data-t="drawer-close"]', '', 30_000); await sleep(500); } };
      const setHaul = async (v: 'rate' | 'coll' | 'max' | 'min', value: string) => { await openDrawer(); await setValue(`[data-t="haul-set"][data-v="${v}"]`, value, 'change'); await settle(); };
      const hubOf = () => q<string>(`(() => (document.querySelector('[data-t="setup-line"]')?.textContent ?? '') + ' | home-use ' + (document.querySelector('[data-t="home-use"]')?.checked ?? '-') + ' | home ' + (document.querySelector('[data-t="home-structure"]')?.value ?? ''))()`);
      const backToBuild = async () => { await click('[data-t="back"]'); await waitFor('step 6', 30_000, () => has('[data-t="step-body"][data-id="6"]')); await settle(); };

      // Seed the stored defaults (hauling four values, two pilots' slot limits) and start from no stored market.
      const defaultsSeeded = await defaultsOf({ haul: { rateH: 150000, feeE4: 200, maxM3E4: 3500000000, minRewardH: 100000000 }, slotLimits: { [String(PILOTS[0])]: { manufacturing: 2, science: 1, reactions: 1 }, [String(PILOTS[1])]: { manufacturing: 3, science: 2, reactions: 2 } } });
      await page(`(async () => { const { Store } = await import('./store/store.js'); const s = await Store.open(window.eveCyno.storage); await s.clearMarket(); return 1; })()`);
      log(`S0 seeded defaults ${defaultsSeeded}`);
      probes.push('', `I-S0 seeded defaults (stored before the plans): ${defaultsSeeded}`);
      await eye({ hubPct: { amarr: 80 } });
      await reload();
      await tap();

      // Price every type the three seeded projects touch (the Avatar chain is priced by the seed setup already), so no Build or buy total falls back to the dash.
      {
        // The order book of a type outside `hubTypes` is empty, and the host keeps an answer until its Expires. An empty one that outlives this prepass leaves a formula
        // without a price, and hints that say "No total to compare" for good: so short here, and a type that is not in s0-types.json is named (the wizard part reads with a long Expires).
        await eye({ ordersTtl: 5 });
        for (const [name, id, qty] of [['Avatar', AVATAR, undefined], ['Reinforced Carbon Fiber', 57457, '840000'], ['Damage Control II', 2048, '100']] as const) {
          try { await toBuild(name, id, qty); } catch (e) { log(`S0 price prepass ${name}: ${e instanceof Error ? e.message : e}`); }
          if (await has('[data-t="cancel"]')) await click('[data-t="cancel"]');
        }
        const seen = JSON.parse(await page<string>(`JSON.stringify([...new Set((window.__plans || []).flatMap(p => p.types))])`)) as number[];
        fs.writeFileSync(path.join(out, 's0-types.json'), JSON.stringify([...seen].sort((a, b) => a - b)));
        const priced = [...new Set([...s1Prices.hubTypes, ...seen])];
        log(`S0 price prepass: ${seen.length} types seen, ${priced.length} priced`);
        const missing = seen.filter((t) => !s0Types.includes(t));
        if (missing.length > 0) log(`S0 price prepass: not in tools/industry-eye/s0-types.json, add them: ${missing.join(' ')}`);
        probes.push('', `I-S0 price prepass: ${seen.length} types seen in the three plans, ${priced.length} priced at the hub`);
        await eye({ hubTypes: priced, unpriced: [] });
        // The hub table the host holds still lacks the types the prepass found: open its floor (the fake's table says it is rebuilt hourly), so the page after the reload gets every estimate.
        datasetSkewMs += 3 * 3_600_000;
        await reload();
        await tap();
        // The prepass drained the broker's per-plugin shares (order books 250, the rest 20, each back at 1/s) and the new page starts with full client buckets: let the share of 20 refill.
        await sleep(20_000);
      }

      // 1-3: the Avatar at three caps
      await step('I-S0-01-avatar-30d', async () => {
        await eye({ ordersTtl: 3600 }); // the books hold, so the table comes to rest for its picture
        const opened = Date.now();
        await toBuild('Avatar', AVATAR);
        await tap();
        await cap(30);
        probes.push('', `I-S0-01 Avatar 30 d, Build or buy: ${await buyLine()}`);
        // The marks need the item volumes of every priced type (hauling), read at 1/s: the picture waits for them.
        await waitFor('the best-price marks of the table', 600_000, async () => (await q<boolean>(`[...document.querySelectorAll('[data-t="best-mark"]')].some(m => !m.closest('[data-t="best-legend"]')) && !document.body.textContent.includes('Updating the plan')`)) === true);
        // market shot 02 is cut from this picture: 12 px above Pace keep the Pace and Longest job row whole.
        await scrollTo('[data-t="pace"]', 12); await sleep(200); await shootExtra('I-S0-01-avatar-30d', '-build');
        await noReplanError('I-S0-01');
        await pricesSettled('I-S0-01');
        // market shot 03 is cut from this picture: the view chips, the table and its hints, once every hint has its answer. The rows grow with their hints, so the page is scrolled last.
        await scrollTo('[data-t="view-chip"]', 24);
        await waitFor('the hints of the table', 600_000, async () => (await q<boolean>(`(() => { const all = [...document.querySelectorAll('[data-t="build-hint"]')]; return all.length > 0 && all.every(e => e.textContent.trim() !== '' && !/working|No total/.test(e.textContent)) && !/Updating the plan|Estimates until|Working out finish/.test(document.body.textContent); })()`)) === true);
        log(`S0 I-S0-01 at rest ${Math.round((Date.now() - opened) / 1000)} s after the wizard was opened`);
        await scrollTo('[data-t="view-chip"]', 24);
        await sleep(200); await shootExtra('I-S0-01-avatar-30d', '-table');
        await eye({ ordersTtl: 5 });
        await unpricedProbe('I-S0-01');
        await totalBuyPriced('I-S0-01');
        await toReview();
        await planOf('I-S0-01 Avatar 30 d plan', 2592000);
        probes.push(`I-S0-01 Avatar 30 d, Review: ${await reviewLine()}`);
      }, { narrow: true });
      // a cap that splits long runs shows in the change line ("Longest job: 30 days -> N days", the job count) and the pace picks; the over-cap line or the job-limit message stays for a single run longer than the cap or a plan the cap refuses.
      const capShown = async (days: number) => {
        await waitFor(`the ${days} d cap shown`, 60_000, async () => (await has('[data-t="assume-overcap"], [data-t="assume-capjobs"]')) || (await says('Longest job:', `${days} day`)));
        if (!(await has('[data-t="assume-overcap"], [data-t="assume-capjobs"]')) && !(await has('[data-t="pace"]'))) fail(`I-S0 ${days} d: no pace controls on the page`);
      };
      await step('I-S0-02-avatar-7d', async () => {
        await backToBuild();
        await cap(7);
        await capShown(7);
        probes.push('', `I-S0-02 Avatar 7 d, Build or buy: ${await buyLine()}`);
        await noReplanError('I-S0-02');
        await toReview();
        await planOf('I-S0-02 Avatar 7 d plan', 604800);
        probes.push(`I-S0-02 Avatar 7 d, Review: ${await reviewLine()}`);
        await backToBuild();
      }, { narrow: true });
      await step('I-S0-03-avatar-1d', async () => {
        await cap(1);
        await capShown(1);
        probes.push('', `I-S0-03 Avatar 1 d, Build or buy: ${await buyLine()}`);
        await scrollTo('[data-t="pace"]'); await sleep(200); await shootExtra('I-S0-03-avatar-1d', '-build');
        await noReplanError('I-S0-03');
        await toReview();
        await planOf('I-S0-03 Avatar 1 d plan', 86400);
        probes.push(`I-S0-03 Avatar 1 d, Review: ${await reviewLine()}`);
      }, { narrow: true });
      if (await has('[data-t="cancel"]')) await click('[data-t="cancel"]');

      // 4-5: Reinforced Carbon Fiber x840,000 over the pilots that can run reactions; Gamma Fixture out of the pool
      await eye({ skills: { ...skills, [PILOTS[1]!]: full } });
      await sleep(6000);
      await reload(); await tap();
      await step('I-S0-04-rcf-split', async () => {
        await newProject(); await pickTarget('Reinforced Carbon Fiber', 57457);
        await setValue('[data-t="qty"]', '840000');
        await sleep(800);
        for (const n of [2, 3, 4, 5]) await next(n);
        // the Who step: Gamma Fixture Out, the others In
        await waitFor('the pilots', 60_000, () => has('[data-t="pilot-pick"][data-v="c2"]'));
        await click('[data-t="pilot-pick"][data-v="c2"]');
        await sleep(1500);
        probes.push('', `I-S0-04 Who step: ${flat(await T('[data-t="pilot-total"]'))}`);
        await next(6);
        await see('plan', 150_000, '[data-t="decision-row"]');
        await settle(); await tap();
        await next(7);
        await see('review', 150_000, '[data-t="review-summary"]'); await sleep(2500);
        await planOf('I-S0-04 RCF x840000 plan (pilots 1 and 2 In, 3 Out)', 2592000);
        probes.push(`I-S0-04 RCF x840000, Review: ${await reviewLine()}`);
        const qtyNow = await q<string>(`(() => document.body.innerText.match(/840,?000/)?.[0] ?? 'no 840000 on screen')()`);
        probes.push(`I-S0-04 quantity on screen: ${qtyNow}`);
      }, { narrow: true });
      await step('I-S0-05-rcf-1h', async () => {
        await backToBuild();
        await customCap('1', 'h');
        // The product refuses a cap whose plan passes 5,000 jobs (the Longest row keeps the old cap and the job-limit alert shows), else Custom 1 h is applied. Both are accepted.
        const row = flat(await T('[data-t="pace"]'));
        const custom1 = await has('[data-t="maxjob-custom"][aria-pressed="true"]') && (await q<string>(`(document.querySelector('[data-t="custom-value"]')?.value ?? '') + (document.querySelector('[data-t="custom-unit"]')?.value ?? '')`)) === '1h';
        const alert = flat(await T('[data-t="assume-capjobs"]'));
        const refused = !custom1 && /(would need about [\d,. ]+ jobs|more than 5,000 jobs)/i.test(alert) && /5,000/.test(alert);
        await noReplanError('I-S0-05');
        probes.push('', `I-S0-05 outcome: ${custom1 ? 'applied (Custom 1 h)' : refused ? 'refused (old cap kept, job-limit alert)' : 'neither'}; alert "${alert.slice(0, 200)}"`);
        if (!custom1 && !refused) finding(`I-S0-05: neither Custom 1 h applied nor the 5,000-job refusal shows (row "${row.slice(0, 160)}", alert "${alert.slice(0, 160)}")`);
        await grab('probe-i-s0-05-build-or-buy.png');
        probes.push(`I-S0-05 longest-job pace block after the Custom entry: ${flat(await T('[data-t="pace"]')).slice(0, 500)}`);
        await see('1 h cap, over-cap line or job-limit message', 60_000, '[data-t="assume-overcap"], [data-t="assume-capjobs"], [data-t="decision-row"]');
        probes.push('', `I-S0-05 RCF 1 h cap, Build or buy: ${await buyLine()}`);
        // The product keeps Next blocked while the refusal alert shows; the current option again clears it (product copy: applyCap with cap === prev).
        if (refused) await cap(30);
        await toReview();
        // Longest job against cap + one run: only where the 1 h cap was applied; a refused cap leaves the 30 d plan.
        const p5 = await drawn();
        if (custom1 && p5 !== null && p5.jobs > 5000) finding(`I-S0-05: Custom 1 h applied but the plan holds ${p5.jobs} jobs (limit 5,000)`);
        await planOf(`I-S0-05 RCF x840000 at ${custom1 ? 'a 1 h' : 'the kept 30 d'} cap plan`, custom1 ? 3600 : 2592000);
        probes.push(`I-S0-05 RCF 1 h cap, Review: ${await reviewLine()}`);
      }, { narrow: true });
      if (await has('[data-t="cancel"]')) await click('[data-t="cancel"]');
      await eye({ skills }); await sleep(6000);
      await reload(); await tap();

      // 6-7: a Tech II target x100
      await step('I-S0-06-t2-blueprints', async () => {
        await newProject(); await pickTarget('Damage Control II', 2048);
        await setValue('[data-t="qty"]', '100');
        await sleep(800);
        for (const n of [2, 3]) await next(n);
        await see('blueprints', 60_000, '[data-t="bp-row"]');
        const bps = flat(await T('[data-t="bp-row"]'));
        probes.push('', `I-S0-06 Blueprints step rows: ${bps.slice(0, 900)}`);
      }, { narrow: true });
      await step('I-S0-07-t2-plan', async () => {
        await next(4); await next(5); await next(6);
        await see('plan', 150_000, '[data-t="decision-row"]');
        await settle(); await tap();
        probes.push('', `I-S0-07 Build or buy rows: ${flat(await T('[data-t="decision-row"]')).slice(0, 900)}`);
        await totalBuyPriced('I-S0-07');
        await next(7);
        await see('review', 150_000, '[data-t="review-summary"]'); await sleep(2500);
        await planOf('I-S0-07 Damage Control II x100 plan', 2592000);
        probes.push(`I-S0-07 Review: ${await reviewLine()}; invention stage "${flat(await T('[data-t="review-stage"]')).slice(0, 400)}"`);
      }, { narrow: true });
      await step('I-S0-08-totals-review', async () => {
        await backToBuild();
        const tb = flat(await T('[data-t="total-buy"]'));
        await totalBuyPriced('I-S0-08');
        await toReview();
        const tile = flat(await T('[data-t="review-summary"]'));
        if (await reviewTileIsk('Cost after stock') === null) fail('I-S0-08: the Review "Cost after stock" tile is missing');
        probes.push('', `I-S0-08 Build or buy total-buy "${tb}" against Review "${tile}"; haul "${flat(await T('[data-t="haul-tile"]'))}"`);
        // Probe (never fails the run): why Cost after stock and Fees read "—" (the page shows "—" when totals.incomplete is not false, summary.ts completeCost).
        try {
          const p = await drawn();
          const fake = await fetch(`${shim}/industry/systems/`).then(r => r.json()) as { items?: { solar_system_id?: number; cost_indices?: { activity: string }[] }[] } | { solar_system_id?: number; cost_indices?: { activity: string }[] }[];
          const rows = (Array.isArray(fake) ? fake : fake.items ?? []);
          const cover = rows.map(r => `${r.solar_system_id}:[${(r.cost_indices ?? []).map(c => c.activity).join(',')}]`).join(' ');
          const codes = (p?.warns ?? []).map(w => `${w.code}(type ${w.typeId ?? '-'}, job ${w.jobId ?? '-'}, node ${w.node ?? '-'}: ${String(w.detail ?? '').slice(0, 120)})`);
          const noPrice = [...new Set((p?.warns ?? []).filter(w => /price_missing|adjusted_price_missing/.test(w.code)).map(w => `${w.code}:${w.typeId}`))];
          probes.push(`FINDING: I-S0-08 info: totals.incomplete=${p?.incomplete}; warnings ${codes.length}: ${codes.slice(0, 12).join(' | ') || 'none'}; ids with no price [${noPrice.join(', ')}]; jobs with no fee ${p?.noFee.length ?? '?'} (id:activity:system) [${(p?.noFee ?? []).slice(0, 12).join(', ')}]; plan cost-index systems ${JSON.stringify(p?.indexMap ?? {})}; the fake ESI covers ${cover}`);
        } catch (e) { probes.push(`FINDING: I-S0-08 info: the Cost after stock probe could not run: ${e instanceof Error ? e.message : e}`); }
      }, { narrow: true });
      if (await has('[data-t="cancel"]')) await click('[data-t="cancel"]');

      // 9-18: one Avatar project through Assumptions, Create, the hauling form, Reset and the read-only market
      await toBuild('Avatar', AVATAR);
      await step('I-S0-17-ro-market-bob', async () => {
        // The read-only My market mount is gone; the setup line of Build or buy names the hub and the side.
        await see('setup line', 60_000, '[data-t="setup-line"]');
        probes.push('', `I-S0-17 Build or buy setup line: ${flat(await T('[data-t="setup-line"]'))}; prices row ${flat(await T('[data-t="basis-pick"]'))}`);
      }, { narrow: true, scroll: '[data-t="setup-line"]' });
      const stored0 = await readStore();
      await step('I-S0-09-assume-home', async () => {
        await openDrawer();
        // typing a structure name opens the bound picker (the Home structure picker of the drawer)
        if (!(await has('[data-t="assume-home-picker"] select[data-t="my-market"]'))) await setValue('[data-t="home-structure"]', 'Amarr', 'change');
        await waitFor('the bound picker', 60_000, () => has('[data-t="assume-home-picker"] select[data-t="my-market"]'));
        const ok = await q<boolean>(`(() => { const s = document.querySelector('[data-t="assume-home-picker"] select[data-t="my-market"]'); const o = [...s.options].find(o => /Amarr/i.test(o.textContent)); if (!o) return false; s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        if (ok !== true) throw new Error('no Amarr in the bound picker');
        await settle();
        await waitFor('Home names Amarr', 30_000, async () => /Amarr/i.test(await hubOf() ?? ''));
        probes.push('', `I-S0-09 Home after the pick: ${flat(String(await hubOf()))}; change line "${flat(await T('[data-t="change-line"]'))}"`);
      }, { narrow: true, scroll: '[data-t="assume-drawer"]' });
      await step('I-S0-10-assume-slots', async () => {
        await openDrawer();
        const n = await q<number>(`document.querySelectorAll('[data-t="slots-set"]').length`);
        if (!n) throw new Error('no slots-set input in the drawer');
        await q<boolean>(`(() => { const c = document.querySelector('[data-t="slots-set"]'); c.focus(); c.value = '4'; c.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        await sleep(1500);
        await settle();
        probes.push('', `I-S0-10 slots inputs ${n}; first now "${await q<string>(`document.querySelector('[data-t="slots-set"]')?.value ?? ''`)}"; change line "${flat(await T('[data-t="change-line"]'))}"`);
      }, { narrow: true, scroll: '[data-t="slots-set"]' });
      await step('I-S0-12-haul-form', async () => {
        await openDrawer();
        const fields = await q<number>(`document.querySelectorAll('[data-t="haul-set"]').length`);
        probes.push('', `I-S0-12 haul inputs: ${fields}; values ${await q<string>(`JSON.stringify([...document.querySelectorAll('[data-t="haul-set"]')].map(i => i.value))`)}`);
        if (fields !== 4) fail(`I-S0-12: ${fields} haul inputs in the drawer, expected 4`);
      }, { narrow: true, scroll: '[data-t="haul-set"]' });
      await step('I-S0-13-haul-saved', async () => {
        const before = flat(await T('[data-t="total-buy"]'));
        await setHaul('rate', '3000');
        await waitFor('the hauling change line', 60_000, async () => /Hauling/i.test(await T('[data-t="change-line"]')));
        await settle();
        await totalBuyPriced('I-S0-13');
        probes.push('', `I-S0-13 hauling saved: change "${flat(await T('[data-t="change-line"]'))}"; total-buy before "${before}" after "${flat(await T('[data-t="total-buy"]'))}"`);
      }, { narrow: true, scroll: '[data-t="haul-set"]' });
      await step('I-S0-14-haul-undo', async () => {
        await click('[data-t="change-undo"]');
        await settle();
        probes.push('', `I-S0-14 after Undo: rate "${await q<string>(`document.querySelector('[data-t="haul-set"][data-v="rate"]')?.value ?? ''`)}"; total-buy "${flat(await T('[data-t="total-buy"]'))}"; change line "${flat(await T('[data-t="change-line"]'))}"`);
      }, { narrow: true, scroll: '[data-t="change-line"]' });
      await step('I-S0-15-haul-off', async () => {
        await openDrawer();
        // hauling is left out only when all four fields are empty (one cleared field waits)
        for (const v of ['rate', 'coll', 'max', 'min'] as const) await setHaul(v, '');
        await waitFor('the hauling change line', 60_000, async () => /Hauling/i.test(await T('[data-t="change-line"]')));
        await settle();
        probes.push('', `I-S0-15 one field cleared: change "${flat(await T('[data-t="change-line"]'))}"; total-buy "${flat(await T('[data-t="total-buy"]'))}"`);
        // Cost after stock prices Home first, so it is not Build or buy total + fees. What must hold: after - fees - haul top-up = the engine's plan.cost.buy (the plan input of the drawn plan, window.__plans).
        try {
          const tb = await buyTotalIsk();
          await toReview();
          const after = await reviewTileIsk('Cost after stock');
          const fees = await reviewTileIsk('Fees');
          const haul = flat(await T('[data-t="haul-tile"]'));
          const topS = await has('[data-t="haul-topup"]') ? shortIsk(flat(await q<string>(`(document.querySelector('[data-t="haul-topup"]')?.textContent ?? '').replace(/^.*\\+/, '')`) ?? '')) : { v: 0, tol: 0 };
          const topUp = topS === null ? NaN : topS.v; const topTol = topS === null ? 0 : topS.tol;
          const plan = await drawn();
          const planBuy = plan?.buy != null ? Number(plan.buy) / 100 : null;
          probes.push(`I-S0-15 totals at hauling 0: build-or-buy total ${tb}, fees ${fees}, cost after stock ${after}, plan.cost.buy ${planBuy}; haul tile "${haul}"`);
          probes.push(`FINDING: I-S0-15 info: Build or buy total ${tb}, plan buy ${planBuy}, Cost after stock ${after}`);
          if (after === null || fees === null || planBuy === null || topUp === null || Number.isNaN(topUp)) fail(`I-S0-15: a figure is missing (fees ${fees}, cost after stock ${after}, plan buy ${planBuy}, top-up ${topUp})`);
          else if (Math.abs(after - fees - topUp - planBuy) > Math.max(5, after * 1e-4, topTol)) finding(`I-S0-15: Cost after stock ${after} - fees ${fees} - top-up ${topUp} = ${after - fees - topUp}, but the plan's buy cost is ${planBuy}`);
          await backToBuild();
        } catch (e) { fail(`I-S0-15: the totals check could not run: ${e instanceof Error ? e.message : e}`); }
      }, { narrow: true, scroll: '[data-t="haul-set"]' });
      await step('I-S0-16-reset-row', async () => {
        await openDrawer();
        // a fresh change first: Reset sits next to Undo and shows only while a change is on the line
        for (const [v, x] of [['rate', '2500'], ['coll', '1'], ['max', '300000'], ['min', '1']] as const) await setHaul(v, x);
        await waitFor('the hauling change line', 60_000, () => has('[data-t="change-reset"]'));
        probes.push('', `I-S0-16 before Reset: change line "${flat(await T('[data-t="change-line"]'))}"`);
        await click('[data-t="change-reset"]', '', 30_000);
        await settle();
        probes.push(`I-S0-16 after Reset (to the defaults): rate "${await q<string>(`document.querySelector('[data-t="haul-set"][data-v="rate"]')?.value ?? ''`)}"; change line "${flat(await T('[data-t="change-line"]'))}"`);
      }, { narrow: true });
      // Create the project from the wizard: it carries the draft's Home and slots.
      await toReview();
      await step('I-S0-18-ro-market-review', async () => {
        // Review draws the same setup line, prices row and drawer button as Build or buy
        await see('setup line', 60_000, '[data-t="setup-line"]');
        await see('the Assumptions button', 30_000, '[data-t="assume-open"]');
        probes.push('', `I-S0-18 Review setup line: ${flat(await T('[data-t="setup-line"]'))}`);
      }, { narrow: true, scroll: '[data-t="setup-line"]' });
      await click('[data-t="create"]', '', 120_000);
      await sleep(4000);
      await step('I-S0-11-created-has', async () => {
        await see('Create returns to the list', 150_000, '[data-t="project-card"]');
        const proj = await page<string>(`(async () => { const { Store } = await import('./store/store.js'); const s = await Store.open(window.eveCyno.storage); const idx = s.getProjectIndex(); const e = idx[idx.length - 1]; const keys = e ? Object.keys(e).join(',') : ''; let rev = null; if (e) { for (const n of [1, 2, 3]) { const r = s.getRev(e.id, n); if (r) rev = { n, assume: r.assume ?? null, priceBasis: r.priceBasis ?? null }; } } return JSON.stringify({ projects: idx.length, entryKeys: keys, last: e ? { name: e.name ?? e.title ?? null, head: e.head ?? e.rev ?? null } : null, rev }); })()`);
        probes.push('', `I-S0-11 newest project in the store (head revision assume and priceBasis): ${proj}`);
        const stored1 = await readStore();
        probes.push(`I-S0-11 stored market and Projects > Defaults before the wizard ${stored0}; after Create ${stored1}; unchanged: ${stored0 === stored1}`);
      }, { narrow: true });
      probes.push('', 'I-S0 not on screen (proved by the existing tests, not read here): revision numbers and job ids at Create, fact counts, store bytes. The new project keeps the draft slot limits: plugins/industry/test/project.test.ts "a new project\'s first plan is capped by the draft\'s slot limits"; stored market and Projects > Defaults untouched by a wizard edit: see the stored-state probe above.');
      await eye({ hubPct: { amarr: 100 }, hubTypes: s1Prices.hubTypes, unpriced: s1Prices.unpriced });
    });

    // ---- Part 2: saved projects (Prices page, slots, re-plans), Projects > Defaults, a v1 project, a newer store -----
    await part('step0saved', async () => {
      const T = async (sel: string) => String(await q<string>(`[...document.querySelectorAll(${J(sel)})].map(n => n.textContent.trim()).join(' | ')`) ?? '');
      const flat = (t: string) => t.replace(/\s+/g, ' ').trim();
      const defaultsOf = (d: object) => page<string>(`(async () => { const { Store } = await import('./store/store.js'); const s = await Store.open(window.eveCyno.storage); await s.setSettings({ ...s.getSettings(), defaults: ${J(d)} }); return JSON.stringify(s.getSettings().defaults); })()`);
      const readStore = () => page<string>(`(async () => { const { Store } = await import('./store/store.js'); const s = await Store.open(window.eveCyno.storage); return JSON.stringify({ market: s.getMarket(), defaults: s.getSettings().defaults ?? null }); })()`);
      const tap = () => page<string>(`(async () => { const { engine } = await import('./engine.js'); const c = await engine(); if (!c.__tap) { const o = c.plan.bind(c); c.__tap = true; window.__plans = []; const ids = (v, out, d) => { if (!v || typeof v !== 'object' || d > 6) return; for (const [k, x] of Object.entries(v)) { if (/^(typeId|productTypeId|materialTypeId|blueprintTypeId)$/.test(k) && Number.isInteger(x)) out.add(x); else ids(x, out, d + 1); } }; const filled = (x) => !!x && (typeof x !== 'object' || Object.keys(x).length > 0); c.plan = async (p) => { const r = await o(p); const t = new Set(); ids(r, t, 0); const S = (v) => (v === undefined || v === null ? null : String(v)); const ind = p?.snapshots?.indices ?? {}; window.__plans.push({ final: filled(p?.assignmentUnit) || filled(p?.snapshots?.slots), slots: p?.snapshots?.slots ?? null, jobs: r.jobs ?? [], types: [...t], buy: S(r.totals?.cost?.buy), fees: S(r.totals?.cost?.fees), total: S(r.totals?.cost?.total), incomplete: r.totals?.incomplete ?? null, warns: (r.warnings ?? []).map((w) => ({ code: S(w.code), typeId: S(w.typeId), jobId: S(w.jobId), node: S(w.node), detail: S(w.detail) })), noFee: (r.jobs ?? []).filter((j) => j.fee === undefined || j.fee === null).map((j) => S(j.id ?? j.jobId) + ':a' + S(j.activity) + ':s' + S(j.systemId ?? j.facilitySystemId ?? '')), indexMap: Object.fromEntries(Object.entries(ind).map(([k, v]) => [k, Object.keys(v ?? {})])) }); return r; }; } return 'tap'; })()`);
      // The plan the panel draws (see planNote), with its cost totals as strings in hundredths of ISK and its warnings; null when no engine answer has the drawn job count.
      type Drawn = { buy: string | null; fees: string | null; total: string | null; incomplete: boolean | null; warns: { code: string; typeId: string | null; jobId: string | null; node: string | null; detail: string | null }[]; noFee: string[]; indexMap: Record<string, string[]>; jobs: number };
      const drawn = async (): Promise<Drawn | null> => JSON.parse(String(await q<string>(`(() => {
        const shown = Number(/(\\d+) jobs/.exec(document.querySelector('[data-t="plan-state"]')?.textContent ?? '')?.[1] ?? NaN);
        // IND-M1: the Build or buy plan-state line may not name a job count; then the last final plan is the one drawn.
        const P = Number.isNaN(shown) ? (window.__plans || []).filter(p => p.final) : (window.__plans || []).filter(p => p.jobs.length === shown); const x = P[P.length - 1]; if (!x) return 'null';
        return JSON.stringify({ buy: x.buy, fees: x.fees, total: x.total, incomplete: x.incomplete, warns: x.warns, noFee: x.noFee, indexMap: x.indexMap, jobs: x.jobs.length });
      })()`))) as Drawn | null;
      // The page is settled once the Assumptions section is not busy (a change in flight drops a second press) and no loading line is left.
      const settle = async () => { await sleep(2500); const t0 = Date.now(); while (Date.now() - t0 < 60_000 && (await has('[data-t="msg-loading"]') || await has('.in-m1[aria-busy="true"]'))) await sleep(1000); await sleep(1500); };
      const totalBuyPriced = async (tag: string) => { for (let i = 0; i < 30 && !/\d/.test(flat(await T('[data-t="total-buy"]'))); i++) await sleep(1500); const t = flat(await T('[data-t="total-buy"]')); if (!/\d/.test(t) || /—/.test(t)) fail(`${tag}: Build or buy total is not priced ("${t.slice(0, 100)}")`); };
      const isk = (t: string | null | undefined) => (t == null ? null : Number(t.replace(/ ISK$/, '').replace(/,/g, '')));
      // The tiles abbreviate (iskH: "250 M ISK", "1.23 B ISK"): the figure with its unit, in ISK.
      const iskAbbr = (t: string | null | undefined): number | null => { const m = /^(-?[\d.,]+)\s*([MB])?\s*ISK$/.exec((t ?? '').trim()); if (m === null) return null; const n = Number(m[1]!.replace(/,/g, '')); return Number.isNaN(n) ? null : n * (m[2] === 'B' ? 1e9 : m[2] === 'M' ? 1e6 : 1); };
      const buyTotalIsk = async () => isk(await q<string | null>(`document.querySelector('[data-t="total-buy"] b')?.getAttribute('title') ?? null`));
      const reviewTileIsk = async (label: string) => { const v = isk(await q<string | null>(`(() => { for (const b of document.querySelectorAll('[data-t="review-summary"] .in-big')) { if ((b.parentElement?.textContent ?? '').includes(${J(label)})) return b.getAttribute('title') ?? b.textContent; } return null; })()`)); return Number.isNaN(v) ? null : v; };
      const pressUntilGone = async (sel: string, label: string, gone: string, stop = '') => {
        for (let i = 0; i < 40; i++) {
          if (!(await has(gone)) || (stop !== '' && await has(stop))) return;
          await q<boolean>(`(() => { const e = [...document.querySelectorAll(${J(sel)})].find(x => !x.disabled && x.textContent.includes(${J(label)})); if (!e) return false; e.click(); return true; })()`);
          await sleep(2500);
        }
        throw new Error(`${gone} still there after pressing ${sel}`);
      };
      const toReview = async () => { await next(7); await see('review', 150_000, '[data-t="review-summary"]'); await sleep(2000); };
      const backToBuild = async () => { await click('[data-t="back"]'); await waitFor('step 6', 30_000, () => has('[data-t="step-body"][data-id="6"]')); await settle(); };
      const toBuild = async (name: string, typeId: number, qty?: string) => {
        await newProject(); await pickTarget(name, typeId);
        if (qty !== undefined) await setValue('[data-t="qty"]', qty, 'input');
        await sleep(800);
        for (const n of [2, 3, 4]) await next(n);
        if (qty !== undefined) log(`S0 ${name} qty field now "${await q<string>('document.querySelector(\'[data-t="qty"]\')?.value ?? null')}"`);
        await next(5); await next(6);
        await see('plan', 150_000, '[data-t="decision-row"]');
        await settle();
        await tap();
      };

      // ---- helpers of this part (the small Part 1 ones are copied above; nothing of Part 1 is hoisted) ----
      const settleL = async () => { await sleep(2500); const t0 = Date.now(); while (Date.now() - t0 < 240_000 && (await has('[data-t="msg-loading"]') || await has('.in-m1[aria-busy="true"]'))) await sleep(1000); await sleep(1500); };
      const sx = async (body: string): Promise<string> => {
        // The broker's share comes back at 1 per second: a refused read (rate_limited) is retried after a pause.
        for (let i = 0; ; i++) {
          try { return await page<string>(`(async () => { const { Store } = await import('./store/store.js'); const s = await Store.open(window.eveCyno.storage); ${body} })()`); }
          catch (e) { if (i >= 6 || !/rate_limited|rate share|storage\.get|esi\.get/.test(String(e instanceof Error ? e.message : e))) throw e; await sleep(4000 + i * 2000); }
        }
      };
      type PInfo = { id: string; name: string; headRev: number; cost: string | null; jobs: number | null; finish: string | null; facts: number };
      // Raw storage reads: the eye reads only the keys it needs with window.eveCyno.storage.get({ key }), never Store.open
      // (which lists and reads every key, and may write the meta). The host answers the stored JSON value, a fresh copy, or null for a
      // missing key (host/src/storage.ts get/read). Nothing is cached: the plugin writes between probes. One retry after a pause for a
      // rate-limited read.
      const rawGet = async (key: string): Promise<unknown> => {
        for (let i = 0; ; i++) {
          try { return JSON.parse(String(await page<string>(`(async () => JSON.stringify((await window.eveCyno.storage.get({ key: ${J(key)} })) ?? null))()`))); }
          catch (e) { if (i >= 1 || !/rate_limited|rate share|storage\.get/.test(String(e instanceof Error ? e.message : e))) throw e; await sleep(4000); }
        }
      };
      type IdxEntry = { id: string; name: string; headRev: number; createdAt: string; summary?: { costTotal?: string; jobsTotal?: number; finishAt?: string } };
      const indexOf = async (): Promise<IdxEntry[]> => { const v = await rawGet('proj:index'); return Array.isArray(v) ? v as IdxEntry[] : []; };
      // The fact chunks proj:<id>:facts:0, 1, ... until one is absent; the facts in order.
      const factsOf = async (id: string): Promise<unknown[]> => {
        const out: unknown[] = [];
        for (let k = 0; k < 100_000; k++) { const c = await rawGet(`proj:${id}:facts:${k}`); if (!Array.isArray(c)) break; out.push(...c); }
        return out;
      };
      const projOf = async (name: string): Promise<PInfo> => {
        const e = (await indexOf()).find(x => x.name === name);
        if (!e) throw new Error(`project "${name}" is not in proj:index`);
        return { id: e.id, name: e.name, headRev: e.headRev, cost: e.summary?.costTotal ?? null, jobs: e.summary?.jobsTotal ?? null, finish: e.summary?.finishAt ?? null, facts: (await factsOf(e.id)).length };
      };
      const newestName = async () => { const x = [...await indexOf()].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)).pop(); return x ? x.name : ''; };
      // A stored revision as a stable string: the assumptions, the price basis and the job keys the revision knows. `known` is the head
      // revision's jobFloors keys plus its basis.carried keys, the keys the product counts a fact for (replan.ts keysN). A revision has
      // no jobFloors until a re-plan or a re-baseline writes one: revision 1 from Create, and an Undo copy of revision 1, have none, and
      // carried is empty until a job is carried, so `known` may be empty (then planIds() or the fallback gives the key).
      const revOf = async (id: string, n: number) => {
        const r = await rawGet(`proj:${id}:rev:${n}`) as { assume?: unknown; priceBasis?: unknown; basis?: { priceBasis?: unknown; carried?: Record<string, unknown> } | null; input?: { priceBasis?: unknown }; jobFloors?: Record<string, unknown> } | null;
        if (!r) return 'null';
        return J({ assume: r.assume ?? null, pb: r.priceBasis ?? r.basis?.priceBasis ?? r.input?.priceBasis ?? null, known: [...new Set([...Object.keys(r.jobFloors ?? {}), ...Object.keys(r.basis?.carried ?? {})])].sort() });
      };
      const knownOf = (r: string): string[] => (JSON.parse(r) as { known?: string[] } | null)?.known ?? [];
      // The job ids of the plan the page drew last (the last decided engine answer with jobs).
      const planIds = async (): Promise<string[]> => JSON.parse(String(await q<string>(`(() => { const P = (window.__plans || []).filter(p => p.final && p.jobs.length > 0); const x = P[P.length - 1]; return JSON.stringify(x ? x.jobs.map(j => String(j.id ?? j.jobId)).sort() : []); })()`) ?? '[]')) as string[];
      const waitHead = async (name: string, atLeast: number, tag: string) => {
        const t0 = Date.now();
        for (;;) {
          await sleep(5000);
          if ((await projOf(name)).headRev >= atLeast) break;
          // A refusal the Prices panel shows will not clear by waiting: fail at once with its text (no retry press).
          const shown = flat(await T('[data-t="assumptions"] p.in-note[role="status"]'));
          if (/could not be read in time|nothing was re-priced/i.test(shown)) throw new Error(`${tag}: the Prices panel shows a refusal: ${shown}`);
          if (Date.now() - t0 > 240_000) throw new Error(`${tag}: head revision >= ${atLeast} not reached`);
        }
        await settleL();
      };
      const rows = async () => flat(await T('[data-t="assume-row"]'));
      const row = async (id: string) => flat(await T(`[data-t="assume-row"][data-id="${id}"]`));
      const sources = async () => JSON.parse(String(await q<string>(`JSON.stringify([...document.querySelectorAll('[data-t="decision-row"]')].map(r => (r.querySelector('[data-t="buy-source"]')?.textContent ?? '').trim()).filter(t => t !== ''))`) ?? '[]')) as string[];
      const pxs = async () => JSON.parse(String(await q<string>(`JSON.stringify([...document.querySelectorAll('[data-t="decision-row"] [data-t="cost-buy"]')].slice(0, 8).map(n => n.textContent.trim()))`) ?? '[]')) as string[];
      // The price side the page shows: the pressed side button when a basis is stored, else the pick select (the Prices page);
      // [data-t="price-basis-line"] exists on Review only.
      const sideNow = async () => flat(String(await q<string>(`(() => { const b = document.querySelector('[data-t="price-basis"] button[aria-pressed="true"]'); if (b) return 'pressed:' + b.textContent.trim(); const s = document.querySelector('[data-t="price-basis-pick"]'); return s ? 'pick:' + (s.options[s.selectedIndex]?.textContent ?? s.value).trim() : 'none'; })()`) ?? 'none'));
      // A Review tile that reads the dash: say why from the last decided plan of the page (it never counts as a pass).
      const dashWhy = async (tag: string) => {
        const w = await q<string>(`(() => { const P = (window.__plans || []).filter(p => p.final); const x = P[P.length - 1]; return JSON.stringify(x ? { incomplete: x.incomplete ?? null, warns: (x.warns || []).map(w => w.code) } : null); })()`);
        probes.push(`FINDING: ${tag} info: the Review tile reads "—"; last final plan ${w}`);
      };
      const num = (t: string) => Number(t.replace(/[^0-9.]/g, ''));
      const pickHome = async (re: string, tag: string) => {
        if (!(await has('[data-t="assume-home-picker"] select[data-t="my-market"]'))) await click('[data-t="assume-home-change"]');
        await waitFor('the bound picker', 60_000, () => has('[data-t="assume-home-picker"] select[data-t="my-market"]'));
        const opts = await q<string>(`[...document.querySelectorAll('[data-t="assume-home-picker"] [data-t="my-market"] option')].map(o => o.value + '=' + o.textContent.trim()).join(' | ')`);
        probes.push(`${tag} Home picker options: ${opts}`);
        const ok = await q<boolean>(`(() => { const s = document.querySelector('[data-t="assume-home-picker"] select[data-t="my-market"]'); const o = [...s.options].find(o => new RegExp(${J(re)}, 'i').test(o.value + ' ' + o.textContent)); if (!o) return false; s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        if (ok !== true) throw new Error(`${tag}: no Home option matching ${re}`);
        await settleL();
      };
      // The wizard (A) draws the Assumptions drawer; the saved project's Prices page (B onward) keeps the old rows (pickHome, saveHaul).
      const openDrawer = async () => { if (!(await has('[data-t="assume-drawer"]'))) await click('[data-t="assume-open"]', '', 30_000); await waitFor('the drawer', 30_000, () => has('[data-t="assume-drawer"]')); };
      const setHaul = async (v: 'rate' | 'coll' | 'max' | 'min', value: string) => { await openDrawer(); await setValue(`[data-t="haul-set"][data-v="${v}"]`, value, 'change'); await settleL(); };
      const homeLine = () => q<string>(`(() => (document.querySelector('[data-t="setup-line"]')?.textContent ?? '') + ' | home-use ' + (document.querySelector('[data-t="home-use"]')?.checked ?? '-') + ' | home ' + (document.querySelector('[data-t="home-structure"]')?.value ?? ''))()`).then(t => flat(String(t)));
      const pickHomeW = async (re: string, name: string, tag: string) => {
        await openDrawer();
        if (!(await has('[data-t="assume-home-picker"] select[data-t="my-market"]'))) await setValue('[data-t="home-structure"]', name, 'change');
        await waitFor('the bound picker', 60_000, () => has('[data-t="assume-home-picker"] select[data-t="my-market"]'));
        const opts = await q<string>(`[...document.querySelectorAll('[data-t="assume-home-picker"] [data-t="my-market"] option')].map(o => o.value + '=' + o.textContent.trim()).join(' | ')`);
        probes.push(`${tag} Home picker options: ${opts}`);
        const ok = await q<boolean>(`(() => { const s = document.querySelector('[data-t="assume-home-picker"] select[data-t="my-market"]'); const o = [...s.options].find(o => new RegExp(${J(re)}, 'i').test(o.value + ' ' + o.textContent)); if (!o) return false; s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        if (ok !== true) throw new Error(`${tag}: no Home option matching ${re}`);
        await settleL();
      };
      const saveHaul = async (mut: () => Promise<void>) => { await click('[data-t="haul-edit"]'); await waitFor('the haul form', 30_000, () => has('[data-t="haul-form"]')); await mut(); await pressUntilGone('[data-t="haul-save"]', 'Save', '[data-t="haul-form"]'); await settleL(); };
      const hubsAll = [...new Set([...s1Prices.hubTypes, ...(fs.existsSync(s0File) ? JSON.parse(fs.readFileSync(s0File, 'utf8')) as number[] : [])])];
      const SEED = { haul: { rateH: 150000, feeE4: 200, maxM3E4: 3500000000, minRewardH: 5000000000 }, slotLimits: { [String(PILOTS[0])]: { manufacturing: 2, science: 1, reactions: 1 }, [String(PILOTS[1])]: { manufacturing: 3, science: 2, reactions: 2 } } };

      await defaultsOf(SEED);
      await page(`(async () => { const { Store } = await import('./store/store.js'); const s = await Store.open(window.eveCyno.storage); await s.clearMarket(); return 1; })()`);
      // homePct is set here, before any price is cached: a station Home reads the region's order book, cached 15 minutes per (region, type).
      await eye({ hubPct: { amarr: 80 }, structPct: { [SOTIYO_PLACE]: 90 }, homePct: { 60009000: 85 } });
      await reload();
      await tap();
      // Price every type the two plans of this part touch, so no Build or buy total falls back to the dash (as the Part 1 prepass).
      for (const [name, id, qty] of [['Damage Control II', 2048, '100'], ['Reinforced Carbon Fiber', 57457, '840000']] as const) {
        try { await toBuild(name, id, qty); } catch (e) { log(`S0 saved prepass ${name}: ${e instanceof Error ? e.message : e}`); }
        if (await has('[data-t="cancel"]')) await click('[data-t="cancel"]');
      }
      const seenP2 = JSON.parse(await page<string>(`JSON.stringify([...new Set((window.__plans || []).flatMap(p => p.types))])`)) as number[];
      await eye({ hubTypes: [...new Set([...hubsAll, ...seenP2])], unpriced: [] });
      datasetSkewMs += 3 * 3_600_000;
      await reload();
      await tap();
      await sleep(20_000);
      probes.push('', `I-S0-19 setup: defaults ${J(SEED)}; Amarr book at 80% of Jita, the fixture Sotiyo book at 90%; no stored My market`);

      // ===== A: the wizard, Damage Control II x100 =====
      await toBuild('Damage Control II', 2048, '100');
      await step('I-S0-19-haul-filled', async () => {
        await totalBuyPriced('I-S0-19');
        const src = await sources();
        const px = await pxs();
        // The flags and the sell prices live on the Review buy rows only; read them there, then return.
        await toReview();
        const rvPx = JSON.parse(String(await q<string>(`JSON.stringify([...document.querySelectorAll('[data-t="review-buy"] [data-t="px-sell"]')].slice(0, 8).map(n => n.textContent.trim()))`) ?? '[]')) as string[];
        const flags = await q<string>(`JSON.stringify({ haulFlag: [...document.querySelectorAll('[data-t="review-buy"] [data-t="haul-flag"]')].length, haulUnknown: [...document.querySelectorAll('[data-t="review-buy"] [data-t="haul-unknown"]')].length })`);
        await backToBuild();
        probes.push('', `I-S0-19 Build or buy sources (${src.length} rows): ${J([...new Set(src)])}; first sell cells ${J(px)}; Review buy rows: sell prices ${J(rvPx)}, counts ${flags}; total-buy "${flat(await T('[data-t="total-buy"]'))}"`);
        if (src.length === 0) fail('I-S0-19: no buy-source text on any row');
        else if (!src.every(t => /\+\shaul/.test(t))) fail(`I-S0-19: a row source lacks "+ haul" with hauling on and no Home: ${J([...new Set(src)])}`);
      }, { narrow: true, scroll: '[data-t="decision-row"]' });
      const pxOn = await pxs();
      await step('I-M1-pay-total', async () => {
        // The plan page: "You pay" and the "Cost after stock" line both show the plan total (hauling included).
        // The page may still be reading prices after the steps before (the plan draws a dash until the whole order book is read): wait for the read to end and for a figure, never accept the dash.
        await waitFor('the You pay figure', 900_000, async () => !(await has('[data-t="price-progress"]')) && /\d/.test(String(await q<string | null>(`document.querySelector('[data-t="you-pay"] .in-n')?.textContent ?? null`))));
        const pay = iskAbbr(await q<string | null>(`document.querySelector('[data-t="you-pay"] .in-n')?.textContent ?? null`));
        const after = iskAbbr(await q<string | null>(`(() => { for (const d of document.querySelectorAll('[data-t="you-pay"] .in-tl')) { if ((d.textContent ?? '').startsWith('Cost after stock')) return d.querySelector('.in-n')?.textContent ?? null; } return null; })()`));
        // The page's total is the engine plan's cost.total (materials, fees and the packaged haul, in the one figure) plus the top-up beyond that haul and the priced reaction formulas.
        // The Split table names the parts, so: the tiles agree, the rows add up to You pay, and the engine's total sits between the engine-side rows and those rows plus Hauling.
        if (await q<string | null>(`document.querySelector('[data-t="pay-split"]')?.getAttribute('aria-expanded') ?? null`) !== 'true') await click('[data-t="pay-split"]', '', 30_000);
        await waitFor('the Split rows', 30_000, () => has('.in-split tr'));
        const rowsJ = await q<string>(`JSON.stringify([...document.querySelectorAll('.in-split tr')].map(tr => [...tr.querySelectorAll('td')].map(td => (td.textContent ?? '').trim())))`);
        const rows = (JSON.parse(String(rowsJ ?? '[]')) as string[][]).filter(r => r.length === 2);
        const part = (label: string): number => { const r = rows.find(x => x[0] === label); return r === undefined ? 0 : (iskAbbr(r[1]) ?? NaN); };
        const engineSide = part('Materials') + part('Job fees') + part('Taxes');
        const haulRow = part('Hauling'); const formulasRow = part('Formulas');
        const sum = rows.filter(r => r[0] !== 'You pay' && iskAbbr(r[1]) !== null).reduce((a, r) => a + (iskAbbr(r[1]) ?? 0), 0);
        // The tap sees every engine answer (pass-1 job lists, other prices, the drawn plan): the drawn one is the answer whose total the Split rows explain.
        const plans = JSON.parse(String(await q<string>(`JSON.stringify((window.__plans || []).filter(p => p.total != null).slice(-12).map(p => ({ final: p.final, jobs: p.jobs.length, buy: p.buy, fees: p.fees, total: p.total })))`) ?? '[]')) as { final: boolean; jobs: number; buy: string | null; fees: string | null; total: string }[];
        probes.push('', `I-M1-pay-total You pay ${pay}; Cost after stock ${after}; split rows ${J(rows)}; last engine answers ${J(plans)}; plan-state "${flat(await T('[data-t="plan-state"]'))}"`);
        if (pay === null || Number.isNaN(pay)) fail('I-M1-pay-total: the "You pay" tile shows no figure');
        if (after === null || Number.isNaN(after)) fail('I-M1-pay-total: the "Cost after stock" line shows no figure');
        else if (pay !== null && !Number.isNaN(pay)) {
          const tol = (v: number) => Math.max(5, Math.abs(v) * 6e-3); // the tile rounds to 3 significant digits (M) or 2 decimals (B)
          if (Math.abs(pay - after) > tol(pay)) finding(`I-M1-pay-total: You pay ${pay} differs from Cost after stock ${after}`);
          if (Math.abs(pay - sum) > tol(pay) * 4) finding(`I-M1-pay-total: the Split rows add up to ${sum}, not You pay ${pay}`);
          // The engine's cost.total is Materials + Job fees + Taxes + the packaged haul (inside the Hauling row); You pay adds the top-up (also inside Hauling) and the formulas.
          const hit = plans.map(x => Number(x.total) / 100).filter(t => t + tol(t) >= engineSide && t - tol(t) <= engineSide + haulRow);
          if (hit.length === 0) finding(`I-M1-pay-total: no engine answer has a total between the Split rows Materials + Job fees + Taxes ${engineSide} and that plus Hauling ${haulRow}; last totals ${J(plans.map(x => Number(x.total) / 100))}`);
          else {
            const t = hit[hit.length - 1]!;
            if (pay + tol(pay) < t + formulasRow || pay - tol(pay) > t + haulRow + formulasRow) finding(`I-M1-pay-total: You pay ${pay} is outside the engine total ${t} + Hauling ${haulRow} + Formulas ${formulasRow}`);
          }
        }
      }, { narrow: true, scroll: '[data-t="you-pay"]' });
      await step('I-S0-22-home-structure', async () => {
        await pickHomeW('Sotiyo', 'Sotiyo', 'I-S0-22');
        await see('structure market state or a row source', 90_000, '[data-t="decision-row"]');
        await sleep(6000); await settleL(); await totalBuyPriced('I-S0-22');
        const src = await sources();
        probes.push('', `I-S0-22 Home = fixture Sotiyo: setup "${await homeLine()}"; sources ${J([...new Set(src)])}; market state "${await T('[data-t="mm-state"]')}"; total-buy "${flat(await T('[data-t="total-buy"]'))}"`);
        if (!src.some(t => /Home/.test(t))) fail(`I-S0-22: no row names Home with a structure Home: ${J([...new Set(src)])}`);
        if (!src.some(t => /Home\s.*Jita\s\+\shaul/.test(t) || /Home/.test(t))) fail('I-S0-22: no source line');
      }, { narrow: true, scroll: '[data-t="decision-row"]' });
      await step('I-S0-23-home-station', async () => {
        // A real station: the Perimeter fixture station (60009000) through "new station" and the system search, with a book at 85% of Jita (set in the first eye() of the part, before the region book is cached).
        await openDrawer();
        if (!(await has('[data-t="assume-home-picker"] select[data-t="my-market"]'))) await setValue('[data-t="home-structure"]', 'Perimeter', 'change');
        await waitFor('the bound picker', 60_000, () => has('[data-t="assume-home-picker"] select[data-t="my-market"]'));
        await q<boolean>(`(() => { const s = document.querySelector('[data-t="assume-home-picker"] select[data-t="my-market"]'); s.value = 'new-station'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        await waitFor('the system field', 30_000, () => has('[data-t="mm-system"]'));
        await setValue('[data-t="mm-system"]', 'Perimeter');
        await q<boolean>(`(() => { const i = document.querySelector('[data-t="mm-system"]'); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true })); return true; })()`);
        await waitFor('the fixture station in the station list', 60_000, async () => (await q<boolean>(`!![...document.querySelectorAll('[data-t="mm-station"] option')].find(o => o.value === '60009000')`)) === true);
        await q<boolean>(`(() => { const s = document.querySelector('[data-t="mm-station"]'); s.value = '60009000'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        await settleL(); await sleep(3000); await settleL(); await totalBuyPriced('I-S0-23');
        const src = await sources(); const homeRow = await homeLine();
        probes.push('', `I-S0-23 Home = a station: setup "${homeRow}"; sources ${J([...new Set(src)])}`);
        if (!/Fixture Station|Perimeter/i.test(homeRow)) fail(`I-S0-23: the setup line does not name the fixture station: "${homeRow}"`);
        if (!src.some(t => /Home/.test(t))) fail(`I-S0-23: no row source names Home with a station Home: ${J([...new Set(src)])}`);
      }, { narrow: true, scroll: '[data-t="decision-row"]' });
      await step('I-S0-24-home-off', async () => {
        await openDrawer();
        await q<boolean>(`(() => { const c = document.querySelector('[data-t="home-use"]'); if (!c || !c.checked) return false; c.checked = false; c.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        await settleL(); await totalBuyPriced('I-S0-24');
        const src = await sources();
        probes.push('', `I-S0-24 Home off: setup "${await homeLine()}"; sources ${J([...new Set(src)])}`);
        if (!src.every(t => /Jita.*\+\shaul/.test(t))) fail(`I-S0-24: a row is not "Jita + haul" with Home off: ${J([...new Set(src)])}`);
      }, { narrow: true, scroll: '[data-t="decision-row"]' });
      const haulBefore: Record<string, string> = {};
      await step('I-S0-25-haul-empty', async () => {
        // hauling is left out only when all four drawer fields are empty
        await openDrawer();
        for (const v of ['rate', 'coll', 'max', 'min'] as const) haulBefore[v] = String(await q<string>(`document.querySelector('[data-t="haul-set"][data-v="${v}"]')?.value ?? ''`));
        for (const v of ['rate', 'coll', 'max', 'min'] as const) await setHaul(v, '');
        await waitFor('the hauling change line', 60_000, async () => /Hauling/i.test(await T('[data-t="change-line"]')));
        await settleL();
        await totalBuyPriced('I-S0-25');
        const src = await sources(); const px = await pxs();
        probes.push('', `I-S0-25 hauling cleared: change "${flat(await T('[data-t="change-line"]'))}"; sources ${J([...new Set(src)])}; sell cells with haul ${J(pxOn)} and without ${J(px)}`);
        if (src.some(t => /haul/.test(t))) fail(`I-S0-25: a row source still names hauling: ${J([...new Set(src)])}`);
        const diffs = px.map((t, i) => (pxOn[i] !== undefined ? num(pxOn[i]!) - num(t) : 0));
        if (diffs.some(d => d < -1e-9)) fail(`I-S0-25: a landed price is below the Jita price: ${J(diffs)}`);
        if (!diffs.some(d => d > 0)) probes.push('FINDING: I-S0-25 info: no sell cell differs between hauling on and off (the landed prices read like Jita in both)');
        await toReview();
        probes.push(`I-S0-25 Review with no hauling: tile "${flat(await T('[data-t="haul-tile"]'))}"; off notice "${flat(await T('[data-t="haul-off-notice"]'))}"`);
        await backToBuild();
      }, { narrow: true, scroll: '[data-t="change-line"]' });

      // The project to keep: hauling back on (Reset on its row) and Home at the fixture Sotiyo, then Create.
      // A fresh change first: the change line does not survive the round trip to Review, and Reset shows only while a change is on the line.
      try { await setHaul('rate', '2600'); await waitFor('the change line with Reset', 60_000, () => has('[data-t="change-reset"]')); } catch { /* the fallback below types the fields back */ }
      if (await has('[data-t="change-reset"]')) await click('[data-t="change-reset"]', '', 30_000);
      else {
        // The change line does not survive the round trip to Review, so hauling is typed back into the four drawer fields.
        probes.push('FINDING: I-S0 info: no change line (Reset) after the Review round trip; hauling restored through the drawer fields');
        await openDrawer();
        for (const v of ['rate', 'coll', 'max', 'min'] as const) await setHaul(v, haulBefore[v] ?? '');
      }
      await settleL();
      try { await pickHomeW('Sotiyo', 'Sotiyo', 'I-S0 create'); } catch (e) { probes.push(`FINDING: I-S0 info: Home stays off for the saved project: ${e instanceof Error ? e.message : e}`); }
      await toReview();
      await click('[data-t="create"]', '', 120_000);
      await sleep(4000);
      await see('Create returns to the list', 150_000, '[data-t="project-card"]');
      const NAME = await newestName();
      const P0 = await projOf(NAME);
      probes.push('', `I-S0 saved project "${NAME}": head revision ${P0.headRev}, cost ${P0.cost}, jobs ${P0.jobs}, facts ${P0.facts}`);
      await reload(); await tap();
      await openProject(NAME, 'prices');
      await see('the Assumptions', 90_000, '[data-t="assumptions"]');
      await settleL();

      // ===== B: the saved project's Prices page =====
      await step('I-S0-27-sell-buy-sell', async () => {
        const a = await projOf(NAME);
        const homeA = await row('home'); const haulA = await row('hauling');
        await click('[data-t="price-basis"] button', 'buy', 30_000);
        await waitHead(NAME, a.headRev + 1, 'I-S0-27 buy');
        await click('[data-t="price-basis"] button', 'sell', 30_000);
        await waitHead(NAME, a.headRev + 2, 'I-S0-27 sell');
        const c = await projOf(NAME);
        const homeC = await row('home'); const haulC = await row('hauling');
        probes.push('', `I-S0-27 sell -> buy -> sell: revision ${a.headRev} -> ${c.headRev}; cost ${a.cost} -> ${c.cost}; Home row "${homeA}" -> "${homeC}"; Hauling row "${haulA}" -> "${haulC}"`);
        { const na = Number(a.cost); const nc = Number(c.cost); probes.push(`I-S0-27 Create total ${a.cost}, re-priced sell total ${c.cost}${Number.isFinite(na) && Number.isFinite(nc) ? `, difference ${nc - na}` : ''}`); }
        if (c.cost !== a.cost) fail(`I-S0-27: the re-priced sell total (${c.cost}) is not Create's total (${a.cost}); Create and re-price plan on different stock`);
        if (homeA !== homeC || haulA !== haulC) fail('I-S0-27: Home or Hauling changed across the side changes');
        if (/not included/i.test(haulC)) fail('I-S0-27: hauling is off after the side changes');
      }, { narrow: true, scroll: '[data-t="assume-row"][data-id="hauling"]' });
      await step('I-S0-26-jita-buy-undo', async () => {
        const a = await projOf(NAME);
        await click('[data-t="price-basis"] button', 'buy', 30_000);
        await waitHead(NAME, a.headRev + 1, 'I-S0-26');
        const b = await projOf(NAME);
        probes.push('', `I-S0-26 side now "${await sideNow()}"; sell -> buy: change "${flat(await T('[data-t="basis-change"]'))}"; revision ${a.headRev} -> ${b.headRev}; cost ${a.cost} -> ${b.cost}`);
        const rbA = JSON.parse(await revOf(a.id, a.headRev)) as { pb: unknown };
        await click('[data-t="change-undo"]');
        await settleL();
        await waitHead(NAME, b.headRev + 1, 'I-S0-26 undo');
        const c = await projOf(NAME);
        const rbC = JSON.parse(await revOf(c.id, c.headRev)) as { pb: unknown };
        if (canonJ(rbC.pb) !== canonJ(rbA.pb)) fail(`I-S0-26: the price basis after Undo ${J(rbC.pb)} is not the basis before ${J(rbA.pb)}`);
        probes.push(`I-S0-26 after Undo: revision ${c.headRev}; cost ${c.cost} (before ${a.cost}, the sell re-price from I-S0-27); exact: ${c.cost === a.cost}`);
        if (c.cost !== a.cost) fail(`I-S0-26: the total after Undo (${c.cost}) is not the total before (${a.cost})`);
        if (b.cost === a.cost) probes.push('FINDING: I-S0-26 info: sell and buy price the project the same');
      }, { narrow: true, scroll: '[data-t="assume-row"][data-id="prices"]' });
      await step('I-S0-28-home-change', async () => {
        const a = await projOf(NAME);
        await pickHome('Amarr', 'I-S0-28');
        await waitHead(NAME, a.headRev + 1, 'I-S0-28');
        const b = await projOf(NAME);
        probes.push('', `I-S0-28 Home change: change "${flat(await T('[data-t="basis-change"]'))}"; Home row "${await row('home')}"; cost ${a.cost} -> ${b.cost}`);
        if (!(await has('[data-t="basis-change"]'))) fail('I-S0-28: no change line after the Home change');
        const rbA = JSON.parse(await revOf(a.id, a.headRev)) as { pb: unknown };
        await click('[data-t="change-undo"]');
        await settleL();
        await waitHead(NAME, b.headRev + 1, 'I-S0-28 undo');
        const c = await projOf(NAME);
        const rbC = JSON.parse(await revOf(c.id, c.headRev)) as { pb: unknown };
        if (canonJ(rbC.pb) !== canonJ(rbA.pb)) fail(`I-S0-28: the price basis after Undo ${J(rbC.pb)} is not the basis before ${J(rbA.pb)}`);
        probes.push(`I-S0-28 after Undo: cost ${c.cost} (before ${a.cost}); exact: ${c.cost === a.cost}; Home row "${await row('home')}"`);
        if (c.cost !== a.cost) fail(`I-S0-28: the total after Undo (${c.cost}) is not the total before (${a.cost})`);
      }, { narrow: true, scroll: '[data-t="assume-row"][data-id="home"]' });
      await step('I-S0-29-haul-edit', async () => {
        const a = await projOf(NAME);
        const text0 = flat(await T('[data-t="assume-haul"]'));
        await click('[data-t="haul-edit"]');
        await waitFor('the haul form', 30_000, () => has('[data-t="haul-form"]'));
        const vals = await q<string>(`JSON.stringify([...document.querySelectorAll('[data-t="haul-form"] input')].map(i => i.value))`);
        probes.push('', `I-S0-29 haul text "${text0}"; form values ${vals}`);
        if ((JSON.parse(String(vals)) as string[]).filter(v => v !== '').length !== 4) fail(`I-S0-29: the Edit form does not show all four values: ${vals}`);
        await setValue('[data-t="defaults-rate"]', '3000');
        await pressUntilGone('[data-t="haul-save"]', 'Save', '[data-t="haul-form"]');
        await settleL(); await waitHead(NAME, a.headRev + 1, 'I-S0-29');
        const b = await projOf(NAME);
        probes.push(`I-S0-29 rate 3000 saved: change "${flat(await T('[data-t="basis-change"]'))}"; haul text "${flat(await T('[data-t="assume-haul"]'))}"; cost ${a.cost} -> ${b.cost}`);
        if (!/Hauling/i.test(await T('[data-t="basis-change"]'))) fail('I-S0-29: the change line does not name Hauling');
        const rbA = JSON.parse(await revOf(a.id, a.headRev)) as { pb: unknown };
        await click('[data-t="change-undo"]'); await settleL();
        await waitHead(NAME, b.headRev + 1, 'I-S0-29 undo');
        const c = await projOf(NAME);
        const rbC = JSON.parse(await revOf(c.id, c.headRev)) as { pb: unknown };
        const text1 = flat(await T('[data-t="assume-haul"]'));
        probes.push(`I-S0-29 after Undo: haul text "${text1}" (before "${text0}"); cost ${c.cost} (before ${a.cost})`);
        if (canonJ(rbC.pb) !== canonJ(rbA.pb)) fail(`I-S0-29: the price basis after Undo ${J(rbC.pb)} is not the basis before ${J(rbA.pb)}`);
        if (c.cost !== a.cost) fail(`I-S0-29: the total after Undo (${c.cost}) is not the total before (${a.cost})`);
        if (text1 !== text0) fail(`I-S0-29: the hauling text after Undo "${text1}" is not the text before "${text0}"`);
        await saveHaul(async () => { await setValue('[data-t="defaults-minreward"]', ''); });
        await see('Hauling not included', 90_000, '[data-t="haul-off"]', 'Hauling not included');
        probes.push(`I-S0-29 one field cleared: chip "${flat(await T('[data-t="haul-off"]'))}"; change "${flat(await T('[data-t="basis-change"]'))}"`);
        await click('[data-t="change-undo"]'); await settleL();
      }, { narrow: true, scroll: '[data-t="assume-row"][data-id="hauling"]' });
      await step('I-S0-30-ro-market-pages', async () => {
        const seen: string[] = [];
        for (const nav of ['prices', 'materials', 'build']) {
          await openProject(NAME, nav);
          await see(`${nav} read-only market`, 90_000, '[data-t="my-market-mount"][data-id="project"]', 'Change for this project in Assumptions');
          seen.push(`${nav}: ${await T('[data-t="my-market-ro"]')} | ${await T('[data-t="my-market-hint"]')}`);
          if (await has('select[data-t="my-market"]')) fail(`I-S0-30: a picker select on the ${nav} page`);
        }
        probes.push('', `I-S0-30 project pages: ${seen.join(' || ')}`);
        await home(); await click('[data-t="nav-prices"]');
        // The Prices tab keeps the My market picker (since fb7b901f7): it edits the stored default.
        await see('Prices tab market picker', 60_000, 'select[data-t="my-market"]');
        probes.push(`I-S0-30 Prices tab: picker select present ${await has('select[data-t="my-market"]')}`);
      }, { narrow: true, scroll: '[data-t="my-market-mount"]' });
      await openProject(NAME, 'prices'); await see('the Assumptions', 90_000, '[data-t="assumptions"]'); await settleL();
      await step('I-S0-31-busy-lock', async () => {
        const a = await projOf(NAME);
        // One in-page expression: press the preset, then read the lock until the section reports busy (or 4 s pass), so the read cannot race the change.
        // A slow market read keeps the change running long enough to shoot the busy lock; the delay is cleared right after the shot.
        await eye({ delayMs: 12_000, delayPath: '/markets/' });
        const busy = await page<string>(`(async () => {
          const read = () => JSON.stringify({ aria: document.querySelector('section[data-t="assumptions"]')?.getAttribute('aria-busy') ?? null, opts: [...document.querySelectorAll('[data-t="longest-opt"]')].map(b => b.disabled), undo: [...document.querySelectorAll('[data-t="change-undo"]')].map(b => b.disabled), edits: [...document.querySelectorAll('[data-t="haul-edit"],[data-t="slots-edit"]')].map(b => b.disabled) });
          document.querySelector('[data-t="longest-opt"][data-id="1"]').click();
          let r = read(); const t0 = Date.now();
          while (Date.now() - t0 < 4000 && JSON.parse(r).aria !== 'true') { await new Promise(x => setTimeout(x, 20)); r = read(); }
          return r;
        })()`);
        probes.push('', `I-S0-31 while the change runs: ${busy}`);
        try {
          if ((JSON.parse(String(busy)) as { aria: string | null }).aria === 'true') await shootExtra('I-S0-31-busy-lock', '-busy');
          else probes.push('FINDING: I-S0-31 info: the section never reported aria-busy, so no busy shot was taken');
        } finally { await eye({ delayMs: 0, delayPath: '' }); }
        await settleL(); await waitHead(NAME, a.headRev + 1, 'I-S0-31 preset');
        const b = await projOf(NAME);
        probes.push(`I-S0-31 preset 14 days applied at once: revision ${a.headRev} -> ${b.headRev}; change "${flat(await T('[data-t="basis-change"]'))}"`);
        await click('[data-t="longest-opt"][data-id="5"]', '', 30_000);
        await waitFor('the Custom hours input', 30_000, () => has('[data-t="longest-custom"]'));
        await setValue('[data-t="longest-custom"]', '72', 'input');
        await sleep(2500);
        const c = await projOf(NAME);
        probes.push(`I-S0-31 typing 72 in Custom hours: revision ${b.headRev} -> ${c.headRev} (must not move)`);
        if (c.headRev !== b.headRev) fail('I-S0-31: typing in Custom hours changed the project before Apply');
        await click('[data-t="assume-apply"]', 'Apply', 30_000);
        await settleL(); await waitHead(NAME, b.headRev + 1, 'I-S0-31 apply');
        const d = await projOf(NAME);
        probes.push(`I-S0-31 Apply: revision ${c.headRev} -> ${d.headRev}`);
        if (!(JSON.parse(String(busy)) as { opts: boolean[] }).opts.every(x => x === true)) fail(`I-S0-31: the Longest job options were not all disabled while the change ran: ${String(busy)}`);
        await click('[data-t="longest-opt"][data-id="0"]', '', 30_000); await settleL();
      }, { narrow: true, scroll: '[data-t="assume-row"][data-id="longest"]' });

      // ===== slots and re-plans on a second saved project: Reinforced Carbon Fiber x840000 splits into jobs =====
      await toBuild('Reinforced Carbon Fiber', 57457, '840000');
      await toReview();
      await click('[data-t="create"]', '', 120_000);
      await sleep(4000);
      await see('Create returns to the list', 150_000, '[data-t="project-card"]');
      const RN = await newestName();
      await reload(); await tap();
      await openProject(RN, 'prices'); await see('the Assumptions', 90_000, '[data-t="assumptions"]'); await settleL();
      const R0 = await projOf(RN);
      const ids0 = await planIds(); const rev0 = await revOf(R0.id, R0.headRev);
      probes.push('', `I-S0 slots project "${RN}": head revision ${R0.headRev}, jobs ${R0.jobs}, plan job ids ${ids0.length}, rows "${await rows()}"`);
      const setCell = (i: number, v: string) => q<boolean>(`(() => { const c = document.querySelectorAll('[data-t="slot-cell"]'); if (!c[${i}]) return false; c[${i}].focus(); c[${i}].value = ${J(v)}; c[${i}].dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
      const openSlots = async () => { if (!(await has('[data-t="slots-table"]'))) { await click('[data-t="slots-edit"]'); await waitFor('the slots table', 30_000, () => has('[data-t="slots-table"]')); } };
      const closeSlots = async () => { if (await has('[data-t="slots-table"]')) await pressUntilGone('[data-t="slots-edit"]', 'Done', '[data-t="slots-table"]'); };
      await step('I-S0-32-slots-no-job', async () => {
        await openSlots();
        const a = await projOf(RN);
        await setCell(0, '1'); await setCell(1, '1');
        await settleL(); await waitHead(RN, a.headRev + 1, 'I-S0-32');
        const b = await projOf(RN);
        const idsB = await planIds(); const revB = await revOf(b.id, b.headRev);
        probes.push('', `I-S0-32 slots change, no started job: asked ${await has('[data-t="replan-prompt"]')}; revision ${a.headRev} -> ${b.headRev}; change "${flat(await T('[data-t="basis-change"]'))}"; jobs ${a.jobs} -> ${b.jobs}; finish ${a.finish} -> ${b.finish}; cost ${a.cost} -> ${b.cost}; job ids ${ids0.length} -> ${idsB.length}`);
        if (b.headRev !== a.headRev + 1) fail(`I-S0-32: the slots change wrote revision ${b.headRev}, not ${a.headRev + 1}`);
        if (await has('[data-t="replan-prompt"]')) fail('I-S0-32: a question was asked with no started job');
        await closeSlots();
        await click('[data-t="change-undo"]'); await settleL();
        await waitHead(RN, b.headRev + 1, 'I-S0-32 undo');
        const c = await projOf(RN);
        const idsC = await planIds(); const revC = await revOf(c.id, c.headRev);
        const same = J(idsC) === J(ids0);
        probes.push(`I-S0-32 Undo: asked ${await has('[data-t="undo-ask"]')}; revision ${b.headRev} -> ${c.headRev}; job ids equal revision ${a.headRev}'s: ${same}; stored job keys equal: ${J(knownOf(revC)) === J(knownOf(rev0))}; assume back: ${J((JSON.parse(revC) as { assume: unknown }).assume) === J((JSON.parse(rev0) as { assume: unknown }).assume)}; jobs ${c.jobs} (was ${a.jobs}); cost ${c.cost} (was ${a.cost})`);
        if (c.headRev !== b.headRev + 1) fail(`I-S0-32: Undo wrote revision ${c.headRev}, not ${b.headRev + 1}`);
        if (!same) fail('I-S0-32: the job ids after Undo are not the job ids before the change');
        if (canonJ((JSON.parse(revC) as { assume: unknown }).assume) !== canonJ((JSON.parse(rev0) as { assume: unknown }).assume)) fail('I-S0-32: the assumptions after Undo are not the ones before');
        if (revB === revC) probes.push('FINDING: I-S0-32 info: the changed revision and its Undo store the same assumptions');
      }, { narrow: true, scroll: '[data-t="assume-row"][data-id="slots"]' });
      // I-S0-33-slots-started: a known gap (KNOWN_GAPS), see there; no job is linked and no step runs for it.
      // I-S0-34-undo-ask: a known gap (KNOWN_GAPS); no step runs for it.

      // ===== C: Projects > Defaults =====
      await step('I-S0-35-defaults-edit', async () => {
        await reload(); await tap();
        const before = await projOf(NAME);
        const rb = await revOf(before.id, before.headRev);
        await home(); await click('[data-t="nav-projects"]');
        await click('[data-t="defaults-open"]', '', 30_000);
        await see('the defaults panel', 30_000, '[data-t="defaults-settings"]', 'Existing projects keep their own copy.');
        await click('[data-t="defaults-side"] button', 'buy', 30_000);
        await setValue('[data-t="defaults-settings"] [data-t="defaults-rate"]', '4000', 'change');
        await sleep(800);
        await q<boolean>(`(() => { const c = document.querySelectorAll('[data-t="defaults-slots"] [data-t="slot-cell"]'); if (!c[0]) return false; c[0].focus(); c[0].value = '5'; c[0].dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        await sleep(800);
        let homed = true;
        try {
          const ok = await q<boolean>(`(() => { const s = document.querySelector('[data-t="defaults-settings"] select[data-t="my-market"]'); if (!s) return false; const o = [...s.options].find(o => /Amarr/i.test(o.textContent)); if (!o) return false; s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
          homed = ok === true; await sleep(1500);
        } catch { homed = false; }
        const st = await readStore();
        const after = await projOf(NAME); const ra = await revOf(after.id, after.headRev);
        probes.push('', `I-S0-35 stored defaults after the edits (side buy, rate 4000, first slot cell 5, Home Amarr ${homed}): ${st}`);
        probes.push(`I-S0-35 existing project "${NAME}": revision ${before.headRev} -> ${after.headRev}; cost ${before.cost} -> ${after.cost}; stored revision unchanged: ${rb === ra}`);
        if (before.headRev !== after.headRev || before.cost !== after.cost || rb !== ra) fail('I-S0-35: editing the defaults changed an existing project');
        if (!/"side":"buy"/.test(st)) fail(`I-S0-35: the stored default side is not buy: ${st}`);
      }, { narrow: true, scroll: '[data-t="defaults-settings"]' });
      await step('I-S0-36-defaults-new-project', async () => {
        await toBuild('Rifter', 587);
        await openDrawer();
        const side36 = flat(String(await q<string>(`[...document.querySelectorAll('[data-t="basis-pick"][aria-pressed="true"]')].map(b => b.textContent.trim()).join(' | ')`)));
        const haul36 = await q<string>(`JSON.stringify([...document.querySelectorAll('[data-t="haul-set"]')].map(i => i.value))`);
        const slots36 = await q<string>(`JSON.stringify([...document.querySelectorAll('[data-t="slots-set"]')].map(i => i.value))`);
        probes.push('', `I-S0-36 a new wizard project after the defaults edit: setup "${await homeLine()}"; pressed side "${side36}"; haul fields ${haul36}; slot fields ${slots36}`);
        if (!/buy/i.test(side36)) fail(`I-S0-36: the new project does not start at the new default side (buy): "${side36}"`);
        if (!/4,?000/.test(String(haul36))) fail(`I-S0-36: the new project does not carry the new hauling rate: ${haul36}`);
      }, { narrow: true, scroll: '[data-t="setup-line"]' });
      if (await has('[data-t="cancel"]')) await click('[data-t="cancel"]');
      await defaultsOf(SEED);
      await page(`(async () => { const { Store } = await import('./store/store.js'); const s = await Store.open(window.eveCyno.storage); await s.clearMarket(); return 1; })()`);

      // ===== D: an old v1 project (a seeded one: it was made with no assumptions and no price basis) =====
      await reload(); await tap();
      await step('I-S0-37-v1-project', async () => {
        const V = 'Paused parts';
        await openProject(V, 'prices');
        await see('the v1 Prices page', 90_000, '[data-t="haul-off"]', 'Hauling not included');
        await settleL();
        const a = await projOf(V); const ra = await revOf(a.id, a.headRev);
        probes.push('', `I-S0-37 v1 project "${V}": rows "${await rows()}"; Use my defaults present ${await has('[data-t="use-defaults"]')}; pick "${await T('[data-t="price-basis-pick"]')}"; revision ${a.headRev}, cost ${a.cost}`);
        if (!(await has('[data-t="use-defaults"]'))) throw new Error('no "Use my defaults" on the v1 project');
        await click('[data-t="use-defaults"]', 'Use my defaults', 30_000);
        await settleL(); await waitHead(V, a.headRev + 1, 'I-S0-37');
        const b = await projOf(V);
        probes.push(`I-S0-37 Use my defaults: change "${flat(await T('[data-t="basis-change"]'))}"; revision ${a.headRev} -> ${b.headRev}; cost ${a.cost} -> ${b.cost}`);
        if (!/My defaults applied/.test(await T('[data-t="basis-change"]'))) fail('I-S0-37: no "My defaults applied" change line');
      }, { narrow: true, scroll: '[data-t="basis-change"]' });
      await step('I-S0-38-v1-undo', async () => {
        const V = 'Paused parts';
        const b = await projOf(V);
        await click('[data-t="change-undo"]'); await settleL();
        await waitHead(V, b.headRev + 1, 'I-S0-38');
        const c = await projOf(V);
        const r1 = await revOf(c.id, b.headRev - 1); const r3 = await revOf(c.id, c.headRev);
        const a1 = JSON.parse(r1) as { assume: { slotLimits?: unknown; longestJobS?: number } | null; pb: unknown }; const a3 = JSON.parse(r3) as typeof a1;
        probes.push('', `I-S0-38 Undo: revision ${b.headRev} -> ${c.headRev}; basis before ${J(a1.pb)} after ${J(a3.pb)}; slot limits before ${J(a1.assume?.slotLimits ?? null)} after ${J(a3.assume?.slotLimits ?? null)}; longest ${a1.assume?.longestJobS ?? null} -> ${a3.assume?.longestJobS ?? null}; cost now ${c.cost}`);
        if (canonJ(a1.pb) !== canonJ(a3.pb)) fail('I-S0-38: the price basis after Undo is not the one before "Use my defaults"');
        if (J(a1.assume?.slotLimits ?? null) !== J(a3.assume?.slotLimits ?? null) || (a1.assume?.longestJobS ?? null) !== (a3.assume?.longestJobS ?? null)) fail('I-S0-38: slot limits or the longest job changed across "Use my defaults" and Undo');
      }, { narrow: true, scroll: '[data-t="assume-row"][data-id="prices"]' });

      // ===== E (last): a store from a newer version (schema 6), on the throwaway profile =====
      // The restore runs after the shot (not inside the act), so the shot shows the newer-version message; it runs even when the step throws.
      const file39 = path.join(app.getPath('userData'), 'plugins', ID, 'storage.json');
      let orig39: string | null = null;
      try {
      await step('I-S0-39-newer-store', async () => {
        host.unload(ID);
        const file = file39;
        if (!file.startsWith(os.tmpdir() + path.sep) || !fs.existsSync(file)) throw new Error('no storage.json of a throwaway profile');
        const cryptoM = await import('node:crypto'); const sha = async () => cryptoM.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16);
        const orig = fs.readFileSync(file, 'utf8');
        orig39 = orig;
        {
          const obj = JSON.parse(orig) as Record<string, { schema?: number }>;
          if (obj.meta === undefined) throw new Error('storage.json has no meta key');
          obj.meta.schema = 6;
          fs.writeFileSync(file, JSON.stringify(obj));
          const h0 = await sha();
          await host.restart(ID);
          try { await ready(); } catch { /* the error view has no nav */ }
          await see('the newer-version message', 60_000, '[data-t="msg-error"]', 'This data was saved by a newer version of Industry. Update Industry to open it. Nothing was changed.');
          const h1 = await sha();
          const hasRetry = await has('[data-t="retry"]');
          probes.push('', `I-S0-39 schema 6: message "${flat(await T('[data-t="msg-error"]'))}"; Try again present ${hasRetry}; store bytes ${h0} -> ${h1}, unchanged: ${h0 === h1}`);
          if (!hasRetry) fail('I-S0-39: no "Try again" button on the newer-store message');
          await click('[data-t="retry"]', 'Try again', 30_000); await sleep(3000);
          const h2 = await sha();
          probes.push(`I-S0-39 after Try again: still shown ${await has('[data-t="msg-error"]')}; store bytes ${h2}, unchanged: ${h2 === h0}`);
          if (h1 !== h0 || h2 !== h0) fail('I-S0-39: the store bytes changed');
        }
      }, { narrow: true });
      } finally {
        if (orig39 !== null) {
          host.unload(ID);
          fs.writeFileSync(file39, orig39);
          await host.restart(ID);
          await ready();
        }
      }
    });

    // ---- An Avatar with no place that can build the hull (a reported case) -------------------------------------
    await part('blocked', async () => {
      await reload();
      const T = async (sel: string) => String(await q<string>(`[...document.querySelectorAll(${J(sel)})].map(n => n.textContent.trim()).join(' | ')`) ?? '');
      const saved = await page<string | null>(`(async () => { const { Store } = await import('./store/store.js'); const s = await Store.open(window.eveCyno.storage); const f = s.listFacilities().find(x => x.label === '0-HDC8 - Fixture Sotiyo'); if (!f) return null; const j = JSON.stringify(f); if (!(await s.deleteFacility(f.id))) return null; return j; })()`);
      if (saved === null) throw new Error('the blocked part: the 0-HDC8 - Fixture Sotiyo facility was not found or could not be deleted');
      log('BLOCKED fixture Sotiyo deleted from the facility list');
      try {
        await reload();
        await step('I-IR-05-where-blocked', async () => {
          await newProject(); await pickTarget('Avatar', AVATAR); await next(2);
          await see('where warning', 120_000, '[data-t="where-warning"]', 'None of your places can build', 'Sotiyo');
          log(`IR05 where-warning: ${await T('[data-t="where-warning"]')}`);
        }, { vnarrow: true, scroll: '[data-t="where-warning"]' });
        await step('I-IR-06-bob-blocked', async () => {
          for (const n of [3, 4, 5, 6]) await next(n);
          await see('blocked decision row', 120_000, '[data-t="decision-row"] [data-t="blocked-note"]', 'Blocked:');
          await see('edit places', 10_000, '[data-t="edit-places"]', 'Edit places');
          await sleep(1500);
          const notes = await T('[data-t="blocked-note"]');
          const rowsText = await q<string>(`[...document.querySelectorAll('[data-t="decision-row"]')].filter(r => r.querySelector('[data-t="blocked-note"]')).map(r => r.textContent.replace(/\\s+/g, ' ').trim()).join(' || ')`);
          // The blocked row without its note (and the Edit places link): what is left must show no duration. A regex over the row text cannot tell where the note ends.
          const rest = await q<string>(`[...document.querySelectorAll('[data-t="decision-row"]')].filter(r => r.querySelector('[data-t="blocked-note"]')).map(r => { const c = r.cloneNode(true); c.querySelectorAll('[data-t="blocked-note"], [data-t="edit-places"]').forEach(n => n.remove()); return c.textContent.replace(/\\s+/g, ' ').trim(); }).join(' || ')`);
          // Every form the UI prints: dur() "42 min", "6 h", "5 h 20 min", "1 d 9 h"; days() "+0.4 d", "+3 d".
          const dur = /\b\d+(?:\.\d+)?\s*(?:d|h|min)\b/i.test(String(rest ?? ''));
          log(`IR06 text left after removing the note and Edit places: ${String(rest).slice(0, 300)}`);
          log(`IR06 blocked-note: ${notes}; blocked rows: ${String(rowsText).slice(0, 500)}; duration-like text outside the note: ${dur}`);
          probes.push('', `I-IR-06 blocked-note (F6): ${notes}`, `I-IR-06 blocked rows (F4): ${String(rowsText).slice(0, 500)}; duration-like text outside the note ${dur}`);
          const noteOk = await q<boolean>(`[...document.querySelectorAll('[data-t="blocked-note"]')].some(n => n.textContent.trim().startsWith('Blocked:'))`);
          const rowEdit = await q<boolean>(`[...document.querySelectorAll('[data-t="decision-row"]')].some(r => r.querySelector('[data-t="blocked-note"]') && r.querySelector('[data-t="edit-places"]'))`);
          if (noteOk !== true) throw new Error(`I-IR-06: no blocked-note starts with "Blocked:" (notes: ${notes})`);
          if (rowEdit !== true) throw new Error('I-IR-06: the blocked decision-row has no edit-places button');
          if (dur) throw new Error(`I-IR-06: the blocked row shows duration-like text outside the note: ${String(rest).slice(0, 300)}`);
        }, { vnarrow: true, scroll: '[data-t="blocked-note"]' });
        await step('I-IR-07-review-blocked', async () => {
          await next(7);
          await see('blocked step', 120_000, '[data-t="blocked-step"]');
          await see('edit places', 10_000, '[data-t="edit-places"]');
          await sleep(2000);
          const bs = await T('[data-t="blocked-step"]');
          const nbs = await q<number>(`document.querySelectorAll('[data-t="blocked-step"]').length`);
          const tile = await q<string>(`(() => { const e = [...document.querySelectorAll('*')].filter(x => x.children.length === 0 && x.textContent.trim() === 'Done in')[0]; return e && e.parentElement ? e.parentElement.textContent.replace(/\\s+/g, ' ').trim() : 'no Done in tile'; })()`);
          const checks = await T('[data-t="review-check"]');
          const more = await T('[data-t="assumed-more"]');
          const nchips = await q<number>(`document.querySelectorAll('[data-t="review-check"]').length`);
          log(`IR07 blocked-step x${nbs}: ${bs}`);
          log(`IR07 stage-state: ${await T('[data-t="stage-state"]')}; create-reason: ${await T('[data-t="create-reason"]')}; plan-state: ${await T('[data-t="plan-state"]')}`);
          log(`IR07 duration tile: ${tile}; review-check x${nchips}: ${checks}; assumed-more: ${more}`);
          probes.push('', `I-IR-07 blocked-step x${nbs} (Review): ${bs}`, `I-IR-07 stage-state ${await T('[data-t="stage-state"]')}; create-reason ${await T('[data-t="create-reason"]')}`, `I-IR-07 duration tile (F4): ${tile}`, `I-IR-07 F2 review-check x${nchips}: ${checks}; assumed-more: ${more}`);
          const stage = await T('[data-t="stage-state"]');
          const create = await q<{ found: boolean; disabled: boolean }>(`(() => { const b = document.querySelector('[data-t="create"]'); return { found: !!b, disabled: !!b && (b.disabled || b.getAttribute('aria-disabled') === 'true') }; })()`);
          const partial = await T('[data-t="partial-plan"]');
          const reasonText = await T('[data-t="create-reason"]');
          const title = await q<string>(`(() => { const l = [...document.querySelectorAll('.in-tile .in-lab')].find(x => x.textContent.trim() === 'Done in'); if (!l) return 'no Done in tile'; const t = l.parentElement; return [...t.querySelectorAll('[title]')].map(e => e.getAttribute('title')).join(' | ') || (t.getAttribute('title') ?? ''); })()`);
          const tileValue = await q<string>(`(() => { const l = [...document.querySelectorAll('.in-tile .in-lab')].find(x => x.textContent.trim() === 'Done in'); const v = l && l.parentElement ? l.parentElement.querySelector('.in-big') : null; return v ? v.textContent.trim() : ''; })()`);
          const texts = await q<string[]>(`[...document.querySelectorAll('[data-t="review-check"]')].map(n => n.textContent.trim())`) ?? [];
          const assumedChips = texts.filter(t => /you do not own .* assumed/i.test(t));
          const outsideChips = texts.filter(t => /are outside the places you ticked/i.test(t));
          const perName = texts.filter(t => /^(?!\d+ (blueprints?|reaction formulas?|blueprints and formulas) ).* is outside the places you ticked/i.test(t));
          const outsideMore = await q<{ n: number; exp: string | null; text: string }>(`(() => { const b = document.querySelectorAll('[data-t="outside-more"]'); return { n: b.length, exp: b[0] ? b[0].getAttribute('aria-expanded') : null, text: b[0] ? b[0].textContent.trim() : '' }; })()`);
          const nAssumedMore = await q<number>(`document.querySelectorAll('[data-t="assumed-more"]').length`);
          const cells = await q<Array<{ w: number; h: number; lh: number; t: string }>>(`[...document.querySelectorAll('[data-t="review-stage"]')].map(r => { const c = r.querySelector('[data-l="Duration"]') ?? r.children[2] ?? r.lastElementChild; const cs = getComputedStyle(c); const fs = parseFloat(cs.fontSize) || 14; const lh = cs.lineHeight === 'normal' ? fs * 1.25 : parseFloat(cs.lineHeight); const b = c.getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height * 10) / 10, lh: Math.round(lh * 10) / 10, t: c.textContent.trim() }; })`) ?? [];
          log(`IR07 checks: create=${J(create)} partial-plan="${partial}" create-reason="${reasonText}" longest="${tileValue}" title="${title}" assumed=${J(assumedChips)} outside=${J(outsideChips)} outside-more=${J(outsideMore)}; duration cells ${J(cells)}`);
          probes.push('', `I-IR-07 duration cells (width, height, line-height at ${size[0]}px): ${J(cells)}`);
          if (nbs !== 1) throw new Error(`I-IR-07: expected exactly one blocked-step (the hull), saw ${nbs}: ${bs}`);
          if (!/Blocked/.test(stage)) throw new Error(`I-IR-07: no stage-state reads "Blocked" (saw "${stage}")`);
          if (!create?.found) throw new Error('I-IR-07: no Create button');
          if (create.disabled) throw new Error(`I-IR-07: Create is off, but the parts are planned so it must be on (create-reason "${reasonText}")`);
          if (partial === '') throw new Error('I-IR-07: Create is on but partial-plan is missing');
          if (reasonText !== '') throw new Error(`I-IR-07: Create is on but create-reason shows "${reasonText}"`);
          if (tileValue === '' || tileValue === '—') throw new Error(`I-IR-07: Done in shows "${tileValue}", expected a duration (the parts are planned); tile: ${tile}`);
          if (!/not counted/i.test(title ?? "") || !/Hull assembly/.test(title ?? "")) throw new Error(`I-IR-07: Done in title does not say the blocked Hull assembly is not counted (title "${title}")`);
          if (assumedChips.length !== 1) throw new Error(`I-IR-07: expected exactly one "you do not own ... assumed" chip, saw ${assumedChips.length}: ${J(texts)}`);
          if (nAssumedMore !== 1) throw new Error(`I-IR-07: expected one assumed-more button, saw ${nAssumedMore}`);
          if (outsideChips.length !== 1 || !/^\d+ /.test(outsideChips[0]!)) throw new Error(`I-IR-07: expected one numbered "are outside the places you ticked" chip, saw ${J(outsideChips)}`);
          if (perName.length !== 0) throw new Error(`I-IR-07: per-name outside chips remain: ${J(perName)}`);
          if (outsideMore?.n !== 1 || outsideMore.exp !== 'false') throw new Error(`I-IR-07: outside-more must be one button with aria-expanded "false", saw ${J(outsideMore)}`);
          const duration = await q<number>(`[...document.querySelectorAll('[data-t="review-stage"]')].filter(r => r.querySelector('[data-l="Duration"]')).length`);
          log(`IR07 review-stage rows ${cells.length}, with a Duration cell found by data-l: ${duration}; the cell is children[${await q<string>(`[...document.querySelectorAll('[data-t="review-stage"]')].map(r => [...r.children].findIndex(c => c.getAttribute('data-l') === 'Duration')).join(',')`)}]`);
          if (cells.length === 0) throw new Error('I-IR-07: no review-stage rows to measure');
          if (duration !== cells.length) throw new Error(`I-IR-07: ${cells.length} review-stage rows but ${duration} have a Duration cell (data-l="Duration")`);
          const facilityChips = texts.filter(t => /place of a facility/i.test(t));
          log(`IR07 facility-place chips: ${J(facilityChips)}`);
          probes.push(`I-IR-07 facility-place chips: ${J(facilityChips)}`);
          const uuidChips = texts.filter(t => /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(t));
          if (uuidChips.length > 0) throw new Error(`I-IR-07: a review-check chip shows an id: ${J(uuidChips)}`);
          const wrapped = cells.filter(c => c.h > 1.5 * c.lh);
          if (wrapped.length > 0) throw new Error(`I-IR-07: Duration wraps at ${size[0]}px (height > 1.5 x line-height): ${J(wrapped)}`);
        }, { narrow: true, vnarrow: true });
        await step('I-IR-08-review-names', async () => {
          const st = () => q<{ list: boolean; alist: boolean; exp: string | null; text: string; focus: boolean; order: string; names: string }>(`(() => { const b = document.querySelector('[data-t="outside-more"]'); const o = document.querySelector('[data-t="outside-list"]'); const a = document.querySelector('[data-t="assumed-list"]'); return { list: !!o, alist: !!a, exp: b ? b.getAttribute('aria-expanded') : null, text: b ? b.textContent.trim() : '', focus: !!b && document.activeElement === b, order: o && a ? ((a.compareDocumentPosition(o) & Node.DOCUMENT_POSITION_FOLLOWING) ? 'assumed before outside' : 'outside before assumed') : 'missing', names: o ? o.textContent : '' }; })()`);
          await q<boolean>(`(() => { const b = document.querySelector('[data-t="outside-more"]'); window.__outsideBtn = b; if (b) b.focus(); return !!b; })()`);
          await click('[data-t="outside-more"]');
          await waitFor('the outside names', 10_000, async () => (await st())?.list === true);
          const one = await st();
          const kept = await q<boolean>(`!!window.__outsideBtn && window.__outsideBtn.isConnected && window.__outsideBtn === document.querySelector('[data-t="outside-more"]')`);
          log(`IR08 after outside-more: ${J(one)}; button node kept: ${kept}`);
          if (!one?.names.includes('Avatar Blueprint')) throw new Error(`I-IR-08: outside-list lacks "Avatar Blueprint": "${one?.names}"`);
          if (one.exp !== 'true') throw new Error(`I-IR-08: outside-more aria-expanded is ${one.exp}, expected "true"`);
          if (one.text !== 'Hide names') throw new Error(`I-IR-08: outside-more reads "${one.text}", expected "Hide names"`);
          if (!one.focus) throw new Error('I-IR-08: focus left the outside-more button after it was pressed');
          if (kept !== true) throw new Error('I-IR-08: the outside-more button node was replaced (the toggle did not work in place)');
          await click('[data-t="assumed-more"]');
          await waitFor('the assumed names', 10_000, async () => (await st())?.alist === true);
          const two = await st();
          log(`IR08 after assumed-more: ${J(two)}`);
          if (!two?.alist) throw new Error('I-IR-08: assumed-list did not show');
          if (!two.list) throw new Error('I-IR-08: opening assumed-more closed outside-list');
          if (two.order !== 'assumed before outside') throw new Error(`I-IR-08: DOM order is ${two.order}, expected assumed-list before outside-list`);
          probes.push('', `I-IR-08 outside names open (focus kept ${one.focus}, node kept ${kept}); then both lists open, order: ${two.order}`);
        }, { narrow: true, vnarrow: true, scroll: '[data-t="outside-list"]' });
        if (await has('[data-t="cancel"]')) await click('[data-t="cancel"]');
      } finally {
        await page(`(async () => { const { Store } = await import('./store/store.js'); const s = await Store.open(window.eveCyno.storage); await s.putFacility(JSON.parse(${J(saved)})); return 1; })()`);
        await reload();
        log('BLOCKED fixture Sotiyo put back');
      }
    });

    // ---- Assist off, then no Assets ------------------------------------------------------------------------------------
    await part('off', async () => {
      await page(`(async () => { const { Store } = await import('./store/store.js'); const s = await Store.open(window.eveCyno.storage); await s.setSettings({ ...(s.getSettings?.() ?? {}), assist: false }); return 1; })()`);
      await reload();
      await step('I-SCH-05-assist-off', async () => { await openProject('Avatar', 'jobs'); await click('[data-t="view-tab"][data-id="assist"]'); await waitFor('the off badge on the Assist tab', 60_000, async () => (await q<boolean>(`document.querySelector('[data-t="view-tab"][data-id="assist"]').textContent.includes('off')`)) === true); }, { differs: 'the Assist tab is still there, with an "off" badge' });
    });

    // ---- A corrupt storage file (protocol: unreachable list). Last, since it loses the seeded projects. -----------------
    await part('corrupt', async () => {
      host.unload(ID);
      const file = path.join(app.getPath('userData'), 'plugins', ID, 'storage.json');
      if (!file.startsWith(os.tmpdir() + path.sep) || !fs.existsSync(file)) throw new Error('no storage.json of a throwaway profile to corrupt');
      fs.writeFileSync(file, '{ not json');
      await host.restart(ID);
      await ready();
      await sleep(2000);
      await grab('probe-corrupt-storage.png');
      const seen = (await text()).replace(/\s+/g, ' ').slice(0, 400);
      const kept = fs.readdirSync(path.dirname(file)).filter(f => f !== 'storage.json');
      log(`PROBE corrupt-storage files=${J(kept)} page=${seen}`);
      probes.push('', 'Probe, corrupt storage.json (probe-corrupt-storage.png): ' + `files beside it ${J(kept)}; the page reads "${seen.replace(/\|/g, '/')}"`);
    });

    const unknown = await (await fetch(`${shim}/__eye`)).json() as { unknown: string[] };
    log(`SHIM unknown upstream paths: ${J(unknown.unknown)}`);
    clearTimeout(limit);
    if (unknown.unknown.length > 0) fail(`${unknown.unknown.length} unknown upstream paths`);
    if (rateLimited > 0) fail(`${rateLimited} "paused after too many ESI errors" lines (the ESI error budget was spent)`);
    log(`INFO ${shareTotal} "plugin rate share exhausted" lines in the run`);
    finish(failures.length === 0, failures.length ? `FAILED: ${failures.length} asserts: ${failures.join('; ').slice(0, 600)}` : '');
  } catch (e) {
    log(`ERROR ${e instanceof Error ? e.stack : String(e)}`);
    clearTimeout(limit);
    finish(false, e instanceof Error ? e.message : String(e));
  }
  void app;
}
