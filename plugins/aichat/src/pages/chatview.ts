// The chat view: draws what MainApp holds into #ac-root and passes the user's clicks and keys on to it. The markup, classes, hooks, states and texts are the
// design board's (design/plugin-aichat-html-2026-10-30b.html); test/design.test.ts holds this file to it. Everything is built with createElement,
// createElementNS, createTextNode and textContent: no markup is ever parsed from a string, and model text is always set as text.
import type { MainApp, VItem } from '../app/app.js';
import { buildflags } from '../buildflags.js';
import { LOOP } from '../logic/toolloop.js';
import { parseMarkdown } from '../logic/markdown.js';
import { cleanLine } from '../logic/sanitize.js';
import { answerMarkdown, copiedNote, exportMarkdown } from '../logic/exportmd.js';
import {
  LEGAL, NOTICES_ABOVE, REASON_LINE, W, citeLabel, clearOk, clearQuestion, countText, deleteLabel, fullTime, histNext, isoTime, listTime, modelOption, modelTitle, moreSteps, nextStep,
  noticeText, openLabel,
} from '../logic/words.js';
import type { Fault } from '../app/app.js';

// What this file writes. The design test reads these three lists; `h` refuses anything outside them in the build the tests run. The shipped build
// (buildflags.strictBoards off) logs the name once and draws it (offBoard).
const HOOKS = [
  'chat-empty', 'cite', 'cite-license', 'cite-name', 'cite-url', 'composer', 'conv', 'conv-clear', 'conv-clear-cancel', 'conv-clear-confirm', 'conv-clear-ok', 'conv-count',
  'conv-delete', 'conv-delete-cancel', 'conv-delete-confirm', 'conv-delete-ok', 'conv-empty', 'conv-export', 'conv-limit-note', 'conv-list', 'conv-new', 'conv-open', 'conv-pane', 'conv-time',
  'conv-title', 'conv-toggle', 'err', 'err-message', 'err-next', 'err-retry', 'export', 'export-answers', 'export-close', 'export-note', 'export-steps', 'hist-error', 'hist-error-message', 'hist-error-next', 'hist-open', 'hist-retry', 'input', 'input-hint',
  'list-back', 'live-status', 'msg', 'msg-copy', 'msg-copy-steps', 'msg-noanswer', 'msg-stopped', 'msg-text', 'msg-writing', 'msgs', 'no-data-warning', 'no-models', 'no-provider', 'notice',
  'pick-model', 'pick-provider', 'picker', 'providers-refresh', 'send', 'step', 'step-reason', 'step-status', 'step-tool', 'steps', 'steps-more', 'stop',
];
const CLASSES = [
  'ac-app', 'ac-badge', 'ac-bar', 'ac-btn', 'ac-btn-t', 'ac-caret', 'ac-cite', 'ac-cite-h', 'ac-cite-license', 'ac-cite-name', 'ac-cite-url', 'ac-cites', 'ac-code', 'ac-composer',
  'ac-composer-row', 'ac-confirm', 'ac-conv', 'ac-conv-open', 'ac-conv-time', 'ac-conv-title', 'ac-convs', 'ac-count', 'ac-danger', 'ac-empty', 'ac-err', 'ac-err-body', 'ac-err-msg',
  'ac-err-next', 'ac-export', 'ac-foot', 'ac-hint', 'ac-histerr', 'ac-ic', 'ac-ic-n', 'ac-ico', 'ac-input', 'ac-legal', 'ac-main', 'ac-msg', 'ac-msgs', 'ac-narrow', 'ac-notice', 'ac-pick', 'ac-pre', 'ac-pri',
  'ac-sel', 'ac-side', 'ac-side-empty', 'ac-side-h', 'ac-side-note', 'ac-sm', 'ac-sr', 'ac-step', 'ac-step-h', 'ac-step-reason', 'ac-step-status', 'ac-step-tool', 'ac-steps', 'ac-text',
  'ac-warnchip', 'ac-writing',
];
const STATES = ['confirm', 'copied', 'current', 'disabled', 'done', 'error', 'failed', 'info', 'interrupted', 'no_tools', 'notrun', 'ok', 'quota', 'ready', 'stopped', 'streaming', 'warn'];
const hookSet = new Set(HOOKS), classSet = new Set(CLASSES), stateSet = new Set(STATES);
const logged = new Set<string>();
function offBoard(message: string): void {
  if (buildflags.strictBoards) throw new Error(message);
  if (logged.has(message)) return;
  logged.add(message);
  console.warn(`aichat: ${message}`);
}

const SVG = 'http://www.w3.org/2000/svg';
const FOLD_AFTER = 4; // the first 4 steps and every failed step show; the rest fold
const NEAR_BOTTOM = 24;

type Kid = Node | string | null | undefined | false;
type Attrs = { cls?: string; t?: string; state?: string } & { [name: string]: string | undefined };

/** One element. `cls` is the class list, `t` the data-t hook, `state` the data-state; every other key is an attribute as it is written. */
function h(doc: Document, tag: string, a: Attrs, ...kids: Kid[]): HTMLElement {
  const el = doc.createElement(tag);
  for (const [k, v] of Object.entries(a)) {
    if (v === undefined) continue;
    if (k === 'cls') {
      for (const c of v.split(' ')) if (!classSet.has(c)) offBoard(`class ${c} is not on the board`);
      el.setAttribute('class', v);
    } else if (k === 't') {
      if (!hookSet.has(v)) offBoard(`hook ${v} is not on the board`);
      el.setAttribute('data-t', v);
    } else if (k === 'state') {
      if (!stateSet.has(v)) offBoard(`state ${v} is not on the board`);
      el.setAttribute('data-state', v);
    } else el.setAttribute(k, v);
  }
  add(doc, el, kids);
  return el;
}
function add(doc: Document, el: Node, kids: Kid[]): void {
  for (const k of kids) if (k !== null && k !== undefined && k !== false) el.appendChild(typeof k === 'string' ? doc.createTextNode(k) : k);
}
function icon(doc: Document, name: string): Element {
  const svg = doc.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'ac-ico');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = doc.createElementNS(SVG, 'use');
  use.setAttribute('href', `#ac-i-${name}`);
  svg.appendChild(use);
  return svg;
}
function within<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e: unknown) => { clearTimeout(t); reject(e); });
  });
}
/** Makes `parent` hold exactly `desired`, in order, touching only what differs (a node that stays keeps its focus, and is never detached: a re-attached node replays its CSS animations). */
function sync(parent: Node, desired: Node[]): void {
  const keep = new Set<Node>(desired);
  for (const c of [...parent.childNodes]) if (!keep.has(c)) parent.removeChild(c); // first, so a node that stays is not pushed out of its place by one that leaves
  for (let i = 0; i < desired.length; i++) {
    const cur = parent.childNodes[i];
    if (cur !== desired[i]) parent.insertBefore(desired[i], cur ?? null);
  }
}

