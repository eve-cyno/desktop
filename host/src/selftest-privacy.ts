// Node-only self-test of the Privacy rows: node dist/selftest-privacy.js. The rows are pure; the vault names and the clipboard state are injected.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { emptyGranted } from './grants';
import type { Granted, GrantRecord } from './grants';
import type { ManifestV1, PermissionsV1 } from './manifest';
import { privacyPlugin } from './privacy';
import type { PrivacyInput, PrivacyRow } from './privacy';
import { selftest } from './selfcheck';

const suite = selftest('privacy');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

const SC = 'esi-skills.read_skills.v1';
const manifest = (permissions: PermissionsV1, background = false): Pick<ManifestV1, 'permissions' | 'background' | 'version'> => ({ version: '1.0.0', permissions, ...(background ? { background: true } : {}) });
const record = (g: Partial<Granted>, over: Partial<GrantRecord> = {}): GrantRecord => ({ pluginId: 'acme.demo', version: '1.0.0', granted: { ...emptyGranted(), ...g }, decidedAt: '2026-01-01T00:00:00Z', ...over });
const NAMES = new Map([[1, 'Kara Vex'], [2, 'Dren Holt'], [3, 'Ilse Marr']]);
const input = (m: PrivacyInput['manifest'], rec: GrantRecord | undefined, over: Partial<PrivacyInput> = {}): PrivacyInput => ({
  id: 'acme.demo', name: 'Demo', colorClass: 'c-demo', manifest: m, record: rec, characterName: id => NAMES.get(id), characterCount: 3, clipboard: { enabled: false, paused: false }, ...over,
});
const kinds = (i: PrivacyInput) => privacyPlugin(i).rows.map(r => r.kind).join();
// Optional permissions: the seam (the manifest's `optional` key is read through a cast)
const mo2 = (permissions: PermissionsV1, optional: Record<string, unknown>): PrivacyInput['manifest'] => ({ version: '1.0.0', permissions: { ...permissions, optional } as PermissionsV1 });
const REQ_H = 'https://req.example', IM_H = 'https://images.evetech.net';

// PRV-rows-declared-only: a row exists only for what the manifest declares, in the fixed order
{
  const everything = manifest({ characters: 'all', esi: [SC], network: ['https://data.example'], ai: true, logs: ['gamelogs', 'chatlogs'], clipboard: ['read'] }, true);
  const g = { characters: 'all' as const, esi: [SC], network: ['https://data.example'], logs: ['gamelogs', 'chatlogs'], clipboard: ['read'], flags: { ...emptyGranted().flags, ai: true } };
  check('PRV-rows-order', kinds(input(everything, record(g, { background: true }), { builtIn: true })) === 'characters,esi,network,ai,gamelogs,chatlogs,clipboard,background');
  const noLogs = manifest({ characters: 'selected', esi: [SC] });
  check('PRV-rows-declared-only', kinds(input(noLogs, record({ characters: 'selected', selected: [1], esi: [SC] }))) === 'characters,esi' && privacyPlugin(input(noLogs, undefined)).rows.every(r => r.kind !== 'gamelogs'));
  check('PRV-rows-none-declared', privacyPlugin(input(manifest({}), record({}))).rows.length === 0 && privacyPlugin(input(manifest({}), record({}))).canEdit === false);
  check('PRV-rows-only-chat', kinds(input(manifest({ characters: 'all', logs: ['chatlogs'] }), undefined)) === 'characters,chatlogs');
  const p = privacyPlugin(input(noLogs, record({ characters: 'selected', selected: [1], esi: [SC] })));
  check('PRV-plugin-identity', p.id === 'acme.demo' && p.name === 'Demo' && p.colorClass === 'c-demo');
  check('PRV-labels', JSON.stringify(privacyPlugin(input(everything, record(g), { builtIn: true })).rows.map(r => r.label)) === '["Characters","Permissions","Hosts","AI","Game logs","Chat logs","Clipboard","Background"]');
}

