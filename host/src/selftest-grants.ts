// Node-only self-test of grants and escalation (no Electron): node dist/selftest-grants.js
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DenyPrompter, GrantStore, ScriptedPrompter, allowGrant, declaredKinds, delta, emptyGranted, ensureGrant, isEmpty, isNotSaved, requested, reviewNeeded, revokeGrant, stripKind, getChatChannels, setChatChannels, watchChatChannels } from './grants';
import { allowOptional, declineOptional, grantPending, itemsIn, optionalRequested, withItems, withoutItems } from './grants';
import { PER_CHARACTER_SCOPES, cleanOptional, exactOptional, fromKeys, intersectSet, isEmptySet, minusSet, optionalKeys, optionalOf, perCharacterGroupOf, unionSet } from './optional';
import type { OptionalSet } from './optional';
import { IMPLEMENTED, namespacesFor } from './namespaces';
import type { Answer, GrantRecord, Granted } from './grants';
import type { GrantHooks, PermissionPrompter, Providers } from './grants';
import { EventEmitter } from 'node:events';
import { EsiForgets, forgetOnGrantChange, wireEsiCache } from './esiforget';
import type { EsiCall } from './esiforget';
import { wipePlugin } from './reset';
import { readJsonDetailed, writeFileAtomic } from './atomicfile';
import { parseManifest } from './manifest';
import type { ManifestV1, PermissionsV1 } from './manifest';
import { csp as pluginCsp } from './plugincsp';
import { networkReach } from './networkreach';
import { selftest } from './selfcheck';

// The value of a good file, undefined in every other case (missing, quarantined, busy).
const readJsonValue = (file: string): unknown => { const r = readJsonDetailed(file); return r.status === 'ok' ? r.value : undefined; };

const suite = selftest('grants');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
process.on('uncaughtException', e => { console.log(`FAIL uncaught: ${(e as Error).message}`); process.exit(1); });
process.on('unhandledRejection', e => { console.log(`FAIL unhandled: ${String(e)}`); process.exit(1); });