export type ViewOptions = {
  doc?: Document;
  win?: Pick<Window, 'addEventListener'>;
  nav?: { clipboard?: { writeText(text: string): Promise<void> } };
  /** How long Copied or Press Ctrl+C shows on the button: 2 s. */
  copyMs?: number;
  /** How long the clipboard API may take before the fallback runs: 1 s (a page that has no focus can leave the promise pending). */
  clipboardMs?: number;
  now?: () => number;
  /** Runs `cb` before the next paint (requestAnimationFrame; a 16 ms timer where the page has none). Streamed text is redrawn at most once per call. */
  raf?: (cb: () => void) => void;
};

type CopyKey = VItem | 'export-answers' | 'export-steps';
type CopyHook = 'msg-copy' | 'msg-copy-steps' | 'export-answers' | 'export-steps';
type CopyEntry = { state: 'copied' | 'failed'; timer: ReturnType<typeof setTimeout>; ta: HTMLElement | null; note?: string };
type Cached = { el: HTMLElement; slots: Map<string, { sig: string; nodes: Node[] }> };

export class ChatView {
  private doc: Document;
  private now: () => number;
  private copyMs: number;
  private appEl: HTMLElement;
  private side: HTMLElement;
  private main: HTMLElement;
  private bar: HTMLElement;
  private pickerEl: HTMLElement | null = null;
  private msgs: HTMLElement;
  private composer: HTMLElement;
  private input: HTMLTextAreaElement;
  private hint: HTMLElement;
  private row: HTMLElement;
  private sendBtn: HTMLButtonElement;
  private stopBtn: HTMLButtonElement;
  private statusEl: HTMLElement;
  /** The disclaimer footer: the last child of the root, always. */
  private legal: HTMLElement;
  private banner: HTMLElement | null = null;
  private sigs: Record<string, string> = {};
  private articles = new Map<VItem, Cached>();
  private pane: 'chat' | 'list' = 'chat';
  private confirmDelete: string | null = null;
  private confirmClear = false;
  private expanded = new Set<VItem>();
  /** The steps list of an item and its drawn step nodes by tool index: a node stays while its tool, state, reason and sources are unchanged, so the entrance of .ac-step plays once per step. */
  private stepNodes = new WeakMap<VItem, { ul: HTMLElement; lis: Map<number, { sig: string; li: HTMLElement }> }>();
  /** Copy state per key (an item, or one of the export strip's buttons) and per button hook. */
  private copies = new Map<CopyKey, Map<CopyHook, CopyEntry>>();
  /** Items that were already finished when first drawn (an opened conversation): their steps and foot are drawn without the entrance, as Intel skips its first draw. */
  private quiet = new WeakSet<VItem>();
  private copyBtns = new WeakMap<VItem, Map<CopyHook, HTMLElement>>();
  /** Copies whose clipboard-API fallback is still running: a second click on the same button is ignored. */
  private copying = new Map<CopyKey, Set<CopyHook>>();
  /** The bar's Export strip: open or not, for which conversation, and the element on the board when it is. */
  private exportOpen = false;
  private exportFor: string | null = null;
  private exportEl: HTMLElement | null = null;
  private atBottom = true;
  private forceBottom = false;
  private raf: (cb: () => void) => void;
  /** The text a streaming item shows now. It catches up with the item once per frame, so a long answer is not parsed again for every delta. */
  private shown = new Map<VItem, string>();
  private framePending = false;

  constructor(private root: HTMLElement, private app: MainApp, private opts: ViewOptions = {}) {
    const doc = this.doc = opts.doc ?? document;
    this.now = opts.now ?? Date.now;
    this.copyMs = opts.copyMs ?? 2000;
    this.raf = opts.raf ?? ((cb) => { const f = (globalThis as { requestAnimationFrame?: (cb: () => void) => number }).requestAnimationFrame; if (typeof f === 'function') f.call(globalThis, cb); else setTimeout(cb, 16); });

    this.appEl = h(doc, 'div', { cls: 'ac-app', 'data-view': 'chat' });
    this.side = h(doc, 'aside', { cls: 'ac-side', t: 'conv-pane' });
    this.main = h(doc, 'main', { cls: 'ac-main' });
    this.bar = h(doc, 'header', { cls: 'ac-bar' });
    this.msgs = h(doc, 'section', { cls: 'ac-msgs', t: 'msgs', role: 'log', 'aria-label': W.conversation, 'aria-live': 'off' });
    this.msgs.addEventListener('scroll', () => { const m = this.msgs; this.atBottom = m.scrollHeight - m.scrollTop - m.clientHeight <= NEAR_BOTTOM; });

    this.input = h(doc, 'textarea', { cls: 'ac-input', rows: '1', 'aria-label': W.message, t: 'input' }) as HTMLTextAreaElement;
    this.hint = h(doc, 'p', { cls: 'ac-hint', t: 'input-hint' }, h(doc, 'kbd', {}, W.enter), W.hintMid, h(doc, 'kbd', {}, W.shiftEnter), W.hintEnd);
    this.sendBtn = h(doc, 'button', { cls: 'ac-btn ac-pri', type: 'button', t: 'send', 'aria-label': W.sendLabel }, icon(doc, 'send'), W.send) as HTMLButtonElement;
    this.stopBtn = h(doc, 'button', { cls: 'ac-btn ac-danger', type: 'button', t: 'stop', 'aria-label': W.stopLabel }, icon(doc, 'stop'), W.stop) as HTMLButtonElement;
    this.row = h(doc, 'div', { cls: 'ac-composer-row' });
    this.statusEl = h(doc, 'p', { cls: 'ac-sr', role: 'status', t: 'live-status' });
    this.composer = h(doc, 'form', { cls: 'ac-composer', t: 'composer' });
    this.composer.addEventListener('submit', (e) => e.preventDefault());
    this.input.addEventListener('input', () => { this.grow(); this.renderComposer(); });
    this.input.addEventListener('keydown', (e) => this.onKey(e as KeyboardEvent));
    this.sendBtn.addEventListener('click', () => this.doSend());
    this.stopBtn.addEventListener('click', () => { this.app.stop(); this.input.focus(); });

    this.layout();
    sync(this.appEl, [this.side, this.main]);
    this.side.addEventListener('keydown', (e) => this.onSideKey(e as KeyboardEvent));
    this.legal = h(doc, 'footer', { cls: 'ac-legal', role: 'contentinfo' }, LEGAL);
    root.appendChild(this.appEl);
    root.appendChild(this.legal);

    app.onChange(() => this.render());
    (opts.win ?? window).addEventListener('focus', () => { void this.app.refreshEnvironment(); });
    doc.addEventListener('visibilitychange', () => { if (doc.visibilityState !== 'hidden') void this.app.refreshEnvironment(); });
    this.render();
  }

  // ---- render ---------------------------------------------------------------------------------------------------------------------------------------------
  /** Redraws what changed. Each part has a signature of what it shows; a part whose signature did not change is not touched. */
  render(): void {
    const a = this.app;
    const held = this.focusHeld();
    this.appEl.setAttribute('data-view', this.pane);
    this.autoCloseExport(); // before the bar: Export must not keep aria-expanded="true" for a frame
    this.renderSide();
    this.renderBar();
    this.renderExport();
    this.renderPicker();
    this.renderMsgs();
    this.renderComposer();
    if (this.statusEl.textContent !== a.status) this.statusEl.textContent = a.status;
    this.focusRestore(held);
  }

