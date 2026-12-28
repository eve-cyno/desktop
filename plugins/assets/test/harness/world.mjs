// The fake world of the headless harness: the built fakes of test/fakes, one fixture, and the dispatch from the preload's IPC method names to them.
// Needs the plugin built first (node plugins/assets/scripts/build.mjs): the fakes are imported from build/test.
import { deflateSync } from 'node:zlib';
import { existsSync, readFileSync, appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const built = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'build', 'test');
const SCOPES = [
  'esi-assets.read_assets.v1', 'esi-wallet.read_character_wallet.v1', 'esi-universe.read_structures.v1',
  'esi-markets.read_character_orders.v1', 'esi-contracts.read_character_contracts.v1', 'esi-industry.read_character_jobs.v1',
];

/**
 * Fixtures: what the fake host holds. `expect` (then `then`), or the list `steps`, name the DOM states the harness waits for in order (checked in the page, see scripts/harness.mjs).
 *   first-run     three signed-in characters, no first_run_done_at: the welcome with focus on Start; `then` clicks Start and expects the first-sync screen
 *   no-characters nobody signed in: the no-characters state
 *   list          two characters (45 and 300 rows), no first_run_done_at: the harness runs the real Start flow (welcome, Start, first-sync screen, Open Assets is enabled once one character has finished its first sync (`canOpen` is `doneCount >= 1`, plugins/assets/src/logic/firstsync.ts)) and the shell shows the list with rows.
 *                 The Start flow runs the engine with spread:false; a started shell spreads only jobs that already have a snapshot over 0-60 s. A job that never synced starts on the first tick; see the `restart-never` fixture
 *   restart-never two characters, Start was pressed in an earlier session (first_run_done_at set) but no sync finished (no snapshot): the shell opens and, with no start-up spread for
 *                 a job that never synced, shows the list with rows within the 15 s state limit (before: 0-70 s of an empty list)
 *   large         twenty signed-in characters with a finished sync and `bulk` (1 000 000) synthetic rows written straight into the store (50 000 per holder), sync paused
 *                 so nothing touches them: the page loads them through the real list loader and Worker (`--measure`)
 *   prune         two characters with a finished first run (the shell opens on the list) and a fake `db.usage()` at 82 % of 1 GB: the prune banner shows over the list, with 1 000
 *                 journal rows older than two years that `Delete` removes. The fake size does not fall after the delete, so the after-text names the rows and the date and no size
 *   tabs          one character with rows for every tab, whose blueprint details are not allowed (its scope is not in SCOPES). `widths`: the harness opens every tab at each
 *                 page width (1228: the main window at its default size; 908 and 760: the main window at its minimum of 960 px with the rail closed and open; 420: the narrow layout), with UTC times (the longest headings), and checks that nothing is cut or sticks out, headings and numbers included; the Blueprints tab names the missing permission
 *                 and no sync job is stopped
 */
export const FIXTURES = {
  'first-run': { characters: [[9001, 'Alpha Pilot'], [9002, 'Bravo Pilot'], [9003, 'Charlie Pilot']], expect: 's01', then: 's03' },
  'no-characters': { characters: [], expect: 's02' },
  list: { characters: [[9001, 'Alpha Pilot'], [9002, 'Bravo Pilot']], rows: 300, steps: ['s01', 's03', 'open', 's06'] },
  'restart-never': { characters: [[9001, 'Alpha Pilot'], [9002, 'Bravo Pilot']], rows: 300, started: true, expect: 's06' },
  prune: { characters: [[9001, 'Alpha Pilot'], [9002, 'Bravo Pilot']], rows: 300, started: true, usageShare: 0.82, oldJournal: 1000, steps: ['s06', 'prune', 'prune-done'] },
  tabs: { characters: [[9001, 'Alpha Pilot']], rows: 300, started: true, business: true, utc: true, widths: [1280, 1228, 908, 760, 420], steps: ['s06'] },
  frames: { characters: Array.from({ length: 4 }, (_, i) => [9001 + i, `Pilot ${i + 1}`]), started: true, bulk: 200_000, paused: true, expect: 's06' },
  large: { characters: Array.from({ length: 20 }, (_, i) => [9001 + i, `Pilot ${i + 1}`]), started: true, bulk: 1_000_000, paused: true, expect: 's06' },
};

/**
 * Writes `rows` synthetic asset rows, split evenly over the characters (one holder each), with SQL only (a recursive CTE per holder), so the harness stays light:
 * every tenth row is a cargo container at a station, the next three are inside it (depth 1), the rest are hangar stacks across 40 stations. Item ids ascend per holder.
 */
