// Node-only self-test of the `fit` host methods (no Electron, no engine process): node dist/selftest-fitmethods.js
// Covers pick, the caps and the error table. A fake engine stands behind the bridge. Check ids: FM-*.
// The registered definitions are also put in a real Dispatcher under feature `host` (the gate itself is selftest-namespaces), so the size cap and the
// reply codes of the dispatcher are the real ones.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIT_METHODS, FitEngineError } from './fitengine';
import type { FitEngineLike, FitInfo, FitMethod } from './fitengine';
import { FIT_PICKS, FitCaps, mapFitError, pickCanUse, pickEvaluate, pickFromEsi, pickHash, pickImplantBonuses, pickItemInfo, pickJobId, pickJobPage, pickJobStart, pickNone, pickParse, pickRender, pickRequiredSkills, pickSearchItems, pickSolve, pickToEsi, pickValidate, registerFitMethods } from './hostapi/fitmethods';
import { Dispatcher } from './hostapi/registry';
import type { CallCtx, MethodDef } from './hostapi/registry';
import { coded, isHostError } from './errors';
import { GrantStore, emptyGranted, forgetGrant } from './grants';
import type { Granted, GrantRecord } from './grants';
import { purgeFitJobsOnCharacterRemoved, purgeFitJobsOnGrantChange, purgeFitJobsOnReset } from './hostapi/fitjobs';
import { wipePlugin } from './reset';
import { MAX_INBOUND_BYTES } from './sizecap';
import { selftest } from './selfcheck';

const MIB = 1024 * 1024;
const META = { version: '1+test', sdeVersion: 'sde1', hashVersion: 1 };
const INFO: FitInfo = { ...META, state: 'ready', engine: META };
const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise<void>(r => setImmediate(r)); };

class FakeEngine implements FitEngineLike {
  calls: { method: FitMethod; params: unknown; pluginId: string; timeoutMs: number }[] = [];
  infos: string[] = [];
  forgot: string[] = [];
  mode: 'resolve' | 'hold' | 'reject' = 'resolve';
  rejectWith: unknown = new Error('x');
  held: { resolve(v: unknown): void; reject(e: unknown): void }[] = [];
  /** What a method answers in mode 'resolve' (default: `{ echoed: method }`). */
  replies = new Map<string, (params: unknown) => unknown>();
  call(method: FitMethod, params: unknown, opts: { pluginId: string; timeoutMs: number }): Promise<unknown> {
    this.calls.push({ method, params, ...opts });
    if (this.mode === 'reject') return Promise.reject(this.rejectWith);
    if (this.mode === 'hold') return new Promise((resolve, reject) => this.held.push({ resolve, reject }));
    const reply = this.replies.get(method);
    return Promise.resolve(reply ? reply(params) : { echoed: method });
  }
  info(pluginId: string): Promise<FitInfo> { this.infos.push(pluginId); return Promise.resolve(INFO); }
  forget(pluginId: string): void { this.forgot.push(pluginId); }
  n(): number { return this.calls.length; }
  /** The engine process number; undefined while there is none (a scripted crash sets it so, a restart gives the next number). */
  gen: number | undefined = 1;
  generation(): number | undefined { return this.gen; }
  crash(): void { this.gen = undefined; }
  restart(): void { this.gen = (this.lastGen += 1); }
  private lastGen = 1;
  internals: { method: string; params: unknown; timeoutMs: number }[] = [];
  failDrop = false;
  internal(method: 'jobsHeld' | 'jobDrop', params: unknown, opts: { timeoutMs: number }): Promise<unknown> {
    this.internals.push({ method, params, timeoutMs: opts.timeoutMs });
    if (this.failDrop) return Promise.reject(new Error('gone'));
    return Promise.resolve({ jobId: (params as { jobId: string }).jobId, dropped: true });
  }
  stopAll(): Promise<void> { return Promise.resolve(); }
}

function rig() {
  const engine = new FakeEngine();
  const defs = new Map<string, MethodDef<unknown, unknown>>();
  const real = new Dispatcher();
  const t = { now: 1_000_000 };
  const reg = { register: (d: MethodDef<unknown, unknown>) => { defs.set(d.name, d); real.register({ ...d, feature: 'host' }); } } as unknown as Dispatcher;
  const handle = registerFitMethods(reg, engine, { now: () => t.now });
  const ctx = (id: string): CallCtx => ({ manifest: { id }, granted: emptyGranted(), cynod: { call: () => Promise.reject(new Error('no cynod')) }, emit: () => undefined } as unknown as CallCtx);
  /** Runs a registered method as the dispatcher would (pick, then run), without the dispatcher's own checks. */
  const invoke = (name: string, params: unknown, plugin = 'p.a'): Promise<unknown> => {
    const d = defs.get(name);
    if (!d) return Promise.reject(new Error(`${name} is not registered`));
    return Promise.resolve().then(() => d.run(ctx(plugin), d.pick(params)));
  };
  const dispatch = (name: string, params: unknown, plugin = 'p.a') => real.dispatch(ctx(plugin), { id: 1, method: name, params });
  return { engine, defs, handle, t, invoke, dispatch, ctx };
}

type Fit = { hullTypeId: unknown; modules: Record<string, unknown>[]; drones: Record<string, unknown>[]; cargo: Record<string, unknown>[]; implants: unknown[] };
const okFit = (): Fit => ({
  hullTypeId: 587,
  modules: [{ group: 'high', index: 0, typeId: 2929, chargeTypeId: 12625, state: 'online' }, { group: 'high', index: 1, typeId: 2929, state: 'overheat', mutated: true }, { group: 'low', index: null, typeId: 2048, state: 'offline' }],
  drones: [{ typeId: 2488, quantity: 5, active: 3 }], cargo: [{ typeId: 12625, quantity: 100 }], implants: [10228],
});
const okSkills = { kind: 'allV' };
const okPolicy = () => ({ gates: [{ stat: 'dps', atLeast: 90 }], baseline: 'flown', allowT2toT1: true, allowRigChanges: false, from: 'request' });
const okSpec = () => ({ kind: 'convert', fits: [{ ref: 'a', fit: okFit() }, { ref: 'b', fit: okFit() }], hulls: [587, 588], skills: { kind: 'levels', levels: [[3300, 5]], implants: [10228] }, policy: okPolicy() });
const JOB_A = 'a'.repeat(32);
const JOB_B = 'b'.repeat(32);
const zeroCounts = { ok: 0, ok_with_downgrades: 0, no_candidate: 0, uncertain: 0 };
/** A job status as the engine writes it. */
const jstatus = (jobId: string, state: string, more: Record<string, unknown> = {}) =>
  ({ jobId, state, total: 4, done: 0, counts: { ...zeroCounts }, unread: 0, estimateMs: 1000, engine: META, ...more });
/** What the engine answers to a job method of job A (a started job, a status, an empty page, a cancelled job). */
const jobReply = (m: string) => (params: unknown): unknown => {
  const id = (params as { jobId?: string })?.jobId ?? JOB_A;
  switch (m) {
    case 'jobStart': return { jobId: JOB_A, pairs: 4, estimateMs: 1000, engine: META };
    case 'jobStatus': return jstatus(id, 'running');
    case 'jobPage': return { results: [], cursor: `${id.slice(0, 4)}.0`, engine: META };
    default: return jstatus(id, 'cancelled', { endedAt: 5 });
  }
};

type Err = { code?: unknown; message?: unknown };
/** 'ok' when the call returned; else `code: message` of what it threw. */
const outcome = (fn: () => unknown): { ok: true; value: unknown } | { ok: false; code: string; message: string } => {
  try { return { ok: true, value: fn() }; } catch (e) { const x = e as Err; return { ok: false, code: String(x.code), message: String(x.message) }; }
};
/** Expects `bad_params` (or `code`) whose message starts with `<path>: `. */
const refuses = (fn: () => unknown, path: string, code = 'bad_params'): string => {
  const o = outcome(fn);
  if (o.ok) return `accepted (want ${code} at ${path})`;
  if (o.code !== code) return `${o.code} "${o.message}" (want ${code} at ${path})`;
  if (!o.message.startsWith(`${path}: `)) return `message "${o.message}" does not start with "${path}: "`;
  return '';
};
const accepts = (fn: () => unknown): string => { const o = outcome(fn); return o.ok ? '' : `refused: ${o.code} "${o.message}"`; };
// The refusals of a damageWeights shape at `<base>.damageWeights`; `make` builds the call from the value.
const weightRefusals = (base: string, make: (w: unknown) => () => unknown): [string, () => unknown, string][] => {
  const W = { em: 1, thermal: 2, kinetic: 0, explosive: 0.5 };
  const at = `${base}.damageWeights`;
  const out: [string, () => unknown, string][] = [
    ['weights a string', make('x'), at], ['weights null', make(null), at], ['weights an array', make([1, 2, 3, 4]), at],
    ['weights extra key', make({ ...W, other: 1 }), `${at}.other`], ['weights missing key', make({ em: 1, thermal: 1, kinetic: 1 }), `${at}.explosive`],
  ];
  for (const k of Object.keys(W)) for (const [n, v] of [['NaN', NaN], ['Infinity', Infinity], ['-Infinity', -Infinity], ['a string', '1'], ['null', null], ['a boolean', true]] as [string, unknown][]) {
    out.push([`weights ${k} ${n}`, make({ ...W, [k]: v }), `${at}.${k}`]);
  }
  return out;
};

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const lines = (bad: string[]): string => bad.join('; ');

