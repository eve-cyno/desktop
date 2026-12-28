// The Defaults panel of the Projects page (design board), the one editor of every default for a new project: the price side, the four
// hauling values, the default Home (the stored `market` key) and the slot limits per pilot. The values live in `settings.defaults` and the stored market;
// they only seed a new project (plan/defaults.ts), an existing project keeps its own copy. Each field saves on its own `change`; a value that does not
// read stays on screen with its error and is not saved. The nodes are built once and updated in place, so a save never takes focus from the control
// the user is moving to. Saves run one after another, each on a fresh read of Settings, so no other Settings field is ever lost.
import { HUB_LABEL } from '../prices/basis.js';
import { fixedOf, fixedText } from '../prices/haul.js';
import type { HubKey } from '../prices/hubs.js';
import type { SettingsDefaults } from '../store/schema.js';
import type { Store } from '../store/store.js';
import { SLOT_MAX } from '../store/validate.js';
import { el } from './dom.js';
import { MyMarketControl } from './market.js';
import type { MarketDeps, MarketStore } from './market.js';

// The four inputs' hooks (defaults-rate, -fee, -maxvol, -minreward) are built from the field id, as the board does (`'defaults-'+id`), so they are not listed here.
export const HOOKS = ['defaults-settings', 'defaults-side', 'haul-off', 'defaults-field',
  'defaults-error', 'defaults-slots', 'slot-cell', 'defaults-note'];
export const CLASSES = ['in-panel', 'in-mg', 'in-toggle', 'in-chip', 'in-field', 'in-lab', 'in-input', 'in-note', 'ind-grp', 'ind-hg', 'ind-pl', 'ind-unit', 'ind-err', 'ind-slots', 'ind-th'];
export const STATES = ['warn'];

export interface DefaultsDeps extends Omit<MarketDeps, 'store' | 'readOnly'> {
  store: Pick<Store, 'getSettings' | 'setSettings'> & MarketStore;
  /** The pilots to draw a slot row for; read again whenever the panel redraws with focus outside the table. */
  pilots: () => ReadonlyArray<{ id: number; name: string }>;
}
export interface DefaultsPanel {
  el: HTMLElement;
  dispose(): void;
}

export type HaulKey = 'rateH' | 'feeE4' | 'maxM3E4' | 'minRewardH';
export interface FieldSpec { id: 'rate' | 'fee' | 'maxvol' | 'minreward'; label: string; unit: string; key: HaulKey; scale: number; round: 'up' | 'down'; error: string }
export const FIELDS: readonly FieldSpec[] = [
  { id: 'rate', label: 'Rate', unit: 'ISK/m³', key: 'rateH', scale: 100, round: 'up', error: 'Rate is a number in ISK per m³, such as 850.' },
  { id: 'fee', label: 'Collateral fee', unit: '%', key: 'feeE4', scale: 100, round: 'up', error: 'Collateral fee is a percentage from 0 to 100.' },
  { id: 'maxvol', label: 'Max volume', unit: 'm³', key: 'maxM3E4', scale: 10_000, round: 'down', error: 'Max volume is a number in m³ with no spaces or commas, such as 350000.' },
  { id: 'minreward', label: 'Minimum reward', unit: 'ISK', key: 'minRewardH', scale: 100, round: 'up', error: 'Minimum reward is a number in ISK with no spaces or commas, such as 1200000.' },
];
export const KINDS = [['manufacturing', 'Manufacturing'], ['science', 'Science'], ['reactions', 'Reactions']] as const;
type Kind = (typeof KINDS)[number][0];

