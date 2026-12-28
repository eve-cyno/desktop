// The scope of each tab: which characters the Items, Tree, Worth, History, Orders, Jobs, Wallet and Contracts tabs show, kept per tab
// (Stockpiles has no scope button: a stockpile has its own Characters field).
//
//   stored    `ui_state` `scope:<view>` = `all` | `group:<host group id>` | `saved:<id>` | `custom` (never a character id: a group id is the host's,
//             not a character's); the members of `custom` are `owner_ref` `scope:tab:<view>` rows, those of a saved scope `scope:saved:<id>` rows, so the
//             host's per-character delete takes a removed character out of every scope (store/ownerref.ts)
//   resolved  the members are the stored ones the host still lists, in the host's order. A group or saved scope that is gone reads as All, silently; a
//             saved or custom scope with no member left falls back to All once: `ui_state` is set to `all` and the page shows the fallback line
//   mask      the holder indexes of the members (list-feed HolderInfo.idx), sent to the Worker per view (protocol ScopeMsg) and to the Worth tab
//
// The menu and the chooser are src/view/scope.ts; this file reads and writes the scopes and answers the page (list-page.ts) with masks and labels.
import type { CharacterGroup, CharactersPort, Clock, PermissionsPort } from '../ports.js';
import type { Store } from '../store/store.js';
import type { DocLike } from '../view/dom.js';
import type { Shell } from '../view/shell.js';
import type { Dialog } from '../view/savedfilters.js';
import { openChooseCharacters, openScopeMenu, type ScopeMenu, type ScopePick } from '../view/scope.js';
import { openConfirm } from '../view/savedfilters.js';
import { corpRefRows, refRows, type OwnerRefRow } from '../logic/ownerref.js';
import { CORP_ROLES_SCOPE, CORP_SCOPES } from '../logic/corp.js';
import { inSentence, type TimeOpts } from '../logic/format.js';
import { readerWrite } from '../store/queries-corp.js';
import { clearCorporationData } from '../sync/corp-clear.js';
import { readCorporations, type CorpEntry } from './corp-feed.js';
import {
  deleteScopeStatements, listSavedScopes, nextSavedScopeId, refsOf, saveScopeStatements, savedScopeRef, savedScopeRefs, scopeCountKey, scopeKey, scopeTabRef,
  tabScopeStatements, uiValues,
} from '../store/ownerref.js';
import type { HolderInfo } from './list-feed.js';
import { S20, S22 } from '../strings.js';

export const SCOPE_VIEWS = ['items', 'tree', 'worth', 'history', 'orders', 'jobs', 'blueprints', 'wallet', 'contracts'] as const;
export type ScopeTab = typeof SCOPE_VIEWS[number];
/** The views whose holders the list page loads (History and the business tabs read the store themselves, so their scopes never widen the load, and the first-run scope block does not touch them). */
export const LOADED_VIEWS: readonly ScopeTab[] = ['items', 'tree', 'worth'];
export const isScopeView = (t: string): t is ScopeTab => (SCOPE_VIEWS as readonly string[]).includes(t);

/** `corp`: one corporation; its id is an `owner_ref` row of kind 'corp' under `scope:tab:<view>`, never in `ui_state`. */
export type StoredScope = { kind: 'all' } | { kind: 'group'; id: string } | { kind: 'saved'; id: number } | { kind: 'custom' } | { kind: 'corp' };

const GROUP_ID = /^[A-Za-z0-9_.-]{1,64}$/;
/** `ui_state` `scope:<view>` as kept; anything else reads as All. */
export function parseScopeValue(v: string | undefined): StoredScope {
  if (v === 'custom') return { kind: 'custom' };
  if (v === 'corp') return { kind: 'corp' };
  if (v?.startsWith('group:') && GROUP_ID.test(v.slice(6))) return { kind: 'group', id: v.slice(6) };
  const m = v === undefined ? null : /^saved:([1-9]\d{0,15})$/.exec(v);
  if (m) return { kind: 'saved', id: Number(m[1]) };
  return { kind: 'all' };
}
export function scopeValue(s: StoredScope): string {
  switch (s.kind) {
    case 'group': return `group:${s.id}`;
    case 'saved': return `saved:${s.id}`;
    default: return s.kind;
  }
}

