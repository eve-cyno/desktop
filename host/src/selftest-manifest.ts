// Node-only self-test of manifest v1 parsing (no Electron): node dist/selftest-manifest.js
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import esiScopes from './schemas/esi-scopes.json';
import scopeLabels from './schemas/scope-labels.json';
import { PER_CHARACTER_SCOPES, perCharacterGroupOf } from './optional';
import {
  AI_NUMBER_API, HOST_API, MAX_MANIFEST_BYTES, SHARED_HOSTS, WASM_API, aiNumberApi, canonicalOrigin, newPluginAjv, parseManifest, parseManifestJson, parsePermissions, readManifestFile,
  sameRegularFile, wasmEnginesOk,
} from './manifest';
import * as manifestModule from './manifest';
import { DEPTH, NODES, base, names, stackShapes, stackValue, strProps, svc } from './manifest-shapes';
import type { Obj } from './manifest-shapes';
import { allowedPacks, mayReadPack } from './dataallow';
import { trySymlink } from './symlinktest';
import { selftest } from './selfcheck';

const suite = selftest('manifest');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
// Anything thrown outside a check still ends in a FAIL line and a non-zero exit, never a bare stack trace.
const crashed = (e: unknown) => {
  console.log(`FAIL M-uncaught: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
  process.exit(1);
};
process.on('uncaughtException', crashed);
process.on('unhandledRejection', crashed);
const code = (fn: () => unknown): string => { try { fn(); return 'allowed'; } catch (e) { return (e as { code?: string }).code ?? 'other'; } };
const msg = (fn: () => unknown): string => { try { fn(); return ''; } catch (e) { return (e as Error).message; } };

const ok = (label: string, over: Obj = {}) => { const c = code(() => parseManifest(base(over))); check(label, c === 'allowed', c === 'allowed' ? '' : `${c} ${msg(() => parseManifest(base(over)))}`); };
// A refusal counts only with the right code AND a message that names the right reason.
const refused = (label: string, over: Obj, frag: string, want = 'bad_manifest') => {
  const run = () => parseManifest(base(over));
  const c = code(run), m = msg(run);
  check(label, c === want && m.includes(frag), `${c} ${m}`);
};
const methods = (schemas: object[]) => ({ contributes: { services: [{ id: 'intel.hostiles', version: '1.0.0', methods: Object.fromEntries(schemas.map((params, i) => [`m${i}`, { params, result: {} }])) }] } });
const ms = (t0: number) => Math.round(performance.now() - t0);

// Stack: the costliest shapes at the node (128) and depth (16) caps (manifest-shapes.ts). A cold ajv uses the most stack and Windows has less
// of it than Linux, so each one is parsed, compiled and called in a fresh process with this process's flags; run the
// whole selftest with --stack-size=200 to see the headroom (it passes on Linux; at 150 M-stack-flat and -chain fail).
// The stack-margin mode measures the same shapes in the Electron main thread and the validator worker.
if (process.argv[2] === '--cold') {
  const s = stackShapes[process.argv[3]]();
  let step = 'parse';
  try {
    parseManifest(base(svc(s)));
    step = 'compile';
    const v = newPluginAjv().compile(s);
    step = 'call';
    v(stackValue()); // reaches the $defs function too
    console.log('ok');
  } catch (e) { console.log(`${step}: ${(e as Error).message.slice(0, 200)}`); }
  process.exit(0);
}

ok('M-minimal');
ok('M-background', { background: true });
ok('M-icon-pattern starmap', { icon: 'starmap' });
refused('M-icon-pattern spaces', { icon: 'Star Map' }, 'icon');
refused('M-icon-pattern 25 letters', { icon: 'a'.repeat(25) }, 'icon');
ok('M-icon-pattern 24 letters', { icon: 'a'.repeat(24) });
refused('M-background-string', { background: 'yes' }, 'background');
ok('M-suspend-under-pressure', { background: true, suspendUnderPressure: true });
check('M-suspend-under-pressure-kept', parseManifest(base({ background: true, suspendUnderPressure: true })).suspendUnderPressure === true && parseManifest(base({ background: true })).suspendUnderPressure === undefined);
refused('M-suspend-under-pressure-needs-background', { suspendUnderPressure: true }, 'suspendUnderPressure');
refused('M-suspend-under-pressure-string', { suspendUnderPressure: 'yes' }, 'suspendUnderPressure');
{
  const { name: _n, ...noName } = base();
  const c = code(() => parseManifest(noName)); const m = msg(() => parseManifest(noName));
  check('M-name-missing', c === 'bad_manifest' && m.includes('name'), `${c} ${m}`);
}
// M-host-id-reserved: the host's own ids cannot be taken by a plugin
refused('M-host-id-reserved', { id: 'eve-cyno.host.x' }, 'reserved');
refused('M-host-id-reserved-presence', { id: 'eve-cyno.host.presence' }, 'reserved');
ok('M-host-prefix-needs-whole-segment', { id: 'eve-cyno.hosting.x' });
refused('M-name-control bell', { name: 'a\u0007b' }, 'name');
refused('M-name-control newline', { name: 'a\nb' }, 'name');
refused('M-name-blank', { name: '   ' }, 'name');
for (const [l, ch] of [['rlo', '\u202e'], ['zwsp', '\u200b'], ['lri', '\u2066']] as const) refused(`M-name-bidi ${l}`, { name: `a${ch}b` }, 'name');
refused('M-author-bidi', { author: 'a\u202eb' }, 'author');
for (const [l, ch] of [['hangul-filler', '\u3164'], ['private-use', '\ue000']] as const) { refused(`M-name-invisible ${l}`, { name: `a${ch}b` }, 'name'); refused(`M-author-invisible ${l}`, { author: `a${ch}b` }, 'author'); }
refused('M-name-braille', { name: 'a\u2800b' }, 'name');
refused('M-author-braille', { author: '\u2800' }, 'author');
refused('M-name-surrogate', { name: 'a\ud800b' }, 'name');
refused('M-name-unassigned', { name: 'a\u0378b' }, 'name');
refused('M-name-marks-only', { name: '\u0301\u0301' }, 'name');
refused('M-author-marks-only', { author: '\u0301' }, 'author');
refused('M-name-long', { name: 'x'.repeat(61) }, 'name');
ok('M-text-emoji warning', { name: '\u26a0\ufe0f Alert' });
ok('M-text-emoji heart', { name: '\u2764\ufe0f Fan' });
ok('M-text-emoji zwj-family', { name: '\u{1f468}\u200d\u{1f469}\u200d\u{1f467} crew' });
refused('M-text-zwj-alone', { name: 'a\u200db' }, 'name');
refused('M-text-zwj-edge', { name: '\u{1f468}\u200d' }, 'name');
refused('M-text-selector-alone', { name: '\ufe0f x' }, 'name');
refused('M-text-selector-twice', { name: '\u26a0\ufe0f\ufe0f' }, 'name');
ok('M-esi-with-characters', { permissions: { characters: 'selected', esi: ['esi-location.read_online.v1'] } });
ok('M-logs-with-characters', { permissions: { characters: 'all', logs: ['gamelogs', 'chatlogs'] } });
refused('M-esi-unregistered', { permissions: { characters: 'selected', esi: ['esi-made.up.v1'] } }, 'unknown or unregistered ESI scope');
refused('M-esi-write-unregistered', { permissions: { characters: 'selected', esi: ['esi-mail.send_mail.v1'] } }, 'unknown or unregistered ESI scope');
ok('M-esi-registered', { permissions: { characters: 'selected', esi: ['esi-skills.read_skillqueue.v1'] } });
ok('M-esi-registered-write', { permissions: { characters: 'selected', esi: ['esi-ui.write_waypoint.v1'] } });
{
  const six = ['esi-markets.structure_markets.v1', 'esi-search.search_structures.v1', 'esi-planets.manage_planets.v1', 'esi-corporations.track_members.v1', 'esi.activity.char:read', 'esi.cosmetic.char:read'];
  check('M-registered-67', esiScopes.registered.length === 67 && six.every(s => esiScopes.registered.includes(s)) && esiScopes.standard.length === 11 && esiScopes.allRead.length === 58,
    `${esiScopes.registered.length}/${esiScopes.standard.length}/${esiScopes.allRead.length}`);
  for (const s of six) ok(`M-esi-registered-portal ${s}`, { permissions: { characters: 'selected', esi: [s] } });
  ok('M-esi-colon-form-registered', { permissions: { characters: 'selected', esi: ['esi.activity.char:read'] } });
  refused('M-esi-colon-form-unregistered', { permissions: { characters: 'selected', esi: ['esi.foo.char:read'] } }, 'unknown or unregistered ESI scope');
}
{
  // M-perCharacter: the registry's per-character scopes are the seven corporation scopes (read
  // scopes, group "corporation data": the six corporation-role scopes and corporation blueprints), the character's blueprints (a read scope, group
  // "blueprint details"), structure_markets (a registered portal read scope outside allRead, group "structure markets", genroutes perCharacterPortalRead)
  // and write_fittings (the one write scope, group "saving fittings"), none in the standard bundle, each with a host label; the group names are the host's
  // wording. optional.ts reads the same lists. write_waypoint and open_window stay unmarked. Pinned exactly: 10 scopes
  // 6 corporation-role, blueprints of both kinds, structure markets and the fitting write).
  const corp = ['esi-characters.read_corporation_roles.v1', 'esi-assets.read_corporation_assets.v1', 'esi-corporations.read_divisions.v1',
    'esi-markets.read_corporation_orders.v1', 'esi-industry.read_corporation_jobs.v1', 'esi-wallet.read_corporation_wallets.v1', 'esi-corporations.read_blueprints.v1'].sort();
  const BP = 'esi-characters.read_blueprints.v1';
  const SM = 'esi-markets.structure_markets.v1';
  const WF = 'esi-fittings.write_fittings.v1';
  const all = [...corp, BP, SM, WF].sort();
  const labels = scopeLabels as Record<string, string>;
  const groups = esiScopes.perCharacterGroups as Record<string, string>;
  check('M-perCharacter', JSON.stringify(esiScopes.perCharacter) === JSON.stringify(all) && corp.every(s => esiScopes.allRead.includes(s)) && all.every(s => !esiScopes.standard.includes(s))
    && !esiScopes.allRead.includes(WF) && esiScopes.registered.includes(WF)
    && all.every(s => typeof labels[s] === 'string' && labels[s] !== '') && JSON.stringify(Object.keys(groups).sort()) === JSON.stringify(all)
    && corp.every(s => groups[s] === 'corporation data' && perCharacterGroupOf(s) === 'corporation data') && groups[WF] === 'saving fittings' && perCharacterGroupOf(WF) === 'saving fittings'
    && groups[BP] === 'blueprint details' && perCharacterGroupOf(BP) === 'blueprint details' && esiScopes.allRead.includes(BP) && corp.length === 7
    && groups[SM] === 'structure markets' && perCharacterGroupOf(SM) === 'structure markets' && labels[SM] === 'Read markets in structures'
    && PER_CHARACTER_SCOPES.size === 10 && all.every(s => PER_CHARACTER_SCOPES.has(s)) && !('perCharacterGroup' in esiScopes)
    && JSON.stringify([...new Set(Object.values(groups))].sort()) === JSON.stringify(['blueprint details', 'corporation data', 'saving fittings', 'structure markets']),
    JSON.stringify([esiScopes.perCharacter, groups]));
  // The per-character scopes outside the read bundle are exactly write_fittings and structure_markets, named, not only
  // implied by the full list above; structure_markets is registered (a portal scope) and not a write scope, write_fittings is the one write scope.
  const outside = esiScopes.perCharacter.filter(s => !esiScopes.allRead.includes(s)).sort();
  check('M-perCharacter-outside-allRead: exactly {write_fittings, structure_markets}', JSON.stringify(outside) === JSON.stringify([WF, SM])
    && esiScopes.registered.includes(SM) && !esiScopes.allRead.includes(SM) && !SM.includes('.write_'), JSON.stringify(outside));
  check('M-perCharacter-write-only-fittings: no other write scope is marked; an unmarked scope has no group',
    ['esi-ui.write_waypoint.v1', 'esi-ui.open_window.v1'].every(s => esiScopes.registered.includes(s) && !PER_CHARACTER_SCOPES.has(s) && perCharacterGroupOf(s) === undefined)
      && esiScopes.perCharacter.filter(s => s.includes('.write_')).join() === WF && perCharacterGroupOf('esi-assets.read_assets.v1') === undefined && perCharacterGroupOf('toString') === undefined);
  // The other portal scopes stay unmarked (only structure_markets is on genroutes' perCharacterPortalRead)
  check('M-perCharacter-portal-only-structure-markets: search_structures, manage_planets and the other portal scopes have no group',
    ['esi-search.search_structures.v1', 'esi-planets.manage_planets.v1', 'esi-corporations.track_members.v1', 'esi.activity.char:read', 'esi.cosmetic.char:read']
      .every(s => esiScopes.registered.includes(s) && !PER_CHARACTER_SCOPES.has(s) && perCharacterGroupOf(s) === undefined));
}
refused('M-esi-without-characters', { permissions: { esi: ['esi-location.read_online.v1'] } }, 'permissions.esi');
refused('M-esi-characters-none', { permissions: { characters: 'none', esi: ['esi-location.read_online.v1'] } }, 'permissions.esi');
refused('M-logs-without-characters', { permissions: { logs: ['gamelogs'] } }, 'permissions.logs');
ok('M-logs-characters-none', { permissions: { characters: 'none', logs: ['chatlogs'] } });
refused('M-logs-both-characters-none', { permissions: { characters: 'none', logs: ['gamelogs', 'chatlogs'] } }, 'permissions.logs');
ok('M-text-two-marks', { name: 'a\u0301\u0302' });
refused('M-text-zalgo', { name: 'a\u0301\u0302\u0303' }, 'combining marks');
refused('M-title-bidi', { contributes: { commands: [{ id: 'c', title: 'a\u202eb' }] } }, 'contributes.commands[0].title');
refused('M-title-newline', { contributes: { statusItems: [{ id: 's', title: 'a\nb' }] } }, 'contributes.statusItems[0].title');
refused('M-title-zwsp', { contributes: { commands: [{ id: 'c', title: 'a\u200bb' }] } }, 'contributes.commands[0].title');
ok('M-title-ok', { contributes: { commands: [{ id: 'c', title: ' Ping ' }], statusItems: [{ id: 's' }] } });
check('M-title-trimmed', parseManifest(base({ contributes: { commands: [{ id: 'c', title: ' Ping ' }] } })).contributes.commands?.[0].title === 'Ping');
// Overlays: each type names a plugin page of its own (`entry`, a relative .html path)
ok('M-overlays-ok', { contributes: { overlays: [{ id: 'thumb', entry: 'overlay.html' }, { id: 'bar', entry: 'ui/bar.html' }] } });
check('M-overlays-kept', parseManifest(base({ contributes: { overlays: [{ id: 'thumb', entry: 'overlay.html' }] } })).contributes.overlays?.[0].entry === 'overlay.html');
refused('M-overlays-extra-key', { contributes: { overlays: [{ id: 'thumb', entry: 'overlay.html', x: 1 }] } }, 'unknown key');
refused('M-overlays-no-entry', { contributes: { overlays: [{ id: 'thumb' }] } }, 'entry');
refused('M-overlays-entry-js', { contributes: { overlays: [{ id: 'thumb', entry: 'x.js' }] } }, 'must end in .html');
refused('M-overlays-entry-dotdot', { contributes: { overlays: [{ id: 'thumb', entry: '../x.html' }] } }, 'contributes.overlays[0].entry');
refused('M-overlays-entry-dotdot-mid', { contributes: { overlays: [{ id: 'thumb', entry: 'a/../x.html' }] } }, '".." segments');
refused('M-overlays-entry-abs', { contributes: { overlays: [{ id: 'thumb', entry: '/x.html' }] } }, 'contributes.overlays[0].entry');
refused('M-overlays-entry-query', { contributes: { overlays: [{ id: 'thumb', entry: 'x.html?a=1' }] } }, 'contributes.overlays[0].entry');
refused('M-overlays-bad-id', { contributes: { overlays: [{ id: 'Bad Id', entry: 'x.html' }] } }, '/contributes/overlays/0/id');
refused('M-overlays-dup-id', { contributes: { overlays: [{ id: 'a', entry: 'x.html' }, { id: 'a', entry: 'y.html' }] } }, 'duplicate id');
ok('M-overlays-16', { contributes: { overlays: Array.from({ length: 16 }, (_, i) => ({ id: `o${i}`, entry: 'x.html' })) } });
refused('M-overlays-17', { contributes: { overlays: Array.from({ length: 17 }, (_, i) => ({ id: `o${i}`, entry: 'x.html' })) } }, '/contributes/overlays');
const settingsWith = (p: Obj) => ({ contributes: { settings: { type: 'object', properties: p } } });
refused('M-default-invalid', settingsWith({ n: { type: 'integer', default: 'abc' } }), 'properties.n.default');
refused('M-default-range', settingsWith({ n: { type: 'integer', maximum: 5, default: 9 } }), 'properties.n.default');
ok('M-default-valid', settingsWith({ n: { type: 'integer', default: 3 }, s: { type: 'string' } }));
refused('M-default-via-ref', { contributes: { settings: { type: 'object', $defs: { small: { type: 'integer', maximum: 5 } }, properties: { n: { $ref: '#/$defs/small', default: 9 } } } } }, 'properties.n.default');
for (const kw of ['required', 'dependentRequired', 'dependentSchemas', 'if', 'then', 'else', 'allOf', 'anyOf', 'oneOf', 'not', 'minProperties', 'maxProperties', 'propertyNames', 'unevaluatedProperties', 'additionalProperties']) {
  refused(`M-settings-root-${kw}`, { contributes: { settings: { type: 'object', properties: { a: { type: 'string' } }, [kw]: kw === 'required' ? ['a'] : kw === 'dependentRequired' ? { a: ['a'] } : kw === 'additionalProperties' || kw === 'unevaluatedProperties' ? false : kw === 'minProperties' || kw === 'maxProperties' ? 1 : kw === 'propertyNames' ? { type: 'string' } : kw === 'allOf' || kw === 'anyOf' || kw === 'oneOf' ? [{}] : {} } } }, `keyword "${kw}" is not allowed at the root`);
}
refused('M-settings-proto-key', JSON.parse('{"contributes":{"settings":{"type":"object","properties":{"__proto__":{"type":"string"}}}}}'), '__proto__');
refused('M-settings-root-no-properties', { contributes: { settings: { type: 'object' } } }, 'the root must be');
refused('M-settings-root-not-object', { contributes: { settings: { type: 'string', properties: {} } } }, 'the root must be');
// Annotation keywords: x-unit and x-enumLabels are accepted, compile in strict mode, and are checked
ok('M-settings-keywords: x-unit and x-enumLabels are allowed', settingsWith({ n: { type: 'integer', 'x-unit': 'jumps' }, m: { type: 'string', enum: ['a', 'b'], 'x-enumLabels': ['A', 'B'], default: 'a' } }));
check('M-settings-keywords: a schema using them compiles in strict mode', (() => { try { newPluginAjv().compile({ type: 'object', properties: { n: { type: 'integer', 'x-unit': 'jumps' }, m: { type: 'string', enum: ['a', 'b'], 'x-enumLabels': ['A', 'B'] } } }); return true; } catch { return false; } })());
check('M-settings-keywords: an unknown x- keyword still fails strict mode', (() => { try { newPluginAjv().compile({ type: 'object', properties: { n: { type: 'integer', 'x-other': 1 } } }); return false; } catch { return true; } })());
refused('M-settings-keywords: an unknown x- keyword is refused', settingsWith({ n: { type: 'integer', 'x-other': 'z' } }), 'keyword "x-other" is not allowed');
refused('M-settings-keywords: x-enumLabels of the wrong length is bad_manifest', settingsWith({ m: { type: 'string', enum: ['a', 'b'], 'x-enumLabels': ['A'] } }), 'x-enumLabels');
refused('M-settings-keywords: x-enumLabels without an enum is bad_manifest', settingsWith({ m: { type: 'string', 'x-enumLabels': ['A'] } }), 'x-enumLabels');
refused('M-settings-keywords: x-enumLabels that are not display texts are bad_manifest', settingsWith({ m: { type: 'string', enum: ['a'], 'x-enumLabels': ['A\nB'] } }), 'x-enumLabels');
refused('M-settings-keywords: an x-unit over 12 characters is bad_manifest', settingsWith({ n: { type: 'integer', 'x-unit': 'x'.repeat(13) } }), 'x-unit');
refused('M-settings-keywords: an x-unit that is not a string is bad_manifest', settingsWith({ n: { type: 'integer', 'x-unit': 5 } }), 'x-unit');
ok('M-settings-preview: x-preview true on an enum is allowed and compiles in strict mode', settingsWith({ s: { type: 'string', enum: ['a', 'b'], 'x-preview': true, default: 'a' } }));
refused('M-settings-preview: x-preview without an enum is bad_manifest', settingsWith({ s: { type: 'string', 'x-preview': true } }), 'x-preview');
refused('M-settings-preview: x-preview false is bad_manifest', settingsWith({ s: { type: 'string', enum: ['a'], 'x-preview': false } }), 'x-preview');
refused('M-settings-preview: x-preview that is not a boolean is bad_manifest', settingsWith({ s: { type: 'string', enum: ['a'], 'x-preview': 'yes' } }), 'x-preview');
ok('M-settings-multiline: x-multiline true on a string is allowed and compiles in strict mode', settingsWith({ t: { type: 'string', 'x-multiline': true, maxLength: 65536, default: '' } }));
check('M-settings-multiline: the keyword compiles and a 5000 character value validates', (() => { try { const v = newPluginAjv().compile({ type: 'object', properties: { t: { type: 'string', 'x-multiline': true, maxLength: 65536 } } }); return v({ t: 'x'.repeat(5000) }) === true && v({ t: 'x'.repeat(65537) }) === false; } catch { return false; } })());
refused('M-settings-multiline: x-multiline on an integer is bad_manifest', settingsWith({ n: { type: 'integer', 'x-multiline': true } }), 'x-multiline');
refused('M-settings-multiline: x-multiline false is bad_manifest', settingsWith({ n: { type: 'string', 'x-multiline': false } }), 'x-multiline');
refused('M-settings-multiline: x-multiline that is not a boolean is bad_manifest', settingsWith({ n: { type: 'string', 'x-multiline': 'yes' } }), 'x-multiline');
ok('M-settings-root-flat', { contributes: { settings: { type: 'object', title: 'T', description: 'D', $defs: { d: { type: 'integer' } }, properties: { a: { $ref: '#/$defs/d', default: 2 }, b: { type: 'object', required: ['x'], properties: { x: { type: 'string' } } } } } } });
refused('M-title-too-long', { contributes: { commands: [{ id: 'c', title: 'x'.repeat(61) }] } }, 'title');
{
  const props = Object.fromEntries(Array.from({ length: 127 }, (_, i) => [`p${i}`, { type: 'string', maxLength: 20, default: `value-${i}` }]));
  const t0 = performance.now();
  const m = parseManifest(base({ contributes: { settings: { type: 'object', properties: props } } }));
  const took = performance.now() - t0;
  check('M-defaults-perf', Object.keys((m.contributes.settings as { properties: object }).properties).length === 127 && took < 150, `${Math.round(took)} ms`);
  console.log(`M-defaults-perf ${took.toFixed(1)} ms`);
}
ok('M-name-60', { name: 'x'.repeat(60) });
refused('M-author-long', { author: 'x'.repeat(61) }, 'author');
refused('M-author-control', { author: 'a\tb' }, 'author');
check('M-name-trimmed', parseManifest(base({ name: '  Padded  ', author: ' Me ' })).name === 'Padded' && parseManifest(base({ name: 'n', author: ' Me ' })).author === 'Me');

const min = parseManifest(base());
check('M-defaults', min.activationEvents.join() === 'onStartup' && min.permissions.storage?.quotaMB === 5 && Object.keys(min.permissions).join() === 'storage', JSON.stringify(min));
const canon = parseManifest(base({ permissions: { network: ['https://Data.EVE-Cyno.dev:443/', 'https://data.eve-cyno.dev', 'https://x.example:8443'] } }));
check('M-canonical', canon.permissions.network?.join() === 'https://data.eve-cyno.dev,https://x.example:8443', String(canon.permissions.network));
check('M-canonical-fn', canonicalOrigin('https://Data.EVE-Cyno.dev:443/') === 'https://data.eve-cyno.dev');
check('M-quota-default', parseManifest(base({ permissions: { storage: {} } })).permissions.storage?.quotaMB === 5);
check('M-quota-kept', parseManifest(base({ permissions: { storage: { quotaMB: 20 } } })).permissions.storage?.quotaMB === 20);
// API 1.1.0: `files` is a plain boolean flag, like the other flags; any other type is refused (the market listing reads permissions the same way).
check('M-files-perm', parseManifest(base({ permissions: { files: true } })).permissions.files === true &&
  code(() => parseManifest(base({ permissions: { files: 'yes' } }))) === 'bad_manifest' && code(() => parsePermissions({ files: 1 })) === 'bad_manifest' &&
  parsePermissions({ files: false }).files === false);
// API 1.14.0: `fit` is a plain boolean flag, like `files`; any other type is refused (the market listing reads permissions the same way).
{
  const fitPerm = (v: unknown) => ({ fit: v } as never);
  const fitOf = (v: unknown) => { try { return (parseManifest(base({ permissions: fitPerm(v) })).permissions as Record<string, unknown>).fit; } catch { return 'refused'; } };
  check('M-fit-perm', fitOf(true) === true && fitOf(false) === false &&
    code(() => parseManifest(base({ permissions: fitPerm('yes') }))) === 'bad_manifest' && code(() => parseManifest(base({ permissions: fitPerm(1) }))) === 'bad_manifest' &&
    code(() => parsePermissions({ fit: 1 })) === 'bad_manifest' && (() => { try { return (parsePermissions({ fit: true }) as Record<string, unknown>).fit === true; } catch { return false; } })());
}
// API 1.2.0: `gameEvents` is a non-empty list of unique families; no `characters` rule (it is input for every character on this computer).
{
  const refuses = (v: unknown) => code(() => parseManifest(base({ permissions: { gameEvents: v } }))) === 'bad_manifest';
  check('M-gameevents-perm', parseManifest(base({ permissions: { gameEvents: ['combat', 'mining'] } })).permissions.gameEvents?.join() === 'combat,mining');
  check('M-gameevents-bad', [['chat'], [], ['mining', 'mining'], 'mining', ['combat', 'ewar', 'mining', 'notice', 'combat']].every(refuses));
  check('M-gameevents-no-characters', code(() => parseManifest(base({ permissions: { gameEvents: ['mining'] } }))) === 'allowed' &&
    parsePermissions({ gameEvents: ['notice'] }).gameEvents?.join() === 'notice');
}
ok('M-main-nested', { main: 'dist/app.v2/index.html' });

refused('M-id-upper', { id: 'Dev.evecyno.x' }, '/id');
refused('M-id-two-labels', { id: 'evecyno.x' }, '/id');
refused('M-id-homoglyph', { id: 'dev.evecyno.а' }, '/id');
refused('M-id-long', { id: 'dev.evecyno.' + 'a'.repeat(100) }, '/id');
refused('M-main-dotdot', { main: '../x.html' }, 'main');
refused('M-main-dotdot-mid', { main: 'a/../../x.html' }, '".."');
refused('M-main-dot', { main: './x.html' }, 'main');
refused('M-main-abs', { main: '/etc/passwd' }, 'main');
refused('M-main-backslash', { main: 'a\\b.html' }, 'backslashes');
for (const [i, main] of ['index.html?x', 'index.html#x'].entries()) refused(`M-main-suffix-${i}`, { main }, 'no query, fragment');
for (const [i, main] of ['%2e%2e/x.html', 'a%2f..%2f..%2fx.html', 'a%5c..%5cx.html'].entries()) refused(`M-main-pct-${i}`, { main }, 'escapes');
refused('M-http', { permissions: { network: ['http://x.example'] } }, 'only https');
refused('M-ip', { permissions: { network: ['https://1.2.3.4'] } }, 'IP literal');
refused('M-ip-hex', { permissions: { network: ['https://0x7f.1'] } }, 'IP literal');
refused('M-ip6', { permissions: { network: ['https://[::1]'] } }, 'IP literal');
refused('M-localhost', { permissions: { network: ['https://localhost'] } }, 'localhost');
refused('M-path', { permissions: { network: ['https://x.example/a'] } }, 'path, query');
refused('M-userinfo', { permissions: { network: ['https://u:p@x.example'] } }, 'userinfo');
refused('M-wildcard', { permissions: { network: ['https://*'] } }, 'plain DNS host');
refused('M-wildcard-sub', { permissions: { network: ['https://*.example.com'] } }, 'plain DNS host');
for (const h of ['https://a;b', 'https://a,b', "https://a'b", 'https://a_b.example', 'https://singlelabel']) refused(`M-csp-inject ${h}`, { permissions: { network: [h] } }, 'plain DNS host');
refused('M-unknown-perm', { permissions: { netwrok: ['https://x.example'] } }, 'permissions/netwrok');
refused('M-unknown-top', { extra: 1 }, '/extra');
refused('M-unknown-contrib', { contributes: { nope: [] } }, '/contributes/nope');
refused('M-range', { permissions: { services: { 'intel.hostiles': '>=1' } } }, 'services');
refused('M-range-minor', { permissions: { services: { 'intel.hostiles': '^1.2' } } }, 'services');
ok('M-range-ok', { permissions: { services: { 'intel.hostiles': '^1' } } });
refused('M-dup-command', { contributes: { commands: [{ id: 'a.b', title: 'x' }, { id: 'a.b', title: 'y' }] } }, 'duplicate id');
refused('M-quota-range', { permissions: { storage: { quotaMB: 0 } } }, 'quotaMB');
refused('M-quota-max', { permissions: { storage: { quotaMB: 21 } } }, 'quotaMB');

refused('M-remote-ref', svc({ $ref: 'https://x/s.json' }), 'remote $ref');
refused('M-remote-ref-nested', svc({ type: 'object', properties: { a: { $ref: 'other.json#/x' } } }), 'remote $ref');
refused('M-remote-ref-defs', svc({ type: 'object', $defs: { d: { $ref: 'https://x/s.json' } } }), 'remote $ref');
refused('M-schema-unknown-keyword', svc({ type: 'object', bogus: 1 }), '"bogus"');
refused('M-schema-unknown-in-defs', svc({ type: 'object', $defs: { d: { type: 'string', bogus: 1 } } }), '"bogus"');
refused('M-schema-unknown-in-nested-defs', svc({ type: 'object', properties: { a: { type: 'object', $defs: { d: { bogus: 1 } } } } }), '"bogus"');
refused('M-schema-too-large', svc({ type: 'object', title: 'x'.repeat(70 * 1024) }), '64 KiB');
{
  const big = (n: number) => ({ type: 'object', title: 'x'.repeat(n) });
  const methods = Object.fromEntries(['a', 'b', 'c'].map(k => [k, { params: big(50 * 1024), result: { type: 'object' } }]));
  refused('M-schemas-total', { contributes: { services: [{ id: 'intel.hostiles', version: '1.0.0', methods }] } }, '128 KiB');
}
refused('M-settings-bad', { contributes: { settings: { type: 'nonsense' } } }, 'contributes.settings');
ok('M-schema-ok', svc({ type: 'object', properties: { a: { type: 'string' }, format: { type: 'string' } }, additionalProperties: false }));
ok('M-schema-local-ref', svc({ type: 'object', properties: { a: { $ref: '#/$defs/s' } }, $defs: { s: { type: 'string' } } }));
ok('M-schema-draft', svc({ $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object' }));
refused('M-schema-draft-other', svc({ $schema: 'http://json-schema.org/draft-07/schema#', type: 'object' }), '$schema');
// Contributed schemas cannot register ids or anchors, so one plugin's schema cannot affect another's.
refused('M-schema-id-leak A', svc({ $id: 'https://x.example/p', type: 'object' }), '"$id"');
refused('M-schema-id-nested', svc({ type: 'object', properties: { a: { $id: 'https://x.example/q', type: 'string' } } }), '"$id"');
refused('M-schema-id-defs', svc({ type: 'object', $defs: { d: { $id: 'https://x.example/r', type: 'string' } } }), '"$id"');
ok('M-schema-id-leak B', svc({ type: 'object', properties: { a: { type: 'string' } } }));
refused('M-anchor', svc({ type: 'object', $defs: { d: { $anchor: 'a', type: 'string' } } }), '"$anchor"');
refused('M-dynamic-anchor', svc({ type: 'object', $dynamicAnchor: 'a' }), '"$dynamicAnchor"');
refused('M-pattern', svc({ type: 'object', properties: { a: { type: 'string', pattern: '^(a+)+$' } } }), '"pattern"');
refused('M-pattern-defs', svc({ type: 'object', $defs: { d: { type: 'string', pattern: '^(a+)+$' } } }), '"pattern"');
refused('M-pattern-properties', svc({ type: 'object', patternProperties: { '^(a+)+$': { type: 'string' } } }), '"patternProperties"');
refused('M-format', svc({ type: 'object', properties: { a: { type: 'string', format: 'email' } } }), '"format"');
const nest = (n: number) => Array.from({ length: n }).reduce<Obj>(acc => ({ type: 'object', properties: { a: acc } }), { type: 'string' });
refused('M-deep-limit', svc(nest(100)), 'nested too deeply');
ok('M-depth-at-cap', svc(nest(DEPTH)));
refused('M-depth-cap', svc(nest(DEPTH + 1)), `more than ${DEPTH} levels`);
// 3000 levels: by the stack left, JSON.stringify overflows first (the wrapped RangeError, as M-deep-rangeerror) or the 64 KiB schema budget trips;
// either way the refusal is coded and names one of those two limits.
{
  const run = () => parseManifest(base(svc(nest(3000))));
  const m = msg(run);
  check('M-deep', code(run) === 'bad_manifest' && (m.endsWith(': schema larger than 64 KiB') || m === 'manifest: Maximum call stack size exceeded'), `${code(run)} ${m}`);
}
{
  // Deep enough that JSON.stringify itself throws a RangeError: still a coded refusal.
  let deep: Obj = {};
  for (let i = 0; i < 200_000; i++) deep = { a: deep };
  const run = () => parseManifest(base({ contributes: { settings: deep } }));
  check('M-deep-rangeerror', code(run) === 'bad_manifest', `${code(run)} ${msg(run)}`.slice(0, 120));
}
refused('M-too-big', { contributes: { views: [{ id: 'v', blob: 'x'.repeat(MAX_MANIFEST_BYTES) }] } }, 'larger than');
refused('M-svc-dup', { contributes: { services: [1, 2].map(() => ({ id: 'intel.hostiles', version: '1.0.0', methods: { list: { params: { type: 'object' }, result: { type: 'object' } } } })) } }, 'duplicate interface');
// A local $ref may only name a $defs entry; compiled keywords hidden in data positions never get reached.
const hidden = { pattern: '^(a+)+$' };
const viaRef = (where: string, extra: Obj) => svc({ type: 'object', properties: { a: { $ref: where } }, ...extra });
refused('M-ref-default', viaRef('#/default', { default: { type: 'string', ...hidden } }), '$ref');
refused('M-ref-examples', viaRef('#/examples/0', { examples: [{ type: 'string', ...hidden }] }), '$ref');
refused('M-ref-const', viaRef('#/const', { const: { type: 'string', ...hidden } }), '$ref');
refused('M-ref-enum', viaRef('#/enum/0', { enum: [{ type: 'string', ...hidden }] }), '$ref');
refused('M-ref-properties', viaRef('#/properties/b', { properties: { a: { $ref: '#/properties/b' }, b: { type: 'string' } } }), '$ref');
refused('M-ref-root', svc({ type: 'object', properties: { a: { $ref: '#' } } }), '$ref');
refused('M-ref-missing', viaRef('#/$defs/nope', {}), 'missing $defs');
ok('M-ref-defs', viaRef('#/$defs/s', { $defs: { s: { type: 'string' } } }));
{
  const chain = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`d${i}`, i === 0 ? { type: 'string' } : { allOf: [{ $ref: `#/$defs/d${i - 1}` }, { $ref: `#/$defs/d${i - 1}` }] }]));
  refused('M-ref-fanout', viaRef('#/$defs/d19', { $defs: chain }), 'references between definitions');
  refused('M-ref-cycle-allof', viaRef('#/$defs/a', { $defs: { a: { allOf: [{ $ref: '#/$defs/b' }] }, b: { allOf: [{ $ref: '#/$defs/a' }] } } }), 'contains a $ref');
  refused('M-ref-self', viaRef('#/$defs/a', { $defs: { a: { allOf: [{ $ref: '#/$defs/a' }] } } }), '"a" contains a $ref');
  refused('M-ref-nested-in-def', viaRef('#/$defs/a', { $defs: { a: { type: 'object', properties: { x: { items: { $ref: '#/$defs/a' } } } } } }), 'contains a $ref');
  ok('M-ref-ok', svc({ type: 'object', properties: { a: { $ref: '#/$defs/x' }, b: { $ref: '#/$defs/y' } }, $defs: { x: { type: 'string' }, y: { type: 'integer' } } }));
}
{
  // Expanded weight: the schema's bytes plus, for every $ref, the bytes of its def (annotations count too), at most
  // 262144 per manifest. The boundary is found exactly: a def whose description is one byte longer tips it over.
  const viaRefs = (n: number, def: unknown): Obj => ({ type: 'array', items: { allOf: Array.from({ length: n }, () => ({ $ref: '#/$defs/e' })) }, $defs: { e: def } });
  const weight = (s: Obj) => Buffer.byteLength(JSON.stringify(s)) + 64 * Buffer.byteLength(JSON.stringify((s.$defs as Obj).e));
  const described = (len: number) => viaRefs(64, { type: 'string', description: 'x'.repeat(len) });
  const len = Math.floor((262144 - weight(described(0))) / 65); // each byte of the description weighs 1 + 64
  ok('M-expanded-under-cap', svc(described(len)));
  refused('M-expanded-cap', svc(described(len + 1)), 'weigh more than 262144 bytes');
  // The case (400 refs to a big enum; 14.3 s for 1000 items) within the per-schema caps: 7 schemas of 58
  // refs to a 256-item enum. The byte cap refuses it at the third schema.
  const e256 = { enum: names(256) };
  refused('M-expanded-enum', methods(Array.from({ length: 7 }, () => viaRefs(58, e256))), 'weigh more than 262144 bytes');
  // ... and literally: the 65th $ref (or the 257th enum item) refuses it.
  refused('M-expanded-enum-literal', svc(viaRefs(400, { enum: Array.from({ length: 3500 }, (_, i) => `v${i}`) })), 'more than 64 $ref');
  // At the cap: 64 refs to a 256-item enum of 12-character strings, weight just under 262144.
  let pad = 4;
  const enumAt = (p: number) => viaRefs(64, { enum: names(256).map(s => s.padEnd(p, 'x')) });
  while (weight(enumAt(pad + 1)) <= 262144) pad++;
  const atCap = enumAt(pad);
  let t0 = performance.now();
  const parsed = code(() => parseManifest(base(svc(atCap))));
  check('M-expanded-bytes-under-cap', parsed === 'allowed', `${parsed}; weight ${weight(atCap)}; parse ${ms(t0)} ms`);
  // Validating 1000 items against it, each equal to the last enum value (every ref loops over the whole enum).
  const v = newPluginAjv().compile(atCap);
  const last = names(256)[255].padEnd(pad, 'x');
  const items = Array.from({ length: 1000 }, () => last);
  t0 = performance.now();
  const valid = v(items);
  const vms = ms(t0);
  check('M-validate-time', valid === true && vms < 500, `${vms} ms for 1000 items`);
}
refused('M-enum-big', svc({ enum: names(257) }), 'enum has more than 256 items');
ok('M-enum-at-cap', svc({ enum: names(256) }));
refused('M-const-big', svc({ const: 'x'.repeat(4095) }), 'const larger than 4096 bytes');
ok('M-const-at-cap', svc({ const: 'x'.repeat(4094) })); // 4096 bytes serialised, quotes included
refused('M-enum-object', svc({ enum: ['a', { b: 1 }] }), 'keyword "enum" values must be strings, numbers, booleans or null');
refused('M-const-array', svc({ const: [1, 2] }), 'keyword "const" value must be a string, number, boolean or null');
ok('M-enum-const-primitives', svc({ type: 'object', properties: { a: { enum: ['x', 1, true, null] }, b: { const: null } } }));
{
  const refs = (n: number) => ({ type: 'object', properties: Object.fromEntries(names(n).map(k => [k, { $ref: '#/$defs/d' }])), $defs: { d: { type: 'string' } } });
  refused('M-ref-count', svc(refs(65)), 'more than 64 $ref');
  ok('M-ref-at-cap', svc(refs(64)));
}
refused('M-dependencies', svc({ type: 'object', dependencies: { a: { type: 'string', ...hidden } } }), '"dependencies"');
refused('M-dynamicref', svc({ type: 'object', properties: { a: { $dynamicRef: '#x' } } }), '"$dynamicRef"');
refused('M-unknown-keyword-in-defs', svc({ type: 'object', $defs: { d: { type: 'string', bogus: 1 } } }), '"bogus"');
refused('M-unknown-keyword-in-allof', svc({ type: 'object', allOf: [{ contentMediaType: 'x' }] }), '"contentMediaType"');
refused('M-defs-name', svc({ type: 'object', $defs: { 'a%2Fb': { type: 'string' } } }), '$defs name');
ok('M-defs-name-ok', svc({ type: 'object', $defs: { 'a_b-1': { type: 'string' } } }));
{
  // $defs: at most 200 across the manifest (here 2 x 100, one schema cannot hold 200 under the node cap).
  const defs = (n: number) => ({ type: 'object', properties: { a: { $ref: '#/$defs/d0' } }, $defs: Object.fromEntries(Array.from({ length: n }, (_, i) => [`d${i}`, { type: 'string' }])) });
  refused('M-defs-cap', methods([defs(100), defs(100), defs(1)]), '200 $defs');
  ok('M-defs-at-cap', methods([defs(100), defs(100)]));
  // Nodes per schema: objects, true/false, and each dependentRequired entry and name all count.
  refused('M-nodes-cap', svc({ type: 'object', properties: strProps(NODES - 1), unevaluatedProperties: false }), `more than ${NODES} nodes`);
  ok('M-nodes-at-cap', svc(stackShapes.flat()));
  const bools = (n: number) => ({ type: 'object', properties: Object.fromEntries(names(n).map(k => [k, false])) });
  refused('M-nodes-bool', svc(bools(NODES)), `more than ${NODES} nodes`);
  ok('M-nodes-bool-at-cap', svc(bools(NODES - 1)));
  refused('M-nodes-depreq', svc({ type: 'object', dependentRequired: { a: names(NODES - 1) } }), `more than ${NODES} nodes`);
  // Nodes per manifest: 2000 (20 methods of 100 nodes: params 99, result 1).
  const hundred = (extra: number) => Array.from({ length: 20 }, (_, i) => ({ type: 'object', properties: strProps(98 + (i === 19 ? extra : 0)) }));
  ok('M-manifest-nodes-at-cap', methods(hundred(0)));
  refused('M-manifest-nodes-cap', methods(hundred(1)), 'more than 2000 nodes');
  for (const name of Object.keys(stackShapes)) {
    // A child that crashes, exits non-zero or times out is a FAIL of its own check, and the selftest carries on.
    let out: string;
    try {
      out = execFileSync(process.execPath, [...process.execArgv, __filename, '--cold', name], { encoding: 'utf8', timeout: 60_000 }).trim();
    } catch (e) {
      const x = e as { status?: number | null; signal?: string | null };
      check(`M-stack-${name}`, false, `status ${x.status} signal ${x.signal}`);
      continue;
    }
    check(`M-stack-${name}`, out === 'ok', out);
  }
  // The failure path itself: an unknown shape throws outside any check in the child, which prints FAIL and exits 1.
  try {
    execFileSync(process.execPath, [...process.execArgv, __filename, '--cold', 'nope'], { encoding: 'utf8', timeout: 60_000 });
    check('M-stack-child-fails', false, 'child exited 0');
  } catch (e) {
    const x = e as { status?: number | null; stdout?: string };
    check('M-stack-child-fails', x.status === 1 && String(x.stdout).startsWith('FAIL M-uncaught'), `status ${x.status}`);
  }
  const t = (f: () => unknown) => { const t0 = performance.now(); const c = code(f); return { c, ms: ms(t0) }; };
  const big = (n: number) => ({ type: 'object', title: 'x'.repeat(n) });
  const r1 = t(() => parseManifest(base(methods([big(63 * 1024 - 100), big(63 * 1024 - 100)]))));
  const r2 = t(() => parseManifest(base(methods([defs(100), defs(100)]))));
  const r3 = t(() => parseManifest(base(methods(hundred(0)))));
  check('M-perf', [r1, r2, r3].every(r => r.c === 'allowed' && r.ms < 1500), `2x63KiB ${r1.c} ${r1.ms} ms; 200 defs ${r2.c} ${r2.ms} ms; 2000 nodes ${r3.c} ${r3.ms} ms`);
}
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-mf-'));
  const f = path.join(dir, 'plugin.json');
  fs.writeFileSync(f, JSON.stringify(base()));
  check('M-readfile', JSON.parse(readManifestFile(f)).id === 'dev.evecyno.t');
  fs.writeFileSync(f, ' '.repeat(MAX_MANIFEST_BYTES + 1));
  check('M-readfile-big', code(() => readManifestFile(f)) === 'bad_manifest' && msg(() => readManifestFile(f)).includes('larger than'));
  fs.writeFileSync(f, ' '.repeat(MAX_MANIFEST_BYTES));
  check('M-readfile-at-cap', code(() => readManifestFile(f)) === 'allowed');
  const lnk = path.join(dir, 'link.json');
  const target = path.join(dir, 'target.json');
  fs.writeFileSync(target, JSON.stringify(base()));
  if (trySymlink(target, lnk, 'M-readfile-symlink')) {
    check('M-readfile-symlink', code(() => readManifestFile(lnk)) === 'bad_manifest', msg(() => readManifestFile(lnk)));
  }
  // Windows reader (no O_NOFOLLOW): the opened file must be the one lstat saw. The race itself cannot be timed in a
  // test, so the comparison is checked directly, with real stats, on every platform.
  {
    const other = path.join(dir, 'other.json');
    fs.writeFileSync(other, JSON.stringify(base()));
    const opened = (p: string) => { const fd = fs.openSync(p, 'r'); try { return fs.fstatSync(fd, { bigint: true }); } finally { fs.closeSync(fd); } };
    const seen = fs.lstatSync(target, { bigint: true });
    check('M-readfile-swap', sameRegularFile(seen, opened(target)) && !sameRegularFile(seen, opened(other)) &&
      !sameRegularFile(fs.lstatSync(dir, { bigint: true }), fs.statSync(dir, { bigint: true })));
  }
  // The same comparison with made-up stats for what a test machine cannot produce. Windows (Node 22) reports dev 0 from
  // lstat and the volume serial from fstat for one file; a FAT/exFAT volume reports ino 0 for every file.
  {
    type F = { dev?: bigint; ino?: bigint; birth?: bigint; size?: bigint };
    const stat = (o: F = {}) => ({
      isFile: () => true, dev: o.dev ?? 480491126n, ino: o.ino ?? 5348024558461783n,
      birthtimeNs: o.birth ?? 1760000000123456700n, size: o.size ?? 120n,
    });
    check('M-same-dev0', sameRegularFile(stat({ dev: 0n }), stat()) && sameRegularFile(stat(), stat({ dev: 0n })));
    check('M-same-ino-differs', !sameRegularFile(stat(), stat({ ino: 5348024558461784n })));
    check('M-same-ino0', !sameRegularFile(stat({ ino: 0n }), stat({ ino: 0n })));
    check('M-same-birth-differs', !sameRegularFile(stat(), stat({ birth: 1760000000123456800n })));
    check('M-same-size-differs', !sameRegularFile(stat(), stat({ size: 121n })));
    check('M-same-dev-differs', !sameRegularFile(stat(), stat({ dev: 480491127n })));
  }
  if (process.platform === 'win32') console.log('SKIP M-readfile-fifo: no mkfifo on Windows');
  else {
    const fifo = path.join(dir, 'fifo.json');
    execFileSync('mkfifo', [fifo]);
    const t0 = Date.now();
    const c = code(() => readManifestFile(fifo));
    check('M-readfile-fifo', c === 'bad_manifest' && Date.now() - t0 < 1000, `${c} ${Date.now() - t0} ms`);
  }
  fs.writeFileSync(f, '{"token": SECRET123, broken');
  const jm = msg(() => parseManifestJson(readManifestFile(f)));
  check('M-json-noquote', code(() => parseManifestJson(readManifestFile(f))) === 'bad_manifest' && jm === 'plugin.json: not valid JSON' && !jm.includes('SECRET123'), jm);
  fs.rmSync(dir, { recursive: true });
}
refused('M-bad-activation', { activationEvents: ['onEvent:x'] }, 'activationEvents');
refused('M-bad-activation-cmd', { activationEvents: ['onCommand:'] }, 'activationEvents');
refused('M-bad-activation-svc-long', { activationEvents: [`onService:a.${'b'.repeat(70)}`] }, 'activationEvents');
ok('M-activation-ok', { activationEvents: ['onStartup', 'onCommand:a.b', 'onService:intel.hostiles'] });
ok('M-activation-svc-64', { activationEvents: [`onService:a.${'b'.repeat(62)}`] });
refused('M-bad-version', { version: 'one' }, 'version');
ok('M-semver-build', { version: '1.0.0+x' });
ok('M-semver-pre-build', { version: '1.0.0-beta.1+x.2' });
refused('M-semver-leading-zero', { version: '01.0.0' }, 'version');
for (const [i, v] of ['v1.0.0', ' 1.0.0 ', '1.0.0\n', '=1.0.0'].entries()) refused(`M-version-strict-${i}`, { version: v }, 'version');
refused('M-version-strict-svc', svc({ type: 'object' }, { version: 'v1.0.0' }), '.version');
check('M-null', code(() => parseManifest(null)) === 'bad_manifest');
check('M-array', code(() => parseManifest([])) === 'bad_manifest');