// Decided 2026-11-06: no Chat logs row for a non-built-in plugin that can send data out; a built-in one keeps it
{
  const out = manifest({ logs: ['gamelogs', 'chatlogs'], network: ['https://a.example'] });
  const g = { logs: ['gamelogs'], network: ['https://a.example'] };
  check('PRV-no-chat-row-when-out', kinds(input(out, record(g))) === 'network,gamelogs' && kinds(input(out, undefined)) === 'network,gamelogs');
  check('PRV-chat-row-builtin-out', kinds(input(out, record({ ...g, logs: ['gamelogs', 'chatlogs'] }), { builtIn: true })) === 'network,gamelogs,chatlogs');
  check('PRV-chat-row-no-way-out', kinds(input(manifest({ logs: ['chatlogs'] }), undefined)) === 'chatlogs');
}

// Decided 2026-11-20: the registry's first-party verdict (the install record) draws the Chat logs row of a plugin that can
// send data out, as the built-in rule does; without it (default and false) the chat-channel rule holds. Settings > Privacy passes the verdict of each plugin into its input.
{
  const out = manifest({ logs: ['gamelogs', 'chatlogs'], network: ['https://a.example'] });
  const g = { logs: ['gamelogs', 'chatlogs'], network: ['https://a.example'] };
  check('PRV-chat-row-first-party', kinds(input(out, record(g), { firstPartyExempt: true })) === 'network,gamelogs,chatlogs' &&
    kinds(input(out, undefined, { firstPartyExempt: true })) === 'network,gamelogs,chatlogs' && kinds(input(out, record(g), { firstPartyExempt: false })) === 'network,gamelogs' &&
    kinds(input(out, record(g))) === 'network,gamelogs');
  const row = privacyPlugin(input(out, record(g), { firstPartyExempt: true })).rows.find(r => r.kind === 'chatlogs');
  check('PRV-chat-row-first-party-revocable: the row is granted and offers Revoke', row?.state === 'granted' && row.revocable === true, JSON.stringify(row));
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'hostui', 'settings-privacy.ts'), 'utf8');
  check('PRV-first-party-wired: Settings > Privacy reads the verdict of each plugin from its own dep, next to the built-in one',
    src.includes('builtIn: d.builtIn?.(id) === true, firstPartyExempt: d.firstPartyExempt?.(id) === true,') && /firstPartyExempt\?: \(id: string\) => boolean;/.test(src));
}

// PRV-states: granted, not granted (a denied escalation) and revoked
{
  const m = manifest({ characters: 'all', esi: [SC], network: ['https://data.example'] });
  const granted = privacyPlugin(input(m, record({ characters: 'all', esi: [SC], network: ['https://data.example'] })));
  check('PRV-states: granted', granted.rows.every(r => r.state === 'granted' && r.revocable) && granted.canEdit === false, JSON.stringify(granted.rows.map(r => r.state)));
  // a deniedVersion record: the earlier grant stands, the declared network is absent from it
  const denied = privacyPlugin(input(m, record({ characters: 'all', esi: [SC] }, { deniedVersion: '1.1.0' })));
  const net = denied.rows.find(r => r.kind === 'network')!;
  check('PRV-states: not granted', net.state === 'not_granted' && !net.revocable && !net.resets && net.values.join() === 'data.example' && denied.canEdit === true && denied.rows[0].state === 'granted', JSON.stringify(net));
  const never = privacyPlugin(input(m, undefined));
  check('PRV-states: no record is not granted everywhere', never.rows.every(r => r.state === 'not_granted' && !r.revocable) && never.canEdit === true);
  const rev = privacyPlugin(input(m, record({ characters: 'all', esi: [] , network: ['https://data.example']}, { revoked: ['esi'] })));
  const esi = rev.rows.find(r => r.kind === 'esi')!;
  check('PRV-states: revoked', esi.state === 'revoked' && !esi.revocable && esi.values.length === 1 && rev.canEdit === true && rev.rows.find(r => r.kind === 'network')!.state === 'granted', JSON.stringify(esi));
  // Characters is the only row whose revoke resets
  check('PRV-states: only Characters resets', granted.rows.filter(r => r.resets).map(r => r.kind).join() === 'characters');
  check('PRV-states: a revoked Characters row no longer resets', !privacyPlugin(input(m, record({ esi: [SC] }, { revoked: ['characters'] }))).rows[0].resets);
  const bgM = manifest({}, true);
  check('PRV-states: background granted, revoked, legacy',
    privacyPlugin(input(bgM, record({}, { background: true }))).rows[0].state === 'granted'
    && privacyPlugin(input(bgM, record({}, { background: false, revoked: ['background'] }))).rows[0].state === 'revoked'
    && privacyPlugin(input(bgM, record({}))).rows[0].state === 'granted' /* a record from an older build, same version */
    && privacyPlugin(input(bgM, record({}, { version: '0.9.0' }))).rows[0].state === 'not_granted');
}