// Plugin page CSP: img-src names exactly the granted network origins (an <img> needs no more than a fetch), connect-src the same.
{
  const none = pluginCsp({ ...emptyGranted(), network: [] }, { wasm: false });
  const one = pluginCsp({ ...emptyGranted(), network: ['https://data.eve-cyno.dev', 'https://images.evetech.net'] }, { wasm: false });
  const dir = (c: string, d: string) => c.split('; ').find(x => x.startsWith(d + ' '));
  check('CSP-img-none: no grant keeps img-src self and data only', dir(none, 'img-src') === "img-src 'self' data:", dir(none, 'img-src'));
  check('CSP-img-granted: img-src lists the granted origins', dir(one, 'img-src') === "img-src 'self' data: https://data.eve-cyno.dev https://images.evetech.net", dir(one, 'img-src'));
  check('CSP-connect-granted: connect-src lists the same origins', dir(one, 'connect-src') === "connect-src 'self' https://data.eve-cyno.dev https://images.evetech.net", dir(one, 'connect-src'));
  check('CSP-no-wildcard: no CSP carries * or http:', !/[*]|http:/.test(none + one));
}
// API 1.30.0: `wasm: true` adds 'wasm-unsafe-eval' to script-src and changes nothing else, never 'unsafe-eval'. The two off
// strings are the output of csp() before the option existed (desktop c8d2d078), copied byte for byte: the option cannot move a byte of the policy without wasm.
{
  const TWO = ['https://data.eve-cyno.dev', 'https://images.evetech.net'];
  const OFF_NONE = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  const OFF_TWO = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://data.eve-cyno.dev https://images.evetech.net; connect-src 'self' https://data.eve-cyno.dev https://images.evetech.net; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  const gs = [{ ...emptyGranted(), network: [] }, { ...emptyGranted(), network: TWO }];
  const off = gs.map(g => pluginCsp(g, { wasm: false })), on = gs.map(g => pluginCsp(g, { wasm: true }));
  const parts = (c: string) => c.split('; ');
  const scriptSrc = (c: string) => parts(c).filter(d => d === 'script-src' || d.startsWith('script-src '));
  check('CSP-wasm-off-pinned: wasm false gives the policy of c8d2d078 byte for byte, with no grant and with two granted origins', off[0] === OFF_NONE && off[1] === OFF_TWO, off.join(' | '));
  const onlyScript = on.every((c, i) => {
    const a = parts(off[i]), b = parts(c);
    return a.length === b.length && b.every((d, j) => (a[j] === "script-src 'self'" ? d === "script-src 'self' 'wasm-unsafe-eval'" : d === a[j]));
  });
  check("CSP-wasm-on-script-src: wasm true changes script-src only, to script-src 'self' 'wasm-unsafe-eval', and every other directive stays byte-identical",
    onlyScript && on.every(c => scriptSrc(c).length === 1), on.join(' | '));
  const all = [...off, ...on];
  check("CSP-wasm-never-unsafe-eval: no policy holds 'unsafe-eval', * or http:, script-src never holds 'unsafe-inline', and 'wasm-unsafe-eval' appears exactly once with wasm true and never without",
    all.every(c => !c.includes("'unsafe-eval'") && !/[*]|http:/.test(c) && !scriptSrc(c).join(' ').includes("'unsafe-inline'"))
    && off.every(c => !c.includes('wasm-unsafe-eval')) && on.every(c => (c.match(/'wasm-unsafe-eval'/g) ?? []).length === 1), all.join(' | '));
  // Only a literal true turns it on: a truthy non-boolean that reached csp() past the types (1, 'true', {}) gives the off policy byte for byte.
  const truthy = [1, 'true', {}, [true]].flatMap(w => gs.map(g => pluginCsp(g, { wasm: w as unknown as boolean })));
  check("CSP-wasm-literal-true: a truthy value that is not the boolean true gives the off policy byte for byte, with no 'wasm-unsafe-eval'",
    truthy.every((c, i) => c === off[i % gs.length]), truthy.join(' | '));
  // The option is required: a call that leaves it out does not compile, so no call site can drop the decision by accident.
  // @ts-expect-error the second parameter of csp() is required
  const typeOnly = () => pluginCsp(emptyGranted());
  void typeOnly;
  // Wiring: the product sources import plugincsp in plugins.ts only, call csp() once there, with the running manifest's field, on the response of the one
  // eve-plugin handler (so pages, overlay pages, pop-outs, Worker scripts and .wasm files all get it); test modes and selftests are not product code.
  {
    const SRC = path.join(__dirname, '..', 'src');
    const files = (fs.readdirSync(SRC, { recursive: true }) as string[]).filter(f => f.endsWith('.ts')).map(f => f.split(path.sep).join('/'));
    const text = (f: string) => fs.readFileSync(path.join(SRC, f), 'utf8');
    const testOnly = (f: string) => /^(selftest|testmode)-/.test(path.posix.basename(f));
    const importers = files.filter(f => /from\s+['"](?:\.{1,2}\/)+plugincsp['"]/.test(text(f)));
    const stray = importers.filter(f => f !== 'plugins.ts' && !/^selftest-/.test(path.posix.basename(f)));
    const handlers = files.filter(f => !testOnly(f)).flatMap(f => (text(f).match(/protocol\.handle\('eve-plugin'/g) ?? []).map(() => f));
    const pl = text('plugins.ts');
    const WIRE = "if (layers.csp) headers.set('Content-Security-Policy', csp({ network: net.origins }, { wasm: spec.manifest.wasm === true }));";
    const at = [pl.indexOf("ses.protocol.handle('eve-plugin'"), pl.indexOf(WIRE), pl.indexOf('return new Response(body, { status: 200, headers });')];
    check('CSP-wasm-wired: plugins.ts alone imports plugincsp in product code, calls csp() once, with { wasm: spec.manifest.wasm === true }, inside the one eve-plugin handler before its file response',
      stray.length === 0 && importers.includes('plugins.ts') && /\nimport \{ csp \} from '\.\/plugincsp';\n/.test(pl) && (pl.match(/\bcsp\(/g) ?? []).length === 1
      && handlers.length === 1 && handlers[0] === 'plugins.ts' && at.every(i => i >= 0) && at[0] < at[1] && at[1] < at[2],
      `stray ${stray.join(',') || '-'}; csp calls ${(pl.match(/\bcsp\(/g) ?? []).length}; handlers ${handlers.join(',') || '-'}; at ${at.join(',')}`);
  }
}

const mf = (permissions: PermissionsV1, version = '1.0.0'): ManifestV1 => ({
  id: 'acme.demo', name: 'Demo', version, engines: { 'eve-cyno-api': '^1.0.0' }, main: 'index.html', activationEvents: ['onStartup'],
  permissions: { storage: { quotaMB: 5 }, ...permissions }, contributes: {},
});
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grants-'));
let n = 0;
const newStore = () => { const s = new GrantStore(path.join(dir, `g${n++}.json`)); s.load(); return s; };

const newStoreAt = (f: string) => { const s = new GrantStore(f); s.load(); return s; };
// Optional permissions: a manifest with `permissions.optional`, built as a literal (no engines check), so a malformed
// `optional` can be handed to the seam too; parseManifest takes the key (G-opt-seam-schema-accepts).
const mfo = (permissions: PermissionsV1, optional: unknown, version = '1.0.0'): ManifestV1 =>
  ({ ...mf(permissions, version), permissions: { ...mf(permissions, version).permissions, optional } }) as ManifestV1;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const J = JSON.stringify;

async function main() {
  check('G-none', isEmpty(delta(requested(mf({ esi: ['a'] })), requested(mf({ esi: ['a'] })))));

  // Map follow-up: the installed map holds `data` only; the new manifest asks for characters, the location scope and the window list. One delta, no more.
  {
    const old = requested(mf({ data: ['sde.universe'] })), next = requested(mf({ data: ['sde.universe'], characters: 'all', esi: ['esi-location.read_location.v1'], windows: true }));
    const d = delta(old, next);
    check('G-map-upgrade-prompts-delta: characters, esi and windows, once', d.characters === 'all' && d.esi.length === 1 && d.flags.windows === true && !isEmpty(d) && isEmpty(delta(next, next)), JSON.stringify(d));
    const denied = stripKind(stripKind(next, 'characters'), 'esi');
    check('G-map-revoke-one-kind: revoking esi alone keeps characters and the window list', stripKind(next, 'esi').characters === 'all' && stripKind(next, 'esi').flags.windows === true && stripKind(next, 'esi').esi.length === 0, JSON.stringify(stripKind(next, 'esi').esi));
    check('G-map-deny-keeps-data: a denied upgrade leaves the old grant (data stays)', old.characters === 'none' && old.esi.length === 0 && denied !== undefined);
  }
  const d1 = delta(requested(mf({ esi: ['a'] })), requested(mf({ esi: ['a', 'b'] })));
  check('G-escalation-scope', d1.esi.length === 1 && d1.esi[0] === 'b' && !isEmpty(d1));
  const d2 = delta(requested(mf({ characters: 'selected' })), requested(mf({ characters: 'all' })));
  check('G-escalation-chars', d2.characters === 'all' && !isEmpty(d2));
  check('G-chars-lower-is-empty', isEmpty(delta(requested(mf({ characters: 'all' })), requested(mf({ characters: 'selected' })))));
  check('G-escalation-storage', delta(requested(mf({})), requested(mf({ storage: { quotaMB: 9 } }))).storageMB === 9 && isEmpty(delta(undefined, requested(mf({})))));
  check('G-escalation-flag', delta(requested(mf({})), requested(mf({ ai: true }))).flags.ai);

  // deny, then same version silent, then new version prompts again
  const s1 = newStore();
  const p1 = new ScriptedPrompter([{ decision: 'deny' }, { decision: 'allow' }]);
  const base = await ensureGrant(s1, new ScriptedPrompter([{ decision: 'allow' }]), mf({ esi: ['a'] }), {});
  check('G-first-grant', base !== null && base.esi[0] === 'a');
  const r1 = await ensureGrant(s1, p1, mf({ esi: ['a', 'b'] }, '1.1.0'), {});
  check('G-escalation-deny null', r1 === null && p1.calls === 1);
  check('G-escalation-deny recorded', s1.get('acme.demo')?.deniedVersion === '1.1.0');
  const r2 = await ensureGrant(s1, p1, mf({ esi: ['a', 'b'] }, '1.1.0'), {});
  check('G-escalation-deny silent', r2 === null && p1.calls === 1);
  const r3 = await ensureGrant(s1, p1, mf({ esi: ['a', 'b'] }, '1.2.0'), {});
  check('G-escalation-deny new version prompts', r3 !== null && p1.calls === 2 && r3.esi.length === 2);

  // G-write-on-change: an activation that records an unchanged grant does not write (no fsync per start)
  {
    const f = path.join(dir, 'wc.json');
    const writes: string[] = [];
    const st = new GrantStore(f, { readFileSync: (file, enc) => fs.readFileSync(file, enc), write: (file, data) => { writes.push(data); writeFileAtomic(file, data); } });
    st.load();
    const allow = new ScriptedPrompter([{ decision: 'allow' }]);
    await ensureGrant(st, allow, mf({ esi: ['a'] }), {});
    check('G-write-first', writes.length === 1);
    for (let i = 0; i < 5; i++) await ensureGrant(st, allow, mf({ esi: ['a'] }), {});
    check('G-write-unchanged-none', writes.length === 1 && allow.calls === 1, `${writes.length} writes`);
    await ensureGrant(st, allow, mf({ esi: ['a'] }, '1.0.1'), {}); // another version: the record changes
    check('G-write-version-change', writes.length === 2 && st.get('acme.demo')?.version === '1.0.1');
    await ensureGrant(st, new ScriptedPrompter([{ decision: 'allow' }]), mf({ esi: ['a', 'b'] }, '1.0.1'), {}); // escalation
    check('G-write-escalation', writes.length === 3);
    // a restart: the file is read, the same grant again writes nothing
    const again = new GrantStore(f, { readFileSync: (file, enc) => fs.readFileSync(file, enc), write: (file, data) => { writes.push(data); writeFileAtomic(file, data); } });
    again.load();
    await ensureGrant(again, new ScriptedPrompter([{ decision: 'deny' }]), mf({ esi: ['a', 'b'] }, '1.0.1'), {});
    check('G-write-after-restart-none', writes.length === 3, `${writes.length} writes`);
    // a change that did not reach the disk is retried by the next record, even an unchanged one
    let fail = true;
    const flaky: string[] = [];
    const fs3 = new GrantStore(path.join(dir, 'flaky.json'), { readFileSync: (file, enc) => fs.readFileSync(file, enc), write: (file, data) => { if (fail) throw new Error('disk full'); flaky.push(data); writeFileAtomic(file, data); } });
    fs3.load();
    const quietWarn = console.warn; console.warn = () => {};
    await ensureGrant(fs3, new ScriptedPrompter([{ decision: 'allow' }]), mf({}), {});
    fail = false;
    await ensureGrant(fs3, new ScriptedPrompter([{ decision: 'allow' }]), mf({}), {});
    console.warn = quietWarn;
    check('G-write-retried-after-failure', flaky.length === 1);
  }

  // selected kept
  const s2 = newStore();
  const g = await ensureGrant(s2, new ScriptedPrompter([{ decision: 'allow', selected: [11, 22] }]), mf({ characters: 'selected' }), {});
  check('G-selected chosen', g !== null && g.selected.join() === '11,22');
  const p2 = new ScriptedPrompter([{ decision: 'deny' }]);
  const g2 = await ensureGrant(s2, p2, mf({ characters: 'selected', esi: [] }, '2.0.0'), {});
  check('G-selected-kept', g2 !== null && g2.selected.join() === '11,22' && p2.calls === 0);

  // provider change
  const a = requested(mf({ services: { 'acme.thing': '^1.0.0' } }));
  const b = requested(mf({ services: { 'acme.thing': '^1.0.0' } }));
  a.services['acme.thing'].provider = 'p.one'; b.services['acme.thing'].provider = 'p.two';
  check('G-provider-change', 'acme.thing' in delta(a, b).services);
  const s3 = newStore();
  const p3 = new ScriptedPrompter([{ decision: 'allow' }]);
  await ensureGrant(s3, p3, mf({ services: { 'acme.thing': '^1.0.0' } }), { 'acme.thing': { pluginId: 'p.one', hosts: [] } });
  await ensureGrant(s3, p3, mf({ services: { 'acme.thing': '^1.0.0' } }), { 'acme.thing': { pluginId: 'p.two', hosts: [] } });
  check('G-provider-change prompts', p3.calls === 2);

  // persistence round trip
  const f = path.join(dir, 'persist.json');
  const sp = new GrantStore(f); sp.load();
  await ensureGrant(sp, new ScriptedPrompter([{ decision: 'allow' }]), mf({ esi: ['a'] }), {});
  const sq = new GrantStore(f); sq.load();
  check('G-persist', sq.get('acme.demo')?.granted.esi[0] === 'a');
  sq.revoke('acme.demo'); const sr = new GrantStore(f); sr.load();
  check('G-revoke', sr.get('acme.demo') === undefined);

  // atomic: leftover tmp ignored
  const fa = path.join(dir, 'atomic.json');
  fs.writeFileSync(`${fa}.tmp`, '{"version":1,"plugins":{"x":');
  const sa = new GrantStore(fa); sa.load();
  check('G-atomic', sa.get('x') === undefined && fs.existsSync(`${fa}.tmp`) && !fs.readdirSync(dir).some(x => x.startsWith('atomic.json.corrupt-')));
  writeFileAtomic(fa, '{"a":1}');
  check('G-atomic write', JSON.stringify(readJsonValue(fa)) === '{"a":1}' && fs.readdirSync(dir).filter(x => x.startsWith('atomic.json') && x.endsWith('.tmp')).join() === 'atomic.json.tmp'); // the planted file stays; the write used its own unique tmp

  // corrupt
  const fc = path.join(dir, 'grants.json');
  fs.writeFileSync(fc, '{"x":');
  const sc = new GrantStore(fc); sc.load();
  check('G-corrupt', sc.get('x') === undefined && fs.readdirSync(dir).some(x => x.startsWith('grants.json.corrupt-')) && !fs.existsSync(fc));
  check('G-missing', readJsonValue(path.join(dir, 'nope.json')) === undefined);

  // invalid record shape is dropped, not trusted
  const fi = path.join(dir, 'invalid.json');
  fs.writeFileSync(fi, JSON.stringify({ version: 1, plugins: { 'acme.demo': { pluginId: 'acme.demo', version: '1', granted: { characters: 'all' }, decidedAt: 'x' } } }));
  const si = new GrantStore(fi); si.load();
  check('G-invalid-record dropped', si.get('acme.demo') === undefined);

  // table: every dimension is an escalation (or, for the last rows, is not)
  const svcReq = (range: string, provider: string | null) => {
    const r = requested(mf({ services: { 'acme.thing': range } }));
    r.services['acme.thing'].provider = provider;
    return r;
  };
  const rows: [string, ReturnType<typeof requested>, ReturnType<typeof requested>, boolean][] = [
    ['chars none>selected', requested(mf({})), requested(mf({ characters: 'selected' })), true],
    ['chars selected>all', requested(mf({ characters: 'selected' })), requested(mf({ characters: 'all' })), true],
    ['chars all>selected', requested(mf({ characters: 'all' })), requested(mf({ characters: 'selected' })), false],
    ['esi', requested(mf({ esi: ['a'] })), requested(mf({ esi: ['a', 'b'] })), true],
    ['logs', requested(mf({})), requested(mf({ logs: ['gamelogs'] })), true],
    ['logs second kind', requested(mf({ logs: ['gamelogs'] })), requested(mf({ logs: ['gamelogs', 'chatlogs'] })), true],
    ['clipboard', requested(mf({})), requested(mf({ clipboard: ['read'] })), true],
    ['network', requested(mf({ network: ['https://a.example.com'] })), requested(mf({ network: ['https://a.example.com', 'https://b.example.com'] })), true],
    ...(['overlays', 'hotkeys', 'windowThumbnails', 'notifications', 'ai', 'account', 'files', 'windows', 'fit'] as const)
      .map(k => [`flag ${k}`, requested(mf({})), requested(mf({ [k]: true })), true] as [string, ReturnType<typeof requested>, ReturnType<typeof requested>, boolean]),
    ['storage above default', requested(mf({})), requested(mf({ storage: { quotaMB: 6 } })), true],
    ['storage default', requested(mf({ storage: { quotaMB: 9 } })), requested(mf({})), false],
    ['service new', requested(mf({})), svcReq('^1', 'p.one'), true],
    ['service provider changed', svcReq('^1', 'p.one'), svcReq('^1', 'p.two'), true],
    ['service range major', svcReq('^1', 'p.one'), svcReq('^2', 'p.one'), true],
    ['service provider gone', svcReq('^1', 'p.one'), svcReq('^1', null), false],
    ['service same', svcReq('^1', 'p.one'), svcReq('^1', 'p.one'), false],
  ];
  for (const [label, cur, req, want] of rows) check(`G-table ${label}`, !isEmpty(delta(cur, req)) === want);
  check('G-range-major', 'acme.thing' in delta(svcReq('^1', 'p.one'), svcReq('^2', 'p.one')).services);

  // unreadable grants file (a directory): empty store, no throw
  const fd = path.join(dir, 'isdir.json'); fs.mkdirSync(fd);
  let threw = false;
  try { new GrantStore(fd).load(); } catch { threw = true; }
  check('G-eisdir', !threw && new GrantStore(fd).get('x') === undefined);

  // wrong shape but valid JSON: quarantined
  for (const [label, body] of [['null', 'null'], ['array', '[]'], ['no plugins', '{"version":1}'], ['version 2', '{"version":2,"plugins":{}}']] as const) {
    const fw = path.join(dir, `shape-${label.replace(' ', '')}.json`);
    fs.writeFileSync(fw, body);
    const sw = new GrantStore(fw); sw.load();
    check(`G-wrong-shape ${label}`, !fs.existsSync(fw) && fs.readdirSync(dir).some(x => x.startsWith(path.basename(fw) + '.corrupt-')));
  }

  // quarantine never overwrites
  const fq = path.join(dir, 'coll.json');
  const fixed = 1700000000000;
  const realNow = Date.now; Date.now = () => fixed;
  fs.writeFileSync(fq, '{'); readJsonValue(fq);
  fs.writeFileSync(fq, '{'); fs.writeFileSync(`${fq}.corrupt-${fixed}-1`, 'keep');
  readJsonValue(fq);
  Date.now = realNow;
  check('G-quarantine-collision', fs.readFileSync(`${fq}.corrupt-${fixed}`, 'utf8') === '{' && fs.readFileSync(`${fq}.corrupt-${fixed}-1`, 'utf8') === 'keep' && fs.existsSync(`${fq}.corrupt-${fixed}-2`));

  // extra keys dropped on load
  const fx = path.join(dir, 'extra.json');
  const gr = { ...emptyGranted(), evil: 1, flags: { ...emptyGranted().flags, evil: true }, services: { 'a.b': { range: '^1', provider: null, evil: 1 } } };
  fs.writeFileSync(fx, JSON.stringify({ version: 1, evil: 1, plugins: { 'acme.demo': { pluginId: 'acme.demo', version: '1', granted: gr, decidedAt: 'x', evil: 1 } } }));
  const sx = new GrantStore(fx); sx.load();
  const rx = JSON.stringify(sx.get('acme.demo'));
  check('G-extra-keys', rx !== undefined && !rx.includes('evil'));

  // API 1.1.0 `files`: a flag like the others; a record written before it (no `files` key) is kept with files=false, and a plugin that
  // newly asks for `files` is asked, never given it silently. Any other malformed flag still drops the record.
  check('G-files-flag', requested(mf({ files: true })).flags.files === true && requested(mf({})).flags.files === false &&
    !isEmpty(delta(requested(mf({})), requested(mf({ files: true })))) && delta(requested(mf({})), requested(mf({ files: true }))).flags.files === true &&
    isEmpty(delta(requested(mf({ files: true })), requested(mf({ files: true })))));
  {
    const oldFlags = { overlays: true, hotkeys: false, windowThumbnails: false, notifications: false, ai: false, account: false }; // the six flags of 1.0.0
    const legacy = (flags: object) => JSON.stringify({ version: 1, plugins: { 'acme.demo': {
      pluginId: 'acme.demo', version: '1.0.0', decidedAt: 'x', provides: false, background: false,
      granted: { characters: 'none', selected: [], esi: [], logs: [], clipboard: [], network: [], flags, storageMB: 5, services: {} },
    } } });
    const fl = path.join(dir, 'legacy.json');
    fs.writeFileSync(fl, legacy(oldFlags));
    const sl = newStoreAt(fl);
    const lr = sl.get('acme.demo');
    check('G-legacy-record', lr?.granted.flags.files === false && lr.granted.flags.overlays === true, JSON.stringify(lr));
    // the same manifest starts with no question and no write; a new version that asks for `files` is asked
    const writes: string[] = [];
    const sw = new GrantStore(fl, { readFileSync: (file, enc) => fs.readFileSync(file, enc), write: (file, data) => { writes.push(data); writeFileAtomic(file, data); } });
    sw.load();
    const quiet = new ScriptedPrompter([]);
    const kept = await ensureGrant(sw, quiet, mf({ overlays: true }), {});
    check('G-legacy-record-kept', kept !== null && kept.flags.overlays && !kept.flags.files && quiet.calls === 0 && writes.length === 0, `${writes.length} writes`);
    const ask = new ScriptedPrompter([{ decision: 'deny' }]);
    const esc = await ensureGrant(sw, ask, mf({ overlays: true, files: true }, '1.1.0'), {});
    check('G-legacy-files-escalation', esc === null && ask.calls === 1 && sw.get('acme.demo')?.granted.flags.files === false &&
      sw.get('acme.demo')?.granted.flags.overlays === true && sw.get('acme.demo')?.deniedVersion === '1.1.0');
    const allow = new ScriptedPrompter([{ decision: 'allow' }]);
    const got = await ensureGrant(sw, allow, mf({ overlays: true, files: true }, '1.2.0'), {});
    const reread = newStoreAt(fl);
    check('G-files-allowed-persisted', got?.flags.files === true && allow.calls === 1 && reread.get('acme.demo')?.granted.flags.files === true);
    // malformed flags still invalidate: a non-boolean `files`, or a missing 1.0.0 flag
    const fb = path.join(dir, 'badfiles.json');
    fs.writeFileSync(fb, legacy({ ...oldFlags, files: 'yes' }));
    const { account: _a, ...noAccount } = oldFlags;
    const fm = path.join(dir, 'missingflag.json');
    fs.writeFileSync(fm, legacy(noAccount));
    check('G-files-flag-malformed-dropped', newStoreAt(fb).get('acme.demo') === undefined && newStoreAt(fm).get('acme.demo') === undefined);
  }

  // API 1.14.0 `fit`: a flag like `files`; a record written before it (no `fit` key) is kept with fit=false and asks nothing, and a plugin that
  // newly asks for `fit` is asked once, never given it silently. Revoking another kind leaves it. (Reads go through casts: `Flags.fit` is what is awaited.)
  {
    const fitOf = (x: Granted | undefined) => (x?.flags as unknown as Record<string, unknown> | undefined)?.fit;
    const fm = (extra: object = {}, version = '1.0.0') => mf({ ...extra, fit: true } as unknown as PermissionsV1, version);
    check('G-fit-flag', fitOf(requested(fm())) === true && fitOf(requested(mf({}))) === false &&
      !isEmpty(delta(requested(mf({})), requested(fm()))) && fitOf(delta(requested(mf({})), requested(fm()))) === true &&
      isEmpty(delta(requested(fm()), requested(fm()))));
    // Fit manager: the image server and the two skills ESI scopes are OPTIONAL items (permissions.optional), not part of the required grant. A user who allowed the
    // bundled plugin before holds either the FROZEN pre-A5 plugin.json (git 5ee6e928, below) or the one that asked for the origin and the scopes as required items (`prev`).
    // The prompt comes from the permission delta, not from the version (it stays 0.0.1; set-version.mjs levels versions at a release).
    {
      const frozen = `{
  "id": "dev.evecyno.fitmanager",
  "name": "Fit manager",
  "version": "0.0.1",
  "engines": { "eve-cyno-api": "^1.15" },
  "main": "main.html",
  "activationEvents": ["onCommand:fm.open", "onCommand:fm.import", "onCommand:fm.search", "onCommand:fm.compare"],
  "icon": "wrench",
  "description": "Manage fits of your characters, corporation and alliance, browse community fits, and check every number with the fitting engine.",
  "permissions": {
    "characters": "all",
    "esi": ["esi-fittings.read_fittings.v1"],
    "network": ["https://data.eve-cyno.dev"],
    "files": true,
    "fit": true,
    "clipboard": ["read"],
    "database": { "quotaMB": 256 }
  },
  "contributes": {
    "commands": [
      { "id": "fm.open", "title": "Open Fit manager" }, { "id": "fm.import", "title": "Fit manager: Import fits" },
      { "id": "fm.search", "title": "Fit manager: Search fits" },
      { "id": "fm.compare", "title": "Fit manager: Compare picked fits" }
    ],
    "settings": { "type": "object", "title": "Fit manager", "properties": {
      "communitySearch": { "type": "boolean", "default": true, "title": "Search community fits", "description": "Ask data.eve-cyno.dev when you search. Off: your library only." },
      "autoRefreshEsi": { "type": "integer", "minimum": 0, "maximum": 240, "x-unit": "minutes", "default": 30, "title": "Re-read in-game fittings every", "description": "0: only when you open a character or press Refresh." }
    } }
  }
}`;
      const asked = { source: 'bundled', builtIn: true } as const;       // what the loader's askOf() passes for a bundled, built-in plugin
      const IMG = 'https://images.evetech.net', SK = 'esi-skills.read_skills.v1', IM = 'esi-clones.read_implants.v1', CL = 'esi-clones.read_clones.v1';
      const old = (): ManifestV1 => parseManifest(JSON.parse(frozen));
      // The shipped manifest without the service it consumes (`permissions.services`): these checks are about the optional items alone. The service is a new
      // required item on top of them, asked in its own update prompt (selftest-bundled-grants BG-l7-upgrade-*, a beta 0.1.0 grants file).
      const nextJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'plugins', 'fitmanager', 'plugin.json'), 'utf8'));
      delete nextJson.permissions.services;
      // Likewise without the newer optional item (esi-fittings.write_fittings.v1): its update is checked in the block below (l8(...)) and in selftest-bundled-grants BG-l8-*.
      nextJson.permissions.optional.esi = (nextJson.permissions.optional.esi as string[]).filter(x => x !== 'esi-fittings.write_fittings.v1');
      const next = (): ManifestV1 => parseManifest(JSON.parse(JSON.stringify(nextJson)));
      // the manifest as it was before the optional items: the origin and both scopes required, engines ^1.16, no optional part
      const prev = (): ManifestV1 => { const j = JSON.parse(JSON.stringify(nextJson)); delete j.permissions.optional; j.engines = { 'eve-cyno-api': '^1.16' };
        j.permissions.esi = ['esi-fittings.read_fittings.v1', SK, IM]; j.permissions.network = ['https://data.eve-cyno.dev', IMG]; return parseManifest(j); };
      const reqNext = requested(next(), true);
      check('G-fitmanager-images-optional-not-required: the origin and the three skills and clones scopes are optional items, not in the required grant',
        !reqNext.network.includes(IMG) && !reqNext.esi.includes(SK) && !reqNext.esi.includes(IM) && !reqNext.esi.includes(CL) && reqNext.network.includes('https://data.eve-cyno.dev') && reqNext.esi.includes('esi-fittings.read_fittings.v1')
          && same(optionalOf(next()), { esi: [SK, IM, CL], network: [IMG] }) && isEmpty(delta(requested(old(), true), reqNext)), JSON.stringify([reqNext.network, reqNext.esi, optionalOf(next())]));
      // kept: the frozen manifest with the origin granted, then the new one: empty required delta, no prompt, the origin stays granted
      {
        const st = newStore();
        await ensureGrant(st, new ScriptedPrompter([{ decision: 'allow' }]), prev(), {}, undefined, asked);
        const again = asker();
        const g = await ensureGrant(st, again.p, next(), {}, undefined, asked);
        check('G-fitmanager-images-optional-kept: a user who granted the origin keeps it; the only question is for the new optional clones scope (empty required delta)',
          again.seen.length === 1 && again.seen[0]!.optionalOnly === true && g !== null && g.network.includes(IMG) && g.esi.includes(SK) && g.esi.includes(IM) && !g.esi.includes(CL) && same(st.get('dev.evecyno.fitmanager')?.declined, { esi: [CL] }), `${again.seen.length} ${JSON.stringify(again.seen[0]?.optionalOnly)} ${JSON.stringify(st.get('dev.evecyno.fitmanager'))}`);   // the clones scope is a new optional item: one optional-only question (the answer here is the asker's default, deny), declined, the granted items stay
      }
      // fresh: a bundled first start with the origin switched off runs, the origin is declined, no deniedVersion; the next start is silent
      {
        const st = newStore();
        const a = asker(allowing({ network: [IMG] }));
        const g = await ensureGrant(st, a.p, next(), {}, undefined, asked);
        const rec = st.get('dev.evecyno.fitmanager');
        check('G-fitmanager-images-optional-fresh: one prompt for the required items with the optional ones as switches; origin off: it runs, the origin is declined, no deniedVersion',
          g !== null && a.seen.length === 1 && !g.network.includes(IMG) && g.network.includes('https://data.eve-cyno.dev') && same(rec?.declined, { network: [IMG] }) && rec?.deniedVersion === undefined, JSON.stringify(rec));
        const again = asker();
        await ensureGrant(st, again.p, next(), {}, undefined, asked);
        check('G-fitmanager-images-then-silent: the next start asks nothing', again.seen.length === 0);
      }
      // A Deny of the REQUIRED ask is recorded for the version and not asked again (grants.ts "A version that was denied is not asked
      // again; a new version is"). The bundled plugin stays 0.0.1 until set-version.mjs levels it, so the denial holds for every later manifest of that version too.
      // The way back is clearDenied, which the loader's reconsider() calls from Home "Review" (tile-consent, plugin.review) and Settings > Privacy (privacy.edit).
      {
        const ID = 'dev.evecyno.fitmanager', VER: string = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'plugins', 'fitmanager', 'plugin.json'), 'utf8')).version; // the bundled manifest's own version (set-version.mjs levels it at a release)
        // a fresh bundled start: Deny leaves the plugin without a grant (the loader shows it disabled by consent, "Needs permission.")
        const st = newStore();
        const a = asker({ decision: 'deny' });
        const g = await ensureGrant(st, a.p, next(), {}, undefined, asked);
        const rec = st.get(ID);
        check('G-fitmanager-deny-fresh: Deny of the install ask returns no grant and records deniedVersion for the manifest version with an empty grant',
          g === null && a.seen.length === 1 && rec?.deniedVersion === VER && isEmpty(rec.granted), JSON.stringify(rec));
        // a restart of the same version: no question, still no grant
        const again = asker(allowing());
        const g2 = await ensureGrant(st, again.p, next(), {}, undefined, asked);
        check('G-fitmanager-deny-restart-silent: the same version is not asked again; the plugin stays disabled', g2 === null && again.seen.length === 0 && st.get(ID)?.deniedVersion === VER);
        // the recovery: clearDenied (reconsider) makes the next settle ask once more; Allow grants the required items and the optional switches that are on
        st.clearDenied(ID);
        const back = asker(allowing());
        const g3 = await ensureGrant(st, back.p, next(), {}, undefined, asked);
        check('G-fitmanager-deny-recover: after clearDenied the plugin is asked once more; Allow grants it and removes the denial',
          g3 !== null && back.seen.length === 1 && g3.esi.includes('esi-fittings.read_fittings.v1') && g3.network.includes(IMG) && st.get(ID)?.deniedVersion === undefined, JSON.stringify(st.get(ID)));
        // an escalation of a plugin that ran: the user had switched every optional item off; a manifest that requires them (prev) asks, and a Deny turns the running plugin off
        const st2 = newStore();
        await ensureGrant(st2, asker(allowing({ esi: [SK, IM], network: [IMG] })).p, next(), {}, undefined, asked);
        const before = st2.get(ID);
        const esc = asker({ decision: 'deny' });
        const g4 = await ensureGrant(st2, esc.p, prev(), {}, undefined, asked);
        const rec4 = st2.get(ID);
        check('G-fitmanager-deny-escalation: Deny of a required escalation of a running plugin turns it off (no grant), keeps the earlier grant in the record and records the denied version',
          before?.deniedVersion === undefined && g4 === null && esc.seen.length === 1 && rec4?.deniedVersion === VER && same(rec4.granted, before?.granted), JSON.stringify(rec4));
        const esc2 = asker(allowing());
        const g5 = await ensureGrant(st2, esc2.p, prev(), {}, undefined, asked);
        check('G-fitmanager-deny-escalation-silent: the same version is not asked again, whatever else its manifest changed', g5 === null && esc2.seen.length === 0);
        st2.clearDenied(ID);
        const g6 = await ensureGrant(st2, asker(allowing()).p, prev(), {}, undefined, asked);
        check('G-fitmanager-deny-escalation-recover: clearDenied, then Allow, grants the escalation', g6 !== null && g6.esi.includes(SK) && g6.network.includes(IMG) && st2.get(ID)?.deniedVersion === undefined);
        // optional items declined are another thing: the plugin runs, the items are declined, nothing is denied, the next start is silent (skills: Fly as unavailable with Allow; implants: Fly as works)
        const st3 = newStore();
        const a3 = asker(allowing({ esi: [SK, IM] }));
        const g7 = await ensureGrant(st3, a3.p, next(), {}, undefined, asked);
        const rec7 = st3.get(ID);
        const quiet = asker();
        const g8 = await ensureGrant(st3, quiet.p, next(), {}, undefined, asked);
        check('G-fitmanager-optional-declined-runs: skills and implants switched off: it runs on the required grant, both are declined, no deniedVersion, the next start is silent',
          g7 !== null && !g7.esi.includes(SK) && !g7.esi.includes(IM) && g7.esi.includes('esi-fittings.read_fittings.v1') && g7.network.includes(IMG) && same(rec7?.declined, { esi: [SK, IM] }) && rec7?.deniedVersion === undefined
            && g8 !== null && quiet.seen.length === 0, JSON.stringify(rec7));
      }
      // upgrade from the frozen pre-A5 grant: the required part is unchanged, so the only question is for the optional items, once; then silent
      {
        const st = newStore();
        await ensureGrant(st, new ScriptedPrompter([{ decision: 'allow' }]), old(), {}, undefined, asked);
        const a = asker(allowing());
        const g = await ensureGrant(st, a.p, next(), {}, undefined, asked);
        check('G-fitmanager-images-optional-prompt-separate: an upgrade from the frozen grant asks once, for the optional items only', g !== null && a.seen.length === 1 && a.seen[0]!.optionalOnly === true && g.network.includes(IMG) && g.esi.includes(SK), `${a.seen.length} ${JSON.stringify(a.seen[0])}`);
        const again = asker();
        await ensureGrant(st, again.p, next(), {}, undefined, asked);
        check('G-fitmanager-images-optional-prompt-then-silent', again.seen.length === 0);
      }
      // frozen grant, then Not now on the optional-only prompt: the plugin keeps what it had, nothing optional is granted, no deniedVersion
      {
        const st = newStore();
        await ensureGrant(st, new ScriptedPrompter([{ decision: 'allow' }]), old(), {}, undefined, asked);
        const a = asker({ decision: 'deny' });
        const g = await ensureGrant(st, a.p, next(), {}, undefined, asked);
        const rec = st.get('dev.evecyno.fitmanager');
        check('G-fitmanager-images-frozen-not-now: Not now on the optional-only prompt keeps the grant on, grants no optional item and sets no deniedVersion',
          g !== null && a.seen.length === 1 && !g.network.includes(IMG) && !g.esi.includes(SK) && g.network.includes('https://data.eve-cyno.dev') && rec?.deniedVersion === undefined && rec?.declined?.network?.includes(IMG) === true, JSON.stringify(rec));
      }
      // denied-before: the user refused the larger pre-T2.9 required ask (origin and scopes) at this very version; now only optional items are new, so they get the optional-only prompt
      {
        const st = newStore();
        await ensureGrant(st, new ScriptedPrompter([{ decision: 'allow' }]), old(), {}, undefined, asked);
        const refused = await ensureGrant(st, new ScriptedPrompter([{ decision: 'deny' }]), prev(), {}, undefined, asked);
        const wasDenied = st.get('dev.evecyno.fitmanager')?.deniedVersion;
        const a = asker(allowing());
        const g = await ensureGrant(st, a.p, next(), {}, undefined, asked);
        check('G-fitmanager-images-denied-before: a refusal of the old required ask does not hide the optional-only prompt of the new manifest',
          refused === null && wasDenied === JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'plugins', 'fitmanager', 'plugin.json'), 'utf8')).version && a.seen.length === 1 && a.seen[0]!.optionalOnly === true && g !== null && g.network.includes(IMG), `${wasDenied} ${a.seen.length} ${JSON.stringify(st.get('dev.evecyno.fitmanager'))}`);
        // and a real refusal of REQUIRED items still short-circuits: a manifest with a new required item, refused, asks nothing the second time
        const st2 = newStore();
        await ensureGrant(st2, new ScriptedPrompter([{ decision: 'allow' }]), old(), {}, undefined, asked);
        const bigger = (): ManifestV1 => { const j = JSON.parse(JSON.stringify(nextJson)); j.permissions.network = [...j.permissions.network, 'https://required.example']; return parseManifest(j); };
        await ensureGrant(st2, new ScriptedPrompter([{ decision: 'deny' }]), bigger(), {}, undefined, asked);
        const quiet = asker(allowing());
        const g2 = await ensureGrant(st2, quiet.p, bigger(), {}, undefined, asked);
        check('G-fitmanager-images-denied-required-still-short-circuits: a refused REQUIRED item is not asked again at the same version', g2 === null && quiet.seen.length === 0, `${quiet.seen.length}`);
      }
    }
    const oldFlags = { overlays: true, hotkeys: false, windowThumbnails: false, windows: false, notifications: false, ai: false, account: false, files: false }; // every flag before 1.14.0
    const legacy = (flags: object) => JSON.stringify({ version: 1, plugins: { 'acme.demo': {
      pluginId: 'acme.demo', version: '1.0.0', decidedAt: 'x', provides: false, background: false,
      granted: { characters: 'none', selected: [], esi: [], logs: [], clipboard: [], network: [], flags, storageMB: 5, services: {} },
    } } });
    const fl = path.join(dir, 'legacy-fit.json');
    fs.writeFileSync(fl, legacy(oldFlags));
    const writes: string[] = [];
    const sw = new GrantStore(fl, { readFileSync: (file, enc) => fs.readFileSync(file, enc), write: (file, data) => { writes.push(data); writeFileAtomic(file, data); } });
    sw.load();
    check('G-legacy-record-fit', fitOf(sw.get('acme.demo')?.granted) === false && sw.get('acme.demo')?.granted.flags.overlays === true, JSON.stringify(sw.get('acme.demo')));
    const quiet = new ScriptedPrompter([]);
    const kept = await ensureGrant(sw, quiet, mf({ overlays: true }), {});
    check('G-legacy-record-fit-kept', kept !== null && fitOf(kept) === false && quiet.calls === 0 && writes.length === 0, `${writes.length} writes`);
    const ask = new ScriptedPrompter([{ decision: 'deny' }]);
    const esc = await ensureGrant(sw, ask, fm({ overlays: true }, '1.1.0'), {});
    check('G-legacy-fit-escalation: asked once, denied, the record keeps fit=false', esc === null && ask.calls === 1 && fitOf(sw.get('acme.demo')?.granted) === false && sw.get('acme.demo')?.deniedVersion === '1.1.0');
    await ensureGrant(sw, ask, fm({ overlays: true }, '1.1.0'), {});
    check('G-fit-deny-silent: the same version asks no more', ask.calls === 1);
    const allow = new ScriptedPrompter([{ decision: 'allow' }]);
    const got = await ensureGrant(sw, allow, fm({ overlays: true }, '1.2.0'), {});
    check('G-fit-allowed-persisted', fitOf(got ?? undefined) === true && allow.calls === 1 && fitOf(newStoreAt(fl).get('acme.demo')?.granted) === true);
    const fb = path.join(dir, 'badfit.json');
    fs.writeFileSync(fb, legacy({ ...oldFlags, fit: 'yes' }));
    check('G-fit-flag-malformed-dropped', newStoreAt(fb).get('acme.demo') === undefined);
    // revoking another kind leaves the fit flag (it is not revocable on its own)
    const stR = newStore();
    const full = (): ManifestV1 => fm({ esi: ['a'], characters: 'all' });
    await ensureGrant(stR, new ScriptedPrompter([{ decision: 'allow' }]), full(), {});
    await revokeGrant(stR, full(), 'esi');
    check('G-revoke-leaves-fit', fitOf(stR.get('acme.demo')?.granted) === true && stR.get('acme.demo')?.granted.esi.length === 0, JSON.stringify(stR.get('acme.demo')?.granted.flags));
  }

  // API 1.2.0 `gameEvents`: a list like `logs`; a record written before it (no key) loads as [], is kept, writes nothing and asks nothing;
  // a plugin that newly asks for it is asked.
  {
    const grantedFrom = (p: PermissionsV1): Granted => requested(mf(p));
    const gWith = (over: Partial<Granted>): Granted => ({ ...emptyGranted(), ...over });
    check('G-gameevents', grantedFrom({ gameEvents: ['mining'] }).gameEvents.join() === 'mining' && grantedFrom({}).gameEvents.length === 0 &&
      !isEmpty(delta(grantedFrom({}), grantedFrom({ gameEvents: ['mining'] }))) &&
      delta(grantedFrom({ gameEvents: ['combat', 'mining'] }), grantedFrom({ gameEvents: ['mining'] })).gameEvents.length === 0 &&
      delta(grantedFrom({ gameEvents: ['mining'] }), grantedFrom({ gameEvents: ['combat', 'mining'] })).gameEvents.join() === 'combat' &&
      isEmpty(delta(grantedFrom({ gameEvents: ['mining'] }), grantedFrom({ gameEvents: ['mining'] }))));
    const legacyRec = JSON.stringify({ version: 1, plugins: { 'acme.demo': {
      pluginId: 'acme.demo', version: '1.0.0', decidedAt: 'x', provides: false, background: false,
      granted: { characters: 'none', selected: [], esi: [], logs: [], clipboard: [], network: [], flags: { overlays: true, hotkeys: false, windowThumbnails: false, notifications: false, ai: false, account: false, files: false }, storageMB: 5, services: {} },
    } } });
    const fg = path.join(dir, 'legacy-gameevents.json');
    fs.writeFileSync(fg, legacyRec);
    const lr = newStoreAt(fg).get('acme.demo');
    const writes: string[] = [];
    const sw = new GrantStore(fg, { readFileSync: (file, enc) => fs.readFileSync(file, enc), write: (file, data) => { writes.push(data); writeFileAtomic(file, data); } });
    sw.load();
    const quiet = new ScriptedPrompter([]);
    const kept = { value: await ensureGrant(sw, quiet, mf({ overlays: true }), {}), writes: writes.length, prompts: quiet.calls };
    check('G-legacy-record-gameevents', lr?.granted.gameEvents.length === 0 && lr.granted.flags.overlays === true && kept.value !== null && kept.writes === 0 && kept.prompts === 0, JSON.stringify(kept));
    const ask = new ScriptedPrompter([{ decision: 'deny' }]);
    const esc = await ensureGrant(sw, ask, mf({ overlays: true, gameEvents: ['mining'] }, '1.2.0'), {});
    check('G-legacy-gameevents-escalation', esc === null && ask.calls === 1 && sw.get('acme.demo')?.granted.gameEvents.length === 0 && sw.get('acme.demo')?.deniedVersion === '1.2.0');
    // a malformed list drops the record like any other list
    const fb = path.join(dir, 'bad-gameevents.json');
    fs.writeFileSync(fb, legacyRec.replace('"services":{}', '"gameEvents":[1],"services":{}'));
    check('G-gameevents-malformed-dropped', newStoreAt(fb).get('acme.demo') === undefined);
    check('G-revoke-gameevents', stripKind(gWith({ gameEvents: ['mining'] }), 'gameEvents').gameEvents.length === 0 &&
      stripKind(gWith({ gameEvents: ['mining'], logs: ['gamelogs'] }), 'gameEvents').logs.join() === 'gamelogs' &&
      declaredKinds(mf({ gameEvents: ['mining'] })).includes('gameEvents') && !declaredKinds(mf({})).includes('gameEvents'));
  }

  // Decided 2026-11-06: a non-built-in plugin that can send data out is never asked for chat channels (namespaces.ts gives it no `chat`).
  {
    const chatOut = (extra: PermissionsV1 = { network: ['https://a.example'] }): ManifestV1 => mf({ logs: ['chatlogs'], ...extra });
    const svc: ManifestV1 = { ...mf({ logs: ['chatlogs'] }), contributes: { services: [{ interface: 'a.b', version: '1.0.0' }] } } as unknown as ManifestV1;
    check('G-chat-out-not-requested', requested(chatOut()).logs.join() === '' && requested(chatOut({ ai: true })).logs.length === 0 && requested(chatOut({ services: { 'acme.thing': '^1.0.0' } })).logs.length === 0 &&
      requested(svc).logs.length === 0 && requested(chatOut(), false).network.length === 1, JSON.stringify(requested(chatOut()).logs));
    check('G-chat-kept-when-allowed', requested(chatOut(), true).logs.join() === 'chatlogs' && requested(mf({ logs: ['chatlogs'] })).logs.join() === 'chatlogs' &&
      requested(chatOut({ network: ['https://a.example'], logs: ['gamelogs', 'chatlogs'] })).logs.join() === 'gamelogs');
    check('G-chat-declared-kinds', !declaredKinds(chatOut()).includes('chatlogs') && declaredKinds(chatOut(), true).includes('chatlogs') && declaredKinds(mf({ logs: ['chatlogs'] })).includes('chatlogs') && !declaredKinds(svc).includes('chatlogs'));
    // the built-in plugin (Intel-like) re-allows a revoked Chat logs row: the request carries chatlogs through allow()
    const intel = chatOut();
    const stI = newStore();
    await ensureGrant(stI, new ScriptedPrompter([{ decision: 'allow' }]), intel, {}, undefined, { builtIn: true });
    await revokeGrant(stI, intel, 'chatlogs', undefined, { builtIn: true });
    const seenI: Granted[] = [];
    const rI = await allowGrant(stI, { ask: async r => { seenI.push(r.requested); return { decision: 'allow' }; } }, intel, {}, ['chatlogs'], undefined, true);
    check('G-chat-allow-builtin', rI === 'granted' && seenI.length === 1 && seenI[0].logs.join() === 'chatlogs' && stI.get('acme.demo')?.granted.logs.join() === 'chatlogs', JSON.stringify(stI.get('acme.demo')));
    // a stale `chatlogs` of an older record falls away at the next write of a non-built-in plugin
    const stT = newStore();
    stT.set({ pluginId: 'acme.demo', version: '1.0.0', granted: { ...emptyGranted(), logs: ['chatlogs'], network: ['https://a.example'] }, decidedAt: 'x' });
    await ensureGrant(stT, new ScriptedPrompter([{ decision: 'allow' }]), chatOut(), {}, undefined, { recordDeny: false });
    check('G-chat-stale-falls-away', stT.get('acme.demo')?.granted.logs.length === 0, JSON.stringify(stT.get('acme.demo')?.granted.logs));
  }

  // Decided 2026-11-20: the first-party verdict (firstpartyallow.ts; the caller asks it) keeps `chatlogs` in the request of a plugin
  // that can send data out. It is its own input, never the built-in flag: `permissions.database` stays out of the request with it.
  {
    const intel = (extra: PermissionsV1 = {}): ManifestV1 => mf({ logs: ['chatlogs'], network: ['https://data.eve-cyno.dev'], ...extra });
    const svc = intel({ services: { 'evecyno.map': '^1' } });
    check('G-chat-first-party-requested', requested(intel(), false, true).logs.join() === 'chatlogs' && requested(svc, false, true).logs.join() === 'chatlogs' &&
      requested(intel()).logs.length === 0 && requested(intel(), false, false).logs.length === 0 && requested(svc).logs.length === 0 &&
      requested(intel({ database: { quotaMB: 8 } }), false, true).databaseMB === 0 && requested(intel({ database: { quotaMB: 8 } }), true).databaseMB === 8,
      J(requested(intel(), false, true).logs));
    check('G-chat-first-party-declared', declaredKinds(intel(), false, true).includes('chatlogs') && !declaredKinds(intel()).includes('chatlogs') && !declaredKinds(intel(), false, false).includes('chatlogs') &&
      !declaredKinds(mf({ network: ['https://data.eve-cyno.dev'] }), false, true).includes('chatlogs'));
    // ensureGrant: with the verdict the ask shows chatlogs and the grant stores it; without it neither (an install's ask: always asked).
    const asked: string[][] = [];
    const yes: PermissionPrompter = { ask: async r => { asked.push([...r.requested.logs]); return { decision: 'allow' }; } };
    const stF = newStore(), stN = newStore();
    const gF = await ensureGrant(stF, yes, intel(), {}, undefined, { recordDeny: false, source: 'market', firstPartyExempt: true });
    const gN = await ensureGrant(stN, yes, intel(), {}, undefined, { recordDeny: false, source: 'market' });
    check('G-chat-first-party-ensure', gF?.logs.join() === 'chatlogs' && gN?.logs.length === 0 && J(asked) === J([['chatlogs'], []]) && stF.get('acme.demo')?.granted.logs.join() === 'chatlogs' &&
      stN.get('acme.demo')?.granted.logs.length === 0, J(asked));
    // An update's review reads the request as the next ensureGrant does: a grant without chatlogs needs it with the verdict only.
    check('G-chat-first-party-review', reviewNeeded(stN, intel(), {}) === false && reviewNeeded(stN, intel(), {}, false, true) === true && reviewNeeded(stF, intel(), {}, false, true) === false);
    // The Privacy row's Revoke and Allow: chatlogs is a declared kind with the verdict only.
    let refused = '';
    try { await revokeGrant(stF, intel(), 'chatlogs'); } catch (e) { refused = (e as { code?: string }).code ?? '?'; }
    await revokeGrant(stF, intel(), 'chatlogs', undefined, { firstPartyExempt: true });
    check('G-chat-first-party-revoke', refused === 'bad_params' && stF.get('acme.demo')?.revoked?.join() === 'chatlogs' && stF.get('acme.demo')?.granted.logs.length === 0, J(stF.get('acme.demo')));
    const seen: string[][] = [];
    const ask: PermissionPrompter = { ask: async r => { seen.push([...r.requested.logs]); return { decision: 'allow' }; } };
    const rNo = await allowGrant(stF, ask, intel(), {}, ['chatlogs']);
    const stillRevoked = stF.get('acme.demo')?.revoked?.join();
    const rYes = await allowGrant(stF, ask, intel(), {}, ['chatlogs'], undefined, false, true);
    check('G-chat-first-party-allow', rNo === 'granted' && stillRevoked === 'chatlogs' && rYes === 'granted' && J(seen) === J([['chatlogs']]) &&
      stF.get('acme.demo')?.granted.logs.join() === 'chatlogs' && stF.get('acme.demo')?.revoked === undefined, J({ seen, rec: stF.get('acme.demo') }));
  }

  // prompter throws: null, no deniedVersion, asks again next time
  const st = newStore();
  let thrown = 0;
  const bad = { ask: async () => { thrown++; throw Object.assign(new Error('x'), { code: 'BOOM' }); } };
  const t1 = await ensureGrant(st, bad, mf({ ai: true }), {});
  const t2 = await ensureGrant(st, bad, mf({ ai: true }), {});
  check('G-prompter-throw', t1 === null && t2 === null && thrown === 2 && st.get('acme.demo')?.deniedVersion === undefined);

  // concurrency: one prompt, equal results
  const sk = newStore();
  const pk = new ScriptedPrompter([{ decision: 'allow' }]);
  const [c1, c2] = await Promise.all([ensureGrant(sk, pk, mf({ ai: true }), {}), ensureGrant(sk, pk, mf({ ai: true }), {})]);
  check('G-concurrent', pk.calls === 1 && c1 !== null && JSON.stringify(c1) === JSON.stringify(c2));

  // queued calls use their own manifest: v1 and v2 in parallel equal a sequential run
  {
    const seq = newStore();
    const sp1 = new ScriptedPrompter([{ decision: 'allow' }]);
    const e1 = await ensureGrant(seq, sp1, mf({ esi: ['a'] }, '1.0.0'), {});
    const e2 = await ensureGrant(seq, sp1, mf({ esi: ['a', 'b'] }, '2.0.0'), {});
    const par = newStore();
    const pp = new ScriptedPrompter([{ decision: 'allow' }]);
    const [q1, q2] = await Promise.all([ensureGrant(par, pp, mf({ esi: ['a'] }, '1.0.0'), {}), ensureGrant(par, pp, mf({ esi: ['a', 'b'] }, '2.0.0'), {})]);
    check('G-concurrent-versions', JSON.stringify(q1) === JSON.stringify(e1) && JSON.stringify(q2) === JSON.stringify(e2) && q1!.esi.join() === 'a' && pp.calls === sp1.calls);
    const sv = newStore();
    const [v1, v2] = await Promise.all([ensureGrant(sv, new ScriptedPrompter([{ decision: 'allow' }]), mf({ esi: ['a'] }, '1.0.0'), {}),
      ensureGrant(sv, new ScriptedPrompter([{ decision: 'allow' }]), mf({ esi: ['a'] }, '1.0.0'), {})]);
    check('G-concurrent-same', JSON.stringify(v1) === JSON.stringify(v2));
  }
  {
    const sv = newStore();
    const pr = new ScriptedPrompter([{ decision: 'allow' }]);
    const sm = mf({ services: { 'acme.thing': '^1' } });
    const [r1, r2] = await Promise.all([ensureGrant(sv, pr, sm, { 'acme.thing': { pluginId: 'p.one', hosts: [] } }), ensureGrant(sv, pr, sm, { 'acme.thing': { pluginId: 'p.two', hosts: [] } })]);
    check('G-concurrent-providers', r1!.services['acme.thing'].provider === 'p.one' && r2!.services['acme.thing'].provider === 'p.two' && pr.calls === 2);
  }
  {
    const f2 = path.join(dir, 'two.json');
    const sa2 = new GrantStore(f2), sb2 = new GrantStore(f2);
    const pr = new ScriptedPrompter([{ decision: 'allow' }]);
    const [ra, rb] = await Promise.all([ensureGrant(sa2, pr, mf({ ai: true }), {}), ensureGrant(sb2, pr, mf({ ai: true }), {})]);
    check('G-two-stores', ra !== null && rb !== null && sa2.get('acme.demo') !== undefined && sb2.get('acme.demo') !== undefined);
  }

  // busy reads (Windows semantics, injected): retried, then read-only and the file untouched
  {
    const f = path.join(dir, 'busy.json');
    const good = JSON.stringify({ version: 1, plugins: {} });
    fs.writeFileSync(f, good);
    let fails = 3, reads = 0;
    const io = { win32: true, sleep: () => {}, readFileSync: (file: string, enc: 'utf8') => {
      reads++;
      if (fails-- > 0) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      return fs.readFileSync(file, enc);
    } };
    const origWarn = console.warn; console.warn = () => {};
    const s1 = new GrantStore(f, io); s1.load();
    check('G-busy-retry', reads === 4 && !s1.readOnly && fs.existsSync(f));
    const alwaysBusy = { win32: true, sleep: () => {}, readFileSync: () => { throw Object.assign(new Error('busy'), { code: 'EACCES' }); } };
    const s2 = new GrantStore(f, alwaysBusy); s2.load();
    const gb = await ensureGrant(s2, new ScriptedPrompter([{ decision: 'allow' }]), mf({ ai: true }), {});
    console.warn = origWarn;
    check('G-busy-readonly', s2.readOnly && gb !== null && gb.flags.ai && fs.readFileSync(f, 'utf8') === good &&
      !fs.readdirSync(dir).some(x => x.startsWith('busy.json.corrupt-')) && s2.get('acme.demo') !== undefined);
  }

  // a revocation made while the store is read-only survives once the file can be read again
  {
    const f = path.join(dir, 'revro.json');
    const s0 = newStoreAt(f);
    await ensureGrant(s0, new ScriptedPrompter([{ decision: 'allow' }]), mf({ ai: true }), {});
    let busy = true;
    const io = { win32: true, sleep: () => {}, readFileSync: (file: string, enc: 'utf8') => {
      if (busy) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      return fs.readFileSync(file, enc);
    } };
    const origWarn = console.warn; console.warn = () => {};
    const s1 = new GrantStore(f, io); s1.load();
    const r = s1.revoke('acme.demo');
    s1.set({ pluginId: 'acme.other', version: '1.0.0', granted: emptyGranted(), decidedAt: 'x' });
    const stillBusy = s1.save();
    // A second store (another process) updates one record and adds one while the first is read-only: both must survive the merge.
    const s3 = newStoreAt(f);
    s3.set({ pluginId: 'acme.updated', version: '1.0.0', granted: emptyGranted(), decidedAt: 'y' });
    s3.set({ pluginId: 'acme.updated', version: '2.0.0', granted: emptyGranted(), decidedAt: 'z' });
    s3.set({ pluginId: 'acme.added', version: '1.0.0', granted: emptyGranted(), decidedAt: 'y' });
    busy = false;
    const ok = s1.save();
    console.warn = origWarn;
    const s2 = newStoreAt(f);
    check('G-revoke-readonly', !r.saved && !stillBusy && ok && !s1.readOnly && s2.get('acme.demo') === undefined && s2.get('acme.other') !== undefined);
    check('G-revoke-readonly-merge', s2.get('acme.added')?.version === '1.0.0' && s2.get('acme.updated')?.version === '2.0.0');
  }

  // services key filter
  {
    const fp = path.join(dir, 'proto.json');
    const g = emptyGranted();
    fs.writeFileSync(fp, `{"version":1,"plugins":{"acme.demo":{"pluginId":"acme.demo","version":"1","decidedAt":"x","granted":${JSON.stringify({ ...g, services: {} }).replace('"services":{}', '"services":{"__proto__":{"range":"^1","provider":null},"Bad":{"range":"^1","provider":null},"a.b":{"range":"^1","provider":null}}')}}}}`);
    const sp = new GrantStore(fp); sp.load();
    check('G-service-keys', Object.keys(sp.get('acme.demo')!.granted.services).join() === 'a.b');
  }

  // a failed save is not fatal: the decision stands
  const sf = new GrantStore(path.join(dir, 'no-such-dir', 'g.json')); sf.load();
  const origWarn = console.warn; console.warn = () => {};
  const gf = await ensureGrant(sf, new ScriptedPrompter([{ decision: 'allow' }]), mf({ ai: true }), {});
  const gd = await ensureGrant(newStoreAt(path.join(dir, 'no-such-dir', 'h.json')), new DenyPrompter(), mf({ ai: true }), {});
  console.warn = origWarn;
  check('G-save-failure', gf !== null && gf.flags.ai && gd === null);

  // deny default
  const sd = newStore();
  const askFails = await new DenyPrompter().ask().then(() => false, () => true);
  check('G-deny-default', askFails && (await ensureGrant(sd, new DenyPrompter(), mf({ ai: true }), {})) === null && sd.get('acme.demo') === undefined,
    'an unseen prompt is a failed prompt: no record, no deniedVersion');
  check('G-empty-request granted', (await ensureGrant(newStore(), new DenyPrompter(), mf({}), {}))?.characters === 'none');
  check('emptyGranted is empty', isEmpty(emptyGranted()));

  // G-ask-fields: the request carries requested / previous / background / reset 
  {
    const seen: Parameters<PermissionPrompter['ask']>[0][] = [];
    const rec = { ask: async (r: Parameters<PermissionPrompter['ask']>[0]) => { seen.push(r); return { decision: 'allow' as const }; } };
    const st = newStore();
    await ensureGrant(st, rec, { ...mf({ overlays: true }), background: true }, {});
    const first = seen[0];
    check('G-ask-install', first !== undefined && first.previous === undefined && first.background === true && first.reset === false && first.requested.flags.overlays === true);
    await ensureGrant(st, rec, mf({ overlays: true, network: ['https://a.example'] }, '1.1.0'), {});
    const upd = seen[1];
    check('G-ask-update-previous-and-reset', upd !== undefined && upd.previous?.version === '1.0.0' && upd.previous.granted.flags.overlays === true && upd.reset === true && upd.background === false &&
      upd.delta.network.length === 1 && upd.requested.network.length === 1 && upd.requested.flags.overlays === true);
    const wiped: boolean[] = [];
    const st2 = newStore();
    await ensureGrant(st2, rec, mf({ hotkeys: true }), {});
    const out = await ensureGrant(st2, rec, mf({ hotkeys: true, ai: true }, '1.1.0'), {}, { wipe: p => { wiped.push(p); } });
    check('G-wipe-after-allow', out?.flags.ai === true && wiped.join() === 'true' && st2.get('acme.demo')?.version === '1.1.0');
    const st3 = newStore();
    await ensureGrant(st3, rec, mf({ hotkeys: true }), {});
    const failedWipe = await ensureGrant(st3, rec, mf({ hotkeys: true, ai: true }, '1.1.0'), {}, { wipe: () => { throw new Error('disk'); } });
    check('G-wipe-failure-keeps-old-grant', failedWipe === null && st3.get('acme.demo')?.version === '1.0.0' && st3.get('acme.demo')?.granted.flags.ai === false && st3.get('acme.demo')?.deniedVersion === undefined);
    const denied: boolean[] = [];
    const st4 = newStore();
    await ensureGrant(st4, rec, mf({ hotkeys: true }), {});
    await ensureGrant(st4, { ask: async () => ({ decision: 'deny' as const }) }, mf({ hotkeys: true, ai: true }, '1.1.0'), {}, { wipe: p => { denied.push(p); } });
    check('G-no-wipe-on-deny', denied.length === 0 && st4.get('acme.demo')?.deniedVersion === '1.1.0');
    const st5 = newStore();
    const p5 = new ScriptedPrompter([{ decision: 'allow', selected: [7] }]);
    const sel = await ensureGrant(st5, p5, mf({ characters: 'all' }), {});
    check('G-narrowed-to-selected', sel?.characters === 'selected' && sel.selected.join() === '7' && st5.get('acme.demo')?.narrowed === true);
    const again = await ensureGrant(st5, p5, mf({ characters: 'all' }), {});
    check('G-narrowed-not-asked-again', p5.calls === 1 && again?.characters === 'selected' && again.selected.join() === '7');
    const wider = await ensureGrant(st5, new ScriptedPrompter([{ decision: 'deny' }]), mf({ characters: 'all', esi: ['esi-location.read_location.v1'] }, '1.1.0'), {});
    check('G-narrowed-new-request-asks', wider === null && st5.get('acme.demo')?.deniedVersion === '1.1.0');
  }
  // The picker choice wins over an earlier selection; `provides` is stored explicitly; a denied install asked again is an install
  {
    const st = newStore();
    const v1 = await ensureGrant(st, new ScriptedPrompter([{ decision: 'allow', selected: [1001] }]), mf({ characters: 'selected' }), {});
    const v2 = await ensureGrant(st, new ScriptedPrompter([{ decision: 'allow', selected: [2002] }]), mf({ characters: 'all' }, '2.0.0'), {});
    check('G-picker-choice-wins-over-selected', v1?.selected.join() === '1001' && v2?.characters === 'selected' && v2.selected.join() === '2002' && st.get('acme.demo')?.narrowed === true, v2?.selected.join());
    const seen: Parameters<PermissionPrompter['ask']>[0][] = [];
    const rec = { ask: async (r: Parameters<PermissionPrompter['ask']>[0]) => { seen.push(r); return { decision: 'deny' as const }; } };
    const sd = newStore();
    await ensureGrant(sd, rec, mf({ hotkeys: true }), {});
    await ensureGrant(sd, rec, mf({ hotkeys: true }, '1.1.0'), {});
    check('G-denied-install-new-version-is-install', seen.length === 2 && seen[0].previous === undefined && seen[1].previous === undefined, JSON.stringify(seen.map(x => x.previous?.version)));
    const sp = newStore();
    await ensureGrant(sp, new ScriptedPrompter([{ decision: 'allow' }]), mf({ overlays: true }), {});
    check('G-provides-stored-false', sp.get('acme.demo')?.provides === false);
    // A legacy record (no `provides`, written by an older build) counts as "did not provide", whatever the current manifest says: a provider with overlays is wiped once (safe side), then the record is exact
    const sl = newStore();
    const decl = { id: 'x.y', version: '1.0.0', methods: {} };
    const prov = { ...mf({ overlays: true }), contributes: { services: [decl] } } as ManifestV1;
    const first = await ensureGrant(sl, new ScriptedPrompter([{ decision: 'allow' }]), prov, {});
    const legacy = { ...sl.get('acme.demo')! };
    delete legacy.provides;
    sl.set(legacy);
    let wiped = 0;
    await ensureGrant(sl, new ScriptedPrompter([{ decision: 'allow' }]), prov, {}, { wipe: () => { wiped++; } });
    check('G-legacy-record-wiped-once', first !== null && wiped === 1 && sl.get('acme.demo')?.provides === true, String(wiped));
    await ensureGrant(sl, new ScriptedPrompter([{ decision: 'allow' }]), prov, {}, { wipe: () => { wiped++; } });
    check('G-legacy-record-rewritten-no-second-wipe', wiped === 1, String(wiped));
    // a legacy record of a plugin that could see names, directory edited in place to add a service (same version): not skipped
    const se = newStore();
    await ensureGrant(se, new ScriptedPrompter([{ decision: 'allow' }]), mf({ overlays: true }), {});
    const leg2 = { ...se.get('acme.demo')! };
    delete leg2.provides;
    se.set(leg2);
    let wiped2 = 0;
    await ensureGrant(se, new ScriptedPrompter([{ decision: 'allow' }]), prov, {}, { wipe: () => { wiped2++; } });
    check('G-legacy-edited-in-place-not-skipped', wiped2 === 1, String(wiped2));
  }
  // A denied update keeps the previous state's provides/background; the permission reset still fires at v3
  {
    const decl = { id: 'x.y', version: '1.0.0', methods: {} };
    const seen: Parameters<PermissionPrompter['ask']>[0][] = [];
    const answers: ('allow' | 'deny')[] = ['deny', 'allow'];
    const rec = { ask: async (r: Parameters<PermissionPrompter['ask']>[0]) => { seen.push(r); return { decision: answers.shift() ?? 'allow' as const }; } };
    const st = newStore();
    const v1 = mf({ overlays: true });
    await ensureGrant(st, new ScriptedPrompter([{ decision: 'allow' }]), v1, {});
    const legacy = { ...st.get('acme.demo')! };
    delete legacy.provides; delete legacy.background;
    st.set(legacy);
    const v2 = { ...mf({ overlays: true, network: ['https://a.example'] }, '2.0.0'), contributes: { services: [decl] } } as ManifestV1;
    await ensureGrant(st, rec, v2, {}); // denied
    const v3 = { ...v2, version: '3.0.0' } as ManifestV1;
    await ensureGrant(st, rec, v3, {});
    check('G-denied-keeps-previous-provides-A5', seen.length === 2 && seen[0].reset === true && seen[1].reset === true && st.get('acme.demo')?.version === '3.0.0', JSON.stringify(seen.map(x => x.reset)));
    // background: new only when it was absent before
    const seenB: Parameters<PermissionPrompter['ask']>[0][] = [];
    const recB = { ask: async (r: Parameters<PermissionPrompter['ask']>[0]) => { seenB.push(r); return { decision: 'allow' as const }; } };
    const sb = newStore();
    await ensureGrant(sb, recB, { ...mf({ hotkeys: true }), background: true }, {});
    await ensureGrant(sb, recB, { ...mf({ hotkeys: true, ai: true }, '1.1.0'), background: true }, {});
    await ensureGrant(sb, recB, mf({ hotkeys: true, ai: true, overlays: true }, '1.2.0'), {});
    check('G-previous-background-recorded', seenB[1].previous?.background === true && seenB[1].background === true && seenB[2].previous?.background === true && seenB[2].background === false, JSON.stringify(seenB.map(x => [x.previous?.background, x.background])));
  }

  // G-on-change: fires once per changed record and per revoke of an existing one, saved or not; never for an equal record or an absent revoke
  {
    const rec = (v: string) => ({ pluginId: 'acme.on', version: v, granted: emptyGranted(), decidedAt: 'x' });
    const st = newStore();
    const seen: string[] = [];
    const kinds: string[] = [];
    st.onChange((id, kind) => { seen.push(id); kinds.push(kind); });
    st.set(rec('1.0.0'));
    check('G-on-change-new', seen.join() === 'acme.on', seen.join());
    st.set(rec('1.0.0'));
    check('G-on-change-equal', seen.length === 1);
    st.set(rec('2.0.0'));
    check('G-on-change-changed', seen.length === 2);
    st.revoke('nobody');
    check('G-on-change-revoke-absent', seen.length === 2);
    st.revoke('acme.on');
    check('G-on-change-revoke', seen.length === 3 && seen[2] === 'acme.on' && kinds.join() === 'set,set,revoke', kinds.join());
    // a failed write: the record is only in memory, nothing fires; the equal record next to the pending write fires nothing either
    const origWarn = console.warn; console.warn = () => {};
    let failWrite = true;
    const fw = new GrantStore(path.join(dir, 'onchange-w.json'), { write: (f: string, d: string) => { if (failWrite) throw new Error('disk full'); writeFileAtomic(f, d); }, readFileSync: (f: string, e: 'utf8') => fs.readFileSync(f, e) });
    fw.load();
    const seenW: string[] = [];
    fw.onChange(id => seenW.push(id));
    fw.set(rec('1.0.0'));
    fw.set(rec('1.0.0'));
    check('G-on-change-failed-save', seenW.length === 1, seenW.join()); // the grant stands in memory, so the vault must hear of it
    failWrite = false;
    fw.set(rec('2.0.0'));
    check('G-on-change-after-recovery', seenW.length === 2);
    // a read-only store (busy file): nothing fires
    const f = path.join(dir, 'onchange-ro.json');
    const s0 = newStoreAt(f); s0.set(rec('1.0.0'));
    const busyIo = { win32: true, sleep: () => {}, readFileSync: () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } };
    const ro = new GrantStore(f, busyIo); ro.load();
    const seenR: string[] = [];
    ro.onChange(id => seenR.push(id));
    ro.set(rec('1.0.0'));
    ro.set(rec('3.0.0'));
    ro.revoke('acme.on');
    ro.revoke('nobody');
    console.warn = origWarn;
    check('G-on-change-read-only', ro.readOnly && seenR.length === 3, seenR.join()); // two changes and one revoke of an existing record; the absent one is silent
  }

  // ---- Revoke one part, ask again on Allow -------------------------------------------------------------------------------------------
  {
    const full = (v = '1.0.0'): ManifestV1 => ({ ...mf({ characters: 'all', esi: ['a', 'b'], network: ['https://x.example'], logs: ['gamelogs'] }, v), background: true });
    const code = async (f: () => Promise<unknown>): Promise<string> => { try { await f(); return 'none'; } catch (e) { return (e as { code?: string }).code ?? 'error'; } };
    const grant = async (m: ManifestV1) => { const st = newStore(); await ensureGrant(st, new ScriptedPrompter([{ decision: 'allow' }]), m, {}); return st; };
    const ask = new ScriptedPrompter([{ decision: 'deny' }]);
    // GR-revoke-no-reprompt: the next ensureGrant asks nothing, and the record keeps `revoked`
    {
      const st = await grant(full());
      await revokeGrant(st, full(), 'esi');
      const g = await ensureGrant(st, ask, full(), {});
      check('GR-revoke-no-reprompt', g !== null && ask.calls === 0 && g.esi.length === 0 && JSON.stringify(st.get('acme.demo')?.revoked) === '["esi"]' && st.get('acme.demo')?.granted.esi.length === 0 && g.network.length === 1, JSON.stringify(st.get('acme.demo')));
      const f = path.join(dir, 'rv.json');
      const st2 = newStoreAt(f); await ensureGrant(st2, new ScriptedPrompter([{ decision: 'allow' }]), full(), {}); await revokeGrant(st2, full(), 'network');
      check('GR-revoke-persists', JSON.stringify(newStoreAt(f).get('acme.demo')?.revoked) === '["network"]');
      // a new version that asks for more of the revoked kind still does not ask for the revoked part by itself
      const g2 = await ensureGrant(st, ask, mf({ characters: 'all', esi: ['a', 'b', 'c'], network: ['https://x.example'], logs: ['gamelogs'] }, '1.1.0'), {});
      check('GR-revoke-new-version-silent', g2 !== null && ask.calls === 0 && g2.esi.length === 0);
    }
    // GR-revoke-characters-wipes: the wipe hook runs once; only __settings and the issued __overlays survive
    {
      const st = await grant(full());
      let wipes = 0;
      let data: Record<string, unknown> = { __settings: { a: 1 }, __overlays: [['issued-key', { x: 1 }], ['other-key', { x: 2 }]], secret: 'names' };
      const hooks: GrantHooks = {
        wipe: async prompted => {
          wipes++;
          await wipePlugin({ storage: () => ({ snapshot: () => data, replaceAll: d => { data = d; } }), issued: () => new Set(['issued-key']), clearPartition: async () => {}, notice: () => {} }, 'acme.demo', prompted);
        },
      };
      await revokeGrant(st, full(), 'characters', hooks);
      check('GR-revoke-characters-wipes', wipes === 1 && JSON.stringify(Object.keys(data).sort()) === '["__overlays","__settings"]' && JSON.stringify(data.__overlays) === '[["issued-key",{"x":1}]]'
        && st.get('acme.demo')?.granted.characters === 'none' && JSON.stringify(st.get('acme.demo')?.revoked) === '["characters"]', JSON.stringify(data));
      await revokeGrant(st, full(), 'characters', hooks);
      check('GR-revoke-characters-twice-no-wipe', wipes === 1);
      // a wipe that throws leaves the record as it was
      const st3 = await grant(full());
      const c = await code(() => revokeGrant(st3, full(), 'characters', { wipe: () => { throw new Error('disk'); } }));
      check('GR-revoke-wipe-fails-keeps', c === 'error' && st3.get('acme.demo')?.granted.characters === 'all' && st3.get('acme.demo')?.revoked === undefined);
      // The wipe itself tells the user when it fails (after the page was stopped), and still throws
      const failedFor: string[] = [];
      const wc = await code(() => wipePlugin({ storage: () => ({ snapshot: () => ({}), replaceAll: () => {} }), issued: () => new Set(), clearPartition: async () => { throw new Error('disk'); }, notice: () => {}, failed: p => { failedFor.push(p); } }, 'acme.demo', true));
      check('GR-wipe-failure-notice', wc === 'error' && failedFor.join() === 'acme.demo', `${wc} ${failedFor.join()}`);
    }
    // GR-revoke-other-no-wipe
    {
      const st = await grant(full());
      let wipes = 0;
      const hooks: GrantHooks = { wipe: () => { wipes++; } };
      for (const k of ['network', 'esi', 'gamelogs', 'background'] as const) await revokeGrant(st, full(), k, hooks);
      check('GR-revoke-other-no-wipe', wipes === 0 && JSON.stringify(st.get('acme.demo')?.revoked) === '["esi","network","gamelogs","background"]' && st.get('acme.demo')?.background === false && st.get('acme.demo')?.granted.logs.length === 0, JSON.stringify(st.get('acme.demo')?.revoked));
    }
    // GR-allow-asks-delta: the prompter sees exactly the revoked kind
    {
      const st = await grant(full());
      await revokeGrant(st, full(), 'esi'); await revokeGrant(st, full(), 'network');
      const seen: { delta: unknown; bg: boolean }[] = [];
      const pr: PermissionPrompter = { ask: async r => { seen.push({ delta: r.delta, bg: r.background }); return { decision: 'allow' }; } };
      const r = await allowGrant(st, pr, full(), {}, ['esi']);
      const d = seen[0]?.delta as ReturnType<typeof emptyGranted>;
      check('GR-allow-asks-delta', r === 'granted' && seen.length === 1 && d.esi.join() === 'a,b' && d.network.length === 0 && d.characters === 'none' && d.logs.length === 0,
        JSON.stringify(seen));
      check('GR-allow-grants-it', JSON.stringify(st.get('acme.demo')?.granted.esi) === '["a","b"]' && JSON.stringify(st.get('acme.demo')?.revoked) === '["network"]' && st.get('acme.demo')?.deniedVersion === undefined);
      // the revoked Background asks too: the prompt carries the background row, and the record runs in the background again
      const stb = await grant(full());
      await revokeGrant(stb, full(), 'background');
      const sb: boolean[] = [];
      const rb = await allowGrant(stb, { ask: async r => { sb.push(r.background && r.previous?.background === false); return { decision: 'allow' }; } }, full(), {}, ['background']);
      check('GR-allow-background', rb === 'granted' && sb.join() === 'true' && stb.get('acme.demo')?.background === true && stb.get('acme.demo')?.revoked === undefined);
      // RV-gameevents (API 1.2.0): a revoke stores the grant without gameEvents (the other parts stay) and records the kind; no wipe; a later start asks
      // nothing; Allow asks for exactly the families and brings them back. Characters play no part: it is input for every character.
      const fge = (v = '1.0.0'): ManifestV1 => mf({ gameEvents: ['combat', 'mining'], logs: [], network: ['https://x.example'] }, v);
      const stg = await grant(fge());
      let gwipes = 0;
      await revokeGrant(stg, fge(), 'gameEvents', { wipe: () => { gwipes++; } });
      const afterRevoke = stg.get('acme.demo');
      const quietG = new ScriptedPrompter([{ decision: 'deny' }]);
      const restart = await ensureGrant(stg, quietG, fge(), {});
      const seenG: Granted[] = [];
      const rg = await allowGrant(stg, { ask: async r => { seenG.push(r.delta); return { decision: 'allow' }; } }, fge(), {}, ['gameEvents']);
      // A plugin with gameEvents and no way out saw other players' names; when it can send data out afterwards, its stored data is cleared once.
      const wipesA5: string[] = [];
      const hooksA5: GrantHooks = { wipe: p => { wipesA5.push(String(p)); } };
      const stn = await grant(fge());                                    // gameEvents + a network host: nothing to clear yet
      await revokeGrant(stn, fge(), 'network', hooksA5);                 // Hosts revoked: it can no longer send out, it sees names again
      const rn = await allowGrant(stn, { ask: async () => ({ decision: 'allow' }) }, fge(), {}, ['network'], hooksA5);
      check('GR-allow-hosts-wipes-with-gameevents', rn === 'granted' && wipesA5.join() === 'true' && stn.get('acme.demo')?.granted.network.length === 1, wipesA5.join());
      const ste = await grant(mf({ gameEvents: ['mining'] }));            // gameEvents revoked, then an update adds a host
      await revokeGrant(ste, mf({ gameEvents: ['mining'] }), 'gameEvents', hooksA5);
      const up = await ensureGrant(ste, new ScriptedPrompter([{ decision: 'allow' }]), mf({ gameEvents: ['mining'], network: ['https://x.example'] }, '1.1.0'), {}, hooksA5);
      check('GR-gameevents-revoked-update-wipes', up !== null && up.network.length === 1 && up.gameEvents.length === 0 && wipesA5.join() === 'true,true', wipesA5.join());
      const stq = await grant(mf({ gameEvents: ['mining'], network: ['https://x.example'] }));   // a way out from the start: no wipe on a later update
      await ensureGrant(stq, new ScriptedPrompter([{ decision: 'allow' }]), mf({ gameEvents: ['mining', 'combat'], network: ['https://x.example'] }, '1.1.0'), {}, hooksA5);
      check('GR-gameevents-with-network-no-wipe', wipesA5.length === 2, wipesA5.join());
      // The permission reset across updates: v2 drops the kind, v3 opens a way out. What v1 stored may hold names, so v3 wipes; once wiped, v4 does not wipe again.
      for (const [name, first] of [['chatlogs', { logs: ['chatlogs'] }], ['gameEvents', { gameEvents: ['mining'] }], ['overlays', { overlays: true }]] as [string, PermissionsV1][]) {
        const wipes: string[] = [];
        const hooks: GrantHooks = { wipe: p => { wipes.push(String(p)); } };
        const yes = (): ScriptedPrompter => new ScriptedPrompter([{ decision: 'allow' }]);
        const stl = await grant(mf(first));
        await ensureGrant(stl, yes(), mf({}, '1.1.0'), {}, hooks);
        check(`GR-saw-names-kept-${name}`, stl.get('acme.demo')?.sawNames === true && wipes.length === 0, JSON.stringify(stl.get('acme.demo')));
        await ensureGrant(stl, yes(), mf({ network: ['https://x.example'] }, '1.2.0'), {}, hooks);
        check(`GR-saw-names-wipes-${name}`, wipes.length === 1 && stl.get('acme.demo')?.sawNames === undefined, wipes.join());
        await ensureGrant(stl, yes(), mf({ network: ['https://x.example', 'https://y.example'] }, '1.3.0'), {}, hooks);
        check(`GR-saw-names-once-${name}`, wipes.length === 1, wipes.join());
      }
      const sawFile = path.join(dir, 'saw-names.json');
      const stp = newStoreAt(sawFile);
      await ensureGrant(stp, new ScriptedPrompter([{ decision: 'allow' }]), mf({ logs: ['chatlogs'] }), {});
      await ensureGrant(stp, new ScriptedPrompter([{ decision: 'allow' }]), mf({}, '1.1.0'), {});
      check('GR-saw-names-survives-a-restart', newStoreAt(sawFile).get('acme.demo')?.sawNames === true, JSON.stringify(newStoreAt(sawFile).get('acme.demo')));
      check('RV-gameevents', afterRevoke?.granted.gameEvents.length === 0 && afterRevoke.granted.network.length === 1 && JSON.stringify(afterRevoke.revoked) === '["gameEvents"]' && gwipes === 0 &&
        restart !== null && quietG.calls === 0 && restart.gameEvents.length === 0 && rg === 'granted' && seenG.length === 1 && seenG[0].gameEvents.join() === 'combat,mining' && seenG[0].network.length === 0 &&
        stg.get('acme.demo')?.granted.gameEvents.join() === 'combat,mining' && stg.get('acme.demo')?.revoked === undefined, JSON.stringify([afterRevoke?.revoked, seenG]));
    }
    // GR-allow-deny-keeps-running: Deny puts the kind back (it never left), the record is the same, not disabled
    {
      const st = await grant(full());
      await revokeGrant(st, full(), 'network');
      const before = JSON.stringify(st.get('acme.demo'));
      const r = await allowGrant(st, new ScriptedPrompter([{ decision: 'deny' }]), full(), {}, ['network']);
      const after = st.get('acme.demo');
      check('GR-allow-deny-keeps-running', r === 'kept' && JSON.stringify(after) === before && after?.deniedVersion === undefined && JSON.stringify(after?.revoked) === '["network"]');
      const g = await ensureGrant(st, ask, full(), {});
      check('GR-allow-deny-still-silent', g !== null && g.network.length === 0);
      const c = await code(() => allowGrant(st, new DenyPrompter(), full(), {}, ['network']));
      check('GR-allow-unavailable-throws', c === 'unavailable' && JSON.stringify(st.get('acme.demo')?.revoked) === '["network"]');
    }
    // GR-revoke-undeclared: a kind the manifest does not declare is bad_params
    {
      const st = await grant(mf({ esi: ['a'], characters: 'selected' }));
      const m = mf({ esi: ['a'], characters: 'selected' });
      check('GR-revoke-undeclared', (await code(() => revokeGrant(st, m, 'network'))) === 'bad_params' && (await code(() => revokeGrant(st, m, 'ai'))) === 'bad_params'
        && (await code(() => revokeGrant(st, m, 'background'))) === 'bad_params' && (await code(() => revokeGrant(st, m, 'x' as never))) === 'bad_params' && st.get('acme.demo')?.revoked === undefined);
    }
    // GR-legacy-record: a record without `revoked` reads as none
    {
      const f = path.join(dir, 'legacy.json');
      const st = newStoreAt(f); await ensureGrant(st, new ScriptedPrompter([{ decision: 'allow' }]), full(), {});
      const raw = JSON.parse(fs.readFileSync(f, 'utf8')) as { plugins: Record<string, Record<string, unknown>> };
      check('GR-legacy-record: none written', raw.plugins['acme.demo'].revoked === undefined);
      raw.plugins['acme.demo'].revoked = ['esi', 'nope', 7];
      fs.writeFileSync(f, JSON.stringify(raw));
      check('GR-legacy-record: unknown kinds are dropped', JSON.stringify(newStoreAt(f).get('acme.demo')?.revoked) === '["esi"]');
      raw.plugins['acme.demo'].revoked = 'esi';
      fs.writeFileSync(f, JSON.stringify(raw));
      check('GR-legacy-record: a malformed field makes no record', newStoreAt(f).get('acme.demo') === undefined);
      delete raw.plugins['acme.demo'].revoked;
      fs.writeFileSync(f, JSON.stringify(raw));
      const g = await ensureGrant(newStoreAt(f), ask, full(), {});
      check('GR-legacy-record', g !== null && g.esi.length === 2 && ask.calls === 0);
    }

    // ---- a revoke the permissions file cannot keep is refused before anything changes ----------------------------------------
    // Each case revokes Characters (the teardown and the wipe), then kinds with no wipe; every one must reject `unavailable` with the not-saved mark.
    const KINDS = ['characters', 'esi', 'background'] as const;
    const tryAll = async (st: GrantStore, hooks: GrantHooks): Promise<string> => {
      const out: string[] = [];
      for (const k of KINDS) { let err: unknown; try { await revokeGrant(st, full(), k, hooks); } catch (e) { err = e; } out.push(`${k}:${(err as { code?: string } | undefined)?.code ?? 'none'}:${isNotSaved(err)}`); }
      return out.join();
    };
    const REFUSED = KINDS.map(k => `${k}:unavailable:true`).join();
    const tracked = () => { const steps: string[] = []; return { steps, hooks: { beforeWipe: () => { steps.push('teardown'); }, wipe: () => { steps.push('wipe'); } } as GrantHooks }; };
    // GR-revoke-busy-refused: grants.json busy for the whole read at start (read-only this session): refused, nothing torn down or wiped, the
    // record in memory and the file unchanged, no listener told; once the file can be read again, the refused change is not what gets written
    {
      const f = path.join(dir, 'rv-busy.json');
      await ensureGrant(newStoreAt(f), new ScriptedPrompter([{ decision: 'allow' }]), full(), {});
      const disk = fs.readFileSync(f, 'utf8');
      let busy = true;
      const io = { win32: true, sleep: () => {}, readFileSync: (file: string, enc: 'utf8') => { if (busy) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return fs.readFileSync(file, enc); } };
      const origWarn = console.warn; console.warn = () => {};
      const st = new GrantStore(f, io); st.load();
      await ensureGrant(st, new ScriptedPrompter([{ decision: 'allow' }]), full(), {}); // nothing read: the start asks again, the answer stays in memory
      const mem = JSON.stringify(st.get('acme.demo'));
      const heard: string[] = [];
      st.onChange((_id, k) => heard.push(k));
      const t = tracked();
      const res = await tryAll(st, t.hooks);
      const stillReadOnly = st.readOnly, diskNow = fs.readFileSync(f, 'utf8'), memNow = JSON.stringify(st.get('acme.demo')); // before the save below merges the file in
      busy = false;
      const wrote = st.save();
      console.warn = origWarn;
      const back = newStoreAt(f).get('acme.demo');
      check('GR-revoke-busy-refused', res === REFUSED && t.steps.length === 0 && heard.length === 0 && memNow === mem && stillReadOnly && diskNow === disk,
        `${res} steps=${t.steps.join()} heard=${heard.join()} ro=${stillReadOnly} same=${diskNow === disk}`);
      check('GR-revoke-busy-refused: the refused change never reaches the disk later', wrote && back !== undefined && back.revoked === undefined && back.granted.characters === 'all' && back.granted.esi.length === 2, JSON.stringify(back));
    }
    // GR-revoke-readonly-merge-fails: busy at start, then the file reads again but the write fails: refused, and the store goes back to read-only with
    // the session's records, so the next save still merges the file (another plugin's record on disk is kept)
    {
      const f = path.join(dir, 'rv-romerge.json');
      const s0 = newStoreAt(f);
      await ensureGrant(s0, new ScriptedPrompter([{ decision: 'allow' }]), full(), {});
      s0.set({ pluginId: 'acme.other', version: '1.0.0', granted: emptyGranted(), decidedAt: 'x' });
      let busy = true, fail = false;
      const st = new GrantStore(f, { win32: true, sleep: () => {}, readFileSync: (file, enc) => { if (busy) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return fs.readFileSync(file, enc); },
        write: (file, data) => { if (fail) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); writeFileAtomic(file, data); } });
      const origWarn = console.warn; console.warn = () => {};
      st.load();
      await ensureGrant(st, new ScriptedPrompter([{ decision: 'allow' }]), full(), {});
      const mem = JSON.stringify(st.get('acme.demo'));
      busy = false; fail = true;
      let err: unknown;
      try { await revokeGrant(st, full(), 'esi'); } catch (e) { err = e; }
      const ro = st.readOnly, memNow = JSON.stringify(st.get('acme.demo')), other = st.get('acme.other');
      fail = false;
      const wrote = st.save();
      console.warn = origWarn;
      const back = newStoreAt(f);
      check('GR-revoke-readonly-merge-fails', isNotSaved(err) && ro && memNow === mem && other === undefined && wrote && back.get('acme.other') !== undefined && back.get('acme.demo')?.revoked === undefined,
        `${isNotSaved(err)} ro=${ro} same=${memNow === mem} other-on-disk=${back.get('acme.other') !== undefined}`);
    }
    // GR-revoke-write-fails-refused: a write that throws (disk full) refuses the revoke before the teardown and the wipe; the store is as it was
    {
      const f = path.join(dir, 'rv-wfail.json');
      let fail = false;
      const st = new GrantStore(f, { readFileSync: (file, enc) => fs.readFileSync(file, enc), write: (file, data) => { if (fail) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); writeFileAtomic(file, data); } });
      st.load();
      await ensureGrant(st, new ScriptedPrompter([{ decision: 'allow' }]), full(), {});
      const disk = fs.readFileSync(f, 'utf8'), mem = JSON.stringify(st.get('acme.demo'));
      const heard: string[] = [];
      st.onChange((_id, k) => heard.push(k));
      const t = tracked();
      fail = true;
      const origWarn = console.warn; console.warn = () => {};
      const res = await tryAll(st, t.hooks);
      console.warn = origWarn;
      const diskNow = fs.readFileSync(f, 'utf8');
      fail = false;
      check('GR-revoke-write-fails-refused', res === REFUSED && t.steps.length === 0 && heard.length === 0 && JSON.stringify(st.get('acme.demo')) === mem && diskNow === disk,
        `${res} steps=${t.steps.join()} heard=${heard.join()} same=${diskNow === disk}`);
      st.save();
      const back = newStoreAt(f).get('acme.demo');
      check('GR-revoke-write-fails-refused: nothing of it waits for the disk', back?.revoked === undefined && back?.granted.characters === 'all', JSON.stringify(back));
      await revokeGrant(st, full(), 'esi', t.hooks);
      check('GR-revoke-write-fails-refused: a revoke that can be written then goes through', JSON.stringify(newStoreAt(f).get('acme.demo')?.revoked) === '["esi"]' && heard.join() === 'set');
    }
    // GR-revoke-write-fails-after-wipe: the disk fills while the wipe runs: the change is still refused and the record left as it was (the registry
    // starts the torn-down plugin again under it)
    {
      const f = path.join(dir, 'rv-wlate.json');
      let fail = false;
      const st = new GrantStore(f, { readFileSync: (file, enc) => fs.readFileSync(file, enc), write: (file, data) => { if (fail) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); writeFileAtomic(file, data); } });
      st.load();
      await ensureGrant(st, new ScriptedPrompter([{ decision: 'allow' }]), full(), {});
      const disk = fs.readFileSync(f, 'utf8'), mem = JSON.stringify(st.get('acme.demo'));
      const steps: string[] = [];
      let err: unknown;
      const origWarn = console.warn; console.warn = () => {};
      try { await revokeGrant(st, full(), 'characters', { beforeWipe: () => { steps.push('teardown'); }, wipe: () => { steps.push('wipe'); fail = true; } }); } catch (e) { err = e; }
      console.warn = origWarn;
      check('GR-revoke-write-fails-after-wipe', isNotSaved(err) && (err as { code?: string }).code === 'unavailable' && steps.join() === 'teardown,wipe' && JSON.stringify(st.get('acme.demo')) === mem && fs.readFileSync(f, 'utf8') === disk,
        `${String((err as { code?: string } | undefined)?.code)} ${steps.join()}`);
    }
    // A grant change that takes characters away makes cynod forget their cached ESI answers (the id is the grant record's, the registry's)
    {
      const st = await grant(full());
      const sent: [string, unknown][] = [];
      forgetOnGrantChange(st, async (m, p) => { sent.push([m, p]); return true; });
      await revokeGrant(st, full(), 'network');
      await revokeGrant(st, full(), 'background');
      const before = sent.length;
      await revokeGrant(st, full(), 'characters');
      await new Promise<void>(r => setImmediate(r));
      check('GR-revoke-characters-forgets-esi: a Characters revoke sends esi.forget for every character in the partition (mode characters: public answers stay), once; other revokes send nothing',
        before === 0 && JSON.stringify(sent) === JSON.stringify([['esi.forget', { pluginId: 'acme.demo', mode: 'characters' }]]), JSON.stringify(sent));
      st.revoke('acme.demo');
      check('GR-revoke-characters-forgets-esi: a deleted record (an uninstall) is left to the uninstall', sent.length === 1, JSON.stringify(sent));
    }
    {
      const st = newStore();
      await ensureGrant(st, new ScriptedPrompter([{ decision: 'allow', selected: [11, 22] }]), mf({ characters: 'selected' }), {});
      const sent: [string, unknown][] = [];
      forgetOnGrantChange(st, async (m, p) => { sent.push([m, p]); return true; });
      // an update asks for more and the user keeps only 22 in the picker
      await ensureGrant(st, new ScriptedPrompter([{ decision: 'allow', selected: [22] }]), mf({ characters: 'selected', esi: ['x'] }, '2.0.0'), {});
      await new Promise<void>(r => setImmediate(r));
      check('GR-selected-lost-forgets-esi: a selection that loses a character forgets only that character in the plugin\'s partition',
        st.get('acme.demo')?.granted.selected.join() === '22' && JSON.stringify(sent) === JSON.stringify([['esi.forget', { pluginId: 'acme.demo', characterIds: [11] }]]), JSON.stringify(sent));
      await revokeGrant(st, mf({ characters: 'selected', esi: ['x'] }, '2.0.0'), 'characters');
      await new Promise<void>(r => setImmediate(r));
      check('GR-revoke-characters-forgets-esi: a Characters revoke of selected characters forgets every character in the partition too', JSON.stringify(sent.slice(1)) === JSON.stringify([['esi.forget', { pluginId: 'acme.demo', mode: 'characters' }]]), JSON.stringify(sent));
      // a failing call is logged by its code, never thrown at the store
      const failing = newStore();
      await ensureGrant(failing, new ScriptedPrompter([{ decision: 'allow' }]), full(), {});
      forgetOnGrantChange(failing, async () => { throw { code: 'sidecar_down', message: 'cynod is not running' }; });
      const warned: unknown[][] = [];
      const w = console.warn; console.warn = (...a: unknown[]) => { warned.push(a); };
      let err: unknown;
      try { await revokeGrant(failing, full(), 'characters'); await new Promise<void>(r => setImmediate(r)); } catch (e) { err = e; } finally { console.warn = w; }
      check('GR-revoke-characters-forgets-esi: a failing esi.forget is logged by its code and the revoke stands', err === undefined && failing.get('acme.demo')?.granted.characters === 'none'
        && JSON.stringify(warned) === JSON.stringify([['ESI_FORGET_FAILED', 'sidecar_down']]), JSON.stringify(warned));
    }
    const flush = async () => { for (let i = 0; i < 5; i++) await new Promise<void>(r => setImmediate(r)); };
    const quiet = async <T>(f: () => Promise<T>): Promise<[T, unknown[][]]> => {
      const warned: unknown[][] = []; const w = console.warn; console.warn = (...a: unknown[]) => { warned.push(a); };
      try { return [await f(), warned]; } finally { console.warn = w; }
    };
    const FORGET_CHARS = JSON.stringify(['esi.forget', { pluginId: 'acme.demo', mode: 'characters' }]);
    // GR-all-to-selected-forgets-esi: a plugin that saw every character and is narrowed in a permission prompt forgets every character in its
    // partition (the host does not know which ones it read); its public answers stay
    {
      const st = await grant(full());
      const sent: [string, unknown][] = [];
      forgetOnGrantChange(st, async (m, p) => { sent.push([m, p]); return true; });
      const more = { ...mf({ characters: 'all', esi: ['a', 'b', 'c'], network: ['https://x.example'], logs: ['gamelogs'] }, '2.0.0'), background: true };
      await ensureGrant(st, new ScriptedPrompter([{ decision: 'allow', selected: [22] }]), more, {});
      await flush();
      check('GR-all-to-selected-forgets-esi: all -> selected in a prompt forgets every character in the partition, once',
        st.get('acme.demo')?.granted.characters === 'selected' && JSON.stringify(sent) === `[${FORGET_CHARS}]`, JSON.stringify(sent));
    }
    // GR-update-to-none-forgets-esi: an update whose manifest asks for no characters forgets every character in the partition (from all, and from selected)
    for (const from of ['all', 'selected'] as const) {
      const st = newStore();
      const was = (v: string) => ({ ...mf({ characters: from, esi: ['a'] }, v), background: true });
      await ensureGrant(st, new ScriptedPrompter([{ decision: 'allow', ...(from === 'selected' ? { selected: [11] } : {}) }]), was('1.0.0'), {});
      const sent: [string, unknown][] = [];
      forgetOnGrantChange(st, async (m, p) => { sent.push([m, p]); return true; });
      const ask = new ScriptedPrompter([]);
      await ensureGrant(st, ask, { ...mf({ esi: ['a'] }, '2.0.0'), background: true }, {});
      await flush();
      check(`GR-update-to-none-forgets-esi: an update to characters 'none' (from ${from}) forgets every character in the partition, without a prompt`,
        ask.calls === 0 && st.get('acme.demo')?.granted.characters === 'none' && JSON.stringify(sent) === `[${FORGET_CHARS}]`, JSON.stringify(sent));
    }
    // GR-forget-retry-on-restart: a failed grant-change forget is sent again when cynod (re)starts, until it succeeds
    {
      const st = await grant(full());
      const events = new EventEmitter();
      let down = true;
      const sent: [string, unknown][] = [];
      const call: EsiCall = async (m, p) => { sent.push([m, p]); if (down) throw { code: 'sidecar_down', message: 'cynod is not running' }; return true; };
      const [, warned] = await quiet(async () => {
        wireEsiCache(st, call, events);
        await revokeGrant(st, full(), 'characters'); await flush();
        events.emit('cynod.started'); await flush(); // still down: kept
        down = false;
        events.emit('cynod.started'); await flush(); // sent, succeeds
        events.emit('cynod.started'); await flush(); // nothing left
      });
      check('GR-forget-retry-on-restart: a failed esi.forget is resent at each cynod start until it succeeds, then never again',
        JSON.stringify(sent) === `[${FORGET_CHARS},${FORGET_CHARS},${FORGET_CHARS}]` && JSON.stringify(warned) === JSON.stringify([['ESI_FORGET_FAILED', 'sidecar_down'], ['ESI_FORGET_FAILED', 'sidecar_down']]),
        JSON.stringify({ sent, warned }));
    }
    // GR-forget-retry-characters: failed forgets of some characters are merged and resent together; a whole-partition one covers them
    {
      const st = newStore();
      await ensureGrant(st, new ScriptedPrompter([{ decision: 'allow', selected: [11, 22, 33] }]), mf({ characters: 'selected' }), {});
      const events = new EventEmitter();
      let down = true;
      const sent: [string, unknown][] = [];
      const call: EsiCall = async (m, p) => { sent.push([m, p]); if (down) throw { code: 'timeout', message: 'x' }; return true; };
      await quiet(async () => {
        wireEsiCache(st, call, events);
        await ensureGrant(st, new ScriptedPrompter([{ decision: 'allow', selected: [22, 33] }]), mf({ characters: 'selected', esi: ['x'] }, '2.0.0'), {});
        await ensureGrant(st, new ScriptedPrompter([{ decision: 'allow', selected: [33] }]), mf({ characters: 'selected', esi: ['x', 'y'] }, '3.0.0'), {});
        await flush();
        down = false; sent.length = 0;
        events.emit('cynod.started'); await flush();
      });
      check('GR-forget-retry-characters: two failed character forgets are resent as one, with both characters',
        JSON.stringify(sent) === JSON.stringify([['esi.forget', { pluginId: 'acme.demo', characterIds: [11, 22] }]]), JSON.stringify(sent));
      const q = new EsiForgets(async () => { throw { code: 'sidecar_down', message: 'x' }; }, { plugins: 2, characters: 3 });
      await quiet(async () => {
        await q.forget('p.a', [1]); await q.forget('p.a', [2, 1]);
        const two = JSON.stringify(q.pending());
        await q.forget('p.b', [5]); await q.forget('p.b'); await q.forget('p.b', [6]); await q.forget('p.b', 'characters'); // a whole-partition forget covers later ones
        await q.forget('p.a', [3, 4]); // over the character bound: every character
        const bounded = JSON.stringify(q.pending());
        await q.forget('p.a', [7]); // every character covers later characters
        const covered = JSON.stringify(q.pending());
        await q.forget('p.c', [9]); // over the plugin bound: the oldest goes
        await q.retry(); // still failing: kept
        check('GR-forget-retry-bounded: characters merge; past the bound every character, a whole-partition forget covers the rest; at most N plugins, oldest dropped; a failed retry keeps them',
          two === JSON.stringify({ 'p.a': [1, 2] }) && bounded === JSON.stringify({ 'p.b': 'all', 'p.a': 'characters' }) && covered === JSON.stringify({ 'p.b': 'all', 'p.a': 'characters' })
            && JSON.stringify(q.pending()) === JSON.stringify({ 'p.a': 'characters', 'p.c': [9] }),
          `${two} ${bounded} ${covered} ${JSON.stringify(q.pending())}`);
      });
    }
    // GR-first-scan-sweep: after the first scan, keepPartitions with the registered plugins and esi.forget of every character for each registered
    // plugin whose grant has no characters (a revoke or narrowing whose forget failed before a restart); a failed sweep forget is retried at the
    // next cynod start
    {
      const st = newStore();
      const g = (characters: 'none' | 'all' | 'selected') => ({ ...emptyGranted(), characters, selected: characters === 'selected' ? [1] : [] });
      for (const [id, c] of [['p.none', 'none'], ['p.all', 'all'], ['p.sel', 'selected'], ['p.unreg', 'none']] as const) st.set({ pluginId: id, version: '1.0.0', granted: g(c), decidedAt: '2026-10-26T00:00:00Z' });
      const events = new EventEmitter();
      let fail = new Set(['p.none']);
      const sent: [string, unknown][] = [];
      const call: EsiCall = async (m, p) => { sent.push([m, p]); if (fail.has((p as { pluginId?: string }).pluginId ?? '')) throw { code: 'timeout', message: 'x' }; return true; };
      await quiet(async () => {
        const w = wireEsiCache(st, call, events);
        await w.onFirstScan(['p.none', 'p.all', 'p.sel']);
        await flush();
      });
      const first = JSON.stringify(sent);
      fail = new Set(); sent.length = 0;
      events.emit('cynod.started'); await flush();
      check('GR-first-scan-sweep: keepPartitions with the registered ids, esi.forget of every character for each registered plugin without characters only',
        first === JSON.stringify([['esi.keepPartitions', { pluginIds: ['p.none', 'p.all', 'p.sel'] }], ['esi.forget', { pluginId: 'p.none', mode: 'characters' }]]), first);
      check('GR-first-scan-sweep: a failed sweep forget is resent at the next cynod start', JSON.stringify(sent) === JSON.stringify([['esi.forget', { pluginId: 'p.none', mode: 'characters' }]]), JSON.stringify(sent));
    }
    // A fake cynod cache that applies esi.forget as cynod does: plugin id -> cached scopes ('' public, 'character:<id>').
    const fakeCache = (seed: Record<string, string[]>) => {
      const cache = new Map(Object.entries(seed).map(([id, scopes]) => [id, new Set(scopes)]));
      const call: EsiCall = async (m, p) => {
        if (m === 'esi.keepPartitions') { const keep = (p as { pluginIds: string[] }).pluginIds; for (const id of [...cache.keys()]) if (!keep.includes(id)) cache.delete(id); return true; }
        const { pluginId, characterIds, mode } = p as { pluginId: string; characterIds?: number[]; mode?: string };
        const s = cache.get(pluginId);
        if (!s) return true;
        if (mode === 'characters') { for (const x of [...s]) if (x.startsWith('character:')) s.delete(x); }
        else if (characterIds) { for (const id of characterIds) s.delete(`character:${id}`); }
        else cache.delete(pluginId);
        return true;
      };
      return { call, scopes: (id: string) => [...(cache.get(id) ?? [])].sort() };
    };
    // GR-sweep-keeps-public: a plugin without characters keeps its public ESI answers across the start sweep and across a Characters revoke;
    // its character answers (left by a forget that failed before a restart) go
    {
      const st = newStore();
      st.set({ pluginId: 'p.public', version: '1.0.0', granted: { ...emptyGranted(), characters: 'none' }, decidedAt: '2026-10-26T00:00:00Z' });
      const c = fakeCache({ 'p.public': ['', 'character:11'] });
      await wireEsiCache(st, c.call, new EventEmitter()).onFirstScan(['p.public']);
      await wireEsiCache(st, c.call, new EventEmitter()).onFirstScan(['p.public']); // the next start
      check('GR-sweep-keeps-public: the start sweep keeps a public-only plugin\'s public answers, at every start; a character answer goes',
        JSON.stringify(c.scopes('p.public')) === JSON.stringify(['']), JSON.stringify(c.scopes('p.public')));
      const rv = await grant(full());
      const rc = fakeCache({ 'acme.demo': ['', 'character:11', 'character:22'] });
      forgetOnGrantChange(rv, rc.call);
      await revokeGrant(rv, full(), 'characters'); await flush();
      check('GR-sweep-keeps-public: a revoke to characters none keeps the public answers and drops every character\'s',
        JSON.stringify(rc.scopes('acme.demo')) === JSON.stringify(['']), JSON.stringify(rc.scopes('acme.demo')));
    }
    // GR-forget-covered: a forget that succeeds clears what waits for a retry of that plugin as far as it covers it, never further
    {
      const ok: EsiCall = async () => true;
      const fail: EsiCall = async () => { throw { code: 'sidecar_down', message: 'x' }; };
      let call: EsiCall = fail;
      const q = new EsiForgets((m, p) => call(m, p));
      const steps: string[] = [];
      await quiet(async () => {
        const at = () => steps.push(JSON.stringify(q.pending()));
        await q.forget('p.a'); call = ok;
        await q.forget('p.a', 'characters'); at(); // 'all' still needed
        await q.forget('p.a', [11]); at();
        await q.forget('p.a'); at(); // covered
        call = fail; await q.forget('p.b', [11, 22]); call = ok;
        await q.forget('p.b', [11]); at(); // only 11 went
        await q.forget('p.b', 'characters'); at(); // covered
        call = fail; await q.forget('p.c', 'characters'); call = ok;
        await q.forget('p.c', [5]); at(); // a list does not cover every character
        await q.send('p.c', 'all'); at(); // the uninstall's forget covers it
        call = fail; await q.forget('p.d', [1]);
        await q.send('p.d', 'all').catch(() => {}); at(); // a failed uninstall forget leaves the entry as it was
      });
      check('GR-forget-covered: a successful forget clears the pending entry exactly as far as it covers it (never a still-needed whole partition)',
        steps.join(' ') === ['{"p.a":"all"}', '{"p.a":"all"}', '{}', '{"p.b":[22]}', '{}', '{"p.c":"characters"}', '{}', '{"p.d":[1]}'].join(' '), steps.join(' '));
      // a failure kept while a forget of the same plugin is in flight is not cleared by that forget's answer
      let answer!: () => void;
      const late = new EsiForgets(async (_m, p) => {
        if ((p as { characterIds?: number[] }).characterIds) throw { code: 'sidecar_down', message: 'x' };
        await new Promise<void>(r => { answer = r; }); return true;
      });
      const pend = await quiet(async () => {
        const inFlight = late.forget('p.a');
        await flush();
        await late.forget('p.a', [7]); // fails after the whole-partition forget was sent
        answer(); await inFlight;
        return JSON.stringify(late.pending());
      });
      check('GR-forget-covered: an entry kept after a forget was sent stays when that forget succeeds', pend[0] === '{"p.a":[7]}', pend[0]);
    }
    // GR-forget-retry-later: a forget that times out (cynod still starting, or a slow disk) is sent again after a short delay, a bounded number
    // of times in a row; a success or a cynod start resets the count; a forget that fails because cynod is down waits for the next start
    {
      const timers: { fn: () => void; ms: number }[] = [];
      const timing = {
        setTimer: (fn: () => void, ms: number) => { const t = { fn, ms }; timers.push(t); return t; },
        clearTimer: (t: unknown) => { const i = timers.indexOf(t as { fn: () => void; ms: number }); if (i >= 0) timers.splice(i, 1); },
        delayMs: 7_000, rounds: 2,
      };
      const fire = async () => { const t = timers.shift(); t?.fn(); await flush(); };
      let code: string | null = 'timeout';
      const sent: string[] = [];
      const call: EsiCall = async (m, p) => { if (m !== 'esi.forget') return true; sent.push((p as { pluginId: string }).pluginId); if (code) throw { code, message: 'x' }; return true; };
      const st = newStore();
      st.set({ pluginId: 'p.none', version: '1.0.0', granted: { ...emptyGranted(), characters: 'none' }, decidedAt: '2026-10-26T00:00:00Z' });
      const events = new EventEmitter();
      const log: string[] = [];
      await quiet(async () => {
        const w = wireEsiCache(st, call, events, timing);
        await w.onFirstScan(['p.none']); await flush(); // times out: one delayed retry is due
        log.push(`${timers.length}:${timers[0]?.ms}`);
        await fire(); log.push(`${timers.length}`); // times out again: the second and last round
        await fire(); log.push(`${timers.length}`); // the bound: no third
        events.emit('cynod.started'); await flush(); log.push(`${timers.length}`); // a start resets the count
        await fire(); log.push(`${timers.length}`); // the second round again
        code = null; await fire(); log.push(`${timers.length}:${JSON.stringify(w.forgets.pending())}`); // succeeds: the count starts again
        code = 'sidecar_down'; await w.forgets.forget('p.x'); log.push(`${timers.length}`); // down: waits for the next start
        code = 'timeout'; await w.forgets.forget('p.y'); log.push(`${timers.length}`); // a round is due again after the success
        code = null; events.emit('cynod.started'); await flush(); log.push(`${timers.length}:${JSON.stringify(w.forgets.pending())}`); // the start's own round replaces the delayed one
      });
      check('GR-forget-retry-later: a timed-out forget is resent after a short delay, at most N rounds in a row; a start resets the count; sidecar_down waits for a start',
        log.join(' ') === '1:7000 1 0 1 1 0:{} 0 1 0:{}' && sent.slice(0, 6).join() === 'p.none,p.none,p.none,p.none,p.none,p.none', `${log.join(' ')} | ${sent.join()}`);
    }
  }

  // Decided 2026-10-31: a bundled plugin that asks to run in the background has it pre-granted, no question; a non-bundled one is still asked.
  {
    const bg = (): ManifestV1 => ({ ...mf({}), background: true });
    const asks = (): { n: number; p: PermissionPrompter } => { const o = { n: 0, p: null as unknown as PermissionPrompter }; o.p = { ask: async () => { o.n++; return { decision: 'deny' as const }; } }; return o; };   // a Deny, to prove it is never reached
    // fresh profile
    let a = asks(); let st = newStore();
    const g1 = await ensureGrant(st, a.p, bg(), {}, undefined, { source: 'bundled' });
    check('G-bundled-bg-fresh: no question, granted, recorded as running in the background', a.n === 0 && g1 !== null && st.get('acme.demo')?.background === true && st.get('acme.demo')?.deniedVersion === undefined, `asks ${a.n}`);
    // existing profile: a record written by a current build with background:false
    a = asks(); st = newStore();
    st.set({ pluginId: 'acme.demo', version: '1.0.0', granted: emptyGranted(), decidedAt: 'x', provides: false, background: false });
    const g2 = await ensureGrant(st, a.p, bg(), {}, undefined, { source: 'bundled' });
    check('G-bundled-bg-stored-false: an old record with background:false does not prompt, and now runs in the background', a.n === 0 && g2 !== null && st.get('acme.demo')?.background === true, `asks ${a.n}`);
    // non-bundled: still asked (fresh, manual and market), and a Deny is recorded
    for (const source of ['manual', 'market', undefined] as const) {
      a = asks(); st = newStore();
      const g = await ensureGrant(st, a.p, bg(), {}, undefined, source === undefined ? {} : { source });
      check(`G-nonbundled-bg-asks (${source}): the question is asked and a Deny keeps it off`, a.n === 1 && g === null && st.get('acme.demo')?.deniedVersion === '1.0.0', `asks ${a.n}`);
    }
    // reviewNeeded for an update (never bundled) is unchanged
    st = newStore();
    check('G-nonbundled-bg-review: reviewNeeded still says yes for a new background', reviewNeeded(st, bg(), {}) === true);
    // revoke in Privacy, then restart: not asked again, stays revoked (the host keeps the plugin parkable), bgKept false
    a = asks(); st = newStore();
    await ensureGrant(st, a.p, bg(), {}, undefined, { source: 'bundled' });
    await revokeGrant(st, bg(), 'background');
    check('G-bundled-bg-revoke: the record says revoked and not running in the background', st.get('acme.demo')?.background === false && st.get('acme.demo')?.revoked?.includes('background') === true);
    const g3 = await ensureGrant(st, a.p, bg(), {}, undefined, { source: 'bundled' });   // a restart
    check('G-bundled-bg-revoke-restart: no question after the revoke, the revoke is kept, the plugin is still granted', a.n === 0 && g3 !== null && st.get('acme.demo')?.background === false && st.get('acme.demo')?.revoked?.includes('background') === true, `asks ${a.n}`);
    // and the Privacy toggle back on works
    const allow = { ask: async () => ({ decision: 'allow' as const }) };
    const r = await allowGrant(st, allow, bg(), {}, ['background']);
    check('G-bundled-bg-toggle-back: allowing Background again records it', r === 'granted' && st.get('acme.demo')?.background === true && st.get('acme.demo')?.revoked === undefined);
    // a revoke survives an app update (a version bump of the bundled plugin)
    const bg2 = (v: string): ManifestV1 => ({ ...mf({}, v), background: true });
    a = asks(); st = newStore();
    await ensureGrant(st, a.p, bg2('1.0.0'), {}, undefined, { source: 'bundled' });
    await revokeGrant(st, bg2('1.0.0'), 'background');
    const g4 = await ensureGrant(st, a.p, bg2('1.0.1'), {}, undefined, { source: 'bundled' });
    check('G-bundled-bg-revoke-kept-over-update: 1.0.1 is not asked, the revoke and background:false stay', a.n === 0 && g4 !== null && st.get('acme.demo')?.version === '1.0.1' && st.get('acme.demo')?.background === false && st.get('acme.demo')?.revoked?.includes('background') === true, `asks ${a.n}`);
    // Pinned: a recorded Deny (same version) of a bundled plugin's Background can only come from an unmerged build; the silent path overrides it (platform-notes)
    a = asks(); st = newStore();
    st.set({ pluginId: 'acme.demo', version: '1.0.0', granted: emptyGranted(), deniedVersion: '1.0.0', decidedAt: 'x', provides: false, background: false });
    const g5 = await ensureGrant(st, a.p, bg(), {}, undefined, { source: 'bundled' });
    check('G-bundled-bg-old-deny-overridden: a recorded Deny of the same version leads to no prompt and background true', a.n === 0 && g5 !== null && st.get('acme.demo')?.background === true && st.get('acme.demo')?.deniedVersion === undefined, `asks ${a.n}`);
    // and a non-bundled copy of the same record keeps its Deny
    a = asks(); st = newStore();
    st.set({ pluginId: 'acme.demo', version: '1.0.0', granted: emptyGranted(), deniedVersion: '1.0.0', decidedAt: 'x', provides: false, background: false });
    const g6 = await ensureGrant(st, a.p, bg(), {}, undefined, { source: 'manual' });
    check('G-nonbundled-bg-deny-kept: the same record with a manual source stays denied, not asked again', a.n === 0 && g6 === null && st.get('acme.demo')?.deniedVersion === '1.0.0', `asks ${a.n}`);
  }

  // Decided 2026-11-06 (docs/platform-notes.md "A Deny of a new kind keeps a bundled plugin running"): in the update prompt
  // of a bundled plugin, a Deny of a kind the old grant did not hold at all keeps the plugin running and leaves that kind revoked. A widening of a held kind, anything
  // new that is not a revocable kind, an install and a non-bundled plugin keep today's Deny (the version is recorded as denied and the plugin stays off).
  {
    const V = '0.0.1'; // a bundled plugin keeps its version across manifest changes
    const ID = 'acme.demo';
    type Asked = Parameters<PermissionPrompter['ask']>[0];
    const asks = (decision: 'allow' | 'deny' = 'deny'): { n: number; last?: Asked; p: PermissionPrompter } => {
      const o: { n: number; last?: Asked; p: PermissionPrompter } = { n: 0, p: null as unknown as PermissionPrompter };
      o.p = { ask: async req => { o.n++; o.last = req; return { decision }; } };
      return o;
    };
    const B = { source: 'bundled' as const };
    // The old grant: what the plugin ran with before the update.
    const seeded = async (old: PermissionsV1): Promise<GrantStore> => { const st = newStore(); await ensureGrant(st, asks('allow').p, mf(old, V), {}, undefined, B); return st; };

    // A brand-new kind (Characters), nothing else new: the plugin keeps running, Characters is revoked, the version is not denied.
    let st = await seeded({ windows: true });
    let a = asks();
    const g1 = await ensureGrant(st, a.p, mf({ windows: true, characters: 'all' }, V), {}, undefined, B);
    let r = st.get(ID);
    check('G-bundled-newkind-deny-runs: Deny keeps the plugin running, Characters revoked and not granted, no denied version',
      a.n === 1 && g1 !== null && g1.characters === 'none' && g1.flags.windows && r?.deniedVersion === undefined && same(r?.revoked, ['characters']) && r?.granted.characters === 'none', J(r));
    check('G-bundled-newkind-ask-says: the ask names the kinds a Deny leaves revoked', same(a.last?.denyRevokes, ['characters']) && a.last?.previous !== undefined, J(a.last?.denyRevokes));
    // The next start asks nothing and keeps it revoked.
    a = asks();
    const g2 = await ensureGrant(st, a.p, mf({ windows: true, characters: 'all' }, V), {}, undefined, B);
    check('G-bundled-newkind-restart-no-ask: the next start asks nothing; Characters stays revoked', a.n === 0 && g2 !== null && g2.characters === 'none' && same(st.get(ID)?.revoked, ['characters']), `asks ${a.n}`);
    check('G-bundled-newkind-privacy-row: Characters is a declared kind, so Privacy shows its row as revoked with Allow (Edit permissions offers it)',
      declaredKinds(mf({ windows: true, characters: 'all' }, V)).includes('characters'));
    // The user allows it later (Privacy Allow, or Edit permissions, which calls the same allow).
    const later = await allowGrant(st, asks('allow').p, mf({ windows: true, characters: 'all' }, V), {}, ['characters']);
    r = st.get(ID);
    check('G-bundled-newkind-allow-later: Allow on Privacy grants Characters and clears the revoke', later === 'granted' && r?.granted.characters === 'all' && r?.revoked === undefined && r?.deniedVersion === undefined, J(r));

    // Two new kinds: both revoked.
    st = await seeded({ windows: true });
    a = asks();
    const g3 = await ensureGrant(st, a.p, mf({ windows: true, characters: 'all', esi: ['esi-skills.read_skills.v1'] }, V), {}, undefined, B);
    check('G-bundled-newkind-two: Characters and ESI both new: both revoked, the plugin runs',
      g3 !== null && same(st.get(ID)?.revoked, ['characters', 'esi']) && same(a.last?.denyRevokes, ['characters', 'esi']) && st.get(ID)?.deniedVersion === undefined, J(st.get(ID)));

    // A new kind and a new optional item: the kind is revoked, the optional item is declined, the plugin runs.
    st = await seeded({ windows: true });
    a = asks();
    const g4 = await ensureGrant(st, a.p, mfo({ windows: true, characters: 'all' }, { esi: ['esi-skills.read_skills.v1'] }, V), {}, undefined, B);
    r = st.get(ID);
    check('G-bundled-newkind-optional: a Deny revokes the new kind and declines the new optional item',
      g4 !== null && same(r?.revoked, ['characters']) && same(r?.declined, { esi: ['esi-skills.read_skills.v1'] }) && r?.granted.esi.length === 0 && r?.deniedVersion === undefined, J(r));

    // Widening a held kind (selected to all): today's Deny.
    st = newStore();
    await ensureGrant(st, { ask: async () => ({ decision: 'allow' as const, selected: [1] }) }, mf({ windows: true, characters: 'selected' }, V), {}, undefined, B);
    a = asks();
    const g5 = await ensureGrant(st, a.p, mf({ windows: true, characters: 'all' }, V), {}, undefined, B);
    check('G-bundled-widen-deny-off: widening Characters from selected to all keeps today\'s Deny (off, version denied, no revoke)',
      a.n === 1 && g5 === null && st.get(ID)?.deniedVersion === V && st.get(ID)?.revoked === undefined && a.last?.denyRevokes === undefined, J(st.get(ID)));
    // Widening a held ESI kind: today's Deny.
    st = await seeded({ windows: true, esi: ['esi-skills.read_skills.v1'] });
    a = asks();
    const g6 = await ensureGrant(st, a.p, mf({ windows: true, esi: ['esi-skills.read_skills.v1', 'esi-clones.read_implants.v1'] }, V), {}, undefined, B);
    check('G-bundled-widen-esi-deny-off: one more scope of a held ESI kind keeps today\'s Deny', g6 === null && st.get(ID)?.deniedVersion === V && a.last?.denyRevokes === undefined, J(st.get(ID)));
    // A new kind and a widened held kind together: the widening still needs the user, so today's Deny.
    st = await seeded({ windows: true, esi: ['esi-skills.read_skills.v1'] });
    a = asks();
    const g7 = await ensureGrant(st, a.p, mf({ windows: true, characters: 'all', esi: ['esi-skills.read_skills.v1', 'esi-clones.read_implants.v1'] }, V), {}, undefined, B);
    check('G-bundled-newkind-and-widen-deny-off: a new kind beside a widened held kind keeps today\'s Deny', g7 === null && st.get(ID)?.deniedVersion === V && st.get(ID)?.revoked === undefined && a.last?.denyRevokes === undefined, J(st.get(ID)));
    // A new kind and something new that is not a revocable kind (a flag): today's Deny.
    st = await seeded({ windows: true });
    a = asks();
    const g8 = await ensureGrant(st, a.p, mf({ windows: true, hotkeys: true, characters: 'all' }, V), {}, undefined, B);
    check('G-bundled-newkind-and-flag-deny-off: a new kind beside a new non-revocable permission keeps today\'s Deny', g8 === null && st.get(ID)?.deniedVersion === V && a.last?.denyRevokes === undefined, J(st.get(ID)));
    // Not bundled (manual, market, unknown): today's Deny.
    for (const source of ['manual', 'market', undefined] as const) {
      st = await seeded({ windows: true });
      a = asks();
      const g = await ensureGrant(st, a.p, mf({ windows: true, characters: 'all' }, V), {}, undefined, source === undefined ? {} : { source });
      check(`G-nonbundled-newkind-deny-off (${source}): a non-bundled plugin keeps today's Deny`, g === null && st.get(ID)?.deniedVersion === V && st.get(ID)?.revoked === undefined && a.last?.denyRevokes === undefined, J(st.get(ID)));
    }
    // An install (no old grant): today's Deny.
    st = newStore();
    a = asks();
    const g9 = await ensureGrant(st, a.p, mf({ windows: true, characters: 'all' }, V), {}, undefined, B);
    check('G-bundled-newkind-install-deny-off: a first ask (no old grant) keeps today\'s Deny', g9 === null && st.get(ID)?.deniedVersion === V && a.last?.denyRevokes === undefined, J(st.get(ID)));
    // An ask that confirms an action the user started (recordDeny false) is never the update prompt of a bundled plugin: unchanged, a Deny writes nothing.
    st = await seeded({ windows: true });
    const before = J(st.get(ID));
    a = asks();
    const g10 = await ensureGrant(st, a.p, mf({ windows: true, characters: 'all' }, V), {}, undefined, { ...B, recordDeny: false });
    check('G-bundled-newkind-confirm-unchanged: a confirming ask keeps its Deny (nothing written, plugin not started by it)', g10 === null && J(st.get(ID)) === before && a.last?.denyRevokes === undefined, J(st.get(ID)));
    // A kind the user revoked before is not new: nothing is asked about it, so no prompt at all.
    st = await seeded({ windows: true, characters: 'all' });
    await revokeGrant(st, mf({ windows: true, characters: 'all' }, V), 'characters');
    a = asks();
    const g11 = await ensureGrant(st, a.p, mf({ windows: true, characters: 'all' }, V), {}, undefined, B);
    check('G-bundled-revoked-kind-not-asked: a kind the user revoked is not asked again', a.n === 0 && g11 !== null && same(st.get(ID)?.revoked, ['characters']), `asks ${a.n}`);
    // A Deny never wipes: a plugin that saw names (game logs) and now asks for a server would fire the permission reset on Allow; a Deny keeps it running, Hosts revoked, data kept.
    st = await seeded({ windows: true, logs: ['gamelogs'] });
    let wipes = 0;
    a = asks();
    const g12 = await ensureGrant(st, a.p, mf({ windows: true, logs: ['gamelogs'], network: ['https://data.example.com'] }, V), {}, { wipe: () => { wipes++; } }, B);
    check('G-bundled-newkind-deny-no-wipe: the reset the Allow would fire is not run by the Deny; Hosts revoked, the plugin runs',
      a.last?.reset === true && g12 !== null && wipes === 0 && same(st.get(ID)?.revoked, ['network']) && st.get(ID)?.granted.network.length === 0, J({ wipes, rec: st.get(ID) }));
    // Game events and Chat logs are never left revoked by a Deny: a revoked entry of either counts as "could see names" for the permission reset. A new one keeps today's Deny,
    // alone or beside a kind that could be revoked.
    const namesKinds: [string, PermissionsV1][] = [['gameEvents', { gameEvents: ['combat'] }], ['chatlogs', { logs: ['chatlogs'] }], ['characters+gameEvents', { characters: 'all', gameEvents: ['combat'] }]];
    for (const [label, perms] of namesKinds) {
      st = await seeded({ windows: true });
      a = asks();
      const g = await ensureGrant(st, a.p, mf({ windows: true, ...perms }, V), {}, undefined, B);
      check(`G-bundled-newkind-names-kind-deny-off (${label}): a new Game events or Chat logs kind keeps today's Deny`,
        a.n === 1 && g === null && st.get(ID)?.deniedVersion === V && st.get(ID)?.revoked === undefined && a.last?.denyRevokes === undefined, J(st.get(ID)));
    }
    // A Deny never deletes owned rows: a manifest that narrows Characters from all to selected (no new level, so the grant would shrink) and adds a new kind keeps today's Deny.
    st = await seeded({ windows: true, characters: 'all' });
    let narrows = 0;
    a = asks();
    const g13 = await ensureGrant(st, a.p, mf({ windows: true, characters: 'selected', esi: ['esi-skills.read_skills.v1'] }, V), {}, { narrow: () => { narrows++; } }, B);
    check('G-bundled-newkind-narrowing-deny-off: a Deny that would narrow Characters keeps today\'s Deny and deletes no rows',
      a.n === 1 && g13 === null && narrows === 0 && st.get(ID)?.deniedVersion === V && st.get(ID)?.granted.characters === 'all' && a.last?.denyRevokes === undefined, J({ narrows, rec: st.get(ID) }));
    // Allow in a prompt that carries denyRevokes grants the new kind as any update does.
    st = await seeded({ windows: true });
    a = asks('allow');
    const g14 = await ensureGrant(st, a.p, mf({ windows: true, characters: 'all' }, V), {}, undefined, B);
    r = st.get(ID);
    check('G-bundled-newkind-allow: Allow grants the new kind; nothing revoked, no denied version',
      same(a.last?.denyRevokes, ['characters']) && g14?.characters === 'all' && r?.revoked === undefined && r?.deniedVersion === undefined, J(r));
    // "Allow for selected characters only" in that prompt: the chosen characters, recorded as narrowed.
    st = await seeded({ windows: true });
    const pick: PermissionPrompter = { ask: async () => ({ decision: 'allow' as const, selected: [1, 2] }) };
    const g15 = await ensureGrant(st, pick, mf({ windows: true, characters: 'all' }, V), {}, undefined, B);
    r = st.get(ID);
    check('G-bundled-newkind-allow-selected: Allow for selected characters only grants those, narrowed, nothing revoked',
      g15?.characters === 'selected' && same(r?.granted.selected, [1, 2]) && r?.narrowed === true && r?.revoked === undefined && r?.deniedVersion === undefined, J(r));
    // A bundled plugin that runs in the background (pre-granted): after this Deny it still does, and Background is not revoked.
    const bgm = (p: PermissionsV1): ManifestV1 => ({ ...mf(p, V), background: true });
    st = newStore();
    await ensureGrant(st, asks('allow').p, bgm({ windows: true }), {}, undefined, B);
    a = asks();
    const g16 = await ensureGrant(st, a.p, bgm({ windows: true, characters: 'all' }), {}, undefined, B);
    r = st.get(ID);
    check('G-bundled-newkind-background: after the Deny the record still runs in the background; only Characters is revoked',
      a.n === 1 && g16 !== null && r?.background === true && same(r?.revoked, ['characters']) && r?.deniedVersion === undefined, J(r));
    // A plugin turned off by an earlier Deny (a record with a denied version): not asked at a start. Reconsider (Home) or Edit permissions clears the denial first; the ask
    // that follows is an ordinary update, so a Deny there keeps the plugin running with the new kind revoked and grants nothing more.
    st = await seeded({ windows: true });
    const held = st.get(ID)!;
    st.set({ ...held, deniedVersion: V });
    a = asks();
    const g17 = await ensureGrant(st, a.p, mf({ windows: true, characters: 'all' }, V), {}, undefined, B);
    const offBefore = a.n === 0 && g17 === null;
    st.clearDenied(ID);
    const g18 = await ensureGrant(st, a.p, mf({ windows: true, characters: 'all' }, V), {}, undefined, B);
    r = st.get(ID);
    check('G-bundled-newkind-reconsider-deny-runs: off by an earlier Deny; after clearDenied a Deny runs the plugin with Characters revoked, nothing more granted',
      offBefore && a.n === 1 && g18 !== null && g18.characters === 'none' && same(r?.revoked, ['characters']) && r?.deniedVersion === undefined && same(r?.granted, held.granted), J(r));
    // reviewNeeded (market updates; never bundled) is unchanged: a new kind still needs a review.
    st = await seeded({ windows: true });
    check('G-bundled-newkind-review-unchanged: reviewNeeded still says yes for a new kind', reviewNeeded(st, mf({ windows: true, characters: 'all' }, V), {}) === true);
  }
}

