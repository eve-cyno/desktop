// The item details panel, ported from design/board-list-2026-11-03.html:
//
//   aside.as-detail[aria-label=<item name>]       a child of the shell's .as-body, after .as-main (a full-width sheet in the narrow layout, by CSS)
//     .as-detail-h     Back (.as-btn.sm.as-back, narrow only by CSS), h2 (the item name), Close details (.as-ib.as-detail-x)
//     .as-sects        (an assembled ship only) h3 `Fitted: <n> modules · <isk> ISK`, then a section > h4.as-sect-h + ul.as-sect-l > li per filled section
//     dl.as-dl         Type, Group, Category, Quantity, Volume, Place, Container, Flag, Owner, Single item, Blueprint copy, Price, Value, Item ID, Synced
//     .as-actions      Show in tree, Only this item, Set custom price…, Copy, and (when the page wires it) Add to stockpile…
//
// A row is opened with Enter or a double click (grid `onOpen`); the page asks the Worker through `client.detail` (message `detail`) and the reply is drawn.
// Every text but the reasons and the labels comes from the Worker's cells, so the grid and the panel never disagree. Data goes in as text nodes only.
// Keys: Esc (here, not modal) closes the panel, stops the key so the shell does not also move the focus to the grid, and the focus returns to the opener.
// Focus on open: Close details, or Back in the narrow sheet. A reply that arrives after a newer open or a close is dropped.
import { picFor } from './icons.js';
import { el, icon, type DocLike } from './dom.js';
import { fmtAge, fmtInt, fmtIsk, fmtIskFull, fmtVolume, inSentence, type TimeOpts } from '../logic/format.js';
import type { ShipView } from '../logic/shipview.js';
import { priceValue } from './price-mark.js';
import { S06, S12, S34_ED, S35, S51 } from '../strings.js';
import { hubName, hubReason, noStop } from '../logic/hubtext.js';
import type { DetailFields } from '../worker/runners.js';
import { tsvCell } from '../logic/tsv.js';

/** The `detail` reply. `unitVolume` is the volume of one unit (m³): when it is null, "each" is worked out from the total and the quantity. */
export type DetailData = DetailFields & {
  /** The chosen hub's open orders for the type, read by the page while a hub table is held: the units for sale and the units wanted; null = no row for the type in the table; absent = the ESI basis. */
  market?: { forSale: number; wanted: number } | null;
};

export interface DetailsClient {
  /** The reply of the newest `detail` request, or null when the row is gone or an older request was dropped. */
  detail(row: number): Promise<DetailData | null>;
  /** The same, for the item of a holder (`owner.holder` of the fields) by its id: the row index of an item changes when a swap moves the rows. Null when the item is gone. */
  find(holder: number, itemId: number): Promise<DetailData | null>;
  /** The fit of a ship (a singleton of category Ship) by holder and item id; null or no sections: no fit part. Absent: the panel never shows one. */
  ship?(holder: number, itemId: number): Promise<ShipData | null>;
}
/** The fit of one ship: the sections of `shipSections()` and the names of the types in them. */
export interface ShipData extends ShipView { names: ReadonlyMap<number, string> }
/** What the panel needs from the page to word the price reasons and the times. */
export interface DetailsEnv {
  time(): TimeOpts;
  /** When the ESI price book was fetched, or null before the first one. */
  priceFetchedAt(): number | null;
  /** When the user set the custom price that applies to this type (`copy`: the blueprint-copy price), or null. */
  customSetAt(typeId: number, copy: boolean): number | null;
  /** The `priceStaleHours` setting (the stale reason names it); default 6. */
  staleHours?(): number;
}
export interface DetailsHost {
  onShowInTree?(f: DetailData): void;
  /** Adds the filter `Item is <type>`. */
  onOnlyThisItem?(f: DetailData): void;
  /** Opens the custom price dialog. */
  onSetCustomPrice?(f: DetailData): void;
  /** `Add to stockpile…`: the type of the item and its name; the page opens the add-item dialog. */
  onAddToStockpile?(typeId: number, typeName: string, returnFocus?: () => unknown): void;
  /** `text` is `Label<TAB>value` lines; the page puts it on the clipboard. */
  onCopy?(text: string, f: DetailData): void;
  /** The item of the open panel is no longer in the list (a refresh could not find it); `onClose` follows. */
  onGone?(): void;
  /** The panel left the DOM (Close, Back, Esc or a reply that found the item gone). */
  onClose?(): void;
}
export interface DetailsOpts {
  /** The shell's `.as-body`: the panel is appended to it. */
  body: any;
  client: DetailsClient;
  env: DetailsEnv;
  host?: DetailsHost;
  /** The narrow sheet: Back gets the focus instead of Close details. */
  narrow?: boolean;
}
export interface Details {
  readonly isOpen: boolean;
  /** Reads the row from the client and shows it. The focus returns to the element that had it now when the panel closes. */
  open(row: number): Promise<void>;
  /** Asks again for the open item by holder and item id (prices, names, places or the rows changed) and repaints in place; closes the panel when the item is gone. */
  refresh(): Promise<void>;
  close(): void;
  setNarrow(on: boolean): void;
}

