import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CORP_KINDS, canRead, chooseReader, corpState, corporationsOf, divisionLabel, enabledMembers, failover, hangarFlag, isEnabled, isNpcCorporation, mayRead,
  readableKinds, type CorpMember,
} from '../src/logic/corp.js';
import { flagLabel } from '../src/logic/flags.js';

// The corporation reader rules. Ids are invented (fixtures/corp.ts range).
const CORP = 9_990_000_001;
const m = (charId: number, o: Partial<CorpMember> = {}): CorpMember => ({
  charId, corporationId: CORP, roles: ['Director'], rolesState: 'ok', isReader: false, ...o,
});
const ORDER = [9_990_000_903, 9_990_000_901, 9_990_000_902, 9_990_000_904];

test('roles: Director reads every kind, the others only their own (D6, any one)', () => {
  assert.deepEqual(readableKinds(['Director']), [...CORP_KINDS]);
  assert.deepEqual(readableKinds(['Accountant']), ['orders', 'wallets']);
  assert.deepEqual(readableKinds(['Trader']), ['orders']);
  assert.deepEqual(readableKinds(['Junior_Accountant']), ['wallets']);
  assert.deepEqual(readableKinds(['Factory_Manager']), ['jobs']);
  assert.deepEqual(readableKinds(['Station_Manager']), []);
  assert.deepEqual(readableKinds([]), []);
  assert.equal(canRead(null, 'assets'), false);
  assert.equal(canRead(undefined, 'assets'), false);
});

test('enabled: the roles kind answered, the corporation is known and is not an NPC one', () => {
  assert.equal(isEnabled(m(1)), true);
  assert.equal(isEnabled(m(1, { rolesState: 'scope_missing' })), false);
  assert.equal(isEnabled(m(1, { rolesState: 'never' })), false);
  assert.equal(isEnabled(m(1, { rolesState: 'reauth' })), false);
  assert.equal(isEnabled(m(1, { roles: null })), false);
  assert.equal(isEnabled(m(1, { corporationId: null })), false);
  assert.equal(isEnabled(m(1, { corporationId: 1_000_044 })), false);
});

test('D7: NPC corporations are 1,000,000 to 1,999,999 and are never offered', () => {
  assert.equal(isNpcCorporation(999_999), false);
  assert.equal(isNpcCorporation(1_000_000), true);
  assert.equal(isNpcCorporation(1_999_999), true);
  assert.equal(isNpcCorporation(2_000_000), false);
  assert.deepEqual(corporationsOf([m(9_990_000_901, { corporationId: 1_000_044 }), m(9_990_000_902), m(9_990_000_903, { corporationId: null }), m(9_990_000_904, { corporationId: 9_990_000_002 })], ORDER), [CORP, 9_990_000_002]);
});

test('U30: the reader is the first enabled character in list order when none is stored', () => {
  assert.equal(chooseReader([m(9_990_000_901), m(9_990_000_902), m(9_990_000_903)], ORDER), 9_990_000_903);
  assert.equal(chooseReader([m(9_990_000_901), m(9_990_000_902)], ORDER), 9_990_000_901);
  assert.equal(chooseReader([m(9_990_000_901, { rolesState: 'scope_missing' }), m(9_990_000_902)], ORDER), 9_990_000_902);
  assert.equal(chooseReader([m(9_990_000_901, { rolesState: 'scope_missing' })], ORDER), null);
  assert.equal(chooseReader([], ORDER), null);
});

test('U30: the stored reader stays while it is enabled, whatever the list order', () => {
  assert.equal(chooseReader([m(9_990_000_901), m(9_990_000_902, { isReader: true }), m(9_990_000_903)], ORDER), 9_990_000_902);
  // not enabled any more: the choice starts again
  assert.equal(chooseReader([m(9_990_000_901), m(9_990_000_902, { isReader: true, rolesState: 'scope_missing' }), m(9_990_000_903)], ORDER), 9_990_000_903);
});

test('U30: a character that can read nothing is passed over while another can (decision of T4.1)', () => {
  assert.equal(chooseReader([m(9_990_000_903, { roles: [] }), m(9_990_000_901), m(9_990_000_902)], ORDER), 9_990_000_901);
  assert.equal(chooseReader([m(9_990_000_903, { roles: [], isReader: true }), m(9_990_000_902)], ORDER), 9_990_000_902, 'a stored reader without roles is replaced');
  assert.equal(chooseReader([m(9_990_000_903, { roles: [] }), m(9_990_000_901, { roles: [] })], ORDER), 9_990_000_903, 'nobody can read: the first enabled one');
});