  /** Where the keyboard is: the hook of the focused element and its place among the elements with that hook. null: focus is outside the page or on a node without a hook. */
  private focusHeld(): { hook: string; nth: number; inMsgs: boolean } | null {
    const f = this.doc.activeElement;
    if (f === null || !this.root.contains(f)) return null;
    // a focus outside the messages is counted among the hooks outside them: the (long, streaming) board is not walked for it
    const inMsgs = this.msgs.contains(f);
    for (let n: Node | null = f; n !== null && n !== this.root; n = n.parentNode) {
      const hook = n.nodeType === 1 ? (n as HTMLElement).getAttribute('data-t') : null;
      if (hook !== null) return { hook, nth: this.hooksOf(hook, inMsgs).indexOf(n as HTMLElement), inMsgs };
    }
    return null;
  }
  private hooksOf(hook: string, inMsgs: boolean): HTMLElement[] { return inMsgs ? this.findAll(hook, this.msgs) : this.findAll(hook, this.root, this.msgs); }
  /** A redraw that replaced the focused node must not drop the keyboard: the same place among the same hooks gets the focus (the last one when fewer remain). */
  private focusRestore(held: { hook: string; nth: number; inMsgs: boolean } | null): void {
    if (held === null) return;
    const f = this.doc.activeElement;
    if (f !== null && this.root.contains(f)) return;
    const all = this.hooksOf(held.hook, held.inMsgs);
    all[Math.min(Math.max(held.nth, 0), all.length - 1)]?.focus();
  }

  private changed(key: string, sig: string): boolean {
    if (this.sigs[key] === sig) return false;
    this.sigs[key] = sig;
    return true;
  }

  private renderSide(): void {
    const a = this.app, doc = this.doc, now = this.now();
    const cur = a.currentId, running = a.running;
    const rows = a.list.map((m) => ({ id: m.id, title: cleanLine(m.title) || W.newConversation, ts: m.updatedAt, time: listTime(m.updatedAt, now) }));
    if (this.confirmDelete !== null && (running || !rows.some((r) => r.id === this.confirmDelete))) this.confirmDelete = null;
    if (this.confirmClear && (running || rows.length === 0)) this.confirmClear = false;
    const sig = JSON.stringify([rows, cur, running, this.confirmDelete, this.confirmClear, a.listFault, a.canClear()]);
    if (!this.changed('side', sig)) return;

    const n = rows.length;
    const back = h(doc, 'button', { cls: 'ac-btn ac-ic ac-narrow', type: 'button', t: 'list-back', 'aria-label': W.backToChat, title: W.backToChat }, icon(doc, 'back'));
    back.addEventListener('click', () => this.setPane('chat'));
    const head = h(doc, 'div', { cls: 'ac-side-h' }, back, h(doc, 'h2', {}, W.conversations));
    const count = h(doc, 'p', { cls: 'ac-count', t: 'conv-count' }, countText(n));
    if (!this.confirmClear) {
      const clear = h(doc, 'button', { cls: 'ac-btn ac-sm', type: 'button', t: 'conv-clear', disabled: a.canClear() ? undefined : '' }, W.clearAll);
      clear.addEventListener('click', () => { this.confirmClear = true; this.render(); this.focusHook('conv-clear-cancel'); });
      add(doc, head, [clear, count]);
    } else {
      const ok = h(doc, 'button', { cls: 'ac-btn ac-danger ac-sm', type: 'button', t: 'conv-clear-ok' }, clearOk(n));
      const keep = h(doc, 'button', { cls: 'ac-btn ac-sm', type: 'button', t: 'conv-clear-cancel' }, W.keep);
      ok.addEventListener('click', () => { void this.clearAll(); });
      keep.addEventListener('click', () => { this.confirmClear = false; this.render(); this.focusHook('conv-clear'); });
      const q = clearQuestion(n);
      add(doc, head, [count, h(doc, 'div', { cls: 'ac-confirm', role: 'alertdialog', 'aria-label': q, t: 'conv-clear-confirm' }, h(doc, 'span', {}, q), ok, keep)]);
    }

    const kids: Node[] = [head];
    if (a.listFault !== null) kids.push(this.histBanner(a.listFault, 'side'));
    if (rows.length === 0) kids.push(h(doc, 'div', { cls: 'ac-side-empty', t: 'conv-empty' }, W.noConversations));
    else {
      const ul = h(doc, 'ul', { cls: 'ac-convs', t: 'conv-list', 'aria-label': W.conversations });
      for (const r of rows) ul.appendChild(this.convRow(r, r.id === cur, running));
      kids.push(ul);
    }
    kids.push(h(doc, 'p', { cls: 'ac-side-note', t: 'conv-limit-note' }, W.limitNote));
    this.side.replaceChildren(...kids);
  }

  private convRow(r: { id: string; title: string; ts: number; time: string }, current: boolean, running: boolean): HTMLElement {
    const doc = this.doc;
    const confirming = this.confirmDelete === r.id;
    const state = confirming ? 'confirm' : running ? 'disabled' : current ? 'current' : undefined;
    const open = h(doc, 'button', { cls: 'ac-conv-open', type: 'button', t: 'conv-open', 'aria-current': current ? 'true' : undefined, 'aria-label': openLabel(r.title, r.time), disabled: running ? '' : undefined },
      h(doc, 'span', { cls: 'ac-conv-title', dir: 'auto', title: r.title }, r.title),
      h(doc, 'time', { cls: 'ac-conv-time', t: 'conv-time', datetime: isoTime(r.ts), title: fullTime(r.ts) }, r.time));
    open.addEventListener('click', () => { void this.openConversation(r.id); });
    const li = h(doc, 'li', { cls: 'ac-conv', t: 'conv', state }, open);
    if (confirming) {
      const ok = h(doc, 'button', { cls: 'ac-btn ac-danger ac-sm', type: 'button', t: 'conv-delete-ok' }, W.deleteOne);
      const keep = h(doc, 'button', { cls: 'ac-btn ac-sm', type: 'button', t: 'conv-delete-cancel' }, W.keep);
      ok.addEventListener('click', () => { void this.deleteConversation(r.id); });
      keep.addEventListener('click', () => { this.confirmDelete = null; this.render(); this.focusRowButton(r.id, 'conv-delete'); });
      li.appendChild(h(doc, 'div', { cls: 'ac-confirm', role: 'alertdialog', 'aria-label': W.deleteThis, t: 'conv-delete-confirm' }, h(doc, 'span', {}, W.deleteThis), ok, keep));
    } else {
      const del = h(doc, 'button', { cls: 'ac-btn ac-ic', type: 'button', t: 'conv-delete', 'aria-label': deleteLabel(r.title), title: W.deleteTitle, disabled: running ? '' : undefined }, icon(doc, 'trash'));
      del.addEventListener('click', () => { this.confirmDelete = r.id; this.render(); this.focusRowButton(r.id, 'conv-delete-cancel'); });
      li.appendChild(del);
    }
    return li;
  }

