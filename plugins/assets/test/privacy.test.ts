// The privacy proofs.
//   bundle   the built bundle (dist/dev.evecyno.assets/**, made by scripts/build.mjs) has no way to the network: no fetch, XMLHttpRequest, WebSocket,
//       EventSource, sendBeacon, no `dataapi`, no remote URL, no module loaded from outside the bundle.
//   tables   every table of every schema version is in exactly one of OWNED_TABLES and LOCAL_TABLES; the owner column and the host's registry agree.
//   cells    after the first sync and saved filters and scopes that name both characters, no local cell holds a character id, a character name,
//       an item id or an item name.
//   console  the service part is in service-owned.test.ts (one line per call, checked there); here only the console during a first sync and a removal.
//   restore  a restored backup that holds a removed character: nothing of it survives the host's drop, the migration and the guard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LOCAL_TABLES, OWNED_TABLES, migrations } from '../src/store/schema.js';
import { openStore } from '../src/store/store.js';
import { CHECK_INTERVAL_MS, createRemovalGuard } from '../src/sync/characters.js';
import { FakeCharacters } from './fakes/characters.js';
import { FakeClock } from './fakes/clock.js';
import { FakeDb } from './fakes/db.js';
import {
  A, B, ITEM_NAMES, NAMES, allTables, ask, fillOwned, hostOps, localSnapshot, ownedLeft, q20Ids, rowsOf, scanCells, seedLocal, syncedWorld, type Needles,
} from './helpers/removal-world.js';

// ================================================================ the bundle

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..'); // build/test -> the plugin root
const DIST = join(ROOT, 'dist', 'dev.evecyno.assets');

/** The scanner of the TypeScript compiler in host/node_modules (the one scripts/build.mjs runs; TypeScript 7 ships its parser in Go, its scanner in JS). */
interface Scanner {
  scan(): number; getTokenValue(): string; getTokenStart(): number; isUnterminated(): boolean;
  reScanSlashToken(): number; reScanTemplateToken(isTaggedTemplate: boolean): number;
}
const tsAst = await import(pathToFileURL(createRequire(join(ROOT, '..', '..', 'host', 'package.json')).resolve('typescript/ast')).href) as {
  createScanner(skipTrivia: boolean, languageVariant: number, text: string): Scanner; SyntaxKind: Record<string, number>;
};
const K = tsAst.SyntaxKind as Record<string, number>;

