// "Send to EVE" under the route list (board-route-esi-2026-11-03). Glue only: the state and the send are logic/sendflow.ts. Character and group names are the user's own text and go
// in through textContent. The click handler calls the model at once: the host call needs a gesture that lasts one second, so nothing slow runs before it.
import type { SendModel, RouteSnapshot } from '../logic/sendflow.js';
import type { SentRoute } from '../logic/sentroutes.js';

export interface SendView { setRoute(r: RouteSnapshot | null): void }

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, hook?: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (hook) e.setAttribute('data-t', hook);
  if (text !== undefined) e.textContent = text;
  return e;
};
const ago = (ms: number): string => {
  const m = Math.floor(ms / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h ago` : h < 48 ? 'yesterday' : `${Math.floor(h / 24)} days ago`;
};

/** Rebuilds the children of `container` and puts the focus back on the control that had it (matched by data-key): a toggle by keyboard must not lose its place. */
function rebuild(container: HTMLElement, kids: HTMLElement[]): void {
  const active = document.activeElement as HTMLElement | null;
  const key = active && container.contains(active) ? active.getAttribute('data-key') : null;
  container.replaceChildren(...kids);
  if (key !== null) for (const k of container.querySelectorAll<HTMLElement>('[data-key]')) if (k.getAttribute('data-key') === key) { k.focus(); break; }
}

export function mountSend(root: HTMLElement, model: SendModel, hooks: { use(s: SentRoute): void; names(s: SentRoute): string; now?: () => number; /** The Undo button: the toast's Undo flow. */ undo?(): void; /** Something is left to undo (`SendModel.undoOptions`). */ undoable?(): boolean }): SendView {
  const box = root.querySelector<HTMLElement>('[data-t="send"]')!;
  const usedBtn = root.querySelector<HTMLButtonElement>('[data-t="route-used"]')!, usedMenu = root.querySelector<HTMLElement>('[data-t="route-used-menu"]')!;
  const now = hooks.now ?? Date.now;
  let route: RouteSnapshot | null = null, pickerOpen = false;

  const hint = el('p', 'send-hint'); hint.className = 'map-hint2';
  const every = el('button', 'send-every'); every.className = 'map-tgl'; every.setAttribute('role', 'switch');
  const sw = el('span'); sw.className = 'map-sw'; const everyText = el('span'); every.append(sw, everyText);
  const split = el('div'); split.className = 'map-split';
  const go = el('button', 'send-go'), arrow = el('button', 'send-pick', '▾'); arrow.setAttribute('aria-label', 'Choose characters'); arrow.setAttribute('aria-controls', 'send-picker');
  split.append(go, arrow);
  const picker = el('div', 'send-picker'); picker.id = 'send-picker'; picker.hidden = true;
  const err = el('p', 'send-error'); err.className = 'map-hint2'; err.setAttribute('data-warn', '1'); err.setAttribute('role', 'alert'); err.hidden = true;
  const res = el('ul', 'send-result'); res.className = 'map-res'; res.setAttribute('role', 'status'); res.setAttribute('aria-live', 'polite');
  // Undo: the same flow as the toast's Undo button; shown while the model has a send to undo. The board keeps its inline style.
  const undo = el('button', 'send-undo', 'Undo'); undo.className = 'map-btn sm'; undo.style.alignSelf = 'flex-start'; undo.hidden = true;
  // Static tip, last in the panel: the menu path for the same job. Not `hint`: model.hint() rewrites that one.
  const tip = el('p', 'send-tip', 'Right-click a system on the map to route and send without this panel.'); tip.className = 'map-hint2';
  box.append(hint, every, split, picker, err, res, undo, tip);

  function renderPicker(): void {
    picker.hidden = !pickerOpen;
    if (!pickerOpen) return;
    const h = el('div', undefined, 'Send to'); h.className = 'map-sub';
    const chips = el('div'); chips.className = 'map-chips';
    for (const g of model.groups) {
      const c = el('button', 'send-group', g.name); c.className = 'map-chip';
      c.setAttribute('data-key', `group:${g.id}`);
      c.setAttribute('aria-pressed', String(g.characterIds.length > 0 && g.characterIds.every(id => model.ticked.has(id))));
      c.addEventListener('click', () => model.toggleGroup(g.id));
      chips.append(c);
    }
    const list = el('ul'); list.className = 'map-pick';
    for (const ch of model.characters) {
      const li = el('li'), b = el('button', 'send-char');
      b.setAttribute('role', 'checkbox'); b.setAttribute('aria-checked', String(model.ticked.has(ch.id))); b.setAttribute('data-key', `char:${ch.id}`);
      const cb = el('span', undefined, model.ticked.has(ch.id) ? '✓' : ''); cb.className = 'map-cb'; cb.setAttribute('aria-hidden', 'true');
      b.append(cb, el('span', undefined, ch.name));
      b.addEventListener('click', () => model.toggle(ch.id));
      li.append(b); list.append(li);
    }
    const n = el('p', undefined, `${model.ticked.size} of ${model.characters.length} characters.`); n.className = 'map-hint2';
    rebuild(picker, [h, ...(model.groups.length ? [chips] : []), list, n]);
  }

  function render(): void {
    box.hidden = route === null;
    if (route === null) return;
    const avail = model.available && model.characters.length > 0;
    const h = model.hint(route); hint.textContent = h.text; hint.setAttribute('data-warn', h.warn ? '1' : '0');
    const note = model.everyNote(route);
    every.setAttribute('aria-checked', String(model.everyFor(route))); every.setAttribute('aria-disabled', String(note !== null || !model.available || model.everyForced(route)));
    everyText.textContent = note ? `Every jump as a waypoint · ${note}` : 'Every jump as a waypoint';
    go.textContent = model.busy ? 'Sending…' : model.label();
    go.disabled = !avail || model.busy || (model.ticked.size > 0 && !model.canSend(route));
    arrow.disabled = !avail || model.busy;
    arrow.setAttribute('aria-expanded', String(pickerOpen));
    renderPicker();
    err.hidden = model.error === null; err.textContent = model.error ?? '';
    res.replaceChildren(...model.lines.map(l => { const li = el('li', 'send-line', l.text); li.setAttribute('data-kind', l.kind); return li; }));
    undo.hidden = !(hooks.undoable?.() ?? false);
    renderMenu();
  }

  function renderMenu(): void {
    const rows = model.menu();
    usedBtn.hidden = rows.length === 0;
    if (rows.length === 0) { usedMenu.hidden = true; usedBtn.setAttribute('aria-expanded', 'false'); return; }
    rebuild(usedMenu, rows.map(r => {
      const b = el('button', 'route-used-row'); b.setAttribute('data-key', `used:${r.characterId}`);
      b.append(el('span', undefined, r.name), el('small', undefined, `${hooks.names(r.route)} · ${ago(now() - r.route.at)}`));
      b.addEventListener('click', () => { usedMenu.hidden = true; usedBtn.setAttribute('aria-expanded', 'false'); model.setEvery(r.route.hops === 'every'); hooks.use(r.route); });
      return b;
    }));
  }
  // Escape closes what is open and gives the focus back to its button.
  usedMenu.addEventListener('keydown', e => { if (e.key === 'Escape') { usedMenu.hidden = true; usedBtn.setAttribute('aria-expanded', 'false'); usedBtn.focus(); } });
  picker.addEventListener('keydown', e => { if (e.key === 'Escape') { pickerOpen = false; render(); arrow.focus(); } });
  usedBtn.addEventListener('click', () => {
    const open = usedMenu.hidden; usedMenu.hidden = !open; usedBtn.setAttribute('aria-expanded', String(open));
  });

  go.addEventListener('click', () => {
    if (!route) return;
    if (model.ticked.size === 0) { pickerOpen = true; render(); return; }
    void model.send(route);   // synchronously from the click
  });
  undo.addEventListener('click', () => hooks.undo?.());   // synchronously from the click: the Undo call needs its gesture credit
  arrow.addEventListener('click', () => { pickerOpen = !pickerOpen; render(); });
  every.addEventListener('click', () => { if (every.getAttribute('aria-disabled') !== 'true') model.setEvery(!model.every); });
  model.onChange(render);
  void model.refresh();   // the stored routes for the Use route of menu

  return {
    setRoute(r: RouteSnapshot | null): void {
      const changed = JSON.stringify(r?.path) !== JSON.stringify(route?.path);
      const shown = route === null && r !== null;
      route = r;
      if (changed) model.clearResult();
      if (shown) void model.refresh();   // a fresh list of characters and groups whenever a route appears: the click then needs nothing slow
      if (!r) pickerOpen = false;
      render();
    },
  };
}
