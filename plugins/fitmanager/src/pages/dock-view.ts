// The proposals dock (board-l7-ask-dock): a pane in the window's main area, the fourth column of main (the shell sets has-dock) or, narrow, the bottom sheet.
// The cards are drawn from the controller's model (src/app/dock.ts). The actions are the person's: Accept as draft, Reject, Dismiss all, Dismiss and Share until Fit manager closes hand the
// controller `event.isTrusted`, and a script's click does nothing; Preview and Open draft change nothing that is stored. The Preview is a pane the shell puts where the editor
// stands. Focus: a button that goes away hands the focus to the next card's main action, else the pane's Close, else (the dock goes) to the library. Nothing is drawn while the model is not
// visible, and no element is made before the first time it is. Model text (titles, notes, answers, the request) is untrusted: textContent only, cleaned, dir="auto". Wording: strings.ts.
import type { CardModel, Dock, DockModel, GroupModel, PreviewModel } from '../app/dock.js';
import { t } from '../logic/strings.js';
import { beforeAfterBody } from './compare-view.js';
import { button } from './dialog.js';
import { el, setAttrs } from './dom.js';
import { setUntrusted } from './sanitize.js';
import type { MotionLevel } from './theme.js';

export const CLASSES: readonly string[] = [
  'fm-pane', 'fm-dock', 'fm-dock-h', 'fm-dock-l', 'fm-ib', 'fm-pin', 'fm-msg', 'fm-hint', 'fm-card', 'fm-card-t', 'fm-card-m', 'fm-card-n', 'fm-card-s', 'fm-quote', 'fm-dkg', 'fm-dkg-h',
  'fm-dkg-t', 'fm-acts', 'fm-spin', 'fm-sr-only', 'fm-btn', 'is-sm', 'is-pri', 'fm-ed-pane', 'fm-ed', 'fm-ed-h', 'fm-ed-ship', 'fm-ed-name', 'fm-ed-tools', 'fm-cmp', 'fm-cmp-h', 'fm-ba', 'fm-diff', 'fm-meta',
  'fm-hint', 'fm-flag', 'fm-tip', 'fm-cmp-w', 'fm-cmp-t', 'fm-colh', 'fm-bdg', 'is-delta', 'is-badcol', 'is-sec', 'fm-d',
  'mo-move', 'mo-leave',
];
export const ATTRS: Readonly<Record<string, readonly string[]>> = {
  'aria-label': [], 'aria-pressed': [], 'aria-hidden': [], 'aria-live': [], 'aria-expanded': [], 'type': ['button'], 'title': [], 'dir': ['auto'],
  'data-state': ['pending', 'checking', 'bad', 'uncertain', 'accepted', 'stale', 'batch', 'answer', 'share'], 'data-tone': ['own', 'bad', 'warn', 'ok'], 'data-dir': ['better', 'worse', 'same'], 'data-op': ['in', 'out'],
  'role': [], 'colspan': [], 'tabindex': [], 'data-flag': ['est'], 'disabled': [],
};

/** --fm-dur-1 at Full and Reduced (the motion board's tokens): a leaving card stays this long plus LEAVE_SLACK_MS, then goes. At Off both are 0. */
const DUR_1_MS = 120;
const LEAVE_SLACK_MS = 30;
/** --fm-dur-2 at Full: how long `.mo-move` holds a card that slides into the gap (the board script keeps the class 60 ms longer). */
const DUR_2_MS = 180;
const MOVE_SLACK_MS = 60;
export interface DockHooks {
  /** The dock went (Close, or its last card was answered and it is not pinned): the shell moves the focus out of the pane that goes. */
  onClosed?(): void;
  /** The resolved motion level (the one the root carries, from ThemeInfo.motion): null when the host sends none (the CSS then follows prefers-reduced-motion). Without this hook a card that goes is removed at once (no motion). */
  level?(): MotionLevel | null;
  /** The page clock (the app's): the leave delay and the gap slide run on it. The global timers when absent. */
  clock?: { setTimeout(fn: () => void, ms: number): number; clearTimeout(handle: number | undefined): void };
}
export interface DockView {
  /** The pane while the model is visible, else null. The shell places it in main. */
  pane(): HTMLElement | null;
  /** The Preview while one is open, else null. The shell puts it where the editor stands. */
  preview(): HTMLElement | null;
  destroy(): void;
}

