// Import pipeline: text -> engine.parse -> plan -> chunked put with progress and cancel -> re-import diff and apply.
import type { EngineClient, EngineFit, ItemInfo } from '../engine/types.js';
import type { LibraryStore } from '../store/types.js';
import { movedOutOfCollection, type Collection, type Draft, type FitBody, type LibraryRow, type Provenance, type SourceRef } from './model.js';
import { classifyEftLine } from './eftlines.js';
import { parseAttribution, parseSource, scanDoctrine } from './doctrine.js';
import { t } from './strings.js';
import { plural } from './format.js';

export const IMPORT_CHUNK = 100;
const MAX_BYTES = 1048576;
const MAX_LABEL = 60;
const PAGE = 500;
const ITEM_INFO_MAX = 512;                           // ids per itemInfo call (the engine's cap)

export interface Target { kind: 'corporation' | 'alliance' | 'local'; label?: string }
export type TargetCheck = { ok: true; label: string | null } | { ok: false; reason: 'required' | 'too_long' };

export function validateTarget(target: Target): TargetCheck {
  const label = (target.label ?? '').trim();
  if (label.length > MAX_LABEL) return { ok: false, reason: 'too_long' };
  if (label === '') return target.kind === 'local' ? { ok: true, label: null } : { ok: false, reason: 'required' };
  return { ok: true, label };
}

export interface PlannedFit {
  block: number; name: string; fit: EngineFit; hullName: string; hullClass: string; hash: string; hashVersion: number; designKey: string;
  doctrine: string | null; role?: string; source?: string; author?: string; license?: string; attribution?: string[]; comments: string[]; unresolved: Array<{ line: string }>;
  /** The engine's parse warnings for this fit (untrusted sentences); not persisted. */
  warnings: string[];
}
export interface ImportPlan {
  fits: PlannedFit[];
  /** Fits the engine could not resolve a hull for (no hash): not importable, so not in `fits`; their unread lines are counted in `unresolvedLines`. */
  skipped: Array<{ name: string; line: number; unresolved: string[] }>;
  doctrines: string[]; byDoctrine: Record<string, number>; unresolvedLines: number; alreadyInLibrary: number;
  summary: string; linkedNote: string | null;
  /** The targets whose import links (changes nothing for) the fits counted in alreadyInLibrary: the file is already in such a collection, or its fits were pasted into Local before. */
  linkedRoots: Array<Target['kind']>;
  /** How many fits a paste into Local without a label links (pasted there before), and the roots that already hold the whole file as one collection (an import into such a root links every fit). Use linkedFor. */
  linkedPaste: number; linkedWhole: Array<Target['kind']>;
}

/** The preview for one target: how many fits the run into it links and the note to show, so the preview equals the run's `linked`. Local without a label is a paste, anything else a file import. */
export function linkedFor(plan: ImportPlan, target: Target): { linked: number; note: string | null } {
  const paste = target.kind === 'local' && (target.label ?? '').trim() === '';
  const linked = paste ? plan.linkedPaste : plan.linkedWhole.includes(target.kind) ? plan.fits.length : 0;
  return { linked, note: linked > 0 ? t('fm.im.8.linked', { k: linked }) : null };
}
/** Import summary: plural forms; a part with a count of 0 (no doctrine, no unreadable line) is left out. */
export function importSummary(n: number, d: number, u: number): string {
  const fits = t(plural(n, { one: 'fm.im.8.fit.one', other: 'fm.im.8.fit.other' }) as 'fm.im.8.fit.one', { n });
  const docs = d > 0 ? ` ${t(plural(d, { one: 'fm.im.8.doc.one', other: 'fm.im.8.doc.other' }) as 'fm.im.8.doc.one', { d })}` : '';
  const lines = u > 0 ? ` ${t(plural(u, { one: 'fm.im.8.lines.one', other: 'fm.im.8.lines.other' }) as 'fm.im.8.lines.one', { u })}` : '';
  return `${fits}${docs}.${lines}`;
}

export type ReadResult = { ok: false; id: 'fm.im.4' | 'fm.im.7'; message: string } | { ok: true; plan: ImportPlan };
export interface Progress { done: number; total: number; text: string }
export type RunResult =
  | { status: 'done'; added: number; linked: number; total: number; place: string; collectionId: string | null; /** the fit rows this run shows: the ones it wrote, and the existing row of a linked entry */ ids: string[]; message: string; action: 'fm.im.12.act.open' }
  | { status: 'cancelled'; message: string }
  | { status: 'invalid'; reason: 'required' | 'too_long' }
  | { status: 'failed'; error: { code: string } };