  private histBanner(f: Fault, where: 'side' | 'composer'): HTMLElement {
    const doc = this.doc;
    const body = h(doc, 'div', { cls: 'ac-err-body' },
      h(doc, 'p', { cls: 'ac-err-msg', t: 'hist-error-message' }, f.message),
      h(doc, 'p', { cls: 'ac-err-next', t: 'hist-error-next' }, histNext(f.state, f.op)));
    if (where === 'composer' && f.op === 'save' && f.state === 'quota') {
      const open = h(doc, 'button', { cls: 'ac-btn ac-sm', type: 'button', t: 'hist-open' }, W.openList);
      open.addEventListener('click', () => { this.setPane('list'); this.focusFirstRow(); });
      body.appendChild(open);
    }
    if (f.op === 'read') {
      const retry = h(doc, 'button', { cls: 'ac-btn ac-sm', type: 'button', t: 'hist-retry' }, W.tryAgain);
      retry.addEventListener('click', () => { void this.app.reloadList(); });
      body.appendChild(retry);
    }
    return h(doc, 'div', { cls: 'ac-histerr', t: 'hist-error', state: f.state, 'data-op': f.op, role: 'alert' }, icon(doc, 'warn'), body);
  }

  private renderBar(): void {
    const a = this.app, doc = this.doc;
    const title = a.title;
    const hasItems = a.vitems.length > 0, running = a.running;
    const sig = JSON.stringify([title, a.canNew(), hasItems, running, this.exportOpen]);
    if (!this.changed('bar', sig)) return;
    const toggle = h(doc, 'button', { cls: 'ac-btn ac-ic-n ac-narrow', type: 'button', t: 'conv-toggle', 'aria-label': W.showConversations }, icon(doc, 'list'), h(doc, 'span', { cls: 'ac-btn-t' }, W.conversations));
    toggle.addEventListener('click', () => this.setPane('list'));
    const isNew = h(doc, 'button', { cls: 'ac-btn ac-ic-n', type: 'button', t: 'conv-new', 'aria-label': W.newConversation, disabled: a.canNew() ? undefined : '' }, icon(doc, 'plus'), h(doc, 'span', { cls: 'ac-btn-t' }, W.newConversation));
    isNew.addEventListener('click', () => { if (!a.canNew()) return; a.newConversation(); this.setPane('chat'); this.forceBottom = true; this.input.focus(); });
    let exp: HTMLElement | null = null;
    if (hasItems) {
      exp = h(doc, 'button', { cls: 'ac-btn ac-ic-n', type: 'button', t: 'conv-export', 'aria-label': W.exportLabel, 'aria-expanded': this.exportOpen ? 'true' : 'false', disabled: running ? '' : undefined },
        icon(doc, 'export'), h(doc, 'span', { cls: 'ac-btn-t' }, W.exportBtn));
      exp.addEventListener('click', () => { if (this.exportOpen) this.closeExport(true); else this.openExport(); });
      exp.addEventListener('keydown', (e) => this.onExportKey(e as KeyboardEvent));
    }
    this.bar.replaceChildren(...[toggle, h(doc, 'h1', { t: 'conv-title', dir: 'auto', title }, title), exp, isNew].filter((n): n is HTMLElement => n !== null));
  }

  /** The children of <main>, in order: the bar, the export strip (open), the picker (providers), the messages, the composer. */
  private layout(): void { sync(this.main, [this.bar, ...(this.exportEl ? [this.exportEl] : []), ...(this.pickerEl ? [this.pickerEl] : []), this.msgs, this.composer]); }

  // ---- export strip ---------------------------------------------------------------------------------------------------------------------------------------
  private openExport(): void {
    if (this.app.running || this.app.vitems.length === 0) return;
    this.exportOpen = true;
    this.exportFor = this.app.currentId;
    this.render();
    this.findAll('export-answers', this.exportEl ?? this.main)[0]?.focus();
  }
  /** Closes the strip and drops its copy state (a failed copy's selected text goes with it). `focus`: the keyboard goes back to Export. */
  private closeExport(focus: boolean): void {
    this.exportOpen = false;
    this.exportFor = null;
    for (const hook of ['export-answers', 'export-steps'] as const) this.dropCopy(hook);
    this.render();
    if (focus) this.findAll('conv-export', this.bar)[0]?.focus();
  }
  private onExportKey(e: KeyboardEvent): void {
    if (e.key !== 'Escape' || !this.exportOpen) return;
    e.preventDefault();
    this.closeExport(true);
  }

  /** An answer that starts, New and a switch to another conversation all close the strip. */
  private autoCloseExport(): void {
    const a = this.app;
    if (this.exportOpen && (a.running || a.vitems.length === 0 || a.currentId !== this.exportFor)) {
      this.exportOpen = false;
      this.exportFor = null;
      for (const hook of ['export-answers', 'export-steps'] as const) this.dropCopy(hook);
    }
  }

  private renderExport(): void {
    const a = this.app, doc = this.doc;
    if (!this.exportOpen) {
      if (this.exportEl !== null) { this.exportEl = null; this.sigs.export = ''; this.layout(); }
      return;
    }
    const sa = this.copies.get('export-answers')?.get('export-answers'), ss = this.copies.get('export-steps')?.get('export-steps');
    const note = sa?.note ?? ss?.note ?? W.exportNote;
    const sig = JSON.stringify([sa?.state, ss?.state, note]);
    if (!this.changed('export', sig) && this.exportEl !== null) return;
    const button = (hook: 'export-answers' | 'export-steps', text: string, label: string, e: CopyEntry | undefined): HTMLElement => {
      const b = h(doc, 'button', { cls: 'ac-btn ac-sm', type: 'button', t: hook, state: e?.state, 'aria-label': label },
        icon(doc, e?.state === 'copied' ? 'check' : 'copy'), e?.state === 'copied' ? W.copied : e?.state === 'failed' ? W.pressCtrlC : text);
      b.addEventListener('click', () => this.copyConversation(hook));
      return b;
    };
    const close = h(doc, 'button', { cls: 'ac-btn ac-ic', type: 'button', t: 'export-close', 'aria-label': W.closeExport, title: W.close }, icon(doc, 'x'));
    close.addEventListener('click', () => this.closeExport(true));
    const el = h(doc, 'div', { cls: 'ac-export', t: 'export', role: 'group', 'aria-label': W.exportLabel },
      h(doc, 'div', { cls: 'ac-confirm' }, h(doc, 'span', {}, W.exportHead), button('export-answers', W.answersOnly, W.answersOnlyLabel, sa), button('export-steps', W.answersSteps, W.answersStepsLabel, ss), close),
      h(doc, 'p', { cls: 'ac-hint', t: 'export-note' }, note));
    el.addEventListener('keydown', (e) => this.onExportKey(e as KeyboardEvent));
    this.exportEl = el;
    this.layout();
  }

  private exportInput(): { title: string; items: VItem['item'][]; date: string } {
    const a = this.app;
    return { title: a.title, items: a.vitems.map((v) => v.item), date: new Date(this.now()).toISOString().slice(0, 10) };
  }
  private copyConversation(hook: 'export-answers' | 'export-steps'): void {
    if (this.app.running) return; // a streaming turn is never half-exported
    const o = this.exportInput();
    const md = exportMarkdown({ ...o, steps: hook === 'export-steps' });
    this.copy(hook, md, hook, copiedNote(md, o.items.length));
  }

