// The session view: builds the page markup from a ViewModel with DOM calls.
// Rules: every string from a log, a name or the host is display text and goes in through `textContent` only; there is no innerHTML here.
// Every draw (once a second) builds the page detached and then syncs the live tree to it: a node whose kind is unchanged is kept and only its text and
// attributes are updated, so a focused control stays the same node, a role="status" region stays one node whose text changes (that is what is announced),
// and an unchanged page touches nothing. A node that cannot be kept is replaced, and focus goes back to the control with the same id.
// A redraw waits while a pointer is down, a text is selected or a name is typed.
import { iskLabel, iskText } from './format.js';
import type { UiState } from './main.js';
import type { CharRow, OreRow, ViewModel } from './summary.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const DASH = '—';
/** A pointer that never reports its release (dragged out of the page) stops holding redraws after this long. */
const PRESS_MAX_MS = 3000;

/** The Fenris Creations disclaimer: the text of footer.ml-legal, the same in every plugin and the host. */
const LEGAL = 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.';

/** The reprocessing assumption, one fixed line under the price line (data-t="repro-line"). */
const REPRO_LINE = 'Reprocessed: full yield 90.63 % (all skills V, RX-804 implant, Tatara with a T2 reprocessing rig in null-sec), no structure tax. Whole portions only; the remainder stays ore at the ore price.';

const STOP_WORDS: Record<string, string> = { HoldFull: 'Hold full', AsteroidDepleted: 'Asteroid depleted', TargetLost: 'Target lost' };

type Node_ = HTMLElement;

/** A selection in the page holds redraws at most this long; an open name editor at most this long (it also ends when focus leaves it). */
const SEL_MAX_MS = 10_000;
const EDIT_MAX_MS = 60_000;

interface Ctl {
  pressedAt: number; editing: boolean; editKey: string | null; editStarted: number; cancelEdit: (() => void) | null;
  selSince: number; pending: (() => void) | null; wired: boolean;
  /** The latest view model, for handlers that live longer than one draw. */
  vm: ViewModel | null;
}
const ctls = new WeakMap<object, Ctl>();
function ctlOf(root: object): Ctl {
  let c = ctls.get(root);
  if (c === undefined) { c = { pressedAt: 0, editing: false, editKey: null, editStarted: 0, cancelEdit: null, selSince: 0, pending: null, wired: false, vm: null }; ctls.set(root, c); }
  return c;
}

// ---- formatting --------------------------------------------------------------------------------------------------------------------------------------------
const fmt = (n: number | null): string => (n === null || !Number.isFinite(n) ? DASH : Math.round(n).toLocaleString('en-US'));
const mil = (n: number | null): string => iskLabel(n) ?? DASH;
const unitPrice = (n: number | null): string => (n === null || !Number.isFinite(n) ? DASH : n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
}
/** A share as a percent; one decimal under 10%, so a small share does not read 0% or round away. */
const pctOf = (share: number): string => {
  const v = Math.max(0, Math.min(1, share)) * 100;
  const one = v.toFixed(1);
  return Number(one) < 10 ? `${one}%` : `${Math.round(v)}%`;
};
/** A figure that leaves out unknown ores is a lower bound: say so in words (a dash stays a dash). */
const atLeast = (text: string, partial: boolean): string => (partial && text !== DASH ? `at least ${text}` : text);

// ---- element helpers ---------------------------------------------------------------------------------------------------------------------------------------
function el(doc: Document, tag: string, cls?: string, txt?: string): Node_ {
  const e = doc.createElement(tag);
  if (cls !== undefined) e.setAttribute('class', cls);
  if (txt !== undefined) e.textContent = txt;
  return e;
}
function at(e: Element, name: string, value: string): void { e.setAttribute(name, value); }
function icon(doc: Document, name: string): Element {
  const s = doc.createElementNS(SVG_NS, 'svg');
  s.setAttribute('class', 'ml-ico'); s.setAttribute('aria-hidden', 'true');
  const u = doc.createElementNS(SVG_NS, 'use');
  u.setAttribute('href', `#ml-i-${name}`);
  s.append(u);
  return s;
}
function num(doc: Document, k: string, txt: string): Node_ { const e = el(doc, 'span', 'ml-num', txt); at(e, 'data-k', k); return e; }
/** A cell holding a value; the compare marker (data-more, plus visually hidden text for screen readers) goes on the strictly higher of ISK and Reprocessed. */
function numMore(doc: Document, k: string, txt: string, higher: boolean): Node_ {
  const e = num(doc, k, txt);
  if (higher) { at(e, 'data-more', '1'); e.append(el(doc, 'span', 'ml-sr', 'higher')); }
  return e;
}
function msg(doc: Document, hook: string, title: string, body: string): Node_ {
  const m = el(doc, 'div', 'ml-msg');
  at(m, 'data-t', hook); at(m, 'role', 'status');
  m.append(el(doc, 'b', undefined, title), el(doc, 'span', undefined, body));
  return m;
}

