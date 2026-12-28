import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { S44 } from '../src/strings.js';

// build/test/ -> the plugin root
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const m = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'));
// One positive list and one never list, word for word in the Assets switches, the Data dialog and the host's consent
// label of evecyno.industry (the line AI Chat's permission prompt shows). Every field the Industry tools answer is named in AI_SHARED; nothing else is.
const AI_SHARED = 'project names and revisions, step names, plan targets, plan totals worked out as if nothing were in stock and without the system cost index, '
  + 'build or supply for each step and who made each choice (you, the default or Assist), the ME and TE the plan uses (plan input), '
  + 'the per-run material and time factors with their structure and rig terms, the facility kind (structure or NPC), stage and job progress counts, '
  + 'finish hours, how many proposals are pending, and how many steps an Assist run places and how many whole hours sooner or later it finishes';
// shareCorp: corporation jobs can reach AI Chat only inside the stage job progress counts.
const AI_CORP = 'With AI Chat it shares no corporation data beyond the job progress counts and the Assist finish change, which may include corporation jobs.';
const AI_NEVER = 'the items or quantities you hold, which blueprints you own, job rows, characters, locations, skills or slots';

test('identity, API range, icon', () => {
  assert.equal(m.id, 'dev.evecyno.assets');
  // ^1.17 `permissions.optional` and `permissions.get/request`, `characters.open` with reauth are API 1.17.0 (a manifest with optional items must ask for 1.17.0 or more).
  // Before that it was ^1.13: the attested service ctx, stream save, db backup and restore are API 1.13.0; the `db` namespace itself arrived in 1.12.0.
  assert.equal(m.engines['eve-cyno-api'], '^1.28'); // motion level on ThemeInfo, API 1.28.0)
  assert.equal(m.icon, 'box');
  assert.equal(m.main, 'main.html');
});
test('no network, services, ai, account or notifications (the provider of assets.owned needs no permissions.services)', () => {
  for (const k of ['network', 'services', 'ai', 'account', 'notifications', 'windows', 'logs', 'gameEvents', 'clipboard', 'hotkeys', 'overlays']) assert.equal(m.permissions[k], undefined, k);
});
test('database quota, data packs, files, characters', () => {
  assert.deepEqual(m.permissions.database, { quotaMB: 1024 });
  assert.deepEqual(m.permissions.data, ['sde.types', 'sde.universe', 'market.hubs']);
  assert.equal(m.permissions.files, true);
  assert.equal(m.permissions.characters, 'all');
});
test('exactly the six personal scopes', () => {
  assert.deepEqual([...m.permissions.esi].sort(), [
    'esi-assets.read_assets.v1', 'esi-contracts.read_character_contracts.v1', 'esi-industry.read_character_jobs.v1',
    'esi-markets.read_character_orders.v1', 'esi-universe.read_structures.v1', 'esi-wallet.read_character_wallet.v1',
  ]);
});
// The six corporation-role scopes of the corporation data, and the two blueprint scopes: the character's (group blueprint details) and the corporation's
// (a seventh scope of corporation data). Optional: a character that does not grant them is read as a personal one still.
const BLUEPRINT_SCOPES = ['esi-characters.read_blueprints.v1', 'esi-corporations.read_blueprints.v1'];
// Structure markets, the scope of a structure's market book, asked per character (the user adds a structure).
const STRUCTURE_MARKETS = 'esi-markets.structure_markets.v1';
const CORP_SCOPES = [
  'esi-assets.read_corporation_assets.v1', 'esi-characters.read_corporation_roles.v1', 'esi-corporations.read_divisions.v1',
  'esi-industry.read_corporation_jobs.v1', 'esi-markets.read_corporation_orders.v1', 'esi-wallet.read_corporation_wallets.v1',
];
const OPTIONAL = [...CORP_SCOPES, ...BLUEPRINT_SCOPES, STRUCTURE_MARKETS].sort();
test('M3/M4: the optional scopes are listed in the host board order (roles, assets, divisions, orders, jobs, wallets, then the board m4-4 rows: your blueprints, corporation blueprints, markets in structures): the prompt and the Characters line keep the manifest order', () => {
  assert.deepEqual([...m.permissions.optional.esi], [
    'esi-characters.read_corporation_roles.v1', 'esi-assets.read_corporation_assets.v1', 'esi-corporations.read_divisions.v1',
    'esi-markets.read_corporation_orders.v1', 'esi-industry.read_corporation_jobs.v1', 'esi-wallet.read_corporation_wallets.v1',
    'esi-characters.read_blueprints.v1', 'esi-corporations.read_blueprints.v1', 'esi-markets.structure_markets.v1',
  ]);
});
test('M3/M4: exactly the six corporation scopes, the two blueprint scopes and structure_markets are optional, none of them required, nothing else optional', () => {
  assert.deepEqual(Object.keys(m.permissions.optional), ['esi']);
  assert.deepEqual([...m.permissions.optional.esi].sort(), OPTIONAL);
  for (const s of OPTIONAL) assert.ok(!m.permissions.esi.includes(s), `${s} is not also required`);
});
test('M3/M4: each optional scope is one the host registry asks per character (host/src/schemas/esi-scopes.json perCharacter), and a registered one', () => {
  const reg = JSON.parse(readFileSync(join(root, '..', '..', 'host', 'src', 'schemas', 'esi-scopes.json'), 'utf8')) as { perCharacter: string[]; registered: string[]; perCharacterGroups: Record<string, string> };
  for (const s of OPTIONAL) {
    assert.ok(reg.perCharacter.includes(s), `${s} is in perCharacter`);
    assert.ok(reg.registered.includes(s), `${s} is registered`);
  }
  assert.equal(reg.perCharacterGroups['esi-characters.read_blueprints.v1'], 'blueprint details');
  assert.equal(reg.perCharacterGroups['esi-corporations.read_blueprints.v1'], 'corporation data');
  assert.equal(reg.perCharacterGroups[STRUCTURE_MARKETS], 'structure markets');
});
test('M3: the optional part needs permissions.characters other than none, and no optional network, clipboard or notifications', () => {
  assert.notEqual(m.permissions.characters, 'none');
  for (const k of ['network', 'clipboard', 'notifications']) assert.equal(m.permissions.optional[k], undefined, k);
});
test('background and suspendUnderPressure', () => {
  assert.equal(m.background, true);
  assert.equal(m.suspendUnderPressure, true);
});
test('three provided interfaces: assets.owned 1.0.0 with status, owned, worth; assets.stock 1.1.0 with stockAt, places; assets.industry 1.1.0 with blueprints, jobs (K2.7 additive minor)', () => {
  assert.equal(m.contributes.services.length, 3);
  const s = m.contributes.services[0];
  assert.equal(s.id, 'assets.owned');
  assert.equal(s.version, '1.0.0');
  assert.deepEqual(Object.keys(s.methods).sort(), ['owned', 'status', 'worth']);
  const st = m.contributes.services[1];
  assert.equal(st.id, 'assets.stock');
  assert.equal(st.version, '1.1.0');
  // 1.1.0 is additive: asOfByOwner is an optional result field; the 1.0.0 required set is unchanged.
  assert.deepEqual(st.methods.stockAt.result.required, ['asOf', 'rows']);
  assert.ok('asOfByOwner' in st.methods.stockAt.result.properties);
  assert.deepEqual(Object.keys(st.methods).sort(), ['places', 'stockAt']);
  assert.deepEqual(st.methods.stockAt.params.required, ['typeIds']);
  const ind = m.contributes.services[2];
  assert.equal(ind.id, 'assets.industry');
  assert.equal(ind.version, '1.1.0');
  const jobRow = ind.methods.jobs.result.properties.rows.items;
  assert.ok('installerId' in jobRow.properties);
  assert.equal(jobRow.required.includes('installerId'), false);
  assert.deepEqual(Object.keys(ind.methods).sort(), ['blueprints', 'jobs']);
  assert.equal(ind.methods.blueprints.params.required, undefined);
  assert.equal(ind.methods.jobs.params.required, undefined);
});
test('commands sync-now and sync-report, tile action, status item', () => {
  assert.deepEqual(m.contributes.commands.map((c: { id: string }) => c.id), ['sync-now', 'sync-report']);
  assert.equal(m.contributes.commands[1].title, 'Assets: save sync report');
  assert.equal(m.contributes.tile.action.command, 'sync-now');
  assert.deepEqual(m.contributes.statusItems.map((c: { id: string }) => c.id), ['sync']);
});
test('the nine settings with ranges and defaults; the hourly window is not offered until value history ships (M2): no setting without a visible effect', () => {
  const p = m.contributes.settings.properties;
  assert.deepEqual(Object.keys(p).sort(), ['priceStaleHours', 'searchOnEnter', 'shareCorp', 'shareIndustry', 'shareOwned', 'shareStock', 'startView', 'syncPaused', 'timeBasis']);
  assert.equal(p.syncPaused.default, false);
  assert.deepEqual([p.priceStaleHours.minimum, p.priceStaleHours.maximum, p.priceStaleHours.default], [2, 72, 6]);
  assert.equal(p.searchOnEnter.default, false);
  assert.deepEqual(p.startView.enum, ['last', 'items', 'tree', 'worth']);
  assert.equal(p.startView.default, 'last');
  assert.equal(p.hourlyDays, undefined);
  assert.deepEqual(p.timeBasis.enum, ['local', 'utc']);
  assert.equal(p.timeBasis.default, 'local');
  assert.equal(p.shareOwned.default, true);
  // Sharing switches (board desktop-host-settings-assets-sharing, Artifact 1796373428-9260): stock and industry on, corporation data off.
  assert.equal(p.shareStock.default, true);
  assert.equal(p.shareIndustry.default, true);
  assert.equal(p.shareCorp.default, false);
  for (const k of ['shareOwned', 'shareStock', 'shareIndustry', 'shareCorp']) assert.equal(p[k].type, 'boolean', k);
  assert.deepEqual([p.shareStock.title, p.shareIndustry.title, p.shareCorp.title], ['Share stock at places with Industry', 'Share blueprints and jobs with Industry', 'Share corporation data with Industry']);
  // Both Industry switches name what reaches AI Chat (AI_SHARED, every field
  // the Industry tools answer) and what never does (AI_NEVER), word for word as the host's consent label of evecyno.industry (test below).
  const AI_SHARE = `With AI Chat it shares only the plan: ${AI_SHARED}. It never shares ${AI_NEVER}.`;
  assert.equal(p.shareStock.description, `Industry can see item quantities at every place. It asks only for the places you tick in its wizard. ${AI_SHARE}`);
  for (const k of ['shareStock', 'shareIndustry']) {
    const d = p[k].description as string;
    for (const w of ['project names and revisions, step names', 'targets', 'without the system cost index', 'build or supply', 'who made each choice', '(plan input)', 'material and time factors', 'structure and rig terms', 'facility kind', 'progress counts', 'finish hours', 'proposals are pending', 'Assist run', 'sooner or later']) assert.ok(d.includes(w), `${k} names ${w}`);
    for (const w of ['quantities you hold', 'which blueprints you own', 'job rows', 'characters', 'locations', 'skills', 'slots']) assert.ok(d.includes(w), `${k} never list: ${w}`);
    assert.ok(!/total cost|such as|fee/.test(d), `${k} lists, it does not give examples, and names no fee (fees tell where a job runs)`);
  }
  assert.ok(p.shareStock.description.includes('every place') && p.shareStock.description.includes('only for the places you tick'));
  // The Data dialog stock line (strings.ts S44 share.lines.stock) says the same as the setting.
  assert.equal(S44.share.lines.stock.text, p.shareStock.description);
  assert.equal(p.shareIndustry.description, `Industry sees your blueprints (ME, TE, runs) and your industry jobs, so it can tick off steps. ${AI_SHARE}`);
  // Both Industry switches say what Industry may tell AI Chat; the Data dialog says the same.
  assert.equal(S44.share.lines.industry.text, p.shareIndustry.description);
  assert.equal(m.description, "Everything your characters own: where it is and what it is worth. Item lists stay on this computer; AI Chat gets only Industry's plans, never what you hold.");
  assert.equal(p.shareCorp.description, `Industry also sees your corporation's hangars, blueprints and jobs that Assets reads with your roles. The roles each one needs: Director for hangars and blueprints, Factory Manager for jobs. ${AI_CORP}`);
  assert.equal(S44.share.lines.corp.text, `Industry also sees your corporation's hangars, blueprints and jobs. Assets reads them with your roles: Director for hangars and blueprints, Factory Manager for jobs. It stays off until you turn it on yourself. ${AI_CORP}`);
});
test('the consent label of evecyno.industry carries the same two lists as the Industry switches and the Data dialog', () => {
  const labels = JSON.parse(readFileSync(join(root, '..', '..', 'host', 'src', 'schemas', 'service-labels.json'), 'utf8')) as Record<string, string>;
  const label = labels['evecyno.industry@dev.evecyno.industry']!;
  assert.equal(label, `This plugin can ask {provider} about your industry plans, and only this: ${AI_SHARED}. {provider} never tells it ${AI_NEVER}. {provider} sends the answers to your AI provider.`);
  assert.ok(!/[0-9]/.test(label) && !/fee/.test(label));
  for (const t of [m.contributes.settings.properties.shareStock.description, m.contributes.settings.properties.shareIndustry.description, S44.share.lines.stock.text, S44.share.lines.industry.text]) {
    assert.ok((t as string).includes(`only the plan: ${AI_SHARED}. It never shares ${AI_NEVER}.`), t as string);
    assert.ok(!/[0-9]/.test(t as string), `no digits: ${t as string}`);
  }
  for (const t of [m.contributes.settings.properties.shareCorp.description, S44.share.lines.corp.text]) assert.ok(!/[0-9]/.test(t as string) && (t as string).endsWith(AI_CORP));
});
test('plugin version follows the app version (host/package.json; scripts/set-version.mjs writes both)', () => {
  assert.equal(m.version, JSON.parse(readFileSync(join(root, '..', '..', 'host', 'package.json'), 'utf8')).version);
});
test('name passes the host-name guard', () => { assert.ok(!/eve.?cyno/i.test(m.name)); assert.equal(m.author, undefined); });
