// Performance bench for the logic layer (Node, fake DOM, fake IndexedDB). NOT part of the normal suite.
//   systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 900 node plugins/fitmanager/scripts/bench.mjs [--out <folder holding build/>] [--runs 5] [--sizes 5000,20000]
// Needs a default build first (node plugins/fitmanager/scripts/build.mjs). Prints one JSON line per measurement plus a markdown table.
// Medians of --runs runs. Numbers marked "fake-idb" come from test/fakeidb.ts, which deep-copies every store at the start of EVERY transaction (an O(rows) test-double cost):
// they are artefacts, not IndexedDB timings. Numbers marked "logic" or "fake-dom" are real costs of this code on this CPU.
import { readFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const root = resolve(arg('--out', join(dirname(fileURLToPath(import.meta.url)), '..')), 'build');
const RUNS = Number(arg('--runs', '5'));
const SIZES = arg('--sizes', '5000,20000').split(',').map(Number);
const imp = (p) => import(join(root, p));

const { syntheticEntries, syntheticRows, treeRig } = await imp('test/bench/perfrig.js');
const { createFakeEngine } = await imp('src/engine/fake.js');
const { createImporter } = await imp('src/logic/importer.js');
const { createIdbStore } = await imp('src/store/idb.js');
const { fakeIdb, installIdbGlobals } = await imp('test/fakeidb.js');
const { fakeFiles, stubEngine } = await imp('test/storefixtures.js');
const { indexRecord, score } = await imp('src/store/localindex.js');
const { tokenise, groupResults } = await imp('src/logic/search.js');
const { buildBackup, parseBackupIndex } = await imp('src/logic/backup.js');
const { buildCompare, statsFromEvaluation } = await imp('src/logic/compare.js');
const { byRole } = await imp('test/fakedom.js');
installIdbGlobals();

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const results = [];
async function measure(name, n, kind, budget, fn) {
  const times = [];
  let extra;
  for (let i = 0; i < RUNS; i++) {
    const t = performance.now();
    extra = await fn(i);
    times.push(performance.now() - t);
  }
  const r = { name, n, kind, medianMs: +median(times).toFixed(2), minMs: +Math.min(...times).toFixed(2), maxMs: +Math.max(...times).toFixed(2), budget, extra };
  results.push(r); console.log(JSON.stringify(r));
}

const EFT = (i) => ['[Rifter, Bench ' + String(i).padStart(4, '0') + ']', ['Gyrostabilizer II', 'Heat Sink II', 'Damage Control II'][i % 3], '',
  ['1MN Afterburner II', '5MN Microwarpdrive II', 'Warp Scrambler II', 'Stasis Webifier II', 'Sensor Booster II'][i % 5], '',
  ['200mm AutoCannon II', '425mm AutoCannon II', '200mm AutoCannon I'][i % 3], '', '', '', 'Nanite Repair Paste x' + (i + 1), ''].join('\n');
const eftText = (n) => Array.from({ length: n }, (_, i) => EFT(i)).join('\n\n');

for (const N of SIZES) {
  const entries = syntheticEntries(N);
  const rows = entries.map((e) => e.row);

  // ---- tree build and virtualised render (fake DOM) ----
  await measure('tree build: init + expand root + expand collection (in-memory store)', N, 'logic', 'unspecified', async () => {
    const r = await treeRig(N); await r.expand('root:corporation'); await r.expand('coll:big'); r.view.destroy();
  });
  {
    const r = await treeRig(N); await r.expand('root:corporation'); await r.expand('coll:big'); r.scrollTo(0);
    const baseNodes = r.doc.created.length;
    const per = [];
    const steps = 200;
    for (let i = 1; i <= steps; i++) {
      const t = performance.now(); r.scrollTo(Math.floor((i / steps) * (N - 15)) * 26); per.push(performance.now() - t);
      if (i % 20 === 0) await r.settle();
    }
    const live = byRole(r.root, 'treeitem').length;
    const worst = Math.max(...per);
    const res = { name: 'tree scroll: per scroll event, 200 steps over the whole list (fake DOM, no layout or paint)', n: N, kind: 'fake-dom', medianMs: +median(per).toFixed(3), minMs: +Math.min(...per).toFixed(3), maxMs: +worst.toFixed(3), budget: '60 fps = 16.7 ms per frame', extra: { rowsAlive: live, nodesCreatedBefore: baseNodes, nodesCreatedAfterScroll: r.doc.created.length } };
    results.push(res); console.log(JSON.stringify(res));
    r.view.destroy();
  }

  // ---- an editor save with a big open collection: the old path reloaded every expanded node (init), the new one swaps the row in place ----
  {
    const r = await treeRig(N); await r.expand('root:corporation'); await r.expand('coll:big');
    const fit = r.model.flatten().find((f) => f.node && f.node.kind === 'fit');
    const edited = (i) => ({ ...fit.node.row, hash: 'h-edit-' + i, designKey: 'd-edit-' + i, updatedAt: new Date(i * 1000).toISOString() });
    await measure('editor save: reload every expanded node (model.init), the path before the fix', N, 'logic', 'unspecified', async () => { await r.model.init(); return r.model.flatten().length; });
    await measure('editor save: update the touched row in place (model.updateRows) + flatten', N, 'logic', 'unspecified', async (i) => {
      const ok = await r.model.updateRows([edited(i)]); return ok ? r.model.flatten().length : 'moved';
    });
    r.view.destroy();
  }

  // ---- local search: the real score() over the index records (logic) ----
  const records = rows.map((r) => indexRecord(r, { unresolved: [] }, null, ['Gyrostabilizer II', '1MN Afterburner II']));
  const queries = ['rifter', 'shield rifter', 'alpha caracal beta', 'tag:pvp kite', 'ship:drake gank'];
  await measure('local search: score() over every index record, 5 queries (logic, no IndexedDB)', N, 'logic', 'first results 100 ms at 20,000', async () => {
    let hits = 0;
    for (const q of queries) { const pq = tokenise(q); for (const rec of records) if (score(pq, rec) > 0) hits++; }
    return hits;
  });
  await measure('local search: tokenise + group 200 hits into result groups (logic)', N, 'logic', 'unspecified', async () => {
    const hits = rows.slice(0, 200).map((row) => ({ row, score: 3, modules: [] }));
    return groupResults(hits).length + tokenise('shield rifter tag:pvp').words.length;
  });

  // ---- dedupe by hash: Map of design keys over the library (logic) ----
  await measure('dedupe by hash: group rows by designKey and count copies (logic)', N, 'logic', 'unspecified', async () => {
    const m = new Map(); for (const r of rows) m.set(r.designKey, (m.get(r.designKey) ?? 0) + 1);
    let dup = 0; for (const c of m.values()) if (c > 1) dup++; return dup;
  });

  // ---- backup serialise and parse (logic; stub engine renders one JSON line per fit) ----
  {
    const items = entries.map((e) => ({ row: e.row, body: e.body, owner: null }));
    const stub = stubEngine();
    let built;
    try {
      await measure('library backup: serialise (buildBackup, stub engine render)', N, 'logic', 'unspecified', async () => { built = await buildBackup(items, { engine: stub, collections: [], folders: [], createdAt: '2026-11-04T00:00:00.000Z' }); return { chunks: built.chunks.length, indexBytes: built.index.text.length }; });
      await measure('library backup: parse index + JSON (parseBackupIndex)', N, 'logic', 'unspecified', async () => parseBackupIndex(built.index.text).entries.length);
    } catch (e) {
      const res = { name: 'library backup: serialise', n: N, kind: 'logic', error: String(e && e.message || e), code: e && e.code }; results.push(res); console.log(JSON.stringify(res));
    }
  }

  // ---- memory: heap with the rows and records alive ----
  if (global.gc) global.gc();
  const mem = process.memoryUsage();
  const res = { name: 'node heap with rows + bodies + index records alive (NOT page memory)', n: N, kind: 'node', heapUsedMB: +(mem.heapUsed / 1048576).toFixed(1), rssMB: +(mem.rss / 1048576).toFixed(1), budget: 'page memory 150 MB at 20,000 (not comparable)' };
  results.push(res); console.log(JSON.stringify(res));
  void records;
}

// ---- import: 40-fit doctrine file and 500 fits, fake engine + fake IDB store (library empty, then with 5,000 rows) ----
const doctrine = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'test', 'fixtures', 'eft', 'doctrine-40.eft'), 'utf8');
async function freshStore() {
  const engine = createFakeEngine();
  const store = createIdbStore({ idb: fakeIdb().factory, files: fakeFiles(), engine }); await store.open();
  return { engine, store };
}
for (const [label, text] of [['40-fit doctrine file', doctrine], ['500 fits', eftText(500)]]) {
  await measure(`import read (parse + designCounts): ${label} (fake engine = formula, not the Go engine; fake-idb for designCounts)`, label === '500 fits' ? 500 : 40, 'fake-engine+fake-idb', '900 fits in 10 s', async () => {
    const { engine, store } = await freshStore(); const im = createImporter({ engine, store, now: () => '2026-11-04T00:00:00.000Z', newId: (() => { let n = 0; return () => `i-${++n}`; })() });
    const r = await im.read(text); return r.ok ? r.plan.fits.length : r.id;
  });
  await measure(`import read + run (writes in chunks of 100): ${label} (fake engine; fake-idb)`, label === '500 fits' ? 500 : 40, 'fake-engine+fake-idb', '900 fits in 10 s', async () => {
    const { engine, store } = await freshStore(); const im = createImporter({ engine, store, now: () => '2026-11-04T00:00:00.000Z', newId: (() => { let n = 0; return () => `i-${++n}`; })() });
    const r = await im.read(text); const run = await im.run(r.plan, { kind: 'corporation', label: 'Bench' }, {}); return run.status === 'done' ? run.added : run.status;
  });
}

