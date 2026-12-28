// Import pipeline. Was red until src/logic/importer.ts and doctrine.ts existed
// (the import of ../src/logic/importer.js fails with "module not found"; ../src/logic/identity.js, used for drafts, came later). The fake engine does the parsing and hashing.
// API pinned here (user texts come from strings.ts):
//   createImporter({ engine: EngineClient, store: LibraryStore, now: () => string, newId: () => string }) -> Importer
//   export const IMPORT_CHUNK = 100;   export function validateTarget(t: Target): { ok: true; label: string | null } | { ok: false; reason: 'required' | 'too_long' }
//   Target = { kind: 'corporation' | 'alliance' | 'local'; label?: string }      label is trimmed; 1-60 characters; required for corporation and alliance; optional for local ('' / blanks = none)
//   importer.read(text) -> { ok: false; id: 'fm.im.4' | 'fm.im.7'; message } | { ok: true; plan: ImportPlan }
//       'fm.im.4' when the UTF-8 size is over 1 MiB (1048576 bytes is still read), the engine is not called; 'fm.im.7' when the engine finds no fit.
//   ImportPlan = { fits: PlannedFit[]; doctrines: string[] (distinct, file order); byDoctrine: Record<string, number>; unresolvedLines: number;
//                  alreadyInLibrary: number (fits whose designKey the store already holds: store.designCounts); summary: string (first sentence pair of the summary);
//                  linkedNote: string | null (second part, only when alreadyInLibrary > 0) }
//   PlannedFit = { block: number (1-based); name; fit: EngineFit; hullName; hullClass (from engine.itemInfo of the hull); hash; hashVersion; designKey (engine.hash(...).designKey);
//                  doctrine: string | null; role?; source?; author?; comments: string[] (unknown // lines, with the //); unresolved: Array<{ line: string }> (verbatim) }
//   importer.run(plan, target, { onProgress?, signal? }) -> { status: 'done'; added; linked; total; place; collectionId: string | null; message; action: 'fm.im.12.act.open' }
//       | { status: 'cancelled'; message } | { status: 'invalid'; reason } | { status: 'failed'; error: { code: string } }
//     onProgress({ done, total, text }) after every committed chunk, text = the progress line; store.put gets chunks of IMPORT_CHUNK entries (one transaction each, owner null).
//     Rows: kind 'fit'; collection target (corporation, alliance, local with a label): root = target, ownerKey `coll:<id>`, provenance source 'file', ref { file, collectionId, block };
//     local without label: root 'local', ownerKey 'local', folderId null, provenance source 'paste', ref { paste, hash }. Provenance also holds importedAt (now()), doctrine, role, author,
//     and `// source:` as sourceName (also sourceUrl when it starts with http:// or https://). Body: FitBody with description '', the unknown comments, the unresolved lines.
//     A collection (corporation, alliance, local-with-label) is saved as { id, root, label (trimmed), importedAt: now(), doctrines }.
//     Cancel: signal aborted before or between chunks, or while a chunk is in flight: no further chunk starts; every chunk that did commit is removed with store.remove
//     (including one that committed after the abort), the collection is not kept, so "Nothing was added" is true. A rejected put (e.g. StoreError full) does the same with status 'failed'.
//   importer.diff(collectionId, plan) -> { added, removed, changed, unchanged, message }     read only; match by block NAME; changed = same name, different designKey
//   importer.apply(collectionId, plan) -> { added, removed, changed, unchanged, markedDrafts }    adds new fits, removes gone ones, replaces changed ones IN PLACE (same id), sets collection.lastReimport and
//     doctrines, and marks every draft whose derivedFrom is a file ref of this collection and whose baseHash is the old hash of a removed or changed fit: body.baseChanged = true and the badge
//     { kind: 'baseChanged', text: t('fm.bd.baseChanged') } on its row. Other drafts stay untouched.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { detachedFromCollection, movedOutOfCollection, type Collection, type Draft, type FitBody, type LibraryRow, type SourceRef } from '../src/logic/model.js';
import type { LibraryStore } from '../src/store/types.js';
import { createFakeEngine } from '../src/engine/fake.js';
import { IMPORT_CHUNK, createImporter, importSummary, validateTarget } from '../src/logic/importer.js';
import { editAsDraft } from '../src/logic/identity.js';
import { t } from '../src/logic/strings.js';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test', 'fixtures', 'eft');
const eft = (name: string): string => readFileSync(join(dir, name), 'utf8');
const NOW = '2026-11-04T12:00:00.000Z';

// ---- a small in-memory LibraryStore: unique (hash, source ref), replace by id, hooks to make a put slow or fail ----------------------------------

interface Item { row: LibraryRow; body: FitBody | Draft; owner: number | null }
function memStore(hooks: { beforePut?: (call: number, size: number) => Promise<void> | void } = {}) {
  const items = new Map<string, Item>(); const cols = new Map<string, Collection>();
  const log = { putSizes: [] as number[], removed: [] as string[][], colRemoved: [] as string[], detached: [] as string[][], rowsByCollection: [] as string[] };
  const key = (r: LibraryRow) => `${r.hash}|${JSON.stringify(r.provenance.ref)}`;
  const movedOut = (r: LibraryRow) => movedOutOfCollection(r) && r.provenance.ref.kind === 'file';   // a Local collection fit the player moved into a folder
  const store = {
    backend: 'standin' as const,
    async put(entries: Item[]) {
      const call = log.putSizes.length; log.putSizes.push(entries.length);
      await hooks.beforePut?.(call, entries.length);
      let added = 0, linked = 0;
      for (const e of entries) {
        if (items.has(e.row.id)) { items.set(e.row.id, e); continue; }
        if ([...items.values()].some((x) => key(x.row) === key(e.row))) { linked++; continue; }
        items.set(e.row.id, e); added++;
      }
      return { added, linked };
    },
    async remove(ids: string[]) { log.removed.push([...ids]); for (const id of ids) items.delete(id); },
    async rows(q: { root?: string; ownerKey?: string; collectionId?: string; limit: number }) {
      if (q.collectionId !== undefined) log.rowsByCollection.push(q.collectionId);
      const rows = [...items.values()].map((x) => x.row).filter((r) => (!q.root || r.root === q.root) && (!q.ownerKey || r.ownerKey === q.ownerKey) && (!q.collectionId || r.ownerKey === `coll:${q.collectionId}`));
      return { rows, total: rows.length };
    },
    async rowsByIds(ids: string[]) { return ids.flatMap((id) => { const x = items.get(id); return x ? [x.row] : []; }); },
    async body(id: string) { return items.get(id)?.body ?? null; },
    async designCounts(keys: string[]) { const m = new Map<string, number>(); for (const k of keys) m.set(k, [...items.values()].filter((x) => x.row.designKey === k).length); return m; },
    async counts() {
      const collection: Record<string, number> = {};
      for (const { row: r } of items.values()) if (r.provenance.ref.kind === 'file' && !movedOutOfCollection(r)) collection[r.provenance.ref.collectionId] = (collection[r.provenance.ref.collectionId] ?? 0) + 1;   // folder only, as both stores
      return { root: {}, owner: {}, collection, doctrine: {}, folder: {} };
    },
    async detach(ids: string[]) {   // as both stores: a Local collection fit in a folder is cut loose (detachedFromCollection), any other id is left as it is
      log.detached.push([...ids]); let n = 0;
      for (const id of new Set(ids)) { const x = items.get(id); if (x && movedOut(x.row)) { x.row = detachedFromCollection(x.row); n++; } }
      return n;
    },
    async removeCollection(id: string) {
      const linked = [...items.values()].filter((x) => x.row.ownerKey === `coll:${id}`);
      for (const x of linked) if (movedOut(x.row)) x.row = detachedFromCollection(x.row); else items.delete(x.row.id);
      cols.delete(id); return linked.filter((x) => !items.has(x.row.id)).length;
    },
    collections: {
      async list() { return [...cols.values()]; }, async get(id: string) { return cols.get(id) ?? null; },
      async put(c: Collection) { cols.set(c.id, c); }, async remove(id: string) { log.colRemoved.push(id); cols.delete(id); },
    },
  };
  return { store: store as unknown as LibraryStore, items, cols, log, rowsOf: (name: string) => [...items.values()].filter((x) => x.row.name === name) };
}