for (const h of SHARED_HOSTS) refused(`M-shared-${h}`, { permissions: { network: [`https://${h}`] } }, 'shared host', 'shared_host');
refused('M-shared-sub', { permissions: { network: ['https://cdn.discord.com'] } }, 'shared host', 'shared_host');
refused('M-api-old', { engines: { 'eve-cyno-api': '^0.0' } }, 'does not include', 'incompatible_api');
refused('M-api-2', { engines: { 'eve-cyno-api': '^2.0' } }, 'does not include', 'incompatible_api');
refused('M-api-garbage', { engines: { 'eve-cyno-api': 'banana' } }, 'not a semver range');
check('M-host-api', (HOST_API.version as string) === '1.37.0' && HOST_API.majors[0] === 1);
ok('M-engines-1-37 ^1.37 is accepted by a 1.37.0 host', { engines: { 'eve-cyno-api': '^1.37' } });
ok('M-engines-1-36 ^1.36 is still accepted by a 1.37.0 host', { engines: { 'eve-cyno-api': '^1.36' } });
refused('M-engines-1-38 ^1.38 is refused by a 1.37.0 host', { engines: { 'eve-cyno-api': '^1.38' } }, 'does not include', 'incompatible_api');
// API 1.26.0: which engines ranges get the 1.26 shape of `ai` (a whole-number turnsPerAsk, the `tool` event). The lowest version of the range decides; anything
// that is not a readable range counts as older.
{
  const yes = ['^1.26', '^1.26.0', '>=1.26.0 <2.0.0', '~1.26.0', '1.26.x', '>=1.26.0'], no = ['^1.0', '^1.24', '^1.25', '>=1.25.0', '~1.25.0', '1.x', '*', '>=1.26.0-beta.1', 'banana', '', undefined, 26, null];
  const bad = [...yes.filter(r => !aiNumberApi(r)), ...no.filter(r => aiNumberApi(r)).map(String)];
  check('M-ai-number-api: a range whose lowest version is 1.26.0 or later gets the 1.26 ai shape; a lower one, a prerelease of 1.26.0, a non-range or no value does not',
    bad.length === 0 && AI_NUMBER_API === '1.26.0', bad.join(' | '));
}
// API 1.26.0: a plugin that comes with the app and asks for `ai` declares 1.26 or later, so it reads the user's turns per ask as saved. This is what keeps
// AiService.olderTurns away from every turn a gesture grant pays for: only a built-in plugin gets Claude Code, the one provider that charges a grant.
{
  const dir = path.resolve(__dirname, '..', '..', 'plugins');
  const rows = fs.readdirSync(dir).filter(n => fs.existsSync(path.join(dir, n, 'plugin.json')))
    .map(n => ({ n, m: JSON.parse(fs.readFileSync(path.join(dir, n, 'plugin.json'), 'utf8')) as { permissions?: { ai?: boolean }; engines?: Record<string, string> } }));
  const withAi = rows.filter(r => r.m.permissions?.ai === true);
  const old = withAi.filter(r => !aiNumberApi(r.m.engines?.['eve-cyno-api']));
  check('M-bundled-ai-1-26: every bundled plugin with the ai permission declares engines.eve-cyno-api 1.26 or later (AI Chat is one)',
    rows.length >= 5 && withAi.some(r => r.n === 'aichat') && old.length === 0, old.map(r => `${r.n} ${r.m.engines?.['eve-cyno-api']}`).join(', '));
}
check('M-data-map', parseManifest(base({ id: 'dev.evecyno.map', permissions: { data: ['sde.universe'] } })).permissions.data?.join() === 'sde.universe');
check('M-data-intel', parseManifest(base({ id: 'dev.evecyno.intel', permissions: { data: ['sde.universe'] } })).permissions.data?.join() === 'sde.universe');
refused('M-data-reserved', { id: 'dev.example.other', permissions: { data: ['sde.universe'] } }, 'permissions.data is reserved');
refused('M-data-unknown-pack', { id: 'dev.evecyno.map', permissions: { data: ['sde.other'] } }, 'permissions');
refused('M-data-empty', { id: 'dev.evecyno.map', permissions: { data: [] } }, 'permissions');
check('DA-allowed', allowedPacks({ id: 'dev.evecyno.map', permissions: { data: ['sde.universe'] } }).join() === 'sde.universe' && allowedPacks({ id: 'x.y.z', permissions: { data: ['sde.universe'] } }).length === 0);
refused('M-data-duplicate', { id: 'dev.evecyno.map', permissions: { data: ['sde.universe', 'sde.universe'] } }, 'permissions');
check('DA-no-data-key', allowedPacks({ id: 'dev.evecyno.map', permissions: {} }).length === 0);
// API 1.27.0: `market.hubs` is a pack id of the schema (manifest.v1.json `permissions.data`), and DATA_ALLOWLIST alone decides who may declare it.
{
  const assets = () => parseManifest(base({ id: 'dev.evecyno.assets', permissions: { data: ['sde.types', 'sde.universe', 'market.hubs'] } })).permissions.data?.join();
  check('M-data-hubs-assets: the Assets id may declare all three packs', code(assets) === 'allowed' && assets() === 'sde.types,sde.universe,market.hubs', msg(assets));
}
refused('M-data-hubs-reserved: a plugin not on the allowlist cannot declare market.hubs', { id: 'dev.example.other', permissions: { data: ['market.hubs'] } }, 'permissions.data is reserved');
refused('M-data-hubs-not-for-map: an allowlisted id without market.hubs in its entry cannot declare it', { id: 'dev.evecyno.map', permissions: { data: ['sde.universe', 'market.hubs'] } }, 'permissions.data is reserved');
{
  // The Industry id may declare market.hubs and no other pack.
  const industry = () => parseManifest(base({ id: 'dev.evecyno.industry', permissions: { data: ['market.hubs'] } })).permissions.data?.join();
  check('M-data-hubs-industry: the Industry id may declare market.hubs', code(industry) === 'allowed' && industry() === 'market.hubs', msg(industry));
}
refused('M-data-industry-no-sde: the Industry id cannot declare a shipped pack', { id: 'dev.evecyno.industry', permissions: { data: ['sde.types', 'market.hubs'] } }, 'permissions.data is reserved');
check('DA-hubs-only-assets-and-industry: allowedPacks hands market.hubs to the Assets and Industry ids only',
  allowedPacks({ id: 'dev.evecyno.assets', permissions: { data: ['market.hubs'] } }).join() === 'market.hubs'
  && allowedPacks({ id: 'dev.evecyno.industry', permissions: { data: ['market.hubs'] } }).join() === 'market.hubs'
  && allowedPacks({ id: 'dev.evecyno.map', permissions: { data: ['market.hubs'] } }).length === 0
  && allowedPacks({ id: 'dev.example.other', permissions: { data: ['market.hubs'] } }).length === 0);
