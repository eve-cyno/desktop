// Node-only self-test of the characters data layer: node dist/selftest-characters.js
// The view model, the UI prefs file, the pure chip fitting, the round controller (add, re-authorisation chain, cancel) and the host
// calls, all over a real VaultService on the scripted FakeCynod (the same path a test-build `startProduct({ vaultCall })` takes).
// Fake clock and timers, temp files, no Electron. Names are the fake pilots of nameguard.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import esiScopes from './schemas/esi-scopes.json';
import { FakeCynod } from './hostapi/fakecynod';
import { GroupsStore } from './groups';
import { HostUiServer } from './hostui/server';
import type { IpcEvt } from './hostui/server';
import { OVERVIEW_WINDOW, emitToCharacterPages, registerCharacters } from './hostui/characters';
import { installNameGuard } from './nameguard';
import { VaultService, vaultGrants } from './vaultservice';
import type { GrantView } from './vaultservice';
import { OnboardingStore, decideFirstRun, onboardingEnabled } from './onboarding';
import { PromptQueue, groupCharacters } from './prompts';
import { CharactersModel, GROUPS_NOTE, presenceView } from './characters/model';
import { collapsedText, fitChips } from './characters/fit.gen';
import { CharactersUiPrefs } from './characters/uiprefs';
import { CharacterOrder, byOrder, idsByOrder } from './characters/order';
import { RoundController, outcomeOf, reauthReason } from './characters/rounds';
import type { RoundState } from './characters/rounds';
import { ReauthAsks } from './characters/reauthasks';
import type { NameView } from './presencenames';
import type { PresenceRaw } from './presencesnap';
import type { CharactersView, HostReply, RoundOutcome, WindowId } from '../shared/hostui';
import { selftest } from './selfcheck';

const nameLeaks = installNameGuard();
const suite = selftest('characters');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const tick = () => new Promise<void>(r => setImmediate(r));
const settle = async () => { for (let i = 0; i < 12; i++) await tick(); };

const std = esiScopes.standard as string[];
const char = (id: number, name: string, scopes: string[] = std, needsReauth = false) =>
  ({ id, name, scopes, addedAt: '2026-01-01T00:00:00Z', refreshedAt: '2026-02-03T04:05:06Z', ...(needsReauth ? { needsReauth: true } : {}) });
const NAMES = ['Pilot One', 'Pilot Two', 'Pilot Three', 'Pilot Four', 'Pilot Five', 'Pilot Six', 'Pilot Seven', 'Pilot Eight', 'Pilot Nine', 'Pilot Ten', 'Pilot Eleven', 'Pilot Twelve'];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'characters-'));
let n = 0;
const fresh = (name: string) => {
  const d = path.join(dir, `case${++n}`);
  fs.mkdirSync(d, { recursive: true });
  return path.join(d, name);
};

/** A clock and timers that only move when the test says so. */
class Clock {
  t = 1_000_000;
  private timers: { id: number; at: number; fn: () => void }[] = [];
  private seq = 0;
  readonly timersApi = {
    set: (fn: () => void, ms: number): unknown => { const id = ++this.seq; this.timers.push({ id, at: this.t + ms, fn }); return id; },
    clear: (id: unknown): void => { this.timers = this.timers.filter(x => x.id !== id); },
  };
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      const next = this.timers.filter(x => x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.timers = this.timers.filter(x => x !== next);
      this.t = next.at;
      next.fn();
    }
    this.t = end;
  }
}

const noNames: NameView = { system: () => undefined, type: () => undefined, station: () => undefined };
const sysNames: NameView = { system: id => (id === 30000142 ? { name: 'Jita', regionName: 'The Forge', security: 0.95 } : undefined), type: id => (id === 587 ? 'Rifter' : id === 3300 ? 'Gunnery' : undefined), station: () => undefined };

/** A presence service stand-in: the model reads raw/stale/state and tells it to refresh. */
class FakePresence {
  data = new Map<number, Partial<PresenceRaw>>();
  stalled = new Set<string>();
  st: 'ok' | 'paused' | 'unavailable' = 'ok';
  refreshed: (number | undefined)[] = [];
  raw(id: number): PresenceRaw { return { notShared: [], reauth: false, ...(this.data.get(id) ?? {}) }; }
  stale(id: number, k: string): boolean { return this.stalled.has(`${id}:${k}`); }
  state(): 'ok' | 'paused' | 'unavailable' { return this.st; }
  until: number | null = null;
  pauseEnd(): number | null { return this.until; }
  refresh(id?: number): void { this.refreshed.push(id); }
}

type Opts = { grants?: () => GrantView[]; chars?: ReturnType<typeof char>[]; groupsFile?: string; prefsFile?: string; orderFile?: string; names?: NameView; open?: (u: string) => Promise<void>; sleep?: boolean; portraits?: { get(id: number): Promise<string | null>; forget?(id: number): void } };
async function build(o: Opts = {}) {
  const fake = new FakeCynod();
  fake.vaultFull = o.chars ?? [];
  const clock = new Clock();
  const sleepHook = { fn: (_t: number) => {} };
  const opened: string[] = [];
  const vault = new VaultService({
    call: (m, p) => fake.call(m, p), clientId: 'cid', port: 47811, file: fresh('vault-queue.json'), now: () => clock.t,
    sleep: async ms => { clock.t += ms; sleepHook.fn(clock.t); },
    open: o.open ?? (async u => { opened.push(u); }), grants: o.grants ?? (() => []),
  });
  await vault.init();
  const groups = new GroupsStore(o.groupsFile ?? fresh('groups.json'));
  const prefs = new CharactersUiPrefs(o.prefsFile ?? fresh('characters-ui.json'));
  const orderFile = o.orderFile ?? fresh('character-order.json');
  const order = new CharacterOrder(orderFile);
  const presence = new FakePresence();
  const emits: CharactersView[] = [];
  const logs: string[] = [];
  const model = new CharactersModel({
    vault, groups, presence, names: o.names ?? noNames, prefs, order, pluginName: id => `Plugin ${id}`, now: () => clock.t, timers: clock.timersApi,
    emit: v => emits.push(v), log: s => logs.push(s), portraits: o.portraits,
  });
  const states: RoundState[] = [];
  const rounds = new RoundController({ vault, emit: s => states.push(s), log: s => logs.push(s) });
  return { fake, vault, groups, prefs, order, orderFile, presence, model, rounds, clock, emits, logs, states, opened, sleepHook };
}