/** A board button whose handler gets the trust of the click (a person's click, not a script's). */
function act(doc: Document, text: string, o: { pri?: boolean; disabled?: boolean; on(trusted: boolean): void }): HTMLButtonElement {
  const b = el(doc, 'button', { cls: ['fm-btn', 'is-sm', o.pri === true && 'is-pri'], attrs: { type: 'button', disabled: o.disabled === true ? true : undefined }, text });
  b.addEventListener('click', (e: Event) => { if (b.closest('.mo-leave') !== null) return; o.on(e.isTrusted === true); });          // a leaving card is inert: its buttons never count
  return b;
}
/** What the buttons of a card do; the view knows no id of anything but a proposal. */
interface Acts { preview(id: string): void; accept(id: string, trusted: boolean): void; reject(id: string, trusted: boolean): void; open(id: string): void }

/** One child of a card: `sig` is what it shows (a child whose sig did not change is kept as it is, so the figures and the actions that joined fade in once, not on every step), `make` draws it. */
interface Part { slot: string; sig: string; make(): HTMLElement }

function cardParts(doc: Document, c: CardModel, a: Acts, mark: (primary: HTMLElement) => void): Part[] {
  const parts: Part[] = [];
  parts.push({ slot: 't', sig: c.title, make: () => { const title = el(doc, 'p', { cls: 'fm-card-t' }); setUntrusted(title, c.title); return title; } });
  if (c.meta !== null) { const meta = c.meta; parts.push({ slot: 'm', sig: meta, make: () => { const m = el(doc, 'p', { cls: 'fm-card-m' }); setUntrusted(m, meta); return m; } }); }
  if (c.state === 'checking') parts.push({ slot: 's', sig: '', make: () => el(doc, 'p', { cls: 'fm-card-s' }, el(doc, 'span', { cls: 'fm-spin', attrs: { 'aria-hidden': true } }), ` ${t('fm.dk.2')}`) });
  if (c.figures !== null) { const f = c.figures; parts.push({ slot: 'n', sig: f, make: () => el(doc, 'p', { cls: 'fm-card-n', text: f }) }); }
  if (c.note !== null) { const n = c.note; parts.push({ slot: 'q', sig: n, make: () => { const q = el(doc, 'blockquote', { cls: 'fm-quote' }); setUntrusted(q, n, { multiline: true }); return q; } }); }
  if (c.rule !== null) { const r = c.rule; parts.push({ slot: 'r', sig: r, make: () => el(doc, 'p', { cls: 'fm-card-s', text: r }) }); }
  if (c.line !== null) { const l = c.line; parts.push({ slot: 'l', sig: l, make: () => { const s = el(doc, 'p', { cls: 'fm-card-s' }); setUntrusted(s, l); return s; } }); }
  if (c.actions.length > 0) {
    parts.push({
      slot: 'a', sig: JSON.stringify([c.actions, c.acceptDisabled]),
      make: () => {
        const row = el(doc, 'div', { cls: 'fm-acts' });
        for (const k of c.actions) {
          const b = k === 'preview' ? act(doc, t('fm.dk.act.preview'), { on: () => { a.preview(c.id); } })
            : k === 'accept' ? act(doc, t('fm.dk.act.accept'), { pri: true, disabled: c.acceptDisabled, on: (tr) => { a.accept(c.id, tr); } })
            : k === 'reject' ? act(doc, t('fm.dk.act.reject'), { on: (tr) => { a.reject(c.id, tr); } })
            : act(doc, t('fm.dk.act.open'), { pri: true, on: () => { a.open(c.id); } });
          row.appendChild(b);
          if (k === 'open') mark(b);                                    // the only button the focus is ever handed to: it commits nothing
        }
        return row;
      },
    });
  }
  return parts;
}