// PRV-names: "All <n>" for every character, the names for selected ones
{
  const m = manifest({ characters: 'all' });
  const all = privacyPlugin(input(m, record({ characters: 'all' }), { characterCount: 5 })).rows[0];
  check('PRV-names: all', all.values.join() === 'All 5' && !all.values.join().includes('Kara'), all.values.join());
  const sel = privacyPlugin(input(manifest({ characters: 'selected' }), record({ characters: 'selected', selected: [2, 1] }))).rows[0];
  check('PRV-names: selected', sel.values.join() === 'Dren Holt,Kara Vex', sel.values.join());
  const ordered = privacyPlugin(input(manifest({ characters: 'selected' }), record({ characters: 'selected', selected: [2, 1] }), { characterOrder: [1, 2] })).rows[0];
  check('PRV-names: selected follow the user order', ordered.values.join() === 'Kara Vex,Dren Holt', ordered.values.join());
  const gone = privacyPlugin(input(manifest({ characters: 'selected' }), record({ characters: 'selected', selected: [9, 3] }))).rows[0];
  check('PRV-names: a character that is gone is not listed', gone.values.join() === 'Ilse Marr');
  const none = privacyPlugin(input(m, record({}, { revoked: ['characters'] }))).rows[0];
  check('PRV-names: revoked has no names', none.values.length === 0 && none.state === 'revoked');
}

// PRV-clipboard: off, on, paused, and absent without the grant
{
  const m = manifest({ clipboard: ['read'] });
  const row = (rec: GrantRecord | undefined, clipboard: { enabled: boolean; paused: boolean }) => privacyPlugin(input(m, rec, { clipboard })).rows[0];
  const g = record({ clipboard: ['read'] });
  check('PRV-clipboard: off', row(g, { enabled: false, paused: false }).watch === 'off' && row(g, { enabled: false, paused: true }).watch === 'off');
  check('PRV-clipboard: on', row(g, { enabled: true, paused: false }).watch === 'on');
  check('PRV-clipboard: paused', row(g, { enabled: true, paused: true }).watch === 'paused');
  const no = row(record({}), { enabled: true, paused: false });
  check('PRV-clipboard: absent without the grant', no.kind === 'clipboard' && no.state === 'not_granted' && no.watch === undefined && row(undefined, { enabled: true, paused: false }).watch === undefined);
  const on = row(g, { enabled: true, paused: false });
  check('PRV-clipboard: never revocable, never resets', !on.revocable && !on.resets && on.state === 'granted' && on.label === 'Clipboard');
}

// PRV-needs-characters: while Characters is revoked the esi and log namespaces are absent, so those rows neither read granted nor offer Revoke
{
  const m = manifest({ characters: 'all', esi: [SC], network: ['https://data.example'], logs: ['gamelogs', 'chatlogs'] });
  const p = privacyPlugin(input(m, record({ characters: 'none', esi: [SC], network: ['https://data.example'], logs: ['gamelogs'] }, { revoked: ['characters', 'chatlogs'] }), { builtIn: true }));
  const row = (k: string) => p.rows.find(r => r.kind === k)!;
  check('PRV-needs-characters: scopes and a granted log row are inactive, not revocable', row('esi').state === 'granted' && row('esi').needsCharacters === true && !row('esi').revocable
    && row('gamelogs').needsCharacters === true && !row('gamelogs').revocable, JSON.stringify(p.rows));
  check('PRV-needs-characters: hosts, a revoked log row and Characters itself are not marked', row('network').needsCharacters === undefined && row('network').revocable && row('chatlogs').state === 'revoked' && row('chatlogs').needsCharacters === undefined
    && row('characters').state === 'revoked' && row('characters').needsCharacters === undefined);
  const back = privacyPlugin(input(m, record({ characters: 'all', esi: [SC], network: ['https://data.example'], logs: ['gamelogs', 'chatlogs'] }), { builtIn: true }));
  check('PRV-needs-characters: nothing is marked while Characters is granted', back.rows.every(r => r.needsCharacters === undefined));
}

