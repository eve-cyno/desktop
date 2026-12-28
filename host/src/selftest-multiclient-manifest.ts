// Node-only self-test of the bundled multi-client plugin's manifest and its archive: node dist/selftest-multiclient-manifest.js
// The host pins what the plugin asks for (its id, its exact permissions, no way to send window names out, its version = the app's), and
// the archive scripts (plugins/multiclient/scripts/archive.mjs, zip.mjs) write a zip the app's own reader and installer checks accept.
// It builds the plugin (plugins/multiclient/scripts/build.mjs --release) the way the dist:* scripts do. No output line names a path.
import * as cp from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { requested } from './grants';
import { parseManifest } from './manifest';
import type { ManifestV1 } from './manifest';
import type { Listing, ListingVersion } from './market/indexformat';
import { checkStagedPlugin } from './market/stagecheck';
import { ZIP_LIMITS, readZip } from './market/zipread';
import type { ZipEntry } from './market/zipread';
import { permTags } from './permtext';
import { canSendOut } from './windowsview';
import { trySymlink } from './symlinktest';
import { selftest } from './selfcheck';

const suite = selftest('multiclient-manifest');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

const repo = path.resolve(__dirname, '..', '..');
const pluginDir = path.join(repo, 'plugins', 'multiclient');
const scripts = path.join(pluginDir, 'scripts');
const hostPkg = JSON.parse(fs.readFileSync(path.join(repo, 'host', 'package.json'), 'utf8')) as { version: string };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcm-'));
// A detail string never carries the temp folder, the repo or the home directory.
const clean = (s: string): string => [tmp, repo, os.homedir()].reduce((t, p) => t.split(p).join('<dir>'), s).slice(0, 400);
const node = (args: string[]) => cp.spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 180_000 });
const pathFree = (r: cp.SpawnSyncReturns<string>): boolean => ![tmp, repo, os.homedir()].some(p => `${r.stdout}${r.stderr}`.includes(p));

type ZipMod = {
  zipStored(files: { name: string; data: Buffer }[]): Buffer;
  nameProblem(name: string): string | null;
  MAX_ENTRIES: number; DOS_TIME: number; DOS_DATE: number;
};