// ---- parts -------------------------------------------------------------------------------------------------------------------------------------------------
function stateWord(vm: ViewModel, ui: UiState): { word: string; s: string } {
  switch (ui.state) {
    case 'rebuilding': return { word: 'Rebuilding', s: 'rebuilding' };
    case 'waiting': return { word: 'Waiting', s: 'waiting' };
    case 'revoked': return { word: 'Unavailable', s: 'unavailable' };
    case 'language': return { word: 'Language', s: 'language' };
    default:
      return vm.chars.some((c) => c.state === 'mining') ? { word: 'Mining', s: 'mining' } : { word: 'Stopped', s: 'stopped' };
  }
}

function bar(doc: Document, vm: ViewModel, ui: UiState): Node_ {
  const b = el(doc, 'div', 'ml-bar');
  const sw = stateWord(vm, ui);
  const st = el(doc, 'span', 'ml-state', sw.word);
  at(st, 'data-s', sw.s);
  b.append(el(doc, 'span', 'ml-title', 'Mining Ledger'), st);

  const tools = el(doc, 'div', 'ml-tools');
  const seg = el(doc, 'div', 'ml-seg');
  at(seg, 'role', 'group'); at(seg, 'aria-label', 'Price basis'); at(seg, 'data-t', 'price-basis');
  for (const [basis, key, label] of [['average', 'average', 'Average'], ['jita', 'jitaSell', 'Jita sell']] as const) {
    const bt = el(doc, 'button', undefined, label);
    at(bt, 'type', 'button'); at(bt, 'aria-pressed', ui.basis === basis ? 'true' : 'false'); at(bt, 'data-basis', key);
    bt.addEventListener('click', () => { void Promise.resolve(ui.actions.setBasis(basis)).catch(() => undefined); });
    seg.append(bt);
  }
  tools.append(seg);

  const off = ui.state !== 'live';
  const button = (hook: string, ico: string, label: string, run: () => unknown): void => {
    const bt = el(doc, 'button', 'ml-btn');
    at(bt, 'type', 'button'); at(bt, 'data-t', hook);
    if (off) at(bt, 'disabled', '');
    bt.append(icon(doc, ico), label);
    bt.addEventListener('click', () => { void Promise.resolve(run()).catch(() => undefined); });
    tools.append(bt);
  };
  button('btn-refresh-prices', 'refresh', 'Refresh prices', () => ui.actions.refreshPrices());
  button('btn-new-session', 'clear', 'Clear session', () => ui.actions.newSession());
  button('btn-export', 'dl', 'Export CSV', () => ui.actions.exportCsv());
  b.append(tools);
  return b;
}

function hero(doc: Document, vm: ViewModel): Node_ {
  const partial = vm.unpricedOreTypes > 0;
  const h = el(doc, 'div', 'ml-hero');
  const main = el(doc, 'div', 'ml-tile');
  at(main, 'data-main', '1'); at(main, 'data-t', 'hero-active');
  const big = el(doc, 'span', 'ml-big');
  const mining = vm.iskPerHourMining;
  if (mining === null) big.textContent = DASH;
  else { const t = iskText(mining)!; big.append(`${atLeast(t.num, partial)} `, el(doc, 'small', undefined, `${t.unit} ISK/h`)); }
  const mc = el(doc, 'span', 'ml-clock', 'mining time ');
  mc.append(el(doc, 'b', undefined, clock(vm.miningMs)));
  if (!vm.chars.some((c) => c.state === 'mining')) mc.append(' · clock stopped');
  main.append(el(doc, 'span', 'ml-lab', 'ISK per hour, mining time'), big, mc);

  const ses = el(doc, 'div', 'ml-tile');
  at(ses, 'data-t', 'hero-session');
  const mid = el(doc, 'span', 'ml-mid');
  const sr = vm.iskPerHourSession;
  if (sr === null) mid.textContent = DASH;
  else { const t = iskText(sr)!; mid.append(`${atLeast(t.num, partial)} `, el(doc, 'small', undefined, `${t.unit} ISK/h`)); }
  const sc = el(doc, 'span', 'ml-clock', 'session clock ');
  sc.append(el(doc, 'b', undefined, clock(vm.sessionMs)));
  ses.append(el(doc, 'span', 'ml-lab', 'ISK per hour, session'), mid, sc);
  h.append(main, ses);
  return h;
}