function rig(hooks?: Parameters<typeof memStore>[0]) {
  const engine = createFakeEngine(); let parses = 0;
  const counting = { ...engine, parse: async (text: string) => { parses++; return engine.parse(text); } };
  const mem = memStore(hooks); let n = 0;
  const importer = createImporter({ engine: counting, store: mem.store, now: () => NOW, newId: () => `id-${++n}` });
  return { engine, mem, importer, parses: () => parses };
}
async function readOk(r: ReturnType<typeof rig>, text: string) {
  const res = await r.importer.read(text);
  assert.ok(res.ok, 'read failed'); return res.plan;
}
const bulk = (n: number): string => Array.from({ length: n }, (_, i) => `[Rifter, Bulk ${i + 1}]\nGyrostabilizer II\n\nNanite Repair Paste x${i + 1}\n`).join('\n');

// ---- read: parse, meta, unresolved, size limit, no fit, preview -----------------------------------------------------------------------------------------

describe('read: single fits for several hulls', () => {
  const cases: Array<[string, string, string, string]> = [
    ['single-rifter.eft', 'Rifter Brawl', 'Rifter', 'Frigate'], ['single-caracal.eft', 'Caracal Missiles', 'Caracal', 'Cruiser'],
    ['single-drake.eft', 'Drake Passive', 'Drake', 'Battlecruiser'], ['single-vexor.eft', 'Vexor Drones', 'Vexor', 'Cruiser'],
    ['single-tengu.eft', 'Tengu Strategic', 'Tengu', 'Strategic Cruiser'],
  ];
  for (const [file, name, hull, cls] of cases) {
    test(`${file}: one fit, hull ${hull}, no doctrine`, async () => {
      const r = rig(); const plan = await readOk(r, eft(file));
      assert.equal(plan.fits.length, 1);
      const f = plan.fits[0]!;
      assert.equal(f.name, name); assert.equal(f.hullName, hull); assert.equal(f.hullClass, cls); assert.equal(f.block, 1);
      assert.equal(f.doctrine, null); assert.deepEqual(plan.doctrines, []); assert.deepEqual(plan.byDoctrine, {});
      const parsed = (await r.engine.parse(eft(file))).fits[0]!;
      assert.deepEqual(f.fit, parsed.fit);
      assert.equal(f.hash, (await r.engine.hash(parsed.fit)).hash); assert.equal(f.hashVersion, (await r.engine.hash(parsed.fit)).hashVersion);
      assert.equal(f.designKey, (await r.engine.hash(parsed.fit)).designKey);
      assert.equal(plan.summary, importSummary(1, 0, 0)); assert.equal(plan.linkedNote, null);
    });
  }
});

describe('read: the 40-fit doctrine file', () => {
  test('counts by doctrine, meta spans, unknown comments and unresolved lines (IM-8, 11.2, ED-6)', async () => {
    const r = rig(); const plan = await readOk(r, eft('doctrine-40.eft'));
    assert.equal(plan.fits.length, 40);
    assert.deepEqual(plan.doctrines, ['Shield Caracal', 'Armor Thorax', 'Kite Stabber', 'Drone Vexor']);
    assert.deepEqual(plan.byDoctrine, { 'Shield Caracal': 10, 'Armor Thorax': 10, 'Kite Stabber': 10, 'Drone Vexor': 10 });
    assert.equal(plan.unresolvedLines, 3);
    assert.equal(plan.summary, importSummary(40, 4, 3));
    assert.equal(plan.alreadyInLibrary, 0); assert.equal(plan.linkedNote, null);
    assert.deepEqual(plan.fits.map((f) => f.block), Array.from({ length: 40 }, (_, i) => i + 1));
    const f0 = plan.fits[0]!, f1 = plan.fits[1]!;
    assert.equal(f0.doctrine, 'Shield Caracal'); assert.equal(f0.role, 'DPS'); assert.equal(f0.source, 'https://example.invalid/doctrine/shield-caracal'); assert.equal(f0.author, 'Fixture Fleet Author');
    assert.equal(f1.doctrine, 'Shield Caracal'); assert.equal(f1.role, undefined); assert.equal(f1.author, undefined, 'role, source and author apply to the next fit only');
    assert.equal(plan.fits[12]!.author, 'Second Fixture Author'); assert.equal(plan.fits[34]!.role, 'Logi'); assert.equal(plan.fits[34]!.doctrine, 'Drone Vexor');
    assert.deepEqual(plan.fits[21]!.comments, ['// note: keep an eye on cap']);
    assert.deepEqual(plan.fits[3]!.unresolved, [{ line: 'Imaginary Module X' }]);
    assert.deepEqual(plan.fits[0]!.unresolved, []);
    assert.equal(new Set(plan.fits.map((f) => f.designKey)).size, 40, 'every fixture fit is a different design');
  });
});

describe('read: mutated and unresolved lines (ED-6)', () => {
  test('unresolved lines are kept verbatim and mutated modules are tagged; a fit with an unknown hull is not importable and is listed (FM-N1)', async () => {
    const r = rig(); const plan = await readOk(r, eft('mutated-unresolved.eft'));
    assert.equal(plan.fits.length, 1);
    assert.equal(plan.unresolvedLines, 3);   // Imaginary Module X, and the skipped fit's two lines (header, Gyrostabilizer II); the unknown charge is a warning only
    assert.equal(plan.summary, importSummary(1, 0, 3));
    const a = plan.fits[0]!;
    assert.deepEqual(a.unresolved.map((u) => u.line), ['Imaginary Module X']);
    assert.ok(a.fit.modules.some((m) => m.mutated === true), 'the [MUTATED] line is a module tagged mutated');
    assert.equal(a.role, undefined);
    assert.deepEqual(plan.skipped.map((x) => ({ name: x.name, lines: x.unresolved })), [{ name: 'Unknown Hull Fit', lines: ['[Zorgon Mk9, Unknown Hull Fit]'] }]);
  });
  test('FM-N1: an unknown-hull fit among good ones does not fail the paste: the good ones import, the bad one is listed and its lines are counted', async () => {
    const r = rig();
    const text = '[Rifter, Good One]\n1MN Afterburner II\n\n[Zorgon Mk9, Bad Hull]\n1MN Afterburner II\n\n[Rifter, Good Two]\nGyrostabilizer II\n';
    const plan = await readOk(r, text);
    assert.deepEqual(plan.fits.map((f) => [f.name, f.block]), [['Good One', 1], ['Good Two', 3]]);
    assert.equal(plan.skipped.length, 1); assert.equal(plan.skipped[0]!.name, 'Bad Hull'); assert.equal(plan.skipped[0]!.line, 4);
    assert.equal(plan.unresolvedLines, 2); assert.equal(plan.summary, importSummary(2, 0, 2));   // the skipped fit's header and its one module line
    const res = await r.importer.run(plan, { kind: 'local' }, {});
    assert.equal(res.status, 'done'); assert.equal((res as { total: number }).total, 2);
    assert.equal(r.mem.items.size, 2);
  });
  test('Opus review of the fit manager package, Minor 2: a 10-module fit on an unknown hull adds 11 unread lines (header and every module line)', async () => {
    const r = rig();
    const mods = Array.from({ length: 10 }, () => '1MN Afterburner II').join('\n');
    const plan = await readOk(r, `[Rifter, Good]\nGyrostabilizer II\n\n[Zorgon Mk9, Ten Modules]\n// a comment\n${mods}\n\n[Rifter, Good Two]\nGyrostabilizer II\n`);
    assert.equal(plan.skipped.length, 1);
    assert.equal(plan.unresolvedLines, 11);
  });
  test('FM-N1: a paste whose every fit has an unknown hull has nothing to import and says IM-7', async () => {
    const r = rig();
    assert.deepEqual(await r.importer.read('[Zorgon Mk9, A]\n1MN Afterburner II\n'), { ok: false, id: 'fm.im.7', message: t('fm.im.7') });
  });
});