// Channel picks (API 1.5.0): the user's, kept in the record.
async function picks() {
  const ID = 'acme.demo';
  const chat = (version = '1.0.0', over: PermissionsV1 = {}) => mf({ logs: ['chatlogs'], ...over }, version);
  const allow = () => new ScriptedPrompter([{ decision: 'allow' }]);
  const two = ['Alpha Intel', 'Bravo Intel'];
  const has = (st: GrantStore, want: string[]) => JSON.stringify(getChatChannels(st, ID)) === JSON.stringify(want);
  const st = newStore();
  await ensureGrant(st, allow(), chat(), {});
  check('G-picks-fresh-empty', has(st, []) && st.get(ID)?.chatChannels === undefined);
  await setChatChannels(st, ID, two);
  await ensureGrant(st, allow(), chat(), {});
  check('G-picks-unchanged-version', has(st, two));
  await ensureGrant(st, allow(), chat('1.1.0'), {});
  check('G-picks-new-version', has(st, two) && st.get(ID)?.version === '1.1.0');
  await ensureGrant(st, new ScriptedPrompter([{ decision: 'deny' }]), chat('1.2.0', { ai: true }), {}, undefined, { builtIn: true }); // built-in: it keeps chatlogs with a way out 
  check('G-picks-deny-keeps', has(st, two) && st.get(ID)?.deniedVersion === '1.2.0');
  await ensureGrant(st, allow(), chat('1.3.0', { ai: true }), {}, undefined, { builtIn: true });
  check('G-picks-escalation-keeps', has(st, two) && st.get(ID)?.granted.flags.ai === true);
  await ensureGrant(st, allow(), chat('2.0.0'), {}, undefined, { recordDeny: false, fresh: true });
  check('G-picks-fresh-over-stale', has(st, []));

  const gone = newStore();
  await ensureGrant(gone, allow(), chat(), {});
  await setChatChannels(gone, ID, two);
  await ensureGrant(gone, allow(), mf({}, '1.1.0'), {});
  check('G-picks-manifest-without-chatlogs', has(gone, []) && gone.get(ID)?.chatChannels === undefined);

  // A third-party plugin (not on FIRST_PARTY_ALLOWLIST) whose update gains a way out: requested drops `chatlogs`, and the picks go with it, though the
  // manifest still declares `chatlogs`. Only a first-party id keeps them unread (selftest-intel-ext INT-picks-survive-verdict).
  const out = newStore();
  await ensureGrant(out, allow(), chat(), {});
  await setChatChannels(out, ID, two);
  await ensureGrant(out, allow(), chat('1.1.0', { network: ['https://intel.example.org'] }), {});
  const outRec = out.get(ID);
  check('G-picks-third-party-gains-origin', has(out, []) && outRec?.version === '1.1.0' && outRec.granted.logs.length === 0 && outRec.chatChannels === undefined, J(outRec));

  const rv = newStore();
  await ensureGrant(rv, allow(), chat(), {});
  await setChatChannels(rv, ID, two);
  await revokeGrant(rv, chat(), 'chatlogs');
  check('G-picks-revoke-clears', has(rv, []) && rv.get(ID)?.chatChannels === undefined);
  await allowGrant(rv, allow(), chat(), {}, ['chatlogs']);
  check('G-picks-allow-restores-none', has(rv, []) && rv.get(ID)?.granted.logs.includes('chatlogs') === true);

  const f = path.join(dir, 'picks.json');
  const bad = newStoreAt(f);
  await ensureGrant(bad, allow(), chat(), {});
  const rec = bad.get(ID)!;
  bad.set({ ...rec, chatChannels: Array.from({ length: 33 }, (_, i) => `Channel ${i}`) });
  check('G-picks-clean-over-32', newStoreAt(f).get(ID)?.chatChannels === undefined && newStoreAt(f).get(ID) !== undefined);
  bad.set({ ...rec, chatChannels: ['Alpha Intel', 7 as unknown as string] });
  check('G-picks-clean-non-string', newStoreAt(f).get(ID)?.chatChannels === undefined && newStoreAt(f).get(ID) !== undefined);
  bad.set({ ...rec, chatChannels: two });
  check('G-picks-clean-kept', JSON.stringify(newStoreAt(f).get(ID)?.chatChannels) === JSON.stringify(two));

  const refused = async (list: string[]): Promise<boolean> => setChatChannels(bad, ID, list).then(() => false, e => (e as { code?: string }).code === 'bad_params');
  check('G-picks-set-bounds', await refused(Array.from({ length: 33 }, (_, i) => `Channel ${i}`)) && await refused(['']) && await refused(['x'.repeat(101)]) && await refused(['A', 'A']));
  await setChatChannels(bad, ID, ['я'.repeat(100)]);
  check('G-picks-set-characters', getChatChannels(bad, ID)[0].length === 100);
  check('G-picks-set-no-grant', await setChatChannels(newStore(), ID, ['A']).then(() => false, e => (e as { code?: string }).code === 'not_found'));

  let failWrite = false;
  const fw = new GrantStore(path.join(dir, 'picks-w.json'), { readFileSync: (file, enc) => fs.readFileSync(file, enc), write: (file, data) => { if (failWrite) throw new Error('disk full'); writeFileAtomic(file, data); } });
  fw.load();
  await ensureGrant(fw, allow(), chat(), {});
  await setChatChannels(fw, ID, two);
  failWrite = true;
  const e = await setChatChannels(fw, ID, ['Charlie Intel']).then(() => null, x => x as { code?: string });
  check('G-picks-write-fails', e?.code === 'unavailable' && isNotSaved(e) && has(fw, two));

  const w = newStore();
  const heard: string[] = [];
  watchChatChannels(w, id => heard.push(id));
  await ensureGrant(w, allow(), chat(), {});
  check('G-picks-watch-silent', heard.length === 0, heard.join());
  await setChatChannels(w, ID, two);
  await setChatChannels(w, ID, two);
  check('G-picks-watch-change', heard.length === 1, heard.join());
  await revokeGrant(w, chat(), 'chatlogs');
  check('G-picks-watch-revoke', heard.length === 2, heard.join());
}

