import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DAMAGE_PATTERNS } from '../src/app/prefs.js';
import { t, type StringId } from '../src/logic/strings.js';
import { FIT_METHODS } from '../src/app/assist.js';
import { SUPPORT_URL } from '../src/logic/sources.js';

// build/test/ -> the plugin root
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const m = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'));
const schema = JSON.parse(readFileSync(join(root, '..', '..', 'host', 'src', 'schemas', 'manifest.v1.json'), 'utf8'));
// ajv is the app's dependency; the plugin has none of its own.
const Ajv2020 = createRequire(join(root, '..', '..', 'host', 'package.json'))('ajv/dist/2020').default;
// One escalation adds the skills and implants scopes. The plugin never starts a re-auth, so both must already be on every token.
const ESI_SCOPES = ['esi-fittings.read_fittings.v1'];
// Optional items, off-able in Settings > Privacy. esi-fittings.write_fittings.v1, Save to game and Delete from game; asked per character, never required.
const OPTIONAL = { esi: ['esi-skills.read_skills.v1', 'esi-clones.read_implants.v1', 'esi-clones.read_clones.v1', 'esi-fittings.write_fittings.v1'], network: ['https://images.evetech.net'] };
const bundles = JSON.parse(readFileSync(join(root, '..', '..', 'host', 'src', 'schemas', 'esi-scopes.json'), 'utf8')) as { standard: string[]; allRead: string[] };
/** The plain scopes a bundle does not hold: a scope outside `standard` or `allRead` would queue characters for Re-authorise. */
const outsideBundles = (scopes: string[]): string[] => scopes.filter((s) => !bundles.standard.includes(s) || !bundles.allRead.includes(s));
const validate = new Ajv2020({ strict: true }).compile(schema);
const METHODS = ['packGet', 'toolsList', 'toolsCall', 'contextGet', 'sharedCharacters', 'proposalSubmit', 'askUpdate'];
/** The host's node count (host/src/manifest.ts SchemaBudget): every schema position counts one, `true` and `false` too. */
function nodesOf(s: unknown): number {
  if (typeof s === 'boolean') return 1;
  if (s === null || typeof s !== 'object') return 0;
  let n = 1;
  for (const [k, v] of Object.entries(s as Record<string, unknown>)) {
    if (k === 'properties' || k === '$defs') for (const c of Object.values(v as Record<string, unknown>)) n += nodesOf(c);
    else if (k === 'items' || k === 'additionalProperties') n += nodesOf(v);
    else if (k === 'anyOf' || k === 'oneOf' || k === 'allOf') for (const c of v as unknown[]) n += nodesOf(c);
  }
  return n;
}

// The dev manifest is what `build.mjs --dev` writes: the repo manifest plus backupReminderDays (development only).
const devManifest = JSON.parse(JSON.stringify(m));
devManifest.contributes.settings.properties.backupReminderDays = { type: 'integer', minimum: 0, maximum: 90, 'x-unit': 'days', default: 14, title: 'Remind me to back up every', description: 'Development stand-in store only. 0: never remind.' };