describe('read: engine calls (FM-C1)', () => {
  /** An engine that counts every call by method; `hash`, `toEsi` and `fromEsi` must never be needed by an import. */
  function counted() {
    const engine = createFakeEngine(); const calls: Record<string, number> = {}; const idCounts: number[] = [];
    const wrap = <A extends unknown[], R>(name: string, fn: (...a: A) => R) => (...a: A): R => { calls[name] = (calls[name] ?? 0) + 1; return fn(...a); };
    const counting = {
      ...engine, parse: wrap('parse', engine.parse), hash: wrap('hash', engine.hash), toEsi: wrap('toEsi', engine.toEsi), fromEsi: wrap('fromEsi', engine.fromEsi),
      itemInfo: wrap('itemInfo', (ids: number[]) => { idCounts.push(ids.length); return engine.itemInfo(ids); }),
    };
    const mem = memStore(); let n = 0;
    return { engine: counting, calls, idCounts, mem, importer: createImporter({ engine: counting, store: mem.store, now: () => NOW, newId: () => `id-${++n}` }) };
  }
  test('a 100-fit paste is one parse and one itemInfo call, with the hashes the parse returned and no hash call', async () => {
    const c = counted(); const res = await c.importer.read(bulk(100));
    assert.ok(res.ok); assert.equal(res.plan.fits.length, 100);
    assert.deepEqual(c.calls, { parse: 1, itemInfo: 1 });
    const parsed = (await c.engine.parse(bulk(100))).fits;
    assert.equal(res.plan.fits[7]!.hash, parsed[7]!.hash); assert.equal(res.plan.fits[7]!.hashVersion, parsed[7]!.hashVersion); assert.equal(res.plan.fits[7]!.designKey, parsed[7]!.designKey);
    assert.ok(res.plan.fits.every((f) => f.hash !== '' && f.designKey !== ''));
  });
  test('more than 512 hulls make ceil(hulls / 512) itemInfo calls of at most 512 ids', async () => {
    const engine = createFakeEngine(); const idCounts: number[] = []; let hashCalls = 0;
    const many = Array.from({ length: 1100 }, (_, i) => ({
      name: `F${i}`, fit: { hullTypeId: 10_000 + i, modules: [], drones: [], cargo: [], implants: [] }, comments: [], unresolved: [], warnings: [], line: i + 1, hash: `h${i}`, hashVersion: 1, designKey: `d${i}`,
    }));
    const stub = {
      ...engine, parse: async () => ({ fits: many }), hash: async (f: Parameters<typeof engine.hash>[0]) => { hashCalls++; return engine.hash(f); },
      itemInfo: async (ids: number[]) => { idCounts.push(ids.length); return engine.itemInfo([]); },
    };
    const mem = memStore(); const importer = createImporter({ engine: stub, store: mem.store, now: () => NOW, newId: () => 'x' });
    assert.ok((await importer.read('[Rifter, A]\n')).ok);
    assert.deepEqual(idCounts, [512, 512, 76]); assert.equal(hashCalls, 0);
  });
});

describe('read: cancel (FM-M5)', () => {
  const rejectsCancelled = (p: Promise<unknown>) => assert.rejects(p, (e: { code?: string }) => e.code === 'cancelled');
  test('an abort that lands while parse runs rejects cancelled and makes no further engine call', async () => {
    const engine = createFakeEngine(); const ac = new AbortController(); const calls: string[] = [];
    const stub = { ...engine, parse: async (t: string) => { calls.push('parse'); const r = await engine.parse(t); ac.abort(); return r; }, itemInfo: async (ids: number[]) => { calls.push('itemInfo'); return engine.itemInfo(ids); } };
    const importer = createImporter({ engine: stub, store: memStore().store, now: () => NOW, newId: () => 'x' });
    await rejectsCancelled(importer.read(bulk(5), { signal: ac.signal }));
    assert.deepEqual(calls, ['parse']);
  });
  test('an abort between itemInfo chunks rejects cancelled before the next chunk', async () => {
    const engine = createFakeEngine(); const ac = new AbortController(); let infoCalls = 0;
    const many = Array.from({ length: 1100 }, (_, i) => ({
      name: `F${i}`, fit: { hullTypeId: 10_000 + i, modules: [], drones: [], cargo: [], implants: [] }, comments: [], unresolved: [], warnings: [], line: i + 1, hash: `h${i}`, hashVersion: 1, designKey: `d${i}`,
    }));
    const stub = { ...engine, parse: async () => ({ fits: many }), itemInfo: async (ids: number[]) => { infoCalls++; ac.abort(); return engine.itemInfo(ids.slice(0, 0)); } };
    const importer = createImporter({ engine: stub, store: memStore().store, now: () => NOW, newId: () => 'x' });
    await rejectsCancelled(importer.read('[Rifter, A]\n', { signal: ac.signal }));
    assert.equal(infoCalls, 1);
  });
  test('a signal that is already aborted makes no engine call at all; without a signal read is unchanged', async () => {
    const r = rig(); const ac = new AbortController(); ac.abort();
    await rejectsCancelled(r.importer.read(bulk(2), { signal: ac.signal }));
    assert.equal(r.parses(), 0);
    assert.ok((await r.importer.read(bulk(2))).ok);
  });
});

describe('read: meta follows the header line, not the index (FM-I2)', () => {
  const text = '[Title]\n// author: A\n[Rifter, X]\n1MN Afterburner II\n// author: B\n[Hawk, Y\nHeat Sink II\n';
  test('a title line above the first fit does not shift the authors', async () => {
    const r = rig(); const plan = await readOk(r, text);
    assert.deepEqual(plan.fits.map((f) => [f.name, f.author]), [['X', 'A'], ['Y', 'B']]);
  });
  test('a fit the scanner has no block for gets no meta, and a block with no fit does not shift the next one', async () => {
    const engine = createFakeEngine();
    const fits = (await engine.parse(text)).fits;
    const stub = (list: typeof fits) => createImporter({ engine: { ...engine, parse: async () => ({ fits: list }) }, store: memStore().store, now: () => NOW, newId: () => 'x' });
    const noLine = await stub([{ ...fits[0]!, line: 99 }, fits[1]!]).read(text);
    assert.ok(noLine.ok); assert.deepEqual(noLine.plan.fits.map((f) => f.author), [undefined, 'B']);
    const onlyHawk = await stub([fits[1]!]).read(text);
    assert.ok(onlyHawk.ok); assert.deepEqual(onlyHawk.plan.fits.map((f) => f.author), ['B']);
  });
});