export function mountDefaults(d: DefaultsDeps): DefaultsPanel {
  const root = el('section', { cls: 'in-panel in-mg', t: 'defaults-settings' });
  root.setAttribute('aria-label', 'Defaults for new projects');
  /** The latest unkeyed save (a side click) was refused; only an unkeyed save sets or clears it. Home goes through MyMarketControl, not `save()`. */
  let failed = false;
  /** The fields whose latest commit the store refused; the line stays while any is left. */
  const refused = new Set<string>();
  let failShown = false;
  let chain: Promise<unknown> = Promise.resolve();
  /** Text that did not save (invalid, or refused by the store): shown as typed. */
  const typedHaul = new Map<string, string>();
  const typedSlot = new Map<string, string>();
  /** The number of the latest commit per field (`h:` hauling, `s:` slot): a save answers for its field only while its number is still the latest. */
  const latest = new Map<string, number>();
  let commits = 0;
  const stamp = (key: string): number => { latest.set(key, ++commits); return commits; };

  const group = (title: string): HTMLElement => {
    const g = el('div', { cls: 'ind-grp' });
    g.append(el('b', { text: title }));
    return g;
  };
  const stored = (): SettingsDefaults => d.store.getSettings().defaults ?? {};
  const hubOf = (): HubKey => d.store.getSettings().hub ?? d.hub;

  // ---- Prices
  const gPrices = group('Prices');
  const side = el('span', { cls: 'in-toggle', t: 'defaults-side' });
  side.setAttribute('role', 'group');
  const sideButtons = (['sell', 'buy'] as const).map((s) => {
    const b = el('button');
    b.type = 'button';
    b.addEventListener('click', () => { void save((x) => { x.side = s; }); });
    return b;
  });
  side.append(...sideButtons);
  gPrices.append(side);

  // ---- Hauling
  const gHaul = group('Hauling');
  const chip = el('span', { cls: 'in-chip', t: 'haul-off', text: 'Hauling not included' });
  chip.setAttribute('data-s', 'warn');
  let chipShown = false;
  const grid = el('div', { cls: 'ind-hg' });
  const fields = FIELDS.map((f) => {
    const wrap = el('div', { cls: 'in-field', t: 'defaults-field' });
    wrap.setAttribute('data-id', f.id);
    const lab = el('label', { cls: 'in-lab', text: f.label });
    const pl = el('div', { cls: 'ind-pl' });
    const input = el('input', { cls: 'in-input', t: `defaults-${f.id}` });
    input.setAttribute('inputmode', 'decimal');
    input.setAttribute('aria-label', `${f.label} (${f.unit})`);
    input.addEventListener('change', () => { void commitHaul(f, input.value); });
    pl.append(input, el('span', { cls: 'ind-unit', text: f.unit }));
    wrap.append(lab, pl);
    grid.append(wrap);
    const err = el('span', { cls: 'ind-err', t: 'defaults-error', text: f.error });
    err.setAttribute('role', 'alert');
    return { f, wrap, input, err, errShown: false };
  });
  gHaul.append(grid);

  // ---- Home market: the store-mode control, the only place the stored market is edited
  const gHome = group('Home market');
  const market = new MyMarketControl({ ...d, store: d.store }, () => [], () => draw());
  /** The nodes after the heading that the group holds now. */
  let homeKids: Node[] = [];
  const noticeEl = el('p', { cls: 'in-note' });
  noticeEl.setAttribute('role', 'status');

  // ---- Slots per pilot
  const gSlots = group('Slots per pilot');
  const slots = el('div', { cls: 'ind-slots', t: 'defaults-slots' });
  gSlots.append(slots);
  let slotSig = '\u0000';
  const slotCells = new Map<string, HTMLInputElement>();

  const note = el('p', { cls: 'in-note', t: 'defaults-note', text: 'Existing projects keep their own copy.' });
  const failNote = el('p', { cls: 'in-note', text: 'Could not save the default.' });
  failNote.setAttribute('role', 'status');
  root.append(el('h3', { text: 'Defaults for new projects' }), gPrices, gHaul, gHome, gSlots, note);

  /** One save: a fresh read of Settings, one change to `defaults`, empty parts dropped. Resolves to whether the store took it. */
  function save(mutate: (x: SettingsDefaults) => void, keyed = false): Promise<boolean> {
    const run = chain.then(async (): Promise<boolean> => {
      // Everything is inside the try: a read or a write that throws is a refused save, and the chain always resolves.
      try {
        const cur = d.store.getSettings();
        const next = structuredClone(cur.defaults ?? {});
        mutate(next);
        if (next.haul !== undefined && Object.keys(next.haul).length === 0) delete next.haul;
        if (next.slotLimits !== undefined) {
          for (const [id, v] of Object.entries(next.slotLimits)) if (Object.keys(v).length === 0) delete next.slotLimits[id];
          if (Object.keys(next.slotLimits).length === 0) delete next.slotLimits;
        }
        await d.store.setSettings({ ...cur, defaults: next });
        if (!keyed) failed = false;
        return true;
      // A keyed save (a hauling or slot cell) is told by that cell's refusal mark, which leaves with the cell; only an unkeyed one sets the panel's own flag.
      } catch { if (!keyed) failed = true; return false; }
    });
    chain = run;
    return run.then((ok) => { draw(); return ok; });
  }

  async function commitHaul(f: FieldSpec, text: string): Promise<void> {
    const num = stamp(`h:${f.id}`);
    const t = text.trim();
    let n: number | undefined;
    if (t !== '') {
      n = fixedOf(t, f.scale, f.round);
      if (n === undefined || (f.key === 'feeE4' && n > 10_000)) { typedHaul.set(f.id, text); refused.delete(`h:${f.id}`); draw(); return; }
    }
    // A value that rounds to nothing is empty (a max volume of 0 would never fit), the same as a cleared field.
    const drop = t === '' || (f.key === 'maxM3E4' && n === 0);
    typedHaul.set(f.id, text);
    const ok = await save((x) => {
      if (drop) { if (x.haul !== undefined) delete x.haul[f.key]; return; }
      x.haul = { ...x.haul, [f.key]: n! };
    }, true);
    // The user may have typed on while the save ran (or committed a newer text): a newer text keeps its entry and its field, and this save only answers for its own.
    const x = fields.find((q) => q.f === f);
    const mine = latest.get(`h:${f.id}`) === num && (x === undefined || x.input.value === text);
    if (ok) {
      if (latest.get(`h:${f.id}`) === num) refused.delete(`h:${f.id}`);
      if (mine) {
        typedHaul.delete(f.id);
        // A field saved with Enter still has focus: it shows what the store holds now, not the raw text.
        const have = stored().haul?.[f.key];
        if (x) x.input.value = have === undefined ? '' : fixedText(have, f.scale);
      }
    } else if (latest.get(`h:${f.id}`) === num) refused.add(`h:${f.id}`);
    draw();
  }

  async function commitSlot(id: number, kind: Kind, text: string): Promise<void> {
    const key = `${id}:${kind}`;
    const num = stamp(`s:${key}`);
    const t = text.trim();
    const n = /^\d+$/.test(t) ? Number(t) : undefined;
    if (slotBad(text)) { typedSlot.set(key, text); refused.delete(`s:${key}`); draw(); return; }
    typedSlot.set(key, text);
    const ok = await save((x) => {
      const all = (x.slotLimits ??= {});
      const mine = (all[String(id)] ??= {});
      if (t === '') delete mine[kind]; else mine[kind] = n!;
    }, true);
    // As in commitHaul: a newer text typed or committed while this save ran is left alone.
    const c = slotCells.get(key);
    const mine = latest.get(`s:${key}`) === num && (c === undefined || c.value === text);
    if (ok) {
      if (latest.get(`s:${key}`) === num) refused.delete(`s:${key}`);
      if (mine) {
        typedSlot.delete(key);
        const have = stored().slotLimits?.[String(id)]?.[kind];
        if (c) c.value = have === undefined ? '' : String(have);
      }
    } else if (latest.get(`s:${key}`) === num) refused.add(`s:${key}`);
    draw();
  }

  function buildSlots(pilots: ReadonlyArray<{ id: number; name: string }>): void {
    slotCells.clear();
    const kids: HTMLElement[] = ['Pilot', ...KINDS.map((k) => k[1])].map((h) => el('span', { cls: 'ind-th', text: h }));
    for (const p of pilots) {
      kids.push(el('span', { text: p.name }));
      for (const [kind, label] of KINDS) {
        const c = el('input', { cls: 'in-input', t: 'slot-cell' });
        c.setAttribute('placeholder', 'No limit');
        c.setAttribute('aria-label', `${p.name} ${label}`);
        c.addEventListener('change', () => { void commitSlot(p.id, kind, c.value); });
        slotCells.set(`${p.id}:${kind}`, c);
        kids.push(c);
      }
    }
    slots.replaceChildren(...kids);
    // A pilot who left the roster takes the typed text and the refusal of their cells with them.
    for (const k of [...typedSlot.keys()]) if (!slotCells.has(k)) { typedSlot.delete(k); latest.delete(`s:${k}`); }
    for (const k of [...refused]) if (k.startsWith('s:') && !slotCells.has(k.slice(2))) refused.delete(k);
  }

  const setValue = (input: HTMLInputElement, v: string): void => {
    if (input.value === v) return;
    // Text the user is still typing in the focused field is not replaced by a save of another field.
    if (document.activeElement === input) return;
    input.value = v;
  };

  function draw(): void {
    const cur = stored();
    const hub = hubOf();
    // Prices
    const sd = cur.side ?? 'sell';
    sideButtons.forEach((b, i) => {
      const s = i === 0 ? 'sell' : 'buy';
      b.textContent = `${HUB_LABEL[hub]} ${s}`;
      b.setAttribute('aria-pressed', String(sd === s));
    });
    // Hauling
    const haul = cur.haul ?? {};
    for (const x of fields) {
      const typed = typedHaul.get(x.f.id);
      const have = haul[x.f.key];
      setValue(x.input, typed ?? (have === undefined ? '' : fixedText(have, x.f.scale)));
      const bad = typed !== undefined && invalid(x.f, typed);
      if (bad) x.input.setAttribute('aria-invalid', 'true'); else x.input.removeAttribute('aria-invalid');
      if (bad && !x.errShown) { x.wrap.append(x.err); x.errShown = true; }
      if (!bad && x.errShown) { x.err.remove(); x.errShown = false; }
    }
    const missing = FIELDS.some((f) => haul[f.key] === undefined);
    if (missing && !chipShown) { gHaul.insertBefore(chip, grid); chipShown = true; }
    if (!missing && chipShown) { chip.remove(); chipShown = false; }
    // Home market
    market.sync();
    const home: Node[] = [];
    if (market.label !== null) home.push(market.label);
    const entry = market.entryEl();
    if (entry !== null) home.push(entry);
    const banner = market.bannerEl();
    if (banner !== null) home.push(banner);
    if (market.notice !== '') { noticeEl.textContent = market.notice; home.push(noticeEl); }
    // Only the nodes that came or went are inserted or removed; the heading and the picker's label are never moved, so the picker keeps focus.
    for (const k of homeKids) if (!home.includes(k)) (k as ChildNode).remove();
    home.forEach((h, i) => {
      const at = gHome.childNodes[i + 1] ?? null;
      if (at !== h) gHome.insertBefore(h, at);
    });
    homeKids = home;
    // Slots
    const pilots = d.pilots();
    const sig = JSON.stringify(pilots.map((p) => [p.id, p.name]));
    if (sig !== slotSig && !slots.contains(document.activeElement as Node | null)) { slotSig = sig; buildSlots(pilots); }
    for (const [key, c] of slotCells) {
      const [id, kind] = key.split(':') as [string, Kind];
      const typed = typedSlot.get(key);
      const have = cur.slotLimits?.[id]?.[kind];
      setValue(c, typed ?? (have === undefined ? '' : String(have)));
      if (typed !== undefined && slotBad(typed)) c.setAttribute('aria-invalid', 'true');
      else c.removeAttribute('aria-invalid');
    }
    // The line for a refused save
    const line = failed || refused.size > 0;
    if (line && !failShown) { root.insertBefore(failNote, note); failShown = true; }
    if (!line && failShown) { failNote.remove(); failShown = false; }
  }

  draw();
  root.addEventListener('focusin', () => { if (!slots.contains(document.activeElement as Node | null)) draw(); });
  return { el: root, dispose: () => market.dispose() };
}

/** True when the typed slot text is neither empty nor a whole number up to what the store takes. */
export function slotBad(text: string): boolean {
  const t = text.trim();
  return t !== '' && !(/^\d+$/.test(t) && Number.isSafeInteger(Number(t)) && Number(t) <= SLOT_MAX);
}

/** True when the typed text is not a value the field can save. */
export function invalid(f: FieldSpec, text: string): boolean {
  const t = text.trim();
  if (t === '') return false;
  const n = fixedOf(t, f.scale, f.round);
  return n === undefined || (f.key === 'feeE4' && n > 10_000);
}