refused('M-data-depth-not-declared: no manifest names market.depth, the Industry id included; it comes with market.hubs, so the manifest of a plugin that reads it is one an older host loads', { id: 'dev.evecyno.industry', permissions: { data: ['market.hubs', 'market.depth'] } }, 'permissions');
{
  const may = (id: string, data?: string[]): boolean => mayReadPack({ id, permissions: { data } }, 'market.depth');
  check('DA-depth-industry-only: mayReadPack hands market.depth to the Industry id that declares market.hubs, and to nobody else',
    may('dev.evecyno.industry', ['market.hubs']) && !may('dev.evecyno.industry') && !may('dev.evecyno.industry', ['market.depth']) && !may('dev.evecyno.assets', ['sde.types', 'market.hubs'])
    && !may('dev.evecyno.map', ['market.hubs']) && !may('dev.example.other', ['market.hubs']) && mayReadPack({ id: 'dev.evecyno.assets', permissions: { data: ['market.hubs'] } }, 'market.hubs'));
}
// The real manifests on disk, through the loader's own reader and parser (the schema once refused the Assets manifest, and no test saw it).
{
  const dir = path.resolve(__dirname, '..', '..', 'plugins');
  const names = fs.readdirSync(dir).filter(n => fs.existsSync(path.join(dir, n, 'plugin.json')));
  const read = (n: string) => parseManifest(parseManifestJson(readManifestFile(path.join(dir, n, 'plugin.json'))));
  const bad = names.filter(n => code(() => read(n)) !== 'allowed').map(n => `${n}: ${msg(() => read(n))}`);
  check('M-bundled-parse: every bundled plugin.json parses through the host parser', names.length >= 7 && names.includes('assets') && bad.length === 0, bad.join(' | '));
  const data = code(() => read('assets')) === 'allowed' ? read('assets').permissions.data?.join() ?? '' : msg(() => read('assets'));
  check('M-bundled-assets-data: the real Assets manifest keeps its three packs, market.hubs among them', data === 'sde.types,sde.universe,market.hubs', data);
}