// PRV-gameevents (API 1.2.0): a row after Chat logs, with the families as labels; it is input for every character, so Characters never idles it
{
  const m = manifest({ gameEvents: ['combat', 'mining', 'notice'] });
  const p = privacyPlugin(input(m, record({ gameEvents: ['combat', 'mining'] })));
  const row = p.rows.find(r => r.kind === 'gameEvents')!;
  check('PRV-gameevents-row', row.label === 'Game events' && row.values.join() === 'Combat,Mining' && row.state === 'granted' && row.revocable && row.needsCharacters === undefined && !row.resets, JSON.stringify(row));
  const withChars = manifest({ characters: 'all', logs: ['gamelogs', 'chatlogs'], gameEvents: ['ewar', 'notice'] });
  check('PRV-gameevents-order', kinds(input(withChars, undefined)) === 'characters,gamelogs,chatlogs,gameEvents' &&
    privacyPlugin(input(withChars, undefined)).rows.find(r => r.kind === 'gameEvents')!.values.join() === 'EWAR,Jumps and docking');
  const rowWithCharactersRevoked = privacyPlugin(input(withChars, record({ characters: 'none', logs: ['gamelogs'], gameEvents: ['ewar'] }, { revoked: ['characters'] }))).rows.find(r => r.kind === 'gameEvents')!;
  check('PRV-gameevents-not-idle-without-characters', rowWithCharactersRevoked.state === 'granted' && rowWithCharactersRevoked.revocable && rowWithCharactersRevoked.needsCharacters === undefined, JSON.stringify(rowWithCharactersRevoked));
  const revoked = privacyPlugin(input(m, record({}, { revoked: ['gameEvents'] }))).rows.find(r => r.kind === 'gameEvents')!;
  check('PRV-gameevents-revoked-and-undeclared', revoked.state === 'revoked' && !revoked.revocable && revoked.values.join() === 'Combat,Mining,Jumps and docking' &&
    privacyPlugin(input(manifest({}), record({}))).rows.every(r => r.kind !== 'gameEvents'));
}

// PRV-hosts: a host shows as its name, a scope with its label
{
  const m = manifest({ network: ['https://data.example:8443', 'https://b.example'], esi: [SC] });
  const p = privacyPlugin(input(m, record({ network: ['https://data.example:8443', 'https://b.example'], esi: [SC] })));
  check('PRV-values: hosts and scopes', p.rows.find(r => r.kind === 'network')!.values.join() === 'data.example:8443,b.example' && p.rows.find(r => r.kind === 'esi')!.values.join() === 'Read your skills' , JSON.stringify(p.rows.map(r => r.values)));
}

// PRV-chat: chat needs no character, so Characters revoked does not idle it; the row shows the picks
{
  const m = manifest({ characters: 'all', logs: ['chatlogs'] });
  const row = (rec: GrantRecord) => privacyPlugin(input(m, rec)).rows.find(r => r.kind === 'chatlogs')!;
  const idle = row(record({ characters: 'none', logs: ['chatlogs'] }, { revoked: ['characters'], chatChannels: ['Alpha Intel'] }));
  check('PRV-chat-not-idle', idle.state === 'granted' && idle.needsCharacters === undefined && idle.revocable);
  check('PRV-chat-picks', idle.values.join() === 'Alpha Intel' && row(record({ characters: 'all', logs: ['chatlogs'] })).values.length === 0);
  check('PRV-chat-picks-only-while-granted', row(record({ characters: 'all' }, { revoked: ['chatlogs'], chatChannels: ['Alpha Intel'] })).values.length === 0);
}

