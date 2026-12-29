// Node-only self-test of the release tooling: node dist/selftest-release.js
// scripts/release-assemble.mjs, release-verify.mjs and release-build.sh run as child processes, each with a throwaway HOME. Everything
// lives in a temp dir: fake product artifacts, release folders, signatures made with the committed TEST keys only (the product's secret
// keys live in GitHub Actions secrets and an encrypted backup, never in a test), a file server on 127.0.0.1 for --live, and a scratch git
// repository with stub `go` and `npm` for release-build.sh. Nothing is signed with a real key, nothing is uploaded, nothing reaches the
// network.
import * as cp from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as v8 from 'node:v8';
import * as vm from 'node:vm';
import { blake2b512 } from './blake2b';
import { RELEASE_URL_PREFIX, parseReleaseManifest, releaseComment } from './updater/manifest';
import { PRODUCT_KEYS } from './trustkeys';
import { MARKET_URL_PREFIX, parseCatalog, parseIndexHead } from './market/indexformat';
import { selftest } from './selfcheck';

const suite = selftest('release');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra.replace(/\r?\n/g, ' | ').slice(0, 700) : ''}`); // one line per check
};
const WIN = process.platform === 'win32';
// Git for Windows' bash, as test.ps1 uses: the bash on a Windows PATH is often the WSL launcher, which does not run these lines.
const BASH = WIN ? [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter((d): d is string => !!d).map(d => path.join(d, 'Git', 'bin', 'bash.exe')).find(f => fs.existsSync(f)) ?? 'bash' : 'bash';
const ROOT = path.resolve(__dirname, '..', '..');
const SCRIPTS = path.join(ROOT, 'scripts');
const KEYS = path.join(ROOT, 'host', 'test', 'keys');
const VERSION = (JSON.parse(fs.readFileSync(path.join(ROOT, 'host', 'package.json'), 'utf8')) as { version: string }).version;
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
const J = JSON.stringify;
// Test-local git trust (never the global config): a checkout owned by another user (Windows: "dubious ownership") still works for the test's own git
// calls (the `-c` below) and for the git the release scripts run (the environment form of the same command-line setting).
const GIT_TRUST = ['-c', 'safe.directory=*'];
const GIT_TRUST_ENV: Record<string, string> = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: '*' };
const canon = (v: unknown): unknown => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon((v as Record<string, unknown>)[k])])) : v);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-rel-'));
const mk = (...p: string[]) => { const d = path.join(TMP, ...p); fs.mkdirSync(d, { recursive: true }); return d; };
const HOME = mk('home');
const outputs: string[] = []; // every child's stdout and stderr: checked for absolute paths at the end

// ---- the test signer (the committed TEST secrets; minisign's secret-key layout) ------------------------------------------------------
const signerOf = (priv: crypto.KeyObject, id: Buffer) => (data: Buffer, trusted: string, alg: 'ED' | 'Ed' = 'ED'): string => {
  const sig = crypto.sign(null, alg === 'ED' ? blake2b512(data) : data, priv), global = crypto.sign(null, Buffer.concat([sig, Buffer.from(trusted)]), priv);
  return ['untrusted comment: signature from the selftest (TEST key)', Buffer.concat([Buffer.from(alg), id, sig]).toString('base64'), `trusted comment: ${trusted}`, global.toString('base64'), ''].join('\n');
};
function testSigner(name: 'test-release' | 'test-index') {
  const body = Buffer.from(fs.readFileSync(path.join(KEYS, `${name}.key`), 'utf8').split(/\r?\n/)[1], 'base64');
  const id = body.subarray(54, 62), seed = body.subarray(62, 94), pub = body.subarray(94, 126);
  const priv = crypto.createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', d: seed.toString('base64url'), x: pub.toString('base64url') }, format: 'jwk' });
  return signerOf(priv, Buffer.from(id));
}
/** A throwaway minisign key made in this run (--key): its public key as a .pub file in the temp dir, its id and its signer. */
function throwawayKey(name: string): { pub: string; keyId: string; sign: ReturnType<typeof signerOf> } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const id = crypto.randomBytes(8), raw = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url');
  const keyId = Buffer.from(id).reverse().toString('hex').toUpperCase();
  const pub = path.join(TMP, 'ix-keys', `${name}.pub`);
  fs.mkdirSync(path.dirname(pub), { recursive: true });
  fs.writeFileSync(pub, `untrusted comment: minisign public key ${keyId}\n${Buffer.concat([Buffer.from('Ed'), id, raw]).toString('base64')}\n`);
  return { pub, keyId, sign: signerOf(privateKey, id) };
}
const signRelease = testSigner('test-release'), signIndex = testSigner('test-index');
const RELEASE_COMMENT = (v: string) => `eve-cyno-desktop release stable ${v}`; // literal on purpose: a drift in releaseComment shows here

// ---- children -----------------------------------------------------------------------------------------------------------------------
type Out = { code: number | null; out: string; err: string; all: string };
function run(file: string, args: string[], o: { cwd: string; env?: Record<string, string>; node?: boolean }): Promise<Out> {
  return new Promise(resolve => {
    const started = Date.now();
    // A small environment of our own (Windows needs its system variables too); the home is a throwaway one on every OS.
    const base: Record<string, string> = WIN ? Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => typeof e[1] === 'string')) : { PATH: process.env.PATH ?? '', LANG: 'C.UTF-8' };
    for (const k of ['MINISIGN_CONFIG_DIR', 'EVECYNO_TEST_RELEASE_BASE', 'EVECYNO_RELEASE_BUCKET']) delete base[k];
    const env: Record<string, string> = { ...base, ...GIT_TRUST_ENV, HOME, USERPROFILE: HOME, ...(o.env ?? {}) };
    if (o.env?.HOME) env.USERPROFILE = o.env.HOME;
    const p = o.node === false ? cp.spawn(file, args, { cwd: o.cwd, env }) : cp.spawn(process.execPath, [file, ...args], { cwd: o.cwd, env });
    let out = '', err = '';
    p.stdout.on('data', (c: Buffer) => { out += c.toString(); });
    p.stderr.on('data', (c: Buffer) => { err += c.toString(); });
    const t = setTimeout(() => p.kill('SIGKILL'), 120_000);
    p.on('close', code => { clearTimeout(t); const ms = Date.now() - started; if (ms > 20_000) console.log(`INFO slow child ${path.basename(file)} ${ms}`); outputs.push(out, err); resolve({ code, out, err, all: out + err }); });
  });
}
const assemble = (args: string[], cwd = TMP, env: Record<string, string> = {}) => run(path.join(SCRIPTS, 'release-assemble.mjs'), args, { cwd, env });
const verify = (args: string[], cwd = TMP, env: Record<string, string> = {}) => run(path.join(SCRIPTS, 'release-verify.mjs'), args, { cwd, env });

// ---- fake product artifacts -----------------------------------------------------------------------------------------------------------
const payload = (seed: string, n: number): Buffer => {
  const out = Buffer.alloc(n);
  for (let off = 0, i = 0; off < n; i++) { const h = crypto.createHash('sha256').update(`${seed}:${i}`).digest(); h.copy(out, off); off += h.length; }
  return out;
};
// A type 2 AppImage starts as an ELF file with "AI" 0x02 at offset 8; the installer is a PE file ("MZ").
const APPIMAGE = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0, 0x41, 0x49, 0x02, 0, 0, 0, 0, 0]), payload('appimage', 300_000)]);
const INSTALLER = Buffer.concat([Buffer.from('MZ'), payload('installer', 200_000)]);
const LIN = 'EVE-Cyno.AppImage', WINEXE = (version: string) => `EVE-Cyno-${version}-setup.exe`;
const build = mk('build');
fs.writeFileSync(path.join(build, LIN), APPIMAGE);
fs.writeFileSync(path.join(build, WINEXE(VERSION)), INSTALLER);
const ART_LIN = path.join(build, LIN), ART_WIN = path.join(build, WINEXE(VERSION));

const readJson = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'));
const copyRelease = (src: string, name: string, version = VERSION) => { const d = path.join(mk(name), version); fs.cpSync(src, d, { recursive: true }); return d; };
const failLines = (o: Out) => o.out.split('\n').filter(l => l.startsWith('FAIL '));
const putLines = (o: Out) => o.out.split('\n').filter(l => l.includes('r2 object put'));
const fakeSecret = (kdf: 'Sc' | 'plain') => {
  const b = crypto.randomBytes(158);
  b.write('Ed', 0, 'latin1');
  if (kdf === 'Sc') b.write('Sc', 2, 'latin1'); else { b[2] = 0; b[3] = 0; }
  return `untrusted comment: minisign encrypted secret key\n${b.toString('base64')}\n`;
};

async function assembleChecks(): Promise<string> {
  const o = await assemble([VERSION, ART_LIN, ART_WIN, '--out', path.join(TMP, 'rel')]);
  const dir = path.join(TMP, 'rel', VERSION);
  let parsed: ReturnType<typeof parseReleaseManifest> | null = null;
  let raw: Record<string, unknown> = {};
  try { const bytes = fs.readFileSync(path.join(dir, 'latest.json')); raw = JSON.parse(bytes.toString('utf8')); parsed = parseReleaseManifest(bytes); } catch { /* checked below */ }
  const lin = parsed?.files['linux-x64'], win = parsed?.files['win32-x64'];
  const released = Date.parse(String(raw.released ?? ''));
  check('RL-assemble', o.code === 0 && parsed !== null && J(canon(parsed)) === J(canon(raw)) && parsed.version === VERSION && parsed.channel === 'stable' && parsed.schema === 1
    && lin?.url === `${RELEASE_URL_PREFIX}${VERSION}/${LIN}` && win?.url === `${RELEASE_URL_PREFIX}${VERSION}/${WINEXE(VERSION)}`
    && lin?.url.startsWith(RELEASE_URL_PREFIX + VERSION + '/') && lin?.size === APPIMAGE.length && lin?.sha256 === sha(APPIMAGE) && win?.size === INSTALLER.length && win?.sha256 === sha(INSTALLER)
    && fs.readFileSync(path.join(dir, LIN)).equals(APPIMAGE) && fs.readFileSync(path.join(dir, WINEXE(VERSION))).equals(INSTALLER)
    && Math.abs(Date.now() - released) < 10 * 60_000 && parsed.notes === `EVE-Cyno ${VERSION}` && !fs.existsSync(path.join(dir, 'latest.json.minisig'))
    && fs.readdirSync(dir).sort().join('|') === [LIN, WINEXE(VERSION), 'latest.json'].sort().join('|'), `${o.code} ${o.err} ${J(parsed)}`);
  // RL-comment: the signing command it prints (scripts/release-sign.sh, the signing workflow), for this folder's latest.json with the exact
  // trusted comment the app requires.
  const signLine = o.out.split('\n').find(l => l.trim().startsWith('scripts/release-sign.sh ')) ?? '';
  const signArgs = /^scripts\/release-sign\.sh (\S+) release "([^"]+)"$/.exec(signLine.trim());
  check('RL-comment', !!signArgs && path.resolve(ROOT, signArgs[1]) === path.join(dir, 'latest.json') && signArgs[2] === RELEASE_COMMENT(VERSION)
    && releaseComment('stable', VERSION) === RELEASE_COMMENT(VERSION) && !/minisign -S|eve-cyno-keys|transfer stick/.test(o.out)
    && /It waits for the approval on the phone.*APPROVE ON THE PHONE/s.test(o.out), signLine);
  // RL-upload-order: the artifacts first, then latest.json.minisig, then latest.json last; only the last two with no-cache.
  const puts = putLines(o);
  const key = (l: string) => /"\$EVECYNO_RELEASE_BUCKET\/([^"]+)"/.exec(l)?.[1] ?? '';
  const keys = puts.map(key);
  const file = (l: string) => /--file=(\S+)/.exec(l)?.[1] ?? '';
  const artifacts = [`desktop/${VERSION}/${LIN}`, `desktop/${VERSION}/${WINEXE(VERSION)}`];
  check('RL-upload-order', puts.length === 4 && artifacts.includes(keys[0]) && artifacts.includes(keys[1]) && keys[0] !== keys[1]
    && keys[2] === 'desktop/stable/latest.json.minisig' && keys[3] === 'desktop/stable/latest.json'
    && !puts[0].includes('no-cache') && !puts[1].includes('no-cache') && puts[2].includes('--cache-control=no-cache') && puts[3].includes('--cache-control=no-cache')
    && puts.every(l => !path.isAbsolute(file(l)) && (fs.existsSync(path.resolve(ROOT, file(l))) || file(l).endsWith('latest.json.minisig')))
    && path.resolve(ROOT, file(puts[3])) === path.join(dir, 'latest.json') && path.resolve(ROOT, file(puts[2])) === path.join(dir, 'latest.json.minisig')
    && puts.every(l => l.includes('--remote') && !/token|secret|password|access.?key/i.test(l)), puts.join(' | '));
  const verifyLine = o.out.split('\n').find(l => l.trim().startsWith('node scripts/release-verify.mjs ') && !l.includes('--live')) ?? '';
  check('RL-assemble-prints-verify', path.resolve(ROOT, verifyLine.trim().split(' ')[2] ?? '') === dir && o.out.includes(`node scripts/release-verify.mjs --live ${VERSION}`), o.out);
  // One platform only (`-`): the manifest names only that file; the uploads skip the other.
  const one = await assemble([VERSION, ART_LIN, '-', '--out', path.join(TMP, 'rel-one')]);
  let oneParsed: ReturnType<typeof parseReleaseManifest> | null = null;
  try { oneParsed = parseReleaseManifest(fs.readFileSync(path.join(TMP, 'rel-one', VERSION, 'latest.json'))); } catch { /* checked below */ }
  check('RL-assemble-one-platform', one.code === 0 && oneParsed !== null && Object.keys(oneParsed.files).join() === 'linux-x64' && putLines(one).length === 3
    && !fs.existsSync(path.join(TMP, 'rel-one', VERSION, WINEXE(VERSION))), `${one.code} ${one.err}`);
  // Notes from a file, validated by the app's parser (too long: refused, nothing kept).
  const notesFile = path.join(TMP, 'notes.txt');
  fs.writeFileSync(notesFile, 'Fixes and a new tile.\r\nSee Discord.\n');
  const n1 = await assemble([VERSION, ART_LIN, ART_WIN, '--notes', notesFile, '--out', path.join(TMP, 'rel-notes')]);
  const nOk = n1.code === 0 && readJson(path.join(TMP, 'rel-notes', VERSION, 'latest.json')).notes === 'Fixes and a new tile.\nSee Discord.';
  fs.writeFileSync(notesFile, 'x'.repeat(2001));
  const n2 = await assemble([VERSION, ART_LIN, ART_WIN, '--notes', notesFile, '--out', path.join(TMP, 'rel-notes-long')]);
  check('RL-assemble-notes', nOk && n2.code === 1 && /REFUSED: the app would not accept this manifest/.test(n2.err) && !fs.existsSync(path.join(TMP, 'rel-notes-long', VERSION)), `${n1.code} ${n2.code} ${n2.err}`);
  // Every printed path is one shell word naming the folder relative to the repository root (a folder name with a space
  // and a quote here), as in index-build.mjs.
  const qOut = path.join(TMP, "rel q'uote");
  const q = await assemble([VERSION, ART_LIN, '-', '--out', qOut]);
  const qRel = path.relative(ROOT, path.join(qOut, VERSION)).split(path.sep).join('/');
  const words = (line: string) => cp.spawnSync(BASH, ['-c', `set -- ${line}; printf '%s\\n' "$@"`], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  const qLines = q.out.split('\n').map(l => l.trim());
  const qSign = qLines.filter(l => l.startsWith('scripts/release-sign.sh '));
  const qVerify = qLines.find(l => l.startsWith('node scripts/release-verify.mjs ') && !l.includes('--live')) ?? '';
  const qFiles = putLines(q).map(l => words(l.trim()).find(w => w.startsWith('--file=')) ?? '');
  check('RL-assemble-quoted', q.code === 0 && qSign.length === 1 && qSign[0].includes("'\\''")
    && J(words(qSign[0])) === J(['scripts/release-sign.sh', `${qRel}/latest.json`, 'release', RELEASE_COMMENT(VERSION)])
    && J(words(qVerify)) === J(['node', 'scripts/release-verify.mjs', qRel])
    && J(qFiles) === J([`--file=${qRel}/${LIN}`, `--file=${qRel}/latest.json.minisig`, `--file=${qRel}/latest.json`]), `${q.code} ${q.err} | ${qSign.join()} | ${qVerify} | ${putLines(q).join(' | ')}`);
  // Windows: a release folder on another drive (or a UNC share) has no path relative to the repository (relToRoot answers null, checked
  // in IXT-build-other-drive): refused before anything is written, so nothing is ever printed absolute.
  const asrc = fs.readFileSync(path.join(SCRIPTS, 'release-assemble.mjs'), 'utf8');
  const at = (s: string) => asrc.indexOf(s);
  check('RL-assemble-other-drive', /const dirRel = relToRoot\(dir\);\nif \(dirRel === null\) fail\(/.test(asrc) && at('const dirRel = relToRoot(dir);') < at('fs.mkdirSync(dir')
    && !/path\.relative\(ROOT/.test(asrc));
  return dir;
}

async function assembleRefusals(): Promise<void> {
  const out = (n: string) => ['--out', path.join(TMP, `ref-${n}`)];
  const r: Record<string, Out> = {};
  r.usage = await assemble([VERSION, ART_LIN]);
  r.badVersion = await assemble(['0.1.0-rc.1', ART_LIN, ART_WIN, ...out('v')]);
  r.otherVersion = await assemble(['9.9.9', ART_LIN, path.join(build, WINEXE('9.9.9')), ...out('o')]);
  check('RL-assemble-usage', r.usage.code === 2 && r.badVersion.code === 2 && r.otherVersion.code === 1 && /host\/package\.json says/.test(r.otherVersion.err),
    `${r.usage.code} ${r.badVersion.code} ${r.otherVersion.code} ${r.otherVersion.err}`);
  // Test packages and other versions' installers are refused by name; files that are no AppImage or installer by their first bytes.
  const t = mk('wrong');
  fs.writeFileSync(path.join(t, 'EVE-Cyno-test.AppImage'), APPIMAGE);
  fs.writeFileSync(path.join(t, 'EVE-Cyno-test.exe'), INSTALLER);
  fs.writeFileSync(path.join(t, WINEXE('0.0.0')), INSTALLER);
  const fake = mk('wrong', 'fake');
  fs.writeFileSync(path.join(fake, LIN), 'not an AppImage at all, just text');
  fs.writeFileSync(path.join(fake, WINEXE(VERSION)), APPIMAGE);
  r.testLin = await assemble([VERSION, path.join(t, 'EVE-Cyno-test.AppImage'), ART_WIN, ...out('tl')]);
  r.testWin = await assemble([VERSION, ART_LIN, path.join(t, 'EVE-Cyno-test.exe'), ...out('tw')]);
  r.oldWin = await assemble([VERSION, ART_LIN, path.join(t, WINEXE('0.0.0')), ...out('ow')]);
  r.fakeLin = await assemble([VERSION, path.join(fake, LIN), ART_WIN, ...out('fl')]);
  r.fakeWin = await assemble([VERSION, ART_LIN, path.join(fake, WINEXE(VERSION)), ...out('fw')]);
  r.none = await assemble([VERSION, '-', '-', ...out('n')]);
  r.missing = await assemble([VERSION, path.join(t, 'nowhere', LIN), '-', ...out('m')]);
  const names = ['testLin', 'testWin', 'oldWin', 'fakeLin', 'fakeWin', 'none', 'missing'];
  check('RL-assemble-refuses-non-product', names.every(n => r[n].code === 1 && r[n].err.includes('REFUSED')) && /test packages are never released/.test(r.testLin.err)
    && /not an AppImage/.test(r.fakeLin.err) && /not a Windows executable/.test(r.fakeWin.err) && names.every(n => !fs.existsSync(path.join(TMP, `ref-${n}`, VERSION))),
    names.map(n => `${n}=${r[n].code}`).join(' '));
  if (!WIN) {
    const l = mk('link');
    fs.symlinkSync(ART_LIN, path.join(l, LIN));
    r.link = await assemble([VERSION, path.join(l, LIN), ART_WIN, ...out('l')]);
    check('RL-assemble-refuses-link', r.link.code === 1 && /not a regular file/.test(r.link.err), r.link.err);
  }
  // An existing release folder is never assembled over (its signature would no longer match).
  r.again = await assemble([VERSION, ART_LIN, ART_WIN, '--out', path.join(TMP, 'rel')]);
  check('RL-assemble-refuses-existing', r.again.code === 1 && /exists: remove it/.test(r.again.err) && !fs.existsSync(path.join(TMP, 'rel', VERSION, 'latest.json.minisig')), r.again.err);
}

async function verifyChecks(dir: string): Promise<void> {
  const json = fs.readFileSync(path.join(dir, 'latest.json'));
  fs.writeFileSync(path.join(dir, 'latest.json.minisig'), signRelease(json, RELEASE_COMMENT(VERSION)));
  const ok = await verify([dir, '--test-key']);
  check('RL-verify-ok', ok.code === 0 && ok.out.includes(`VERIFY OK ${VERSION}`) && failLines(ok).length === 0 && ok.out.includes(`PASS ${LIN}`) && ok.out.includes(`PASS ${WINEXE(VERSION)}`)
    && ok.out.includes('NOTE --test-key'), ok.all);
  // A flipped byte anywhere names the file and exits 1.
  const flip = (f: string, at: number) => { const b = fs.readFileSync(f); b[at] ^= 0x01; fs.writeFileSync(f, b); };
  const t1 = copyRelease(dir, 'tamper-lin'); flip(path.join(t1, LIN), 150_000);
  const t2 = copyRelease(dir, 'tamper-win'); flip(path.join(t2, WINEXE(VERSION)), 7);
  const t3 = copyRelease(dir, 'tamper-json'); fs.appendFileSync(path.join(t3, 'latest.json'), ' ');
  const t4 = copyRelease(dir, 'tamper-short'); fs.truncateSync(path.join(t4, LIN), APPIMAGE.length - 1);
  const t5 = copyRelease(dir, 'tamper-gone'); fs.rmSync(path.join(t5, WINEXE(VERSION)));
  const v1 = await verify([t1, '--test-key']), v2 = await verify([t2, '--test-key']), v3 = await verify([t3, '--test-key']), v4 = await verify([t4, '--test-key']), v5 = await verify([t5, '--test-key']);
  const names = (o: Out, n: string) => o.code === 1 && failLines(o).some(l => l.startsWith(`FAIL ${n}`)) && o.out.includes('VERIFY FAILED');
  check('RL-verify-tampered', names(v1, `${LIN}: its SHA-256`) && failLines(v1).length === 1 && names(v2, `${WINEXE(VERSION)}: its SHA-256`) && failLines(v2).length === 1
    && names(v3, 'signature of latest.json') && names(v4, `${LIN}: ${APPIMAGE.length - 1} bytes`) && names(v5, `${WINEXE(VERSION)}: missing`),
    [v1, v2, v3, v4, v5].map(o => `${o.code} ${failLines(o).join(' / ')}`).join(' | '));
  // Release keys only: a manifest signed with the index key (the same bytes and comment) is refused, so is a legacy signature, a comment
  // for another purpose, version or channel, a missing signature and a folder named after another version.
  const sigVariant = async (name: string, sigText: string) => { const d = copyRelease(dir, name); fs.writeFileSync(path.join(d, 'latest.json.minisig'), sigText); return verify([d, '--test-key']); };
  const idx = await sigVariant('sig-index', signIndex(json, RELEASE_COMMENT(VERSION)));
  const legacy = await sigVariant('sig-legacy', signRelease(json, RELEASE_COMMENT(VERSION), 'Ed'));
  const cIndex = await sigVariant('sig-c-index', signRelease(json, `eve-cyno-desktop index stable ${VERSION}`));
  const cVersion = await sigVariant('sig-c-version', signRelease(json, RELEASE_COMMENT('9.9.9')));
  const cChannel = await sigVariant('sig-c-channel', signRelease(json, `eve-cyno-desktop release beta ${VERSION}`));
  const noSig = copyRelease(dir, 'sig-none'); fs.rmSync(path.join(noSig, 'latest.json.minisig'));
  const vNoSig = await verify([noSig, '--test-key']);
  const other = copyRelease(dir, 'other-version', '0.0.2');
  const vOther = await verify([other, '--test-key']);
  check('RL-verify-release-key-only', names(idx, 'signature of latest.json: signed with a key that is not a release key'), idx.all);
  check('RL-verify-refuses', names(legacy, 'signature of latest.json: a legacy signature') && names(cIndex, 'trusted comment') && names(cVersion, 'trusted comment')
    && names(cChannel, 'trusted comment') && names(vNoSig, 'latest.json.minisig: missing') && names(vOther, 'version: the manifest is'),
    [legacy, cIndex, cVersion, cChannel, vNoSig, vOther].map(o => `${o.code} ${failLines(o).join(' / ')}`).join(' | '));
  // The release layout beyond the parser: each URL names this version's folder and the published name; a manifest naming no file fails.
  const signedVariant = async (name: string, edit: (m: Record<string, any>) => void) => {
    const d = copyRelease(dir, name);
    const m = readJson(path.join(d, 'latest.json')); edit(m);
    const bytes = Buffer.from(JSON.stringify(m, null, 2) + '\n');
    fs.writeFileSync(path.join(d, 'latest.json'), bytes);
    fs.writeFileSync(path.join(d, 'latest.json.minisig'), signRelease(bytes, RELEASE_COMMENT(VERSION)));
    return verify([d, '--test-key']);
  };
  const urls = await signedVariant('url-layout', m => { m.files['linux-x64'].url = `${RELEASE_URL_PREFIX}${VERSION}/Other.AppImage`; m.files['win32-x64'].url = `${RELEASE_URL_PREFIX}0.0.9/${WINEXE(VERSION)}`; });
  const empty = await signedVariant('no-files', m => { m.files = {}; });
  check('RL-verify-url-layout', urls.code === 1 && failLines(urls).length === 2 && failLines(urls).some(l => l.startsWith('FAIL url of linux-x64'))
    && failLines(urls).some(l => l.startsWith('FAIL url of win32-x64')) && empty.code === 1 && failLines(empty).some(l => l.startsWith('FAIL files: the manifest names no file')), `${urls.all} | ${empty.all}`);
  // latest.json itself: a regular file (not a link) within the app's size cap.
  const big = copyRelease(dir, 'too-large'); fs.writeFileSync(path.join(big, 'latest.json'), Buffer.alloc(65_537, 0x20));
  const vBig = await verify([big, '--test-key']);
  let linkOk = true;
  if (!WIN) {
    const l = copyRelease(dir, 'json-link');
    fs.renameSync(path.join(l, 'latest.json'), path.join(l, 'real.json')); fs.symlinkSync('real.json', path.join(l, 'latest.json'));
    linkOk = names(await verify([l, '--test-key']), 'latest.json: not a regular file');
  }
  check('RL-verify-manifest-file', names(vBig, 'latest.json: too large') && linkOk, vBig.all);
  // The product's keys (pinned since 2026-10-22): a TEST-key signature is an unknown key to them.
  const prod = await verify([dir]);
  check('RL-verify-product-keys', PRODUCT_KEYS.release.length === 2 && prod.code === 1 && prod.out.includes('FAIL signature of latest.json: signed with a key that is not a release key')
    && !prod.out.includes('NOTE --test-key'), prod.all);
  const u1 = await verify([]), u2 = await verify([dir, '--live', VERSION]), u3 = await verify(['--live', 'v1']), u4 = await verify([path.join(TMP, 'rel'), '--test-key']);
  check('RL-verify-usage', [u1, u2, u3, u4].every(o => o.code === 2), [u1, u2, u3, u4].map(o => o.code).join());
}

// ---- --live against a local file server ------------------------------------------------------------------------------------------------
type Route = { body: Buffer; headers?: Record<string, string> };
async function serve(routes: Map<string, Route>): Promise<{ base: string; seen: { method: string; path: string }[]; close(): Promise<void> }> {
  const seen: { method: string; path: string }[] = [];
  const srv = http.createServer((req, res) => {
    seen.push({ method: req.method ?? '', path: req.url ?? '' });
    const r = req.method === 'GET' ? routes.get(req.url ?? '') : undefined;
    if (!r) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Length': r.body.length, ...(r.headers ?? {}) });
    res.end(r.body);
  });
  await new Promise<void>(ok => srv.listen(0, '127.0.0.1', ok));
  const port = (srv.address() as { port: number }).port;
  return { base: `http://127.0.0.1:${port}/desktop/`, seen, close: () => new Promise<void>(ok => { srv.closeAllConnections(); srv.close(() => ok()); }) };
}
async function liveChecks(dir: string): Promise<void> {
  const nc = { 'Cache-Control': 'no-cache' };
  const routes = (o: { lin?: Buffer; cache?: boolean } = {}) => new Map<string, Route>([
    ['/desktop/stable/latest.json', { body: fs.readFileSync(path.join(dir, 'latest.json')), headers: o.cache === false ? {} : nc }],
    ['/desktop/stable/latest.json.minisig', { body: fs.readFileSync(path.join(dir, 'latest.json.minisig')), headers: nc }],
    [`/desktop/${VERSION}/${LIN}`, { body: o.lin ?? APPIMAGE }],
    [`/desktop/${VERSION}/${WINEXE(VERSION)}`, { body: INSTALLER }],
  ]);
  const cwd = mk('live-cwd'), home = mk('live-home');
  {
    const s = await serve(routes());
    const o = await verify(['--live', VERSION, '--test-key'], cwd, { EVECYNO_TEST_RELEASE_BASE: s.base, HOME: home });
    await s.close();
    const paths = s.seen.map(r => r.path).sort();
    check('RL-live-ok', o.code === 0 && o.out.includes(`VERIFY OK ${VERSION}`) && o.out.includes('PASS latest.json is served with Cache-Control: no-cache')
      && s.seen.every(r => r.method === 'GET') && J(paths) === J([...routes().keys()].sort()), `${o.all} ${J(s.seen)}`);
    check('RL-live-writes-nothing', fs.readdirSync(cwd).length === 0 && fs.readdirSync(home).length === 0 && fs.readdirSync(dir).length === 4);
  }
  {
    const bad = Buffer.from(APPIMAGE); bad[1234] ^= 0x80;
    const s = await serve(routes({ lin: bad }));
    const o = await verify(['--live', VERSION, '--test-key'], cwd, { EVECYNO_TEST_RELEASE_BASE: s.base });
    await s.close();
    check('RL-live-tampered', o.code === 1 && failLines(o).length === 1 && failLines(o)[0].startsWith(`FAIL ${LIN}: its SHA-256`), o.all);
  }
  {
    // A published file longer than the signed size: reading stops at the signed size.
    const s = await serve(routes({ lin: Buffer.concat([APPIMAGE, Buffer.alloc(4096, 1)]) }));
    const o = await verify(['--live', VERSION, '--test-key'], cwd, { EVECYNO_TEST_RELEASE_BASE: s.base });
    await s.close();
    check('RL-live-oversize', o.code === 1 && failLines(o).length === 1 && failLines(o)[0] === `FAIL ${LIN}: more than ${APPIMAGE.length} bytes`, o.all);
  }
  {
    const s = await serve(routes({ cache: false }));
    const o = await verify(['--live', VERSION, '--test-key'], cwd, { EVECYNO_TEST_RELEASE_BASE: s.base });
    const o2 = await verify(['--live', '0.0.2', '--test-key'], cwd, { EVECYNO_TEST_RELEASE_BASE: s.base });
    await s.close();
    check('RL-live-no-cache-required', o.code === 1 && failLines(o).length === 1 && /^FAIL latest\.json: served with Cache-Control "", not no-cache/.test(failLines(o)[0]), o.all);
    check('RL-live-version', o2.code === 1 && failLines(o2).some(l => l.startsWith('FAIL version: the manifest is')), o2.all);
  }
  {
    // The local base is a test seam: only with --live and --test-key, and only a loopback http URL; refused before any request.
    const s = await serve(routes());
    const a = await verify(['--live', VERSION], cwd, { EVECYNO_TEST_RELEASE_BASE: s.base });
    const b = await verify([dir, '--test-key'], cwd, { EVECYNO_TEST_RELEASE_BASE: s.base });
    const c = await verify(['--live', VERSION, '--test-key'], cwd, { EVECYNO_TEST_RELEASE_BASE: s.base.replace('127.0.0.1', 'localhost') });
    const d = await verify(['--live', VERSION, '--test-key'], cwd, { EVECYNO_TEST_RELEASE_BASE: s.base.replace('/desktop/', '/') });
    await s.close();
    check('RL-live-test-base-guarded', [a, b, c, d].every(o => o.code === 2) && s.seen.length === 0, `${[a, b, c, d].map(o => o.code).join()} ${s.seen.length}`);
  }
}