function totals(doc: Document, vm: ViewModel): Node_ {
  const partial = vm.unpricedOreTypes > 0;
  const partialM3 = vm.totalOres.some((o) => o.m3 === null); // volume is short only for ores with no known volume, not for unpriced ones
  const t = el(doc, 'div', 'ml-totals');
  at(t, 'data-t', 'totals');
  const one = (lab: string, val: string): void => { const c = el(doc, 'div', 'ml-total'); c.append(el(doc, 'span', 'ml-lab', lab), el(doc, 'b', undefined, val)); t.append(c); };
  const rp = vm.totals.repro;
  const tile = (lab: string, val: string, higher: boolean): void => {
    const c = el(doc, 'div', 'ml-total');
    const b = el(doc, 'b', undefined, val);
    if (higher) { at(c, 'data-more', '1'); b.append(el(doc, 'span', 'ml-sr', 'higher')); }
    c.append(el(doc, 'span', 'ml-lab', lab), b);
    t.append(c);
  };
  tile('ISK', atLeast(mil(vm.totals.isk), partial), rp.more === 'raw');
  tile('Reprocessed', atLeast(mil(rp.isk), partial || rp.partial), rp.more === 'repro');
  one('Ore', `${fmt(vm.totals.units)} u`);
  one('Volume', atLeast(`${fmt(vm.totals.m3)} m³`, partialM3));
  const rt = vm.totals;
  one('Residue', `${fmt(rt.residueUnits)} u · ${atLeast(`${fmt(rt.residueM3)} m³`, rt.residuePartialM3)} · ${rt.residueIsk === null ? DASH : atLeast(`${mil(rt.residueIsk)} ISK`, rt.residuePartialIsk)} · ${pctOf(rt.residueShare)}`);
  return t;
}

/** The session's ore taken as fully reprocessed: what it turns into, what stays ore, and the total (the same figure as the Reprocessed tile). */
function productsTable(doc: Document, vm: ViewModel): Node_[] {
  const { rows, rest, raw } = vm.products;
  if (rows.length === 0 && rest === null && raw === null) return [];
  const table = el(doc, 'div', 'ml-prod');
  at(table, 'data-t', 'products'); at(table, 'role', 'table'); at(table, 'aria-label', 'Reprocesses to');
  const line = (cls: string, cells: Node_[]): Node_ => {
    const r = el(doc, 'div', cls);
    at(r, 'role', 'row');
    r.append(...cells);
    table.append(r);
    return r;
  };
  const head = [el(doc, 'span', undefined, 'Reprocesses to'), num(doc, 'qty', 'Quantity'), num(doc, 'price', 'Unit price'), num(doc, 'repro', 'ISK')];
  for (const c of head) at(c, 'role', 'columnheader');
  line('ml-cols ml-head', head);
  const row = (hook: string, name: string, qty: string, price: string, isk: string): Node_ => {
    const cells = [el(doc, 'span', 'ml-name', name), num(doc, 'qty', qty), num(doc, 'price', price), num(doc, 'repro', isk)];
    for (const c of cells) at(c, 'role', 'cell');
    const r = line('ml-cols ml-prod-row', cells);
    at(r, 'data-t', hook);
    return r;
  };
  for (const p of rows) row('product-row', p.name, fmt(p.qty), unitPrice(p.price), mil(p.isk));
  for (const [hook, name, v] of [['product-rest', 'Stays ore (part portions)', rest], ['product-raw', 'Not reprocessable (ore price)', raw]] as const) {
    if (v !== null) at(row(hook, name, fmt(v.units), DASH, atLeast(mil(v.isk), v.atLeast)), 'data-rest', '1');
  }
  at(row('product-total', 'Total', '', '', atLeast(mil(vm.totals.repro.isk), vm.totals.repro.partial)), 'data-total', '1');
  return [table];
}

