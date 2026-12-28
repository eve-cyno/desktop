// "My market", built from the board plugin-industry-prices.html. Three modes. Store mode is the picker: the
// structure ID entry, the other station entry (a system by name, then one of its NPC stations from public ESI), the structure market state line and
// the consent for the structure scope; it edits the stored default Home and is mounted on the Prices tab and on Projects > Defaults. Bound mode (`bound`) is the same
// picker for a draft's own Home, in the wizard's Assumptions: it reads the draft's Home from its owner and reports every pick to it (`onPick`) instead of
// writing the market key; the owner stores the draft before the consent question (`flush`), because a grant restarts the page. Read-only mode
// (`readOnly`) is every other surface: the Home it is given is named, never edited, with a hint saying where to change it. Nothing here polls: a market
// is read only on demand (a product shown, Refresh, the Allow button). Prices, quantities and order rows are never stored.
// Hooks, classes and states are declared below; test/design.test.ts holds them against the board.
import type { PermissionsNamespace } from '@eve-cyno/plugin-api';
import { slottedEsi } from '../facilities/budget.js';
import { LOCATION_SCOPE, readDocked } from '../facilities/docked.js';
import { STRUCTURE_SCOPE, prefillStructure, readSystem, stationsStatus } from '../facilities/prefill.js';
import type { StationInfo, SystemInfo } from '../facilities/prefill.js';
import { systemNamed } from '../facilities/system-search.js';
import type { PriceCache, RequestOptions } from '../prices/cache.js';
import type { Market } from '../prices/depth.js';
import { HUB_LABEL } from '../prices/basis.js';
import { HUBS, hubOf } from '../prices/hubs.js';
import type { HubKey } from '../prices/hubs.js';
import { STRUCTURE_MARKETS_SCOPE } from '../prices/structure.js';
import type { StructureLane, StructureMarkets } from '../prices/structure.js';
import type { MyMarket } from '../store/schema.js';
import type { Store } from '../store/store.js';
import { marketName } from '../store/validate.js';
import { el } from './dom.js';
import type { MarketView } from './item.js';

export const HOOKS = ['assume-home-picker', 'my-market', 'mm-station-pick', 'mm-system', 'mm-station', 'mm-structure-pick', 'mm-structure-id', 'mm-use', 'mm-state', 'mm-allow', 'my-market-mount', 'my-market-variant', 'my-market-ro', 'my-market-hint', 'mm-docked-pick', 'mm-docked-character', 'mm-docked-read', 'mm-docked-state', 'mm-docked-use', 'mm-docked-allow'];
export const CLASSES = ['in-mymarket', 'in-mm', 'in-mmstate', 'in-input', 'in-btn', 'in-mono', 'in-dim'];
export const STATES = ['no_scope', 'no_character', 'no_access', 'gone', 'too_large', 'idle', 'reading', 'structure', 'station', 'in-space', 'name-unreadable', 'no-scope', 'no-token-scope', 'declined', 'failed', 'ask-failed'];

export type MarketStore = Pick<Store, 'getMarket' | 'setMarket' | 'clearMarket' | 'listFacilities'>;
export interface Roster {
  /** The signed-in characters in the user's order, as last read. */
  list(): readonly { id: number; name: string }[];
  refresh(): Promise<void>;
}
export interface MarketDeps {
  cache: Pick<PriceCache, 'cell' | 'requestMarket' | 'marketCell'>;
  /** The Settings hub: S and B come from it, and it is my market until another one is picked. */
  hub: HubKey;
  store?: MarketStore;
  structures?: Pick<StructureMarkets, 'on' | 'request' | 'cell'>;
  permissions?: Pick<PermissionsNamespace, 'get' | 'request'>;
  characters?: Roster;
  gateway?: StructureLane;
  /**
   * Read-only mode: the control names this Home and never edits the stored one. `market` is a getter because a draft's Home can change; `id` is the
   * mount's data-id (project, draft-build, draft); `pointer` says where to change it. With it the store is never read or written.
   */
  readOnly?: { id: string; market(): MyMarket | null; pointer: string };
  /**
   * Bound mode: the picker for one draft's Home. `value` is that Home (null: the Settings hub). `onPick` receives each change and says whether the
   * owner took it ('pick' a chosen market, null for the Settings hub; 'revert' the market a declined consent goes back to; 'rename' the same
   * structure with the name that was read). It answers true when it took the change; false when it did not and the picker says so ("My market could not be saved."); 'shown' when it did not and already shows the reason itself (the picker then says nothing, and keeps showing the Home the owner holds). `again` repeats the picker's whole step: an owner that offers a Retry calls it, so the steps after a stored pick are not lost. `flush` resolves true when the owner's store took what it was given, before the consent question is asked; false when it did not (no consent question then).
   * `facilities` feeds the "My facilities" group. With it the market key is never read or written.
   */
  bound?: {
    value(): MyMarket | null;
    onPick(m: MyMarket | null, how: 'pick' | 'revert' | 'rename', again?: () => void): boolean | 'shown' | Promise<boolean | 'shown'>;
    flush?(): Promise<boolean>;
    facilities?(): ReturnType<MarketStore['listFacilities']>;
  };
}