// ---- the plugin index tools: scripts/index-build.mjs and index-verify.mjs ----------------------------------------------------
const indexBuild = (args: string[], cwd = TMP) => run(path.join(SCRIPTS, 'index-build.mjs'), args, { cwd });
const indexVerify = (args: string[], cwd = TMP, env: Record<string, string> = {}) => run(path.join(SCRIPTS, 'index-verify.mjs'), args, { cwd, env });
const IX_COMMENT = (generated: string) => `eve-cyno-index v1 ${generated}`; // literal on purpose
const stampAt = (ms: number) => new Date(Math.floor((Date.now() + ms) / 1000) * 1000).toISOString().replace('.000Z', 'Z');
const plus = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString().replace('.000Z', 'Z');
async function indexToolChecks(): Promise<void> {
  const src = mk('ix-src', 'zips');
  const zips: Record<string, Buffer> = { intel10: payload('zip intel 1.0.0', 3000), intel11: payload('zip intel 1.1.0', 4000), themes: payload('zip themes 2.0.0', 900) };
  for (const [n, b] of Object.entries(zips)) fs.writeFileSync(path.join(src, `${n}.zip`), b);
  const perms = { characters: 'selected', esi: ['esi-location.read_location.v1'], network: ['https://API.example.com'] };
  type Src = { flags?: unknown; plugins: Record<string, any>[]; revoked: unknown[] };
  const source = (): Src => ({
    flags: { 'safe-mode': false },
    plugins: [
      { id: 'dev.example.intel', type: 'plugin', name: 'Intel Board', author: 'Example Author', summary: 'Intel reports on a map', description: 'Reads chat logs.\nShows reports.',
        categories: ['intel'], source: 'https://github.com/example/intel', versions: [
          { version: '1.1.0', released: '2026-10-20', changes: 'Faster.', archive: 'zips/intel11.zip', engines: '^1.0.0', permissions: perms },
          { version: '1.0.0', released: '2026-10-01', changes: 'First release.', archive: 'zips/intel10.zip', engines: '^1.0.0', permissions: perms }] },
      { id: 'dev.example.themes', type: 'theme', name: 'Dusk Themes', author: 'Example Author', firstParty: false, summary: 'Two dark themes', description: '',
        categories: ['themes'], source: null, versions: [{ version: '2.0.0', released: '2026-10-10', changes: '', archive: 'zips/themes.zip' }] }],
    revoked: [{ id: 'dev.example.bad', versions: '*', reason: 'Malware', date: '2026-10-22' }],
  });
  let n = 0;
  const writeSrc = (v: unknown) => { const f = path.join(path.dirname(src), `index-src-${++n}.json`); fs.writeFileSync(f, JSON.stringify(v, null, 2)); return f; };
  const outDir = (name: string) => path.join(TMP, 'release-index', name);
  const relOf = (p: string) => path.relative(ROOT, p).split(path.sep).join('/');
  const srcFile = writeSrc(source());
  const out = outDir('ix1');
  const b = await indexBuild([srcFile, out]);
  let head: ReturnType<typeof parseIndexHead> | null = null, cat: ReturnType<typeof parseCatalog> | null = null, catBytes = Buffer.alloc(0);
  let catFiles: string[] = [], archFiles: string[] = [];
  try {
    head = parseIndexHead(fs.readFileSync(path.join(out, 'index.json')));
    catFiles = fs.readdirSync(path.join(out, 'catalog'));
    archFiles = fs.readdirSync(path.join(out, 'archives')).sort();
    catBytes = fs.readFileSync(path.join(out, 'catalog', catFiles[0]));
    cat = parseCatalog(catBytes, head);
  } catch (e) { console.log(`INFO index-build output: ${String((e as Error).message)}`); }
  const gen = Date.parse(head?.generated ?? '');
  const archUrl = (b: Buffer) => `${MARKET_URL_PREFIX}archives/${sha(b)}.zip`;
  const signLine = b.out.split('\n').map(l => l.trim()).find(l => l.startsWith('scripts/release-sign.sh ')) ?? '';
  check('IXT-build', b.code === 0 && head !== null && cat !== null && cat.dropped === 0 && J(cat.plugins.map(l => l.id)) === J(['dev.example.intel', 'dev.example.themes'])
    && Math.abs(Date.now() - gen) < 10 * 60_000 && Date.parse(head.expires) - gen === 60 * 86_400_000 && J(head.flags) === J({ 'safe-mode': false })
    && J(catFiles) === J([`${head.catalog.sha256}.json`]) && sha(catBytes) === head.catalog.sha256 && catBytes.length === head.catalog.size
    && J(archFiles) === J(Object.values(zips).map(z => `${sha(z)}.zip`).sort()) && archFiles.every(f => `${sha(fs.readFileSync(path.join(out, 'archives', f)))}.zip` === f)
    && J(cat.plugins[0].versions.map(v => [v.version, v.archive.url, v.archive.size])) === J([['1.1.0', archUrl(zips.intel11), 4000], ['1.0.0', archUrl(zips.intel10), 3000]])
    && cat.plugins[1].versions[0].archive.sha256 === sha(zips.themes) && J(cat.revoked) === J(source().revoked)
    && signLine === `scripts/release-sign.sh ${relOf(out)}/index.json index "${IX_COMMENT(head.generated)}"`
    && J(fs.readdirSync(out).sort()) === J(['archives', 'catalog', 'index.json']) && !b.out.includes('SIGNED')
    && b.out.includes(`node scripts/index-verify.mjs ${relOf(out)}`) && b.out.includes('node scripts/index-verify.mjs --live'), `${b.code} ${b.all}`);
  // The uploads, in order: the archives, then the catalog (both immutable), then the signature, then the head (both no-cache).
  const puts = putLines(b);
  const key = (l: string) => /"\$EVECYNO_INDEX_BUCKET\/([^"]+)"/.exec(l)?.[1] ?? '';
  const file = (l: string) => /--file=(\S+)/.exec(l)?.[1] ?? '';
  const immutable = '--cache-control="public, max-age=31536000, immutable"';
  check('IXT-build-upload-order', head !== null && puts.length === 6 && J(puts.slice(0, 3).map(key).sort()) === J(archFiles.map(f => `v1/archives/${f}`))
    && key(puts[3]) === `v1/catalog/${head.catalog.sha256}.json` && puts.slice(0, 4).every(l => l.includes(immutable) && !l.includes('no-cache'))
    && key(puts[4]) === 'v1/index.json.minisig' && key(puts[5]) === 'v1/index.json' && puts.slice(4).every(l => l.includes('--cache-control=no-cache') && !l.includes('immutable'))
    && puts.every(l => l.includes('--remote') && !path.isAbsolute(file(l)) && (fs.existsSync(path.resolve(ROOT, file(l))) || file(l).endsWith('index.json.minisig')))
    && path.resolve(ROOT, file(puts[5])) === path.join(out, 'index.json') && path.resolve(ROOT, file(puts[4])) === path.join(out, 'index.json.minisig')
    && !/child_process|spawn|execFile|release-sign\.sh"/.test(fs.readFileSync(path.join(SCRIPTS, 'index-build.mjs'), 'utf8')), puts.join(' | '));
  // --lifetime-days: 1 to 90 (the app accepts 90 at most); anything else is a usage error and writes nothing.
  const l90 = await indexBuild([srcFile, outDir('ix-90'), '--lifetime-days', '90']);
  let l90ok = false;
  try { const h = parseIndexHead(fs.readFileSync(path.join(outDir('ix-90'), 'index.json'))); l90ok = Date.parse(h.expires) - Date.parse(h.generated) === 90 * 86_400_000; } catch { /* checked below */ }
  const lBad = await Promise.all(['91', '0', '1.5', 'x'].map((d, i) => indexBuild([srcFile, outDir(`ix-bad-${i}`), '--lifetime-days', d])));
  const usage = await Promise.all([indexBuild([]), indexBuild([srcFile]), indexBuild([srcFile, outDir('ix-u'), '--nope'])]);
  check('IXT-build-lifetime', l90.code === 0 && l90ok && lBad.every(o => o.code === 2) && usage.every(o => o.code === 2)
    && ['ix-bad-0', 'ix-bad-1', 'ix-bad-2', 'ix-bad-3', 'ix-u'].every(d => !fs.existsSync(outDir(d))), `${l90.code} ${l90.err} ${lBad.map(o => o.code)} ${usage.map(o => o.code)}`);
  // Refusals (exit 1, no folder left): an existing folder, anything the app's parser would drop or refuse, versions not newest first,
  // a missing archive.
  const variant = (edit: (s: Src) => void) => { const s = source(); edit(s); return writeSrc(s); };
  const refusals: [string, string, RegExp][] = [
    ['category', variant(s => { s.plugins[0].categories = ['intel', 'pvp']; }), /has an unknown category \(the app removes it\)/],
    ['order', variant(s => { s.plugins[0].versions.reverse(); }), /newest first/],
    ['dropped', variant(s => { s.plugins[0].name = 'n'.repeat(61); }), /dev\.example\.intel.*name/],
    ['type', variant(s => { s.plugins[1].type = 'bundle'; }), /type/],
    ['archive', variant(s => { s.plugins[1].versions[0].archive = 'zips/none.zip'; }), /zips\/none\.zip/],
    ['dup', variant(s => { s.plugins[1].id = 'dev.example.intel'; }), /an id is listed twice/],
    ['revoked', variant(s => { s.revoked = [{ id: 'dev.example.bad', versions: [], reason: 'x', date: '2026-10-22' }]; }), /revoked/],
    ...(WIN ? [] : [['unreadable', (() => { const f = path.join(src, 'unreadable.zip'); fs.writeFileSync(f, payload('unreadable', 500)); fs.chmodSync(f, 0);
      return variant(s => { s.plugins[1].versions[0].archive = 'zips/unreadable.zip'; }); })(), /dev\.example\.themes versions\[0\]: zips\/unreadable\.zip: cannot be read$/m] as [string, string, RegExp]]),
  ];
  const ref = await Promise.all(refusals.map(([name, f]) => indexBuild([f, outDir(`ix-ref-${name}`)])));
  const again = await indexBuild([srcFile, out]);
  check('IXT-build-refusals', ref.every((o, i) => o.code === 1 && /REFUSED/.test(o.err) && refusals[i][2].test(o.err) && !fs.existsSync(outDir(`ix-ref-${refusals[i][0]}`)))
    && again.code === 1 && /REFUSED: ix1 exists: build into a new folder/.test(again.err) && J(fs.readdirSync(out).sort()) === J(['archives', 'catalog', 'index.json']),
    ref.map((o, i) => `${refusals[i][0]}=${o.code} ${o.err.trim()}`).join(' | ') + ` | again=${again.code} ${again.err.trim()}`);
  if (!head) return;

  // index-verify: the signed folder passes with the TEST index key; a flipped byte of the catalog or an archive, a changed head, the
  // product keys, a release-key signature, another comment, a dropped listing and an expired head each fail and name what failed.
  const headBytes = fs.readFileSync(path.join(out, 'index.json'));
  fs.writeFileSync(path.join(out, 'index.json.minisig'), signIndex(headBytes, IX_COMMENT(head.generated)));
  const ok = await indexVerify([out, '--test-key']);
  check('IXT-verify-ok', ok.code === 0 && ok.out.includes(`INDEX VERIFY OK ${head.generated}`) && failLines(ok).length === 0 && ok.out.includes('NOTE --test-key')
    && ok.out.includes(`PASS catalog/${head.catalog.sha256}.json`) && archFiles.every(f => ok.out.includes(`PASS archives/${f}`)), ok.all);
  const copyOut = (name: string) => { const d = outDir(name); fs.cpSync(out, d, { recursive: true }); return d; };
  const flip = (f: string, at: number) => { const x = fs.readFileSync(f); x[at] ^= 0x01; fs.writeFileSync(f, x); };
  const t1 = copyOut('ix-t-cat'); flip(path.join(t1, 'catalog', catFiles[0]), 40);
  const t2 = copyOut('ix-t-arch'); flip(path.join(t2, 'archives', archFiles[0]), 10);
  const t3 = copyOut('ix-t-head'); fs.appendFileSync(path.join(t3, 'index.json'), ' ');
  const [v1, v2, v3] = await Promise.all([t1, t2, t3].map(d => indexVerify([d, '--test-key'])));
  const names = (o: Out, s: string) => o.code === 1 && failLines(o).some(l => l.startsWith(`FAIL ${s}`)) && o.out.includes('INDEX VERIFY FAILED');
  check('IXT-verify-tampered', names(v1, `catalog/${catFiles[0]}: its size or SHA-256 does not match the signed head`) && failLines(v1).length === 1
    && names(v2, `archives/${archFiles[0]}: dev.example.`) && failLines(v2).length === 1 && failLines(v2)[0].endsWith(': its SHA-256 does not match the signed catalog') && names(v3, 'signature of index.json'), [v1, v2, v3].map(o => failLines(o).join(' / ')).join(' | '));
  const resign = (d: string, edit: (h: Record<string, any>, catalog: Record<string, any>) => void, o: { signer?: typeof signIndex; comment?: string; after?: (h: Record<string, any>) => void } = {}) => {
    const c = readJson(path.join(d, 'catalog', catFiles[0])), h = readJson(path.join(d, 'index.json'));
    edit(h, c);
    const cb = Buffer.from(JSON.stringify(c, null, 2) + '\n'), cs = sha(cb);
    fs.rmSync(path.join(d, 'catalog'), { recursive: true }); fs.mkdirSync(path.join(d, 'catalog')); fs.writeFileSync(path.join(d, 'catalog', `${cs}.json`), cb);
    h.catalog = { url: `${MARKET_URL_PREFIX}catalog/${cs}.json`, sha256: cs, size: cb.length };
    o.after?.(h);
    const hb = Buffer.from(JSON.stringify(h, null, 2) + '\n');
    fs.writeFileSync(path.join(d, 'index.json'), hb);
    fs.writeFileSync(path.join(d, 'index.json.minisig'), (o.signer ?? signIndex)(hb, o.comment ?? IX_COMMENT(h.generated)));
    return d;
  };
  const dropped = resign(copyOut('ix-dropped'), (_h, c) => { c.plugins.push({ ...c.plugins[1], id: 'dev.example.outside', versions: [{ ...c.plugins[1].versions[0], archive: { ...c.plugins[1].versions[0].archive, url: 'https://evil.example/v1/archives/a.zip' } }] }); });
  const expired = resign(copyOut('ix-expired'), (h, c) => { h.generated = '2026-01-01T00:00:00Z'; h.expires = '2026-03-01T00:00:00Z'; c.generated = h.generated; });
  const relKey = resign(copyOut('ix-release-key'), () => { /* same content */ }, { signer: signRelease });
  const otherComment = resign(copyOut('ix-comment'), () => { /* same content */ }, { comment: IX_COMMENT('2026-10-23T00:00:00Z') });
  // A head dated an hour ahead (it would hold every later index back as a rollback in the app), and one declaring a catalog over 4 MiB.
  const future = resign(copyOut('ix-future'), (h, c) => { h.generated = stampAt(3_600_000); h.expires = plus(h.generated, 60 * 86_400_000); c.generated = h.generated; });
  const bigCatHead = resign(copyOut('ix-bigcat'), () => { /* same content */ }, { after: h => { h.catalog.size = 4_194_305; } });
  // A listing of a type the app ignores and a category it removes: the app is lenient there, a published index is not.
  const lenient = resign(copyOut('ix-lenient'), (_h, c) => { c.plugins.push({ ...c.plugins[1], id: 'dev.example.bundle', type: 'bundle' }); c.plugins[0].categories = ['intel', 'pvp']; });
  const [vd, ve, vr, vc, vp, vf, vb, vl] = await Promise.all([indexVerify([dropped, '--test-key']), indexVerify([expired, '--test-key']), indexVerify([relKey, '--test-key']),
    indexVerify([otherComment, '--test-key']), indexVerify([out]), indexVerify([future, '--test-key']), indexVerify([bigCatHead, '--test-key']), indexVerify([lenient, '--test-key'])]);
  check('IXT-verify-dropped', vd.code === 1 && failLines(vd).length === 1 && /^FAIL catalog\/[0-9a-f]{64}\.json: the app drops 1 listing: dev\.example\.outside \(.*archive.*\)$/.test(failLines(vd)[0]), vd.all);
  check('IXT-verify-refuses', names(ve, 'index.json: expired') && names(vr, 'signature of index.json: signed with a key that is not an index key')
    && names(vc, 'signature of index.json: the trusted comment') && names(vp, 'signature of index.json: signed with a key that is not an index key') && !vp.out.includes('NOTE --test-key')
    && names(vf, 'index.json: generated') && failLines(vf).some(l => /is in the future by this machine's clock/.test(l)) && failLines(vf).length === 1
    && names(vb, 'index.json: the app refuses it (index head: the catalog is declared over 4194304 bytes)') && failLines(vb).length === 1,
    [ve, vr, vc, vp, vf, vb].map(o => failLines(o).join(' / ')).join(' | '));
  check('IXT-verify-lenient', vl.code === 1 && failLines(vl).length === 2 && failLines(vl).some(l => /^FAIL catalog\/[0-9a-f]{64}\.json: the app ignores the listing dev\.example\.bundle /.test(l))
    && failLines(vl).some(l => /^FAIL catalog\/[0-9a-f]{64}\.json: the app removes a category it does not know from the listing dev\.example\.intel$/.test(l)), vl.all);
  // The app's listing admission (parseCatalog's admit, market/admit.ts listingAdmit: host-like names, device-name ids) drops these listings:
  // a published index relies on it no more than on the parser's lenient rules.
  const admitted = resign(copyOut('ix-admit'), (_h, c) => {
    c.plugins.push({ ...c.plugins[1], id: 'nul.example.x' }, { ...c.plugins[1], id: 'dev.example.host', name: 'EVE-Cyno Helper' }, { ...c.plugins[1], id: 'dev.example.first', name: 'EVE-Cyno Helper', firstParty: true });
  });
  const va = await indexVerify([admitted, '--test-key']);
  check('IXT-verify-admit', va.code === 1 && failLines(va).length === 2
    && failLines(va).some(l => /^FAIL catalog\/[0-9a-f]{64}\.json: the app drops the listing nul\.example\.x \(its id starts with a Windows device name\)$/.test(l))
    && failLines(va).some(l => /^FAIL catalog\/[0-9a-f]{64}\.json: the app drops the listing dev\.example\.host \(its name or author reads as the host's\)$/.test(l)), va.all);
  const vu = await Promise.all([indexVerify([]), indexVerify([out, '--test-key', '--test-key']), indexVerify([out, '--test-key', '--archives', '--archives'])]);
  check('IXT-verify-usage', vu.every(o => o.code === 2), vu.map(o => o.code).join());
  // --live: what the server serves now (a local one here, through the guarded test seam), with Cache-Control: no-cache on the head and
  // its signature; reads only.
  const nc = { 'Cache-Control': 'no-cache' };
  const routes = (o: { cache?: boolean; arch?: Buffer; date?: string } = {}) => new Map<string, Route>([
    ['/v1/index.json', { body: fs.readFileSync(path.join(out, 'index.json')), headers: { ...(o.cache === false ? {} : nc), ...(o.date !== undefined ? { Date: o.date } : {}) } }],
    ['/v1/index.json.minisig', { body: fs.readFileSync(path.join(out, 'index.json.minisig')), headers: nc }],
    [`/v1/catalog/${catFiles[0]}`, { body: catBytes }],
    ...archFiles.map((f, i): [string, Route] => [`/v1/archives/${f}`, { body: i === 0 && o.arch ? o.arch : fs.readFileSync(path.join(out, 'archives', f)) }]),
  ]);
  const cwd = mk('ix-live-cwd');
  {
    const s = await serve(routes());
    const base = s.base.replace('/desktop/', '/v1/');
    const o = await indexVerify(['--live', '--test-key'], cwd, { EVECYNO_TEST_INDEX_BASE: base });
    const guarded = await Promise.all([indexVerify(['--live'], cwd, { EVECYNO_TEST_INDEX_BASE: base }), indexVerify([out, '--test-key'], cwd, { EVECYNO_TEST_INDEX_BASE: base }),
      indexVerify(['--live', '--test-key'], cwd, { EVECYNO_TEST_INDEX_BASE: base.replace('127.0.0.1', 'localhost') }), indexVerify(['--live', '--test-key'], cwd, { EVECYNO_TEST_INDEX_BASE: s.base })]);
    await s.close();
    const seen = s.seen.map(r => r.path).sort();
    check('IXT-verify-live', o.code === 0 && o.out.includes(`INDEX VERIFY OK ${head.generated}`) && o.out.includes('PASS index.json is served with Cache-Control: no-cache')
      && J(seen) === J([...routes().keys()].sort()) && s.seen.every(r => r.method === 'GET') && fs.readdirSync(cwd).length === 0
      && guarded.every(g => g.code === 2), `${o.all} ${J(seen)} ${guarded.map(g => g.code)}`);
  }
  {
    const bad = Buffer.from(fs.readFileSync(path.join(out, 'archives', archFiles[0]))); bad[5] ^= 0x10;
    const s = await serve(routes({ cache: false, arch: bad }));
    const o = await indexVerify(['--live', '--test-key'], cwd, { EVECYNO_TEST_INDEX_BASE: s.base.replace('/desktop/', '/v1/') });
    await s.close();
    check('IXT-verify-live-fails', o.code === 1 && failLines(o).length === 2 && failLines(o).some(l => /^FAIL index\.json: served with Cache-Control "", not no-cache/.test(l))
      && failLines(o).some(l => l.startsWith(`FAIL archives/${archFiles[0]}: dev.example.`) && l.endsWith(': its SHA-256 does not match the signed catalog')), o.all);
  }
  {
    // The server's clock (its Date header) says the head is from the future: the app would hold it against every later head.
    const s = await serve(routes({ date: 'Thu, 01 Jan 2026 00:00:00 GMT' }));
    const o = await indexVerify(['--live', '--test-key'], cwd, { EVECYNO_TEST_INDEX_BASE: s.base.replace('/desktop/', '/v1/') });
    await s.close();
    check('IXT-verify-live-date', o.code === 1 && failLines(o).length === 1 && /^FAIL index\.json: generated \S+ is in the future by the server's clock \(Date: 2026-01-01T00:00:00\.000Z\)$/.test(failLines(o)[0])
      && o.out.includes("not ahead of this machine's clock"), o.all);
    const n = await serve(routes({ date: '' })); // an empty Date header: nothing to check the head against
    const o2 = await indexVerify(['--live', '--test-key'], cwd, { EVECYNO_TEST_INDEX_BASE: n.base.replace('/desktop/', '/v1/') });
    await n.close();
    check('IXT-verify-live-no-date', o2.code === 1 && failLines(o2).length === 1 && failLines(o2)[0] === 'FAIL index.json: served without a Date header to check its generated against', o2.all);
  }
  // A folder with --live: the folder, then the folder against the index served now. Reads only, and only the head, its signature and
  // its one catalog (no archive).
  {
    const DAYMS = 86_400_000;
    const liveOf = (d: string, withHead = true) => {
      const h = readJson(path.join(d, 'index.json'));
      const cf = `${h.catalog.sha256}.json`;
      return new Map<string, Route>([
        ...(withHead ? [['/v1/index.json', { body: fs.readFileSync(path.join(d, 'index.json')), headers: nc }] as [string, Route]] : []),
        ['/v1/index.json.minisig', { body: fs.readFileSync(path.join(d, 'index.json.minisig')), headers: nc }],
        [`/v1/catalog/${cf}`, { body: fs.readFileSync(path.join(d, 'catalog', cf)) }],
      ]);
    };
    const cmp = async (folder: string, liveDir: string, o: { withHead?: boolean } = {}) => {
      const s = await serve(liveOf(liveDir, o.withHead));
      const r = await indexVerify([folder, '--live', '--test-key'], cwd, { EVECYNO_TEST_INDEX_BASE: s.base.replace('/desktop/', '/v1/') });
      await s.close();
      return { r, seen: s.seen };
    };
    const later = (ms: number) => (h: Record<string, any>, c: Record<string, any>) => { h.generated = plus(head.generated, ms); h.expires = plus(h.generated, 60 * DAYMS); c.generated = h.generated; };
    // the same index: nothing older, every revocation there; three requests, all GET
    const same = await cmp(out, out);
    check('IXT-verify-vs-live-same', same.r.code === 0 && same.r.out.includes('PASS not older than the published index') && same.r.out.includes('PASS every published revocation is in the folder (1)')
      && failLines(same.r).length === 0 && !same.r.out.includes('WARN') && J(same.seen.map(x => x.path).sort()) === J(['/v1/catalog/' + catFiles[0], '/v1/index.json', '/v1/index.json.minisig'].sort())
      && same.seen.every(x => x.method === 'GET'), same.r.all + J(same.seen));
    // a folder older than the published index: the head and the catalog are each named, and nothing is changed by the tool
    const newer = resign(copyOut('ix-live-newer'), later(60_000));
    const old = await cmp(out, newer);
    check('IXT-verify-vs-live-older', old.r.code === 1 && failLines(old.r).length === 2
      && failLines(old.r).some(l => /^FAIL index\.json: generated \S+ is older than the published index \(\S+\): uploading it is a rollback/.test(l))
      && failLines(old.r).some(l => /^FAIL catalog\/[0-9a-f]{64}\.json: its generated \S+ is older than the published catalog's \(\S+\): uploading it is a rollback/.test(l)), old.r.all);
    // a newer folder that lost a revocation the published index has: a warning, exit 0
    const lost = resign(copyOut('ix-live-lost'), (h, c) => { later(60_000)(h, c); c.revoked = []; });
    const warn = await cmp(lost, out);
    check('IXT-verify-vs-live-revocation', warn.r.code === 0 && failLines(warn.r).length === 0 && warn.r.out.includes('PASS not older than the published index')
      && warn.r.out.split('\n').filter(l => l.startsWith('WARN ')).length === 1 && warn.r.out.includes('WARN the published index revokes "dev.example.bad" (all versions); this folder does not: uploading it lifts that revocation')
      && !warn.r.out.includes('PASS every published revocation'), warn.r.all);
    // the published generated with another catalog is a rollback too (the app: the same generated, another hash)
    const sameGen = resign(copyOut('ix-live-samegen'), (_h, c) => { c.revoked = []; });
    const clash = await cmp(sameGen, out);
    check('IXT-verify-vs-live-same-generated', clash.r.code === 1 && failLines(clash.r).some(l => /^FAIL index\.json: has the published generated \(\S+\) with another catalog: uploading it is a rollback/.test(l)), clash.r.all);
    // nothing published yet (HTTP 404 on the head): a note, not a failure; a published head that does not verify, or a server that fails: the folder cannot be compared
    const first = await cmp(out, out, { withHead: false });
    check('IXT-verify-vs-live-first-publish', first.r.code === 0 && first.r.out.includes('NOTE live index.json: HTTP 404, no index is published yet') && failLines(first.r).length === 0, first.r.all);
    const wrongKey = resign(copyOut('ix-live-wrongkey'), () => { /* same content */ }, { signer: signRelease });
    const bad = await cmp(out, wrongKey);
    check('IXT-verify-vs-live-unverified', bad.r.code === 1 && failLines(bad.r).length === 1 && /^FAIL live index\.json: does not verify with these keys \(\w+\): the folder cannot be compared with the published index$/.test(failLines(bad.r)[0]), bad.r.all);
    const down = await serve(new Map());
    const dr = await indexVerify([out, '--live', '--test-key'], cwd, { EVECYNO_TEST_INDEX_BASE: down.base.replace('/desktop/', '/v1/').replace(/:\d+/, ':9') });
    await down.close();
    check('IXT-verify-vs-live-unreachable', dr.code === 1 && failLines(dr).length === 1 && /^FAIL live index\.json: cannot be read \(not reachable/.test(failLines(dr)[0]), dr.all);
  }
  await resignChecks({ out, copyOut, resign, catFiles, archFiles });
  await buildPathChecks(srcFile, outDir);
  await customIndexChecks({ srcFile, outDir, out, catFiles });
}

// ---- index-build --resign: a new head for the catalog a verified signed folder names --------------------------------------------------
async function resignChecks(x: { out: string; copyOut: (n: string) => string; resign: (d: string, e: (h: Record<string, any>, c: Record<string, any>) => void, o?: { signer?: typeof signIndex }) => string;
  catFiles: string[]; archFiles: string[] }): Promise<void> {
  const DAY = 86_400_000;
  // The signed source folder: built two days ago (its catalog is as old), signed with the TEST index key, and a decoy catalog file
  // beside the real one that must never be read.
  const back = (h: Record<string, any>, c: Record<string, any>) => { h.generated = stampAt(-2 * DAY); h.expires = plus(h.generated, 60 * DAY); c.generated = h.generated; };
  const src = x.resign(x.copyOut('ix-rs-src'), back);
  const oldHead = parseIndexHead(fs.readFileSync(path.join(src, 'index.json')));
  const oldCat = fs.readFileSync(path.join(src, 'catalog', `${oldHead.catalog.sha256}.json`));
  fs.writeFileSync(path.join(src, 'catalog', `${'0'.repeat(64)}.json`), Buffer.from('{"schema":1,"generated":"2026-01-01T00:00:00Z","plugins":[],"revoked":[]}\n'));
  const out = path.join(TMP, 'release-index', 'ix-rs-1');
  const r = await indexBuild(['--resign', src, out, '--test-key']);
  let h: ReturnType<typeof parseIndexHead> | null = null;
  try { h = parseIndexHead(fs.readFileSync(path.join(out, 'index.json'))); } catch { /* checked below */ }
  const g = Date.parse(h?.generated ?? '');
  const puts = r.out.split('\n').filter(l => l.includes('r2 object put'));
  const key = (l: string) => /"\$EVECYNO_INDEX_BUCKET\/([^"]+)"/.exec(l)?.[1] ?? '';
  const relOut = path.relative(ROOT, out).split(path.sep).join('/');
  const lines = r.out.split('\n').map(l => l.trim());
  const signLines = lines.filter(l => l.startsWith('scripts/release-sign.sh '));
  const verifyLine = lines.find(l => l.startsWith('node scripts/index-verify.mjs ') && !l.includes('--live')) ?? '';
  // --test-key: the folder holds TEST-KEY-ONLY.txt (release-sign.sh refuses every index head since 2026-11-20, selftest-sign
  // SG-index-refused), and the one signing command and the verify command it prints carry --test-key.
  const marker = path.join(out, 'TEST-KEY-ONLY.txt');
  check('IXT-resign', r.code === 0 && h !== null && J(h.catalog) === J(oldHead.catalog) && J(h.flags) === J(oldHead.flags) && g > Date.parse(oldHead.generated)
    && Math.abs(Date.now() - g) < 10 * 60_000 && Date.parse(h.expires) - g === 60 * DAY
    && J(fs.readdirSync(path.join(out, 'catalog'))) === J([`${oldHead.catalog.sha256}.json`]) && fs.readFileSync(path.join(out, 'catalog', `${oldHead.catalog.sha256}.json`)).equals(oldCat)
    && J(fs.readdirSync(path.join(out, 'archives')).sort()) === J(x.archFiles) && x.archFiles.every(f => fs.readFileSync(path.join(out, 'archives', f)).equals(fs.readFileSync(path.join(src, 'archives', f))))
    && !fs.existsSync(path.join(out, 'index.json.minisig')) && r.out.includes('RE-SIGNED') && r.out.includes('NOTE --test-key')
    && J(fs.readdirSync(out).sort()) === J(['TEST-KEY-ONLY.txt', 'archives', 'catalog', 'index.json']) && fs.lstatSync(marker).isFile()
    && fs.readFileSync(marker, 'utf8').includes('--test-key')
    && signLines.length === 1 && signLines[0] === `scripts/release-sign.sh ${relOut}/index.json index "${IX_COMMENT(h.generated)}" --test-key`
    && verifyLine === `node scripts/index-verify.mjs ${relOut} --test-key --archives`
    && puts.length === 2 && key(puts[0]) === 'v1/index.json.minisig' && key(puts[1]) === 'v1/index.json' && puts.every(l => l.includes('--cache-control=no-cache')), `${r.code} ${r.all}`);
  // The new head, signed, verifies with the same catalog and archives.
  if (h) fs.writeFileSync(path.join(out, 'index.json.minisig'), signIndex(fs.readFileSync(path.join(out, 'index.json')), IX_COMMENT(h.generated)));
  const v = await indexVerify([out, '--test-key']);
  check('IXT-resign-verifies', v.code === 0 && v.out.includes('INDEX VERIFY OK'), v.all);
  // Refused, with nothing written: an unsigned folder, a changed head, a release-key signature, a changed catalog byte, the product
  // keys (the TEST signature is unknown to them), a missing archive; --test-key without --resign is a usage error.
  const variant = (name: string, f: (d: string) => void) => { const d = path.join(TMP, 'release-index', name); fs.cpSync(src, d, { recursive: true }); f(d); return d; };
  const cases: [string, string, string[], RegExp][] = [
    ['unsigned', variant('ix-rs-unsigned', d => fs.rmSync(path.join(d, 'index.json.minisig'))), ['--test-key'], /index\.json\.minisig: missing/],
    ['head', variant('ix-rs-head', d => fs.appendFileSync(path.join(d, 'index.json'), ' ')), ['--test-key'], /does not verify \(bad_signature\)/],
    ['release-key', x.resign(x.copyOut('ix-rs-relkey'), back, { signer: signRelease }), ['--test-key'], /does not verify \(unknown_key\)/],
    ['catalog', variant('ix-rs-cat', d => { const f = path.join(d, 'catalog', `${oldHead.catalog.sha256}.json`); const b = fs.readFileSync(f); b[30] ^= 1; fs.writeFileSync(f, b); }), ['--test-key'],
      /catalog\/[0-9a-f]{64}\.json: its size or SHA-256 does not match the signed head/],
    ['product-keys', src, [], /does not verify \(unknown_key\)/],
    ['archive', variant('ix-rs-arch', d => fs.rmSync(path.join(d, 'archives', x.archFiles[0]))), ['--test-key'], /archives\/[0-9a-f]{64}\.zip: missing/],
    ['archive-bytes', variant('ix-rs-arch-bytes', d => { const f = path.join(d, 'archives', x.archFiles[0]); const b = fs.readFileSync(f); b[3] ^= 1; fs.writeFileSync(f, b); }), ['--test-key'],
      /archives\/[0-9a-f]{64}\.zip: its size or SHA-256 does not match the signed catalog/],
    ['future-head', x.resign(x.copyOut('ix-rs-future'), (h, c) => { h.generated = stampAt(3_600_000); h.expires = plus(h.generated, 60 * DAY); c.generated = h.generated; }), ['--test-key'],
      /the signed head was generated \S+, not before now/],
  ];
  const res = await Promise.all(cases.map(([n, d, extra]) => indexBuild(['--resign', d, path.join(TMP, 'release-index', `ix-rs-out-${n}`), ...extra])));
  const usage = await indexBuild([x.out, path.join(TMP, 'release-index', 'ix-rs-out-usage'), '--test-key']);
  check('IXT-resign-refuses', res.every((o, i) => o.code === 1 && /REFUSED/.test(o.err) && cases[i][3].test(o.err) && !fs.existsSync(path.join(TMP, 'release-index', `ix-rs-out-${cases[i][0]}`)))
    && usage.code === 2 && !fs.existsSync(path.join(TMP, 'release-index', 'ix-rs-out-usage')), res.map((o, i) => `${cases[i][0]}=${o.code} ${o.err.trim()}`).join(' | '));
}

// ---- index-build: printed paths (relative to the repository, quoted for the shell) and a failed write leaves nothing ---------------------
async function buildPathChecks(srcFile: string, outDir: (n: string) => string): Promise<void> {
  // A folder name with a space and a quote: every printed path is one shell word that names it.
  const out = outDir("ix q'uote");
  const b = await indexBuild([srcFile, out]);
  const relOut = path.relative(ROOT, out).split(path.sep).join('/');
  const words = (line: string) => cp.spawnSync(BASH, ['-c', `set -- ${line}; printf '%s\\n' "$@"`], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  const signLine = b.out.split('\n').map(l => l.trim()).find(l => l.startsWith('scripts/release-sign.sh ')) ?? '';
  const verifyLine = b.out.split('\n').map(l => l.trim()).find(l => l.startsWith('node scripts/index-verify.mjs ') && !l.includes('--live')) ?? '';
  const headPut = b.out.split('\n').map(l => l.trim()).find(l => l.includes('"$EVECYNO_INDEX_BUCKET/v1/index.json" ')) ?? '';
  const fileWord = words(headPut).find(w => w.startsWith('--file=')) ?? '';
  check('IXT-build-quoted', b.code === 0 && J(words(signLine)) === J(['scripts/release-sign.sh', `${relOut}/index.json`, 'index', IX_COMMENT(parseIndexHead(fs.readFileSync(path.join(out, 'index.json'))).generated)])
    && J(words(verifyLine)) === J(['node', 'scripts/index-verify.mjs', relOut, '--archives']) && fileWord === `--file=${relOut}/index.json` && signLine.includes("'\\''"), `${signLine} | ${verifyLine} | ${headPut}`);
  // Windows: a folder on another drive (or a UNC share) has no path relative to the repository: refused, nothing printed absolute.
  const lib = pathToFileURL(path.join(SCRIPTS, 'release-lib.mjs')).href;
  const cases: [string, string, 'win32' | 'posix', string | null][] = [
    ['C:\\repo', 'D:\\rel\\ix', 'win32', null], ['C:\\repo', '\\\\host\\share\\ix', 'win32', null], ['C:\\repo', 'C:\\repo\\release-index\\a', 'win32', 'release-index/a'],
    ['C:\\repo', 'C:\\other\\a', 'win32', '../other/a'], ['/repo', '/repo/release-index/a', 'posix', 'release-index/a'], ['/repo', '/repo', 'posix', '.'],
  ];
  const code = `import path from 'node:path'; const { relToRoot } = await import(${J(lib)}); const cases = ${J(cases)};
    console.log(JSON.stringify(cases.map(([root, p, kind]) => relToRoot(p, root, path[kind]))));`;
  const r = cp.spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
  const src = fs.readFileSync(path.join(SCRIPTS, 'index-build.mjs'), 'utf8');
  check('IXT-build-other-drive', r.status === 0 && r.stdout.trim() === J(cases.map(c => c[3])) && /const outRel = relToRoot\(out\);\nif \(outRel === null\) fail\(/.test(src),
    `${r.status} ${r.stdout} ${r.stderr}`);
  // A write that fails half way (here: a file size limit, so the first archive copy fails with EFBIG) removes the folder.
  if (!WIN) {
    const failed = outDir('ix-xfsz');
    const o = await run('/bin/bash', ['-c', 'trap "" XFSZ; ulimit -f 1; exec "$@"', 'bash', process.execPath, path.join(SCRIPTS, 'index-build.mjs'), srcFile, failed], { cwd: TMP, node: false });
    check('IXT-build-cleanup', o.code === 1 && /REFUSED: ix-xfsz could not be written \([A-Z]+\); nothing was kept/.test(o.err) && !fs.existsSync(failed), `${o.code} ${o.err}`);
  }
}

// ---- --prefix, --key (and CUSTOM-KEY-ONLY.txt), --head-from; the listing admission without the client's wiring -----------
async function customIndexChecks(x: { srcFile: string; outDir: (n: string) => string; out: string; catFiles: string[] }): Promise<void> {
  const DAY = 86_400_000;
  const P2 = 'https://plugins.example.org/idx/v1/';
  const MARKER = 'CUSTOM-KEY-ONLY.txt'; // literal on purpose: index-build.mjs, index-verify.mjs and release-sign.sh share it through release-lib.mjs
  const relOf = (p: string) => path.relative(ROOT, p).split(path.sep).join('/');
  const lines = (o: Out) => o.out.split('\n').map(l => l.trim());
  const signLines = (o: Out) => lines(o).filter(l => l.startsWith('scripts/release-sign.sh '));
  const verifyLine = (o: Out) => lines(o).find(l => l.startsWith('node scripts/index-verify.mjs ') && !l.includes('--live')) ?? '';
  const liveLine = (o: Out) => lines(o).find(l => l.startsWith('node scripts/index-verify.mjs --live')) ?? '';
  const key = (l: string) => /"\$EVECYNO_INDEX_BUCKET\/([^"]+)"/.exec(l)?.[1] ?? '';
  const ls = (d: string) => (fs.existsSync(d) ? fs.readdirSync(d).sort() : []);
  const headOf = (d: string, prefix?: string) => { try { return parseIndexHead(fs.readFileSync(path.join(d, 'index.json')), prefix); } catch { return null; } };
  /** Signs the folder's head as it is (index.json.minisig) with `sign`. */
  const signHead = (d: string, sign: typeof signIndex, prefix?: string) => {
    const b = fs.readFileSync(path.join(d, 'index.json'));
    fs.writeFileSync(path.join(d, 'index.json.minisig'), sign(b, IX_COMMENT(parseIndexHead(b, prefix).generated)));
  };
  /** The folder's index moved `ms` from now (the head's and the catalog's `generated`), its head signed again with `sign`. */
  const backdate = (d: string, ms: number, sign: typeof signIndex, prefix = MARKET_URL_PREFIX) => {
    const h = readJson(path.join(d, 'index.json'));
    const cf = path.join(d, 'catalog', `${h.catalog.sha256}.json`), c = readJson(cf);
    h.generated = c.generated = stampAt(ms); h.expires = plus(h.generated, 60 * DAY);
    const cb = Buffer.from(JSON.stringify(c, null, 2) + '\n'), cs = sha(cb);
    fs.rmSync(cf); fs.writeFileSync(path.join(d, 'catalog', `${cs}.json`), cb);
    h.catalog = { url: `${prefix}catalog/${cs}.json`, sha256: cs, size: cb.length };
    const hb = Buffer.from(JSON.stringify(h, null, 2) + '\n');
    fs.writeFileSync(path.join(d, 'index.json'), hb);
    fs.writeFileSync(path.join(d, 'index.json.minisig'), sign(hb, IX_COMMENT(h.generated)));
  };
  /** The routes of a local server for the folder `d`, its head and signature with Cache-Control: no-cache. */
  const fillRoutes = (routes: Map<string, Route>, d: string) => {
    for (const f of ['index.json', 'index.json.minisig']) routes.set(`/v1/${f}`, { body: fs.readFileSync(path.join(d, f)), headers: { 'Cache-Control': 'no-cache' } });
    for (const sub of ['catalog', 'archives']) for (const f of ls(path.join(d, sub))) routes.set(`/v1/${sub}/${f}`, { body: fs.readFileSync(path.join(d, sub, f)) });
  };
  const k1 = throwawayKey('k1'), k2 = throwawayKey('k2'), k3 = throwawayKey('k3');

  // IXT-prefix: --prefix <canonical folder URL> puts every URL of the index under that folder (a test location or a private source; the
  // app reads only MARKET_URL_PREFIX), so the head and the catalog parse with that prefix only. The upload keys follow its path; the
  // printed commands carry it; release-sign.sh (product prefix only) is not offered. A prefix that is not canonical, not https (http only
  // on 127.0.0.1) or given twice is a usage error that writes nothing.
  {
    const d = x.outDir('ix-prefix');
    const b = await indexBuild([x.srcFile, d, '--prefix', P2]);
    const files = ls(d), h = headOf(d, P2);
    let cat: ReturnType<typeof parseCatalog> | null = null;
    try { if (h) cat = parseCatalog(fs.readFileSync(path.join(d, 'catalog', `${h.catalog.sha256}.json`)), h, { prefix: P2 }); } catch { /* checked below */ }
    const puts = putLines(b);
    if (h) signHead(d, signIndex, P2);
    const [v, vDefault] = await Promise.all([indexVerify([d, '--test-key', '--prefix', P2]), indexVerify([d, '--test-key'])]);
    const badPrefixes = ['https://plugins.example.org/idx/v1', 'https://PLUGINS.example.org/v1/', 'https://plugins.example.org/v1/?a=1', 'https://u@plugins.example.org/v1/',
      'ftp://plugins.example.org/v1/', 'http://plugins.example.org/v1/', 'http://localhost:8080/v1/', 'v1/'];
    const bBad = await Promise.all([...badPrefixes.map((p, i) => indexBuild([x.srcFile, x.outDir(`ix-prefix-bad-${i}`), '--prefix', p])),
      indexBuild([x.srcFile, x.outDir('ix-prefix-bad-twice'), '--prefix', P2, '--prefix', P2]), indexBuild([x.srcFile, x.outDir('ix-prefix-bad-none'), '--prefix'])]);
    const vBad = await Promise.all([...badPrefixes.map(p => indexVerify([d, '--test-key', '--prefix', p])), indexVerify([d, '--test-key', '--prefix', P2, '--prefix', P2])]);
    check('IXT-prefix', b.code === 0 && h !== null && headOf(d) === null && h.catalog.url === `${P2}catalog/${h.catalog.sha256}.json` && cat !== null && cat.dropped === 0
      && cat.plugins.length === 2 && cat.plugins.every(l => l.versions.every(ver => ver.archive.url.startsWith(`${P2}archives/`)))
      && J(files) === J(['archives', 'catalog', 'index.json']) // --prefix alone is no custom key: no CUSTOM-KEY-ONLY.txt
      && puts.length === 6 && puts.every(l => key(l).startsWith('idx/v1/')) && key(puts[4]) === 'idx/v1/index.json.minisig' && key(puts[5]) === 'idx/v1/index.json'
      && signLines(b).length === 0 && b.out.includes(IX_COMMENT(h.generated))
      && verifyLine(b) === `node scripts/index-verify.mjs ${relOf(d)} --prefix ${P2} --archives` && liveLine(b) === `node scripts/index-verify.mjs --live --prefix ${P2} --archives`
      && v.code === 0 && v.out.includes(`INDEX VERIFY OK ${h.generated}`) && failLines(v).length === 0
      && vDefault.code === 1 && failLines(vDefault).length === 1 && failLines(vDefault)[0].startsWith('FAIL index.json: the app refuses it')
      && bBad.every(o => o.code === 2) && badPrefixes.every((_p, i) => !fs.existsSync(x.outDir(`ix-prefix-bad-${i}`))) && !fs.existsSync(x.outDir('ix-prefix-bad-twice'))
      && vBad.every(o => o.code === 2),
      `${b.code} ${b.err} | v=${v.code} ${failLines(v).join(' / ')} | default=${failLines(vDefault).join(' / ')} | bad=${bBad.map(o => o.code)} ${vBad.map(o => o.code)} | ${puts.map(key).join()}`);
    // A loopback test server as the prefix: --live reads it directly (no EVECYNO_TEST_INDEX_BASE); http://localhost is refused.
    const routes = new Map<string, Route>();
    const s = await serve(routes);
    const base = s.base.replace('/desktop/', '/v1/');
    const ld = x.outDir('ix-prefix-live');
    const lb = await indexBuild([x.srcFile, ld, '--prefix', base]);
    if (lb.code === 0) { signHead(ld, signIndex, base); fillRoutes(routes, ld); }
    const cwd = mk('ix-prefix-live-cwd');
    const lv = await indexVerify(['--live', '--test-key', '--prefix', base], cwd);
    const lh = await indexVerify(['--live', '--test-key', '--prefix', base.replace('127.0.0.1', 'localhost')], cwd);
    await s.close();
    check('IXT-prefix-live', lb.code === 0 && lv.code === 0 && lv.out.includes('INDEX VERIFY OK') && lv.out.includes('PASS index.json is served with Cache-Control: no-cache')
      && J(s.seen.map(r => r.path).sort()) === J([...routes.keys()].sort()) && s.seen.every(r => r.method === 'GET') && fs.readdirSync(cwd).length === 0 && lh.code === 2,
      `${lb.code} ${lb.err} | ${lv.all} | localhost=${lh.code}`);
  }

  // IXT-custom-key: --key <pub file> (once or twice) verifies with those keys only. A folder index-build writes with --key holds
  // CUSTOM-KEY-ONLY.txt (release-sign.sh refuses every index head: selftest-sign SG-index-refused) and prints the commands with --key; the product
  // keys and another key fail; three keys, a key twice, --key with --test-key, a file that is no public key, and a release key are usage
  // errors that write nothing.
  {
    const d = x.outDir('ix-key');
    const b = await indexBuild([x.srcFile, d, '--key', k1.pub]);
    const files = ls(d), h = headOf(d);
    const marker = path.join(d, MARKER);
    const markerOk = fs.existsSync(marker) && fs.lstatSync(marker).isFile() && fs.readFileSync(marker, 'utf8').includes('--key');
    if (h) signHead(d, k1.sign);
    const [ok, other, both, prod] = await Promise.all([indexVerify([d, '--key', k1.pub]), indexVerify([d, '--key', k2.pub]), indexVerify([d, '--key', k2.pub, '--key', k1.pub]), indexVerify([d])]);
    const notKey = path.join(TMP, 'ix-keys', 'not-a-key.pub');
    fs.writeFileSync(notKey, 'untrusted comment: nothing here\nhello\n');
    const vUsage = await Promise.all([indexVerify([d, '--key', k1.pub, '--key', k2.pub, '--key', k3.pub]), indexVerify([d, '--key', k1.pub, '--key', k1.pub]),
      indexVerify([d, '--key', k1.pub, '--test-key']), indexVerify([d, '--key', notKey]), indexVerify([d, '--key', path.join(TMP, 'ix-keys', 'none.pub')]),
      indexVerify([d, '--key', path.join(ROOT, 'host', 'src', 'keys', 'release.pub')]), indexVerify([d, '--key', path.join(KEYS, 'test-release.pub')]), indexVerify([d, '--key'])]);
    const bUsage = await Promise.all([indexBuild([x.srcFile, x.outDir('ix-key-u1'), '--key', k1.pub, '--key', k2.pub, '--key', k3.pub]), indexBuild([x.srcFile, x.outDir('ix-key-u2'), '--key', notKey]),
      indexBuild(['--resign', d, x.outDir('ix-key-u3'), '--key', k1.pub, '--test-key']), indexBuild([x.srcFile, x.outDir('ix-key-u4'), '--key', path.join(ROOT, 'host', 'src', 'keys', 'release-standby.pub')])]);
    check('IXT-custom-key', b.code === 0 && J(files) === J([MARKER, 'archives', 'catalog', 'index.json']) && markerOk && h !== null
      && signLines(b).length === 0 && b.out.includes(k1.keyId) && b.out.includes(IX_COMMENT(h.generated))
      && verifyLine(b) === `node scripts/index-verify.mjs ${relOf(d)} --key ${relOf(k1.pub)} --archives` && liveLine(b) === `node scripts/index-verify.mjs --live --key ${relOf(k1.pub)} --archives`
      && ok.code === 0 && ok.out.includes(`PASS signature of index.json (index key ${k1.keyId})`) && ok.out.includes('NOTE --key') && failLines(ok).length === 0
      && other.code === 1 && failLines(other).some(l => l.startsWith('FAIL signature of index.json: signed with a key that is not an index key'))
      && both.code === 0 && both.out.includes(`PASS signature of index.json (index key ${k1.keyId})`)
      && prod.code === 1 && failLines(prod).some(l => l.startsWith('FAIL signature of index.json: signed with a key that is not an index key')) && !prod.out.includes('NOTE --key')
      && vUsage.every(o => o.code === 2) && /not-a-key\.pub: not a minisign public key/.test(vUsage[3].err) && /none\.pub: cannot be read/.test(vUsage[4].err)
      && /release key/.test(vUsage[5].err) && /release key/.test(vUsage[6].err)
      && bUsage.every(o => o.code === 2) && ['ix-key-u1', 'ix-key-u2', 'ix-key-u3', 'ix-key-u4'].every(n => !fs.existsSync(x.outDir(n))),
      `${b.code} ${b.err} ${J(files)} | ok=${ok.code} ${failLines(ok).join(' / ')} | other=${other.code} both=${both.code} prod=${prod.code} | usage=${vUsage.map(o => o.code)} ${bUsage.map(o => o.code)} | ${vUsage.map(o => o.err.trim()).join(' / ')}`);
    // A folder verified with --key gets the marker as well, before any check (so a failing verify marks it too); --resign with --key
    // verifies with that key and marks the new folder; without --key the product keys refuse the custom-key head.
    const plain = x.outDir('ix-key-plain');
    fs.cpSync(x.out, plain, { recursive: true });
    signHead(plain, k1.sign);
    const unmarked = !ls(plain).includes(MARKER);
    const pv = await indexVerify([plain, '--key', k1.pub]);
    const failing = x.outDir('ix-key-failing');
    fs.cpSync(x.out, failing, { recursive: true }); // its head is signed with the TEST key, which k1 is not
    const fv = await indexVerify([failing, '--key', k1.pub]);
    const old = x.outDir('ix-key-old');
    if (h) { fs.cpSync(d, old, { recursive: true }); backdate(old, -2 * DAY, k1.sign); }
    const rsOut = x.outDir('ix-key-rs');
    const [r, rProd] = await Promise.all([indexBuild(['--resign', old, rsOut, '--key', k1.pub]), indexBuild(['--resign', old, x.outDir('ix-key-rs-prod')])]);
    const rPuts = putLines(r);
    check('IXT-custom-key-marks', unmarked && pv.code === 0 && ls(plain).includes(MARKER) && fv.code === 1 && ls(failing).includes(MARKER)
      && r.code === 0 && ls(rsOut).includes(MARKER) && r.out.includes('RE-SIGNED') && signLines(r).length === 0
      && verifyLine(r) === `node scripts/index-verify.mjs ${relOf(rsOut)} --key ${relOf(k1.pub)} --archives` && rPuts.length === 2
      && rProd.code === 1 && /does not verify \(unknown_key\)/.test(rProd.err) && !fs.existsSync(x.outDir('ix-key-rs-prod')),
      `unmarked=${unmarked} pv=${pv.code} ${J(ls(plain))} fv=${fv.code} ${J(ls(failing))} | r=${r.code} ${r.err} ${J(ls(rsOut))} | prod=${rProd.code} ${rProd.err}`);
    // --live with --prefix and --key: a loopback server with a k1-signed index; the published index alone, then the folder against it.
    const routes = new Map<string, Route>();
    const s = await serve(routes);
    const base = s.base.replace('/desktop/', '/v1/');
    const ld = x.outDir('ix-key-live');
    const lb = await indexBuild([x.srcFile, ld, '--prefix', base, '--key', k1.pub]);
    if (lb.code === 0) { signHead(ld, k1.sign, base); fillRoutes(routes, ld); }
    const cwd = mk('ix-key-live-cwd');
    const lv = await indexVerify(['--live', '--prefix', base, '--key', k1.pub], cwd);
    const cv = await indexVerify([ld, '--live', '--prefix', base, '--key', k1.pub], cwd);
    const lk2 = await indexVerify(['--live', '--prefix', base, '--key', k2.pub], cwd);
    await s.close();
    check('IXT-custom-key-live', lb.code === 0 && liveLine(lb) === `node scripts/index-verify.mjs --live --prefix ${base} --key ${relOf(k1.pub)} --archives`
      && lv.code === 0 && lv.out.includes(`PASS signature of index.json (index key ${k1.keyId})`) && cv.code === 0 && cv.out.includes('PASS not older than the published index')
      && lk2.code === 1 && fs.readdirSync(cwd).length === 0, `${lb.code} ${lb.err} | ${lv.all} | ${cv.all} | k2=${lk2.code}`);
  }

  // IXT-head-from: --head-from <unsigned folder> writes index.json for the one catalog the folder holds (built elsewhere: the plugins
  // repository's build-index.mjs): generated now, expires 60 days later (--lifetime-days), naming that catalog by URL, size and SHA-256.
  // Nothing else in the folder changes. It refuses a folder that holds a signature or a head, a catalog the app would drop a listing of
  // (or ignore, or change), one generated in the future, and a folder without exactly one catalog file named by its SHA-256.
  {
    const baseCat = readJson(path.join(x.out, 'catalog', x.catFiles[0])); // the first index's catalog: two listings, one revocation
    const catOf = (edit: (c: Record<string, any>) => void = () => { /* as it is */ }) => {
      const c = JSON.parse(JSON.stringify(baseCat)); c.generated = stampAt(-3_600_000); edit(c); return Buffer.from(JSON.stringify(c, null, 2) + '\n');
    };
    const folder = (name: string, cat: Buffer, o: { archives?: boolean; extra?: (d: string) => void } = {}) => {
      const d = x.outDir(name);
      fs.mkdirSync(path.join(d, 'catalog'), { recursive: true });
      fs.writeFileSync(path.join(d, 'catalog', `${sha(cat)}.json`), cat);
      if (o.archives) fs.cpSync(path.join(x.out, 'archives'), path.join(d, 'archives'), { recursive: true });
      o.extra?.(d);
      return d;
    };
    const cat1 = catOf();
    const d1 = folder('ix-hf', cat1, { archives: true });
    const g = await indexBuild(['--head-from', d1]);
    const files = ls(d1), h = headOf(d1);
    let parsed: ReturnType<typeof parseCatalog> | null = null;
    try { if (h) parsed = parseCatalog(cat1, h); } catch { /* checked below */ }
    const gen = Date.parse(h?.generated ?? '');
    if (h) signHead(d1, signIndex);
    const v = await indexVerify([d1, '--test-key']);
    check('IXT-head-from', g.code === 0 && h !== null && Math.abs(Date.now() - gen) < 10 * 60_000 && Date.parse(h.expires) - gen === 60 * DAY && J(h.flags) === '{}'
      && J(h.catalog) === J({ url: `${MARKET_URL_PREFIX}catalog/${sha(cat1)}.json`, sha256: sha(cat1), size: cat1.length }) && parsed !== null && parsed.dropped === 0 && parsed.plugins.length === 2
      && J(files) === J(['archives', 'catalog', 'index.json']) && J(ls(path.join(d1, 'catalog'))) === J([`${sha(cat1)}.json`]) && fs.readFileSync(path.join(d1, 'catalog', `${sha(cat1)}.json`)).equals(cat1)
      && /^HEAD index \S+ for catalog\/[0-9a-f]{64}\.json in /m.test(g.out)
      && J(signLines(g)) === J([`scripts/release-sign.sh ${relOf(d1)}/index.json index "${IX_COMMENT(h.generated)}"`]) && verifyLine(g) === `node scripts/index-verify.mjs ${relOf(d1)} --archives`
      && v.code === 0 && v.out.includes(`INDEX VERIFY OK ${h.generated}`), `${g.code} ${g.all} | ${J(files)} | v=${v.code} ${failLines(v).join(' / ')}`);
    // With --prefix, --key and --lifetime-days: the head under that prefix, the folder marked, verified with that key.
    const catP2 = Buffer.from(cat1.toString('utf8').split(MARKET_URL_PREFIX).join(P2));
    const d2 = folder('ix-hf-key', catP2, { archives: true });
    const g2 = await indexBuild(['--head-from', d2, '--prefix', P2, '--key', k1.pub, '--lifetime-days', '30']);
    const files2 = ls(d2), h2 = headOf(d2, P2);
    if (h2) signHead(d2, k1.sign, P2);
    const v2 = await indexVerify([d2, '--prefix', P2, '--key', k1.pub]);
    check('IXT-head-from-key', g2.code === 0 && h2 !== null && h2.catalog.url === `${P2}catalog/${sha(catP2)}.json` && Date.parse(h2.expires) - Date.parse(h2.generated) === 30 * DAY
      && J(files2) === J([MARKER, 'archives', 'catalog', 'index.json']) && signLines(g2).length === 0
      && verifyLine(g2) === `node scripts/index-verify.mjs ${relOf(d2)} --prefix ${P2} --key ${relOf(k1.pub)} --archives` && v2.code === 0 && v2.out.includes('INDEX VERIFY OK'),
      `${g2.code} ${g2.all} | ${J(files2)} | v2=${v2.code} ${failLines(v2).join(' / ')}`);
    const refusals: [string, string, RegExp][] = [
      ['signature', folder('ix-hf-r-sig', cat1, { extra: dd => fs.writeFileSync(path.join(dd, 'index.json.minisig'), 'x\n') }), /holds a signature \(index\.json\.minisig\)/],
      ['head', folder('ix-hf-r-head', cat1, { extra: dd => fs.writeFileSync(path.join(dd, 'index.json'), '{}\n') }), /index\.json exists/],
      ['dropped', folder('ix-hf-r-drop', catOf(c => { c.plugins[0].name = 'n'.repeat(61); })), /the app drops 1 listing: dev\.example\.intel \(/],
      ['admit', folder('ix-hf-r-admit', catOf(c => { c.plugins.push({ ...c.plugins[1], id: 'nul.example.x' }); })), /the app drops the listing nul\.example\.x \(its id starts with a Windows device name\)/],
      ['type', folder('ix-hf-r-type', catOf(c => { c.plugins[1].type = 'bundle'; })), /the app ignores the listing dev\.example\.themes/],
      ['category', folder('ix-hf-r-cat', catOf(c => { c.plugins[0].categories = ['intel', 'pvp']; })), /removes a category it does not know from the listing dev\.example\.intel/],
      ['future', folder('ix-hf-r-future', catOf(c => { c.generated = stampAt(3_600_000); })), /the catalog was generated \S+, after now/],
      ['revoked', folder('ix-hf-r-rev', catOf(c => { c.revoked = [{ id: 'dev.example.bad' }]; })), /the app refuses the catalog/],
      ['none', (() => { const dd = x.outDir('ix-hf-r-none'); fs.mkdirSync(path.join(dd, 'catalog'), { recursive: true }); return dd; })(), /holds no catalog file/],
      ['two', folder('ix-hf-r-two', cat1, { extra: dd => { const c2 = catOf(c => { c.revoked = []; }); fs.writeFileSync(path.join(dd, 'catalog', `${sha(c2)}.json`), c2); } }), /holds 2 catalog files/],
      ['name', folder('ix-hf-r-name', cat1, { extra: dd => fs.renameSync(path.join(dd, 'catalog', `${sha(cat1)}.json`), path.join(dd, 'catalog', `${'0'.repeat(64)}.json`)) }), /does not match its name/],
      ['missing', x.outDir('ix-hf-r-missing'), /ix-hf-r-missing: not a folder/],
    ];
    const before = refusals.map(([, dd]) => J(ls(dd)));
    const ref = await Promise.all(refusals.map(([, dd]) => indexBuild(['--head-from', dd])));
    const usage = await Promise.all([indexBuild(['--head-from', d1, x.outDir('ix-hf-u1')]), indexBuild(['--head-from']), indexBuild(['--head-from', '--resign', d1, x.outDir('ix-hf-u2')]),
      indexBuild(['--head-from', d1, '--test-key']), indexBuild(['--head-from', '--head-from', d1])]);
    check('IXT-head-from-refusals', ref.every((o, i) => o.code === 1 && /REFUSED/.test(o.err) && refusals[i][2].test(o.err) && J(ls(refusals[i][1])) === before[i])
      && usage.every(o => o.code === 2) && !fs.existsSync(x.outDir('ix-hf-u1')) && !fs.existsSync(x.outDir('ix-hf-u2')),
      ref.map((o, i) => `${refusals[i][0]}=${o.code} ${o.err.trim()}`).join(' | ') + ` | usage=${usage.map(o => o.code)}`);
  }

  // IXT-admit-module: the tools take the listing admission from market/admit.js, never from the client's wiring
  // (market/wire.js and its imports), so the vendored closure of the index tools stays the trust modules.
  {
    const lib = pathToFileURL(path.join(SCRIPTS, 'release-lib.mjs')).href;
    const probe = path.join(TMP, 'admit-probe.mjs');
    fs.writeFileSync(probe, [
      "import { createRequire } from 'node:module';",
      `const { loadHost, loadHostMarket } = await import(${J(lib)});`,
      'loadHost(); const m = loadHostMarket();',
      "const cache = Object.keys(createRequire(import.meta.url).cache).map(k => k.split(String.fromCharCode(92)).join('/'));",
      "console.log(JSON.stringify({ admit: typeof m.admit?.listingAdmit, keys: Object.keys(m).sort(), market: cache.filter(k => k.includes('/dist/market/')).map(k => k.slice(k.lastIndexOf('/') + 1)).sort() }));",
    ].join('\n'));
    const r = cp.spawnSync(process.execPath, [probe], { encoding: 'utf8' });
    let got: { admit?: string; keys?: string[]; market?: string[] } = {};
    try { got = JSON.parse(r.stdout); } catch { /* checked below */ }
    check('IXT-admit-module', r.status === 0 && got.admit === 'function' && J(got.keys) === J(['admit', 'shotimage', 'stagecheck', 'themePackage', 'zipread'])
      && !!got.market && got.market.includes('admit.js') && !got.market.includes('wire.js') && !got.market.some(f => ['client.js', 'installer.js', 'updates.js', 'records.js'].includes(f)),
      `${r.status} ${r.stdout} ${r.stderr}`);
  }
}

// ---- secret keys: refused in a release folder, in this machine's key folders and anywhere in the repository -----------------------------
async function secretKeyChecks(dir: string): Promise<void> {
  const planted: string[] = []; // every planted key's base64 line: a finding names a place, never the content
  const plant = (file: string, kind: 'Sc' | 'plain') => { const t = fakeSecret(kind); planted.push(t.split('\n')[1]); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, t); };
  const noContent = (...os: Out[]) => os.every(o => planted.every(b => !o.all.includes(b) && !o.all.includes(b.slice(0, 24))));
  const d1 = copyRelease(dir, 'secret-in-release');
  plant(path.join(d1, 'release.key'), 'Sc');
  const a = await verify([d1, '--test-key']);
  const d2 = copyRelease(dir, 'plain-secret-in-release');
  plant(path.join(d2, 'sub', 'x.key'), 'plain');
  const b = await verify([d2, '--test-key']);
  check('RL-secret-key-in-release-folder', a.code === 1 && a.err.includes(`REFUSED`) && a.err.includes(`the release folder: ${VERSION}/release.key`) && !a.out.includes('PASS')
    && b.code === 1 && b.err.includes(`the release folder: ${VERSION}/sub/x.key`) && noContent(a, b)
    // The refusal names where each secret key lives: the release keys in eve-cyno/desktop, the index key in eve-cyno/plugins.
    && a.err.includes('eve-cyno/desktop') && a.err.includes('eve-cyno/plugins'), `${a.code} ${a.err} | ${b.code} ${b.err}`);
  const home = mk('home-with-key');
  plant(path.join(home, '.minisign', 'minisign.key'), 'Sc');
  const c = await assemble([VERSION, ART_LIN, ART_WIN, '--out', path.join(TMP, 'rel-home-key')], TMP, { HOME: home });
  const e = await verify([dir, '--test-key'], TMP, { HOME: home });
  const cfg = mk('minisign-config');
  plant(path.join(cfg, 'minisign.key'), 'Sc');
  const f = await verify([dir, '--test-key'], TMP, { MINISIGN_CONFIG_DIR: cfg });
  // The checklist's own key folder (~/eve-cyno-keys): a key session run on this machine by mistake is caught.
  const home2 = mk('home-with-key-folder');
  plant(path.join(home2, 'eve-cyno-keys', 'release-standby.key'), 'Sc');
  const g = await verify([dir, '--test-key'], TMP, { HOME: home2 });
  const h = await assemble([VERSION, ART_LIN, ART_WIN, '--out', path.join(TMP, 'rel-home-key-folder')], TMP, { HOME: home2 });
  check('RL-secret-key-in-home', c.code === 1 && c.err.includes('~/.minisign: minisign.key') && !fs.existsSync(path.join(TMP, 'rel-home-key', VERSION)) && e.code === 1
    && e.err.includes('~/.minisign: minisign.key') && f.code === 1 && f.err.includes('$MINISIGN_CONFIG_DIR: minisign.key'), `${c.code} ${c.err} | ${e.code} | ${f.code} ${f.err}`);
  check('RL-secret-key-in-key-folder', g.code === 1 && g.err.includes('~/eve-cyno-keys: release-standby.key') && h.code === 1 && !fs.existsSync(path.join(TMP, 'rel-home-key-folder', VERSION))
    && noContent(c, e, f, g, h), `${g.code} ${g.err} | ${h.code}`);
  // A link counts as the file it names, and neither a UTF-8 byte-order mark nor a first line that is no "untrusted
  // comment:" hides a key (minisign 0.12 signs with such a file all the same: it reads the second line whatever the first says).
  {
    const keyLine = (t: string) => t.split('\n')[1];
    const d4 = copyRelease(dir, 'secret-bom');
    const bom = fakeSecret('Sc'); planted.push(keyLine(bom)); fs.writeFileSync(path.join(d4, 'bom.key'), '\uFEFF' + bom);
    const d5 = copyRelease(dir, 'secret-no-comment');
    const bare = fakeSecret('plain'); planted.push(keyLine(bare)); fs.writeFileSync(path.join(d5, 'notes.txt'), `my notes\n${keyLine(bare)}\n`);
    const vb = await verify([d4, '--test-key']), vn = await verify([d5, '--test-key']);
    let linked: Out | null = null;
    if (!WIN) {
      const d3 = copyRelease(dir, 'secret-linked-in-release');
      const elsewhere = path.join(mk('outside-keys'), 'real.key');
      plant(elsewhere, 'Sc');
      fs.symlinkSync(elsewhere, path.join(d3, 'linked.key'));
      linked = await verify([d3, '--test-key']);
    }
    check('RL-secret-key-hidden-forms', vb.code === 1 && vb.err.includes(`the release folder: ${VERSION}/bom.key`) && vn.code === 1 && vn.err.includes(`the release folder: ${VERSION}/notes.txt`)
      && (linked === null || (linked.code === 1 && linked.err.includes(`the release folder: ${VERSION}/linked.key`) && !linked.err.includes('real.key'))) && noContent(vb, vn, ...(linked ? [linked] : [])),
      `${vb.code} ${vb.err} | ${vn.code} ${vn.err} | ${linked?.code} ${linked?.err}`);
  }
  // On Windows a release folder on another drive is outside the repository, so it is scanned (path.relative gives such a
  // path back absolute, which the old test took for "inside"). The rule runs here with Windows path semantics.
  {
    const lib = pathToFileURL(path.join(SCRIPTS, 'release-lib.mjs')).href;
    const cases: [string, string, 'win32' | 'posix', boolean][] = [
      ['C:\\repo', 'D:\\rel\\0.1.0', 'win32', false], ['C:\\repo', '\\\\host\\share\\rel', 'win32', false], ['C:\\repo', 'C:\\repo\\release\\0.1.0', 'win32', true],
      ['C:\\repo', 'C:\\other', 'win32', false], ['/repo', '/repo/..notes', 'posix', true], ['/repo', '/repo/../x', 'posix', false], ['/repo', '/repo', 'posix', true],
    ];
    const code = `import path from 'node:path'; const { insideDir } = await import(${J(lib)}); const cases = ${J(cases)};
      console.log(JSON.stringify(cases.map(([root, p, kind]) => insideDir(root, p, path[kind]))));`;
    const r = cp.spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
    check('RL-secret-key-other-drive-is-outside', r.status === 0 && r.stdout.trim() === J(cases.map(c => c[3])), `${r.status} ${r.stdout} ${r.stderr}`);
    const src = fs.readFileSync(path.join(SCRIPTS, 'release-lib.mjs'), 'utf8');
    check('RL-secret-key-dirs-use-insideDir', /if \(insideDir\(ROOT, path\.resolve\(d\)\)\) continue;/.test(src) && !/path\.relative\(ROOT, d\)\.startsWith\('\.\.'\)/.test(src));
  }
  // The documented limits are the code's: files over 4 KiB are not read, and outside the repository the scan goes 3 folders deep.
  {
    const src = fs.readFileSync(path.join(SCRIPTS, 'release-lib.mjs'), 'utf8'), doc = fs.readFileSync(path.join(ROOT, 'docs', 'release-checklist.md'), 'utf8');
    check('RL-secret-key-limits-documented', /export const SECRET_SCAN_MAX_BYTES = 4096;/.test(src) && /export const SECRET_SCAN_DEPTH = 3;/.test(src)
      && /a\s+file\s+over\s+4\s+KiB\s+is\s+not\s+read/.test(doc) && /three\s+folders\s+deep/.test(doc) && /do\s+not\s+follow\s+a\s+link\s+to\s+a\s+folder/.test(doc));
  }
  // The repository scan, in a scratch copy of the scripts (host/dist and the test public key linked in): an untracked or a git-ignored
  // secret anywhere is refused, an encrypted key at a test-key path is refused, and the committed unencrypted test secrets are the only
  // ones allowed.
  if (WIN) { console.log('INFO the repository-scan check needs symbolic links and git: skipped on Windows'); return; }
  const repo = mk('scan-repo');
  mk('scan-repo', 'scripts'); mk('scan-repo', 'host', 'test', 'keys');
  for (const s of ['release-lib.mjs', 'release-verify.mjs']) fs.copyFileSync(path.join(SCRIPTS, s), path.join(repo, 'scripts', s));
  fs.symlinkSync(path.join(ROOT, 'host', 'dist'), path.join(repo, 'host', 'dist'));
  fs.copyFileSync(path.join(KEYS, 'test-release.pub'), path.join(repo, 'host', 'test', 'keys', 'test-release.pub'));
  fs.copyFileSync(path.join(KEYS, 'test-release.key'), path.join(repo, 'host', 'test', 'keys', 'test-release.key'));
  fs.writeFileSync(path.join(repo, '.gitignore'), 'host/dist\ntmp/\n');
  cp.execFileSync('git', [...GIT_TRUST, 'init', '-q'], { cwd: repo });
  const scan = () => run(path.join(repo, 'scripts', 'release-verify.mjs'), [dir, '--test-key'], { cwd: repo });
  const clean = await scan();
  plant(path.join(repo, 'notes', 'release.key'), 'Sc');
  const stray = await scan();
  fs.rmSync(path.join(repo, 'notes'), { recursive: true });
  plant(path.join(repo, 'tmp', 'old', 'deep', 'er', 'index.key'), 'Sc');
  const ignored = await scan();
  fs.rmSync(path.join(repo, 'tmp'), { recursive: true });
  plant(path.join(repo, 'host', 'test', 'keys', 'test-index.key'), 'Sc');
  const encAtTestPath = await scan();
  check('RL-secret-key-in-repo', clean.code === 0 && stray.code === 1 && stray.err.includes('this repository: notes/release.key')
    && ignored.code === 1 && ignored.err.includes('this repository (git-ignored): tmp/old/deep/er/index.key')
    && encAtTestPath.code === 1 && encAtTestPath.err.includes('this repository: host/test/keys/test-index.key') && !encAtTestPath.err.includes('test-release.key')
    && noContent(stray, ignored, encAtTestPath), `${clean.code} ${clean.all} | ${stray.code} ${stray.err} | ${ignored.code} ${ignored.err} | ${encAtTestPath.code} ${encAtTestPath.err}`);
  // A link in the repository to a key elsewhere is refused, and so is a link at a test-key path, even to an unencrypted key
  // (the committed test secrets are regular files).
  fs.rmSync(path.join(repo, 'host', 'test', 'keys', 'test-index.key'));
  const outside = mk('outside-repo-keys');
  plant(path.join(outside, 'k.key'), 'Sc'); plant(path.join(outside, 'p.key'), 'plain');
  fs.mkdirSync(path.join(repo, 'notes')); fs.symlinkSync(path.join(outside, 'k.key'), path.join(repo, 'notes', 'link.key'));
  const linkInRepo = await scan();
  fs.rmSync(path.join(repo, 'notes'), { recursive: true });
  fs.symlinkSync(path.join(outside, 'p.key'), path.join(repo, 'host', 'test', 'keys', 'test-index.key'));
  const linkAtTestPath = await scan();
  fs.rmSync(path.join(repo, 'host', 'test', 'keys', 'test-index.key'));
  const cleanAgain = await scan();
  check('RL-secret-key-link-in-repo', linkInRepo.code === 1 && linkInRepo.err.includes('this repository: notes/link.key') && linkAtTestPath.code === 1
    && linkAtTestPath.err.includes('this repository: host/test/keys/test-index.key') && cleanAgain.code === 0 && noContent(linkInRepo, linkAtTestPath),
    `${linkInRepo.code} ${linkInRepo.err} | ${linkAtTestPath.code} ${linkAtTestPath.err} | ${cleanAgain.code} ${cleanAgain.err}`);
}

// ---- release-build.sh in a scratch repository with stub go and npm ---------------------------------------------------------------------
async function buildChecks(): Promise<void> {
  if (WIN) { console.log('INFO release-build.sh is a bash script: its checks run on Linux (release-build.ps1 is not tested here)'); return; }
  const stubBin = mk('stub-bin'), log = path.join(TMP, 'stub.log');
  fs.writeFileSync(path.join(stubBin, 'go'), `#!/usr/bin/env bash
echo "go $*" >> "$STUB_LOG"
dir=.
if [ "$1" = "-C" ]; then dir=$2; shift 2; fi
case "$1" in
  build) out=""; while [ $# -gt 0 ]; do [ "$1" = "-o" ] && out=$2; shift; done; mkdir -p "$dir/$(dirname "$out")"; printf 'stub sidecar %s\\n' "\${STUB_SIDECAR_EXTRA:-}" > "$dir/$out" ;;
  version) [ -n "\${STUB_GO_VERSION_FAIL:-}" ] && exit 1; printf 'cynod: go1.27\\n\\tbuild\\t-trimpath=true\\n'; [ -n "\${STUB_TAGS:-}" ] && printf '\\tbuild\\t-tags=%s\\n' "$STUB_TAGS" ;;
esac
exit 0
`, { mode: 0o755 });
  fs.writeFileSync(path.join(stubBin, 'npm'), `#!/usr/bin/env bash
echo "npm $*" >> "$STUB_LOG"
if [ "$*" = "--prefix host run dist:linux" ]; then
  mkdir -p host/release host/dist
  [ -n "\${STUB_NO_ARTIFACT:-}" ] || printf 'stub AppImage bytes\\n' > host/release/EVE-Cyno.AppImage
  printf 'exports.TEST_BUILD = %s;\\n' "\${STUB_DIST_TEST:-false}" > host/dist/buildinfo.js
fi
exit 0
`, { mode: 0o755 });
  let n = 0;
  const repo = (o: { setVersionStub?: boolean } = {}) => {
    const r = mk(`build-repo-${++n}`);
    mk(`build-repo-${n}`, 'scripts'); mk(`build-repo-${n}`, 'host'); mk(`build-repo-${n}`, 'cynod');
    fs.copyFileSync(path.join(SCRIPTS, 'release-build.sh'), path.join(r, 'scripts', 'release-build.sh'));
    fs.chmodSync(path.join(r, 'scripts', 'release-build.sh'), 0o755);
    fs.writeFileSync(path.join(r, 'scripts', 'game-data.mjs'), "import fs from 'node:fs'; fs.appendFileSync(process.env.STUB_LOG, 'game-data ' + process.argv.slice(2).join(' ') + '\\n'); process.exit(process.env.STUB_STALE_DATA ? 1 : 0);\n");
    if (o.setVersionStub) fs.writeFileSync(path.join(r, 'scripts', 'set-version.mjs'), "import fs from 'node:fs'; fs.writeFileSync('host/package.json', fs.readFileSync('host/package.json', 'utf8').replace('0.0.1', process.argv[2])); fs.writeFileSync('README.md', 'changed');\n");
    else fs.copyFileSync(path.join(SCRIPTS, 'set-version.mjs'), path.join(r, 'scripts', 'set-version.mjs'));
    fs.writeFileSync(path.join(r, 'host', 'package.json'), JSON.stringify({ name: 'eve-cyno-desktop', version: '0.0.1' }, null, 2) + '\n');
    fs.writeFileSync(path.join(r, 'host', 'package-lock.json'), JSON.stringify({ name: 'eve-cyno-desktop', version: '0.0.1', lockfileVersion: 3, packages: { '': { name: 'eve-cyno-desktop', version: '0.0.1' } } }, null, 2) + '\n');
    fs.writeFileSync(path.join(r, 'cynod', 'go.mod'), 'module x\n');
    fs.writeFileSync(path.join(r, 'README.md'), 'x\n');
    // The repository's own ignore rules (build output, release/, .env) plus nothing else: what the real build sees as clean.
    fs.copyFileSync(path.join(ROOT, '.gitignore'), path.join(r, '.gitignore'));
    const g = (...a: string[]) => cp.execFileSync('git', [...GIT_TRUST, '-c', 'user.name=selftest', '-c', 'user.email=selftest@invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: r, stdio: 'ignore' });
    g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'init');
    return r;
  };
  const sh = async (r: string, args: string[], env: Record<string, string> = {}) => {
    fs.writeFileSync(log, '');
    const o = await run(path.join(r, 'scripts', 'release-build.sh'), args, { cwd: r, node: false, env: { PATH: `${stubBin}:${process.env.PATH ?? ''}`, STUB_LOG: log, ...env } });
    return { ...o, calls: fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) };
  };
  const pkgVersion = (r: string) => (readJson(path.join(r, 'host', 'package.json')) as { version: string }).version;
  {
    const r = repo();
    const o = await sh(r, ['0.1.0']);
    const lockV = (readJson(path.join(r, 'host', 'package-lock.json')) as { version: string; packages: Record<string, { version: string }> });
    const stub = Buffer.from('stub AppImage bytes\n');
    check('RL-build-sets-version-builds-product', o.code === 0 && pkgVersion(r) === '0.1.0' && lockV.version === '0.1.0' && lockV.packages[''].version === '0.1.0'
      && J(o.calls) === J(['game-data check desktop', 'go -C cynod build -trimpath -o bin/product/cynod ./cmd/cynod', 'go version -m cynod/bin/product/cynod', 'npm --prefix host ci', 'npm --prefix host run dist:linux'])
      && o.out.includes(`BUILT host/release/EVE-Cyno.AppImage  ${stub.length} bytes  sha256 ${sha(stub)}  (version 0.1.0)`)
      && o.out.includes('git tag -a desktop-v0.1.0') && o.out.includes('git commit -m "release: desktop 0.1.0" -- host/package.json host/package-lock.json'), `${o.code} ${o.all} ${J(o.calls)}`);
    check('RL-build-never-test', o.calls.every(c => !/build:test|:test\b|testhooks|-tags/.test(c)), J(o.calls));
    // Built again on the version commit: nothing changes, no commit line.
    cp.execFileSync('git', [...GIT_TRUST, '-c', 'user.name=selftest', '-c', 'user.email=selftest@invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-am', 'v'], { cwd: r });
    const again = await sh(r, ['0.1.0']);
    check('RL-build-on-version-commit', again.code === 0 && !again.out.includes('git commit') && again.out.includes('git tag -a desktop-v0.1.0'), again.all);
  }
  {
    const r = repo();
    fs.writeFileSync(path.join(r, 'untracked.txt'), 'x');
    const a = await sh(r, ['0.1.0']);
    fs.rmSync(path.join(r, 'untracked.txt'));
    fs.appendFileSync(path.join(r, 'README.md'), 'edit\n');
    const b = await sh(r, ['0.1.0']);
    check('RL-build-refuses-dirty', a.code === 1 && /REFUSED: the working tree has changes or untracked files/.test(a.err) && /never commit a credential/.test(a.err) && a.calls.length === 0 && b.code === 1 && b.calls.length === 0 && pkgVersion(r) === '0.0.1', `${a.code} ${a.err} | ${b.code}`);
  }
  {
    // A credentials file (.env) is git-ignored, so it never makes the tree dirty and is never offered for a commit.
    const r = repo();
    fs.writeFileSync(path.join(r, '.env'), 'CLOUDFLARE_API_TOKEN=not-a-real-token\n');
    fs.writeFileSync(path.join(r, 'host', '.env.local'), 'X=1\n');
    const o = await sh(r, ['0.1.0']);
    check('RL-build-ignored-env-not-dirty', o.code === 0 && o.out.includes('BUILT host/release/EVE-Cyno.AppImage') && !o.all.includes('not-a-real-token'), `${o.code} ${o.err}`);
  }
  {
    const r = repo();
    const outs = [await sh(r, []), await sh(r, ['0.1.0-rc.1']), await sh(r, ['v0.1.0']), await sh(r, ['0.1.0', 'x'])];
    check('RL-build-usage', outs.every(o => o.code === 2 && o.calls.length === 0 && o.err.includes('usage: scripts/release-build.sh <x.y.z>')) && pkgVersion(r) === '0.0.1', outs.map(o => `${o.code} ${o.err}`).join(' | '));
  }
  {
    const r1 = repo(), r2 = repo(), r3 = repo(), r4 = repo({ setVersionStub: true });
    const hooks = await sh(r1, ['0.1.0'], { STUB_TAGS: 'testhooks' });
    const strings = await sh(r2, ['0.1.0'], { STUB_SIDECAR_EXTRA: 'EVECYNO_TEST_SSO_METADATA_URL' });
    const testDist = await sh(r3, ['0.1.0'], { STUB_DIST_TEST: 'true' });
    const extra = await sh(r4, ['0.1.0']);
    const goVersion = await sh(repo(), ['0.1.0'], { STUB_GO_VERSION_FAIL: '1' });
    check('RL-build-go-version-checked', goVersion.code === 1 && /REFUSED: go version -m failed/.test(goVersion.err) && !goVersion.calls.includes('npm --prefix host run dist:linux'), goVersion.all);
    const noArtifact = await sh(repo(), ['0.1.0'], { STUB_NO_ARTIFACT: '1' });
    check('RL-build-needs-artifact', noArtifact.code === 1 && /REFUSED: host\/release\/EVE-Cyno\.AppImage was not written/.test(noArtifact.err) && !noArtifact.out.includes('BUILT'), noArtifact.all);
    const noDist = (o: { calls: string[] }) => !o.calls.includes('npm --prefix host run dist:linux');
    check('RL-build-refuses-test-parts', hooks.code === 1 && /testhooks tag/.test(hooks.err) && noDist(hooks) && strings.code === 1 && /EVECYNO_TEST_ names/.test(strings.err) && noDist(strings)
      && testDist.code === 1 && /not a product build/.test(testDist.err) && !testDist.out.includes('BUILT'), `${hooks.code} ${hooks.err} | ${strings.code} ${strings.err} | ${testDist.code} ${testDist.err}`);
    check('RL-build-version-files-only', extra.code === 1 && /changed more than the version files/.test(extra.err) && J(extra.calls) === J(['game-data check desktop']), `${extra.code} ${extra.err}`);
  }
  {
    const r = repo();
    const o = await sh(r, ['0.1.0'], { STUB_STALE_DATA: '1' });
    check('RL-build-refuses-stale-game-data', o.code === 1 && /REFUSED: the bundled game data check failed/.test(o.err) && J(o.calls) === J(['game-data check desktop']) && pkgVersion(r) === '0.0.1', `${o.code} ${o.all} ${J(o.calls)}`);
  }
  // Static: the .ps1 follows the same steps (it cannot run here).
  const ps1 = fs.readFileSync(path.join(SCRIPTS, 'release-build.ps1'), 'utf8').split('\n').filter(l => !l.trim().startsWith('#')).join('\n'); // the code, not its comments
  check('RL-build-ps1-same-steps', /git status --porcelain/.test(ps1) && /scripts\/set-version\.mjs/.test(ps1) && /'scripts\/game-data\.mjs', 'check', 'desktop'[\s\S]*'scripts\/set-version\.mjs'/.test(ps1) && /'run', 'dist:win'/.test(ps1) && !/dist:win:test|build:test|'-tags'/.test(ps1)
    && /testhooks/.test(ps1) && /EVECYNO_TEST_/.test(ps1) && /never commit a credential/.test(ps1)
    // the tagged release commit only: the tag must point at HEAD, and set-version may change nothing there
    && /git tag --points-at HEAD/.test(ps1) && /-notcontains "desktop-v\$Version"\) \{ Refuse/.test(ps1) && /if \(\$changed\.Count -gt 0\) \{ Refuse/.test(ps1)
    && /go version -m[^\n]*\n[^\n]*LASTEXITCODE -ne 0\) \{ Refuse/.test(ps1));
}

// ---- index-verify --archives: each archive read as the app reads it, its manifest compared with its listing ----------------
type ZipSpec = { name: string; data?: Buffer | string; mode?: number };
async function indexArchiveChecks(): Promise<void> {
  const zw = require(path.join(ROOT, 'host', 'test', 'zipwrite.mjs')) as { zip(e: ZipSpec[]): Buffer; S_IFLNK: number };
  const themeDir = path.join(ROOT, 'host', 'themes', 'dev.evecyno.theme.catppuccin');
  const theme = { ...readJson(path.join(themeDir, 'theme.json')), id: 'dev.example.themes', name: 'Dusk Themes', author: 'Example Author', version: '2.0.0' };
  const license = fs.readFileSync(path.join(themeDir, 'LICENSE'));
  // The listing names the network origin with another case and the default storage quota left out: both sides are compared normalised.
  const listed = { overlays: true, network: ['https://API.example.com'] };
  const manifest = (over: Record<string, unknown> = {}) => ({ id: 'dev.example.intel', name: 'Intel Board', author: 'Example Author', version: '1.1.0', engines: { 'eve-cyno-api': '^1.0.0' },
    main: 'index.html', permissions: { network: ['https://api.example.com'], overlays: true, storage: { quotaMB: 5 } }, ...over });
  const plugin = (over: Record<string, unknown> = {}, extra: ZipSpec[] = []) => zw.zip([{ name: 'plugin.json', data: JSON.stringify(manifest(over)) }, { name: 'index.html', data: '<!doctype html><title>x</title>' }, ...extra]);
  const themeZip = (t: Record<string, unknown> = theme) => zw.zip([{ name: 'theme.json', data: JSON.stringify(t) }, { name: 'LICENSE', data: license }]);
  let n = 0;
  const build = async (zips: Record<string, Buffer>): Promise<string> => {
    const src = mk(`ixa-src-${++n}`, 'zips');
    for (const [k, b] of Object.entries(zips)) fs.writeFileSync(path.join(src, `${k}.zip`), b);
    const f = path.join(path.dirname(src), 'index-src.json');
    fs.writeFileSync(f, JSON.stringify({ plugins: [
      { id: 'dev.example.intel', type: 'plugin', name: 'Intel Board', author: 'Example Author', summary: 'Intel reports', description: '', categories: ['intel'], source: null, versions: [
        { version: '1.1.0', released: '2026-10-20', changes: '', archive: 'zips/intel11.zip', engines: '^1.0.0', permissions: listed },
        { version: '1.0.0', released: '2026-10-01', changes: '', archive: 'zips/intel10.zip', engines: '^1.0.0', permissions: listed }] },
      { id: 'dev.example.themes', type: 'theme', name: 'Dusk Themes', author: 'Example Author', summary: 'Dark themes', description: '', categories: ['themes'], source: null,
        versions: [{ version: '2.0.0', released: '2026-10-10', changes: '', archive: 'zips/themes.zip' }] }], revoked: [] }));
    const out = path.join(TMP, 'release-index', `ixa-${n}`);
    const b = await indexBuild([f, out]);
    if (b.code !== 0) throw new Error(`index-build: ${b.all}`);
    const hb = fs.readFileSync(path.join(out, 'index.json'));
    fs.writeFileSync(path.join(out, 'index.json.minisig'), signIndex(hb, IX_COMMENT(parseIndexHead(hb).generated)));
    return out;
  };
  const good = { intel11: plugin(), intel10: plugin({ version: '1.0.0' }), themes: themeZip() };
  const okDir = await build(good);
  const ok = await indexVerify([okDir, '--test-key', '--archives']);
  const contentPass = ok.out.split('\n').filter(l => /^PASS archives\/[0-9a-f]{64}\.zip contents: dev\.example\.(intel 1\.[01]\.0|themes 2\.0\.0) as listed$/.test(l));
  check('IXT-archives a good sample passes: each archive read as the app reads it, its manifest the listing\'s (permissions compared normalised)',
    ok.code === 0 && failLines(ok).length === 0 && contentPass.length === 3 && ok.out.includes('INDEX VERIFY OK'), ok.all);
  // The archive of dev.example.intel 1.0.0 asks for more than its listing says; without --archives only the bytes are checked.
  const permDir = await build({ ...good, intel10: plugin({ version: '1.0.0', permissions: { network: ['https://api.example.com'], overlays: true, characters: 'all' } }) });
  const [vp, vpPlain] = await Promise.all([indexVerify([permDir, '--test-key', '--archives']), indexVerify([permDir, '--test-key'])]);
  check('IXT-archives a listing whose archive asks for other permissions is named (id, version, the field)', vp.code === 1 && failLines(vp).length === 1
    && /^FAIL archives\/[0-9a-f]{64}\.zip: dev\.example\.intel 1\.0\.0: its plugin\.json permissions differ from the listing$/.test(failLines(vp)[0])
    && vpPlain.code === 0 && !vpPlain.out.includes(' contents: '), `${vp.all} || plain=${vpPlain.code}`);
  // Each other way an archive can differ from its listing, or be refused by the app's reader.
  const variants: [string, Record<string, Buffer>, RegExp][] = [
    ['name', { ...good, intel11: plugin({ name: 'Intel Boards' }) }, /dev\.example\.intel 1\.1\.0: its plugin\.json name differs from the listing$/],
    ['engines', { ...good, intel11: plugin({ engines: { 'eve-cyno-api': '>=1.0.0' } }) }, /dev\.example\.intel 1\.1\.0: its plugin\.json engines differs from the listing$/],
    ['version', { ...good, intel11: plugin({ version: '1.0.0' }) }, /dev\.example\.intel 1\.1\.0: its plugin\.json version differs from the listing$/],
    ['link', { ...good, intel11: plugin({}, [{ name: 'evil', data: '/etc/passwd', mode: zw.S_IFLNK | 0o777 }]) }, /dev\.example\.intel 1\.1\.0: the app refuses the archive \(link\)$/],
    ['no-manifest', { ...good, intel11: zw.zip([{ name: 'index.html', data: 'x' }]) }, /dev\.example\.intel 1\.1\.0: no plugin\.json at the archive root$/],
    ['theme-author', { ...good, themes: themeZip({ ...theme, author: 'Someone Else' }) }, /dev\.example\.themes 2\.0\.0: its theme\.json author differs from the listing$/],
    ['theme-extra', { ...good, themes: zw.zip([{ name: 'theme.json', data: JSON.stringify(theme) }, { name: 'extra.txt', data: 'x' }]) }, /dev\.example\.themes 2\.0\.0: a theme archive holds theme\.json and LICENSE only$/],
  ];
  const vs = await Promise.all(variants.map(async ([, z]) => indexVerify([await build(z), '--test-key', '--archives'])));
  check('IXT-archives every other difference and a refused archive name the listing', vs.every((o, i) => o.code === 1 && failLines(o).length === 1 && variants[i][2].test(failLines(o)[0])),
    vs.map((o, i) => `${variants[i][0]}: ${failLines(o).join(' / ') || o.code}`).join(' | '));
  // The installer's staged checks, run on the unpacked archive in a temp folder: the 256 KiB plugin.json cap of the loader's
  // reader, and the loader's checks of the folder (inspectPluginDir, strict: `main` a regular file inside it, no link, no hard link).
  // Whitespace the parser drops, mixed so that it does not compress past the reader's ratio limit: 270 000 bytes on disk, a small parse.
  const pad = Array.from(crypto.randomBytes(270_000), x => ' \t\r\n'[x & 3]).join('');
  const staged: [string, Record<string, Buffer>, RegExp][] = [
    ['no-main', { ...good, intel11: zw.zip([{ name: 'plugin.json', data: JSON.stringify(manifest()) }]) }, /dev\.example\.intel 1\.1\.0: the app's loader refuses the unpacked plugin \(bad_manifest\)$/],
    ['main-folder', { ...good, intel11: zw.zip([{ name: 'plugin.json', data: JSON.stringify(manifest()) }, { name: 'index.html/' }, { name: 'index.html/x.js', data: 'x' }]) },
      /dev\.example\.intel 1\.1\.0: the app's loader refuses the unpacked plugin \(bad_manifest\)$/],
    ['manifest-cap', { ...good, intel11: zw.zip([{ name: 'plugin.json', data: JSON.stringify(manifest()) + pad }, { name: 'index.html', data: 'x' }]) },
      /dev\.example\.intel 1\.1\.0: the app refuses its plugin\.json \(plugin\.json: larger than 262144 bytes\)$/],
  ];
  // The children's temp folder is one of ours, so a folder left behind shows.
  const childTmp = mk('ixa-child-tmp'), tmpEnv = { TMPDIR: childTmp, TMP: childTmp, TEMP: childTmp };
  const vst = await Promise.all(staged.map(async ([, z]) => indexVerify([await build(z), '--test-key', '--archives'], TMP, tmpEnv)));
  const okTmp = await indexVerify([okDir, '--test-key', '--archives'], TMP, tmpEnv);
  check('IXT-archives an archive the installer\'s staged checks refuse (the loader\'s folder checks, the plugin.json cap) is named, and no temp folder is left',
    vst.every((o, i) => o.code === 1 && failLines(o).length === 1 && staged[i][2].test(failLines(o)[0])) && okTmp.code === 0 && fs.readdirSync(childTmp).length === 0,
    `${vst.map((o, i) => `${staged[i][0]}: ${failLines(o).join(' / ') || o.code}`).join(' | ')} | ok=${okTmp.code} left=${fs.readdirSync(childTmp).length}`);
  // --live --archives: the published archives streamed from the server (a local one here) and read the same way; nothing is saved.
  const cwd = mk('ixa-live-cwd');
  const routesOf = (d: string) => {
    const r = new Map<string, Route>([['/v1/index.json', { body: fs.readFileSync(path.join(d, 'index.json')), headers: { 'Cache-Control': 'no-cache' } }],
      ['/v1/index.json.minisig', { body: fs.readFileSync(path.join(d, 'index.json.minisig')), headers: { 'Cache-Control': 'no-cache' } }]]);
    for (const sub of ['catalog', 'archives']) for (const f of fs.readdirSync(path.join(d, sub))) r.set(`/v1/${sub}/${f}`, { body: fs.readFileSync(path.join(d, sub, f)) });
    return r;
  };
  const sGood = await serve(routesOf(okDir));
  const lg = await indexVerify(['--live', '--test-key', '--archives'], cwd, { EVECYNO_TEST_INDEX_BASE: sGood.base.replace('/desktop/', '/v1/') });
  await sGood.close();
  const sBad = await serve(routesOf(permDir));
  const lb = await indexVerify(['--live', '--test-key', '--archives'], cwd, { EVECYNO_TEST_INDEX_BASE: sBad.base.replace('/desktop/', '/v1/') });
  await sBad.close();
  check('IXT-archives --live: the served archives pass, a served archive whose permissions differ is named; nothing is written',
    lg.code === 0 && lg.out.split('\n').filter(l => / contents: .* as listed$/.test(l)).length === 3 && lb.code === 1 && failLines(lb).length === 1
    && /dev\.example\.intel 1\.0\.0: its plugin\.json permissions differ from the listing$/.test(failLines(lb)[0]) && fs.readdirSync(cwd).length === 0, `${lg.all} || ${lb.all}`);
}

// ---- index-verify step 5: each archive digested once, its bytes dropped before the next one is read ----------------
type ArchPair = { id: string; versions: { version: string; archive: { url: string; size: number; sha256: string } }[] };
type VerifyArchives = (listings: ArchPair[], prefix: string, o: {
  digest(name: string, cap: number): Promise<{ size: number; sha256: string; bytes?: Buffer } | { why: string }>;
  contents?: (bytes: Buffer, l: ArchPair, v: ArchPair['versions'][number]) => string | null; pass(what: string): void; bad(what: string, why: string): void;
}) => Promise<Map<string, unknown>>;
async function archiveOnceChecks(): Promise<void> {
  const { verifyArchives } = require(path.join(SCRIPTS, 'release-lib.mjs')) as { verifyArchives: VerifyArchives };
  v8.setFlagsFromString('--expose-gc');
  const gc = vm.runInNewContext('gc') as () => void;
  const P = MARKET_URL_PREFIX, SIZE = 1 << 20;
  // Each archive's bytes are made anew at each digest (a fill byte per name); the catalog lists their real size and SHA-256.
  const fills: Record<string, number> = { a: 0x61, b: 0x62, c: 0x63, d: 0x64 };
  const shaOf = (k: string) => sha(Buffer.alloc(SIZE, fills[k]));
  const v = (version: string, k: string, sha256 = shaOf(k)) => ({ version, archive: { url: `${P}archives/${k}.zip`, size: SIZE, sha256 } });
  // archives/a.zip is named by two listings, apart (b.zip is read between them); d.zip's listed SHA-256 is not its bytes'.
  const listings: ArchPair[] = [{ id: 'dev.example.one', versions: [v('1.1.0', 'a'), v('1.0.0', 'b')] }, { id: 'dev.example.two', versions: [v('2.0.0', 'a'), v('1.0.0', 'c'), v('0.9.0', 'd', '0'.repeat(64))] }];
  const run1 = async (withContents: boolean) => {
    const calls: string[] = [], alive: string[] = [], refs = new Map<string, WeakRef<Buffer>>(), checked: string[] = [], lines: string[] = [];
    const result = await verifyArchives(listings, P, {
      digest: async (name) => {
        calls.push(name);
        // A WeakRef keeps its target alive to the end of the current job: a macrotask turn first, then a full collection. Every archive
        // read before this one must be gone by now.
        await new Promise(res => setImmediate(res));
        gc();
        for (const [n, r] of refs) if (r.deref() !== undefined) alive.push(`${n} while reading ${name}`);
        const bytes = Buffer.alloc(SIZE, fills[path.basename(name, '.zip')]);
        refs.set(name, new WeakRef(bytes));
        return { size: bytes.length, sha256: sha(bytes), ...(withContents ? { bytes } : {}) };
      },
      ...(withContents ? { contents: (b: Buffer, l: ArchPair, x: ArchPair['versions'][number]) => { checked.push(`${l.id} ${x.version} ${b.length}`); return null; } } : {}),
      pass: w => lines.push(`PASS ${w}`), bad: (w, y) => lines.push(`FAIL ${w}: ${y}`),
    });
    await new Promise(res => setImmediate(res));
    gc();
    for (const [n, r] of refs) if (r.deref() !== undefined) alive.push(`${n} after the run`);
    return { calls, alive, checked, lines, result };
  };
  const r = await run1(true), plain = await run1(false);
  check('IXT-archives-once each archive URL is digested once, also one that two listings name apart',
    J(r.calls) === J(['archives/a.zip', 'archives/b.zip', 'archives/c.zip', 'archives/d.zip']) && J(plain.calls) === J(r.calls), J(r.calls));
  check('IXT-archives-once no archive\'s bytes are kept once the next archive is read, nor after the run (the result holds flags only)',
    r.alive.length === 0 && [...r.result.values()].every(x => typeof x === 'boolean') && J([...r.result]) === J([[`${P}archives/a.zip`, true], [`${P}archives/b.zip`, true], [`${P}archives/c.zip`, true], [`${P}archives/d.zip`, false]]),
    J({ alive: r.alive, result: [...r.result].map(([k, x]) => [k, typeof x]) }));
  check('IXT-archives-once the contents are checked for every pair the shared archive matched (both listings of a.zip); none for a hash mismatch',
    J(r.checked) === J([`dev.example.one 1.1.0 ${SIZE}`, `dev.example.two 2.0.0 ${SIZE}`, `dev.example.one 1.0.0 ${SIZE}`, `dev.example.two 1.0.0 ${SIZE}`])
    && r.lines.filter(l => l.startsWith('FAIL')).length === 1 && r.lines.includes('FAIL archives/d.zip: dev.example.two 0.9.0: its SHA-256 does not match the signed catalog')
    && plain.checked.length === 0 && !plain.lines.some(l => l.includes(' contents: ')), J(r.lines));
}

// ---- screenshots (SHOTS 4A.3): index-build copies and checks the shot files; index-verify and a resign carry them ----------------------
async function indexShotChecks(): Promise<void> {
  const zw = require(path.join(ROOT, 'host', 'test', 'zipwrite.mjs')) as { zip(e: ZipSpec[]): Buffer };
  const themeDir = path.join(ROOT, 'host', 'themes', 'dev.evecyno.theme.catppuccin');
  const theme = { ...readJson(path.join(themeDir, 'theme.json')), id: 'dev.example.themes', name: 'Dusk Themes', author: 'Example Author', version: '2.0.0' };
  const license = fs.readFileSync(path.join(themeDir, 'LICENSE'));
  const listed = { overlays: true };
  const plugin = (version: string) => zw.zip([{ name: 'plugin.json', data: JSON.stringify({ id: 'dev.example.intel', name: 'Intel Board', author: 'Example Author', version,
    engines: { 'eve-cyno-api': '^1.0.0' }, main: 'index.html', permissions: { overlays: true, storage: { quotaMB: 5 } } }) }, { name: 'index.html', data: '<!doctype html><title>x</title>' }]);
  const themeZip = zw.zip([{ name: 'theme.json', data: JSON.stringify(theme) }, { name: 'LICENSE', data: license }]);
  const FIX = path.join(ROOT, 'host', 'test', 'fixtures', 'shots');
  const bytesOf = (f: string) => fs.readFileSync(path.join(FIX, f));
  const lossy = bytesOf('lossy.webp'), lossless = bytesOf('lossless.webp'), extended = bytesOf('extended.webp'), png = bytesOf('png-named.webp');
  const shotOf = (name: string, caption: string, over: Record<string, unknown> = {}) => {
    const b = bytesOf(name);
    return { file: `shots/${name}`, caption, width: 320, height: 320, size: b.length, sha256: sha(b), ...over };
  };
  type Src = { plugins: Record<string, any>[] };
  let n = 0;
  /** intel 1.1.0 (lossy, lossless) and 1.0.0 (lossy again), and a theme with the extended shot; `edit` changes the source. */
  const make = (edit: (s: Src) => void = () => { /* as is */ }): string => {
    const d = mk(`ixs-src-${++n}`, 'zips'), top = path.dirname(d);
    fs.mkdirSync(path.join(top, 'shots'));
    for (const f of ['lossy.webp', 'lossless.webp', 'extended.webp', 'valid.png', 'png-named.webp']) fs.writeFileSync(path.join(top, 'shots', f), bytesOf(f));
    fs.writeFileSync(path.join(d, 'a.zip'), plugin('1.1.0')); fs.writeFileSync(path.join(d, 'b.zip'), plugin('1.0.0')); fs.writeFileSync(path.join(d, 't.zip'), themeZip);
    const s: Src = { plugins: [
      { id: 'dev.example.intel', type: 'plugin', name: 'Intel Board', author: 'Example Author', summary: 'Intel', description: '', categories: ['intel'], source: null, versions: [
        { version: '1.1.0', released: '2026-10-20', changes: '', archive: 'zips/a.zip', engines: '^1.0.0', permissions: listed, screenshots: [shotOf('lossy.webp', 'The board'), shotOf('lossless.webp', 'The settings')] },
        { version: '1.0.0', released: '2026-10-01', changes: '', archive: 'zips/b.zip', engines: '^1.0.0', permissions: listed, screenshots: [shotOf('lossy.webp', 'The board')] }] },
      { id: 'dev.example.themes', type: 'theme', name: 'Dusk Themes', author: 'Example Author', summary: 'Dark', description: '', categories: ['themes'], source: null,
        versions: [{ version: '2.0.0', released: '2026-10-10', changes: '', archive: 'zips/t.zip', screenshots: [shotOf('extended.webp', 'Dusk')] }] }] };
    edit(s);
    const f = path.join(top, 'index-src.json');
    fs.writeFileSync(f, JSON.stringify({ plugins: s.plugins, revoked: [] }));
    return f;
  };
  const outDir = (name: string) => path.join(TMP, 'release-index', name);
  const sign = (d: string) => {
    const hb = fs.readFileSync(path.join(d, 'index.json'));
    fs.writeFileSync(path.join(d, 'index.json.minisig'), signIndex(hb, IX_COMMENT(parseIndexHead(hb).generated)));
    return d;
  };
  const built = async (name: string, edit?: (s: Src) => void) => { const o = outDir(name); return { o, r: await indexBuild([make(edit), o]) }; };
  const url = (x: Buffer, e = 'webp') => `${MARKET_URL_PREFIX}shots/${sha(x)}.${e}`;
  const urls = (v: { screenshots?: { url: string }[] } | undefined) => J(v?.screenshots?.map(s => s.url));
  const catOf = (d: string) => { const h = parseIndexHead(fs.readFileSync(path.join(d, 'index.json'))); return parseCatalog(fs.readFileSync(path.join(d, 'catalog', `${h.catalog.sha256}.json`)), h); };

  // Build: two shots on one version, one shared with the older version, one on a theme.
  const { o: ok, r: b } = await built('ixs-ok');
  const files = fs.existsSync(path.join(ok, 'shots')) ? fs.readdirSync(path.join(ok, 'shots')).sort() : [];
  let cat: ReturnType<typeof parseCatalog> | null = null;
  try { cat = catOf(ok); } catch { /* checked below */ }
  check('IXS-build writes shots/<sha>.webp once per distinct file (two versions sharing one give one file, two items) and the catalog items',
    b.code === 0 && cat !== null && cat.shotsDropped === 0 && J(files) === J([lossy, lossless, extended].map(x => `${sha(x)}.webp`).sort())
    && files.every(f => sha(fs.readFileSync(path.join(ok, 'shots', f))) === f.slice(0, 64))
    && urls(cat.plugins[0].versions[0]) === J([url(lossy), url(lossless)]) && urls(cat.plugins[0].versions[1]) === J([url(lossy)]) && urls(cat.plugins[1].versions[0]) === J([url(extended)])
    && J(cat.plugins[0].versions[0].screenshots?.[0]) === J({ url: url(lossy), sha256: sha(lossy), size: lossy.length, width: 320, height: 320, caption: 'The board' })
    && J(fs.readdirSync(ok).sort()) === J(['archives', 'catalog', 'index.json', 'shots']), `${b.code} ${b.all}`);
  const upl = b.out.split('\n').filter(l => l.includes('r2 object put') && l.includes('/shots/'));
  check('IXS-build prints one upload per shot file, immutable, with the image content type', upl.length === 3 && upl.every(l => l.includes('--content-type=image/webp') && l.includes('immutable')), upl.join(' | ') + b.all);
  // Build refusals: a wrong declared sha, size or width; PNG bytes under a .webp name; a missing file. No folder is left.
  const edits: [string, (s: Src) => void, RegExp][] = [
    ['sha', s => { s.plugins[0].versions[0].screenshots[0].sha256 = '0'.repeat(64); }, /dev\.example\.intel versions\[0\] screenshots\[0\].*SHA-256/],
    ['size', s => { s.plugins[0].versions[0].screenshots[0].size += 1; }, /screenshots\[0\].*bytes/],
    ['width', s => { s.plugins[0].versions[0].screenshots[0].width = 321; }, /screenshots\[0\].*321/],
    ['type', s => { s.plugins[0].versions[0].screenshots[1] = shotOf('png-named.webp', 'x'); }, /screenshots\[1\].*png.*webp/],
    ['missing', s => { s.plugins[0].versions[0].screenshots[0].file = 'shots/none.webp'; }, /screenshots\[0\].*none\.webp/],
  ];
  // The app drops these screenshots instead of failing: the build names the id, the version and the field, not only a count.
  edits.push(
    ['six', s => { const v = s.plugins[0].versions[0]; v.screenshots = Array.from({ length: 6 }, () => shotOf('lossy.webp', 'The board')); }, /dev\.example\.intel 1\.1\.0 screenshots(?!\[)/],
    ['caption', s => { s.plugins[0].versions[0].screenshots[0].caption = ''; }, /dev\.example\.intel 1\.1\.0 screenshots\[0\]\.caption/],
  );
  const refs = await Promise.all(edits.map(([k, e]) => built(`ixs-ref-${k}`, e)));
  check('IXS-build refuses a wrong declared sha, size or width, PNG bytes under a .webp name, a missing file, and shots the app drops (naming id, version, field), and keeps no folder',
    refs.every((x, i) => x.r.code === 1 && /REFUSED/.test(x.r.err) && edits[i][2].test(x.r.err) && !fs.existsSync(x.o)), refs.map((x, i) => `${edits[i][0]}=${x.r.code} ${x.r.err.trim()}`).join(' | '));

  // index-verify.
  sign(ok);
  const [vOk, vOkA] = await Promise.all([indexVerify([ok, '--test-key']), indexVerify([ok, '--test-key', '--archives'])]);
  const uses = (f: string) => (cat?.plugins ?? []).flatMap(p => p.versions).filter(v => v.screenshots?.some(x => x.url.endsWith(`/${f}`))).length;
  check('IXS-verify a good folder passes with and without --archives, each shot file named once per version that lists it',
    vOk.code === 0 && vOkA.code === 0 && failLines(vOkA).length === 0 && files.every(f => vOk.out.split('\n').filter(l => l.startsWith(`PASS shots/${f} (`)).length === uses(f)), `${vOk.all} || ${vOkA.all}`);
  const copy = (name: string) => { const d = outDir(name); fs.cpSync(ok, d, { recursive: true }); return d; };
  const lossyF = (d: string) => path.join(d, 'shots', `${sha(lossy)}.webp`);
  const sz = copy('ixs-v-size'); fs.appendFileSync(lossyF(sz), 'x');
  const sh = copy('ixs-v-sha'); { const x = fs.readFileSync(lossyF(sh)); x[x.length - 1] ^= 1; fs.writeFileSync(lossyF(sh), x); }
  const gone = copy('ixs-v-gone'); fs.rmSync(lossyF(gone));
  const [vs, vh, vg] = await Promise.all([sz, sh, gone].map(d => indexVerify([d, '--test-key'])));
  const named = (o: Out) => failLines(o).length >= 1 && failLines(o).every(l => l.startsWith(`FAIL shots/${sha(lossy)}.webp`));
  check('IXS-verify without --archives fails a shot of the wrong size, the wrong SHA-256 or a missing one, naming the file',
    vs.code === 1 && vh.code === 1 && vg.code === 1 && named(vs) && named(vh) && named(vg), [vs, vh, vg].map(o => failLines(o).join(' / ')).join(' | '));
  // A catalog naming png-named.webp (PNG bytes) under its own SHA-256 as a .webp: size and hash fit, the header is a PNG.
  const swap = copy('ixs-v-type');
  {
    const h0 = parseIndexHead(fs.readFileSync(path.join(swap, 'index.json')));
    const c = readJson(path.join(swap, 'catalog', `${h0.catalog.sha256}.json`));
    for (const v of c.plugins[0].versions) for (const s of v.screenshots) if (s.sha256 === sha(lossless)) Object.assign(s, { url: url(png), sha256: sha(png), size: png.length });
    fs.writeFileSync(path.join(swap, 'shots', `${sha(png)}.webp`), png);
    const cb = Buffer.from(JSON.stringify(c, null, 2) + '\n'), cs = sha(cb);
    fs.rmSync(path.join(swap, 'catalog'), { recursive: true }); fs.mkdirSync(path.join(swap, 'catalog')); fs.writeFileSync(path.join(swap, 'catalog', `${cs}.json`), cb);
    fs.writeFileSync(path.join(swap, 'index.json'), JSON.stringify({ ...h0, catalog: { url: `${MARKET_URL_PREFIX}catalog/${cs}.json`, sha256: cs, size: cb.length } }, null, 2) + '\n'); sign(swap);
  }
  const [tPlain, tArch] = await Promise.all([indexVerify([swap, '--test-key']), indexVerify([swap, '--test-key', '--archives'])]);
  check('IXS-verify a shot that hashes right but whose header is not the declared type fails under --archives only',
    tPlain.code === 0 && tArch.code === 1 && failLines(tArch).length >= 1 && failLines(tArch).every(l => l.startsWith(`FAIL shots/${sha(png)}.webp`) && /png/.test(l) && /webp/.test(l)),
    `${tPlain.code} ${failLines(tArch).join(' / ')}`);

  // Resign.
  const back = (d: string, edit: (c: Record<string, any>) => void = () => { /* as is */ }) => {
    const h0 = parseIndexHead(fs.readFileSync(path.join(d, 'index.json')));
    const c = readJson(path.join(d, 'catalog', `${h0.catalog.sha256}.json`));
    c.generated = stampAt(-2 * 86_400_000); edit(c);
    const cb = Buffer.from(JSON.stringify(c, null, 2) + '\n'), cs = sha(cb);
    fs.rmSync(path.join(d, 'catalog'), { recursive: true }); fs.mkdirSync(path.join(d, 'catalog')); fs.writeFileSync(path.join(d, 'catalog', `${cs}.json`), cb);
    fs.writeFileSync(path.join(d, 'index.json'), JSON.stringify({ ...h0, generated: c.generated, expires: plus(c.generated, 60 * 86_400_000), catalog: { url: `${MARKET_URL_PREFIX}catalog/${cs}.json`, sha256: cs, size: cb.length } }, null, 2) + '\n');
    return sign(d);
  };
  const signed = back(copy('ixs-rs-src'));
  const rOut = outDir('ixs-rs-out');
  const r1 = await indexBuild(['--resign', signed, rOut, '--test-key']);
  let rFiles: string[] = [];
  try { rFiles = fs.readdirSync(path.join(rOut, 'shots')).sort(); } catch { /* checked below */ }
  sign(rOut);
  const rv = await indexVerify([rOut, '--test-key', '--archives']);
  check('IXS-resign copies the shots of the signed catalog to out/shots and the new folder passes index-verify --archives',
    r1.code === 0 && J(rFiles) === J(files) && rFiles.every(f => fs.readFileSync(path.join(rOut, 'shots', f)).equals(fs.readFileSync(path.join(signed, 'shots', f))))
    && rv.code === 0, `${r1.all} || ${rv.all}`);
  const noShot = back(copy('ixs-rs-missing')); fs.rmSync(path.join(noShot, 'shots', `${sha(extended)}.webp`));
  const badShot = back(copy('ixs-rs-bytes')); { const x = fs.readFileSync(lossyF(badShot)); x[x.length - 1] ^= 1; fs.writeFileSync(lossyF(badShot), x); }
  const dropd = back(copy('ixs-rs-dropped'), c => { c.plugins[0].versions[0].screenshots[0].width = 100; });
  const rr = await Promise.all([noShot, badShot, dropd].map((d, i) => indexBuild(['--resign', d, outDir(`ixs-rs-out-${i}`), '--test-key'])));
  check('IXS-resign refuses a shot missing from signed/shots, naming it',
    rr[0].code === 1 && new RegExp(`REFUSED: .*${sha(extended)}\\.webp.*missing from`).test(rr[0].err) && !fs.existsSync(outDir('ixs-rs-out-0')), `${rr[0].code} ${rr[0].err}`);
  check('IXS-resign refuses a shot of other bytes', rr[1].code === 1 && new RegExp(`REFUSED: .*${sha(lossy)}\\.webp`).test(rr[1].err) && !fs.existsSync(outDir('ixs-rs-out-1')), `${rr[1].code} ${rr[1].err}`);
  check('IXS-resign refuses shotsDropped > 0 and names the remedy', rr[2].code === 1 && rr[2].err.includes('the screenshots of 1 version(s)') && rr[2].err.includes('build the index again from its source') && !fs.existsSync(outDir('ixs-rs-out-2')), `${rr[2].code} ${rr[2].err}`);

  // fetchCapped answers the Content-Type it was served with ('' when none). The server lives in this process, so the child runs asynchronously.
  const s = await serve(new Map<string, Route>([['/desktop/typed.webp', { body: lossy, headers: { 'Content-Type': 'image/webp' } }], ['/desktop/bare', { body: lossy }]]));
  const lib = pathToFileURL(path.join(SCRIPTS, 'release-lib.mjs')).href;
  const code = `const { fetchCapped } = await import(${J(lib)}); const get = (u) => fetchCapped(u, 1 << 20, () => {}, 10000, 'selftest');
    console.log(JSON.stringify([await get(${J(s.base + 'typed.webp')}), await get(${J(s.base + 'bare')})]));`;
  const fc = await run(process.execPath, ['--input-type=module', '-e', code], { cwd: TMP, node: false });
  await s.close();
  let got: { ok: boolean; contentType?: string }[] = [];
  try { got = JSON.parse(fc.out); } catch { /* checked below */ }
  check('IXS-fetchCapped answers contentType image/webp for a route sent with it and an empty string for one without',
    fc.code === 0 && got.length === 2 && got[0].ok && got[0].contentType === 'image/webp' && got[1].ok && got[1].contentType === '', fc.all);
}

async function main(): Promise<void> {
  const group = async (name: string, f: () => Promise<void>) => { try { await f(); } catch (e) { check(name, false, `threw ${String((e as Error)?.stack ?? e)}`); } };
  await group('IXT-archives-once', archiveOnceChecks);
  let dir = '';
  await group('RL-assemble', async () => { dir = await assembleChecks(); });
  await group('RL-assemble-refusals', assembleRefusals);
  if (dir) {
    await group('RL-verify', () => verifyChecks(dir));
    await group('RL-live', () => liveChecks(dir));
    await group('RL-secret-keys', () => secretKeyChecks(dir));
  }
  await group('IXT', indexToolChecks);
  await group('IXT-archives', indexArchiveChecks);
  await group('IXS', indexShotChecks);
  // The repository ignores credentials files (.env, .env.*), at the root and below: the checklist keeps upload credentials there.
  const ignored = (p: string) => cp.spawnSync('git', [...GIT_TRUST, 'check-ignore', '-q', p], { cwd: ROOT }).status === 0;
  check('RL-env-ignored', ['.env', '.env.local', 'host/.env', 'scripts/.env.production'].every(ignored) && !ignored('README.md'));
  await group('RL-build', buildChecks);
  // No child printed an absolute path (the temp dir, the throwaway homes, this machine's home) or a user name in a path.
  // A relative path may pass through the temp dir (`../../tmp/...`); an absolute one never shows.
  const absolute = (p: string) => new RegExp(`(?<!\\.\\.)${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
  const leaks = [TMP, os.homedir(), HOME].filter(p => outputs.some(o => absolute(p).test(o)));
  check('RL-no-absolute-paths', outputs.length > 40 && leaks.length === 0, leaks.map(p => path.basename(p)).join());
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* best effort */ }
  suite.end();
  process.exit();
}
void main();