try {
  // ---- the manifest pin --------------------------------------------------------------------------------------------------------
  const json = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8')) as unknown;
  let parsed: ManifestV1 | null = null;
  try { parsed = parseManifest(json); } catch (e) { check('MCM-parse', false, clean(String((e as Error).message))); }
  if (parsed) {
    const granted = requested(parsed);
    check('MCM-parse: the host parses plugin.json and its id is dev.evecyno.multiclient', parsed.id === 'dev.evecyno.multiclient', parsed.id);
    check('MCM-no-send-out: no network, service, AI or account permission and no provided service: window names stay with the plugin',
      canSendOut(granted, false) === false && (parsed.contributes?.services ?? []).length === 0);
    check('MCM-perms-exact: the grant tags are exactly all characters, files, game events, hotkeys, notifications, overlays and windows',
      permTags(granted).sort().join() === 'all characters,files,game events,hotkeys,notifications,overlays,windows', permTags(granted).join());
    check('MCM-version-follows-app: plugin.json version is host/package.json version', parsed.version === hostPkg.version, `${parsed.version} ${hostPkg.version}`);
  }

  // ---- the zip writer ---------------------------------------------------------------------------------------------------------
  const zm = require(path.join(scripts, 'zip.mjs')) as ZipMod;
  const files = (names: string[]) => names.map((name, i) => ({ name, data: Buffer.from(`file ${i}\n`) }));
  const unsafe = ['', '../x', 'a/../b', './a', 'a/./b', '/abs', 'a\\b', 'C:x', 'x:y', 'a/', 'a//b', 'a.', 'a ', 'con.txt', 'sub/NUL', 'lpt1',
    'ä.txt', 'a\u0000b', 'a\nb', 'a*b', 'a?b', '.hidden', '-dash', 'x'.repeat(201), Array.from({ length: 17 }, () => 'd').join('/')];
  const notRefused = unsafe.filter(n => { try { zm.zipStored(files([n])); return true; } catch { return false; } });
  check('MCM-zip-unsafe: the writer refuses every unsafe or non-plain name (.., dot segments, absolute, backslash, drive, colon, folder, trailing dot or space, device, non-ASCII, control, wildcard, leading dot or dash, too long, too deep)',
    notRefused.length === 0 && unsafe.every(n => zm.nameProblem(n) !== null), JSON.stringify(notRefused));
  const dupes = [['a', 'a'], ['A.json', 'a.json'], ['a', 'a/b'], ['a/b', 'A/c']];
  const dupesKept = dupes.filter(d => { try { zm.zipStored(files(d)); return true; } catch { return false; } });
  check('MCM-zip-unsafe: the writer refuses a name twice, two names that differ only in case, and a file that is also a folder', dupesKept.length === 0, JSON.stringify(dupesKept));
  const plain = ['plugin.json', 'main.html', 'sub/dir/x_y-1.js', 'LICENSE'];
  const okZip = zm.zipStored(files(plain));
  const okRead = readZip(okZip);
  check('MCM-zip-control: plain names are written and the host reader returns them, in order, with their bytes',
    okRead.ok && okRead.entries.map(e => e.name).join() === plain.join() && okRead.entries.every((e, i) => e.data !== null && e.data.equals(files(plain)[i].data)),
    okRead.ok ? '' : okRead.reason);
  check('MCM-zip-limit: the writer cap is the reader cap (2000)', zm.MAX_ENTRIES === ZIP_LIMITS.maxEntries && zm.MAX_ENTRIES === 2000);
  const many = (n: number) => files(Array.from({ length: n }, (_, i) => `f${i}`));
  let over = false;
  try { zm.zipStored(many(2001)); } catch { over = true; }
  const at = readZip(zm.zipStored(many(2000)));
  check('MCM-zip-limit: 2001 entries are refused; 2000 are written and the host reader accepts them', over && at.ok && at.entries.length === 2000, at.ok ? '' : at.reason);
  // Every local and central record: stored (method 0), no flags, the fixed DOS time and date (1980-01-01 00:00), a regular 0644 file.
  const headersFixed = (buf: Buffer): boolean => {
    let ok = true, seen = 0;
    for (let p = buf.indexOf(Buffer.from([0x50, 0x4b])); p !== -1 && p + 4 <= buf.length; p = buf.indexOf(Buffer.from([0x50, 0x4b]), p + 1)) {
      const sig = buf.readUInt32LE(p);
      if (sig === 0x04034b50) { seen++; ok &&= buf.readUInt16LE(p + 6) === 0 && buf.readUInt16LE(p + 8) === 0 && buf.readUInt16LE(p + 10) === zm.DOS_TIME && buf.readUInt16LE(p + 12) === zm.DOS_DATE; }
      if (sig === 0x02014b50) { seen++; ok &&= buf.readUInt16LE(p + 8) === 0 && buf.readUInt16LE(p + 10) === 0 && buf.readUInt16LE(p + 12) === zm.DOS_TIME && buf.readUInt16LE(p + 14) === zm.DOS_DATE && (buf.readUInt32LE(p + 38) >>> 16) === 0o100644; }
    }
    return ok && seen > 0;
  };
  check('MCM-zip-fixed: stored entries, no flags, the fixed time 1980-01-01 00:00 and mode 0644 in every record', zm.DOS_TIME === 0 && zm.DOS_DATE === 0x21 && headersFixed(okZip));
  check('MCM-zip-fixed: the same files give the same bytes', zm.zipStored(files(plain)).equals(okZip));

  // ---- the release build and its archive ----------------------------------------------------------------------------------------
  const id = 'dev.evecyno.multiclient';
  const version = (json as { version: string }).version;
  const zipName = `${id}-${version}.zip`;
  const released = path.join(pluginDir, 'dist', zipName);
  fs.rmSync(released, { force: true });
  const b = node([path.join(scripts, 'build.mjs'), '--release']);
  check('MCM-release: build.mjs --release exits 0 and writes dist/<id>-<version>.zip', b.status === 0 && fs.existsSync(released), clean(`${b.status} ${b.stderr}`));
  check('MCM-release: its output names no path', pathFree(b), pathFree(b) ? '' : clean(b.stdout + b.stderr));
  const zipBytes = fs.existsSync(released) ? fs.readFileSync(released) : Buffer.alloc(0);
  const r = readZip(zipBytes);
  const entries: ZipEntry[] = r.ok ? r.entries : [];
  check('MCM-archive: the host reader accepts it; plugin.json at the root, at most 2000 entries, no name with ..',
    r.ok && entries.some(e => e.name === 'plugin.json' && !e.dir) && entries.length <= 2000 && entries.every(e => !e.name.includes('..')), r.ok ? '' : r.reason);
  const built = path.join(pluginDir, 'dist', id);
  const walk = (d: string, pre = ''): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name), `${pre}${e.name}/`) : [`${pre}${e.name}`]);
  const builtFiles = fs.existsSync(built) ? walk(built).sort() : [];
  check('MCM-archive: it holds exactly the files of dist/<id>/ (sorted, no folder entries) with their bytes',
    builtFiles.length > 0 && entries.map(e => e.name).join() === builtFiles.join() && entries.every(e => !e.dir && e.data !== null && e.data.equals(fs.readFileSync(path.join(built, ...e.name.split('/'))))),
    `${entries.map(e => e.name).join()} | ${builtFiles.join()}`);
  check('MCM-archive: the bundled plugin.json is the source plugin.json', fs.existsSync(path.join(built, 'plugin.json')) && fs.readFileSync(path.join(built, 'plugin.json')).equals(fs.readFileSync(path.join(pluginDir, 'plugin.json'))));
  check('MCM-archive: every record is stored with the fixed time', headersFixed(zipBytes));

  // The installer's staged checks (stagecheck.ts, what the app runs on a marketplace download), against a listing made from the manifest.
  if (parsed && r.ok) {
    const v: ListingVersion = { version: parsed.version, released: '2026-10-28', changes: 'x', archive: { url: `https://plugins.eve-cyno.dev/v1/${zipName}`, sha256: '0'.repeat(64), size: zipBytes.length },
      engines: parsed.engines['eve-cyno-api'], permissions: parsed.permissions };
    const l = { id, type: 'plugin', name: parsed.name, author: parsed.author, firstParty: true, summary: 'x', description: 'x', categories: ['tools'], source: null, versions: [v] } as unknown as Listing;
    const stage = fs.mkdtempSync(path.join(tmp, 'stage-'));
    const s = checkStagedPlugin(entries, stage, l, v);
    check('MCM-archive-installs: the installer\'s staged checks accept the unpacked archive (plugin.json, listing, the loader\'s strict folder checks)',
      s.ok && s.manifest.id === id, s.ok ? '' : `${s.error} ${clean(s.why)}`);
  } else check('MCM-archive-installs', false, 'no manifest or no archive');

  // Determinism: other file times give the same archive (archive.mjs --out writes into another folder).
  for (const f of builtFiles) fs.utimesSync(path.join(built, ...f.split('/')), new Date(2031, 1, 2, 3, 4, 5), new Date(2031, 1, 2, 3, 4, 5));
  const outDir = path.join(tmp, 'out');
  fs.mkdirSync(outDir);
  const a = node([path.join(scripts, 'archive.mjs'), '--out', outDir]);
  const again = path.join(outDir, zipName);
  check('MCM-archive-deterministic: archiving again after the file times change gives the same bytes', a.status === 0 && fs.existsSync(again) && fs.readFileSync(again).equals(zipBytes), clean(`${a.status} ${a.stderr}`));
  check('MCM-archive-deterministic: the output names no path', pathFree(a), pathFree(a) ? '' : clean(a.stdout + a.stderr));

  // ---- archive.mjs refuses a source that would not make a plain archive -----------------------------------------------------------
  // A setup that throws is that case's failure (its error code in the detail), never a crash of the whole selftest. A setup that returns
  // false could not be made on this machine (a link without the right on Windows): the case is skipped.
  type SrcResult = { code: number | null; written: boolean; quiet: boolean; setup?: string; skipped?: true };
  const srcCase = (name: string, make: (d: string) => void | false): SrcResult => {
    const src = path.join(tmp, `src-${name}`), out = path.join(tmp, `out-${name}`);
    try {
      fs.mkdirSync(src); fs.mkdirSync(out);
      if (make(src) === false) return { code: null, written: false, quiet: true, skipped: true };
    } catch (e) { return { code: null, written: false, quiet: true, setup: String((e as NodeJS.ErrnoException)?.code ?? 'error') }; }
    const res = node([path.join(scripts, 'archive.mjs'), '--src', src, '--out', out]);
    return { code: res.status, written: fs.readdirSync(out).length > 0, quiet: pathFree(res) };
  };
  const manifestTo = (d: string) => fs.writeFileSync(path.join(d, 'plugin.json'), JSON.stringify({ id, version: '1.0.0' }));
  const control = srcCase('control', d => { manifestTo(d); fs.writeFileSync(path.join(d, 'main.html'), 'x'); });
  check('MCM-archive-src control: a plain folder with plugin.json is archived', control.code === 0 && control.written, JSON.stringify(control));
  // Windows cannot hold these names as files: `a:b.js` is an alternate data stream of a file `a`, `a\b.js` is a path into a folder `a`,
  // and `con.txt` opens the console device on Windows before 11. There the cases are skipped (selftest-install.ts: the win32 guard).
  const notOnWindows = new Set(['colon', 'device', 'backslash']);
  const cases: [string, (d: string) => void | false][] = [
    ['no-manifest', d => fs.writeFileSync(path.join(d, 'main.html'), 'x')],
    ['link', d => { manifestTo(d); return trySymlink(path.join(d, 'plugin.json'), path.join(d, 'link.json'), 'MCM-archive-src link', 'file'); }],
    ['colon', d => { manifestTo(d); fs.writeFileSync(path.join(d, 'a:b.js'), 'x'); }],
    ['device', d => { manifestTo(d); fs.writeFileSync(path.join(d, 'con.txt'), 'x'); }],
    ['backslash', d => { manifestTo(d); fs.writeFileSync(path.join(d, 'a\\b.js'), 'x'); }],
    ['empty-dir', d => { manifestTo(d); fs.mkdirSync(path.join(d, 'empty')); }],
    ['too-many', d => { manifestTo(d); for (let i = 0; i < 2000; i++) fs.writeFileSync(path.join(d, `f${i}`), ''); }],
  ];
  const thrown = srcCase('setup-throws', () => { throw Object.assign(new Error('planted'), { code: 'EPLANTED' }); });
  check('MCM-archive-src control: a setup that throws is that case\'s failure (its code), not a crash', thrown.setup === 'EPLANTED' && !thrown.written, JSON.stringify(thrown));
  const skip: SrcResult ={ code: null, written: false, quiet: true, skipped: true };
  const results = cases.map(([n, mk]): [string, SrcResult] => [n, process.platform === 'win32' && notOnWindows.has(n) ? skip : srcCase(n, mk)]);
  for (const [n, c] of results) if (c.skipped && notOnWindows.has(n)) console.log(`SKIP MCM-archive-src ${n}: this OS cannot hold that source folder`);
  const wrong = results.filter(([, c]) => !c.skipped && (c.setup !== undefined || c.code !== 1 || c.written || !c.quiet));
  check('MCM-archive-src: no plugin.json, a link, an unsafe name, an empty folder or more than 2000 entries: exit 1, no archive, no path in the output',
    wrong.length === 0, JSON.stringify(wrong));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

suite.end();
process.exit();