function priceLines(doc: Document, vm: ViewModel, ui: UiState): Node_[] {
  const out: Node_[] = [];
  if (vm.priceLabel === null) {
    const p = el(doc, 'p', 'ml-price');
    at(p, 'data-t', 'state-noprice'); at(p, 'role', 'status');
    p.textContent = vm.priceStatus === 'loading' || vm.priceStatus === 'none'
      ? 'Loading prices. Showing ore and volume only until they arrive.'
      : vm.priceStatus === 'unavailable'
        ? 'Prices unavailable: the data API is not granted. Showing ore and volume only.'
        : vm.priceStatus === 'retrying'
          ? 'Prices unavailable. Showing ore and volume only. Retrying every minute.'
          : 'Prices unavailable. Showing ore and volume only. Use Refresh prices to try again.';
    out.push(p);
  } else {
    const p = el(doc, 'p', 'ml-price', vm.priceLabel.text);
    at(p, 'data-t', 'price-line'); at(p, 'role', 'status'); at(p, 'data-old', vm.priceLabel.stale ? '1' : '0');
    out.push(p);
  }
  const rl = el(doc, 'p', 'ml-price', REPRO_LINE);
  at(rl, 'data-t', 'repro-line');
  out.push(rl);
  const notes: string[] = [];
  // An older price label hides the failure texts above, so a failed refresh gets a note of its own.
  if (vm.priceLabel !== null && vm.priceStatus === 'retrying') notes.push('Could not refresh prices: retrying every minute.');
  if (vm.priceLabel !== null && vm.priceStatus === 'failed') notes.push('Could not refresh prices. Use Refresh prices to try again.');
  const unpriced = vm.totalOres.filter((o) => !o.priced);
  const valued = unpriced.filter((o) => o.repro.reprocessable && o.repro.isk !== null).map((o) => o.ore);
  if (valued.length > 0) {
    const one = valued.length === 1;
    const who = valued.length <= 4 ? valued.join(', ') : `${valued.length} ore types`;
    notes.push(`No market price for ${who}: ISK leaves ${one ? 'it' : 'them'} out, Reprocessed values ${one ? 'its' : 'their'} minerals.`);
  }
  if (vm.unpricedOreTypes - valued.length > 0) {
    const names = unpriced.filter((o) => !valued.includes(o.ore)).map((o) => o.ore);
    const n = vm.unpricedOreTypes - valued.length;
    const list = names.length > 0 && names.length <= 4 ? ` (${names.join(', ')})` : '';
    notes.push(`${n} ore ${n === 1 ? 'type is' : 'types are'} not priced${list}: units and m³ only.`);
  }
  if (vm.ignoredJitaOres.length > 0) {
    // an ignored ore with an average falls back to it; one without stays unpriced: each case gets its own true note
    const shown = new Set(vm.totalOres.filter((o) => o.priced).map((o) => o.ore));
    for (const [names, tail] of [[vm.ignoredJitaOres.filter((n) => !shown.has(n)), ''], [vm.ignoredJitaOres.filter((n) => shown.has(n)), '; average shown']] as const) {
      if (names.length === 0) continue;
      const who = names.length <= 4 ? names.join(', ') : `${names.length} ore types`;
      notes.push(`Jita sell ignored for ${who}: above twice ${names.length === 1 ? 'its' : 'their'} mineral value${tail}.`);
    }
  }
  if (vm.unpricedMaterials > 0) {
    const n = vm.unpricedMaterials;
    notes.push(`${n} mineral ${n === 1 ? 'type is' : 'types are'} not priced: reprocessed values are partial.`);
  }
  const fb = [...vm.fallbackOres, ...vm.fallbackMaterials];
  if (fb.length > 0) notes.push(`Jita sell unavailable for ${fb.join(', ')}: average shown.`);
  if (vm.pendingOres.length > 0) notes.push(`Jita sell loading for ${vm.pendingOres.join(', ')}: average shown until it arrives.`);
  if (vm.pendingMaterials.length > 0) notes.push(`Jita sell loading for ${vm.pendingMaterials.join(', ')}: reprocessed values are partial until they arrive.`);
  if (vm.totalOres.some((o) => o.priceForm === 'compressed')) notes.push(COMPRESSED_NOTE);
  notes.push(...ui.notes);
  for (const n of notes) {
    const p = el(doc, 'p', 'ml-price', n);
    at(p, 'data-t', 'price-note'); at(p, 'data-old', '1'); at(p, 'role', 'status');
    out.push(p);
  }
  return out;
}

/** The unit price of a mineral, as the "Reprocesses to" table has it (every ore's minerals are in the pooled table). */
type MineralPrice = (id: number) => number | null;

/** Under an ore row: what this stack reprocesses to and the part portion that stays ore. Nothing for an ore that cannot be reprocessed. */
function madeRows(doc: Document, o: OreRow, price: MineralPrice): Node_[] {
  if (!o.repro.reprocessable) return [];
  const made = o.repro.minerals.map((m) => ({ what: `${fmt(m.qty)} ${m.name}`, qty: m.qty, price: price(m.id) }));
  const rest = o.repro.remainderUnits;
  if (rest > 0) made.push({ what: `${fmt(rest)} units stay ore`, qty: rest, price: o.price });
  return made.map((l) => {
    const r = el(doc, 'div', 'ml-cols ml-made');
    at(r, 'data-t', 'made-row');
    r.append(el(doc, 'span', 'ml-who', l.what), num(doc, 'units', ''), num(doc, 'm3', ''), num(doc, 'isk', ''),
      num(doc, 'repro', l.price === null ? DASH : mil(l.qty * l.price)), num(doc, 'crit', ''), num(doc, 'eff', ''), el(doc, 'span'));
    return r;
  });
}