const HUB_FULL: Record<HubKey, string> = {
  jita: 'Jita IV - Moon 4 - Caldari Navy Assembly Plant', amarr: 'Amarr VIII (Oris) - Emperor Family Academy',
  dodixie: 'Dodixie IX - Moon 20 - Federation Navy Assembly Plant', rens: 'Rens VI - Moon 8 - Brutor Tribe Treasury',
  hek: 'Hek VIII - Moon 12 - Boundless Creation Factory',
};
/** The two picker options that open an entry instead of picking a market. */
const ENTRIES = { station: 'new-station', structure: 'new-structure', docked: 'new-docked' } as const;
type Entry = keyof typeof ENTRIES;
const entryOf = (value: string): Entry | null => (value === ENTRIES.station ? 'station' : value === ENTRIES.structure ? 'structure' : value === ENTRIES.docked ? 'docked' : null);
const NOT_SAVED = 'The project was not saved, so access to the structure was not asked for. Pick it again once the project saves.';
const NO_CHARACTER = 'Turn on structure markets for a character in Settings > Characters.';
const NOT_ALLOWED = 'Structure market access was not allowed.';
const DOCKED_TEXT = {
  reading: 'Reading where you are docked…',
  'in-space': 'You are not docked. Dock at the structure, then pick this again.',
  'ask-failed': 'Could not ask for the permission. Press the button again.',
  'no-token-scope': "This character's login does not carry the location permission yet: sign the character in again in Settings > Characters.",
  failed: 'Could not read where you are docked from ESI.',
  'name-unreadable': 'The structure ID is saved. Its name could not be read: you may not have docking access.',
  'no-scope': 'The structure ID is saved. Industry does not have the read-structures permission: press Allow.',
} as const;
/** The line of the docked entry (board frames 1-31): the state, its text and, for a station, what Use this station takes. */
interface DockedLine { s: string; text: string; station?: { stationId: number; name: string; systemId: number } }
/** What reading the name of a structure that was just stored came to. */
type NameResult = { state: 'ok'; name: string } | { state: 'no-scope' | 'forbidden' | 'no-token-scope' | 'failed' | 'wait' | 'none' };

interface Choice { value: string; label: string; id: number; systemId?: number }