// Optional permissions: the item sets (optional.ts), the manifest seam, the required/optional split of the request and the chat-channel rule over both.
const S1 = 'esi-skills.read_skills.v1', S2 = 'esi-clones.read_implants.v1';
const O1 = 'https://images.evetech.net', O2 = 'https://opt.example.test', DATA = 'https://data.eve-cyno.dev';
// Origins only a manifest with localNetwork may name (API 1.36.0): the parser is the gate, the set helpers keep them as they are.
const LOCAL = ['http://a.example', 'http://localhost:5000', 'https://localhost', 'https://127.0.0.1', 'http://192.168.1.10:8080', 'http://[::1]:5000', 'http://169.254.169.254', 'http://nas'];
async function optionalSets() {
  {
    const many = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i));
    const cases: [string, unknown, OptionalSet][] = [
      ['null', null, {}], ['a list', [O1], {}], ['a string', 'network', {}], ['a number', 5, {}],
      ['unknown kinds', { ai: true, logs: ['chatlogs'], characters: 'all', files: true, storage: { quotaMB: 9 } }, {}],
      ['every kind', { esi: [S1], network: [O1], clipboard: ['read'], notifications: true, localNetwork: true }, { esi: [S1], network: [O1], clipboard: ['read'], notifications: true, localNetwork: true }],
      ['fixed key order', { localNetwork: true, notifications: true, clipboard: ['read'], network: [O1], esi: [S1] }, { esi: [S1], network: [O1], clipboard: ['read'], notifications: true, localNetwork: true }],
      ['bad scopes', { esi: [S1, 7, '', 'read_skills', 'esi-', 'esi-a b', `esi-${'x'.repeat(100)}`, null, S1, S2] }, { esi: [S1, S2] }],
      ['scopes not a list', { esi: S1 }, {}],
      ['bad origins', { network: [O1, 'ftp://a.example', 'https://A.example', 'https://a.example/x', 'https://a.example:443', 'http://a.example:80', 'https://8.8.8.8', 'http://[2606:4700::1111]', 'https://u@a.example', 'https://a.example?q', 7, O1, O2] }, { network: [O1, O2] }],
      ['local origins (API 1.36.0)', { network: LOCAL }, { network: LOCAL }],
      ['origins not a list', { network: O1 }, {}],
      ['clipboard', { clipboard: ['write', 'read', 'read'] }, { clipboard: ['read'] }],
      ['clipboard not a list', { clipboard: 'read' }, {}],
      ['notifications false', { notifications: false }, {}], ['notifications a string', { notifications: 'true' }, {}], ['notifications 1', { notifications: 1 }, {}],
      ['localNetwork false', { localNetwork: false }, {}], ['localNetwork a string', { localNetwork: 'true' }, {}], ['localNetwork a list', { localNetwork: [true] }, {}],
      ['empty lists', { esi: [], network: [], clipboard: [] }, {}],
      ['scopes over 64', { esi: many(70, i => `esi-x.s${i}.v1`) }, { esi: many(64, i => `esi-x.s${i}.v1`) }],
      ['origins over 32', { network: many(40, i => `https://h${i}.example`) }, { network: many(32, i => `https://h${i}.example`) }],
      ['an own __proto__ key', JSON.parse(`{"__proto__":{"esi":["${S1}"]}}`), {}],
      ['inherited kinds', Object.create({ esi: [S1], notifications: true }), {}],
    ];
    const bad = cases.filter(([, v, want]) => !same(cleanOptional(v), want)).map(([label, v]) => `${label}: ${JSON.stringify(cleanOptional(v))}`);
    check('G-opt-clean: unknown kinds and bad items dropped, deduped, esi <= 64, network <= 32, notifications only when true, {} for a non-object', bad.length === 0, bad.join(' | '));
    // exactOptional: the set only when every raw item is one cleanOptional keeps, else null (a reader fails closed instead of reading a part)
    const exact: [string, unknown, OptionalSet | null][] = [
      ['every kind', { notifications: true, clipboard: ['read'], network: [O1], esi: [S1] }, { esi: [S1], network: [O1], clipboard: ['read'], notifications: true }],
      ['empty', {}, {}], ['empty lists', { esi: [], network: [] }, {}],
      ['localNetwork', { localNetwork: true }, { localNetwork: true }], ['localNetwork false', { localNetwork: false }, null], ['a local origin', { network: ['http://localhost:5000'] }, { network: ['http://localhost:5000'] }],
      ['a private address', { network: ['http://192.168.1.10:8080'] }, { network: ['http://192.168.1.10:8080'] }], ['a private IPv6 address', { network: ['http://[fd00::1]:8080'] }, { network: ['http://[fd00::1]:8080'] }],
      ['a kind not a list', { network: O1 }, null], ['not canonical', { network: ['https://IMAGES.evetech.net'] }, null], ['a duplicate', { esi: [S1, S1] }, null],
      ['a bad scope', { esi: [S1, 'read_skills'] }, null], ['clipboard write', { clipboard: ['read', 'write'] }, null], ['notifications false', { notifications: false }, null],
      ['an unknown kind', { network: [O1], ai: true }, null], ['an own __proto__ key', JSON.parse(`{"__proto__":{"esi":["${S1}"]}}`), null],
      ['a hidden kind', Object.defineProperty({}, 'esi', { value: [S1], enumerable: false }), null],
      ['scopes over 64', { esi: many(65, i => `esi-x.s${i}.v1`) }, null], ['a list', [O1], null], ['null', null, null], ['a string', 'network', null],
      // The bounds themselves (a list at its bound is a set; one item more is null before any item is parsed)
      ['scopes at 64', { esi: many(64, i => `esi-x.s${i}.v1`) }, { esi: many(64, i => `esi-x.s${i}.v1`) }],
      ['origins at 32', { network: many(32, i => `https://h${i}.example`) }, { network: many(32, i => `https://h${i}.example`) }],
      ['origins over 32', { network: many(33, i => `https://h${i}.example`) }, null], ['clipboard twice', { clipboard: ['read', 'read'] }, null],
    ];
    const badExact = exact.filter(([, v, want]) => !same(exactOptional(v), want)).map(([label, v]) => `${label}: ${JSON.stringify(exactOptional(v))}`);
    check('G-opt-exact: exactOptional gives the set only when it is written exactly as the host keeps one, null otherwise', badExact.length === 0, badExact.join(' | '));
    // Counted, no wall clock: a list one item over its bound is null with no item read; a list at its bound reads each item a bounded number of times.
    // Each list is a Proxy over a plain array that counts the reads of its index keys.
    const counted = (items: unknown[]): { list: unknown[]; reads: () => number } => {
      let n = 0;
      const list = new Proxy(items, { get: (t, k, r) => { if (typeof k === 'string' && /^\d+$/.test(k)) n++; return Reflect.get(t, k, r); } });
      return { list, reads: () => n };
    };
    const overs = [
      counted(Array.from({ length: 100_000 }, () => '')), counted(many(65, i => `esi-x.s${i}.v1`)), counted(many(33, i => `https://h${i}.example`)), counted(['read', 'read']),
    ];
    const overNull = [exactOptional({ network: overs[0].list }), exactOptional({ esi: overs[1].list }), exactOptional({ network: overs[2].list }), exactOptional({ clipboard: overs[3].list })];
    const atBound = counted(many(64, i => `esi-x.s${i}.v1`));
    const atSet = exactOptional({ esi: atBound.list });
    check('G-opt-exact-bound-first: a list over its bound is null before any item is read (100k origins, 65 scopes, 33 origins, clipboard twice); one at its bound is read a bounded number of times',
      overNull.every(x => x === null) && overs.every(o => o.reads() === 0) && atSet?.esi?.length === 64 && atBound.reads() <= 64 * 4,
      JSON.stringify({ reads: overs.map(o => o.reads()), at: atBound.reads() }));
  }
  {
    const full: OptionalSet = { localNetwork: true, notifications: true, clipboard: ['read'], network: [O2, O1], esi: [S2, S1] };
    const keys = optionalKeys(full);
    check('G-opt-keys: fixed kind order esi, network, clipboard, notifications, localNetwork; set order inside a kind', same(keys, [`esi:${S2}`, `esi:${S1}`, `network:${O2}`, `network:${O1}`, 'clipboard:read', 'notifications', 'localNetwork']) && same(optionalKeys({}), []), JSON.stringify(keys));
    check('G-opt-keys: fromKeys reads them back', same(fromKeys(keys), { esi: [S2, S1], network: [O2, O1], clipboard: ['read'], notifications: true, localNetwork: true }) && same(fromKeys([]), {}), JSON.stringify(fromKeys(keys)));
    const odd = ['ai', 'clipboard:write', 'network:https://8.8.8.8', 'esi:bad', 'x:y', 'notifications:true', 'localNetwork:true', 'esi:', '', 'network', `network:${O1}`, 'clipboard', `esi:${S1}`, `esi:${S1}`, 7 as unknown as string, `ESI:${S2}`];
    check('G-opt-keys: unknown keys dropped, duplicates once', same(fromKeys(odd), { esi: [S1], network: [O1] }), JSON.stringify(fromKeys(odd)));
  }
  {
    const a: OptionalSet = { esi: [S1], network: [O1, O2], clipboard: ['read'] };
    const b: OptionalSet = { network: [O2], notifications: true };
    const before = JSON.stringify([a, b]);
    const res = {
      ab: unionSet(a, b), ba: unionSet(b, a), aMinusB: minusSet(a, b), bMinusA: minusSet(b, a), and: intersectSet(a, b), andNone: intersectSet(a, {}), aMinusA: minusSet(a, a),
    };
    check('G-opt-setops: union, minus and intersect keep set order and the fixed kind order',
      same(res.ab, { esi: [S1], network: [O1, O2], clipboard: ['read'], notifications: true }) && same(res.ba, { esi: [S1], network: [O2, O1], clipboard: ['read'], notifications: true })
        && same(res.aMinusB, { esi: [S1], network: [O1], clipboard: ['read'] }) && same(res.bMinusA, { notifications: true }) && same(res.and, { network: [O2] }) && same(res.andNone, {}) && same(res.aMinusA, {}),
      JSON.stringify(res));
    check('G-opt-setops: isEmptySet', isEmptySet({}) && isEmptySet(res.aMinusA) && isEmptySet({ esi: [], network: [] }) && !isEmptySet(b) && !isEmptySet({ notifications: true }) && !isEmptySet({ clipboard: ['read'] }));
    check('G-opt-setops: the inputs are not changed', JSON.stringify([a, b]) === before);
  }
  {
    const g: Granted = { ...emptyGranted(), characters: 'all', esi: [S1, 'esi-a.b.v1'], network: [O1, DATA], flags: { ...emptyGranted().flags, notifications: true } };
    const before = JSON.stringify(g);
    const inG = itemsIn(g, { esi: [S1, S2], network: [O2, O1], clipboard: ['read'], notifications: true });
    const more = withItems(g, { esi: [S2, S1], network: [O2], clipboard: ['read'] });
    const less = withoutItems(g, { esi: [S1], network: [O1], notifications: true });
    check('G-opt-items: itemsIn, withItems and withoutItems on a grant',
      same(inG, { esi: [S1], network: [O1], notifications: true }) && same(more.esi, [S1, 'esi-a.b.v1', S2]) && same(more.network, [O1, DATA, O2]) && same(more.clipboard, ['read']) && more.flags.notifications
        && same(less.esi, ['esi-a.b.v1']) && same(less.network, [DATA]) && !less.flags.notifications && less.characters === 'all' && same(withItems(g, {}), g) && same(withoutItems(g, {}), g)
        && same(withItems(emptyGranted(), { notifications: true }).flags, { ...emptyGranted().flags, notifications: true }) && JSON.stringify(g) === before,
      JSON.stringify({ inG, more, less }));
  }
  {
    const m = mfo({ characters: 'all', esi: [S1], network: [DATA] }, { esi: [S1, S2], network: [DATA, O1], clipboard: ['read'], notifications: true });
    const flagsReq = mfo({ clipboard: ['read'], notifications: true }, { clipboard: ['read'], notifications: true, network: [O1] });
    check('G-opt-seam: optionalOf gives the optional set minus what the required part holds; {} without it',
      same(optionalOf(m), { esi: [S2], network: [O1], clipboard: ['read'], notifications: true }) && same(optionalOf(flagsReq), { network: [O1] })
        && same(optionalOf(mf({ characters: 'all', esi: [S1] })), {}) && same(optionalOf(mfo({}, 'nope')), {}) && same(optionalOf(mfo({}, { ai: true })), {}),
      JSON.stringify([optionalOf(m), optionalOf(flagsReq)]));
    // parseManifest takes permissions.optional (with ^1.17), and the seam reads the parsed field as it reads a hand-built one.
    const raw = (permissions: object, range = '^1.17.0') => ({ id: 'acme.demo.optional', name: 'Demo', version: '1.0.0', engines: { 'eve-cyno-api': range }, main: 'index.html', permissions });
    let parsed: ManifestV1 | null = null, code = 'none', msg = '';
    try { parsed = parseManifest(raw({ characters: 'all', esi: [S1], overlays: true, optional: { network: ['https://Optional.Example:443'], esi: [S2], notifications: true } })); } catch (e) { code = (e as { code?: string }).code ?? 'error'; msg = (e as Error).message; }
    let old = 'none';
    try { parseManifest(raw({ overlays: true, optional: { network: [O1] } }, '^1.0.0')); } catch (e) { old = (e as { code?: string }).code ?? 'error'; }
    check('G-opt-seam-schema-accepts: a parsed manifest carries permissions.optional, and optionalOf reads it (canonical origins); below ^1.17 it is bad_manifest',
      parsed !== null && same(optionalOf(parsed), { esi: [S2], network: ['https://optional.example'], notifications: true }) && same(requested(parsed).esi, [S1]) && !requested(parsed).flags.notifications
        && old === 'bad_manifest', `${code} ${msg} ${old} ${JSON.stringify(parsed && optionalOf(parsed))}`);
  }
  {
    const perms: PermissionsV1 = { characters: 'all', esi: [S1], network: [DATA], overlays: true };
    const m = mfo(perms, { esi: [S1, S2], network: [O1], clipboard: ['read'], notifications: true });
    const o = optionalRequested(m);
    check('G-opt-requested-split: requested() is the required part only, unchanged by optional items',
      same(requested(m), requested(mf(perms))) && same(requested(m, true), requested(mf(perms), true)) && !requested(m).esi.includes(S2) && !requested(m).network.includes(O1) && !requested(m).flags.notifications,
      JSON.stringify(requested(m)));
    check('G-opt-requested-split: optionalRequested() holds exactly the optional items',
      same(o, { ...emptyGranted(), esi: [S2], network: [O1], clipboard: ['read'], flags: { ...emptyGranted().flags, notifications: true } }) && isEmpty(optionalRequested(mf(perms))),
      JSON.stringify(o));
  }
  {
    const chatOpt = mfo({ logs: ['chatlogs'] }, { network: [O1] });
    const notOut = mfo({ logs: ['chatlogs'] }, { clipboard: ['read'], notifications: true });
    const st = newStore();
    const g = await ensureGrant(st, new ScriptedPrompter([{ decision: 'allow' }]), chatOpt, {});
    check('G-opt-htm1: a non-built-in plugin with chatlogs and an optional origin is not asked for chatlogs, has no Chat logs row and no chat',
      requested(chatOpt).logs.length === 0 && !declaredKinds(chatOpt).includes('chatlogs') && g !== null && !g.logs.includes('chatlogs') && !namespacesFor(g, IMPLEMENTED, chatOpt).includes('chat')
        && st.get('acme.demo')?.granted.logs.length === 0,
      JSON.stringify([requested(chatOpt).logs, g?.logs]));
    check('G-opt-htm1: built in, chatlogs stays; optional kinds that are no way out do not count',
      requested(chatOpt, true).logs.join() === 'chatlogs' && declaredKinds(chatOpt, true).includes('chatlogs') && requested(notOut).logs.join() === 'chatlogs' && declaredKinds(notOut).includes('chatlogs'),
      JSON.stringify([requested(chatOpt, true).logs, requested(notOut).logs]));
  }
}