// `permissions.database` = { quotaMB } (API 1.12.0).
{
  const dbOk = (q: unknown) => code(() => parseManifest(base({ permissions: { database: q } }))) === 'allowed';
  const good = [{ quotaMB: 1 }, { quotaMB: 2048 }, { quotaMB: 8 }].every(dbOk);
  const bad = [{ quotaMB: 0 }, { quotaMB: 2049 }, { quotaMB: 1.5 }, { quotaMB: '8' }, {}, { quotaMB: 8, extra: 1 }, 8, null].filter(dbOk);
  check('P1-manifest-database-quotaMB', good && bad.length === 0, `valid accepted ${good}, invalid accepted ${JSON.stringify(bad)}`);
  check('P1-manifest-no-database-no-default (a guard, green today)', (parseManifest(base({ permissions: {} })).permissions as { database?: unknown }).database === undefined);
}

// Optional permissions: `permissions.optional` holds items of the kinds esi, network, clipboard and notifications, by the item rules of
// the required lists; an item is in one list only; a manifest that writes the key asks for ^1.17 at least (an older host refuses the key and the range).
{
  const LOC = 'esi-location.read_location.v1', SKILLS = 'esi-skills.read_skills.v1', IMPL = 'esi-clones.read_implants.v1', IMG = 'https://images.evetech.net', DATA = 'https://data.eve-cyno.dev';
  const V17 = { engines: { 'eve-cyno-api': '^1.17' } };
  const over = (permissions: Obj, more: Obj = {}): Obj => ({ ...V17, permissions, ...more });
  const parsed = (o: Obj) => parseManifest(base(o)).permissions;
  const optOf = (o: Obj): unknown => { try { return (parsed(o) as Record<string, unknown>).optional; } catch (e) { return `threw ${(e as { code?: string }).code}`; } };
  const J = JSON.stringify;
  {
    const o = over({ characters: 'all', esi: [LOC], network: [DATA], optional: { esi: [SKILLS, IMPL], network: [IMG], clipboard: ['read'], notifications: true } });
    const p = (() => { try { return parsed(o); } catch { return null; } })();
    check('M-opt-valid: every optional kind is kept beside an unchanged required part',
      J(optOf(o)) === J({ esi: [SKILLS, IMPL], network: [IMG], clipboard: ['read'], notifications: true }) && J(p?.esi) === J([LOC]) && J(p?.network) === J([DATA]) && p?.clipboard === undefined && p?.notifications === undefined,
      J(optOf(o)));
    ok('M-opt-valid one kind alone (notifications)', over({ optional: { notifications: true } }));
  }
  check('M-opt-canonical: optional origins are canonical (lower case, no default port, no trailing slash) and deduplicated; a scope twice is kept once',
    J(optOf(over({ characters: 'selected', optional: { network: ['https://Images.EveTech.net:443/', IMG, 'https://x.example:8443'], esi: [SKILLS, SKILLS] } }))) === J({ esi: [SKILLS], network: [IMG, 'https://x.example:8443'] }),
    J(optOf(over({ characters: 'selected', optional: { network: ['https://Images.EveTech.net:443/', IMG, 'https://x.example:8443'], esi: [SKILLS, SKILLS] } }))));
  refused('M-opt-canonical http refused', over({ optional: { network: ['http://images.evetech.net'] } }), 'only https');
  refused('M-opt-canonical a path refused', over({ optional: { network: ['https://images.evetech.net/types'] } }), 'path');
  refused('M-opt-shared-host', over({ optional: { network: ['https://discord.com'] } }), 'shared host', 'shared_host');
  refused('M-opt-shared-host subdomain', over({ optional: { network: ['https://cdn.discordapp.com'] } }), 'shared host', 'shared_host');
  refused('M-opt-unregistered-scope', over({ characters: 'all', optional: { esi: ['esi-made.up.v1'] } }), 'permissions.optional.esi: unknown or unregistered ESI scope');
  refused('M-opt-esi-needs-characters', over({ optional: { esi: [SKILLS] } }), "permissions.optional.esi: needs permissions.characters to be 'selected' or 'all'");
  refused('M-opt-esi-needs-characters none', over({ characters: 'none', optional: { esi: [SKILLS] } }), "permissions.optional.esi: needs permissions.characters");
  refused('M-opt-both-lists esi', over({ characters: 'all', esi: [SKILLS], optional: { esi: [SKILLS] } }), 'permissions.optional.esi: also in permissions.esi');
  refused('M-opt-both-lists network (two spellings of one origin)', over({ network: [IMG], optional: { network: ['https://IMAGES.evetech.net:443'] } }), 'permissions.optional.network: also in permissions.network');
  refused('M-opt-both-lists clipboard', over({ clipboard: ['read'], optional: { clipboard: ['read'] } }), 'permissions.optional.clipboard: also in permissions.clipboard');
  refused('M-opt-both-lists notifications', over({ notifications: true, optional: { notifications: true } }), 'permissions.optional.notifications: also in permissions.notifications');
  ok('M-opt-both-lists notifications false in the required part is no item', over({ notifications: false, optional: { notifications: true } }));
  for (const r of ['^1.0', '^1.16', '>=1.16.0', '>=1.17.0-beta.1', '1.x', '*']) refused(`M-opt-engines ${r}`, over({ optional: { network: [IMG] } }, { engines: { 'eve-cyno-api': r } }), 'permissions.optional needs engines.eve-cyno-api');
  // The tilde case is built from the host's own version: a literal tilde range of the current minor stops including the host at the next bump.
  for (const r of ['^1.17', '^1.17.0', '>=1.17.0 <2.0.0', `~${HOST_API.version}`]) ok(`M-opt-engines ${r}`, over({ optional: { network: [IMG] } }, { engines: { 'eve-cyno-api': r } }));
  refused('M-opt-engines an empty optional object still needs it (the key is new in 1.17.0)', over({ optional: {} }, { engines: { 'eve-cyno-api': '^1.0' } }), 'permissions.optional needs engines.eve-cyno-api');
  refused('M-opt-engines ^2 is still incompatible', over({ optional: { network: [IMG] } }, { engines: { 'eve-cyno-api': '^2.0' } }), 'does not include', 'incompatible_api');
  ok('M-opt-engines without optional ^1.0 is fine (control)', { permissions: { network: [IMG] } });
  check('M-opt-empty-dropped: an optional set with no item leaves no field',
    [{}, { esi: [], network: [] }, { notifications: false }, { clipboard: [] }].every(e => (() => { try { return !Object.hasOwn(parsed(over({ characters: 'all', optional: e })), 'optional'); } catch { return false; } })()));
  refused('M-opt-unknown-key windows', over({ optional: { windows: true } }), '/permissions/optional/windows: unknown key');
  refused('M-opt-unknown-key characters', over({ optional: { characters: 'all' } }), '/permissions/optional/characters: unknown key');
  refused('M-opt-unknown-key clipboard write', over({ optional: { clipboard: ['write'] } }), '/permissions/optional/clipboard');
  refused('M-opt-unknown-key notifications not a boolean', over({ optional: { notifications: 'yes' } }), '/permissions/optional/notifications');
  refused('M-opt-unknown-key not an object', over({ optional: ['network'] }), '/permissions/optional');
  refused('M-opt-unknown-key 33 origins', over({ optional: { network: Array.from({ length: 33 }, (_, i) => `https://h${i}.example`) } }), '/permissions/optional/network');
  refused('M-opt-unknown-key a bad scope pattern', over({ characters: 'all', optional: { esi: ['nope'] } }), '/permissions/optional/esi');
  check('M-opt-parse-permissions: parsePermissions (the listing parser) normalises optional the same way',
    J((() => { try { return (parsePermissions({ characters: 'all', optional: { network: ['https://Images.EveTech.net:443/'], esi: [SKILLS] } }) as Record<string, unknown>).optional; } catch (e) { return (e as Error).message; } })()) === J({ esi: [SKILLS], network: [IMG] }));
}