function bulkRows(host, characters, rows, stationIds) {
  const db = host.db.raw;
  const per = Math.floor(rows / characters.length);
  db.exec('CREATE TEMP TABLE st (k INTEGER PRIMARY KEY, id INTEGER NOT NULL)');
  const addStation = db.prepare('INSERT INTO st (k, id) VALUES (?1, ?2)');
  stationIds.slice(0, 40).forEach((id, k) => addStation.run(k, id));
  const insert = db.prepare(`INSERT INTO asset (owner_char_id, holder_kind, holder_id, item_id, type_id, quantity, location_id, location_type, location_flag, is_singleton, is_copy, parent_item_id, root_id, root_type, depth)
    WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i + 1 < ?2), r(i, kind, grp) AS (SELECT i, i % 10, i - i % 10 FROM n)
    SELECT ?1, 'character', ?1, 10000000000 + i, CASE WHEN kind = 0 THEN 3296 ELSE 34 + i % 5 END, CASE WHEN kind = 0 THEN 1 ELSE 1 + (i * 7919) % 5000 END,
      CASE WHEN kind BETWEEN 1 AND 3 THEN 10000000000 + grp ELSE (SELECT id FROM st WHERE k = (CASE WHEN kind = 0 THEN i / 10 ELSE i END) % 40) END,
      CASE WHEN kind BETWEEN 1 AND 3 THEN 'item' ELSE 'station' END, CASE WHEN kind BETWEEN 1 AND 3 THEN 'Unlocked' ELSE 'Hangar' END,
      CASE WHEN kind = 0 THEN 1 ELSE 0 END, 0, CASE WHEN kind BETWEEN 1 AND 3 THEN 10000000000 + grp END,
      (SELECT id FROM st WHERE k = (CASE WHEN kind BETWEEN 1 AND 3 THEN grp / 10 WHEN kind = 0 THEN i / 10 ELSE i END) % 40), 'station', CASE WHEN kind BETWEEN 1 AND 3 THEN 1 ELSE 0 END
    FROM r`);
  const state = db.prepare(`INSERT INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at, last_ok_at, last_try_at, data_as_of, pages, fails)
    VALUES (?1, 'assets', ?1, 'ok', ?2, ?3, ?3, ?3, 1, 0)`);
  const now = host.clock.now();
  db.exec('BEGIN');
  for (const [id] of characters) {
    insert.run(id, per);
    state.run(id, now + 30 * 86_400_000, now);
  }
  db.exec('COMMIT');
  db.exec('DROP TABLE st');
  return per * characters.length;
}

