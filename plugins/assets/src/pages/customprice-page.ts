// Custom prices of the list page (S25): the editor (F2 on a row, `Set custom price…` in the details) and the list (`Custom prices (n)` on the Worth tab).
// A save or a remove writes the local `custom_price` row (no owner id; it stays when characters go), then `refresh` reads the prices again and sends the
// `prices` message to the Worker, so the value of the type changes at once. Nothing else is written: value points keep the prices of their time.
import type { HostPort } from '../ports.js';
import type { Store } from '../store/store.js';
import type { TypesPack } from '../logic/typespack.js';
import { bothBases, fmtIsk, fmtIskFull, fmtTime, type TimeOpts } from '../logic/format.js';
import { customPriceRemove, customPriceSet, customPricesQuery } from '../store/queries-worth.js';
import { openCustomPrice, openCustomPriceList, type CustomPriceDialog, type CustomPriceList, type CustomPriceRow, type PriceVariant } from '../view/customprice.js';
import { isoUtc } from '../view/time.js';
import type { DocLike } from '../view/dom.js';
import { S06, S25 } from '../strings.js';
import type { PriceFeed } from './list-feed.js';

/** The category of blueprints in the SDE. */
export const BLUEPRINT_CATEGORY = 9;

/** What the editor needs to know about the item it was opened for. */
export interface PriceTarget { typeId: number; copy: boolean }

export interface CustomPricerDeps {
  doc: DocLike;
  host: HostPort;
  store: Pick<Store, 'all' | 'write'>;
  /** The `.as` root the dialogs go into, and the live region they go before. */
  root: any;
  before: any;
  types(): TypesPack | null;
  prices(): PriceFeed | null;
  time(): TimeOpts;
  isDead(): boolean;
  /** The custom prices changed: read the prices again and send them to the Worker. */
  refresh(): Promise<void>;
}

export interface CustomPricer {
  readonly isOpen: boolean;
  /** Opens the editor for the item's type (nothing for an unknown type or while an editor is open). */
  edit(t: PriceTarget): void;
  /** Opens the list. */
  openList(): Promise<void>;
  close(): void;
}

export function createCustomPricer(d: CustomPricerDeps): CustomPricer {
  let editor: CustomPriceDialog | null = null;
  let list: CustomPriceList | null = null;

  const isBlueprint = (typeId: number, copy: boolean): boolean => copy || d.types()?.type(typeId)?.category === BLUEPRINT_CATEGORY;
  const nameOf = (typeId: number): string => d.types()?.typeName(typeId) ?? `Unknown type ${typeId}`;
  const customs = (): readonly { typeId: number; variant: string; isk: number }[] => d.prices()?.msg.custom ?? [];
  const existing = (typeId: number, v: PriceVariant): number | undefined => customs().find((c) => c.typeId === typeId && c.variant === v)?.isk;
  const esiLine = (typeId: number): string => {
    const m = d.prices()?.msg;
    const i = m ? m.typeIds.indexOf(typeId) : -1;
    const avg = m && i >= 0 ? m.average[i]! : Number.NaN;
    return avg > 0 ? S25.esiAverage(fmtIsk(avg)) : S25.esiNone;
  };

  async function reload(): Promise<void> {
    await d.refresh();
    if (!list?.isOpen || d.isDead()) return;
    list.update(await rows(), d.time().basis);
  }
  const changed = (write: Promise<unknown>): void => { void write.then(() => reload()).catch(() => undefined); };

  function openEditor(typeId: number, copy: boolean): void {
    if (d.isDead() || editor?.isOpen || !d.types()) return;
    const blueprint = isBlueprint(typeId, copy);
    const variant: PriceVariant = blueprint && copy ? 'copy' : 'item';
    editor = openCustomPrice(d.doc, {
      host: d.root, before: d.before, typeName: nameOf(typeId), blueprint, variant,
      existing: (v) => existing(typeId, v), esiLine: esiLine(typeId),
      onSave: (v) => { const w = customPriceSet(typeId, v.variant, v.isk, d.host.clock.now()); changed(d.store.write(w.name, w.statements)); },
      onRemove: (v) => { const w = customPriceRemove(typeId, v); changed(d.store.write(w.name, w.statements)); },
      onClose: () => { editor = null; },
    });
  }

  async function rows(): Promise<CustomPriceRow[]> {
    const r = await d.store.all(customPricesQuery());
    const time = d.time();
    return r.rows
      .map((x) => ({ typeId: Number(x[0]), variant: (String(x[1]) === 'copy' ? 'copy' : 'item') as PriceVariant, isk: Number(x[2]), setAt: Number(x[3]) }))
      .sort((a, b) => b.setAt - a.setAt || a.typeId - b.typeId || a.variant.localeCompare(b.variant))
      .map((c) => ({
        typeId: c.typeId, variant: c.variant, name: nameOf(c.typeId),
        applies: isBlueprint(c.typeId, c.variant === 'copy') ? (c.variant === 'copy' ? S25.copies : S25.originals) : S06.cell.none,
        price: `${fmtIsk(c.isk)} ISK`, priceTitle: fmtIskFull(c.isk), set: fmtTime(c.setAt, time), setIso: isoUtc(c.setAt), setTitle: bothBases(c.setAt, time.basis, time.timeZone),
      }));
  }

  return {
    get isOpen() { return editor?.isOpen === true || list?.isOpen === true; },
    edit: (t) => openEditor(t.typeId, t.copy),
    async openList() {
      if (d.isDead() || list?.isOpen) return;
      const first = await rows();
      if (d.isDead() || list?.isOpen) return;
      list = openCustomPriceList(d.doc, {
        host: d.root, before: d.before, rows: first, basis: d.time().basis,
        onEdit: (r) => openEditor(r.typeId, r.variant === 'copy'),
        onRemove: (r) => { const w = customPriceRemove(r.typeId, r.variant); changed(d.store.write(w.name, w.statements)); },
        onClose: () => { list = null; },
      });
    },
    close() { editor?.close(); list?.close(); },
  };
}