function oreBlock(doc: Document, c: CharRow, price: MineralPrice): Node_ {
  const blk = el(doc, 'div', 'ml-ore');
  at(blk, 'data-t', 'ore-block');
  const head = el(doc, 'div', 'ml-cols ml-ore-head');
  head.append(el(doc, 'span', undefined, 'Ore'), num(doc, 'units', 'Units'), num(doc, 'm3', 'm³'), num(doc, 'isk', 'ISK'), num(doc, 'repro', 'Reprocessed'), num(doc, 'crit', 'Crit hits'), num(doc, 'eff', 'Share'), el(doc, 'span'));
  blk.append(head);
  for (const o of c.ores) blk.append(oreRow(doc, o), ...madeRows(doc, o, price));
  const res = el(doc, 'div', 'ml-cols ml-ore-row');
  at(res, 'data-t', 'residue-row'); at(res, 'data-residue', '1');
  const who = el(doc, 'span', 'ml-who');
  who.append(el(doc, 'span', 'ml-name', 'Residue (lost from the rock)'));
  res.append(who, num(doc, 'units', fmt(c.residueUnits)), num(doc, 'm3', atLeast(fmt(c.residueM3), c.residuePartialM3)),
    num(doc, 'isk', atLeast(mil(c.residueIsk), c.residuePartialIsk)), num(doc, 'repro', DASH), num(doc, 'crit', ''), num(doc, 'eff', pctOf(c.residueShare)), el(doc, 'span'));
  blk.append(res, el(doc, 'p', 'ml-note', 'Critical hits add their extra units to the ore row. Residue is lost, not in your hold: it is valued here only to show the loss, and never added to the units, volume or ISK above. Its share is residue over mined plus residue, in units.'));
  return blk;
}

/** Said once, under the price line, when any type is valued at its compressed form's price. */
const COMPRESSED_NOTE = 'Priced as the compressed form where that trades: compressing keeps the units (one compressed unit is one mined unit).';

function oreRow(doc: Document, o: OreRow): Node_ {
  const r = el(doc, 'div', 'ml-cols ml-ore-row');
  at(r, 'data-t', 'ore-row');
  const who = el(doc, 'span', 'ml-who');
  const share = el(doc, 'span', 'ml-share');
  const bar_ = el(doc, 'i');
  const pct = Math.max(0, Math.min(100, Math.round(o.share * 100)));
  bar_.style.width = `${pct}%`;
  share.append(bar_);
  who.append(el(doc, 'span', 'ml-name', o.ore), share);
  // The hover title is a fact: what the ore reprocesses to (whole portions), or that it cannot be reprocessed.
  const facts: string[] = [];
  if (!o.repro.reprocessable) facts.push('Not reprocessable');
  else if (o.repro.minerals.length > 0) facts.push(`Reprocesses to: ${o.repro.minerals.map((m) => `${fmt(m.qty)} ${m.name}`).join(', ')}`);
  if (o.priceForm === 'compressed') facts.push(`priced as Compressed ${o.ore}`);
  if (facts.length > 0) at(who, 'title', facts.join('; '));
  const rv = o.repro.reprocessable ? o.repro.isk : null;
  r.append(who, num(doc, 'units', fmt(o.units)), num(doc, 'm3', fmt(o.m3)), numMore(doc, 'isk', mil(o.isk), o.repro.more === 'raw'),
    numMore(doc, 'repro', rv === null ? DASH : atLeast(mil(rv), o.repro.pending === true || o.repro.lowerBound === true), o.repro.more === 'repro'), num(doc, 'crit', fmt(o.critHits)), num(doc, 'eff', `${pct}%`), el(doc, 'span'));
  return r;
}

function charState(c: CharRow): { word: string; s: string } {
  if (c.state === 'mining') return { word: 'Mining', s: 'mining' };
  if (c.state === 'stopped') return { word: c.stopReason === undefined ? 'Stopped' : `Stopped: ${STOP_WORDS[c.stopReason] ?? c.stopReason}`, s: 'stopped' };
  return { word: 'Idle', s: 'idle' };
}