// Optional permissions: the `declined` field of a grant record (the optional items the user switched off or refused).
async function optionalRecord() {
  const ID = 'acme.demo';
  const grantedBase = (): Granted => ({ ...emptyGranted(), characters: 'all', esi: [S1], network: [DATA], storageMB: 5 });
  const base = (over: object = {}): GrantRecord => ({ pluginId: ID, version: '1.0.0', decidedAt: '2026-11-09T00:00:00Z', provides: false, background: false, granted: grantedBase(), ...over }) as GrantRecord;
  const onDisk = (rec: object, name: string): string => { const f = path.join(dir, `opt-${name}.json`); fs.writeFileSync(f, JSON.stringify({ version: 1, plugins: { [ID]: rec } })); return f; };
  {
    const r = newStoreAt(onDisk(base(), 'legacy')).get(ID);
    const fe = path.join(dir, 'opt-legacy-empty.json'), fb = path.join(dir, 'opt-legacy-bad.json');
    const se = newStoreAt(fe), sb = newStoreAt(fb);
    se.set({ ...base(), declined: {} });
    sb.set({ ...base(), declined: { esi: ['not-a-scope'], network: ['https://8.8.8.8'] } });
    check('G-opt-record-legacy: a record without the field declined nothing; an empty set is never written',
      r !== undefined && r.declined === undefined && same(r.granted, grantedBase()) && se.get(ID)?.declined === undefined && sb.get(ID)?.declined === undefined
        && !fs.readFileSync(fe, 'utf8').includes('declined') && !fs.readFileSync(fb, 'utf8').includes('declined') && newStoreAt(fe).get(ID) !== undefined,
      JSON.stringify([r?.declined, se.get(ID)?.declined, sb.get(ID)?.declined]));
  }
  {
    const malformed: unknown[] = ['esi', [S1], 5, null, true, { esi: S1 }, { network: 'x' }];
    const bad = malformed.map((v, i) => [v, newStoreAt(onDisk(base({ declined: v }), `clean${i}`)).get(ID)] as const)
      .filter(([, r]) => r === undefined || r.declined !== undefined || !same(r.granted, grantedBase())).map(([v, r]) => `${JSON.stringify(v)}: ${JSON.stringify(r?.declined ?? r)}`);
    check('G-opt-record-clean: a malformed field is dropped and the record stays', bad.length === 0, bad.join(' | '));
    const r = newStoreAt(onDisk(base({ declined: { esi: [S2, 7], ai: true, logs: ['chatlogs'], network: ['https://8.8.8.8', O1], clipboard: ['write'] } }), 'clean-kinds')).get(ID);
    check('G-opt-record-clean: unknown kinds and bad items are dropped', r !== undefined && same(r.declined, { esi: [S2], network: [O1] }), JSON.stringify(r?.declined));
  }
  {
    const both: Granted = { ...grantedBase(), esi: [S1, S2], network: [DATA, O1], clipboard: ['read'], flags: { ...emptyGranted().flags, notifications: true } };
    const declined: OptionalSet = { esi: [S2], network: [O1], clipboard: ['read'], notifications: true };
    const r = newStoreAt(onDisk(base({ granted: both, declined }), 'failclosed')).get(ID);
    const ok = (g?: Granted) => g !== undefined && same(g.esi, [S1]) && same(g.network, [DATA]) && g.clipboard.length === 0 && !g.flags.notifications && g.characters === 'all';
    check('G-opt-record-failclosed: an item in both lists leaves granted on load (S10)', ok(r?.granted) && same(r?.declined, declined), JSON.stringify(r));
    const fm = path.join(dir, 'opt-failclosed-mem.json');
    const st = newStoreAt(fm);
    st.set(base({ granted: both, declined }));
    check('G-opt-record-failclosed: and on a write (memory and file)', ok(st.get(ID)?.granted) && ok(newStoreAt(fm).get(ID)?.granted) && same(newStoreAt(fm).get(ID)?.declined, declined), JSON.stringify(st.get(ID)));
  }
  {
    const f = path.join(dir, 'opt-roundtrip.json');
    const writes: string[] = [];
    const io = { readFileSync: (file: string, enc: 'utf8') => fs.readFileSync(file, enc), write: (file: string, data: string) => { writes.push(data); writeFileAtomic(file, data); } };
    const st = new GrantStore(f, io); st.load();
    st.set(base({ declined: { notifications: true, network: [O2, O1], esi: [S2] } }));
    const back = new GrantStore(f, io); back.load();
    const n = writes.length;
    back.set({ ...back.get(ID)!, declined: { network: [O2, O1], notifications: true, esi: [S2] } });
    st.set(base({ declined: { esi: [S2], notifications: true, network: [O2, O1] } }));
    check('G-opt-record-roundtrip: set, save, load; another key order is the same record and writes nothing',
      same(back.get(ID)?.declined, { esi: [S2], network: [O2, O1], notifications: true }) && n === 1 && writes.length === 1, `${JSON.stringify(back.get(ID)?.declined)} writes=${writes.length}`);
  }
  {
    const r = newStoreAt(onDisk(base({ declined: { esi: [S2], future: ['x'] }, optionalNext: { a: 1 } }), 'unknown')).get(ID);
    const older = newStoreAt(onDisk(base(), 'older')).get(ID); // the same record as an older host writes it back: `declined` is gone
    check('G-opt-record-unknown-field-dropped: records keep picked fields only; a record that lost declined holds no more than before',
      r !== undefined && !Object.hasOwn(r, 'optionalNext') && same(r.declined, { esi: [S2] }) && same(r.granted, grantedBase()) && older !== undefined && older.declined === undefined && same(older.granted, grantedBase()),
      JSON.stringify(r));
  }
}

// Optional permissions: grant decisions with optional items.
type AskReq = Parameters<PermissionPrompter['ask']>[0];
const asker = (...answers: Answer[]) => {
  const seen: AskReq[] = [];
  const p: PermissionPrompter = { ask: async r => { seen.push(r); return answers[Math.min(seen.length - 1, answers.length - 1)] ?? { decision: 'deny' }; } };
  return { seen, p };
};
const allowing = (declined?: unknown): Answer => ({ decision: 'allow', ...(declined !== undefined ? { declined: declined as OptionalSet } : {}) });
/** An Allow that turns `localNetwork` on (it starts off). */
const turningOn = (declined?: unknown): Answer => ({ ...allowing(declined), turnedOn: { localNetwork: true } });
const hush = async <T>(f: () => Promise<T>): Promise<T> => {
  const w = console.warn, e = console.error; console.warn = () => {}; console.error = () => {};
  try { return await f(); } finally { console.warn = w; console.error = e; }
};
/** API 1.36.0: `localNetwork` in the grant store. Always an optional item, whichever place the manifest wrote it in. */
// What the grant gives the running plugin (networkreach.ts). `lan` comes from the item and its grant, never from the origins.
async function localNetworkReach() {
  const HOST = 'http://localhost:5000', NAS = 'http://192.168.1.10:8080', V6 = 'http://[::1]:5000', V6S = 'https://[fd00::7]', V680 = 'http://[fd00::7]';
  const ALL = [DATA, HOST, NAS, V6];
  const g = (network: string[], localNetwork: boolean): Granted => { const e = emptyGranted(); return { ...e, network, flags: { ...e.flags, localNetwork } }; };
  const item = mf({ network: ALL, localNetwork: true }), itemOpt = mfo({ network: ALL }, { localNetwork: true }), plain = mf({ network: [DATA] });
  const r = (m: ManifestV1, x: Granted) => networkReach(m, x);
  check('LR-granted: the item and its grant give lan granted and every origin', [item, itemOpt].every(m => same(r(m, g(ALL, true)), { lan: 'granted', origins: ALL })), JSON.stringify(r(item, g(ALL, true))));
  check('LR-off: the item without its grant gives lan off and keeps the local origins, so the proxy can answer not_granted', [item, itemOpt].every(m => same(r(m, g(ALL, false)), { lan: 'off', origins: ALL })), JSON.stringify(r(item, g(ALL, false))));
  check('LR-none: a manifest without the item gives lan none and only https origins with a DNS name', same(r(plain, g(ALL, false)), { lan: 'none', origins: [DATA] }), JSON.stringify(r(plain, g(ALL, false))));
  check('LR-hand-edited: a permissions file that holds the flag and local origins gives nothing to a manifest without the item', same(r(plain, g(ALL, true)), { lan: 'none', origins: [DATA] }), JSON.stringify(r(plain, g(ALL, true))));
  check('LR-not-from-origins: https origins alone leave lan as the item says', same(r(item, g([DATA], false)), { lan: 'off', origins: [DATA] }) && same(r(item, g([DATA], true)), { lan: 'granted', origins: [DATA] }));
  const truthy = { ...g(ALL, false) }; truthy.flags = { ...truthy.flags, localNetwork: 'yes' as unknown as boolean };
  check('LR-literal-true: only the boolean true is a grant', r(item, truthy).lan === 'off');
  const BAD = ['nonsense', 'http://93.184.216.34', 'http://192.168.1.10:8080/x', 'ftp://localhost', '*', "http://localhost:1; script-src *"];
  check('LR-malformed: an entry no manifest could hold is dropped, not thrown', same(r(item, g([...BAD, NAS], true)).origins, [NAS]) && same(r(plain, g([...BAD, DATA], true)).origins, [DATA]), JSON.stringify(r(item, g([...BAD, NAS], true)).origins));
  const dir = (c: string, d: string) => c.split('; ').find(x => x.startsWith(d + ' '));
  const c = pluginCsp({ network: [DATA, HOST, NAS, V6, V6S, V680] }, { wasm: false });
  const want = `${DATA} ${HOST} ${NAS} http://*:5000 https://*:443 http://*:80`;
  check('LR-csp-v6: Chromium ignores an IPv6 literal in a policy, so it is written as any host on its scheme and port; the filter and the proxy hold the address', dir(c, 'connect-src') === `connect-src 'self' ${want}` && dir(c, 'img-src') === `img-src 'self' data: ${want}`, c);
  const pl = fs.readFileSync(path.join(__dirname, '../src/plugins.ts'), 'utf8');
  check('LR-wired: the proxy, the policy and the request filter of plugins.ts read networkReach, none of them the granted list',
    pl.includes('const net = networkReach(m, g);') && pl.includes('this.egress.proxyFor(id, mode, net.origins, net.lan)') && pl.includes('const net = networkReach(spec.manifest, spec.granted);')
      && pl.includes('new Set(net.origins.map(') && !/\b(?:granted|g)\.network\b/.test(pl), String(pl.match(/.*\b(?:granted|g)\.network\b.*/g)));
  check('LR-denial-wired: networkDenial of the page API asks the egress process', pl.includes('networkDenial: (id, origin) => this.egress.networkDenial(id, origin)'));
}

async function localNetworkGrants() {
  const ID = 'acme.demo';
  const HOST = 'http://localhost:5000', NAS = 'http://192.168.1.10:8080';
  const LN: OptionalSet = { localNetwork: true };
  const lan = (g?: Granted | null): unknown => (g?.flags as Record<string, unknown> | undefined)?.localNetwork;
  const old = (version = '1.0.0'): ManifestV1 => mf({ network: [DATA], notifications: true }, version);
  const top = (version = '1.1.0', network = [DATA]): ManifestV1 => mf({ network, notifications: true, localNetwork: true }, version);
  const opt = (version = '1.1.0', network = [DATA]): ManifestV1 => mfo({ network, notifications: true }, { localNetwork: true }, version);
  const deny: Answer = { decision: 'deny' };
  // A reviewed update (always asked). An update that needs no review goes through ensureGrant without it.
  const staged = { recordDeny: false, keep: '1.0.0', source: 'market' as const };
  const seeded = async (m: ManifestV1, a: Answer = allowing()) => { const st = newStore(); await ensureGrant(st, asker(a).p, m, {}); return st; };
  {
    // A grants file as 0.1.0 wrote it: no `localNetwork`, `fit`, `files` or `windows` key in the flags, no `declined`.
    const f = path.join(dir, 'lan-010.json');
    const text = JSON.stringify({ version: 1, plugins: {
      [ID]: { pluginId: ID, version: '1.0.0', decidedAt: 'x', provides: false, background: false, granted: { characters: 'all', selected: [], esi: [S1], logs: ['gamelogs'], clipboard: ['read'], network: [DATA],
        flags: { overlays: true, hotkeys: true, windowThumbnails: false, notifications: true, ai: false, account: true }, storageMB: 7, services: {} } },
      'acme.other': { pluginId: 'acme.other', version: '2.0.0', decidedAt: 'y', provides: false, background: true, granted: { characters: 'none', selected: [], esi: [], logs: [], clipboard: [], network: [],
        flags: { overlays: false, hotkeys: false, windowThumbnails: true, notifications: false, ai: true, account: false }, storageMB: 5, services: {} } },
    } });
    fs.writeFileSync(f, text);
    const writes: string[] = [];
    const st = new GrantStore(f, { readFileSync: (file, enc) => fs.readFileSync(file, enc), write: (file, data) => { writes.push(data); writeFileAtomic(file, data); } });
    st.load();
    const a = st.get(ID)?.granted, b = st.get('acme.other')?.granted;
    const quiet = asker(deny);
    const kept = await ensureGrant(st, quiet.p, mf({ characters: 'all', esi: [S1], logs: ['gamelogs'], clipboard: ['read'], network: [DATA], overlays: true, hotkeys: true, notifications: true, account: true, storage: { quotaMB: 7 } }), {});
    check('G-lan-010-profile: a 0.1.0 grants file opens with every grant kept and localNetwork false; nothing is asked or rewritten',
      a !== undefined && b !== undefined && lan(a) === false && lan(b) === false && a.characters === 'all' && same(a.esi, [S1]) && same(a.logs, ['gamelogs']) && same(a.clipboard, ['read']) && same(a.network, [DATA])
        && a.flags.overlays && a.flags.hotkeys && a.flags.notifications && a.flags.account && !a.flags.ai && a.storageMB === 7 && b.flags.windowThumbnails && b.flags.ai && st.get('acme.other')?.background === true
        && kept !== null && lan(kept) === false && quiet.seen.length === 0 && writes.length === 0 && fs.readFileSync(f, 'utf8') === text, JSON.stringify([a, b, writes.length]));
    const bad = path.join(dir, 'lan-bad.json');
    const rec = JSON.parse(text) as { plugins: Record<string, { granted: { flags: Record<string, unknown> } }> };
    rec.plugins[ID].granted.flags.localNetwork = 'yes';
    fs.writeFileSync(bad, JSON.stringify(rec));
    const sb = newStoreAt(bad);
    check('G-lan-flag-malformed-dropped: a localNetwork flag that is no boolean drops that record only', sb.get(ID) === undefined && sb.get('acme.other') !== undefined);
  }
  {
    const held = withItems(emptyGranted(), LN);
    check('G-lan-seam: optional from both places of the manifest, never in requested(); the grant helpers carry it',
      [top(), opt()].every(m => same(optionalOf(m), LN) && lan(requested(m)) === false && lan(requested(m, true)) === false && lan(optionalRequested(m)) === true)
        && same(optionalOf(old()), {}) && same(optionalOf(mfo({ network: [DATA], localNetwork: true }, { network: [O1], localNetwork: true })), { network: [O1], localNetwork: true })
        && lan(emptyGranted()) === false && lan(held) === true && same(itemsIn(held, LN), LN) && same(itemsIn(emptyGranted(), LN), {}) && lan(withoutItems(held, LN)) === false && lan(withoutItems(held, { notifications: true })) === true
        && !isEmpty(held) && lan(delta(emptyGranted(), held)) === true && lan(delta(held, held)) === false,
      JSON.stringify([optionalOf(top()), optionalOf(opt())]));
    const pm = (permissions: object) => parseManifest({ id: 'acme.demo.lan', name: 'Demo', version: '1.0.0', engines: { 'eve-cyno-api': '^1.36.0' }, main: 'index.html', permissions });
    const both = [pm({ network: [HOST], localNetwork: true }), pm({ network: [HOST], optional: { localNetwork: true } })];
    check('G-lan-seam-parsed: the same for parsed manifests', both.every(m => same(optionalOf(m), LN) && same(requested(m).network, [HOST]) && lan(requested(m)) === false), JSON.stringify(both.map(optionalOf)));
  }
  for (const [tag, m] of [['top level', top], ['optional', opt]] as const) {
    const f = path.join(dir, `lan-${tag.replace(' ', '-')}.json`);
    const st = newStoreAt(f);
    const a = asker(turningOn());
    const g = await ensureGrant(st, a.p, m('1.0.0'), {});
    const quiet = asker(deny);
    const again = await ensureGrant(newStoreAt(f), quiet.p, m('1.0.0'), {});
    check(`G-lan-allow (${tag}): asked as an optional item; an Allow that turns it on grants it and a reload keeps it without asking`,
      a.seen.length === 1 && same(a.seen[0].optional, LN) && lan(g) === true && lan(newStoreAt(f).get(ID)?.granted) === true && lan(again) === true && quiet.seen.length === 0, JSON.stringify([a.seen[0]?.optional, g?.flags]));
    const fd = path.join(dir, `lan-off-${tag.replace(' ', '-')}.json`);
    const st2 = newStoreAt(fd);
    const g2 = await ensureGrant(st2, asker(allowing(LN)).p, m('1.0.0'), {});
    const quiet2 = asker(allowing());
    const again2 = await ensureGrant(newStoreAt(fd), quiet2.p, m('1.0.1'), {});
    check(`G-lan-decline (${tag}): Allow with its switch off grants the rest; declined is stored, survives a reload and a later version does not ask`,
      g2 !== null && lan(g2) === false && g2.flags.notifications && same(newStoreAt(fd).get(ID)?.declined, LN) && again2 !== null && lan(again2) === false && quiet2.seen.length === 0, JSON.stringify(newStoreAt(fd).get(ID)));
  }
  {
    // One origin with http://, an address or localhost in the declined set survives the store.
    const f = path.join(dir, 'lan-declined.json');
    const m = (v: string): ManifestV1 => mfo({ network: [DATA] }, { network: [HOST, NAS], localNetwork: true }, v);
    await ensureGrant(newStoreAt(f), asker(allowing({ network: [HOST], localNetwork: true })).p, m('1.0.0'), {});
    const r = newStoreAt(f).get(ID);
    const quiet = asker(allowing());
    await ensureGrant(newStoreAt(f), quiet.p, m('1.0.1'), {});
    check('G-lan-declined-reload: a declined network:http://localhost:5000 and localNetwork survive a reload; not asked again', r !== undefined && same(optionalKeys(r.declined ?? {}), [`network:${HOST}`, 'localNetwork'])
      && same(r.granted.network, [DATA, NAS]) && quiet.seen.length === 0 && same(newStoreAt(f).get(ID)?.declined, { network: [HOST], localNetwork: true }), JSON.stringify(r));
  }
  for (const [tag, m] of [['top level', top], ['optional', opt]] as const) {
    const st = await seeded(old());
    const needs = reviewNeeded(st, m('1.1.0'), {});
    const a = asker(deny);
    const g = await ensureGrant(st, a.p, m('1.1.0'), {}, undefined, staged);
    const quiet = asker(allowing());
    const g2 = await ensureGrant(st, quiet.p, m('1.2.0'), {});
    check(`G-lan-update-adds (${tag}): an update that adds it needs review and asks optional-only; Not now applies it without the item and the next version asks nothing`,
      needs && a.seen.length === 1 && a.seen[0].optionalOnly === true && a.seen[0].keep === undefined && g !== null && lan(g) === false && st.get(ID)?.version === '1.2.0' && same(st.get(ID)?.declined, LN)
        && !reviewNeeded(st, m('1.3.0'), {}) && quiet.seen.length === 0 && lan(g2) === false, JSON.stringify([needs, a.seen[0]?.optionalOnly, st.get(ID)]));
  }
  {
    const st = await seeded(top('1.0.0'), turningOn());
    const before = JSON.stringify(st.get(ID));
    const a = asker(deny);
    const needs = reviewNeeded(st, top('1.1.0', [DATA, NAS]), {});
    const g = await ensureGrant(st, a.p, top('1.1.0', [DATA, NAS]), {}, undefined, staged);
    check('G-lan-update-new-host: with the item granted, a new required local host is an escalation as before: Keep is offered, the ask names the host, Keep carries nothing over',
      needs && a.seen.length === 1 && a.seen[0].optionalOnly !== true && a.seen[0].keep === '1.0.0' && same(a.seen[0].delta.network, [NAS]) && lan(a.seen[0].delta) === false && g === null && JSON.stringify(st.get(ID)) === before, JSON.stringify(a.seen[0]?.delta));
  }
  for (const [tag, answer] of [['granted', turningOn()], ['declined', allowing(LN)]] as const) {
    const st = await seeded(top('1.0.0'), answer);
    const quiet = asker(deny);
    const needs = reviewNeeded(st, old('1.1.0'), {});
    const g = await ensureGrant(st, quiet.p, old('1.1.0'), {});
    const r = st.get(ID);
    const a = asker(turningOn());
    const back = await ensureGrant(st, a.p, top('1.2.0'), {}, undefined, staged);
    check(`G-lan-update-drops (${tag}): an update without it asks nothing and leaves no trace of it; a later version that names it asks again`,
      !needs && quiet.seen.length === 0 && g !== null && lan(r?.granted) === false && r?.declined === undefined && a.seen.length === 1 && a.seen[0].optionalOnly === true && lan(back) === true, JSON.stringify([needs, r]));
  }
  {
    // The grant store itself: whatever a prompter answers, only a readable `turnedOn` that names localNetwork turns it on, and `declined` wins over it.
    const probes: [string, Record<string, unknown>][] = [
      ['nothing', {}], ['declined empty', { declined: {} }], ['turnedOn empty', { turnedOn: {} }], ['turnedOn null', { turnedOn: null }], ['turnedOn true', { turnedOn: true }], ['a list', { turnedOn: ['localNetwork'] }],
      ['false', { turnedOn: { localNetwork: false } }], ['not a boolean', { turnedOn: { localNetwork: 1 } }], ['an unknown kind beside it', { turnedOn: { localNetwork: true, ai: true } }],
      ['another item', { turnedOn: { notifications: true } }], ['declined too', { turnedOn: LN, declined: LN }], ['declined unreadable', { turnedOn: LN, declined: 'all' }],
    ];
    const bad: string[] = [];
    for (const [tag, x] of probes) {
      const st = newStore();
      const g = await ensureGrant(st, asker({ decision: 'allow', ...x } as Answer).p, top('1.0.0'), {});
      const st2 = await seeded(top('1.0.0'));
      const r = await allowOptional(st2, asker({ decision: 'allow', ...x } as Answer).p, top('1.0.0'), {}, LN);
      if (g === null || lan(g) !== false || !same(st.get(ID)?.declined, LN) || !g.flags.notifications || r !== 'kept' || lan(st2.get(ID)?.granted) !== false || !same(st2.get(ID)?.declined, LN)) bad.push(tag);
    }
    check('G-lan-opt-in-only: an Allow without a readable `turnedOn` that names it keeps localNetwork off and declined, in ensureGrant and allowOptional', bad.length === 0, bad.join(' | '));
  }
  {
    // allowOptional / declineOptional (a Privacy switch, permissions.request)
    const f = path.join(dir, 'lan-switch.json');
    const st = newStoreAt(f);
    const m = opt('1.0.0');
    await ensureGrant(st, asker(allowing()).p, m, {});
    const no = asker(deny);
    const r1 = await allowOptional(st, no.p, m, {}, LN, undefined, 'user');
    const refused = r1 === 'kept' && lan(st.get(ID)?.granted) === false && same(st.get(ID)?.declined, LN) && st.get(ID)?.deniedVersion === undefined;
    const yes = asker(turningOn());
    const r2 = await allowOptional(st, yes.p, m, {}, LN, undefined, 'user');
    const q = yes.seen[0];
    check('G-lan-allow-optional: refused, it stays declined; the declined item can be asked again, alone, and the opt-in grants it',
      refused && no.seen.length === 1 && yes.seen.length === 1 && q?.optionalOnly === true && lan(q.delta) === true && q.delta.network.length === 0 && r2 === 'granted'
        && lan(newStoreAt(f).get(ID)?.granted) === true && st.get(ID)?.declined === undefined, JSON.stringify([r1, r2, st.get(ID)]));
    await declineOptional(st, m, LN);
    const off = newStoreAt(f).get(ID);
    const quiet = asker(turningOn());
    const g = await ensureGrant(newStoreAt(f), quiet.p, m, {});
    const r3 = await allowOptional(st, asker(turningOn()).p, m, {}, LN);
    check('G-lan-decline-optional: switching it off clears the flag, stores declined and keeps the rest; the next start does not ask, a later request does',
      lan(off?.granted) === false && same(off?.declined, LN) && off?.granted.flags.notifications === true && same(off?.granted.network, [DATA]) && lan(g) === false && quiet.seen.length === 0
        && r3 === 'granted' && lan(st.get(ID)?.granted) === true && st.get(ID)?.declined === undefined, JSON.stringify([off, r3]));
  }
}

