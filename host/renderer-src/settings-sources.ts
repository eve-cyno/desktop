// Settings > Plugins, the "Plugin sources" slab and its dialogs (the boards of desktop-host-sources):
// the EVE-Cyno Marketplace row and one row per private source, Add source, the row menu (Check now, Change key, Remove source), the Add, Change key and Remove
// dialogs, and the pieces it puts on the plugin rows (the source line, the two off states, their banners). The host says everything: `market.sources.list`
// is the slab, every refusal and failure line of a dialog is the host's finished text (`SourceRefusalView.text`, `SourceFailure.text`); this page builds no
// refusal copy. The privacy note's hours number is the host's `everyHours` (the code constant INDEX_EVERY_MS), never typed here. Every name, address and line
// goes in as text, never as markup (untrusted: a source's name is typed by whoever adds it).
import { call, on } from './bridge.js';
import { $, tpl, leaveScrim } from './dom.js';
import { press, pressArmed, setLabel } from './common.js';
import { closeAllPopups, releaseLayer, withLayer } from './layer.js';
import { holdInert, trap } from './prompt.js';
import { offOf } from './marketgate.js';
import { clamp, present } from './menus.js';
import { relay } from './inplace.js';
import type {
  IndexState, MarketGate, PluginRow, SourceAddResult, SourceCheckOk, SourceCheckResult, SourceEditResult, SourceKeyView, SourceRefusalView, SourceRowView, SourcesView,
} from '../shared/hostui';
import type { PageContext } from './settings.js';

const INPUT_STYLE = 'flex:1;min-width:0;background:none;border:0;outline:0;color:inherit;font:inherit;padding:0';
/** The board's quote rule: a name inside “…” has its own quote marks turned into closing quotes (the host's `quoted`, market/sources.ts). */
export const quoted = (name: string): string => name.replace(/["“]/g, '”');
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
/** "A", "A and B", "A, B and C". */
const listOf = (names: readonly string[]): string => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
const hoursWord = (h: number): string => (h === 1 ? 'every hour' : `every ${h} hours`);

// ---- what a plugin row shows of its source --------------------------------------------------------------------------------------------------

/** A source's index address as the host sends it (`host/path`): where the removed rows break (a `<wbr>` after each dot and slash, as the board draws them). */
function wrapped(el: HTMLElement, address: string): void {
  el.replaceChildren();
  address.split(/(?<=[./])/).forEach(part => { el.append(document.createTextNode(part)); el.append(document.createElement('wbr')); });
  el.lastChild?.remove(); // no break after the final piece
}

/** The line under a plugin's name: the source's name; for a plugin turned off with its source, the address (the warn line). Undefined: the host names no source. */
export function sourceLine(r: PluginRow): HTMLElement | undefined {
  const s = r.source;
  if (s === undefined) return undefined;
  if ('off' in s) { const el = $(tpl('src-line-off'), '.num'); wrapped(el, s.address); return el; }
  if (s.id === 'official') return $(tpl('src-line-official'), '.num'); // the product's own name: it wraps after "EVE-Cyno", never inside it
  const el = $(tpl('src-line'), '.num');
  el.textContent = s.name;
  el.title = s.name;
  return el;
}

export const sourceOff = (r: PluginRow): boolean => r.source !== undefined && 'off' in r.source;
export const offTag = (r: PluginRow): HTMLElement => $(tpl(r.source !== undefined && 'off' in r.source && r.source.off === 'unknown' ? 'src-tag-unknown' : 'src-tag-removed'), '.tag');

/** The actions of a plugin turned off with its source: "Add the source again" (opens the Add dialog with the address) and Uninstall. */
export function offActions(r: PluginRow, again: (address: string) => void, uninstall: (from: HTMLElement) => void): HTMLElement {
  const cell = $(tpl('src-act-off'), 'div');
  const [add, del] = [...cell.querySelectorAll<HTMLElement>('.btn')];
  const address = r.source !== undefined && 'off' in r.source ? r.source.address : '';
  add.dataset.focus = `again-${r.id}`;
  add.setAttribute('aria-label', `Add the source of ${r.name} again`);
  press(add, () => { again(address); });
  del.dataset.focus = `del-${r.id}`;
  del.setAttribute('aria-label', `Uninstall ${r.name}`);
  if (r.removable) press(del, () => { uninstall(del); }); else del.hidden = true;
  return cell;
}

// ---- the slab and the dialogs --------------------------------------------------------------------------------------------------------------------

export type SourcesHandle = {
  destroy(): void;
  /** The width mode changed: the slab and an open Add dialog take the other board's columns and width; what is in them stays. */
  relayout(): void;
  /** Puts the banners above the plugin table `first` and the note and the slab right under it; returns the slab's element (the developer slab goes under that). */
  place(first: Element | undefined): Element;
  rows(v: PluginRow[]): void;
  again(address: string): void;
};

type Draft = { name: string; indexUrl: string; keys: string[] };

/** The state tag of a private row: up to date, out of date, not verified, not reachable, checking. */
function tagId(state: IndexState, gate: MarketGate, checksOn: boolean): string {
  if (state.phase === 'checking' || (state.phase === 'idle' && state.held === null && checksOn)) return 'src-tag-checking';
  const off = offOf({ state, gate });
  if (off === 'unverified' || off === 'older') return 'src-tag-bad';
  if (off === 'offline') return 'src-tag-off';
  if (off === 'stale') return 'src-tag-old';
  return 'src-tag-ok';
}

/** The official row's tag: "Not published yet" while no list was ever held and nothing went wrong (the slab stays), else as a private row's. */
function officialTag(v: SourcesView): string {
  const s = v.official.state;
  if (s.held === null && (s.phase === 'idle' || (s.phase === 'error' && s.reason === 'unconfigured')) && v.official.gate === 'none') return 'src-tag-notpub';
  return tagId(s, v.official.gate, v.checksOn);
}

/** `every 4 hours` in a template's sentence becomes the host's number (the code constant INDEX_EVERY_MS). */
function withHours(root: Element, hours: number): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.textContent !== null && /every \d+ hours/.test(n.textContent)) n.textContent = n.textContent.replace(/every \d+ hours/, hoursWord(hours));
  }
}