describe('read: IM-4 and IM-7', () => {
  test('IM-4: over 1 MiB (UTF-8 bytes) is refused before the engine sees it; exactly 1 MiB is read', async () => {
    const r = rig();
    const res = await r.importer.read('a'.repeat(1048577));
    assert.deepEqual(res, { ok: false, id: 'fm.im.4', message: t('fm.im.4') }); assert.equal(r.parses(), 0);
    const multibyte = await r.importer.read('é'.repeat(524289));      // 1 048 578 bytes
    assert.equal(multibyte.ok, false); assert.equal((multibyte as { id: string }).id, 'fm.im.4');
    const edge = await r.importer.read('a'.repeat(1048576));
    assert.deepEqual(edge, { ok: false, id: 'fm.im.7', message: t('fm.im.7') });
  });
  test('IM-7: text with no fit, an empty text, and blanks', async () => {
    const r = rig();
    for (const text of [eft('broken.txt'), '', '  \n\n']) assert.deepEqual(await r.importer.read(text), { ok: false, id: 'fm.im.7', message: t('fm.im.7') });
  });
});

// ---- target rules ---------------------------------------------------------------------------------------------------------------------

describe('target (IM-9)', () => {
  test('Corporation and Alliance need a label of 1 to 60 characters', () => {
    for (const kind of ['corporation', 'alliance'] as const) {
      assert.deepEqual(validateTarget({ kind }), { ok: false, reason: 'required' });
      assert.deepEqual(validateTarget({ kind, label: '' }), { ok: false, reason: 'required' });
      assert.deepEqual(validateTarget({ kind, label: '   ' }), { ok: false, reason: 'required' });
      assert.deepEqual(validateTarget({ kind, label: 'x'.repeat(61) }), { ok: false, reason: 'too_long' });
      assert.deepEqual(validateTarget({ kind, label: 'x'.repeat(60) }), { ok: true, label: 'x'.repeat(60) });
      assert.deepEqual(validateTarget({ kind, label: 'x' }), { ok: true, label: 'x' });
      assert.deepEqual(validateTarget({ kind, label: '  Shield fits  ' }), { ok: true, label: 'Shield fits' });
    }
  });
  test('Local takes a label or none', () => {
    assert.deepEqual(validateTarget({ kind: 'local' }), { ok: true, label: null });
    assert.deepEqual(validateTarget({ kind: 'local', label: '  ' }), { ok: true, label: null });
    assert.deepEqual(validateTarget({ kind: 'local', label: 'My set' }), { ok: true, label: 'My set' });
    assert.deepEqual(validateTarget({ kind: 'local', label: 'x'.repeat(61) }), { ok: false, reason: 'too_long' });
  });
  test('run refuses an invalid target and touches nothing', async () => {
    const r = rig(); const plan = await readOk(r, eft('single-rifter.eft'));
    assert.deepEqual(await r.importer.run(plan, { kind: 'corporation' }, {}), { status: 'invalid', reason: 'required' });
    assert.deepEqual(r.mem.log.putSizes, []); assert.equal(r.mem.cols.size, 0);
  });
});

// ---- run: rows, collections, done ------------------------------------------------------------------------------------------------------------

describe('run: into a collection', () => {
  test('Corporation with a label: 40 rows owned by nobody, one collection, file refs, meta in the provenance, IM-12', async () => {
    const r = rig(); const plan = await readOk(r, eft('doctrine-40.eft'));
    const res = await r.importer.run(plan, { kind: 'corporation', label: '  Shield doctrines ' }, {});
    assert.equal(res.status, 'done'); if (res.status !== 'done') return;
    assert.deepEqual([res.added, res.linked, res.total], [40, 0, 40]);
    assert.equal(res.message, t('fm.im.12', { n: 40, place: 'Shield doctrines' })); assert.equal(res.action, 'fm.im.12.act.open'); assert.equal(res.place, 'Shield doctrines');
    assert.ok(res.collectionId);
    const col = r.mem.cols.get(res.collectionId!)!;
    assert.deepEqual(col, { id: res.collectionId, root: 'corporation', label: 'Shield doctrines', importedAt: NOW, doctrines: ['Shield Caracal', 'Armor Thorax', 'Kite Stabber', 'Drone Vexor'] });
    assert.deepEqual(r.mem.log.putSizes, [40]);
    const all = [...r.mem.items.values()];
    assert.equal(all.length, 40); assert.ok(all.every((x) => x.owner === null && x.row.kind === 'fit' && x.row.root === 'corporation' && x.row.ownerKey === `coll:${res.collectionId}`));
    const first = all.find((x) => x.row.name === 'Shield Caracal v1')!;
    const ref: SourceRef = { kind: 'file', collectionId: res.collectionId!, block: 1 };
    assert.deepEqual(first.row.provenance, { source: 'file', ref, importedAt: NOW, doctrine: 'Shield Caracal', role: 'DPS', author: 'Fixture Fleet Author',
      sourceName: 'https://example.invalid/doctrine/shield-caracal', sourceUrl: 'https://example.invalid/doctrine/shield-caracal' });
    assert.equal(first.row.hullName, 'Caracal'); assert.equal(first.row.hullClass, 'Cruiser'); assert.equal(first.row.hullTypeId, first.body.fit.hullTypeId);
    assert.equal(first.row.hash, plan.fits[0]!.hash); assert.equal(first.row.designKey, plan.fits[0]!.designKey); assert.equal(first.row.hashVersion, plan.fits[0]!.hashVersion);
    assert.equal(first.body.description, '');
    const withComment = all.find((x) => x.row.name === 'Kite Stabber v2')!; assert.deepEqual(withComment.body.comments, ['// note: keep an eye on cap']);
    const withLine = all.find((x) => x.row.name === 'Shield Caracal v4')!; assert.deepEqual(withLine.body.unresolved, [{ line: 'Imaginary Module X' }]);
    assert.equal(all.find((x) => x.row.name === 'Shield Caracal v2')!.row.provenance.role, undefined);
  });
  test('Alliance and a labelled Local import use their own root', async () => {
    const r = rig(); const plan = await readOk(r, eft('single-rifter.eft'));
    const a = await r.importer.run(plan, { kind: 'alliance', label: 'Alliance set' }, {});
    const l = await r.importer.run(plan, { kind: 'local', label: 'My set' }, {});
    assert.ok(a.status === 'done' && l.status === 'done');
    assert.deepEqual([...r.mem.cols.values()].map((c) => c.root).sort(), ['alliance', 'local']);
    assert.deepEqual([...r.mem.items.values()].map((x) => x.row.root).sort(), ['alliance', 'local']);
  });
});

describe('run: into Local without a label', () => {
  test('rows in Local, paste refs, no collection; importing the same text again links instead of copying', async () => {
    const r = rig(); const plan = await readOk(r, eft('doctrine-40.eft'));
    const res = await r.importer.run(plan, { kind: 'local' }, {});
    assert.ok(res.status === 'done' && res.collectionId === null); if (res.status !== 'done') return;
    assert.equal(res.place, t('fm.im.9.local')); assert.equal(res.message, t('fm.im.12', { n: 40, place: t('fm.im.9.local') }));
    assert.equal(r.mem.cols.size, 0);
    const x = [...r.mem.items.values()][0]!;
    assert.equal(x.row.root, 'local'); assert.equal(x.row.ownerKey, 'local'); assert.equal(x.row.folderId, null);
    assert.equal(x.row.provenance.source, 'paste'); assert.deepEqual(x.row.provenance.ref, { kind: 'paste', hash: x.row.hash }); assert.equal(x.row.provenance.importedAt, NOW);
    const again = await r.importer.run(await readOk(r, eft('doctrine-40.eft')), { kind: 'local' }, {});
    assert.ok(again.status === 'done'); if (again.status !== 'done') return;
    assert.deepEqual([again.added, again.linked, again.total], [0, 40, 40]); assert.equal(r.mem.items.size, 40);
  });
  test('IM-8: the preview counts what the library already holds, linked and not copied', async () => {
    const r = rig();
    await r.importer.run(await readOk(r, eft('doctrine-40.eft')), { kind: 'local' }, {});
    const plan = await readOk(r, eft('doctrine-40-reimport.eft'));
    assert.equal(plan.fits.length, 42);
    assert.equal(plan.alreadyInLibrary, 35, '40 - 2 removed - 3 changed = 35 designs already there');
    assert.equal(plan.linkedNote, t('fm.im.8.linked', { k: 35 }));
    assert.equal(plan.summary, importSummary(42, 4, 3));
  });
});