  private renderPicker(): void {
    const a = this.app, doc = this.doc;
    const ps = a.providers, p = a.provider(), m = a.model(), running = a.running;
    if (ps.length === 0 || p === null) {
      if (this.pickerEl !== null) { this.pickerEl = null; this.sigs.picker = ''; this.layout(); }
      return;
    }
    const w = a.warning();
    const sig = JSON.stringify([ps.map((x) => [x.id, x.name, x.isDefault, x.models.map((y) => [y.id, y.tools, y.maxContext]), x.defaultModel]), p.id, m?.id ?? null, running, w, a.refusals]);
    if (!this.changed('picker', sig) && this.pickerEl !== null) return;

    const provOpts = ps.map((x) => ({ id: x.id, text: cleanLine(x.name) + (x.isDefault ? ' (default)' : '') }));
    const provText = provOpts.find((o) => o.id === p.id)!.text;
    const provSel = h(doc, 'select', { cls: 'ac-sel', dir: 'auto', 'aria-label': W.provider, t: 'pick-provider', title: provText, disabled: running ? '' : undefined },
      ...provOpts.map((o) => h(doc, 'option', { value: o.id, selected: o.id === p.id ? '' : undefined }, o.text)));
    provSel.addEventListener('change', () => this.app.setProvider((provSel as HTMLSelectElement).value));

    let modelSel: HTMLElement;
    if (p.models.length === 0) {
      modelSel = h(doc, 'select', { cls: 'ac-sel', dir: 'auto', 'aria-label': W.model, t: 'pick-model', disabled: '' }, h(doc, 'option', { selected: '' }, W.noModels));
    } else {
      const mo = p.models.map((x) => ({ id: x.id, info: x, text: cleanLine(modelOption(x, x.id === p.defaultModel)) }));
      const chosen = mo.find((o) => o.id === m?.id) ?? mo[0];
      modelSel = h(doc, 'select', { cls: 'ac-sel', dir: 'auto', 'aria-label': W.model, t: 'pick-model', title: modelTitle(chosen.text, chosen.info), disabled: running ? '' : undefined },
        ...mo.map((o) => h(doc, 'option', { value: o.id, selected: o.id === chosen.id ? '' : undefined }, o.text)));
      modelSel.addEventListener('change', () => this.app.setModel((modelSel as HTMLSelectElement).value));
    }
    const el = h(doc, 'div', { cls: 'ac-pick', t: 'picker' }, h(doc, 'label', {}, W.provider, provSel), h(doc, 'label', {}, W.model, modelSel));
    if (p.models.length === 0) el.appendChild(this.chip('no-models', W.noModels, W.noModelsBody));
    else if (w !== null) el.appendChild(this.chip('no-data-warning', W.noDataTitle, w === 'no_tools' ? W.noToolsModel : W.noDataApi));
    this.pickerEl = el;
    this.layout();
  }
  private chip(t: string, title: string, body: string): HTMLElement {
    const doc = this.doc;
    return h(doc, 'div', { cls: 'ac-warnchip', t, state: 'warn', role: 'note' }, icon(doc, 'warn'), h(doc, 'div', {}, h(doc, 'b', {}, title), h(doc, 'span', {}, body)));
  }

  /** For tests: how much per-item view state is held. */
  retained(): { expanded: number; copies: number } { let n = 0; for (const m of this.copies.values()) n += m.size; return { expanded: this.expanded.size, copies: n }; }

  // ---- the messages ---------------------------------------------------------------------------------------------------------------------------------------
  private renderMsgs(): void {
    const a = this.app;
    const items = a.vitems;
    const stick = this.forceBottom || this.atBottom;
    const live = new Set(items);
    for (const v of [...this.articles.keys()]) if (!live.has(v)) this.articles.delete(v);
    // state keyed by VItem would keep a gone item (and its tool results) alive for the session
    for (const v of [...this.expanded]) if (!live.has(v)) this.expanded.delete(v);
    for (const v of [...this.shown.keys()]) if (!live.has(v) || !v.streaming) this.shown.delete(v);
    for (const v of [...this.copies.keys()]) if (typeof v !== 'string' && !live.has(v)) this.dropCopy(v);
    const last = items.at(-1);
    const nodes: Node[] = items.map((v) => this.article(v, v === last));
    if (a.cliRefused) nodes.push((this.cliEl ??= this.notice('claude_cli_refused')));
    if (a.noProvider) nodes.push((this.noProviderEl ??= this.noProviderBlock()));
    else if (items.length === 0) {
      const noTools = a.warning() !== null;
      if (this.emptyEl === null || this.emptyNoTools !== noTools) { this.emptyEl = this.emptyBlock(noTools); this.emptyNoTools = noTools; }
      nodes.push(this.emptyEl);
    }
    sync(this.msgs, nodes);
    if (stick) { this.msgs.scrollTop = this.msgs.scrollHeight; this.forceBottom = false; }
  }
  private noProviderEl: HTMLElement | null = null;
  private cliEl: HTMLElement | null = null;
  private emptyEl: HTMLElement | null = null;
  private emptyNoTools = false;

  private emptyBlock(noTools: boolean): HTMLElement {
    const doc = this.doc;
    return h(doc, 'div', { cls: 'ac-empty', t: 'chat-empty', state: noTools ? 'no_tools' : undefined }, icon(doc, 'chat'),
      h(doc, 'div', {}, h(doc, 'h2', {}, W.emptyTitle), h(doc, 'p', {}, noTools ? W.emptyLine1NoTools : W.emptyLine1), h(doc, 'p', {}, W.emptyLine2)));
  }
  private noProviderBlock(): HTMLElement {
    const doc = this.doc;
    const refresh = h(doc, 'button', { cls: 'ac-btn ac-sm', type: 'button', t: 'providers-refresh' }, W.checkAgain);
    refresh.addEventListener('click', () => { void this.app.refreshEnvironment(); });
    return h(doc, 'div', { cls: 'ac-empty', t: 'no-provider' }, icon(doc, 'info'), h(doc, 'div', {}, h(doc, 'h2', {}, W.noProviderTitle), h(doc, 'p', {}, W.noProviderBody), refresh));
  }