// PRV-database: the Database row's numbers come from file sizes and the granted quota; 90 % or more is "near"; no database, no field
{
  const m = manifest({ characters: 'all' });
  const MB = 1024 * 1024;
  const db = (usedBytes: number, quotaMB: number) => privacyPlugin(input(m, record({ characters: 'all' }), { database: { usedBytes, quotaMB } })).database;
  check('PRV-database: 12 MB of 256 MB is plain', JSON.stringify(db(12 * MB, 256)) === JSON.stringify({ usedMB: 12, quotaMB: 256, near: false }), JSON.stringify(db(12 * MB, 256)));
  check('PRV-database: empty is 0 MB', JSON.stringify(db(0, 256)) === JSON.stringify({ usedMB: 0, quotaMB: 256, near: false }));
  check('PRV-database: 231 MB of 256 MB is near (90 % or more), 230 MB is not', db(231 * MB, 256)?.near === true && db(230 * MB, 256)?.near === false && db(256 * MB, 256)?.near === true, JSON.stringify([db(231 * MB, 256), db(230 * MB, 256)]));
  check('PRV-database: MB are rounded', db(1.6 * MB, 8)?.usedMB === 2 && db(100 * 1024, 8)?.usedMB === 0);
  check('PRV-database: absent without a granted database', privacyPlugin(input(m, record({ characters: 'all' }))).database === undefined && db(5 * MB, 0) === undefined);
  check('PRV-database: no row of its own and no Revoke', !privacyPlugin(input(m, record({ characters: 'all' }), { database: { usedBytes: 1, quotaMB: 8 } })).rows.some(r => String(r.kind) === 'database'));
}

