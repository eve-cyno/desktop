// The characters view model: one `CharactersView` joined from the vault (characters, queue, state), the groups store, the presence
// service and the user's UI choices. Pure (no Electron): the clock, the timers and the emit function come in. Words are made here: the
// page receives the formatted strings of `presencefmt`. The page gets names only through `view()` and its event; the log carries counts.
import { coded } from '../errors';
import { scopeLabel } from '../permtext';
import * as fmt from '../presencefmt';
import type { NameView } from '../presencenames';
import { FIELD_KEYS } from '../presencesnap';
import type { FieldKey, PresenceRaw } from '../presencesnap';
import type { GroupsStore } from '../groups';
import type { PresenceService } from '../presence';
import type { OptionalLine, VaultCharacter, VaultService } from '../vaultservice';
import type { CharacterRow, CharactersView, GroupRow, OptionalScopesRow, PresenceView, Shared, VaultView } from '../../shared/hostui';
export { collapsedText, fitChips } from './fit.gen';
export type { FitGroup, FitResult, FitWidths } from './fit.gen';
import { UNGROUPED_ID } from './uiprefs';
import type { CharactersUiPrefs, Mode, Where } from './uiprefs';
import { byOrder, idsByOrder } from './order';
import type { CharacterOrder } from './order';

export const COALESCE_MS = 250;
export const UNGROUPED_NAME = 'Characters';

type Timers = { set(fn: () => void, ms: number): unknown; clear(t: unknown): void };

export type ModelDeps = {
  vault: Pick<VaultService, 'state' | 'characters' | 'queue' | 'lastCause' | 'causeNeedsWrite' | 'causeNeedsEverything' | 'bundle' | 'switchQueueCount' | 'onChange' | 'onList' | 'onPending'>;
  groups: Pick<GroupsStore, 'list' | 'onChange' | 'lockedBy'>;
  presence: Pick<PresenceService, 'raw' | 'stale' | 'state' | 'refresh' | 'pauseEnd'>;
  names: NameView;
  prefs: CharactersUiPrefs;
  /** The user's order of the characters: the rows, every group, the chips and the palette follow it. Absent: the vault order. */
  order?: Pick<CharacterOrder, 'ids' | 'set' | 'keep' | 'onChange'>;
  /** A plugin's display name (the re-auth queue's cause). */
  pluginName: (pluginId: string) => string;
  now: () => number;
  timers: Timers;
  /** Called with the new view at most once per COALESCE_MS. */
  emit: (v: CharactersView) => void;
  /** Counts only. */
  log?: (s: string) => void;
  /** The portrait source (a data URL or null); absent in tests that do not ask for portraits. */
  portraits?: { get(characterId: number): Promise<string | null>; forget?(characterId: number): void; retain?(ids: Iterable<number>): void };
};

// ---- pure helpers -------------------------------------------------------------------------------------------------------

const SEC_TAGS = new Set(['high-sec', 'low-sec', 'null-sec', 'wormhole']);
const REASONS = new Set(['keychain_unavailable', 'sso_unavailable', 'probing', 'vault_corrupt']);

/**
 * One character's presence as strings; `raw` is the service's answer for it. With no value yet it is `loading` until a read fails (or ESI answers
 * no call in time): then `error`, never the loading form for ever. `error` says why the values do not move, values or not.
 */
