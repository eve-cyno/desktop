// A fake release server for trying the updater by hand. Test builds only: nothing ships it, and it signs
// with the committed TEST release key (a product build never trusts it).
//
//   npm --prefix host run build:test        (once: the server needs dist/blake2b.js)
//   npm --prefix host run dist:linux:test   (the file it serves by default: host/release-test/EVE-Cyno-test.AppImage)
//   npm --prefix host run fake-release -- [--version 0.0.2] [--file <path>] [--platform linux-x64|win32-x64] [--tamper]
//
// It prints the address and the environment to start the test build with. The app (0.0.1) sees the file as the new release; for a real
// Linux swap copy the AppImage to a throwaway folder and point EVECYNO_TEST_APPIMAGE at the copy. Type a line on stdin to change the
// scenario while it runs: `tamper` (the manifest changes after signing: no notice), `ok`, `log` (requests seen), `quit`.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const host = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d);
const platform = arg('--platform', process.platform === 'win32' ? 'win32-x64' : 'linux-x64');
const version = arg('--version', '0.0.2');
const file = path.resolve(arg('--file', path.join(host, 'release-test', platform === 'win32-x64' ? 'EVE-Cyno-test.exe' : 'EVE-Cyno-test.AppImage')));
if (!['linux-x64', 'win32-x64'].includes(platform)) { console.error('--platform: linux-x64 or win32-x64'); process.exit(2); }
if (!/^\d+\.\d+\.\d+$/.test(version)) { console.error('--version: a plain x.y.z'); process.exit(2); }
if (!fs.existsSync(path.join(host, 'dist', 'blake2b.js'))) { console.error('Build first: npm --prefix host run build:test'); process.exit(2); }
if (!fs.existsSync(file)) { console.error(`Missing ${file}: build it (dist:linux:test or dist:win:test) or pass --file`); process.exit(2); }

const proc = spawn(process.execPath, [path.join(host, 'test', 'fake-release', 'server.mjs')], { stdio: ['pipe', 'pipe', 'inherit'] });
const first = await new Promise((resolve, reject) => {
  let buf = '';
  const t = setTimeout(() => reject(new Error('the server did not start')), 15000);
  proc.stdout.on('data', c => { buf += c; const i = buf.indexOf('\n'); if (i >= 0) { clearTimeout(t); resolve(buf.slice(0, i)); } });
  proc.once('exit', () => { clearTimeout(t); reject(new Error('the server exited')); });
});
const m = /^FAKE_RELEASE (\d+) ([0-9a-f]{32})$/.exec(first.trim());
if (!m) { proc.kill(); console.error(`bad first line: ${first}`); process.exit(1); }
const port = Number(m[1]), token = m[2];
const base = `http://127.0.0.1:${port}`;
const ctl = (method, p, body) => new Promise((resolve, reject) => {
  const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  const r = http.request({ hostname: '127.0.0.1', port, path: p, method, headers: { 'X-Control-Token': token, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}) } }, res => {
    const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve(Buffer.concat(chunks).toString()));
  });
  r.on('error', reject); r.end(data);
});

const bytes = fs.readFileSync(file);
const p = `/desktop/${version}/${path.basename(file)}`;
const scenario = (tamper) => ({
  manifest: { schema: 1, channel: 'stable', version, released: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), notes: [`Test ${version}`, '- Download now when Update automatically is off.', '- Check now in the Marketplace.', '- Uninstall on an installed plugin\'s page.', '- Add characters has three steps.', '- The release notes box is taller and never hides a short note.', ...Array.from({ length: 34 }, (_, n) => `- Fix ${n + 1}: a smaller change in this long note.`)].join('\n'),
    files: { [platform]: { url: base + p, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), size: bytes.length } } },
  files: { [p]: { data: bytes.toString('base64') } },
  ...(tamper ? { tamper: true } : {}),
});
await ctl('POST', '/__control', scenario(process.argv.includes('--tamper')));

console.log(`Serving ${path.basename(file)} as ${version} (${platform}${process.argv.includes('--tamper') ? ', tampered' : ''}).`);
console.log(`EVECYNO_TEST_UPDATE_URL=${base}/desktop/stable/latest.json`);
console.log('Linux: also EVECYNO_TEST_APPIMAGE=<absolute path of a throwaway copy of the AppImage>, EVECYNO_TEST_USER_DATA=<a throwaway folder>.');
console.log('Stdin: tamper | ok | log | quit. Ctrl-C ends it.');

const quit = () => { try { proc.stdin.end(); } catch { /* gone */ } proc.kill(); process.exit(0); };
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, quit);
proc.once('exit', () => process.exit(0));
const command = async l => {
  const c = l.trim();
  if (c === 'tamper' || c === 'ok') { await ctl('POST', '/__control', scenario(c === 'tamper')); console.log(`scenario: ${c}`); }
  else if (c === 'log') console.log(JSON.stringify(JSON.parse(await ctl('GET', '/__control/log')).map(r => r.path ?? r.event)));
  else if (c === 'quit') quit();
};
// --detached: no terminal to wait for (a hidden Windows task): a closed stdin does not end it, `quit` or a signal does.
// --commands-file <path>: the same commands from lines appended to a file.
const detached = process.argv.includes('--detached');
readline.createInterface({ input: process.stdin }).on('line', command).on('close', () => { if (!detached) quit(); });
const cf = arg('--commands-file', '');
if (cf) {
  let seen = fs.existsSync(cf) ? fs.readFileSync(cf, 'utf8').split(/\r?\n/).length - 1 : 0;
  setInterval(async () => {
    if (!fs.existsSync(cf)) return;
    const lines = fs.readFileSync(cf, 'utf8').split(/\r?\n/).slice(0, -1);
    for (; seen < lines.length; seen++) await command(lines[seen]);
  }, 500);
}
