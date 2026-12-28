// The read tools of the evecyno.fit service: fit_list, fit_get, fit_evaluate, fit_evaluate_many, fit_explain, fit_slot_candidates, fit_compare, draft_create.
// Pure: every dependency comes in by `ReadToolsDeps`; nothing here reads the host, the DOM or the app. A tool never writes to the library, never saves, deletes or changes a saved fit.
// Privacy: ids cross the service only as session refs (refs.ts); a store id, owner key, character id, skill level or implant never appears in a result. Names, descriptions,
// tags, attribution and EFT text are written by users or third parties and carry `untrusted: true`. Every result carries its effective class. A result is at most 16,000 characters.
// A selection ref (`s_`) is a token too: it names fits of one ask, read 50 a call by fit_evaluate_many; its rows carry `f_` refs, never an id.
import type { EngineClient, EngineFit, Evaluation, ItemRow, SkillInput, SlotGroup, Violation } from '../engine/types.js';
import type { LibraryRow } from '../logic/model.js';
import type { LibraryStore } from '../store/types.js';
import { sourceBadge } from '../logic/badges.js';
import { buildCompare, changeOf, statsFromEvaluation, type StatKey } from '../logic/compare.js';
import { createDeltaTable, explainResource, sortDeltas } from '../logic/explain.js';
import { createIdleQueue } from '../logic/idle.js';
import { kindAt } from '../logic/subsystems.js';
import { cleanLine, cleanText } from '../pages/sanitize.js';
import { MANY_REFS, PACK, SELECTION_OFFSET_MAX } from './pack.js';
import type { Selection, SessionRefs } from './refs.js';
import type { Scratch, ScratchSeed } from './scratch.js';
import type { ShareGate } from './share.js';
import type { PrivacyClass, ToolResult, ToolStatus } from './types.js';
import { bad, capResult, charKey, createGates, cut, fail as failBase, failureOf, good, statusOf, notShared, num, ok, str, untrusted, type Args, type Gate, type Subject } from './gate.js';

const LIST_BUDGET = 12_000;
const LIST_ROWS = 40;                // the pack schema caps limit at 40 (pack.ts)
const LIST_DEFAULT = 40;
/** The note of a fit_evaluate_many answer cut at the budget (`left` holds the refs not evaluated): the model calls again with them. */
export const MANY_LEFT_NOTE = 'The answer was cut at its size limit: the refs in left were not evaluated. For the rest, call fit_evaluate_many again with the refs in left as fitRefs.';
/** The text of an `s_` ref that is unknown, evicted, or whose ask ended or belongs to another consumer: the same bytes for each, so the answer tells nothing apart. */
export const SELECTION_GONE = 'That selection is gone. Ask again from the Fit window.';
const SCAN_PAGE = 500;
const SCAN_PAGES = 20;
export { capResult, notShared, untrusted, MAX_RESULT, NOT_SHARED_NOTE, type Untrusted } from './gate.js';

export interface ReadToolsDeps {
  engine: EngineClient;
  /** Reads only: the tools call rows, rowsByIds, body, folders.get and collections.list/get, never a write. */
  store: Pick<LibraryStore, 'rows' | 'rowsByIds' | 'body'> & { folders: Pick<LibraryStore['folders'], 'get'>; collections: Pick<LibraryStore['collections'], 'get' | 'list'> };
  refs: SessionRefs;
  share: ShareGate;
  scratch: Scratch;
  /** The skills (and active implants) of a shared character as the engine takes them, or null when they are not available now. Called only for a shared character. */
  skillsFor(characterId: number): Promise<SkillInput | null>;
  /** A character the user typed by name, or null. A typed name and a ref are resolved by the same gate. */
  characterByName?(name: string): number | null;
  /** A real character was named but is not shared: the dock may ask the user to share it. Not called for an unknown name, so the answer gives nothing away. */
  requestShare?(characterId: number): void;
  /**
   * The selection an `s_` ref names for this consumer, or null when it is gone. The service (handlers.ts) answers only for a selection whose ask is open and
   * belongs to `consumer`; without it the table alone answers (the tool tests).
   */
  selectionOf?(ref: string, consumer: string): Selection | null;
}

export interface ReadTools {
  readonly names: readonly string[];
  has(name: string): boolean;
  /** `consumer`: the caller as the host named it; only a selection read uses it. */
  call(name: string, args: Record<string, unknown>, consumer?: string): Promise<ToolResult>;
}

// ---------------------------------------------------------------------------------------------------------------- results

const declared = (tool: string): PrivacyClass => PACK.tools.find((t) => t.name === tool)?.privacy ?? 'public';
/** The class argument stays for the call sites' reading; a result with no data is always public (gate.ts). */
const fail = (status: ToolStatus, _cls: PrivacyClass, notes?: string): ToolResult => failBase(status, notes);