export function presenceView(raw: PresenceRaw, st: 'ok' | 'paused' | 'unavailable', stale: (k: FieldKey) => boolean, names: NameView, now: number, pausedUntil: number | null = null): PresenceView {
  const have = FIELD_KEYS.filter(k => raw[k] !== undefined);
  const asOf = have.length === 0 ? null : Math.max(...have.map(k => raw[k]!.at));
  const nothingCanArrive = raw.reauth || raw.notShared.length === FIELD_KEYS.length;
  let state: PresenceView['state'];
  if (st === 'unavailable') state = 'unavailable';
  else if (st === 'paused') state = 'paused';
  else if (have.length === 0) state = nothingCanArrive ? 'ok' : raw.failure ? 'error' : 'loading';
  else state = have.some(stale) ? 'stale' : 'ok';
  const error = raw.failure && !nothingCanArrive ? `Could not read from ESI: ${fmt.readFailure(raw.failure)}. Retrying.` : null;
  const on = raw.online?.v;
  const sec = raw.location ? fmt.securityTag(names.system(raw.location.v.systemId)?.security, raw.location.v.systemId) : '';
  const lastOut = on && !on.online && on.lastLogout ? Date.parse(on.lastLogout) : NaN;
  const skill = raw.queue ? fmt.skill(raw.queue.v, names, now) : null;
  const queue = raw.queue ? fmt.queueText(raw.queue.v, now) : null;
  const loc = raw.location ? fmt.location(raw, names, now) : '';
  const ship = raw.ship ? fmt.ship(raw, names) : '';
  const where = ship !== '' && raw.location ? (raw.location.v.stationId !== undefined || raw.location.v.structureId !== undefined ? 'docked' : 'in space') : null;
  return {
    state, error, asOf,
    pausedUntil: state === 'paused' ? pausedUntil : null,
    online: on ? on.online : null,
    onlineFor: on?.online ? fmt.onlineFor(on.lastLogin, now) || null : null,
    lastSeen: Number.isFinite(lastOut) ? `${fmt.duration(now - lastOut)} ago` : null,
    location: loc || null,
    security: SEC_TAGS.has(sec) ? sec as PresenceView['security'] : null,
    ship: ship || null, shipWhere: where,
    wallet: raw.wallet ? fmt.wallet(raw.wallet.v) : null,
    skill: skill && raw.queue ? { name: skill.text, left: skill.left, meter: fmt.meter(raw.queue.v, now) } : null,
    queue,
    notShared: raw.notShared as Shared[],
  };
}

// ---- the model ----------------------------------------------------------------------------------------------------------

const OPT_STATE: Record<Exclude<OptionalScopesRow['state'], 'partial'>, string> = { off: 'off', asked: 'waiting for the sign-in', on: 'on' };
/** "<n> more permission(s) needed", n the group's scopes the plugin holds that the sign-in lacks. */
const moreNeeded = (n: number): string => (n === 1 ? '1 more permission needed' : `${n} more permissions needed`);
/**
   * The Characters page lines of one character, the host's texts. A test vault without the field draws none. A
   * sign-in that holds some of the group's scopes, not all (the group gained a scope the plugin now holds), is `partial`; its popup and its
 * Turn on add only the scopes it lacks.
 */
export function optionalRows(c: VaultCharacter & { optional?: OptionalLine[] }, pluginName: (id: string) => string): { optional?: OptionalScopesRow[] } {
  const rows = (c.optional ?? []).map((o): OptionalScopesRow => {
    const plugin = pluginName(o.pluginId);
    const lacking = o.scopes.filter(s => !c.scopes.includes(s));
    const state: OptionalScopesRow['state'] = o.on ? 'on' : o.asked ? 'asked' : lacking.length < o.scopes.length ? 'partial' : 'off';
    const label = (id: string) => ({ id, label: scopeLabel(id) });
    const word = state === 'partial' ? moreNeeded(lacking.length) : OPT_STATE[state];
    return {
      pluginId: o.pluginId, group: o.group, state, line:`${plugin}: ${o.group} \u00b7 ${word}`, title: o.scopes.map(id => scopeLabel(id)).join(', '),
      turnOn: `Turn on ${o.group} from ${plugin} for ${c.name}`, head: `${c.name} \u00b7 ${plugin}, ${o.group}`, only: `Only ${c.name} is re-authorised. Every permission it holds stays.`,
      scopes: (state === 'off' || state === 'partial' ? lacking : o.scopes).map(label),
    };
  });
  return rows.length > 0 ? { optional: rows } : {};
}

/** Settings > Characters says one of these in place of the hint about moving a row. */
export const GROUPS_NOTE = {
  newer: 'Your groups were saved by a newer version of EVE-Cyno. Update the app to see them. The file stays as it is.',
  busy: 'Your groups could not be read. Restart the app to see them. The file stays as it is.',
} as const;

export class CharactersModel {
  private focusId: number | undefined;
  private timer: unknown;
  private lastSig: string | undefined;
  private unsub: (() => void)[] = [];
  private stopped = false;
  /** Per character: a data URL, null (failed; asked again when the list changes) or absent (not asked yet). A pending fetch holds `undefined`. */
  // a removed character also loses its cached image file (see the onList below)
  private portraits = new Map<number, string | null | undefined>();

