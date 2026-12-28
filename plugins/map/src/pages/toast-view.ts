// The result toast (board-route-menu-2026-11-03): the answer to a send from the menu or a shortcut, at the bottom left of the
// stage. One toast at a time; a new one replaces it. Success hides after 12 s, paused while the pointer or the focus is inside; partial results, errors and the Undo chooser stay until closed.
// Glue only: the texts and buttons are logic/sendresult.ts, the actions are the hooks. Names of characters reach the DOM through textContent only. Every button is its own click and runs
// one action, started synchronously in the handler (the host call needs the click's gesture credit).
import { MSG, NONE_ONLINE, offlineChar } from '../app/menuactions.js';
import type { Outcome, SendRequest } from '../app/menuactions.js';
import { sendError } from '../logic/sendflow.js';
import type { UndoButton, UndoOptions, UndoOutcome } from '../logic/sendflow.js';
import { chooserToast, messageToast, routedToast, sentToast, undoneToast } from '../logic/sendresult.js';
import type { ToastIcon, ToastSpec } from '../logic/sendresult.js';

const SVG = 'http://www.w3.org/2000/svg';
export const HIDE_MS = 12_000;

export interface ToastHooks {
  /** Send again / Send to the other n: `MenuController.resend`, one host call. */
  resend(req: SendRequest): void;
  /** The Undo button: `SendModel.undo(bridges, seq)`, called at click time. `seq`: the send the toast shows (none: the newest). */
  undo(seq?: number): Promise<UndoOutcome>;
  /** A chooser button: `SendModel.undoButton(b, bridges)`. */
  undoButton(b: UndoButton, seq?: number): Promise<UndoOutcome>;
  /** What Undo still offers (`SendModel.undoOptions(bridges)`), read again after each chooser button. */
  undoOptions(seq?: number): UndoOptions | null;
  /** Show list: opens the Route panel. */
  showList(): void;
  /** Where the focus goes when the toast is closed with its button. */
  focusBack?(): void;
  timers?: { set(fn: () => void, ms: number): unknown; clear(id: any): void };
}
export interface ToastView {
  /** The outcome of a send, a route, or a one-line message. */
  show(o: Outcome): void;
  /** A one-line toast with no buttons. `failed` (the default) stays until closed; `info` hides like a success. */
  message(text: string, kind?: 'failed' | 'info'): void;
  /** The Undo action of the panel button and of the toast: one `SendModel.undo` call. */
  undo(): void;
  close(): void;
  isOpen(): boolean;
}