// ---- fake-idb round trips on a seeded library (artefact numbers) ----
for (const N of SIZES.filter((n) => n <= 5000)) {
  const { store } = await freshStore();
  const entries = syntheticEntries(N);
  let t = performance.now();
  for (let at = 0; at < N; at += 1000) await store.put(entries.slice(at, at + 1000).map((e) => ({ ...e, names: ['Gyrostabilizer II'] })));
  console.log(JSON.stringify({ name: 'fake-idb seed', n: N, kind: 'fake-idb', ms: Math.round(performance.now() - t) }));
  await measure('fake-idb: index.query 2 words, limit 50', N, 'fake-idb (artefact)', 'first results 100 ms at 20,000', async () => (await store.index.query({ words: ['rifter', 'shield'] }, 50)).length);
  await measure('fake-idb: designCounts of 500 keys', N, 'fake-idb (artefact)', 'unspecified', async () => (await store.designCounts(Array.from({ length: 500 }, (_, i) => `d-${i}`))).size);
  await measure('fake-idb: rows page of 200', N, 'fake-idb (artefact)', 'unspecified', async () => (await store.rows({ root: 'local', limit: 200 })).rows.length);
}

// ---- compare load: 4 evaluations (fake engine) and the compare table ----
{
  const engine = createFakeEngine();
  const fits = syntheticEntries(4).map((e) => e.body.fit);
  await measure('compare load: evaluate 4 fits (fake engine, formula) + buildCompare', 4, 'fake-engine', 'unspecified (evaluate 150 ms each with the real engine)', async () => {
    const cols = [];
    for (const [i, f] of fits.entries()) { const ev = await engine.evaluate(f, { kind: 'allV' }); cols.push({ id: `c${i}`, name: `c${i}`, valid: true, stats: statsFromEvaluation(ev) }); }
    return buildCompare(cols).rows?.length ?? 0;
  });
}

console.log('\n| measurement | n | kind | median ms | min | max | budget |\n|---|---|---|---|---|---|---|');
for (const r of results) if (r.medianMs !== undefined) console.log(`| ${r.name} | ${r.n} | ${r.kind} | ${r.medianMs} | ${r.minMs} | ${r.maxMs} | ${r.budget} |`);
console.log(`\nmachine: ${cpus()[0].model} x${cpus().length}, ${(totalmem() / 2 ** 30).toFixed(0)} GB RAM, node ${process.version}, ${process.platform}; runs=${RUNS}`);