// ---- chunks, progress, cancel ---------------------------------------------------------------------------------------------------

describe('chunked put (IM-10, IM-13)', () => {
  test('250 fits go in chunks of 100, 100 and 50, with progress after each committed chunk', async () => {
    assert.equal(IMPORT_CHUNK, 100);
    const r = rig(); const plan = await readOk(r, bulk(250)); const seen: Array<{ done: number; total: number; text: string }> = [];
    const res = await r.importer.run(plan, { kind: 'local' }, { onProgress: (p) => seen.push(p) });
    assert.deepEqual(r.mem.log.putSizes, [100, 100, 50]);
    assert.deepEqual(seen, [100, 200, 250].map((done) => ({ done, total: 250, text: t('fm.im.10', { done, total: 250 }) })));
    assert.ok(res.status === 'done'); if (res.status !== 'done') return;
    assert.deepEqual([res.added, res.linked, res.total], [250, 0, 250]); assert.equal(r.mem.items.size, 250);
  });
  test('cancel between chunks: the next chunk never starts and the committed one is removed', async () => {
    const r = rig(); const plan = await readOk(r, bulk(250)); const ac = new AbortController();
    const res = await r.importer.run(plan, { kind: 'corporation', label: 'Big' }, { signal: ac.signal, onProgress: (p) => { if (p.done === 100) ac.abort(); } });
    assert.deepEqual(res, { status: 'cancelled', message: t('fm.im.13') });
    assert.deepEqual(r.mem.log.putSizes, [100]); assert.equal(r.mem.items.size, 0); assert.equal(r.mem.cols.size, 0, 'no empty collection is left behind');
  });
  test('cancel while a chunk is in flight and that chunk commits anyway: it is removed too', async () => {
    const ac = new AbortController();
    const r = rig({ beforePut: (call) => { if (call === 1) ac.abort(); } });
    const res = await r.importer.run(await readOk(r, bulk(250)), { kind: 'local' }, { signal: ac.signal });
    assert.deepEqual(res, { status: 'cancelled', message: t('fm.im.13') });
    assert.deepEqual(r.mem.log.putSizes, [100, 100], 'the third chunk never starts'); assert.equal(r.mem.items.size, 0);
    assert.equal(r.mem.log.removed.flat().length, 200, 'exactly the committed rows were removed');
  });
  test('cancel while a chunk is in flight and the store rolls that chunk back: the committed chunks are removed', async () => {
    const ac = new AbortController();
    const r = rig({ beforePut: (call) => { if (call === 1) { ac.abort(); throw Object.assign(new Error('rolled back'), { code: 'unavailable' }); } } });
    const res = await r.importer.run(await readOk(r, bulk(250)), { kind: 'local' }, { signal: ac.signal });
    assert.equal(res.status, 'cancelled'); assert.equal(r.mem.items.size, 0); assert.equal(r.mem.log.removed.flat().length, 100);
  });
  test('the collection row is saved before the first fit, so no fit ever sits without its collection (F5)', async () => {
    const seen: number[] = [];
    const r = rig({ beforePut: () => { seen.push(r.mem.cols.size); } });
    const res = await r.importer.run(await readOk(r, bulk(250)), { kind: 'corporation', label: 'Big' }, {});
    assert.equal(res.status, 'done'); assert.deepEqual(seen, [1, 1, 1]);
    assert.deepEqual([...r.mem.cols.values()].map((c) => c.label), ['Big']);
  });
  test('a rollback whose remove fails once is retried, and the collection row goes last (F5)', async () => {
    const ac = new AbortController(); const r = rig(); const store = r.mem.store as any; const order: string[] = [];
    const remove = store.remove.bind(store); let failed = false;
    store.remove = async (ids: string[]) => { if (!failed) { failed = true; throw Object.assign(new Error('gone'), { code: 'unavailable' }); } order.push('fits'); return remove(ids); };
    const colRemove = store.collections.remove.bind(store.collections); store.collections.remove = async (id: string) => { order.push('collection'); return colRemove(id); };
    const res = await r.importer.run(await readOk(r, bulk(250)), { kind: 'corporation', label: 'Big' }, { signal: ac.signal, onProgress: (p) => { if (p.done === 100) ac.abort(); } });
    assert.equal(res.status, 'cancelled'); assert.equal(r.mem.items.size, 0); assert.equal(r.mem.cols.size, 0); assert.deepEqual(order, ['fits', 'collection']);
  });
  test('a rollback that cannot remove the fits keeps the collection row: no fit without its collection, and the result is failed (F5)', async () => {
    const ac = new AbortController(); const r = rig(); const store = r.mem.store as any;
    store.remove = async () => { throw Object.assign(new Error('gone'), { code: 'unavailable' }); };
    const res = await r.importer.run(await readOk(r, bulk(250)), { kind: 'corporation', label: 'Big' }, { signal: ac.signal, onProgress: (p) => { if (p.done === 100) ac.abort(); } });
    assert.equal(res.status, 'failed'); assert.equal((res as { error: { code: string } }).error.code, 'unavailable');
    assert.equal(r.mem.items.size, 100); assert.equal(r.mem.cols.size, 1);
  });
  test('cancel before the first chunk adds nothing and writes nothing', async () => {
    const r = rig(); const ac = new AbortController(); ac.abort();
    const res = await r.importer.run(await readOk(r, bulk(5)), { kind: 'local' }, { signal: ac.signal });
    assert.equal(res.status, 'cancelled'); assert.deepEqual(r.mem.log.putSizes, []); assert.equal(r.mem.items.size, 0);
  });
  test('a put that fails (StoreError full) removes the committed chunks and reports failed', async () => {
    const r = rig({ beforePut: (call) => { if (call === 1) throw Object.assign(new Error('full'), { code: 'full' }); } });
    const res = await r.importer.run(await readOk(r, bulk(250)), { kind: 'alliance', label: 'A' }, {});
    assert.equal(res.status, 'failed'); assert.equal((res as { error: { code: string } }).error.code, 'full');
    assert.equal(r.mem.items.size, 0); assert.equal(r.mem.cols.size, 0);
  });
});

// ---- re-import ----------------------------------------------------------------------------------------------------------------------