// API 1.36.0: `localNetwork`, required or optional, lets the two network lists name hosts of this computer and the local
// network: http:// origins, localhost, IP literals that are not public, single-label names. Public hosts keep the old rule (https, a DNS name), as far as a manifest
// can tell: an http:// DNS name parses and the proxy refuses it on a public answer. Without the key nothing changes (M-http, M-ip, M-localhost above).
{
  const IMG = 'https://images.evetech.net', NAS = 'http://nas.example:8080', J = JSON.stringify;
  const over = (permissions: Obj, range = '^1.36'): Obj => ({ engines: { 'eve-cyno-api': range }, permissions });
  const noStorage = (p: object): Record<string, unknown> => { const { storage: _, ...rest } = p as Record<string, unknown>; return rest; };
  const parsed = (permissions: Obj): Record<string, unknown> | string => { try { return noStorage(parseManifest(base(over(permissions))).permissions); } catch (e) { return `threw ${(e as Error).message}`; } };
  const net = (o: string): unknown => { const p = parsed({ network: [o], localNetwork: true }); return typeof p === 'string' ? p : (p.network as string[])[0]; };
  // What is accepted, and the canonical form each origin is stored in.
  for (const [given, want] of [
    ['http://localhost:8123', 'http://localhost:8123'], ['https://localhost', 'https://localhost'], ['http://App.LocalHost/', 'http://app.localhost'],
    ['http://127.0.0.1', 'http://127.0.0.1'], ['http://0x7f.1', 'http://127.0.0.1'], ['http://2130706433:81', 'http://127.0.0.1:81'], ['http://[::1]', 'http://[::1]'], ['http://[0:0::1]:9000', 'http://[::1]:9000'],
    ['http://192.168.1.20:8080', 'http://192.168.1.20:8080'], ['https://10.0.0.5', 'https://10.0.0.5'], ['http://172.16.0.1', 'http://172.16.0.1'], ['http://100.64.0.1', 'http://100.64.0.1'],
    ['http://169.254.169.254', 'http://169.254.169.254'], ['http://[fe80::1]', 'http://[fe80::1]'], ['http://[fd00::12]:8080', 'http://[fd00::12]:8080'], ['http://[::ffff:192.168.1.20]', 'http://[::ffff:c0a8:114]'],
    ['http://nas', 'http://nas'], ['https://nas:5001', 'https://nas:5001'], ['http://nas.example:80/', 'http://nas.example'], ['http://nas.example:443', 'http://nas.example:443'], [IMG, IMG],
  ] as const) check(`M-lan-origin ${given} is accepted with localNetwork as ${want}`, net(given) === want, String(net(given)));
  // What stays refused with it.
  for (const [given, frag] of [
    ['http://8.8.8.8', 'public IP address'], ['https://8.8.8.8', 'public IP address'], ['http://0x08080808', 'public IP address'], ['http://[2001:4860::8888]', 'public IP address'],
    ['http://[::ffff:8.8.8.8]', 'public IP address'], ['http://[64:ff9b::808:808]', 'public IP address'], ['http://[2001::1]', 'public IP address'],
    ['ftp://192.168.1.20', 'only https and http'], ['ws://localhost', 'only https and http'], ['http://u:p@nas', 'userinfo'], ['http://nas/a', 'path, query'], ['http://nas?', 'path, query'], ['http://nas#', 'path, query'],
    ['http://*', 'plain DNS host'], ['http://*.lan', 'plain DNS host'], ['http://a_b', 'plain DNS host'], ['http://a;b', 'plain DNS host'], ["http://a'b", 'plain DNS host'], ['http://a,b.example', 'plain DNS host'],
    ['http://nas.', 'plain DNS host'], ['http://localhost.', 'plain DNS host'], ['http://-a', 'plain DNS host'], ['http://', 'not a URL'],
  ] as const) refused(`M-lan-refused ${given}`, over({ network: [given], localNetwork: true }), frag);
  for (const h of ['http://discord.com', 'https://discord.com', 'http://cdn.discord.com:8080']) {
    refused(`M-lan-shared ${h}`, over({ network: [h], localNetwork: true }), 'shared host', 'shared_host');
    refused(`M-lan-shared optional ${h}`, over({ optional: { network: [h], localNetwork: true } }), 'permissions.optional.network: shared host', 'shared_host');
  }
  // Without it the refusals and their messages are the old ones, in both lists, and `false` is without.
  for (const [given, frag] of [['http://nas.example', 'only https origins are allowed'], ['https://localhost', 'localhost is not allowed'], ['https://192.168.1.20', 'IP literals are not allowed'], ['https://nas', 'not a plain DNS host name']] as const) {
    refused(`M-lan-off ${given}`, over({ network: [given] }), frag);
    refused(`M-lan-off optional ${given}`, over({ optional: { network: [given] } }), frag);
    refused(`M-lan-off localNetwork false ${given}`, over({ network: [given], localNetwork: false }), frag);
  }
  // Where the key may stand, and what is stored.
  check('M-lan-required: localNetwork true in permissions is kept', J(parsed({ network: [NAS], localNetwork: true })) === J({ network: [NAS], localNetwork: true }), J(parsed({ network: [NAS], localNetwork: true })));
  check('M-lan-optional: localNetwork true in permissions.optional is kept, and the required list may name local hosts too',
    J(parsed({ network: [NAS], optional: { localNetwork: true } })) === J({ network: [NAS], optional: { localNetwork: true } }), J(parsed({ network: [NAS], optional: { localNetwork: true } })));
  check('M-lan-optional-hosts: hosts of the optional list alone are enough, for the key in either place',
    J(parsed({ optional: { network: ['http://192.168.1.20'], localNetwork: true } })) === J({ optional: { network: ['http://192.168.1.20'], localNetwork: true } })
      && J((parsed({ localNetwork: true, optional: { network: ['http://192.168.1.20'] } }) as Obj).optional) === J({ network: ['http://192.168.1.20'] }),
    J(parsed({ optional: { network: ['http://192.168.1.20'], localNetwork: true } })));
  check('M-lan-two-schemes: http and https of one host are two entries; two spellings of one origin are one',
    J((parsed({ network: ['http://nas:8080', 'https://nas:8080', 'http://NAS:8080/'], localNetwork: true }) as Obj).network) === J(['http://nas:8080', 'https://nas:8080']));
  check('M-lan-false-dropped: false parses and leaves no field, in either place',
    J(parsed({ network: [IMG], localNetwork: false })) === J({ network: [IMG] }) && J(parsed({ network: [IMG], optional: { localNetwork: false } })) === J({ network: [IMG] }), J(parsed({ network: [IMG], localNetwork: false })));
  refused('M-lan-both-places', over({ network: [NAS], localNetwork: true, optional: { localNetwork: true } }), 'permissions.optional.localNetwork: also in permissions.localNetwork');
  refused('M-lan-both-lists', over({ network: ['http://nas'], optional: { network: ['http://NAS:80'], localNetwork: true } }), 'permissions.optional.network: also in permissions.network');
  refused('M-lan-no-host required', over({ localNetwork: true }), 'localNetwork: needs a host in permissions.network');
  refused('M-lan-no-host empty lists', over({ network: [], localNetwork: true, optional: { network: [] } }), 'localNetwork: needs a host in permissions.network');
  refused('M-lan-no-host optional', over({ optional: { localNetwork: true } }), 'localNetwork: needs a host in permissions.network');
  for (const [i, v] of (['yes', 1, null, []] as unknown[]).entries()) {
    refused(`M-lan-type-${i}`, over({ network: [IMG], localNetwork: v }), '/permissions/localNetwork');
    refused(`M-lan-type-optional-${i}`, over({ network: [IMG], optional: { localNetwork: v } }), '/permissions/optional/localNetwork');
  }
  // The key is new in 1.36.0: an older host refuses it as unknown, so the range must leave those hosts out. True or false, in either place.
  for (const v of [true, false]) for (const [where, p] of [['permissions', { network: [IMG], localNetwork: v }], ['permissions.optional', { network: [IMG], optional: { localNetwork: v } }]] as const) {
    for (const r of ['^1.35', '^1.17', '>=1.36.0-beta.1', '1.x', '*']) {
      // A range below 1.17.0 fails on permissions.optional itself first.
      const what = where === 'permissions.optional' && (r === '1.x' || r === '*') ? 'permissions.optional needs engines.eve-cyno-api with a lowest version of at least 1.17.0'
        : 'localNetwork needs engines.eve-cyno-api with a lowest version of at least 1.36.0, such as ^1.36';
      refused(`M-lan-engines ${where} ${v} ${r}`, over(p, r), what);
    }
    for (const r of ['^1.36', '>=1.36.0 <2.0.0', `~${HOST_API.version}`]) ok(`M-lan-engines ${where} ${v} ${r}`, over(p, r));
  }
  refused('M-lan-engines ^2 is still incompatible', { engines: { 'eve-cyno-api': '^2.0' }, permissions: { network: [NAS], localNetwork: true } }, 'does not include', 'incompatible_api');
  ok('M-lan-engines without the key ^1.0 is fine (control)', { engines: { 'eve-cyno-api': '^1.0' }, permissions: { network: [IMG] } });
  const mod = manifestModule as Record<string, unknown>;
  const lanOk = mod.localNetworkEnginesOk as ((r: string) => boolean) | undefined;
  check('M-lan-api: LOCAL_NETWORK_API is 1.36.0 and localNetworkEnginesOk reads the lowest version of the range', mod.LOCAL_NETWORK_API === '1.36.0' && typeof lanOk === 'function'
    && ['^1.36', '1.36.x', '>=1.37.0', '^2.0'].every(r => lanOk(r)) && ['^1.35', '1.x', '*', '', 'banana', '>=1.36.0-rc.1'].every(r => !lanOk(r)));
  // canonicalOrigin also guards marketplace sources and service origins: it takes one argument and stays strict.
  check('M-lan-canonical-origin-strict: canonicalOrigin refuses http, localhost, IP literals and single labels as before',
    ['http://localhost', 'https://localhost', 'http://nas.example', 'https://192.168.1.20', 'https://[::1]', 'https://nas'].every(o => code(() => canonicalOrigin(o)) === 'bad_manifest'));
  check('M-lan-parse-permissions: parsePermissions (the listing parser) takes local hosts the same way and leaves its input alone', (() => {
    const input = { network: ['http://NAS:80'], localNetwork: false, optional: { localNetwork: true } }, before = J(input);
    try { return J(noStorage(parsePermissions(input))) === J({ network: ['http://nas'], optional: { localNetwork: true } }) && J(input) === before; } catch { return false; }
  })());
}