/** Names that reach the network from a page or a Worker (a reference of any kind is a hit, called or not; `fetchedAt` is another name and no hit). */
const NET_NAMES = new Set(['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'sendBeacon', 'importScripts', 'WebTransport', 'RTCPeerConnection']);
/** XML namespace names are identifiers, not requests (view/dom.js creates SVG nodes with createElementNS). */
const NAMESPACES = new Set(['http://www.w3.org/2000/svg', 'http://www.w3.org/1999/xhtml', 'http://www.w3.org/1999/xlink']);
const URL_RE = /\b(?:https?|wss?|ftp):\/\/[^\s'"`)<>\\]*/gi;
const remoteUrls = (text: string): string[] => [...text.matchAll(URL_RE)].map((m) => m[0]).filter((u) => !NAMESPACES.has(u));
const textHits = (where: string, text: string): string[] => [
  ...(/dataapi/i.test(text) ? [`${where}: dataapi`] : []),
  ...remoteUrls(text).map((u) => `${where}: remote URL ${u}`),
];

interface Token { kind: number; value: string; line: number }
const LITERALS = new Set([K.StringLiteral, K.NoSubstitutionTemplateLiteral, K.TemplateHead, K.TemplateMiddle, K.TemplateTail, K.RegularExpressionLiteral]);
/** After these a `/` divides; after anything else (an operator, `(`, `,`, `return`, ...) it starts a regular expression (the parser's own rule, by token). */
const ENDS_VALUE = new Set([
  K.Identifier, K.PrivateIdentifier, K.NumericLiteral, K.BigIntLiteral, K.StringLiteral, K.NoSubstitutionTemplateLiteral, K.TemplateTail,
  K.RegularExpressionLiteral, K.CloseParenToken, K.CloseBracketToken, K.CloseBraceToken, K.PlusPlusToken, K.MinusMinusToken,
  K.ThisKeyword, K.SuperKeyword, K.TrueKeyword, K.FalseKeyword, K.NullKeyword,
]);
const isKeyword = (k: number): boolean => k >= K.FirstKeyword! && k <= K.LastKeyword!;

/**
 * The tokens of a JS file, comments left out by the scanner (they are trivia, never tokens). Regular expressions and template parts are rescanned as the
 * parser does, so a `//` inside a regex or a template is never read as a comment. A file the scan cannot close (an unterminated token, an open template or
 * brace) throws: a misread could hide code.
 */
function tokensOf(file: string, text: string): Token[] {
  const s = tsAst.createScanner(true, 0, text);
  const out: Token[] = [];
  const open: ('{' | '${')[] = [];
  let prev: number | null = null, beforePrev: number | null = null;
  let line = 1, at = 0;
  for (;;) {
    let k = s.scan();
    if (k === K.EndOfFile) break;
    // A keyword after `.` is a property name (`o.default / 2`), which ends a value.
    const prevEnds = prev !== null && (ENDS_VALUE.has(prev) || (isKeyword(prev) && beforePrev === K.DotToken));
    if ((k === K.SlashToken || k === K.SlashEqualsToken) && !prevEnds) k = s.reScanSlashToken();
    else if (k === K.CloseBraceToken) {
      const o = open.pop();
      if (o === undefined) throw new Error(`${file}: an unmatched }`);
      if (o === '${') k = s.reScanTemplateToken(false);
    }
    if (k === K.OpenBraceToken) open.push('{');
    if (k === K.TemplateHead || k === K.TemplateMiddle) open.push('${');
    if (s.isUnterminated()) throw new Error(`${file}: an unterminated token`);
    const start = s.getTokenStart();
    for (; at < start; at++) if (text.charCodeAt(at) === 10) line++;
    out.push({ kind: k, value: s.getTokenValue(), line });
    beforePrev = prev; prev = k;
  }
  if (open.length > 0) throw new Error(`${file}: ${open.length} open braces or templates at the end`);
  return out;
}

const relativeSpec = (t: Token | undefined): boolean => t !== undefined && t.kind === K.StringLiteral && /^\.\.?\//.test(t.value);

/**
 * How false positives are excluded: the file is cut into tokens by the TypeScript scanner, and only tokens are read. Comments (the licence text included)
 * are trivia, never tokens, so a word in a comment is never seen; an identifier is matched as a whole name (`fetchedAt` is not `fetch`). Every identifier is
 * checked against NET_NAMES; every string, template part and regex literal for `dataapi`, a remote URL and a NET_NAMES name (`window['fetch']`); every
 * module specifier (`from '...'`, `import '...'`, `import(...)`, `new URL(..., import.meta.url)`) must be a relative path inside the bundle.
 */
function scanJs(file: string, text: string): string[] {
  const hits: string[] = [];
  const toks = tokensOf(file, text);
  toks.forEach((t, i) => {
    const at = `${file}:${t.line}`;
    const next = toks[i + 1], after = toks[i + 2];
    if ((t.kind === K.Identifier || t.kind === K.PrivateIdentifier) && NET_NAMES.has(t.value.replace(/^#/, ''))) hits.push(`${at}: ${t.value}`);
    if (LITERALS.has(t.kind)) {
      if (NET_NAMES.has(t.value)) hits.push(`${at}: '${t.value}' as a string`);
      hits.push(...textHits(at, t.value));
    }
    if (t.kind === K.FromKeyword && next?.kind === K.StringLiteral && !relativeSpec(next)) hits.push(`${at}: module ${next.value} is not inside the bundle`);
    if (t.kind === K.ImportKeyword && toks[i - 1]?.kind !== K.DotToken) {
      if (next?.kind === K.StringLiteral && !relativeSpec(next)) hits.push(`${at}: module ${next.value} is not inside the bundle`);
      if (next?.kind === K.OpenParenToken && !(relativeSpec(after) && toks[i + 3]?.kind === K.CloseParenToken)) hits.push(`${at}: a dynamic import of a computed or outside module`);
    }
    if (t.kind === K.NewKeyword && next?.kind === K.Identifier && next.value === 'URL' && !(after?.kind === K.OpenParenToken && relativeSpec(toks[i + 3]))) {
      hits.push(`${at}: new URL of a computed or outside address`);
    }
  });
  return hits;
}

/** HTML: comments dropped; remote URLs anywhere else; every script and stylesheet is a relative file; inline scripts get the JS scan. */
function scanHtml(file: string, text: string): string[] {
  const body = text.replace(/<!--[\s\S]*?-->/g, '');
  const hits = textHits(file, body);
  for (const m of body.matchAll(/<(script|link|img|iframe|object|embed|source|audio|video)\b[^>]*>/gi)) {
    for (const a of m[0].matchAll(/\b(?:src|href|data)\s*=\s*["']?([^"'\s>]+)/gi)) if (!/^(?:\.\.?\/)?[\w./-]+$/.test(a[1]!) || a[1]!.includes('//')) hits.push(`${file}: ${m[1]} ${a[1]}`);
  }
  for (const m of body.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) hits.push(...scanJs(`${file} (inline script)`, m[1]!));
  return hits;
}

/** CSS: comments dropped; no remote URL and no @import (a stylesheet could load another from anywhere). */
function scanCss(file: string, text: string): string[] {
  const body = text.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...textHits(file, body), ...(/@import\b/i.test(body) ? [`${file}: @import`] : [])];
}

function scanFile(path: string): string[] {
  const rel = relative(DIST, path);
  const text = readFileSync(path, 'utf8');
  switch (extname(path)) {
    case '.js': return scanJs(rel, text);
    case '.html': return scanHtml(rel, text);
    case '.css': return scanCss(rel, text);
    case '.json': return textHits(rel, text);
    default: return [`${rel}: a file type the scan does not know (add a scan for it)`];
  }
}

const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : [p]; });

/** True when a walked path ends with the posix tail `tail`, on either separator (walk() returns backslash paths on Windows). */
export const pathEndsWith = (p: string, tail: string): boolean => p.replace(/\\/g, '/').endsWith(tail);

test('pathEndsWith sees a Windows or a posix walked path, and rejects another file', () => {
  assert.ok(pathEndsWith('dist\\dev.evecyno.assets\\worker\\worker.js', 'worker/worker.js'));
  assert.ok(pathEndsWith('dist/dev.evecyno.assets/worker/worker.js', 'worker/worker.js'));
  assert.ok(!pathEndsWith('dist\\dev.evecyno.assets\\pages\\worker.js', 'worker/worker.js'));
  assert.ok(!pathEndsWith('dist\\worker\\worker.json', 'worker/worker.js'));
});

test('P1: the built bundle has no fetch, XMLHttpRequest, WebSocket, EventSource, sendBeacon, dataapi, remote URL or outside module', () => {
  const files = walk(DIST);
  const js = files.filter((f) => f.endsWith('.js'));
  assert.ok(js.length >= 50 && files.some((f) => f.endsWith('main.html')) && files.some((f) => pathEndsWith(f, 'worker/worker.js')), 'precondition: the bundle is built (pages, worker, main.html)');
  assert.deepEqual(files.flatMap(scanFile), []);
  // The one URL the bundle holds is the SVG namespace, and it is in code, not in a comment: the exclusion is needed and is the only one used.
  assert.ok(readFileSync(join(DIST, 'view', 'dom.js'), 'utf8').includes("'http://www.w3.org/2000/svg'"));
});

test('P1 controls: the scan finds every banned way out in code and none in comments', () => {
  const found = (src: string): number => scanJs('x.js', src).length;
  for (const bad of [
    "fetch('/x');", 'globalThis.fetch(u);', "window['fetch'](u);", 'new XMLHttpRequest();', "new WebSocket('wss://a.b');", 'new EventSource(u);',
    'navigator.sendBeacon(u, d);', "const u = 'https://example.com/a';", 'const t = `http://${h}/x`;', "const k = 'DataApi';", "import x from 'https://cdn.example/x.js';",
    "await import(name);", "export * from 'pkg';", "new URL(u, import.meta.url);", 'importScripts(u);', "const r = /\\/\\/x/; fetch(u);",
    'const q = a / b; fetch(u) / 2;', 'const t = `a${`b${c}`}//`; fetch(u);', 'class C { #fetch() {} }', "import 'https://cdn.example/x.js';",
  ]) assert.ok(found(bad) > 0, bad);
  for (const ok of [
    '// fetch(u) https://example.com dataapi', '/* new WebSocket(u); sendBeacon */', 'const fetchedAt = 1; o.fetchedAt = 2;', "document.createElementNS('http://www.w3.org/2000/svg', 'svg');",
    "import { a } from './a.js';", "new Worker(new URL('../worker/worker.js', import.meta.url), { type: 'module' });", "const re = /a\\/b/;",
  ]) assert.equal(found(ok), 0, ok);
  assert.throws(() => scanJs('x.js', "const s = 'open"), /unterminated/, 'a file the scanner cannot read fails, never passes');
  assert.ok(scanHtml('x.html', '<script src="https://cdn.example/x.js"></script>').length > 0);
  assert.ok(scanHtml('x.html', '<script>fetch(1)</script>').length > 0);
  assert.equal(scanHtml('x.html', '<!-- https://example.com --><link rel="stylesheet" href="style.css"><script type="module" src="pages/main.js"></script>').length, 0);
  assert.ok(scanCss('x.css', "a{background:url(https://example.com/a.png)}").length > 0);
  assert.ok(scanCss('x.css', "@import 'other.css';").length > 0);
  assert.equal(scanCss('x.css', '/* https://example.com */ a{color:red}').length, 0);
  assert.ok(scanFile(join(DIST, 'plugin.json')).length === 0 && scanFile(join(ROOT, 'README.md')).length > 0, 'an unknown file type is a hit, never skipped');
});

// ================================================================ owned or local, at every version

const HOST_TABLES = /^(sqlite_|evecyno_)/;
interface Shape { tables: string[]; ownerColumn: Set<string>; registry: string[] }
/** What the database holds: the plugin's tables, which of them have an owner_char_id column, and the host's owned registry (evecyno_owned). */
function shapeOf(db: FakeDb): Shape {
  const tables = (db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((r) => r.name).filter((n) => !HOST_TABLES.test(n));
  const ownerColumn = new Set(tables.filter((t) => (db.raw.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).some((c) => c.name === 'owner_char_id')));
  const registry = (db.raw.prepare('SELECT tbl FROM evecyno_owned ORDER BY tbl').all() as { tbl: string }[]).map((r) => r.tbl);
  return { tables, ownerColumn, registry };
}
/** Every way a table can escape the two lists. Empty: each table is in exactly one, owned ones carry the owner and the host deletes them. */
function classify(s: Shape, owned: readonly string[] = OWNED_TABLES, local: readonly string[] = LOCAL_TABLES): string[] {
  const out: string[] = [];
  const o = new Set(owned), l = new Set(local);
  if (o.size !== owned.length) out.push('OWNED_TABLES names a table twice');
  if (l.size !== local.length) out.push('LOCAL_TABLES names a table twice');
  for (const t of s.tables) {
    if (o.has(t) && l.has(t)) out.push(`${t}: in both lists`);
    else if (!o.has(t) && !l.has(t)) out.push(`${t}: in neither list`);
    if (o.has(t) && !s.ownerColumn.has(t)) out.push(`${t}: owned without owner_char_id`);
    if (l.has(t) && s.ownerColumn.has(t)) out.push(`${t}: local with owner_char_id (the host's owner delete would never reach it)`);
  }
  for (const t of [...o, ...l]) if (!s.tables.includes(t)) out.push(`${t}: listed, not in the schema`);
  if (s.registry.join() !== [...owned].sort().join()) out.push(`the host's registry ${s.registry.join()} is not OWNED_TABLES`);
  return out;
}

/** The version that created a local table, where it is not v1 (price_stage: v4). */
const LOCAL_SINCE: Record<string, number> = { price_stage: 4, stockpile: 5, stockpile_item: 5, hub_book: 7, hub_price: 7, hub_stage: 7, watch_station: 7, station_book: 7 };
/** The version that created an owned table, where it is not v1 (contract_item: v5). */
const OWNED_SINCE: Record<string, number> = { contract_item: 5, corp_link: 6, corp_division: 6, blueprint: 7 };

test('P2: at v1 to v7 every table is in exactly one of OWNED_TABLES and LOCAL_TABLES; owned tables carry the owner and are the host registry', async () => {
  const db = new FakeDb();
  const seen: number[] = [];
  for (const m of migrations()) {
    await db.migrate({ version: m.version, statements: m.statements, owned: m.owned });
    assert.deepEqual(classify(shapeOf(db), OWNED_TABLES.filter((t) => (OWNED_SINCE[t] ?? 1) <= m.version), LOCAL_TABLES.filter((t) => (LOCAL_SINCE[t] ?? 1) <= m.version)), [], `v${m.version}`);
    seen.push(m.version);
  }
  assert.deepEqual(seen, [1, 2, 3, 4, 5, 6, 7], 'the latest version is 7; a v8 runs through the same check');
  assert.equal(shapeOf(db).tables.length, LOCAL_TABLES.length + OWNED_TABLES.length);
});

test('P2 control: a new table in neither list, a table in both, a local table with an owner column and a stale list all fail', async () => {
  const db = new FakeDb();
  await openStore(db);
  const s = shapeOf(db);
  assert.deepEqual(classify({ ...s, tables: [...s.tables, 'newtable'] }), ['newtable: in neither list']);
  assert.ok(classify(s, OWNED_TABLES, [...LOCAL_TABLES, 'asset']).includes('asset: in both lists'));
  assert.ok(classify(s, OWNED_TABLES, [...LOCAL_TABLES, 'gone']).includes('gone: listed, not in the schema'));
  assert.ok(classify({ ...s, ownerColumn: new Set([...s.ownerColumn, 'saved_scope']) }).some((x) => x.startsWith('saved_scope: local with owner_char_id')));
  assert.ok(classify({ ...s, registry: s.registry.filter((t) => t !== 'owner_ref') }).some((x) => x.startsWith("the host's registry")));
});

// ================================================================ no local cell names a character or an item

/** The `ui_state` key of the sync report summary (src/sync/q20.ts Q20_KEY): checked on its own below. */
const Q20 = 'q20:summary';

test('P3: after the first sync and saved filters and scopes naming both characters, no local cell (outside the Q20 summary) holds a character id or name, an item id or name', { timeout: 120_000 }, async () => {
  const s = await syncedWorld();
  seedLocal(s.h);
  s.h.db.raw.prepare('INSERT OR REPLACE INTO price_stage (type_id, average, adjusted) VALUES (34, 5, 5.5)').run(); // a run that died mid-stage
  await s.h.clock.advance(5000);
  const needles: Needles = { ids: new Set([A, B, ...s.items[A]!, ...s.items[B]!]), names: [NAMES[A]!, NAMES[B]!, ITEM_NAMES.a, ITEM_NAMES.b] };
  // Controls: the needles are there to find. The owned tables hold them (owner_ref holds the saved references), and the local rows the sync writes exist.
  assert.ok(scanCells(s.h, ['asset'], needles).length > 0 && scanCells(s.h, ['item_name'], needles).some((x) => x.includes(ITEM_NAMES.a)));
  assert.deepEqual(rowsOf(s.h, 'owner_ref', "WHERE ref = 'filter:saved:7' ORDER BY owner_char_id").map((r) => r.owner_char_id), [A, B], 'the saved filter names both characters');
  for (const t of ['meta', 'price_book', 'price', 'price_stage', 'saved_filter', 'saved_scope', 'custom_price', 'place_name', 'ui_state']) assert.ok(rowsOf(s.h, t).length > 0, `${t} has rows to scan`);
  assert.deepEqual(allTables(s.h).filter((t) => !(OWNED_TABLES as readonly string[]).includes(t)), [...LOCAL_TABLES].sort(), 'every local table is scanned');
  const hits = scanCells(s.h, LOCAL_TABLES, needles).filter((x) => !x.startsWith(`ui_state.value[${Q20}]`));
  assert.deepEqual(hits, []);
  s.app.stop();
});

test('P3: the Q20 sync summary (ui_state q20:summary) holds no character id; its index map is owned (owner_ref q20:c<n>)', { timeout: 120_000 }, async () => {
  const s = await syncedWorld();
  s.app.stop();
  assert.ok(rowsOf(s.h, 'ui_state', `WHERE key = '${Q20}'`).length === 1, 'precondition: the summary was saved');
  assert.deepEqual(q20Ids(s.h), [A, B], 'control: the index map is kept, in an owned table (purged per owner)');
  assert.deepEqual(scanCells(s.h, ['ui_state'], { ids: new Set([A, B]), names: [NAMES[A]!, NAMES[B]!] }), []);
});

// ================================================================ the console during a first sync and a removal

test('P4 (sync part): a first sync, a service call and a removal write nothing to the console (the service line goes to its own sink, checked in service-owned)', { timeout: 120_000 }, async () => {
  const seen: string[] = [];
  const keep = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
  for (const k of Object.keys(keep) as (keyof typeof keep)[]) console[k] = (...a: unknown[]) => { seen.push(a.map(String).join(' ')); };
  try {
    const s = await syncedWorld();
    await ask(s, 'worth', { by: 'owner' });
    s.h.characters.set([{ id: B, name: NAMES[B]! }]);
    for (let t = 0; t < 2 * CHECK_INTERVAL_MS + 60_000; t += 10_000) await s.h.clock.advance(10_000);
    s.app.stop();
  } finally { Object.assign(console, keep); }
  assert.deepEqual(seen, []);
});

// ================================================================ a restored backup that holds a removed character

const T_RESTORE = 1_800_000_000_000;

/** What a store start does to any file (store.startup): every stage row goes, the price book row is seeded. Not a removal: left out of the compares. */
const STARTUP_OWNED = ['asset_stage'];
const STARTUP_LOCAL = ['price_book', 'price_stage', 'stockpile', 'stockpile_item', 'hub_book', 'hub_price', 'hub_stage', 'watch_station', 'station_book']; // price_stage: created by v4; stockpile tables: created by v5; all empty
const keptWhole = (h: { db: FakeDb }, id: number): string[] => Object.keys(ownedLeft(h, id)).sort();
const V1_OWNED = (OWNED_TABLES as readonly string[]).filter((t) => !['contract_item', 'corp_link', 'corp_division', 'blueprint'].includes(t)); // contract_item comes with v5, the corporation tables with v6, blueprint with v7, empty after a migrate
const whole = V1_OWNED.filter((t) => !STARTUP_OWNED.includes(t)).sort();
const localsOf = (h: { db: FakeDb }): ReturnType<typeof localSnapshot> => {
  const l = localSnapshot(h);
  for (const t of STARTUP_LOCAL) delete l[t];
  return l;
};

/** A v1 file as an old backup holds it: rows of A and B in every owned table of v1, and local rows. */
async function v1Backup(): Promise<{ db: FakeDb; clock: FakeClock }> {
  const clock = new FakeClock(T_RESTORE);
  const db = new FakeDb({ now: () => clock.now() });
  const v1 = migrations()[0]!;
  await db.migrate({ version: v1.version, statements: v1.statements, owned: v1.owned });
  assert.equal((db.raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, 1);
  const h = { db, clock };
  for (const id of [A, B]) fillOwned(h, id, V1_OWNED);
  db.raw.prepare("INSERT INTO saved_filter (id, view, name, spec, updated_at) VALUES (7, 'items', 'Pair', '{\"all\":[]}', 1)").run();
  db.raw.prepare("INSERT INTO custom_price (type_id, variant, isk, set_at) VALUES (34, 'item', 9.5, 1)").run();
  db.raw.prepare("INSERT INTO place_name (location_id, name, system_id, set_at) VALUES (60003760, 'Home', NULL, 1)").run();
  for (const id of [A, B]) assert.deepEqual(V1_OWNED.filter((t) => Number((db.raw.prepare(`SELECT count(*) AS n FROM ${t} WHERE owner_char_id = ?`).get(id) as { n: number }).n) > 0).sort(), [...V1_OWNED].sort(), `precondition: ${id} has a row in every owned table of v1`);
  return { db, clock };
}

test('P6: restore of a v1 backup holding a removed character: the host drop (ownerKeep), then migrate to the latest version, then the guard; none of its rows is left', async () => {
  const { db, clock } = await v1Backup();
  const h = { db };
  const local = localsOf(h);
  // Restore (host/src/ownerdelete.ts): the rows of every owner the plugin may not see go before the plugin opens the file; B left the vault.
  hostOps(db).ownerKeep([A]);
  const store = await openStore(db);
  assert.equal((db.raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, 7);
  const guard = createRemovalGuard({ characters: new FakeCharacters([{ id: A, name: NAMES[A]! }]), store, clock });
  assert.deepEqual(await guard.check(), { hidden: [], deleted: [] }, 'nothing of B is left for the guard to find');
  assert.deepEqual(ownedLeft(h, B), {});
  assert.deepEqual(keptWhole(h, A), whole, 'the kept character is whole (its stage row went with every stage row at the store start)');
  assert.deepEqual(localsOf(h), local, 'local rows are kept');
  guard.stop();
});

test('P6: restore whose host drop did not run (owed, or a host before H7): after migrate the guard hides the character at once and deletes all its rows 10 minutes later', async () => {
  const { db, clock } = await v1Backup();
  const h = { db };
  const local = localsOf(h);
  const store = await openStore(db);
  const guard = createRemovalGuard({ characters: new FakeCharacters([{ id: A, name: NAMES[A]! }]), store, clock });
  assert.deepEqual(await guard.check(), { hidden: [B], deleted: [] });
  assert.ok(guard.isHidden(B));
  await clock.advance(CHECK_INTERVAL_MS);
  assert.deepEqual(await guard.check(), { hidden: [], deleted: [B] });
  assert.deepEqual(ownedLeft(h, B), {}, 'every owned table of every version, v2 and v3 columns included');
  assert.deepEqual(keptWhole(h, A), whole);
  assert.deepEqual(localsOf(h), local);
  guard.stop();
});