const CONTROLS = new Set(['button', 'input', 'a', 'select', 'textarea', 'label']);
/** True when the event came from a button, input or other control at or below the target and above `stop` (the row-wide click is a mouse convenience only). */
function fromControl(target: unknown, stop: unknown): boolean {
  let n = target as { tagName?: string; parentNode?: unknown } | null;
  while (n !== null && n !== undefined && n !== stop) {
    if (CONTROLS.has((n.tagName ?? '').toLowerCase())) return true;
    n = (n.parentNode ?? null) as typeof n;
  }
  return false;
}

function charRow(doc: Document, c: CharRow, ui: UiState, ctl: Ctl): Node_ {
  const open = ui.expanded.has(c.key);
  const li = el(doc, 'li', 'ml-row');
  at(li, 'data-t', 'row'); at(li, 'data-open', open ? '1' : '0'); at(li, 'data-key', c.key); // the key tells the sync which row this is
  const main = el(doc, 'div', 'ml-row-main ml-cols');
  main.addEventListener('click', (e: Event) => { if (!fromControl(e.target, main)) ui.actions.toggleRow(c.key); });

  const who = el(doc, 'span', 'ml-who');
  who.append(el(doc, 'span', 'ml-name', c.label));
  if (/^Client \d+$/.test(c.label)) {
    const ni = el(doc, 'button', 'ml-name-it', 'Name it');
    at(ni, 'type', 'button'); at(ni, 'data-t', 'name-it'); at(ni, 'data-key', c.key); at(ni, 'aria-label', `Name for ${c.label}`);
    // The node may outlive this draw (the sync keeps it), so the row and the label are read at click time, not captured.
    ni.addEventListener('click', (e: Event) => {
      const row = rowOf(e.target);
      const cur = ctl.vm?.chars.find((x) => x.key === c.key) ?? c;
      if (row !== null) openNameEditor(doc, row, cur, ui, ctl);
    });
    who.append(ni);
  }
  const sw = charState(c);
  const st = el(doc, 'span', 'ml-state', sw.word);
  at(st, 'data-s', sw.s);
  who.append(st);

  const partialM3 = c.ores.some((o) => o.m3 === null);
  const partialIsk = c.ores.some((o) => !o.priced);
  // The chevron is the one real toggle (keyboard and screen readers); the row click above is for the mouse.
  const chev = el(doc, 'button', 'ml-chev');
  at(chev, 'type', 'button'); at(chev, 'data-t', 'row-toggle'); at(chev, 'aria-expanded', open ? 'true' : 'false'); at(chev, 'data-key', c.key);
  at(chev, 'aria-label', `Show ore of ${c.label}`);
  chev.append(icon(doc, 'chev'));
  chev.addEventListener('click', () => ui.actions.toggleRow(c.key));

  main.append(who, num(doc, 'units', fmt(c.units)), num(doc, 'm3', atLeast(fmt(c.m3), partialM3)), numMore(doc, 'isk', atLeast(mil(c.isk), partialIsk), c.repro.more === 'raw'),
    numMore(doc, 'repro', atLeast(mil(c.repro.isk), partialIsk || c.repro.partial), c.repro.more === 'repro'),
    num(doc, 'rate', atLeast(mil(c.iskPerHourMining), partialIsk)), num(doc, 'eff', atLeast(mil(c.iskPerHourSession), partialIsk)), chev);
  li.append(main);
  if (open) li.append(oreBlock(doc, c, (id) => ctl.vm?.products.rows.find((p) => p.id === id)?.price ?? null));
  return li;
}

/** The row element (`data-t="row"`) at or above `n`. */
function rowOf(n: unknown): Node_ | null {
  let x = n as { getAttribute?: (k: string) => string | null; parentNode?: unknown } | null;
  while (x !== null && x !== undefined) {
    if (x.getAttribute?.('data-t') === 'row') return x as unknown as Node_;
    x = (x.parentNode ?? null) as typeof x;
  }
  return null;
}