test('U30: failover after a 403 takes the next standby that holds the role, else nobody', () => {
  const members = [m(9_990_000_901, { isReader: true }), m(9_990_000_902), m(9_990_000_903, { roles: [] })];
  assert.equal(failover(members, ORDER, 9_990_000_901, 'assets'), 9_990_000_902);
  assert.equal(failover(members, ORDER, 9_990_000_901, 'assets', new Set([9_990_000_902])), null, 'the standby was refused the kind itself');
  assert.equal(failover([m(9_990_000_901, { isReader: true }), m(9_990_000_903, { roles: [] })], ORDER, 9_990_000_901, 'assets'), null, 'no standby holds the role');
  assert.equal(failover([m(9_990_000_901, { isReader: true }), m(9_990_000_902, { roles: ['Accountant'] })], ORDER, 9_990_000_901, 'assets'), null, 'the role is for another kind');
  assert.equal(failover([m(9_990_000_901, { isReader: true }), m(9_990_000_902, { roles: ['Accountant'] })], ORDER, 9_990_000_901, 'orders'), 9_990_000_902);
  assert.equal(failover([m(9_990_000_901, { isReader: true }), m(9_990_000_902, { rolesState: 'scope_missing' })], ORDER, 9_990_000_901, 'assets'), null, 'a standby must be enabled');
  // list order decides between two standbys
  assert.equal(failover([m(9_990_000_901, { isReader: true }), m(9_990_000_902), m(9_990_000_903)], ORDER, 9_990_000_901, 'assets'), 9_990_000_903);
});

test('U31: no call when the roles say no_role (mayRead)', () => {
  const members = [m(9_990_000_901, { roles: ['Accountant'] }), m(9_990_000_902, { roles: [] }), m(9_990_000_903, { roles: null, rolesState: 'never' })];
  assert.equal(mayRead(members, 9_990_000_901, 'orders'), true);
  assert.equal(mayRead(members, 9_990_000_901, 'wallets'), true);
  assert.equal(mayRead(members, 9_990_000_901, 'assets'), false);
  assert.equal(mayRead(members, 9_990_000_901, 'jobs'), false);
  assert.equal(mayRead(members, 9_990_000_902, 'orders'), false);
  assert.equal(mayRead(members, 9_990_000_903, 'orders'), false, 'roles not known yet: no call');
  assert.equal(mayRead(members, 4242, 'orders'), false, 'unknown character');
});

test('D8: the S22 state of a corporation', () => {
  assert.deepEqual(corpState([m(9_990_000_901), m(9_990_000_902)], ORDER), { kind: 'read', reader: 9_990_000_901, standby: [9_990_000_902] });
  assert.deepEqual(corpState([m(9_990_000_901, { roles: [] }), m(9_990_000_902, { roles: ['Factory_Manager'] })], ORDER), { kind: 'read', reader: 9_990_000_902, standby: [9_990_000_901] });
  assert.deepEqual(corpState([m(9_990_000_901, { roles: [] }), m(9_990_000_902, { roles: ['Station_Manager'] })], ORDER), { kind: 'needs_director', standby: [9_990_000_901, 9_990_000_902] });
  assert.deepEqual(corpState([m(9_990_000_901, { rolesState: 'scope_missing' }), m(9_990_000_902, { rolesState: 'never', roles: null })], ORDER), { kind: 'off', standby: [] });
  assert.deepEqual(corpState([], ORDER), { kind: 'off', standby: [] });
});

test('enabledMembers keeps the host order, unknown ids last', () => {
  assert.deepEqual(enabledMembers([m(9_990_000_902), m(5), m(9_990_000_903), m(9_990_000_901, { rolesState: 'error' })], ORDER).map((x) => x.charId), [9_990_000_903, 9_990_000_902, 5]);
});

test('U32: division names, with the Division <n> fallback', () => {
  assert.equal(divisionLabel('Main hangar', 1), 'Main hangar');
  assert.equal(divisionLabel('  Ammo ', 2), 'Ammo');
  assert.equal(divisionLabel(undefined, 3), 'Division 3');
  assert.equal(divisionLabel(null, 4), 'Division 4');
  assert.equal(divisionLabel('', 5), 'Division 5');
  assert.equal(divisionLabel('   ', 6), 'Division 6');
  // the hangar flag label goes through the same rule
  assert.equal(flagLabel('CorpSAG3', new Map([[3, '']])), 'Division 3');
  assert.equal(flagLabel('CorpSAG1', new Map([[1, 'Main hangar']])), 'Main hangar');
  assert.equal(flagLabel('CorpSAG7'), 'Division 7');
});

test('the hangar chain: OfficeFolder, CorpSAG1-7, else the raw flag (spec 6.11)', () => {
  assert.deepEqual(hangarFlag('OfficeFolder'), { kind: 'office' });
  assert.deepEqual(hangarFlag('CorpSAG1'), { kind: 'division', division: 1 });
  assert.deepEqual(hangarFlag('CorpSAG7'), { kind: 'division', division: 7 });
  assert.deepEqual(hangarFlag('CorpSAG8'), { kind: 'other', flag: 'CorpSAG8' });
  assert.deepEqual(hangarFlag('Hangar'), { kind: 'other', flag: 'Hangar' });
});