  /** The element of one item. Its parts (notices, steps, text, errors, foot) are redrawn one by one, only when what they show changed. */
  private article(v: VItem, isLast: boolean): HTMLElement {
    const a = this.app, doc = this.doc, item = v.item;
    let c = this.articles.get(v);
    const interrupted = item.role === 'user' && isLast && !a.running;
    const state = item.role === 'assistant' ? (v.streaming ? 'streaming' : item.state) : interrupted ? 'interrupted' : undefined;
    if (c === undefined) {
      c = { el: h(doc, 'article', { cls: 'ac-msg', t: 'msg', 'data-role': item.role, 'aria-label': item.role === 'user' ? W.you : W.assistant }), slots: new Map() };
      this.articles.set(v, c);
      if (v.loaded === true) this.quiet.add(v);
    }
    const el = c.el;
    if (state === undefined) el.removeAttribute('data-state'); else el.setAttribute('data-state', state);
    if (!stateSet.has(state ?? 'done')) offBoard(`state ${state} is not on the board`);
    if (v.streaming) el.setAttribute('aria-busy', 'true'); else el.removeAttribute('aria-busy');

    const retryable = isLast && a.canRetry();
    const copy = this.copies.get(v)?.get('msg-copy')?.state;
    const copySteps = this.copies.get(v)?.get('msg-copy-steps')?.state;
    const hasText = item.text !== '';
    const withSteps = hasText && item.role === 'assistant' && item.tools.length > 0 && item.state !== 'error';
    const parts: [string, string, () => Node[]][] = [];
    if (item.role === 'user') {
      parts.push(['text', item.text, () => [h(doc, 'p', { cls: 'ac-text', dir: 'auto', t: 'msg-text' }, item.text)]]);
      if (interrupted) parts.push(['foot', String(retryable), () => [this.foot(h(doc, 'span', { cls: 'ac-badge', t: 'msg-noanswer' }, W.noAnswer), retryable ? this.retryButton() : null)]]);
    } else {
      const top = item.notices.filter((n) => NOTICES_ABOVE.includes(n)), bottom = item.notices.filter((n) => !NOTICES_ABOVE.includes(n));
      parts.push(['top', JSON.stringify(top), () => top.map((n) => this.notice(n))]);
      parts.push(['steps', JSON.stringify([item.tools, this.expanded.has(v)]), () => this.steps(v)]);
      const body = v.streaming ? this.streamText(v) : item.text;
      parts.push(['text', `${v.streaming ? 1 : 0}${body}`, () => (body !== '' ? [this.answerText(body, v.streaming)] : [])]);
      parts.push(['bottom', JSON.stringify([bottom, a.keyed]), () => bottom.map((n) => this.notice(n))]);
      parts.push(['err', JSON.stringify([item.error, v.live, retryable]), () => (item.error === undefined ? [] : [this.errBlock(item.error, v.live, retryable)])]);
      parts.push(['foot', JSON.stringify([v.streaming, hasText, item.state, withSteps]), () => {   // the Copy faces are not in the signature: the flip updates the buttons in place (no rebuild, no replayed fade)
        if (v.streaming) return [this.foot(h(doc, 'span', { cls: 'ac-writing', t: 'msg-writing' }, icon(doc, 'chat'), W.writing))];
        const kids: Kid[] = [hasText ? this.copyButton(v, copy) : null, withSteps ? this.copyStepsButton(v, copySteps) : null, item.state === 'stopped' ? h(doc, 'span', { cls: 'ac-badge', t: 'msg-stopped' }, W.stopped) : null];
        return kids.some((k) => k) ? [this.foot(...kids)] : [];
      }]);
    }
    const all: Node[] = [];
    for (const [key, sig, build] of parts) {
      let s = c.slots.get(key);
      if (s === undefined || s.sig !== sig) { s = { sig, nodes: build() }; c.slots.set(key, s); }
      all.push(...s.nodes);
    }
    sync(el, all);
    if (this.quiet.has(v)) for (const k of c.slots.get('foot')?.nodes[0]?.childNodes ?? []) (k as HTMLElement).style?.setProperty('animation', 'none');
    const btns = this.copyBtns.get(v);
    if (btns !== undefined && c.slots.get('foot')?.nodes[0] !== undefined) {
      const b1 = btns.get('msg-copy'), b2 = btns.get('msg-copy-steps');
      if (b1 !== undefined) this.copyFace(b1, copy, W.copy);
      if (b2 !== undefined) this.copyFace(b2, copySteps, W.copyWithSteps);
    }
    return el;
  }

  private foot(...kids: Kid[]): HTMLElement { return h(this.doc, 'div', { cls: 'ac-foot' }, ...kids); }
  private retryButton(): HTMLElement {
    const b = h(this.doc, 'button', { cls: 'ac-btn ac-sm', type: 'button', t: 'err-retry' }, W.tryAgain);
    b.addEventListener('click', () => { void this.app.retry(); });
    return b;
  }

  private notice(code: Parameters<typeof noticeText>[0]): HTMLElement {
    const doc = this.doc;
    const n = noticeText(code, this.app.keyed, LOOP.maxRounds);
    const body = n.head === undefined ? h(doc, 'span', {}, n.body) : h(doc, 'span', {}, h(doc, 'b', {}, n.head), n.body);
    return h(doc, 'p', { cls: 'ac-notice', t: 'notice', 'data-notice': code, state: n.severity }, icon(doc, n.severity === 'warn' ? 'warn' : 'info'), body);
  }

  private steps(v: VItem): Node[] {
    const doc = this.doc, tools = v.item.tools;
    if (tools.length === 0) return [];
    const kind = (t: (typeof tools)[number]): 'ok' | 'failed' | 'notrun' => (t.notRun ? 'notrun' : t.ok ? 'ok' : 'failed');
    const open = this.expanded.has(v);
    const shown = tools.map((t, i) => open || i < FOLD_AFTER || kind(t) === 'failed');
    const folded = shown.filter((s) => !s).length;
    let cache = this.stepNodes.get(v);
    if (cache === undefined) { cache = { ul: h(doc, 'ul', { cls: 'ac-steps', t: 'steps', 'aria-label': W.stepsLabel }), lis: new Map() }; this.stepNodes.set(v, cache); }
    const ul = cache.ul, lis: HTMLElement[] = [];
    const keep = new Map<number, { sig: string; li: HTMLElement }>();
    tools.forEach((t, i) => {
      if (!shown[i]) return;
      const k = kind(t);
      const name = cleanLine(t.tool);
      const line = k === 'failed' && t.reason !== undefined ? REASON_LINE[t.reason] : undefined;
      const sig = JSON.stringify([name, k, line, t.attribution]);
      const had = cache.lis.get(i);
      if (had !== undefined && had.sig === sig) { keep.set(i, had); lis.push(had.li); return; }
      const li = h(doc, 'li', { cls: 'ac-step', t: 'step', state: k },
        h(doc, 'div', { cls: 'ac-step-h' }, icon(doc, k === 'ok' ? 'ok' : k === 'failed' ? 'warn' : 'skip'),
          h(doc, 'span', { cls: 'ac-step-tool', dir: 'auto', t: 'step-tool', title: name }, name),
          h(doc, 'span', { cls: 'ac-step-status', t: 'step-status' }, k === 'ok' ? W.done : k === 'failed' ? W.noResult : W.notRun)));
      if (line !== undefined) li.appendChild(h(doc, 'p', { cls: 'ac-step-reason', t: 'step-reason' }, cleanLine(line)));
      if (t.attribution.length > 0) {
        const cites = h(doc, 'ul', { cls: 'ac-cites' });
        for (const at of t.attribution) cites.appendChild(this.cite(at));
        li.appendChild(cites);
      }
      if (this.quiet.has(v)) li.style.setProperty('animation', 'none');
      keep.set(i, { sig, li });
      lis.push(li);
    });
    cache.lis = keep;
    sync(ul, lis); // a kept node is not detached and inserted again: that would replay its entrance
    const out: Node[] = [ul];
    if (folded > 0 || open) {
      const more = h(doc, 'button', { cls: 'ac-btn ac-sm', type: 'button', t: 'steps-more', 'aria-expanded': open ? 'true' : 'false' }, open ? W.showFewer : moreSteps(folded));
      more.addEventListener('click', () => {
        if (this.expanded.has(v)) this.expanded.delete(v); else this.expanded.add(v);
        this.render();
        this.focusIn(v, 'steps-more'); // the button was redrawn; the keyboard stays on it
      });
      out.push(more);
    }
    return out;
  }
  private cite(at: { name: string; url: string; license: string }): HTMLElement {
    const doc = this.doc;
    const name = cleanLine(at.name), license = cleanLine(at.license), url = cleanLine(at.url);
    return h(doc, 'li', { cls: 'ac-cite', t: 'cite', role: 'group', 'aria-label': citeLabel(name, license) },
      h(doc, 'span', { cls: 'ac-cite-h' },
        h(doc, 'span', { cls: 'ac-cite-name', dir: 'auto', t: 'cite-name', title: name }, name),
        h(doc, 'span', { cls: 'ac-cite-license', dir: 'auto', t: 'cite-license', title: license }, license)),
      h(doc, 'span', { cls: 'ac-cite-url', dir: 'auto', t: 'cite-url', title: url }, url));
  }

