// Node-only self-test of the trust primitives (BLAKE2b, minisign, pinned keys): node dist/selftest-minisign.js
// It also runs the same BLAKE2b and verify checks inside Electron's Node (ELECTRON_RUN_AS_NODE), whose BoringSSL has no BLAKE2b.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as cp from 'node:child_process';
import path from 'node:path';
import { blake2b512 } from './blake2b';
import { parsePublicKey, verifyMinisign, type MinisignKey } from './minisign';
import { trustedKeys, trustConfigured, PRODUCT_KEYS } from './trustkeys';
import { TEST_RELEASE_KEYS, TEST_INDEX_KEYS } from './buildinfo';
import { selftest } from './selfcheck';

let failed = 0;
let suite: ReturnType<typeof selftest> | undefined; // the parent's end marker; the Electron child only counts failures
const check = (label: string, ok: boolean, extra = '') => {
  if (!ok) failed++;
  suite?.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

// The test signer: `ED` = Ed25519 over blake2b512(data); global = Ed25519 over sig || trusted comment.
type Signer = { priv: crypto.KeyObject; key: MinisignKey; id: Buffer };
const newSigner = (): Signer => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const id = crypto.randomBytes(8);
  const publicKeyBytes = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url');
  const keyId = Buffer.from(id).reverse().toString('hex').toUpperCase();
  return { priv: privateKey, key: { keyId, publicKey: publicKeyBytes }, id };
};
const sign = (data: Buffer, s: Signer, trusted: string, alg: 'ED' | 'Ed' = 'ED', eol = '\n'): string => {
  const sig = crypto.sign(null, alg === 'ED' ? blake2b512(data) : data, s.priv);
  const global = crypto.sign(null, Buffer.concat([sig, Buffer.from(trusted)]), s.priv);
  return [`untrusted comment: signature from test key`, Buffer.concat([Buffer.from(alg), s.id, sig]).toString('base64'),
    `trusted comment: ${trusted}`, global.toString('base64'), ''].join(eol);
};
const hex = (b: Buffer) => b.toString('hex');