async function optionalDecisions() {
  const ID = 'acme.demo';
  const REQ: PermissionsV1 = { characters: 'all', esi: [S1], network: [DATA] };
  const OPT = { network: [O1], notifications: true };
  const v0 = (version = '1.0.0'): ManifestV1 => mf(REQ, version);                                                   // the required items only
  const v1 = (version = '1.1.0', opt: unknown = OPT, req: PermissionsV1 = REQ): ManifestV1 => mfo(req, opt, version); // the same plus optional items
  const deny: Answer = { decision: 'deny' };
  {
    const st = newStore(); const a = asker(allowing());
    const g = await ensureGrant(st, a.p, v1('1.0.0'), {});
    check('G-opt-allow-all: Allow with every switch on grants the required and the optional items; nothing is declined',
      g !== null && a.seen.length === 1 && same(g.network, [DATA, O1]) && g.flags.notifications && same(g.esi, [S1]) && st.get(ID)?.declined === undefined, JSON.stringify(st.get(ID)));
  }
  {
    const st = newStore(); const a = asker(allowing({ network: [O1] }));
    const g = await ensureGrant(st, a.p, v1('1.0.0'), {});
    check('G-opt-allow-switched-off: a switched-off item is not granted and is declined; the rest is granted',
      g !== null && same(g.network, [DATA]) && g.flags.notifications && same(st.get(ID)?.declined, { network: [O1] }) && st.get(ID)?.granted.network.includes(O1) === false && st.get(ID)?.deniedVersion === undefined,
      JSON.stringify(st.get(ID)));
    const c = g ? pluginCsp(g, { wasm: false }) : '';
    const directive = (d: string) => c.split('; ').find(x => x.startsWith(d + ' ')) ?? '';
    check('G-opt-csp: a declined origin is in neither connect-src nor img-src', g !== null && !directive('connect-src').includes(O1) && !directive('img-src').includes(O1) && directive('connect-src').includes(DATA) && directive('img-src').includes(DATA), c);
    const again = asker();
    const g2 = await ensureGrant(st, again.p, v1('1.0.0'), {});
    const g3 = await ensureGrant(st, again.p, v1('1.2.0'), {}); // a new version whose only new item is the declined one
    check('G-opt-delta-declined: no prompt when the only new items are declined', again.seen.length === 0 && g2 !== null && g3 !== null && !g3.network.includes(O1) && st.get(ID)?.version === '1.2.0' && same(st.get(ID)?.declined, { network: [O1] }),
      JSON.stringify(st.get(ID)));
  }
  {
    const first = asker(allowing()); await ensureGrant(newStore(), first.p, v1('1.0.0'), {});
    const plain = asker(allowing()); await ensureGrant(newStore(), plain.p, v0(), {});
    const st = newStore(); await ensureGrant(st, asker(allowing()).p, v0(), {});
    const upd = asker(allowing()); await ensureGrant(st, upd.p, v1(), {});
    const st2 = newStore(); await ensureGrant(st2, asker(allowing()).p, v0(), {});
    const conf = asker(allowing()); await ensureGrant(st2, conf.p, v1(), {}, undefined, { recordDeny: false });
    const st3 = newStore(); await ensureGrant(st3, asker(allowing()).p, v0(), {});
    const bg = asker(allowing()); await ensureGrant(st3, bg.p, { ...v1(), background: true }, {});
    const st4 = newStore(); await ensureGrant(st4, asker(allowing()).p, mf({ windows: true }), {});
    const rw = asker(allowing()); await ensureGrant(st4, rw.p, mfo({ windows: true }, { network: [O1, O2], notifications: true }, '1.1.0'), {});
    const st5 = newStore(); await ensureGrant(st5, asker(allowing()).p, mf({ windows: true }), {});
    const rr = asker(allowing()); await ensureGrant(st5, rr.p, mfo({ windows: true, network: [DATA] }, { network: [O1] }, '1.1.0'), {});
    const [f, p, u, c, b, w, r] = [first, plain, upd, conf, bg, rw, rr].map(x => x.seen[0]);
    check('G-opt-ask-fields: an install asks required and optional items; optional names them; not optionalOnly',
      f !== undefined && same(f.optional, OPT) && f.optionalOnly !== true && f.resetWhen === undefined && same(f.requested.network, [DATA, O1]) && same(f.delta.network, [DATA, O1]) && f.delta.flags.notifications,
      JSON.stringify(f && { optional: f.optional, optionalOnly: f.optionalOnly, resetWhen: f.resetWhen }));
    check('G-opt-ask-fields: a plugin without optional items gets no optional fields',
      p !== undefined && p.optional === undefined && p.optionalOnly === undefined && p.resetWhen === undefined, JSON.stringify(p && Object.keys(p)));
    check('G-opt-ask-fields: an update with only optional items new is optionalOnly, a staged one too (C-M2); a new background is not',
      u !== undefined && u.optionalOnly === true && same(u.optional, OPT) && same(u.delta.network, [O1]) && u.delta.flags.notifications && u.delta.esi.length === 0 && same(u.requested.network, [DATA, O1])
        && c !== undefined && c.optionalOnly === true && same(c.optional, OPT) && b !== undefined && b.optionalOnly !== true,
      JSON.stringify([u?.optionalOnly, c?.optionalOnly, b?.optionalOnly]));
    check('G-opt-ask-fields: resetWhen names the optional origins when only they fire the reset; absent when the required part fires it',
      w !== undefined && w.reset === true && same(w.resetWhen, [O1, O2]) && w.optionalOnly === true && r !== undefined && r.reset === true && r.resetWhen === undefined && r.optionalOnly !== true,
      JSON.stringify([w?.reset, w?.resetWhen, r?.reset, r?.resetWhen]));
  }
  {
    const st = newStore(); await ensureGrant(st, asker(allowing()).p, v0(), {});
    const before = st.get(ID)!.granted;
    const a = asker(deny);
    const g = await ensureGrant(st, a.p, v1(), {});
    const r = st.get(ID);
    const again = asker();
    const g2 = await ensureGrant(st, again.p, v1(), {});
    check('G-opt-only-deny-runs: Not now on an update with only optional items new: the plugin runs, no deniedVersion, the items are declined',
      a.seen.length === 1 && g !== null && same(g, before) && r?.deniedVersion === undefined && r?.version === '1.1.0' && same(r?.declined, OPT) && again.seen.length === 0 && g2 !== null && same(g2, before),
      JSON.stringify(r));
  }
  {
    const st = newStore(); await ensureGrant(st, asker(allowing({ notifications: true })).p, v1('1.0.0'), {});
    const before = JSON.stringify(st.get(ID)?.granted);
    const a = asker(deny);
    const g = await ensureGrant(st, a.p, v1('1.1.0', { network: [O1, O2], notifications: true }, { ...REQ, esi: [S1, S2] }), {});
    const r = st.get(ID);
    check('G-opt-required-deny-off: a refused required item still turns the plugin off; the old grant and declined stay',
      g === null && a.seen.length === 1 && a.seen[0].optionalOnly !== true && r?.deniedVersion === '1.1.0' && r.version === '1.0.0' && JSON.stringify(r.granted) === before && same(r.declined, { notifications: true }),
      JSON.stringify(r));
  }
  {
    const st = newStore(); const a = asker(deny);
    const g = await ensureGrant(st, a.p, v1('1.0.0'), {}, undefined, { recordDeny: false });
    const st2 = newStore(); const b = asker(deny);
    const g2 = await ensureGrant(st2, b.p, mfo({}, OPT), {}, undefined, { recordDeny: false }); // an install that asks for optional items only
    check('G-opt-install-deny-writes-nothing: Deny on an install writes nothing, also when it asks optional items only',
      g === null && st.get(ID) === undefined && g2 === null && st2.get(ID) === undefined && a.seen[0]?.optionalOnly !== true && b.seen[0]?.optionalOnly !== true);
  }
  {
    // A staged update (a confirm over an installed version) with only optional items new is optionalOnly: no Keep, and Not now applies the update with the
    // items declined. Never a deniedVersion, whatever the installed version is (a revoked one included). A required item new keeps Keep and a Deny that writes nothing.
    const st = newStore(); await ensureGrant(st, asker(allowing()).p, v0(), {});
    const before = JSON.stringify(st.get(ID)?.granted);
    const a = asker(deny);
    const g = await ensureGrant(st, a.p, v1('1.1.0'), {}, undefined, { recordDeny: false, keep: '1.0.0', source: 'market' });
    const r = st.get(ID);
    check('G-opt-confirm-only-not-now: a staged update with only optional items new asks optionalOnly with no keep; Not now applies it with the items declined',
      a.seen.length === 1 && a.seen[0].optionalOnly === true && a.seen[0].keep === undefined && a.seen[0].staged !== undefined && g !== null && JSON.stringify(g) === before
        && r?.deniedVersion === undefined && r?.version === '1.1.0' && same(r?.declined, OPT), JSON.stringify([a.seen[0]?.optionalOnly, a.seen[0]?.keep, r]));
    const st2 = newStore(); await ensureGrant(st2, asker(allowing()).p, v0(), {});
    const b = asker(allowing({ notifications: true }));
    const g2 = await ensureGrant(st2, b.p, v1('1.1.0'), {}, undefined, { recordDeny: false, keep: '1.0.0', source: 'market' });
    check('G-opt-confirm-only-allow: Allow with a switch off grants the rest and declines the one off', g2 !== null && same(g2.network, [DATA, O1]) && !g2.flags.notifications && same(st2.get(ID)?.declined, { notifications: true }));
    const st3 = newStore(); await ensureGrant(st3, asker(allowing()).p, v0(), {});
    const c = asker(deny);
    const g3 = await ensureGrant(st3, c.p, v1('1.1.0', OPT, { ...REQ, esi: [S1, S2] }), {}, undefined, { recordDeny: false, keep: '1.0.0', source: 'market' });
    check('G-opt-confirm-required-keeps-keep: a required item new keeps Keep, no optionalOnly, and a Deny writes nothing',
      g3 === null && c.seen[0]?.optionalOnly !== true && c.seen[0]?.keep === '1.0.0' && st3.get(ID)?.version === '1.0.0' && st3.get(ID)?.deniedVersion === undefined && st3.get(ID)?.declined === undefined, JSON.stringify(st3.get(ID)));
    // A staged update whose author or name changed is reviewed for that change too. Only optional items are new, but the ask still offers Keep with the
    // switches, and Keep keeps the old version: nothing written, the plugin is not moved to the new author's version by a refusal.
    for (const identity of [{ manual: false, author: { from: 'Alice', to: 'Mallory' } }, { manual: false, name: { from: 'Demo', to: 'Demo Two' } }]) {
      const st4 = newStore(); await ensureGrant(st4, asker(allowing()).p, v0(), {});
      const r0 = JSON.stringify(st4.get(ID));
      const e = asker(deny);
      const g4 = await ensureGrant(st4, e.p, v1('1.1.0'), {}, undefined, { recordDeny: false, keep: '1.0.0', source: 'market', identity });
      check(`G-opt-confirm-identity-keeps-keep (${Object.keys(identity).join('+')}): an identity change with optional items new keeps Keep, no optionalOnly; Keep keeps the old version`,
        e.seen.length === 1 && e.seen[0].optionalOnly !== true && e.seen[0].keep === '1.0.0' && e.seen[0].identity !== undefined && same(e.seen[0].optional, OPT)
          && g4 === null && JSON.stringify(st4.get(ID)) === r0, JSON.stringify([e.seen[0]?.optionalOnly, e.seen[0]?.keep, st4.get(ID)]));
    }
    // A staged update whose required part fires the permission reset (it starts to provide a service, a way out of its own) is no optional-only ask: Keep is offered,
    // and Keep wipes nothing and keeps the old version. As an optional-only ask, Not now would apply the update and wipe the old data.
    {
      const st5 = newStore(); await ensureGrant(st5, asker(allowing()).p, mf({ windows: true }), {});
      const r0 = JSON.stringify(st5.get(ID));
      const svcNext = { ...mfo({ windows: true }, { network: [O1] }, '1.1.0'), contributes: { services: [{ id: 'x.y', version: '1.0.0', methods: {} }] } } as ManifestV1;
      const f = asker(deny);
      const wipes: boolean[] = [];
      const g5 = await ensureGrant(st5, f.p, svcNext, {}, { wipe: p => { wipes.push(p); } }, { recordDeny: false, keep: '1.0.0', source: 'market' });
      check('G-opt-confirm-reset-keeps-keep: a staged update whose required part fires the reset keeps Keep with the switches; Keep wipes nothing and keeps 1.0.0',
        f.seen.length === 1 && f.seen[0].reset === true && f.seen[0].resetWhen === undefined && f.seen[0].optionalOnly !== true && f.seen[0].keep === '1.0.0' && same(f.seen[0].optional, { network: [O1] })
          && g5 === null && wipes.length === 0 && JSON.stringify(st5.get(ID)) === r0, JSON.stringify([f.seen[0]?.optionalOnly, f.seen[0]?.keep, wipes, st5.get(ID)]));
      // the control: when only the optional origin fires the reset, the staged ask is optional-only (no Keep), and Not now applies it and wipes nothing
      const st6 = newStore(); await ensureGrant(st6, asker(allowing()).p, mf({ windows: true }), {});
      const h = asker(deny);
      const wipes6: boolean[] = [];
      const g6 = await ensureGrant(st6, h.p, mfo({ windows: true }, { network: [O1] }, '1.1.0'), {}, { wipe: p => { wipes6.push(p); } }, { recordDeny: false, keep: '1.0.0', source: 'market' });
      check('G-opt-confirm-reset-optional-only: when only the optional origin fires the reset the staged ask is optional-only (no Keep); Not now applies it and wipes nothing',
        h.seen[0]?.optionalOnly === true && h.seen[0].keep === undefined && same(h.seen[0].resetWhen, [O1]) && g6 !== null && wipes6.length === 0 && st6.get(ID)?.version === '1.1.0',
        JSON.stringify([h.seen[0]?.optionalOnly, h.seen[0]?.keep, h.seen[0]?.resetWhen, wipes6]));
    }
  }
  {
    // A first start that is no confirm (a bundled plugin, no record yet) of a manifest whose every item is optional: nothing required is new, so the ask is
    // optionalOnly and Not now runs the plugin with an empty grant, no deniedVersion, and the items declined (the next start asks nothing).
    const only = { ...mf({}), permissions: { optional: { network: [O1], notifications: true } } } as unknown as ManifestV1;
    const st = newStore(); const a = asker(deny);
    const g = await ensureGrant(st, a.p, only, {}, undefined, { source: 'bundled' });
    const r = st.get(ID);
    const again = asker();
    const g2 = await ensureGrant(st, again.p, only, {}, undefined, { source: 'bundled' });
    const st2 = newStore(); const b = asker(allowing({ notifications: true }));
    const g3 = await ensureGrant(st2, b.p, only, {}, undefined, { source: 'bundled' });
    check('G-opt-first-start-optional-only: a bundled first start with only optional items is optionalOnly; Not now runs the plugin, no deniedVersion, the items declined (L3)',
      isEmpty(requested(only)) && a.seen.length === 1 && a.seen[0].optionalOnly === true && a.seen[0].previous === undefined && same(a.seen[0].optional, OPT)
        && g !== null && isEmpty(g) && r?.version === '1.0.0' && r.deniedVersion === undefined && same(r.declined, OPT) && again.seen.length === 0 && g2 !== null && isEmpty(g2)
        && b.seen[0]?.optionalOnly === true && g3 !== null && same(g3.network, [O1]) && !g3.flags.notifications && same(st2.get(ID)?.declined, { notifications: true }),
      JSON.stringify([a.seen[0]?.optionalOnly, r, g2 === null, b.seen[0]?.optionalOnly, st2.get(ID)?.declined]));
  }
  {
    const st = newStore(); const a = asker(allowing({ notifications: true }));
    const g = await ensureGrant(st, a.p, v1('1.0.0'), {}, undefined, { recordDeny: false, fresh: true });
    const stale = newStore();
    stale.set({ pluginId: ID, version: '0.9.0', granted: emptyGranted(), decidedAt: 'x', declined: { network: [O1] } });
    const g2 = await ensureGrant(stale, asker(allowing()).p, v1('1.0.0'), {}, undefined, { recordDeny: false, fresh: true });
    check('G-opt-install-allow-declined: an install Allow with a switch off records it; a stale record\'s declined is not carried over',
      g !== null && !g.flags.notifications && same(g.network, [DATA, O1]) && same(st.get(ID)?.declined, { notifications: true }) && g2 !== null && g2.network.includes(O1) && stale.get(ID)?.declined === undefined,
      JSON.stringify([st.get(ID)?.declined, stale.get(ID)?.declined]));
  }
  {
    const st = newStore(); const a = asker(allowing({ esi: [S1, S2], network: [DATA, O2], clipboard: ['read'] })); // required items, a foreign origin, a kind the manifest does not list as optional
    const g = await ensureGrant(st, a.p, v1('1.0.0'), {});
    const st2 = newStore();
    const g2 = await ensureGrant(st2, asker(allowing('everything')).p, v1('1.0.0'), {}); // unreadable: every new optional item is declined (fail closed)
    const st3 = newStore(); await ensureGrant(st3, asker(allowing()).p, v1('1.0.0'), {});
    const g3 = await ensureGrant(st3, asker(allowing({ network: [O1], notifications: true })).p, v1('1.1.0', OPT, { ...REQ, esi: [S1, S2] }), {}); // names granted items, not offered
    // A `declined` not written exactly as the host keeps a set reads as unreadable (every new optional item declined), never as the part of it that cleans up
    const probes: unknown[] = [{ network: O1 }, { network: ['https://IMAGES.evetech.net'] }, { network: [O1, O1] }, { network: [O1], ai: true }, { notifications: 'true' }, [O1]];
    const probed = await Promise.all(probes.map(async p => { const s = newStore(); const pg = await ensureGrant(s, asker(allowing(p)).p, v1('1.0.0'), {}); return { pg, d: s.get(ID)?.declined }; }));
    const badProbes = probed.map((x, i) => [x, i] as const).filter(([x]) => x.pg === null || !same(x.pg.network, [DATA]) || x.pg.flags.notifications || !same(x.d, OPT)).map(([x, i]) => `${JSON.stringify(probes[i])}: ${JSON.stringify([x.pg?.network, x.d])}`);
    check('G-opt-answer-extra-ignored: an answer declines only the new optional items it was offered; an unreadable one declines all of them (S2)',
      g !== null && same(g.esi, [S1]) && same(g.network, [DATA, O1]) && g.flags.notifications && g.clipboard.length === 0 && st.get(ID)?.declined === undefined
        && g2 !== null && same(g2.network, [DATA]) && !g2.flags.notifications && same(st2.get(ID)?.declined, OPT)
        && g3 !== null && g3.network.includes(O1) && g3.flags.notifications && same(g3.esi, [S1, S2]) && st3.get(ID)?.declined === undefined,
      JSON.stringify([g?.network, st2.get(ID)?.declined, st3.get(ID)?.declined]));
    check('G-opt-answer-extra-ignored: a declined kind that is not a list, a non-canonical or duplicate item, an unknown kind or a list declines every new optional item (M2)',
      badProbes.length === 0, badProbes.join(' | '));
  }
  {
    let k = 0;
    const run = async (answer: Answer, failWrite = false, next: ManifestV1 = mfo({ windows: true }, { network: [O1] }, '1.1.0')) => hush(async () => {
      const f = path.join(dir, `opt-reset-${k++}.json`);
      let fail = false;
      const st = new GrantStore(f, { readFileSync: (file, enc) => fs.readFileSync(file, enc), write: (file, data) => { if (fail) throw new Error('disk full'); writeFileAtomic(file, data); } });
      st.load();
      await ensureGrant(st, asker(allowing()).p, mf({ windows: true }), {}); // sees names, no way out
      const wipes: boolean[] = [];
      fail = failWrite;
      const a = asker(answer);
      const g = await ensureGrant(st, a.p, next, {}, { wipe: p => { wipes.push(p); } });
      return { g, wipes, rec: st.get(ID), ask: a.seen[0] };
    });
    const on = await run(allowing()), onUnsaved = await run(allowing(), true), off = await run(allowing({ network: [O1] })), offUnsaved = await run(allowing({ network: [O1] }), true), notNow = await run(deny);
    check('G-opt-reset-final: the optional origin on wipes once (asked) and the record must reach the disk (setSaved)',
      on.g !== null && on.g.network.includes(O1) && same(on.wipes, [true]) && on.rec?.version === '1.1.0' && on.ask?.reset === true && same(on.ask.resetWhen, [O1])
        && onUnsaved.g === null && same(onUnsaved.wipes, [true]) && onUnsaved.rec?.version === '1.0.0',
      JSON.stringify([on.wipes, onUnsaved.g, onUnsaved.rec?.version]));
    check('G-opt-reset-final: switched off it wipes nothing (a plain write); Not now wipes nothing',
      off.g !== null && off.wipes.length === 0 && same(off.rec?.declined, { network: [O1] }) && offUnsaved.g !== null && offUnsaved.wipes.length === 0
        && notNow.g !== null && notNow.wipes.length === 0 && notNow.rec?.deniedVersion === undefined && same(notNow.rec?.declined, { network: [O1] }),
      JSON.stringify([off.wipes, offUnsaved.g === null, notNow.wipes, notNow.rec]));
    // The update also starts to provide a service, a way out of its own: the required part fires the reset, so Not now (the plugin runs) still wipes
    const svcNext = { ...mfo({ windows: true }, { network: [O1] }, '1.1.0'), contributes: { services: [{ id: 'x.y', version: '1.0.0', methods: {} }] } } as ManifestV1;
    const svc = await run(deny, false, svcNext), svcUnsaved = await run(deny, true, svcNext);
    check('G-opt-reset-final: Not now on an update whose required part fires the reset wipes once (asked), runs, and the record must reach the disk (setSaved)',
      svc.ask?.optionalOnly === true && svc.ask.reset === true && svc.ask.resetWhen === undefined && svc.g !== null && !svc.g.network.includes(O1) && same(svc.wipes, [true])
        && svc.rec?.version === '1.1.0' && svc.rec.deniedVersion === undefined && svc.rec.provides === true && same(svc.rec.declined, { network: [O1] })
        && svcUnsaved.g === null && same(svcUnsaved.wipes, [true]) && svcUnsaved.rec?.version === '1.0.0' && svcUnsaved.rec.deniedVersion === undefined,
      JSON.stringify([svc.ask?.optionalOnly, svc.ask?.resetWhen, svc.wipes, svc.rec, svcUnsaved.g === null, svcUnsaved.wipes, svcUnsaved.rec?.version]));
  }
  {
    const st = newStore(); await ensureGrant(st, asker(allowing()).p, v0(), {});
    const yes = reviewNeeded(st, v1(), {});
    await ensureGrant(st, asker(deny).p, v1(), {}); // Not now: both declined
    const no = reviewNeeded(st, v1('1.2.0'), {});
    const yes2 = reviewNeeded(st, v1('1.3.0', { network: [O1, O2], notifications: true }), {});
    check('G-opt-review-needed: a new optional item is reviewed; an update whose only new items are declined is not', yes && !no && yes2, JSON.stringify([yes, no, yes2]));
  }
  {
    const st = newStore(); await ensureGrant(st, asker(allowing(OPT)).p, v1('1.0.0'), {}); // both declined
    const a = asker();
    const g = await ensureGrant(st, a.p, v1('1.1.0', { notifications: true }), {}); // the manifest no longer lists O1
    const cut = st.get(ID)?.declined;
    const b = asker(deny);
    const g2 = await ensureGrant(st, b.p, mf({ ...REQ, notifications: true }, '1.2.0'), {}); // notifications is required now
    const denied = st.get(ID);
    const c = asker(allowing());
    const g3 = await ensureGrant(st, c.p, mf({ ...REQ, notifications: true }, '1.3.0'), {});
    const st2 = newStore(); await ensureGrant(st2, asker(allowing()).p, mf({ ...REQ, network: [DATA, O1] }), {});
    const d = asker();
    const g4 = await ensureGrant(st2, d.p, v1('1.1.0', { network: [O1] }), {}); // O1 moves from required to optional
    check('G-opt-declined-cut: every write cuts declined to the manifest\'s optional items',
      a.seen.length === 0 && g !== null && same(cut, { notifications: true }), JSON.stringify(cut));
    check('G-opt-declined-cut: optional to required is asked as required (Deny turns the plugin off, Allow grants it and clears declined)',
      g2 === null && b.seen.length === 1 && b.seen[0].delta.flags.notifications && b.seen[0].optionalOnly !== true && denied?.deniedVersion === '1.2.0'
        && g3 !== null && g3.flags.notifications && c.seen.length === 1 && st.get(ID)?.declined === undefined,
      JSON.stringify([denied, st.get(ID)]));
    check('G-opt-declined-cut: required to optional keeps the granted item with no question', d.seen.length === 0 && g4 !== null && same(g4.network, [DATA, O1]) && st2.get(ID)?.declined === undefined, JSON.stringify(st2.get(ID)));
  }
  {
    const st = newStore(); await ensureGrant(st, asker(allowing({ notifications: true })).p, v1('1.0.0'), {});
    const before = JSON.stringify(st.get(ID));
    const bad: PermissionPrompter = { ask: async () => { throw Object.assign(new Error('x'), { code: 'BOOM' }); } };
    const g = await hush(() => ensureGrant(st, bad, v1('1.1.0', { network: [O1, O2], notifications: true }), {})); // an optional-only ask
    check('G-opt-failed-prompt: a prompt that fails is not an answer: null, nothing written, declined untouched', g === null && JSON.stringify(st.get(ID)) === before, JSON.stringify(st.get(ID)));
  }
  {
    const chatOpt = mfo({ logs: ['chatlogs'] }, { network: [O1] });
    const st = newStore();
    const g = await ensureGrant(st, asker(allowing({ network: [O1] })).p, chatOpt, {});
    check('G-opt-htm1: a declined optional origin never unlocks chatlogs', g !== null && g.network.length === 0 && !g.logs.includes('chatlogs') && !namespacesFor(g, IMPLEMENTED, chatOpt).includes('chat') && same(st.get(ID)?.declined, { network: [O1] }),
      JSON.stringify(st.get(ID)));
  }
  {
    const f = path.join(dir, 'opt-older-host.json');
    await ensureGrant(newStoreAt(f), asker(allowing({ network: [O1] })).p, v1('1.0.0'), {});
    const raw = JSON.parse(fs.readFileSync(f, 'utf8')) as { plugins: Record<string, Record<string, unknown>> };
    delete raw.plugins[ID].declined; // an older host wrote the record back without the field
    fs.writeFileSync(f, JSON.stringify(raw));
    const a = asker(deny);
    const g = await ensureGrant(newStoreAt(f), a.p, v1('1.0.0'), {});
    check('G-opt-record-unknown-field-dropped: after an older host dropped declined, the next start asks again for what is not granted (never wider)',
      a.seen.length === 1 && same(a.seen[0].delta.network, [O1]) && a.seen[0].optionalOnly === true && g !== null && !g.network.includes(O1), JSON.stringify(a.seen[0]?.delta.network));
  }
}

// Optional permissions: a kind revoke or Allow acts on the required items of that kind only.
async function optionalKinds() {
  const ID = 'acme.demo';
  const S3 = 'esi-ui.write_waypoint.v1';
  const code = async (f: () => Promise<unknown>): Promise<string> => { try { await f(); return 'none'; } catch (e) { return (e as { code?: string }).code ?? 'error'; } };
  {
    const m = mfo({ characters: 'all', esi: [S1], network: [DATA] }, { network: [O1, O2] });
    const st = newStore();
    await ensureGrant(st, asker(allowing({ network: [O2] })).p, m, {});
    await revokeGrant(st, m, 'network');
    const r = st.get(ID);
    const again = asker();
    const g = await ensureGrant(st, again.p, m, {});
    check('GR-opt-revoke-network-keeps-optional: Revoke Hosts drops the required origins; a granted optional origin and declined stay',
      same(r?.granted.network, [O1]) && same(r?.declined, { network: [O2] }) && same(r?.revoked, ['network']) && again.seen.length === 0 && g !== null && same(g.network, [O1]),
      JSON.stringify(r));
    const seen: Granted[] = [];
    const res = await allowGrant(st, { ask: async q => { seen.push(q.delta); return { decision: 'allow' }; } }, m, {}, ['network']);
    const a = st.get(ID);
    check('GR-opt-allow-network-required-only: R18 re-grants the required origins only; a declined optional origin stays declined',
      res === 'granted' && seen.length === 1 && same(seen[0].network, [DATA]) && same(a?.granted.network, [DATA, O1]) && same(a?.declined, { network: [O2] }) && a?.revoked === undefined,
      JSON.stringify([seen[0]?.network, a]));
    // a stale declined entry for an item the manifest now requires is cut by the Allow, so the required origin it grants is kept
    const st2 = newStore();
    const m2 = mf({ characters: 'all', esi: [S1], network: [DATA, O1] });
    await ensureGrant(st2, asker(allowing()).p, m2, {});
    await revokeGrant(st2, m2, 'network');
    st2.set({ ...st2.get(ID)!, declined: { network: [O1] } });
    const res2 = await allowGrant(st2, asker(allowing()).p, m2, {}, ['network']);
    check('GR-opt-allow-network-required-only: a stale declined entry for a required item is cut, the item granted', res2 === 'granted' && same(st2.get(ID)?.granted.network, [DATA, O1]) && st2.get(ID)?.declined === undefined,
      JSON.stringify(st2.get(ID)));
  }
  {
    const m = mfo({ characters: 'all', esi: [S1] }, { esi: [S2, S3] });
    const st = newStore();
    await ensureGrant(st, asker(allowing({ esi: [S3] })).p, m, {});
    await revokeGrant(st, m, 'esi');
    const r = st.get(ID);
    const seen: Granted[] = [];
    await allowGrant(st, { ask: async q => { seen.push(q.delta); return { decision: 'allow' }; } }, m, {}, ['esi']);
    const a = st.get(ID);
    check('GR-opt-esi-kind: Revoke Scopes drops the required scopes only; Allow re-grants them; the optional scopes and declined stay',
      same(r?.granted.esi, [S2]) && same(r?.declined, { esi: [S3] }) && same(seen[0]?.esi, [S1]) && same(a?.granted.esi, [S1, S2]) && same(a?.declined, { esi: [S3] }),
      JSON.stringify([r?.granted.esi, seen[0]?.esi, a?.granted.esi, a?.declined]));
    const rc = newStore();
    await ensureGrant(rc, asker(allowing()).p, m, {});
    await revokeGrant(rc, m, 'characters');
    check('GR-opt-esi-kind: a Characters revoke leaves the optional scopes in the grant (R-K)', same(rc.get(ID)?.granted.esi, [S1, S2, S3]) && rc.get(ID)?.granted.characters === 'none', JSON.stringify(rc.get(ID)?.granted));
  }
  {
    const allOpt = mfo({ characters: 'all' }, { network: [O1], esi: [S1] });
    const st = newStore();
    await ensureGrant(st, asker(allowing()).p, allOpt, {});
    const kinds = declaredKinds(allOpt);
    check('GR-opt-declared-kinds: a kind that is all optional declares no kind row and cannot be revoked as a kind',
      !kinds.includes('network') && !kinds.includes('esi') && kinds.includes('characters') && (await code(() => revokeGrant(st, allOpt, 'network'))) === 'bad_params' && (await code(() => revokeGrant(st, allOpt, 'esi'))) === 'bad_params'
        && declaredKinds(mfo({ network: [DATA] }, { network: [O1] })).includes('network'),
      JSON.stringify(kinds));
  }
}