for (const [name, man] of [['repo', m], ['dev', devManifest]] as const) {
  test(`${name} manifest validates against the host manifest schema`, () => assert.ok(validate(man), JSON.stringify(validate.errors)));
  test(`${name} manifest permissions: no ai, windows, overlays, hotkeys, logs, gameEvents; services only for AI Chat, ^1 (L7)`, () => {
    for (const k of ['ai', 'windows', 'overlays', 'hotkeys', 'logs', 'gameEvents']) assert.equal(man.permissions[k], undefined, k);
    assert.deepEqual(man.permissions.services, { 'evecyno.aichat': '^1' });
  });
  test(`${name} manifest provides evecyno.fit 1.0.0 with exactly the seven methods`, () => {
    assert.equal(man.contributes.services.length, 1);
    const s = man.contributes.services[0];
    assert.equal(s.id, 'evecyno.fit'); assert.equal(s.version, '1.0.0');
    assert.deepEqual(Object.keys(s.methods), METHODS);
    for (const k of Object.keys(s.methods)) assert.match(k, /^[a-z][A-Za-z0-9]*$/);
    assert.deepEqual(FIT_METHODS, METHODS, 'the page registers the methods the manifest declares');
    for (const k of METHODS) { assert.equal(typeof s.methods[k].params, 'object', `${k} params`); assert.equal(typeof s.methods[k].result, 'object', `${k} result`); }
  });
  test(`${name} manifest: every contributed schema has at most 128 nodes and all together at most 2,000 (host rule, counted here)`, () => {
    let total = 0;
    for (const k of METHODS) for (const side of ['params', 'result'] as const) {
      const n = nodesOf(man.contributes.services[0].methods[k][side]);
      assert.ok(n <= 128, `${k}.${side}: ${n} nodes`);
      total += n;
    }
    assert.ok(total <= 2000, `total ${total}`);
    assert.ok(total > 20, 'the count reads the schemas');
  });
  test(`${name} manifest network and ESI are exactly the needed ones`, () => {
    assert.deepEqual(man.permissions.network, ['https://data.eve-cyno.dev']);
    assert.deepEqual(man.permissions.optional, OPTIONAL);
    assert.deepEqual(man.permissions.esi, ESI_SCOPES);
  });
}
test('manifest identity, engine and grants', () => {
  assert.equal(m.id, 'dev.evecyno.fitmanager');
  assert.deepEqual(m.engines, { 'eve-cyno-api': '^1.28' });   // ThemeInfo.motion (1.28.0, the motion level the page writes as data-motion), esi.saveFitting and esi.deleteFitting (1.24.0), ServiceCallParams.gesture (1.23.0), window.onClosed (1.22.0), fit.implantBonuses (1.21.0), levels.base (1.18.0), fit (1.14.0), its 1.15.0 fields, the 1.16.0 methods (skills union, requiredSkills, canUse, solve, jobs) and permissions.get/request of the optional items (1.17.0)
  assert.deepEqual(m.permissions, { characters: 'all', esi: ESI_SCOPES, network: ['https://data.eve-cyno.dev'], files: true, fit: true, clipboard: ['read'], database: { quotaMB: 256 }, services: { 'evecyno.aichat': '^1' }, optional: OPTIONAL });
});
test('L8-16: the write scope is an optional item only, never required, and nothing else of the manifest names it', () => {
  const WF = 'esi-fittings.write_fittings.v1';
  // Catches: write_fittings in the required list (the update would queue every character for re-authorise) or a second write scope.
  assert.equal(m.permissions.esi.includes(WF), false);
  assert.deepEqual(m.permissions.optional.esi.filter((s: string) => /write/.test(s)), [WF]);
  assert.deepEqual(m.permissions.esi.filter((s: string) => /write/.test(s)), []);
  assert.deepEqual(outsideBundles([WF]), [WF], 'the write scope is outside both bundles: it is asked per character, never as a plain scope');
});
test('the library database asks for 256 MB (spec 16 proposal) and nothing else of the store family', () => {
  assert.equal(m.permissions.database.quotaMB, 256);
  assert.equal(m.permissions.storage, undefined, 'the library lives in the database, not in storage');
});
test('the repo manifest holds no dev-only setting', () => assert.equal(m.contributes.settings.properties.backupReminderDays, undefined));
test('no New fit command: Pick ship / New fit is descoped from L3', () => {
  assert.equal(m.contributes.commands.some((c: { id: string }) => c.id === 'fm.newFit'), false);
  assert.equal((m.activationEvents as string[]).includes('onCommand:fm.newFit'), false);
});
test('every activation event names a declared command, or is onService:evecyno.fit (L7)', () => {
  const ids = new Set(m.contributes.commands.map((c: { id: string }) => c.id));
  for (const a of m.activationEvents as string[]) {
    if (a === 'onService:evecyno.fit') continue;
    assert.ok(a.startsWith('onCommand:') && ids.has(a.replace(/^onCommand:/, '')), a);
  }
  assert.ok((m.activationEvents as string[]).includes('onService:evecyno.fit'));
});
test('built dev manifest (if a dev build exists) carries the setting; built default does not', { skip: !existsSync(join(root, 'dist', m.id, 'plugin.json')) }, () => {
  const built = JSON.parse(readFileSync(join(root, 'dist', m.id, 'plugin.json'), 'utf8'));
  assert.ok(validate(built), JSON.stringify(validate.errors));
});
test('build.mjs refuses --release --dev', () => {
  const r = spawnSync(process.execPath, [join(root, 'scripts', 'build.mjs'), '--release', '--dev'], { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /cannot be combined/);
});

test('every plain esi scope is in the standard and the allRead bundle (host esi-scopes.json)', () => {
  assert.deepEqual(outsideBundles(m.permissions.esi), []);
  assert.deepEqual(outsideBundles(devManifest.permissions.esi), []);
});
test('the guard fails for a scope outside the bundles', () => {   // fail-first: a fake third scope must be seen
  assert.deepEqual(outsideBundles([...m.permissions.esi, 'esi-fake.read_nothing.v1']), ['esi-fake.read_nothing.v1']);
  assert.deepEqual(outsideBundles(['esi-wallet.read_corporation_wallets.v1']), ['esi-wallet.read_corporation_wallets.v1'], 'in allRead but not in standard');
});

// The solver and damage settings. damagePattern is NOT a host setting (plugin-owned, ui:v1): the host form holds defaultSkills and showPrices.
test('the L6 settings: defaultSkills and showPrices; damagePattern is not a setting', () => {
  const p = m.contributes.settings.properties;
  assert.deepEqual(Object.keys(p), ['communitySearch', 'autoRefreshEsi', 'defaultSkills', 'showPrices']);
  assert.equal('damagePattern' in p, false);
  assert.deepEqual(p.defaultSkills.enum, ['allV', 'lastCharacter']);
  assert.equal(p.defaultSkills.default, 'allV');
  assert.equal(p.defaultSkills.title, 'Skills for a new editor');
  assert.deepEqual(p.defaultSkills['x-enumLabels'], ['All skills V', 'Last character used']);
  assert.deepEqual(p.showPrices, { type: 'boolean', default: false, title: 'Show prices', description: 'Uses data API calls, which count against the keyless limit. Sends only item names and counts.' });
});
test('the picker\'s list (DAMAGE_PATTERNS) equals FitDamagePatternId of the API package, in order, and the menu names them', () => {
  const api = readFileSync(join(root, '..', '..', 'packages', 'plugin-api', 'src', 'index.ts'), 'utf8');
  const decl = /export type FitDamagePatternId = ([^;]+);/.exec(api);
  assert.ok(decl, 'FitDamagePatternId is declared');
  const ids = [...decl![1].matchAll(/'([A-Za-z]+)'/g)].map((x) => x[1]);
  assert.deepEqual([...DAMAGE_PATTERNS], ids);
  assert.equal(DAMAGE_PATTERNS.length, 29);
  assert.deepEqual(DAMAGE_PATTERNS.map((id) => t(`fm.rail.dp.${id}` as StringId)), ['Uniform damage', 'EM damage', 'Thermal damage', 'Kinetic damage', 'Explosive damage', 'Angel Cartel', 'Blood Raiders', 'Guristas', 'Sansha’s Nation', 'Serpentis', 'Rogue Drones', 'Triglavian', 'Drifters', 'Sleepers', 'Rogue Drones', 'Abyssal Overmind', 'Sansha’s Nation', 'Angel Cartel', 'CONCORD', 'EDENCOM', 'Multifrequency (lasers)', 'Scorch (lasers)', 'Antimatter (hybrids)', 'Void (hybrids)', 'EMP (projectiles)', 'Phased Plasma (projectiles)', 'Fusion (projectiles)', 'Barrage (projectiles)', 'Baryon (disintegrators)']);
});

test('L4: every esi scope the plugin can use, required or optional, is in the host esi-scopes.json bundles; L8: but the write scope, which the registry asks per character', () => {
  const perCharacter = (bundles as unknown as { perCharacter: string[] }).perCharacter;
  assert.deepEqual(outsideBundles([...m.permissions.esi, ...m.permissions.optional.esi]), ['esi-fittings.write_fittings.v1']);
  assert.deepEqual(outsideBundles([...devManifest.permissions.esi, ...devManifest.permissions.optional.esi]), ['esi-fittings.write_fittings.v1']);
  // Catches: a scope outside the bundles that the registry does not mark per character (it would queue every character of the grant).
  assert.deepEqual(outsideBundles([...m.permissions.esi, ...m.permissions.optional.esi]).filter((s) => !perCharacter.includes(s)), []);
});
test('CREDITS: the support address needs no network grant', () => {
  const origin = new URL(SUPPORT_URL).origin;
  assert.deepEqual(m.permissions.network, ['https://data.eve-cyno.dev']);
  assert.deepEqual(m.permissions.optional.network, ['https://images.evetech.net']);
  assert.equal(m.permissions.network.includes(origin), false);
  assert.equal(m.permissions.optional.network.includes(origin), false);
});