// ---------------------------------------------------------------------------------------------------------------- small readers

const r2 = (n: number): number => Math.round(n * 100) / 100;
const r1 = (n: number): number => Math.round(n * 10) / 10;
const ALL_V = 'All skills V';
const GROUPS: readonly SlotGroup[] = ['high', 'mid', 'low', 'rig', 'subsystem', 'service'];
const SLOT = /^(high|mid|low|rig|subsystem|service)(?:\s*(\d{1,3}))?$/i;
/** "high 2" is group high, index 1 (the model counts from 1); "high" alone has no index. */
function parseSlot(s: string): { group: SlotGroup; index: number | null } | null {
  const m = SLOT.exec(s.trim());
  if (!m) return null;
  const n = m[2] === undefined ? null : Number(m[2]);
  if (n !== null && n < 1) return null;
  return { group: m[1]!.toLowerCase() as SlotGroup, index: n === null ? null : n - 1 };
}
const useOf = (u: { used: number; capacity: number }): { used: number; capacity: number } => ({ used: r2(u.used), capacity: r2(u.capacity) });

interface Pilot { skills: SkillInput; label: string; character: boolean }

export function createReadTools(deps: ReadToolsDeps): ReadTools {
  const { engine, store, refs, share, scratch } = deps;
  const queue = createIdleQueue();

  // ------------------------------------------------------------------------------------------------------------ gates

  const sharedIds = (): number[] => share.list().map((c) => refs.charId(c.ref)).filter((id): id is number => id !== null);

  const gates = createGates({ store, refs, share, scratch, ...(deps.characterByName ? { characterByName: deps.characterByName } : {}), ...(deps.requestShare ? { requestShare: deps.requestShare } : {}) });
  const { resolveCharacter, labelOfChar } = gates;
  const loadRef = (ref: string, _tool: string): Promise<Gate<Subject>> => gates.loadRef(ref);

  /** The pilot of a calculation: All skills V, or a shared character's skills. */
  async function pilotOf(a: Args, tool: string): Promise<Gate<Pilot>> {
    const ref = str(a, 'characterRef');
    if (ref === undefined) return good({ skills: { kind: 'allV' }, label: ALL_V, character: false });
    const id = resolveCharacter(ref);
    if (id === null) return bad(notShared());
    const skills = await deps.skillsFor(id);
    if (skills === null) return bad(fail('not_found', declared(tool), 'Skills of this character are not available now.'));
    return good({ skills, label: labelOfChar(id), character: true });
  }

  /** `fitRef` or `eft`, one of them. */
  async function subjectOf(a: Args, tool: string): Promise<Gate<Subject>> {
    const ref = str(a, 'fitRef'); const eft = str(a, 'eft');
    if ((ref === undefined) === (eft === undefined)) return bad(fail('invalid_args', declared(tool), 'Give either fitRef or eft.'));
    if (ref !== undefined) return loadRef(ref, tool);
    const parsed = (await engine.parse(eft!)).fits[0];
    if (!parsed || parsed.fit.hullTypeId === 0) return bad(fail('invalid_args', declared(tool), 'The EFT text has no fit the engine knows.'));
    return good({ name: parsed.name, description: '', fit: parsed.fit, base: null, row: null, draftId: null, viaEft: true, held: false, heldBy: [] });
  }

  /** What the answer is, given the pilot and where the fit came from. */
  const classFor = (pilot: Pilot, s: { viaEft: boolean; held: boolean }): PrivacyClass => (pilot.character || s.held ? 'character' : s.viaEft ? 'public' : 'library');

  // ------------------------------------------------------------------------------------------------------------ result pieces

  const names = async (ids: number[]): Promise<Map<number, string>> => {
    const info = await engine.itemInfo([...new Set(ids)]);
    return new Map([...info].map(([k, v]) => [k, v.name]));
  };

  async function violationsOf(violations: Violation[]): Promise<unknown[]> {
    const nm = await names(violations.flatMap((v) => [v.subject?.typeId, v.skill?.typeId].filter((x): x is number => x !== undefined)));
    return violations.map((v) => ({
      code: v.code, severity: v.severity,
      ...(v.subject ? { item: nm.get(v.subject.typeId) ?? 'unknown item' } : {}),
      ...(v.use ? { use: useOf(v.use) } : {}),
      ...(v.skill ? { skill: { name: nm.get(v.skill.typeId) ?? 'unknown skill', needs: v.skill.needs, has: v.skill.has } } : {}),
    }));
  }

  function numbersOf(ev: Evaluation): Record<string, unknown> {
    const s = statsFromEvaluation(ev); const cap = ev.stats.capacitor;
    return {
      dps: { total: r2(ev.stats.dps.total), applied: r2(ev.stats.dps.applied) }, volley: r2(ev.stats.volley), ehp: r2(ev.stats.tank.ehp),
      cpu: useOf(ev.resources.cpu), pg: useOf(ev.resources.pg), calibration: useOf(ev.resources.calibration),
      capacitor: { capacity: r2(cap.capacity), stable: cap.stable, stablePct: r2(cap.stablePct), secondsToEmpty: cap.secondsToEmpty === null ? null : r2(cap.secondsToEmpty) },
      speed: s.speed === undefined ? null : r2(s.speed), alignTime: s.alignTime === undefined ? null : r2(s.alignTime), signatureRadius: s.signatureRadius === undefined ? null : r2(s.signatureRadius),
      lockRange: s.lockRange === undefined ? null : r2(s.lockRange),
    };
  }
  const valid = (ev: Evaluation): boolean => !ev.violations.some((v) => v.severity === 'hard');

  // ------------------------------------------------------------------------------------------------------------ fit_list / fit_get

  async function collectionLabels(): Promise<Map<string, string>> {
    return new Map((await store.collections.list()).map((c) => [c.id, c.label]));
  }
  const sourceOf = (row: LibraryRow, labels: Map<string, string>): string => {
    const ref = row.provenance.ref;
    return sourceBadge(row, ref.kind === 'file' && labels.has(ref.collectionId) ? { collectionLabel: labels.get(ref.collectionId)! } : {}).text;
  };

  async function fitList(a: Args): Promise<ToolResult> {
    const shipName = str(a, 'shipName')?.toLowerCase(); const tag = str(a, 'tag')?.toLowerCase(); const source = str(a, 'source');
    const limit = Math.min(LIST_ROWS, Math.max(1, num(a, 'limit') ?? LIST_DEFAULT)); const offset = Math.max(0, num(a, 'offset') ?? 0);
    type Query = Parameters<LibraryStore['rows']>[0];
    const queries: Query[] = [];
    const folderRef = str(a, 'folderRef'); const charRef = str(a, 'characterRef');
    if (charRef !== undefined) {
      const id = resolveCharacter(charRef);
      if (id === null) return notShared();
      queries.push({ root: 'characters', ownerKey: `char:${id}`, limit: SCAN_PAGE });
    } else if (folderRef !== undefined) {
      const gid = refs.groupId(folderRef);
      const folder = gid !== null ? await store.folders.get(gid) : null;
      const col = gid !== null && folder === null ? await store.collections.get(gid) : null;
      if (folder !== null) queries.push({ folderId: folder.id, limit: SCAN_PAGE });
      // a Local collection lists what the tree shows under it; a fit the player moved into a folder is listed in that folder
      else if (col !== null) queries.push({ collectionId: col.id, ...(col.root === 'local' ? { folderId: null } : {}), limit: SCAN_PAGE });
      else return fail('not_found', 'library', 'No such folder.');
    } else {
      for (const root of ['corporation', 'alliance', 'community', 'local'] as const) queries.push({ root, limit: SCAN_PAGE });
      for (const id of sharedIds()) queries.push({ root: 'characters', ownerKey: `char:${id}`, limit: SCAN_PAGE });
    }
    const matches: LibraryRow[] = [];
    const seen = new Set<string>();
    let scanCut = false;
    for (const q of queries) {
      let cursor: string | undefined;
      for (let page = 0; page < SCAN_PAGES; page++) {
        const got = await store.rows({ ...q, ...(cursor === undefined ? {} : { cursor }) });
        for (const row of got.rows) {
          if (seen.has(row.id)) continue;
          const owner = charKey.exec(row.ownerKey);
          if (owner && !share.isShared(Number(owner[1]))) continue;
          if (shipName !== undefined && !row.hullName.toLowerCase().includes(shipName)) continue;
          if (tag !== undefined && !row.tags.some((t) => t.toLowerCase().includes(tag))) continue;
          if (source !== undefined && row.provenance.source !== source) continue;
          seen.add(row.id); matches.push(row);
        }
        cursor = got.cursor;
        if (cursor === undefined) break;
        if (page === SCAN_PAGES - 1) scanCut = true;
      }
    }
    matches.sort((x, y) => (x.updatedAt === y.updatedAt ? (x.id < y.id ? -1 : 1) : x.updatedAt < y.updatedAt ? 1 : -1));
    const labels = await collectionLabels();
    const rows: unknown[] = []; let size = 40; let cutOff = false;
    for (const row of matches.slice(offset, offset + limit)) {
      const owner = charKey.exec(row.ownerKey);
      const out = {
        ref: refs.fitRef(row.id), name: untrusted(cut(cleanLine(row.name), 120)), hull: row.hullName, shipClass: row.hullClass, root: row.root,
        ...(row.tags.length > 0 ? { tags: untrusted(row.tags.map((t) => cut(cleanLine(t), 40))) } : {}),
        source: untrusted(cut(cleanLine(sourceOf(row, labels)), 60)),
        ...(owner && labelOfChar(Number(owner[1])) !== '' ? { owner: untrusted(labelOfChar(Number(owner[1]))) } : {}),
        ...(row.kind === 'draft' ? { kind: 'draft' } : {}),
      };
      const n = JSON.stringify(out).length + 1;
      if (rows.length >= LIST_ROWS || size + n > LIST_BUDGET) { cutOff = true; break; }
      rows.push(out); size += n;
    }
    const held = matches.some((r) => charKey.test(r.ownerKey) || r.root === 'characters');
    return ok(held ? 'character' : 'library', { rows, total: matches.length, offset }, cutOff || scanCut ? { truncated: true } : {});
  }

  async function fitGet(a: Args): Promise<ToolResult> {
    const ref = str(a, 'fitRef');
    if (ref === undefined) return fail('invalid_args', 'library', 'fitRef is needed.');
    const g = await loadRef(ref, 'fit_get');
    if (!g.ok) return g.result;
    const s = g.v; const row = s.row;
    const eft = await engine.render(s.fit, s.name);
    const p = row?.provenance;
    const attribution = p && (p.author !== undefined || p.license !== undefined || p.sourceName !== undefined || p.sourceUrl !== undefined || (p.attribution?.length ?? 0) > 0)
      ? untrusted({
        ...(p.author !== undefined ? { author: cleanLine(p.author) } : {}), ...(p.sourceName !== undefined ? { sourceName: cleanLine(p.sourceName) } : {}),
        ...(p.sourceUrl !== undefined ? { sourceUrl: cleanLine(p.sourceUrl) } : {}), ...(p.license !== undefined ? { license: cleanLine(p.license) } : {}),
        ...((p.attribution?.length ?? 0) > 0 ? { credits: p.attribution!.map((x) => ({ name: cleanLine(x.name), url: cleanLine(x.url), license: cleanLine(x.license) })) } : {}),
      }) : undefined;
    const labels = await collectionLabels();
    const owner = row ? charKey.exec(row.ownerKey) : null;
    return ok(s.held ? 'character' : 'library', {
      ref, name: untrusted(cut(cleanLine(s.name), 120)), hull: row?.hullName ?? null, ...(row ? { shipClass: row.hullClass, root: row.root, source: untrusted(cut(cleanLine(sourceOf(row, labels)), 60)) } : {}),
      ...(row && row.tags.length > 0 ? { tags: untrusted(row.tags.map((t) => cut(cleanLine(t), 40))) } : {}),
      ...(owner && labelOfChar(Number(owner[1])) !== '' ? { owner: untrusted(labelOfChar(Number(owner[1]))) } : {}),
      description: untrusted(cut(cleanText(s.description), 2000)), eft: untrusted(cleanText(eft)),
      ...(attribution ? { attribution } : {}),
      ...(p?.doctrine !== undefined ? { doctrine: untrusted(cleanLine(p.doctrine)) } : {}), ...(p?.role !== undefined ? { role: untrusted(cleanLine(p.role)) } : {}),
    });
  }

  // ------------------------------------------------------------------------------------------------------------ fit_evaluate / fit_explain

  async function fitEvaluate(a: Args): Promise<ToolResult> {
    const pg = await pilotOf(a, 'fit_evaluate'); if (!pg.ok) return pg.result;      // the character first: `share.needed` is set even when the fit is wrong
    const sg = await subjectOf(a, 'fit_evaluate'); if (!sg.ok) return sg.result;
    const { v: s } = sg; const { v: pilot } = pg;
    const ev = await engine.evaluate(s.fit, pilot.skills);
    return ok(classFor(pilot, s), {
      pilot: untrusted(pilot.label), name: untrusted(cut(cleanLine(s.name), 120)), ...numbersOf(ev),
      fits: valid(ev), violations: await violationsOf(ev.violations),
      flags: { estimated: ev.flags.estimated.map((f) => ({ block: f.block, reason: f.reason })), notModelled: ev.flags.unmodelled.map((f) => ({ what: f.what, affects: f.affects })) },
    });
  }

  /** What the rows of one fit_evaluate_many call share. `down`: a stalled or absent engine; the rest of the rows get its code, with no further engine call (the broker's deadline is 30 s). `held`: a held fit was loaded. */
  interface ManyRun { pilot: Pilot; down: string | null; held: boolean }

  /** One compact row: the numbers of the fit behind `fitRef`, or an error code (a ref that does not load, one engine failure). An unknown engine failure throws. */
  async function manyRow(fitRef: string, run: ManyRun): Promise<Record<string, unknown>> {
    const g = await loadRef(fitRef, 'fit_evaluate_many');
    const out: Record<string, unknown> = { ref: fitRef };
    if (!g.ok) { out.error = g.result.status === 'not_shared' ? 'not_shared' : 'not_found'; return out; }
    const s = g.v;
    if (s.held) run.held = true;
    if (run.down !== null) { out.error = run.down; return out; }
    let ev: Evaluation;
    try { ev = await engine.evaluate(s.fit, run.pilot.skills); } catch (err) {
      const code = statusOf(err);
      if (code === null) throw err;                       // unknown failure: the host's fixed text, as for any tool
      out.error = code;                                    // one engine failure is one row; the others still answer
      if (code === 'timeout' || code === 'no_engine') run.down = code;
      return out;
    }
    const hull = s.row?.hullName ?? (await names([s.fit.hullTypeId])).get(s.fit.hullTypeId);
    const cap = ev.stats.capacitor; const st = statsFromEvaluation(ev);
    const hard = [...new Set(ev.violations.filter((v) => v.severity === 'hard').map((v) => v.code))];
    return Object.assign(out, {
      name: untrusted(cut(cleanLine(s.name), 60)), ...(hull === undefined ? {} : { hull }), ...(s.row ? { shipClass: s.row.hullClass } : {}),
      fits: valid(ev), dps: { applied: r1(ev.stats.dps.applied), total: r1(ev.stats.dps.total) }, ehp: Math.round(ev.stats.tank.ehp),
      ...(st.speed === undefined ? {} : { speed: Math.round(st.speed) }), ...(st.signatureRadius === undefined ? {} : { sig: Math.round(st.signatureRadius) }), ...(st.lockRange === undefined ? {} : { lockRange: Math.round(st.lockRange) }),
      capStable: cap.stable, ...(cap.secondsToEmpty === null ? {} : { capSeconds: Math.round(cap.secondsToEmpty) }),
      ...(hard.length > 0 ? { hard } : {}), warnings: ev.violations.length - ev.violations.filter((v) => v.severity === 'hard').length,
    });
  }
  /** Over all rows: a character pilot or any held fit loaded (also one cut by the budget) makes the call character. */
  const manyClass = (run: ManyRun): PrivacyClass => (run.pilot.character || run.held ? 'character' : 'library');

  /**
   * Many fits, one call: compact rows, library or character class by the same class rule as fit_evaluate, over all rows. Errors are rows (a ref that does not load, one engine
   * failure); a bad characterRef, bad arguments or an unknown engine failure fail the whole call. Exactly one of `fitRefs` (up to 50 refs) and `selectionRef` (one page of a
   * selection from `offset`).
   */
  async function fitEvaluateMany(a: Args, consumer: string): Promise<ToolResult> {
    const pg = await pilotOf(a, 'fit_evaluate_many'); if (!pg.ok) return pg.result;      // the character first: `share.needed` is set even when the refs are wrong
    if ((a.fitRefs === undefined) === (a.selectionRef === undefined)) return fail('invalid_args', declared('fit_evaluate_many'), 'Give either fitRefs or selectionRef.');
    const run: ManyRun = { pilot: pg.v, down: null, held: false };
    return a.selectionRef === undefined ? manyByRefs(a, run) : manyBySelection(a, run, consumer);
  }

  async function manyByRefs(a: Args, run: ManyRun): Promise<ToolResult> {
    const list = a.fitRefs;
    if (!Array.isArray(list) || list.length === 0 || list.some((x) => typeof x !== 'string' || x.trim() === '')) return fail('invalid_args', declared('fit_evaluate_many'), 'fitRefs is a list of fit refs.');
    if (list.length > MANY_REFS) return fail('invalid_args', declared('fit_evaluate_many'), `fitRefs holds ${MANY_REFS} refs at most; call again for more.`);
    if (a.offset !== undefined) return fail('invalid_args', declared('fit_evaluate_many'), 'offset goes with selectionRef only.');
    const rows: unknown[] = []; const left: string[] = []; let size = 40;
    for (const fitRef of list as string[]) {
      if (left.length > 0) { left.push(fitRef); continue; }
      const out = await manyRow(fitRef, run);
      const n = JSON.stringify(out).length + 1;
      if (size + n > LIST_BUDGET && rows.length > 0) { left.push(fitRef); continue; }
      rows.push(out); size += n;
    }
    return ok(manyClass(run), { pilot: untrusted(run.pilot.label), rows, total: list.length, ...(left.length > 0 ? { left } : {}) }, left.length > 0 ? { truncated: true, notes: MANY_LEFT_NOTE } : {});
  }

  /**
   * One page of a selection: at most 50 rows from `offset`, cut earlier by the same 12,000-character budget. Rows come only from the selection's own ids, each under an `f_`
   * ref; `nextOffset` is the first row not in this page, absent on the last page. A gone selection is `not_found` with SELECTION_GONE; the share gate is the row's, as for refs.
   */
  async function manyBySelection(a: Args, run: ManyRun, consumer: string): Promise<ToolResult> {
    const cls = declared('fit_evaluate_many');
    const ref = a.selectionRef;
    if (typeof ref !== 'string' || ref.trim() === '') return fail('invalid_args', cls, 'selectionRef is the selection ref of the request.');
    const offset = a.offset === undefined ? 0 : a.offset;
    if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0 || offset > SELECTION_OFFSET_MAX) return fail('invalid_args', cls, `offset is a whole number from 0 to ${SELECTION_OFFSET_MAX}.`);
    const sel = deps.selectionOf ? deps.selectionOf(ref, consumer) : refs.selection(ref);
    if (sel === null) return fail('not_found', cls, SELECTION_GONE);
    const page = sel.ids.slice(offset, offset + MANY_REFS);
    const rows: unknown[] = []; let size = 40; let next: number | null = null; let cutOff = false;
    for (let i = 0; i < page.length; i++) {
      const out = await manyRow(refs.fitRef(page[i]!), run);
      const n = JSON.stringify(out).length + 1;
      if (size + n > LIST_BUDGET && rows.length > 0) { next = offset + i; cutOff = true; break; }
      rows.push(out); size += n;
    }
    if (next === null && offset + page.length < sel.ids.length) next = offset + page.length;
    return ok(manyClass(run), { pilot: untrusted(run.pilot.label), rows, total: sel.ids.length, ...(next === null ? {} : { nextOffset: next }) }, cutOff ? { truncated: true } : {});
  }

  async function fitExplain(a: Args): Promise<ToolResult> {
    const pg = await pilotOf(a, 'fit_explain'); if (!pg.ok) return pg.result;      // the character first: `share.needed` is set even when the fit is wrong
    const sg = await subjectOf(a, 'fit_explain'); if (!sg.ok) return sg.result;
    const { v: s } = sg; const { v: pilot } = pg;
    const whatIfs = a.whatIfs === true;
    const ev = await engine.evaluate(s.fit, pilot.skills);
    const deficits: unknown[] = [];
    for (const v of ev.violations) {
      if (v.severity !== 'hard' || !v.use || (v.code !== 'cpu' && v.code !== 'pg' && v.code !== 'calibration')) continue;
      const stop = new AbortController();
      if (!whatIfs) stop.abort();                                   // the what-if search starts at once; with no what-ifs asked it is stopped before it calls the engine
      const { initial, done } = await explainResource({ engine, queue, skills: pilot.skills, signal: stop.signal }, s.fit, v, ev.perModule);
      let model = initial;
      if (whatIfs) model = await done; else done.catch(() => undefined);
      deficits.push({
        resource: model.resource, over: model.over, unit: model.unit,
        consumers: model.consumers.slice(0, 5).map((c) => ({ name: c.name, amount: r2(c.amount), sharePct: Math.round(c.share * 100) })),
        ...(whatIfs ? { changes: model.changes.slice(0, 5).map((c) => ({ from: c.from, to: c.to, saved: c.saved, dpsPct: c.dps === null ? null : r1(c.dps), ehpPct: c.ehp === null ? null : r1(c.ehp) })), train: model.train.map((t) => ({ skill: t.skill, level: t.level, gain: r2(t.gain) })) } : {}),
      });
    }
    const missing = await violationsOf(ev.violations.filter((v) => v.code === 'skill'));
    return ok(classFor(pilot, s), {
      pilot: untrusted(pilot.label), name: untrusted(cut(cleanLine(s.name), 120)), resources: { cpu: useOf(ev.resources.cpu), pg: useOf(ev.resources.pg), calibration: useOf(ev.resources.calibration) },
      deficits, missingSkills: missing.map((m) => (m as { skill?: unknown }).skill).filter((x) => x !== undefined), whatIfs,
    });
  }

  // ------------------------------------------------------------------------------------------------------------ fit_slot_candidates

  async function fitSlotCandidates(a: Args): Promise<ToolResult> {
    const pg = await pilotOf(a, 'fit_slot_candidates'); if (!pg.ok) return pg.result;      // the character first: `share.needed` is set even when the fit is wrong
    const sg = await subjectOf({ fitRef: a.fitRef }, 'fit_slot_candidates'); if (!sg.ok) return sg.result;
    const { v: s } = sg; const { v: pilot } = pg;
    const slot = parseSlot(str(a, 'slot') ?? '');
    if (slot === null || slot.index === null) return fail('invalid_args', declared('fit_slot_candidates'), 'slot is a slot name and a number, for example "high 2".');
    const limit = Math.min(40, Math.max(1, num(a, 'limit') ?? 10));
    const base = await engine.evaluate(s.fit, pilot.skills);
    if (slot.index >= (base.resources.slots[slot.group]?.capacity ?? 0)) return fail('invalid_args', declared('fit_slot_candidates'), 'The hull has no such slot.');
    const sub = slot.group === 'subsystem' ? kindAt(slot.index) ?? undefined : undefined;
    let items: ItemRow[] = (await engine.searchItems({ slot: slot.group, ...(sub === undefined ? {} : { subsystemSlot: sub }), fitsHull: s.fit.hullTypeId, limit: 60 })).items.filter((i) => i.slot !== null);
    if (pilot.character) {
      const can = await engine.canUse(pilot.skills, items.map((i) => i.typeId));
      const okIds = new Set(can.items.filter((c) => c.ok).map((c) => c.typeId));
      items = items.filter((i) => okIds.has(i.typeId));
    }
    const table = createDeltaTable({ engine, queue, skills: pilot.skills, skillSource: pilot.label });
    const rows = sortDeltas(await table.request(s.fit, { group: slot.group, index: slot.index }, items).done, slot.group === 'high' ? 'dps' : 'ehp');
    const here = s.fit.modules.find((m) => m.group === slot.group && m.index === slot.index);
    const current = here ? (await names([here.typeId])).get(here.typeId) : undefined;
    return ok(classFor(pilot, { viaEft: false, held: s.held }), {
      pilot: untrusted(pilot.label), slot: { group: slot.group, index: slot.index + 1, ...(current === undefined ? {} : { current }) },
      rows: rows.slice(0, limit).map((r) => ({
        module: r.name, cpu: r.cpu, pg: r.pg, dpsPct: r.dDps === null ? null : r1(r.dDps), ehpPct: r.dEhp === null ? null : r1(r.dEhp), ...(r.state === 'ready' ? {} : { state: r.state }),
      })),
    });
  }

  // ------------------------------------------------------------------------------------------------------------ fit_compare

  async function fitCompare(a: Args): Promise<ToolResult> {
    const left = str(a, 'leftRef'); const right = str(a, 'rightRef');
    if (left === undefined || right === undefined) return fail('invalid_args', declared('fit_compare'), 'leftRef and rightRef are needed.');
    const pg = await pilotOf(a, 'fit_compare'); if (!pg.ok) return pg.result;
    const lg = await loadRef(left, 'fit_compare'); if (!lg.ok) return lg.result;
    const rg = await loadRef(right, 'fit_compare'); if (!rg.ok) return rg.result;
    const { v: pilot } = pg;
    const [le, re] = await Promise.all([engine.evaluate(lg.v.fit, pilot.skills), engine.evaluate(rg.v.fit, pilot.skills)]);
    const table = buildCompare([
      { id: 'left', name: lg.v.name, valid: valid(le), stats: statsFromEvaluation(le) },
      { id: 'right', name: rg.v.name, valid: valid(re), stats: statsFromEvaluation(re) },
    ]);
    const side = (s: Subject, ev: Evaluation): unknown => ({ name: untrusted(cut(cleanLine(s.name), 120)), fits: valid(ev) });
    return ok(classFor(pilot, { viaEft: false, held: lg.v.held || rg.v.held }), {
      pilot: untrusted(pilot.label), left: side(lg.v, le), right: side(rg.v, re),
      rows: table.rows.map((r) => ({
        stat: r.key, left: r.cells[0]?.value ?? null, right: r.cells[1]?.value ?? null, delta: r.delta === null ? null : r.delta.abs, pct: r.delta?.pct ?? null, verdict: r.delta === null ? 'none' : r.delta.verdict,
      })),
    });
  }

  // ------------------------------------------------------------------------------------------------------------ draft_create

  /** Modules of a parsed fit may have no index (compacted): give each its own slot position per group so edits can name a slot. */
  function positioned(fit: EngineFit): EngineFit {
    const out: EngineFit = JSON.parse(JSON.stringify(fit)) as EngineFit;
    for (const g of GROUPS) {
      const taken = new Set(out.modules.filter((m) => m.group === g && m.index !== null).map((m) => m.index));
      let next = 0;
      for (const m of out.modules) if (m.group === g && m.index === null) { while (taken.has(next)) next++; m.index = next; taken.add(next); }
    }
    return out;
  }

  async function typeOf(text: string): Promise<number | null> {
    const t = text.trim();
    if (/^\d{1,9}$/.test(t)) return (await engine.itemInfo([Number(t)])).has(Number(t)) ? Number(t) : null;
    const hit = (await engine.searchItems({ query: t, limit: 50 })).items.find((i) => i.name.toLowerCase() === t.toLowerCase());
    return hit?.typeId ?? null;
  }

  async function draftCreate(a: Args): Promise<ToolResult> {
    const cls = declared('draft_create');
    const ref = str(a, 'fitRef');
    if (ref === undefined) return fail('invalid_args', cls, 'fitRef is needed.');
    const g = await loadRef(ref, 'draft_create'); if (!g.ok) return g.result;
    const subject = g.v;
    const seed: ScratchSeed | null = subject.draftId !== null
      ? { name: subject.name, description: subject.description, fit: subject.fit, comments: [], base: subject.base, ...(subject.held ? { characterHeld: true } : {}), ...(subject.heldBy.length > 0 ? { heldBy: subject.heldBy } : {}) }
      : await scratch.fromLibrary(subject.base!.libraryId!);
    if (seed === null) return fail('not_found', cls, 'No such fit.');
    const fit = positioned(seed.fit);
    const before = await engine.evaluate(fit, { kind: 'allV' });
    const edits = Array.isArray(a.edits) ? (a.edits as Args[]) : [];
    const refuse = (i: number, why: string): ToolResult => fail('invalid_args', cls, `edits[${i}]: ${why}`);
    for (let i = 0; i < edits.length; i++) {
      const e = edits[i]!;
      const slot = parseSlot(str(e, 'slot') ?? '');
      const op = str(e, 'op');
      if (slot === null) return refuse(i, 'slot is a slot name and a number, for example "high 2".');
      const at = slot.index === null ? -1 : fit.modules.findIndex((m) => m.group === slot.group && m.index === slot.index);
      const capacity = before.resources.slots[slot.group]?.capacity ?? 0;
      if (op === 'remove') {
        if (at < 0) return refuse(i, 'that slot is empty.');
        fit.modules.splice(at, 1);
        continue;
      }
      if (op !== 'add' && op !== 'replace') return refuse(i, 'op is add, remove or replace.');
      const moduleText = str(e, 'module');
      if (moduleText === undefined) return refuse(i, 'module is needed.');
      const typeId = await typeOf(moduleText);
      const info = typeId === null ? undefined : (await engine.itemInfo([typeId])).get(typeId);
      if (typeId === null || info === undefined) return refuse(i, 'no such module or charge.');
      if (info.category === 'Charge') {
        const m = at < 0 ? undefined : fit.modules[at];
        if (!m) return refuse(i, 'a charge goes into a slot that holds a module.');
        m.chargeTypeId = typeId;
        continue;
      }
      if (info.slot !== slot.group) return refuse(i, `that module does not go in a ${slot.group} slot.`);
      if (op === 'replace') {
        if (slot.index === null) return refuse(i, 'replace needs a slot number.');
        const m = at < 0 ? undefined : fit.modules[at];
        if (!m) return refuse(i, 'that slot is empty.');
        m.typeId = typeId; delete m.chargeTypeId; delete m.mutated;
        continue;
      }
      let index = slot.index;
      if (index === null) {
        const taken = new Set(fit.modules.filter((m) => m.group === slot.group).map((m) => m.index));
        index = 0;
        while (taken.has(index)) index++;
      } else if (at >= 0) return refuse(i, 'that slot is taken.');
      if (index >= capacity) return refuse(i, slot.index === null ? 'no free slot of that kind.' : 'the hull has no such slot.');
      fit.modules.push({ group: slot.group, index, typeId, state: 'online' });
    }
    const after = await engine.evaluate(fit, { kind: 'allV' });
    const keys: StatKey[] = ['dps', 'ehp', 'speed', 'cpuUsed', 'pgUsed'];
    const was = statsFromEvaluation(before); const now = statsFromEvaluation(after);
    const deltas: Record<string, unknown> = {};
    for (const k of keys) {
      const from = was[k]; const to = now[k];
      if (from === undefined || to === undefined) continue;
      const c = changeOf(k, from, to);
      deltas[k] = { from: r2(from), to: r2(to), abs: c.abs, pct: c.pct, verdict: c.verdict };
    }
    const name = cut(cleanLine(str(a, 'name') ?? `${seed.name} (draft)`), 120);
    const draft = scratch.add({ name, description: seed.description, fit, comments: seed.comments, base: seed.base, ...(seed.characterHeld ? { characterHeld: true } : {}), ...(seed.heldBy ? { heldBy: seed.heldBy } : {}) });
    return ok(seed.characterHeld ? 'character' : 'library', {
      draftId: draft.id, name: untrusted(name), applied: edits.length, fits: valid(after), violations: await violationsOf(after.violations), deltas,
    });
  }

  // ------------------------------------------------------------------------------------------------------------ table

  const handlers: Record<string, (a: Args, consumer: string) => Promise<ToolResult>> = {
    fit_list: fitList, fit_get: fitGet, fit_evaluate: fitEvaluate, fit_evaluate_many: fitEvaluateMany, fit_explain: fitExplain,
    fit_slot_candidates: fitSlotCandidates, fit_compare: fitCompare, draft_create: draftCreate,
  };
  return {
    names: Object.keys(handlers),
    has: (name) => Object.prototype.hasOwnProperty.call(handlers, name),
    async call(name, args, consumer = '') {
      const h = Object.prototype.hasOwnProperty.call(handlers, name) ? handlers[name] : undefined;
      if (!h) return fail('not_found', 'public', 'Unknown tool.');
      try {
        return capResult(await h(args, consumer));
      } catch (e) {
        return failureOf(e);
      }
    },
  };
}