describe('re-import into a collection (IM-11)', () => {
  async function world(opts?: Parameters<typeof rig>[0]) {
    const r = rig(opts); const res = await r.importer.run(await readOk(r, eft('doctrine-40.eft')), { kind: 'corporation', label: 'Corp doctrines' }, {});
    assert.ok(res.status === 'done'); const id = res.collectionId!;
    const draftOf = async (name: string, hashTag: string) => {
      const src = r.mem.rowsOf(name)[0]!; const d = editAsDraft({ row: src.row, body: src.body }, NOW);
      await r.mem.store.put([{ row: { ...d.row, hash: `h-draft-${hashTag}`, designKey: `d-draft-${hashTag}` }, body: d.body, owner: null }]);
      return d.row.id;
    };
    const drafts = { changed: await draftOf('Shield Caracal v2', 'a'), removed: await draftOf('Armor Thorax v10', 'b'), kept: await draftOf('Shield Caracal v3', 'c') };
    const local = (await r.mem.store.put([{ row: { id: 'plain', root: 'local', ownerKey: 'local', folderId: null, name: 'Own draft', hullTypeId: 587, hullName: 'Rifter', hullClass: 'Frigate', tags: [], hash: 'h-plain', hashVersion: 0, designKey: 'd-plain',
      kind: 'draft', badges: [], provenance: { source: 'local', ref: { kind: 'local', id: 'plain' } }, createdAt: NOW, updatedAt: NOW }, body: { id: 'plain', name: 'Own draft', description: '', fit: r.mem.rowsOf('Shield Caracal v3')[0]!.body.fit, unresolved: [], comments: [], derivedFrom: null, reason: 'new', baseChanged: false } as Draft, owner: null }]), 'plain');
    return { r, id, drafts, local, plan2: await readOk(r, eft('doctrine-40-reimport.eft')) };
  }
  test('diff counts added, removed, changed and unchanged by (block name, designKey) and writes nothing', async () => {
    const w = await world(); const before = w.r.mem.log.putSizes.length;
    const d = await w.r.importer.diff(w.id, w.plan2);
    assert.deepEqual([d.added, d.removed, d.changed, d.unchanged], [4, 2, 3, 35]);
    assert.equal(d.message, t('fm.im.11', { collection: 'Corp doctrines', added: 4, removed: 2, changed: 3, unchanged: 35 }));
    assert.equal(w.r.mem.log.putSizes.length, before); assert.equal(w.r.mem.log.removed.length, 0);
  });
  test('the same file again is all unchanged', async () => {
    const w = await world(); const d = await w.r.importer.diff(w.id, await readOk(w.r, eft('doctrine-40.eft')));
    assert.deepEqual([d.added, d.removed, d.changed, d.unchanged], [0, 0, 0, 40]);
  });
  test('Apply changes the collection in place and records the counts', async () => {
    const w = await world(); const idOfV2 = w.r.mem.rowsOf('Shield Caracal v2')[0]!.row.id; const oldHash = w.r.mem.rowsOf('Shield Caracal v2')[0]!.row.hash;
    const res = await w.r.importer.apply(w.id, w.plan2);
    assert.deepEqual([res.added, res.removed, res.changed, res.unchanged, res.markedDrafts], [4, 2, 3, 35, 2]);
    const inCol = (await w.r.mem.store.rows({ collectionId: w.id, limit: 1000 })).rows;
    assert.equal(inCol.length, 42);
    assert.equal(w.r.mem.rowsOf('Armor Thorax v10').filter((x) => x.row.kind === 'fit').length, 0, 'removed');
    assert.equal(w.r.mem.rowsOf('Shield Caracal v11').length, 1, 'added');
    const v2 = w.r.mem.rowsOf('Shield Caracal v2').find((x) => x.row.kind === 'fit')!;
    assert.equal(v2.row.id, idOfV2, 'a changed fit keeps its id'); assert.notEqual(v2.row.hash, oldHash);
    assert.equal(w.r.mem.cols.get(w.id)!.label, 'Corp doctrines');
    assert.deepEqual(w.r.mem.cols.get(w.id)!.lastReimport, { added: 4, removed: 2, changed: 3, unchanged: 35 });
    const again = await w.r.importer.diff(w.id, await readOk(w.r, eft('doctrine-40-reimport.eft')));
    assert.deepEqual([again.added, again.removed, again.changed, again.unchanged], [0, 0, 0, 42], 'applying twice changes nothing');
  });
  test('E: a fit renamed with the same modules is one added and one removed, and Apply keeps it (it shares its hash and its block with the removed row)', async () => {
    const r = rig();
    const two = (second: string) => ['[Rifter, Fit A]', '1MN Afterburner II', '', '[Rifter, ' + second + ']', 'Gyrostabilizer II', ''].join('\n');
    const first = await r.importer.run(await readOk(r, two('Fit B')), { kind: 'corporation', label: 'Corp doctrines' }, {});
    assert.ok(first.status === 'done'); const id = first.collectionId!;
    const plan2 = await readOk(r, two('Fit C'));
    const d = await r.importer.diff(id, plan2);
    assert.deepEqual([d.added, d.removed, d.changed, d.unchanged], [1, 1, 0, 1]);
    await r.importer.apply(id, plan2);
    const names = (await r.mem.store.rows({ collectionId: id, limit: 100 })).rows.map((x) => x.name).sort();
    assert.deepEqual(names, ['Fit A', 'Fit C'], 'the renamed fit is in the collection after Apply');
  });
  test('FM-M2: a store failure on the replaced put takes the added rows back and leaves the collection row unchanged', async () => {
    let failAt = -1; const r = rig({ beforePut: (call) => { if (call === failAt) throw Object.assign(new Error('full'), { code: 'full' }); } });
    const first = await r.importer.run(await readOk(r, eft('doctrine-40.eft')), { kind: 'corporation', label: 'Corp doctrines' }, {});
    assert.equal(first.status, 'done'); const id = (first as any).collectionId as string;
    const plan2 = await readOk(r, eft('doctrine-40-reimport.eft'));
    const ids = () => [...r.mem.items.keys()].sort(); const rowsBefore = ids(); const colBefore = JSON.stringify(r.mem.cols.get(id));
    failAt = r.mem.log.putSizes.length + 1;               // calls are 0-based: the next one puts the added rows, the one after the replaced ones
    await assert.rejects(r.importer.apply(id, plan2), (e: any) => e.code === 'full');
    assert.deepEqual(ids(), rowsBefore, 'the added rows are removed again');
    assert.equal(JSON.stringify(r.mem.cols.get(id)), colBefore);
  });
  test('FM-M2 (Opus review): a failure in markDrafts, after the removes went through, keeps the added rows', async () => {
    let failAt = -1; const w = await world({ beforePut: (call) => { if (call === failAt) throw Object.assign(new Error('full'), { code: 'full' }); } });
    const addedBefore = w.r.mem.rowsOf('Shield Caracal v11').length;
    failAt = w.r.mem.log.putSizes.length + 2;             // 0-based: the added rows, the replaced ones, then the draft marks
    await assert.rejects(w.r.importer.apply(w.id, w.plan2), (e: any) => e.code === 'full');
    assert.equal(addedBefore, 0);
    assert.equal(w.r.mem.rowsOf('Shield Caracal v11').length, 1, 'the added rows stay');
    assert.equal(w.r.mem.rowsOf('Armor Thorax v10').filter((x) => x.row.kind === 'fit').length, 0, 'the removes stay');
  });
  test('drafts made from removed or changed fits show Base changed; the others stay as they were', async () => {
    const w = await world(); await w.r.importer.apply(w.id, w.plan2);
    const state = async (id: string) => ({ body: (await w.r.mem.store.body(id)) as Draft, row: w.r.mem.items.get(id)!.row });
    for (const id of [w.drafts.changed, w.drafts.removed]) {
      const s = await state(id);
      assert.equal(s.body.baseChanged, true); assert.ok(s.row.badges.some((b) => b.kind === 'baseChanged' && b.text === t('fm.bd.baseChanged')));
      assert.equal(s.row.kind, 'draft', 'the draft stays');
    }
    for (const id of [w.drafts.kept, w.local]) { const s = await state(id); assert.equal(s.body.baseChanged, false); assert.ok(!s.row.badges.some((b) => b.kind === 'baseChanged')); }
  });
});

// ---- the preview and the store agree; a second import of one file changes nothing ---------------------------------------------