  constructor(private readonly d: ModelDeps) {
    this.unsub.push(d.vault.onList(() => { const ids = new Set(d.vault.characters().map(c => c.id)); if (d.vault.state().available) this.d.portraits?.retain?.(ids); if (this.usable()) this.d.order?.keep(ids); /* the order follows the list while it is real (the SSO may be down), as the groups do */ for (const [id, v] of this.portraits) { if (!ids.has(id)) this.d.portraits?.forget?.(id); if (v === null || !ids.has(id)) this.portraits.delete(id); } this.changed(); }));
    d.vault.onChange(s => { d.log?.(`characters: vault ${s.available ? 'available' : s.reason ?? 'unavailable'}`); this.changed(); });
    d.vault.onPending(() => this.changed()); // a round starts or ends: the queue counts move without a list refresh
    d.groups.onChange(() => { this.pruneUi(); this.changed(); });
    d.prefs.onChange(() => this.changed());
    d.order?.onChange(() => this.changed());
  }

  /** Announces that an input moved (the vault, a group, the presence data, a UI choice): one `emit` follows within COALESCE_MS. */
  changed(): void {
    if (this.stopped || this.timer !== undefined) return;
    this.timer = this.d.timers.set(() => { this.timer = undefined; this.flush(); }, COALESCE_MS);
  }

