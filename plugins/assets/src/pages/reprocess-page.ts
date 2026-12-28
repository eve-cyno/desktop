// The reprocess panel and the yield dialog of the list page: reads the yield from meta `reprocess_yield`, computes the materials (logic/reprocess.ts) for the
// selected items at the price basis in force, and keeps the panel current when the prices or the yield change. The views draw; this file connects them to the store and
// the packs. Opened from `Reprocess…` in the Items toolbar; Save in the yield dialog writes the meta key and draws the panel again.
//
// The inputs are the selected rows of the Items grid: the page reads them as the Export of the selection does (type_id and quantity of each row), so a selection of
// thousands of rows is one read in windows. The Tree tab's `Reprocess…` sends the stacks inside the selected node (Worker `tree-contents`) to the same `open`.
import type { Store } from '../store/store.js';
import type { DocLike } from '../view/dom.js';
import type { TypesPack } from '../logic/typespack.js';
import type { PriceCtx } from '../logic/worth.js';
import type { TimeOpts } from '../logic/format.js';
import { fmtInt } from '../logic/format.js';
import { reprocess, type ReprocessInput, type ReprocessResult } from '../logic/reprocess.js';
import { hubReason } from '../logic/hubtext.js';
import { createReprocessPanel, type MaterialRow, type ReprocessModel, type ReprocessPanel } from '../view/reprocess.js';
import { openYieldDialog, type YieldDialog } from '../view/yield-dialog.js';
import { parseYield, setYieldBatch, yieldQuery, type StoredYield, type YieldState } from '../store/reprocess-yield.js';
import { S53 } from '../strings.js';
import type { ExportSource } from './export.js';

/** Column positions of the Items CSV row (logic/csv.ts ITEMS_CSV_HEADER): `type_id` and `quantity`. */
const TYPE_ID = 4, QUANTITY = 7;

/** The type and quantity of every row of a selection source, stacks of one type kept apart (the logic sums them). */
export async function readInputs(source: ExportSource): Promise<ReprocessInput[]> {
  const out: ReprocessInput[] = [];
  for await (const rows of source.windows()) for (const r of rows) out.push({ typeId: Number(r[TYPE_ID]), quantity: Number(r[QUANTITY]) });
  return out;
}

/** The panel's model from a result: names from the pack, the price state and the hub reason of each material, the yield line. */
export function reprocessModel(r: ReprocessResult, o: { pack: TypesPack; price: PriceCtx; time: TimeOpts; subtitle: string; saved: boolean }): ReprocessModel {
  const materials: MaterialRow[] = r.materials.map((m) => ({
    name: m.name, quantity: m.quantity, state: m.price.state, unit: m.price.unit, value: m.value,
    tip: o.price.hub?.table ? hubReason(m.price, o.price.hub, o.time, o.price.staleHours) : null,
  }));
  return {
    subtitle: o.subtitle, materials, materialsValue: r.materialsValue, itemsValue: r.itemsValue,
    noMaterials: r.notReprocessable.map((x) => ({ name: o.pack.typeName(x.typeId), isMaterial: o.pack.isMaterial(x.typeId) })),
    belowBatch: r.belowOneBatch.map((x) => ({ name: o.pack.typeName(x.typeId), quantity: x.quantity, portion: x.portion })),
    yields: r.yields, bestCase: !o.saved,
  };
}

/** The subtitle of a selection of `n` rows of the Items grid. */
export const selectionSubtitle = (n: number): string => S53.subtitleItems(fmtInt(n), n === 1);

export interface ReprocessPageDeps {
  doc: DocLike;
  store: Pick<Store, 'all' | 'write'>;
  /** The shell's `.as-body` (the panel), the `.as` root and the live region the yield dialog goes before. */
  body: any;
  root: any;
  before?: any;
  types(): TypesPack | null;
  /** The price rule's context now (the basis in force); null before the prices are loaded. */
  price(): PriceCtx | null;
  time(): TimeOpts;
  isDead(): boolean;
  /** The panel left the DOM. */
  onClose?(): void;
}
export interface ReprocessPage {
  readonly isOpen: boolean;
  /** Computes and shows the panel for these inputs; a second call replaces the first. */
  open(inputs: readonly ReprocessInput[], subtitle: string): Promise<void>;
  /** The prices, the basis or the packs changed: the open panel is computed again. */
  refresh(): Promise<void>;
  closeDialog(): void;
  /** Closes the panel (and its dialog); `restoreFocus` false leaves the focus alone (the details panel takes it). */
  close(restoreFocus?: boolean): void;
  readonly dialogOpen: boolean;
  setNarrow(on: boolean): void;
}

export function createReprocessPage(d: ReprocessPageDeps): ReprocessPage {
  let panel: ReprocessPanel | null = null;
  let dialog: YieldDialog | null = null;
  let current: { inputs: readonly ReprocessInput[]; subtitle: string } | null = null;
  let narrow = false;
  let seq = 0;

  async function readYield(): Promise<YieldState> {
    const rows = (await d.store.all(yieldQuery)).rows;
    return parseYield(rows[0]?.[0]);
  }

  async function modelNow(): Promise<{ model: ReprocessModel; state: YieldState } | null> {
    const pack = d.types(), price = d.price();
    if (!current || !pack || !price) return null;
    const state = await readYield();
    const result = reprocess(current.inputs, state.yields, pack, price);
    return { model: reprocessModel(result, { pack, price, time: d.time(), subtitle: current.subtitle, saved: state.saved }), state };
  }

  function ensurePanel(): ReprocessPanel {
    if (panel) return panel;
    panel = createReprocessPanel(d.doc, {
      body: d.body, narrow,
      host: {
        onChange: () => { void openDialog().catch(() => undefined); },
        onClose: () => { dialog?.close(); panel = null; current = null; seq++; d.onClose?.(); },
      },
    });
    return panel;
  }

  async function openDialog(): Promise<void> {
    if (dialog?.isOpen || d.isDead()) return;
    const state = await readYield();
    if (dialog?.isOpen || d.isDead()) return;
    const initial: StoredYield = { yields: state.yields, preset: state.preset };
    dialog = openYieldDialog(d.doc, {
      host: d.root, ...(d.before !== undefined ? { before: d.before } : {}), initial,
      onSave: (v) => { void save(v).catch(() => undefined); },
      onClose: () => { dialog = null; panel?.focusChange(); },
    });
  }

  async function save(v: StoredYield): Promise<void> {
    const b = setYieldBatch(v);
    await d.store.write(b.name, b.statements);
    await refresh();
  }

  async function refresh(): Promise<void> {
    if (!panel?.isOpen) return;
    const mine = ++seq;
    const m = await modelNow();
    if (mine !== seq || !m || d.isDead()) return;
    panel.update(m.model);
  }

  return {
    get isOpen() { return panel?.isOpen === true; },
    get dialogOpen() { return dialog?.isOpen === true; },
    async open(inputs, subtitle) {
      if (d.isDead()) return;
      current = { inputs, subtitle };
      const mine = ++seq;
      const m = await modelNow();
      if (mine !== seq || !m || d.isDead()) return;
      ensurePanel().open(m.model);
    },
    refresh,
    closeDialog() { dialog?.close(); },
    close(restoreFocus) { panel?.close(restoreFocus); },
    setNarrow(on) { narrow = on; panel?.setNarrow(on); },
  };
}