/** The scope button's text: `All characters`, `Group: <name>`, `<character>`, `<n> characters` or `<saved scope>`. */
export function scopeLabel(x: { kind: 'all'; corporations?: boolean } | { kind: 'group'; name: string } | { kind: 'custom'; names: readonly string[] } | { kind: 'saved'; name: string } | { kind: 'corp'; name: string }): string {
  switch (x.kind) {
    case 'all': return x.corporations === true ? S22.all : S20.all;
    case 'corp': return S22.corp(x.name);
    case 'group': return S20.group(x.name);
    case 'saved': return x.name;
    case 'custom': return x.names.length === 1 ? x.names[0]! : S20.count(x.names.length);
  }
}

export interface ScopeWorld {
  /** The characters the host lists, in its order. */
  chars: readonly { id: number; name: string }[];
  groups: readonly CharacterGroup[];
  /** Each saved scope with the member ids of its refs and the count it was saved with. */
  saved: readonly { id: number; name: string; ids: readonly number[]; n: number }[];
  /** The tab's custom members (its refs) and the count they were written with; `corp`: the corporation of a corporation scope (its ref, kind 'corp'). */
  tab: { ids: readonly number[]; n: number; corp?: number | null };
  /** The corporations the menu lists. None: `All` reads `All characters`. */
  corps?: readonly Pick<CorpEntry, 'id' | 'name' | 'state'>[];
}
export interface Resolved {
  stored: StoredScope;
  /** The member ids in the host's order, or null (All). */
  members: number[] | null;
  label: string;
  /** The menu item of the scope (`all`, `group:<id>`, `char:<id>`, `saved:<id>`), or null (a custom scope of several characters). */
  checked: string | null;
  /** The fallback line, when the scope lost all its characters (the caller writes `all`). */
  fallback: string | null;
}

const ALL: Resolved = { stored: { kind: 'all' }, members: null, label: S20.all, checked: 'all', fallback: null };
const allOf = (w: ScopeWorld): Resolved => ((w.corps?.length ?? 0) > 0 ? { ...ALL, label: S22.all } : ALL);

export function resolveScope(stored: StoredScope, w: ScopeWorld): Resolved {
  const ALL = allOf(w);
  const pick = (ids: readonly number[]): { id: number; name: string }[] => { const set = new Set(ids); return w.chars.filter((c) => set.has(c.id)); };
  switch (stored.kind) {
    case 'all': return ALL;
    case 'group': {
      const g = w.groups.find((x) => x.id === stored.id);
      const m = g ? pick(g.characterIds) : [];
      if (!g || m.length === 0) return ALL;
      return { stored, members: m.map((c) => c.id), label: scopeLabel({ kind: 'group', name: g.name }), checked: `group:${g.id}`, fallback: null };
    }
    case 'saved': {
      const s = w.saved.find((x) => x.id === stored.id);
      if (!s) return ALL;
      const m = pick(s.ids);
      if (m.length === 0) return { ...ALL, fallback: S20.fallback(s.name) };
      return { stored, members: m.map((c) => c.id), label: s.name, checked: `saved:${s.id}`, fallback: null };
    }
    case 'corp': {
      // the corporation must still be offered with data to show; one that lost its reader (no enabled character, no rows kept) or its characters falls back to All once
      const c = w.corps?.find((x) => x.id === w.tab.corp);
      if (c && c.state !== 'off') return { stored, members: [c.id], label: S22.corp(c.name), checked: `corp:${c.id}`, fallback: null };
      return { ...ALL, fallback: S20.fallback(c ? S22.corp(c.name) : S20.count(1)) };
    }
    case 'custom': {
      const m = pick(w.tab.ids);
      if (m.length === 0) return { ...ALL, fallback: S20.fallback(S20.count(Math.max(1, w.tab.n))) };
      return {
        stored, members: m.map((c) => c.id), label: scopeLabel({ kind: 'custom', names: m.map((c) => c.name) }), checked: m.length === 1 ? `char:${m[0]!.id}` : null, fallback: null,
      };
    }
  }
}