// API 1.30.0: the top-level field `wasm`. `true` asks the host for 'wasm-unsafe-eval' on every response it serves the plugin;
// `false` parses and is dropped from the canonical manifest, as `background` is. The key itself is what an older host refuses (schema, unknown key), so a manifest
// that writes it, with either value, names an engines range whose lowest version is at least WASM_API. No literal tilde range of the current minor.
{
  const V30 = { 'eve-cyno-api': '^1.30' };
  const wasmOf = (o: Obj): unknown => {
    try { const m = parseManifest(base(o)) as unknown as Record<string, unknown>; return Object.hasOwn(m, 'wasm') ? m.wasm : 'absent'; } catch (e) { return `threw ${(e as { code?: string }).code} ${(e as Error).message}`; }
  };
  check('M-wasm-ok: wasm true with ^1.30 parses and the canonical manifest keeps wasm: true', wasmOf({ wasm: true, engines: V30 }) === true, String(wasmOf({ wasm: true, engines: V30 })));
  check('M-wasm-false-dropped: wasm false with ^1.30 parses and leaves no field', wasmOf({ wasm: false, engines: V30 }) === 'absent', String(wasmOf({ wasm: false, engines: V30 })));
  check('M-wasm-absent: a manifest without the key has no field and keeps ^1.0 (control)', wasmOf({}) === 'absent' && wasmOf({ engines: { 'eve-cyno-api': '^1.0' } }) === 'absent');
  for (const [i, v] of (['yes', 1, 0, null, 'true', {}, []] as unknown[]).entries()) refused(`M-wasm-type-${i} ${JSON.stringify(v)} is not a boolean`, { wasm: v, engines: V30 }, '/wasm');
  for (const v of [true, false]) {
    for (const r of ['^1.29', '^1.0', '>=1.0.0', '>=1.29.0 <2.0.0', '~1.29.0', '>=1.30.0-beta.1', '1.x', '*']) {
      refused(`M-wasm-engines wasm ${v} with ${r}`, { wasm: v, engines: { 'eve-cyno-api': r } }, 'wasm needs engines.eve-cyno-api with a lowest version of at least 1.30.0');
    }
    for (const r of ['^1.30', '^1.30.0', '>=1.30.0 <2.0.0', `~${HOST_API.version}`]) ok(`M-wasm-engines wasm ${v} with ${r}`, { wasm: v, engines: { 'eve-cyno-api': r } });
    refused(`M-wasm-engines wasm ${v} with ^2.0 is still incompatible`, { wasm: v, engines: { 'eve-cyno-api': '^2.0' } }, 'does not include', 'incompatible_api');
    refused(`M-wasm-engines wasm ${v} with a non-range is a range error first`, { wasm: v, engines: { 'eve-cyno-api': 'banana' } }, 'not a semver range');
  }
  ok('M-wasm-with-optional: wasm and permissions.optional together under ^1.30', { wasm: true, engines: V30, permissions: { optional: { network: ['https://images.evetech.net'] } } });
  refused('M-wasm-structure-first: a broken manifest reports its own error, not the wasm range', { wasm: true, version: 'one', engines: { 'eve-cyno-api': '^1.0' } }, 'version');
  {
    const yes = ['^1.30', '^1.30.0', '>=1.30.0 <2.0.0', '1.30.x', '>=1.31.0', '^2.0'], no = ['^1.0', '^1.29', '~1.29.0', '>=1.29.0', '1.x', '*', '>=1.30.0-beta.1', 'banana', ''];
    const bad = typeof wasmEnginesOk === 'function' ? [...yes.filter(r => !wasmEnginesOk(r)), ...no.filter(r => wasmEnginesOk(r))] : ['wasmEnginesOk is not exported'];
    check('M-wasm-api: WASM_API is 1.30.0, and wasmEnginesOk takes a range exactly when its lowest version is at least that (a prerelease of it or a non-range is not)',
      WASM_API === '1.30.0' && bad.length === 0, bad.join(' | '));
  }
}
// One rule for every key gated by an API version: optionalEnginesOk, aiNumberApi and wasmEnginesOk all read enginesMinAtLeast. The rows are the
// three helpers' answers before they shared it (desktop 4aa22616), one character per range: the refactor moves none of them.
{
  const R = ['^1.0', '^1.16', '^1.17', '1.17.0-beta.1', '>=1.17.0-rc.1', '^1.25', '^1.26', '>=1.26.0 <2.0.0', '^1.29', '~1.29.0', '^1.30', '1.30.x', '>=1.31.0', '^2.0', '1.x', '*', '',
    'banana', '>=1.30.0-beta.1'];
  const row = (f: (r: string) => boolean) => R.map(r => (f(r) ? '1' : '0')).join('');
  const PIN = { opt: '0010011111111100001', ai: '0000001111111100001', wasm: '0000000000111100000' };
  const got = { opt: row(manifestModule.optionalEnginesOk), ai: row(manifestModule.aiNumberApi), wasm: row(manifestModule.wasmEnginesOk) };
  check('M-engines-pinned: optionalEnginesOk, aiNumberApi and wasmEnginesOk answer as before, and aiNumberApi takes no non-string',
    JSON.stringify(got) === JSON.stringify(PIN) && [undefined, null, 1, {}, ['^1.30']].every(v => !aiNumberApi(v)), JSON.stringify(got));
  const one = (manifestModule as Record<string, unknown>).enginesMinAtLeast;
  const same = typeof one === 'function'
    && ([['opt', '1.17.0'], ['ai', '1.26.0'], ['wasm', '1.30.0']] as const).every(([k, v]) => row(r => (one as (r: string, v: string) => boolean)(r, v)) === PIN[k]);
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'manifest.ts'), 'utf8');
  check('M-engines-one-rule: manifest.ts exports enginesMinAtLeast, it gives the three rows at their API versions, and it holds the only semver.minVersion call',
    same && (src.match(/semver\.minVersion\(/g) ?? []).length === 1, `${typeof one} ${(src.match(/semver\.minVersion\(/g) ?? []).length}`);
}

suite.end();