export const nameOf = (m: MyMarket): string => (m.kind === 'hub' ? HUB_FULL[m.hub] : m.name);
/** The full name of my market: the stored pick, else the Settings hub. For a page that cannot read my market. */
export const myMarketName = (store: Pick<MarketStore, 'getMarket'> | undefined, hub: HubKey): string => nameOf(store?.getMarket() ?? { v: 1, kind: 'hub', hub });
/** The short label of my market for a column head (board "Buy cost (Home)"): a hub's short name, else the station or structure name up to its first " - ". */
export const myMarketShort = (store: Pick<MarketStore, 'getMarket'> | undefined, hub: HubKey): string => {
  const m = store?.getMarket() ?? { v: 1, kind: 'hub', hub };
  return m.kind === 'hub' ? HUB_LABEL[m.hub] : m.name.split(' - ')[0]!;
};
const valueOf = (m: MyMarket): string => (m.kind === 'hub' ? `h:${m.hub}` : m.kind === 'station' ? `s:${m.stationId}` : `t:${m.structureId}`);
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export class MyMarketControl {
  /** The `label.in-mymarket` of the header (the read-only mount in read-only mode); null without a store. */
  readonly label: HTMLElement | null = null;
  /** What the last pick could not do, for a note under the header. */
  notice = '';
  private readonly select: HTMLSelectElement | null = null;
  private entry: { kind: Entry; node: HTMLElement } | null = null;
  private entering: Entry | null = null;
  /** The text field of the open entry, kept to pre-fill it from `suggest`. */
  private entryInput: HTMLInputElement | null = null;
  /** A suggestion made before the entry node exists: put into its field when it is built. */
  private suggested = '';
  private banner: { key: string; node: HTMLElement } | null = null;
  private signature = '';
  private choices: Choice[] = [];
  /** The last pick that is not a structure: a refused consent goes back to it. */
  private other: MyMarket | null = null;
  private seq = 0;
  /** True after a key on the select and before the next pointer press: a change then only moves the selection. */
  private keyed = false;
  /** A keyboard move not yet committed (Enter or leaving the select commits it). */
  private held: string | null = null;
  /** A pick waiting on its region lookup: redraws keep showing it. */
  private choosing: string | null = null;
  private roName: HTMLElement | null = null;
  /** The line under the picker, the character the read is for (0: the first), a read in flight and the entry's two controls. */
  private docked: DockedLine | null = null;
  private dockedChar = 0;
  private reading = false;
  private dockedUi: { select: HTMLSelectElement; read: HTMLButtonElement; signature: string } | null = null;
  private dockedBanner: { key: string; node: HTMLElement } | null = null;
  private stack: { a: HTMLElement; b: HTMLElement; node: HTMLElement } | null = null;

  constructor(private readonly d: MarketDeps, private readonly typeIds: () => number[], private readonly redraw: () => void) {
    if (d.readOnly) { this.label = this.mount(d.readOnly); return; }
    if (!d.store && !d.bound) return;
    const stored = this.stored();
    this.other = stored && stored.kind !== 'structure' ? stored : null;
    const select = el('select', { cls: 'in-input', t: 'my-market' });
    select.setAttribute('aria-label', 'My market');
    if (d.bound) select.setAttribute('size', '12');
    // A closed select fires change on every arrow key, so a keyboard move only holds the value; Enter or leaving the select commits
    // it. A pointer pick commits at once. Only a committed pick stores, reads or asks for consent.
    select.addEventListener('pointerdown', () => { this.keyed = false; });
    select.addEventListener('keydown', (e: Event) => {
      if ((e as KeyboardEvent).key !== 'Enter') { this.keyed = true; return; }
      this.keyed = false;
      this.commit();
    });
    select.addEventListener('change', () => {
      if (this.keyed) { this.held = select.value; return; }
      this.held = null;
      void this.pick(select.value);
    });
    select.addEventListener('blur', () => { this.keyed = false; this.commit(); });
    select.addEventListener('focus', () => {
      this.sync();
      // A structure pick needs a character: an empty roster is read now, so the pick does not wait for it before it asks (pickStructure).
      if (!this.anyone()) void this.d.characters?.refresh();
    });
    const label = el('label', { cls: 'in-mymarket', ...(d.bound ? { t: 'assume-home-picker' } : {}) });
    label.append(document.createTextNode('My market '), select);
    this.select = select;
    this.label = label;
  }

  /** The read-only mount (board indVariants): project, draft and draft-build pages. */
  private mount(ro: NonNullable<MarketDeps['readOnly']>): HTMLElement {
    const mount = el('div', { t: 'my-market-mount' });
    mount.setAttribute('data-id', ro.id);
    const variant = el('div', { t: 'my-market-variant' });
    const label = el('label', { cls: 'in-mymarket' });
    const name = el('span', { cls: 'in-mono', t: 'my-market-ro', text: this.roText() });
    label.append(document.createTextNode('My market '), name);
    variant.append(label, document.createTextNode(' '), el('span', { cls: 'in-dim', t: 'my-market-hint', text: ro.pointer }));
    mount.append(variant);
    this.roName = name;
    return mount;
  }

  private roText(): string { const m = this.d.readOnly?.market() ?? null; return m === null ? 'Not used' : nameOf(m); }

  /**
   * The page is going: a held keyboard move is dropped (removing the select blurs it) and a pick still in flight stops before it asks
   * for consent.
   */
  dispose(): void {
    ++this.seq;
    this.keyed = false;
    this.held = null;
    this.choosing = null;
    this.entering = null;
    this.entry = null;
    this.clearDocked();
  }

  /** Closes an open entry and forgets the suggested text (the owner of the control left the picker). */
  cancelEntry(): void { ++this.seq; this.choosing = null; this.held = null; this.entering = null; this.entry = null; this.entryInput = null; this.suggested = ''; this.clearDocked(); }

  /** The market the control stands for, null when it is read-only and no Home is set. */
  private stored(): MyMarket | null { return this.d.readOnly ? this.d.readOnly.market() : this.d.bound ? this.d.bound.value() : this.d.store?.getMarket() ?? null; }
  private current(): MyMarket { return this.stored() ?? { v: 1, kind: 'hub', hub: this.d.hub }; }
  /** The name of what My market stays at, for a notice: in bound mode a draft with no Home has no market, so it reads Not used. */
  private stays(): string { return this.d.bound && this.stored() === null ? 'Not used' : nameOf(this.current()); }

  /** Whether any character is signed in: the structure reader tries each of them, whichever one the pick was stored with. */
  private anyone(): boolean { return (this.d.characters?.list().length ?? 0) > 0; }

  private commit(): void {
    const value = this.held;
    this.held = null;
    if (value !== null) void this.pick(value);
  }

  /**
   * Writes the options and the selection: a held keyboard move or a pick in progress wins over the stored market. The option nodes are
   * replaced only when the list itself changes, and the value is set only when it differs, so an open or focused select is left alone.
   */
  sync(): void {
    if (this.d.readOnly) {
      const text = this.roText();
      if (this.roName && this.roName.textContent !== text) this.roName.textContent = text;
      return;
    }
    const select = this.select;
    if (!select || (!this.d.store && !this.d.bound)) return;
    const now = this.current();
    const mine: Choice[] = [];
    for (const f of this.d.bound ? this.d.bound.facilities?.() ?? [] : this.d.store!.listFacilities()) {
      const id = f.kind === 'structure' ? f.structureId : f.stationId;
      if (id === undefined) continue;
      const value = `${f.kind === 'structure' ? 't' : 's'}:${id}`;
      if (!mine.some((c) => c.value === value)) mine.push({ value, label: f.label, id, systemId: f.systemId });
    }
    const stations: Choice[] = [];
    if (now.kind === 'station' && !mine.some((c) => c.value === valueOf(now))) stations.push({ value: valueOf(now), label: now.name, id: now.stationId });
    stations.push({ value: ENTRIES.station, label: 'Pick a system, then a station…', id: 0 });
    const others: Choice[] = [];
    if (now.kind === 'structure' && !mine.some((c) => c.value === valueOf(now))) others.push({ value: valueOf(now), label: now.name, id: now.structureId });
    others.push({ value: ENTRIES.docked, label: "The structure I'm docked in", id: 0 });
    others.push({ value: ENTRIES.structure, label: 'Enter a structure ID…', id: 0 });
    const groups: [string, Choice[]][] = [['Trade hubs', HUBS.map((h) => ({ value: `h:${h.key}`, label: HUB_FULL[h.key], id: h.station }))]];
    if (mine.length > 0) groups.push(['My facilities', mine]);
    groups.push(['Other station', stations], ['Other structure', others]);
    this.choices = groups.flatMap(([, list]) => list);
    const value = this.held ?? (this.entering ? ENTRIES[this.entering] : this.choosing ?? valueOf(now));
    const signature = JSON.stringify(groups.map(([g, list]) => [g, list.map((c) => [c.value, c.label])]));
    if (signature !== this.signature) {
      this.signature = signature;
      select.textContent = '';
      for (const [g, list] of groups) {
        const group = el('optgroup');
        group.setAttribute('label', g);
        for (const c of list) {
          const o = el('option', { text: c.label });
          o.setAttribute('value', c.value);
          if (c.value === value) o.setAttribute('selected', '');
          group.append(o);
        }
        select.append(group);
      }
    }
    if (select.value !== value) select.value = value;
  }

  /** The open entry (other station or structure ID), else null. The same node for as long as it stays open. */
  entryEl(): HTMLElement | null {
    const kind = this.entering;
    if (!kind) { this.entry = null; return null; }
    if (this.entry?.kind !== kind) this.entry = { kind, node: kind === 'station' ? this.stationEntry() : kind === 'docked' ? this.dockedEntry() : this.structureEntry() };
    if (kind === 'docked') this.syncDocked();
    return this.entry.node;
  }

  /**
   * Opens the entry a typed text points to (digits: a structure ID; anything else: a system name) with the text in its field, so a query typed
   * elsewhere is not lost. Nothing is read until the user confirms the field (Enter, Use or leaving it).
   */
  suggest(text: string): void {
    const t = text.trim();
    if (t === '') return;
    const kind: Entry = /^\d+$/.test(t) ? 'structure' : 'station';
    if (this.entering !== kind) { this.entry = null; this.entryInput = null; }
    this.entering = kind;
    this.suggested = t;
    this.entryEl();
    if (this.entryInput !== null) this.entryInput.value = t;
  }

  private structureEntry(): HTMLElement {
    const input = el('input', { cls: 'in-input', t: 'mm-structure-id' });
    this.entryInput = input;
    if (this.suggested !== '') input.value = this.suggested;
    input.setAttribute('inputmode', 'numeric');
    input.setAttribute('aria-label', 'Structure ID');
    const use = el('button', { cls: 'in-btn', t: 'mm-use', text: 'Use' });
    use.type = 'button';
    const go = (): void => { void this.enter(input.value.trim()); };
    use.addEventListener('click', go);
    input.addEventListener('keydown', (e: Event) => { if ((e as KeyboardEvent).key === 'Enter') go(); });
    const span = el('span', { cls: 'in-mm', t: 'mm-structure-pick' });
    span.append(input, use);
    return span;
  }

  /**
   * A system by name, then one of its NPC stations. The name is taken on Enter or when the field is left, never per keystroke. The
   * station list follows the picker's keyboard rule: a move only holds the value; Enter or leaving the list commits it.
   */
  private stationEntry(): HTMLElement {
    const input = el('input', { cls: 'in-input', t: 'mm-system' });
    this.entryInput = input;
    if (this.suggested !== '') input.value = this.suggested;
    input.setAttribute('aria-label', 'System');
    const select = el('select', { cls: 'in-input', t: 'mm-station' });
    select.setAttribute('aria-label', 'Station');
    const span = el('span', { cls: 'in-mm', t: 'mm-station-pick' });
    span.append(input, select);
    let systemId = 0;
    /** The last read of `systemId` was not complete, so Enter reads it again. */
    let retry = false;
    let stations: StationInfo[] = [];
    let keyed = false;
    let held: string | null = null;
    // Nothing is preselected, so a pick of any station fires change.
    const fill = (list: StationInfo[]): void => {
      stations = list;
      held = null;
      select.textContent = '';
      for (const s of list) {
        const o = el('option', { text: s.name });
        o.setAttribute('value', String(s.stationId));
        select.append(o);
      }
      select.value = '';
    };
    const read = async (enter: boolean): Promise<void> => {
      const text = input.value.trim();
      const hit = text === '' ? null : systemNamed(text);
      const next = hit === null || typeof hit === 'string' ? 0 : hit[0];
      if (next !== 0 && next === systemId && !(enter && retry)) return;
      const mine = ++this.seq;
      systemId = next;
      retry = false;
      fill([]);
      if (hit === null) { this.say(''); return; }
      if (hit === 'none') { this.say(`No system matches ${text}.`); return; }
      if (hit === 'many') { this.say(`More than one system matches ${text}. Type the full name.`); return; }
      const [id, name] = hit;
      input.value = name;
      this.say(`Reading stations in ${name} from ESI…`);
      let info: SystemInfo | null = null;
      try {
        if (this.d.gateway) info = await readSystem(this.d.gateway, this.characterId(), id, { stations: true });
      } catch { /* said below */ }
      if (mine !== this.seq) return;
      const status = info ? stationsStatus(info) : 'error';
      retry = status === 'error' || status === 'partial';
      fill(info?.stations ?? []);
      this.say(status === 'ok' ? '' : status === 'none' ? `${name} has no NPC station.`
        : status === 'partial' ? `Some stations in ${name} could not be read from ESI, so the list may be incomplete.` : `Could not read the stations in ${name} from ESI.`);
    };
    const pick = async (value: string): Promise<void> => {
      const station = stations.find((s) => String(s.stationId) === value);
      if (station && !(await this.pickStation(station, systemId))) select.value = '';
    };
    const commit = (): void => {
      const value = held;
      held = null;
      if (value !== null) void pick(value);
    };
    // A redraw that moves a focused field blurs it and gives the focus back: only a field that stays left was left. The blur of an
    // entry that is closed or gone does nothing.
    const left = (node: HTMLElement, then: () => void): void => {
      node.addEventListener('blur', () => {
        queueMicrotask(() => { if (this.entry?.node === span && document.activeElement !== node) then(); });
      });
    };
    input.addEventListener('keydown', (e: Event) => { if ((e as KeyboardEvent).key === 'Enter') void read(true); });
    left(input, () => { void read(false); });
    select.addEventListener('pointerdown', () => { keyed = false; });
    select.addEventListener('keydown', (e: Event) => {
      if ((e as KeyboardEvent).key !== 'Enter') { keyed = true; return; }
      keyed = false;
      commit();
    });
    select.addEventListener('change', () => {
      if (keyed) { held = select.value; return; }
      held = null;
      void pick(select.value);
    });
    left(select, () => { keyed = false; commit(); });
    return span;
  }

  // ---- "The structure I'm docked in" ------------------------------------------------------------------------------------

  /** The entry: the Read button, and a character select with two or more characters. Built once; `syncDocked` keeps it current. */
  private dockedEntry(): HTMLElement {
    const select = el('select', { cls: 'in-input', t: 'mm-docked-character' });
    select.setAttribute('aria-label', 'Character');
    select.addEventListener('change', () => { this.dockedChar = Number(select.value) || 0; });
    const read = el('button', { cls: 'in-btn', t: 'mm-docked-read', text: "Read where I'm docked" });
    read.type = 'button';
    read.addEventListener('click', () => { void this.readHere(); });
    this.dockedUi = { select, read, signature: '' };
    return el('span', { cls: 'in-mm', t: 'mm-docked-pick' });
  }

  private syncDocked(): void {
    const ui = this.dockedUi;
    const node = this.entry?.kind === 'docked' ? this.entry.node : null;
    if (!ui || !node) return;
    const list = this.d.characters?.list() ?? [];
    const signature = list.length > 1 ? JSON.stringify(list.map((c) => [c.id, c.name])) : '';
    if (signature !== ui.signature || node.childNodes.length === 0) {
      ui.signature = signature;
      ui.select.textContent = '';
      if (signature !== '') for (const c of list) { const o = el('option', { text: c.name }); o.setAttribute('value', String(c.id)); ui.select.append(o); }
      node.textContent = '';
      if (signature !== '') node.append(ui.select);
      node.append(ui.read);
    }
    if (signature !== '') {
      const want = String(list.some((c) => c.id === this.dockedChar) ? this.dockedChar : list[0]!.id);
      if (ui.select.value !== want) ui.select.value = want;
    }
    const text = this.reading ? 'Reading…' : "Read where I'm docked";
    if (ui.read.textContent !== text) ui.read.textContent = text;
    if (this.reading) ui.read.setAttribute('disabled', ''); else ui.read.removeAttribute('disabled');
  }

  /** The character the docked read is for: the chosen one, else the first. */
  private dockedCharacter(): number {
    const list = this.d.characters?.list() ?? [];
    return list.some((c) => c.id === this.dockedChar) ? this.dockedChar : list[0]?.id ?? 0;
  }

  /** The docked line now shown: the read in flight, else the last result, else (entry open) the idle line, else none. */
  private dockedNow(): DockedLine | null {
    if (this.reading) return { s: 'reading', text: DOCKED_TEXT.reading };
    if (this.docked !== null) return this.docked;
    if (this.entering === 'docked') return { s: 'idle', text: `Dock at the structure, then press Read. My market stays on ${this.stays()} until then.` };
    return null;
  }

  private dockedLineEl(): HTMLElement | null {
    const line = this.dockedNow();
    if (line === null) { this.dockedBanner = null; return null; }
    const key = `${line.s}|${line.text}|${line.station?.stationId ?? ''}`;
    if (this.dockedBanner?.key === key) return this.dockedBanner.node;
    const node = el('div', { cls: 'in-mmstate', t: 'mm-docked-state' });
    node.setAttribute('role', 'status');
    node.setAttribute('data-s', line.s);
    node.append(el('span', { text: line.text }));
    const button = (t: string, text: string, click: () => void): void => {
      const b = el('button', { cls: 'in-btn', t, text });
      b.type = 'button';
      b.setAttribute('data-pri', '1');
      b.addEventListener('click', click);
      node.append(b);
    };
    if (line.s === 'station') button('mm-docked-use', 'Use this station', () => { void this.useStation(); });
    if (line.s === 'no-scope') button('mm-docked-allow', 'Allow', () => { void this.allowName(); });
    this.dockedBanner = { key, node };
    return node;
  }

  /** The picker moved on (another pick, a stored station, the page going): the docked line and a read in flight are dropped. */
  private clearDocked(): void { this.docked = null; this.reading = false; }

  private show(line: DockedLine | null): void { this.docked = line; this.reading = false; this.syncDocked(); this.redraw(); }

  /**
   * The Read button. The draft is stored first (bound mode: a grant restarts the page), then one question for every scope the path may need
   * (the host takes a question only just after the press, and a held grant is answered at once), and only then the location read.
   */
  private async readHere(): Promise<void> {
    if (this.reading) return;
    const mine = ++this.seq;
    this.notice = '';
    this.docked = null;
    this.reading = true;
    this.syncDocked();
    this.redraw();
    if (this.d.bound?.flush) {
      let stored = false;
      try { stored = await this.d.bound.flush(); } catch { /* not stored */ }
      if (mine !== this.seq) return;
      if (!stored) { this.show(null); this.say(NOT_SAVED); return; }
    }
    let answer: string | undefined;
    try { answer = await this.d.permissions?.request({ esi: [LOCATION_SCOPE, STRUCTURE_MARKETS_SCOPE, STRUCTURE_SCOPE] }); } catch {
      if (mine === this.seq) this.show({ s: 'ask-failed', text: DOCKED_TEXT['ask-failed'] });
      return;
    }
    if (mine !== this.seq) return;
    // The one question covers the structure scopes too: a user who holds the location scope and said no to the others still gets the station
    // read; a structure then falls to the no-scope line (Allow) below.
    if (answer === 'declined' && !(await this.locationHeld())) { if (mine === this.seq) this.show({ s: 'declined', text: `Reading where you are docked was not allowed. My market stays ${this.stays()}.` }); return; }
    if (mine !== this.seq) return;
    const { gateway, permissions } = this.d;
    if (!gateway || !permissions) { this.show({ s: 'failed', text: DOCKED_TEXT.failed }); return; }
    // An empty roster is refreshed once; still empty, there is no character to ask ESI about.
    if ((this.d.characters?.list() ?? []).length === 0) {
      try { await this.d.characters?.refresh(); } catch { /* still empty */ }
      if (mine !== this.seq) return;
    }
    const characterId = this.dockedCharacter();
    if (characterId === 0) { this.show({ s: 'no_character', text: NO_CHARACTER }); return; }
    const slotted = slottedEsi({
      granted: async () => (await permissions.get()).granted.esi?.includes(LOCATION_SCOPE) ?? false,
      get: (path) => gateway.get(1, { characterId, path }),
    });
    const where = await readDocked(characterId, slotted.esi);
    if (mine !== this.seq) return;
    const wait = slotted.waitMs();
    if (wait > 0 && where.state === 'failed') {
      this.show(null);
      this.say(`Too many failed ESI reads just now: where you are docked was not read. Try again in ${Math.ceil(wait / 1000)} s.`);
      return;
    }
    switch (where.state) {
      case 'in-space': this.show({ s: 'in-space', text: DOCKED_TEXT['in-space'] }); return;
      case 'no-token-scope': this.show({ s: 'no-token-scope', text: DOCKED_TEXT['no-token-scope'] }); return;
      case 'no-scope': case 'failed': this.show({ s: 'failed', text: DOCKED_TEXT.failed }); return;
      case 'station': await this.dockedStation(where.stationId, where.solarSystemId, characterId, mine); return;
      case 'structure': break;
    }
    await this.dockedStructure(where.structureId, characterId);
  }

  /** A structure is stored the way a typed ID is (the question was asked with the read, so it is not asked again) and then named. */
  private async dockedStructure(structureId: number, characterId: number): Promise<void> {
    const mine = this.seq;
    this.entering = null;
    this.entry = null;
    const named = await this.pickStructure(structureId, '', characterId, () => { this.retried(); void this.dockedStructure(structureId, characterId); });
    if (mine !== this.seq) return;
    if (named === null) { this.show(null); return; }
    this.showName(named);
  }

  private async locationHeld(): Promise<boolean> {
    try { return (await this.d.permissions?.get())?.granted.esi?.includes(LOCATION_SCOPE) ?? false; } catch { return false; }
  }

  private showName(r: NameResult): void {
    switch (r.state) {
      case 'ok': this.show({ s: 'structure', text: `Docked in ${r.name}. It is now your market.` }); return;
      case 'no-scope': this.show({ s: 'no-scope', text: DOCKED_TEXT['no-scope'] }); return;
      case 'wait': case 'none': this.show(null); return;
      default: this.show({ s: 'name-unreadable', text: DOCKED_TEXT['name-unreadable'] });
    }
  }

  private async dockedStation(stationId: number, systemId: number, characterId: number, mine: number): Promise<void> {
    let name = '';
    try {
      const r = await this.d.gateway!.get(1, { characterId, path: `/universe/stations/${stationId}` });
      if (r.status === 200 && isRec(r.body) && typeof r.body.name === 'string') name = r.body.name;
    } catch { /* failed below */ }
    if (mine !== this.seq) return;
    if (name === '') { this.show({ s: 'failed', text: DOCKED_TEXT.failed }); return; }
    this.show({ s: 'station', text: `You are docked in an NPC station: ${name}.`, station: { stationId, name, systemId } });
  }

  private async useStation(): Promise<void> {
    const st = this.docked?.station;
    if (!st) return;
    await this.pickStation({ stationId: st.stationId, name: st.name }, st.systemId);
  }

  /** The Allow button of the docked line: asks for the structure read scope and reads the name of the structure that was stored. */
  private async allowName(): Promise<void> {
    const stored = this.stored();
    if (stored?.kind !== 'structure') return;
    const mine = ++this.seq;
    this.reading = true;
    this.syncDocked();
    this.redraw();
    if (this.d.bound?.flush) {
      let ok = false;
      try { ok = await this.d.bound.flush(); } catch { /* not stored */ }
      if (mine !== this.seq) return;
      if (!ok) { this.show(null); this.say(NOT_SAVED); return; }
    }
    try {
      if ((await this.d.permissions?.request({ esi: [STRUCTURE_SCOPE] })) === 'declined') { if (mine === this.seq) this.show({ s: 'no-scope', text: DOCKED_TEXT['no-scope'] }); return; }
    } catch { if (mine === this.seq) this.show({ s: 'no-scope', text: DOCKED_TEXT['no-scope'] }); return; }
    if (mine !== this.seq) return;
    const named = await this.name(stored, mine);
    if (mine === this.seq) this.showName(named);
  }

  /** Stores a station of the other station entry and closes the entry. False when nothing was stored and the entry stays. */
  private async pickStation(station: StationInfo, systemId: number): Promise<boolean> {
    const mine = ++this.seq;
    this.say('');
    const regionId = await this.regionOf(systemId);
    if (mine !== this.seq) return true;
    if (regionId === null) { this.sayNoRegion(); return false; }
    const next: MyMarket = { v: 1, kind: 'station', stationId: station.stationId, systemId, regionId, name: marketName(station.name, station.stationId, 'station') };
    if (!(await this.save(next, 'pick', () => { void this.pickStation(station, systemId); }))) return false;
    this.other = next;
    if (mine !== this.seq) return true;
    this.entering = null;
    this.clearDocked();
    this.redraw();
    await this.demand();
    return true;
  }

  /**
   * The lines under the picker: the docked line, the state line of a structure market that cannot be read, or both stacked in
   * an unclassed wrapper (docked line first). Null when neither shows. Every node is kept while it says the same.
   */
  bannerEl(): HTMLElement | null {
    const a = this.dockedLineEl();
    const b = this.stateEl();
    if (a !== null && b !== null) {
      if (this.stack?.a !== a || this.stack.b !== b) { const node = el('div'); node.append(a, b); this.stack = { a, b, node }; }
      return this.stack.node;
    }
    this.stack = null;
    return a ?? b;
  }

  /** True when my market has no state line of its own: a structure market that can be read, or none (the docked line does not count). */
  marketReadable(): boolean { return this.state() === null; }

  /** The state line of a structure market that cannot be read, or null. The node is kept while it says the same. */
  private stateEl(): HTMLElement | null {
    const state = this.state();
    if (!state) { this.banner = null; return null; }
    const [s, text] = state;
    const key = `${s}|${text}`;
    if (this.banner?.key === key) return this.banner.node;
    const node = el('div', { cls: 'in-mmstate', t: 'mm-state' });
    node.setAttribute('role', 'status');
    node.setAttribute('data-s', s);
    node.append(el('span', { text }));
    if (s === 'no_scope') {
      const allow = el('button', { cls: 'in-btn', t: 'mm-allow', text: 'Allow structure markets' });
      allow.type = 'button';
      allow.addEventListener('click', () => { void this.allow(); });
      node.append(allow);
    }
    this.banner = { key, node };
    return node;
  }

  private state(): [string, string] | null {
    const m = this.stored();
    if (!m || m.kind !== 'structure') return null;
    if (!this.anyone()) return ['no_character', NO_CHARACTER];
    const typeId = this.typeIds()[0];
    const cell = typeId === undefined ? undefined : this.d.structures?.cell(m.structureId, typeId);
    switch (cell?.state) {
      case 'no_scope': return ['no_scope', 'Reading this structure market needs your permission.'];
      case 'no_character': return ['no_character', NO_CHARACTER];
      case 'no_access': {
        const name = this.d.characters?.list().find((c) => c.id === cell.deniedCharacterId)?.name ?? 'your characters';
        return ['no_access', `No market access at this structure for ${name}.`];
      }
      case 'gone': return ['gone', 'Structure not found. Check the ID or pick another market.'];
      case 'too_large': return ['too_large', 'This structure market is too large to read. No partial prices are shown.'];
      default: return null;
    }
  }

  /** My market's part of the price trio of one type. */
  view(typeId: number): Pick<MarketView, 'marketName' | 'mine' | 'mineIsHub' | 'noMine'> {
    if (this.d.readOnly && this.d.readOnly.market() === null) return { marketName: 'Not used', noMine: true };
    const m = this.current();
    const name = nameOf(m);
    if (m.kind === 'structure') {
      const c = this.anyone() ? this.d.structures?.cell(m.structureId, typeId) : undefined;
      return { marketName: name, mine: { ...(c?.depth ? { depth: c.depth } : {}), pending: c?.pending ?? false, ...(c?.error ? { error: c.error } : {}) } };
    }
    const isHub = m.kind === 'hub' && m.hub === this.d.hub;
    const c = isHub ? this.d.cache.cell(typeId) : this.d.cache.marketCell(this.marketOf(m), typeId);
    const mine = c && {
      ...(c.depth ? { depth: c.depth } : {}), pending: c.pending,
      ...(c.depthReason === 'depth_too_large' ? { depthReason: c.depthReason } : {}), ...(c.error ? { error: c.error } : {}),
    };
    return { marketName: name, ...(mine ? { mine } : {}), ...(isHub ? { mineIsHub: true } : {}) };
  }

  private marketOf(m: Exclude<MyMarket, { kind: 'structure' }>): Market {
    return m.kind === 'hub' ? hubOf(m.hub) : { region: m.regionId, station: m.stationId };
  }

  /** Reads my market for the shown types. The hub itself is read by the page. The reader refuses what is not due yet; `newer` (Refresh) also takes a newer order-book file. */
  async demand(o: RequestOptions = {}): Promise<void> {
    const ids = this.typeIds();
    const m = this.stored();
    if (ids.length === 0 || !m || (m.kind === 'hub' && m.hub === this.d.hub)) return;
    let read: Promise<void>;
    if (m.kind === 'structure') {
      await this.d.characters?.refresh();
      read = this.anyone() && this.d.structures ? this.d.structures.request(m.structureId, ids) : Promise.resolve();
    } else read = this.d.cache.requestMarket(this.marketOf(m), ids, o);
    this.redraw();
    await read;
    this.redraw();
  }

  /**
   * The owner changed the Home some other way (a toggle, Reset, Undo): a pick still reading or waiting for the host's answer stops there,
   * and the notice about it goes with it.
   */
  drop(): void {
    ++this.seq;
    const changed = this.choosing !== null || this.notice !== '' || this.docked !== null || this.reading;
    this.choosing = null;
    this.notice = '';
    this.clearDocked();
    if (changed) this.redraw();
  }

  private say(notice: string): void { this.notice = notice; this.redraw(); }

  /** Stores a pick (null: the Settings hub). False when the store refused it. */
  private async save(m: MyMarket | null, how: 'pick' | 'revert' | 'rename' = 'pick', again?: () => void): Promise<boolean> {
    try {
      if (this.d.bound) {
        const took = await this.d.bound.onPick(m, how, again);
        if (took === true) return true;
        // 'shown': the owner refused and shows the reason itself; the picker adds no notice of its own.
        if (took === false) this.say('My market could not be saved.');
        else this.redraw();
        return false;
      }
      if (m) await this.d.store!.setMarket(m); else await this.d.store!.clearMarket();
      return true;
    } catch { this.say('My market could not be saved.'); return false; }
  }

  private sayNoRegion(): void { this.say(`The region of this station could not be read. My market stays ${this.stays()}.`); }

  /** The character the public universe reads go out as; 0 when none is signed in. */
  private characterId(): number { return this.d.characters?.list()[0]?.id ?? 0; }

  private async pick(value: string): Promise<void> {
    const entry = entryOf(value);
    // The entry that is open already stays as it is, with whatever it is reading.
    if (entry !== null && entry === this.entering) { this.redraw(); return; }
    const mine = ++this.seq;
    this.notice = '';
    this.choosing = null;
    this.entering = entry;
    this.suggested = '';
    this.clearDocked();
    if (entry) { this.redraw(); return; }
    if (value === valueOf(this.current())) { this.redraw(); await this.demand(); return; }
    const choice = this.choices.find((c) => c.value === value);
    if (!choice) { this.redraw(); return; }
    if (value.startsWith('t:')) { await this.pickStructure(choice.id, choice.label); return; }
    let next: MyMarket | null = null;
    if (value.startsWith('h:')) {
      const hub = value.slice(2) as HubKey;
      if (hub !== this.d.hub) next = { v: 1, kind: 'hub', hub };
    } else {
      this.choosing = value;
      const regionId = choice.systemId === undefined ? null : await this.regionOf(choice.systemId);
      if (mine !== this.seq) return;
      this.choosing = null;
      if (regionId === null || choice.systemId === undefined) { this.sayNoRegion(); return; }
      next = { v: 1, kind: 'station', stationId: choice.id, systemId: choice.systemId, regionId, name: marketName(choice.label, choice.id, 'station') };
    }
    await this.commitPick(next);
  }

  /** A pick that asks nothing: stored, then the market is read. */
  private async commitPick(next: MyMarket | null): Promise<void> {
    if (!(await this.save(next, 'pick', () => { this.retried(); void this.commitPick(next); }))) return;
    this.other = next;
    this.redraw();
    await this.demand();
  }

  /** A Retry starts a step anew: what is still pending is dropped, as after any new pick. */
  private retried(): void { ++this.seq; this.notice = ''; }

  private async regionOf(systemId: number): Promise<number | null> {
    const gateway = this.d.gateway;
    if (!gateway) return null;
    const characterId = this.characterId();
    const field = async (path: string, key: string): Promise<number | null> => {
      const r = await gateway.get(1, { characterId, path });
      const v = r.status === 200 && isRec(r.body) ? r.body[key] : null;
      return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null;
    };
    try {
      const constellation = await field(`/universe/systems/${systemId}`, 'constellation_id');
      return constellation === null ? null : await field(`/universe/constellations/${constellation}`, 'region_id');
    } catch { return null; }
  }

  private async enter(text: string): Promise<void> {
    const id = Number(text);
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(id) || id <= 0) { this.say('A structure ID is a whole number.'); return; }
    ++this.seq;
    this.notice = '';
    this.entering = null;
    await this.pickStructure(id, '');
  }

  /**
   * The pick is written before the host's question, because a grant restarts the page. The host takes `permissions.request`
   * only just after the user's action, so two things alone are awaited before it: the store write (a pick that was not stored asks
   * nothing) and, only while no character is known, the roster read (the stored pick names a character).
   */
  private async pickStructure(structureId: number, label: string, docked?: number, again: () => void = () => { this.retried(); void this.pickStructure(structureId, label, docked); }): Promise<NameResult | null> {
    const mine = this.seq;
    if (!this.d.characters?.list().length) await this.d.characters?.refresh();
    if (mine !== this.seq) return null;
    // A docked pick is stored for the character that was read, and its question (all scopes at once) was put before the read.
    const characterId = docked ?? this.d.characters?.list()[0]?.id;
    if (characterId === undefined) { this.say(NO_CHARACTER); return null; }
    const picked: MyMarket = { v: 1, kind: 'structure', structureId, name: marketName(label, structureId, 'structure'), characterId };
    if (!(await this.save(picked, 'pick', again)) || mine !== this.seq) return null;
    this.redraw();
    // The owner of a bound picker has the pick stored before the host's question: a grant restarts the page.
    if (docked === undefined && this.d.bound?.flush) {
      let stored = false;
      try { stored = await this.d.bound.flush(); } catch { /* not stored */ }
      if (mine !== this.seq) return null;
      if (!stored) { this.say(NOT_SAVED); return null; }
    }
    if (docked === undefined && await this.consent() === 'declined') {
      if (mine === this.seq) await this.declined();
      return null;
    }
    await this.demand();
    // Also on the typed-ID path: a newer pick or page change during the consent read drops the name read.
    if (mine !== this.seq) return null;
    return label === '' ? this.name(picked, mine) : null;
  }

  /** The user said no to the structure markets: the pick is taken back and the picker says why. */
  private async declined(): Promise<void> {
    if (!(await this.save(this.other, 'revert', () => { this.retried(); void this.declined(); }))) return;
    this.say(`${NOT_ALLOWED} My market stays ${this.stays()}.`);
    await this.demand();
  }

  /**
   * `declined` only when the user said no; a question the host could not take leaves the pick, and the state line offers it again.
   * No permission read comes first: the host answers a held grant at once, with no question (host permissionsmethods.ts).
   */
  private async consent(): Promise<'declined' | 'other'> {
    try {
      return (await this.d.permissions?.request({ esi: [STRUCTURE_MARKETS_SCOPE] })) === 'declined' ? 'declined' : 'other';
    } catch { return 'other'; }
  }

  private async allow(): Promise<void> {
    this.notice = '';
    try {
      if ((await this.d.permissions?.request({ esi: [STRUCTURE_MARKETS_SCOPE] })) === 'declined') { this.say(NOT_ALLOWED); return; }
    } catch { this.say('The permission question could not be opened. Try again.'); return; }
    await this.demand();
  }

  /**
   * The name of a hand-entered structure, only when the structure read scope is granted already; it is never asked for here. The read
   * takes a slot of the shared window of failed ESI answers (facilities/budget.ts) like every other /universe/structures reader; with
   * none free it sends nothing and a note says when to try again.
   */
  private async name(picked: Extract<MyMarket, { kind: 'structure' }>, mine: number): Promise<NameResult> {
    const { gateway, permissions } = this.d;
    if (!gateway || !permissions) return { state: 'none' };
    const slotted = slottedEsi({
      granted: async () => (await permissions.get()).granted.esi?.includes(STRUCTURE_SCOPE) ?? false,
      get: (path) => gateway.get(1, { characterId: picked.characterId, path }),
    });
    const read = await prefillStructure(picked.structureId, slotted.esi);
    if (mine !== this.seq) return { state: 'none' };
    const wait = slotted.waitMs();
    if (wait > 0) { this.say(`Too many failed ESI reads just now: the structure name was not read. Try again in ${Math.ceil(wait / 1000)} s.`); return { state: 'wait' }; }
    if (!('name' in read)) return { state: read.state === 'declined' ? 'failed' : read.state };
    const name = marketName(read.name, picked.structureId, 'structure');
    if (await this.save({ ...picked, name }, 'rename')) this.redraw();
    // A structure that answers with no name keeps the placeholder name: the docked line then says the name could not be read.
    return read.name === '' ? { state: 'failed' } : { state: 'ok', name };
  }
}