export interface DiffCounts { added: number; removed: number; changed: number; unchanged: number }
export interface Importer {
  /** Rejects with `{ code: 'cancelled' }` when `signal` aborts: checked before parse, after it and between itemInfo chunks, with no engine call after the abort. */
  read(text: string, opts?: { signal?: AbortSignal }): Promise<ReadResult>;
  run(plan: ImportPlan, target: Target, opts: { onProgress?: (p: Progress) => void; signal?: AbortSignal }): Promise<RunResult>;
  diff(collectionId: string, plan: ImportPlan): Promise<DiffCounts & { message: string }>;
  apply(collectionId: string, plan: ImportPlan): Promise<DiffCounts & { markedDrafts: number }>;
}
export interface ImporterDeps { engine: EngineClient; store: LibraryStore; now: () => string; newId: () => string }

type Entry = { row: LibraryRow; body: FitBody | Draft; owner: null };

const errorCode = (e: unknown): string => (typeof (e as { code?: unknown } | null)?.code === 'string' ? (e as { code: string }).code : 'unknown');   // no code is not 'unavailable' (that says the store is closed): the dialog answers the could-not-save text

/** A Local collection fit the player moved into a folder. A re-import cuts it loose instead of deleting it, and leaves it out of the removed count. */
const movedOut = movedOutOfCollection;

function provenanceOf(f: PlannedFit, ref: SourceRef, source: 'file' | 'paste', importedAt: string): Provenance {
  const p: Provenance = { source, ref, importedAt };
  if (f.doctrine !== null) p.doctrine = f.doctrine;
  if (f.role !== undefined) p.role = f.role;
  if (f.author !== undefined) p.author = f.author;
  if (f.source !== undefined) { const s = parseSource(f.source); p.sourceName = s.name; if (s.url !== undefined) p.sourceUrl = s.url; }
  if (f.license !== undefined) p.license = f.license;
  if (f.attribution !== undefined) p.attribution = f.attribution.map(parseAttribution);
  return p;
}

function entryOf(f: PlannedFit, id: string, where: { root: LibraryRow['root']; ownerKey: string; ref: SourceRef; source: 'file' | 'paste' }, now: string): Entry {
  const row: LibraryRow = {
    id, root: where.root, ownerKey: where.ownerKey, folderId: null, name: f.name, hullTypeId: f.fit.hullTypeId, hullName: f.hullName, hullClass: f.hullClass,
    tags: [], hash: f.hash, hashVersion: f.hashVersion, designKey: f.designKey, kind: 'fit', badges: [],
    provenance: provenanceOf(f, where.ref, where.source, now), createdAt: now, updatedAt: now,
  };
  return { row, body: { id, name: f.name, description: '', fit: f.fit, unresolved: f.unresolved, comments: f.comments }, owner: null };
}