/** A small inline editor under the row (a prompt() is not available in the plugin pane). Enter or Save saves; Escape, Cancel or leaving the editor cancels. */
function openNameEditor(doc: Document, li: Node_, c: CharRow, ui: UiState, ctl: Ctl): void {
  if (ctl.editing) return;
  const key = c.key;
  ctl.editing = true; ctl.editKey = key; ctl.editStarted = Date.now();
  const box = el(doc, 'p', 'ml-note');
  const input = doc.createElement('input');
  at(input, 'type', 'text'); at(input, 'maxlength', '60'); at(input, 'aria-label', `Name for ${c.label}`);
  const save = el(doc, 'button', 'ml-btn', 'Save');
  at(save, 'type', 'button'); at(save, 'aria-label', `Save name for ${c.label}`);
  const cancel = el(doc, 'button', 'ml-btn', 'Cancel');
  at(cancel, 'type', 'button'); at(cancel, 'aria-label', `Cancel naming ${c.label}`);
  let inside = false; // a press on Save or Cancel moves focus (or not, in Safari): focusout must not cancel it
  const end = (): void => {
    if (!ctl.editing) return;
    ctl.editing = false; ctl.editKey = null; ctl.cancelEdit = null;
    box.remove?.();
    flush(ctl);
  };
  ctl.cancelEdit = end;
  const commit = (): void => {
    const v = input.value.trim();
    if (v === '') { end(); return; }
    ctl.editing = false; ctl.editKey = null; ctl.cancelEdit = null; // the redraw that follows the save must not be held
    box.remove?.();
    void Promise.resolve(ui.actions.nameIt(key, v)).catch(() => undefined).then(() => flush(ctl));
  };
  const within = (n: unknown): boolean => { let x = n as { parentNode?: unknown } | null; while (x !== null && x !== undefined) { if (x === box) return true; x = (x.parentNode ?? null) as typeof x; } return false; };
  save.addEventListener('click', commit);
  cancel.addEventListener('click', end);
  box.addEventListener('pointerdown', () => { inside = true; });
  box.addEventListener('pointerup', () => { setTimeout(() => { inside = false; }, 0); });
  box.addEventListener('focusout', (e: Event) => {
    if (inside || within((e as FocusEvent).relatedTarget)) return;
    end();
  });
  input.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Enter') commit(); else if (e.key === 'Escape') end(); });
  box.append('Name for this client ', input, ' ', save, ' ', cancel);
  li.append(box);
  input.focus();
}

function flush(ctl: Ctl): void {
  const p = ctl.pending;
  if (p === null) return;
  // After the click that follows the release: a draw that ran meanwhile has cleared `pending`.
  setTimeout(() => { if (ctl.pending === p && !ctl.editing) p(); }, 0);
}

/** Should this draw wait? Every hold has a bound, so the view cannot freeze. */
function held(ctl: Ctl, root: HTMLElement, doc: Document, vm: ViewModel, ui: UiState): boolean {
  const now = Date.now();
  if (ctl.editing) {
    const gone = ui.state !== 'live' || !vm.chars.some((c) => c.key === ctl.editKey);
    if (gone || now - ctl.editStarted >= EDIT_MAX_MS) ctl.cancelEdit?.(); // the row is gone, or the editor was left open too long
    else return true;
  }
  if (ctl.pressedAt !== 0 && now - ctl.pressedAt < PRESS_MAX_MS) return true;
  const sel = doc.defaultView?.getSelection?.() ?? null;
  if (sel !== null && !sel.isCollapsed && sel.anchorNode !== null && root.contains(sel.anchorNode)) {
    if (ctl.selSince === 0) ctl.selSince = now;
    if (now - ctl.selSince < SEL_MAX_MS) return true;
  } else ctl.selSince = 0;
  return false;
}