export async function loadWorld(fixtureName) {
  const fx = FIXTURES[fixtureName];
  if (!fx) throw new Error(`unknown fixture ${fixtureName} (known: ${Object.keys(FIXTURES).join(', ')})`);
  if (!existsSync(join(built, 'fakes', 'host.js'))) throw new Error('the plugin is not built (node plugins/assets/scripts/build.mjs)');
  const { fakeHost } = await import(join(built, 'fakes', 'host.js'));
  const { handFixture } = await import(join(built, 'fixtures', 'assets.js'));
  const { BOARD_DARK, HOST_LIGHT } = await import(join(built, 'fakes', 'theme.js'));
  // ASSETS_HARNESS_THEME: `compact` (the dark board theme at the compact density) or `light` (the light host theme, compact) for the picture checks.
  const themeName = process.env.ASSETS_HARNESS_THEME;
  const theme = themeName === 'compact' ? { ...BOARD_DARK, density: 'compact' } : themeName === 'light' ? HOST_LIGHT : BOARD_DARK;
  // Fast time: the fake clock starts at the real time and the main process pumps it (advance), so fake ESI latency costs milliseconds, not seconds.
  const host = fakeHost({
    start: Date.now(), timeZone: 'Europe/Warsaw', seed: 1,
    characters: fx.characters.map(([id, name]) => ({ id, name })),
    settings: { timeBasis: fx.utc ? 'utc' : 'local', hourlyDays: 90, priceStaleHours: 6, syncPaused: fx.paused === true },
    esi: { pageSize: 20, latencyMs: 200, contractItems: fx.business ? { 501: [{ record_id: 1, type_id: 24699, quantity: 1, raw_quantity: -2, is_included: true, is_singleton: true }] } : {} }, // contract 501 holds a blueprint copy
    theme, // served through eveCyno.theme (preload.cjs): the page sets its tokens itself
  });
  if (fx.usageShare) {
    // A fake size at a share of the quota that never changes: a delete leaves it as it is, so the page may not claim a freed size.
    const real = host.db.usage.bind(host.db);
    host.db.usage = async () => { const u = await real(); return { ...u, bytes: Math.round(u.quotaBytes * fx.usageShare) }; };
  }
  const hand = handFixture(20, 64);
  if (!fx.bulk) fx.characters.forEach(([id], i) => host.esi.account(id, { scopes: SCOPES, assets: ([hand.A, hand.B, hand.C][i] ?? []).slice(0, fx.rows ?? Infinity) }));
  const at = Math.floor(host.clock.now() / 1000) * 1000;
  if (fx.business) {
    const { DAY, HOUR, buyOrderRow, contractRow, iso, jobRow, journalRow, orderRow, transactionRow } = await import(join(built, 'fixtures', 'business.js'));
    const issued = iso(at - HOUR), many = Array.from({ length: 40 }, (_, i) => i + 1); // more than fit: the vertical scrollbar takes its part of the width
    host.esi.business(fx.characters[0][0], {
      wallet: 250_000, journal: many.map((id) => journalRow(id, { date: iso(at - id * HOUR) })), transactions: [1, 2, 3, 4].map((id) => transactionRow(id, { date: iso(at - id * HOUR), ...(id === 4 ? { type_id: 24699 } : {}) })),
      orders: [buyOrderRow(100, 50_000, { issued }), orderRow(101, { issued: iso(at - 60_000), type_id: 24699 }), ...many.map((id) => orderRow(id, { issued }))], jobs: [jobRow(1, { start_date: issued, end_date: iso(at + 30 * DAY) })],
      contracts: [contractRow(501, { date_issued: issued, date_expired: iso(at + 14 * DAY) })],
    });
  }
  let bulk = 0;
  if (fx.started) {
    // Start was pressed in an earlier session: the page opens the shell and the engine syncs at once.
    const { openStore } = await import(join(built, '..', 'src', 'store', 'store.js'));
    await openStore(host.db);
    await host.db.write({ statements: [{ sql: "INSERT OR REPLACE INTO meta (key, value) VALUES ('first_run_done_at', ?1)", params: [String(host.clock.now())] }] });
    if (fx.business) {
      // The History table and a stockpile: the user's own rows, not read from ESI.
      const point = host.db.raw.prepare(`INSERT INTO value_point (owner_char_id, holder_kind, holder_id, taken_at, tier, items_isk, wallet_isk, sell_orders_isk, escrow_isk, contracts_isk, items, priced)
        VALUES (?1, 'char', ?1, ?2, 'hour', 5e9, 25e4, 1100, 5e4, 1e6, 100, 100)`);
      for (const h of [2, 3, 4]) point.run(fx.characters[0][0], at - h * 3_600_000);
      host.db.raw.exec("INSERT INTO stockpile (id, name, places, updated_at) VALUES (1, 'Minerals', '[]', 0); INSERT INTO stockpile_item (stockpile_id, type_id, target) VALUES (1, 34, 1000000), (1, 35, 10), (1, 24699, 2)");
    }
    if (fx.oldJournal) {
      const old = host.clock.now() - 800 * 86_400_000;
      host.db.raw.prepare(`INSERT INTO journal (owner_char_id, holder_id, division, id, at, ref_type)
        WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i + 1 < ?2) SELECT ?1, ?1, 1, 5000000 + i, ?3 + i * 1000, 'player_trading' FROM n`).run(fx.characters[0][0], fx.oldJournal, old);
    }
    if (fx.bulk) bulk = bulkRows(host, fx.characters, fx.bulk, (await import(join(built, 'fixtures', 'packs.js'))).STATION_IDS);
  }
  return { host, fixture: fx, bulkRows: bulk };
}

/**
 * The host's call limit on real time (test/fakes/ratelimit.ts: the host's own token bucket, 100 calls a second per plugin). The harness hands it
 * to makeDispatch and fails a fixture when it refused anything: the built page paces its calls under it (src/pace.ts).
 */
export async function loadLimiter() {
  const { hostLimiter } = await import(join(built, 'fakes', 'ratelimit.js'));
  return hostLimiter(() => Date.now());
}