describe('L3 review #9: idempotent file import per root; IM-8 counts what the run links', () => {
  const ten = bulk(10);
  test('review 3: a run that links a pasted fit names the existing row to show; a mixed run names the existing row and the new one; a repeated file names its first row', async () => {
    const r = rig();
    const a = await r.importer.run(await readOk(r, bulk(1)), { kind: 'local' }, {});
    assert.ok(a.status === 'done'); if (a.status !== 'done') return;
    assert.equal(a.ids.length, 1);
    // Catches: ids [] for any run with a linked entry, so a paste of a fit already in the library showed nothing.
    const again = await r.importer.run(await readOk(r, bulk(1)), { kind: 'local' }, {});
    assert.ok(again.status === 'done'); if (again.status !== 'done') return;
    assert.deepEqual([again.added, again.linked], [0, 1]);
    assert.deepEqual(again.ids, a.ids, 'the existing row');
    const mixed = await r.importer.run(await readOk(r, bulk(2)), { kind: 'local' }, {});
    assert.ok(mixed.status === 'done'); if (mixed.status !== 'done') return;
    assert.deepEqual([mixed.added, mixed.linked], [1, 1]);
    assert.equal(mixed.ids.length, 2); assert.equal(mixed.ids[0], a.ids[0], 'file order: the linked fit first');
    assert.ok(mixed.ids.every((id) => r.mem.items.has(id)), 'every id is a stored row');
    const f1 = await r.importer.run(await readOk(r, bulk(3)), { kind: 'corporation', label: 'Set R' }, {});
    assert.ok(f1.status === 'done'); if (f1.status !== 'done') return;
    const f2 = await r.importer.run(await readOk(r, bulk(3)), { kind: 'corporation', label: 'Set R' }, {});
    assert.ok(f2.status === 'done'); if (f2.status !== 'done') return;
    assert.equal(f2.ids.length, 1); assert.ok(r.mem.items.has(f2.ids[0]!), 'a stored row of that collection');
  });
  test('the same file imported twice into one root: no second collection, no second copy, everything linked', async () => {
    const r = rig();
    const first = await r.importer.run(await readOk(r, ten), { kind: 'corporation', label: 'Set A' }, {});
    assert.ok(first.status === 'done'); if (first.status !== 'done') return;
    const plan = await readOk(r, ten);
    assert.equal(plan.alreadyInLibrary, 10, 'the preview promises 10 links ...');
    assert.deepEqual(plan.linkedRoots, ['corporation']);
    const again = await r.importer.run(plan, { kind: 'corporation', label: 'Set A' }, {});
    assert.ok(again.status === 'done'); if (again.status !== 'done') return;
    assert.deepEqual([again.added, again.linked, again.total], [0, 10, 10], '... and the run keeps it');
    assert.equal(again.collectionId, first.collectionId); assert.equal(again.place, 'Set A');
    assert.equal(r.mem.cols.size, 1); assert.equal(r.mem.items.size, 10);
  });
  test('KI-12: the same file again into Local, after one of its fits was moved into a folder, is still the same import (the count leaves the moved fit out)', async () => {
    const r = rig();
    const first = await r.importer.run(await readOk(r, ten), { kind: 'local', label: 'Set L' }, {});
    assert.ok(first.status === 'done'); if (first.status !== 'done') return;
    const one = [...r.mem.items.values()][0]!; one.row = { ...one.row, folderId: 'f1' };
    const again = await r.importer.run(await readOk(r, ten), { kind: 'local', label: 'Set L' }, {});
    assert.ok(again.status === 'done'); if (again.status !== 'done') return;
    assert.equal(again.collectionId, first.collectionId); assert.equal(r.mem.cols.size, 1); assert.equal(r.mem.items.size, 10);
  });
  test('another label for the same content in the same root is the same import', async () => {
    const r = rig();
    const first = await r.importer.run(await readOk(r, ten), { kind: 'alliance', label: 'Set A' }, {});
    const again = await r.importer.run(await readOk(r, ten), { kind: 'alliance', label: 'Renamed' }, {});
    assert.ok(first.status === 'done' && again.status === 'done'); if (first.status !== 'done' || again.status !== 'done') return;
    assert.equal(again.collectionId, first.collectionId); assert.equal(r.mem.cols.size, 1); assert.equal(r.mem.items.size, 10);
    assert.equal(again.place, 'Set A', 'the message names the collection the fits are in');
  });
  test('the same design into a different root stays a separate copy (Also in N); the preview names the root where it links', async () => {
    const r = rig();
    await r.importer.run(await readOk(r, ten), { kind: 'corporation', label: 'Set A' }, {});
    const plan = await readOk(r, ten);
    assert.deepEqual(plan.linkedRoots, ['corporation']);
    const other = await r.importer.run(plan, { kind: 'alliance', label: 'Set B' }, {});
    assert.ok(other.status === 'done'); if (other.status !== 'done') return;
    assert.deepEqual([other.added, other.linked], [10, 0]); assert.equal(r.mem.cols.size, 2); assert.equal(r.mem.items.size, 20);
  });
  test('a file that holds only some of a collection is a new collection and the preview does not call its fits linked', async () => {
    const r = rig();
    await r.importer.run(await readOk(r, ten), { kind: 'corporation', label: 'Set A' }, {});
    const subset = bulk(3);
    const plan = await readOk(r, subset);
    assert.equal(plan.alreadyInLibrary, 0); assert.equal(plan.linkedNote, null); assert.deepEqual(plan.linkedRoots, []);
    const res = await r.importer.run(plan, { kind: 'corporation', label: 'Set C' }, {});
    assert.ok(res.status === 'done'); if (res.status !== 'done') return;
    assert.deepEqual([res.added, res.linked], [3, 0]);
  });
  test('Local without a label: the preview counts the fits the paste key links, not every design in the library', async () => {
    const r = rig();
    await r.importer.run(await readOk(r, ten), { kind: 'corporation', label: 'Set A' }, {});   // same designs, but not pasted into Local
    assert.equal((await readOk(r, ten)).alreadyInLibrary, 10, 'whole file is in the corporation collection');
    const r2 = rig();
    await r2.importer.run(await readOk(r2, ten), { kind: 'local' }, {});
    const plan = await readOk(r2, ten);
    assert.equal(plan.alreadyInLibrary, 10); assert.deepEqual(plan.linkedRoots, ['local']);
    const res = await r2.importer.run(plan, { kind: 'local' }, {});
    assert.ok(res.status === 'done' && res.linked === 10 && res.added === 0);
  });
});

test('IM-8 summary: plural forms, and no "in 0 doctrines" or "0 lines" part (H)', () => {
  assert.equal(importSummary(16, 0, 0), '16 fits.');
  assert.equal(importSummary(1, 0, 0), '1 fit.');
  assert.equal(importSummary(2, 1, 0), '2 fits in 1 doctrine.');
  assert.equal(importSummary(40, 4, 3), '40 fits in 4 doctrines. 3 lines could not be read.');
  assert.equal(importSummary(1, 1, 1), '1 fit in 1 doctrine. 1 line could not be read.');
});

// ---- re-import keeps a Local collection fit the player moved into a folder; the prefilter counts only for Local -------------------