  /** What a streaming item shows: the first text at once, then the text as of the last frame. The end of the stream draws the whole text (item.text) at once. */
  private streamText(v: VItem): string {
    const cur = this.shown.get(v);
    if (cur === undefined || cur === '') { this.shown.set(v, v.item.text); return v.item.text; } // nothing drawn yet: the first words show at once
    if (cur !== v.item.text && !this.framePending) {
      this.framePending = true;
      this.raf(() => {
        this.framePending = false;
        let any = false;
        for (const [w, t] of this.shown) if (w.streaming && t !== w.item.text) { this.shown.set(w, w.item.text); any = true; }
        if (any) this.render();
      });
    }
    return cur;
  }

  /** The text of an answer: plain text, `code` and fenced blocks, nothing else. Text goes in as text nodes. */
  private answerText(text: string, streaming: boolean): HTMLElement {
    const doc = this.doc;
    const box = h(doc, 'div', { cls: 'ac-text', dir: 'auto', t: 'msg-text' });
    for (const b of parseMarkdown(text)) {
      if (b.t === 'pre') box.appendChild(h(doc, 'span', { cls: 'ac-pre', dir: 'ltr', tabindex: '0', role: 'group', 'aria-label': W.code }, b.text));
      else for (const i of b.inline) box.appendChild(i.t === 'code' ? h(doc, 'code', { cls: 'ac-code', dir: 'ltr' }, i.text) : doc.createTextNode(i.text));
    }
    if (streaming) box.appendChild(h(doc, 'span', { cls: 'ac-caret', 'aria-hidden': 'true' }));
    return box;
  }

  private errBlock(e: { code: string; message: string }, live: boolean, retry: boolean): HTMLElement {
    const doc = this.doc;
    const message = cleanLine(e.message);
    const next = nextStep(e.code as Parameters<typeof nextStep>[0], message);
    const body = h(doc, 'div', { cls: 'ac-err-body' }, h(doc, 'p', { cls: 'ac-err-msg', t: 'err-message' }, message), next === null ? null : h(doc, 'p', { cls: 'ac-err-next', t: 'err-next' }, next), retry ? this.retryButton() : null);
    return h(doc, 'div', { cls: 'ac-err', t: 'err', 'data-code': e.code, role: live ? 'alert' : undefined }, icon(doc, 'bad'), body);
  }

  // ---- copy -----------------------------------------------------------------------------------------------------------------------------------------------
  private copyBtn(v: VItem, hook: CopyHook, b: HTMLElement): void {
    const m = this.copyBtns.get(v) ?? new Map<CopyHook, HTMLElement>();
    m.set(hook, b);
    this.copyBtns.set(v, m);
  }
  /** The face of a Copy button (state, icon, label), set in place: the flip between Copy and Copied never rebuilds the foot. */
  private copyFace(b: HTMLElement, state: 'copied' | 'failed' | undefined, label: string): void {
    const face = state === 'copied' ? 'copied' : state === 'failed' ? 'failed' : null;
    if (b.firstChild !== null && b.getAttribute('data-state') === face) return;
    if (face === null) b.removeAttribute('data-state'); else b.setAttribute('data-state', face);
    b.replaceChildren(icon(this.doc, state === 'copied' ? 'check' : 'copy'), this.doc.createTextNode(state === 'copied' ? W.copied : state === 'failed' ? W.pressCtrlC : label));
  }
  private copyButton(v: VItem, state: 'copied' | 'failed' | undefined): HTMLElement {
    const doc = this.doc;
    const b = h(doc, 'button', { cls: 'ac-btn ac-sm', type: 'button', t: 'msg-copy', 'aria-label': W.copyLabel });
    this.copyFace(b, state, W.copy);
    this.copyBtn(v, 'msg-copy', b);
    b.addEventListener('click', () => this.copy(v, v.item.text, 'msg-copy'));
    return b;
  }
  /** Copy with steps: the answer with the question before it and its steps, as Markdown (the builder of the export). */
  private copyStepsButton(v: VItem, state: 'copied' | 'failed' | undefined): HTMLElement {
    const doc = this.doc;
    const b = h(doc, 'button', { cls: 'ac-btn ac-sm', type: 'button', t: 'msg-copy-steps', 'aria-label': W.copyWithStepsLabel });
    this.copyFace(b, state, W.copyWithSteps);
    this.copyBtn(v, 'msg-copy-steps', b);
    b.addEventListener('click', () => {
      if (this.copying.get(v)?.has('msg-copy-steps')) return;
      const o = this.exportInput();
      this.copy(v, answerMarkdown({ ...o, index: this.app.vitems.indexOf(v), steps: true }), 'msg-copy-steps');
    });
    return b;
  }

  private dropCopy(key: CopyKey): void {
    const m = this.copies.get(key);
    if (m === undefined) return;
    for (const e of m.values()) { clearTimeout(e.timer); e.ta?.remove(); }
    this.copies.delete(key);
  }

  /**
   * Copy, as the board has it. Everything up to the first answer happens synchronously inside the click: a hidden textarea with the text is selected and
   * document.execCommand('copy') runs. Only if that returns false does navigator.clipboard.writeText run (1 s limit; the host refuses the permission in the
   * plugin session, and nothing after an await is still inside the click). If both fail the textarea stays selected and the button reads Press Ctrl+C.
   * `key` is the item, or the export strip's button; `hook` is the button that was pressed; `note` is what the strip's note shows after a good copy.
   */
  private copy(key: CopyKey, text: string, hook: CopyHook, note?: string): void {
    if (this.copying.get(key)?.has(hook)) return; // the clipboard API is still answering a click on this button
    const forConv = this.exportFor; // the conversation the strip was open for when the click came
    const prev = this.copies.get(key)?.get(hook);
    if (prev !== undefined) { clearTimeout(prev.timer); prev.ta?.remove(); this.copies.get(key)!.delete(hook); }
    const ta = h(this.doc, 'textarea', { cls: 'ac-sr', 'aria-hidden': 'true', tabindex: '-1', readonly: '' }) as HTMLTextAreaElement;
    ta.value = text;
    this.root.insertBefore(ta, this.legal); // the footer stays the last child
    ta.focus();
    ta.select();
    let ok = false;
    try { ok = this.doc.execCommand('copy'); } catch { ok = false; }
    if (ok) { this.copyDone(key, hook, ta, true, forConv, note); return; }
    const w = (this.opts.nav ?? (globalThis as { navigator?: ViewOptions['nav'] }).navigator)?.clipboard;
    if (w === undefined || typeof w.writeText !== 'function') { this.copyDone(key, hook, ta, false, forConv, note); return; }
    const busy = this.copying.get(key) ?? new Set<CopyHook>();
    busy.add(hook);
    this.copying.set(key, busy);
    void (async () => {
      let done = false;
      try { await within(w.writeText(text), this.opts.clipboardMs ?? 1000); done = true; } catch { done = false; }
      busy.delete(hook);
      if (busy.size === 0) this.copying.delete(key);
      this.copyDone(key, hook, ta, done, forConv, note);
    })();
  }

