// Settings > Hotkeys and thumbnails: app behaviour, the hotkey path, the host-wide and plugin hotkeys with their
// states, the extra window classes and the saved thumbnail spots. The page clones the templates `hk-*` (board fragments of
// desktop-host-settings-hotkeys.html) and binds `os.get`, `hotkeys.list` and `overlays.saved` with their push events. It keeps no setting of its
// own: every click is a call and the page draws what the host says. "Change" and the thumbnail host defaults have no backend and stay `hidden`.
import { call, on } from './bridge.js';
import { $, tpl } from './dom.js';
import { press, pressArmed, setColor, setLabel } from './common.js';
import { classRefusal, MAX_EXTRA_CLASSES } from './windowclasses.gen.js';
import type { HostCalls, HotkeyRow, HotkeysView, OsView, SavedLayoutView } from '../shared/hostui';
import type { PageContext, PageHandle } from './settings.js';
import { place } from './inplace.js';

/** The drawn slabs: the two pairs of the wide board (a pair may have one slab) and the ones below. */
type Slabs = { top: HTMLElement[]; mid: HTMLElement[]; rest: HTMLElement[] };

const DONE_MS = 3000; // the "Reset" tag stays for 3 s
const ERR_PATTERN = 'Use letters, digits, dot, dash or underscore, at most 64.';
const ERR_EVE = 'EVE\'s own window classes are always recognised.';
const ERR_LIMIT = `At most ${MAX_EXTRA_CLASSES} extra classes.`;
const ERR_SAVE = 'The window classes could not be saved. Try again.';
const ERR_RESET = 'The saved spots could not be reset. Try again.';
const ERR_PORTAL = 'The system settings did not open. Try again.';
const AUTO_TEXT = 'Auto grabs each hotkey directly and puts one on the desktop portal only when its grab fails to register. A hotkey that registers but never fires is not detected: choose Portal to fix it, and every hotkey goes through the portal.';
const PORTAL_TEXT = 'Every hotkey goes through the desktop portal. Use this when a hotkey registers but never fires; Auto cannot detect that.';
const START_HIDDEN_SUB = 'Starts without a main window; open it from the tray or by starting EVE-Cyno again';
const NO_TRAY = 'No tray on this desktop (no StatusNotifierItem host): the icon is invisible, so closing hides EVE-Cyno. Start EVE-Cyno again to bring it back.';
const HOLD = 'width:26px;height:26px'; // the expand control's inline looks, from the boards (expanded, collapsed, nothing saved)
const HOLD_OFF = 'width:26px;height:26px;opacity:.4';

