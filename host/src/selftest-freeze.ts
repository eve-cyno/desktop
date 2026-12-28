// Node-only self-test of the two frozen public surfaces: node dist/selftest-freeze.js
// The plugin-api 1.4.0 declarations (packages/plugin-api/api/1.4.0.d.ts) must equal the freshly built dist/index.d.ts, the 1.0.0,
// 1.1.0, 1.2.0 and 1.3.0 snapshots must keep their pinned hashes, and theme-package.v1.json must hash to its pinned value. A later change to either is a version bump (and a new snapshot / a v2 schema
// at a new $id), never an edit of the frozen file. Line endings are normalised (CRLF to LF) before comparing and hashing: tsc writes
// CRLF on Windows unless told otherwise, and a checkout may convert text files, while the frozen bytes are the LF ones.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as semver from 'semver';
import { HOST_API } from './manifest';
import { EGRESS_ALL } from './egress-attest';
import { selftest } from './selfcheck';

const suite = selftest('freeze');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra.replace(/\r?\n/g, ' | ').slice(0, 700) : ''}`);
};
const ROOT = path.resolve(__dirname, '..', '..');
const PKG = path.join(ROOT, 'packages', 'plugin-api');
const lf = (b: Buffer) => Buffer.from(b.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
const sha = (b: Buffer) => crypto.createHash('sha256').update(lf(b)).digest('hex');
const same = (a: Buffer, b: Buffer) => lf(a).equals(lf(b));

// The pinned SHA-256 of host/src/schemas/theme-package.v1.json (LF bytes). Changing the schema is a v2 at a new $id; this value never moves.
const THEME_V1_SHA256 = 'e9c5b030428954ca3812cbbc007876bed68fb5078ff6744715311db694e6b23d';
// The pinned SHA-256 of packages/plugin-api/api/1.0.0.d.ts (LF bytes, as frozen at 0b05c0c). 1.1.0 adds a snapshot; the old one never moves.
const PA_1_0_0_SHA256 = '747e48fb1abb2046d12ce56521510df00fb4833e4f7eb37418bb320d2a4b0043';
// The pinned SHA-256 of packages/plugin-api/api/1.1.0.d.ts (LF bytes). 1.2.0 adds a snapshot; this one never moves either.
const PA_1_1_0_SHA256 = '6ea9f2036d3f3406bd97135ce4c96265020f564280a260ecd6505424f6387167';
// The pinned SHA-256 of packages/plugin-api/api/1.2.0.d.ts (LF bytes). 1.3.0 adds a snapshot; this one never moves either.
const PA_1_2_0_SHA256 = '7b19ac37954a12910c3b2501e59524921b3c8fd0be7537383d09d826a25e1342';
// The pinned SHA-256 of packages/plugin-api/api/1.3.0.d.ts (LF bytes). 1.4.0 adds a snapshot; this one never moves either.
const PA_1_3_0_SHA256 = 'a40eee11adb04292054d2f1bbd7f934f10341e3abdad48e85f3f32680fd5e6e6';
// The pinned SHA-256 of packages/plugin-api/api/1.4.0.d.ts (LF bytes). 1.5.0 adds a snapshot; this one never moves either.
const PA_1_4_0_SHA256 = 'f2286be081840aa76c89537aa71d9d8502b66519f0ea9aba57511fc7b49af650';
// The pinned SHA-256 of packages/plugin-api/api/1.5.0.d.ts (LF bytes). 1.6.0 adds a snapshot; this one never moves either.
const PA_1_5_0_SHA256 = '4d8d3d70424f1a325e58c100c45b399288401c801c07806d33642b9447e18423';

// The pinned SHA-256 of packages/plugin-api/api/1.6.0.d.ts (LF bytes). 1.7.0 adds a snapshot; this one never moves either.
const PA_1_6_0_SHA256 = '2335256ab47f63a2c6d94e24c789acbaf0768124db155c849bd456a9bc2e7f9b';

// The pinned SHA-256 of packages/plugin-api/api/1.7.0.d.ts (LF bytes). 1.8.0 adds a snapshot; this one never moves either.
const PA_1_7_0_SHA256 = 'cbbf41ca4e558fe4fb8debc6a7cf650bae99ae6625fbeb61c8cb27d1af1f5a06';

// The pinned SHA-256 of packages/plugin-api/api/1.8.0.d.ts (LF bytes). 1.9.0 adds a snapshot; this one never moves either.
const PA_1_8_0_SHA256 = '827e70f504d8ff9c83a5bc29ded824925dedbd74f561c44c6fc1898bf7e48be4';

// The pinned SHA-256 of packages/plugin-api/api/1.9.0.d.ts (LF bytes). 1.10.0 adds a snapshot; this one never moves either.
const PA_1_9_0_SHA256 = '827e70f504d8ff9c83a5bc29ded824925dedbd74f561c44c6fc1898bf7e48be4';

// The pinned SHA-256 of packages/plugin-api/api/1.10.0.d.ts (LF bytes). 1.11.0 adds a snapshot; this one never moves either.
const PA_1_10_0_SHA256 = '6477fba963fe2900af2bd3f69f9cb8707365fd1ca7bb3dcfd789e5200dda1cc4';

// The pinned SHA-256 of packages/plugin-api/api/1.11.0.d.ts (LF bytes). 1.12.0 adds a snapshot; this one never moves either.
const PA_1_11_0_SHA256 = '13c034f72693371bc32e22554477f6808e9624ee16bbbdd9dc885e9e19aa0b67';

// The pinned SHA-256 of packages/plugin-api/api/1.12.0.d.ts (LF bytes). 1.13.0 adds a snapshot; this one never moves either.
const PA_1_12_0_SHA256 = '1e1cbe2a7dcf0266580bc156bab4ea88535d4d2eb27466a9805b05f0598c1431';

// The pinned SHA-256 of packages/plugin-api/api/1.13.0.d.ts (LF bytes). 1.14.0 adds a snapshot; this one never moves either.
const PA_1_13_0_SHA256 = '1dee18d1d051f57189db1361c625b7cab721777f75024f6b3d1b1281692d00d1';

// The pinned SHA-256 of packages/plugin-api/api/1.14.0.d.ts (LF bytes). 1.15.0 adds a snapshot; this one never moves either.
const PA_1_14_0_SHA256 = '68e466cecafefb791628e65227c6b6fab51b57cb8b3cf59feee738a18bd3d5a0';

// The pinned SHA-256 of packages/plugin-api/api/1.15.0.d.ts (LF bytes). 1.16.0 adds a snapshot; this one never moves either.
const PA_1_15_0_SHA256 = '5c72ce57f4facaadc172fba15fe9641a14042d336395caa2fb78944ca5a95857';

// The pinned SHA-256 of packages/plugin-api/api/1.16.0.d.ts (LF bytes). 1.17.0 adds a snapshot; this one never moves either.
const PA_1_16_0_SHA256 = '058912559b4fe55416d6d4b6c479906e0fe6b85a4b083d82d295f8fe11f009d5';

// The pinned SHA-256 of packages/plugin-api/api/1.17.0.d.ts (LF bytes). 1.18.0 adds a snapshot; this one never moves either.
const PA_1_17_0_SHA256 = 'f8942d36eb4ac8040613acf95f4f28ac0fee401b8622d58bb25281cce3d08da9';
// The pinned SHA-256 of packages/plugin-api/api/1.18.0.d.ts (LF bytes). 1.19.0 adds a snapshot; this one never moves either.
const PA_1_18_0_SHA256 = '14a1dac76a284f56d83c1cdb397aff5019120d21054cdb06f0e4f27bfe7ad24f';
// The pinned SHA-256 of packages/plugin-api/api/1.19.0.d.ts (LF bytes). 1.20.0 adds a snapshot; this one never moves either.
const PA_1_19_0_SHA256 = '397714ff1ab9ed24aafac0b5fcb9f4e9fedabf8c1b16fb179f0a30b330bf9e72';
// The pinned SHA-256 of packages/plugin-api/api/1.20.0.d.ts (LF bytes). 1.21.0 adds a snapshot; this one never moves either.
const PA_1_20_0_SHA256 = 'e709f108fe4aacd7380bda18235624d18920bccbd9a4f6c0cb71f30df26c8132';
// The pinned SHA-256 of packages/plugin-api/api/1.21.0.d.ts (LF bytes). 1.22.0 adds a snapshot; this one never moves either.
const PA_1_21_0_SHA256 = '298b48c9f6fd73f81a6006dab11388f36136c3d5a7b4b786faf1d53973a7bd89';

// The pinned SHA-256 of packages/plugin-api/api/1.22.0.d.ts (LF bytes). 1.23.0 adds a snapshot; this one never moves either.
const PA_1_22_0_SHA256 = '2d0366840bbada80d22afbff0523118d0c8e895b54005e3650ca9a27a96bfcd5';
// The pinned SHA-256 of packages/plugin-api/api/1.23.0.d.ts (LF bytes). 1.24.0 adds a snapshot; this one never moves either (its turns text is superseded in 1.24.0, not edited).
const PA_1_23_0_SHA256 = 'db53bb5f2f8eb7e7fdd16a498a182e19cb8fa08aad2622149373b66fe15856f7';
// The pinned SHA-256 of packages/plugin-api/api/1.24.0.d.ts (LF bytes). 1.25.0 adds a snapshot; this one never moves either (1.24.0 was never released, the pin starts with 1.25.0).
const PA_1_24_0_SHA256 = '0f2522a1f1ea84556f96c067a5d574add15c92bf33eb18729b9e35b2892071fd';
// The pinned SHA-256 of packages/plugin-api/api/1.25.0.d.ts (LF bytes). 1.26.0 adds a snapshot; this one never moves either (its `turnsPerAsk: 6 | 12 | 16` is
// superseded in 1.26.0 by a number, not widened in place: a plugin typed against it is answered in its shape, AiService.olderTurns).
const PA_1_25_0_SHA256 = '9323b9b5c7da2c20e1d339675655b69a29f886a70f5cf9f2bd486f6765503bde';
// The pinned SHA-256 of packages/plugin-api/api/1.26.0.d.ts (LF bytes). 1.27.0 adds a snapshot; this one never moves either (its `DataPackId` has no `market.hubs`).
const PA_1_26_0_SHA256 = '63a5f64954a157039f0e388d8a19a062ed3a2dbdf3db1428be1670812cb01860';
// The pinned SHA-256 of packages/plugin-api/api/1.27.0.d.ts (LF bytes). 1.28.0 adds a snapshot; this one never moves either (its `ThemeInfo` has no `motion`).
const PA_1_27_0_SHA256 = '2d0064dad35520555e48cc9b176a1317044719778fd98471bde52cebac60e28b';
// The pinned SHA-256 of packages/plugin-api/api/1.28.0.d.ts (LF bytes). 1.29.0 adds a snapshot; this one never moves either (no `setBounds` on its `WindowsNamespace`,
// no `windowClass`, no hotkey `trigger`).
const PA_1_28_0_SHA256 = 'e5f7fe363b1c50c3bde0597ba808bc9f159aad1309942a93c9d76746de7af48e';
// The pinned SHA-256 of packages/plugin-api/api/1.29.0.d.ts (LF bytes). 1.30.0 adds a snapshot; this one never moves either (1.30.0 adds the manifest field `wasm`
// only, so its snapshot equals this one, the 1.9.0 rule: PA-1-30-0-equals-1-29-0).
const PA_1_29_0_SHA256 = '68d4132b76f93c2d012a58f2fb0a62adab428f699d8357e2c8a640998f2533f2';
// The pinned SHA-256 of packages/plugin-api/api/1.30.0.d.ts (LF bytes). 1.31.0 adds a snapshot; this one never moves either (its `FitDamagePatternId` has no faction presets).
const PA_1_30_0_SHA256 = '68d4132b76f93c2d012a58f2fb0a62adab428f699d8357e2c8a640998f2533f2';
// The pinned SHA-256 of packages/plugin-api/api/1.31.0.d.ts (LF bytes). 1.32.0 adds a snapshot; this one never moves either (its `ServiceCallContext` has no `firstParty`).
const PA_1_31_0_SHA256 = '0cdaec1151822204cc841fcc7a34d633a22773c4e7ae9a695209db7bec272e30';
// The pinned SHA-256 of packages/plugin-api/api/1.32.0.d.ts (LF bytes). 1.33.0 adds a snapshot; this one never moves either (its `ServiceCallContext` has no
// `canSendOut` and no `egress`).
const PA_1_32_0_SHA256 = '7157bba5d6565728fdc4e2caf27d332e70857323f9ac94a8a8fbf8ac3c06e42b';
// The pinned SHA-256 of packages/plugin-api/api/1.33.0.d.ts (LF bytes). 1.34.0 adds a snapshot; this one never moves either (no `images` namespace, no
// string `query` values on esi.get).
const PA_1_33_0_SHA256 = '297bb50c4029e7199c3fb988b8eba3b1c3490f6a63ad01d4f80c39f8b88f36d7';
// The pinned SHA-256 of packages/plugin-api/api/1.34.0.d.ts (LF bytes). 1.35.0 adds a snapshot; this one never moves either (no `MiningCompress` kind).
const PA_1_34_0_SHA256 = '22e143c39da53f58882929b01b04f1313dc30a019653016a7561978df2197705';
// The pinned SHA-256 of packages/plugin-api/api/1.35.0.d.ts (LF bytes). 1.36.0 adds a snapshot; this one never moves either (no `networkDenial`, no optional
// `localNetwork`).
const PA_1_35_0_SHA256 = 'e1378a17914df98201e1f1515199734966a4bda78cb6aa77eed824541a5f56c0';
// The pinned SHA-256 of packages/plugin-api/api/1.36.0.d.ts (LF bytes). 1.37.0 adds a snapshot; this one never moves either (no `market.depth`).
const PA_1_36_0_SHA256 = 'bf1552c02329b2c522e04a8072d7d5d8861dfda56dff2861fe0270556770cb1f';

// API 1.30.0: the plugin API version that added each top-level key of host/src/schemas/manifest.v1.json. The schema refuses unknown
// top-level keys (`additionalProperties: false`), so every older host refuses a new key: a new key needs a new minor, an engines rule and the README's
// "`^1.N` when you set `key`" line, and a key added without an entry here fails PA-manifest-keys (one labelled with a shipped version: PA-manifest-keysets).
// The versions come from `git log -p` of the schema: every key but suspendUnderPressure (1a2c939c, 1.9.0) was there before the 1.0.0 freeze (203f42f1). The
// top level only: `permissions.*` and `contributes.*` keys stay out.
const MANIFEST_KEYS: Readonly<Record<string, string>> = {
  id: '1.0.0', name: '1.0.0', author: '1.0.0', version: '1.0.0', engines: '1.0.0', esiCompatibilityDate: '1.0.0', main: '1.0.0', background: '1.0.0',
  color: '1.0.0', icon: '1.0.0', description: '1.0.0', activationEvents: '1.0.0', permissions: '1.0.0', contributes: '1.0.0',
  suspendUnderPressure: '1.9.0', wasm: '1.30.0',
};
/** Why the manifest schema's top level and MANIFEST_KEYS disagree ('' when they agree): an open top level, a key on one side only, a version above the host's, or a key after 1.0.0 the README's engines list does not name. */
function manifestKeysProblem(schema: { additionalProperties?: unknown; properties?: Record<string, unknown> }, keys: Readonly<Record<string, string>>, readme: string): string {
  if (schema.additionalProperties !== false) return 'the top level of the schema is open (additionalProperties is not false)';
  const got = Object.keys(schema.properties ?? {});
  const extra = got.filter(k => !Object.hasOwn(keys, k)), gone = Object.keys(keys).filter(k => !got.includes(k));
  if (extra.length || gone.length) return `in the schema only: ${extra.join(', ') || '-'}; in MANIFEST_KEYS only: ${gone.join(', ') || '-'}`;
  for (const [k, v] of Object.entries(keys)) {
    if (semver.valid(v) !== v || semver.gt(v, HOST_API.version)) return `${k}: ${v} is not a version up to the host's ${HOST_API.version}`;
    const caret = `^${v.split('.').slice(0, 2).join('.')}`;
    if (v !== '1.0.0' && !readme.includes(`\`${caret}\` when you set \`${k}\``)) return `${k}: the README's engines list does not say \`${caret}\` when you set \`${k}\``;
  }
  return '';
}
// The SHA-256 of the top-level key set of each version in MANIFEST_KEYS: the keys whose version is at most that one, sorted, one per line (LF, no newline at
// the end). manifestKeysProblem sees a key with no version, not a new key labelled with a shipped one; that moves the shipped version's pin and fails
// PA-manifest-keysets. A new key with a new version adds a pin; a pin never moves.
const MANIFEST_KEYSETS: Readonly<Record<string, string>> = {
  '1.0.0': 'acfb9498d15b7dc95185cf0a50221e4d3894c4ae7aa655a220f45490b3be1b87',
  '1.9.0': 'a5382f5c6a48cb436af577619e3813cd1ac93011d3d2bf17cc4544b1264ae996',
  '1.30.0': 'ea0b848378a7e0a78e7bbd9f6e2f7d1180a51227ab442be013827835318934db',
};
/** Why MANIFEST_KEYS and the key-set pins disagree ('' when they agree): a version with no pin, or a version whose key set hashes to another value. */
function manifestKeysetsProblem(keys: Readonly<Record<string, string>>, pins: Readonly<Record<string, string>>): string {
  const unpinned = [...new Set(Object.values(keys))].filter(v => !Object.hasOwn(pins, v));
  if (unpinned.length) return `no key-set pin for ${unpinned.join(', ')}`;
  for (const [v, want] of Object.entries(pins)) {
    const set = Object.keys(keys).filter(k => semver.lte(keys[k], v)).sort();
    const got = crypto.createHash('sha256').update(set.join('\n')).digest('hex');
    if (got !== want) return `${v}: the key set ${set.join(', ')} hashes to ${got}, not the pinned ${want}`;
  }
  return '';
}

