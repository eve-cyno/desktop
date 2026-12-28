import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as zlib from 'node:zlib';

// The release archive is published on a public mirror as unminified source, so no file in it may carry an internal note: repo board,
// plan or lane ids, review ids, owner rules, repo paths or line references, private paths or names. Keep this list readable: one
// pattern per internal-reference family. The user-facing strings (the Fenris Creations disclaimer, labels) match none of them.
const FORBIDDEN: Array<[string, RegExp]> = [
  ['board id', /board-[a-z-]*\d{4}-\d{2}-\d{2}|\bL-ML\b/],
  ['porting note', /byte[ -]for[ -]byte|\bported\b/i],
  ['review or fix report', /fix report|carry-forward|\breviews?\b/i],
  ['owner rule', /owner rule|\bthe owner\b/i],
  ['private path or name', /\/home\/|bythlak/i],
  ['repo docs reference', /\bdocs\/|\.md\b|\bdesign\//],
  ['plan, roadmap or lane word', /\b(plan|roadmap|spec)\b|\blane-|\bspec section/i],
  ['plan or review id', /\bDP\d|\bTask \d|\b[MW]\d(\/[MW]\d)+\b|\b[MW]\d (finding|fix|review)/i],
  ['section sign', /§/],
  ['open note', /\bTODO\b|\bFIXME\b|\bXXX\b/],
  ['repo path', /\b(host|cynod|packages|test)\/\S+/], // not scripts/: the generated ores file names its generator, a public script
  ['source line reference', /\.(ts|js|mjs|go|html|css):\d+/],
];

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..'); // build/test/ -> the plugin root

// Reads a stored-only archive (scripts/zip.mjs writes nothing else): name -> bytes.
function unzip(buf: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(eocd >= 0, 'no end-of-central-directory record');
  const n = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < n; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50);
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20);
    const nl = buf.readUInt16LE(p + 28), el = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), lh = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nl);
    const start = lh + 30 + buf.readUInt16LE(lh + 26) + buf.readUInt16LE(lh + 28);
    const data = buf.subarray(start, start + size);
    files.set(name, method === 8 ? zlib.inflateRawSync(data) : Buffer.from(data));
    p += 46 + nl + el + cl;
  }
  return files;
}

test('the release archive carries no internal note', () => {
  const t = mkdtempSync(join(tmpdir(), 'ab-clean-'));
  try {
    // Archives dist/<id>, which scripts/build.mjs wrote (build.mjs clears build/, so this test cannot run it; test.sh and the gate build first).
    const { id, version } = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'));
    const dir = join(root, 'dist', id), out = join(t, 'out');
    assert.ok(existsSync(dir), 'dist/<id> is missing: run scripts/build.mjs before this test');
    mkdirSync(out);
    const a = spawnSync(process.execPath, [join(root, 'scripts', 'archive.mjs'), '--src', dir, '--out', out], { encoding: 'utf8' });
    assert.equal(a.status, 0, a.stderr);
    const files = unzip(readFileSync(join(out, `${id}-${version}.zip`)));
    assert.ok(files.size >= 10);
    assert.deepEqual([...files.keys()].filter(n => /^(design|test|tools)\//.test(n) || /\.(ts|go|map)$/.test(n)), [], 'design/, tools/, test/, .ts, .go and .map files never ship');
    // Only plugin.json, static/** and the compiled src/**: the archive's names equal exactly those three sources.
    const list = (d: string, pre = ''): string[] => readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? list(join(d, e.name), `${pre}${e.name}/`) : [`${pre}${e.name}`]);
    const expected = ['plugin.json', ...list(join(root, 'static')), ...list(join(root, 'build', 'src'))].sort();
    assert.deepEqual([...files.keys()].sort(), expected);
    const hits: string[] = [];
    for (const [name, data] of files) {
      if (!/\.(js|css|html|json)$/.test(name)) { hits.push(`${name}: unexpected file type`); continue; }
      data.toString('utf8').split('\n').forEach((line, i) => {
        for (const [why, re] of FORBIDDEN) if (re.test(line)) hits.push(`${name}:${i + 1} [${why}] ${line.trim().slice(0, 110)}`);
      });
    }
    assert.deepEqual(hits, []);
  } finally { rmSync(t, { recursive: true, force: true }); }
});