// Optional permissions: one row per optional item after the row of its kind; the kind rows hold the required items only 
{
  const REQ = 'https://req.example', IM1 = 'https://images.evetech.net', IM2 = 'https://render.example';
  const m = mo2({ network: [REQ] }, { esi: [SC], network: [IM1, IM2] });
  const rec = record({ network: [REQ, IM1], esi: [SC] }, { declined: { network: [IM2] } });
  const p = privacyPlugin(input(m, rec));
  const opt = p.rows.filter(r => r.optional !== undefined);
  check('PRV-opt-rows: one row per optional item after its kind (the scope kind has no required row, hosts keep the required one first)',
    p.rows.map(r => `${r.kind}${r.optional ? '*' : ''}`).join() === 'esi*,network,network*,network*', JSON.stringify(p.rows.map(r => [r.kind, r.optional?.key])));
  const [esi, net1, net2] = opt;
  check('PRV-opt-rows-items: the key, the label of its kind, the item as value, granted or declined, never revocable', esi.optional?.key === `esi:${SC}` && esi.label === 'Permissions' && esi.values.join() === 'Read your skills' && esi.state === 'granted' && !esi.revocable && !esi.resets &&
    net1.optional?.key === `network:${IM1}` && net1.label === 'Hosts' && net1.values.join() === 'images.evetech.net' && net1.state === 'granted' && !net1.revocable &&
    net2.optional?.key === `network:${IM2}` && net2.values.join() === 'render.example' && net2.state === 'declined' && !net2.revocable, JSON.stringify(opt));
  const required = p.rows.find(r => r.kind === 'network' && r.optional === undefined)!;
  check('PRV-opt-rows-required-only: the Hosts row lists and judges the required origins only', required.values.join() === 'req.example' && required.state === 'granted' && required.revocable);
  const undecided = privacyPlugin(input(m, record({ network: [REQ] }))).rows.filter(r => r.optional !== undefined);
  check('PRV-opt-rows-undecided: an item neither granted nor declined is not granted', undecided.every(r => r.state === 'not_granted'), JSON.stringify(undecided.map(r => r.state)));
  check('PRV-opt-rows-no-record: no record, every optional item is not granted', privacyPlugin(input(m, undefined)).rows.filter(r => r.optional !== undefined).every(r => r.state === 'not_granted'));
  const revokedHosts = privacyPlugin(input(m, record({ network: [IM1], esi: [SC] }, { revoked: ['network'] })));
  const rr = revokedHosts.rows.find(r => r.kind === 'network' && r.optional === undefined)!;
  check('PRV-opt-rows-revoked-required-keeps-item: a revoked required row still names its host; the optional row beside it keeps its own state', rr.state === 'revoked' && rr.values.join() === 'req.example' &&
    revokedHosts.rows.find(r => r.optional?.key === `network:${IM1}`)?.state === 'granted');
  check('PRV-opt-rows-without-optional-unchanged: a manifest with no optional items has no optional row', privacyPlugin(input(manifest({ network: [REQ] }), record({ network: [REQ] }))).rows.every(r => r.optional === undefined));
}
{
  const m = { version: '1.0.0', permissions: { optional: { notifications: true } } } as unknown as PrivacyInput['manifest'];
  const on = privacyPlugin(input(m, record({ flags: { ...emptyGranted().flags, notifications: true } }))).rows;
  const off = privacyPlugin(input(m, record({}, { declined: { notifications: true } }))).rows;
  check('PRV-opt-notifications: an optional Notifications row (no required notifications row exists), granted or declined', on.length === 1 && on[0].kind === 'notifications' && on[0].label === 'Notifications' && on[0].optional?.key === 'notifications' && on[0].state === 'granted' && on[0].values.join() === 'Show notifications' &&
    off.length === 1 && off[0].state === 'declined' && !off[0].revocable, JSON.stringify([on, off]));
  const req = privacyPlugin(input({ version: '1.0.0', permissions: { notifications: true } }, record({ flags: { ...emptyGranted().flags, notifications: true } }))).rows;
  check('PRV-opt-notifications-required-has-no-row: required notifications still has no Privacy row', req.length === 0);
}
{
  const m = { version: '1.0.0', permissions: { optional: { clipboard: ['read'] } } } as unknown as PrivacyInput['manifest'];
  const row = (rec: GrantRecord | undefined, clipboard: { enabled: boolean; paused: boolean }) => privacyPlugin(input(m, rec, { clipboard })).rows;
  const declined = row(record({}, { declined: { clipboard: ['read'] } }), { enabled: true, paused: false });
  check('PRV-opt-clipboard: declined is one row, no watch row', declined.length === 1 && declined[0].kind === 'clipboard' && declined[0].optional?.key === 'clipboard:read' && declined[0].state === 'declined' && declined[0].watch === undefined && declined[0].label === 'Clipboard', JSON.stringify(declined));
  const granted = row(record({ clipboard: ['read'] }), { enabled: false, paused: false });
  check('PRV-opt-clipboard-granted: the permission row, then the watch row (watch only when granted)', granted.length === 2 && granted[0].optional?.key === 'clipboard:read' && granted[0].state === 'granted' && granted[0].watch === undefined && !granted[0].revocable &&
    granted[1].kind === 'clipboard' && granted[1].optional === undefined && granted[1].watch === 'off' && granted[1].state === 'granted' && !granted[1].revocable, JSON.stringify(granted));
  check('PRV-opt-clipboard-watch-states', row(record({ clipboard: ['read'] }), { enabled: true, paused: false })[1].watch === 'on' && row(record({ clipboard: ['read'] }), { enabled: true, paused: true })[1].watch === 'paused');
  const required = privacyPlugin(input(manifest({ clipboard: ['read'] }), record({ clipboard: ['read'] }))).rows;
  check('PRV-opt-clipboard-required-unchanged: a required clipboard is the one row with the watch', required.length === 1 && required[0].watch === 'off' && required[0].optional === undefined);
}
// The localNetwork row: after network, its label and words; http origins keep their scheme
{
  const HTTP = 'http://192.168.1.20:8080', TLS = 'https://api.example';
  const m = mo2({ network: [HTTP, TLS] }, { localNetwork: true, notifications: true });
  const flags = (localNetwork: boolean) => ({ ...emptyGranted().flags, notifications: true, localNetwork });
  // notifications is optional here: only an optional Notifications has a row
  const p = privacyPlugin(input(m, record({ network: [HTTP, TLS], flags: flags(false) }, { declined: { localNetwork: true } })));
  check('PRV-lan-row-order: the row follows the hosts row and precedes notifications', p.rows.map(r => r.kind).join() === 'network,localNetwork,notifications', JSON.stringify(p.rows.map(r => r.kind)));
  const lan = p.rows.find(r => r.kind === 'localNetwork');
  check('PRV-lan-row: label, words, key, declined and never revocable', lan?.label === 'Local network' && lan.values.join() === 'Allow access to this computer and your local network' && lan.optional?.key === 'localNetwork' && lan.state === 'declined' && !lan.revocable, JSON.stringify(lan));
  check('PRV-lan-http-hosts: the hosts row shows http:// and keeps the https host bare', p.rows.find(r => r.kind === 'network')?.values.join() === `${HTTP},api.example`, JSON.stringify(p.rows.find(r => r.kind === 'network')?.values));
  const on = privacyPlugin(input(m, record({ network: [HTTP, TLS], flags: flags(true) }))).rows.find(r => r.kind === 'localNetwork');
  check('PRV-lan-row-granted', on?.state === 'granted', JSON.stringify(on));
}