export function createImporter({ engine, store, now, newId }: ImporterDeps): Importer {
  async function read(text: string, opts: { signal?: AbortSignal } = {}): Promise<ReadResult> {
    if (new TextEncoder().encode(text).length > MAX_BYTES) return { ok: false, id: 'fm.im.4', message: t('fm.im.4') };
    const none: ReadResult = { ok: false, id: 'fm.im.7', message: t('fm.im.7') };
    if (text.trim() === '') return none;
    const { signal } = opts;
    const stop = (): void => { if (signal?.aborted) throw Object.assign(new Error('import read cancelled'), { code: 'cancelled' }); };
    stop();
    const parsed = (await engine.parse(text)).fits;
    stop();
    if (parsed.length === 0) return none;
    const blocks = new Map(scanDoctrine(text).map((b) => [b.line, b] as const));   // by header line: ParsedFit.line is the engine's line of the same header

    // The hashes come with the parse (API 1.15.0: hash, hashVersion, designKey per fit), so an import is one parse and the itemInfo chunks.
    const hullIds = [...new Set(parsed.filter((p) => p.hash !== undefined).map((p) => p.fit.hullTypeId))];   // hull 0 (unresolved) is never asked for
    const info = new Map<number, ItemInfo>();
    for (let at = 0; at < hullIds.length; at += ITEM_INFO_MAX) {
      stop();
      for (const [id, v] of await engine.itemInfo(hullIds.slice(at, at + ITEM_INFO_MAX))) info.set(id, v);
    }
    stop();
    const fits: PlannedFit[] = [];
    const skipped: ImportPlan['skipped'] = [];
    let skippedLines = 0;                                       // every line of a skipped fit (header and module lines) counts as unread
    const textLines = text.split('\n');
    const headerLines = parsed.map((p) => p.line).filter((l): l is number => l !== undefined).sort((a, b) => a - b);
    const linesOf = (p: (typeof parsed)[number]): number => {
      if (p.line === undefined) return p.unresolved.length;
      const next = headerLines.find((l) => l > p.line!) ?? textLines.length + 1;
      let n = 0;
      for (let at = p.line; at < next; at++) { const k = classifyEftLine(textLines[at - 1] ?? '').kind; if (k !== 'blank' && k !== 'comment' && k !== 'fence') n++; }
      return Math.max(n, p.unresolved.length);
    };
    for (const [i, p] of parsed.entries()) {
      // a hull the engine could not resolve has no hash, and the host refuses hull 0 on save: list the fit as not importable and import the rest.
      if (p.hash === undefined || p.hashVersion === undefined || p.designKey === undefined) {
        skipped.push({ name: p.name, line: p.line ?? 0, unresolved: p.unresolved.map((u) => u.text) });
        skippedLines += linesOf(p);
        continue;
      }
      const b = p.line === undefined ? undefined : blocks.get(p.line);
      const hull = info.get(p.fit.hullTypeId);
      const f: PlannedFit = {
        block: i + 1, name: p.name, fit: p.fit, hullName: hull?.name ?? '', hullClass: hull?.group ?? '', hash: p.hash, hashVersion: p.hashVersion,
        designKey: p.designKey, doctrine: b?.meta.doctrine ?? null, comments: b?.comments ?? [], unresolved: p.unresolved.map((u) => ({ line: u.text })), warnings: [...p.warnings],
      };
      if (b?.meta.role !== undefined) f.role = b.meta.role;
      if (b?.meta.source !== undefined) f.source = b.meta.source;
      if (b?.meta.author !== undefined) f.author = b.meta.author;
      if (b?.meta.license !== undefined) f.license = b.meta.license;
      if (b?.meta.attribution !== undefined) f.attribution = b.meta.attribution;
      fits.push(f);
    }

    if (fits.length === 0) return none;                         // every hull unresolved: nothing to import
    const byDoctrine: Record<string, number> = {};
    for (const f of fits) if (f.doctrine !== null) byDoctrine[f.doctrine] = (byDoctrine[f.doctrine] ?? 0) + 1;
    const doctrines = Object.keys(byDoctrine);                  // insertion order = file order
    const unresolvedLines = fits.reduce((n, f) => n + f.unresolved.length, 0) + skippedLines;
    const plan: ImportPlan = {
      fits, skipped, doctrines, byDoctrine, unresolvedLines, alreadyInLibrary: 0, summary: importSummary(fits.length, doctrines.length, unresolvedLines),
      linkedNote: null, linkedRoots: [], linkedPaste: 0, linkedWhole: [],
    };
    // The preview promises "linked, not copied": count only what the store links on the (hash, source ref) key. That is a fit pasted into Local before, or any fit
    // of a file that is already one collection of its root (a second import of that file changes nothing). The same design elsewhere is a copy ("Also in N").
    const counts = await store.designCounts([...new Set(fits.map((f) => f.designKey))]);
    if (fits.some((f) => (counts.get(f.designKey) ?? 0) > 0)) {
      const linked = new Set<number>(); const roots = new Set<Target['kind']>();
      const pasted = await pastedHashes();
      for (const f of fits) if (pasted.has(f.hash)) { linked.add(f.block); roots.add('local'); plan.linkedPaste++; }
      const whole = await wholeFileCollections(plan);
      for (const col of whole) { roots.add(col.root); for (const f of fits) linked.add(f.block); }
      plan.linkedWhole = (['corporation', 'alliance', 'local'] as const).filter((k) => whole.some((c) => c.root === k));
      plan.alreadyInLibrary = linked.size;
      plan.linkedRoots = (['corporation', 'alliance', 'local'] as const).filter((k) => roots.has(k));
      plan.linkedNote = linked.size > 0 ? t('fm.im.8.linked', { k: linked.size }) : null;
    }
    return { ok: true, plan };
  }

  /** The hashes of the fits pasted into Local (the store links a paste on (hash, paste/hash)). */
  async function pastedHashes(): Promise<Set<string>> { return new Set((await pastedRows()).keys()); }
  /** The same, with the id of the row that holds each (hash -> id). */
  async function pastedRows(): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    let cursor: string | undefined;
    do {
      const page = await store.rows({ root: 'local', limit: PAGE, ...(cursor !== undefined ? { cursor } : {}) });
      for (const r of page.rows) if (r.provenance.ref.kind === 'paste' && r.provenance.ref.hash === r.hash) out.set(r.hash, r.id);
      cursor = page.cursor;
    } while (cursor !== undefined);
    return out;
  }

  /** The collections of `root` (all roots when omitted) that already hold exactly the fits of the plan. */
  async function wholeFileCollections(plan: ImportPlan, root?: Collection['root']): Promise<Collection[]> {
    const counts = (await store.counts()).collection;
    const out: Collection[] = [];
    for (const col of await store.collections.list()) {
      if (root !== undefined && col.root !== root) continue;
      const n = counts[col.id] ?? 0;
      if (col.root === 'local' ? n > plan.fits.length : n !== plan.fits.length) continue;   // only a Local count leaves out fits moved into a folder; compare() reads every linked fit
      const c = await compare(col.id, plan);
      if (c.added.length === 0 && c.removed.length === 0 && c.changed.length === 0) out.push(col);
    }
    return out;
  }

  /** The rows a run with linked entries shows: the ones it wrote, and for a linked paste the row that already held the fit (an entry whose new id is not stored). */
  async function revealIds(entries: ReadonlyArray<{ row: { id: string; hash: string } }>, committed: readonly string[], paste: boolean): Promise<string[]> {
    const stored = new Set((await store.rowsByIds([...committed])).map((r) => r.id));
    const held = paste ? await pastedRows() : new Map<string, string>();
    const out: string[] = [];
    for (const e of entries) {
      const id = stored.has(e.row.id) ? e.row.id : held.get(e.row.hash);
      if (id !== undefined && !out.includes(id)) out.push(id);
    }
    return out;
  }

  async function run(plan: ImportPlan, target: Target, opts: { onProgress?: (p: Progress) => void; signal?: AbortSignal }): Promise<RunResult> {
    const check = validateTarget(target);
    if (!check.ok) return { status: 'invalid', reason: check.reason };
    const { signal } = opts;
    const cancelled: RunResult = { status: 'cancelled', message: t('fm.im.13') };
    if (signal?.aborted) return cancelled;

    const label = check.label;
    if (label !== null) {
      const same = (await wholeFileCollections(plan, target.kind as Collection['root']))[0];
      if (same) {                                              // the same file again into the same root: nothing is written
        const n = plan.fits.length;
        return { status: 'done', added: 0, linked: n, total: n, place: same.label, collectionId: same.id, ids: (await store.rows({ collectionId: same.id, limit: 1 })).rows.slice(0, 1).map((r) => r.id), message: t(n === 1 ? 'fm.im.12.one' : 'fm.im.12', { n, place: same.label }), action: 'fm.im.12.act.open' };
      }
    }
    const stamp = now();
    const collectionId = label === null ? null : newId();
    const entries = plan.fits.map((f) => {
      const where = collectionId === null
        ? { root: 'local' as const, ownerKey: 'local', ref: { kind: 'paste', hash: f.hash } as SourceRef, source: 'paste' as const }
        : { root: target.kind, ownerKey: `coll:${collectionId}`, ref: { kind: 'file', collectionId, block: f.block } as SourceRef, source: 'file' as const };
      return entryOf(f, newId(), where, stamp);
    });

    const committed: string[] = [];
    let collectionSaved = false;
    const failed = (e: unknown): RunResult => ({ status: 'failed', error: { code: errorCode(e) } });
    /** Takes back what was written. The fits go first (a remove is idempotent, so it is tried twice) and the collection row last: if the fits cannot be removed the
     *  row stays, so no fit is left without its collection. Returns the error that stopped it, or null. */
    const rollback = async (): Promise<unknown> => {
      for (let attempt = 0; committed.length > 0; attempt++) {
        try { await store.remove(committed); break; } catch (e) { if (attempt >= 1) return e; }
      }
      try { if (collectionSaved && collectionId !== null) await store.collections.remove(collectionId); } catch (e) { return e; }
      return null;
    };
    const undo = async (done: RunResult): Promise<RunResult> => { const e = await rollback(); return e === null ? done : failed(e); };
    let added = 0, linked = 0;
    try {
      if (collectionId !== null && label !== null) {          // the collection row first: a fit never exists without it
        await store.collections.put({ id: collectionId, root: target.kind as Collection['root'], label, importedAt: stamp, doctrines: plan.doctrines }, null);
        collectionSaved = true;
      }
      for (let at = 0; at < entries.length; at += IMPORT_CHUNK) {
        if (signal?.aborted) return await undo(cancelled);
        const chunk = entries.slice(at, at + IMPORT_CHUNK);
        let res: { added: number; linked: number };
        try {
          res = await store.put(chunk);
        } catch (e) {
          return await undo(signal?.aborted ? cancelled : failed(e));
        }
        committed.push(...chunk.map((c) => c.row.id));
        added += res.added; linked += res.linked;
        if (signal?.aborted) return await undo(cancelled);
        const done = at + chunk.length;
        opts.onProgress?.({ done, total: entries.length, text: t('fm.im.10', { done, total: entries.length }) });
      }
      if (signal?.aborted) return await undo(cancelled);
    } catch (e) {
      return await undo(failed(e));
    }
    const place = label ?? t('fm.im.9.local');
    return { status: 'done', added, linked, total: entries.length, place, collectionId, ids: linked === 0 ? [...committed] : await revealIds(entries, committed, collectionId === null), message: t(entries.length === 1 ? 'fm.im.12.one' : 'fm.im.12', { n: entries.length, place }), action: 'fm.im.12.act.open' };
  }

  async function collectionRows(collectionId: string): Promise<LibraryRow[]> {
    const out: LibraryRow[] = [];
    let cursor: string | undefined;
    do {
      const page = await store.rows({ collectionId, limit: PAGE, ...(cursor !== undefined ? { cursor } : {}) });
      out.push(...page.rows.filter((r) => r.kind === 'fit'));
      cursor = page.cursor;
    } while (cursor !== undefined);
    return out;
  }

  /** Match by block name; the same name twice pairs in file order. changed = same name, different designKey. */
  async function compare(collectionId: string, plan: ImportPlan) {
    const col = await store.collections.get(collectionId);
    if (!col) throw new Error(`unknown collection ${collectionId}`);
    const old = new Map<string, LibraryRow[]>();
    for (const r of await collectionRows(collectionId)) old.set(r.name, [...(old.get(r.name) ?? []), r]);
    const added: PlannedFit[] = [], changed: Array<{ row: LibraryRow; fit: PlannedFit }> = [];
    let unchanged = 0;
    for (const f of plan.fits) {
      const row = old.get(f.name)?.shift();
      if (!row) added.push(f);
      else if (row.designKey === f.designKey) unchanged++;
      else changed.push({ row, fit: f });
    }
    const removed = [...old.values()].flat();
    // a Local fit the player moved into a folder is cut loose by Apply, not deleted: it stays out of the removed count, in the preview and in Apply alike.
    const removedCount = removed.filter((r) => !movedOut(r)).length;
    return { col, added, removed, removedCount, changed, unchanged };
  }

  async function diff(collectionId: string, plan: ImportPlan): Promise<DiffCounts & { message: string }> {
    const c = await compare(collectionId, plan);
    const counts = { added: c.added.length, removed: c.removedCount, changed: c.changed.length, unchanged: c.unchanged };
    return { ...counts, message: t('fm.im.11', { collection: c.col.label, ...counts }) };
  }

  async function markDrafts(collectionId: string, oldHashes: Set<string>): Promise<number> {
    if (oldHashes.size === 0) return 0;
    const drafts: LibraryRow[] = [];
    let cursor: string | undefined;
    do {
      const page = await store.rows({ root: 'local', limit: PAGE, ...(cursor !== undefined ? { cursor } : {}) });
      drafts.push(...page.rows.filter((r) => r.kind === 'draft'));
      cursor = page.cursor;
    } while (cursor !== undefined);
    const marked: Entry[] = [];
    for (const row of drafts) {
      const body = (await store.body(row.id)) as Draft | null;
      const from = body?.derivedFrom;
      if (!body || !from || from.ref.kind !== 'file' || from.ref.collectionId !== collectionId || !oldHashes.has(from.baseHash)) continue;
      const badges = row.badges.some((b) => b.kind === 'baseChanged') ? row.badges : [...row.badges, { kind: 'baseChanged' as const, text: t('fm.bd.baseChanged') }];
      marked.push({ row: { ...row, badges }, body: { ...body, baseChanged: true }, owner: null });
    }
    if (marked.length > 0) await store.put(marked);
    return marked.length;
  }

  async function apply(collectionId: string, plan: ImportPlan): Promise<DiffCounts & { markedDrafts: number }> {
    const c = await compare(collectionId, plan);
    const stamp = now();
    const where = (f: PlannedFit) => ({ root: c.col.root, ownerKey: `coll:${collectionId}`, ref: { kind: 'file', collectionId, block: f.block } as SourceRef, source: 'file' as const });

    // The store keeps one row per (hash, source ref). An added fit that has the hash and the block of a removed row (a fit renamed in the file, same modules) would be
    // taken for that row, and the remove that follows would take it away: it is written over the removed row instead, which keeps its id, folder and tags.
    const gone = new Map<string, LibraryRow>();
    for (const r of c.removed) if (r.provenance.ref.kind === 'file') gone.set(`${r.hash}|${r.provenance.ref.block}`, r);
    const renamed: Array<{ row: LibraryRow; fit: PlannedFit }> = [];
    const fresh: Entry[] = [];
    for (const f of c.added) {
      const row = gone.get(`${f.hash}|${f.block}`);
      if (row !== undefined) { renamed.push({ row, fit: f }); gone.delete(`${f.hash}|${f.block}`); } else fresh.push(entryOf(f, newId(), where(f), stamp));
    }
    const keptIds = new Set(renamed.map((x) => x.row.id));
    const removing = c.removed.filter((r) => !keptIds.has(r.id));
    // a Local fit the player moved into a folder is not deleted with its block: it is cut loose from the collection (id, folder, tags and body stay), as removeCollection does.
    const detaching = removing.filter(movedOut);
    const deleting = removing.filter((r) => !movedOut(r));
    const oldHashes = new Set([...deleting, ...c.changed.map((x) => x.row)].map((r) => r.hash));   // a cut-loose fit keeps its base in Local: its drafts get no Base changed
    const committed: string[] = [];
    let markedDrafts = 0;
    let rollBack = true; // only a failure in the added or replaced puts takes the added rows back; after the detaches and removes it would leave "old minus added"
    try {
      for (let at = 0; at < fresh.length; at += IMPORT_CHUNK) {
        const chunk = fresh.slice(at, at + IMPORT_CHUNK);
        await store.put(chunk);
        committed.push(...chunk.map((e) => e.row.id));
      }
      const replaced = [...c.changed, ...renamed].map(({ row, fit }) => {
        const e = entryOf(fit, row.id, where(fit), stamp);
        return { ...e, row: { ...e.row, folderId: row.folderId, tags: row.tags, createdAt: row.createdAt } };
      });
      for (let at = 0; at < replaced.length; at += IMPORT_CHUNK) await store.put(replaced.slice(at, at + IMPORT_CHUNK));
      rollBack = false;
      if (detaching.length > 0) await store.detach(detaching.map((r) => r.id));
      if (deleting.length > 0) await store.remove(deleting.map((r) => r.id));
      markedDrafts = await markDrafts(collectionId, oldHashes);
    } catch (e) {
      // The collection row (lastReimport, doctrines) is saved last, so it is still the old one. The added rows go again, unless the detaches or removes already went through (a remove is idempotent: tried twice);
      // changed rows were replaced in place and cannot be taken back, a second Apply converges.
      for (let attempt = 0; rollBack && committed.length > 0 && attempt < 2; attempt++) {
        try { await store.remove(committed); break; } catch { /* the original error is the one to report */ }
      }
      throw e;
    }

    const counts = { added: c.added.length, removed: c.removedCount, changed: c.changed.length, unchanged: c.unchanged };
    await store.collections.put({ ...c.col, doctrines: plan.doctrines, lastReimport: counts }, null);
    return { ...counts, markedDrafts };
  }

  return { read, run, diff, apply };
}