function main(): void {
  const pkg = JSON.parse(fs.readFileSync(path.join(PKG, 'package.json'), 'utf8')) as { version: string; private?: boolean; publishConfig?: { access?: string } };
  check('PA-version', pkg.version === '1.37.0' && pkg.private !== true && pkg.publishConfig?.access === 'public' && (HOST_API.version as string) === '1.37.0',
    `package ${pkg.version} private=${pkg.private} access=${pkg.publishConfig?.access} host ${HOST_API.version}`);

  const built = fs.readFileSync(path.join(PKG, 'dist', 'index.d.ts'));
  const frozen = fs.readFileSync(path.join(PKG, 'api', '1.37.0.d.ts'));
  check('PA-surface-frozen', same(built, frozen), `built ${lf(built).length} bytes, frozen ${lf(frozen).length}`);
  // The optional-permission docs of 1.17.0 say what the host does: an interface with the JSDoc block before it.
  const ft = frozen.toString('utf8').replace(/\r\n/g, '\n');
  const block = (name: string): string => { const i = ft.indexOf(`export interface ${name} {`); return i < 0 ? '' : ft.slice(ft.lastIndexOf('/**', i), ft.indexOf('\n}', i)); };
  const docBefore = (text: string, member: string): string => /\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*$/.exec(text.slice(0, Math.max(0, text.indexOf(member))))?.[1] ?? '';
  check('PA-doc-optional-notifications (L4): OptionalSet documents `notifications` as `true` only', docBefore(block('OptionalSet'), 'notifications?: boolean;').includes('`true` only'), docBefore(block('OptionalSet'), 'notifications?: boolean;'));
  const reqDoc = docBefore(block('PermissionsNamespace'), 'request(items: OptionalSet)');
  check('PA-doc-request-gesture (L5): request says a call refused before the host decides keeps its gesture, and one that reaches the decision spends it whatever the answer',
    !reqDoc.includes('spends no') && reqDoc.includes('keeps the gesture') && /spends\s+it[^.]*whatever\s+the\s+answer/.test(reqDoc), reqDoc);
  // groups() says where the members the order does not list go (the group's stored order, not the vault's), and open() resolves once the
  // host has taken the request, not once the window shows it. The doc text is read as one line (the leading ` * ` of each line dropped).
  const chDoc = (member: string): string => docBefore(block('CharactersNamespace'), member).replace(/\n\s*\*\s?/g, ' ').replace(/\s+/g, ' ');
  check('PA-doc-groups-order (L-5): groups() says members the order does not list keep the group\'s stored order', /keep the group's stored order/.test(chDoc('groups(): Promise')) && !/as `list\(\)`/.test(chDoc('groups(): Promise')), chDoc('groups(): Promise'));
  check('PA-doc-open-resolves (L-8): open() resolves once the host has taken the request', /Resolves `true` once the host has taken the request/.test(chDoc('open(params')) && !/once the host shows it/.test(chDoc('open(params')), chDoc('open(params'));
  // The ESI writes are declared in 1.24.0 only where the preload posts them (the esi namespace), with fixed text, and nowhere else.
  const esiDoc = (member: string): string => docBefore(block('EsiNamespace'), member).replace(/\n\s*\*\s?/g, ' ').replace(/\s+/g, ' ');
  const preSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload-plugin.ts'), 'utf8');
  check('PA-esiwrite-declared: EsiNamespace declares saveFitting and deleteFitting, the preload\'s esi row posts both, no other interface declares them, the doc has the fixed text',
    block('EsiNamespace').includes('saveFitting(params: EsiFittingSaveParams): Promise<EsiFittingSaveResult>;') && block('EsiNamespace').includes('deleteFitting(params: {')
    && (ft.match(/saveFitting\(/g) ?? []).length === 1 && (ft.match(/deleteFitting\(/g) ?? []).length === 1 && /esi: \{ methods: \[[^\]]*'saveFitting', 'deleteFitting'\]/.test(preSrc)
    && esiDoc('saveFitting(params').includes("Needs esi-fittings.write_fittings.v1 in permissions.optional.esi, granted, and on the character's token. `replaces` and deleteFitting also need esi-fittings.read_fittings.v1 in permissions.esi and on the token: the host reads the fitting to show it. The main page and one user gesture per call, which opens the host's confirmation; the host writes only after the user confirms there. Each write is sent once. `unknown`: the request was sent and no answer came; read the character's fittings before you try again. No other ESI write route exists."),
    esiDoc('saveFitting(params'));
  check('PA-esiwrite-results: the two result types are the plan\'s unions (saved with fittingId and old, deleted, cancelled, needs_reauth, refused with message, unknown)',
    ft.includes("export type EsiFittingSaveResult = {\n    status: 'saved';\n    fittingId: number;\n    old?: 'deleted' | 'not_deleted' | 'unknown';\n} | {\n    status: 'cancelled';\n} | {\n    status: 'needs_reauth';\n} | {\n    status: 'refused';\n    message: string;\n} | {\n    status: 'unknown';\n};")
    && ft.includes("export type EsiFittingDeleteResult = {\n    status: 'deleted';\n} | {\n    status: 'cancelled';\n} | {\n    status: 'needs_reauth';\n} | {\n    status: 'refused';\n    message: string;\n} | {\n    status: 'unknown';\n};")
    && ft.includes('export interface EsiFittingSaveParams {\n    characterId: number;\n    fitting: FitEsiBody;\n    replaces?: number;\n}'));
  const old = fs.readFileSync(path.join(PKG, 'api', '1.0.0.d.ts'));
  check('PA-old-snapshot-kept', sha(old) === PA_1_0_0_SHA256, sha(old));
  const old11 = fs.readFileSync(path.join(PKG, 'api', '1.1.0.d.ts'));
  check('PA-1-1-0-snapshot-kept', sha(old11) === PA_1_1_0_SHA256, sha(old11));
  const old12 = fs.readFileSync(path.join(PKG, 'api', '1.2.0.d.ts'));
  check('PA-1-2-0-snapshot-kept', sha(old12) === PA_1_2_0_SHA256, sha(old12));
  const old13 = fs.readFileSync(path.join(PKG, 'api', '1.3.0.d.ts'));
  check('PA-1-3-0-snapshot-kept', sha(old13) === PA_1_3_0_SHA256, sha(old13));
  const old14 = fs.readFileSync(path.join(PKG, 'api', '1.4.0.d.ts'));
  check('PA-1-4-0-snapshot-kept', sha(old14) === PA_1_4_0_SHA256, sha(old14));
  const old15 = fs.readFileSync(path.join(PKG, 'api', '1.5.0.d.ts'));
  check('PA-1-5-0-snapshot-kept', sha(old15) === PA_1_5_0_SHA256, sha(old15));
  const old17 = fs.readFileSync(path.join(PKG, 'api', '1.7.0.d.ts'));
  check('PA-1-7-0-snapshot-kept', sha(old17) === PA_1_7_0_SHA256, sha(old17));
  const old18 = fs.readFileSync(path.join(PKG, 'api', '1.8.0.d.ts'));
  check('PA-1-8-0-snapshot-kept', sha(old18) === PA_1_8_0_SHA256, sha(old18));
  const old19 = fs.readFileSync(path.join(PKG, 'api', '1.9.0.d.ts'));
  check('PA-1-9-0-snapshot-kept', sha(old19) === PA_1_9_0_SHA256, sha(old19));
  const old110 = fs.readFileSync(path.join(PKG, 'api', '1.10.0.d.ts'));
  check('PA-1-10-0-snapshot-kept', sha(old110) === PA_1_10_0_SHA256, sha(old110));
  const old111 = fs.readFileSync(path.join(PKG, 'api', '1.11.0.d.ts'));
  check('PA-1-11-0-snapshot-kept', sha(old111) === PA_1_11_0_SHA256, sha(old111));
  const old112 = fs.readFileSync(path.join(PKG, 'api', '1.12.0.d.ts'));
  check('PA-1-12-0-snapshot-kept', sha(old112) === PA_1_12_0_SHA256, sha(old112));
  const old113 = fs.readFileSync(path.join(PKG, 'api', '1.13.0.d.ts'));
  check('PA-1-13-0-snapshot-kept', sha(old113) === PA_1_13_0_SHA256, sha(old113));
  const old114 = fs.readFileSync(path.join(PKG, 'api', '1.14.0.d.ts'));
  check('PA-1-14-0-snapshot-kept', sha(old114) === PA_1_14_0_SHA256, sha(old114));
  const old115 = fs.readFileSync(path.join(PKG, 'api', '1.15.0.d.ts'));
  check('PA-1-15-0-snapshot-kept', sha(old115) === PA_1_15_0_SHA256, sha(old115));
  const old118 = fs.readFileSync(path.join(PKG, 'api', '1.18.0.d.ts'));
  check('PA-1-18-0-snapshot-kept', sha(old118) === PA_1_18_0_SHA256, sha(old118));
  const old119 = fs.readFileSync(path.join(PKG, 'api', '1.19.0.d.ts'));
  check('PA-1-19-0-snapshot-kept', sha(old119) === PA_1_19_0_SHA256, sha(old119));
  const old120 = fs.readFileSync(path.join(PKG, 'api', '1.20.0.d.ts'));
  check('PA-1-20-0-snapshot-kept', sha(old120) === PA_1_20_0_SHA256, sha(old120));
  const old122 = fs.readFileSync(path.join(PKG, 'api', '1.22.0.d.ts'));
  check('PA-1-22-0-snapshot-kept', sha(old122) === PA_1_22_0_SHA256, sha(old122));
  const old124 = fs.readFileSync(path.join(PKG, 'api', '1.24.0.d.ts'));
  check('PA-1-24-0-snapshot-kept', sha(old124) === PA_1_24_0_SHA256, sha(old124));
  // API 1.25.0: `dataset` is declared on DataApiNamespace only, the preload's dataapi row posts it, and the 1.24.0 snapshot does not have it.
  check('PA-dataset-declared: DataApiNamespace declares dataset, the preload\'s dataapi row posts it, 1.24.0 has none',
    /dataset\(params: \{\s*name: DatasetName;?\s*\}\): Promise<DatasetResult>/.test(block('DataApiNamespace')) && /export type DatasetName = 'intel-gates-now' \| 'intel-systems-hour' \| 'intel-gates-profile'/.test(frozen.toString('utf8'))
    && /dataapi: \{ methods: \[[^\]]*'dataset'/.test(fs.readFileSync(path.join(__dirname, '..', 'src', 'preload-plugin.ts'), 'utf8')) && !old124.toString('utf8').includes('DatasetName'));
  const old127 = fs.readFileSync(path.join(PKG, 'api', '1.27.0.d.ts'));
  check('PA-1-27-0-snapshot-kept', sha(old127) === PA_1_27_0_SHA256, sha(old127));
  // API 1.28.0 (desktop motion): ThemeInfo carries the resolved `motion` level as the union of the three, documented from 1.28.0 (`^1.28`); the 1.27.0 snapshot has none.
  {
    const themeDoc = block('ThemeInfo');
    check('PA-theme-motion-1-28: ThemeInfo declares motion as full, reduced or off, the doc names ^1.28 and the resolved level; 1.27.0 has none',
      /\n    motion: 'full' \| 'reduced' \| 'off';$/.test(themeDoc) && (ft.match(/motion: 'full' \| 'reduced' \| 'off';/g) ?? []).length === 1 && /API 1\.28\.0 \(`\^1\.28`\)/.test(themeDoc) && /resolved motion level/.test(themeDoc)
      && !/motion/.test(old127.toString('utf8').slice(old127.toString('utf8').indexOf('export interface ThemeInfo'), old127.toString('utf8').indexOf('export interface ThemeNamespace'))), themeDoc.slice(-400));
  }
  const old128 = fs.readFileSync(path.join(PKG, 'api', '1.28.0.d.ts'));
  check('PA-1-28-0-snapshot-kept', sha(old128) === PA_1_28_0_SHA256, sha(old128));
  const old129 = fs.readFileSync(path.join(PKG, 'api', '1.29.0.d.ts'));
  check('PA-1-29-0-snapshot-kept', sha(old129) === PA_1_29_0_SHA256, sha(old129));
  // API 1.30.0 adds the manifest field `wasm` and no declaration (the 1.9.0 rule, stated in the README): the two snapshots are equal after LF normalisation.
  const old130 = fs.readFileSync(path.join(PKG, 'api', '1.30.0.d.ts'));
  check('PA-1-30-0-snapshot-kept', sha(old130) === PA_1_30_0_SHA256, sha(old130));
  check('PA-1-30-0-equals-1-29-0', same(old130, old129), `1.30.0 ${sha(old130)}, 1.29.0 ${sha(old129)}`);
  const old131 = fs.readFileSync(path.join(PKG, 'api', '1.31.0.d.ts'));
  check('PA-1-31-0-snapshot-kept', sha(old131) === PA_1_31_0_SHA256, sha(old131));
  // API 1.32.0: ServiceCallContext gains `firstParty`, the host's first-party verdict on the consumer, documented in the
  // services.handle comment; the 1.31.0 snapshot has none of it.
  {
    const o131 = old131.toString('utf8').replace(/\r\n/g, '\n');
    const ctxOf = (t: string) => { const i = t.indexOf('export interface ServiceCallContext {'); return i < 0 ? '' : t.slice(i, t.indexOf('\n}', i)); };
    const hi = ft.indexOf('handle(iface: string, method: string'), hdoc = hi < 0 ? '' : ft.slice(ft.lastIndexOf('/**', hi), hi).replace(/\s*\n\s*\*\s?/g, ' ');
    check('PA-service-attest-first-party-1-32: ServiceCallContext declares firstParty: boolean beside builtIn, the handle doc names 1.32.0 and says false for a built-in; 1.31.0 has none',
      /\bfirstParty: boolean;/.test(ctxOf(ft)) && /\bbuiltIn: boolean;/.test(ctxOf(ft)) && /`firstParty` \(1\.32\.0\)/.test(hdoc) && /false for a built-in/.test(hdoc)
      && ctxOf(o131) !== '' && !ctxOf(o131).includes('firstParty'), ctxOf(ft).slice(0, 300));
  }
  // API 1.33.0: ServiceCallContext gains `canSendOut` and `egress`, the host's attestation of the paths by which the
  // consumer could send data out of the app (from its declared manifest), documented with 1.33.0. The 1.33.0 snapshot is pinned since 1.34.0; the 1.32.0 snapshot
  // never moves and has none of it. A missing 1.33.0 snapshot fails here by name.
  {
    const old132 = fs.readFileSync(path.join(PKG, 'api', '1.32.0.d.ts'));
    check('PA-1-32-0-snapshot-kept', sha(old132) === PA_1_32_0_SHA256, sha(old132));
    const f133 = path.join(PKG, 'api', '1.33.0.d.ts');
    const new133 = fs.existsSync(f133) ? fs.readFileSync(f133) : null;
    check('PA-1-33-0-snapshot-kept', new133 !== null && sha(new133) === PA_1_33_0_SHA256, new133 === null ? 'api/1.33.0.d.ts missing' : sha(new133));
    const t133 = new133 === null ? '' : new133.toString('utf8').replace(/\r\n/g, '\n');
    const o132 = old132.toString('utf8').replace(/\r\n/g, '\n');
    const ctxOf = (t: string) => { const i = t.indexOf('export interface ServiceCallContext {'); return i < 0 ? '' : t.slice(i, t.indexOf('\n}', i)); };
    const c133 = ctxOf(t133);
    const union = /export type EgressPath = ([^;]+);/.exec(t133)?.[1] ?? '';
    const paths = union.split('|').map(s => s.trim()).sort();
    check('PA-service-attest-egress-1-33: ServiceCallContext declares readonly canSendOut: boolean and readonly egress: readonly EgressPath[] with 1.33.0 docs; EgressPath is the five paths (no chat, ruling 2026-12-07); 1.32.0 has none of it',
      /\breadonly canSendOut: boolean;/.test(c133) && /\breadonly egress: readonly EgressPath\[\];/.test(c133) && /1\.33\.0/.test(c133)
      && JSON.stringify(paths) === `["'account'","'ai'","'network'","'provides'","'services'"]`
      && ctxOf(o132) !== '' && !ctxOf(o132).includes('canSendOut') && !ctxOf(o132).includes('egress') && !o132.includes('EgressPath'),
      `${new133 === null ? 'api/1.33.0.d.ts missing; ' : ''}EgressPath = ${union || '(none)'}; ${c133.slice(0, 200)}`);
    // The host's fail-closed list (egress-attest.ts EGRESS_ALL) is exactly the published union: a path added on one side only would either never be
    // attested or be attested under a name the d.ts does not know.
    const hostPaths = EGRESS_ALL.map(p => `'${p}'`);
    check('PA-egress-all-matches-d-ts: EGRESS_ALL equals the 1.33.0 EgressPath union (same paths, EGRESS_ALL sorted)',
      paths.length > 0 && JSON.stringify(hostPaths) === JSON.stringify(paths), `EGRESS_ALL ${JSON.stringify(EGRESS_ALL)}; d.ts ${JSON.stringify(paths)}`);
  }
  // API 1.34.0 (Industry items): EveCyno gains the optional `images` namespace (absent on a host before 1.34.0, so a plugin
  // tests for it), ImagesNamespace declares typeIcon with its params and a data-URL-or-null result, Feature names 'images', the preload's images row posts
  // typeIcon, and esi.get `query` takes string values on the declared keys. The 1.33.0 snapshot has none of it.
  {
    const t133 = fs.readFileSync(path.join(PKG, 'api', '1.33.0.d.ts')).toString('utf8').replace(/\r\n/g, '\n');
    const flat = (t: string): string => t.replace(/\n\s*\*\s?/g, ' ').replace(/\s+/g, ' ');
    const eveCyno = block('EveCyno'), imgNs = block('ImagesNamespace');
    const nsDoc = flat(docBefore(eveCyno, 'images?: ImagesNamespace;'));
    const tiDoc = flat(docBefore(imgNs, 'typeIcon(params: TypeIconParams)'));
    const featureOf = (t: string): string => /export type Feature =([^;]+);/.exec(t)?.[1] ?? '';
    check('PA-images-1-34: EveCyno declares images as optional, the doc names 1.34.0 and the presence test; ImagesNamespace declares typeIcon(TypeIconParams): Promise<string | null>; the preload posts it; 1.33.0 has none',
      /\n    images\?: ImagesNamespace;/.test(eveCyno) && !/\n    images: ImagesNamespace;/.test(ft) && /1\.34\.0/.test(nsDoc) && /absent on a host before API 1\.34\.0/.test(nsDoc) && /typeof eveCyno\.images\?\.typeIcon === 'function'/.test(nsDoc)
      && /\n    typeIcon\(params: TypeIconParams\): Promise<string \| null>;/.test(imgNs) && (ft.match(/typeIcon\(params/g) ?? []).length === 1
      && /images: \{ methods: \['typeIcon'\] \}/.test(preSrc)
      && !t133.includes('ImagesNamespace') && !t133.includes('typeIcon') && !t133.includes('TypeIcon'), nsDoc.slice(0, 300));
    check('PA-type-icon-params-1-34: TypeIconParams is typeId, an optional variant of icon, bp or bpc, and an optional size of 32 or 64; the doc names the data URL, null, bad_params, the setting and no network',
      /export type TypeIconVariant = 'icon' \| 'bp' \| 'bpc';/.test(ft) && /export interface TypeIconParams \{\s+typeId: number;\s+(?:\/\*\*[^*]*\*\/\s+)?variant\?: TypeIconVariant;\s+(?:\/\*\*[^*]*\*\/\s+)?size\?: 32 \| 64;\s+\}/.test(ft)
      && /`data:image\/png;base64,` or `data:image\/jpeg;base64,` URL/.test(tiDoc) && /`null`/.test(tiDoc) && /`bad_params`/.test(tiDoc) && /Item images/.test(tiDoc) && /needs no `network`/.test(tiDoc), tiDoc.slice(0, 300));
    check('PA-feature-images-1-34: Feature names images (so Namespace does), 1.33.0 does not',
      /'images'/.test(featureOf(ft)) && featureOf(t133) !== '' && !/'images'/.test(featureOf(t133)), featureOf(ft));
    const q = (t: string): string => flat(t.slice(t.indexOf('export interface EsiGetParams'), t.indexOf('export interface EsiResult')));
    check('PA-esi-query-string-1-34: EsiGetParams.query takes number, boolean or string, the doc names ^1.34, search and categories on the search route and the corporation structures page; 1.33.0 takes number or boolean',
      /query\?: Record<string, number \| boolean \| string>;/.test(q(ft)) && /API 1\.34\.0 \(`\^1\.34`/.test(q(ft)) && /`search` and `categories`/.test(q(ft)) && /`\/corporations\/\{corporation_id\}\/structures`/.test(q(ft))
      && /query\?: Record<string, number \| boolean>;/.test(q(t133)) && !/1\.34\.0/.test(q(t133)), q(ft).slice(-400));
  }
  // API 1.35.0 (mining overlay hold, 2026-12-14): GameEventKind gains `MiningCompress` (the `mining` family; `ore` the raw ore, `amount` the compressed units made),
  // documented with 1.35.0. Type change only: no method, no manifest field. The 1.34.0 snapshot is pinned by its hash and has none of it.
  {
    const f134 = path.join(PKG, 'api', '1.34.0.d.ts');
    const old134 = fs.existsSync(f134) ? fs.readFileSync(f134) : null;
    check('PA-1-34-0-snapshot-kept', old134 !== null && sha(old134) === PA_1_34_0_SHA256, old134 === null ? 'api/1.34.0.d.ts missing' : sha(old134));
    const t134 = old134 === null ? '' : old134.toString('utf8').replace(/\r\n/g, '\n');
    const flat = (t: string): string => t.replace(/\n\s*\*\s?/g, ' ').replace(/\s+/g, ' ');
    const kindOf = (t: string): string => /export type GameEventKind =([^;]+);/.exec(t)?.[1] ?? '';
    const kindDoc = flat(docBefore(ft, 'export type GameEventKind ='));
    check('PA-mining-compress-1-35: GameEventKind names MiningCompress after MiningResidue, the doc names 1.35.0, ^1.35, ore and amount; the mining family doc names compression; 1.34.0 has none of it',
      /'MiningResidue' \| 'MiningCompress' \| 'MiningStop'/.test(kindOf(ft)) && /`MiningCompress` \(API 1\.35\.0, `\^1\.35`\)/.test(kindDoc) && /`ore` is the raw ore's name/.test(kindDoc)
      && /`amount` the number of compressed units/.test(kindDoc) && /`mining`: yields, residue, compression \(1\.35\.0\), stops/.test(ft)
      && kindOf(t134) !== '' && !t134.includes('MiningCompress'), `${kindOf(ft)} | ${kindDoc.slice(0, 300)}`);
  }
  // API 1.36.0: HostNamespace gains networkDenial({ origin }), which says why the host refused a request; its reasons are the proxy's,
  // one for one; OptionalSet gains localNetwork. The manifest field `localNetwork` is in the README. The 1.35.0 snapshot has none of it.
  {
    const f135 = path.join(PKG, 'api', '1.35.0.d.ts');
    const old135 = fs.existsSync(f135) ? fs.readFileSync(f135) : null;
    check('PA-1-35-0-snapshot-kept', old135 !== null && sha(old135) === PA_1_35_0_SHA256, old135 === null ? 'api/1.35.0.d.ts missing' : sha(old135));
    const t135 = old135 === null ? '' : old135.toString('utf8').replace(/\r\n/g, '\n');
    const flat = (t: string): string => t.replace(/\n\s*\*\s?/g, ' ').replace(/\s+/g, ' ');
    const hostNs = block('HostNamespace'), optSet = block('OptionalSet');
    const ndDoc = flat(docBefore(hostNs, 'networkDenial(params: {')), reasonDoc = flat(docBefore(ft, 'export type NetworkDenialReason ='));
    const reasons = [...(/export type NetworkDenialReason =([^;]+);/.exec(ft)?.[1] ?? '').matchAll(/'([a-z_]+)'/g)].map(m => m[1]);
    const want = ['not_declared', 'not_granted', 'blocked_private_address', 'app_listener', 'public_http', 'unresolvable', 'busy'];
    check('PA-network-denial-1-36: HostNamespace declares networkDenial, NetworkDenialReason has the seven reasons, each in the doc; the docs name 1.36.0 and ^1.36; the preload posts it; 1.35.0 has none',
      /\n    networkDenial\(params: \{\s+origin: string;\s+\}\): Promise<\{\s+reason: NetworkDenialReason;\s+\} \| null>;/.test(hostNs) && JSON.stringify(reasons) === JSON.stringify(want)
      && want.every(r => reasonDoc.includes(`\`${r}\``)) && /1\.36\.0/.test(ndDoc) && /`\^1\.36`/.test(ndDoc) && /`bad_params`/.test(ndDoc)
      && /host: \{ methods: \[[^\]]*'networkDenial'\] \}/.test(preSrc) && t135 !== '' && !/networkDenial|NetworkDenial/.test(t135), `${JSON.stringify(reasons)} | ${ndDoc.slice(0, 300)}`);
    check('PA-local-network-1-36: OptionalSet names localNetwork (a boolean); 1.35.0 has none', /\n    localNetwork\?: boolean;/.test(optSet) && t135 !== '' && !t135.includes('localNetwork'));
    const rd = fs.readFileSync(path.join(PKG, 'README.md'), 'utf8').replace(/\s+/g, ' ');
    const miss = ['1.36.0 adds', '`localNetwork`', '`^1.36` when you use `localNetwork`', '`eveCyno.host.networkDenial('].filter(w => !rd.includes(w));
    check('PA-local-network-readme-1-36: the README names localNetwork, its engines rule and networkDenial', miss.length === 0, miss.join(' | '));
  }
  // API 1.37.0: DataPackId gains `market.depth` with the types of its file, and two constants name the version the pack and the larger rate share of the region order
  // books exist from. The README's numbers of both rate shares are those of cynod (budget.go). The 1.36.0 snapshot has none of it.
  {
    const f136 = path.join(PKG, 'api', '1.36.0.d.ts');
    const old136 = fs.existsSync(f136) ? fs.readFileSync(f136) : null;
    check('PA-1-36-0-snapshot-kept', old136 !== null && sha(old136) === PA_1_36_0_SHA256, old136 === null ? 'api/1.36.0.d.ts missing' : sha(old136));
    const t136 = old136 === null ? '' : old136.toString('utf8');
    const keysOf = (name: string): string => [...block(name).slice(block(name).indexOf('export interface')).matchAll(/\n\s+([a-zA-Z]+)\??:/g)].map(m => m[1]).join();
    check('PA-depth-1-37: MarketDepthFile and MarketDepthHub have the keys of the file, the constants are 1.37.0, the docs say who may read the pack and that the manifest refuses its id; 1.36.0 has none',
      keysOf('MarketDepthFile') === 'format,version,builtAt,nextBuildAt,source,hubs' && keysOf('MarketDepthHub') === 'key,region,station,asOf,skip,types,id,n,buy,buyQty,steps,price,qty'
      && ft.includes('export declare const MARKET_DEPTH_API = "1.37.0";') && ft.includes('export declare const MARKET_ORDER_SHARE_API = "1.37.0";')
      && /the manifest refuses the id `market\.depth`/.test(block('DataNamespace')) && t136 !== '' && !/market\.depth|MarketDepth|MARKET_/.test(t136), `${keysOf('MarketDepthFile')} | ${keysOf('MarketDepthHub')}`);
    const go = fs.readFileSync(path.join(ROOT, 'cynod', 'internal', 'broker', 'budget.go'), 'utf8');
    const num = (name: string): string => new RegExp(`\\n\\t${name}\\s*= (\\d+)`).exec(go)?.[1] ?? 'missing';
    const flat = (t: string): string => t.replace(/\n\s*\*\s?/g, ' ').replace(/\s+/g, ' ');
    const rd = flat(fs.readFileSync(path.join(PKG, 'README.md'), 'utf8')), shareDoc = flat(docBefore(ft, 'export declare const MARKET_ORDER_SHARE_API'));
    const want = [`(burst ${num('ShareBurst')}, then ${num('ShareRate')} call per second; public routes share one \`public\` bucket per plugin)`, `at most ${num('MaxInFlight')} calls of one plugin are in flight`,
      `burst ${num('MarketOrderBurst')}, then ${num('ShareRate')} call per second per plugin, and burst ${num('MarketOrderSharedBurst')}, then ${num('MarketOrderSharedRate')} calls per second for all plugins together`,
      '1.37.0 adds the data pack `market.depth`', '`^1.37` when you cannot work without'];
    const missing = want.filter(w => !rd.includes(w));
    check('PA-share-readme-1-37: the README gives both rate shares with the numbers of cynod, the pack and its engines line', missing.length === 0, missing.join(' | '));
    check('PA-share-doc-1-37: the doc of MARKET_ORDER_SHARE_API has the same numbers',
      shareDoc.includes(`${num('MarketOrderBurst')} calls at once, then ${num('ShareRate')} per second for each plugin, and ${num('MarketOrderSharedBurst')}, then ${num('MarketOrderSharedRate')} per second, for all plugins together`)
      && shareDoc.includes(`(${num('ShareBurst')}, then ${num('ShareRate')} per second)`), shareDoc);
  }
  // API 1.31.0 (fit manager damage presets for every use): FitDamagePatternId gains 24 ids after the five generic ones, in this order (PvE, Abyss, PvP), documented from
  // 1.31.0 in four categories; FitDamageWeights and `damageWeights` on the evaluate options (and so the solve and job options) are new. The 1.30.0 snapshot has none of it.
  // Type changes only: no method, no manifest field.
  {
    const ids = ['uniform', 'em', 'thermal', 'kinetic', 'explosive', 'angel', 'blood', 'guristas', 'sansha', 'serpentis', 'rogueDrones',
      'abyssTriglavian', 'abyssDrifters', 'abyssSleepers', 'abyssRogueDrones', 'abyssOvermind', 'abyssSansha', 'abyssAngel', 'abyssConcord', 'abyssEdencom',
      'pvpMultifrequency', 'pvpScorch', 'pvpAntimatter', 'pvpVoid', 'pvpEmp', 'pvpPhasedPlasma', 'pvpFusion', 'pvpBarrage', 'pvpBaryon'].map(x => `'${x}'`).join(' | ');
    const o130 = old130.toString('utf8').replace(/\r\n/g, '\n');
    const i = ft.indexOf('export type FitDamagePatternId'), pre = ft.slice(ft.lastIndexOf('/**', i), i).replace(/\n\s*\*\s?/g, ' ').replace(/\s+/g, ' ');
    check('PA-fit-damage-presets-1-31: FitDamagePatternId is the five generic ids, the six PvE ids, nine Abyss ids and nine PvP ids in that order (29), the doc names 1.31.0, the four categories (General, PvE, Abyss, PvP), the SDE and "EHP figure only"; 1.30.0 has none',
      i > 0 && ft.includes(`export type FitDamagePatternId = ${ids};`) && /1\.31\.0: 24 more ids, 29 in all, in four categories/.test(pre) && /General:/.test(pre) && /PvE:/.test(pre) && /Abyss:/.test(pre) && /PvP:/.test(pre)
      && /derived from the SDE/.test(pre) && /change the EHP figure only/.test(pre)
      && /export type FitDamagePatternId = 'uniform' \| 'em' \| 'thermal' \| 'kinetic' \| 'explosive';/.test(o130) && !o130.includes('rogueDrones') && !o130.includes('abyss'), pre.slice(0, 300));
    const wi = ft.indexOf('export interface FitDamageWeights'), wpre = ft.slice(ft.lastIndexOf('/**', wi), wi).replace(/\n\s*\*\s?/g, ' ').replace(/\s+/g, ' ');
    check('PA-fit-damage-weights-1-31: FitDamageWeights is em, thermal, kinetic and explosive numbers, FitEvaluateOptions (and so FitSolveOptions and the job spec) has damageWeights, the doc names 1.31.0, the sum normalisation and the bad_params cases; 1.30.0 has none',
      wi > 0 && /export interface FitDamageWeights \{\s+em: number;\s+thermal: number;\s+kinetic: number;\s+explosive: number;\s+\}/.test(ft)
      && /export interface FitEvaluateOptions \{\s+defaultAmmo\?: boolean;\s+damagePattern\?: FitDamagePatternId;\s+damageWeights\?: FitDamageWeights;\s+\}/.test(ft)
      && /export interface FitSolveOptions extends FitEvaluateOptions /.test(ft) && /1\.31\.0/.test(wpre) && /normalises them by their sum/.test(wpre) && /sum of 0/.test(wpre) && /both `damagePattern` and `damageWeights`/.test(wpre)
      && !o130.includes('damageWeights') && !o130.includes('FitDamageWeights'), wpre.slice(0, 300));
  }
  // API 1.29.0 (multi-client parity): three window methods, a window class for `other` windows, and a hotkey trigger. The doc text is read as one
  // line (the leading ` * ` of each line dropped); the 1.28.0 snapshot has none of it.
  {
    const o128 = old128.toString('utf8').replace(/\r\n/g, '\n');
    const flat = (t: string): string => t.replace(/\n\s*\*\s?/g, ' ').replace(/\s+/g, ' ');
    const winNs = block('WindowsNamespace');
    const winDoc = flat(docBefore(winNs, 'export interface WindowsNamespace'));
    const sbDoc = flat(docBefore(winNs, 'setBounds(params'));
    check('PA-windows-move-1-29: WindowsNamespace declares extraClasses, moveSupport and setBounds with the plan\'s types, the preload\'s windows row posts the three, the docs name ^1.29, the main-page-or-hotkey act and the refusals; 1.28.0 has none',
      /\n    extraClasses\(\): Promise<string\[\]>;/.test(winNs) && /\n    moveSupport\(\): Promise<WindowMoveSupport>;/.test(winNs)
      && /\n    setBounds\(params: \{\s*items: WindowBoundsItem\[\];\s*\}\): Promise<WindowBoundsResult\[\]>;/.test(winNs)
      && /export type WindowMoveSupport = \{\s*supported: true;\s*\} \| \{\s*supported: false;\s*why: 'wayland' \| 'platform';\s*\};/.test(ft)
      && /export interface WindowBoundsItem \{\s*id: number;\s*bounds: Rect;\s*\}/.test(ft)
      && /export type WindowBoundsResult = \{\s*id: number;\s*ok: true;\s*bounds: Rect;\s*\} \| \{\s*id: number;\s*ok: false;\s*reason: 'minimized' \| 'maximized' \| 'refused' \| 'gone' \| 'off_display';\s*\};/.test(ft)
      && (ft.match(/moveSupport\(\): Promise/g) ?? []).length === 1 && (ft.match(/extraClasses\(\): Promise/g) ?? []).length === 1 && (ft.match(/setBounds\(params/g) ?? []).length === 2
      && /windows: \{ methods: \[[^\]]*'extraClasses', 'moveSupport', 'setBounds'\]/.test(preSrc)
      && /API 1\.29\.0 \(`\^1\.29`\)/.test(sbDoc) && /Main page only/.test(sbDoc) && /in the plugin's MAIN page, or a press of one of the plugin's hotkeys, at most 1 second before the call/.test(sbDoc)
      && /A press on a thumbnail slot or in an overlay page does not count/.test(sbDoc) && /One act pays for one call, whatever the number of items/.test(sbDoc)
      && /never activates, raises or minimizes one here/.test(sbDoc) && /`bad_params`/.test(sbDoc) && /`too_large` \(more than 64 items\)/.test(sbDoc) && /`not_permitted`/.test(sbDoc) && /`unavailable` \(`moveSupport\(\)` says no\)/.test(sbDoc)
      && /`setBounds` has its own gesture rule/.test(winDoc)
      && !o128.includes('moveSupport') && !o128.includes('extraClasses') && !o128.includes('WindowBoundsResult') && !o128.includes('WindowMoveSupport'), sbDoc.slice(0, 400));
    const winInfo = block('WindowInfo');
    const wcDoc = flat(docBefore(winInfo, 'windowClass?: string;'));
    const o128Info = o128.slice(o128.indexOf('export interface WindowInfo {'), o128.indexOf('export interface DisplayInfo'));
    check('PA-window-class-1-29: WindowInfo declares an optional windowClass for other windows, never the title, only for a plugin that cannot send data out; extraClasses has the same rule; 1.28.0 has none',
      /\n    windowClass\?: string;/.test(winInfo) && (ft.match(/windowClass\?: string;/g) ?? []).length === 1 && /API 1\.29\.0 \(`\^1\.29`\)/.test(wcDoc) && /`other` windows only/.test(wcDoc)
      && /Never the window title/.test(wcDoc) && /Present only for a plugin that cannot send data out/.test(wcDoc)
      && /The rule of `windowClass`: `not_permitted` for a plugin that can send data out/.test(flat(docBefore(winNs, 'extraClasses()')))
      && o128Info !== '' && !o128Info.includes('windowClass'), wcDoc.slice(0, 300));
    // Decided 2026-11-18: a Wayland session moves XWayland windows. The docs of moveSupport and setBounds state the KWin
    // decoration convention, and WindowMoveSupport's `wayland` no longer says a Wayland session never moves.
    const decoration = "On a KWin Wayland session `WindowInfo.bounds` is the client rectangle (the compositor's decoration is not part of the outer rectangle cynod sees); `setBounds` takes the same convention.";
    const msDoc = flat(docBefore(winNs, 'moveSupport(): Promise'));
    const wmsDoc = flat(/\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*export type WindowMoveSupport =/.exec(ft)?.[1] ?? '');
    check('PA-windows-move-decoration-1-29: moveSupport and setBounds state the KWin Wayland decoration convention; WindowMoveSupport says `wayland` is a session where this host does not move XWayland windows',
      msDoc.includes(decoration) && sbDoc.includes(decoration) && /`wayland`: a Linux Wayland session \(one with `WAYLAND_DISPLAY` set\) where this host does not move EVE's XWayland windows/.test(wmsDoc)
      && !/where the host sends no moves/.test(wmsDoc), `${msDoc.slice(0, 300)} | ${wmsDoc.slice(0, 200)}`);
    // HotkeyResult has no doc block of its own, so its slice starts at the interface (block() would start inside HotkeyBinding's trigger doc).
    const hb = block('HotkeyBinding'), hr = ft.slice(ft.indexOf('export interface HotkeyResult {'), ft.indexOf('\n}', ft.indexOf('export interface HotkeyResult {')));
    const hbDoc = flat(docBefore(hb, "trigger?: 'press' | 'release';")), hrDoc = flat(docBefore(hr, "trigger?: 'press' | 'release';"));
    const o128Hk = o128.slice(o128.indexOf('export interface HotkeyBinding {'), o128.indexOf('export interface HotkeysNamespace'));
    check('PA-hotkey-trigger-1-29: HotkeyBinding and HotkeyResult declare an optional trigger of press or release, the docs name ^1.29, at most one onPressed per press (10 s cap) and the portal fallback to press; 1.28.0 has none',
      /\n    trigger\?: 'press' \| 'release';/.test(hb) && /\n    trigger\?: 'press' \| 'release';/.test(hr) && (ft.match(/trigger\?: 'press' \| 'release';/g) ?? []).length === 2
      && /API 1\.29\.0 \(`\^1\.29`\)/.test(hbDoc) && /`press` \(the default\)/.test(hbDoc) && /at most one `onPressed` per press; a key held longer than 10 s fires nothing/.test(hbDoc)
      && /the desktop's shortcut portal\), the binding fires on press and the result's `trigger` says so/.test(hbDoc)
      && /API 1\.29\.0/.test(hrDoc) && /Only when the binding carried `trigger` and is `ok`/.test(hrDoc)
      && /API 1\.29\.0: a binding with `trigger: 'release'` fires when its key goes up/.test(flat(docBefore(block('HotkeysNamespace'), 'export interface HotkeysNamespace')))
      && o128Hk !== '' && !o128Hk.includes('trigger?:'), hbDoc.slice(0, 300));
  }
  const old126 = fs.readFileSync(path.join(PKG, 'api', '1.26.0.d.ts'));
  check('PA-1-26-0-snapshot-kept', sha(old126) === PA_1_26_0_SHA256, sha(old126));
  // API 1.27.0: DataPackId gains `market.hubs`, DataNamespace declares refreshPack with the three refusals, the preload's data row posts it, getPack's doc names the
  // 30 s wait and the unfired onPackChanged, the esi query doc lists the region-orders keys, and the 1.26.0 snapshot has none of it.
  {
    const o126 = old126.toString('utf8').replace(/\r\n/g, '\n');
    const dataDoc = block('DataNamespace').replace(/\n\s*\*\s?/g, ' ').replace(/\s+/g, ' ');
    const refresh = /export type RefreshPackResult =\s*\{\s*ok: true;\s*version: string;\s*\}\s*\|\s*\{\s*ok: false;\s*reason: 'fresh';\s*nextAt: number;\s*\}\s*\|\s*\{\s*ok: false;\s*reason: 'retry_later';\s*retryAt: number;\s*\}\s*\|\s*\{\s*ok: false;\s*reason: 'unavailable';\s*retryAt: number;\s*\};/;
    const esiQ = ft.slice(ft.indexOf('export interface EsiGetParams'), ft.indexOf('export interface EsiResult')).replace(/\n\s*\*\s?/g, ' ').replace(/\s+/g, ' ');
    check('PA-pack-1-27: DataPackId has market.hubs, RefreshPackResult has ok, fresh, retry_later and unavailable, DataNamespace declares refreshPack, the preload posts it, the docs say the 30 s wait and the unfired event; 1.26.0 has none',
      /export type DataPackId = 'sde\.universe' \| 'sde\.types' \| 'market\.hubs' \| 'market\.depth';/.test(ft) && refresh.test(ft) && /refreshPack\(params: \{\s*id: 'market\.hubs' \| 'market\.depth';?\s*\}\): Promise<RefreshPackResult>;/.test(block('DataNamespace')) && (ft.match(/refreshPack\(/g) ?? []).length === 1
      && /data: \{ methods: \[[^\]]*'refreshPack'/.test(preSrc) && /up to 30 seconds, then rejects `unavailable`/.test(dataDoc) && /`onPackChanged` stays unfired/.test(dataDoc) && /a failure back-off runs/.test(dataDoc)
      && !o126.includes('market.hubs') && !o126.includes('refreshPack') && !o126.includes('RefreshPackResult'), dataDoc.slice(0, 300));
    check('PA-esi-query-1-27: the esi query doc names type_id on /markets/{region_id}/orders as required, bad_params without it, and the shared structure deny window of 20 in 60 s',
      /`\/markets\/\{region_id\}\/orders`, `type_id`/.test(esiQ) && /`type_id` is required there/.test(esiQ) && /with no query, or without `type_id`, is `bad_params`/.test(esiQ) && /20 in 60 seconds/.test(esiQ) && /`\/markets\/structures\/\{structure_id\}`/.test(esiQ), esiQ.slice(0, 200));
    // The broker took these keys while the host said 1.26.0, and the 1.26.0 build on main has none of them, so they are guaranteed from 1.27.0 only.
    check('PA-esi-query-keys-from-1-27: the esi query doc says the new keys are guaranteed from 1.27.0 and an older host may answer bad_params, not that they need no newer minor',
      /guaranteed from 1\.27\.0/.test(esiQ) && /an older host may answer `bad_params`/.test(esiQ) && !/need no newer API minor/.test(esiQ), esiQ.slice(0, 300));
    // A plugin's status lines need the retry time without a fetch. DataPackInfo (so getPack and packVersion) and the rejection (HostError) carry an optional
    // `retryAt`; packVersion never downloads; refreshPack is the button, not the read. refreshPack takes the downloaded packs only (checked in PA-pack-1-27).
    const iface = (name: string): string => { const i = ft.indexOf(`export interface ${name} {`); return i < 0 ? '' : ft.slice(i, ft.indexOf('\n}', i)); };
    check('PA-retry-at-1-27: DataPackInfo and HostError carry an optional retryAt, the data docs say packVersion never downloads and refreshPack is not the read; 1.26.0 has no retryAt',
      /\n\s+retryAt\?: number;/.test(iface('HostError')) && /\n\s+retryAt\?: number;/.test(iface('DataPackInfo')) && /`packVersion` never downloads/.test(dataDoc)
      && /never to read the time/.test(dataDoc) && !o126.includes('retryAt'), `${iface('HostError').length} ${iface('DataPackInfo').length}`);
    // Past nextBuildAt the host retries early, after the overrun so far by the answer's Date (no Retry-After on a 200 or a 304, which the
    // Cloudflare edge drops); it gives the time as retryAt on getPack's answer only, and a later answer of the same table names a new time only while its wait keeps
    // up with the time since the first, measured at the request's start (not once per table). A client clock ahead
    // means the first answer of a table dated before nextBuildAt names the time left by its Date. Retry-After stays only in the failure sentence.
    const infoDoc = docBefore(block('DataPackInfo'), 'retryAt?: number;').replace(/\n\s*\*\s?/g, ' ').replace(/\s+/g, ' ');
    check('PA-retry-at-soon-1-27 (F1c round 3, A-11, A-11b): DataPackInfo.retryAt names the early retry past nextBuildAt from the answer\'s Date overrun (1 to 900 s), on getPack\'s answer only, again only while the wait keeps up with the time since the first, measured at the request\'s start; the first answer dated before nextBuildAt names the time left by its Date; packVersion leaves it out; Retry-After only for a failure',
      /On the answer of `getPack` only/.test(infoDoc) && !/once per table/.test(infoDoc)
      && /its wait is at least the time since the table's first such time, measured at the request's start, and before its first such download plus one period/.test(infoDoc)
      && /For the first answer of a table whose `Date` is before that `nextBuildAt` by at most one table period \(a client clock ahead of the server's\), it is the time of the answer plus the time left by the `Date` \(`nextBuildAt` - `Date`, with the same bounds\); later such answers of that table name none/.test(infoDoc)
      && /`packVersion` leaves that one out/.test(infoDoc) && /the overrun so far by the answer's `Date` \(`Date` - `nextBuildAt`, at least 1 second, at most 900 seconds, and less than one table period\)/.test(infoDoc)
      && (infoDoc.match(/Retry-After/g) ?? []).length === 1 && /Present while the last download failed \(until one succeeds\): the earliest time the host downloads again, the server's `Retry-After`/.test(infoDoc),
      infoDoc.slice(0, 300));
  }
  const old125 = fs.readFileSync(path.join(PKG, 'api', '1.25.0.d.ts'));
  check('PA-1-25-0-snapshot-kept', sha(old125) === PA_1_25_0_SHA256, sha(old125));
  // API 1.26.0: AiLimits.turnsPerAsk is a number and AiEvent has the `tool` kind (id and name only); the 1.25.0 snapshot keeps `6 | 12 | 16` and no `tool` kind.
  {
    const o125 = old125.toString('utf8').replace(/\r\n/g, '\n');
    const evOf = (t: string): string => { const i = t.indexOf('export type AiEvent ='); return i < 0 ? '' : t.slice(i, t.indexOf(';\n', t.indexOf("type: 'end';", i))); };
    const toolKind = /\{\s*id: string;\s*type: 'tool';\s*name: string;\s*\}/;
    check('PA-ai-1-26: AiLimits.turnsPerAsk is a number with the 1-to-30 doc and the older-range rule, AiEvent has { id, type: tool, name }; 1.25.0 has 6 | 12 | 16 and no tool kind',
      /turnsPerAsk: number;/.test(block('AiLimits')) && /whole number from 1 to 30/.test(block('AiLimits')) && /starts below 1\.26\.0 is answered 6, 12 or 16/.test(block('AiLimits').replace(/\n\s*\*\s?/g, ' '))
      && toolKind.test(evOf(ft)) && !/type: 'tool';[^}]*(arguments|callId)/.test(evOf(ft))
      && /turnsPerAsk: 6 \| 12 \| 16;/.test(o125) && !toolKind.test(evOf(o125)) && evOf(o125) !== '', evOf(ft).slice(0, 300));
  }
  const old123 = fs.readFileSync(path.join(PKG, 'api', '1.23.0.d.ts'));
  check('PA-1-23-0-snapshot-kept', sha(old123) === PA_1_23_0_SHA256, sha(old123));
  const old121 = fs.readFileSync(path.join(PKG, 'api', '1.21.0.d.ts'));
  check('PA-1-21-0-snapshot-kept', sha(old121) === PA_1_21_0_SHA256, sha(old121));
  const old117 = fs.readFileSync(path.join(PKG, 'api', '1.17.0.d.ts'));
  check('PA-1-17-0-snapshot-kept', sha(old117) === PA_1_17_0_SHA256, sha(old117));
  const old116 = fs.readFileSync(path.join(PKG, 'api', '1.16.0.d.ts'));
  check('PA-1-16-0-snapshot-kept', sha(old116) === PA_1_16_0_SHA256, sha(old116));
  const old16 = fs.readFileSync(path.join(PKG, 'api', '1.6.0.d.ts'));
  check('PA-1-6-0-snapshot-kept', sha(old16) === PA_1_6_0_SHA256, sha(old16));
  // Mutation: one added export, or one removed byte, must fail the comparison (and CRLF alone must not).
  check('PA-surface-frozen-mutation-add', !same(Buffer.concat([built, Buffer.from('\nexport declare const added: 1;\n')]), frozen));
  check('PA-surface-frozen-mutation-drop', !same(built.subarray(0, built.length - 2), frozen));
  check('PA-surface-frozen-crlf-neutral', same(Buffer.from(built.toString('utf8').replace(/\n/g, '\r\n')), frozen));

  const schema = fs.readFileSync(path.join(ROOT, 'host', 'src', 'schemas', 'theme-package.v1.json'));
  check('TP-schema-frozen', sha(schema) === THEME_V1_SHA256, sha(schema));
  check('TP-schema-hash-crlf-neutral', sha(Buffer.from(schema.toString('utf8').replace(/\n/g, '\r\n'))) === THEME_V1_SHA256);
  const doc = fs.readFileSync(path.join(ROOT, 'docs', 'theme-packages.md'), 'utf8');
  check('TP-doc-says-frozen', /v1 is frozen/.test(doc) && /v2 at a new `\$id`/.test(doc));
  const readme = fs.readFileSync(path.join(PKG, 'README.md'), 'utf8');
  // API 1.30.0: the README's 1.30.0 text names the field, its engines rule, the one CSP token, that eval stays blocked, the remote-code rule
  // (the host cannot tell archive bytes from fetched ones once the token is there) and the snapshot rule. Read as one line.
  {
    const flat = readme.replace(/\s+/g, ' ');
    const want = ['## Frozen surface (1.37.0)', '`"wasm": true`', '`^1.30` when you set `wasm`', "`'wasm-unsafe-eval'`", 'JavaScript `eval` stays blocked',
      'A plugin may compile only WebAssembly files inside its archive, never bytes it downloads or receives', '`api/1.30.0.d.ts` equals `api/1.29.0.d.ts`',
      'needs an engines range whose lowest version is at least 1.30.0', '`api/1.28.0.d.ts`, `api/1.29.0.d.ts`, `api/1.30.0.d.ts`, `api/1.31.0.d.ts`, `api/1.32.0.d.ts`, `api/1.33.0.d.ts`, `api/1.34.0.d.ts`, `api/1.35.0.d.ts` and `api/1.36.0.d.ts` stay as they were'];
    const missing = want.filter(w => !flat.includes(w));
    check('PA-wasm-readme-1-30: the README names wasm, ^1.30, the wasm-unsafe-eval token, eval stays blocked, the archive-only rule and 1.30.0 = 1.29.0', missing.length === 0, missing.join(' | '));
  }
  // PA-manifest-keys: the freeze check sees the manifest's top-level keys too, so a new key cannot land without its version. Mutations: one
  // added key, one dropped key, an open top level and a README without the engines line of a later key each fail the same function.
  {
    const ms = JSON.parse(fs.readFileSync(path.join(ROOT, 'host', 'src', 'schemas', 'manifest.v1.json'), 'utf8')) as { additionalProperties?: unknown; properties: Record<string, unknown> };
    const rd = readme.replace(/\s+/g, ' ');
    const problem = manifestKeysProblem(ms, MANIFEST_KEYS, rd);
    check('PA-manifest-keys: the top-level keys of manifest.v1.json equal MANIFEST_KEYS, each with a version up to the host\'s, and the README names the engines range of each later key', problem === '', problem);
    const dropped = Object.fromEntries(Object.entries(ms.properties).filter(([k]) => k !== 'description'));
    const mutants: [string, string][] = [
      ['an added key', manifestKeysProblem({ ...ms, properties: { ...ms.properties, extraKey: { type: 'boolean' } } }, MANIFEST_KEYS, rd)],
      ['a dropped key', manifestKeysProblem({ ...ms, properties: dropped }, MANIFEST_KEYS, rd)],
      ['an open top level', manifestKeysProblem({ ...ms, additionalProperties: true }, MANIFEST_KEYS, rd)],
      ['a key from a future minor', manifestKeysProblem(ms, { ...MANIFEST_KEYS, suspendUnderPressure: '1.99.0' }, rd)],
      ['a README without the ^1.9 line', manifestKeysProblem(ms, MANIFEST_KEYS, rd.replace('`^1.9` when you set `suspendUnderPressure`', ''))],
    ];
    const missed = mutants.filter(([, p]) => p === '').map(([n]) => n);
    check('PA-manifest-keys-mutation: an added key, a dropped key, an open top level, a future version and a missing README line each fail', missed.length === 0, missed.join(', '));
    const kp = manifestKeysetsProblem(MANIFEST_KEYS, MANIFEST_KEYSETS);
    check('PA-manifest-keysets: every version in MANIFEST_KEYS has a key-set pin and each key set hashes to it', kp === '' && Object.keys(MANIFEST_KEYSETS).length > 0, kp || `${Object.keys(MANIFEST_KEYSETS).length} pins`);
    // A new key labelled 1.30.0 once 1.30.0 has shipped, with its schema entry and README line: manifestKeysProblem lets it through, the key-set pin does not.
    const late = { ...MANIFEST_KEYS, extraKey: '1.30.0' };
    const lateSchema = { ...ms, properties: { ...ms.properties, extraKey: { type: 'boolean' } } };
    const lateOld = manifestKeysProblem(lateSchema, late, `${rd} \`^1.30\` when you set \`extraKey\``);
    const keysetMutants: [string, string][] = [
      ['a new key labelled 1.30.0', manifestKeysetsProblem(late, MANIFEST_KEYSETS)],
      ['a new key labelled 1.0.0', manifestKeysetsProblem({ ...MANIFEST_KEYS, extraKey: '1.0.0' }, MANIFEST_KEYSETS)],
      ['a key moved to an earlier version', manifestKeysetsProblem({ ...MANIFEST_KEYS, wasm: '1.9.0' }, MANIFEST_KEYSETS)],
      ['a key dropped', manifestKeysetsProblem(Object.fromEntries(Object.entries(MANIFEST_KEYS).filter(([k]) => k !== 'description')), MANIFEST_KEYSETS)],
      ['a new version with no pin', manifestKeysetsProblem({ ...MANIFEST_KEYS, extraKey: '1.31.0' }, MANIFEST_KEYSETS)],
    ];
    const keysetMissed = keysetMutants.filter(([, p]) => p === '').map(([n]) => n);
    check('PA-manifest-keysets-mutation: a new key labelled with a shipped version (which manifestKeysProblem passes), a moved key, a dropped key and an unpinned version each fail',
      lateOld === '' && keysetMissed.length === 0, `manifestKeysProblem on the late key: ${lateOld || "''"}; missed: ${keysetMissed.join(', ')}`);
  }
  check('PA-readme-says-frozen', /api\/1\.0\.0\.d\.ts/.test(readme) && /api\/1\.1\.0\.d\.ts/.test(readme) && /api\/1\.2\.0\.d\.ts/.test(readme) && /api\/1\.3\.0\.d\.ts/.test(readme) && /api\/1\.4\.0\.d\.ts/.test(readme) && /snapshot/.test(readme));

  suite.end();
  process.exit();
}
main();