// PRV-opt-needs-characters: an optional scope row goes dim with Characters revoked, like a required one, granted or off (an item that is off cannot be turned on while no character can use it)
{
  const m = mo2({ characters: 'all' }, { esi: [SC] });
  const on = privacyPlugin(input(m, record({ characters: 'none', esi: [SC] }, { revoked: ['characters'] }))).rows.find(r => r.optional !== undefined)!;
  const off = privacyPlugin(input(m, record({ characters: 'none' }, { revoked: ['characters'], declined: { esi: [SC] } }))).rows.find(r => r.optional !== undefined)!;
  const back = privacyPlugin(input(m, record({ characters: 'all', esi: [SC] }))).rows.find(r => r.optional !== undefined)!;
  check('PRV-opt-needs-characters: granted optional scope with Characters revoked is not in use; a declined one is idle too (its switch cannot turn it on); the unrevoked case is not marked', on.needsCharacters === true && on.state === 'granted' && !on.revocable &&
    off.needsCharacters === true && off.state === 'declined' && back.needsCharacters === undefined, JSON.stringify([on, off, back]));
}
// PRV-opt-canedit: a declined optional row is the user's choice, not something to review; an undecided one and a required gap still are
{
  const m = mo2({ network: [REQ_H] }, { network: [IM_H] });
  const declined = privacyPlugin(input(m, record({ network: [REQ_H] }, { declined: { network: [IM_H] } })));
  check('PRV-opt-canedit: only a declined optional row leaves nothing to edit', declined.canEdit === false, JSON.stringify(declined.rows.map(r => r.state)));
  check('PRV-opt-canedit-required-gap: a required row not granted still can be edited', privacyPlugin(input(m, record({}, { declined: { network: [IM_H] } }))).canEdit === true);
  check('PRV-opt-canedit-undecided: an optional item neither granted nor declined can be edited', privacyPlugin(input(m, record({ network: [REQ_H] }))).canEdit === true);
  check('PRV-opt-canedit-granted: granted optional and required: nothing to edit', privacyPlugin(input(m, record({ network: [REQ_H, IM_H] }))).canEdit === false);
}
// PRV-services: the Services row (Fit manager). Allowed: "Services", the provider's name, Revoke
// (no reset). Revoked (this Revoke, or a Deny in a bundled plugin's update): "Revoked by you" with Allow, no values. A service held with no provider (granted while no
// provider was installed) gives the plugin nothing: it holds no service, so it has no row (grants.ts holdsKind), like a record without one and no record.
{
  const m = manifest({ characters: 'all', network: [REQ_H], services: { 'acme.svc': '^1' } });
  const svc = { 'acme.svc': { range: '^1', provider: 'acme.provider' } };
  const NAMES_P = new Map([['acme.provider', 'Echo Box'], ['acme.provider2', 'Second Box']]);
  const named: Partial<PrivacyInput> = { pluginName: id => NAMES_P.get(id) };
  const revoked = privacyPlugin(input(m, record({ characters: 'all', network: [REQ_H] }, { revoked: ['services'] }), named));
  const row = revoked.rows.find(r => r.kind === 'services');
  check('PRV-services-revoked-row: a revoked service has a row after Hosts, "Services", revoked, Allow (not revocable), no values; Edit permissions offers it',
    kinds(input(m, record({ characters: 'all', network: [REQ_H] }, { revoked: ['services'] }))) === 'characters,network,services' && row?.label === 'Services' && row.state === 'revoked'
      && !row.revocable && !row.resets && row.values.length === 0 && revoked.canEdit === true, JSON.stringify(row));
  const granted = privacyPlugin(input(m, record({ characters: 'all', network: [REQ_H], services: svc }), named));
  const grow = granted.rows.find(r => r.kind === 'services');
  check('PRV-services-granted-row: an allowed service has a row after Hosts, "Services", granted, revocable (Revoke), no reset, the provider\'s name; nothing to edit',
    kinds(input(m, record({ characters: 'all', network: [REQ_H], services: svc }), named)) === 'characters,network,services' && grow?.label === 'Services' && grow.state === 'granted'
      && grow.revocable && !grow.resets && JSON.stringify(grow.values) === '["Echo Box"]' && granted.canEdit === false, JSON.stringify(grow));
  // Two interfaces of one provider name it once; two providers are both named, in the grant's order; a provider the registry no longer knows is named by its id.
  const two = { 'acme.svc': { range: '^1', provider: 'acme.provider' }, 'acme.more': { range: '^1', provider: 'acme.provider' }, 'acme.third': { range: '^1', provider: 'acme.provider2' } };
  const m3 = manifest({ services: { 'acme.svc': '^1', 'acme.more': '^1', 'acme.third': '^1' } });
  const values = (services: Granted['services'], over: Partial<PrivacyInput> = named) => JSON.stringify(privacyPlugin(input(m3, record({ services }), over)).rows.find(r => r.kind === 'services')?.values);
  check('PRV-services-granted-names: one name per provider, in the grant\'s order; an unknown provider by its id; no resolver: the ids',
    values(two) === '["Echo Box","Second Box"]' && values({ 'acme.svc': { range: '^1', provider: 'acme.gone' } }) === '["acme.gone"]' && values(two, {}) === '["acme.provider","acme.provider2"]', values(two));
  // A grant whose services all have no provider holds none: no row. One with a provider beside one without: the row names the provider only.
  check('PRV-services-null-provider: a service granted with no provider holds nothing (no row); beside one with a provider, only that provider is named',
    kinds(input(m3, record({ services: { 'acme.svc': { range: '^1', provider: null } } }), named)) === ''
      && values({ 'acme.svc': { range: '^1', provider: null }, 'acme.third': { range: '^1', provider: 'acme.provider2' } }) === '["Second Box"]');
  check('PRV-services-no-row-otherwise: a record without a service, a denied version and no record give no Services row',
    kinds(input(m, record({ characters: 'all', network: [REQ_H] }))) === 'characters,network'
      && kinds(input(m, record({ characters: 'all', network: [REQ_H] }, { deniedVersion: '1.1.0' }))) === 'characters,network' && kinds(input(m, undefined)) === 'characters,network');
  // The inverse of PRV-services-never-revocable: an allowed service offers Revoke; a revoked one Allow; in no other state is there a Services row.
  const states: [string, GrantRecord | undefined, PrivacyRow['state'] | 'none', boolean][] = [
    ['granted', record({ characters: 'all', network: [REQ_H], services: svc }), 'granted', true],
    ['revoked', record({ characters: 'all', network: [REQ_H] }, { revoked: ['services'] }), 'revoked', false],
    ['all revoked', record({}, { revoked: ['characters', 'network', 'services'] }), 'revoked', false],
    ['denied version', record({ services: svc }, { deniedVersion: '1.1.0' }), 'granted', true],
    ['no provider', record({ services: { 'acme.svc': { range: '^1', provider: null } } }), 'none', false],
    ['no record', undefined, 'none', false],
  ];
  const wrong = states.filter(([, rec, state, rev]) => { const r = privacyPlugin(input(m, rec, named)).rows.find(x => x.kind === 'services'); return state === 'none' ? r !== undefined : r?.state !== state || r.revocable !== rev; }).map(([n]) => n);
  check('PRV-services-revocable: an allowed service is revocable (Revoke), a revoked one offers Allow, a service with no provider and no record have no row', wrong.length === 0, wrong.join());
}

suite.end();