// ---- entry -------------------------------------------------------------------------------------------------------------------------------------------------
export function render(root: HTMLElement, vm: ViewModel, ui: UiState): void {
  const ctl = ctlOf(root);
  const doc = root.ownerDocument;
  if (!ctl.wired) {
    ctl.wired = true;
    const down = (): void => { ctl.pressedAt = Date.now(); };
    const up = (): void => { ctl.pressedAt = 0; flush(ctl); };
    root.addEventListener('pointerdown', down);
    root.addEventListener('pointerup', up);
    root.addEventListener('pointercancel', up);
  }
  if (held(ctl, root, doc, vm, ui)) {
    ctl.pending = () => render(root, vm, ui); // the latest draw wins; it runs after the click or the edit
    return;
  }
  ctl.pending = null;

  ctl.vm = vm;
  const page = el(doc, 'div', 'ml');
  at(page, 'data-t', 'ml');
  at(page, 'data-rate-mining', vm.iskPerHourMining === null ? '' : String(vm.iskPerHourMining));
  at(page, 'data-rate-session', vm.iskPerHourSession === null ? '' : String(vm.iskPerHourSession));
  page.append(bar(doc, vm, ui));
  const body = el(doc, 'div', 'ml-body');

  if (ui.state === 'rebuilding') {
    body.append(msg(doc, 'state-replay', 'Rebuilding the session from the game log', 'The plugin started after the game. Totals appear when it has read the whole log.'));
  } else if (ui.state === 'waiting') {
    body.append(msg(doc, 'state-waiting', 'Waiting for the first ore', 'Start your mining lasers. The ledger counts from the first yield and needs English game logs.'));
  } else if (ui.state === 'revoked') {
    body.append(msg(doc, 'state-waiting', 'Game events are not granted to this plugin.', 'Allow game events for Mining Ledger in the plugin settings, then reopen this pane.'));
  } else if (ui.state === 'language') {
    body.append(msg(doc, 'state-waiting', 'Game logs are in a language the ledger cannot read yet.', 'Set the game client language to English. The ledger reads English log lines only.'));
  } else {
    body.append(hero(doc, vm), totals(doc, vm), ...priceLines(doc, vm, ui), ...productsTable(doc, vm));
    const rows = el(doc, 'ul', 'ml-rows');
    rows.style.margin = '0'; rows.style.padding = '0'; rows.style.listStyle = 'none'; // CSSOM, not a style attribute
    const head = el(doc, 'li', 'ml-cols ml-head');
    head.append(el(doc, 'span', undefined, 'Character'), num(doc, 'units', 'Units'), num(doc, 'm3', 'm³'), num(doc, 'isk', 'ISK'), num(doc, 'repro', 'Reprocessed'), num(doc, 'rate', 'ISK/h mining'), num(doc, 'eff', 'ISK/h session'), el(doc, 'span'));
    rows.append(head);
    for (const c of vm.chars) rows.append(charRow(doc, c, ui, ctl));
    body.append(rows);
  }
  page.append(body);
  const legal = el(doc, 'footer', 'ml-legal', LEGAL);
  at(legal, 'role', 'contentinfo');
  page.append(legal); // the last child of .ml in every state

  // The focused control, by id, before the sync: a kept node keeps focus by itself; a replaced one gets it back afterwards.
  const active = doc.activeElement;
  const focusId = active !== null && root.contains(active) ? idOf(active as Element) : null;
  syncChildren(root, [page]);
  if (focusId !== null && !root.contains(doc.activeElement)) findById(root, focusId)?.focus();
}

// ---- sync of the live tree to a freshly built one -------------------------------------------------------------------------------------------------------------
/** The stable id of a focusable control: the same control has the same id in every draw. */
function idOf(e: Element): string | null {
  const t = e.getAttribute('data-t');
  const k = e.getAttribute('data-key');
  const b = e.getAttribute('data-basis');
  if (b !== null) return `basis:${b}`;
  if (t === 'name-it' && k !== null) return `name:${k}`;
  if (t === 'row-toggle' && k !== null) return `row:${k}`;
  return t !== null && t.startsWith('btn-') ? t : null;
}
function findById(n: Node, id: string): HTMLElement | null {
  for (const c of Array.from(n.childNodes)) {
    if (c.nodeType !== 1) continue;
    if (idOf(c as Element) === id) return c as HTMLElement;
    const f = findById(c, id);
    if (f !== null) return f;
  }
  return null;
}
/** Can `o` stand for `n`? Same node type and tag, and the same role in the page (hook, character key, basis), so its handlers still fit. */
function sameKind(o: Node, n: Node): boolean {
  if (o.nodeType !== n.nodeType) return false;
  if (o.nodeType !== 1) return true;
  const a = o as Element;
  const b = n as Element;
  return a.tagName === b.tagName && ['data-key', 'data-basis', 'data-t'].every((k) => a.getAttribute(k) === b.getAttribute(k));
}
function patch(o: Node, n: Node): void {
  if (o.nodeType !== 1) { if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue; return; }
  const a = o as Element;
  const b = n as Element;
  // `style` is left out of the attributes: setAttribute('style') is an inline style (blocked by a strict CSP). The one dynamic value, the share bar, is set through CSSOM.
  for (const k of b.getAttributeNames()) if (k !== 'style' && a.getAttribute(k) !== b.getAttribute(k)) a.setAttribute(k, b.getAttribute(k)!);
  for (const k of a.getAttributeNames()) if (k !== 'style' && !b.hasAttribute(k)) a.removeAttribute(k);
  const as = (a as HTMLElement).style;
  const bs = (b as HTMLElement).style;
  if (as !== undefined && bs !== undefined && as.width !== bs.width) as.width = bs.width;
  syncChildren(a, Array.from(b.childNodes));
}
function syncChildren(parent: Node, next: Node[]): void {
  const cur = Array.from(parent.childNodes);
  const n = Math.min(cur.length, next.length);
  for (let i = 0; i < n; i++) {
    if (sameKind(cur[i]!, next[i]!)) patch(cur[i]!, next[i]!);
    else parent.replaceChild(next[i]!, cur[i]!);
  }
  for (let i = n; i < next.length; i++) parent.appendChild(next[i]!);
  for (let i = n; i < cur.length; i++) parent.removeChild(cur[i]!);
}