/** The holder indexes of the members' holders, ascending, or null (All). */
export function maskOf(members: readonly number[] | null, holders: readonly HolderInfo[], corp: number | null = null): number[] | null {
  if (members === null) return null;
  // A corporation scope is that corporation's holder alone; a scope of characters holds the characters' own holders, never a corporation they read
  if (corp !== null) return holders.filter((h) => h.corpRank !== undefined && h.ownerId === corp).map((h) => h.idx).sort((a, b) => a - b);
  const set = new Set(members);
  return holders.filter((h) => h.corpRank === undefined && set.has(h.ownerCharId)).map((h) => h.idx).sort((a, b) => a - b);
}

// ---- the controller --------------------------------------------------------------------------------------------------------------
export interface ScopeDeps {
  doc: DocLike;
  store: Store;
  characters: CharactersPort;
  clock: Clock;
  shell: Shell;
  holders(): readonly HolderInfo[];
  /** Runs a store write after the page's other writes (list-page `queue`). */
  queue(f: () => Promise<unknown>): Promise<void>;
  isDead(): boolean;
  /** Another dialog of the page is open: the menu and the chooser do not open over it. */
  busy(): boolean;
  /** The scopes of these views changed (members or label): the page sends the masks and asks again. */
  changed(views: ScopeTab[]): void;
  /** A scope fell back to All (the fallback line); null: the user set a scope, the line goes. */
  note(text: string | null): void;
  /** The host's permissions (the `Allow corporation data` request, and whether the corporation scopes are held). A host without it never reads a corporation. */
  permissions?: Pick<PermissionsPort, 'get' | 'request'>;
  /** The time basis of the times the menu and the confirm say. */
  timeOpts?: () => TimeOpts;
  /** Resolves when no engine run that could write a corporation's rows is in flight (`Clear its data` waits for it). */
  settle?: () => Promise<void>;
  /** The stored data changed under the page (a corporation's rows were cleared, a reader was chosen): the holders are read again. */
  dataChanged?: () => Promise<void> | void;
}

export interface ScopeController {
  /** Reads the scopes against the host's characters; returns the views whose members or label changed. Writes only a fallback. */
  load(chars: readonly { id: number; name: string }[]): Promise<ScopeTab[]>;
  /** The member ids of the view's scope, or null (All). */
  members(view: ScopeTab): number[] | null;
  /** The corporation of the view's scope when it is a corporation scope, else null (`members` then holds that corporation id, which is no character). */
  corp(view: ScopeTab): number | null;
  label(view: ScopeTab): string;
  /** The scope button follows the tab (a tab without a scope reads All). */
  paint(tab: string): void;
  openMenu(tab: string): Promise<void>;
  /** Choose characters; `s16`: opened from the first-run scope block, so the chosen characters also go to every tab that shows All (the load is their union). */
  openChoose(tab: string, s16?: boolean): Promise<void>;
  isOpen(): boolean;
  close(): void;
}