/**
 * Dispatch of one IPC call to the fakes. Rejections of a fake travel as { error: { code, message } }. `limiter` (loadLimiter): a call past the host's limit is
 * refused before it reaches a fake, `rate_limited` with the method's name, as the host's dispatcher does.
 */
// A small solid-colour PNG for a type, its colour from the id (a real PNG: zlib + crc, so the page's <img> decodes it). Every 11th type has no picture (null), as the host answers for a type with none.
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length, 0); out.write(type, 4, 'latin1'); data.copy(out, 8); out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length); return out; };
const BLUEPRINT_IDS = new Set([24699]); // the blueprint types of the fixture packs (category 9)
export function typeIconUrl({ typeId, variant, size }) {
  if (typeId % 11 === 0) return null;
  if (variant === 'icon' && BLUEPRINT_IDS.has(typeId)) return null; // the image server has no plain icon for a blueprint (400), only bp and bpc, and the host answers null
  const px = size === 64 ? 64 : 32, row = Buffer.alloc(1 + px * 3);
  const rgb = [(typeId * 53) % 200 + 40, (typeId * 97) % 200 + 40, variant === 'bpc' ? 230 : variant === 'bp' ? 60 : (typeId * 29) % 200 + 40];
  for (let x = 0; x < px; x++) rgb.forEach((v, i) => { row[1 + x * 3 + i] = v; });
  const raw = Buffer.concat(Array.from({ length: px }, () => row));
  const head = Buffer.alloc(13); head.writeUInt32BE(px, 0); head.writeUInt32BE(px, 4); head[8] = 8; head[9] = 2;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

export function makeDispatch(host, limiter = null) {
  const table = {
    'host.capabilities': () => ({ api: '1.13.0', features: {} }), // the manifest asks ^1.13
    'db.migrate': (p) => host.db.migrate(p),
    'db.query': (p) => host.db.query(p),
    'db.write': (p) => host.db.write(p),
    'db.usage': () => host.db.usage(),
    'esi.get': (p) => host.esi.get(p),
    'esi.lookup': (p) => host.esi.lookup(p),
    'data.getPack': (p) => host.data.getPack(p),
    'characters.list': () => host.characters.list(),
    'settings.get': () => host.settings.get(),
    // ASSETS_HARNESS_ICONS=<dir>: a folder of real pictures `<typeId>_<variant>_<size>.png` (never committed; fetch them from images.evetech.net) is served in place of the generated ones; every
    // request is appended to <dir>/asked.txt so the folder can be filled. A picture the folder lacks falls back to the generated one.
    'images.typeIcon': (p) => {
      const dir = process.env.ASSETS_HARNESS_ICONS;
      if (!dir) return typeIconUrl(p);
      try { appendFileSync(join(dir, 'asked.txt'), `${p.typeId} ${p.variant ?? 'icon'} ${p.size}\n`); } catch { /* the folder is optional */ }
      const f = join(dir, `${p.typeId}_${p.variant ?? 'icon'}_${p.size}.png`);
      return existsSync(f) ? `data:image/png;base64,${readFileSync(f).toString('base64')}` : typeIconUrl(p);
    },
    'theme.get': () => host.theme.get(),
    // The save namespace (Export) goes to the fake's FakeFiles, with its rules: a dialog needs a user-gesture credit (`host.files.gesture()`, granted
    // by the step that clicks), one stream at a time, chunks of at most 1 MiB. The saved files are in `host.files.files`.
    'files.saveText': (p) => host.files.saveText(p),
    'files.beginSave': (p) => host.files.beginSave(p),
    'files.writeChunk': (p) => host.files.writeChunk(p),
    'files.endSave': () => host.files.endSave(),
    'files.abortSave': () => host.files.abortSave(),
  };
  return async (method, params) => {
    const f = table[method];
    if (limiter && !limiter.take(String(method))) return { error: { code: 'rate_limited', message: String(method) } };
    if (!f) return { error: { code: 'bad_params', message: `harness: no fake for ${method}` } };
    try { return { value: await f(params) }; } catch (e) { return { error: { code: e?.code ?? 'internal', message: String(e?.message ?? e) } }; }
  };
}

/** Moves the fake clock on in real time (50x), so the engine's timers and the fake ESI latency run. Returns the stop function. */
export function pumpClock(host, stepMs = 500, everyMs = 10) {
  let busy = false;
  const t = setInterval(() => { if (busy) return; busy = true; host.clock.advance(stepMs).finally(() => { busy = false; }); }, everyMs);
  return () => clearInterval(t);
}