export function runChecks(): void {
  check('B2-rfc7693-abc', hex(blake2b512(Buffer.from('abc'))) ===
    'ba80a53f981c4d0d6a2797b69f12f6e94c212f14685ac4b74b12bb6fdbffa2d17d87c5392aab792dc252d5de4533cc9518d38aa8dbf1925ab92386edd4009923');
  check('B2-empty', hex(blake2b512(Buffer.alloc(0))) ===
    '786a02f742015903c6c6fd852552d272912f4740e15847618a86e217f71f5419d25e1031afee585313896444934eb04b903a685b1448b755d56f701afe9be2ce');
  let nodeHas = true;
  try { crypto.createHash('blake2b512'); } catch { nodeHas = false; }
  if (nodeHas) {
    for (const n of [0, 1, 127, 128, 129, 255, 256, 257, 1 << 20]) {
      const d = crypto.randomBytes(n);
      check(`B2-matches-node-${n}`, hex(blake2b512(d)) === hex(crypto.createHash('blake2b512').update(d).digest()));
    }
  } else console.log('INFO this runtime has no blake2b512; the system-Node run covers the cross-check');

  const a = newSigner(), b = newSigner();
  const data = Buffer.from('release payload\n');
  const trusted = 'eve-cyno-desktop release stable 1.2.3';
  const ok = verifyMinisign(data, sign(data, a, trusted), [a.key]);
  check('MS-roundtrip', ok.ok && ok.keyId === a.key.keyId && ok.trusted === trusted, JSON.stringify(ok));
  const st = verifyMinisign(data, sign(data, b, trusted), [a.key, b.key]);
  check('MS-standby-key', st.ok && st.keyId === b.key.keyId, JSON.stringify(st));
  const crlf = verifyMinisign(data, sign(data, a, trusted, 'ED', '\r\n'), [a.key]);
  check('MS-crlf-ok', crlf.ok && crlf.trusted === trusted, JSON.stringify(crlf));
  const reason = (r: ReturnType<typeof verifyMinisign>) => (r.ok ? 'ok' : r.reason);
  const good = sign(data, a, trusted);
  check('MS-tampered-data', reason(verifyMinisign(Buffer.from('release payload!'), good, [a.key])) === 'bad_signature');
  check('MS-tampered-trusted', reason(verifyMinisign(data, good.replace('stable 1.2.3', 'stable 9.9.9'), [a.key])) === 'bad_trusted_comment');
  check('MS-unknown-key', reason(verifyMinisign(data, good, [b.key])) === 'unknown_key');
  check('MS-no-keys', reason(verifyMinisign(data, good, [])) === 'unknown_key');
  check('MS-legacy-Ed-refused', reason(verifyMinisign(data, sign(data, a, trusted, 'Ed'), [a.key])) === 'legacy_algorithm');
  const lines = good.split('\n');
  const sigB64 = Buffer.from(lines[1], 'base64');
  const malformed: [string, string][] = [
    ['empty', ''], ['one char', 'x'], ['no trusted lines', lines.slice(0, 2).join('\n')],
    ['truncated base64', [lines[0], lines[1].slice(0, 40), lines[2], lines[3]].join('\n')],
    ['sig too short', [lines[0], sigB64.subarray(0, 73).toString('base64'), lines[2], lines[3]].join('\n')],
    ['sig too long', [lines[0], Buffer.concat([sigB64, Buffer.from([0])]).toString('base64'), lines[2], lines[3]].join('\n')],
    ['global too short', [lines[0], lines[1], lines[2], Buffer.alloc(63).toString('base64')].join('\n')],
    ['bad base64', [lines[0], '!!!notbase64!!!', lines[2], lines[3]].join('\n')],
    ['unknown algorithm', [lines[0], Buffer.concat([Buffer.from('XX'), sigB64.subarray(2)]).toString('base64'), lines[2], lines[3]].join('\n')],
    ['no trusted prefix', [lines[0], lines[1], 'x: y', lines[3]].join('\n')],
    ['no untrusted prefix', ['x', lines[1], lines[2], lines[3]].join('\n')],
  ];
  for (const [name, text] of malformed) check(`MS-malformed-${name}`, reason(verifyMinisign(data, text, [a.key])) === 'malformed', reason(verifyMinisign(data, text, [a.key])));
  {
    const r = (text: string, d = data) => reason(verifyMinisign(d, text, [a.key]));
    check('MS-extra-line', r(good.replace(/\n$/, '') + '\nextra\n') === 'malformed');
    check('MS-trailing-blank-lines-ok', r(good + '\n\n') === 'ok');
    check('MS-global-too-long', r([lines[0], lines[1], lines[2], Buffer.concat([Buffer.from(lines[3], 'base64'), Buffer.from([0])]).toString('base64')].join('\n')) === 'malformed');
    // The last base64 character of a 74-byte blob carries 4 spare bits ('=' count 2 would hide them for 73 bytes; 74 bytes ends in 1 '=' with 2 spare bits).
    const noncanon = (b64: string): string => { const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'; const i = b64.indexOf('='); const at = i - 1; const bumped = alphabet[(alphabet.indexOf(b64[at]) + 1) % 64]; return b64.slice(0, at) + bumped + b64.slice(i); };
    const nc = noncanon(lines[1]);
    check('MS-noncanonical-base64', nc !== lines[1] && Buffer.from(nc, 'base64').equals(Buffer.from(lines[1], 'base64')) && r([lines[0], nc, lines[2], lines[3]].join('\n')) === 'malformed');
    // An `ED` label over a signature made on the raw data (the legacy form): the label is not signed, so only the hash input decides.
    const rawSig = crypto.sign(null, data, a.priv);
    const relabelled = [lines[0], Buffer.concat([Buffer.from('ED'), a.id, rawSig]).toString('base64'), lines[2], crypto.sign(null, Buffer.concat([rawSig, Buffer.from(trusted)]), a.priv).toString('base64')].join('\n');
    check('MS-ED-label-over-raw-signature', r(relabelled) === 'bad_signature', r(relabelled));
    check('MS-CR-only-line-endings', r(good.replace(/\n/g, '\r')) === 'malformed');
    check('MS-trusted-comment-cap', r(sign(data, a, 'x'.repeat(8192))) === 'ok' && r(sign(data, a, 'x'.repeat(8193))) === 'malformed');
  }
  check('MS-never-throws', (() => { try { return reason(verifyMinisign(data, undefined as unknown as string, [a.key])) === 'malformed'; } catch { return false; } })());
  check('MS-bad-key-bytes-no-throw', (() => { try { return !verifyMinisign(data, good, [{ keyId: a.key.keyId, publicKey: Buffer.alloc(5) }]).ok; } catch { return false; } })());

  // MS-golden: a signature made by the reference minisign tool (0.12, prehashed `ED`) with a throwaway key whose secret was deleted at once;
  // only the text, its .minisig and the public key are committed (test/fixtures/minisign). The verifier must accept it as minisign made it.
  {
    const gdir = path.resolve(__dirname, '../test/fixtures/minisign');
    const read = (n: string): Buffer | null => { try { return fs.readFileSync(path.join(gdir, n)); } catch { return null; } };
    const txt = read('golden.txt'), sig = read('golden.txt.minisig'), pub = read('golden.pub');
    if (!txt || !sig || !pub) check('MS-golden', false, 'fixture missing: test/fixtures/minisign/golden.{txt,txt.minisig,pub}');
    else {
      const gk = parsePublicKey(pub.toString('utf8'));
      const shownId = /^untrusted comment: minisign public key ([0-9A-F]{16})$/m.exec(pub.toString('utf8'))?.[1];
      const sigText = sig.toString('utf8');
      const r = verifyMinisign(txt, sigText, [gk]);
      const flipped = Buffer.from(txt); flipped[200] ^= 0x01;
      check('MS-golden', r.ok && r.keyId === gk.keyId && r.trusted === 'golden fixture for the TypeScript minisign verifier' && shownId === gk.keyId
        && Buffer.from(sigText.split('\n')[1], 'base64').toString('latin1', 0, 2) === 'ED' && txt.length > 256, JSON.stringify(r));
      check('MS-golden-tampered', reason(verifyMinisign(flipped, sigText, [gk])) === 'bad_signature'
        && reason(verifyMinisign(txt, sigText.replace('golden fixture', 'golden fixturE'), [gk])) === 'bad_trusted_comment'
        && reason(verifyMinisign(txt, sigText, [a.key])) === 'unknown_key');
    }
  }

  const pubText = `untrusted comment: minisign public key ${a.key.keyId}\n${Buffer.concat([Buffer.from('Ed'), a.id, a.key.publicKey]).toString('base64')}\n`;
  const pk = parsePublicKey(pubText);
  check('PK-parse-file', pk.keyId === a.key.keyId && pk.publicKey.equals(a.key.publicKey));
  check('PK-parse-line', parsePublicKey(pubText.split('\n')[1]).keyId === a.key.keyId);
  const codeOf = (f: () => unknown) => { try { f(); return 'none'; } catch (e) { return (e as { code?: string }).code ?? 'nocode'; } };
  check('PK-parse-bad', codeOf(() => parsePublicKey('')) === 'bad_params' && codeOf(() => parsePublicKey('abc')) === 'bad_params' &&
    codeOf(() => parsePublicKey(Buffer.concat([Buffer.from('XX'), a.id, a.key.publicKey]).toString('base64'))) === 'bad_params');
}

const keysDir = path.resolve(__dirname, '../test/keys');
const pubFile = (name: string) => fs.readFileSync(path.join(keysDir, name), 'utf8');
const pubLine = (name: string) => pubFile(name).split('\n')[1].trim();
/** Signs with a committed test secret (minisign secret-key layout: 54 header bytes, key id, 64-byte secret = seed || public key). */
function signWith(secretFile: string, data: Buffer, trusted: string): string {
  const body = Buffer.from(fs.readFileSync(path.join(keysDir, secretFile), 'utf8').split('\n')[1], 'base64');
  const id = body.subarray(54, 62), seed = body.subarray(62, 94), pub = body.subarray(94, 126);
  const priv = crypto.createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', d: seed.toString('base64url'), x: pub.toString('base64url') }, format: 'jwk' });
  const sig = crypto.sign(null, blake2b512(data), priv), global = crypto.sign(null, Buffer.concat([sig, Buffer.from(trusted)]), priv);
  return ['untrusted comment: t', Buffer.concat([Buffer.from('ED'), id, sig]).toString('base64'), `trusted comment: ${trusted}`, global.toString('base64'), ''].join('\n');
}
// TK-product-keys: the product pins four keys, primary first, as the committed host/src/keys/*.pub files hold them, and those files are
// the infra repo's own (when a checkout of it sits beside this one). The release keys were made on 2026-10-22
// (the infra repo's scripts/desktop-signing-keys.sh), the index keys on 2026-11-20 (scripts/desktop-signing-rotate.sh, two rounds).
const PRODUCT_KEY_FILES = { release: ['release', 'release-standby'], index: ['index', 'index-standby'] } as const;
const PRODUCT_KEY_IDS: Record<string, string> = {
  release: 'AFF5AB971948ED90', 'release-standby': '86D7AE88A951FED3', index: '38CDA934D4E16F2B', 'index-standby': '7DE598B6FEDF1D45',
};
function productKeyChecks(rk: MinisignKey, ik: MinisignKey): void {
  const srcKeys = path.resolve(__dirname, '../src/keys');
  const golden = parsePublicKey(fs.readFileSync(path.resolve(__dirname, '../test/fixtures/minisign/golden.pub'), 'utf8'));
  const rel = trustedKeys('release', false), idx = trustedKeys('index', false);
  const all = [...rel, ...idx];
  const ids = all.map(k => k.keyId);
  const notTest = all.every(k => [rk, ik, golden].every(t => t.keyId !== k.keyId && !t.publicKey.equals(k.publicKey)));
  check('TK-product-keys', rel.length === 2 && idx.length === 2 && new Set(ids).size === 4 && new Set(all.map(k => k.publicKey.toString('hex'))).size === 4 && notTest
    && trustConfigured('release', false) && trustConfigured('index', false), ids.join());
  // The ids are the four the key script printed, in PRODUCT_KEYS order (primary first), and each line is its .pub file's second line, whose
  // first line names the same id.
  const files = (['release', 'index'] as const).flatMap(p => PRODUCT_KEY_FILES[p].map((name, i) => ({ p, name, line: PRODUCT_KEYS[p][i] })));
  const bad: string[] = [];
  for (const f of files) {
    let text = '';
    try { text = fs.readFileSync(path.join(srcKeys, `${f.name}.pub`), 'utf8'); } catch { bad.push(`${f.name}.pub missing`); continue; }
    const lines = text.split('\n');
    if (lines.length !== 3 || lines[2] !== '') bad.push(`${f.name}.pub is not two lines`);
    if (lines[0] !== `untrusted comment: minisign public key ${PRODUCT_KEY_IDS[f.name]}`) bad.push(`${f.name}.pub names another id`);
    if (lines[1] !== f.line) bad.push(`PRODUCT_KEYS.${f.p} does not hold ${f.name}.pub`);
    let k: MinisignKey | null = null;
    try { k = parsePublicKey(f.line ?? ''); } catch { /* reported below */ }
    if (!k || k.keyId !== PRODUCT_KEY_IDS[f.name]) bad.push(`${f.name}: key id ${k?.keyId ?? 'unparsable'}, not ${PRODUCT_KEY_IDS[f.name]}`);
  }
  const extra = fs.existsSync(srcKeys) ? fs.readdirSync(srcKeys).filter(n => !files.some(f => `${f.name}.pub` === n)) : [];
  if (extra.length) bad.push(`unexpected files in src/keys: ${extra.join(' ')}`);
  check('TK-product-keys-ids-and-files', bad.length === 0 && ids.join() === files.map(f => PRODUCT_KEY_IDS[f.name]).join(), bad.join('; '));
  // The user guide ("Check a download") lists the two release keys with their ids, primary first, and its command uses the primary.
  {
    let guide = '';
    try { guide = fs.readFileSync(path.resolve(__dirname, '../../docs/user-guide.md'), 'utf8'); } catch { /* checked below */ }
    const listed = [...guide.matchAll(/^- `(RW[A-Za-z0-9+/]{54})` \(key id `([0-9A-F]{16})`/gm)].map(m => `${m[1]} ${m[2]}`);
    const want = PRODUCT_KEY_FILES.release.map((name, i) => `${PRODUCT_KEYS.release[i]} ${PRODUCT_KEY_IDS[name]}`);
    check('TK-user-guide-lists-release-keys', JSON.stringify(listed) === JSON.stringify(want) && guide.includes(`minisign -Vm latest.json -P ${PRODUCT_KEYS.release[0]}\n`), JSON.stringify(listed));
  }
  // A test build trusts only the test keys: no product key, for either purpose.
  check('TK-test-ignores-product-keys', (['release', 'index'] as const).every(p => trustedKeys(p, true).every(t => all.every(k => k.keyId !== t.keyId && !k.publicKey.equals(t.publicKey)))));
  // Byte for byte the infra repo's files. A worktree's siblings are not the main checkout's: the main checkout is found by git's common dir.
  const root = path.resolve(__dirname, '../..');
  const dirs = [path.resolve(root, '..', 'eve-cyno-infra')];
  const common = cp.spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root, encoding: 'utf8' });
  if (common.status === 0 && common.stdout.trim()) dirs.push(path.resolve(path.dirname(common.stdout.trim()), '..', 'eve-cyno-infra'));
  const infra = dirs.map(d => path.join(d, 'signing', 'desktop')).find(d => fs.existsSync(d));
  if (!infra) console.log('SKIP TK-product-keys-match-infra: no eve-cyno-infra checkout beside this repository (signing/desktop/*.pub not compared)');
  else {
    const differ = files.filter(f => { try { return !fs.readFileSync(path.join(infra, `${f.name}.pub`)).equals(fs.readFileSync(path.join(srcKeys, `${f.name}.pub`))); } catch { return true; } });
    check('TK-product-keys-match-infra', differ.length === 0, differ.map(f => f.name).join());
  }
}
function runKeyChecks(): void {
  const rk = parsePublicKey(pubFile('test-release.pub')), ik = parsePublicKey(pubFile('test-index.pub'));
  const idx = trustedKeys('index', true), rel = trustedKeys('release', true);
  check('TK-test-keys-per-purpose', rk.keyId !== ik.keyId && rel.length === 1 && rel[0].keyId === rk.keyId && rel[0].publicKey.equals(rk.publicKey) &&
    idx.length === 1 && idx[0].keyId === ik.keyId && idx[0].publicKey.equals(ik.publicKey), JSON.stringify([rel, idx]));
  check('TK-product-ignores-test-key', [rk, ik].every(k => trustedKeys('index', false).every(x => x.keyId !== k.keyId) && trustedKeys('release', false).every(x => x.keyId !== k.keyId)));
  check('TK-configured', trustConfigured('index', true) && trustConfigured('release', true));
  check('TK-product-keys-parse', (['release', 'index'] as const).every(p => PRODUCT_KEYS[p].every(l => { try { parsePublicKey(l); return true; } catch { return false; } })));
  productKeyChecks(rk, ik);
  {
    // The golden fixture's key verifies nothing real: no product or test purpose pins it.
    const g = parsePublicKey(fs.readFileSync(path.resolve(__dirname, '../test/fixtures/minisign/golden.pub'), 'utf8'));
    check('TK-golden-key-pinned-nowhere', (['release', 'index'] as const).every(p => [true, false].every(t => trustedKeys(p, t).every(k => k.keyId !== g.keyId && !k.publicKey.equals(g.publicKey)))));
  }
  check('TK-buildinfo-matches-files', TEST_RELEASE_KEYS.length === 1 && TEST_RELEASE_KEYS[0] === pubLine('test-release.pub') && TEST_INDEX_KEYS.length === 1 && TEST_INDEX_KEYS[0] === pubLine('test-index.pub'));
  const data = Buffer.from('x'), trusted = 'eve-cyno-desktop release stable 0.0.1';
  const relSig = signWith('test-release.key', data, trusted), idxSig = signWith('test-index.key', data, trusted);
  const r1 = verifyMinisign(data, relSig, [...rel]), r2 = verifyMinisign(data, idxSig, [...idx]);
  check('TK-test-secrets-sign', r1.ok && r1.trusted === trusted && r2.ok && r2.trusted === trusted, JSON.stringify([r1, r2]));
  const x1 = verifyMinisign(data, relSig, [...idx]), x2 = verifyMinisign(data, idxSig, [...rel]);
  check('TK-purposes-disjoint', !x1.ok && x1.reason === 'unknown_key' && !x2.ok && x2.reason === 'unknown_key', JSON.stringify([x1, x2]));
}