describe('KI-12: re-import and fits moved into a folder', () => {
  async function localSet() {
    const r = rig();
    const first = await r.importer.run(await readOk(r, bulk(10)), { kind: 'local', label: 'Set L' }, {});
    assert.ok(first.status === 'done' && first.collectionId !== null); if (first.status !== 'done' || first.collectionId === null) throw new Error('run');
    return { r, id: first.collectionId };
  }
  test('Apply cuts loose a Local fit moved into a folder whose block is gone (id, folder, tags and body stay) and leaves it out of the removed count', async () => {
    const { r, id } = await localSet();
    const moved = r.mem.rowsOf('Bulk 10')[0]!; moved.row = { ...moved.row, folderId: 'f1', tags: ['mine'] }; const body = moved.body;
    const gone = r.mem.rowsOf('Bulk 9')[0]!.row.id;
    const d = editAsDraft({ row: moved.row, body: moved.body }, NOW);   // a draft of the moved fit: its base stays in Local unchanged
    await r.mem.store.put([{ row: { ...d.row, hash: 'h-draft-moved', designKey: 'd-draft-moved' }, body: d.body, owner: null }]);
    const preview = await r.importer.diff(id, await readOk(r, bulk(8)));
    assert.deepEqual([preview.added, preview.removed, preview.changed, preview.unchanged], [0, 1, 0, 8], 'the preview leaves the moved fit out of removed, as Apply does');
    assert.equal(preview.message, t('fm.im.11', { collection: 'Set L', added: 0, removed: 1, changed: 0, unchanged: 8 }));
    const res = await r.importer.apply(id, await readOk(r, bulk(8)));
    assert.deepEqual([res.added, res.removed, res.changed, res.unchanged], [0, 1, 0, 8]);
    assert.equal(res.removed, preview.removed, 'Apply removes what the preview said');
    assert.equal(((await r.mem.store.body(d.row.id)) as Draft).baseChanged, false, 'a draft of the moved fit gets no Base changed');
    assert.ok(!r.mem.items.get(d.row.id)!.row.badges.some((b) => b.kind === 'baseChanged'));
    assert.equal(r.mem.items.has(gone), false, 'a removed fit without a folder is deleted');
    const kept = r.mem.items.get(moved.row.id);
    assert.ok(kept, 'the moved fit is kept');
    assert.equal(kept.row.folderId, 'f1'); assert.deepEqual(kept.row.tags, ['mine']); assert.equal(kept.body, body);
    assert.equal(kept.row.provenance.ref.kind, 'local'); assert.equal(kept.row.ownerKey, 'local');
    assert.deepEqual(r.mem.cols.get(id)!.lastReimport, { added: 0, removed: 1, changed: 0, unchanged: 8 });
    assert.equal((await r.mem.store.rows({ collectionId: id, limit: 100 })).rows.length, 8);
    const again = await r.importer.diff(id, await readOk(r, bulk(8)));
    assert.deepEqual([again.added, again.removed, again.changed, again.unchanged], [0, 0, 0, 8], 'the moved fit is no longer in the collection');
  });
  test('a Local collection fit whose folderId is empty or missing is not in a folder: a re-import without its block deletes it and counts it in removed', async () => {
    for (const folderId of ['', undefined]) {
      const { r, id } = await localSet();
      const blank = r.mem.rowsOf('Bulk 10')[0]!; blank.row = { ...blank.row, folderId: folderId as unknown as string | null };
      const preview = await r.importer.diff(id, await readOk(r, bulk(9)));
      assert.deepEqual([preview.added, preview.removed, preview.changed, preview.unchanged], [0, 1, 0, 9], `preview, folderId ${JSON.stringify(folderId)}`);
      const res = await r.importer.apply(id, await readOk(r, bulk(9)));
      assert.deepEqual([res.added, res.removed, res.changed, res.unchanged], [0, 1, 0, 9], `apply, folderId ${JSON.stringify(folderId)}`);
      assert.equal(r.mem.items.has(blank.row.id), false, 'it is deleted, not left in the collection');
      assert.deepEqual(r.mem.log.detached, [], 'nothing is cut loose');
    }
  });
  test('a fit moved into a folder and renamed in the file (same hash, same block) is overwritten in place, kept with its folder, and counted as added only (preview and Apply agree)', async () => {
    const { r, id } = await localSet();
    const moved = r.mem.rowsOf('Bulk 10')[0]!; moved.row = { ...moved.row, folderId: 'f1' };
    const text = bulk(9) + '\n[Rifter, Renamed 10]\nGyrostabilizer II\n\nNanite Repair Paste x10\n';
    const preview = await r.importer.diff(id, await readOk(r, text));
    assert.deepEqual([preview.added, preview.removed, preview.changed, preview.unchanged], [1, 0, 0, 9]);
    const res = await r.importer.apply(id, await readOk(r, text));
    assert.deepEqual([res.added, res.removed, res.changed, res.unchanged], [1, 0, 0, 9], 'Apply counts removed as the preview does');
    const kept = r.mem.items.get(moved.row.id);
    assert.ok(kept, 'the row is kept (written over in place)');
    assert.equal(kept.row.folderId, 'f1'); assert.equal(kept.row.name, 'Renamed 10');
    assert.equal(r.mem.items.size, 10);
  });
  test('a draft of an unmoved fit renamed in the file (same hash) gets no Base changed', async () => {
    const { r, id } = await localSet();
    const base = r.mem.rowsOf('Bulk 10')[0]!;
    const d = editAsDraft({ row: base.row, body: base.body }, NOW);
    await r.mem.store.put([{ row: { ...d.row, hash: 'h-draft-renamed', designKey: 'd-draft-renamed' }, body: d.body, owner: null }]);
    const text = bulk(9) + '\n[Rifter, Renamed 10]\nGyrostabilizer II\n\nNanite Repair Paste x10\n';
    const res = await r.importer.apply(id, await readOk(r, text));
    assert.deepEqual([res.added, res.removed, res.changed, res.unchanged, res.markedDrafts], [1, 1, 0, 9, 0]);
    assert.equal(((await r.mem.store.body(d.row.id)) as Draft).baseChanged, false);
    assert.ok(!r.mem.items.get(d.row.id)!.row.badges.some((b) => b.kind === 'baseChanged'));
    assert.equal(r.mem.items.get(base.row.id)!.row.name, 'Renamed 10', 'the base row is written over in place');
  });
  test('a detach that fails keeps the added rows and removes nothing (FM-M2 pattern)', async () => {
    const { r, id } = await localSet();
    const moved = r.mem.rowsOf('Bulk 10')[0]!; moved.row = { ...moved.row, folderId: 'f1' };
    const gone = r.mem.rowsOf('Bulk 9')[0]!.row.id;
    (r.mem.store as unknown as { detach: () => Promise<number> }).detach = async () => { throw Object.assign(new Error('full'), { code: 'full' }); };
    const plan2 = await readOk(r, bulk(8) + '\n[Rifter, Extra]\nGyrostabilizer II\n');
    await assert.rejects(r.importer.apply(id, plan2), (e: any) => e.code === 'full');
    assert.equal(r.mem.rowsOf('Extra').length, 1, 'the added rows stay');
    assert.equal(r.mem.log.removed.length, 0, 'nothing is removed'); assert.ok(r.mem.items.has(gone)); assert.ok(r.mem.items.has(moved.row.id));
  });
  test('Apply on a non-Local collection deletes a removed fit even when it carries a folder', async () => {
    const r = rig();
    const first = await r.importer.run(await readOk(r, bulk(3)), { kind: 'corporation', label: 'Set C' }, {});
    assert.ok(first.status === 'done'); if (first.status !== 'done') return;
    const x = r.mem.rowsOf('Bulk 3')[0]!; x.row = { ...x.row, folderId: 'f1' };
    const res = await r.importer.apply(first.collectionId!, await readOk(r, bulk(2)));
    assert.equal(res.removed, 1); assert.equal(r.mem.items.has(x.row.id), false);
  });
  test('the whole-file prefilter skips a non-Local collection whose count differs from the file without a compare', async () => {
    const r = rig();
    const first = await r.importer.run(await readOk(r, bulk(3)), { kind: 'corporation', label: 'Set C' }, {});
    assert.ok(first.status === 'done'); if (first.status !== 'done') return;
    r.mem.log.rowsByCollection.length = 0;
    const res = await r.importer.run(await readOk(r, bulk(10)), { kind: 'corporation', label: 'Set D' }, {});
    assert.ok(res.status === 'done'); if (res.status !== 'done') return;
    assert.notEqual(res.collectionId, first.collectionId);
    assert.ok(!r.mem.log.rowsByCollection.includes(first.collectionId!), 'the 3-fit collection is not read for a 10-fit file');
  });
});