  /** The end of a copy: Copied (the textarea goes, the button gets the keyboard back) or Press Ctrl+C (the textarea stays selected and focused). Both clear after copyMs. */
  private copyDone(key: CopyKey, hook: CopyHook, ta: HTMLElement, ok: boolean, forConv: string | null, note?: string): void {
    if (ok) ta.remove();
    const back = (): void => { if (typeof key === 'string') this.findAll(hook, this.exportEl ?? this.main)[0]?.focus(); else this.focusIn(key, hook); };
    if (typeof key === 'string' && (!this.exportOpen || this.exportFor !== forConv)) { ta.remove(); return; } // the strip was closed, or reopened in another conversation, while the clipboard API answered
    const timer = setTimeout(() => {
      const cur = this.copies.get(key)?.get(hook);
      this.copies.get(key)?.delete(hook);
      const held = cur?.ta != null && this.doc.activeElement === cur.ta;
      cur?.ta?.remove();
      this.render();
      if (held) back();
    }, this.copyMs);
    const m = this.copies.get(key) ?? new Map<CopyHook, CopyEntry>();
    m.set(hook, { state: ok ? 'copied' : 'failed', timer, ta: ok ? null : ta, note: ok ? note : undefined });
    this.copies.set(key, m);
    this.app.announce(typeof key === 'string' ? (ok ? W.convCopiedStatus : W.convCopyFailedStatus) : ok ? W.copiedStatus : W.copyFailedStatus);
    this.render();
    // only when the keyboard is still where the copy left it (the hidden textarea, or nowhere): a click into the input during a slow copy is not undone
    const at = this.doc.activeElement;
    if (ok && (at === null || at === ta || at === this.doc.body)) back();
  }

  // ---- the composer ----------------------------------------------------------------------------------------------------------------------------------------
  private renderComposer(): void {
    const a = this.app;
    const noProvider = a.noProvider; // before the host has answered the input is not claimed off
    const state = noProvider ? 'disabled' : a.running ? 'streaming' : 'ready';
    this.composer.setAttribute('data-state', state);
    this.input.setAttribute('placeholder', noProvider ? W.placeholderNoProvider : W.placeholder);
    if (noProvider) this.input.setAttribute('disabled', ''); else this.input.removeAttribute('disabled');
    if (!a.canSend(this.input.value)) this.sendBtn.setAttribute('disabled', ''); else this.sendBtn.removeAttribute('disabled');
    sync(this.row, [this.hint, a.running ? this.stopBtn : this.sendBtn]);
    const f = a.saveFault;
    const sig = JSON.stringify(f);
    let banner = this.banner;
    if (this.changed('banner', sig)) banner = this.banner = f === null ? null : this.histBanner(f, 'composer');
    sync(this.composer, [...(banner ? [banner] : []), this.input, this.row, this.statusEl]);
  }

  private grow(): void {
    const lines = this.input.value.split('\n').length;
    this.input.setAttribute('rows', String(Math.min(6, Math.max(1, lines))));
  }

  private doSend(): void {
    const r = this.app.send(this.input.value);
    if (!r.started) return;
    this.input.value = '';
    this.grow();
    this.forceBottom = true;
    this.render();
  }

  private onKey(e: KeyboardEvent): void {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    if (!this.app.running) this.doSend(); // while an answer is written, Enter does nothing
  }

  // ---- list actions and focus -----------------------------------------------------------------------------------------------------------------------------
  private async openConversation(id: string): Promise<void> {
    await this.app.open(id);
    this.setPane('chat');
    this.forceBottom = true;
    this.render();
  }

  private async deleteConversation(id: string): Promise<void> {
    const before = this.app.list.map((m) => m.id);
    const at = before.indexOf(id);
    const ok = await this.app.deleteConversation(id);
    this.confirmDelete = null;
    this.render();
    if (!ok) { this.focusRowButton(id, 'conv-delete'); return; }
    const rest = this.app.list.map((m) => m.id);
    const target = rest[at] ?? rest[at - 1]; // the next row, else the previous one, else the input
    if (target !== undefined) this.focusRowButton(target, 'conv-open'); else this.input.focus();
  }

  private async clearAll(): Promise<void> {
    const ok = await this.app.clearAll();
    this.confirmClear = false;
    this.render();
    if (ok) this.input.focus(); else this.focusHook('conv-clear');
  }

  private onSideKey(e: KeyboardEvent): void {
    if (e.key !== 'Escape') return;
    if (this.confirmDelete !== null) { const id = this.confirmDelete; this.confirmDelete = null; this.render(); this.focusRowButton(id, 'conv-delete'); e.preventDefault(); }
    else if (this.confirmClear) { this.confirmClear = false; this.render(); this.focusHook('conv-clear'); e.preventDefault(); }
  }

  private setPane(p: 'chat' | 'list'): void { this.pane = p; this.appEl.setAttribute('data-view', p); }
  /** Every element under `within` with this hook, in document order. */
  private findAll(hook: string, within: Node, skip?: Node): HTMLElement[] {
    const out: HTMLElement[] = [];
    const walk = (n: Node): void => {
      for (const k of Array.from(n.childNodes)) {
        if (k.nodeType !== 1 || k === skip) continue;
        const el = k as HTMLElement;
        if (el.getAttribute('data-t') === hook) out.push(el);
        walk(el);
      }
    };
    walk(within);
    return out;
  }
  private focusHook(hook: string): void { this.findAll(hook, this.side)[0]?.focus(); }
  private focusRowButton(id: string, hook: string): void {
    const i = this.app.list.findIndex((m) => m.id === id);
    const li = this.findAll('conv', this.side)[i];
    if (li !== undefined) this.findAll(hook, li)[0]?.focus();
  }
  private focusFirstRow(): void { this.findAll('conv-open', this.side)[0]?.focus(); }
  private focusIn(v: VItem, hook: string): void { const c = this.articles.get(v); if (c !== undefined) this.findAll(hook, c.el)[0]?.focus(); }
}

export function mountChat(root: HTMLElement, app: MainApp, opts: ViewOptions = {}): ChatView { return new ChatView(root, app, opts); }