// Optional permissions: allow or decline single optional items (the Privacy switch and permissions.request go through these).
async function optionalItems() {
  const ID = 'acme.demo';
  const REQ: PermissionsV1 = { characters: 'all', esi: [S1], network: [DATA] };
  const OPT: OptionalSet = { network: [O1], notifications: true };
  const m = mfo(REQ, OPT);
  const code = async (f: () => Promise<unknown>): Promise<string> => { try { await f(); return 'none'; } catch (e) { return (e as { code?: string }).code ?? 'error'; } };
  const declinedAll = async (): Promise<GrantStore> => { const st = newStore(); await ensureGrant(st, asker(allowing(OPT)).p, m, {}); return st; };
  {
    const st = await declinedAll();
    const a = asker(allowing());
    const r = await allowOptional(st, a.p, m, {}, { network: [O1] });
    const q = a.seen[0];
    check('GR-opt-allow-asks-once: one optionalOnly ask for exactly the items; Allow grants them and takes them out of declined',
      r === 'granted' && a.seen.length === 1 && q?.optionalOnly === true && same(q.delta.network, [O1]) && !q.delta.flags.notifications && q.delta.esi.length === 0 && same(q.requested.network, [DATA, O1])
        && same(st.get(ID)?.granted.network, [DATA, O1]) && same(st.get(ID)?.declined, { notifications: true }) && st.get(ID)?.deniedVersion === undefined,
      JSON.stringify([q?.delta.network, st.get(ID)?.declined]));
    const b = asker(allowing());
    const r2 = await allowOptional(st, b.p, m, {}, { network: [O1] });
    check('GR-opt-allow-already: every item granted already: granted, no prompt', r2 === 'granted' && b.seen.length === 0);
    // The ask says who started it; the default is the plugin (the request path), a Privacy switch names the user
    const st5 = await declinedAll(), st6 = await declinedAll();
    const d1 = asker(allowing()), d2 = asker(allowing());
    await allowOptional(st5, d1.p, m, {}, { network: [O1] });
    await allowOptional(st6, d2.p, m, {}, { network: [O1] }, undefined, 'user');
    check('GR-opt-allow-by: the ask carries who started it: plugin by default, user when a Privacy switch asked', d1.seen[0]?.by === 'plugin' && d2.seen[0]?.by === 'user', JSON.stringify([d1.seen[0]?.by, d2.seen[0]?.by]));
  }
  {
    const st = await declinedAll();
    const before = JSON.stringify(st.get(ID)?.granted);
    const r = await allowOptional(st, asker({ decision: 'deny' }).p, m, {}, OPT);
    const fresh = newStore(); // a record that lost declined (an older host): Not now declines the items asked
    fresh.set({ pluginId: ID, version: '1.0.0', granted: { ...requested(m), network: [DATA] }, decidedAt: 'x' });
    const r2 = await allowOptional(fresh, asker({ decision: 'deny' }).p, m, {}, { network: [O1] });
    check('GR-opt-allow-not-now: kept; nothing granted; the items join declined', r === 'kept' && JSON.stringify(st.get(ID)?.granted) === before && same(st.get(ID)?.declined, OPT)
      && r2 === 'kept' && same(fresh.get(ID)?.declined, { network: [O1] }) && same(fresh.get(ID)?.granted.network, [DATA]), JSON.stringify([st.get(ID)?.declined, fresh.get(ID)?.declined]));
  }
  {
    const st = await declinedAll();
    const r = await allowOptional(st, asker(allowing({ notifications: true })).p, m, {}, OPT);
    const st2 = await declinedAll();
    const before = JSON.stringify(st2.get(ID));
    const r2 = await allowOptional(st2, asker(allowing(OPT)).p, m, {}, OPT);
    const st3 = await declinedAll();
    const r3 = await allowOptional(st3, asker(allowing('all')).p, m, {}, OPT); // an unreadable declined declines every item asked
    const probes: unknown[] = [{ network: O1 }, { network: ['https://IMAGES.evetech.net'] }, { notifications: 1 }]; // not written exactly as a set
    const probed = await Promise.all(probes.map(async p => { const s = await declinedAll(); const pr = await allowOptional(s, asker(allowing(p)).p, m, {}, OPT); return { pr, rec: s.get(ID) }; }));
    check('GR-opt-allow-partial: a switched-off item stays declined; with every switch off nothing is granted (kept)',
      r === 'granted' && same(st.get(ID)?.granted.network, [DATA, O1]) && !st.get(ID)?.granted.flags.notifications && same(st.get(ID)?.declined, { notifications: true })
        && r2 === 'kept' && same(JSON.parse(before).granted, st2.get(ID)?.granted) && same(st2.get(ID)?.declined, OPT) && r3 === 'kept' && same(st3.get(ID)?.declined, OPT),
      JSON.stringify([r, st.get(ID)?.declined, r2, r3]));
    check('GR-opt-allow-partial: a declined not written exactly as a set declines every item asked (M2)',
      probed.every(x => x.pr === 'kept' && same(x.rec?.declined, OPT) && same(x.rec?.granted.network, [DATA]) && !x.rec?.granted.flags.notifications), JSON.stringify(probed.map(x => [x.pr, x.rec?.declined])));
  }
  {
    const st = await declinedAll();
    const before = JSON.stringify(st.get(ID));
    const a = asker(allowing());
    const codes = [
      await code(() => allowOptional(st, a.p, m, {}, { esi: [S1] })),                      // a required item
      await code(() => allowOptional(st, a.p, m, {}, { network: [O2] })),                  // not in the manifest
      await code(() => allowOptional(st, a.p, m, {}, {})),                                 // empty
      await code(() => allowOptional(st, a.p, m, {}, { network: ['https://IMAGES.evetech.net'] })), // not canonical
      await code(() => allowOptional(st, a.p, m, {}, { network: [O1, O1] })),              // a duplicate
      await code(() => allowOptional(st, a.p, m, {}, { network: [O1], ai: true } as unknown as OptionalSet)), // an unknown kind
      await code(() => allowOptional(st, a.p, m, {}, 'network' as unknown as OptionalSet)),
      await code(() => allowOptional(st, a.p, m, {}, { notifications: false } as unknown as OptionalSet)),
      await code(() => allowOptional(newStore(), a.p, m, {}, { network: [O1] })),          // no grant
    ];
    check('GR-opt-allow-not-optional: an item that is not one of the manifest\'s optional items is bad_params, with no prompt',
      same(codes, ['bad_params', 'bad_params', 'bad_params', 'bad_params', 'bad_params', 'bad_params', 'bad_params', 'bad_params', 'not_found']) && a.seen.length === 0 && JSON.stringify(st.get(ID)) === before,
      JSON.stringify(codes));
  }
  {
    const W = mfo({ windows: true }, { network: [O1] });
    const run = async (hooks: (steps: string[]) => GrantHooks, failWrite = false) => hush(async () => {
      const steps: string[] = [];
      let fail = false;
      const f = path.join(dir, `opt-allow-reset-${steps.length}-${Math.random().toString(36).slice(2)}.json`);
      const st = new GrantStore(f, { readFileSync: (file, enc) => fs.readFileSync(file, enc), write: (file, data) => { if (fail) throw new Error('disk full'); steps.push('write'); writeFileAtomic(file, data); } });
      st.load();
      await ensureGrant(st, asker(allowing({ network: [O1] })).p, W, {}); // sees names, the origin declined: no way out
      steps.length = 0;
      const before = JSON.stringify(st.get(ID));
      fail = failWrite;
      const a = asker(allowing());
      const r = await allowOptional(st, a.p, W, {}, { network: [O1] }, hooks(steps));
      return { r, steps, st, before, ask: a.seen[0] };
    });
    const ok = await run(steps => ({ beforeWipe: () => { steps.push('teardown'); }, wipe: p => { steps.push(`wipe:${p}`); } }));
    const thrown = await run(steps => ({ beforeWipe: () => { steps.push('teardown'); }, wipe: () => { steps.push('wipe'); throw new Error('disk'); } }));
    const unsaved = await run(steps => ({ beforeWipe: () => { steps.push('teardown'); }, wipe: () => { steps.push('wipe'); } }), true);
    check('GR-opt-allow-reset: a later Allow of an optional origin that fires A5: teardown and wipe before the record is saved for good',
      ok.r === 'granted' && same(ok.steps, ['teardown', 'wipe:true', 'write']) && ok.ask?.reset === true && same(ok.ask.resetWhen, [O1]) && same(ok.st.get(ID)?.granted.network, [O1]) && ok.st.get(ID)?.declined === undefined,
      JSON.stringify([ok.r, ok.steps, ok.ask?.reset, ok.ask?.resetWhen]));
    check('GR-opt-allow-reset: a wipe that throws, or a record that cannot be saved, answers kept and leaves the record as it was',
      thrown.r === 'kept' && same(thrown.steps, ['teardown', 'wipe']) && JSON.stringify(thrown.st.get(ID)) === thrown.before
        && unsaved.r === 'kept' && same(unsaved.steps, ['teardown', 'wipe']) && JSON.stringify(unsaved.st.get(ID)) === unsaved.before,
      JSON.stringify([thrown.r, thrown.steps, unsaved.r, unsaved.steps]));
  }
  {
    // The reset follows the grant that is stored. Not now, or Allow with the origin switched off (notifications on), adds no way out: no teardown, no wipe, a
    // plain write (a failed one is logged, not thrown), and declined holds O1.
    const W2 = mfo({ windows: true }, { network: [O1], notifications: true });
    const both: OptionalSet = { network: [O1], notifications: true };
    const run = async (answer: Answer, failWrite = false) => hush(async () => {
      const steps: string[] = [];
      let fail = false;
      const f = path.join(dir, `opt-allow-noreset-${Math.random().toString(36).slice(2)}.json`);
      const st = new GrantStore(f, { readFileSync: (file, enc) => fs.readFileSync(file, enc), write: (file, data) => { if (fail) { steps.push('write-failed'); throw new Error('disk full'); } steps.push('write'); writeFileAtomic(file, data); } });
      st.load();
      await ensureGrant(st, asker(allowing(both)).p, W2, {}); // sees names, both declined: no way out
      const { declined: _d, ...lost } = st.get(ID)!; // an older host dropped declined, so the refusal itself writes it back
      st.set(lost);
      steps.length = 0;
      fail = failWrite;
      const a = asker(answer);
      const r = await code(() => allowOptional(st, a.p, W2, {}, both, { beforeWipe: () => { steps.push('teardown'); }, wipe: () => { steps.push('wipe'); } }));
      return { r, steps, rec: st.get(ID), ask: a.seen[0] };
    });
    const notNow = await run({ decision: 'deny' }), notNowFail = await run({ decision: 'deny' }, true);
    const o1Off = await run(allowing({ network: [O1] })), o1OffFail = await run(allowing({ network: [O1] }), true);
    check('GR-opt-allow-noreset: Not now, or Allow with the origin off, adds no way out: no teardown, no wipe, a plain write, declined holds O1 (L1)',
      notNow.ask?.reset === true && same(notNow.ask.resetWhen, [O1]) && notNow.r === 'none' && same(notNow.steps, ['write']) && same(notNow.rec?.declined, both) && notNow.rec?.granted.network.length === 0
        && notNowFail.r === 'none' && same(notNowFail.steps, ['write-failed']) && same(notNowFail.rec?.declined, both)
        && o1Off.r === 'none' && same(o1Off.steps, ['write']) && same(o1Off.rec?.declined, { network: [O1] }) && o1Off.rec?.granted.flags.notifications === true && o1Off.rec.granted.network.length === 0
        && o1OffFail.r === 'none' && same(o1OffFail.steps, ['write-failed']) && same(o1OffFail.rec?.declined, { network: [O1] }) && o1OffFail.rec?.granted.flags.notifications === true,
      JSON.stringify([notNow.r, notNow.steps, notNowFail.r, notNowFail.steps, o1Off.r, o1Off.steps, o1OffFail.r, o1OffFail.steps]));
  }
  {
    const f = path.join(dir, 'opt-decline.json');
    const st = newStoreAt(f);
    await ensureGrant(st, asker(allowing()).p, m, {});
    const heard: string[] = [];
    st.onChange((_id, k) => heard.push(k));
    await declineOptional(st, m, { network: [O1] });
    const back = newStoreAt(f).get(ID);
    check('GR-opt-decline: the item leaves granted and joins declined, on disk at once',
      same(st.get(ID)?.granted.network, [DATA]) && st.get(ID)?.granted.flags.notifications === true && same(st.get(ID)?.declined, { network: [O1] }) && same(back?.granted.network, [DATA]) && same(back?.declined, { network: [O1] }) && same(heard, ['set']),
      JSON.stringify(back));
    const codes = [await code(() => declineOptional(st, m, { esi: [S1] })), await code(() => declineOptional(st, m, { network: [O2] })), await code(() => declineOptional(st, m, {})), await code(() => declineOptional(newStore(), m, { network: [O1] }))];
    // a store that cannot reach the disk refuses it `unavailable` (isNotSaved) and changes nothing
    const fr = path.join(dir, 'opt-decline-ro.json');
    await ensureGrant(newStoreAt(fr), asker(allowing()).p, m, {});
    const disk = fs.readFileSync(fr, 'utf8');
    const ro = new GrantStore(fr, { win32: true, sleep: () => {}, readFileSync: () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } });
    await hush(async () => { ro.load(); await ensureGrant(ro, asker(allowing()).p, m, {}); });
    const mem = JSON.stringify(ro.get(ID));
    let err: unknown;
    await hush(async () => { try { await declineOptional(ro, m, { network: [O1] }); } catch (e) { err = e; } });
    check('GR-opt-decline: bad items are bad_params, no grant is not_found; a store that cannot be written throws unavailable and changes nothing',
      same(codes, ['bad_params', 'bad_params', 'bad_params', 'not_found']) && (err as { code?: string } | undefined)?.code === 'unavailable' && isNotSaved(err) && JSON.stringify(ro.get(ID)) === mem && fs.readFileSync(fr, 'utf8') === disk,
      JSON.stringify([codes, (err as { code?: string } | undefined)?.code]));
  }
  {
    const st = await declinedAll();
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const order: string[] = [];
    const slow: PermissionPrompter = { ask: async () => { order.push('ask'); await gate; order.push('answer'); return { decision: 'allow' }; } };
    const pa = allowOptional(st, slow, m, {}, { network: [O1] }).then(r => { order.push(`allow:${r}`); });
    const pd = declineOptional(st, m, { network: [O1] }).then(() => { order.push('decline'); });
    for (let i = 0; i < 5; i++) await new Promise<void>(r => setImmediate(r));
    const pending = grantPending(st, ID), early = [...order];
    release();
    await Promise.all([pa, pd]);
    check('GR-opt-queued: allow and decline run one after the other in the plugin\'s queue', pending && same(early, ['ask']) && same(order, ['ask', 'answer', 'allow:granted', 'decline'])
      && same(st.get(ID)?.granted.network, [DATA]) && same(st.get(ID)?.declined, OPT), JSON.stringify(order));
  }
  {
    const st = await declinedAll();
    const before = JSON.stringify(st.get(ID));
    const bad: PermissionPrompter = { ask: async () => { throw Object.assign(new Error('x'), { code: 'BOOM' }); } };
    const c = await hush(() => code(() => allowOptional(st, bad, m, {}, { network: [O1] })));
    check('GR-opt-prompter-fails: a prompt that cannot be shown throws unavailable and changes nothing', c === 'unavailable' && JSON.stringify(st.get(ID)) === before, c);
  }
}

// Optional permissions, (2026-11-09): allowOptional and declineOptional act only on the record of the version they name and of a plugin that runs,
// never write over a record that changed while the prompt was open, and a refusal changes `declined` only (no wipe).
async function optionalLive() {
  const ID = 'acme.demo';
  const REQ: PermissionsV1 = { characters: 'all', esi: [S1], network: [DATA] };
  const deny: Answer = { decision: 'deny' };
  const code = async (f: () => Promise<unknown>): Promise<string> => { try { await f(); return 'none'; } catch (e) { return (e as { code?: string }).code ?? 'error'; } };
  {
    const v1 = mfo(REQ, { network: [O1] }, '1.0.0'), v2 = mfo(REQ, { notifications: true }, '2.0.0'); // v2 no longer lists O1
    const st = newStore();
    await ensureGrant(st, asker(allowing({ network: [O1] })).p, v1, {});
    await ensureGrant(st, asker(allowing()).p, v2, {});
    const before = JSON.stringify(st.get(ID));
    const a = asker(allowing());
    const c = await code(() => allowOptional(st, a.p, v1, {}, { network: [O1] })); // a call for v1 that runs after the update
    check('GR-opt-stale-version: an allow for another version than the record\'s is not_found, with no prompt and no write (P3)',
      c === 'not_found' && a.seen.length === 0 && JSON.stringify(st.get(ID)) === before && st.get(ID)?.granted.network.includes(O1) === false, `${c} ${JSON.stringify(st.get(ID)?.granted.network)}`);
    const w1 = mfo(REQ, { network: [O1] }, '1.0.0'), w2 = mf({ ...REQ, network: [DATA, O1] }, '2.0.0'); // O1 is required in w2
    const st2 = newStore();
    await ensureGrant(st2, asker(allowing()).p, w1, {});
    await ensureGrant(st2, asker(allowing()).p, w2, {});
    const before2 = JSON.stringify(st2.get(ID));
    const c2 = await code(() => declineOptional(st2, w1, { network: [O1] }));
    check('GR-opt-stale-version: a decline for another version is not_found and never strips an item the record\'s version requires (P3b)',
      c2 === 'not_found' && JSON.stringify(st2.get(ID)) === before2 && st2.get(ID)?.granted.network.includes(O1) === true, `${c2} ${JSON.stringify(st2.get(ID))}`);
    const st3 = newStore();
    await ensureGrant(st3, asker(allowing({ network: [O1] })).p, v1, {});
    const moving: PermissionPrompter = { ask: async () => { st3.set({ ...st3.get(ID)!, decidedAt: 'moved' }); return { decision: 'allow' }; } }; // a write outside the queue while the prompt is open
    const r3 = await allowOptional(st3, moving, v1, {}, { network: [O1] });
    check('GR-opt-stale-version: a record that changed while the prompt was open is not written over (kept)', r3 === 'kept' && st3.get(ID)?.decidedAt === 'moved' && st3.get(ID)?.granted.network.includes(O1) === false,
      `${r3} ${JSON.stringify(st3.get(ID))}`);
  }
  {
    const v1 = mf({ logs: ['chatlogs'] }, '1.0.0');                               // no way out: chatlogs is granted
    const v2 = mfo({ logs: ['chatlogs'], ai: true }, { network: [O1] }, '2.0.0'); // a required escalation, refused: the plugin is off at v2
    const st = newStore();
    await ensureGrant(st, asker(allowing()).p, v1, {});
    await ensureGrant(st, asker(deny).p, v2, {});
    const before = JSON.stringify(st.get(ID));
    const a = asker(allowing());
    const c = await code(() => allowOptional(st, a.p, v2, {}, { network: [O1] }));
    const m2 = mfo({}, { network: [O1] });
    const st2 = newStore(); // a refused first start: an empty record of this very version
    st2.set({ pluginId: ID, version: '1.0.0', granted: emptyGranted(), deniedVersion: '1.0.0', decidedAt: 'x' });
    const before2 = JSON.stringify(st2.get(ID));
    const c2 = await code(() => allowOptional(st2, a.p, m2, {}, { network: [O1] }));
    const c3 = await code(() => declineOptional(st2, m2, { network: [O1] }));
    const m4 = mfo(REQ, { network: [O1] }, '1.0.0');
    const st4 = newStore(); // the record keeps 1.0.0, the update to 2.0.0 was refused: a call for 1.0.0 is stale too
    st4.set({ pluginId: ID, version: '1.0.0', granted: { ...requested(m4) }, deniedVersion: '2.0.0', decidedAt: 'x' });
    const before4 = JSON.stringify(st4.get(ID));
    const c4 = await code(() => allowOptional(st4, a.p, m4, {}, { network: [O1] }));
    check('GR-opt-denied-version: a plugin turned off by a refused escalation gains or loses no optional item, not_permitted (P4: no origin beside chatlogs)',
      same([c, c2, c3, c4], ['not_permitted', 'not_permitted', 'not_permitted', 'not_permitted']) && a.seen.length === 0 && JSON.stringify(st.get(ID)) === before && st.get(ID)?.granted.logs.includes('chatlogs') === true
        && st.get(ID)?.granted.network.length === 0 && JSON.stringify(st2.get(ID)) === before2 && JSON.stringify(st4.get(ID)) === before4,
      JSON.stringify([c, c2, c3, c4, st.get(ID)?.granted.network]));
  }
  {
    const svc = { id: 'x.y', version: '1.0.0', methods: {} };
    const P = { ...mfo({ windows: true }, { network: [O1] }), contributes: { services: [svc] } } as ManifestV1; // sees names and provides a service
    let k = 0;
    const legacy = async () => {
      const steps: string[] = [];
      const st = new GrantStore(path.join(dir, `opt-p5-${k++}.json`), { readFileSync: (file, enc) => fs.readFileSync(file, enc), write: (file, data) => { steps.push('write'); writeFileAtomic(file, data); } });
      st.load();
      await ensureGrant(st, asker(allowing({ network: [O1] })).p, P, {});
      const { provides: _p, declined: _d, ...old } = st.get(ID)!; // written by an older build (no provides), and declined lost
      st.set(old);
      steps.length = 0;
      return { st, steps, hooks: { beforeWipe: () => { steps.push('teardown'); }, wipe: () => { steps.push('wipe'); } } as GrantHooks };
    };
    const notNow = await legacy();
    const r1 = await hush(() => allowOptional(notNow.st, asker(deny).p, P, {}, { network: [O1] }, notNow.hooks));
    const allOff = await legacy();
    const r2 = await hush(() => allowOptional(allOff.st, asker(allowing({ network: [O1] })).p, P, {}, { network: [O1] }, allOff.hooks));
    const ok = (x: { st: GrantStore; steps: string[] }) => same(x.steps, ['write']) && same(x.st.get(ID)?.declined, { network: [O1] }) && x.st.get(ID)?.provides === undefined && x.st.get(ID)?.granted.network.length === 0;
    check('GR-opt-refusal-no-wipe: Not now, or Allow with every switch off, never wipes and changes declined only (P5)', r1 === 'kept' && ok(notNow) && r2 === 'kept' && ok(allOff),
      JSON.stringify([r1, notNow.steps, notNow.st.get(ID)?.provides, r2, allOff.steps]));
  }
}

// Assets per-character scopes: a 0.1.0 profile holds an Assets record of the required part only (version 0.1.0, no `declined`). The later manifest
// adds the six per-character scopes as optional items and no required item, so the first start asks one optional-only question. The record keeps its 0.1.0
// shape: no new key is written, whatever the answer.
async function assetsM3() {
  const ID = 'dev.evecyno.assets';
  const asked = { source: 'bundled', builtIn: true } as const; // what the loader's askOf() passes for a bundled, built-in plugin
  // The six optional per-character scopes, literally: the registry's "corporation data" now also holds corporation blueprints.
  const SIX = ['esi-characters.read_corporation_roles.v1', 'esi-assets.read_corporation_assets.v1', 'esi-corporations.read_divisions.v1',
    'esi-markets.read_corporation_orders.v1', 'esi-industry.read_corporation_jobs.v1', 'esi-wallet.read_corporation_wallets.v1'];
  const BLUEPRINTS = ['esi-characters.read_blueprints.v1', 'esi-corporations.read_blueprints.v1'];
  const SM = 'esi-markets.structure_markets.v1'; // Structure markets, a per-character group outside allRead
  const M4_NEW = [...BLUEPRINTS, SM]; // what the current manifest adds to the earlier one, in its order
  const base = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'plugins', 'assets', 'plugin.json'), 'utf8'));
  // `permissions` exactly as desktop-v0.1.0 ships plugins/assets/plugin.json (git show desktop-v0.1.0:plugins/assets/plugin.json), so a later manifest
  // change (one that adds `optional`) cannot move the 0.1.0 fixture. The rest of the manifest (the service it provides) is read from the current file.
  const PERMS_010 = {
    characters: 'all',
    esi: ['esi-assets.read_assets.v1', 'esi-wallet.read_character_wallet.v1', 'esi-universe.read_structures.v1', 'esi-markets.read_character_orders.v1',
      'esi-contracts.read_character_contracts.v1', 'esi-industry.read_character_jobs.v1'],
    database: { quotaMB: 1024 }, data: ['sde.types', 'sde.universe'], files: true,
  };
  const v010 = (): ManifestV1 => parseManifest({ ...base, version: '0.1.0', engines: { 'eve-cyno-api': '^1.13' }, permissions: PERMS_010 });
  const m3 = (version: string): ManifestV1 =>
    parseManifest({ ...base, version, engines: { 'eve-cyno-api': '^1.17' }, permissions: { ...PERMS_010, optional: { esi: SIX } } });
  const REQ = [...PERMS_010.esi];
  const KEYS_010 = ['pluginId', 'version', 'granted', 'deniedVersion', 'decidedAt', 'provides', 'background', 'narrowed', 'sawNames', 'revoked', 'chatChannels', 'declined'];
  // a store holding the 0.1.0 record, read back from its file as a 0.1.0 profile hands it to the next build
  const profile010 = async () => {
    const f = path.join(dir, `assets010-${n++}.json`);
    const st0 = newStoreAt(f);
    await ensureGrant(st0, new ScriptedPrompter([{ decision: 'allow' }]), v010(), {}, undefined, asked);
    return { f, st: newStoreAt(f) };
  };
  const onDisk = (f: string): { version?: unknown; rec?: Record<string, unknown> } => {
    const j = readJsonValue(f) as { version?: unknown; plugins?: Record<string, Record<string, unknown>> } | undefined;
    return { version: j?.version, rec: j?.plugins?.[ID] };
  };
  const shape010 = (f: string): boolean => { const d = onDisk(f); return d.version === 1 && d.rec !== undefined && Object.keys(d.rec).every(k => KEYS_010.includes(k)); };
  {
    const { st } = await profile010();
    const r0 = st.get(ID);
    check('G-assets-010-record: the 0.1.0 record holds the required part only (version 0.1.0, no declined, no revoked)',
      r0 !== undefined && r0.version === '0.1.0' && r0.declined === undefined && r0.revoked === undefined && same(r0.granted.esi, REQ) && SIX.length === 6 && SIX.every(s => !REQ.includes(s))
        && SIX.every(s => perCharacterGroupOf(s) === 'corporation data' && PER_CHARACTER_SCOPES.has(s)),
      JSON.stringify(r0 && { version: r0.version, declined: r0.declined, esi: r0.granted.esi }));
  }
  for (const version of ['0.1.0', '0.2.0']) { // the next build may ship under the same version (versions are levelled at a release) or a new one
    {
      const { f, st } = await profile010();
      const before = st.get(ID)!.granted;
      const a = asker({ decision: 'deny' });
      const g = await ensureGrant(st, a.p, m3(version), {}, undefined, asked);
      const rec = st.get(ID);
      const q = a.seen[0];
      check(`G-assets-010-optional-only (${version}): one optional-only ask for the six, nothing required is new`,
        a.seen.length === 1 && q?.optionalOnly === true && same(q.optional, { esi: SIX }) && same([...q.delta.esi].sort(), [...SIX].sort()) && q.keep === undefined,
        JSON.stringify(q && { optionalOnly: q.optionalOnly, optional: q.optional, esi: q.delta.esi, keep: q.keep }));
      check(`G-assets-010-not-now (${version}): Not now keeps the grant, declines the six, sets no deniedVersion and revokes no kind (item (e) not taken)`,
        g !== null && same(g.esi, REQ) && rec !== undefined && same(rec.granted, before) && same(rec.declined, { esi: SIX }) && rec.deniedVersion === undefined && rec.revoked === undefined && shape010(f),
        JSON.stringify(rec && { esi: rec.granted.esi, declined: rec.declined, deniedVersion: rec.deniedVersion, revoked: rec.revoked }));
      const again = asker();
      await ensureGrant(st, again.p, m3(version), {}, undefined, asked);
      check(`G-assets-010-not-now-silent (${version}): the next start asks nothing`, again.seen.length === 0);
    }
    {
      const { f, st } = await profile010();
      const a = asker(allowing());
      const g = await ensureGrant(st, a.p, m3(version), {}, undefined, asked);
      const rec = st.get(ID);
      check(`G-assets-010-allow (${version}): Allow adds the six to the grant; nothing declined, no deniedVersion, the file keeps the 0.1.0 shape`,
        a.seen.length === 1 && g !== null && SIX.every(s => g.esi.includes(s)) && REQ.every(s => g.esi.includes(s)) && rec?.declined === undefined && rec?.deniedVersion === undefined && shape010(f),
        JSON.stringify(rec && { esi: rec.granted.esi, declined: rec.declined }));
      await revokeGrant(st, m3(version), 'esi', undefined, { builtIn: true });
      const r = st.get(ID);
      const quiet = asker();
      const g2 = await ensureGrant(st, quiet.p, m3(version), {}, undefined, asked);
      check(`G-assets-010-esi-revoke-keeps (${version}): a Privacy Scopes revoke drops the required scopes and keeps the six (R-K); no question after`,
        same([...(r?.granted.esi ?? [])].sort(), [...SIX].sort()) && same(r?.revoked, ['esi']) && quiet.seen.length === 0 && g2 !== null && same([...g2.esi].sort(), [...SIX].sort()) && shape010(f),
        JSON.stringify(r && { esi: r.granted.esi, revoked: r.revoked }));
    }
    {
      const { f, st } = await profile010();
      await ensureGrant(st, asker(allowing()).p, m3(version), {}, undefined, asked);
      let wiped = 0;
      await revokeGrant(st, m3(version), 'characters', { wipe: () => { wiped++; } }, { builtIn: true });
      const r = st.get(ID);
      check(`G-assets-010-characters-revoke (${version}): a Characters revoke wipes once and leaves the six in the grant`,
        wiped === 1 && r?.granted.characters === 'none' && SIX.every(s => r.granted.esi.includes(s)) && same(r?.revoked, ['characters']) && shape010(f),
        JSON.stringify([wiped, r && { characters: r.granted.characters, esi: r.granted.esi, revoked: r.revoked }]));
    }
  }
  // The manifest as shipped now (plugins/assets/plugin.json) adds the two blueprint scopes and structure_markets as optional
  // items and nothing required. A 0.1.0 profile and a profile of the earlier update each meet it as one optional-only ask; the record keeps its 0.1.0 shape.
  // Every added scope is per character: an Allow asks no character (no fan-out; selftest-vault VP5c-no-fan-out covers the vault side).
  {
    const m4 = parseManifest({ ...base, version: '0.1.0' }); // the version levelled at a release, as the first case of the loop above
    const NINE = [...SIX, ...M4_NEW];
    check('G-assets-m4-manifest: the shipped manifest keeps the 0.1.0 required part and lists the six, the two blueprint scopes and structure_markets as optional, each per character',
      same(m4.permissions.esi ?? [], REQ) && same(m4.permissions.optional?.esi ?? [], NINE) && NINE.every(s => PER_CHARACTER_SCOPES.has(s))
        && perCharacterGroupOf(BLUEPRINTS[0]) === 'blueprint details' && perCharacterGroupOf(BLUEPRINTS[1]) === 'corporation data' && perCharacterGroupOf(SM) === 'structure markets'
        && !(m4.permissions.esi ?? []).includes(SM), JSON.stringify(m4.permissions));
    {
      const { f, st } = await profile010();
      const a = asker({ decision: 'deny' });
      const g = await ensureGrant(st, a.p, m4, {}, undefined, asked);
      const q = a.seen[0];
      const rec = st.get(ID);
      check('G-assets-m4-010: a 0.1.0 profile meets the M4 manifest as one optional-only ask for the nine; Not now declines them and keeps the 0.1.0 shape',
        a.seen.length === 1 && q?.optionalOnly === true && same(q.delta.esi, NINE) && q.keep === undefined && g !== null && same(g.esi, REQ)
          && same(rec?.declined?.esi ?? [], NINE) && rec?.deniedVersion === undefined && shape010(f),
        JSON.stringify(q && { optionalOnly: q.optionalOnly, esi: q.delta.esi, declined: rec?.declined }));
    }
    for (const [name, m3answer] of [['allowed', allowing()], ['declined', { decision: 'deny' } as Answer]] as const) {
      const { f, st } = await profile010();
      await ensureGrant(st, asker(m3answer).p, m3('0.1.0'), {}, undefined, asked); // the earlier build's first start
      const held = st.get(ID)!.granted.esi;
      const a = asker({ decision: 'deny' });
      await ensureGrant(st, a.p, m4, {}, undefined, asked);
      const q = a.seen[0];
      const rec = st.get(ID);
      check(`G-assets-m4-from-m3 (${name}): an M3 profile (the six ${name}) meets the M4 manifest as one optional-only ask for the two blueprint scopes and structure_markets only; Not now keeps the rest`,
        a.seen.length === 1 && q?.optionalOnly === true && same(q.delta.esi, M4_NEW) && q.keep === undefined && same(q.previous?.granted.esi ?? [], held)
          && same(rec?.granted.esi ?? [], held) && M4_NEW.every(s => rec?.declined?.esi?.includes(s)) && rec?.deniedVersion === undefined && shape010(f),
        JSON.stringify(q && { esi: q.delta.esi, held, declined: rec?.declined }));
      const again = asker();
      await ensureGrant(st, again.p, m4, {}, undefined, asked);
      check(`G-assets-m4-from-m3-silent (${name}): the next start asks nothing`, again.seen.length === 0);
    }
    {
      const { f, st } = await profile010();
      await ensureGrant(st, asker(allowing()).p, m3('0.1.0'), {}, undefined, asked);
      const a = asker(allowing());
      const g = await ensureGrant(st, a.p, m4, {}, undefined, asked);
      const rec = st.get(ID);
      check('G-assets-m4-allow: Allow on that update adds the two blueprint scopes and structure_markets to the six; nothing declined, the 0.1.0 shape kept',
        a.seen.length === 1 && g !== null && [...REQ, ...NINE].every(s => g.esi.includes(s)) && rec?.declined === undefined && rec?.deniedVersion === undefined && shape010(f),
        JSON.stringify(rec && { esi: rec.granted.esi, declined: rec.declined }));
    }
  }
}