/** Replaces the label that leads `el` (a text node before its element children, as the board draws `.ov` and `.cls`), keeping the order. */
function setLead(el: Element, s: string): void {
  const first = el.firstChild;
  if (first && first.nodeType === Node.TEXT_NODE) first.textContent = s; else el.prepend(document.createTextNode(s));
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export function mountHotkeysPage(page: HTMLElement, ctx: PageContext): PageHandle {
  let gone = false;
  let os: OsView | null = null;
  let hk: HotkeysView | null = null; // null: no hotkeys on this system
  let saved: SavedLayoutView[] = [];
  let draft = ''; // the window class field
  let classErr = '';
  const expanded = new Set<string>();
  let confirm: { pluginId: string; key?: string; at: number } | null = null; // `at`: when it opened (the Reset button's arming; a redraw keeps it)
  let resetErr = ''; // the line for a reset the host refused (a write failure), until the next reset action
  let resetErrPlugin = ''; // the plugin whose reset the host refused
  let triggerErr = ''; // the `data-focus` of the "Set trigger in system settings" the portal refused, until the next press of one
  const done = new Map<string, ReturnType<typeof setTimeout>>(); // plugin id -> the timer that ends its "Reset" tag
  let nodes: HTMLElement[] = [];
  let slabs: Slabs | null = null;

  const refreshOs = (): Promise<void> => call('os.get', {}).then(v => { if (!gone) { os = v; render(); } }).catch(() => {});
  const refreshHk = (): Promise<void> => call('hotkeys.list', {}).then(v => { if (!gone) { hk = v; render(); } }, e => { if (!gone && (e as { code?: string })?.code === 'unavailable') { hk = null; render(); } });
  const refreshSaved = (): Promise<void> => call('overlays.saved', {}).then(v => { if (!gone) { saved = v; render(); } }).catch(() => {});

  /** Sends the patch and draws what the host says; answers the error code of a refusal (null: saved). */
  const setOs = (p: HostCalls['os.set']['params']): Promise<string | null> =>
    call('os.set', p).then(() => null, e => String((e as { code?: string })?.code ?? 'internal')).then(code => { void refreshOs(); void refreshHk(); return code; });

  // ---- App behaviour -----------------------------------------------------------------------------------------------------

  function toggle(row: HTMLElement, label: string, on: boolean, flip: () => void): void {
    const tog = $(row, '.tog');
    tog.classList.toggle('on', on);
    tog.setAttribute('aria-label', label);
    tog.setAttribute('aria-checked', String(on));
    tog.dataset.focus = `tog-${label}`;
    press(tog, flip);
    tog.setAttribute('role', 'checkbox'); // `press` sets role=button
  }

  function behaviourSlab(o: OsView): HTMLElement {
    const slab = $(tpl('hk-behaviour'), '.slab');
    const [close, start] = [...slab.querySelectorAll<HTMLElement>(':scope > .hr')];
    toggle(close, 'Close to tray', o.closeToTray, () => { void setOs({ closeToTray: !o.closeToTray }); });
    toggle(start, 'Start hidden', o.startHidden, () => { void setOs({ startHidden: !o.startHidden }); });
    setLabel($(start, '.sub'), START_HIDDEN_SUB);
    if (o.trayVisible === false && o.closeToTray) {
      const warn = $(tpl('hk-no-tray'), '.stl');
      setLabel(warn, NO_TRAY);
      $(close, '.gr').append(warn);
    }
    return slab;
  }

  // ---- Hotkey path (Linux only) -------------------------------------------------------------------------------------------

  function pathSlab(o: OsView, v: HotkeysView | null): HTMLElement {
    const slab = $(tpl('hk-path'), '.slab');
    const portal = o.hotkeyPath === 'portal';
    const [auto, por] = [...slab.querySelectorAll<HTMLElement>('.seg2 > span')];
    for (const [el, id] of [[auto, 'auto'], [por, 'portal']] as const) {
      const lit = id === 'portal' ? portal : !portal && o.hotkeyPath === 'auto';
      el.classList.toggle('on', lit);
      el.dataset.path = id;
      el.dataset.focus = `path-${id}`;
      el.setAttribute('aria-pressed', String(el.classList.contains('on')));
      press(el, () => { void setOs({ hotkeyPath: id }); });
    }
    const [text, now] = [...slab.querySelectorAll<HTMLElement>(':scope > .hr .gr')];
    text.textContent = portal ? PORTAL_TEXT : AUTO_TEXT;
    if (v) now.textContent = portal ? `Now: ${plural(v.portal, 'hotkey', 'hotkeys')} on the portal, of at most ${v.portalMax}.` : `Now: ${plural(v.direct, 'hotkey', 'hotkeys')} grabbed directly, ${v.portal} on the portal.`;
    else now.parentElement!.remove();
    return slab;
  }

  // ---- Hotkey rows -----------------------------------------------------------------------------------------------------------------

  /** The line for a chord that another binding holds. Two bindings of one plugin on the same chord name the other binding, not the plugin itself. */
  function holder(r: HotkeyRow, v: HotkeysView): string {
    const by = r.takenBy ?? 'Another plugin';
    if (r.pluginId === null || by !== r.plugin) return by;
    const chord = r.keys.join('+');
    const other = v.rows.find(x => x !== r && x.pluginId === r.pluginId && x.keys.join('+') === chord && x.state !== 'taken') ?? v.rows.find(x => x !== r && x.pluginId === r.pluginId && x.keys.join('+') === chord);
    return other ? other.label || other.id : by;
  }

  function rowEl(r: HotkeyRow, v: HotkeysView): HTMLElement {
    const bad = r.state === 'no_key' || r.state === 'invalid' || r.state === 'portal_limit' || r.state === 'portal_failed';
    const id = r.state === 'working' ? 'hk-row' : bad ? 'hk-row-bad' : r.state === 'portal_unassigned' ? 'hk-row-portal' : 'hk-row-warn';
    const row = $(tpl(id), '.hr');
    row.dataset.state = r.state;
    $(row, '.gr b').textContent = r.label || r.id;
    const sub = row.querySelector<HTMLElement>('.gr .sub');
    if (sub) { if (r.pluginId === null) sub.textContent = 'Command palette'; else sub.remove(); }
    const line = row.querySelector<HTMLElement>('.gr .stl');
    if (line) {
      if (r.state === 'taken') setLabel(line, `${holder(r, v)} already uses it.`);
      else if (r.state === 'no_key') setLabel(line, `The system refused it: this keyboard has no ${r.missingKey ?? 'such key'}.`);
      else if (r.state === 'invalid') setLabel(line, 'The system refused it: not a valid chord.');
      else if (r.state === 'portal_limit') setLabel(line, `Over the portal limit: ${v.portalMax} hotkeys are on the portal already. Free one, or change this one.`);
      else if (r.state === 'portal_failed') setLabel(line, 'The system refused it: the desktop portal did not take it.');
    }
    const keys = $(row, '.kbdrow');
    const kbd = $(keys, '.kbd');
    keys.replaceChildren(...r.keys.map(k => { const c = kbd.cloneNode(false) as HTMLElement; c.textContent = k; return c; }));
    $(row, ':scope > .btn').hidden = true; // Change has no backend
    if (r.state === 'portal_unassigned') {
      const trigger = $(row, '.gr .btn');
      trigger.hidden = !os?.portalConfigure; // only when cynod can open the portal's dialog
      const key = `trigger-${r.pluginId}-${r.id}`;
      trigger.dataset.focus = key;
      press(trigger, () => {
        triggerErr = '';
        void call('hotkeys.configurePortal', {}).then(() => {}, () => { triggerErr = key; }).then(() => { if (!gone) render(); });
      });
      if (triggerErr === key && !trigger.hidden) { const err = $(tpl('hk-err'), '.err'); setLabel(err, ERR_PORTAL); trigger.parentElement!.after(err); }
    }
    return row;
  }

  function hostSlab(v: HotkeysView): HTMLElement {
    const slab = $(tpl('hk-host'), '.slab');
    slab.append(...v.rows.filter(r => r.pluginId === null).map(r => rowEl(r, v)));
    return slab;
  }

  function pluginSlabs(v: HotkeysView): HTMLElement[] {
    const ids: string[] = [];
    for (const r of v.rows) if (r.pluginId !== null && !ids.includes(r.pluginId)) ids.push(r.pluginId);
    return ids.map(id => {
      const mine = v.rows.filter(r => r.pluginId === id);
      const slab = $(tpl('hk-plugin'), '.slab');
      slab.dataset.plugin = id;
      setColor(slab, mine[0].colorClass ?? 'c-fit');
      const h4 = $(slab, 'h4');
      setLabel($(h4, '.pn2'), mine[0].plugin);
      h4.lastChild?.remove(); // " · drawn by EVE-Cyno from the plugin schema": the rows come from the plugin's own registration
      slab.append(...mine.map(r => rowEl(r, v)));
      return slab;
    });
  }

  // ---- Extra window classes ----------------------------------------------------------------------------------------------

  function addClass(o: OsView): void {
    const v = draft.trim();
    if (v === '') return;
    if (o.extraWindowClasses.includes(v)) { draft = ''; classErr = ''; render(); return; }
    const why = classRefusal(o.extraWindowClasses, v);
    if (why !== null) { classErr = why === 'pattern' ? ERR_PATTERN : why === 'eve' ? ERR_EVE : ERR_LIMIT; render(); return; }
    void setOs({ extraWindowClasses: [...o.extraWindowClasses, v] }).then(code => {
      if (code === null) { draft = ''; classErr = ''; } else classErr = code === 'bad_params' ? ERR_PATTERN : ERR_SAVE;
      render();
    });
  }

  function classesSlab(o: OsView): HTMLElement {
    const slab = $(tpl('hk-classes'), '.slab');
    const field = $(slab, '.inp');
    const placeholder = 'Window class, for example eve-singularity'; // steam_app_8500 is always recognised and refused as an extra (divergence.md)
    field.textContent = '';
    const input = document.createElement('input');
    input.setAttribute('data-repo-only', 'true');
    input.style.cssText = 'flex:1;min-width:0;background:none;border:0;outline:0;color:inherit;font:inherit;padding:0';
    input.placeholder = placeholder;
    input.value = draft;
    input.maxLength = 80;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('aria-label', 'Window class');
    input.dataset.focus = 'class-input';
    input.addEventListener('input', () => {
      draft = input.value;
      if (classErr !== '') { classErr = ''; slab.querySelector('.err')?.remove(); }
    });
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addClass(o); } });
    field.append(input);
    field.style.flex = '1';
    const add = $(slab, '.btn.g');
    add.dataset.focus = 'class-add';
    press(add, () => addClass(o));
    const bar = field.parentElement!;
    if (classErr !== '') {
      const err = $(tpl('hk-err'), '.err');
      setLabel(err, classErr);
      bar.after(err);
    }
    if (o.extraWindowClasses.length === 0) slab.append(tpl('hk-classes-none'));
    for (const c of o.extraWindowClasses) {
      const row = $(tpl('hk-class'), '.cls');
      setLead(row, c);
      const rm = $(row, '.ib');
      rm.dataset.focus = `class-rm-${c}`;
      rm.setAttribute('aria-label', `Remove ${c}`);
      press(rm, () => { void setOs({ extraWindowClasses: o.extraWindowClasses.filter(x => x !== c) }); });
      slab.append(row);
    }
    return slab;
  }

  // ---- Thumbnails ----------------------------------------------------------------------------------------------

  function resetDone(pluginId: string): void {
    clearTimeout(done.get(pluginId));
    done.set(pluginId, setTimeout(() => { done.delete(pluginId); if (!gone) render(); }, DONE_MS));
  }

  function doReset(p: { pluginId: string; key?: string }): void {
    confirm = null;
    resetErr = '';
    // Whatever the answer, the list is read again: a `not_found` means the row was stale, `internal` that nothing was forgotten.
    void call('overlays.reset', p.key === undefined ? { pluginId: p.pluginId } : p).then(() => { resetDone(p.pluginId); }, e => {
      if ((e as { code?: string })?.code !== 'not_found') { resetErr = ERR_RESET; resetErrPlugin = p.pluginId; }
    }).then(() => refreshSaved());
    render();
  }

  function confirmRow(p: SavedLayoutView, shownAt: number, key?: string): HTMLElement {
    const c = $(tpl('hk-cfm'), '.cfm-in');
    const [cancel, ok] = [...c.querySelectorAll<HTMLElement>(':scope > .btn')];
    if (key === undefined) {
      const n = $(c, '.gr');
      const extra = document.createElement('span');
      extra.style.color = 'var(--c-fg-dim)';
      extra.textContent = `All ${p.items.length} thumbnails of ${p.name}.`;
      n.append(' ', extra);
      setLabel(ok, 'Reset all');
    }
    cancel.dataset.focus = 'cfm-cancel';
    ok.dataset.focus = 'cfm-ok';
    press(cancel, () => { confirm = null; render(); });
    pressArmed(ok, () => doReset({ pluginId: p.pluginId, ...(key === undefined ? {} : { key }) }), shownAt);
    return c;
  }

  function thumbRows(p: SavedLayoutView): HTMLElement[] {
    const open = expanded.has(p.pluginId) && p.items.length > 0;
    const row = $(tpl('hk-thumb-plugin'), '.hr');
    row.dataset.plugin = p.pluginId;
    const pn = $(row, '.pn2');
    setColor(pn, p.colorClass);
    setLabel(pn, p.name);
    const num = $(row, '.num');
    const empty = p.items.length === 0;
    num.textContent = empty ? 'Nothing saved' : `${p.items.length} saved`;
    if (done.has(p.pluginId)) { // the board's "reset done" state
      const d = tpl('hk-done');
      num.replaceWith($(d, '.tag.ok'), $(d, '.sub'));
    }
    const all = $(row, '.btn');
    setLabel(all, `Reset all thumbnails of ${p.name}`);
    all.classList.toggle('dis', empty);
    if (empty) all.setAttribute('aria-disabled', 'true');
    else { all.dataset.focus = `reset-all-${p.pluginId}`; press(all, () => { confirm = { pluginId: p.pluginId, at: performance.now() }; resetErr = ''; render(); }); }
    const ctl = $(row, '.ib');
    ctl.setAttribute('style', empty ? HOLD_OFF : HOLD);
    ctl.title = open ? 'Collapse' : 'Expand';
    $(ctl, 'svg').style.transform = open ? 'rotate(180deg)' : '';
    ctl.setAttribute('aria-expanded', String(open));
    if (!empty) { ctl.dataset.focus = `expand-${p.pluginId}`; press(ctl, () => { if (open) expanded.delete(p.pluginId); else expanded.add(p.pluginId); if (open && confirm?.pluginId === p.pluginId && confirm.key !== undefined) confirm = null; render(); }); }
    const out: HTMLElement[] = [row];
    if (confirm && confirm.pluginId === p.pluginId && confirm.key === undefined && !empty) { all.classList.add('g'); row.style.borderBottom = '0'; out.push(confirmRow(p, confirm.at)); } // the board's "confirm all" state: the pressed button is lit, the row stays as it is
    if (resetErr !== '' && resetErrPlugin === p.pluginId) { const err = $(tpl('hk-err'), '.err'); setLabel(err, resetErr); out.push(err); }
    if (open) {
      for (const it of p.items) {
        const ov = $(tpl('hk-ov'), '.ov');
        ov.dataset.key = it.key;
        setLead(ov, it.label);
        $(ov, '.num').textContent = `${it.width} x ${it.height} at ${it.x}, ${it.y}`;
        const reset = $(ov, '.btn');
        reset.dataset.focus = `reset-${p.pluginId}-${it.key}`;
        press(reset, () => { confirm = { pluginId: p.pluginId, key: it.key, at: performance.now() }; resetErr = ''; render(); });
        out.push(ov);
        if (confirm && confirm.pluginId === p.pluginId && confirm.key === it.key) { reset.classList.add('g'); ov.style.paddingLeft = '0'; out.push(confirmRow(p, confirm.at, it.key)); } // the board's "confirm one" state
      }
    }
    return out;
  }

  function thumbsSlab(): HTMLElement {
    const slab = $(tpl('hk-thumbs'), '.slab');
    for (const p of saved) slab.append(...thumbRows(p));
    return slab;
  }

  // ---- The page ---------------------------------------------------------------------------------------------------------------------------------

  /** Puts the slabs on the page in the width's order: the wide board has two pairs side by side, the narrow one has every slab under the other. Slabs already on the page stay the same nodes. */
  function arrange(): void {
    if (!slabs) return;
    const next: HTMLElement[] = [];
    const under = (list: HTMLElement[]): void => { for (const el of list) { place(page, el); next.push(el); } };
    const pair = (id: string, list: HTMLElement[]): void => {
      const row = $(tpl(id), '.g2c');
      under([row]); // on the page first, so that its slabs move inside one tree
      for (const el of list) place(row, el);
    };
    const { top, mid, rest } = slabs;
    if (ctx.narrow()) under([...top, ...mid]);
    else { pair('hk-page-top', top); if (mid.length > 1) pair('hk-page-mid', mid); else under(mid); }
    under(rest);
    for (const n of nodes) if (n.parentNode === page && !next.includes(n)) n.remove(); // a slab that went into a pair is still on the page
    nodes = next;
  }

  function render(): void {
    const o = os;
    if (!o || gone) return;
    const a = document.activeElement;
    const held = a instanceof HTMLElement && page.contains(a) ? a.dataset.focus ?? null : null;
    const sel = a instanceof HTMLInputElement ? [a.selectionStart, a.selectionEnd] as const : null;
    const hotkeys = o.platform === 'linux' || o.platform === 'win32';
    const behaviour = behaviourSlab(o);
    const path = o.platform === 'linux' ? pathSlab(o, hk) : null;
    const host = hotkeys && hk ? hostSlab(hk) : null;
    const defaults = $(tpl('hk-defaults'), '.slab');
    defaults.hidden = true; // no backend: the multi-client plugin owns these (divergence.md)
    const plugins = hotkeys && hk ? pluginSlabs(hk) : [];
    slabs = { top: path ? [behaviour, path] : [behaviour], mid: host ? [host, defaults] : [defaults], rest: [...plugins, classesSlab(o), thumbsSlab()] };
    arrange();
    if (held !== null) {
      const el = page.querySelector<HTMLElement>(`[data-focus="${CSS.escape(held)}"]`);
      el?.focus({ preventScroll: true });
      if (el instanceof HTMLInputElement && sel && sel[0] !== null && sel[1] !== null) el.setSelectionRange(sel[0], sel[1]);
    }
  }

  // Escape closes an open Reset or Reset all confirm at once, as Cancel does and as the other pages' confirms do, and puts the focus back on the
  // button that opened it (behaviour only).
  const escape = (e: KeyboardEvent): void => {
    if (!confirm || e.key !== 'Escape') return;
    e.preventDefault();
    const { pluginId, key } = confirm;
    confirm = null;
    render();
    page.querySelector<HTMLElement>(`[data-focus="${CSS.escape(key === undefined ? `reset-all-${pluginId}` : `reset-${pluginId}-${key}`)}"]`)?.focus({ preventScroll: true });
  };
  document.addEventListener('keydown', escape);

  const offs = [
    on('os.changed', v => { if (!gone) { os = v; render(); } }),
    on('hotkeys.changed', v => { if (!gone) { hk = v; render(); } }),
    on('overlays.changed', v => { if (!gone) { saved = v; render(); } }),
  ];
  void Promise.all([refreshHk(), refreshSaved()]).then(() => refreshOs());

  return {
    relayout: arrange,
    destroy(): void {
      gone = true;
      for (const f of offs) f();
      document.removeEventListener('keydown', escape);
      for (const t of done.values()) clearTimeout(t);
      done.clear();
    },
  };
}