export function createScopeController(d: ScopeDeps): ScopeController {
  const { doc, store, shell } = d;
  let chars: { id: number; name: string }[] = [];
  let groups: CharacterGroup[] = [];
  let saved: { id: number; name: string; ids: number[]; n: number }[] = [];
  /** The corporations the menu lists and whether the plugin lacks the corporation scopes. */
  let corps: CorpEntry[] = [];
  let declined = true;
  /** Saved scopes whose delete waits in the write queue: no read offers them, so a pick cannot write a tab after the delete (a dangling saved:<id>). */
  const deleting = new Set<number>();
  const state = new Map<ScopeTab, Resolved>(SCOPE_VIEWS.map((v) => [v, ALL]));
  /** Counts the user's picks per tab: a save that lands after a newer pick leaves that tab alone. */
  const picks = new Map<ScopeTab, number>(SCOPE_VIEWS.map((v) => [v, 0]));
  let menu: ScopeMenu | null = null, chooser: Dialog | null = null;
  let noted = false;

  const listed = (): Set<number> => new Set(chars.map((c) => c.id));
  /** The ids the host lists at the time of a write: a character removed meanwhile is never written back. No list, no id. */
  async function listedNow(): Promise<Set<number>> {
    try { return new Set((await d.characters.list()).map((c) => c.id)); } catch { return new Set(); }
  }
  /** The corporations of the characters `list`, with the grant read from the host (a host without `permissions` or a failed read counts as declined). */
  async function readCorpWorld(list: readonly { id: number; name: string }[]): Promise<{ corps: CorpEntry[]; declined: boolean }> {
    const dec = (async (): Promise<boolean> => {
      try { return d.permissions ? !((await d.permissions.get()).granted.esi ?? []).includes(CORP_ROLES_SCOPE) : true; } catch { return true; }
    })();
    const w = await readCorporations(store, list, dec);
    return { corps: w.entries, declined: w.declined };
  }
  const timeText = (ms: number): string => inSentence(ms, d.timeOpts?.() ?? { basis: 'local', now: d.clock.now(), timeZone: 'UTC' });
  const showsSaved = (v: ScopeTab, id: number): boolean => { const st = state.get(v)!.stored; return st.kind === 'saved' && st.id === id; };

  async function readGroups(): Promise<CharacterGroup[]> {
    try { return (await d.characters.groups?.()) ?? []; } catch { return []; }
  }
  async function readSaved(): Promise<typeof saved> {
    const [list, rows] = await Promise.all([listSavedScopes(store), savedScopeRefs(store)]);
    const counts = await uiValues(store, list.map((s) => scopeCountKey(savedScopeRef(s.id))));
    return list.filter((s) => !deleting.has(s.id)).map((s) => {
      const ref = savedScopeRef(s.id);
      const ids = rows.filter((r) => r.ref === ref).map((r) => r.holderId);
      return { id: s.id, name: s.name, ids, n: Number(counts.get(scopeCountKey(ref)) ?? ids.length) || ids.length };
    });
  }

  const same = (a: Resolved, b: Resolved): boolean => a.label === b.label && a.checked === b.checked
    && JSON.stringify(a.members) === JSON.stringify(b.members) && scopeValue(a.stored) === scopeValue(b.stored);

  async function load(list: readonly { id: number; name: string }[]): Promise<ScopeTab[]> {
    let read: { ui: Map<string, string>; tabs: OwnerRefRow[][] } | null = null;
    try {
      const [g, s, ui, tabs, cw] = await Promise.all([
        readGroups(), readSaved(),
        uiValues(store, [...SCOPE_VIEWS.map(scopeKey), ...SCOPE_VIEWS.map((v) => scopeCountKey(scopeTabRef(v)))]),
        Promise.all(SCOPE_VIEWS.map((v) => refsOf(store, scopeTabRef(v)))),
        readCorpWorld(list),
      ]);
      read = { ui, tabs };
      if (!d.isDead()) { groups = g; saved = s; corps = cw.corps; declined = cw.declined; }
    } catch { /* the stored scopes as last read, resolved against the host's list below; the next refresh reads again */ }
    if (d.isDead()) return [];
    chars = [...list]; // a character the host no longer lists leaves the members, the menu and the checklist even when the read failed
    const out: ScopeTab[] = [];
    const fallbacks: ScopeTab[] = [];
    SCOPE_VIEWS.forEach((v, i) => {
      let stored: StoredScope, tab: ScopeWorld['tab'];
      if (read) {
        const rows = read.tabs[i]!.filter((r) => r.ref === scopeTabRef(v));
        const ids = rows.filter((r) => r.holderKind === 'char').map((r) => r.holderId);
        stored = parseScopeValue(read.ui.get(scopeKey(v)));
        tab = { ids, n: Number(read.ui.get(scopeCountKey(scopeTabRef(v))) ?? ids.length) || ids.length, corp: rows.find((r) => r.holderKind === 'corp')?.holderId ?? null };
      } else {
        const cur = state.get(v)!;
        stored = cur.stored;
        tab = cur.stored.kind === 'corp' ? { ids: [], n: 0, corp: cur.members?.[0] ?? null } : { ids: cur.members ?? [], n: cur.members?.length ?? 0 };
      }
      const r = resolveScope(stored, { chars, groups, saved, tab, corps });
      if (r.fallback !== null) { fallbacks.push(v); noted = true; d.note(r.fallback); }
      if (!same(r, state.get(v)!)) out.push(v);
      state.set(v, r);
    });
    for (const v of fallbacks) void d.queue(() => store.write('scope.fallback', tabScopeStatements(v, 'all', [])));
    return out;
  }

  /** Puts `r` in memory for the view; true when its members or label changed. */
  function set(view: ScopeTab, r: Resolved): boolean {
    const before = state.get(view)!;
    state.set(view, { ...r, fallback: null });
    return !same(before, r);
  }
  /** The user set a scope on these views: the fallback line goes, the button follows, the page hears of the views that changed. */
  function settled(changed: ScopeTab[], picked: boolean): void {
    if (picked && noted) { noted = false; d.note(null); }
    paint(shell.activeTab);
    if (changed.length > 0) d.changed(changed);
  }

  /** Sets the scope of the tabs: memory at once, the store (one write) after the page's other writes. */
  function apply(views: readonly ScopeTab[], stored: StoredScope, ids: readonly number[] = []): void {
    const l = listed();
    const kept = stored.kind === 'custom' ? [...new Set(ids)].filter((id) => l.has(id)) : [];
    const r = resolveScope(stored, { chars, groups, saved, tab: { ids: kept, n: kept.length }, corps });
    const value = scopeValue(r.stored);
    void d.queue(async () => {
      const now = value === 'custom' ? await listedNow() : new Set<number>();
      await store.write('scope.tab', views.flatMap((v) => tabScopeStatements(v, value, refRows(scopeTabRef(v), kept.filter((id) => now.has(id))))));
    });
    for (const v of views) picks.set(v, picks.get(v)! + 1);
    settled(views.filter((v) => set(v, r)), true);
  }

  /** A corporation as the scope of one tab: `ui_state` `corp` and one `owner_ref` row of kind 'corp' per listed character linked to it. */
  function applyCorp(view: ScopeTab, c: CorpEntry): void {
    const r = resolveScope({ kind: 'corp' }, { chars, groups, saved, tab: { ids: [], n: 0, corp: c.id }, corps });
    void d.queue(async () => {
      const now = await listedNow();
      await store.write('scope.tab', tabScopeStatements(view, 'corp', corpRefRows(scopeTabRef(view), c.id, c.members.filter((id) => now.has(id)))));
    });
    picks.set(view, picks.get(view)! + 1);
    settled(set(view, r) ? [view] : [], true);
  }

  /** `Read with`: the user's choice of the reader (corp_link.is_reader and the reader's jobs); the engine keeps it while the character is enabled and holds a role. */
  function setReader(corp: number, character: number): void {
    void d.queue(async () => {
      const b = readerWrite(corp, character, d.clock.now());
      await store.write(b.name, b.statements);
      await d.dataChanged?.();
    });
  }
  /** `Clear its data`: the confirm of the last corporation step, then one write that deletes that corporation's rows in every holder table. */
  async function clearData(corp: number): Promise<void> {
    const c = corps.find((x) => x.id === corp);
    if (!c || d.busy() || chooser?.isOpen) return;
    const when = timeText(c.dataAt ?? d.clock.now());
    const cleared = await clearCorporationData({
      store, ...(d.settle ? { settle: d.settle } : {}),
      confirm: () => new Promise<boolean>((resolve) => {
        openConfirm(doc, {
          host: shell.root, before: shell.announcer.region, returnFocus: shell.scopeBtn, text: S22.confirm(S22.corp(c.name)), help: S22.confirmLine(when), ok: S22.clearData,
          onOk: () => resolve(true), onClose: () => resolve(false),
        });
      }),
    }, corp);
    if (cleared && !d.isDead()) {
      corps = corps.filter((x) => x.id !== corp);
      await d.dataChanged?.();
    }
  }
  /** `Allow corporation data`: one request with the six scopes, in the click that picked it (the host needs the gesture). An Allow restarts the page. */
  function allow(): void { void d.permissions?.request({ esi: [...CORP_SCOPES] }).catch(() => undefined); }

  function paint(tab: string): void { shell.setScopeLabel(isScopeView(tab) ? state.get(tab)!.label : S20.all); }

  async function openMenu(tab: string): Promise<void> {
    if (menu?.isOpen) { menu.close(); return; }
    if (!isScopeView(tab) || chooser?.isOpen || d.busy()) return;
    try { groups = await readGroups(); saved = await readSaved(); const cw = await readCorpWorld(chars); corps = cw.corps; declined = cw.declined; } catch { /* the lists as last read */ }
    if (d.isDead() || menu?.isOpen || chooser?.isOpen || d.busy() || shell.activeTab !== tab) return;
    const l = listed();
    const hs = d.holders();
    const cur = state.get(tab)!;
    menu = openScopeMenu(doc, {
      host: shell.root, before: shell.announcer.region, anchor: shell.scopeBtn,
      groups: groups.map((g) => ({ id: g.id, name: g.name, count: g.characterIds.filter((id) => l.has(id)).length })).filter((g) => g.count > 0),
      characters: chars.map((c) => {
        const mine = hs.filter((h) => h.ownerCharId === c.id);
        return { id: c.id, name: c.name, note: mine.length === 0 ? 'unsynced' as const : mine.some((h) => h.attention) ? 'reauth' as const : null };
      }),
      saved: saved.map((s) => ({ id: s.id, name: s.name, lost: Math.max(0, s.n - s.ids.filter((id) => l.has(id)).length) })),
      corporations: corps.map((c) => ({ id: c.id, name: c.name, state: c.state, reader: c.reader?.name ?? null, enabled: c.enabled, dataAt: c.dataAt === null ? null : timeText(c.dataAt) })),
      declined,
      checked: cur.checked,
      onPick: (p) => pick(tab, p),
      onClose: () => { menu = null; },
    });
  }
  function pick(view: ScopeTab, p: ScopePick): void {
    switch (p.kind) {
      case 'all': apply([view], { kind: 'all' }); break;
      case 'group': apply([view], { kind: 'group', id: p.id }); break;
      case 'char': apply([view], { kind: 'custom' }, [p.id]); break;
      case 'saved': apply([view], { kind: 'saved', id: p.id }); break;
      case 'choose': void openChoose(view); break;
      case 'corp': { const c = corps.find((x) => x.id === p.id); if (c) applyCorp(view, c); break; }
      case 'reader': setReader(p.corp, p.id); break;
      case 'clear': void clearData(p.corp); break;
      case 'allow': allow(); break;
    }
  }

  async function openChoose(tab: string, s16 = false): Promise<void> {
    if (!isScopeView(tab) || chooser?.isOpen || menu?.isOpen || d.busy() || d.isDead()) return;
    const cur = state.get(tab)!;
    const open = cur.stored.kind === 'saved' ? saved.find((s) => s.id === (cur.stored as { id: number }).id) ?? null : null;
    chooser = openChooseCharacters(doc, {
      host: shell.root, before: shell.announcer.region, returnFocus: shell.scopeBtn,
      characters: chars, ticked: cur.members === null ? null : new Set(cur.members),
      saved: open ? { id: open.id, name: open.name } : null,
      taken: (name) => saved.some((s) => s.name === name && s.id !== open?.id),
      onShow: (ids) => {
        const unchanged = open && cur.members !== null && ids.length === cur.members.length && ids.every((id) => cur.members!.includes(id));
        // from the first-run scope block the tabs on All get the chosen characters too: while one of them shows All every holder stays in the load, and the block with it
        const all = s16 ? LOADED_VIEWS.filter((v) => v !== tab && state.get(v)!.members === null) : [];
        if (unchanged) apply([tab], cur.stored); else apply([tab, ...all], { kind: 'custom' }, ids);
        if (unchanged && all.length > 0) apply(all, { kind: 'custom' }, ids);
      },
      onSave: (name, ids) => { void saveAs(tab, name, ids); },
      onDelete: () => { if (open) void remove(open.id); },
      onClose: () => { chooser = null; },
    });
  }
  /**
   * Saves the ticked characters under `name` (over the scope that has the name, keeping its id) and shows it on the tab: the scope and the tab in one write,
   * so a failed write changes neither. Every other tab that shows the scope takes its new members.
   */
  async function saveAs(view: ScopeTab, name: string, ids: number[]): Promise<void> {
    const done: { id?: number; kept?: number[] } = {}; // set once the write went through
    const seq = picks.get(view)!;
    await d.queue(async () => {
      const old = (await listSavedScopes(store)).find((s) => s.name === name);
      const at = old?.id ?? await nextSavedScopeId(store);
      const now = await listedNow();
      const kept = [...new Set(ids)].filter((x) => now.has(x));
      await store.write('scope.save', [
        ...saveScopeStatements(at, name, refRows(savedScopeRef(at), kept), d.clock.now()),
        ...tabScopeStatements(view, kept.length > 0 ? scopeValue({ kind: 'saved', id: at }) : 'all', []),
      ]);
      done.id = at; done.kept = kept;
    });
    const { id, kept } = done;
    if (d.isDead() || id === undefined || kept === undefined) return;
    try { saved = await readSaved(); } catch { saved = [{ id, name, ids: kept, n: kept.length }, ...saved.filter((s) => s.id !== id && s.name !== name)]; }
    if (d.isDead()) return;
    const r = resolveScope({ kind: 'saved', id }, { chars, groups, saved, tab: { ids: [], n: 0 }, corps });
    const mine = picks.get(view) === seq; // a pick on the tab since the save was asked for is newer: the tab keeps it
    const views = SCOPE_VIEWS.filter((v) => (v === view && mine) || showsSaved(v, id));
    settled(views.filter((v) => set(v, r)), mine);
  }
  /** Deletes the saved scope; the tabs that showed it show All. The scope and those tabs in one write, so a failed write changes neither. */
  async function remove(id: number): Promise<void> {
    const done = { ok: false };
    const at = saved.findIndex((s) => s.id === id);
    const entry = saved[at];
    const showed = SCOPE_VIEWS.filter((v) => showsSaved(v, id)); // a refresh while the delete waits reads such a tab as All: the write still resets it
    deleting.add(id); // the menu and the chooser stop offering it now, not once the write landed
    saved = saved.filter((s) => s.id !== id);
    try {
      await d.queue(async () => {
        const views = SCOPE_VIEWS.filter((v) => showed.includes(v) || showsSaved(v, id)); // a pick queued since writes after this one
        await store.write('scope.delete', [...deleteScopeStatements(id), ...views.flatMap((v) => tabScopeStatements(v, 'all', []))]);
        done.ok = true;
      });
    } finally { deleting.delete(id); }
    if (!done.ok) {
      if (entry && !saved.some((s) => s.id === id)) saved = [...saved.slice(0, at), entry, ...saved.slice(at)]; // the scope stays: offered again
      return;
    }
    if (d.isDead()) return;
    settled(SCOPE_VIEWS.filter((v) => showsSaved(v, id) && set(v, resolveScope({ kind: 'all' }, { chars, groups, saved, tab: { ids: [], n: 0 }, corps }))), true);
  }

  return {
    load,
    members: (v) => state.get(v)!.members,
    corp: (v) => { const s = state.get(v)!; return s.stored.kind === 'corp' ? s.members?.[0] ?? null : null; },
    label: (v) => state.get(v)!.label,
    paint,
    openMenu,
    openChoose,
    isOpen: () => menu?.isOpen === true || chooser?.isOpen === true,
    close() { menu?.close(); chooser?.close(); },
  };
}