// The "a Deny keeps a bundled plugin running" rule, extended to the services kind (decided 2026-11-11): in the update prompt of a bundled plugin, a Deny of a consumed service
// the old grant held none of keeps the plugin running with the services grant unset and the kind revoked (Settings > Privacy offers it with Allow), so a plugin that
// gains a service runs on as before (the Fit manager and AI Chat on their AI-off path). A held services grant is one entry or more with a provider (decided
// 2026-11-11): one granted while no provider was installed holds nothing, so its provider appearing is asked as a new kind. A widened held services grant (another interface,
// another range, a provider that appears beside a held one or changes), an install, a confirming ask, a non-bundled plugin and a kept grant that fires the permission reset keep
// today's Deny, as for the other kinds.
async function servicesKind() {
  const V = '0.0.1';
  const ID = 'acme.demo';
  const IF = 'acme.svc';
  type Asked = Parameters<PermissionPrompter['ask']>[0];
  const asks = (decision: 'allow' | 'deny' = 'deny'): { n: number; last?: Asked; p: PermissionPrompter } => {
    const o: { n: number; last?: Asked; p: PermissionPrompter } = { n: 0, p: null as unknown as PermissionPrompter };
    o.p = { ask: async req => { o.n++; o.last = req; return { decision }; } };
    return o;
  };
  const B = { source: 'bundled' as const };
  const PROV: Providers = { [IF]: { pluginId: 'acme.provider', hosts: [] } };
  const uses = (p: PermissionsV1, services: Record<string, string> = { [IF]: '^1' }): ManifestV1 => mf({ ...p, services }, V);
  const seeded = async (m: ManifestV1, providers: Providers = PROV): Promise<GrantStore> => { const st = newStore(); await ensureGrant(st, asks('allow').p, m, providers, undefined, B); return st; };

  // A brand-new consumed service, nothing else new: the plugin keeps running, the services grant stays unset, the kind is revoked, the version is not denied.
  let st = await seeded(mf({ characters: 'all' }, V));
  let a = asks();
  const g1 = await ensureGrant(st, a.p, uses({ characters: 'all' }), PROV, undefined, B);
  let r = st.get(ID);
  check('G-bundled-newkind-services-deny-runs: Deny keeps the plugin running, no service granted, services revoked, no denied version',
    a.n === 1 && g1 !== null && same(g1.services, {}) && g1.characters === 'all' && r?.deniedVersion === undefined && same(r?.revoked, ['services']) && same(r?.granted.services, {}), J(r));
  check('G-bundled-newkind-services-ask-says: the ask names services as what a Deny leaves revoked, and asks only the service',
    same(a.last?.denyRevokes, ['services']) && a.last?.previous !== undefined && a.last?.reset === false && same(a.last?.delta.services, { [IF]: { range: '^1', provider: 'acme.provider' } })
      && isEmpty({ ...a.last!.delta, services: {} }), J(a.last?.delta));
  a = asks();
  const g2 = await ensureGrant(st, a.p, uses({ characters: 'all' }), PROV, undefined, B);
  check('G-bundled-newkind-services-restart-no-ask: the next start asks nothing; services stays revoked and unset', a.n === 0 && g2 !== null && same(g2.services, {}) && same(st.get(ID)?.revoked, ['services']), `asks ${a.n}`);
  check('G-bundled-newkind-services-declared: a manifest that consumes a service declares the services kind (its Privacy row offers Allow); one that does not, does not',
    declaredKinds(uses({ characters: 'all' })).includes('services') && !declaredKinds(mf({ characters: 'all' }, V)).includes('services'), J(declaredKinds(uses({ characters: 'all' }))));
  const later = await allowGrant(st, asks('allow').p, uses({ characters: 'all' }), PROV, ['services']);
  r = st.get(ID);
  check('G-bundled-newkind-services-allow-later: Allow on Privacy grants the service with its provider and clears the revoke',
    later === 'granted' && same(r?.granted.services, { [IF]: { range: '^1', provider: 'acme.provider' } }) && r?.revoked === undefined && r?.deniedVersion === undefined, J(r));

  // The provider is not installed at the update: the Deny still keeps the plugin running; when the provider appears later nothing is asked (the kind stays revoked).
  st = await seeded(mf({ characters: 'all' }, V), {});
  a = asks();
  const g3 = await ensureGrant(st, a.p, uses({ characters: 'all' }), {}, undefined, B);
  const offBefore = g3 !== null && same(st.get(ID)?.revoked, ['services']) && same(a.last?.denyRevokes, ['services']);
  a = asks();
  const g4 = await ensureGrant(st, a.p, uses({ characters: 'all' }), PROV, undefined, B);
  check('G-bundled-newkind-services-provider-later-no-ask: denied while no provider is installed; the provider appearing later asks nothing, the service stays unset',
    offBefore && a.n === 0 && g4 !== null && same(g4.services, {}) && same(st.get(ID)?.revoked, ['services']), J(st.get(ID)));

  // Services and another new kind (Characters): both revoked.
  st = await seeded(mf({ esi: ['esi-skills.read_skills.v1'] }, V));
  a = asks();
  const g5 = await ensureGrant(st, a.p, uses({ esi: ['esi-skills.read_skills.v1'], characters: 'all' }), PROV, undefined, B);
  check('G-bundled-newkind-services-and-characters: both new: both revoked, the plugin runs',
    g5 !== null && same(st.get(ID)?.revoked, ['characters', 'services']) && same(a.last?.denyRevokes, ['characters', 'services']) && st.get(ID)?.deniedVersion === undefined, J(st.get(ID)));

  // Allow in that prompt grants the service as any update does.
  st = await seeded(mf({ characters: 'all' }, V));
  a = asks('allow');
  const g6 = await ensureGrant(st, a.p, uses({ characters: 'all' }), PROV, undefined, B);
  r = st.get(ID);
  check('G-bundled-newkind-services-allow: Allow grants the service with its provider; nothing revoked, no denied version',
    same(a.last?.denyRevokes, ['services']) && same(g6?.services, { [IF]: { range: '^1', provider: 'acme.provider' } }) && r?.revoked === undefined && r?.deniedVersion === undefined, J(r));

  // A held services grant that widens: today's Deny (off, version denied, nothing revoked).
  const widen: [string, ManifestV1, ManifestV1, Providers][] = [
    ['another interface', uses({ characters: 'all' }), uses({ characters: 'all' }, { [IF]: '^1', 'acme.other': '^1' }), { ...PROV, 'acme.other': { pluginId: 'acme.provider2', hosts: [] } }],
    ['another range', uses({ characters: 'all' }), uses({ characters: 'all' }, { [IF]: '^2' }), PROV],
  ];
  for (const [label, from, to, providers] of widen) {
    st = await seeded(from);
    a = asks();
    const g = await ensureGrant(st, a.p, to, providers, undefined, B);
    check(`G-bundled-widen-services-deny-off (${label}): a widened held services grant keeps today's Deny`,
      a.n === 1 && g === null && st.get(ID)?.deniedVersion === V && st.get(ID)?.revoked === undefined && a.last?.denyRevokes === undefined, J(st.get(ID)));
  }
  // A service granted while no provider was installed (provider null) gives the plugin nothing, so the grant holds no service (decided 2026-11-11): the provider
  // appearing is asked, and a Deny there keeps the plugin running with the services grant unset and the kind revoked, as for a new kind (the Fit manager that first ran
  // without AI Chat stays on when AI Chat is installed and the user says no).
  st = await seeded(uses({ characters: 'all' }), {});
  const nullOnly = same(st.get(ID)?.granted.services, { [IF]: { range: '^1', provider: null } });
  a = asks();
  const g7 = await ensureGrant(st, a.p, uses({ characters: 'all' }), PROV, undefined, B);
  r = st.get(ID);
  check('G-bundled-services-provider-appears-deny-runs: a service granted with no provider holds nothing; its provider appearing is asked, and a Deny keeps the plugin running, services unset and revoked',
    nullOnly && a.n === 1 && same(a.last?.delta.services, { [IF]: { range: '^1', provider: 'acme.provider' } }) && same(a.last?.denyRevokes, ['services'])
      && g7 !== null && same(g7.services, {}) && g7.characters === 'all' && r?.deniedVersion === undefined && same(r?.revoked, ['services']) && same(r?.granted.services, {}), J(r));
  a = asks();
  const g7b = await ensureGrant(st, a.p, uses({ characters: 'all' }), PROV, undefined, B);
  check('G-bundled-services-provider-appears-restart-no-ask: the next start asks nothing; services stays revoked and unset',
    a.n === 0 && g7b !== null && same(g7b.services, {}) && same(st.get(ID)?.revoked, ['services']) && st.get(ID)?.deniedVersion === undefined, `asks ${a.n}`);
  const back = await allowGrant(st, asks('allow').p, uses({ characters: 'all' }), PROV, ['services']);
  check('G-bundled-services-provider-appears-allow-later: Allow on Privacy grants the service with its provider',
    back === 'granted' && same(st.get(ID)?.granted.services, { [IF]: { range: '^1', provider: 'acme.provider' } }) && st.get(ID)?.revoked === undefined, J(st.get(ID)));
  // Allow in that prompt grants the provider.
  st = await seeded(uses({ characters: 'all' }), {});
  a = asks('allow');
  const g7c = await ensureGrant(st, a.p, uses({ characters: 'all' }), PROV, undefined, B);
  check('G-bundled-services-provider-appears-allow: Allow grants the service with its provider; nothing revoked',
    a.n === 1 && same(g7c?.services, { [IF]: { range: '^1', provider: 'acme.provider' } }) && st.get(ID)?.revoked === undefined && st.get(ID)?.deniedVersion === undefined, J(st.get(ID)));
  // Another range over a grant with no provider: nothing was held, so the same Deny keeps the plugin running.
  st = await seeded(uses({ characters: 'all' }), {});
  a = asks();
  const g7d = await ensureGrant(st, a.p, uses({ characters: 'all' }, { [IF]: '^2' }), PROV, undefined, B);
  check('G-bundled-services-null-range-deny-runs: another range over a service granted with no provider: Deny keeps the plugin running, services revoked',
    a.n === 1 && g7d !== null && same(g7d.services, {}) && same(st.get(ID)?.revoked, ['services']) && st.get(ID)?.deniedVersion === undefined, J(st.get(ID)));
  // A grant that holds one service with a provider holds the kind: a second interface whose provider appears keeps today's Deny (a widened held kind).
  const TWO = { [IF]: '^1', 'acme.other': '^1' };
  st = await seeded(uses({ characters: 'all' }, TWO), PROV);
  const mixed = same(st.get(ID)?.granted.services, { [IF]: { range: '^1', provider: 'acme.provider' }, 'acme.other': { range: '^1', provider: null } });
  a = asks();
  const g7e = await ensureGrant(st, a.p, uses({ characters: 'all' }, TWO), { ...PROV, 'acme.other': { pluginId: 'acme.provider2', hosts: [] } }, undefined, B);
  check('G-bundled-services-held-provider-appears-deny-off: one service held with its provider, another one\'s provider appears: today\'s Deny',
    mixed && a.n === 1 && g7e === null && st.get(ID)?.deniedVersion === V && st.get(ID)?.revoked === undefined && a.last?.denyRevokes === undefined, J(st.get(ID)));
  // Services beside a new non-revocable permission (a flag): today's Deny.
  st = await seeded(mf({ characters: 'all' }, V));
  a = asks();
  const g8 = await ensureGrant(st, a.p, uses({ characters: 'all', hotkeys: true }), PROV, undefined, B);
  check('G-bundled-newkind-services-and-flag-deny-off: a new service beside a new flag keeps today\'s Deny', g8 === null && st.get(ID)?.deniedVersion === V && a.last?.denyRevokes === undefined, J(st.get(ID)));
  // An install (no old grant): today's Deny.
  st = newStore();
  a = asks();
  const g9 = await ensureGrant(st, a.p, uses({ characters: 'all' }), PROV, undefined, B);
  check('G-bundled-newkind-services-install-deny-off: a first ask keeps today\'s Deny', g9 === null && st.get(ID)?.deniedVersion === V && a.last?.denyRevokes === undefined, J(st.get(ID)));
  // A confirming ask: unchanged, a Deny writes nothing.
  st = await seeded(mf({ characters: 'all' }, V));
  const before = J(st.get(ID));
  a = asks();
  const g10 = await ensureGrant(st, a.p, uses({ characters: 'all' }), PROV, undefined, { ...B, recordDeny: false });
  check('G-bundled-newkind-services-confirm-unchanged: a confirming ask keeps its Deny (nothing written)', g10 === null && J(st.get(ID)) === before && a.last?.denyRevokes === undefined, J(st.get(ID)));
  // Not bundled: today's Deny.
  for (const source of ['manual', 'market'] as const) {
    st = await seeded(mf({ characters: 'all' }, V));
    a = asks();
    const g = await ensureGrant(st, a.p, uses({ characters: 'all' }), PROV, undefined, { source });
    check(`G-nonbundled-newkind-services-deny-off (${source}): a non-bundled plugin keeps today's Deny`, g === null && st.get(ID)?.deniedVersion === V && st.get(ID)?.revoked === undefined && a.last?.denyRevokes === undefined, J(st.get(ID)));
  }
  // A Deny never wipes: a plugin that saw names (window list) and now consumes a service (a way out) would fire the permission reset on Allow; a Deny keeps it running, data kept.
  st = await seeded(mf({ windows: true }, V));
  let wipes = 0;
  a = asks();
  const g11 = await ensureGrant(st, a.p, uses({ windows: true }), PROV, { wipe: () => { wipes++; } }, B);
  check('G-bundled-newkind-services-deny-no-wipe: the reset the Allow would fire is not run by the Deny; services revoked, the plugin runs',
    a.last?.reset === true && same(a.last?.denyRevokes, ['services']) && g11 !== null && wipes === 0 && same(st.get(ID)?.revoked, ['services']) && same(st.get(ID)?.granted.services, {}), J({ wipes, rec: st.get(ID) }));
  // The kept grant fires the permission reset by itself (the update also provides a service, a way out a Deny cannot take back): today's Deny, no wipe.
  st = await seeded(mf({ windows: true }, V));
  wipes = 0;
  a = asks();
  const provider = { ...uses({ windows: true }), contributes: { services: [{ id: 'acme.own', version: '1.0.0', methods: {} }] } } as unknown as ManifestV1;
  const g12 = await ensureGrant(st, a.p, provider, PROV, { wipe: () => { wipes++; } }, B);
  check('G-bundled-newkind-services-reset-deny-off: a kept grant that fires the A5 reset keeps today\'s Deny and wipes nothing',
    a.n === 1 && a.last?.reset === true && g12 === null && wipes === 0 && st.get(ID)?.deniedVersion === V && a.last?.denyRevokes === undefined, J({ wipes, rec: st.get(ID) }));
  // A kind the user revoked before is not new: nothing is asked about it.
  st = await seeded(uses({ characters: 'all' }));
  await revokeGrant(st, uses({ characters: 'all' }), 'services');
  a = asks();
  const g13 = await ensureGrant(st, a.p, uses({ characters: 'all' }), PROV, undefined, B);
  check('G-bundled-revoked-services-not-asked: a revoked services kind is stripped from the grant and not asked again',
    a.n === 0 && g13 !== null && same(g13.services, {}) && same(st.get(ID)?.revoked, ['services']) && same(stripKind(st.get(ID)!.granted, 'services').services, {}), `asks ${a.n}`);
  // reviewNeeded (market updates; never bundled) is unchanged: a new service still needs a review.
  st = await seeded(mf({ characters: 'all' }, V));
  check('G-bundled-newkind-services-review-unchanged: reviewNeeded still says yes for a new service', reviewNeeded(st, uses({ characters: 'all' }), PROV) === true);
}

// Saving fittings: the update adds write_fittings to Fit's permissions.optional.esi and no required item, so the first start of the update
// asks one optional-only question for it; whatever the answer the record keeps its 0.1.0 shape, and the next start asks nothing. The registry marks the
// scope per character, so an Allow queues no character (selftest-vault VA-percharacter-write-no-fanout).
async function fitL8() {
  const ID = 'dev.evecyno.fitmanager';
  const WF = 'esi-fittings.write_fittings.v1';
  const asked = { source: 'bundled', builtIn: true } as const;
  const base = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'plugins', 'fitmanager', 'plugin.json'), 'utf8'));
  // `permissions` exactly as desktop-v0.1.0 ships plugins/fitmanager/plugin.json (git show desktop-v0.1.0:plugins/fitmanager/plugin.json)
  const PERMS_010 = {
    characters: 'all', esi: ['esi-fittings.read_fittings.v1'], network: ['https://data.eve-cyno.dev'], files: true, fit: true, clipboard: ['read'], database: { quotaMB: 256 },
    optional: { esi: ['esi-skills.read_skills.v1', 'esi-clones.read_implants.v1', 'esi-clones.read_clones.v1'], network: ['https://images.evetech.net'] },
  };
  const v010 = (): ManifestV1 => parseManifest({ ...base, version: '0.1.0', permissions: PERMS_010 }); // the current engines and contributes: only `permissions` is the 0.1.0 fixture
  const l8 = (version: string): ManifestV1 => parseManifest({ ...base, version,
    permissions: { ...PERMS_010, optional: { ...PERMS_010.optional, esi: [...PERMS_010.optional.esi, WF] } } });
  const KEYS_010 = ['pluginId', 'version', 'granted', 'deniedVersion', 'decidedAt', 'provides', 'background', 'narrowed', 'sawNames', 'revoked', 'chatChannels', 'declined'];
  const profile010 = async () => {
    const f = path.join(dir, `fit010-${n++}.json`);
    await ensureGrant(newStoreAt(f), new ScriptedPrompter([{ decision: 'allow' }]), v010(), {}, undefined, asked);
    return { f, st: newStoreAt(f) };
  };
  const shape010 = (f: string): boolean => {
    const j = readJsonValue(f) as { version?: unknown; plugins?: Record<string, Record<string, unknown>> } | undefined;
    const rec = j?.plugins?.[ID];
    return j?.version === 1 && rec !== undefined && Object.keys(rec).every(k => KEYS_010.includes(k));
  };
  check('G-fit-l8-registry: write_fittings is a per-character scope of the "saving fittings" group', PER_CHARACTER_SCOPES.has(WF) && perCharacterGroupOf(WF) === 'saving fittings');
  for (const version of ['0.1.0', '0.2.0']) {
    {
      const { f, st } = await profile010();
      const before = st.get(ID)!.granted;
      const a = asker({ decision: 'deny' });
      const g = await ensureGrant(st, a.p, l8(version), {}, undefined, asked);
      const q = a.seen[0];
      const rec = st.get(ID);
      // `optional` is the manifest's whole optional set (the prompt draws a switch for the new ones only); the delta is what is new: write_fittings alone
      check(`G-fit-l8-optional-only (${version}): one optional-only question at the first start, for write_fittings only; nothing required is new`,
        a.seen.length === 1 && q?.optionalOnly === true && same(intersectSet(q.optional ?? {}, { esi: q.delta.esi, network: q.delta.network }), { esi: [WF] }) && same(q.delta.esi, [WF])
          && q.delta.network.length === 0 && q.delta.characters === 'none' && q.keep === undefined,
        J(q && { optionalOnly: q.optionalOnly, optional: q.optional, esi: q.delta.esi, network: q.delta.network, characters: q.delta.characters }));
      check(`G-fit-l8-not-now (${version}): Not now keeps the grant, declines write_fittings, sets no deniedVersion; the file keeps the 0.1.0 shape`,
        g !== null && !g.esi.includes(WF) && rec !== undefined && same(rec.granted, before) && same(rec.declined, { esi: [WF] }) && rec.deniedVersion === undefined && rec.revoked === undefined && shape010(f),
        J(rec && { esi: rec.granted.esi, declined: rec.declined, deniedVersion: rec.deniedVersion }));
      const again = asker();
      await ensureGrant(st, again.p, l8(version), {}, undefined, asked);
      check(`G-fit-l8-not-now-silent (${version}): the next start asks nothing`, again.seen.length === 0);
    }
    {
      const { f, st } = await profile010();
      const a = asker(allowing());
      const g = await ensureGrant(st, a.p, l8(version), {}, undefined, asked);
      const rec = st.get(ID);
      const again = asker();
      await ensureGrant(st, again.p, l8(version), {}, undefined, asked);
      check(`G-fit-l8-allow (${version}): Allow adds write_fittings to the grant, keeps every held scope, declines nothing; the file keeps the 0.1.0 shape; the next start asks nothing`,
        a.seen.length === 1 && g !== null && g.esi.includes(WF) && [...PERMS_010.esi, ...PERMS_010.optional.esi].every(s => g.esi.includes(s)) && rec?.declined === undefined
          && rec?.deniedVersion === undefined && shape010(f) && again.seen.length === 0, J(rec && { esi: rec.granted.esi, declined: rec.declined }));
    }
  }
}

// Pre-grant: files, fit, windows, notifications and databaseMB are pre-granted for a bundled plugin: out of the delta (the ask),
// whole in `req` (the stored grant). `GrantAsk.preGrantable` and `AskRequest.preGranted` are reached through local casts.
async function c1PreGrant() {
  const NET = 'https://data.eve-cyno.dev';
  const KINDS = ['database', 'files', 'fit', 'notifications', 'windows'];
  const C1 = { files: true, fit: true, windows: true, notifications: true, database: { quotaMB: 8 } };
  // The injected guard (the loader builds the real one from permtext): every kind passes here, so these cases test the strip, not the guard.
  const withGuard = (kinds: string[] = KINDS) => ({ preGrantable: () => kinds }) as never;
  const bundled = (kinds?: string[]) => ({ source: 'bundled', builtIn: true, ...(withGuard(kinds) as object) }) as never;
  const preOf = (r: AskReq | undefined): string[] => [...((r as { preGranted?: string[] } | undefined)?.preGranted ?? [])].sort();
  const fl = (g: Granted | undefined) => ({ files: g?.flags.files, fit: g?.flags.fit, windows: g?.flags.windows, notifications: g?.flags.notifications, db: g?.databaseMB });
  const ALL_ON = { files: true, fit: true, windows: true, notifications: true, db: 8 };
  const NONE_ON = { files: false, fit: false, windows: false, notifications: false, db: 0 };
  const m1 = (version = '1.0.0') => mf({ ...C1, network: [NET] } as never, version);

  { // a first start of a bundled plugin: the five kinds are not asked, the stored grant holds them
    const st = newStore();
    const a = asker(allowing());
    const g = await ensureGrant(st, a.p, m1(), {}, undefined, bundled());
    const q = a.seen[0];
    check('C1-bundled-delta: a bundled plugin is asked for network only; the five kinds are out of the delta and named in preGranted',
      a.seen.length === 1 && same(fl(q?.delta), NONE_ON) && same(q?.delta.network, [NET]) && same(preOf(q), KINDS), J(q && { delta: fl(q.delta), pre: preOf(q) }));
    check('C1-bundled-request-whole: `requested` still holds the five kinds, and Allow stores them', same(fl(q?.requested), ALL_ON) && same(fl(g ?? undefined), ALL_ON) && same(fl(st.get('acme.demo')?.granted), ALL_ON),
      J({ requested: fl(q?.requested), stored: fl(st.get('acme.demo')?.granted) }));
  }
  { // only C1 kinds new: no question, the grant is stored whole
    const st = newStore();
    const a = asker();
    const g = await ensureGrant(st, a.p, mf(C1 as never), {}, undefined, bundled());
    check('C1-silent-first: a bundled plugin whose request is C1 kinds only starts with no question and holds them all', a.seen.length === 0 && same(fl(g ?? undefined), ALL_ON) && same(fl(st.get('acme.demo')?.granted), ALL_ON),
      J({ asks: a.seen.length, stored: fl(st.get('acme.demo')?.granted) }));
  }
  { // an update that adds only C1 kinds: silent settle
    const st = newStore();
    await ensureGrant(st, asker(allowing()).p, mf({ network: [NET] }, '1.0.0'), {}, undefined, bundled());
    const a = asker();
    const g = await ensureGrant(st, a.p, m1('2.0.0'), {}, undefined, bundled());
    const rec = st.get('acme.demo');
    check('C1-silent-update: an update that adds only C1 kinds settles with no question; the record holds them and the new version', a.seen.length === 0 && same(fl(g ?? undefined), ALL_ON) && rec?.version === '2.0.0' && rec.deniedVersion === undefined,
      J({ asks: a.seen.length, version: rec?.version, stored: fl(rec?.granted) }));
  }
  { // a non-bundled plugin, the same manifest: asked for everything it asks for today
    const st = newStore();
    const a = asker(allowing());
    await ensureGrant(st, a.p, m1(), {}, undefined, { source: 'manual', builtIn: true, ...(withGuard() as object) } as never);
    const q = a.seen[0];
    check('C1-non-bundled-asks-all: a non-bundled plugin is still asked for all five kinds and preGranted is empty', same(fl(q?.delta), ALL_ON) && preOf(q).length === 0, J(q && { delta: fl(q.delta), pre: preOf(q) }));
    const b = asker(allowing());
    await ensureGrant(newStore(), b.p, m1(), {}, undefined, { source: 'manual', ...(withGuard() as object) } as never);
    check('C1-non-bundled-no-database: a non-built-in plugin is asked for the four flags; database is never asked of it', same(fl(b.seen[0]?.delta), { ...ALL_ON, db: 0 }) && preOf(b.seen[0]).length === 0, J(b.seen[0] && fl(b.seen[0].delta)));
  }
  { // the same source with builtIn false (a test fixture): database is never asked, the four flags are pre-granted
    const a = asker(allowing());
    await ensureGrant(newStore(), a.p, m1(), {}, undefined, { source: 'bundled', builtIn: false, ...(withGuard() as object) } as never);
    check('C1-fixture-no-database: source bundled but not built in: the four flags are pre-granted and database stays 0', same(fl(a.seen[0]?.delta), NONE_ON) && same(preOf(a.seen[0]).filter(k => k !== 'database'), KINDS.filter(k => k !== 'database')),
      J(a.seen[0] && { delta: fl(a.seen[0].delta), pre: preOf(a.seen[0]) }));
  }
  { // the guard decides: a kind the injected guard leaves out is asked
    const a = asker(allowing());
    await ensureGrant(newStore(), a.p, m1(), {}, undefined, bundled(['fit', 'notifications', 'windows', 'database']));
    const q = a.seen[0];
    check('C1-guard-leaves-files: a kind the guard does not pre-grant stays in the delta and out of preGranted', q?.delta.flags.files === true && q.delta.flags.fit === false && same(preOf(q), ['database', 'fit', 'notifications', 'windows']), J(q && { delta: fl(q.delta), pre: preOf(q) }));
  }
  // A stored Deny is kept (it guards against an unconditional strip).
  {
    const f = path.join(dir, `c1deny-${n++}.json`);
    const g0 = requested(mf({ network: [NET] }));
    fs.writeFileSync(f, JSON.stringify({ version: 1, plugins: { 'acme.demo': { pluginId: 'acme.demo', version: '1.0.0', granted: g0, deniedVersion: '2.0.0', decidedAt: '2026-01-01T00:00:00Z' } } }));
    const st = newStoreAt(f);
    const a = asker();
    const g = await ensureGrant(st, a.p, mf({ network: [NET], files: true }, '2.0.0'), {}, undefined, bundled());
    check('G1-deny-kept: a bundled record denied at v2 that now asks only a C1 kind is not settled: no question, null, deniedVersion stays', a.seen.length === 0 && g === null && st.get('acme.demo')?.deniedVersion === '2.0.0',
      J({ asks: a.seen.length, denied: st.get('acme.demo')?.deniedVersion }));
    const b = asker(allowing());
    await ensureGrant(st, b.p, mf({ network: [NET], files: true }, '3.0.0'), {}, undefined, bundled());
    const q = b.seen[0];
    check('G1-deny-newer-asks-full: v3 is asked with the full delta, files included, and preGranted is empty', b.seen.length === 1 && q?.delta.flags.files === true && preOf(q).length === 0, J(q && { delta: fl(q.delta), pre: preOf(q) }));
  }
  { // Control: the same record without the Deny settles silently
    const f = path.join(dir, `c1ctl-${n++}.json`);
    fs.writeFileSync(f, JSON.stringify({ version: 1, plugins: { 'acme.demo': { pluginId: 'acme.demo', version: '1.0.0', granted: requested(mf({ network: [NET] })), decidedAt: '2026-01-01T00:00:00Z' } } }));
    const st = newStoreAt(f);
    const a = asker();
    const g = await ensureGrant(st, a.p, mf({ network: [NET], files: true }, '2.0.0'), {}, undefined, bundled());
    check('G1-control-no-deny-settles: the same record without deniedVersion settles v2 with no question and stores files', a.seen.length === 0 && g?.flags.files === true && st.get('acme.demo')?.granted.flags.files === true && st.get('acme.demo')?.version === '2.0.0',
      J({ asks: a.seen.length, rec: st.get('acme.demo')?.granted.flags }));
  }
  { // reset is unchanged by C1: a plugin that saw names (game logs) and now asks for network with a C1 kind still carries reset, and the C1 kind is out of the delta
    const seed = { windows: true, logs: ['gamelogs'] };
    const st = newStore();
    await ensureGrant(st, asker(allowing()).p, mf(seed as never), {}, undefined, bundled(['files']));
    const a = asker(allowing());
    await ensureGrant(st, a.p, mf({ ...seed, network: [NET], files: true } as never), {}, undefined, bundled(['files']));
    const q = a.seen[0];
    const st2 = newStore();
    await ensureGrant(st2, asker(allowing()).p, mf(seed as never), {}, undefined, { source: 'manual' } as never);
    const b = asker(allowing());
    await ensureGrant(st2, b.p, mf({ ...seed, network: [NET], files: true } as never), {}, undefined, { source: 'manual' } as never);
    check('C1-reset-unchanged: reset is the same with and without the strip, and files is out of the bundled delta', q?.reset === true && b.seen[0]?.reset === true && q.delta.flags.files === false && same(preOf(q), ['files']),
      J({ reset: q?.reset, ctl: b.seen[0]?.reset, files: q?.delta.flags.files, pre: preOf(q) }));
  }
  { // reviewNeeded is unchanged: it reads the whole delta (never bundled-aware), so an update that adds only a pre-granted kind still needs a review
    const st = newStore();
    await ensureGrant(st, asker(allowing()).p, mf({ network: [NET] }, '1.0.0'), {}, undefined, bundled());
    check('C1-review-unchanged: reviewNeeded still says yes for an update that adds only a C1 kind', reviewNeeded(st, mf({ network: [NET], files: true }, '2.0.0'), {}, true) === true
      && reviewNeeded(st, mf({ network: [NET] }, '2.0.0'), {}, true) === false);
  }
  { // batch: GrantAsk.batch reaches AskRequest.batch; absent when not set
    const a = asker(allowing());
    await ensureGrant(newStore(), a.p, mf({ network: [NET] }), {}, undefined, { source: 'bundled', batch: true } as never);
    const b = asker(allowing());
    await ensureGrant(newStore(), b.p, mf({ network: [NET] }), {}, undefined, { source: 'bundled' } as never);
    check('C1-batch-forwarded: GrantAsk.batch reaches the request as batch: true, and is absent when not set', (a.seen[0] as { batch?: unknown }).batch === true && (b.seen[0] as { batch?: unknown }).batch === undefined,
      J({ a: (a.seen[0] as { batch?: unknown }).batch, b: (b.seen[0] as { batch?: unknown }).batch }));
  }
  // PreKind is pinned by the names the tests use: 'files' | 'fit' | 'windows' | 'notifications' | 'database' (KINDS above).
  // A Deny with a pre-granted kind: the update adds network (DENY_KEEPS) and files; the ask carries denyRevokes, a Deny keeps the plugin running without network.
  {
    const st = newStore();
    await ensureGrant(st, asker(allowing()).p, mf({}, '1.0.0'), {}, undefined, bundled());
    const a = asker({ decision: 'deny' });
    const g = await ensureGrant(st, a.p, mf({ network: [NET], files: true }, '2.0.0'), {}, undefined, bundled(['files']));
    const q = a.seen[0];
    const rec = st.get('acme.demo');
    check('G2-option-e-delta: files is out of the delta and `rest`, so the ask carries denyRevokes network and names files in preGranted', a.seen.length === 1 && q?.delta.flags.files === false && same(q.delta.network, [NET])
      && same(q.denyRevokes, ['network']) && same(preOf(q), ['files']), J(q && { delta: fl(q.delta), deny: q.denyRevokes, pre: preOf(q) }));
    check('G2-option-e-deny: a Deny keeps the plugin running at v2 with files, without network, network revoked, no deniedVersion',
      g !== null && g.network.length === 0 && g.flags.files === true && rec?.version === '2.0.0' && rec.deniedVersion === undefined && same(rec.revoked, ['network']), J(rec && { v: rec.version, revoked: rec.revoked, denied: rec.deniedVersion }));
  }
}

main().then(picks).then(optionalSets).then(optionalRecord).then(optionalDecisions).then(localNetworkReach).then(localNetworkGrants).then(optionalKinds).then(optionalItems).then(optionalLive).then(assetsM3).then(servicesKind).then(fitL8).then(c1PreGrant).then(() => {
  { // The `databaseMB` grant field and its rule in `requested` (built-in plugins only, the `builtIn` argument)
    const db = (mb: number) => mf({ database: { quotaMB: mb } } as never);
    const dbMB = (x: unknown) => (x as { databaseMB?: number }).databaseMB;
    const asked = (m: ManifestV1, builtIn: boolean) => (requested as unknown as (m: ManifestV1, builtIn: boolean) => Granted)(m, builtIn);
    check('P2-requested-database', dbMB(asked(db(8), true)) === 8 && dbMB(asked(db(8), false)) === 0 && dbMB(asked(mf({}), true)) === 0, `${dbMB(asked(db(8), true))} ${dbMB(asked(db(8), false))}`);
    const cur = (mb: number) => ({ ...emptyGranted(), databaseMB: mb }) as Granted;
    check('P2-delta-database: the first request and a raise ask, a lower one does not',
      dbMB(delta(undefined, cur(8))) === 8 && dbMB(delta(cur(8), cur(16))) === 16 && dbMB(delta(cur(16), cur(8))) === 0 && dbMB(delta(cur(8), cur(8))) === 0);
    check('P2-isEmpty-counts-database', !isEmpty(delta(undefined, cur(4))) && dbMB(emptyGranted()) === 0);
    const f = path.join(dir, 'gdb.json');
    // a record written before 1.12.0 has no databaseMB key at all (emptyGranted() holds it, so it is taken out)
    const { databaseMB: _gone, ...before112 } = emptyGranted() as Record<string, unknown>;
    fs.writeFileSync(f, JSON.stringify({ version: 1, plugins: { 'acme.demo': { pluginId: 'acme.demo', version: '1.0.0', decidedAt: '2026-01-01T00:00:00Z', granted: before112 } } }));
    check('P2-the-old-record-really-lacks-the-key', !('databaseMB' in before112) && !fs.readFileSync(f, 'utf8').includes('databaseMB'));
    const old = newStoreAt(f).get('acme.demo');
    fs.writeFileSync(f, JSON.stringify({ version: 1, plugins: { 'acme.demo': { pluginId: 'acme.demo', version: '1.0.0', decidedAt: '2026-01-01T00:00:00Z', granted: { ...emptyGranted(), databaseMB: -1 } } } }));
    check('P2-negative-databaseMB-rejects-the-record', newStoreAt(f).get('acme.demo') === undefined);
    fs.writeFileSync(f, JSON.stringify({ version: 1, plugins: { 'acme.demo': { pluginId: 'acme.demo', version: '1.0.0', decidedAt: '2026-01-01T00:00:00Z', granted: { ...emptyGranted() } } } }));
    check('P2-old-record-loads-with-0', !!old && dbMB(old.granted) === 0, JSON.stringify(old?.granted)?.slice(0, 80));
  }
  fs.rmSync(dir, { recursive: true, force: true });
  suite.end();
  if (process.exitCode) process.exit();
});