  private flush(): void {
    const v = this.view();
    const sig = JSON.stringify(v);
    this.focusId = undefined; // a focus is delivered once
    if (sig === this.lastSig) return;
    this.lastSig = sig;
    try { this.d.emit(v); } catch { /* a page's failure must not stop the model */ }
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== undefined) { this.d.timers.clear(this.timer); this.timer = undefined; }
    for (const u of this.unsub) u();
    this.unsub = [];
  }

  private usable(): boolean {
    const s = this.d.vault.state();
    return s.available || s.reason === 'sso_unavailable'; // only the keychain hides the list
  }
  /** The vault's characters in the user's order: listed ones first, the rest after in the vault's order. */
  private vaultChars(): VaultCharacter[] { return this.usable() ? byOrder(this.d.vault.characters(), c => c.id, this.order()) : []; }
  private order(): number[] { return this.d.order?.ids() ?? []; }

  /** The portrait for the view: a data URL, null (failed) or '' (loading). The first ask starts one fetch and `changed()` follows when it ends. Undefined without a source. */
  private portrait(id: number): string | null | undefined {
    if (!this.d.portraits) return undefined;
    if (this.portraits.has(id)) { const v = this.portraits.get(id); return v === undefined ? '' : v; }
    this.portraits.set(id, undefined);
    void this.d.portraits.get(id).then(u => u, () => null).then(u => { this.portraits.set(id, u); this.changed(); });
    return '';
  }

  has(characterId: number): boolean { return this.usable() && this.d.vault.characters().some(c => c.id === characterId); }

  view(): CharactersView {
    const st = this.d.vault.state();
    const chars = this.vaultChars();
    const now = this.d.now();
    const ids = new Set(chars.map(c => c.id));
    const groups = this.groupRows(chars, ids);
    const groupOf = new Map<number, string>();
    for (const g of groups) for (const id of g.characterIds) if (!groupOf.has(id)) groupOf.set(id, g.id);
    const pst = this.d.presence.state();
    const until = pst === 'paused' ? this.d.presence.pauseEnd() : null;
    const rows: CharacterRow[] = chars.map(c => {
      const raw = this.d.presence.raw(c.id);
      return {
        id: c.id, name: c.name, initials: fmt.initials(c.name), groupId: groupOf.get(c.id) ?? UNGROUPED_ID, scopeCount: c.scopes.length,
        missing: [...new Set(c.missing.map(scopeLabel))],
        needsReauth: c.needsReauth || raw.reauth || c.missing.length > 0,
        presence: presenceView(raw, pst, k => this.d.presence.stale(c.id, k), this.d.names, now, until),
        ...(this.d.portraits ? { portrait: this.portrait(c.id) } : {}),
        ...optionalRows(c, this.d.pluginName),
      };
    });
    const q = this.d.vault.queue();
    const cause = this.d.vault.lastCause();
    const to = this.d.vault.causeNeedsEverything() ? 'everything' : 'allRead'; // a scope outside allRead (a write scope, or a read scope it lacks) is cleared only by the widest bundle
    const vault: VaultView = {
      available: st.available, bundle: this.d.vault.bundle(),
      queue: {
        pending: q.filter(i => i.state === 'pending' || i.state === 'skipped').length, done: q.filter(i => i.state === 'done').length, total: q.length,
        ...(cause ? { cause: { plugin: this.d.pluginName(cause.pluginId), added: cause.added, characterIds: cause.characterIds, switchCount: this.d.vault.switchQueueCount(to), switchTo: to } } : {}),
      },
    };
    if (!st.available) vault.reason = (REASONS.has(st.reason ?? '') ? st.reason : 'probing') as VaultView['reason'];
    const locked = this.d.groups.lockedBy();
    return { vault, characters: rows, groups, mode: this.d.prefs.mode(), ...(locked ? { groupsNote: GROUPS_NOTE[locked] } : {}), ...(this.focusId !== undefined && ids.has(this.focusId) ? { focus: this.focusId } : {}) };
  }

  /** Groups in the store's order, then the virtual one with the characters in no group. The first group is expanded by default. */
  private groupRows(chars: VaultCharacter[], ids: Set<number>): GroupRow[] {
    const order = this.order();
    const list = this.d.groups.list().map(g => ({ id: g.id, name: g.name, characterIds: idsByOrder(g.characterIds.filter(i => ids.has(i)), order), virtual: false }));
    const grouped = new Set(list.flatMap(g => g.characterIds));
    const rest = chars.map(c => c.id).filter(id => !grouped.has(id));
    if (rest.length > 0) list.push({ id: UNGROUPED_ID, name: UNGROUPED_NAME, characterIds: rest, virtual: true });
    return list.map((g, i) => ({
      ...g,
      chipsCollapsed: this.d.prefs.collapsed('chips', g.id) ?? i > 0,
      overviewCollapsed: this.d.prefs.collapsed('overview', g.id) ?? i > 0,
    }));
  }

  private pruneUi(): void { this.d.prefs.keep(new Set(this.d.groups.list().map(g => g.id))); }

  // ---- what the page changes -------------------------------------------------------------------------------------------
  setMode(mode: Mode): void { this.d.prefs.setMode(mode); }

  /** The overview shows this character's row; delivered with the next `characters.changed`. */
  focus(characterId: number): void {
    if (!this.has(characterId)) throw coded('not_found', 'character');
    this.focusId = characterId;
    this.lastSig = undefined; // the same view with a focus is a change
    this.changed();
  }

  collapse(groupId: string, where: Where, collapsed: boolean): void {
    if (!this.view().groups.some(g => g.id === groupId)) throw coded('not_found', 'group');
    this.d.prefs.setCollapsed(where, groupId, collapsed);
  }

  /**
   * The new order of the characters: `ids` first (the page sends every character, group by group, as it shows them), the
   * characters it does not list after them in their current order. The caller has checked that every id is a vault character.
   */
  reorder(ids: number[]): void {
    const listed = new Set(ids);
    this.d.order?.set([...ids, ...this.vaultChars().map(c => c.id).filter(id => !listed.has(id))]);
  }

  /** Forgets the stored place of characters the vault no longer holds (after a removal); only while the vault's list can be trusted (the keychain open, or only the SSO down). */
  pruneOrder(): void {
    if (this.usable()) this.d.order?.keep(new Set(this.d.vault.characters().map(c => c.id)));
  }

  refresh(characterId?: number): void {
    if (characterId !== undefined && !this.has(characterId)) throw coded('not_found', 'character');
    this.d.presence.refresh(characterId);
  }

  /** The palette's rows: the name and where the character is (or `Offline`). */
  paletteList(): { id: number; name: string; hint: string }[] {
    const now = this.d.now();
    return this.vaultChars().map(c => {
      const p = presenceView(this.d.presence.raw(c.id), 'ok', () => false, this.d.names, now);
      return { id: c.id, name: c.name, hint: p.location ?? (p.online === true ? 'Online' : 'Offline') };
    });
  }
}