// ---- the lines (pure) -----------------------------------------------------------------------------------------------------------
export interface Line { label: string; text: string }

const stateName = (state: string): string => (S12.state as Record<string, string>)[state] ?? state;

/** The type name: the item name without the owner's name for the item (`Mammoth "Hauler 1"` is a Mammoth). */
function typeName(f: DetailData): string {
  const name = f.cells.name ?? '';
  return f.customName !== null && name.endsWith(` "${f.customName}"`) ? name.slice(0, -(f.customName.length + 3)) : name;
}

function volumeText(f: DetailData): string {
  const total = f.cells.volume ?? S06.cell.none;
  if (total === S06.cell.none) return total;
  const unit = f.unitVolume ?? (f.quantity > 0 ? Number(total.replace(/[^\d.]/g, '')) / f.quantity : NaN);
  if (!Number.isFinite(unit) || f.quantity === 1) return total; // one item: `each` and the total are the same number
  return S12.volume(fmtVolume(unit), total);
}

/** The reason line under the price (one of six). */
function reasonOf(f: DetailData, env: DetailsEnv): string {
  // Under a hub basis with a table held the reason is the cell tooltip's text without its final period; custom, copy and pending keep the ESI wording
  if (f.hub) {
    const r = hubReason({ state: f.state as never, reason: null, ...(f.via ? { via: f.via } : {}) }, { key: f.hub.key, side: f.hub.side, table: { asOf: f.hub.asOf, price: () => null } }, env.time(), env.staleHours?.() ?? 6);
    if (r !== null) return noStop(r);
  }
  switch (f.state) {
    case 'fresh': case 'stale': { const at = env.priceFetchedAt(); return S12.reasonAverage(at === null ? null : fmtAge(at, env.time().now)); }
    case 'estimated': return f.copy ? S12.reasonCopy : S12.reasonAdjusted;
    case 'missing': return S12.reasonMissing;
    case 'custom': { const at = env.customSetAt(f.typeId, f.copy); return S12.reasonCustom(at === null ? S06.cell.none : inSentence(at, env.time())); }
    default: return S12.reasonPending;
  }
}

/** The text before the reason: `45 ISK each · Fresh`, `– · Missing`, `Pending` (the page draws the placeholder bar for it). */
function priceLine(f: DetailData): string {
  if (f.state === 'pending') return S12.state.pending;
  const price = (f.cells.price ?? '').replace(/^~/, '');
  return S12.priceState(price === '' || price === S06.cell.none ? S06.cell.none : S12.priceEach(price), stateName(f.state));
}

function valueText(f: DetailData): string {
  if (f.state === 'pending') return S12.state.pending;
  const v = f.cells.value ?? '';
  return v === '' || v === S06.cell.none ? S06.cell.none : S12.isk(v);
}

/** The Market line, or null (ESI basis). */
function marketText(f: DetailData): string | null {
  if (!f.hub || f.market === undefined) return null;
  const name = hubName(f.hub.key);
  return f.market === null ? S51.noOrders(name) : S51.units(name, fmtInt(f.market.forSale), fmtInt(f.market.wanted), f.market.forSale === 1);
}