export function mountToast(stage: HTMLElement, hooks: ToastHooks): ToastView {
  const d = stage.ownerDocument;
  const timers = hooks.timers ?? { set: (fn: () => void, ms: number) => setTimeout(fn, ms), clear: (id: any) => clearTimeout(id) };
  let root: HTMLElement | null = null, timer: unknown = null, inside = { pointer: false, focus: false };
  let spec: ToastSpec | null = null, expanded = false, chooser: UndoOptions | null = null, reqs: { again: SendRequest | null; rest: SendRequest | null } = { again: null, rest: null };
  /** The Undo number of the send on show (none: a toast of the panel's Undo, which acts on the newest). */
  let seq: number | undefined;

  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
    const e = d.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const icon = (name: ToastIcon | 'x'): SVGSVGElement => {
    const svg = d.createElementNS(SVG, 'svg'), use = d.createElementNS(SVG, 'use');
    svg.setAttribute('class', 'map-ico'); svg.setAttribute('aria-hidden', 'true');
    use.setAttribute('href', `#map-i-${name}`); svg.appendChild(use);
    return svg;
  };

  function disarm(): void { if (timer !== null) { timers.clear(timer); timer = null; } }
  function arm(): void {
    disarm();
    if (!root || !spec || chooser || (spec.kind !== 'ok' && spec.kind !== 'info') || inside.pointer || inside.focus) return;
    timer = timers.set(() => { timer = null; close(); }, HIDE_MS);
  }
  function close(refocus = false): void {
    disarm(); root?.remove(); root = null; spec = null; chooser = null; inside = { pointer: false, focus: false };
    if (refocus) hooks.focusBack?.();
  }

  /** Builds the toast of `spec` and puts it in the stage in place of the one that was there. */
  function draw(): void {
    if (!spec) return;
    const s = spec, active = d.activeElement as HTMLElement | null, key = root && active && root.contains(active) ? active.getAttribute('data-t') : null;
    const t = el('div', 'map-toast');
    t.setAttribute('data-t', 'toast'); t.setAttribute('data-kind', s.kind);
    if (s.kind === 'failed') t.setAttribute('role', 'alert'); else { t.setAttribute('role', 'status'); t.setAttribute('aria-live', 'polite'); }
    const row = el('div', 'map-toast-row'), p = el('p', undefined, s.text);
    if (s.small !== null) p.append(el('small', undefined, s.small));
    const x = el('button', 'map-ib'); x.setAttribute('aria-label', 'Close'); x.setAttribute('data-t', 'toast-close'); x.append(icon('x'));
    x.addEventListener('click', () => close(true));
    row.append(icon(s.icon), p, x);
    t.append(row);
    if (s.lines.length && (expanded || s.expanded)) {
      const ul = el('ul', 'map-res');
      for (const l of s.lines) { const li = el('li', undefined, l.text); li.setAttribute('data-kind', l.kind); ul.append(li); }
      t.append(ul);
    }
    if (s.acts.length) {
      const bar = el('div', 'map-toast-acts');
      s.acts.forEach((a, i) => {
        const b = el('button', 'map-btn sm', a.disabled === null ? a.label : `${a.label} · ${a.disabled}`);
        b.setAttribute('data-t', `toast-${a.id}`);
        if (a.id === 'details') b.setAttribute('aria-expanded', String(expanded || s.expanded));
        if (a.disabled !== null) b.setAttribute('aria-disabled', 'true');
        b.addEventListener('click', () => press(a.id, i, a.disabled !== null));
        bar.append(b);
      });
      t.append(bar);
    }
    t.addEventListener('mouseenter', () => { inside.pointer = true; disarm(); });
    t.addEventListener('mouseleave', () => { inside.pointer = false; arm(); });
    t.addEventListener('focusin', () => { inside.focus = true; disarm(); });
    t.addEventListener('focusout', () => { inside.focus = false; arm(); });
    root?.remove();
    root = t; stage.append(t);
    if (key !== null) for (const k of t.querySelectorAll<HTMLElement>('[data-t]')) if (k.getAttribute('data-t') === key) { k.focus(); break; }
    arm();
  }

  function present(next: ToastSpec, over: { chooser?: UndoOptions | null; again?: SendRequest | null; rest?: SendRequest | null; seq?: number } = {}): void {
    disarm();
    seq = over.seq;
    spec = next; expanded = false; chooser = over.chooser ?? null; reqs = { again: over.again ?? null, rest: over.rest ?? null };
    inside = { pointer: false, focus: false };
    draw();
  }

  function press(id: string, i: number, disabled: boolean): void {
    if (disabled) return;   // a disabled chooser button shows its reason and makes no call
    if (id === 'details') { expanded = !expanded; draw(); }
    else if (id === 'again' && reqs.again) hooks.resend(reqs.again);
    else if (id === 'rest' && reqs.rest) hooks.resend(reqs.rest);
    else if (id === 'show') hooks.showList();
    else if (id === 'undo') undoShown();
    else if (id === 'back' && chooser) { const b = chooser.buttons[i]; if (b) afterUndo(hooks.undoButton(b, seq), true); }
  }

  function showChooser(o: UndoOptions, tooLong = false): void { present(chooserToast(o, tooLong), { chooser: o, seq }); }
  /** What the toast shows once an Undo call has answered. */
  function afterUndo(p: Promise<UndoOutcome>, fromChooser = false): void {
    void p.then(o => {
      if (o.kind === 'chooser') { showChooser(o.options); return; }
      if (o.kind === 'offline') {   // nothing was sent: say who is offline; other routes that can still go back stay on offer
        const more = hooks.undoOptions(seq);
        if (more?.buttons.some(b => b.disabled === null)) showChooser(more); else present(messageToast(o.names.length === 1 ? offlineChar(o.names[0]) : NONE_ONLINE));
        return;
      }
      if (o.kind === 'none') { const left = hooks.undoOptions(seq); if (left) showChooser(left); else close(); return; }
      if (o.count === 0 && o.result.skipped === 'busy' && fromChooser) return;   // a chooser button while another send is in flight: keep the chooser and its seq guard
      if (o.count === 0) { present(messageToast(o.result.skipped === 'busy' ? MSG.busy : o.result.error ?? sendError(undefined, 'menu'), o.result.skipped === 'busy' ? 'info' : 'failed')); return; }
      const long = o.result.tooLong === true;
      const left = hooks.undoOptions(seq);   // some characters may still have a route to go back to: read it again
      if (o.left?.length && !left?.buttons.some(b => b.disabled === null)) present(undoneToast(o.count, o.left, long));   // a partial Undo says who was left out; offline-only routes are not offered again
      else if (left) showChooser(left, long); else present(undoneToast(o.count, undefined, long));
    });
  }
  /** The toast's own Undo button: it undoes the send the toast shows. */
  function undoShown(): void { afterUndo(hooks.undo(seq)); }
  /** The panel Undo: not tied to the send the toast shows (a later panel send moved on), so no seq; the chooser it opens carries none. */
  function undo(): void { seq = undefined; afterUndo(hooks.undo()); }

  return {
    show(o: Outcome): void {
      if (o.kind === 'message') present(messageToast(o.text, o.text === MSG.busy ? 'info' : 'failed'));
      else if (o.kind === 'routed') present(routedToast(o));
      else present(sentToast(o), { again: o.again, rest: o.rest, seq: o.seq ?? undefined });
    },
    message(text: string, kind: 'failed' | 'info' = 'failed'): void { present(messageToast(text, kind)); },
    undo,
    close: () => close(),
    isOpen: () => root !== null,
  };
}