/** The 64 hex characters of a fingerprint as the board prints them: eight groups of eight, four to a line. */
function fingerprintTo(el: HTMLElement, fp: string): void {
  const g = fp.match(/.{1,8}/g) ?? [];
  el.replaceChildren(document.createTextNode(g.slice(0, 4).join(' ')), document.createElement('br'), document.createTextNode(g.slice(4).join(' ')));
}

const keyIdsOf = (keys: readonly SourceKeyView[]): string => keys.map(k => k.keyId).join(', ');
/** The address a plugin of a removed source asks the Add dialog to start from: the host and path of the record, as an index address. */
const indexUrlOf = (address: string): string => (address === '' ? '' : `https://${address}/index.json`);

// A Home tile whose source is gone asks for the Add dialog with its address filled in: the page opens it once its rows are in.
let wantedAgain: string | undefined;
export function requestAgain(address: string): void { wantedAgain = address; }

export function mountSources(page: HTMLElement, ctx: PageContext): SourcesHandle {
  const win = $(document, '.win');
  let gone = false;
  let view: SourcesView | null = null;
  let plugins: PluginRow[] = [];
  const checking = new Set<string>(); // sources (and 'official') whose Check now has not answered yet
  const top = document.createElement('div'); // the banners above the plugin table
  top.dataset.srcTop = '';
  const after = document.createElement('div'); // the note under the plugin table
  after.dataset.srcAfter = '';
  const slabHost = document.createElement('div');
  slabHost.dataset.srcSlab = '';
  page.append(top, after, slabHost);

  const refresh = (): Promise<void> => call('market.sources.list', {}).then(v => { if (!gone) { view = v; draw(); drawNotes(); } }).catch(() => {});

  // ---- the slab --------------------------------------------------------------------------------------------------------------------------

  const firstFocus = (k: string): HTMLElement | null => slabHost.querySelector<HTMLElement>(`[data-focus="${CSS.escape(k)}"]`);

  function setCell(cell: HTMLElement, id: string): void { cell.replaceChildren($(tpl(id), '.tag')); }

  function hostCell(cell: HTMLElement, address: string, full: string): void {
    const s = $(cell, 'span');
    s.title = full;
    s.textContent = address;
  }

  function draw(): void {
    const v = view;
    if (!v || gone) return;
    const held = document.activeElement instanceof HTMLElement && slabHost.contains(document.activeElement) ? document.activeElement.dataset.focus ?? null : null;
    slabHost.replaceChildren(slabEl(v));
    if (held !== null) firstFocus(held)?.focus({ preventScroll: true });
  }

  function slabEl(v: SourcesView): HTMLElement {
    const narrow = ctx.narrow();
    const slab = $(tpl(narrow ? 'src-slab-n' : 'src-slab'), '.slab');
    const tbl = $(slab, '.tbl');
    const cols = narrow ? 3 : 5;
    const cells = [...tbl.children] as HTMLElement[];
    for (const c of cells.slice(cols * 2)) c.remove(); // the narrow board draws three private rows: only the header and the official row stay, the rows below come from the host
    const head = $(slab, ':scope > div');
    const count = $(head, '.num');
    count.textContent = `${v.sources.length} of ${v.limit} private sources`;
    const add = $(head, '.btn');
    add.dataset.focus = 'src-add';
    const full = v.sources.length >= v.limit;
    if (full) {
      add.classList.remove('g');
      add.classList.add('dis');
      add.setAttribute('aria-disabled', 'true');
      add.title = `You can add at most ${v.limit} private sources. Remove one to add another.`; // the board's title at the limit
    } else press(add, () => { void openAdd(null, add); });

    // the official row: its host and path, its state and Check now
    const off = [...tbl.children].slice(cols) as HTMLElement[];
    $(off[0], '.pn2').title = v.official.name;
    if (narrow) hostCell($(off[0], '.num'), v.official.address, v.official.address); else hostCell(off[1], v.official.address, v.official.address);
    const offState = narrow ? off[1] : off[3];
    const offAct = narrow ? off[2] : off[4];
    setCell(offState, officialTag(v));
    wireCheck($(offAct, '.btn'), 'official', v.official.name, () => call('market.check', { manual: true }));

    for (const r of v.sources) tbl.append(...rowCells(r, v));
    if (!narrow) noteOf(slab, v);
    return slab;
  }

  /** Check now: one host call; the row says "Checking" until it answers. */
  function wireCheck(btn: HTMLElement, key: string, name: string, run: () => Promise<unknown>): void {
    btn.dataset.focus = `src-check-${key}`;
    btn.setAttribute('aria-label', `Check ${name} now`);
    if (checking.has(key)) { btn.classList.add('dis'); btn.setAttribute('aria-disabled', 'true'); return; }
    press(btn, () => {
      if (checking.has(key)) return;
      checking.add(key);
      draw();
      void run().catch(() => {}).then(() => { checking.delete(key); if (!gone) void refresh(); });
    });
  }

  function rowCells(r: SourceRowView, v: SourcesView): HTMLElement[] {
    const narrow = ctx.narrow();
    const cells = [...tpl(narrow ? 'src-row-n' : 'src-row').children] as HTMLElement[];
    const [nameC] = cells;
    if (narrow) {
      const pn = $(nameC, '.pn2');
      setLabel(pn, r.name);
      pn.title = r.name;
      const host = $(nameC, '.num span');
      host.title = r.indexUrl;
      host.textContent = r.address;
    } else {
      const nm = $(nameC, '.pn2 > span');
      nm.title = r.name;
      nm.textContent = r.name;
      hostCell(cells[1], r.address, r.indexUrl);
      $(cells[2], '.num').textContent = r.keys[0]?.keyId ?? '';
      if (r.keys.length > 1) $(cells[2], '.num').title = keyIdsOf(r.keys);
    }
    const stC = narrow ? cells[1] : cells[3];
    const actC = narrow ? cells[2] : cells[4];
    setCell(stC, checking.has(r.id) ? 'src-tag-checking' : tagId(r.state, r.gate, v.checksOn));
    const [check, more] = [...actC.querySelectorAll<HTMLElement>('.btn, .ib')];
    wireCheck(check, r.id, r.name, () => call('market.sources.check', { id: r.id }));
    more.dataset.focus = `src-more-${r.id}`;
    more.setAttribute('aria-label', `More for ${r.name}`);
    press(more, () => { void openRowMenu(r, more); });
    return cells;
  }

  /** The note under the slab: what the sources file says, the limit, the empty list, or what a source sees (the hours are the host's constant). */
  function noteOf(slab: HTMLElement, v: SourcesView): void {
    const note = $(slab, ':scope > .note');
    const icon = v.setAside ? 'warn' : v.sources.length >= v.limit || v.sources.length === 0 ? 'info' : 'shield';
    note.querySelector('use')?.setAttribute('href', `#i-${icon}`);
    const span = $(note, 'span');
    if (v.setAside) span.textContent = 'Plugin sources could not be read. Plugins from them stay off until you add their sources again. The damaged file was set aside and the list above starts empty.';
    else if (v.sources.length >= v.limit) span.textContent = `You can have at most ${v.limit} private sources. Each one is checked ${hoursWord(v.everyHours)}. Remove one to add another.`;
    else if (v.sources.length === 0) span.textContent = 'No private sources yet. A group can run its own plugin source. Add one only if its operators gave you the address and the public key.';
    else span.textContent = `EVE-Cyno does not review plugins from private sources. A source sees your IP address, when the app checks it automatically (at start, then ${hoursWord(v.everyHours)}) and when you check by hand, and which plugin archives you download.`;
  }

  // ---- the banners and the note of the plugin table --------------------------------------------------------------------------------------

  function drawNotes(): void {
    if (gone) return;
    const removed = new Map<string, string[]>(); // address -> plugin names (turned off, the user removed the source)
    let unknown = false;
    for (const r of plugins) {
      if (r.source === undefined || !('off' in r.source)) continue;
      if (r.source.off === 'unknown') { unknown = true; continue; }
      removed.set(r.source.address, [...(removed.get(r.source.address) ?? []), r.name]);
    }
    const banners: HTMLElement[] = [];
    if (view?.setAside === true) {
      const n = $(tpl('src-note-damaged'), '.note');
      banners.push(n);
    }
    for (const [address, names] of removed) {
      const n = $(tpl('src-note-removed'), '.note');
      const one = names.length === 1;
      $(n, 'span').textContent = `The source at ${address} was removed. ${listOf(names)} ${one ? 'is' : 'are'} turned off and ${one ? 'its' : 'their'} data is kept. Add the source again to turn ${one ? 'it' : 'them'} on, or uninstall ${one ? 'it' : 'them'}.`;
      banners.push(n);
    }
    top.replaceChildren(...banners);
    after.replaceChildren(...(unknown ? [$(tpl('src-note-unknown'), '.note')] : []));
  }

  // ---- the row menu ----------------------------------------------------------------------------------------------------------------------

  async function openRowMenu(r: SourceRowView, from: HTMLElement): Promise<void> {
    const menu = $(tpl('src-menu'), '.menu');
    setLabel($(menu, '.mh'), r.name);
    const [check, key, rm] = [...menu.querySelectorAll<HTMLElement>('.mi')];
    check.dataset.act = 'check';
    key.dataset.act = 'key';
    rm.dataset.act = 'remove';
    from.classList.add('on'); // the board draws the opener of an open menu with `on`
    const popup = await present(menu, from, m => {
      const b = from.getBoundingClientRect();
      m.style.left = '';
      m.style.right = `${Math.max(4, window.innerWidth - b.right)}px`;
      m.style.top = `${b.bottom + 4}px`;
      clamp(m);
    }, act => {
      if (act === 'check') { if (!checking.has(r.id)) { checking.add(r.id); draw(); void call('market.sources.check', { id: r.id }).catch(() => {}).then(() => { checking.delete(r.id); if (!gone) void refresh(); }); } }
      else if (act === 'key') void openKey(r, from);
      else if (act === 'remove') void openRemove(r, from);
    }).catch(() => undefined);
    if (popup === undefined) { from.classList.remove('on'); return; }
    const close = popup.close.bind(popup);
    popup.close = (): void => { close(); from.classList.remove('on'); };
  }

  // ---- the dialog frame -----------------------------------------------------------------------------------------------------------------------

  type Modal = { scrim: HTMLElement; opener: HTMLElement | null; seq: number };
  let modal: Modal | null = null;
  let seq = 0;

  async function openModal(opener: HTMLElement | null, first: () => void): Promise<boolean> {
    if (modal) return false;
    const m: Modal = { scrim: undefined as unknown as HTMLElement, opener, seq: ++seq };
    modal = m;
    closeAllPopups();
    try {
      await withLayer(() => {
        if (gone || modal !== m) throw new Error('page gone');
        m.scrim = $(tpl('scrim-below'), '.scrim');
        win.append(m.scrim);
        holdInert(win, true);
        first();
      });
      return true;
    } catch { if (modal === m) modal = null; return false; } // a permission prompt is on screen: nothing opens beside it
  }

  function closeModal(): void {
    const m = modal;
    if (!m) return;
    modal = null;
    seq++; // an answer that comes later is not for a dialog that is gone
    leaveScrim(m.scrim);
    holdInert(win, false);
    releaseLayer();
    const back = m.opener?.isConnected ? m.opener : document.querySelector<HTMLElement>('.snav .si.on, .stabs .on');
    back?.focus({ preventScroll: true });
  }

  /** Draws `el` as the dialog (replacing the state shown); Escape cancels, Tab stays inside. */
  function show(el: HTMLElement, focus: HTMLElement | null): void {
    const m = modal;
    if (!m) return;
    el.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeModal(); } });
    m.scrim.replaceChildren(el);
    trap(el);
    (focus ?? $(el, '.dlg-f .btn')).focus({ preventScroll: true });
  }

  /** The footer's two buttons: Cancel and the primary one. The primary one is off with `dis` and does nothing then. */
  function footer(el: HTMLElement, go: () => void): { cancel: HTMLElement; main: HTMLElement; on(v: boolean): void } {
    const [cancel, main] = [...el.querySelectorAll<HTMLElement>('.dlg-f .btn')];
    press(cancel, closeModal);
    press(main, () => { if (!main.classList.contains('dis')) go(); });
    const on = (v: boolean): void => { main.classList.toggle('dis', !v); main.setAttribute('aria-disabled', String(!v)); };
    return { cancel, main, on };
  }

  /** An `.inp` that the board draws as text becomes a real input in it; typing changes the draft. */
  function realInput(host: HTMLElement, o: { label: string; value: string; placeholder: string; onInput: (v: string) => void; onEnter: () => void }): HTMLInputElement {
    const input = document.createElement('input');
    input.setAttribute('data-repo-only', 'true');
    input.style.cssText = INPUT_STYLE;
    input.setAttribute('aria-label', o.label);
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.placeholder = o.placeholder;
    input.value = o.value;
    host.replaceChildren(input);
    host.removeAttribute('aria-label');
    host.style.color = ''; // the input's own text colour is the text's
    input.addEventListener('input', () => { o.onInput(input.value); });
    input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.repeat) { e.preventDefault(); o.onEnter(); } });
    input.addEventListener('focus', () => { host.classList.add('f'); });
    input.addEventListener('blur', () => { host.classList.remove('f'); });
    return input;
  }

  /** A field block's parts: the label, the box around the `.inp`, the `.inp`. */
  const fieldsOf = (el: HTMLElement): HTMLElement[] => [...el.querySelectorAll<HTMLElement>('.dlg-b > div')].filter(d => d.firstElementChild?.classList.contains('lbl'));
  const hrs = (slab: HTMLElement): HTMLElement[] => [...slab.querySelectorAll<HTMLElement>(':scope > .hr')];
  /** The second key's own block: label, box and refusal line of the board's fragment, placed after the first key's block. */
  const secondKeyBlock = (after: HTMLElement): HTMLElement => { const b = tpl('src-key2').firstElementChild as HTMLElement; calmBlock(b); after.after(b); return b; };
  /** A key block without a refusal: the board's red box and line are taken off. */
  function calmBlock(b: HTMLElement): void { for (const e of b.querySelectorAll('.err')) e.remove(); b.querySelector('.fld')?.classList.remove('fld', 'bad'); }
  /** A key block with the host's finished lines (none: calm); a block that was calmed gets the board's red box and line back. */
  function refuseBlock(b: HTMLElement, list: SourceRefusalView[]): void {
    if (list.length === 0) { calmBlock(b); return; }
    let first = b.querySelector<HTMLElement>('.err');
    const box = b.querySelector<HTMLElement>(':scope > div[style*="display:block"]');
    if (!first && box) { first = $(tpl('src-key2'), '.err'); box.after(first); }
    if (!first) return;
    box?.classList.add('fld', 'bad');
    let prev = first;
    list.forEach((x, k) => { const e = k === 0 ? first : first.cloneNode(true) as HTMLElement; setLabel(e, x.text); if (k > 0) { prev.after(e); prev = e; } });
  }
  /** The second block takes the "same key" refusal (key_duplicate), the first one the rest; with no second block the first takes all. */
  function refuseKeys(first: HTMLElement, second: HTMLElement | null, list: SourceRefusalView[]): void {
    const dup = second === null ? [] : list.filter(x => x.code === 'key_duplicate');
    refuseBlock(first, list.filter(x => !dup.includes(x)));
    if (second !== null) refuseBlock(second, dup);
  }
  const hrSet = (hr: HTMLElement, label: string, value: string | null): void => { $(hr, '.lbl').textContent = label; if (value !== null) hr.children[1].textContent = value; };

  /** The fingerprint rows of a result, one pair per key (`label` names the id row). */
  function keyRows(idRow: HTMLElement, fpRow: HTMLElement, keys: readonly SourceKeyView[], labels: (i: number) => string, fpLabel = 'Fingerprint'): void {
    let anchor: HTMLElement = fpRow;
    keys.forEach((k, i) => {
      const id = i === 0 ? idRow : idRow.cloneNode(true) as HTMLElement;
      const fp = i === 0 ? fpRow : fpRow.cloneNode(true) as HTMLElement;
      hrSet(id, labels(i), k.keyId);
      hrSet(fp, fpLabel, null);
      fingerprintTo(fp.children[1] as HTMLElement, k.fingerprint);
      if (i > 0) { anchor.after(id); id.after(fp); anchor = fp; }
    });
  }

  /** The Add dialog's width, 40px less on the narrow board. */
  const dialogWidth = (): string => (ctx.narrow() ? '560px' : '600px');
  let sized: HTMLElement | null = null; // the Add dialog drawn last

  // ---- Add source ------------------------------------------------------------------------------------------------------------------------

  async function openAdd(prefill: string | null, opener: HTMLElement | null): Promise<void> {
    const v = view ?? await call('market.sources.list', {}).catch(() => null);
    if (v === null) return;
    const hours = v.everyHours;
    const draft: Draft = { name: '', indexUrl: prefill ?? '', keys: [''] };
    type Stage = { kind: 'form'; refusals: SourceRefusalView[]; fail?: string } | { kind: 'checking' } | { kind: 'fail'; text: string; reason: string } | { kind: 'result'; ok: SourceCheckOk } | { kind: 'restore'; ok: SourceCheckOk };
    const width = (el: HTMLElement): void => { sized = el; el.style.width = dialogWidth(); el.style.maxWidth = 'calc(100% - 32px)'; };

    const checkIt = (): void => {
      const mine = ++seq;
      if (modal) modal.seq = mine;
      stage({ kind: 'checking' });
      void call('market.sources.check', { name: draft.name, indexUrl: draft.indexUrl, keys: draft.keys.filter(k => k.trim() !== '') }).then((res: SourceCheckResult | unknown) => {
        if (gone || modal === null || modal.seq !== mine) return;
        const r = res as SourceCheckResult;
        if (r.ok) stage(r.restore !== undefined ? { kind: 'restore', ok: r } : { kind: 'result', ok: r });
        else if ('refusals' in r) stage({ kind: 'form', refusals: r.refusals });
        else stage({ kind: 'fail', text: r.text, reason: r.reason });
      }, () => { if (!gone && modal !== null && modal.seq === mine) stage({ kind: 'fail', text: '', reason: 'unreachable' }); });
    };

    const addIt = (restore: boolean): void => {
      const mine = modal?.seq ?? 0;
      stage({ kind: 'checking' });
      void call('market.sources.add', { name: draft.name, indexUrl: draft.indexUrl, keys: draft.keys.filter(k => k.trim() !== ''), ...(restore ? { restore: true } : {}) }).then((res: SourceAddResult) => {
        if (gone || modal === null || modal.seq !== mine) return;
        if (res.ok) { closeModal(); void refresh(); return; }
        if ('refusals' in res) stage({ kind: 'form', refusals: res.refusals });
        else stage({ kind: 'fail', text: res.text, reason: res.reason });
      }, () => { if (!gone && modal !== null && modal.seq === mine) stage({ kind: 'form', refusals: [] }); });
    };

    function stage(s: Stage): void {
      if (!modal) return;
      if (s.kind === 'form') drawForm(s.refusals);
      else if (s.kind === 'checking') drawLocked();
      else if (s.kind === 'fail') drawFail(s);
      else if (s.kind === 'restore') drawRestore(s.ok);
      else drawResult(s.ok);
    }

    /** The editable fields of the form states: real inputs in the board's `.inp`s, a second key box on request. */
    function fieldInputs(el: HTMLElement, onChange: () => void, submit: () => void): HTMLInputElement[] {
      const [fName, fUrl, fKey] = fieldsOf(el);
      const inputs: HTMLInputElement[] = [];
      const keyBlocks: HTMLElement[] = [fKey];
      const mk = (f: HTMLElement, label: string, ph: string, get: () => string, set: (s: string) => void, field: string, host: HTMLElement = $(f, '.inp')): HTMLInputElement => {
        const input = realInput(host, { label, value: get(), placeholder: ph, onInput: s => { set(s); for (const b of field === 'keys' ? keyBlocks : [f]) clearField(b, field); onChange(); }, onEnter: submit });
        input.dataset.focus = `src-in-${field}`;
        inputs.push(input);
        return input;
      };
      mk(fName, 'Name', 'Name of the source', () => draft.name, s => { draft.name = s; }, 'name');
      mk(fUrl, 'Index address', 'https://example.org/eve-cyno/index.json', () => draft.indexUrl, s => { draft.indexUrl = s; }, 'indexUrl');
      const keyInput = (block: HTMLElement, i: number): void => {
        mk(block, i === 0 ? 'Public key' : 'Second public key, the standby', 'Minisign public key, starts with RW', () => draft.keys[i] ?? '', s => { draft.keys[i] = s; }, 'keys', $(block, '.inp'));
      };
      keyInput(fKey, 0);
      if (draft.keys.length > 1) {
        const second = secondKeyBlock(fKey);
        keyBlocks.push(second);
        keyInput(second, 1);
      }
      const more = fKey.querySelector<HTMLElement>('.btn.sm');
      if (more) {
        if (draft.keys.length > 1) more.parentElement?.remove();
        else { more.dataset.focus = 'src-second'; press(more, () => { draft.keys.push(''); drawForm(currentRefusals); inputsOf()[3]?.focus(); }); }
      }
      return inputs;
    }
    let currentRefusals: SourceRefusalView[] = [];
    const inputsOf = (): HTMLInputElement[] => [...(modal?.scrim.querySelectorAll<HTMLInputElement>('input[data-repo-only]') ?? [])];
    /** Typing in a field takes its refusal away (the board: the field turns red until it is changed). */
    function clearField(f: HTMLElement, field: string): void {
      currentRefusals = currentRefusals.filter(r => r.field !== field);
      for (const e of f.querySelectorAll('.err')) e.remove();
      for (const w of f.querySelectorAll('.fld')) w.classList.remove('fld', 'bad');
    }

    function drawForm(refusals: SourceRefusalView[]): void {
      currentRefusals = refusals;
      const bad = refusals.length > 0;
      const el = $(tpl(bad ? 'src-dlg-add-bad' : 'src-dlg-add'), '.dlg');
      width(el);
      const main = (): void => { if (ready()) checkIt(); };
      const inputs = fieldInputs(el, () => f.on(ready()), main);
      if (bad) {
        const fields = fieldsOf(el);
        refuseKeys(fields[2], fields[3] ?? null, refusals.filter(r => r.field === 'keys'));
        (['name', 'indexUrl'] as const).forEach((name, i) => {
          const box = fields[i];
          const mine = refusals.filter(r => r.field === name);
          const errTpl = box.querySelector<HTMLElement>('.err');
          const wrap = box.querySelector<HTMLElement>('.fld');
          if (mine.length === 0) { errTpl?.remove(); wrap?.classList.remove('fld', 'bad'); return; }
          mine.forEach((r, k) => {
            const e = k === 0 ? errTpl! : errTpl!.cloneNode(true) as HTMLElement;
            setLabel(e, r.text);
            if (k > 0) box.append(e);
          });
        });
        const rest = refusals.filter(r => r.field === 'sources');
        if (rest.length > 0) { // the limit (a race with another window): no field of its own on the board, so its line is the board's failure line
          const line = $(tpl('src-dlg-add-fail'), '.stl');
          $(line, 'span').textContent = rest.map(r => r.text).join(' ');
          $(el, '.dlg-b').append(line);
        }
      }
      withHours(el, hours);
      const f = footer(el, main);
      f.on(ready());
      show(el, inputs[0]);
    }
    const ready = (): boolean => draft.name.trim() !== '' && draft.indexUrl.trim() !== '' && draft.keys.some(k => k.trim() !== '') && currentRefusals.length === 0;

    /** The fields as text, locked ("Checking the source"): the dialog of the check and of the add. */
    function drawLocked(): void {
      const el = $(tpl('src-dlg-add-lock'), '.dlg');
      width(el);
      const [fName, fUrl, fKey] = fieldsOf(el);
      $(fName, '.inp').textContent = draft.name;
      $(fUrl, '.inp').textContent = draft.indexUrl;
      const keys = draft.keys.filter(k => k.trim() !== '');
      $(fKey, '.inp').textContent = keys[0] ?? '';
      if (keys.length > 1) $(secondKeyBlock(fKey), '.inp').textContent = keys[1];
      withHours(el, hours);
      const f = footer(el, () => {});
      f.on(false);
      show(el, f.cancel);
    }

    function drawFail(s: { text: string; reason: string }): void {
      const el = $(tpl('src-dlg-add-fail'), '.dlg');
      width(el);
      const inputs = fieldInputs(el, () => {}, checkIt);
      const line = $(el, '.stl');
      line.querySelector('use')?.setAttribute('href', s.reason === 'unreachable' ? '#i-wifioff' : '#i-shieldx');
      $(line, 'span').textContent = s.text;
      const f = footer(el, checkIt);
      f.on(ready0());
      show(el, f.main);
      void inputs;
    }
    const ready0 = (): boolean => draft.name.trim() !== '' && draft.indexUrl.trim() !== '' && draft.keys.some(k => k.trim() !== '');

    function drawResult(ok: SourceCheckOk): void {
      const el = $(tpl('src-dlg-add-ok'), '.dlg');
      width(el);
      const two = ok.keys.length > 1;
      $(el, '.stl.ok span').textContent = two ? 'The list is signed by the first key. The second key is pinned as the standby.' : 'The list is signed by the key you pasted.';
      const slab = $(el, '.slab');
      const [name, address, idRow, fpRow, lists] = hrs(slab);
      hrSet(name, 'Name', draft.name.trim());
      hrSet(address, 'Address', addressOfDraft());
      keyRows(idRow, fpRow, ok.keys, i => (two ? (i === 0 ? 'Primary key id' : 'Standby key id') : 'Key id'));
      hrSet(lists, 'Lists', plural(ok.listings, 'plugin', 'plugins'));
      if (two) { const n = el.querySelectorAll('.note')[0]; $(n, 'span').textContent += ' Check both keys.'; }
      withHours(el, hours);
      const f = footer(el, () => { addIt(false); });
      show(el, f.main);
    }

    function drawRestore(ok: SourceCheckOk): void {
      const el = $(tpl('src-dlg-add-restore'), '.dlg');
      width(el);
      const slab = $(el, '.slab');
      const [name, address, oldKey, newKey, newFp] = hrs(slab);
      hrSet(name, 'Name', draft.name.trim());
      hrSet(address, 'Address', addressOfDraft());
      hrSet(oldKey, 'Old key id', null);
      (oldKey.children[1] as HTMLElement).replaceChildren(...(ok.restore?.keys ?? []).flatMap((k, i) => { // each old key: its id, then its fingerprint as the new key's is printed
        const fp = document.createElement('span');
        fingerprintTo(fp, k.fingerprint);
        return [...(i > 0 ? [document.createElement('br')] : []), document.createTextNode(k.keyId), document.createElement('br'), fp];
      }));
      keyRows(newKey, newFp, ok.keys, () => 'New key id', 'New fingerprint');
      const opts = [...el.querySelectorAll<HTMLElement>('.opt')];
      $(opts[0], '.d').textContent = `${listOf((ok.restore?.plugins ?? []).map(p => p.name))} ${(ok.restore?.plugins.length ?? 0) === 1 ? 'comes' : 'come'} back as ${(ok.restore?.plugins.length ?? 0) === 1 ? 'it was' : 'they were'}, now bound to the new key.`;
      let choice: 'restore' | 'new' | null = null;
      const f = footer(el, () => { if (choice !== null) addIt(choice === 'restore'); });
      f.on(false);
      opts.forEach((o, i) => {
        o.dataset.focus = i === 0 ? 'src-restore' : 'src-new';
        o.setAttribute('role', 'radio');
        o.setAttribute('aria-checked', 'false');
        press(o, () => {
          choice = i === 0 ? 'restore' : 'new';
          opts.forEach((p, k) => { p.classList.toggle('on', k === i); p.querySelector('.rad')?.classList.toggle('on', k === i); p.setAttribute('aria-checked', String(k === i)); });
          f.on(true);
        });
        o.setAttribute('role', 'radio'); // `press` sets role=button
      });
      withHours(el, hours);
      show(el, opts[0]);
    }

    const addressOfDraft = (): string => {
      try { const u = new URL(draft.indexUrl.trim()); return `${u.host}${u.pathname.replace(/\/index\.json$/, '').replace(/\/+$/, '')}`; } catch { return draft.indexUrl.trim(); }
    };

    await openModal(opener, () => { drawForm([]); });
  }

  // ---- Change key ------------------------------------------------------------------------------------------------------------------------

  async function openKey(r: SourceRowView, opener: HTMLElement | null): Promise<void> {
    const keys: string[] = [''];
    let refused: SourceRefusalView[] = [];
    const width = (el: HTMLElement): void => { el.style.width = '560px'; el.style.maxWidth = 'calc(100% - 32px)'; };
    const given = (): string[] => keys.filter(k => k.trim() !== '');

    const head = (el: HTMLElement): void => { // the three rows that name the source (same in every state)
      const [name, address, current] = hrs($(el, '.dlg-b > .slab'));
      hrSet(name, 'Source', r.name);
      hrSet(address, 'Address', r.address);
      hrSet(current, 'Current key', keyIdsOf(r.keys));
    };
    const stl = (el: HTMLElement, icon: string, text: string): void => { const l = $(el, '.stl'); l.querySelector('use')?.setAttribute('href', `#i-${icon}`); $(l, 'span').textContent = text; };

    const checkIt = (): void => {
      const mine = ++seq;
      if (modal) modal.seq = mine;
      drawLocked();
      void call('market.sources.check', { id: r.id, keys: given() }).then(res => {
        if (gone || modal === null || modal.seq !== mine) return;
        const x = res as SourceCheckResult;
        if (x.ok) drawResult(x);
        else if ('refusals' in x) { refused = x.refusals; drawForm(); }
        else drawFail(x.text);
      }, () => { if (!gone && modal !== null && modal.seq === mine) drawFail(''); });
    };
    const changeIt = (): void => {
      const mine = modal?.seq ?? 0;
      drawLocked();
      void call('market.sources.edit', { id: r.id, keys: given() }).then((res: SourceEditResult) => {
        if (gone || modal === null || modal.seq !== mine) return;
        if (res.ok) { closeModal(); void refresh(); return; }
        if ('refusals' in res) { refused = res.refusals; drawForm(); } else drawFail(res.text);
      }, () => { if (!gone && modal !== null && modal.seq === mine) drawForm(); });
    };

    function inputs(el: HTMLElement, onChange: () => void, go: () => void): HTMLInputElement[] {
      const box = fieldsOf(el)[0];
      const out: HTMLInputElement[] = [];
      const blocks: HTMLElement[] = [box];
      const one = (inp: HTMLElement, i: number): void => {
        const input = realInput(inp, { label: i === 0 ? 'New public key' : 'Second public key, the standby', value: keys[i] ?? '', placeholder: 'Minisign public key, starts with RW', onInput: s => { keys[i] = s; refused = []; for (const b of blocks) calmBlock(b); onChange(); }, onEnter: go });
        input.dataset.focus = `key-in-${i}`;
        out.push(input);
      };
      one($(box, '.inp'), 0);
      if (keys.length > 1) {
        const second = secondKeyBlock(box);
        blocks.push(second);
        one($(second, '.inp'), 1);
      }
      const more = box.querySelector<HTMLElement>('.btn.sm');
      if (more) {
        if (keys.length > 1) more.parentElement?.remove();
        else { more.dataset.focus = 'key-second'; press(more, () => { keys.push(''); drawForm(); modal?.scrim.querySelectorAll('input')[1]?.focus(); }); }
      }
      return out;
    }

    function drawForm(): void {
      const bad = refused.length > 0;
      const el = $(tpl(bad ? 'src-dlg-key-bad' : 'src-dlg-key'), '.dlg');
      width(el);
      head(el);
      const go = (): void => { if (given().length > 0 && refused.length === 0) checkIt(); };
      const ins = inputs(el, () => f.on(given().length > 0 && refused.length === 0), go);
      if (bad) {
        refuseKeys(fieldsOf(el)[0], fieldsOf(el)[1] ?? null, refused);
      }
      const f = footer(el, go);
      f.on(given().length > 0 && refused.length === 0);
      show(el, ins[0]);
    }
    function drawLocked(): void {
      const el = $(tpl('src-dlg-key-lock'), '.dlg');
      width(el);
      head(el);
      const box = fieldsOf(el)[0];
      $(box, '.inp').textContent = given()[0] ?? '';
      if (given().length > 1) $(secondKeyBlock(box), '.inp').textContent = given()[1];
      const f = footer(el, () => {});
      f.on(false);
      show(el, f.cancel);
    }
    function drawFail(text: string): void {
      const el = $(tpl('src-dlg-key-fail'), '.dlg');
      width(el);
      head(el);
      const ins = inputs(el, () => {}, checkIt);
      $(el, '.stl span').textContent = text;
      const f = footer(el, checkIt);
      f.on(given().length > 0);
      show(el, f.main);
      void ins;
    }
    function drawResult(ok: SourceCheckOk): void {
      const el = $(tpl('src-dlg-key-ok'), '.dlg');
      width(el);
      head(el);
      const slabs = [...el.querySelectorAll<HTMLElement>('.dlg-b > .slab')];
      const [idRow, fpRow] = hrs(slabs[1]);
      keyRows(idRow, fpRow, ok.keys, i => (ok.keys.length > 1 ? (i === 0 ? 'New primary key id' : 'New standby key id') : 'New key id'));
      const f = footer(el, changeIt);
      show(el, f.main);
    }

    await openModal(opener, () => { drawForm(); });
  }

  // ---- Remove source ---------------------------------------------------------------------------------------------------------------------

  async function openRemove(r: SourceRowView, opener: HTMLElement | null): Promise<void> {
    const list = await call('plugins.list', {}).catch(() => plugins);
    const mine = list.filter(p => p.source !== undefined && 'id' in p.source && p.source.id === r.id);
    await openModal(opener, () => {
      const el = $(tpl(mine.length > 0 ? 'src-dlg-rm' : 'src-dlg-rm-none'), '.dlg');
      el.style.maxWidth = 'calc(100% - 32px)';
      if (mine.length === 0) el.style.width = '560px';
      const box = $(el, '.pbox');
      const nm = $(box, 'b');
      nm.textContent = r.name;
      nm.title = r.name;
      $(box, '.sub').textContent = `${r.address} · key ${r.keys[0]?.keyId ?? ''}`;
      $(el, 'h2').textContent = `Remove “${quoted(r.name)}”?`;
      if (mine.length > 0) {
        const reqs = [...el.querySelectorAll<HTMLElement>('.req')];
        const [sample, , kept] = reqs;
        for (const p of mine) {
          const row = sample.cloneNode(true) as HTMLElement;
          $(row, 'b').textContent = `Turned off: ${p.name} v${p.version}`;
          kept.before(row);
        }
        reqs[0].remove();
        reqs[1].remove();
      }
      const [cancel, go] = [...el.querySelectorAll<HTMLElement>('.dlg-f .btn')];
      press(cancel, closeModal);
      const shown = performance.now();
      pressArmed(go, () => {
        go.classList.add('dis');
        go.setAttribute('aria-disabled', 'true');
        void call('market.sources.remove', { id: r.id }).then(() => { if (!gone && modal !== null) closeModal(); void refresh(); }, (e: unknown) => {
          if ((e as { code?: string })?.code === 'not_found') { if (!gone && modal !== null) closeModal(); void refresh(); return; }
          go.classList.remove('dis');
          go.setAttribute('aria-disabled', 'false');
        });
      }, shown);
      show(el, cancel);
    });
  }

  const off = [on('market.changed', () => { void refresh(); })];
  void refresh();

  return {
    destroy(): void {
      gone = true;
      for (const f of off) f();
      closeModal();
      top.remove();
      after.remove();
      slabHost.remove();
    },
    relayout(): void {
      const slab = slabHost.firstElementChild;
      if (view && slab instanceof HTMLElement) relay(slab, slabEl(view));
      if (sized) sized.style.width = dialogWidth();
    },
    place(first: Element | undefined): Element {
      if (!first) return slabHost;
      // under the plugin table: its note, then this slab; the developer slab goes under this one (settings-plugins.ts)
      if (first.nextElementSibling !== after) first.after(after);
      if (after.nextElementSibling !== slabHost) after.after(slabHost);
      if (first.previousElementSibling !== top) first.before(top);
      return slabHost;
    },
    rows(v: PluginRow[]): void {
      plugins = v; drawNotes();
      if (wantedAgain !== undefined) { const a = wantedAgain; wantedAgain = undefined; void openAdd(indexUrlOf(a), null); }
    },
    again(address: string): void { void openAdd(indexUrlOf(address), null); },
  };
}