async function main(): Promise<void> {
  // ---- CH-portrait-in-view -------------------------------------------------------------------------------------------
  {
    const asked: number[] = [];
    const png = 'data:image/png;base64,AA==';
    const a = await build({ chars: [char(11, NAMES[0]), char(12, NAMES[1])], portraits: { get: async id => { asked.push(id); return id === 11 ? png : null; } } });
    let v = a.model.view();
    check('CH-portrait-in-view: the first view says loading (empty string) for everyone', v.characters.every(c => c.portrait === ''), JSON.stringify(v.characters.map(c => c.portrait)));
    await settle();
    a.clock.advance(250);
    v = a.model.view();
    check('CH-portrait-in-view: the portrait arrives as a data URL; a failure is null', v.characters.find(c => c.id === 11)?.portrait === png && v.characters.find(c => c.id === 12)?.portrait === null, JSON.stringify(v.characters.map(c => c.portrait)));
    check('CH-portrait-in-view: characters.changed fires once for both arrivals (coalesced)', a.emits.length === 1 && a.emits[0].characters.every(c => c.portrait !== ''), String(a.emits.length));
    a.model.view(); a.model.view();
    check('CH-portrait-in-view: each id is asked once however often the view is built', asked.length === 2, asked.join());
    const b = await build({ chars: [char(11, NAMES[0])] });
    check('CH-portrait-in-view: without a source the row has no portrait key', !('portrait' in b.model.view().characters[0]));
    check('CH-no-name-in-portrait-log: the log holds no character name', ![...a.logs].some(l => NAMES.some(n => l.includes(n))));
  }
  // ---- CH-portrait-forget: a character that leaves the vault loses its cached image file --------------------------------------------
  {
    const forgot: number[] = [];
    const a = await build({ chars: [char(11, NAMES[0]), char(12, NAMES[1])], portraits: { get: async (_id: number) => null, forget: id => { forgot.push(id); } } });
    a.model.view(); await settle();
    a.fake.vaultFull = [char(11, NAMES[0])]; await a.vault.init(); await settle();
    check('CH-portrait-forget: only the removed character is forgotten', forgot.join() === '12', forgot.join());
  }
  // ---- CM-virtual-group ----------------------------------------------------------------------------------------------
  {
    const a = await build({ chars: [char(11, NAMES[0]), char(12, NAMES[1]), char(13, NAMES[2])] });
    let v = a.model.view();
    check('CM-virtual-group: no groups gives one virtual Characters group with everyone',
      v.groups.length === 1 && v.groups[0].id === 'ungrouped' && v.groups[0].name === 'Characters' && v.groups[0].virtual && v.groups[0].characterIds.join() === '11,12,13' &&
      v.characters.every(c => c.groupId === 'ungrouped'));
    const g = a.groups.create('Miners');
    a.groups.setMembers(g.id, [12]);
    v = a.model.view();
    check('CM-virtual-group: with groups the ungrouped ones land in the last virtual group',
      v.groups.map(x => `${x.id}:${x.characterIds.join('+')}:${x.virtual}`).join() === `${g.id}:12:false,ungrouped:11+13:true` &&
      v.characters.find(c => c.id === 12)?.groupId === g.id && v.characters.find(c => c.id === 11)?.groupId === 'ungrouped');
    a.groups.setMembers(g.id, [11, 12, 13]);
    check('CM-virtual-group: no ungrouped character, no virtual group', a.model.view().groups.length === 1 && !a.model.view().groups[0].virtual);
    check('CM-virtual-group: no character at all, no group', (await build()).model.view().groups.length === 0);
    a.groups.setMembers(g.id, [11, 12, 13, 999]);
    check('CM-virtual-group: a group member that is not in the vault is left out', a.model.view().groups[0].characterIds.join() === '11,12,13');
  }

  // ---- CM-default-collapse -------------------------------------------------------------------------------------------
  {
    const groupsFile = fresh('groups.json'), prefsFile = fresh('characters-ui.json');
    const a = await build({ chars: [char(11, NAMES[0]), char(12, NAMES[1]), char(13, NAMES[2])], groupsFile, prefsFile });
    const g1 = a.groups.create('Miners'), g2 = a.groups.create('Scouts');
    a.groups.setMembers(g1.id, [11]); a.groups.setMembers(g2.id, [12]);
    let gs = a.model.view().groups;
    check('CM-default-collapse: the first group is expanded, the rest collapsed, for chips and overview',
      gs.map(g => `${g.chipsCollapsed ? 'c' : 'e'}${g.overviewCollapsed ? 'c' : 'e'}`).join() === 'ee,cc,cc', gs.map(g => `${g.chipsCollapsed}${g.overviewCollapsed}`).join());
    a.model.collapse(g2.id, 'chips', false);
    a.model.collapse(g1.id, 'overview', true);
    a.model.setMode('cards');
    const b = await build({ chars: [char(11, NAMES[0]), char(12, NAMES[1]), char(13, NAMES[2])], groupsFile, prefsFile });
    gs = b.model.view().groups;
    check('CM-default-collapse: the user\'s choices persist and reload',
      b.model.view().mode === 'cards' && !gs[1].chipsCollapsed && gs[1].overviewCollapsed && gs[0].chipsCollapsed === false && gs[0].overviewCollapsed === true && gs[2].chipsCollapsed,
      JSON.stringify(gs.map(g => [g.chipsCollapsed, g.overviewCollapsed])));
    a.groups.remove(g2.id);
    const saved = JSON.parse(fs.readFileSync(prefsFile, 'utf8')) as { chips: Record<string, boolean> };
    check('CM-default-collapse: a removed group\'s choice is forgotten', !(g2.id in saved.chips));
    let unknown = '';
    try { a.model.collapse('g99', 'chips', true); } catch (e) { unknown = (e as { code?: string }).code ?? ''; }
    check('CM-default-collapse: an unknown group is not_found', unknown === 'not_found');
    fs.writeFileSync(prefsFile, '{ not json');
    check('CM-default-collapse: a corrupt file starts from the defaults', new CharactersUiPrefs(prefsFile).mode() === 'rows');
  }

  // ---- CM-chips-overflow ---------------------------------------------------------------------------------------------
  {
    const groups = [{ id: 'g1', expanded: true, chipIds: [1, 2, 3] }, { id: 'g2', expanded: true, chipIds: [4, 5] }, { id: 'ungrouped', expanded: true, chipIds: [6] }];
    const w = { gap: 0, label: { g1: 10, g2: 10, ungrouped: 10 }, coll: { g1: 20, g2: 20, ungrouped: 20 }, chip: { 1: 30, 2: 30, 3: 30, 4: 30, 5: 30, 6: 30 }, more: 15 };
    const key = (r: ReturnType<typeof fitChips>) => r.groups.map(x => `${x.id}:${x.expanded ? 'e' : 'c'}${x.shown}/${x.more}`).join();
    // all expanded: 100 + 70 + 40 = 210
    check('CM-chips-overflow: everything fits', key(fitChips(groups, w, 210)) === 'g1:e3/0,g2:e2/0,ungrouped:e1/0', key(fitChips(groups, w, 210)));
    check('CM-chips-overflow: the last group collapses first', key(fitChips(groups, w, 200)) === 'g1:e3/0,g2:e2/0,ungrouped:c0/0', key(fitChips(groups, w, 200))); // 100 + 70 + 20
    check('CM-chips-overflow: then the one before it', key(fitChips(groups, w, 150)) === 'g1:e3/0,g2:c0/0,ungrouped:c0/0', key(fitChips(groups, w, 150))); // 100 + 20 + 20
    // the first group alone overflows: 10 + 30k + 15 + 40 collapsed others
    const cut = fitChips(groups, w, 115); // others 40 -> 75 for g1: label 10 + 1 chip 30 + more 15 = 55 fits, 2 chips = 85 does not
    check('CM-chips-overflow: one group alone overflowing shows the chips that fit and +n', key(cut) === 'g1:e1/2,g2:c0/0,ungrouped:c0/0', key(cut));
    check('CM-chips-overflow: no chip fits, the group collapses', key(fitChips(groups, w, 70)) === 'g1:c0/0,g2:c0/0,ungrouped:c0/0', key(fitChips(groups, w, 70)));
    check('CM-chips-overflow: no overflow is flagged when everything fits', !fitChips(groups, w, 210).overflow && !fitChips(groups, w, 115).overflow && !fitChips(groups, w, 150).overflow);
    // All collapsed and still too wide (many groups): the page shows "+N" for the groups that do not fit
    const many = Array.from({ length: 6 }, (_, i) => ({ id: `g${i + 1}`, expanded: i === 0, chipIds: [1] }));
    const mw = { gap: 0, label: Object.fromEntries(many.map(g => [g.id, 10])), coll: Object.fromEntries(many.map(g => [g.id, 20])), chip: { 1: 30 }, more: 15 };
    const wide = fitChips(many, mw, 70);
    check('CM-chips-overflow: collapsed groups alone overflowing are flagged with how many fit', wide.overflow && wide.groups.every(g => !g.expanded) && wide.fit === 2, JSON.stringify(wide));
    check('CM-chips-overflow: a collapsed group stays collapsed', key(fitChips([{ ...groups[0], expanded: false }, groups[1]], w, 1000)) === 'g1:c0/0,g2:e2/0');
    check('CM-chips-overflow: gaps count', key(fitChips([groups[1]], { ...w, gap: 5 }, 80)) === 'g2:e2/0' && key(fitChips([groups[1]], { ...w, gap: 5 }, 79)) === 'g2:e1/1', key(fitChips([groups[1]], { ...w, gap: 5 }, 79)));
  }

  // ---- CM-coll-text --------------------------------------------------------------------------------------------------
  {
    const off = collapsedText('Miners', [{ online: false }, { online: false }, { online: null }, { online: false }, { online: false }]);
    const on = collapsedText('Miners', [{ online: true }, { online: false }, { online: true }]);
    check('CM-coll-text: none online reads "Miners · 5 offline" and is not on', off.text === 'Miners · 5 offline' && !off.on, off.text);
    check('CM-coll-text: two online reads "Miners · 2 online" and is on', on.text === 'Miners · 2 online' && on.on, on.text);
  }

  // ---- CM-reauth-flag ------------------------------------------------------------------------------------------------
  {
    const a = await build({ chars: [char(11, NAMES[0]), char(12, NAMES[1], std, true), char(13, NAMES[2], std.slice(1))] });
    const rows = a.model.view().characters;
    check('CM-reauth-flag: nothing missing and no mark is no action', rows[0].needsReauth === false && rows[0].missing.length === 0);
    check('CM-reauth-flag: needsReauth sets the action', rows[1].needsReauth === true);
    check('CM-reauth-flag: a missing scope sets the action and names it in words', rows[2].needsReauth === true && rows[2].missing.length === 1 && !rows[2].missing[0].includes('esi-'), JSON.stringify(rows[2].missing));
    a.presence.data.set(11, { reauth: true });
    check('CM-reauth-flag: the presence service\'s dead-token mark sets it too', a.model.view().characters[0].needsReauth === true);
    check('CM-reauth-flag: scope count and initials', rows[0].scopeCount === std.length && rows[0].initials === 'PO');
  }

  // ---- CM-vault-view ---------------------------------------------------------------------------------------------------
  {
    const a = await build({ chars: [char(11, NAMES[0], std, true), char(12, NAMES[1])] });
    await a.vault.ensureScopes();
    let v = a.model.view();
    check('CM-vault-view: available, the bundle and the queue', v.vault.available && v.vault.reason === undefined && v.vault.bundle === 'standard' && v.vault.queue.pending === 1 && v.vault.queue.total === 1 && v.vault.queue.done === 0);
    a.vault.setState({ available: false, reason: 'keychain_unavailable' });
    v = a.model.view();
    check('CM-vault-view: a locked keychain hides the list and says why', !v.vault.available && v.vault.reason === 'keychain_unavailable' && v.characters.length === 0);
    a.vault.setState({ available: false, reason: 'sso_unavailable' });
    v = a.model.view();
    check('CM-vault-view: sso_unavailable keeps the list', v.vault.reason === 'sso_unavailable' && v.characters.length === 2);
    a.vault.setState({ available: false, reason: 'vault_corrupt' });
    check('CM-vault-view: vault_corrupt', a.model.view().vault.reason === 'vault_corrupt');
    a.vault.setState({ available: false, reason: 'something_new' });
    check('CM-vault-view: an unknown reason reads probing', a.model.view().vault.reason === 'probing');
  }

  // ---- CM-presence-view ------------------------------------------------------------------------------------------------
  {
    const now = Date.parse('2026-10-20T12:00:00Z');
    const at = now - 5_000;
    const raw: PresenceRaw = {
      notShared: ['wallet'], reauth: false,
      online: { v: { online: true, lastLogin: '2026-10-20T08:00:00Z' }, at },
      location: { v: { systemId: 30000142 }, at }, ship: { v: { typeId: 587 }, at },
      queue: { v: [{ skillId: 3300, level: 4, start: '2026-10-20T11:00:00Z', finish: '2026-10-20T13:00:00Z' }, { skillId: 3300, level: 5, start: '2026-10-20T13:00:00Z', finish: '2026-10-24T13:00:00Z' }], at },
    };
    const p = presenceView(raw, 'ok', () => false, sysNames, now);
    check('CM-presence-view: strings come formatted',
      p.state === 'ok' && p.asOf === at && p.online === true && p.onlineFor === '4 h online' && p.location === 'Jita, The Forge' && p.security === 'high-sec' && p.ship === 'Rifter' && p.shipWhere === 'in space' &&
      p.wallet === null && p.skill?.name === 'Gunnery IV' && p.skill.left === '1 h' && p.skill.meter === 0.5 && p.queue?.text === '4 d queue' && p.notShared.join() === 'wallet', JSON.stringify(p));
    check('CM-presence-view: stale, paused and unavailable states', presenceView(raw, 'ok', k => k === 'ship', sysNames, now).state === 'stale' && presenceView(raw, 'paused', () => false, sysNames, now).state === 'paused' &&
      presenceView(raw, 'unavailable', () => false, sysNames, now).state === 'unavailable');
    check('CM-paused-until: a paused view carries the end of the pause, an ok one none', presenceView(raw, 'paused', () => false, sysNames, now, now + 300_000).pausedUntil === now + 300_000
      && presenceView(raw, 'ok', () => false, sysNames, now, now + 300_000).pausedUntil === null && presenceView(raw, 'paused', () => false, sysNames, now).pausedUntil === null);
    { const a = await build({ chars: [char(11, NAMES[0])] }); await a.vault.init(); a.presence.st = 'paused'; a.presence.until = a.clock.t + 120_000;
      check('CM-paused-until: the model passes the service\'s pause end', a.model.view().characters[0].presence.pausedUntil === a.clock.t + 120_000 && a.presence.st === 'paused'); a.model.stop(); }
    const none = presenceView({ notShared: [], reauth: false }, 'ok', () => false, sysNames, now);
    check('CM-presence-view: nothing yet is loading with empty fields', none.state === 'loading' && none.asOf === null && none.location === null && none.wallet === null && none.skill === null && none.queue === null && none.online === null);
    check('CM-presence-view: nothing can arrive for a dead token', presenceView({ notShared: [], reauth: true }, 'ok', () => false, sysNames, now).state === 'ok');
    const off = presenceView({ notShared: [], reauth: false, online: { v: { online: false, lastLogout: '2026-10-20T10:00:00Z' }, at }, location: { v: { systemId: 30000142 }, at } }, 'ok', () => false, sysNames, now);
    check('CM-presence-view: offline reads last seen', off.online === false && off.onlineFor === null && off.lastSeen === '2 h ago' && off.location === 'Jita, The Forge, last seen 2 h ago', JSON.stringify(off));
    // A failed read with nothing to show is an error with its reason, never the loading form
    const failure = { code: 'status', status: 404, at: now - 1_000 };
    const err = presenceView({ notShared: [], reauth: false, failure }, 'ok', () => false, sysNames, now);
    check('CM-presence-error: nothing yet and a failed read is an error with the reason', err.state === 'error' && err.error === 'Could not read from ESI: not found (404). Retrying.' && err.location === null && err.online === null, JSON.stringify(err));
    const kept = presenceView({ ...raw, failure }, 'ok', k => k === 'ship', sysNames, now);
    const keptFresh = presenceView({ ...raw, failure }, 'ok', () => false, sysNames, now);
    check('CM-presence-error: values stay with the reason (stale once old)', kept.state === 'stale' && keptFresh.state === 'ok' && kept.location === 'Jita, The Forge' && kept.error === err.error && keptFresh.error === err.error);
    check('CM-presence-error: a dead token or nothing shared is no error', presenceView({ notShared: [], reauth: true, failure }, 'ok', () => false, sysNames, now).error === null
      && presenceView({ notShared: ['online', 'location', 'ship', 'wallet', 'queue'], reauth: false, failure }, 'ok', () => false, sysNames, now).state === 'ok');
    check('CM-presence-error: paused and unavailable win over the error state', presenceView({ notShared: [], reauth: false, failure }, 'paused', () => false, sysNames, now).state === 'paused'
      && presenceView({ notShared: [], reauth: false, failure }, 'unavailable', () => false, sysNames, now).state === 'unavailable');
    { const a = await build({ chars: [char(11, NAMES[0]), char(12, NAMES[1])] }); await a.vault.init();
      a.presence.data.set(11, { failure: { code: 'timeout', at: a.clock.t } });
      const rows = a.model.view().characters;
      check('CM-presence-error: the model passes the service\'s failure per character', rows[0].presence.state === 'error' && rows[0].presence.error === 'Could not read from ESI: no answer in time. Retrying.'
        && rows[1].presence.state === 'loading' && rows[1].presence.error === null, JSON.stringify(rows.map(r => [r.presence.state, r.presence.error]))); a.model.stop(); }
  }

  // ---- CM-coalesce-250 -------------------------------------------------------------------------------------------------
  {
    const a = await build({ chars: [char(11, NAMES[0])] });
    for (let i = 0; i < 10; i++) { a.model.changed(); a.clock.advance(10); }
    check('CM-coalesce-250: ten changes in 100 ms emit nothing yet', a.emits.length === 0);
    a.clock.advance(149);
    check('CM-coalesce-250: still nothing before 250 ms', a.emits.length === 0);
    a.clock.advance(1);
    check('CM-coalesce-250: one characters.changed after 250 ms', a.emits.length === 1 && a.emits[0].characters.length === 1);
    a.model.changed(); a.clock.advance(250);
    check('CM-coalesce-250: a change that changes nothing emits nothing', a.emits.length === 1);
    a.model.setMode('cards'); a.model.setMode('rows'); a.model.setMode('cards');
    a.clock.advance(250);
    check('CM-coalesce-250: real changes in one window emit once', a.emits.length === 2 && a.emits[1].mode === 'cards');
    a.model.focus(11);
    a.clock.advance(250);
    check('CM-focus: the focus reaches the next event once', a.emits.length === 3 && a.emits[2].focus === 11);
    a.model.changed(); a.model.setMode('rows'); a.clock.advance(250);
    check('CM-focus: and is gone after it', a.emits.length === 4 && a.emits[3].focus === undefined);
    let bad = '';
    try { a.model.focus(99); } catch (e) { bad = (e as { code?: string }).code ?? ''; }
    check('CM-focus: an unknown character is not_found', bad === 'not_found');
    // the vault list and the groups feed it too
    a.fake.vaultFull = [char(11, NAMES[0]), char(12, NAMES[1])];
    await a.vault.ensureScopes(); a.clock.advance(250);
    const g = a.groups.create('Miners'); a.clock.advance(250);
    check('CM-coalesce-250: the vault list and the groups feed it', a.emits.length === 6 && a.emits[4].characters.length === 2 && a.emits[5].groups.some(x => x.id === g.id), String(a.emits.length));
    a.model.stop();
    a.groups.create('More'); a.clock.advance(250);
    check('CM-coalesce-250: a stopped model emits no more', a.emits.length === 6);
  }

  // ---- CM-no-names-in-logs ---------------------------------------------------------------------------------------------
  {
    const a = await build({ chars: [char(90000011, NAMES[0], std, true), char(90000012, NAMES[1])] });
    await a.vault.ensureScopes();
    a.model.changed(); a.clock.advance(250);
    const r = await a.rounds.startReauth(90000011);
    a.fake.vaultFull = [char(90000011, NAMES[0]), char(90000012, NAMES[1])];
    a.fake.finishWait(r!.roundId, { character: char(90000011, NAMES[0]) }); await settle();
    a.vault.setState({ available: false, reason: 'keychain_unavailable' });
    check('CM-no-names-in-logs: the model and the rounds log counts and words only (real-sized ids)', a.logs.length >= 2 && a.logs.every(l => !/Pilot|\d{5,}/.test(l) && !l.includes('9000001')), a.logs.join(' | '));
    // A model update logs nothing; a state change does
    const before = a.logs.length;
    for (let i = 0; i < 5; i++) { a.model.setMode(i % 2 ? 'rows' : 'cards'); a.clock.advance(250); }
    check('CM-no-names-in-logs: view updates write no log line', a.logs.length === before, a.logs.slice(before).join(' | '));
    check('CM-no-names-in-logs: a vault state change does', a.logs.some(l => l.includes('keychain_unavailable')), a.logs.join(' | '));
  }

  // ---- RC-outcome ------------------------------------------------------------------------------------------------------
  {
    const o = (res: { code?: string; duplicate?: boolean; characterId?: number }, kind: 'add' | 'reauth' = 'add', name?: string): RoundOutcome => outcomeOf({ roundId: 'r', ...res }, kind, name);
    check('RC-outcome: success is added with the name', JSON.stringify(o({ characterId: 1 }, 'add', 'Pilot One')) === JSON.stringify({ roundId: 'r', result: 'added', name: 'Pilot One', detail: 'Added to EVE-Cyno.' }));
    check('RC-outcome: no code and duplicate is already', o({ duplicate: true, characterId: 1 }, 'add', 'Pilot One').result === 'already');
    check('RC-outcome: the table', [['skipped', 'skipped'], ['cancelled', 'skipped'], ['access_denied', 'denied'], ['timeout', 'timeout'], ['wrong_character', 'wrong_character'], ['keychain_unavailable', 'error'], ['whatever', 'error']]
      .every(([code, res]) => o({ code }).result === res && o({ code }).code === code && o({ code }).detail.length > 0));
    check('RC-outcome: a re-authorisation success reads signed in again', o({ characterId: 1 }, 'reauth').detail === 'Signed in again.');
    check('RC-outcome: no name, no name field', !('name' in o({})));
  }

  // ---- RC-add ----------------------------------------------------------------------------------------------------------
  {
    const a = await build();
    const v = await a.rounds.startAdd();
    check('RC-add: the round view', v !== null && v.kind === 'add' && v.roundId === 'a1' && v.progress === undefined && v.expect === undefined && v.scopes.length > 0 && v.scopes.every(s => !s.startsWith('esi-')) && a.rounds.currentView()?.roundId === 'a1',
      JSON.stringify(v?.scopes));
    check('RC-add: the state event', a.states.length === 1 && a.states[0].round?.roundId === 'a1' && a.states[0].outcome === undefined);
    let second = '';
    try { await a.rounds.startAdd(); } catch (e) { second = (e as { code?: string }).code ?? ''; }
    let third = '';
    try { await a.rounds.startReauth(); } catch (e) { third = (e as { code?: string }).code ?? ''; }
    check('RC-add: a second start answers busy', second === 'busy' && third === 'busy');
    a.fake.vaultFull = [char(11, NAMES[0])];
    a.fake.finishWait('a1', { character: char(11, NAMES[0]) }); await settle();
    const last = a.states[a.states.length - 1];
    check('RC-add: the outcome names the character and the round is gone', last.round === null && last.outcome?.result === 'added' && last.outcome.name === NAMES[0] && a.rounds.currentView() === null, JSON.stringify(last.outcome?.result));
    a.fake.vaultFull = [char(11, NAMES[0]), char(12, NAMES[1])];
    await a.rounds.startAdd();
    a.fake.finishWait('a2', { duplicate: true, character: char(11, NAMES[0]) }); await settle();
    check('RC-add: a duplicate is already', a.states[a.states.length - 1].outcome?.result === 'already');
    // a round that finishes before the start call returns to the caller
    a.fake.waitResults.push({ code: 'timeout' });
    await a.rounds.startAdd(); await settle();
    check('RC-add: a result that comes with the start is not lost', a.states[a.states.length - 1].outcome?.result === 'timeout' && a.rounds.currentView() === null);
    // a start that fails before it opens
    a.fake.vaultStatus = { available: false, reason: 'vault_corrupt' };
    const fail = await a.rounds.startAdd(); await settle();
    const out = a.states[a.states.length - 1];
    check('RC-add: a start that fails before it opens answers null and an error outcome', fail === null && out.round === null && out.outcome?.result === 'error' && out.outcome.code === 'vault_corrupt', JSON.stringify(out.outcome));
    let again = '';
    a.fake.vaultStatus = { available: true };
    try { await a.rounds.startAdd(); again = 'ok'; } catch (e) { again = (e as { code?: string }).code ?? ''; }
    check('RC-add: and the next start works', again === 'ok');
    a.fake.finishWait(a.fake.waits()[0], { code: 'skipped' }); await settle();
  }

  // ---- RC-chain --------------------------------------------------------------------------------------------------------
  {
    const both = [char(11, NAMES[0], std, true), char(12, NAMES[1], std, true)];
    const a = await build({ chars: both });
    await a.vault.ensureScopes();
    const first = await a.rounds.startReauth();
    check('RC-chain: the first pending item opens with its expected name and the progress', first !== null && first.kind === 'reauth' && first.expect === NAMES[0] && first.progress?.index === 1 && first.progress.total === 2, JSON.stringify(first?.progress));
    a.fake.vaultFull = [char(11, NAMES[0]), char(12, NAMES[1], std, true)];
    a.fake.finishWait(first!.roundId, { character: char(11, NAMES[0]) }); await settle();
    const mid = a.states[a.states.length - 1];
    check('RC-chain-rule: continues after a success, with the next item in the same dialog', mid.round?.expect === NAMES[1] && mid.round.progress?.index === 2 && mid.outcome?.result === 'added' && mid.outcome.name === NAMES[0], JSON.stringify([mid.round?.progress, mid.outcome?.result]));
    a.fake.vaultFull = [char(11, NAMES[0]), char(12, NAMES[1])];
    a.fake.finishWait(mid.round!.roundId, { character: char(12, NAMES[1]) }); await settle();
    const end = a.states[a.states.length - 1];
    check('RC-chain-rule: ends when the queue is empty', end.round === null && end.outcome?.result === 'added' && a.fake.calls.filter(c => c.method === 'vault.beginAdd').length === 2);
  }
  {
    // Skip on the timeout / wrong-character screens: the head item is skipped by the host and the chain goes on; RoundView.next names the next one
    const a = await build({ chars: [char(11, NAMES[0], std, true), char(12, NAMES[1], std, true), char(13, NAMES[2], std, true)] });
    await a.vault.ensureScopes();
    const r1 = await a.rounds.startReauth();
    check('RC-next: the round names the next pending character', r1!.next === NAMES[1], String(r1!.next === NAMES[1]));
    a.fake.finishWait(r1!.roundId, { code: 'timeout' }); await settle();
    {
      const one = await build({ chars: [char(11, NAMES[0], std, true), char(12, NAMES[1], std, true)] });
      await one.vault.ensureScopes();
      const rs = await one.rounds.startReauth(11);
      check('RC-next: a single re-authorisation names no next character (the dialog does not continue)', rs !== null && rs.next === undefined && rs.expect === NAMES[0]);
    }
    check('RC-skip-stopped: the chain stopped on the timeout and the item is still pending', a.rounds.currentView() === null && a.vault.queue()[0].state === 'pending');
    const nStates = a.states.length;
    const wrongId = await a.rounds.skipStopped(true, 99).then(() => 'ok', (e: { code?: string }) => e.code);
    check('RC-skip-stopped: an item that is not pending is refused (not_found) and nothing is announced', wrongId === 'not_found' && a.states.length === nStates && a.vault.queue()[0].state === 'pending' && a.vault.queue()[1].state === 'pending');
    const n = await a.rounds.skipStopped(true, 11);
    await settle();
    const last = a.states[a.states.length - 1];
    check('RC-skip-stopped: the head item is skipped and the next one opens in the chain', n !== null && n.expect === NAMES[1] && a.vault.queue()[0].state === 'skipped' && last.outcome?.result === 'skipped' && last.round?.progress?.index === 2, JSON.stringify(a.vault.queue().map(i => i.state)));
    a.fake.finishWait(n!.roundId, { code: 'wrong_character' }); await settle();
    const m = await a.rounds.skipStopped(false, 12);
    const e = a.states[a.states.length - 1];
    check('RC-skip-stopped: without the chain it ends with a skipped outcome and starts nothing', m === null && e.round === null && e.outcome?.result === 'skipped' && a.rounds.currentView() === null && a.vault.queue()[1].state === 'skipped');
    const last3 = await a.rounds.skipStopped(true, 13);
    check('RC-skip-stopped: a character id skips that character and an empty queue ends the chain', last3 === null && a.vault.queue()[2].state === 'skipped' && a.states[a.states.length - 1].round === null);
    const again = await a.rounds.skipStopped(true, 13).then(() => 'ok', (e: { code?: string }) => e.code);
    check('RC-skip-stopped: an item skipped already is refused and draws no second row', again === 'not_found');
    const busyR = await a.rounds.startReauth().catch(() => null);
    void busyR;
  }
  {
    const a = await build({ chars: [char(11, NAMES[0], std, true), char(12, NAMES[1], std, true), char(13, NAMES[2], std, true)] });
    await a.vault.ensureScopes();
    const r1 = await a.rounds.startReauth();
    let skipCode = '';
    await a.rounds.skip('not-the-round').catch(e => { skipCode = (e as { code?: string }).code ?? ''; });
    check('RC-chain: skip of another round is not_found and does nothing', skipCode === 'not_found' && a.rounds.currentView()?.roundId === r1!.roundId && !a.fake.calls.some(c => c.method === 'vault.cancel'));
    await a.rounds.skip(r1!.roundId); await settle();
    const s = a.states[a.states.length - 1];
    check('RC-chain-rule: continues after Skip (the item is marked skipped)', s.round?.expect === NAMES[1] && s.outcome?.result === 'skipped' && a.vault.queue()[0].state === 'skipped', JSON.stringify(a.vault.queue().map(i => i.state)));
    a.fake.finishWait(s.round!.roundId, { code: 'wrong_character' }); await settle();
    const w = a.states[a.states.length - 1];
    check('RC-chain-rule: stops on wrong_character', w.round === null && w.outcome?.result === 'wrong_character' && a.fake.calls.filter(c => c.method === 'vault.beginAdd').length === 2 && a.rounds.currentView() === null);
    const n = await a.rounds.startReauth();
    check('RC-chain: the item stays resumable (the skipped one comes back first)', n !== null && n.expect === NAMES[0] && a.vault.queue()[1].state === 'pending');
    a.fake.finishWait(n!.roundId, { code: 'keychain_unavailable' }); await settle();
    check('RC-chain-rule: stops on a NO_PROGRESS code (keychain_unavailable)', a.states[a.states.length - 1].outcome?.code === 'keychain_unavailable' && a.rounds.currentView() === null);
  }
  {
    // "Sign in again" inside a running chain keeps the run: A skipped, B times out, the retry reopens B as 2 of 3
    const a = await build({ chars: [char(11, NAMES[0], std, true), char(12, NAMES[1], std, true), char(13, NAMES[2], std, true)] });
    await a.vault.ensureScopes();
    const r1 = await a.rounds.startReauth();
    await a.rounds.skip(r1!.roundId); await settle();
    const r2 = a.states[a.states.length - 1].round!;
    a.fake.finishWait(r2.roundId, { code: 'timeout' }); await settle();
    const again = await (a.rounds.startReauth as (c?: number, resume?: boolean) => Promise<{ expect?: string; progress?: { index: number; total: number } } | null>)(undefined, true);
    check('RC-resume: the retry reopens the stopped item inside the same run', again !== null && again.expect === NAMES[1] && again.progress?.index === 2 && again.progress.total === 3, JSON.stringify(again?.progress));
    a.fake.finishWait(a.rounds.currentView()!.roundId, { code: 'skipped' }); await settle();
    await a.rounds.cancel(); await settle();
    const fresh = await a.rounds.startReauth();
    check('RC-resume: a fresh start (no resume) still returns the skipped ones', fresh !== null && fresh.expect === NAMES[0] && fresh.progress?.total === 3);
  }
  {
    // the main page goes away mid-chain: the open round ends, nothing opens after it (no sign-in tab with no dialog)
    const a = await build({ chars: [char(11, NAMES[0], std, true), char(12, NAMES[1], std, true)] });
    await a.vault.ensureScopes();
    const r1 = await a.rounds.startReauth();
    a.rounds.stopChain();
    a.fake.finishWait(r1!.roundId, { character: char(11, NAMES[0]) }); await settle();
    check('RC-chain-page-gone: the chain stops with the page', a.rounds.currentView() === null && a.fake.calls.filter(c => c.method === 'vault.beginAdd').length === 1);
  }
  {
    // a skipped / cancelled item comes back with the next round; progress counts only this round's items
    const a = await build({ chars: [char(11, NAMES[0], std, true), char(12, NAMES[1], std, true), char(13, NAMES[2], std, true)] });
    await a.vault.ensureScopes();
    const r1 = await a.rounds.startReauth();
    await a.rounds.skip(r1!.roundId); await settle();
    await a.rounds.cancel(); await settle();
    check('RC-rerun: the first round left skipped, skipped, pending', a.vault.queue().map(i => i.state).join() === 'skipped,skipped,pending', a.vault.queue().map(i => i.state).join());
    check('RC-rerun: the queue counts the skipped ones as needing re-authorisation', a.vault.reauthCount() === 3, String(a.vault.reauthCount()));
    const n = await a.rounds.startReauth();
    check('RC-rerun: a new round starts over the skipped ones, and counts this round only', n !== null && n.expect === NAMES[0] && n.progress?.index === 1 && n.progress.total === 3, JSON.stringify(n?.progress));
    a.fake.finishWait(n!.roundId, { character: char(11, NAMES[0]) }); await settle();
    const mid = a.states[a.states.length - 1].round;
    check('RC-rerun: and goes on with the next', mid?.expect === NAMES[1] && mid.progress?.index === 2 && mid.progress.total === 3, JSON.stringify(mid?.progress));
    await a.rounds.cancel(); await settle();
    const single = await a.rounds.startReauth(13);
    check('RC-rerun: a single re-authorisation is 1 of 1', single !== null && single.progress?.index === 1 && single.progress.total === 1, JSON.stringify(single?.progress));
  }
  {
    // chain: access denied moves on; a start that fails before it opens ends it with the earlier outcome first
    const a = await build({ chars: [char(11, NAMES[0], std, true), char(12, NAMES[1], std, true), char(13, NAMES[2], std, true), char(14, NAMES[3], std, true)] });
    await a.vault.ensureScopes();
    const r1 = await a.rounds.startReauth(12);
    check('RC-chain: one character first (queued items keep their place)', r1!.expect === NAMES[1] && r1!.progress?.index === 1 && r1!.progress.total === 1, JSON.stringify(r1!.progress));
    a.fake.finishWait(r1!.roundId, { code: 'access_denied' }); await settle();
    const one = a.states[a.states.length - 1];
    check('RC-chain-rule: a single-character re-authorisation never chains', one.round === null && one.outcome?.result === 'denied' && a.fake.calls.filter(c => c.method === 'vault.beginAdd').length === 1 &&
      a.vault.queue().filter(i => i.state === 'pending').length === 3, JSON.stringify(a.vault.queue().map(i => i.state)));
    const chained = await a.rounds.startReauth();
    a.fake.finishWait(chained!.roundId, { code: 'access_denied' }); await settle();
    const s = a.states[a.states.length - 1];
    check('RC-chain-rule: continues after denied (the item leaves pending)', s.outcome?.result === 'denied' && s.round?.expect === NAMES[1]);
    a.fake.vaultStatus = { available: false, reason: 'vault_corrupt' };
    a.fake.finishWait(s.round!.roundId, { code: 'skipped' }); await settle();
    const tail = a.states.slice(-2);
    check('RC-chain: a next start that fails before it opens: the earlier outcome, then the error', tail[0].round === null && tail[0].outcome?.result === 'skipped' && tail[1].outcome?.result === 'error' && tail[1].outcome.code === 'vault_corrupt', JSON.stringify(tail.map(x => x.outcome?.result)));
    const none = await (async () => { a.fake.vaultStatus = { available: true }; const b = await build(); return b.rounds.startReauth(); })();
    check('RC-chain: nothing pending answers null', none === null);
  }

  {
    // timeout and other errors put the item back to pending: continuing would reopen the same character, so the chain stops
    for (const code of ['timeout', 'internal', 'sso_error']) {
      const a = await build({ chars: [char(11, NAMES[0], std, true), char(12, NAMES[1], std, true)] });
      await a.vault.ensureScopes();
      const r = await a.rounds.startReauth();
      a.fake.finishWait(r!.roundId, { code }); await settle();
      const last = a.states[a.states.length - 1];
      check(`RC-chain-rule: stops on ${code} (the item stays pending)`, last.round === null && last.outcome?.code === code && a.fake.calls.filter(c => c.method === 'vault.beginAdd').length === 1 && a.vault.queue().every(i => i.state === 'pending'));
    }
    const a = await build({ chars: [char(11, NAMES[0], std, true), char(12, NAMES[1], std, true)] });
    await a.vault.ensureScopes();
    await a.rounds.startReauth();
    await a.rounds.cancel(); await settle();
    check('RC-chain-rule: stops on Cancel', a.rounds.currentView() === null && a.fake.calls.filter(c => c.method === 'vault.beginAdd').length === 1);
  }

  // ---- RC-chain-add: an add start never touches a running chain -------------------------------------------------------
  {
    const a = await build({ chars: [char(11, NAMES[0], std, true), char(12, NAMES[1], std, true)] });
    await a.vault.ensureScopes();
    const first = await a.rounds.startReauth();
    let code = '';
    try { await a.rounds.startAdd(); } catch (e) { code = (e as { code?: string }).code ?? ''; }
    a.fake.vaultFull = [char(11, NAMES[0]), char(12, NAMES[1], std, true)];
    a.fake.finishWait(first!.roundId, { character: char(11, NAMES[0]) }); await settle();
    const mid = a.states[a.states.length - 1];
    check('RC-chain-add: an add start answers busy and the chain still goes on', code === 'busy' && mid.round?.expect === NAMES[1] && mid.outcome?.result === 'added', code);
    // while the next chain round is starting
    a.fake.finishWait(mid.round!.roundId, { code: 'skipped' }); await settle();
    check('RC-chain-add: and the chain ends normally', a.states[a.states.length - 1].round === null);
  }

  // ---- RC-cancel -------------------------------------------------------------------------------------------------------
  {
    // a start still in its probe wait ends as cancelled: no browser, no beginAdd
    const a = await build();
    a.fake.vaultStatus = { available: false, reason: 'probing' };
    let cancelled: Promise<void> = Promise.resolve();
    a.sleepHook.fn = t => { if (t >= 1_000_000 + 500) cancelled = a.rounds.cancel(); };
    const r = await a.rounds.startAdd();
    await cancelled; await settle();
    const o = a.states[a.states.length - 1];
    check('RC-cancel: a start in its probe wait ends cancelled without the browser', r === null && o.outcome?.result === 'skipped' && o.outcome.code === 'cancelled' && !a.fake.calls.some(c => c.method === 'vault.beginAdd') && a.opened.length === 0, JSON.stringify(o.outcome));
  }
  {
    // A cancel that lands while the browser is being opened skips the Round when it arrives without a code
    let release: () => void = () => {};
    const a = await build({ open: () => new Promise<void>(r => { release = r; }) });
    const p = a.rounds.startAdd();
    await settle();
    check('RC-cancel: the precondition, the browser is being opened', a.fake.calls.some(c => c.method === 'vault.beginAdd') && a.rounds.currentView() === null);
    const c = a.rounds.cancel();
    await settle();
    release();
    const v = await p; await c; await settle();
    const cancels = a.fake.calls.filter(x => x.method === 'vault.cancel');
    const last = a.states[a.states.length - 1];
    check('RC-cancel: a cancel while the browser opens skips the round (r3) and the page is never told it is open (M5)',
      v === null && cancels.length === 1 && (cancels[0].params as { attemptId: string }).attemptId === 'a1' && last.round === null && last.outcome?.result === 'skipped' && a.rounds.currentView() === null && a.states.every(x => x.round === null),
      JSON.stringify([cancels.length, last.outcome?.result, a.states.map(x => x.round === null)]));
    const next = a.rounds.startAdd();
    await settle(); release();
    const again = await next;
    check('RC-cancel: and the next start is not busy', again !== null);
    a.fake.finishWait(again!.roundId, { code: 'skipped' }); await settle();
  }
  {
    // cancel of an open round skips it and stops the chain
    const a = await build({ chars: [char(11, NAMES[0], std, true), char(12, NAMES[1], std, true)] });
    await a.vault.ensureScopes();
    const r1 = await a.rounds.startReauth();
    await a.rounds.cancel(); await settle();
    const last = a.states[a.states.length - 1];
    check('RC-cancel: an open round is skipped and the chain does not go on', last.round === null && last.outcome?.result === 'skipped' && a.fake.calls.filter(c => c.method === 'vault.beginAdd').length === 1 && a.vault.queue()[0].state === 'skipped' && r1 !== null);
    await a.rounds.cancel();
    check('RC-cancel: cancel with nothing open is a no-op', a.states.length === 2);
  }

  // ---- OR: the stored character order: the file, the rules, and every list the model builds ------------------------
  {
    const j = (v: unknown) => JSON.stringify(v);
    check('OR-apply: the listed ids first in the stored order, the rest after in their own order', j(idsByOrder([5, 3, 9, 1], [9, 5])) === j([9, 5, 3, 1]), j(idsByOrder([5, 3, 9, 1], [9, 5])));
    check('OR-apply: a new character joins the end', j(idsByOrder([1, 2, 3], [2, 1])) === j([2, 1, 3]));
    check('OR-apply: a removed or unknown id in the order is ignored', j(idsByOrder([1, 2], [3, 2, 77, 1])) === j([2, 1]));
    check('OR-apply: stable and idempotent', (() => { const once = idsByOrder([4, 8, 6, 2], [6, 4]); return j(once) === j([6, 4, 8, 2]) && j(idsByOrder(once, [6, 4])) === j(once); })());
    check('OR-apply: no order keeps the input order, and the input is left alone', (() => { const x = [3, 1, 2]; return j(idsByOrder(x, [])) === j([3, 1, 2]) && j(x) === j([3, 1, 2]); })());
    check('OR-apply: byOrder sorts objects by their id', j(byOrder([{ id: 1, n: 'a' }, { id: 2, n: 'b' }], c => c.id, [2]).map(c => c.n)) === j(['b', 'a']));

    // the file: <userData>/character-order.json, {version: 1, ids}, written atomically
    const f = fresh('character-order.json');
    const o1 = new CharacterOrder(f);
    let fired = 0;
    o1.onChange(() => { fired++; });
    check('OR-file: no file is no order', j(o1.ids()) === '[]' && !fs.existsSync(f));
    o1.set([12, 11, 13]);
    check('OR-file: set writes {version: 1, ids} and tells its listeners', j(JSON.parse(fs.readFileSync(f, 'utf8'))) === j({ version: 1, ids: [12, 11, 13] }) && fired === 1);
    o1.set([12, 11, 13]);
    check('OR-file: the same order again writes nothing and tells nobody', fired === 1);
    check('OR-file: a new store reads it back', j(new CharacterOrder(f).ids()) === j([12, 11, 13]));
    o1.set([5, 5, -1, 1.5, 0, 'x' as unknown as number, 6]);
    check('OR-file: duplicates and what is not a positive integer are dropped', j(o1.ids()) === j([5, 6]), j(o1.ids()));
    o1.set([12, 11, 13]);
    o1.keep(new Set([11, 12]));
    check('OR-file: keep drops the ids that are gone and writes', j(o1.ids()) === j([12, 11]) && j(JSON.parse(fs.readFileSync(f, 'utf8')).ids) === j([12, 11]));
    const bad = fresh('character-order.json');
    fs.writeFileSync(bad, '{"version":1,"ids":[1,2');
    const o2 = new CharacterOrder(bad);
    const aside = fs.readdirSync(path.dirname(bad)).filter(x => x !== 'character-order.json');
    check('OR-corrupt: an unreadable file gives no order and is set aside, not deleted', j(o2.ids()) === '[]' && aside.length === 1, aside.join());
    fs.writeFileSync(bad, JSON.stringify({ version: 1, ids: 'nope' }));
    check('OR-corrupt: ids that are not a list give no order', j(new CharacterOrder(bad).ids()) === '[]');
    fs.writeFileSync(bad, JSON.stringify({ version: 1, ids: [3, 'x', 3, 2] }));
    check('OR-corrupt: bad entries are dropped one by one', j(new CharacterOrder(bad).ids()) === j([3, 2]));
    const newer = fresh('character-order.json');
    fs.writeFileSync(newer, JSON.stringify({ version: 2, ids: [9, 8] }));
    const o3 = new CharacterOrder(newer);
    o3.set([8, 9]);
    check('OR-newer: a file from a newer version is never rewritten: the order of this session lives in memory', j(o3.ids()) === j([8, 9]) && j(JSON.parse(fs.readFileSync(newer, 'utf8'))) === j({ version: 2, ids: [9, 8] }));

    // The page has to say why the groups are missing and cannot be edited, instead of refusing every name
    const newerGroups = fresh('groups-newer.json');
    const newerText = JSON.stringify({ version: 2, groups: [{ id: 'g1', name: 'Miners', characterIds: [11] }] });
    fs.writeFileSync(newerGroups, newerText);
    const ng = await build({ chars: [char(11, NAMES[0])], groupsFile: newerGroups });
    let ngCode = '';
    try { ng.groups.create('Mine'); } catch (e) { ngCode = (e as { code?: string }).code ?? ''; }
    check('CM-groups-newer: a groups file from a newer version is named as that in the view; nothing is written over it', ng.model.view().groupsNote === GROUPS_NOTE.newer
      && /newer version of EVE-Cyno/.test(GROUPS_NOTE.newer) && ngCode === 'unavailable' && fs.readFileSync(newerGroups, 'utf8') === newerText, `${ng.model.view().groupsNote} ${ngCode}`);
    const plain = await build({ chars: [char(11, NAMES[0])] });
    const busy = new CharactersModel({ ...plain.model['d'], groups: { list: () => [], onChange: () => {}, lockedBy: () => 'busy' } });
    check('CM-groups-busy: a file that could not be read has its own words; groups that work have no note', busy.view().groupsNote === GROUPS_NOTE.busy && plain.model.view().groupsNote === undefined);

    // the model: every list it builds follows the order
    const a = await build({ chars: [char(11, NAMES[0]), char(12, NAMES[1]), char(13, NAMES[2]), char(14, NAMES[3])] });
    const g = a.groups.create('Miners');
    a.groups.setMembers(g.id, [13, 14]);
    let v = a.model.view();
    check('OR-model: with no stored order the vault order and each group\'s own order stay', j(v.characters.map(c => c.id)) === j([11, 12, 13, 14]) && j(v.groups.map(x => x.characterIds)) === j([[13, 14], [11, 12]]));
    a.model.reorder([14, 13, 12, 11]);
    v = a.model.view();
    check('OR-model: the rows, every group and the palette follow the stored order', j(v.characters.map(c => c.id)) === j([14, 13, 12, 11]) && j(v.groups.map(x => x.characterIds)) === j([[14, 13], [12, 11]])
      && j(a.model.paletteList().map(r => r.id)) === j([14, 13, 12, 11]), j(v.groups.map(x => x.characterIds)));
    a.clock.advance(250);
    check('OR-model: a reorder sends characters.changed with the new order', a.emits.length >= 1 && j(a.emits[a.emits.length - 1].groups.map(x => x.characterIds)) === j([[14, 13], [12, 11]]));
    a.model.reorder([12]);
    check('OR-model: a partial list puts the listed ones first, the rest keep their order', j(a.order.ids()) === j([12, 14, 13, 11]), j(a.order.ids()));
    a.fake.vaultFull = [...(a.fake.vaultFull ?? []), char(15, NAMES[4])]; await a.vault.init(); await settle();
    v = a.model.view();
    check('OR-model: a new character joins the end of its group', j(v.groups.find(x => x.virtual)?.characterIds) === j([12, 11, 15]) && v.characters[v.characters.length - 1].id === 15, j(v.groups));
    a.groups.moveMember(15, g.id);
    check('OR-model: moved into a group, it joins that group\'s end', j(a.model.view().groups[0].characterIds) === j([14, 13, 15]));
    a.fake.vaultFull = (a.fake.vaultFull ?? []).filter(c => c.id !== 13); await a.vault.init(); await settle();
    check('OR-model: a character that leaves the vault leaves the stored order', !a.order.ids().includes(13) && j(a.order.ids()) === j([12, 14, 11]), j(a.order.ids()));
    const b = await build({ chars: [char(11, NAMES[0]), char(12, NAMES[1]), char(14, NAMES[3])], orderFile: a.orderFile });
    check('OR-model: the order survives a restart (a new model on the same file)', j(b.model.view().characters.map(c => c.id)) === j([12, 14, 11]));
    // under sso_unavailable the list is real (the view shows it): a removal prunes the stored order as it prunes the groups; a locked keychain does not
    const u = await build({ chars: [char(11, NAMES[0]), char(12, NAMES[1]), char(14, NAMES[3])] });
    u.model.reorder([14, 12, 11]);
    u.fake.vaultStatus = { available: false, reason: 'sso_unavailable' };
    u.fake.vaultFull = (u.fake.vaultFull ?? []).filter(c => c.id !== 12); await u.vault.init(); await settle();
    u.model.pruneOrder();
    check('OR-model-sso: with sso_unavailable the order drops a removed character like the groups do', j(u.order.ids()) === j([14, 11]), j(u.order.ids()));
    const k = await build({ chars: [char(11, NAMES[0]), char(12, NAMES[1]), char(14, NAMES[3])] });
    k.model.reorder([14, 12, 11]);
    k.fake.vaultStatus = { available: false, reason: 'keychain_unavailable' };
    k.fake.vaultFull = []; await k.vault.init(); await settle(); k.model.pruneOrder();
    check('OR-model-locked: a locked keychain (no list) keeps the order', j(k.order.ids()) === j([14, 12, 11]), j(k.order.ids()));
    const picker = groupCharacters(byOrder([{ id: 11, name: NAMES[0] }, { id: 12, name: NAMES[1] }, { id: 13, name: NAMES[2] }], c => c.id, [13, 12]), [{ id: 'g1', name: 'Miners', characterIds: idsByOrder([11, 13], [13, 12]) }]);
    check('OR-picker: the permission prompt\'s character picker follows the order', j(picker.map(p => p.characters.map(c => c.id))) === j([[13, 11], [12]]), j(picker.map(p => p.characters.map(c => c.id))));
    const corrupt = fresh('character-order.json');
    fs.writeFileSync(corrupt, '\u0000 not json');
    const c = await build({ chars: [char(11, NAMES[0]), char(12, NAMES[1])], orderFile: corrupt });
    check('OR-corrupt: the model shows every character, in the vault order', j(c.model.view().characters.map(x => x.id)) === j([11, 12]));
    check('OR-no-name-in-log: nothing logged names a character', ![...a.logs, ...c.logs].some(l => NAMES.some(n => l.includes(n))));
  }

  // ---- HU: the host calls over a real server -----------------------------------------------------------------------------
  {
    const a = await build({ chars: [char(11, NAMES[0]), char(12, NAMES[1])] });
    type Fn = (e: IpcEvt, ...x: unknown[]) => unknown;
    const handlers = new Map<string, Fn>();
    const logs: string[] = [];
    const srv = new HostUiServer({ handle: (ch, fn) => { handlers.set(ch, fn); } }, { log: s => logs.push(s) });
    const sent: { wc: number; ch: string; args: unknown[] }[] = [];
    const wc = (id: number) => ({ id, send: (ch: string, ...args: unknown[]) => { sent.push({ wc: id, ch, args }); } });
    srv.attach(wc(1), 'main'); srv.attach(wc(2), 'popout:x' as WindowId); srv.attach(wc(3), OVERVIEW_WINDOW); srv.attach(wc(4), 'toast');
    registerCharacters(srv, { model: a.model, vault: a.vault, groups: a.groups, rounds: a.rounds });
    const call = async (id: number, method: string, params?: unknown): Promise<HostReply> =>
      await (handlers.get('host:call')!({ sender: { id }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, method, params)) as HostReply;
    const code = (r: HostReply): string => (r.ok ? 'ok' : r.error.code);
    check('HU-characters-view: the main window and the overview window get the view', (await call(1, 'characters.view', {})).ok && (await call(3, 'characters.view', {})).ok);
    check('HU-characters-view: a pop-out and a toast do not', code(await call(2, 'characters.view', {})) === 'not_permitted' && code(await call(4, 'characters.setMode', { mode: 'cards' })) === 'not_permitted');
    const bad: [string, unknown][] = [
      ['groups.rename', { id: 5 }], ['groups.rename', { id: 'g1' }], ['groups.create', { name: '' }], ['groups.create', {}], ['groups.remove', {}], ['groups.move', { characterId: '11', groupId: null }], ['groups.move', { characterId: 11 }],
      ['round.skip', {}], ['round.reopen', { roundId: 5 }], ['round.start', { kind: 'reauth' }], ['round.start', {}], ['round.reauth', { characterId: 'x' }],
      ['characters.collapse', { groupId: 'g1', where: 'x', collapsed: true }], ['characters.collapse', { groupId: 'g1', where: 'chips' }], ['characters.collapse', {}],
      ['characters.setMode', { mode: 'grid' }], ['characters.focus', {}], ['characters.focus', { characterId: -1 }], ['characters.remove', { characterId: 1.5 }], ['characters.refresh', { characterId: 'a' }],
      ['vault.setBundle', { bundle: 'all' }], ['vault.setBundle', { bundle: 'Everything' }], ['vault.setBundle', {}], ['characters.setMode', null],
    ];
    const badCodes = await Promise.all(bad.map(async ([m, p]) => code(await call(1, m, p))));
    check('HU-characters-bad-params: malformed params answer bad_params', badCodes.every(c => c === 'bad_params'), badCodes.map((c, i) => `${bad[i][0]}=${c}`).filter(s => !s.endsWith('bad_params')).join());
    const g = await call(1, 'groups.create', { name: 'Miners' });
    const gid = g.ok ? (g.result as { id: string }).id : '';
    check('HU-characters: groups.create answers the id', g.ok && /^g\d+$/.test(gid));
    check('HU-characters-bad-params: unknown group and character answer not_found',
      code(await call(1, 'groups.rename', { id: 'g99', name: 'X' })) === 'not_found' && code(await call(1, 'groups.remove', { id: 'g99' })) === 'not_found' &&
      code(await call(1, 'groups.move', { characterId: 11, groupId: 'g99' })) === 'not_found' && code(await call(1, 'groups.move', { characterId: 99, groupId: gid })) === 'not_found' &&
      code(await call(1, 'characters.collapse', { groupId: 'g99', where: 'chips', collapsed: true })) === 'not_found' && code(await call(1, 'characters.focus', { characterId: 99 })) === 'not_found' &&
      code(await call(1, 'characters.remove', { characterId: 99 })) === 'not_found' && code(await call(1, 'characters.refresh', { characterId: 99 })) === 'not_found');
    check('HU-characters: rename and move', (await call(1, 'groups.rename', { id: gid, name: 'Scouts' })).ok && (await call(1, 'groups.move', { characterId: 12, groupId: gid })).ok &&
      a.groups.list()[0].name === 'Scouts' && a.groups.list()[0].characterIds.join() === '12');
    const g2 = await call(1, 'groups.create', { name: 'Haulers' });
    const gid2 = g2.ok ? (g2.result as { id: string }).id : '';
    await call(1, 'groups.move', { characterId: 12, groupId: gid2 });
    check('HU-characters: a move takes the character out of its old group', a.groups.list().map(x => x.characterIds.join('+')).join() === ',12');
    await call(1, 'groups.move', { characterId: 12, groupId: null });
    check('HU-characters: and null leaves it in none', a.groups.list().every(x => x.characterIds.length === 0));
    check('HU-characters: setMode, collapse, focus, refresh', (await call(3, 'characters.setMode', { mode: 'cards' })).ok && a.model.view().mode === 'cards' &&
      (await call(1, 'characters.collapse', { groupId: gid2, where: 'overview', collapsed: false })).ok && !a.model.view().groups.find(x => x.id === gid2)!.overviewCollapsed &&
      (await call(1, 'characters.focus', { characterId: 12 })).ok && a.model.view().focus === 12 && (await call(1, 'characters.refresh', {})).ok && (await call(1, 'characters.refresh', { characterId: 11 })).ok &&
      a.presence.refreshed.join() === ',11');
    // characters.reorder {ids}, the new order of the page (the main window and the overview window only)
    const badOrder: unknown[] = [{}, { ids: 'x' }, { ids: { 0: 11 } }, { ids: [11, 11] }, { ids: [1.5] }, { ids: [-3] }, { ids: [0] }, { ids: ['11'] }, { ids: [Number.MAX_SAFE_INTEGER + 2] }, null, 5,
      { ids: Array.from({ length: 1025 }, (_, i) => i + 1) }];
    const boCodes = await Promise.all(badOrder.map(async p => code(await call(1, 'characters.reorder', p))));
    check('HU-characters-reorder: no list, duplicates, ids that are not positive integers or a list too long answer bad_params', boCodes.every(c => c === 'bad_params'), boCodes.join());
    const before = JSON.stringify(a.order.ids());
    check('HU-characters-reorder: an id the vault does not hold answers not_found and changes nothing', code(await call(1, 'characters.reorder', { ids: [12, 99] })) === 'not_found' && JSON.stringify(a.order.ids()) === before);
    check('HU-characters-reorder: a pop-out and a toast may not reorder', code(await call(2, 'characters.reorder', { ids: [12, 11] })) === 'not_permitted' && code(await call(4, 'characters.reorder', { ids: [12, 11] })) === 'not_permitted');
    const ro = await call(3, 'characters.reorder', { ids: [12, 11] });
    check('HU-characters-reorder: the overview window reorders; the view and the file follow', ro.ok && JSON.stringify(a.model.view().characters.map(c => c.id)) === '[12,11]'
      && JSON.stringify(JSON.parse(fs.readFileSync(a.orderFile, 'utf8'))) === JSON.stringify({ version: 1, ids: [12, 11] }), JSON.stringify(ro));
    check('HU-characters-reorder: an empty list keeps the order', (await call(1, 'characters.reorder', { ids: [] })).ok && JSON.stringify(a.order.ids()) === '[12,11]');
    a.fake.vaultFull = (a.fake.vaultFull ?? []).filter(c => c.id !== 11); // what the daemon's vault.remove does: the next list has no character 11
    const rm = await call(1, 'characters.remove', { characterId: 11 });
    check('HU-characters: remove asks the vault and drops the character from the groups', rm.ok && a.fake.calls.some(c => c.method === 'vault.remove' && (c.params as { characterId: number }).characterId === 11));
    check('HU-characters-reorder: a removed character leaves the stored order', JSON.stringify(a.order.ids()) === '[12]', JSON.stringify(a.order.ids()));
    check('HU-characters: suggestions and bundle', (await call(1, 'characters.suggestions', {})).ok && (await call(1, 'vault.setBundle', { bundle: 'allRead' })).ok && a.vault.bundle() === 'allRead');
    // 2026-11-07: the third bundle is a valid name, and the view reports it
    const ev = await call(1, 'vault.setBundle', { bundle: 'everything' });
    const vw = await call(1, 'characters.view', {});
    check('HU-characters: the everything bundle', ev.ok && a.vault.bundle() === 'everything' && vw.ok && (vw.result as { vault: { bundle: string } }).vault.bundle === 'everything', JSON.stringify(ev));
    await call(1, 'vault.setBundle', { bundle: 'allRead' });
    const st = await call(1, 'round.start', { kind: 'add' });
    const rv = st.ok ? st.result as { roundId: string } | null : null;
    const busy = await call(1, 'round.start', { kind: 'add' });
    check('HU-characters: round.start answers the view, a second one busy', rv !== null && code(busy) === 'busy' && !busy.ok && busy.error.message.includes('already open'), JSON.stringify(busy));
    const cur = await call(3, 'round.current', {});
    check('HU-characters: round.current', cur.ok && (cur.result as { roundId: string } | null)?.roundId === rv?.roundId);
    check('HU-characters: reopen of a wrong round is not_found, of the open one ok', code(await call(1, 'round.reopen', { roundId: 'zzz' })) === 'not_found' && (await call(1, 'round.reopen', { roundId: rv!.roundId })).ok);
    check('HU-characters: skip and cancel', (await call(1, 'round.skip', { roundId: rv!.roundId })).ok);
    await settle();
    check('HU-characters: the skip ended the round', a.rounds.currentView() === null && (await call(1, 'round.cancel', {})).ok);
    check('HU-characters: reauth of an unknown character is not_found', code(await call(1, 'round.reauth', { characterId: 99 })) === 'not_found');
    check('HU-characters: reauth with a non-boolean resume is bad_params', code(await call(1, 'round.reauth', { resume: 'yes' })) === 'bad_params');
    {
      // A re-authorisation a plugin asked for (characters.open: the dialog passes `byPlugin`) starts unpinned; the user's own stays pinned
      const asked: unknown[][] = [];
      const h2 = new Map<string, Fn>();
      const srv2 = new HostUiServer({ handle: (ch, fn) => { h2.set(ch, fn); } }, { log: () => {} });
      srv2.attach(wc(5), 'main');
      const spy = { startAdd: async () => null, startReauth: async (...x: unknown[]) => { asked.push(x); return null; }, skipStopped: async () => undefined, skip: async () => undefined, reopen: () => undefined, cancel: async () => undefined, currentView: () => null };
      registerCharacters(srv2, { model: a.model, vault: a.vault, groups: a.groups, rounds: spy as never });
      const call2 = async (method: string, params?: unknown): Promise<HostReply> =>
        await (h2.get('host:call')!({ sender: { id: 5 }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, method, params)) as HostReply;
      const byPlugin = await call2('round.reauth', { characterId: 12, byPlugin: true });
      const byUser = await call2('round.reauth', { characterId: 12 });
      const badFlag = await call2('round.reauth', { characterId: 12, byPlugin: 'yes' });
      const noChar = await call2('round.reauth', { byPlugin: true });
      check('HU-characters-reauth-by-plugin: a plugin\'s re-authorisation starts unpinned, the user\'s pinned; byPlugin is a boolean and needs a character',
        byPlugin.ok && byUser.ok && code(badFlag) === 'bad_params' && code(noChar) === 'bad_params' && JSON.stringify(asked) === JSON.stringify([[12, false, false], [12, false, true]]), JSON.stringify(asked));
    }
    const re = await call(1, 'round.reauth', {}); // the wider bundle queued both characters
    check('HU-characters: reauth without a character opens the next pending item', re.ok && (re.result as { kind: string; progress: { total: number } } | null)?.kind === 'reauth');
    check('HU-characters: cancel ends it', (await call(1, 'round.cancel', {})).ok);
    await settle();
    check('HU-characters: nothing is left open', a.rounds.currentView() === null && a.fake.waits().length === 0);
    a.vault.setState({ available: false, reason: 'keychain_unavailable' });
    check('HU-characters: with the keychain hiding the list reauth of a known id is not_found (M6)', code(await call(1, 'round.reauth', { characterId: 12 })) === 'not_found');
    a.vault.setState({ available: true });
    check('HU-characters: skip of an unknown round is not_found (M6)', code(await call(1, 'round.skip', { roundId: 'zzz' })) === 'not_found');
    check('HU-characters: suggestions answer the main window only (M3)', (await call(1, 'characters.suggestions', {})).ok && code(await call(3, 'characters.suggestions', {})) === 'not_permitted');
    const retries = a.fake.calls.filter(c => c.method === 'vault.retry').length, asides = a.fake.calls.filter(c => c.method === 'vault.setAside').length;
    a.fake.handlers['vault.setAside'] = () => true;
    check('HU-characters: vault.retry and vault.setAside reach the vault', (await call(1, 'vault.retry', {})).ok && (await call(3, 'vault.setAside', {})).ok && code(await call(2, 'vault.retry', {})) === 'not_permitted' &&
      a.fake.calls.filter(c => c.method === 'vault.retry').length === retries + 1 && a.fake.calls.filter(c => c.method === 'vault.setAside').length === asides + 1);
    check('HU-characters: the log names methods only', logs.every(l => !/Pilot|\d{5,}/.test(l)));
    // events go to the main window and the overview window only
    sent.length = 0;
    emitToCharacterPages(srv, 'round.state', { round: null });
    emitToCharacterPages(srv, 'characters.changed', a.model.view());
    check('HU-characters-events: main and overview only', sent.map(s => `${s.wc}:${s.ch}:${s.args[0]}`).sort().join() === '1:host:event:characters.changed,1:host:event:round.state,3:host:event:characters.changed,3:host:event:round.state', sent.map(s => `${s.wc}:${s.args[0]}`).join());
  }

  // ---- HU: which window may make the window calls ------------------------------------------------------
  {
    const a = await build({ chars: [char(11, NAMES[0]), char(12, NAMES[1])] });
    type Fn = (e: IpcEvt, ...x: unknown[]) => unknown;
    const handlers = new Map<string, Fn>();
    const srv = new HostUiServer({ handle: (ch, fn) => { handlers.set(ch, fn); } }, { log: () => {} });
    const sent: { wc: number; ch: string; args: unknown[] }[] = [];
    const wc = (id: number) => ({ id, send: (ch: string, ...args: unknown[]) => { sent.push({ wc: id, ch, args }); } });
    srv.attach(wc(1), 'main'); srv.attach(wc(2), 'popout:x' as WindowId); srv.attach(wc(3), OVERVIEW_WINDOW); srv.attach(wc(4), 'toast');
    const seen = { open: 0 as number, back: 0 as number, focus: 0 as number, showMain: 0 as number, add: 0 as number, wizard: [] as boolean[] };
    registerCharacters(srv, {
      model: a.model, vault: a.vault, groups: a.groups, rounds: a.rounds,
      view: { open: () => { seen.open++; }, back: () => { seen.back++; }, focus: () => { seen.focus++; return true; } },
      showMain: () => { seen.showMain++; }, addCharacters: () => { seen.add++; }, wizard: { setOpen: o => { seen.wizard.push(o); }, pending: () => null },
    });
    const call = async (id: number, method: string, params?: unknown): Promise<HostReply> =>
      await (handlers.get('host:call')!({ sender: { id }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, method, params)) as HostReply;
    const code = (r: HostReply): string => (r.ok ? 'ok' : r.error.code);
    const fromOthers = async (method: string, ids: number[]): Promise<string> => (await Promise.all(ids.map(async id => code(await call(id, method, {}))))).join();
    check('HU-characters-window-calls: popout and focusWindow are the main window\'s', await fromOthers('characters.popout', [2, 3, 4]) === 'not_permitted,not_permitted,not_permitted'
      && await fromOthers('characters.focusWindow', [2, 3, 4]) === 'not_permitted,not_permitted,not_permitted' && seen.open === 0 && seen.focus === 0);
    check('HU-characters-window-calls: the main window may', code(await call(1, 'characters.popout', {})) === 'ok' && code(await call(1, 'characters.focusWindow', {})) === 'ok' && seen.open === 1 && seen.focus === 1);
    check('HU-characters-window-calls: back is the overview window\'s', await fromOthers('characters.back', [1, 2, 4]) === 'not_permitted,not_permitted,not_permitted' && seen.back === 0
      && code(await call(3, 'characters.back', {})) === 'ok' && Number(seen.back) === 1);
    check('HU-characters-window-calls: add is for the main and overview windows, not a pop-out or a toast', await fromOthers('characters.add', [2, 4]) === 'not_permitted,not_permitted' && seen.add === 0
      && code(await call(1, 'characters.add', {})) === 'ok' && code(await call(3, 'characters.add', {})) === 'ok' && Number(seen.add) === 2);
    check('HU-characters-window-calls: round.start and round.reauth from the overview window bring the main window forward', seen.showMain === 0);
    await call(3, 'round.start', { kind: 'add' }).catch(() => {});
    await a.rounds.cancel(); await settle();
    await call(3, 'round.reauth', {}).catch(() => {});
    await a.rounds.cancel(); await settle();
    check('HU-characters-window-calls: both asked for the main window', seen.showMain === 2, String(seen.showMain));
    await call(1, 'round.start', { kind: 'add' }).catch(() => {});
    await a.rounds.cancel(); await settle();
    check('HU-characters-window-calls: and the main window needs no help', seen.showMain === 2);
    check('HU-characters-window-calls: wizard.state is the main window\'s', await fromOthers('wizard.state', [2, 3, 4]) === 'not_permitted,not_permitted,not_permitted' && seen.wizard.length === 0
      && code(await call(1, 'wizard.state', { open: true })) === 'ok' && code(await call(1, 'wizard.state', { open: 'x' })) === 'bad_params' && seen.wizard.join() === 'true');
    check('HU-characters-window-calls: round.scopes is the main window\'s', code(await call(3, 'round.scopes', {})) === 'not_permitted' && code(await call(1, 'round.scopes', {})) === 'ok');
    // the two events the host sends to the main window only (overview.show from the window's back, wizard.open from the add and re-authorise requests)
    sent.length = 0;
    srv.emit('overview.show', {}, 'main');
    srv.emit('wizard.open', { mode: 'reauth' }, 'main');
    check('HU-characters-events: overview.show and wizard.open reach the main window only', sent.map(s => `${s.wc}:${s.args[0]}`).join() === '1:overview.show,1:wizard.open', sent.map(s => `${s.wc}:${s.args[0]}`).join());
  }

  // ---- OB: the first-run wizard's memory, the prompt hold and the host calls ------------------------------------------
  {
    check('OB: the wizard switch - product always on, test build only for a mode or EVECYNO_TEST_ONBOARDING=1',
      onboardingEnabled(false, undefined, {}) && onboardingEnabled(false, undefined, { EVECYNO_TEST_ONBOARDING: '1' })
      && !onboardingEnabled(true, undefined, {}) && onboardingEnabled(true, undefined, { EVECYNO_TEST_ONBOARDING: '1' })
      && !onboardingEnabled(true, undefined, { EVECYNO_TEST_ONBOARDING: '0' }) && !onboardingEnabled(true, false, { EVECYNO_TEST_ONBOARDING: 'yes' })
      && onboardingEnabled(true, true, {}));
    const f = fresh('onboarding.json');
    const a = new OnboardingStore(f);
    check('OB-first-run-only: no characters and no file shows the wizard', a.shouldShow(false) === true && !fs.existsSync(f));
    check('OB-first-run-only: a character in the vault never does', a.shouldShow(true) === false);
    a.markDone();
    check('OB-first-run-only: markDone writes {version:1,done:true} and the wizard never shows again', JSON.stringify(JSON.parse(fs.readFileSync(f, 'utf8'))) === '{"version":1,"done":true}' && a.shouldShow(false) === false);
    check('OB-first-run-only: and a restart reads it', new OnboardingStore(f).shouldShow(false) === false);
    const g = fresh('onboarding.json');
    fs.writeFileSync(g, JSON.stringify({ version: 1, done: true }));
    const before = fs.readFileSync(g, 'utf8');
    const locked = new OnboardingStore(g, { readFileSync: () => { throw Object.assign(new Error('locked'), { code: 'EBUSY' }); }, win32: true, sleep: () => {} });
    locked.markDone();
    check('OB-first-run-only: a locked file means do not show, and it is never overwritten', locked.shouldShow(false) === false && fs.readFileSync(g, 'utf8') === before);
    const bad = fresh('onboarding.json');
    fs.writeFileSync(bad, '{not json');
    check('OB-first-run-only: a damaged file means do not show', new OnboardingStore(bad).shouldShow(false) === false);
    const upd = fresh('onboarding.json');
    fs.writeFileSync(upd, JSON.stringify({ version: 1, done: false }));
    check('OB-first-run-only: done:false shows once', new OnboardingStore(upd).shouldShow(false) === true && new OnboardingStore(upd).shouldShow(true) === false);
  }
  {
    // OB-0.1.0: a profile of beta build 0.1.0 (tag desktop-v0.1.0; conventions: desktop profile compatibility). The file 0.1.0 writes on Done, Skip or Cancel,
    // byte for byte, keeps the wizard (five steps since the Text size step) away; a 0.1.0 profile without the file still sees it; and the store writes
    // those same bytes today: onboarding.json has no new field and needs no migration.
    const V010 = '{\n  "version": 1,\n  "done": true\n}\n';
    const done010 = fresh('onboarding.json');
    fs.writeFileSync(done010, V010);
    const s = new OnboardingStore(done010);
    check('OB-0.1.0-done-hides: the exact bytes 0.1.0 writes keep the wizard away, and reading them changes nothing', s.shouldShow(false) === false && fs.readFileSync(done010, 'utf8') === V010);
    s.markDone(); // what a start does for a profile with characters
    check('OB-0.1.0-done-rewrite-same: marking a 0.1.0 profile done again leaves its bytes as 0.1.0 wrote them', fs.readFileSync(done010, 'utf8') === V010 && new OnboardingStore(done010).shouldShow(false) === false);
    const never = fresh('onboarding.json');
    const s2 = new OnboardingStore(never);
    check('OB-0.1.0-never-finished-shows: no file (0.1.0 quit mid-wizard, or the page gave up) shows the wizard and writes nothing', s2.shouldShow(false) === true && !fs.existsSync(never));
    s2.markDone();
    check('OB-0.1.0-schema: markDone writes the bytes 0.1.0 writes (no new field)', fs.readFileSync(never, 'utf8') === V010, JSON.stringify(fs.readFileSync(never, 'utf8')));
  }
  {
    // OB-first-run-decision: the host waits for a settled vault state before it decides (cynod answers `probing` while it probes the keychain)
    type St = { available: boolean; reason?: string };
    const run = async (script: St[], chars: number, timeoutMs = 20_000, listRead = true) => {
      let i = 0, t = 0, refreshes = 0;
      const cur = (): St => script[Math.min(i, script.length - 1)];
      const r = await decideFirstRun({ refresh: async () => { refreshes++; i++; return listRead; }, state: () => cur(), characterCount: () => chars, now: () => t, sleep: async ms => { t += ms; }, timeoutMs });
      return { r, refreshes, t };
    };
    const probing = { available: false, reason: 'probing' };
    const p1 = await run([probing, probing, { available: true }], 0);
    check('OB-first-run-decision: probing, then available with no character shows', p1.r === 'show' && p1.refreshes === 2, JSON.stringify(p1));
    check('OB-first-run-decision: probing, then available with characters is done', (await run([probing, { available: true }], 2)).r === 'done');
    check('OB-first-run-decision: sso_unavailable counts as known', (await run([probing, { available: false, reason: 'sso_unavailable' }], 0)).r === 'show' && (await run([{ available: false, reason: 'sso_unavailable' }], 1)).r === 'done');
    check('OB-first-run-decision: a locked keychain neither shows nor marks done', (await run([probing, { available: false, reason: 'keychain_unavailable' }], 0)).r === 'later' && (await run([{ available: false, reason: 'vault_corrupt' }], 0)).r === 'later');
    const to = await run([probing], 0, 5_000);
    check('OB-first-run-decision: probing that never settles gives up after the bound', to.r === 'later' && to.t >= 5_000 && to.t < 6_000, JSON.stringify(to));
    check('OB-first-run-decision: an available vault whose list could not be read answers later (never show a profile that may have characters)', (await run([{ available: true }], 0, 20_000, false)).r === 'later');
    check('OB-first-run-decision: an already settled vault needs one read', (await run([{ available: true }], 0)).refreshes === 1);
  }
  {
    // the permission prompts wait while a hold is on and come one by one when the last hold ends
    const q = new PromptQueue<string>();
    const heard: (string | null)[] = [];
    q.onCurrent(c => heard.push(c ? c.id : null));
    q.hold('onboarding');
    void q.enqueue('a', 'A', 'pa'); void q.enqueue('b', 'B', 'pb');
    check('OB-prompts-hold: nothing is current while the wizard is open', q.current() === null && q.has('a') && q.has('b') && heard.length === 0);
    q.hold('other'); q.release('onboarding');
    check('OB-prompts-hold: another hold keeps them waiting', q.current() === null);
    q.release('other');
    check('OB-prompts-hold: released, the first shows, the second waits', q.current()?.id === 'pa' && heard.join() === 'pa');
    q.hold('onboarding');
    check('OB-prompts-hold: a hold puts the prompt on screen back in line', q.current() === null && heard.join() === 'pa,');
    q.release('onboarding');
    q.release('onboarding');
    check('OB-prompts-hold: and a release without a hold is nothing', q.current()?.id === 'pa');
    q.answer('pa', { decision: 'allow' });
    check('OB-prompts-hold: in order', q.current()?.id === 'pb');
  }
  {
    const a = await build({ chars: [] });
    type Fn = (e: IpcEvt, ...x: unknown[]) => unknown;
    const handlers = new Map<string, Fn>();
    const srv = new HostUiServer({ handle: (ch, fn) => { handlers.set(ch, fn); } }, { log: () => {} });
    const wc = (id: number) => ({ id, send: () => {} });
    srv.attach(wc(1), 'main'); srv.attach(wc(2), 'popout:x' as WindowId); srv.attach(wc(3), OVERVIEW_WINDOW);
    const rows = [{ id: 'p.one', name: 'One', colorClass: 'c-intel', description: 'd', summary: 's', on: true }];
    const set: string[] = []; const fin: boolean[] = []; const lat: boolean[] = [];
    registerCharacters(srv, {
      model: a.model, vault: a.vault, groups: a.groups, rounds: a.rounds,
      onboarding: { state: async () => true, plugins: () => rows, setPlugin: (id, on) => { set.push(`${id}:${on}`); }, finish: (s, l) => { fin.push(s); lat.push(l === true); } },
    });
    const call = async (id: number, method: string, params?: unknown, gesture?: boolean): Promise<HostReply> =>
      await (handlers.get('host:call')!({ sender: { id }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, method, params, gesture)) as HostReply;
    const code = (r: HostReply): string => (r.ok ? 'ok' : r.error.code);
    const st = await call(1, 'onboarding.state', {});
    const pl = await call(1, 'onboarding.plugins', {});
    check('HU-onboarding: the main window asks whether to show and for the plugin rows', st.ok && (st.result as { show: boolean }).show === true && pl.ok && (pl.result as typeof rows)[0].id === 'p.one');
    check('HU-onboarding: the overview window and a pop-out may not', (await Promise.all([2, 3].flatMap(w => ['onboarding.state', 'onboarding.plugins', 'onboarding.setPlugin', 'onboarding.finish'].map(async m => code(await call(w, m, { skipped: true })))))).every(c => c === 'not_permitted') && set.length === 0 && fin.length === 0);
    check('HU-onboarding: setPlugin and finish pass picked fields', code(await call(1, 'onboarding.setPlugin', { id: 'p.one', on: false })) === 'ok' && set.join() === 'p.one:false' && code(await call(1, 'onboarding.finish', { skipped: true })) === 'ok' && fin.join() === 'true' && lat.join() === 'false');
    check('HU-onboarding: finish with later is passed on (the page gave up, nothing is marked done)', code(await call(1, 'onboarding.finish', { skipped: true, later: true })) === 'ok' && lat.join() === 'false,true');
    const bad: [string, unknown][] = [['onboarding.setPlugin', { id: 5, on: true }], ['onboarding.setPlugin', { id: 'p', on: 'yes' }], ['onboarding.setPlugin', {}], ['onboarding.finish', {}], ['onboarding.finish', { skipped: 1 }], ['onboarding.finish', { skipped: true, later: 'yes' }], ['onboarding.setPlugin', null]];
    const codes = await Promise.all(bad.map(async ([m, p]) => code(await call(1, m, p))));
    check('HU-onboarding: malformed params answer bad_params', codes.every(c => c === 'bad_params') && set.length === 1 && fin.length === 2, codes.join());
    // Turning a plugin on here is plugin.enable's effect (a standing grant then starts it with no prompt), so it needs the user's gesture; off needs none
    set.length = 0;
    const onNoG = await call(1, 'onboarding.setPlugin', { id: 'p.one', on: true }, false);
    const onNoFlag = await call(1, 'onboarding.setPlugin', { id: 'p.one', on: true });
    check('HU-onboarding-gesture: setPlugin on without a gesture is not_permitted and sets nothing', code(onNoG) === 'not_permitted' && code(onNoFlag) === 'not_permitted' && set.length === 0, `${code(onNoG)} ${code(onNoFlag)} ${set.join()}`);
    const onG = await call(1, 'onboarding.setPlugin', { id: 'p.one', on: true }, true);
    check('HU-onboarding-gesture: with a gesture it goes through', code(onG) === 'ok' && set.join() === 'p.one:true', `${code(onG)} ${set.join()}`);
    const offNoG = await call(1, 'onboarding.setPlugin', { id: 'p.one', on: false }, false);
    check('HU-onboarding-gesture: off needs no gesture', code(offNoG) === 'ok' && set.join() === 'p.one:true,p.one:false', `${code(offNoG)} ${set.join()}`);
  }

  // ---- HU: a re-authorisation from the overview window is the main window's dialog's to start; round.skipStopped; wizard.pending ----
  {
    const a = await build({ chars: [char(11, NAMES[0], std, true), char(12, NAMES[1], std, true)] });
    await a.vault.ensureScopes();
    type Fn = (e: IpcEvt, ...x: unknown[]) => unknown;
    const handlers = new Map<string, Fn>();
    const srv = new HostUiServer({ handle: (ch, fn) => { handlers.set(ch, fn); } }, { log: () => {} });
    srv.attach({ id: 1, send: () => {} }, 'main'); srv.attach({ id: 3, send: () => {} }, OVERVIEW_WINDOW); srv.attach({ id: 2, send: () => {} }, 'popout:x' as WindowId);
    const asked: (number | undefined)[] = [];
    let pendingReq: { mode: 'add' | 'reauth'; characterId?: number } | null = { mode: 'reauth', characterId: 12 };
    let discord = 0; const discordSeen = (): number => discord;
    registerCharacters(srv, {
      model: a.model, vault: a.vault, groups: a.groups, rounds: a.rounds,
      reauthInMain: id => { asked.push(id); },
      wizard: { setOpen: () => {}, pending: () => { const w = pendingReq; pendingReq = null; return w; } },
      about: { version: '9.8.7', openDiscord: () => { discord++; } },
    });
    const call = async (id: number, method: string, params?: unknown): Promise<HostReply> =>
      await (handlers.get('host:call')!({ sender: { id }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, method, params)) as HostReply;
    const code = (r: HostReply): string => (r.ok ? 'ok' : r.error.code);
    const r1 = await call(3, 'round.reauth', { characterId: 12 });
    check('HU-characters-reauth-in-main: from the overview window the host starts no round and the main window\'s dialog does', r1.ok && r1.result === null && asked.join() === '12' && a.rounds.currentView() === null && a.fake.waits().length === 0);
    check('HU-characters-reauth-in-main: a non-boolean resume is bad_params from the overview window too, and nothing is handed over', code(await call(3, 'round.reauth', { characterId: 12, resume: 'yes' })) === 'bad_params' && asked.length === 1, String(asked.length));
    check('HU-characters-reauth-in-main: an unknown character is still not_found', code(await call(3, 'round.reauth', { characterId: 99 })) === 'not_found' && asked.length === 1);
    const r2 = await call(1, 'round.reauth', {});
    check('HU-characters-reauth-in-main: the main window starts its own round', r2.ok && a.rounds.currentView()?.kind === 'reauth');
    check('HU-characters-skip-stopped: busy while a round is open', code(await call(1, 'round.skipStopped', { chain: false, characterId: 12 })) === 'busy');
    await a.rounds.cancel(); await settle();
    check('HU-characters-skip-stopped: bad params', code(await call(1, 'round.skipStopped', {})) === 'bad_params' && code(await call(1, 'round.skipStopped', { chain: true })) === 'bad_params' && code(await call(1, 'round.skipStopped', { chain: true, characterId: -1 })) === 'bad_params' && code(await call(2, 'round.skipStopped', { chain: false, characterId: 12 })) === 'not_permitted' && code(await call(3, 'round.skipStopped', { chain: true, characterId: 12 })) === 'not_permitted');
    check('HU-about: info answers the version and open takes only the fixed word, from the main window only',
      JSON.stringify((await call(1, 'about.info', {}) as { result: unknown }).result) === '{"version":"9.8.7"}' && code(await call(3, 'about.info', {})) === 'not_permitted' && code(await call(2, 'about.open', { what: 'discord' })) === 'not_permitted'
      && code(await call(1, 'about.open', { what: 'https://evil.example' })) === 'bad_params' && code(await call(1, 'about.open', {})) === 'bad_params' && discordSeen() === 0
      && code(await call(1, 'about.open', { what: 'discord', url: 'https://evil.example' })) === 'ok' && discordSeen() === 1);
    check('HU-characters-wizard-pending: handed over once, main window only', code(await call(3, 'wizard.pending', {})) === 'not_permitted' && JSON.stringify((await call(1, 'wizard.pending', {}) as { result: unknown }).result) === '{"mode":"reauth","characterId":12}'
      && (await call(1, 'wizard.pending', {}) as { result: unknown }).result === null);
  }

  // ---- the seam: a test-build product runs on a scripted vault --------------------------------------------------------
  {
    // `startProduct({ vaultCall })` builds exactly this: the VaultService on the fake RPC, the model and the rounds on top of it.
    // the real wiring of startProduct is checked by --test=characters-seam; here the same stack on the same fake
    const a = await build({ chars: [char(11, NAMES[0]), char(12, NAMES[1], std.slice(2))] });
    a.fake.vaultStatus = { available: false, reason: 'keychain_unavailable' };
    a.vault.setState({ available: false, reason: 'keychain_unavailable' });
    a.fake.vaultStatus = { available: true };
    const listsBefore = a.fake.calls.filter(c => c.method === 'vault.list').length;
    await a.vault.ensureScopes();
    check('SEAM-fake-vault: ensureScopes reads the scripted vault again and the model follows', a.fake.calls.filter(c => c.method === 'vault.list').length > listsBefore && a.model.view().characters[1].needsReauth && a.vault.queue().length === 1);
  }

  // ---- CM-prefs-locked ----------------------------------------------------------------------------------------------
  {
    const f = fresh('characters-ui.json');
    fs.writeFileSync(f, JSON.stringify({ version: 1, mode: 'cards', chips: { g1: false }, overview: {} }));
    const before = fs.readFileSync(f, 'utf8');
    const p = new CharactersUiPrefs(f, { readFileSync: () => { throw Object.assign(new Error('locked'), { code: 'EBUSY' }); }, win32: true, sleep: () => {} });
    p.setMode('rows'); p.setCollapsed('chips', 'g2', true);
    check('CM-prefs-locked: a busy file keeps the session\'s choices in memory and is never overwritten',
      p.mode() === 'rows' && p.collapsed('chips', 'g2') === true && fs.readFileSync(f, 'utf8') === before && !fs.readdirSync(path.dirname(f)).some(x => x.includes('.corrupt-')));
  }

  {
    const f = fresh('characters-ui.json');
    const newer = JSON.stringify({ version: 2, mode: 'cards', future: true });
    fs.writeFileSync(f, newer);
    const p = new CharactersUiPrefs(f);
    p.setMode('cards'); p.setCollapsed('chips', 'g1', true);
    check('CM-prefs-locked: a file from a newer version is kept as it is, not treated as corrupt', fs.readFileSync(f, 'utf8') === newer && p.collapsed('chips', 'g1') === true && !fs.readdirSync(path.dirname(f)).some(x => x.includes('.corrupt-')));
  }

  // ---- CM-group-move-atomic ----------------------------------------------------------------------------------------
  {
    const a = await build({ chars: [char(11, NAMES[0])] });
    const full = a.groups.create('Full'), mine = a.groups.create('Mine');
    a.groups.setMembers(full.id, Array.from({ length: 1024 }, (_, i) => 5000 + i));
    a.groups.setMembers(mine.id, [11]);
    let changes = 0; a.groups.onChange(() => { changes++; });
    let err = '';
    try { a.groups.moveMember(11, full.id); } catch (e) { err = (e as { code?: string }).code ?? ''; }
    check('CM-group-move-atomic: a move that fails leaves every group as it was', err === 'bad_params' && a.groups.list()[1].characterIds.join() === '11' && changes === 0, `${err} ${changes}`);
    const g3 = a.groups.create('Other'); changes = 0;
    a.groups.moveMember(11, g3.id);
    check('CM-group-move-atomic: a move is one change and one write', changes === 1 && a.groups.list().map(g => g.characterIds.length).join() === '1024,0,1');
  }

  // ---- HU-turnon: the Characters page turn-on and a plugin's characters.open ask the per-character scopes of one character -----
  {
    // the "corporation data" group of the registry's per-character scopes (write_fittings is the "saving fittings" group)
    const CORP = (esiScopes.perCharacter as string[]).filter(s => (esiScopes.perCharacterGroups as Record<string, string>)[s] === 'corporation data');
    const FIT_OPT = ['esi-skills.read_skills.v1', 'esi-clones.read_implants.v1', 'esi-clones.read_clones.v1'];
    const grantOf = (pluginId: string, characters: GrantView['characters'], esi: string[], optional: string[], selected: number[] = []) =>
      vaultGrants([{ pluginId, granted: { characters, selected, esi } }], () => true, () => ({ required: esi.filter(s => !optional.includes(s)), optional }))[0];
    const grants = [grantOf('assets', 'all', ['esi-assets.read_assets.v1', ...CORP], CORP), grantOf('fitmanager', 'all', ['esi-fittings.read_fittings.v1', ...FIT_OPT], FIT_OPT),
      grantOf('corpsel', 'selected', CORP, CORP, [11])];
    const a = await build({ chars: [char(11, NAMES[0]), char(12, NAMES[1]), char(13, NAMES[2])], grants: () => grants });
    await a.vault.ensureScopes();
    type Fn = (e: IpcEvt, ...x: unknown[]) => unknown;
    const handlers = new Map<string, Fn>();
    const srv = new HostUiServer({ handle: (ch, fn) => { handlers.set(ch, fn); } }, { log: () => {} });
    const wc = (id: number) => ({ id, send: () => {} });
    srv.attach(wc(1), 'main'); srv.attach(wc(3), OVERVIEW_WINDOW); srv.attach(wc(2), 'popout:x' as WindowId);
    const asks = new ReauthAsks();
    const toMain: unknown[] = [];
    registerCharacters(srv, {
      model: a.model, vault: a.vault, groups: a.groups, rounds: a.rounds, reauthAsker: (id, ask) => asks.asker(id, ask), reauthInMain: id => { toMain.push(id); },
      pluginName: id => ({ assets: 'Assets', fitmanager: 'Fit manager', corpsel: 'Corp sel' } as Record<string, string>)[id] ?? id,
    });
    const call = async (id: number, method: string, params?: unknown): Promise<HostReply> =>
      await (handlers.get('host:call')!({ sender: { id }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, method, params)) as HostReply;
    const code = (r: HostReply): string => (r.ok ? 'ok' : r.error.code);
    const begins = () => a.fake.calls.filter(c => c.method === 'vault.beginAdd').map(c => c.params as { scopes: string[]; expect?: number });
    const labels = ['Read your corporation roles', 'Read corporation assets', 'Read corporation divisions', 'Read corporation market orders', 'Read corporation industry jobs', 'Read corporation wallets', 'Read corporation blueprints'];
    const end = async () => { await call(1, 'round.cancel', {}); await settle(); };
    const j = (v: unknown) => JSON.stringify(v);

    const r1 = await call(1, 'round.reauth', { characterId: 12, turnOn: 'assets', group: 'corporation data' });
    const v1 = (r1.ok ? r1.result : null) as { adds?: { plugin: string; scopes: string[] }; reason?: string; expect?: string } | null;
    const b1 = begins()[0];
    check('HU-turnon: Turn on asks held + the seven of that character, pinned; the view lists what it adds and reads more access needed',
      r1.ok && b1?.expect === 12 && CORP.every(s => b1.scopes.includes(s)) && v1?.adds?.plugin === 'Assets' && j([...(v1?.adds?.scopes ?? [])].sort()) === j([...labels].sort())
        && v1?.reason === 'more access needed' && a.vault.characters().find(c => c.id === 12)!.optional.find(o => o.pluginId === 'assets')?.asked === true,
      JSON.stringify({ adds: v1?.adds, reason: v1?.reason }));
    await end();
    check('HU-turnon: a cancelled turn-on leaves nothing queued and the line off again', a.vault.reauthCount() === 0 && a.vault.characters().find(c => c.id === 12)!.optional.find(o => o.pluginId === 'assets')?.asked === false,
      JSON.stringify(a.vault.queue()));
    const n = begins().length;
    check('HU-turnon: a plugin that is not registered or holds no grant is not_found', code(await call(1, 'round.reauth', { characterId: 12, turnOn: 'nope', group: 'corporation data' })) === 'not_found');
    check('HU-turnon: a grant that does not cover the character is not_found', code(await call(1, 'round.reauth', { characterId: 12, turnOn: 'corpsel', group: 'corporation data' })) === 'not_found');
    check('HU-turnon: a plugin with nothing to turn on (Fit manager) is bad_params', code(await call(1, 'round.reauth', { characterId: 12, turnOn: 'fitmanager', group: 'corporation data' })) === 'bad_params');
    check('HU-turnon: turnOn beside byPlugin, beside resume, without a character, not a string: bad_params',
      code(await call(1, 'round.reauth', { characterId: 12, turnOn: 'assets', group: 'corporation data', byPlugin: true })) === 'bad_params' && code(await call(1, 'round.reauth', { characterId: 12, turnOn: 'assets', group: 'corporation data', byPlugin: false })) === 'bad_params'
        && code(await call(1, 'round.reauth', { characterId: 12, turnOn: 'assets', group: 'corporation data', resume: false })) === 'bad_params' && code(await call(1, 'round.reauth', { turnOn: 'assets', group: 'corporation data' })) === 'bad_params'
        && code(await call(1, 'round.reauth', { characterId: 12, turnOn: 7, group: 'corporation data' })) === 'bad_params' && code(await call(1, 'round.reauth', { characterId: 12, turnOn: '', group: 'corporation data' })) === 'bad_params');
    check('HU-turnon: the overview window (no line there) and a pop-out are refused, nothing is handed to the main window',
      code(await call(3, 'round.reauth', { characterId: 12, turnOn: 'assets', group: 'corporation data' })) === 'not_permitted' && code(await call(2, 'round.reauth', { characterId: 12, turnOn: 'assets', group: 'corporation data' })) === 'not_permitted' && toMain.length === 0);
    check('HU-turnon: an unknown character is not_found', code(await call(1, 'round.reauth', { characterId: 99, turnOn: 'assets', group: 'corporation data' })) === 'not_found');
    check('HU-turnon: no refused call started a round', begins().length === n, String(begins().length - n));
    check('HU-turnon: turnOn without a group, a group without turnOn, a group that is not a non-empty string: bad_params, no round (Fit L8 review M1)',
      code(await call(1, 'round.reauth', { characterId: 12, turnOn: 'assets' })) === 'bad_params' && code(await call(1, 'round.reauth', { characterId: 12, group: 'corporation data' })) === 'bad_params'
        && code(await call(1, 'round.reauth', { characterId: 12, turnOn: 'assets', group: 7 })) === 'bad_params' && code(await call(1, 'round.reauth', { characterId: 12, turnOn: 'assets', group: '' })) === 'bad_params'
        && begins().length === n, String(begins().length - n));

    // a plugin's characters.open: the host recorded which plugin asked; the renderer only sends back the number of that ask
    const k13 = asks.record(13, 'assets');
    const r2 = await call(1, 'round.reauth', { characterId: 13, byPlugin: true, ask: k13 });
    const b2 = begins()[n];
    const v2 = (r2.ok ? r2.result : null) as { adds?: { plugin: string; scopes: string[] }; reason?: string } | null;
    check('HU-turnon-by-plugin: characters.open reauth asks the asking plugin\'s per-character scopes of that character',
      r2.ok && b2?.expect === 13 && CORP.every(s => b2.scopes.includes(s)) && v2?.adds?.plugin === 'Assets' && v2?.reason === 'more access needed', JSON.stringify({ adds: v2?.adds, reason: v2?.reason }));
    a.fake.finishWait((r2.ok ? (r2.result as { roundId: string }) : { roundId: '' }).roundId, { code: 'timeout' }); await settle();
    await a.vault.ensureScopes();
    check('HU-turnon-by-plugin: unpinned (L-1): timed out, nothing else missing, the item goes', !a.vault.queue().some(i => i.characterId === 13 && i.state !== 'done'), JSON.stringify(a.vault.queue()));
    const k11 = asks.record(11, 'fitmanager');
    const r3 = await call(1, 'round.reauth', { characterId: 11, byPlugin: true, ask: k11, pluginId: 'assets', turnOnBy: 'assets' });
    const b3 = begins()[n + 1];
    const v3 = (r3.ok ? r3.result : null) as { adds?: unknown; reason?: string } | null;
    check('HU-turnon-by-plugin: a plugin without per-character scopes (Fit) asks what it asked before; a plugin id from the renderer is ignored',
      r3.ok && b3?.expect === 11 && !CORP.some(s => b3.scopes.includes(s)) && v3?.adds === undefined && v3?.reason === 'sign-in no longer valid', JSON.stringify({ adds: v3?.adds, reason: v3?.reason }));
    await end();
    const r4 = await call(1, 'round.reauth', { characterId: 12, byPlugin: true });
    const b4 = begins()[n + 2];
    check('HU-turnon-by-plugin: with no recorded asker byPlugin adds nothing',
      r4.ok && b4?.expect === 12 && !CORP.some(s => b4.scopes.includes(s)), JSON.stringify(b4?.scopes.filter(s => !std.includes(s))));
    await end();
    // A second characters.open for the same character while the dialog shows the first does not take the first one's round over;
    // an ask made for another character, or one the dialog never got, adds nothing
    const kA = asks.record(12, 'assets'), kB = asks.record(12, 'fitmanager');
    const r5 = await call(1, 'round.reauth', { characterId: 12, byPlugin: true, ask: kA });
    const v5 = (r5.ok ? r5.result : null) as { adds?: { plugin: string } } | null;
    check('HU-turnon-ask: the dialog\'s ask (A) is credited, not the later ask for the same character (B)', r5.ok && v5?.adds?.plugin === 'Assets' && CORP.every(s => begins()[n + 3]?.scopes.includes(s)), JSON.stringify(v5?.adds));
    await end();
    const r6 = await call(1, 'round.reauth', { characterId: 13, byPlugin: true, ask: kA });
    check('HU-turnon-ask: an ask made for another character adds nothing', r6.ok && !CORP.some(s => begins()[n + 4]?.scopes.includes(s)), code(r6));
    await end();
    check('HU-turnon-ask: ask is a positive integer and needs byPlugin: else bad_params',
      code(await call(1, 'round.reauth', { characterId: 12, byPlugin: true, ask: 'x' })) === 'bad_params' && code(await call(1, 'round.reauth', { characterId: 12, byPlugin: true, ask: 0 })) === 'bad_params'
        && code(await call(1, 'round.reauth', { characterId: 12, byPlugin: true, ask: 1.5 })) === 'bad_params' && code(await call(1, 'round.reauth', { characterId: 12, ask: kB })) === 'bad_params'
        && code(await call(1, 'round.reauth', { characterId: 12, byPlugin: false, ask: kB })) === 'bad_params' && begins().length === n + 5);
    const bounded = new ReauthAsks();
    const first = bounded.record(12, 'assets');
    for (let i = 0; i < 40; i++) bounded.record(12, 'fitmanager');
    const kept = bounded.record(12, 'assets');
    bounded.clear();
    const afterClear = bounded.asker(12, kept);
    check('HU-turnon-ask: the list keeps the newest 32 asks; clear() forgets them all', new ReauthAsks().asker(12, undefined) === undefined && afterClear === undefined
      && ((): boolean => { const b = new ReauthAsks(); const f = b.record(12, 'a'); for (let i = 0; i < 32; i++) b.record(12, 'b'); const l = b.record(12, 'c'); return b.asker(12, f) === undefined && b.asker(12, l) === 'c'; })() && first === 1);

    check('HU-turnon-reason: reauthReason reads more access needed when the round asks a scope the token lacks, else sign-in no longer valid',
      reauthReason(std, [...std, CORP[0]]) === 'more access needed' && reauthReason(std, std) === 'sign-in no longer valid' && reauthReason(std, std.slice(2)) === 'sign-in no longer valid');
  }

  // ---- HU-turnon-groups: a plugin holding both groups has two Characters lines; each Turn on, through round.reauth, asks its own group only.
  // ---- HU-reauth-no-write: a plugin's characters.open re-authorisation never adds write_fittings.
  {
    const WF = 'esi-fittings.write_fittings.v1', RF = 'esi-fittings.read_fittings.v1', WF_LABEL = 'Save and delete your saved fittings';
    const CORP = (esiScopes.perCharacter as string[]).filter(s => (esiScopes.perCharacterGroups as Record<string, string>)[s] === 'corporation data');
    const grantOf = (pluginId: string, esi: string[], optional: string[]) =>
      vaultGrants([{ pluginId, granted: { characters: 'all', selected: [], esi } }], () => true, () => ({ required: esi.filter(s => !optional.includes(s)), optional }))[0];
    // "both" holds the six and write_fittings; "fitw" reads fittings and holds write_fittings. The third character's token lacks read_fittings (a stale read scope).
    const grants = [grantOf('both', ['esi-assets.read_assets.v1', ...CORP, WF], [...CORP, WF]), grantOf('fitw', [RF, WF], [WF])];
    const a = await build({ chars: [char(11, NAMES[0]), char(12, NAMES[1]), char(13, NAMES[2], std.filter(s => s !== RF))], grants: () => grants });
    await a.vault.ensureScopes();
    type Fn = (e: IpcEvt, ...x: unknown[]) => unknown;
    const handlers = new Map<string, Fn>();
    const srv = new HostUiServer({ handle: (ch, fn) => { handlers.set(ch, fn); } }, { log: () => {} });
    srv.attach({ id: 1, send: () => {} }, 'main');
    const asks = new ReauthAsks();
    registerCharacters(srv, {
      model: a.model, vault: a.vault, groups: a.groups, rounds: a.rounds, reauthAsker: (id, ask) => asks.asker(id, ask),
      pluginName: id => ({ both: 'Both', fitw: 'Fit writer' } as Record<string, string>)[id] ?? id,
    });
    const call = async (method: string, params?: unknown): Promise<HostReply> =>
      await (handlers.get('host:call')!({ sender: { id: 1 }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, method, params)) as HostReply;
    const code = (r: HostReply): string => (r.ok ? 'ok' : r.error.code);
    const begins = () => a.fake.calls.filter(c => c.method === 'vault.beginAdd').map(c => c.params as { scopes: string[]; expect?: number });
    const end = async () => { await call('round.cancel', {}); await settle(); };
    const addsOf = (r: HostReply) => ((r.ok ? r.result : null) as { adds?: { plugin: string; scopes: string[] } } | null)?.adds;
    const j = (v: unknown) => JSON.stringify(v);
    const lines = (id: number) => (a.model.view().characters.find(c => c.id === id)!.optional ?? []).map(o => `${o.pluginId}:${o.group}:${o.state}`);
    const corpLabels = (a.model.view().characters.find(c => c.id === 12)!.optional ?? []).find(o => o.group === 'corporation data')?.scopes.map(x => x.label) ?? [];

    // The page's ids of a line (settings-characters.ts optLine and openOptional; PAR-co-ids pins that form): the character, the plugin and the group
    const view = a.model.view().characters;
    const ids = view.flatMap(c => (c.optional ?? []).flatMap(o => ['optline', 'opt', 'optturn'].map(k => `${k}:${c.id}:${o.pluginId}:${o.group}`)));
    check('HU-turnon-groups: a plugin holding both groups has two lines, one per group, each carrying its group; every line\'s page ids are unique',
      j(lines(12)) === j(['both:corporation data:off', 'both:saving fittings:off', 'fitw:saving fittings:off']) && view.every(c => c.optional?.length === 3)
        && corpLabels.length === 7 && ids.length === 27 && new Set(ids).size === ids.length, j([lines(12), ids.length, new Set(ids).size]));
    const n0 = begins().length;
    const r1 = await call('round.reauth', { characterId: 12, turnOn: 'both', group: 'saving fittings' });
    const b1 = begins()[n0];
    check('HU-turnon-groups: Turn on from the saving fittings line asks write_fittings only, no corporation scope; the Adds note lists it alone; only that line waits',
      r1.ok && b1?.expect === 12 && b1.scopes.includes(WF) && !CORP.some(s => b1.scopes.includes(s)) && j(addsOf(r1)) === j({ plugin: 'Both', scopes: [WF_LABEL] })
        && j(lines(12)) === j(['both:corporation data:off', 'both:saving fittings:asked', 'fitw:saving fittings:off']),
      j({ adds: addsOf(r1), lines: lines(12), extra: b1?.scopes.filter(s => !std.includes(s)) }));
    await end();
    const r2 = await call('round.reauth', { characterId: 12, turnOn: 'both', group: 'corporation data' });
    const b2 = begins()[n0 + 1];
    check('HU-turnon-groups: Turn on from the corporation data line asks the six only, no write_fittings; the Adds note lists the six; only that line waits',
      r2.ok && b2?.expect === 12 && CORP.every(s => b2.scopes.includes(s)) && !b2.scopes.includes(WF) && j([...(addsOf(r2)?.scopes ?? [])].sort()) === j([...corpLabels].sort())
        && j(lines(12)) === j(['both:corporation data:asked', 'both:saving fittings:off', 'fitw:saving fittings:off']),
      j({ adds: addsOf(r2), lines: lines(12), extra: b2?.scopes.filter(s => !std.includes(s)) }));
    await end();
    check('HU-turnon-groups: a group the plugin holds no line of is bad_params and starts no round',
      code(await call('round.reauth', { characterId: 12, turnOn: 'fitw', group: 'corporation data' })) === 'bad_params'
        && code(await call('round.reauth', { characterId: 12, turnOn: 'both', group: 'nope' })) === 'bad_params' && begins().length === n0 + 2, String(begins().length - n0));

    // characters.open {reauth: true} of the character with the stale read scope, by the plugin that holds write_fittings: the read scope, never write_fittings
    const r3 = await call('round.reauth', { characterId: 13, byPlugin: true, ask: asks.record(13, 'fitw') });
    const b3 = begins()[n0 + 2];
    check('HU-reauth-no-write: a plugin\'s re-authorisation of a character with a stale read scope asks that scope, never write_fittings',
      r3.ok && b3?.expect === 13 && b3.scopes.includes(RF) && !b3.scopes.includes(WF), j(b3?.scopes.filter(s => !std.includes(s))));
    check('HU-reauth-no-write: that dialog has no Adds note (nothing per character is added)', r3.ok && addsOf(r3) === undefined, j(addsOf(r3)));
    await end();
    const r4 = await call('round.reauth', { characterId: 12, byPlugin: true, ask: asks.record(12, 'both') });
    const b4 = begins()[n0 + 3];
    check('HU-reauth-no-write: a plugin holding both groups adds its six corporation scopes and never write_fittings',
      r4.ok && b4?.expect === 12 && CORP.every(s => b4.scopes.includes(s)) && !b4.scopes.includes(WF), j(b4?.scopes.filter(s => !std.includes(s))));
    check('HU-reauth-no-write: its Adds note lists the six, never saving fittings',
      r4.ok && j([...(addsOf(r4)?.scopes ?? [])].sort()) === j([...corpLabels].sort()) && !(addsOf(r4)?.scopes ?? []).includes(WF_LABEL), j(addsOf(r4)));
    await end();
  }

  // ---- CH-m4: blueprint details per character, and corporation data that gained a scope ------------
  {
    const GROUPS = esiScopes.perCharacterGroups as Record<string, string>;
    const BP = 'esi-characters.read_blueprints.v1', CBP = 'esi-corporations.read_blueprints.v1', CDIV = 'esi-corporations.read_divisions.v1';
    const CORP7 = ['esi-characters.read_corporation_roles.v1', 'esi-assets.read_corporation_assets.v1', CDIV,
      'esi-markets.read_corporation_orders.v1', 'esi-industry.read_corporation_jobs.v1', 'esi-wallet.read_corporation_wallets.v1', CBP]; // the manifest's order
    const CORP6 = CORP7.filter(s => s !== CBP);
    const REQ = ['esi-assets.read_assets.v1'];
    const grantOf = (esi: string[], optional: string[]) =>
      vaultGrants([{ pluginId: 'assets', granted: { characters: 'all', selected: [], esi } }], () => true, () => ({ required: esi.filter(s => !optional.includes(s)), optional }))[0];
    const LABELS7 = 'Read your corporation roles, Read corporation assets, Read corporation divisions, Read corporation market orders, Read corporation industry jobs, Read corporation wallets, Read corporation blueprints';
    // 11: none; 12: the first six; 13: the six without divisions (two missing once the plugin holds the seven)
    const list = { g: [grantOf([...REQ, ...CORP6], [...CORP6, BP, CBP])] }; // the older record: the six allowed
    const a = await build({ chars: [char(11, NAMES[0]), char(12, NAMES[1], [...std, ...CORP6]), char(13, NAMES[2], [...std, ...CORP6.filter(s => s !== CDIV)])], grants: () => list.g });
    await a.vault.ensureScopes();
    const rowOf = (id: number) => a.model.view().characters.find(c => c.id === id)!;
    const corp = (id: number) => rowOf(id).optional?.find(o => o.group === 'corporation data');
    const bp = (id: number) => rowOf(id).optional?.find(o => o.group === 'blueprint details');
    check('CH-m4-not-yet: before the update is allowed (or after Not now) a character with the six reads on; no blueprint details line',
      corp(12)?.state === 'on' && corp(12)?.line === 'Plugin assets: corporation data · on' && bp(12) === undefined && GROUPS[CBP] === 'corporation data', JSON.stringify(rowOf(12).optional?.map(o => [o.state, o.line])));
    list.g = [grantOf([...REQ, ...CORP7, BP], [...CORP6, BP, CBP])]; // the update's Allow: both rows on
    await a.vault.ensureScopes({ pluginId: 'assets' });
    const c12 = corp(12);
    check('CH-m4-more: a character with the six now reads "1 more permission needed" with Turn on; its title names the seven, its popup only the missing one (m4-3, m4-3b)',
      c12?.state === 'partial' && c12.line === 'Plugin assets: corporation data · 1 more permission needed' && c12.title === LABELS7
        && c12.turnOn === `Turn on corporation data from Plugin assets for ${NAMES[1]}` && c12.head === `${NAMES[1]} · Plugin assets, corporation data`
        && JSON.stringify(c12.scopes) === JSON.stringify([{ id: CBP, label: 'Read corporation blueprints' }]) && c12.only === `Only ${NAMES[1]} is re-authorised. Every permission it holds stays.`,
      JSON.stringify(c12 && [c12.state, c12.line, c12.scopes]));
    check('CH-m4-more-plural: two missing read "2 more permissions needed"; none held reads off with all seven in its popup',
      corp(13)?.state === 'partial' && corp(13)?.line === 'Plugin assets: corporation data · 2 more permissions needed' && corp(13)?.scopes.map(x => x.id).join() === [CDIV, CBP].join()
        && corp(11)?.state === 'off' && corp(11)?.line === 'Plugin assets: corporation data · off' && corp(11)?.scopes.map(x => x.id).join() === CORP7.join(),
      JSON.stringify([corp(13)?.line, corp(13)?.scopes, corp(11)?.line]));
    check('CH-m4-blueprints: blueprint details is a line of its own after corporation data, off with Turn on, titled by its label (m4-1)',
      rowOf(11).optional?.map(o => o.group).join() === 'corporation data,blueprint details' && bp(11)?.state === 'off' && bp(11)?.line === 'Plugin assets: blueprint details · off'
        && bp(11)?.title === 'Read your blueprints' && bp(11)?.turnOn === `Turn on blueprint details from Plugin assets for ${NAMES[0]}` && bp(11)?.scopes.map(x => x.id).join() === BP);
    const v = await a.rounds.startReauth(12, false, true, { scopes: [CBP], plugin: 'Assets', pluginId: 'assets' });
    check('CH-m4-more-asked: while its turn-on waits the line reads waiting for the sign-in; blueprint details stays off',
      v !== null && corp(12)?.state === 'asked' && corp(12)?.line === 'Plugin assets: corporation data · waiting for the sign-in' && bp(12)?.state === 'off', JSON.stringify(rowOf(12).optional?.map(o => [o.state, o.line])));
    a.fake.vaultFull = [char(11, NAMES[0]), char(12, NAMES[1], [...std, ...CORP7]), char(13, NAMES[2], [...std, ...CORP6.filter(s => s !== CDIV)])];
    a.fake.finishWait(v!.roundId, { character: char(12, NAMES[1], [...std, ...CORP7]) }); await settle();
    check('CH-m4-more-on: after the round the line is on and the subtitle counts the seven',
      corp(12)?.state === 'on' && corp(12)?.line === 'Plugin assets: corporation data · on' && rowOf(12).scopeCount === std.length + 7, String(rowOf(12).scopeCount));
    list.g = [grantOf([...REQ, ...CORP6], [...CORP6, BP, CBP])]; // Not now on both rows (or a row switched off): the plugin holds the six
    check('CH-m4-not-now: with corporation blueprints declined the character with the seven reads on; one holding five of the six needs 1 more',
      corp(12)?.state === 'on' && corp(13)?.line === 'Plugin assets: corporation data \u00b7 1 more permission needed' && rowOf(11).optional?.length === 1 && bp(11) === undefined,
      JSON.stringify(rowOf(13).optional?.map(o => [o.state, o.line])));
  }

  // ---- CH-p5c: structure markets per character, the one group no read bundle holds -------------------------
  // HU-p5c-by-plugin is the discriminating test, through the host UI's round.reauth, of asking only the scopes of the named group: a plugin holding corporation data and structure markets; a
  // plugin's characters.open with reauth: true asks only the corporation scopes; Turn on of structure markets asks only structure_markets.
  {
    const SM = 'esi-markets.structure_markets.v1';
    const CORP7 = ['esi-characters.read_corporation_roles.v1', 'esi-assets.read_corporation_assets.v1', 'esi-corporations.read_divisions.v1',
      'esi-markets.read_corporation_orders.v1', 'esi-industry.read_corporation_jobs.v1', 'esi-wallet.read_corporation_wallets.v1', 'esi-corporations.read_blueprints.v1'];
    const REQ = ['esi-assets.read_assets.v1'];
    const grantOf = (esi: string[], optional: string[]) =>
      vaultGrants([{ pluginId: 'assets', granted: { characters: 'all', selected: [], esi } }], () => true, () => ({ required: esi.filter(s => !optional.includes(s)), optional }))[0];
    const list = { g: [grantOf([...REQ, ...CORP7, SM], [...CORP7, SM])] };
    // 11: none; 12: structure markets on; 13: none
    const a = await build({ chars: [char(11, NAMES[0]), char(12, NAMES[1], [...std, SM]), char(13, NAMES[2])], grants: () => list.g });
    await a.vault.ensureScopes();
    const rowOf = (id: number) => a.model.view().characters.find(c => c.id === id)!;
    const sm = (id: number) => rowOf(id).optional?.find(o => o.group === 'structure markets');
    check('CH-p5c-lines (m4-2): structure markets is a line of its own after corporation data; off with Turn on, titled Read markets in structures; on for the character holding it',
      rowOf(11).optional?.map(o => o.group).join() === 'corporation data,structure markets' && sm(11)?.state === 'off' && sm(11)?.line === 'Plugin assets: structure markets · off'
        && sm(11)?.title === 'Read markets in structures' && sm(11)?.turnOn === `Turn on structure markets from Plugin assets for ${NAMES[0]}` && sm(11)?.scopes.map(x => x.id).join() === SM
        && sm(12)?.state === 'on' && sm(12)?.line === 'Plugin assets: structure markets · on' && rowOf(12).scopeCount === std.length + 1 && a.vault.queue().length === 0,
      JSON.stringify([rowOf(11).optional?.map(o => [o.state, o.line, o.title]), sm(12)?.line, rowOf(12).scopeCount]));
    type Fn = (e: IpcEvt, ...x: unknown[]) => unknown;
    const handlers = new Map<string, Fn>();
    const srv = new HostUiServer({ handle: (ch, fn) => { handlers.set(ch, fn); } }, { log: () => {} });
    srv.attach({ id: 1, send: () => {} }, 'main');
    const asks = new ReauthAsks();
    registerCharacters(srv, { model: a.model, vault: a.vault, groups: a.groups, rounds: a.rounds, reauthAsker: (id, ask) => asks.asker(id, ask), pluginName: () => 'Assets' });
    const call = async (method: string, params?: unknown): Promise<HostReply> =>
      await (handlers.get('host:call')!({ sender: { id: 1 }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, method, params)) as HostReply;
    const begins = () => a.fake.calls.filter(c => c.method === 'vault.beginAdd').map(c => c.params as { scopes: string[]; expect?: number });
    const end = async () => { await call('round.cancel', {}); await settle(); };
    const n = begins().length;
    const r1 = await call('round.reauth', { characterId: 11, byPlugin: true, ask: asks.record(11, 'assets') });
    const b1 = begins()[n];
    const v1 = (r1.ok ? r1.result : null) as { adds?: { plugin: string; scopes: string[] } } | null;
    check('HU-p5c-by-plugin: a plugin\'s characters.open re-authorisation (reauth: true) asks the corporation scopes of that character, never structure_markets',
      r1.ok && b1?.expect === 11 && CORP7.every(s => b1.scopes.includes(s)) && !b1.scopes.includes(SM) && !(v1?.adds?.scopes ?? []).includes('Read markets in structures')
        && (v1?.adds?.scopes ?? []).length === 7, JSON.stringify([b1?.scopes.filter(s => !std.includes(s)), v1?.adds]));
    await end();
    const r2 = await call('round.reauth', { characterId: 13, turnOn: 'assets', group: 'structure markets' });
    const b2 = begins()[n + 1];
    const v2 = (r2.ok ? r2.result : null) as { adds?: { plugin: string; scopes: string[] }; reason?: string } | null;
    check('HU-p5c-turnon: Turn on for structure markets asks only structure_markets beyond what the character holds; the view adds Read markets in structures alone',
      r2.ok && b2?.expect === 13 && JSON.stringify(b2.scopes.filter(s => !std.includes(s))) === JSON.stringify([SM]) && JSON.stringify(v2?.adds?.scopes) === JSON.stringify(['Read markets in structures'])
        && v2?.reason === 'more access needed' && sm(13)?.state === 'asked' && sm(13)?.line === 'Plugin assets: structure markets · waiting for the sign-in',
      JSON.stringify([b2?.scopes.filter(s => !std.includes(s)), v2?.adds, sm(13)?.line]));
    await end();
    // m4-2b: All read-only scopes holds the corporation scopes, not structure_markets: only the structure markets line is drawn; Everything draws none
    await a.vault.setBundle('allRead');
    const underAllRead = rowOf(11).optional?.map(o => `${o.group}:${o.state}`).join();
    await a.vault.setBundle('everything');
    const underEverything = rowOf(11).optional?.length ?? 0;
    await a.vault.setBundle('standard');
    check('CH-p5c-allread (m4-2b): under All read-only scopes only the structure markets line is drawn, off with Turn on; under Everything no line',
      underAllRead === 'structure markets:off' && underEverything === 0, JSON.stringify([underAllRead, underEverything]));
  }

  // ---- CH-optional-lines: the Characters page line per state, its accessible name, the subtitle count after a turn-on -------
  {
    const CORP = (esiScopes.perCharacter as string[]).filter(s => (esiScopes.perCharacterGroups as Record<string, string>)[s] === 'corporation data');
    const grantOf = (pluginId: string, characters: GrantView['characters'], esi: string[], optional: string[]) =>
      vaultGrants([{ pluginId, granted: { characters, selected: [], esi } }], () => true, () => ({ required: esi.filter(s => !optional.includes(s)), optional }))[0];
    // The manifest's order, which the line and the popup keep
    const ORDERED = ['esi-characters.read_corporation_roles.v1', 'esi-assets.read_corporation_assets.v1', 'esi-corporations.read_divisions.v1',
      'esi-markets.read_corporation_orders.v1', 'esi-industry.read_corporation_jobs.v1', 'esi-wallet.read_corporation_wallets.v1', 'esi-corporations.read_blueprints.v1'];
    const list = { g: [grantOf('assets', 'all', ['esi-assets.read_assets.v1', ...CORP], ORDERED)] };
    const a = await build({ chars: [char(11, NAMES[0]), char(12, NAMES[1]), char(13, NAMES[2], std, true)], grants: () => list.g });
    await a.vault.ensureScopes();
    const rowOf = (id: number) => a.model.view().characters.find(c => c.id === id)!;
    const o11 = rowOf(11).optional?.[0];
    const labels = 'Read your corporation roles, Read corporation assets, Read corporation divisions, Read corporation market orders, Read corporation industry jobs, Read corporation wallets, Read corporation blueprints';
    check('CH-optional-lines off: "<Plugin>: corporation data · off", the labels as its title, the Turn on name, the popup texts',
      rowOf(11).optional?.length === 1 && o11?.state === 'off' && o11.line === 'Plugin assets: corporation data \u00b7 off' && o11.title === labels
        && o11.turnOn === `Turn on corporation data from Plugin assets for ${NAMES[0]}` && o11.head === `${NAMES[0]} \u00b7 Plugin assets, corporation data`
        && o11.only === `Only ${NAMES[0]} is re-authorised. Every permission it holds stays.` && o11.scopes.map(x => x.id).join() === ORDERED.join());
    check('CH-optional-lines dead sign-in: the S:12 row keeps the line off with Turn on', rowOf(13).needsReauth && rowOf(13).optional?.[0].state === 'off');
    const v = await a.rounds.startReauth(12, false, true, { scopes: CORP, plugin: 'Assets', pluginId: 'assets' });
    check('CH-optional-lines asked: while the turn-on waits the line reads waiting for the sign-in',
      v !== null && rowOf(12).optional?.[0].state === 'asked' && rowOf(12).optional?.[0].line === 'Plugin assets: corporation data \u00b7 waiting for the sign-in' && rowOf(11).optional?.[0].state === 'off');
    a.fake.vaultFull = [char(11, NAMES[0]), char(12, NAMES[1], [...std, ...CORP]), char(13, NAMES[2], std, true)];
    a.fake.finishWait(v!.roundId, { character: char(12, NAMES[1], [...std, ...CORP]) }); await settle();
    check('CH-optional-lines on: after the round the line is on and the subtitle counts the seven',
      rowOf(12).optional?.[0].state === 'on' && rowOf(12).optional?.[0].line === 'Plugin assets: corporation data \u00b7 on' && rowOf(12).scopeCount === std.length + 7 && rowOf(11).scopeCount === std.length,
      String(rowOf(12).scopeCount));
    await a.vault.setBundle('allRead');
    check('CH-optional-lines bundle: on All read-only scopes no row has a line', a.model.view().characters.every(c => c.optional === undefined));
    await a.vault.setBundle('standard');
    list.g = [grantOf('assets', 'all', ['esi-assets.read_assets.v1'], CORP)];
    check('CH-optional-lines declined: no line', a.model.view().characters.every(c => c.optional === undefined));
    list.g = [grantOf('assets', 'all', ['esi-assets.read_assets.v1', ...CORP], [])];
    check('CH-optional-lines required (D14 as amended): the six listed as required draw the line too, off, with Turn on',
      a.model.view().characters.every(c => c.optional?.length === 1 && c.optional[0].state === (c.id === 12 ? 'on' : 'off')), JSON.stringify(a.model.view().characters.map(c => c.optional?.map(o => o.state))));
    // write_fittings is the "saving fittings" group; its line uses the same host texts with that group name
    const WF = 'esi-fittings.write_fittings.v1';
    list.g = [grantOf('fitmanager', 'all', ['esi-fittings.read_fittings.v1', WF], [WF])];
    const f11 = rowOf(11).optional?.[0];
    check('CH-optional-lines saving fittings: "<Plugin>: saving fittings · off", its label as the title, the Turn on name and popup head',
      rowOf(11).optional?.length === 1 && f11?.state === 'off' && f11.line === 'Plugin fitmanager: saving fittings · off' && f11.title === 'Save and delete your saved fittings'
        && f11.turnOn === `Turn on saving fittings from Plugin fitmanager for ${NAMES[0]}` && f11.head === `${NAMES[0]} · Plugin fitmanager, saving fittings` && f11.scopes.map(x => x.id).join() === WF,
      JSON.stringify(f11 && { state: f11.state, line: f11.line, title: f11.title })); // never the turnOn or head texts: they hold the character name
  }

  // ---- CM-queue-live -------------------------------------------------------------------------------------------------
  {
    const a = await build({ chars: [char(11, NAMES[0], std, true), char(12, NAMES[1], std, true)] });
    await a.vault.ensureScopes();
    a.model.changed(); a.clock.advance(250);
    const pend = () => a.emits[a.emits.length - 1].vault.queue.pending;
    const n0 = a.emits.length;
    await a.rounds.startReauth(11);
    a.clock.advance(250);
    check('CM-queue-live: the pending count moves when a round starts, without a list refresh', a.emits.length > n0 && pend() === 1, String(pend()));
  }

  if (nameLeaks().length > 0) { suite.count(false); console.log('FAIL name guard:', nameLeaks().join(' | ')); }
  fs.rmSync(dir, { recursive: true, force: true });
  suite.end();
  process.exit();
}
main().catch(e => { console.log('FAIL selftest crashed', String((e as Error)?.stack ?? e)); process.exit(1); });