if (process.argv.includes('--electron-child')) {
  runChecks();
  console.log(failed ? `SUMMARY fail=${failed}` : 'SUMMARY fail=0');
  process.exit(failed ? 1 : 0);
}

suite = selftest('minisign');
runChecks();
runKeyChecks();

// The same checks inside Electron's Node: its BoringSSL answers "Digest method not supported" to blake2b512, so only the TypeScript hash can work.
{
  let electronBin = '';
  try { electronBin = require('electron') as string; } catch { /* not installed */ }
  if (typeof electronBin !== 'string' || !fs.existsSync(electronBin)) check('B2-electron-run', false, 'electron binary not found');
  else {
    const r = cp.spawnSync(electronBin, [__filename, '--electron-child'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 60000 });
    const out = `${r.stdout ?? ''}`;
    const probe = cp.spawnSync(electronBin, ['-e', "try{require('crypto').createHash('blake2b512');console.log('HAS')}catch{console.log('NONE')}"], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 30000 });
    check('B2-electron-run', r.status === 0 && /SUMMARY fail=0/.test(out) && /PASS B2-rfc7693-abc/.test(out) && /PASS MS-roundtrip/.test(out) && /^PASS MS-golden: /m.test(out), `${r.status} ${out.split('\n').filter(l => l.startsWith('FAIL')).join(' | ')} ${r.stderr ?? ''}`.slice(0, 400));
    console.log(`INFO electron blake2b512 in node:crypto: ${probe.stdout.trim()}`);
  }
}

suite.end();
process.exit();