/** The panel's fields as plain text, in board order (the Copy text and the tests read them). */
export function detailLines(f: DetailData, env: DetailsEnv): Line[] {
  const L = S12.fields, c = f.cells;
  const at = f.owner?.dataAsOf ?? null;
  const market = marketText(f);
  return [
    { label: L.type, text: typeName(f) }, { label: L.group, text: c.group ?? '' }, { label: L.category, text: c.category ?? '' }, { label: L.quantity, text: c.quantity ?? '' },
    { label: L.volume, text: volumeText(f) }, { label: L.place, text: c.place ?? '' }, { label: L.container, text: c.container ?? '' }, { label: L.flag, text: c.flag ?? '' },
    { label: L.owner, text: c.owner ?? '' }, { label: L.single, text: f.single ? S06.cell.yes : S12.no }, { label: L.copy, text: c.copy ?? S06.cell.none },
    { label: L.price, text: `${priceLine(f)} · ${reasonOf(f, env)}` }, { label: L.value, text: valueText(f) }, ...(market === null ? [] : [{ label: S51.market, text: market }]), { label: L.itemId, text: c.itemId ?? String(f.itemId) },
    { label: L.synced, text: at === null ? S06.cell.none : S12.syncedFrom(inSentence(at, env.time())) },
  ];
}

/** Copy: `Label<TAB>value` lines; the value goes through tsvCell (a structure or container name can start like a formula). */
export function copyText(f: DetailData, env: DetailsEnv): string {
  return detailLines(f, env).map((l) => `${l.label}\t${tsvCell(l.text)}`).join('\n');
}

