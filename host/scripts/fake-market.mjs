// A demo plugin index for looking at the Marketplace pages by hand. Test builds only: nothing ships it, and it holds no key
// (the fake release server signs with the committed TEST keys; a product build never trusts them).
//
//   npm --prefix host run build:test     (once: the server needs dist/blake2b.js)
//   npm --prefix host run fake-market    (prints the index address; ends with Ctrl-C)
//   EVECYNO_TEST_INDEX_URL=<that address> EVECYNO_TEST_USER_DATA=<a throwaway folder> <the test build> ...
//
// The index lists six things on 127.0.0.1: an installable plugin (Install opens the permission prompt), one whose download does not match the
// signed list (Install shows "Install failed"), one whose download never ends (the progress step), a theme package, a revoked listing and one Demo Alpha lists three screenshots (the third is served with wrong bytes).
// with an update waiting once it is installed. `--state offline|unverified|stale` serves that index state instead (a 503, a head signed with
// the wrong key, an expired head). Stdin commands change the index while it runs: `update`, `escalate` and `revoke`.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const host = path.join(here, '..');
const { zip } = await import(pathToFileURL(path.join(host, 'test', 'zipwrite.mjs')).href); // a file:// URL: Windows paths are not valid ESM specifiers
const stateArg = process.argv.includes('--state') ? process.argv[process.argv.indexOf('--state') + 1] : '';
if (stateArg && !['offline', 'unverified', 'stale'].includes(stateArg)) { console.error('--state: offline, unverified or stale'); process.exit(2); }
if (!fs.existsSync(path.join(host, 'dist', 'blake2b.js'))) { console.error('Build first: npm --prefix host run build:test'); process.exit(2); }

const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const fixture = path.join(host, 'test', 'fixtures', 'plugins', 'dev.evecyno.test.ui');
const lightTheme = path.join(host, 'test', 'fixtures', 'themes', 'dev.evecyno.test.light');
const NET = { notifications: true, network: ['https://api.example.com'] };
const NOTIFY = { notifications: true };

function plugin(id, name, author, version, permissions, pad = 0) {
  const m = { ...JSON.parse(fs.readFileSync(path.join(fixture, 'plugin.json'), 'utf8')), id, name, author, version, permissions };
  const rest = fs.readdirSync(fixture).filter(n => n !== 'plugin.json').sort().map(n => ({ name: n, data: fs.readFileSync(path.join(fixture, n)) }));
  return zip([{ name: 'plugin.json', data: JSON.stringify(m) }, ...rest, ...(pad ? [{ name: 'pad.bin', data: crypto.randomBytes(pad), method: 0 }] : [])]);
}
function theme(id, name, author, version) {
  const m = { ...JSON.parse(fs.readFileSync(path.join(lightTheme, 'theme.json'), 'utf8')), id, name, author, version };
  return zip([{ name: 'theme.json', data: JSON.stringify(m) }, { name: 'LICENSE', data: fs.readFileSync(path.join(lightTheme, 'LICENSE')) }]);
}