async function main(): Promise<void> {
  const suite = selftest('fitmethods');
  const run = async (label: string, fn: () => boolean | string | Promise<boolean | string>) => {
    let r: boolean | string;
    try { r = await fn(); } catch (e) { r = (e instanceof Error ? e.message : String(e)).split('\n')[0] ?? 'threw'; }
    const ok = r === true || r === '';
    console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${typeof r === 'string' && r ? `: ${r}` : ''}`);
    suite.count(ok);
  };
  const table = (cases: [string, () => unknown, string, string?][]): string => lines(cases.map(([name, fn, path, code]) => { const m = refuses(fn, path, code); return m ? `${name}: ${m}` : ''; }).filter(Boolean));

  // ---- the method list ----
  await run('FM-methods-the-registered-names-are-fit-dot-the-19-methods', () => {
    const r = rig();
    const names = [...r.defs.keys()];
    const bad = FIT_METHODS.filter(m => !names.includes(`fit.${m}`));
    const feat = [...r.defs.values()].filter(d => (d.feature as string) !== 'fit' || d.exemptRate === true).map(d => d.name);
    const want = ['info', 'parse', 'render', 'hash', 'searchItems', 'itemInfo', 'evaluate', 'validate', 'fromEsi', 'toEsi', 'requiredSkills', 'canUse', 'solve', 'jobStart', 'jobStatus', 'jobPage', 'jobCancel', 'implantSets', 'implantBonuses'];
    if (FIT_METHODS.join() !== want.join()) return `FIT_METHODS is ${FIT_METHODS.join()}`;
    if ((FIT_METHODS as readonly string[]).some(m => m === 'jobsHeld' || m === 'jobDrop')) return 'an internal method is in FIT_METHODS';
    return names.length === 19 && bad.length === 0 && feat.length === 0 ? true : `${names.length} registered, missing ${bad.join()}, wrong feature or exempt: ${feat.join()}`;
  });

  await run('FM-methods-equal-the-preloads-NAMESPACES-fit-methods', () => {
    const src = fs.readFileSync(path.join(__dirname, 'preload-plugin.js'), 'utf8');
    const m = /\bfit:\s*\{\s*methods:\s*\[([^\]]*)\]/.exec(src);
    if (!m) return 'preload-plugin has no NAMESPACES.fit yet';
    const list = [...m[1]!.matchAll(/'([^']+)'|"([^"]+)"/g)].map(x => x[1] ?? x[2]);
    return list.join() === FIT_METHODS.join() ? true : `preload ${list.join()} vs FIT_METHODS ${FIT_METHODS.join()}`;
  });

  await run('FM-methods-every-method-has-a-pick-in-FIT_PICKS', () => FIT_METHODS.every(m => typeof FIT_PICKS[m] === 'function') ? true : 'a method has no pick');

  // ---- run: params reach the engine picked, the result comes back as it is ----
  await run('FM-run-each-method-calls-the-engine-with-its-bare-name-30-s-and-the-callers-plugin-id', async () => {
    const r = rig();
    const params: Record<string, unknown> = {
      parse: { text: '[Rifter, x]' }, render: { fit: okFit(), name: 'n', format: 'eft' }, hash: { fit: okFit() }, searchItems: { limit: 5, query: 'rif' },
      itemInfo: { typeIds: [587] }, evaluate: { fit: okFit(), skills: okSkills }, validate: { fit: okFit(), skills: okSkills },
      fromEsi: { fitting: { name: 'n', description: '', ship_type_id: 587, items: [{ type_id: 1, flag: 'HiSlot0', quantity: 1 }] } }, toEsi: { fit: okFit(), name: 'n', description: 'd' },
      requiredSkills: { typeIds: [587] }, canUse: { skills: okSkills, typeIds: [2929] }, solve: { kind: 'refit', fit: okFit(), skills: okSkills, policy: okPolicy() },
      jobStart: { spec: okSpec() }, jobStatus: { jobId: JOB_A }, jobPage: { jobId: JOB_A, limit: 10 }, jobCancel: { jobId: JOB_A }, implantSets: {}, implantBonuses: { implants: [10228] },
    };
    // The job methods answer what the engine answers (the host reads a job reply to record it); the others are echoed.
    for (const m of ['jobStart', 'jobStatus', 'jobPage', 'jobCancel'] as const) r.engine.replies.set(m, jobReply(m));
    const bad: string[] = [];
    for (const m of FIT_METHODS) {
      if (m === 'info') continue;
      const input = clone(params[m]);
      const out = await r.invoke(`fit.${m}`, input, 'p.x').then(v => v, (e: Error) => e);
      const c = r.engine.calls.at(-1);
      const want = r.engine.replies.has(m) ? jobReply(m)(input) : { echoed: m };
      if (!c || c.method !== m || c.pluginId !== 'p.x' || c.timeoutMs !== 30_000) bad.push(`${m}: engine.call ${JSON.stringify(c)}`);
      else if (JSON.stringify(out) !== JSON.stringify(want)) bad.push(`${m}: result ${JSON.stringify(out)}`);
      else if (c.params === input) bad.push(`${m}: the plugin's object was passed through, not a fresh one`);
    }
    const info = await r.invoke('fit.info', undefined, 'p.y');
    if (r.engine.infos.join() !== 'p.y' || JSON.stringify(info) !== JSON.stringify(INFO)) bad.push(`info: ${JSON.stringify(info)} infos ${r.engine.infos.join()}`);
    return lines(bad);
  });

  // ---- 4.4 pick ----
  await run('FM-pick-fit-valid-cases-and-the-fresh-object', () => {
    const bad: string[] = [];
    const input = { fit: okFit() };
    const out = pickHash(input) as { fit: Fit };
    if (out === input || out.fit === input.fit || JSON.stringify(out.fit) !== JSON.stringify(okFit())) bad.push('not a fresh, equal object');
    const variants: [string, (f: Fit) => void][] = [
      ['two null indexes in one group', f => { f.modules.push({ group: 'low', index: null, typeId: 2048, state: 'online' }); }],
      ['index 63', f => { f.modules[0]!.index = 63; }],
      ['no chargeTypeId', f => { delete f.modules[0]!.chargeTypeId; }],
      ['64 modules', f => { f.modules = Array.from({ length: 64 }, (_, i) => ({ group: 'mid', index: i, typeId: 1, state: 'online' })); }],
      ['64 drones', f => { f.drones = Array.from({ length: 64 }, () => ({ typeId: 2488, quantity: 1, active: 0 })); }],
      ['1024 cargo', f => { f.cargo = Array.from({ length: 1024 }, () => ({ typeId: 1, quantity: 1 })); }],
      ['32 implants', f => { f.implants = Array.from({ length: 32 }, () => 1); }],
      ['quantity 2^31-1, active equal', f => { f.drones = [{ typeId: 1, quantity: 2 ** 31 - 1, active: 2 ** 31 - 1 }]; }],
      ['empty lists', f => { f.modules = []; f.drones = []; f.cargo = []; f.implants = []; }],
      ['every group and state', f => { f.modules = (['high', 'mid', 'low', 'rig', 'subsystem', 'service'] as const).map((g, i) => ({ group: g, index: i, typeId: 1, state: (['online', 'offline', 'overheat'] as const)[i % 3] })); }],
    ];
    for (const [name, mut] of variants) { const f = okFit(); mut(f); const m = accepts(() => pickHash({ fit: f })); if (m) bad.push(`${name}: ${m}`); }
    return lines(bad);
  });

  await run('FM-pick-fit-each-field-invalid-names-its-path', () => {
    const f = (mut: (x: Fit) => void) => () => { const x = okFit(); mut(x); return pickHash({ fit: x }); };
    return table([
      ['hull 0', f(x => { x.hullTypeId = 0; }), 'fit.hullTypeId'],
      ['hull 1.5', f(x => { x.hullTypeId = 1.5; }), 'fit.hullTypeId'],
      ['hull string', f(x => { x.hullTypeId = '587'; }), 'fit.hullTypeId'],
      ['hull 2^31', f(x => { x.hullTypeId = 2 ** 31; }), 'fit.hullTypeId'],
      ['hull missing', f(x => { delete (x as Partial<Fit>).hullTypeId; }), 'fit.hullTypeId'],
      ['fit missing', () => pickHash({}), 'fit'],
      ['fit not an object', () => pickHash({ fit: 'x' }), 'fit'],
      ['modules not an array', f(x => { (x as { modules: unknown }).modules = {}; }), 'fit.modules'],
      ['65 modules', f(x => { x.modules = Array.from({ length: 65 }, (_, i) => ({ group: 'mid', index: i % 64, typeId: 1, state: 'online' })); }), 'fit.modules'],
      ['module not an object', f(x => { x.modules[0] = 5 as unknown as Record<string, unknown>; }), 'fit.modules[0]'],
      ['group bogus', f(x => { x.modules[1]!.group = 'bogus'; }), 'fit.modules[1].group'],
      ['index -1', f(x => { x.modules[0]!.index = -1; }), 'fit.modules[0].index'],
      ['index 64', f(x => { x.modules[0]!.index = 64; }), 'fit.modules[0].index'],
      ['index 1.5', f(x => { x.modules[0]!.index = 1.5; }), 'fit.modules[0].index'],
      ['index string', f(x => { x.modules[0]!.index = '0'; }), 'fit.modules[0].index'],
      ['index twice in one group', f(x => { x.modules[1]!.index = 0; }), 'fit.modules[1].index'],
      ['module typeId 0', f(x => { x.modules[2]!.typeId = 0; }), 'fit.modules[2].typeId'],
      ['module typeId 2^31', f(x => { x.modules[2]!.typeId = 2 ** 31; }), 'fit.modules[2].typeId'],
      ['chargeTypeId 0', f(x => { x.modules[0]!.chargeTypeId = 0; }), 'fit.modules[0].chargeTypeId'],
      ['chargeTypeId string', f(x => { x.modules[0]!.chargeTypeId = 'a'; }), 'fit.modules[0].chargeTypeId'],
      ['state bogus', f(x => { x.modules[0]!.state = 'bogus'; }), 'fit.modules[0].state'],
      ['mutated string', f(x => { x.modules[1]!.mutated = 'yes'; }), 'fit.modules[1].mutated'],
      ['drones not an array', f(x => { (x as { drones: unknown }).drones = 1; }), 'fit.drones'],
      ['65 drones', f(x => { x.drones = Array.from({ length: 65 }, () => ({ typeId: 1, quantity: 1, active: 0 })); }), 'fit.drones'],
      ['drone typeId 0', f(x => { x.drones[0]!.typeId = 0; }), 'fit.drones[0].typeId'],
      ['drone quantity 0', f(x => { x.drones[0]!.quantity = 0; }), 'fit.drones[0].quantity'],
      ['drone quantity 2^31', f(x => { x.drones[0]!.quantity = 2 ** 31; }), 'fit.drones[0].quantity'],
      ['drone active -1', f(x => { x.drones[0]!.active = -1; }), 'fit.drones[0].active'],
      ['drone active over quantity', f(x => { x.drones[0]!.active = 6; }), 'fit.drones[0].active'],
      ['1025 cargo', f(x => { x.cargo = Array.from({ length: 1025 }, () => ({ typeId: 1, quantity: 1 })); }), 'fit.cargo'],
      ['cargo typeId 0', f(x => { x.cargo[0]!.typeId = 0; }), 'fit.cargo[0].typeId'],
      ['cargo quantity 0', f(x => { x.cargo[0]!.quantity = 0; }), 'fit.cargo[0].quantity'],
      ['33 implants', f(x => { x.implants = Array.from({ length: 33 }, () => 1); }), 'fit.implants'],
      ['implant 0', f(x => { x.implants[0] = 0; }), 'fit.implants[0]'],
      ['implant 1.5', f(x => { x.implants[0] = 1.5; }), 'fit.implants[0]'],
    ]);
  });

  await run('FM-pick-every-method-takes-an-unknown-top-level-key-as-bad_params', () => {
    const fit = okFit();
    const base: Record<FitMethod, unknown> = {
      info: {}, parse: { text: 'x' }, render: { fit, name: 'n', format: 'eft' }, hash: { fit }, searchItems: { limit: 1 }, itemInfo: { typeIds: [1] },
      evaluate: { fit, skills: okSkills }, validate: { fit, skills: okSkills }, fromEsi: { fitting: { name: 'n', description: '', ship_type_id: 1, items: [] } }, toEsi: { fit, name: 'n', description: '' },
      requiredSkills: { typeIds: [1] }, canUse: { skills: okSkills, typeIds: [1] }, solve: { kind: 'refit', fit, skills: okSkills, policy: okPolicy() },
      jobStart: { spec: okSpec() }, jobStatus: { jobId: JOB_A }, jobPage: { jobId: JOB_A, limit: 1 }, jobCancel: { jobId: JOB_A }, implantSets: {}, implantBonuses: { implants: [10228] },
    };
    const bad: string[] = [];
    for (const m of FIT_METHODS) {
      const ok = accepts(() => FIT_PICKS[m](clone(base[m])));
      if (ok) bad.push(`${m} valid: ${ok}`);
      const e = refuses(() => FIT_PICKS[m]({ ...(clone(base[m]) as object), extra: 1 }), 'extra');
      if (e) bad.push(`${m}: ${e}`);
    }
    return lines(bad);
  });

  await run('FM-pick-skills-levels', () => {
    const bad: string[] = [];
    const levels = [[3300, 5], [3301, 0], [3302, 3]];
    const cases: [string, unknown, unknown][] = [
      ['allV', { kind: 'allV' }, { kind: 'allV' }],
      ['allZero', { kind: 'allZero' }, { kind: 'allZero' }],
      ['levels', { kind: 'levels', levels }, { kind: 'levels', levels }],
      ['levels, empty', { kind: 'levels', levels: [] }, { kind: 'levels', levels: [] }],
      ['levels with implants', { kind: 'levels', levels, implants: [10228, 9941] }, { kind: 'levels', levels, implants: [10228, 9941] }],
      ['allV with implants', { kind: 'allV', implants: [10228] }, { kind: 'allV', implants: [10228] }],
      ['levels base allV', { kind: 'levels', levels, base: 'allV' }, { kind: 'levels', levels, base: 'allV' }],
      ['levels base allZero with implants', { kind: 'levels', levels, base: 'allZero', implants: [10228] }, { kind: 'levels', levels, base: 'allZero', implants: [10228] }],
      ['allZero with empty implants', { kind: 'allZero', implants: [] }, { kind: 'allZero', implants: [] }],
      ['1000 pairs', { kind: 'levels', levels: Array.from({ length: 1000 }, (_, i) => [i + 1, i % 6]) }, { kind: 'levels', levels: Array.from({ length: 1000 }, (_, i) => [i + 1, i % 6]) }],
      ['10 implants', { kind: 'levels', levels, implants: Array.from({ length: 10 }, (_, i) => i + 1) }, { kind: 'levels', levels, implants: Array.from({ length: 10 }, (_, i) => i + 1) }],
    ];
    for (const [n, input, want] of cases) {
      for (const [method, fn] of [['evaluate', pickEvaluate], ['validate', pickValidate]] as const) {
        const given = clone(input);
        const o = outcome(() => fn({ fit: okFit(), skills: given }));
        if (!o.ok) { bad.push(`${method} ${n}: refused ${o.code} "${o.message}"`); continue; }
        const got = (o.value as { skills: unknown }).skills;
        if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(`${method} ${n}: picked ${JSON.stringify(got).slice(0, 80)}`);
        if (got === given) bad.push(`${method} ${n}: the plugin's object was passed through`);
      }
    }
    // The pick drops nothing it did not check and adds no field: a level pair is a fresh pair.
    const src = { kind: 'levels', levels: [[3300, 5]] };
    const out = (pickEvaluate({ fit: okFit(), skills: src }) as unknown as { skills: { levels: unknown[] } }).skills;
    if (out.levels[0] === src.levels[0]) bad.push('a pair of the plugin was passed through');
    return lines(bad);
  });

  await run('FM-pick-skills-bad', () => {
    const e = (skills: unknown) => () => pickEvaluate({ fit: okFit(), skills });
    const v = (skills: unknown) => () => pickValidate({ fit: okFit(), skills });
    const lv = (levels: unknown, extra: object = {}) => ({ kind: 'levels', levels, ...extra });
    const bad: string[] = [];
    const cases: [string, () => unknown, string][] = [
      ['skills missing', () => pickEvaluate({ fit: okFit() }), 'skills'],
      ['skills a string', e('allV'), 'skills'],
      ['skills an array', e([]), 'skills'],
      ['unknown key', e({ kind: 'allV', extra: 1 }), 'skills.extra'],
      ['kind bogus', e({ kind: 'bogus' }), 'skills.kind'],
      ['kind missing', e({}), 'skills.kind'],
      ['duplicate id', e(lv([[3300, 5], [3301, 1], [3300, 2]])), 'skills.levels[2]'],
      ['duplicate id (validate)', v(lv([[3300, 5], [3300, 5]])), 'skills.levels[1]'],
      ['level 6', e(lv([[3300, 6]])), 'skills.levels[0]'],
      ['level -1', e(lv([[3300, -1]])), 'skills.levels[0]'],
      ['level 2.5', e(lv([[3300, 2.5]])), 'skills.levels[0]'],
      ['id 0', e(lv([[0, 1]])), 'skills.levels[0]'],
      ['id a string', e(lv([['3300', 1]])), 'skills.levels[0]'],
      ['1001 pairs', e(lv(Array.from({ length: 1001 }, (_, i) => [i + 1, 5]))), 'skills.levels'],
      ['pair too short', e(lv([[1]])), 'skills.levels[0]'],
      ['pair too long', e(lv([[1, 2, 3]])), 'skills.levels[0]'],
      ['levels not an array', e(lv(3)), 'skills.levels'],
      ['levels missing for kind levels', e({ kind: 'levels' }), 'skills.levels'],
      ['levels with allV', e({ kind: 'allV', levels: [] }), 'skills.levels'],
      ['levels with allZero', e({ kind: 'allZero', levels: [[1, 1]] }), 'skills.levels'],
      ['base on allV', e({ kind: 'allV', base: 'allV' }), 'skills.base'],
      ['base on allZero', e({ kind: 'allZero', base: 'allZero' }), 'skills.base'],
      ['base bogus', e(lv([[3300, 5]], { base: 'allX' })), 'skills.base'],
      ['base a number', e(lv([[3300, 5]], { base: 5 })), 'skills.base'],
      ['base null', e(lv([[3300, 5]], { base: null })), 'skills.base'],
      ['base bogus (validate)', v(lv([[3300, 5]], { base: 'V' })), 'skills.base'],
      ['11 implants', e(lv([[3300, 5]], { implants: Array.from({ length: 11 }, (_, i) => i + 1) })), 'skills.implants'],
      ['11 implants (allV)', v({ kind: 'allV', implants: Array.from({ length: 11 }, (_, i) => i + 1) }), 'skills.implants'],
      ['implants not an array', e({ kind: 'allV', implants: 5 }), 'skills.implants'],
      ['implant 0', e({ kind: 'allV', implants: [10228, 0] }), 'skills.implants[1]'],
      ['implant a string', e({ kind: 'allV', implants: ['x'] }), 'skills.implants[0]'],
      ['implant 2^31', e({ kind: 'allV', implants: [2 ** 31] }), 'skills.implants[0]'],
    ];
    for (const [n, fn, p] of cases) { const m = refuses(fn, p); if (m) bad.push(`${n}: ${m}`); }
    return lines(bad);
  });

  await run('FM-pick-job-params', () => {
    const bad: string[] = [];
    const ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
    // requiredSkills and canUse: 1 to 512 type ids (over 512 is bad_params, as the engine says it for these two)
    const rs = (typeIds: unknown) => () => pickRequiredSkills({ typeIds });
    const cu = (typeIds: unknown, skills: unknown = okSkills) => () => pickCanUse({ skills, typeIds });
    for (const [n, fn] of [['requiredSkills 512', rs(ids(512))], ['requiredSkills 1', rs([587])], ['canUse 512', cu(ids(512))], ['canUse levels', cu([1], { kind: 'levels', levels: [[3300, 4]], implants: [10228] })]] as const) { const m = accepts(fn); if (m) bad.push(`${n}: ${m}`); }
    bad.push(table([
      ['requiredSkills 513', rs(ids(513)), 'typeIds'], ['requiredSkills empty', rs([]), 'typeIds'], ['requiredSkills id 0', rs([1, 0]), 'typeIds[1]'], ['requiredSkills not an array', rs(5), 'typeIds'],
      ['requiredSkills extra key', () => pickRequiredSkills({ typeIds: [1], skills: okSkills }), 'skills'],
      ['canUse 513', cu(ids(513)), 'typeIds'], ['canUse no skills', () => pickCanUse({ typeIds: [1] }), 'skills'], ['canUse bad skills', cu([1], { kind: 'levels', levels: [[1, 9]] }), 'skills.levels[0]'],
    ]));
    // solve
    const sv = (mut: (x: Record<string, unknown>) => void = () => undefined) => () => { const x: Record<string, unknown> = { kind: 'refit', fit: okFit(), skills: okSkills, policy: okPolicy() }; mut(x); return pickSolve(x); };
    const pol = (mut: (p: Record<string, unknown>) => void) => sv(x => { const p = okPolicy() as Record<string, unknown>; mut(p); x.policy = p; });
    for (const [n, mut] of [
      ['refit', () => undefined], ['downgrade', (x: Record<string, unknown>) => { x.kind = 'downgrade'; }],
      ['convert', (x: Record<string, unknown>) => { x.kind = 'convert'; x.target = { hullTypeId: 588 }; }],
      ['two gates', (x: Record<string, unknown>) => { (x.policy as { gates: unknown[] }).gates = [{ stat: 'dps', atLeast: 0 }, { stat: 'ehp', atLeast: 100 }]; }],
      ['no gates', (x: Record<string, unknown>) => { (x.policy as { gates: unknown[] }).gates = []; }],
      ['fallback', (x: Record<string, unknown>) => { (x.policy as { from: string }).from = 'fallback'; }],
      ['prices', (x: Record<string, unknown>) => { x.options = { prices: [[2929, 1.5e6], [12625, 0]], defaultAmmo: false, damagePattern: 'kinetic' }; }],
      ['512 prices', (x: Record<string, unknown>) => { x.options = { prices: ids(512).map(i => [i, 1]) }; }],
      ['weights', (x: Record<string, unknown>) => { x.options = { damageWeights: { em: 1, thermal: 1, kinetic: 1, explosive: 1 }, prices: [[1, 2]] }; }],
    ] as [string, (x: Record<string, unknown>) => void][]) { const m = accepts(sv(mut)); if (m) bad.push(`solve ${n}: ${m}`); }
    const picked = pickSolve({ kind: 'convert', fit: okFit(), skills: okSkills, policy: okPolicy(), target: { hullTypeId: 588 }, options: { prices: [[1, 2]] } }) as { policy: unknown; options: unknown; target: unknown };
    if (JSON.stringify(picked.policy) !== JSON.stringify(okPolicy()) || JSON.stringify(picked.options) !== '{"prices":[[1,2]]}' || JSON.stringify(picked.target) !== '{"hullTypeId":588}') bad.push(`solve picked ${JSON.stringify(picked).slice(0, 200)}`);
    bad.push(table([
      ['solve kind bogus', sv(x => { x.kind = 'repair'; }), 'kind'], ['solve kind missing', sv(x => { delete x.kind; }), 'kind'],
      ['convert without target', sv(x => { x.kind = 'convert'; }), 'target'], ['refit with target', sv(x => { x.target = { hullTypeId: 588 }; }), 'target'],
      ['target hull 0', sv(x => { x.kind = 'convert'; x.target = { hullTypeId: 0 }; }), 'target.hullTypeId'],
      ...weightRefusals('options', (w) => sv(x => { x.options = { damageWeights: w }; })),
      ['policy missing', sv(x => { delete x.policy; }), 'policy'], ['policy extra key', pol(p => { p.extra = 1; }), 'policy.extra'],
      ['baseline bogus', pol(p => { p.baseline = 'best'; }), 'policy.baseline'], ['from bogus', pol(p => { p.from = 'engine'; }), 'policy.from'],
      ['allowT2toT1 missing', pol(p => { delete p.allowT2toT1; }), 'policy.allowT2toT1'], ['allowRigChanges a string', pol(p => { p.allowRigChanges = 'no'; }), 'policy.allowRigChanges'],
      ['3 gates', pol(p => { p.gates = [{ stat: 'dps', atLeast: 1 }, { stat: 'ehp', atLeast: 1 }, { stat: 'dps', atLeast: 1 }]; }), 'policy.gates'],
      ['a stat twice', pol(p => { p.gates = [{ stat: 'dps', atLeast: 1 }, { stat: 'dps', atLeast: 2 }]; }), 'policy.gates[1].stat'],
      ['gate stat bogus', pol(p => { p.gates = [{ stat: 'cap', atLeast: 1 }]; }), 'policy.gates[0].stat'],
      ['atLeast 101', pol(p => { p.gates = [{ stat: 'dps', atLeast: 101 }]; }), 'policy.gates[0].atLeast'], ['atLeast -1', pol(p => { p.gates = [{ stat: 'dps', atLeast: -1 }]; }), 'policy.gates[0].atLeast'],
      ['atLeast NaN', pol(p => { p.gates = [{ stat: 'dps', atLeast: NaN }]; }), 'policy.gates[0].atLeast'], ['atLeast a string', pol(p => { p.gates = [{ stat: 'dps', atLeast: '9' }]; }), 'policy.gates[0].atLeast'],
      ['513 prices', sv(x => { x.options = { prices: ids(513).map(i => [i, 1]) }; }), 'options.prices'],
      ['price twice', sv(x => { x.options = { prices: [[5, 1], [5, 2]] }; }), 'options.prices[1]'], ['price negative', sv(x => { x.options = { prices: [[5, -1]] }; }), 'options.prices[0]'],
      ['price Infinity', sv(x => { x.options = { prices: [[5, Infinity]] }; }), 'options.prices[0]'], ['price id 0', sv(x => { x.options = { prices: [[0, 1]] }; }), 'options.prices[0]'],
      ['price pair of 3', sv(x => { x.options = { prices: [[5, 1, 2]] }; }), 'options.prices[0]'],
      ['solve bad fit', sv(x => { (x.fit as { hullTypeId: unknown }).hullTypeId = 0; }), 'fit.hullTypeId'], ['solve bad skills', sv(x => { x.skills = { kind: 'levels' }; }), 'skills.levels'],
    ]));
    // jobStart
    const js = (mut: (s: Record<string, unknown>) => void = () => undefined) => () => { const s = okSpec() as Record<string, unknown>; mut(s); return pickJobStart({ spec: s }); };
    for (const [n, mut] of [
      ['two fits, two hulls', () => undefined],
      ['5000 pairs (1 x 5000)', (s: Record<string, unknown>) => { s.fits = [{ ref: 'a', fit: okFit() }]; s.hulls = ids(5000); }],
      ['5000 pairs (50 x 100)', (s: Record<string, unknown>) => { s.fits = ids(50).map(i => ({ ref: `r${i}`, fit: okFit() })); s.hulls = ids(100); }],
      ['ref of 128 bytes', (s: Record<string, unknown>) => { s.fits = [{ ref: 'r'.repeat(128), fit: okFit() }]; }],
      ['ref of 64 two-byte chars', (s: Record<string, unknown>) => { s.fits = [{ ref: 'é'.repeat(64), fit: okFit() }]; }],
      ['options', (s: Record<string, unknown>) => { s.options = { defaultAmmo: true, prices: [[2929, 10]] }; }],
    ] as [string, (s: Record<string, unknown>) => void][]) { const m = accepts(js(mut)); if (m) bad.push(`jobStart ${n}: ${m}`); }
    const spec = (pickJobStart({ spec: okSpec() }) as { spec: Record<string, unknown> }).spec;
    if (JSON.stringify(spec) !== JSON.stringify(okSpec()) ) bad.push(`jobStart picked ${JSON.stringify(spec).slice(0, 120)}`);
    bad.push(table([
      ['no spec', () => pickJobStart({}), 'spec'], ['spec extra key', js(s => { s.extra = 1; }), 'spec.extra'],
      ['kind refit', js(s => { s.kind = 'refit'; }), 'spec.kind'], ['kind missing', js(s => { delete s.kind; }), 'spec.kind'],
      ['no fits', js(s => { s.fits = []; }), 'spec.fits'], ['no hulls', js(s => { s.hulls = []; }), 'spec.hulls'],
      ['5001 pairs (1 x 5001)', js(s => { s.fits = [{ ref: 'a', fit: okFit() }]; s.hulls = ids(5001); }), 'spec', 'too_large'],
      ['5001 pairs (5001 x 1)', js(s => { s.fits = ids(5001).map(i => ({ ref: `r${i}`, fit: okFit() })); s.hulls = [587]; }), 'spec', 'too_large'],
      ['a list of 100000 hulls is too_large, not a per-list bad_params', js(s => { s.fits = [{ ref: 'a', fit: okFit() }]; s.hulls = ids(100000); }), 'spec', 'too_large'],
      ['ref empty', js(s => { s.fits = [{ ref: '', fit: okFit() }]; }), 'spec.fits[0].ref'], ['ref 129 bytes', js(s => { s.fits = [{ ref: 'r'.repeat(129), fit: okFit() }]; }), 'spec.fits[0].ref'],
      ['ref 65 two-byte chars', js(s => { s.fits = [{ ref: 'é'.repeat(65), fit: okFit() }]; }), 'spec.fits[0].ref'], ['ref a number', js(s => { s.fits = [{ ref: 5, fit: okFit() }]; }), 'spec.fits[0].ref'],
      ['ref twice', js(s => { s.fits = [{ ref: 'a', fit: okFit() }, { ref: 'a', fit: okFit() }]; }), 'spec.fits[1].ref'],
      ['fit entry extra key', js(s => { s.fits = [{ ref: 'a', fit: okFit(), name: 'x' }]; }), 'spec.fits[0].name'],
      ['fit bad', js(s => { const f = okFit(); f.hullTypeId = 'x'; s.fits = [{ ref: 'a', fit: f }]; }), 'spec.fits[0].fit.hullTypeId'],
      ['hull twice', js(s => { s.hulls = [587, 587]; }), 'spec.hulls[1]'], ['hull 0', js(s => { s.hulls = [0]; }), 'spec.hulls[0]'],
      ['skills missing', js(s => { delete s.skills; }), 'spec.skills'], ['skills bad level', js(s => { s.skills = { kind: 'levels', levels: [[1, 6]] }; }), 'spec.skills.levels[0]'],
      ['policy missing', js(s => { delete s.policy; }), 'spec.policy'], ['policy bad', js(s => { (s.policy as { from: string }).from = 'x'; }), 'spec.policy.from'],
      ['options prices 513', js(s => { s.options = { prices: ids(513).map(i => [i, 1]) }; }), 'spec.options.prices'],
      ...weightRefusals('spec.options', (w) => js(s => { s.options = { damageWeights: w }; })),
    ]));
    // More than 5000 pairs is too_large (the engine says so), not bad_params, for 2 x 2501 as for 1 x 5001; an empty list stays bad_params
    const big = refuses(js(s => { s.fits = [{ ref: 'a', fit: okFit() }, { ref: 'b', fit: okFit() }]; s.hulls = ids(2501); }), 'spec', 'too_large'); if (big) bad.push(`5002 pairs: ${big}`);
    // jobStatus, jobCancel, jobPage
    const goodId = '0123456789abcdef0123456789abcdef';
    for (const [n, fn] of [['jobStatus', pickJobId], ['jobCancel', pickJobId]] as const) {
      const m = accepts(() => fn({ jobId: goodId })); if (m) bad.push(`${n}: ${m}`);
      for (const [label, id] of [['upper case', goodId.toUpperCase()], ['31 chars', goodId.slice(1)], ['33 chars', `${goodId}0`], ['not hex', 'g'.repeat(32)], ['empty', ''], ['a number', 5]] as const) {
        const e = refuses(() => fn({ jobId: id }), 'jobId'); if (e) bad.push(`${n} ${label}: ${e}`);
      }
      const e1 = refuses(() => fn({}), 'jobId'); if (e1) bad.push(`${n} no id: ${e1}`);
      const e2 = refuses(() => fn({ jobId: goodId, cursor: 'x' }), 'cursor'); if (e2) bad.push(`${n} extra key: ${e2}`);
    }
    for (const [n, p] of [['limit 0', { jobId: goodId, limit: 0 }], ['limit 50', { jobId: goodId, limit: 50 }], ['cursor', { jobId: goodId, limit: 5, cursor: 'abcd.12' }], ['cursor 100 bytes', { jobId: goodId, limit: 5, cursor: 'c'.repeat(100) }]] as const) {
      const m = accepts(() => pickJobPage(p)); if (m) bad.push(`jobPage ${n}: ${m}`);
    }
    const pg = pickJobPage({ jobId: goodId, limit: 3, cursor: 'k.1' }); if (JSON.stringify(pg) !== JSON.stringify({ jobId: goodId, limit: 3, cursor: 'k.1' })) bad.push(`jobPage picked ${JSON.stringify(pg)}`);
    bad.push(table([
      ['jobPage no limit', () => pickJobPage({ jobId: goodId }), 'limit'], ['limit 51', () => pickJobPage({ jobId: goodId, limit: 51 }), 'limit'], ['limit -1', () => pickJobPage({ jobId: goodId, limit: -1 }), 'limit'],
      ['limit 1.5', () => pickJobPage({ jobId: goodId, limit: 1.5 }), 'limit'], ['cursor 101 bytes', () => pickJobPage({ jobId: goodId, limit: 1, cursor: 'c'.repeat(101) }), 'cursor'],
      ['cursor a number', () => pickJobPage({ jobId: goodId, limit: 1, cursor: 5 }), 'cursor'], ['jobPage bad id', () => pickJobPage({ jobId: 'x', limit: 1 }), 'jobId'],
      ['jobPage extra key', () => pickJobPage({ jobId: goodId, limit: 1, extra: 1 }), 'extra'],
    ]));
    return lines(bad.filter(Boolean));
  });

  await run('FM-text-parse-text-up-to-1-MiB-of-UTF-8-bytes', () => {
    const bad: string[] = [];
    const ok1 = accepts(() => pickParse({ text: 'a'.repeat(MIB) })); if (ok1) bad.push(`1 MiB: ${ok1}`);
    const ok2 = accepts(() => pickParse({ text: 'é'.repeat(MIB / 2) })); if (ok2) bad.push(`1 MiB of 2-byte characters: ${ok2}`);
    const m1 = refuses(() => pickParse({ text: 'a'.repeat(MIB + 1) }), 'text', 'too_large'); if (m1) bad.push(`1 MiB + 1: ${m1}`);
    const m2 = refuses(() => pickParse({ text: 'é'.repeat(MIB / 2 + 1) }), 'text', 'too_large'); if (m2) bad.push(`multi-byte over: ${m2}`);
    const o = outcome(() => pickParse({ text: 'a'.repeat(MIB + 1) })); if (!o.ok && o.message !== 'text: at most 1 MiB') bad.push(`message "${o.message}"`);
    for (const [n, v] of [['number', 5], ['missing', undefined]] as const) { const m = refuses(() => pickParse(v === undefined ? {} : { text: v }), 'text'); if (m) bad.push(`${n}: ${m}`); }
    return lines(bad);
  });

  // JSON writes a C0 control as six bytes, so 1 MiB of them in `text` (or 5,000 refs of 128) made a request line the engine could not
  // read, and that line stopped the engine every plugin shares. Tab, LF and CR stay (EFT text has them); DEL and anything above U+001F stay.
  await run('FM-text-control-characters-other-than-tab-LF-CR-are-bad_params-in-text-and-ref', () => {
    const bad: string[] = [];
    for (const ch of ['\u0000', '\u0001', '\u0008', '\u000b', '\u000c', '\u000e', '\u001b', '\u001f']) {
      const code = ch.charCodeAt(0).toString(16);
      const m = refuses(() => pickParse({ text: `[Rifter, x]\n${ch}` }), 'text'); if (m) bad.push(`text U+${code}: ${m}`);
      const r = refuses(() => pickJobStart({ spec: { ...okSpec(), fits: [{ ref: `a${ch}`, fit: okFit() }] } }), 'spec.fits[0].ref'); if (r) bad.push(`ref U+${code}: ${r}`);
    }
    const o = outcome(() => pickParse({ text: '\u0001'.repeat(MIB) }));
    if (o.ok || o.code !== 'bad_params' || o.message !== 'text: control characters other than tab, line feed and carriage return') bad.push(`1 MiB of U+0001: ${o.ok ? 'accepted' : `${o.code} "${o.message}"`}`);
    const a1 = accepts(() => pickParse({ text: '[Rifter, x]\r\n\tHail S\u007f\u0080 é' })); if (a1) bad.push(`tab, CR, LF, DEL, C1: ${a1}`);
    const a2 = accepts(() => pickJobStart({ spec: { ...okSpec(), fits: [{ ref: 'a\tb', fit: okFit() }] } })); if (a2) bad.push(`ref with a tab: ${a2}`);
    return lines(bad);
  });

  await run('FM-ids-itemInfo-1-to-512-type-ids', () => {
    const bad: string[] = [];
    for (const [n, ids] of [['one', [587]], ['512', Array.from({ length: 512 }, (_, i) => i + 1)], ['duplicates', [5, 5, 5]]] as const) {
      const o = outcome(() => pickItemInfo({ typeIds: [...ids] }));
      if (!o.ok || JSON.stringify((o.value as { typeIds: number[] }).typeIds) !== JSON.stringify(ids)) bad.push(`${n}: ${o.ok ? 'changed' : o.message}`);
    }
    const m1 = refuses(() => pickItemInfo({ typeIds: Array.from({ length: 513 }, (_, i) => i + 1) }), 'typeIds', 'too_large'); if (m1) bad.push(`513: ${m1}`);
    const o = outcome(() => pickItemInfo({ typeIds: Array.from({ length: 513 }, (_, i) => i + 1) })); if (!o.ok && o.message !== 'typeIds: at most 512') bad.push(`message "${o.message}"`);
    const cases: [string, () => unknown, string][] = [
      ['empty', () => pickItemInfo({ typeIds: [] }), 'typeIds'],
      ['missing', () => pickItemInfo({}), 'typeIds'],
      ['not an array', () => pickItemInfo({ typeIds: 5 }), 'typeIds'],
      ['element 0', () => pickItemInfo({ typeIds: [1, 0] }), 'typeIds[1]'],
      ['element 1.5', () => pickItemInfo({ typeIds: [1.5] }), 'typeIds[0]'],
      ['element string', () => pickItemInfo({ typeIds: ['1'] }), 'typeIds[0]'],
    ];
    for (const [n, fn, p] of cases) { const m = refuses(fn, p); if (m) bad.push(`${n}: ${m}`); }
    return lines(bad);
  });

  await run('FM-pick-render-name-format-and-fit', () => {
    const ok = { fit: okFit(), name: 'n', format: 'eft' };
    const bad: string[] = [];
    { const r = pickRender({ ...ok, name: 'a\u0001b\tc\nd\re' }); if (r.name !== 'a b c d e') bad.push(`C0 in the name must become spaces, got ${JSON.stringify(r.name)}`); }
    for (const [n, v] of [['name 200', { ...ok, name: 'a'.repeat(200) }], ['empty name', { ...ok, name: '' }]] as const) { const m = accepts(() => pickRender(v)); if (m) bad.push(`${n}: ${m}`); }
    return lines([...bad, table([
      ['name 201', () => pickRender({ ...ok, name: 'a'.repeat(201) }), 'name'],
      ['name number', () => pickRender({ ...ok, name: 5 }), 'name'],
      ['name missing', () => pickRender({ fit: ok.fit, format: 'eft' }), 'name'],
      ['format xml', () => pickRender({ ...ok, format: 'xml' }), 'format'],
      ['format missing', () => pickRender({ fit: ok.fit, name: 'n' }), 'format'],
      ['fit hull 0', () => pickRender({ ...ok, fit: { ...okFit(), hullTypeId: 0 } }), 'fit.hullTypeId'],
    ])].filter(Boolean));
  });

  await run('FM-pick-searchItems-every-field', () => {
    const bad: string[] = [];
    const valid: [string, unknown][] = [
      ['limit only', { limit: 1 }], ['limit 200', { limit: 200 }], ['query 100', { limit: 5, query: 'q'.repeat(100) }], ['query 50 chars of 2 bytes (100 bytes)', { limit: 5, query: 'é'.repeat(50) }],
      ['every category', { limit: 5, category: 'subsystem' }], ['every slot', { limit: 5, slot: 'service' }],
      ['16 metaGroups', { limit: 5, metaGroups: Array.from({ length: 16 }, () => 1) }], ['fitsHull', { limit: 5, fitsHull: 587 }], ['implantSlot 1', { limit: 5, category: 'implant', implantSlot: 1 }], ['implantSlot 10', { limit: 5, implantSlot: 10 }], ['subsystemSlot propulsion', { limit: 5, subsystemSlot: 'propulsion', fitsHull: 29984 }], ['cursor 100', { limit: 5, cursor: 'c'.repeat(100) }],
    ];
    for (const [n, v] of valid) { const m = accepts(() => pickSearchItems(v)); if (m) bad.push(`${n}: ${m}`); }
    for (const c of ['ship', 'module', 'charge', 'drone', 'implant', 'subsystem']) { const m = accepts(() => pickSearchItems({ limit: 1, category: c })); if (m) bad.push(`category ${c}: ${m}`); }
    const out = pickSearchItems({ limit: 3, query: 'x' }); if (JSON.stringify(out) !== '{"limit":3,"query":"x"}') bad.push(`picked ${JSON.stringify(out)}`);
    const outSlot = pickSearchItems({ limit: 3, implantSlot: 4 }); if (JSON.stringify(outSlot) !== '{"limit":3,"implantSlot":4}') bad.push(`picked ${JSON.stringify(outSlot)}`);
    return lines([...bad, table([
      ['limit missing', () => pickSearchItems({}), 'limit'], ['limit 0', () => pickSearchItems({ limit: 0 }), 'limit'], ['limit 201', () => pickSearchItems({ limit: 201 }), 'limit'],
      ['limit 1.5', () => pickSearchItems({ limit: 1.5 }), 'limit'], ['limit string', () => pickSearchItems({ limit: '5' }), 'limit'],
      ['query 101', () => pickSearchItems({ limit: 1, query: 'q'.repeat(101) }), 'query'], ['query 60 chars of 2 bytes (120 bytes)', () => pickSearchItems({ limit: 1, query: 'é'.repeat(60) }), 'query'], ['query number', () => pickSearchItems({ limit: 1, query: 5 }), 'query'],
      ['category bogus', () => pickSearchItems({ limit: 1, category: 'bogus' }), 'category'],
      ['slot bogus', () => pickSearchItems({ limit: 1, slot: 'bogus' }), 'slot'],
      ['17 metaGroups', () => pickSearchItems({ limit: 1, metaGroups: Array.from({ length: 17 }, () => 1) }), 'metaGroups'],
      ['metaGroup 0', () => pickSearchItems({ limit: 1, metaGroups: [1, 0] }), 'metaGroups[1]'],
      ['fitsHull 0', () => pickSearchItems({ limit: 1, fitsHull: 0 }), 'fitsHull'],
      ['implantSlot 0', () => pickSearchItems({ limit: 1, implantSlot: 0 }), 'implantSlot'], ['implantSlot 11', () => pickSearchItems({ limit: 1, implantSlot: 11 }), 'implantSlot'],
      ['implantSlot 1.5', () => pickSearchItems({ limit: 1, implantSlot: 1.5 }), 'implantSlot'], ['implantSlot string', () => pickSearchItems({ limit: 1, implantSlot: '3' }), 'implantSlot'],
      ['subsystemSlot bogus', () => pickSearchItems({ limit: 1, subsystemSlot: 'high' }), 'subsystemSlot'], ['subsystemSlot number', () => pickSearchItems({ limit: 1, subsystemSlot: 125 }), 'subsystemSlot'],
      ['cursor 101', () => pickSearchItems({ limit: 1, cursor: 'c'.repeat(101) }), 'cursor'],
      ['cursor 60 chars of 2 bytes (120 bytes)', () => pickSearchItems({ limit: 1, cursor: 'é'.repeat(60) }), 'cursor'],
    ])].filter(Boolean));
  });

  await run('FM-pick-implantBonuses-1-to-10-positive-int32-ids', () => {
    const bad: string[] = [];
    const ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
    for (const [n, v] of [['1 id', { implants: [10228] }], ['10 ids', { implants: ids(10) }], ['max int32', { implants: [2147483647] }]] as [string, unknown][]) { const m = accepts(() => pickImplantBonuses(v)); if (m) bad.push(`${n}: ${m}`); }
    const out = pickImplantBonuses({ implants: [3, 1, 3] }); if (JSON.stringify(out) !== '{"implants":[3,1,3]}') bad.push(`picked ${JSON.stringify(out)}`);
    return lines([...bad, table([
      ['empty list', () => pickImplantBonuses({ implants: [] }), 'implants'], ['11 ids', () => pickImplantBonuses({ implants: ids(11) }), 'implants'],
      ['missing', () => pickImplantBonuses({}), 'implants'], ['not an array', () => pickImplantBonuses({ implants: 10228 }), 'implants'],
      ['id 0', () => pickImplantBonuses({ implants: [1, 0] }), 'implants[1]'], ['id negative', () => pickImplantBonuses({ implants: [-5] }), 'implants[0]'],
      ['id 1.5', () => pickImplantBonuses({ implants: [1.5] }), 'implants[0]'], ['id string', () => pickImplantBonuses({ implants: ['3'] }), 'implants[0]'],
      ['id 2^31', () => pickImplantBonuses({ implants: [2147483648] }), 'implants[0]'], ['id null', () => pickImplantBonuses({ implants: [null] }), 'implants[0]'],
      ['extra key', () => pickImplantBonuses({ implants: [1], skills: {} }), 'skills'],
    ])].filter(Boolean));
  });

  await run('FM-pick-evaluate-options', () => {
    const e = (options: unknown) => () => pickEvaluate({ fit: okFit(), skills: okSkills, options });
    const bad: string[] = [];
    for (const [n, o] of [['defaultAmmo true', { defaultAmmo: true }], ['defaultAmmo false', { defaultAmmo: false }], ['empty options', {}],
      ['damagePattern em', { damagePattern: 'em' }], ['both', { defaultAmmo: false, damagePattern: 'uniform' }]] as const) { const m = accepts(e(o)); if (m) bad.push(`${n}: ${m}`); }
    const noOpt = accepts(() => pickEvaluate({ fit: okFit(), skills: okSkills })); if (noOpt) bad.push(`no options: ${noOpt}`);
    const kept = (pickEvaluate({ fit: okFit(), skills: okSkills, options: { damagePattern: 'em', defaultAmmo: true } }).options) ?? {};
    if (JSON.stringify(kept) !== JSON.stringify({ defaultAmmo: true, damagePattern: 'em' })) bad.push(`options picked ${JSON.stringify(kept)}`);
    // The pick checks the shape of an id, not the list (the engine knows the list).
    const shape = accepts(e({ damagePattern: 'someday' })); if (shape) bad.push(`a well-formed unknown id: ${shape}`);
    // 1.31.0: an id may hold an inner capital (`rogueDrones`); it must still start with a lower-case letter.
    const camel = accepts(e({ damagePattern: 'rogueDrones' })); if (camel) bad.push(`rogueDrones: ${camel}`);
    // 1.31.0: damageWeights is four finite numbers (the engine does the semantic checks: negative, sum 0, both given).
    const W = { em: 1, thermal: 2, kinetic: 0, explosive: 0.5 };
    for (const [n, o] of [['weights', { damageWeights: W }], ['weights zero sum (the engine refuses)', { damageWeights: { em: 0, thermal: 0, kinetic: 0, explosive: 0 } }],
      ['weights negative (the engine refuses)', { damageWeights: { em: -1, thermal: 1, kinetic: 1, explosive: 1 } }],
      ['weights and pattern (the engine refuses)', { damageWeights: W, damagePattern: 'em' }]] as const) { const m = accepts(e(o)); if (m) bad.push(`${n}: ${m}`); }
    const keptW = pickEvaluate({ fit: okFit(), skills: okSkills, options: { damageWeights: W, defaultAmmo: true } }).options ?? {};
    if (JSON.stringify(keptW) !== JSON.stringify({ defaultAmmo: true, damageWeights: W })) bad.push(`weights picked ${JSON.stringify(keptW)}`);
    for (const id of ['abyssTriglavian', 'abyssRogueDrones', 'pvpMultifrequency', 'pvpPhasedPlasma']) { const m = accepts(e({ damagePattern: id })); if (m) bad.push(`${id}: ${m}`); }
    // validate: options.train
    for (const [n, o] of [['train true', { train: true }], ['train false', { train: false }], ['empty', {}]] as const) {
      const m = accepts(() => pickValidate({ fit: okFit(), skills: okSkills, options: o })); if (m) bad.push(`validate ${n}: ${m}`);
    }
    return lines([...bad, table([
      ['damagePattern object', e({ damagePattern: { em: 1 } }), 'options.damagePattern'], ['damagePattern empty', e({ damagePattern: '' }), 'options.damagePattern'],
      ['damagePattern upper case', e({ damagePattern: 'EM' }), 'options.damagePattern'], ['damagePattern 33 chars', e({ damagePattern: 'a'.repeat(33) }), 'options.damagePattern'],
      ...weightRefusals('options', (w) => e({ damageWeights: w })),
      ['defaultAmmo string', e({ defaultAmmo: 'yes' }), 'options.defaultAmmo'], ['prices are for a solve', e({ prices: [] }), 'options.prices'],
      ['options a string', e('x'), 'options'], ['options an array', e([]), 'options'],
      ['validate train string', () => pickValidate({ fit: okFit(), skills: okSkills, options: { train: 'yes' } }), 'options.train'],
      ['validate defaultAmmo', () => pickValidate({ fit: okFit(), skills: okSkills, options: { defaultAmmo: true } }), 'options.defaultAmmo'],
    ])].filter(Boolean));
  });

  await run('FM-pick-fromEsi-limits-and-lenient-unknown-keys', () => {
    const f = (mut: (x: Record<string, unknown>) => void = () => undefined) => () => { const x: Record<string, unknown> = { name: 'n', description: 'd', ship_type_id: 587, items: [{ type_id: 2929, flag: 'HiSlot0', quantity: 1 }] }; mut(x); return pickFromEsi({ fitting: x }); };
    const bad: string[] = [];
    const items = (n: number) => Array.from({ length: n }, () => ({ type_id: 1, flag: 'HiSlot0', quantity: 1 }));
    const okCases: [string, (x: Record<string, unknown>) => void][] = [
      ['fitting_id 0', x => { x.fitting_id = 0; }], ['1024 items', x => { x.items = items(1024); }], ['name 256', x => { x.name = 'a'.repeat(256); }], ['description 4096', x => { x.description = 'a'.repeat(4096); }],
      ['flag 64', x => { x.items = [{ type_id: 1, flag: 'f'.repeat(64), quantity: 2 ** 31 - 1 }]; }],
    ];
    for (const [n, mut] of okCases) { const m = accepts(f(mut)); if (m) bad.push(`${n}: ${m}`); }
    // ESI's shape may grow: unknown keys inside `fitting` and its items are dropped, not refused
    const o = outcome(f(x => { x.future = 1; (x.items as Record<string, unknown>[])[0]!.extra = 'e'; }));
    if (!o.ok) bad.push(`unknown keys inside fitting: ${o.message}`);
    else if (JSON.stringify(o.value).includes('future') || JSON.stringify(o.value).includes('extra')) bad.push('unknown keys inside fitting were kept');
    return lines([...bad, table([
      ['fitting missing', () => pickFromEsi({}), 'fitting'],
      ['ship_type_id 0', f(x => { x.ship_type_id = 0; }), 'fitting.ship_type_id'],
      ['items 1025', f(x => { x.items = items(1025); }), 'fitting.items'],
      ['type_id 0', f(x => { x.items = [{ type_id: 0, flag: 'x', quantity: 1 }]; }), 'fitting.items[0].type_id'],
      ['flag empty', f(x => { x.items = [{ type_id: 1, flag: '', quantity: 1 }]; }), 'fitting.items[0].flag'],
      ['flag 65', f(x => { x.items = [{ type_id: 1, flag: 'f'.repeat(65), quantity: 1 }]; }), 'fitting.items[0].flag'],
      ['quantity 0', f(x => { x.items = [{ type_id: 1, flag: 'x', quantity: 0 }]; }), 'fitting.items[0].quantity'],
      ['name 257', f(x => { x.name = 'a'.repeat(257); }), 'fitting.name'],
      ['description 4097', f(x => { x.description = 'a'.repeat(4097); }), 'fitting.description'],
      ['fitting_id -1', f(x => { x.fitting_id = -1; }), 'fitting.fitting_id'],
      ['fitting_id 1.5', f(x => { x.fitting_id = 1.5; }), 'fitting.fitting_id'],
    ])].filter(Boolean));
  });

  await run('FM-pick-toEsi-and-none', () => {
    const ok = { fit: okFit(), name: 'n', description: 'd' };
    const bad: string[] = [];
    for (const [n, v] of [['name 1000', { ...ok, name: 'a'.repeat(1000) }], ['description 10000', { ...ok, description: 'a'.repeat(10000) }]] as const) { const m = accepts(() => pickToEsi(v)); if (m) bad.push(`${n}: ${m}`); }
    if (pickNone(undefined) !== undefined || pickNone({}) !== undefined || pickNone(null) !== undefined) bad.push('pickNone refuses its empty forms');
    const nn = refuses(() => pickNone({ x: 1 }), 'x'); if (nn) bad.push(`pickNone: ${nn}`);
    return lines([...bad, table([
      ['name 1001', () => pickToEsi({ ...ok, name: 'a'.repeat(1001) }), 'name'], ['description 10001', () => pickToEsi({ ...ok, description: 'a'.repeat(10001) }), 'description'],
      ['name missing', () => pickToEsi({ fit: ok.fit, description: 'd' }), 'name'], ['description number', () => pickToEsi({ ...ok, description: 5 }), 'description'],
      ['fit hull 0', () => pickToEsi({ ...ok, fit: { ...okFit(), hullTypeId: 0 } }), 'fit.hullTypeId'],
    ])].filter(Boolean));
  });

  await run('FM-params-the-biggest-legal-calls-fit-under-the-2-MiB-cap-and-a-bigger-one-is-too_large', async () => {
    const r = rig();
    const bad: string[] = [];
    const fit = okFit();
    fit.modules = Array.from({ length: 64 }, (_, i) => ({ group: 'high', index: i, typeId: 2 ** 31 - 1, chargeTypeId: 2 ** 31 - 1, state: 'overheat', mutated: true }));
    fit.drones = Array.from({ length: 64 }, () => ({ typeId: 2 ** 31 - 1, quantity: 2 ** 31 - 1, active: 2 ** 31 - 1 }));
    fit.cargo = Array.from({ length: 1024 }, () => ({ typeId: 2 ** 31 - 1, quantity: 2 ** 31 - 1 }));
    fit.implants = Array.from({ length: 32 }, () => 2 ** 31 - 1);
    const big = await r.dispatch('fit.evaluate', { fit, skills: okSkills });
    if (big.error) bad.push(`largest fit: ${big.error.code} ${big.error.message}`);
    const text = await r.dispatch('fit.parse', { text: 'a'.repeat(MIB) });
    if (text.error) bad.push(`1 MiB text: ${text.error.code} ${text.error.message}`);
    const over = await r.dispatch('fit.parse', { text: 'a'.repeat(MAX_INBOUND_BYTES + 1) });
    if (over.error?.code !== 'too_large') bad.push(`over 2 MiB: ${over.error ? over.error.code : 'accepted'}`);
    const before = r.engine.n();
    await r.dispatch('fit.parse', { text: 'a'.repeat(MAX_INBOUND_BYTES + 1) });
    if (r.engine.n() !== before) bad.push('an oversize call reached the engine');
    return lines(bad);
  });

  // ---- 4.5 caps ----
  await run('FM-inflight-the-5th-concurrent-call-fails-at-once-and-another-plugin-is-not-affected', async () => {
    const r = rig(); r.engine.mode = 'hold';
    const args = { fit: okFit(), skills: okSkills };
    const four = [1, 2, 3, 4].map(() => r.invoke('fit.evaluate', args)); await settle();
    const fifth = r.invoke('fit.evaluate', args).then(() => 'ok', (e: Err) => `${String(e.code)} ${String(e.message)}`);
    const quick = await Promise.race([fifth, settle().then(() => 'still waiting')]);
    if (quick !== 'rate_limited fit: at most 4 calls in flight') return `5th call: ${quick}`;
    if (r.engine.n() !== 4) return `${r.engine.n()} calls reached the engine, want 4`;
    const other = r.invoke('fit.evaluate', args, 'p.b'); await settle();
    if (r.engine.n() !== 5) return 'another plugin was held back';
    r.engine.held[0]!.resolve(1); await settle();
    const sixth = r.invoke('fit.evaluate', args); await settle();
    if (r.engine.n() !== 6) return 'a settled call did not free its slot';
    // the refused fifth call took no slot: after everything settles, four more fit and the fifth does not
    for (const h of r.engine.held) h.resolve(1);
    await Promise.all([...four.slice(0, 4), other, sixth]); await settle();
    r.engine.held = [];
    const again = [1, 2, 3, 4].map(() => r.invoke('fit.evaluate', args)); await settle();
    const fifthAgain = await r.invoke('fit.evaluate', args).then(() => 'ok', (e: Err) => String(e.code));
    for (const h of r.engine.held) h.resolve(1);
    await Promise.all(again);
    return r.engine.n() === 10 && fifthAgain === 'rate_limited' ? true : `${r.engine.n()} engine calls, fifth ${fifthAgain}`;
  });

  await run('FM-inflight-a-failed-call-frees-its-slot-and-forget-drops-the-count', async () => {
    const r = rig();
    const args = { fit: okFit(), skills: okSkills };
    r.engine.mode = 'reject'; r.engine.rejectWith = new Error('boom');
    for (let i = 0; i < 6; i++) await r.invoke('fit.evaluate', args).then(() => undefined, () => undefined);
    if (r.engine.n() !== 6) return `after failures: ${r.engine.n()} engine calls, want 6 (a failure kept its slot)`;
    r.engine.mode = 'hold';
    [1, 2, 3, 4].forEach(() => void r.invoke('fit.evaluate', args)); await settle();
    r.handle.forget('p.a'); await settle();
    const after = [1, 2, 3, 4].map(() => r.invoke('fit.evaluate', args).then(() => 'ok', (e: Err) => String(e.code))); await settle();
    r.engine.mode = 'resolve';
    return r.engine.n() === 14 && r.engine.forgot.join() === 'p.a' ? true : `${r.engine.n()} engine calls, engine.forget ${r.engine.forgot.join()}, after: ${(await Promise.race([Promise.all(after), settle().then(() => ['?'])])).join()}`;
  });

  await run('FM-rate-the-51st-call-in-a-second-fails-and-another-plugin-is-not-affected', async () => {
    const r = rig();
    const args = { fit: okFit(), skills: okSkills };
    for (let i = 0; i < 50; i++) { const e = await r.invoke('fit.evaluate', args).then(() => '', (x: Err) => `${String(x.code)} ${String(x.message)}`); if (e) return `call ${i + 1}: ${e}`; }
    const e51 = await r.invoke('fit.evaluate', args).then(() => 'ok', (x: Err) => `${String(x.code)} ${String(x.message)}`);
    if (e51 !== 'rate_limited fit: at most 50 calls a second') return `51st: ${e51}`;
    if (r.engine.n() !== 50) return `${r.engine.n()} engine calls`;
    const other = await r.invoke('fit.evaluate', args, 'p.b').then(() => 'ok', (x: Err) => String(x.code));
    if (other !== 'ok') return `another plugin: ${other}`;
    r.t.now += 1_000;
    const later = await r.invoke('fit.evaluate', args).then(() => 'ok', (x: Err) => String(x.code));
    r.handle.forget('p.a');
    const afterForget = await r.invoke('fit.evaluate', args).then(() => 'ok', (x: Err) => String(x.code));
    return later === 'ok' && afterForget === 'ok' ? true : `a second later: ${later}, after forget: ${afterForget}`;
  });

  await run('FM-rate-FitCaps-alone', () => {
    const t = { now: 5_000 };
    const caps = new FitCaps(() => t.now);
    const bad: string[] = [];
    const rel: (() => void)[] = [];
    for (let i = 0; i < 4; i++) rel.push(caps.begin('p.a'));
    const e = outcome(() => caps.begin('p.a')); if (e.ok || e.code !== 'rate_limited' || e.message !== 'fit: at most 4 calls in flight') bad.push(`5th: ${JSON.stringify(e)}`);
    rel[0]!(); rel[0]!();                  // a second release of one slot must not free another
    const a = outcome(() => caps.begin('p.a')); if (!a.ok) bad.push('slot not freed');
    const b = outcome(() => caps.begin('p.a')); if (b.ok) bad.push('a double release freed two slots');
    return lines(bad);
  });

  // ---- jobs: ownership, one per plugin, lost, expired, purge ----
  /** A rig whose engine runs jobs: `jobStart` hands out ids 1, 2, ...; `jobStatus` answers the state set in `states` (default running); `jobCancel` cancels. */
  const jobRig = () => {
    const r = rig();
    const states = new Map<string, Record<string, unknown>>();
    let n = 0;
    const idOf = (k: number) => k.toString(16).padStart(32, '0');
    r.engine.replies.set('jobStart', () => { const id = idOf(++n); states.set(id, { state: 'running' }); return { jobId: id, pairs: 4, estimateMs: 1000, engine: META }; });
    r.engine.replies.set('jobStatus', p => { const id = (p as { jobId: string }).jobId; return jstatus(id, 'running', states.get(id) ?? {}); });
    r.engine.replies.set('jobPage', p => ({ results: [], cursor: `${(p as { jobId: string }).jobId.slice(-4)}.0`, engine: META }));
    r.engine.replies.set('jobCancel', p => { const id = (p as { jobId: string }).jobId; states.set(id, { state: 'cancelled', endedAt: 9 }); return jstatus(id, 'cancelled', { endedAt: 9 }); });
    const start = (plugin = 'p.a') => r.invoke('fit.jobStart', { spec: okSpec() }, plugin) as Promise<{ jobId: string }>;
    const call = (name: string, params: unknown, plugin = 'p.a') => r.invoke(`fit.${name}`, params, plugin).then(v => ({ ok: true as const, v: v as Record<string, unknown> }), (e: Error & { code?: string }) => ({ ok: false as const, code: String(e.code), message: e.message }));
    const calls = (m: string) => r.engine.calls.filter(c => c.method === m).length;
    return { ...r, states, start, call, calls, idOf };
  };
  const dropsOf = (e: FakeEngine): string[] => e.internals.filter(i => i.method === 'jobDrop').map(i => (i.params as { jobId: string }).jobId);
  const codeOf = (x: { ok: boolean; code?: string; message?: string }): string => (x.ok ? 'ok' : `${x.code} "${x.message}"`);

  await run('FM-job-owner-another-plugin-gets-not_found-the-same-as-an-unknown-id', async () => {
    const t = jobRig();
    const { jobId } = await t.start('p.a');
    const bad: string[] = [];
    const before = t.engine.n();
    for (const m of ['jobStatus', 'jobCancel'] as const) {
      const foreign = await t.call(m, { jobId }, 'p.b');
      const unknown = await t.call(m, { jobId: t.idOf(999) }, 'p.a');
      if (codeOf(foreign) !== 'not_found "jobId: no such job"') bad.push(`${m} foreign: ${codeOf(foreign)}`);
      if (codeOf(foreign) !== codeOf(unknown)) bad.push(`${m}: foreign "${codeOf(foreign)}" differs from unknown "${codeOf(unknown)}"`);
    }
    const page = await t.call('jobPage', { jobId, limit: 5 }, 'p.b'); if (codeOf(page) !== 'not_found "jobId: no such job"') bad.push(`jobPage foreign: ${codeOf(page)}`);
    if (t.engine.n() !== before) bad.push(`the engine saw ${t.engine.n() - before} call(s) for a job it does not own`);
    // The job's owner still works, and the foreign calls changed nothing.
    const mine = await t.call('jobStatus', { jobId }); if (!mine.ok || mine.v.state !== 'running') bad.push(`owner status: ${JSON.stringify(mine)}`);
    const cancelled = await t.call('jobCancel', { jobId }); if (!cancelled.ok || cancelled.v.state !== 'cancelled') bad.push(`owner cancel: ${JSON.stringify(cancelled)}`);
    // Through the real dispatcher the code and text reach the plugin.
    const rep = await t.dispatch('fit.jobStatus', { jobId }, 'p.b');
    if (rep.error?.code !== 'not_found' || rep.error?.message !== 'jobId: no such job') bad.push(`dispatcher reply ${JSON.stringify(rep.error)}`);
    // forget (a page stops) keeps the jobs: another start of the plugin sees them still.
    t.handle.forget('p.a');
    const after = await t.call('jobStatus', { jobId }); if (!after.ok) bad.push(`after forget: ${codeOf(after)}`);
    if (t.handle.jobs.count('p.a') !== 1) bad.push(`records after forget ${t.handle.jobs.count('p.a')}`);
    return lines(bad);
  });

  // The engine caps ended jobs that hold results engine-wide; the host tags each jobStart with an opaque owner per plugin so the cap
  // evicts from the plugin holding the most, not from whichever plugin ended first. The tag is not the plugin id, and a plugin cannot set it.
  await run('FM-job-start-carries-an-opaque-owner-per-plugin-that-a-plugin-cannot-set', async () => {
    const t = jobRig();
    const bad: string[] = [];
    await t.start('p.a'); t.states.set(t.idOf(1), { state: 'done', endedAt: 9 });
    await t.start('p.b');
    t.states.set(t.idOf(2), { state: 'done', endedAt: 9 });
    await t.start('p.a');
    const owners = t.engine.calls.filter(c => c.method === 'jobStart').map(c => (c.params as { owner?: unknown }).owner);
    if (owners.length !== 3 || owners.some(o => typeof o !== 'string' || o === '' || o.length > 64)) bad.push(`owners ${JSON.stringify(owners)}`);
    else {
      if (owners[0] !== owners[2]) bad.push(`p.a got two owners ${String(owners[0])}, ${String(owners[2])}`);
      if (owners[0] === owners[1]) bad.push('p.a and p.b share an owner');
      if (owners.some(o => String(o).includes('p.'))) bad.push(`an owner carries the plugin id: ${JSON.stringify(owners)}`);
    }
    const spec = (t.engine.calls.filter(c => c.method === 'jobStart')[0]!.params as { spec?: unknown }).spec;
    if (JSON.stringify(spec) !== JSON.stringify(okSpec())) bad.push('the spec changed on the way');
    const own = await t.call('jobStart', { spec: okSpec(), owner: 'o1' }, 'p.c');
    if (codeOf(own) !== 'bad_params "owner: not a field of this method"') bad.push(`a plugin's own owner: ${codeOf(own)}`);
    return lines(bad);
  });

  await run('FM-job-one-per-plugin', async () => {
    const t = jobRig();
    const bad: string[] = [];
    const first = await t.start('p.a');
    const second = await t.call('jobStart', { spec: okSpec() });
    if (codeOf(second) !== 'rate_limited "fit: one job at a time"') bad.push(`second while running: ${codeOf(second)}`);
    if (t.calls('jobStart') !== 1) bad.push(`the engine saw ${t.calls('jobStart')} jobStart calls`);
    // Another plugin has its own job.
    const other = await t.call('jobStart', { spec: okSpec() }, 'p.b'); if (!other.ok) bad.push(`other plugin: ${codeOf(other)}`);
    // The job ended in the engine: the host asks before it refuses, and lets the plugin start another.
    t.states.set(first.jobId, { state: 'done', endedAt: 5, unread: 4 });
    const third = await t.call('jobStart', { spec: okSpec() }); if (!third.ok) bad.push(`after done: ${codeOf(third)}`);
    // A queued job counts too.
    const idThird = third.ok ? String(third.v.jobId) : '';
    t.states.set(idThird, { state: 'queued' });
    const fourth = await t.call('jobStart', { spec: okSpec() }); if (codeOf(fourth) !== 'rate_limited "fit: one job at a time"') bad.push(`while queued: ${codeOf(fourth)}`);
    // A cancel frees the plugin.
    await t.call('jobCancel', { jobId: idThird });
    const fifth = await t.call('jobStart', { spec: okSpec() }); if (!fifth.ok) bad.push(`after cancel: ${codeOf(fifth)}`);
    // A job the engine no longer holds (not_found at the refresh) does not block either.
    const idFifth = fifth.ok ? String(fifth.v.jobId) : '';
    t.engine.replies.set('jobStatus', () => { throw new FitEngineError('not_found', 'jobId: no such job'); });
    const sixth = await t.call('jobStart', { spec: okSpec() }); if (!sixth.ok) bad.push(`after the engine lost it: ${codeOf(sixth)}`);
    const gone = await t.call('jobStatus', { jobId: idFifth }); if (!gone.ok || gone.v.state !== 'lost') bad.push(`status of the job the engine lost: ${codeOf(gone)} ${JSON.stringify(gone)}`);
    return lines(bad);
  });

  await run('FM-job-one-per-plugin-two-starts-at-once', async () => {
    const r = rig();
    r.engine.mode = 'hold';
    const bad: string[] = [];
    const a = r.invoke('fit.jobStart', { spec: okSpec() }).then(() => 'ok', (e: Error & { code?: string }) => String(e.code));
    await settle();
    r.engine.mode = 'resolve';   // a second start that got through would answer at once
    const b = await r.invoke('fit.jobStart', { spec: okSpec() }).then(() => 'ok', (e: Error & { code?: string }) => `${String(e.code)} ${e.message}`);
    if (b !== 'rate_limited fit: one job at a time') bad.push(`second start while the first is in flight: ${b}`);
    r.engine.held[0]?.resolve({ jobId: JOB_A, pairs: 1, estimateMs: 1, engine: META });
    if (await a !== 'ok') bad.push('the first start did not finish');
    if (r.engine.calls.filter(c => c.method === 'jobStart').length !== 1) bad.push('the engine saw two starts');
    return lines(bad);
  });

  await run('FM-job-lost', async () => {
    const t = jobRig();
    const bad: string[] = [];
    const running = await t.start('p.a');
    const finished = await t.start('p.b');
    t.states.set(finished.jobId, { state: 'done', endedAt: 7, unread: 3, done: 4, counts: { ok: 3, ok_with_downgrades: 1, no_candidate: 0, uncertain: 0 } });
    const seen = await t.call('jobStatus', { jobId: finished.jobId }, 'p.b'); if (!seen.ok || seen.v.state !== 'done') bad.push(`done status: ${codeOf(seen)}`);
    await t.call('jobStatus', { jobId: running.jobId });
    // The scripted crash: no process, then a new one. Both ids belong to a dead generation.
    t.engine.crash();
    const nCalls = t.engine.n();
    const lostNow = await t.call('jobStatus', { jobId: running.jobId });
    if (!lostNow.ok || lostNow.v.state !== 'lost') bad.push(`while the engine is down: ${codeOf(lostNow)} ${JSON.stringify(lostNow)}`);
    t.engine.restart();
    const lost = await t.call('jobStatus', { jobId: running.jobId });
    if (!lost.ok || lost.v.state !== 'lost' || lost.v.jobId !== running.jobId || lost.v.total !== 4 || (lost.v.engine as { sdeVersion?: string })?.sdeVersion !== 'sde1') bad.push(`running job after the restart: ${JSON.stringify(lost)}`);
    const cancelLost = await t.call('jobCancel', { jobId: running.jobId }); if (!cancelLost.ok || cancelLost.v.state !== 'lost') bad.push(`cancel of a lost job: ${codeOf(cancelLost)}`);
    const pageLost = await t.call('jobPage', { jobId: running.jobId, limit: 5 }); if (codeOf(pageLost) !== 'not_found "jobId: no such job"') bad.push(`page of a lost job: ${codeOf(pageLost)}`);
    if (t.engine.n() !== nCalls) bad.push(`the new engine was asked ${t.engine.n() - nCalls} time(s) about a job of the old one`);
    // The ended job: its unread results went with the process: expired, with the last unread count.
    const expired = await t.call('jobStatus', { jobId: finished.jobId }, 'p.b');
    if (!expired.ok || expired.v.state !== 'expired' || expired.v.unread !== 3 || expired.v.endedAt !== 7 || expired.v.done !== 4) bad.push(`ended job after the restart: ${JSON.stringify(expired)}`);
    // The answer stays the same on the next ask, and another plugin still gets not_found.
    const again = await t.call('jobStatus', { jobId: finished.jobId }, 'p.b'); if (!again.ok || again.v.state !== 'expired' || again.v.unread !== 3) bad.push(`second ask: ${JSON.stringify(again)}`);
    const foreign = await t.call('jobStatus', { jobId: finished.jobId }, 'p.a'); if (codeOf(foreign) !== 'not_found "jobId: no such job"') bad.push(`foreign after restart: ${codeOf(foreign)}`);
    // A lost job does not block a new start.
    const fresh = await t.call('jobStart', { spec: okSpec() }); if (!fresh.ok) bad.push(`start after a crash: ${codeOf(fresh)}`);
    // A job of the new process works as usual.
    if (fresh.ok) { const st = await t.call('jobStatus', { jobId: String(fresh.v.jobId) }); if (!st.ok || st.v.state !== 'running') bad.push(`new job: ${codeOf(st)}`); }
    // The unknown id of an app restart (no record at all) is not_found, the engine is not asked.
    const n2 = t.engine.n();
    const unknown = await t.call('jobStatus', { jobId: JOB_B }); if (codeOf(unknown) !== 'not_found "jobId: no such job"' || t.engine.n() !== n2) bad.push(`unknown id: ${codeOf(unknown)}`);
    return lines(bad);
  });

  await run('FM-job-expired', async () => {
    const t = jobRig();
    const bad: string[] = [];
    const j = await t.start('p.a');
    // The engine's own tombstone passes as it is.
    t.states.set(j.jobId, { state: 'expired', total: 4, unread: 2, endedAt: 3, expiresAt: 4 });
    const tomb = await t.call('jobStatus', { jobId: j.jobId }); if (!tomb.ok || tomb.v.state !== 'expired' || tomb.v.unread !== 2) bad.push(`tombstone: ${JSON.stringify(tomb)}`);
    // The job never goes back to running: after an engine stop the host says expired with the unread count it saw last.
    const k = await t.start('p.a');
    t.states.set(k.jobId, { state: 'done', unread: 4, endedAt: 8, expiresAt: 800 });
    await t.call('jobStatus', { jobId: k.jobId });
    // A jobsHeld answer updates the record too (the idle check feeds it): unread went down to 1 by acknowledged pages.
    t.handle.jobs.noteHeld({ held: 1, jobs: [{ jobId: k.jobId, state: 'done', unread: 1, expiresAt: 900 }, { jobId: 'f'.repeat(32), state: 'done', unread: 9 }, null, { jobId: 5 }] });
    t.engine.crash(); t.engine.restart();
    const st = await t.call('jobStatus', { jobId: k.jobId });
    if (!st.ok || st.v.state !== 'expired' || st.v.unread !== 1 || st.v.expiresAt !== 900 || st.v.endedAt !== 8) bad.push(`after a stop: ${JSON.stringify(st)}`);
    // A cancelled or failed job is an ended job as well.
    for (const state of ['cancelled', 'failed']) {
      const x = await t.start('p.c'); t.states.set(x.jobId, { state, unread: 2 }); await t.call('jobStatus', { jobId: x.jobId }, 'p.c');
      t.engine.crash(); t.engine.restart();
      const y = await t.call('jobStatus', { jobId: x.jobId }, 'p.c'); if (!y.ok || y.v.state !== 'expired' || y.v.unread !== 2) bad.push(`${state} after a stop: ${JSON.stringify(y)}`);
    }
    // The engine still on the same process but without the job (a tombstone it dropped): expired for an ended job, lost for an active one.
    const m = await t.start('p.d'); t.states.set(m.jobId, { state: 'done', unread: 5 }); await t.call('jobStatus', { jobId: m.jobId }, 'p.d');
    t.engine.replies.set('jobStatus', () => { throw new FitEngineError('not_found', 'jobId: no such job'); });
    const dropped = await t.call('jobStatus', { jobId: m.jobId }, 'p.d'); if (!dropped.ok || dropped.v.state !== 'expired' || dropped.v.unread !== 5) bad.push(`dropped by the engine: ${JSON.stringify(dropped)}`);
    return lines(bad);
  });

  // ---- solve and job replies (1.16.0 warnings; FitJobStatus.failure): the host passes the engine's fields through untouched ----
  const WARNINGS = [
    { code: 'officer', group: 'high', index: null, typeId: 99, message: 'An Officer module was chosen.' },
    { code: 'officer', group: 'low', index: 2, typeId: 98, message: 'Another.' },
    { code: 'capacitor', message: 'The capacitor is worse.', train: [{ skillTypeId: 3417, level: 4 }, { skillTypeId: 3418, level: 3 }] },
  ];
  const solveCore = (warnings: unknown) => ({ status: 'ok', changes: [], baseline: { designed: { dps: 1, ehp: 2, capStable: true, valid: true }, flown: { dps: 1, ehp: 2, capStable: true, valid: true }, used: 'flown' },
    warnings, capped: false, evaluations: 3, skillsIgnored: 0, policy: okPolicy(), engine: META });

  await run('FM-reply-solve-passes-warnings-through-untouched', async () => {
    const bad: string[] = [];
    for (const w of [WARNINGS, []]) {
      const t = rig();
      const reply = solveCore(w);
      t.engine.replies.set('solve', () => reply);
      const got = await t.invoke('fit.solve', { kind: 'refit', fit: okFit(), skills: okSkills, policy: okPolicy() });
      if (JSON.stringify(got) !== JSON.stringify(reply)) bad.push(`solve reply changed for ${JSON.stringify(w).slice(0, 40)}: ${JSON.stringify(got)}`);
    }
    return lines(bad);
  });

  await run('FM-reply-jobPage-keeps-warnings-and-jobStatus-keeps-failure', async () => {
    const t = jobRig();
    const bad: string[] = [];
    const j = await t.start('p.a');
    const results = [{ ref: 'a', hullTypeId: 587, solve: solveCore(WARNINGS) }, { ref: 'b', hullTypeId: 588, solve: solveCore([]) }];
    t.engine.replies.set('jobPage', () => ({ results, cursor: 'k.2', engine: META }));
    const page = await t.call('jobPage', { jobId: j.jobId, limit: 5 });
    if (!page.ok || JSON.stringify(page.v.results) !== JSON.stringify(results)) bad.push(`page results changed: ${JSON.stringify(page)}`);
    const FAILURE = 'pair 3 (fits[1]): internal: a pair panicked';
    t.states.set(j.jobId, { state: 'failed', unread: 1, endedAt: 4, failure: FAILURE });
    const st = await t.call('jobStatus', { jobId: j.jobId });
    if (!st.ok || st.v.state !== 'failed' || st.v.failure !== FAILURE) bad.push(`failed status lost its failure: ${JSON.stringify(st)}`);
    // The record keeps the field: after the engine restarts the job reads as expired and still says why.
    t.engine.crash(); t.engine.restart();
    const after = await t.call('jobStatus', { jobId: j.jobId });
    if (!after.ok || after.v.state !== 'expired' || after.v.failure !== FAILURE) bad.push(`expired status lost its failure: ${JSON.stringify(after)}`);
    return lines(bad);
  });

  await run('FM-job-purge', async () => {
    const t = jobRig();
    const bad: string[] = [];
    const a = await t.start('p.a');
    const old = await t.start('p.b');
    const b = old; // p.b's job on the first process
    t.engine.crash(); t.engine.restart();
    const b2 = await t.start('p.b'); // p.b now has a dead job and a live one
    const other = await t.start('p.c');
    await t.handle.purge('p.b');
    const drops = t.engine.internals.filter(i => i.method === 'jobDrop').map(i => (i.params as { jobId: string }).jobId);
    if (drops.join() !== b2.jobId) bad.push(`dropped ${drops.join() || 'nothing'}, want only the live job ${b2.jobId} (the dead one is not on this engine)`);
    if (t.engine.internals.some(i => i.timeoutMs !== 5000 || i.method !== 'jobDrop')) bad.push(`internal calls ${JSON.stringify(t.engine.internals)}`);
    if (t.handle.jobs.count('p.b') !== 0) bad.push(`records left for p.b: ${t.handle.jobs.count('p.b')}`);
    for (const id of [b.jobId, b2.jobId]) { const x = await t.call('jobStatus', { jobId: id }, 'p.b'); if (codeOf(x) !== 'not_found "jobId: no such job"') bad.push(`after purge ${id.slice(-2)}: ${codeOf(x)}`); }
    // Others keep theirs: p.a's job is dead (first process), p.c's lives.
    const keepC = await t.call('jobStatus', { jobId: other.jobId }, 'p.c'); if (!keepC.ok || keepC.v.state !== 'running') bad.push(`p.c after p.b's purge: ${codeOf(keepC)}`);
    const keepA = await t.call('jobStatus', { jobId: a.jobId }, 'p.a'); if (!keepA.ok || keepA.v.state !== 'lost') bad.push(`p.a after p.b's purge: ${codeOf(keepA)}`);
    // A purge of a plugin with no job, and with a failing engine, resolves.
    await t.handle.purge('p.nobody');
    t.engine.failDrop = true; await t.handle.purge('p.c');
    if (t.handle.jobs.count('p.c') !== 0) bad.push('a failed drop kept the record');
    // The plugin can start again after a purge.
    const again = await t.call('jobStart', { spec: okSpec() }, 'p.b'); if (!again.ok) bad.push(`start after purge: ${codeOf(again)}`);
    return lines(bad);
  });

  await run('FM-job-purge-while-a-start-is-in-flight-drops-the-job-it-made', async () => {
    const r = rig();
    r.engine.mode = 'hold';
    const bad: string[] = [];
    const start = r.invoke('fit.jobStart', { spec: okSpec() }, 'p.a').then(() => 'ok', (e: Error & { code?: string }) => String(e.code));
    await settle();
    await r.handle.purge('p.a');
    r.engine.held[0]?.resolve({ jobId: JOB_A, pairs: 1, estimateMs: 1, engine: META });
    const res = await start;
    if (res !== 'unavailable') bad.push(`the start answered ${res}`);
    // The text says what happened (the plugin's jobs were cleared), not that the engine stopped.
    const r0 = rig(); r0.engine.mode = 'hold';
    const s0 = r0.invoke('fit.jobStart', { spec: okSpec() }, 'p.a').then(() => 'ok', (e: Error) => e.message);
    await settle(); await r0.handle.purge('p.a'); r0.engine.held[0]?.resolve({ jobId: JOB_A, pairs: 1, estimateMs: 1, engine: META });
    const m0 = await s0;
    if (m0 !== 'fit: the plugin\'s jobs were cleared') bad.push(`purge message "${m0}"`);
    const drops = r.engine.internals.filter(i => i.method === 'jobDrop').map(i => (i.params as { jobId: string }).jobId);
    if (drops.join() !== JOB_A) bad.push(`dropped ${drops.join() || 'nothing'}`);
    if (r.handle.jobs.count('p.a') !== 0) bad.push('a record was made after the purge');
    // A purge frees the slot too: the plugin can start again at once (the old start's job is dropped when its reply comes).
    const r3 = rig(); r3.engine.mode = 'hold';
    r3.invoke('fit.jobStart', { spec: okSpec() }, 'p.a').catch(() => undefined);
    await settle(); await r3.handle.purge('p.a'); r3.engine.mode = 'resolve';
    const again = await r3.invoke('fit.jobStart', { spec: okSpec() }, 'p.a').then(() => 'ok', (e: Error & { code?: string }) => `${String(e.code)} ${e.message}`);
    if (again !== 'ok') bad.push(`a start after a purge while the old one is in flight: ${again}`);
    return lines(bad);
  });

  await run('FM-job-a-start-in-flight-at-a-forget-is-an-orphan-its-job-is-dropped-and-the-new-page-can-start', async () => {
    // A page reload during a jobStart: the old caller is gone and could never learn the job id. The reply drops the job and records nothing; the new page's
    // start is not locked out meanwhile.
    const r = rig(); r.engine.mode = 'hold';
    const bad: string[] = [];
    const old = r.invoke('fit.jobStart', { spec: okSpec() }, 'p.a').then(() => 'ok', (e: Error) => e.message);
    await settle();
    r.handle.forget('p.a');
    const fresh = r.invoke('fit.jobStart', { spec: okSpec() }, 'p.a').then(() => 'ok', (e: Error & { code?: string }) => `${String(e.code)} ${e.message}`);
    await settle();
    if (r.engine.held.length !== 2) bad.push(`the new page's start did not reach the engine (${r.engine.held.length} held)`);
    r.engine.held[0]?.resolve({ jobId: JOB_A, pairs: 1, estimateMs: 1, engine: META });   // the orphan's reply
    await old;
    if (dropsOf(r.engine).join() !== JOB_A) bad.push(`dropped ${dropsOf(r.engine).join() || 'nothing'}, want the orphan ${JOB_A}`);
    if (r.handle.jobs.count('p.a') !== 0) bad.push('the orphan was recorded');
    r.engine.held[1]?.resolve({ jobId: JOB_B, pairs: 1, estimateMs: 1, engine: META });
    if (await fresh !== 'ok') bad.push(`the new page's start answered ${await fresh}`);
    if (r.handle.jobs.count('p.a') !== 1) bad.push(`records after the new start ${r.handle.jobs.count('p.a')}`);
    // The old start finishing late does not free the slot of the new one: a third start is refused while the second runs.
    const r2 = rig(); r2.engine.mode = 'hold';
    r2.invoke('fit.jobStart', { spec: okSpec() }, 'p.a').catch(() => undefined); await settle();
    r2.handle.forget('p.a');
    r2.invoke('fit.jobStart', { spec: okSpec() }, 'p.a').catch(() => undefined); await settle();
    r2.engine.held[0]?.resolve({ jobId: JOB_A, pairs: 1, estimateMs: 1, engine: META }); await settle();
    r2.engine.mode = 'resolve';
    const third = await r2.invoke('fit.jobStart', { spec: okSpec() }, 'p.a').then(() => 'ok', (e: Error & { code?: string }) => String(e.code));
    if (third !== 'rate_limited') bad.push(`a third start while the new page's start runs: ${third}`);
    // A forget with no start in flight changes nothing: the jobs stay.
    const t = jobRig(); await t.start('p.a'); t.handle.forget('p.a');
    if (t.handle.jobs.count('p.a') !== 1 || dropsOf(t.engine).length !== 0) bad.push('a plain forget dropped a job');
    return lines(bad);
  });

  await run('FM-job-records-are-capped-per-plugin-and-an-active-job-stays', async () => {
    const t = jobRig();
    const bad: string[] = [];
    const ids: string[] = [];
    for (let i = 0; i < 20; i++) {
      const j = await t.start('p.a'); ids.push(j.jobId);
      t.states.set(j.jobId, { state: 'done', unread: 0 });
    }
    if (t.handle.jobs.count('p.a') !== 16) bad.push(`records ${t.handle.jobs.count('p.a')}, want 16`);
    const oldest = await t.call('jobStatus', { jobId: ids[0]! }); if (codeOf(oldest) !== 'not_found "jobId: no such job"') bad.push(`the oldest: ${codeOf(oldest)}`);
    const newest = await t.call('jobStatus', { jobId: ids[19]! }); if (!newest.ok) bad.push(`the newest: ${codeOf(newest)}`);
    // Every trimmed record is dropped in the engine as well (4 of 20), the ones that stay are not.
    if (dropsOf(t.engine).join() !== ids.slice(0, 4).join()) bad.push(`dropped ${dropsOf(t.engine).map(x => x.slice(-2)).join() || 'nothing'}, want the first four`);
    return lines(bad);
  });

  await run('FM-job-an-active-record-older-than-the-trimmed-ones-stays', async () => {
    // The OLDEST record is active on the live engine (the engine's hold check named it running), 15 ended ones follow, then a 17th start: the oldest ended
    // one goes, the active one stays however old it is.
    const t = jobRig();
    const bad: string[] = [];
    const first = await t.start('p.a');
    const ids: string[] = [first.jobId];
    for (let i = 0; i < 15; i++) {
      t.states.set(ids.at(-1)!, { state: 'done', unread: 0 });
      ids.push((await t.start('p.a')).jobId);
    }
    t.states.set(ids.at(-1)!, { state: 'done', unread: 0 });
    if (t.handle.jobs.count('p.a') !== 16) bad.push(`records before the 17th ${t.handle.jobs.count('p.a')}`);
    // The 17th start is held in the engine; meanwhile a hold check names the first job running again.
    let release: (v: unknown) => void = () => undefined;
    t.engine.replies.set('jobStart', () => new Promise(res => { release = res; }));
    const st = t.start('p.a').then(() => 'ok', (e: Error) => e.message);
    await settle();
    t.handle.jobs.noteHeld({ held: 1, jobs: [{ jobId: first.jobId, state: 'running', unread: 0 }] });
    release({ jobId: t.idOf(17), pairs: 4, estimateMs: 1000, engine: META });
    if (await st !== 'ok') bad.push('the 17th start failed');
    if (t.handle.jobs.count('p.a') !== 16) bad.push(`records after the 17th ${t.handle.jobs.count('p.a')}`);
    const a = await t.call('jobStatus', { jobId: first.jobId }); if (!a.ok) bad.push(`the old active job: ${codeOf(a)}`);
    const second = await t.call('jobStatus', { jobId: ids[1]! }); if (codeOf(second) !== 'not_found "jobId: no such job"') bad.push(`the oldest ended job: ${codeOf(second)}`);
    if (dropsOf(t.engine).join() !== ids[1]) bad.push(`dropped ${dropsOf(t.engine).map(x => x.slice(-2)).join() || 'nothing'}, want only the oldest ended job`);
    return lines(bad);
  });

  await run('FM-job-trim-prefers-a-job-with-nothing-unread-and-drops-what-it-trims-in-the-engine', async () => {
    // 17 jobs; the first ended with unread results: the oldest job with nothing unread (#2) goes first, #1 stays; the engine hears jobDrop for #2 only. A purge
    // then drops all 16 that are left.
    const t = jobRig();
    const bad: string[] = [];
    const ids: string[] = [];
    for (let i = 0; i < 17; i++) {
      const j = await t.start('p.a'); ids.push(j.jobId);
      t.states.set(j.jobId, i === 0 ? { state: 'done', unread: 3 } : { state: 'done', unread: 0 });
    }
    if (t.handle.jobs.count('p.a') !== 16) bad.push(`records ${t.handle.jobs.count('p.a')}`);
    if (dropsOf(t.engine).join() !== ids[1]) bad.push(`dropped ${dropsOf(t.engine).map(x => x.slice(-2)).join() || 'nothing'}, want #2 only`);
    const one = await t.call('jobStatus', { jobId: ids[0]! }); if (!one.ok || one.v.unread !== 3) bad.push(`the job with unread results: ${codeOf(one)}`);
    const two = await t.call('jobStatus', { jobId: ids[1]! }); if (codeOf(two) !== 'not_found "jobId: no such job"') bad.push(`#2: ${codeOf(two)}`);
    // With every ended job holding unread results, the oldest goes, and is dropped.
    const u = jobRig();
    const uids: string[] = [];
    for (let i = 0; i < 17; i++) { const j = await u.start('p.a'); uids.push(j.jobId); u.states.set(j.jobId, { state: 'done', unread: 2 }); }
    if (dropsOf(u.engine).join() !== uids[0]) bad.push(`all unread: dropped ${dropsOf(u.engine).map(x => x.slice(-2)).join() || 'nothing'}, want #1`);
    // A record of a dead engine is trimmed without a drop (the engine that has it is gone).
    const d = jobRig();
    const first = await d.start('p.a'); d.states.set(first.jobId, { state: 'done', unread: 0 });
    d.engine.crash(); d.engine.restart();
    for (let i = 0; i < 16; i++) { const j = await d.start('p.a'); d.states.set(j.jobId, { state: 'done', unread: 0 }); }
    if (d.handle.jobs.count('p.a') !== 16 || dropsOf(d.engine).length !== 0) bad.push(`dead record: ${d.handle.jobs.count('p.a')} records, ${dropsOf(d.engine).length} drops`);
    await t.handle.purge('p.a');
    if (dropsOf(t.engine).length !== 1 + 16) bad.push(`after the purge ${dropsOf(t.engine).length} drops, want 17`);
    return lines(bad);
  });

  await run('FM-job-replies-the-engine-sends-that-are-not-a-job-are-passed-as-they-are', async () => {
    const t = jobRig();
    t.engine.replies.set('jobStart', () => ({ echoed: 'x' }));
    const out = await t.call('jobStart', { spec: okSpec() });
    return out.ok && JSON.stringify(out.v) === '{"echoed":"x"}' && t.handle.jobs.count() === 0 ? true : `got ${JSON.stringify(out)} records ${t.handle.jobs.count()}`;
  });

  // ---- 4.6 error table ----
  await run('FM-errors-engine-text-passes-only-for-bad_params-of-the-right-shape', async () => {
    const bad: string[] = [];
    const secret = 'C:\\Users\\someone\\secret';
    const long = `fit.cargo[1].typeId: ${'x'.repeat(400)}`;
    const cases: [string, unknown, string, (m: string) => boolean][] = [
      ['bad_params right shape', new FitEngineError('bad_params', 'fit.modules[3].typeId: not in this SDE'), 'bad_params', m => m === 'fit.modules[3].typeId: not in this SDE'],
      ['bad_params wrong shape', new FitEngineError('bad_params', `${secret}: nope`), 'bad_params', m => !m.includes('secret') && m.length > 0],
      ['bad_params no path', new FitEngineError('bad_params', 'something went wrong near /home/x'), 'bad_params', m => !m.includes('/home') && m.length > 0],
      ['bad_params 400 chars', new FitEngineError('bad_params', long), 'bad_params', m => m.length <= 200 && m.startsWith('fit.cargo[1].typeId: ')],
      ['too_large', new FitEngineError('too_large', `result is ${secret}`), 'too_large', m => !m.includes('secret') && m.length > 0],
      ['too_large, spec pairs', new FitEngineError('too_large', 'spec: at most 5000 pairs (fits x hulls)'), 'too_large', m => m === 'spec: at most 5000 pairs (fits x hulls)'],
      ['too_large, estimate', new FitEngineError('too_large', 'spec: the estimate (2000000 ms) is over 1800000 ms'), 'too_large', m => m.startsWith('spec: the estimate')],
      ['too_large, fit too large to expand', new FitEngineError('too_large', 'fit: fit too large'), 'too_large', m => m === 'fit: fit too large'],
      ['too_large, 4 MiB result', new FitEngineError('too_large', 'the result is larger than 4194304 bytes'), 'too_large', m => m === 'fit: result is larger than 4 MiB'],
      ['not_found (a job)', new FitEngineError('not_found', 'jobId: no such job'), 'not_found', m => m === 'jobId: no such job'],
      ['not_found, any text', new FitEngineError('not_found', `${secret}: gone`), 'not_found', m => m === 'jobId: no such job'],
      ['rate_limited (jobs wait)', new FitEngineError('rate_limited', 'jobs: 4 jobs already wait'), 'rate_limited', m => m === 'jobs: 4 jobs already wait'],
      ['rate_limited, any text', new FitEngineError('rate_limited', `${secret} busy`), 'rate_limited', m => m === 'fit: too many jobs are waiting'],
      ['internal', new FitEngineError('internal', `panic at ${secret}`), 'internal', m => m === 'the fitting engine failed'],
      ['unknown engine code', new FitEngineError('weird', secret), 'internal', m => m === 'the fitting engine failed'],
      ['engine says unavailable', new FitEngineError('unavailable', secret), 'internal', m => m === 'the fitting engine failed'],
      ['plain Error', new Error(`ENOENT ${secret}`), 'internal', m => m === 'the fitting engine failed'],
      ['a thrown string', secret, 'internal', m => m === 'the fitting engine failed'],
    ];
    for (const [n, err, code, msg] of cases) {
      const r = rig(); r.engine.mode = 'reject'; r.engine.rejectWith = err;
      const e = await r.invoke('fit.evaluate', { fit: okFit(), skills: okSkills }).then(() => undefined, (x: Error & { code?: string }) => x);
      if (!e) { bad.push(`${n}: no error`); continue; }
      if (e.code !== code || !msg(e.message)) bad.push(`${n}: ${String(e.code)} "${e.message}"`);
      if (!isHostError(e)) bad.push(`${n}: not a host error (toApiError would hide its code)`);
      const rep = await (async () => { const r2 = rig(); r2.engine.mode = 'reject'; r2.engine.rejectWith = err; return r2.dispatch('fit.evaluate', { fit: okFit(), skills: okSkills }); })();
      if (rep.error?.code !== code || (rep.error?.message ?? '').includes('secret')) bad.push(`${n}: dispatcher reply ${rep.error ? `${rep.error.code} "${rep.error.message}"` : 'none'}`);
    }
    return lines(bad);
  });

  await run('FM-errors-host-side-failures-pass-with-their-fixed-text', async () => {
    const bad: string[] = [];
    const cases: [string, string, string][] = [
      ['unavailable', 'unavailable', 'the fitting engine stopped; the next call starts it again'],
      ['unavailable', 'unavailable', 'the fitting engine is restarting'],
      ['unavailable', 'unavailable', 'the fitting engine is not available; restart EVE-Cyno'],
      ['timeout', 'timeout', 'fit: timed out'],
      ['too_large', 'too_large', 'fit: result is larger than 4 MiB'],
    ];
    for (const [code, c, text] of cases) {
      const r = rig(); r.engine.mode = 'reject'; r.engine.rejectWith = coded(c as 'unavailable', text);
      const e = await r.invoke('fit.hash', { fit: okFit() }).then(() => undefined, (x: Error & { code?: string }) => x);
      if (!e || e.code !== c || e.message !== text) bad.push(`${code} "${text}": got ${e ? `${String(e.code)} "${e.message}"` : 'no error'}`);
      const rep = await (async () => { const r2 = rig(); r2.engine.mode = 'reject'; r2.engine.rejectWith = coded(c as 'unavailable', text); return r2.dispatch('fit.hash', { fit: okFit() }); })();
      if (rep.error?.code !== c) bad.push(`${code}: dispatcher reply ${rep.error?.code ?? 'none'}`);
    }
    return lines(bad);
  });

  // Through the REAL Dispatcher the plugin sees the field name; toApiError's "code: " strip must not eat it. `fit: timed out` keeps its prefix too,
  // like every other fixed fit text (`fit: result is larger than 4 MiB`, `fit: at most 50 calls a second`).
  await run('FM-errors-the-plugin-visible-message-keeps-the-field-name', async () => {
    const bad: string[] = [];
    const expect = (label: string, rep: { error?: { code: string; message: string } }, code: string, message: string | RegExp) => {
      const m = rep.error?.message ?? '';
      const ok = rep.error?.code === code && (typeof message === 'string' ? m === message : message.test(m));
      if (!ok) bad.push(`${label}: got ${rep.error ? `${rep.error.code} "${m}"` : 'no error'}`);
    };
    const r = rig();
    expect('text over 1 MiB', await r.dispatch('fit.parse', { text: 'a'.repeat(MIB + 1) }), 'too_large', 'text: at most 1 MiB');
    expect('unknown top-level key', await r.dispatch('fit.hash', { fit: okFit(), extra: 1 }), 'bad_params', 'extra: not a field of this method');
    expect('missing limit', await r.dispatch('fit.searchItems', { query: 'rifter', category: 'ship' }), 'bad_params', /^limit: /);
    const t = rig(); t.engine.mode = 'reject'; t.engine.rejectWith = coded('timeout', 'fit: timed out');
    expect('engine timeout', await t.dispatch('fit.hash', { fit: okFit() }), 'timeout', 'fit: timed out');
    const u = rig(); u.engine.mode = 'reject'; u.engine.rejectWith = new FitEngineError('bad_params', 'fit.modules[3].typeId: not in this SDE');
    expect('engine bad_params path', await u.dispatch('fit.hash', { fit: okFit() }), 'bad_params', 'fit.modules[3].typeId: not in this SDE');
    return lines(bad);
  });

  await run('FM-errors-mapFitError-is-total', () => {
    const bad: string[] = [];
    for (const v of [undefined, null, 5, {}, { code: 'bad_params' }, new Error('x'), new FitEngineError('bad_params', '')]) {
      const o = outcome(() => { throw mapFitError(v); });
      if (o.ok || o.code === 'undefined' || o.message === '') bad.push(`${JSON.stringify(v)} -> ${JSON.stringify(o)}`);
    }
    return lines(bad);
  });

  // The purge follows the grant store (plugins.ts wires it), so every path that changes a grant reaches it: the uninstall's grant step, an update that
  // drops `fit` or narrows Characters, a Characters revoke, a narrowed selection in a prompt, a character removed from every selection.
  await run('FM-job-purge-grant-hooks', async () => {
    const bad: string[] = [];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fit-purge-'));
    try {
      const store = new GrantStore(path.join(dir, 'grants.json')); store.load();
      const purged: string[] = [];
      purgeFitJobsOnGrantChange(store, async id => { purged.push(id); });
      const g = (over: Partial<Granted>, fit = true): Granted => ({ ...emptyGranted(), ...over, flags: { ...emptyGranted().flags, fit } });
      const rec = (id: string, granted: Granted, version = '1.0.0'): GrantRecord => ({ pluginId: id, version, granted, decidedAt: '2026-11-09T00:00:00.000Z' });
      const step = async (label: string, want: string, act: () => unknown): Promise<void> => {
        purged.length = 0;
        await act(); await settle();
        if (purged.join() !== want) bad.push(`${label}: purged ${purged.join() || 'nothing'}, want ${want || 'nothing'}`);
      };
      await step('a new record', '', () => store.set(rec('p.a', g({ characters: 'all' }))));
      await step('an update with the same grant', '', () => store.set(rec('p.a', g({ characters: 'all' }), '1.0.1')));
      await step('Characters all to selected (an update narrows it)', 'p.a', () => store.set(rec('p.a', g({ characters: 'selected', selected: [7, 8] }))));
      await step('a selection that loses a character (prompt, E1 removal)', 'p.a', () => store.setSaved(rec('p.a', g({ characters: 'selected', selected: [7] }))));
      await step('a selection that gains one', '', () => store.set(rec('p.a', g({ characters: 'selected', selected: [7, 9] }))));
      await step('Characters to all', '', () => store.set(rec('p.a', g({ characters: 'all' }))));
      await step('Characters revoked (R17)', 'p.a', () => store.setSaved({ ...rec('p.a', g({ characters: 'none' })), revoked: ['characters'] }));
      await step('fit withdrawn (an update that no longer asks for it)', 'p.a', () => store.set(rec('p.a', g({}, false), '1.0.2')));
      await step('fit granted again', '', () => store.set(rec('p.a', g({}), '1.0.3')));
      await step('another plugin', '', () => store.set(rec('p.b', g({ characters: 'all' }))));
      // The ESI scope list: only the skills scope matters (a job carries skill-derived data); the revoke of the esi kind empties the list.
      const SK = 'esi-skills.read_skills.v1', WL = 'esi-wallet.read_character_wallet.v1';
      await step('esi gains the skills scope', '', () => store.set(rec('p.a', g({ esi: [WL, SK] }), '1.0.4')));
      await step('esi loses another scope', '', () => store.set(rec('p.a', g({ esi: [SK] }), '1.0.5')));
      await step('esi loses the skills scope (an update)', 'p.a', () => store.set(rec('p.a', g({ esi: [WL] }), '1.0.6')));
      await step('esi gains it back', '', () => store.set(rec('p.a', g({ esi: [WL, SK] }), '1.0.7')));
      await step('ESI revoked (R17)', 'p.a', () => store.setSaved({ ...rec('p.a', g({ esi: [] })), revoked: ['esi'] }));
      await step('fit granted again, no esi', '', () => store.set(rec('p.a', g({}), '1.0.8')));
      await step('uninstall (step 3: the record goes)', 'p.a', () => forgetGrant(store, 'p.a'));
      await step('a revoke of an id with no record', '', () => store.revoke('p.zz'));
      await step('a whole revoke of another plugin (fit granted)', 'p.b', () => store.revoke('p.b'));
      // The data reset (wipePlugin) takes the plugin's jobs too, whatever the new record says; a character removed takes the jobs of a plugin that saw it
      // through `all` (no grant change there) and of one that had it selected (its record narrows too: double purge is harmless).
      const wiped: string[] = [];
      const wipeDeps = (dropJobs: boolean) => ({
        storage: () => ({ snapshot: () => ({}), replaceAll: () => undefined }) as never, issued: () => new Set<string>(), clearPartition: async () => undefined,
        notice: () => undefined, ...(dropJobs ? { dropJobs: (id: string) => { wiped.push(id); } } : {}),
      });
      await wipePlugin(wipeDeps(true), 'p.w', true); if (wiped.join() !== 'p.w') bad.push(`A5 reset: dropJobs ${wiped.join() || 'not called'}`);
      // The reset's purge stays fire-and-forget, but a rejection is logged once (code only: no plugin id, no message).
      const logged: string[] = [];
      purgeFitJobsOnReset(async () => { throw new Error('secret detail'); }, 'p.w', c => logged.push(c)); await settle();
      purgeFitJobsOnReset(async () => undefined, 'p.w', c => logged.push(c)); await settle();
      if (logged.join() !== 'FIT_JOBS_PURGE_FAILED') bad.push(`A5 reset purge rejection logged ${logged.join() || 'nothing'}, want FIT_JOBS_PURGE_FAILED once`);
      const hold = (id: string, over: Partial<Granted>, fit = true): GrantRecord => rec(id, g(over, fit));
      const recs = [hold('p.all', { characters: 'all' }), hold('p.sel', { characters: 'selected', selected: [7] }), hold('p.other', { characters: 'selected', selected: [8] }),
        hold('p.nofit', { characters: 'all' }, false), hold('p.none', { characters: 'none' })];
      const gone: string[] = [];
      purgeFitJobsOnCharacterRemoved(recs, 7, async id => { gone.push(id); });
      if (gone.sort().join() !== 'p.all,p.sel') bad.push(`character 7 removed: purged ${gone.join() || 'nothing'}, want p.all,p.sel`);
      // The purge runs on the handle: the wiring calls FitHandle.purge, which drops the plugin's jobs in the engine.
      const r = rig();
      purgeFitJobsOnGrantChange(store, id => r.handle.purge(id));
      r.engine.replies.set('jobStart', () => ({ jobId: JOB_A, pairs: 1, estimateMs: 1, engine: META }));
      store.set(rec('p.c', g({ characters: 'all' })));
      const st = await r.invoke('fit.jobStart', { spec: okSpec() }, 'p.c').then(() => 'ok', (e: Error & { code?: string }) => String(e.code));
      store.set(rec('p.c', g({ characters: 'all' }, false))); await settle();
      const drops = r.engine.internals.filter(i => i.method === 'jobDrop').map(i => (i.params as { jobId: string }).jobId);
      if (st !== 'ok' || drops.join() !== JOB_A || r.handle.jobs.count('p.c') !== 0) bad.push(`through the handle: start ${st}, dropped ${drops.join() || 'nothing'}, ${r.handle.jobs.count('p.c')} records`);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    return lines(bad);
  });

  suite.end();
  process.exit();
}
void main();