// ---- the panel ------------------------------------------------------------------------------------------------------------------
export function createDetails<D extends DocLike>(doc: D, o: DetailsOpts): Details {
  const d = doc as any;
  let narrow = o.narrow === true;
  let panel: any = null, current: DetailData | null = null, opener: any = null, seq = 0;

  function build(f: DetailData, ship: ShipData | null): any {
    const L = S12.fields;
    const lines = detailLines(f, o.env);
    const text = (label: string): string => lines.find((l) => l.label === label)!.text;
    const price = el(doc, 'dd', {}, f.state === 'pending'
      ? [el(doc, 'span', { class: 'as-pend' }), ` · ${S12.state.pending}`, el(doc, 'small', {}, [reasonOf(f, o.env)])]
      : [priceLine(f), el(doc, 'small', {}, [reasonOf(f, o.env)])]);
    const title = f.titles.value ?? null;
    const mark = priceValue(doc, f.state, f.state === 'missing' ? S06.cell.none : valueText(f));
    const value = el(doc, 'dd', {}, [title !== null && f.state !== 'pending' && f.state !== 'missing' ? el(doc, 'span', { title }, [mark]) : mark]);
    const dl = el(doc, 'dl', { class: 'as-dl' });
    const labels: string[] = Object.values(L);
    if (lines.some((l) => l.label === S51.market)) labels.splice(labels.indexOf(L.value) + 1, 0, S51.market);
    for (const label of labels) {
      dl.appendChild(el(doc, 'dt', {}, [label]));
      dl.appendChild(label === L.price ? price : label === L.value ? value : el(doc, 'dd', {}, [text(label)]));
    }
    const back = el(doc, 'button', { type: 'button', class: 'as-btn sm as-back', onclick: () => close() }, [icon(doc, 'back'), S12.back]);
    const x = el(doc, 'button', { type: 'button', class: 'as-ib as-detail-x', 'aria-label': S12.close, onclick: () => close() }, [icon(doc, 'close')]);
    const btn = (label: string, run: (() => void) | undefined) => el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => run?.() }, [label]);
    const A = S12.actions, h = o.host;
    const actions = el(doc, 'div', { class: 'as-actions' }, [
      btn(A.tree, () => h?.onShowInTree?.(f)), btn(A.only, () => h?.onOnlyThisItem?.(f)), btn(A.setPrice, () => h?.onSetCustomPrice?.(f)),
      btn(A.copy, () => h?.onCopy?.(copyText(f, o.env), f)),
      h?.onAddToStockpile ? (addNode = btn(S34_ED.menuAdd, () => h.onAddToStockpile?.(f.typeId, typeName(f), () => addNode))) : null,
    ]);
    const a = el(doc, 'aside', { class: 'as-detail', 'aria-label': f.cells.name ?? '' }, [el(doc, 'div', { class: 'as-detail-h' }, [back, el(doc, 'h2', {}, [picFor(doc, f.typeId, f.variant), f.cells.name ?? '']), x]), ship ? fit(ship) : null, dl, actions]);
    a.addEventListener('keydown', (e: any) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      e.preventDefault?.(); e.stopPropagation?.();
      close();
    });
    return a;
  }

  /** The figure's tooltip is the full ISK, plus a line when some fitted modules have no price (native `title`; the board draws it as a static tip). */
  function fit(s: ShipData): any {
    const tip = [fmtIskFull(s.isk), s.unpriced > 0 ? S35.unpriced(fmtInt(s.unpriced), s.unpriced === 1) : null].filter((t) => t !== null).join('\n');
    const head = el(doc, 'h3', {}, [S35.fitted(fmtInt(s.modules), s.modules === 1), el(doc, 'span', { title: tip }, [fmtIsk(s.isk)]), S35.unit]);
    return el(doc, 'div', { class: 'as-sects' }, [head, ...s.sections.map((sec) => el(doc, 'section', {}, [
      el(doc, 'h4', { class: 'as-sect-h' }, [sec.title]),
      el(doc, 'ul', { class: 'as-sect-l' }, sec.lines.map((l) => el(doc, 'li', {}, [
        el(doc, 'span', {}, [picFor(doc, l.typeId, l.variant), s.names.get(l.typeId) ?? `#${l.typeId}`, l.flagLabel === undefined ? null : el(doc, 'small', {}, [l.flagLabel])]),
        el(doc, 'span', {}, [fmtInt(l.quantity)]),
      ]))),
    ]))]);
  }

  /** The fit of the ship the fields describe, or null (not an assembled ship, no client support, no children). */
  async function shipOf(f: DetailData): Promise<ShipData | null> {
    if (!o.client.ship || !f.single || f.cells.category !== 'Ship' || !f.owner) return null;
    const s = await o.client.ship(f.owner.holder, f.itemId).catch(() => null); // a failed read: the panel opens without the fit part
    return s && s.sections.length > 0 ? s : null;
  }

  /** The `Add to stockpile…` of the panel on screen (a build replaces it): a dialog opened from it returns the focus here, whatever refreshes the panel meanwhile. */
  let addNode: any = null;
  function focusFirst(): void {
    const head = panel.childNodes[0];
    (narrow ? head.childNodes[0] : head.childNodes[2]).focus();
  }

  function show(f: DetailData, ship: ShipData | null, focus = true): void {
    const was = panel;
    panel = build(f, ship);
    current = f;
    if (was) { o.body.insertBefore(panel, was); was.remove(); } else o.body.appendChild(panel);
    if (focus) focusFirst();
  }

  function close(): void {
    seq++;
    if (!panel) return;
    panel.remove();
    panel = null; current = null;
    const back = opener;
    opener = null;
    back?.focus?.();
    o.host?.onClose?.();
  }

  return {
    get isOpen() { return panel !== null; },
    async open(row) {
      if (!panel) opener = d.activeElement ?? null;
      const mine = ++seq;
      const f = await o.client.detail(row);
      if (mine !== seq || !f) return;
      const ship = await shipOf(f);
      if (mine !== seq) return;
      show(f, ship);
    },
    async refresh() {
      if (!panel || !current) return;
      const mine = ++seq;
      // by identity, not by row index: after a swap the same index can be another item
      const f = current.owner ? await o.client.find(current.owner.holder, current.itemId) : null;
      if (mine !== seq) return;
      if (!f) { o.host?.onGone?.(); close(); return; }
      const ship = await shipOf(f);
      if (mine !== seq) return;
      const hadFocus = panel.contains?.(d.activeElement) === true;
      const keep = d.activeElement;
      show(f, ship, hadFocus); // a refresh while the focus is elsewhere (a dialog over the panel) does not take it
      if (!hadFocus && keep && d.activeElement !== keep) keep.focus?.();
    },
    close,
    setNarrow(on) { narrow = on; },
  };
}