// Demo screenshots: flat-colour PNGs (Demo Alpha lists three, the third served with wrong bytes so its tile shows "could not be loaded").
function png(w, h, rgb) {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = b => { let c = 0xffffffff; for (const x of b) c = table[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const n = Buffer.alloc(4); n.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([n, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let k = 0; k < 3; k++) raw[y * (w * 3 + 1) + 1 + x * 3 + k] = Math.min(255, rgb[k] + (y > h * 0.4 && y < h * 0.6 ? 50 : 0));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const shotsA = [['The price board', [40, 70, 110]], ['Alerts for a hub', [90, 60, 100]], ['A file that does not match', [50, 100, 80]]]
  .map(([caption, rgb], n) => { const bytes = png(640, 360, rgb); return { name: `${sha(bytes)}.png`, bytes, caption, wrong: n === 2 }; });
const shotArr = port => shotsA.map(x => ({ url: `http://127.0.0.1:${port}/v1/shots/${x.name}`, sha256: x.name.slice(0, 64), size: x.bytes.length, width: 640, height: 360, caption: x.caption }));

const id = tag => `dev.example.demo.${tag}`;
const archives = {
  'alpha-1.0.0.zip': plugin(id('alpha'), 'Demo Alpha', 'Alpha Author', '1.0.0', NET),
  'beta-1.0.0.zip': plugin(id('beta'), 'Demo Beta', 'Beta Author', '1.0.0', NOTIFY),
  'stall-1.0.0.zip': plugin(id('stall'), 'Demo Stall', 'Stall Author', '1.0.0', NOTIFY, 400_000),
  'night-2.1.0.zip': theme(id('night'), 'Demo Night', 'Halvard Quill', '2.1.0'),
  'bad-2.0.0.zip': plugin(id('bad'), 'Demo Bad Helper', 'Unknown Publisher', '2.0.0', NOTIFY),
  'upd-1.0.0.zip': plugin(id('upd'), 'Demo Update', 'Update Author', '1.0.0', NOTIFY),
  'upd-1.1.0.zip': plugin(id('upd'), 'Demo Update', 'Update Author', '1.1.0', NOTIFY),
  'upd-1.2.0.zip': plugin(id('upd'), 'Demo Update', 'Update Author', '1.2.0', NET),
};
const url = (port, name) => `http://127.0.0.1:${port}/v1/archives/${name}`;
const ver = (port, version, archive, permissions = NOTIFY) => ({ version, released: '2026-10-01', changes: '', archive: { url: url(port, archive), sha256: sha(archives[archive]), size: archives[archive].length }, engines: '^1.0.0', permissions });

// A fixed port (FAKE_MARKET_PORT to change it): the app's cached index is tied to the address, so a restart on another port would refuse it.
const server = spawn(process.execPath, [path.join(host, 'test', 'fake-release', 'server.mjs')], { env: { ...process.env, FAKE_RELEASE_PORT: process.env.FAKE_MARKET_PORT || '43517' }, stdio: ['pipe', 'pipe', 'inherit'] }); // it ends when its stdin closes
const first = await new Promise((resolve, reject) => {
  let buf = '';
  server.stdout.on('data', c => { buf += c; const i = buf.indexOf('\n'); if (i >= 0) resolve(buf.slice(0, i)); });
  server.once('exit', () => reject(new Error('the fake server exited')));
});
const m = /^FAKE_RELEASE (\d+) ([0-9a-f]{32})$/.exec(first.trim());
if (!m) { console.error('bad first line from the fake server'); server.kill(); process.exit(1); }
const port = Number(m[1]), token = m[2];

const published = new Set(); // 'update', 'escalate', 'revoke': what the stdin commands have done so far
let tick = 0;
const build = () => {
const now = Date.now() + 1000 * tick++; // each build is newer than the one before (the client refuses a catalog older than the newest seen)
const generated = new Date(Math.floor((now - 3_600_000) / 1000) * 1000).toISOString().replace(/\.000Z$/, 'Z');
const expires = new Date(Math.floor((stateArg === 'stale' ? now - 1_800_000 : now + 60 * 86_400_000) / 1000) * 1000).toISOString().replace(/\.000Z$/, 'Z');
const entry = (tag, name, author, summary, categories, versions, extra = {}) => ({ id: id(tag), type: 'plugin', name, author, summary, description: summary, categories, source: null, versions: tag === 'alpha' ? versions.map(v => ({ ...v, screenshots: shotArr(port) })) : versions, ...extra });
const catalog = {
  schema: 1, generated, revoked: [{ id: id('bad'), versions: '*', reason: 'It asked for scopes it did not use.', date: '2026-10-12' },
    ...(published.has('revoke') ? [{ id: id('alpha'), versions: '*', reason: 'Demo: revoked while running.', date: '2026-10-27' }] : [])],
  plugins: [
    entry('alpha', 'Demo Alpha', 'Alpha Author', 'Price alerts for the hubs.', ['tools'], [ver(port, '1.0.0', 'alpha-1.0.0.zip', NET)], { source: 'https://github.com/example/demo-alpha' }),
    entry('beta', 'Demo Beta', 'Beta Author', 'Its download does not match the signed list.', ['tools'], [ver(port, '1.0.0', 'beta-1.0.0.zip')]),
    entry('stall', 'Demo Stall', 'Stall Author', 'Its download never ends.', ['intel'], [ver(port, '1.0.0', 'stall-1.0.0.zip')]),
    { id: id('night'), type: 'theme', name: 'Demo Night', author: 'Halvard Quill', summary: 'Four soft colour sets.', description: 'Four soft colour sets.', categories: ['themes'], source: null,
      versions: [{ version: '2.1.0', released: '2026-10-02', changes: '', archive: { url: url(port, 'night-2.1.0.zip'), sha256: sha(archives['night-2.1.0.zip']), size: archives['night-2.1.0.zip'].length } }] },
    entry('bad', 'Demo Bad Helper', 'Unknown Publisher', 'Tracks ISK per hour.', ['tools'], [ver(port, '2.0.0', 'bad-2.0.0.zip')]),
    entry('upd', 'Demo Update', 'Update Author', 'Install 1.0.0, then publish 1.1.0 or 1.2.0 from the test terminal.', ['industry'], [...(published.has('escalate') ? [ver(port, '1.2.0', 'upd-1.2.0.zip', NET)] : []), ...(published.has('update') ? [ver(port, '1.1.0', 'upd-1.1.0.zip')] : []), ver(port, '1.0.0', 'upd-1.0.0.zip')]),
  ],
};
const files = Object.fromEntries(Object.entries(archives).map(([n, b]) => [n, { data: b.toString('base64'), ...(n.startsWith('beta') ? { mode: 'wrong' } : n.startsWith('stall') ? { mode: 'stall' } : {}) }]));
const shots = Object.fromEntries(shotsA.map(x => [x.name, { data: x.bytes.toString('base64'), ...(x.wrong ? { mode: 'wrong' } : {}) }]));
return { index: { head: { schema: 1, generated, expires }, catalog, archives: files, shots, ...(stateArg === 'offline' ? { headStatus: 503 } : {}), ...(stateArg === 'unverified' ? { signWith: 'release' } : {}) } };
};
const ctl = (method, p) => new Promise((resolve, reject) => {
  const r = http.request({ hostname: '127.0.0.1', port, path: p, method, headers: { 'X-Control-Token': token } }, res => {
    const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve(Buffer.concat(chunks).toString()));
  });
  r.on('error', reject); r.end();
});
const push = () => new Promise((resolve, reject) => {
  const data = Buffer.from(JSON.stringify(build()));
  const r = http.request({ hostname: '127.0.0.1', port, path: '/__control', method: 'POST', headers: { 'X-Control-Token': token, 'Content-Type': 'application/json', 'Content-Length': data.length } }, res => { res.resume(); res.on('end', resolve); });
  r.on('error', reject); r.end(data);
});
await push();
console.log(`Fake plugin index${stateArg ? ` (state: ${stateArg})` : ''} on 127.0.0.1:${port}. Start a test build with:`);
console.log(`EVECYNO_TEST_INDEX_URL=http://127.0.0.1:${port}/v1/index.json`);
if (stateArg && stateArg !== 'stale') console.log('The list is cached by the first successful run: start the app once without --state, then again with it, to see the kept list.');
console.log('Stdin, after installing the demo plugins: `update` (Demo Update 1.1.0, a plain update), `escalate` (Demo Update 1.2.0, asks for a server: Review), `revoke` (Demo Alpha is revoked); `log` and `clear` show and reset the requests the app made. The app asks at its start.');
const command = async l => {
  const c = l.trim();
  if (c === 'log' || c === 'clear') { // what the app asked since the last `clear` (the "Check for updates" switch off sends nothing)
    const r = await ctl(c === 'log' ? 'GET' : 'POST', c === 'log' ? '/__control/log' : '/__control/clear');
    console.log(c === 'log' ? `requests: ${JSON.stringify(JSON.parse(r).map(x => x.path ?? x.event))}` : 'cleared');
    return;
  }
  if (!['update', 'escalate', 'revoke'].includes(c)) { console.log('update | escalate | revoke | log | clear'); return; }
  published.add(c); await push(); console.log(`published: ${c}`);
};
readline.createInterface({ input: process.stdin }).on('line', command);
// --commands-file <path>: the same commands from the lines appended to a file (a shell without a usable stdin pipe, such as a hidden Windows task).
const cf = process.argv.includes('--commands-file') ? process.argv[process.argv.indexOf('--commands-file') + 1] : '';
if (cf) {
  let seen = fs.existsSync(cf) ? fs.readFileSync(cf, 'utf8').split(/\r?\n/).length - 1 : 0;
  setInterval(async () => {
    if (!fs.existsSync(cf)) return;
    const lines = fs.readFileSync(cf, 'utf8').split(/\r?\n/).slice(0, -1);
    for (; seen < lines.length; seen++) await command(lines[seen]);
  }, 500).unref?.();
}
const quit = () => { server.stdin.end(); setTimeout(() => process.exit(0), 200); };
process.on('SIGINT', quit);
process.on('SIGTERM', quit);
server.once('exit', () => process.exit(0));