export function mount(doc: Document, dock: Dock, hooks: DockHooks = {}): DockView {
  let pane: HTMLElement | null = null;
  let list: HTMLElement; let pin: HTMLButtonElement; let closeBtn: HTMLButtonElement;
  let model: DockModel = dock.model();

  function build(): HTMLElement {
    pin = el(doc, 'button', { cls: ['fm-ib', 'fm-pin'], attrs: { type: 'button', 'aria-pressed': false, 'aria-label': t('fm.dk.1.pin'), title: t('fm.dk.1.pin.off') } }, el(doc, 'span', { attrs: { 'aria-hidden': true }, text: '⌖' }));
    pin.addEventListener('click', () => { dock.setPinned(!model.pinned); });
    closeBtn = el(doc, 'button', { cls: 'fm-ib', attrs: { type: 'button', 'aria-label': t('fm.dk.1.close') } }, el(doc, 'span', { attrs: { 'aria-hidden': true }, text: '×' }));
    closeBtn.addEventListener('click', () => { dock.close(); hooks.onClosed?.(); });
    list = el(doc, 'div', { cls: 'fm-dock-l', attrs: { 'aria-live': 'polite' } });
    return el(doc, 'aside', { cls: ['fm-pane', 'fm-dock'], attrs: { 'aria-label': t('fm.dk.1') } },
      el(doc, 'header', { cls: 'fm-dock-h' }, el(doc, 'h2', { text: t('fm.dk.1') }), pin, closeBtn), list);
  }

  /** Nodes made so far, by key, with the model they were made from. A node is rebuilt only when its model changed, so the live list announces what is new and nothing else (a polite region
   * that is emptied and refilled would read every card again), and a focused control stays where it is. */
  interface Made { sig: string; node: HTMLElement; head?: HTMLElement; slots?: Map<string, { sig: string; node: HTMLElement }> }
  const made = new Map<string, Made>();
  const toggles = new Map<string, HTMLElement>();
  /** Open draft of each accepted card, by key: the one button the focus is handed to (it commits nothing). */
  const primaries = new Map<string, HTMLElement>();
  /** Every shown card (share card, answer, batch too) by key: where the focus goes when a neighbour goes away. A card takes the focus by itself (tabindex -1); no button that commits (Accept, Share) is ever the default focus. */
  const nodes = new Map<string, HTMLElement>();
  /** The keys of the cards in the order they stand (a collapsed group's cards are not shown, so not here). */
  let cardOrder: string[] = [];
  let used = new Set<string>();

  function keyed(key: string, model: unknown, build: (mark: (primary: HTMLElement) => void) => HTMLElement): HTMLElement {
    used.add(key);
    const sig = JSON.stringify(model);
    const had = made.get(key);
    if (had !== undefined && had.sig === sig) return had.node;
    const node = build((p) => { primaries.set(key, p); });
    made.set(key, { sig, node });
    nodes.set(key, node);
    return node;
  }

  // ---- motion (board-fitmanager-motion) -----------------------------------------------------------------------------------------------------------
  /** Without a level hook nothing moves (a card that goes is removed at once); a host that sends no level (null) follows the system setting (prefers-reduced-motion), as the other plugins do. */
  const followSystem = (): MotionLevel => {
    const win = doc.defaultView as (Window & typeof globalThis) | null;
    return typeof win?.matchMedia === 'function' ? (win.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'reduced' : 'full') : 'reduced';   // no way to ask: the quieter level
  };
  const level = (): MotionLevel => (hooks.level === undefined ? 'off' : (hooks.level() ?? followSystem()));
  const clock = hooks.clock ?? { setTimeout: (fn: () => void, ms: number) => globalThis.setTimeout(fn, ms) as unknown as number, clearTimeout: (h: number | undefined) => { if (h !== undefined) globalThis.clearTimeout(h); } };
  const timers = new Set<number>();
  const later = (fn: () => void, ms: number): number => { const h = clock.setTimeout(() => { timers.delete(h); fn(); }, ms); timers.add(h); return h; };
  /** The cards that stay in the list for the length of their fade-out: the node, its key and its timer. They are in no model any more: their buttons never count. */
  const leaving = new Map<HTMLElement, { key: string; timer: number }>();
  /** A card key that came back (or whose node is built again) while an old node of it still fades: the old one goes at once. */
  function endLeaving(key: string): void {
    for (const [node, rec] of [...leaving]) if (rec.key === key) { clock.clearTimeout(rec.timer); timers.delete(rec.timer); leaving.delete(node); node.parentNode?.removeChild(node); }
  }
  /** First, last, invert, play: one layout read before, one after, then transforms only; Full only. The class `mo-move` and the inline start offset are the board script's. */
  function slide(els: readonly HTMLElement[], rects: ReadonlyArray<{ left: number; top: number }>): void {
    // All reads first (one layout flush), then all writes, then one forced style flush, then the transitions start. A card whose arrival animation still runs ignores the inline offset: the rise owns its transform.
    const moves = els.flatMap((e, i) => {
      if (e.parentNode === null) return [];
      const a = e.getBoundingClientRect(); const dx = rects[i]!.left - a.left; const dy = rects[i]!.top - a.top;
      return dx === 0 && dy === 0 ? [] : [{ e, dx, dy }];
    });
    if (moves.length === 0) return;
    for (const m of moves) { m.e.classList.remove('mo-move'); m.e.style.setProperty('transition', 'none'); m.e.style.setProperty('transform', `translate(${m.dx}px,${m.dy}px)`); }
    moves[0]!.e.getBoundingClientRect();
    for (const m of moves) { m.e.classList.add('mo-move'); m.e.style.removeProperty('transition'); m.e.style.removeProperty('transform'); }
    for (const m of moves) later(() => { m.e.classList.remove('mo-move'); }, DUR_2_MS + MOVE_SLACK_MS);
  }
  function flip(els: readonly HTMLElement[], change: () => void): void {
    const rects = level() === 'full' ? els.map((e) => e.getBoundingClientRect()) : null;
    change();
    if (rects !== null) slide(els, rects);
  }
  const cardNodes = (): HTMLElement[] => (pane === null ? [] : Array.from(pane.querySelectorAll<HTMLElement>('.fm-card')).filter((n) => !leaving.has(n)));
  /** A card that left the model: it stays, faded and inert, for --fm-dur-1 + 30 ms (0 at Off: it goes with this render); the cards below close the gap when it goes (Full: they slide). */
  function leave(key: string, node: HTMLElement): void {
    const parent = node.parentNode as HTMLElement | null;
    if (parent === null || level() === 'off') return;
    node.classList.add('mo-leave');
    (node as HTMLElement & { inert: boolean }).inert = true;
    const timer = later(() => {
      leaving.delete(node);
      flip(cardNodes().filter((n) => n !== node), () => { node.parentNode?.removeChild(node); });
    }, DUR_1_MS + LEAVE_SLACK_MS);
    leaving.set(node, { key, timer });
  }

  /** Puts `want` in `parent`, in order, touching only what differs: a node that is already in place is not moved, and the one that has to move is moved with `moveBefore` where the engine has it
   * (a moved node keeps its CSS animation state; an insert would start the arrival animations again). Stale children go first, so a replaced header never pushes the cards one place down.
   * A card that is fading out stays where it stood: before the next sibling of it that stays (or last). */
  function reconcile(parent: HTMLElement, want: readonly HTMLElement[]): void {
    const order: HTMLElement[] = [...want];
    const kids = Array.from(parent.children) as HTMLElement[];
    for (let k = 0; k < kids.length; k++) {
      const f = kids[k]!;
      if (!leaving.has(f) || want.includes(f)) continue;
      let at = order.length;
      for (let q = k + 1; q < kids.length; q++) { const i = order.indexOf(kids[q]!); if (i >= 0) { at = i; break; } }
      order.splice(at, 0, f);
    }
    for (const c of kids) if (!order.includes(c)) parent.removeChild(c);
    const mover = parent as HTMLElement & { moveBefore?: (n: Node, ref: Node | null) => void };
    order.forEach((n, i) => {
      const ref = parent.children[i] ?? null;
      if (ref === n) return;
      if (n.parentNode === parent && typeof mover.moveBefore === 'function') mover.moveBefore(n, ref); else parent.insertBefore(n, ref);
    });
  }

  /** A card by key: one node for its life. A new key is a new node (it arrives, with the board's rise); a change of state or content updates `data-state` and the children that differ, in place (no replay). */
  function cardKey(key: string, state: string, parts: Part[]): HTMLElement {
    used.add(key);
    const sig = JSON.stringify([state, parts.map((x) => [x.slot, x.sig])]);
    const had = made.get(key);
    if (had !== undefined && had.sig === sig) return had.node;
    const slots = new Map<string, { sig: string; node: HTMLElement }>();
    if (had === undefined || had.slots === undefined) {
      endLeaving(key);
      primaries.delete(key);
      const kids = parts.map((x) => { const node = x.make(); slots.set(x.slot, { sig: x.sig, node }); return node; });
      const node = el(doc, 'article', { cls: 'fm-card', attrs: { 'data-state': state, tabindex: -1 } }, ...kids);
      made.set(key, { sig, node, slots });
      nodes.set(key, node);
      arrived = true;
      return node;
    }
    setAttrs(had.node, { 'data-state': state });
    const want = parts.map((x) => {
      const old = had.slots!.get(x.slot);
      if (old !== undefined && old.sig === x.sig) { slots.set(x.slot, old); return old.node; }
      if (x.slot === 'a') primaries.delete(key);                    // the row is drawn again: only a button that is drawn now may be the one the focus goes to
      const node = x.make(); slots.set(x.slot, { sig: x.sig, node });
      return node;
    });
    if (!slots.has('a')) primaries.delete(key);
    reconcile(had.node, want);
    had.slots = slots; had.sig = sig;
    return had.node;
  }
  const markFor = (key: string) => (p: HTMLElement): void => { primaries.set(key, p); };
  /** A new card node was made in this render: the cards that were there slide (Full) to make room. */
  let arrived = false;

  // ---- focus ---------------------------------------------------------------------------------------------------------------------------------------------
  /** After the buttons in `keys` went: the next card's main action, else an earlier one, else the pane's Close; the dock itself gone: the shell's choice. */
  function focusAfterRemoval(before: readonly string[], keys: readonly string[]): void {
    const at = keys.map((k) => before.indexOf(k)).filter((i) => i >= 0);
    const last = at.length === 0 ? -1 : Math.max(...at); const first = at.length === 0 ? before.length : Math.min(...at);
    const next = before.slice(last + 1).find((k) => cardOrder.includes(k) && !keys.includes(k)) ?? [...before.slice(0, first)].reverse().find((k) => cardOrder.includes(k) && !keys.includes(k));
    const target = next === undefined ? undefined : nodes.get(next);
    if (target !== undefined && pane?.contains(target) === true) { target.focus(); return; }
    if (pane !== null && model.visible) { closeBtn.focus(); return; }
    hooks.onClosed?.();
  }
  /** After an action that kept the card: the focus must be on something that is still there. */
  function focusKept(key: string, prev: Element | null): void {
    if (primaries.has(key) === false && prev !== null && (pane?.contains(prev as Node) === true || previewNode?.contains(prev as Node) === true)) return;
    const target = primaries.get(key) ?? nodes.get(key);
    if (target !== undefined && pane?.contains(target) === true) target.focus();
    else if (pane !== null && model.visible) closeBtn.focus();
  }
  const activeNow = (): HTMLElement | null => doc.activeElement as HTMLElement | null;

  const acts: Acts = {
    preview(id) {
      void dock.preview(id).then((ok) => {
        if (!ok) return;
        const p = previewNode;
        const close = p === null ? null : Array.from(p.querySelectorAll('button')).find((b) => b.textContent === t('fm.dk.pv.close')) ?? null;      // the button that commits nothing
        (close as HTMLElement | null)?.focus();
      });
    },
    accept(id, trusted) {
      const prev = activeNow();
      void dock.accept(id, trusted).then(() => { focusKept(`c:${id}`, prev); });
    },
    reject(id, trusted) {
      const before = [...cardOrder];
      void dock.reject(id, trusted).then((ok) => { if (ok) focusAfterRemoval(before, [`c:${id}`]); });
    },
    open(id) { void dock.openDraft(id); },
  };

  // ---- the groups and cards ------------------------------------------------------------------------------------------------------------------------------
  function head(g: GroupModel, h: NonNullable<GroupModel['header']>): HTMLElement {
    const toggle = button(doc, h.collapsed ? t('fm.dk.14.expand') : t('fm.dk.14.collapse'), { sm: true, on: () => { dock.toggleGroup(g.key); } });
    setAttrs(toggle, { 'aria-expanded': !h.collapsed });
    toggles.set(g.key, toggle);
    const all = act(doc, t('fm.dk.act.dismissAll'), {
      on: (trusted) => {
        const before = [...cardOrder]; const keys = g.cards.map((c) => `c:${c.id}`);
        void dock.dismissGroup(g.key, trusted).then((ok) => { if (ok) focusAfterRemoval(before, keys); });
      },
    });
    const title = el(doc, 'span', { cls: 'fm-dkg-t' });
    if (h.full === null) setUntrusted(title, h.text);
    else {
      const shown = el(doc, 'span', { attrs: { 'aria-hidden': true } }); setUntrusted(shown, h.text);
      setAttrs(shown, { title: h.full });
      const sr = el(doc, 'span', { cls: 'fm-sr-only' }); setUntrusted(sr, h.sr ?? h.text);
      title.setAttribute('dir', 'auto'); title.append(shown, sr);
    }
    return el(doc, 'header', { cls: 'fm-dkg-h' }, title, el(doc, 'span', { text: h.count }), el(doc, 'div', { cls: 'fm-acts' }, toggle, all));
  }

  let sectionsToPlace: Array<() => void> = [];
  function group(g: GroupModel): HTMLElement[] {
    const cards = g.cards.map((c) => cardKey(`c:${c.id}`, c.state, cardParts(doc, c, acts, markFor(`c:${c.id}`))));
    const h = g.header;
    if (h === null) { cardOrder.push(...g.cards.map((c) => `c:${c.id}`)); return cards; }
    const key = `g:${g.key}`;
    used.add(key);
    let rec = made.get(key);
    if (rec === undefined) { rec = { sig: '', node: el(doc, 'section', { cls: 'fm-dkg' }) }; made.set(key, rec); }
    const sig = JSON.stringify([h, g.cards.map((c) => c.id)]);
    if (rec.sig !== sig || rec.head === undefined) {
      const was = rec.head; rec.head = head(g, h); rec.sig = sig; setAttrs(rec.node, { 'aria-label': h.label });
      if (was !== undefined && was.parentNode === rec.node) { rec.node.insertBefore(rec.head, was); rec.node.removeChild(was); }   // the new header takes the old one's place: the cards under it do not move
    }
    if (!h.collapsed) cardOrder.push(...g.cards.map((c) => `c:${c.id}`));
    const section = rec.node; const wantIn = [rec.head, ...(h.collapsed ? [] : cards)];
    sectionsToPlace.push(() => { reconcile(section, wantIn); });         // after the cards that went are marked (they stay in their section for the fade)
    return [rec.node];
  }

  function render(): void {
    if (pane === null) return;
    const active = doc.activeElement;
    const activeKey = [...toggles].find(([, n]) => n === active)?.[0];
    used = new Set(); cardOrder = []; arrived = false; sectionsToPlace = [];
    const before = level() === 'full' ? cardNodes() : [];            // the cards that stand now: they slide if a card joins above them (one layout read, Full only)
    const rects = before.map((n) => n.getBoundingClientRect());
    setAttrs(pin, { 'aria-pressed': model.pinned, title: t(model.pinned ? 'fm.dk.1.pin.on' : 'fm.dk.1.pin.off') });
    const kids: HTMLElement[] = [];
    // The new-arrival line keeps the board's classes. It is NOT role=status: it sits inside the one polite live region (the list), so a second status role would announce it twice.
    if (model.removedOldest) kids.push(keyed('msg', true, () => el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': 'own' } }, el(doc, 'p', { text: t('fm.dk.11') }))));
    for (const g of model.groups) kids.push(...group(g));
    for (const b of model.batches) {
      // a model batch writes nothing to the library: there is no results folder, so the card draws no action
      kids.push(cardKey(`b:${b.askId}`, 'batch', [{ slot: 's', sig: b.text, make: () => { const line = el(doc, 'p', { cls: 'fm-card-s' }); setUntrusted(line, b.text); return line; } }]));
      cardOrder.push(`b:${b.askId}`);
    }
    for (const sh of model.shares) {
      kids.push(cardKey(`s:${sh.id}`, 'share', [
        { slot: 's', sig: sh.text, make: () => { const text = el(doc, 'p', { cls: 'fm-card-s' }); setUntrusted(text, sh.text); return text; } },
        { slot: 'a', sig: '', make: () => {
          const yes = act(doc, t('fm.dk.9.share'), { pri: true, on: (trusted) => {
            const before = [...cardOrder];
            if (dock.share(sh.id, trusted)) focusAfterRemoval(before, [`s:${sh.id}`]);
          } });
          const no = act(doc, t('fm.dk.9.no'), { on: () => { const before = [...cardOrder]; dock.notNow(sh.id); focusAfterRemoval(before, [`s:${sh.id}`]); } });
          return el(doc, 'div', { cls: 'fm-acts' }, yes, no);
        } },
      ]));
      cardOrder.push(`s:${sh.id}`);
    }
    for (const a of model.answers) {
      kids.push(cardKey(`a:${a.askId}`, 'answer', [
        { slot: 't', sig: '', make: () => el(doc, 'p', { cls: 'fm-card-t', text: t('fm.dk.13.t') }) },
        { slot: 'm', sig: a.meta, make: () => el(doc, 'p', { cls: 'fm-card-m', text: a.meta }) },
        { slot: 'q', sig: a.text, make: () => { const quote = el(doc, 'blockquote', { cls: 'fm-quote' }); setUntrusted(quote, a.text, { multiline: true }); return quote; } },
        { slot: 'k', sig: '', make: () => el(doc, 'p', { cls: 'fm-card-m', text: t('fm.dk.13.n') }) },
        { slot: 'a', sig: '', make: () => {
          const dismiss = act(doc, t('fm.dk.act.dismiss'), { on: (trusted) => {
            const before = [...cardOrder];
            if (dock.dismissAnswer(a.askId, trusted)) focusAfterRemoval(before, [`a:${a.askId}`]);
          } });
          return el(doc, 'div', { cls: 'fm-acts' }, dismiss);
        } },
      ]));
      cardOrder.push(`a:${a.askId}`);
    }
    if (model.empty) kids.push(keyed('empty', true, () => el(doc, 'p', { cls: 'fm-hint', text: t('fm.dk.10') })));
    const gone = new Set<HTMLElement>([...made].filter(([k, m]) => !used.has(k) && m.slots === undefined && k.startsWith('g:')).map(([, m]) => m.node));
    for (const k of [...made.keys()]) if (!used.has(k)) {
      const m = made.get(k)!;
      if (m.slots !== undefined && !gone.has(m.node.parentNode as HTMLElement)) leave(k, m.node);           // a card answered: it fades out where it stood (focus moves at once, below)
      made.delete(k);
    }
    for (const k of [...primaries.keys()]) if (!used.has(k)) primaries.delete(k);
    for (const k of [...nodes.keys()]) if (!used.has(k)) nodes.delete(k);
    for (const k of [...toggles.keys()]) if (!used.has(`g:${k}`)) toggles.delete(k);
    for (const place of sectionsToPlace) place();
    reconcile(list, kids);
    if (arrived && before.length > 0) slide(before, rects);
    if (activeKey !== undefined) toggles.get(activeKey)?.focus();
  }

  // ---- the preview -----------------------------------------------------------------------------------------------------------------------------------------
  let previewNode: HTMLElement | null = null;
  let previewSig = '';
  function previewPane(m: PreviewModel): HTMLElement {
    const ship = el(doc, 'span', { cls: 'fm-ed-ship' }); setUntrusted(ship, m.ship);
    const name = el(doc, 'span', { cls: 'fm-ed-name' }); setUntrusted(name, m.name);
    const tools = el(doc, 'div', { cls: 'fm-ed-tools' });
    if (m.canAccept || m.acceptDisabled) tools.appendChild(act(doc, t('fm.dk.act.accept'), { pri: true, disabled: m.acceptDisabled, on: (trusted) => { acts.accept(m.id, trusted); } }));
    tools.appendChild(act(doc, t('fm.dk.act.reject'), { on: (trusted) => {
      const before = [...cardOrder];
      void dock.reject(m.id, trusted).then((ok) => { if (ok) focusAfterRemoval(before, [`c:${m.id}`]); });
    } }));
    tools.appendChild(act(doc, t('fm.dk.pv.close'), { on: () => {
      dock.closePreview();
      const card = nodes.get(`c:${m.id}`);
      const preview = card === undefined ? undefined : Array.from(card.querySelectorAll('button')).find((b) => b.textContent === t('fm.dk.act.preview'));
      ((preview ?? card) as HTMLElement | undefined)?.focus();
    } }));
    const body = beforeAfterBody(doc, {
      title: t('fm.cp.ba.title'), skillLabel: m.skillLabel, before: m.hasBase ? { title: t('fm.dk.pv.base'), sub: '' } : null, after: { title: t('fm.dk.pv.proposal'), sub: m.note ?? '' },
      changes: m.changes, table: m.table, subs: m.subs, caps: m.caps, count: m.count, estimated: m.estimated,
    });
    return el(doc, 'section', { cls: ['fm-pane', 'fm-ed-pane'], attrs: { 'aria-label': t('fm.sr.11.pane') } },
      el(doc, 'div', { cls: 'fm-ed' }, el(doc, 'header', { cls: 'fm-ed-h' }, ship, name, tools), body));
  }
  function renderPreview(): void {
    const m = model.visible ? model.preview : null;
    if (m === null) { previewNode = null; previewSig = ''; return; }
    const sig = JSON.stringify([m.id, m.canAccept, m.acceptDisabled, m.hasBase, m.count, m.estimated, m.note, m.skillLabel, m.name, m.ship, m.subs, m.changes, m.caps, m.table]);
    if (previewNode !== null && sig === previewSig) return;
    const had = previewNode !== null && previewNode.contains(doc.activeElement as Node);
    previewNode = previewPane(m); previewSig = sig;
    if (had) queueMicrotask(() => { Array.from(previewNode?.querySelectorAll('button') ?? []).find((b) => b.textContent === t('fm.dk.pv.close'))?.focus(); });
  }

  function update(): void {
    model = dock.model();
    if (!model.visible) { pane = null; renderPreview(); return; }
    if (pane === null) pane = build();
    render(); renderPreview();
  }
  update();
  const off = dock.subscribe(update);
  return { pane: () => (model.visible ? pane : null), preview: () => previewNode, destroy() { off(); for (const h of timers) clock.clearTimeout(h); timers.clear(); leaving.clear(); pane = null; previewNode = null; } };
}
