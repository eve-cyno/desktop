// Settings > Plugins: one row per plugin in home order, with the On and Notifications switches, the status tag and the
// actions (Permissions, Settings, the trash, the More menu), and the uninstall dialog. The page clones the templates `pg-*` (board fragments of
// desktop-host-settings-plugins.html) and binds `plugins.list` / `plugins.changed`. It keeps no state of the plugins: every click is a host call and the page
// draws what the host says. Every name and every error line goes in as text. A row with an update on offer gets the Updates board's status tag and
// button, off with the reason while the install gate is closed; a revoked row never looks enabled: its switch is off, it offers Update to
// the fixed version (when one is listed) and Remove (not for a bundled plugin). The uninstall dialog keeps its own name and state: the plugin leaves the list
// while the run goes on, and a failed run is retried from the dialog or from its row.
import { call, on } from './bridge.js';
import { $, tpl, leaveScrim } from './dom.js';
import { press, pressArmed, setColor, setLabel } from './common.js';
import { closeAllPopups, releaseLayer, withLayer } from './layer.js';
import { holdInert, trap } from './prompt.js';
import { onMarketChange, updateOff, updateRow } from './marketgate.js';
import { KIND_WORD, cutVersion, updateKind } from './identity.js';
import { clamp, present } from './menus.js';
import { folderTag, mountDevSlab, placeDevSlab } from './settings-dev.js';
import { mountSources, offActions, offTag, sourceLine, sourceOff } from './settings-sources.js';
import type { PluginRow, UninstallState } from '../shared/hostui';
import type { PageContext, PageHandle } from './settings.js';

const COLS = ['name', 'ver', 'on', 'notif', 'status', 'act'] as const;
const FIRST_STEP = 'Closing its windows';
const START_FAILED = 'Uninstall failed: it could not be started.';
const LEFT_OVER = 'Uninstall failed';

type Dlg = { id: string; name: string; version: string; colorClass: string; popped: boolean; phase: 'confirm' | 'running' | 'failed'; step: number; label: string; error?: string };

// "Uninstall" of a tile or header menu: the Plugins page opens with the question for that plugin.
let wanted: string | undefined;
export function requestUninstall(id: string): void { wanted = id; }

export function mountPluginsPage(page: HTMLElement, ctx: PageContext): PageHandle {
  const win = $(document, '.win');
  let gone = false;
  let rows: PluginRow[] | null = null;
  let nodes: Node[] = [];
  let dlg: Dlg | null = null;
  let scrim: HTMLElement | undefined;
  let opener: HTMLElement | null = null;
  const srcs = mountSources(page, ctx); // The Plugin sources slab, its dialogs and the notes of the table

  const refresh = (): Promise<void> => call('plugins.list', {}).then(v => { if (!gone) { rows = v; render(); } }).catch(() => {});
  const quiet = (p: Promise<unknown>): void => { void p.catch(() => {}).then(() => { if (!gone) void refresh(); }); };
  /** The plugins whose `market.update` the host has not answered yet: one press, one call, through the redraws of the table. */
  const updating = new Set<string>();
  const askUpdate = (id: string): void => {
    if (updating.has(id)) return;
    updating.add(id);
    quiet(call('market.update', { id }).finally(() => { updating.delete(id); }));
  };

  // ---- the row ------------------------------------------------------------------------------------------------------------------------------------

  /** A switch: the board's `.tog`, a checkbox for the keyboard. A row of a run that has not finished has switches that do nothing. */
  function wireSwitch(tog: HTMLElement, label: string, isOn: boolean, key: string, live: boolean, change: () => void): void {
    tog.classList.toggle('on', isOn);
    tog.setAttribute('aria-label', label);
    tog.dataset.focus = key;
    if (live) press(tog, change);
    tog.setAttribute('role', 'checkbox'); // `press` sets role=button
    tog.setAttribute('aria-checked', String(isOn));
    if (!live) tog.setAttribute('aria-disabled', 'true');
  }

  function statusTag(r: PluginRow): HTMLElement | undefined {
    const stopped = r.uninstall?.phase === 'failed';
    const word = stopped ? LEFT_OVER : r.tag === 'disabled' ? 'Disabled' : r.tag === 'needsConsent' ? 'Needs permission' : r.tag === 'crashed' ? 'Crashed' : undefined;
    // Every cell has a value. A healthy plugin (on, not revoked, no update on offer, not being removed) says Running, in the quiet tag.
    const healthy = r.on && r.revoked !== true && r.update === undefined && r.uninstall === undefined;
    if (word === undefined && !healthy) return undefined;
    const tone = stopped || r.tag === 'crashed' ? 'bad' : r.tag === 'needsConsent' ? 'warn' : '';
    const el = document.createElement('span');
    el.className = 'tag';
    if (tone !== '') el.classList.add(tone); // the board's .tag.warn and .tag.bad
    el.textContent = word ?? 'Running';
    return el;
  }

  /** A row's Update (or Review) button: the board's `.btn.sm.g`; off, with the reason, while the install gate is closed. A press is a host call, from a click only. */
  function wireUpdate(btn: HTMLElement, r: PluginRow, word: string): void {
    setLabel(btn, word);
    btn.dataset.focus = `upd-${r.id}`;
    btn.setAttribute('aria-label', `${r.update?.review ? 'Review' : 'Update'} ${r.name}${r.update ? ` to ${r.update.version}` : ''}`);
    const why = updateOff();
    if (why !== null) {
      btn.classList.remove('g');
      btn.classList.add('dis');
      btn.setAttribute('aria-disabled', 'true');
      btn.title = why;
    } else press(btn, () => { askUpdate(r.id); });
  }

  function rowCells(r: PluginRow): HTMLElement[] {
    const revoked = r.revoked === true;
    const cells = [...tpl(revoked ? 'pg-row-revoked' : 'pg-row').children] as HTMLElement[];
    cells.forEach((c, i) => { c.dataset.plugin = r.id; c.dataset.col = COLS[i]; });
    const [nameC, verC, onC, notC, stC, actC] = cells;
    const run = r.uninstall !== undefined; // the plugin is being removed (or the removal stopped): only the trash still does something
    const pn = $(nameC, '.pn2');
    setColor(pn, r.colorClass);
    setLabel(pn, r.name);
    const offSrc = sourceOff(r); // Turned off with its source (removed, or not known): switches drawn off, the status says why, the actions are Add the source again and Uninstall
    const srcLine = sourceLine(r); // The source's name (or, for an off row, its address) under the name
    if (srcLine) nameC.append(srcLine);
    verC.textContent = `v${r.version}`;
    // A revoked plugin is never drawn on, whatever the user's switch says: enabling it is refused (the board draws the switch off and half dim).
    if (offSrc) { wireSwitch($(onC, '.tog'), `${r.name} is off: its source is gone`, false, `on-${r.id}`, false, () => {}); $(onC, '.tog').style.opacity = '.5'; }
    else if (revoked) wireSwitch($(onC, '.tog'), `${r.name} is revoked and cannot be enabled`, false, `on-${r.id}`, false, () => {});
    else wireSwitch($(onC, '.tog'), `${r.on ? 'Disable' : 'Enable'} ${r.name}`, r.on, `on-${r.id}`, !run, () => { quiet(call('plugin.enable', { id: r.id, on: !r.on })); });
    if (r.canNotify && !run) {
      if (offSrc) {
        $(notC, '.lbl').textContent = 'On';
        wireSwitch($(notC, '.tog'), `Notifications of ${r.name} are off while its source is gone`, true, `notif-${r.id}`, false, () => {});
      } else if (revoked) {
        // The revoked row's switch is drawn off and half dim, with no label; it does nothing: the plugin cannot run, so nothing is muted or unmuted for it
        wireSwitch($(notC, '.tog'), `Notifications of ${r.name} are off while it is revoked`, false, `notif-${r.id}`, false, () => {});
      } else {
        const lbl = $(notC, '.lbl');
        lbl.textContent = r.muted ? 'Muted' : 'On';
        wireSwitch($(notC, '.tog'), `${r.muted ? 'Unmute' : 'Mute'} notifications for ${r.name}`, !r.muted, `notif-${r.id}`, true, () => { quiet(call('notify.mute', { pluginId: r.id, on: !r.muted })); });
      }
    } else if (!run && !revoked) { // A plugin that asks for no notifications says so, muted, with no switch
      const na = document.createElement('span');
      na.className = 'sub'; // the board's dim 12 px text; the table cell's own colour wins over .sub, so the muted colour is set here
      na.style.color = 'var(--c-fg-muted)';
      na.textContent = 'Not used';
      notC.replaceChildren(na);
    } else notC.replaceChildren();
    if ((!r.on || offSrc) && !revoked) { // the board draws a disabled plugin dim, its Notifications switch half
      pn.style.color = 'var(--c-fg-muted)';
      $(pn, '.pd').style.opacity = '.5';
      if (notC.firstElementChild) notC.style.opacity = '.5';
    }
    const tag = statusTag(r);
    if (r.fromFolder === true) { // The board's "From folder" tag, with the status tag when there is one (a first prompt, a crash)
      stC.replaceChildren(folderTag(), ...(tag ? [tag] : []));
      if (tag) { stC.style.display = 'flex'; stC.style.flexWrap = 'wrap'; stC.style.gap = '4px'; }
    } else if (tag) stC.replaceChildren(tag);
    else if (r.update && !revoked && !run) { // the Updates board's status: "Update 1.2.0", or (a review) the warning form; another status keeps its place
      // A review says why (looks alike > changed > needs review, from the host's update row); the version is cut at its first hyphen so the 130 px column
      // keeps two lines, the full text is the title
      const kind = r.update.review ? updateKind({ review: true, identity: updateRow(r.id)?.identity }) ?? 'review' : null;
      const t = $(tpl(kind === null ? 'pg-upd-tag' : kind === 'alike' ? 'pg-upd-tag-alike' : 'pg-upd-tag-review'), '.tag');
      const why = kind === null ? '' : ` \u00b7 ${KIND_WORD[kind]}`;
      t.textContent = `Update ${cutVersion(r.update.version)}${why}`;
      if (cutVersion(r.update.version) !== r.update.version) t.title = `Update ${r.update.version}${why}`;
      stC.append(t);
    }
    if (offSrc) {
      stC.replaceChildren(offTag(r));
      const act = offActions(r, address => { srcs.again(address); }, from => { openUninstall(r, from); });
      act.dataset.plugin = r.id;
      act.dataset.col = COLS[5];
      actC.replaceWith(act);
      cells[5] = act;
      return cells;
    }
    if (revoked) return revokedActions(r, actC, run, cells);
    const [perm, settings] = [...actC.querySelectorAll<HTMLElement>('.btn')];
    const del = $(actC, '.ib[title="Uninstall"]');
    const more = $(actC, '.ib[title="More"]');
    if (run) { perm.remove(); settings.remove(); more.remove(); } else {
      perm.dataset.focus = `perm-${r.id}`; settings.dataset.focus = `set-${r.id}`; more.dataset.focus = `more-${r.id}`;
      perm.setAttribute('aria-label', `Permissions of ${r.name}`);
      settings.setAttribute('aria-label', `Settings of ${r.name}`);
      more.setAttribute('aria-label', `More for ${r.name}`);
      press(perm, () => { ctx.navigate(`privacy/${r.id}`); });
      press(settings, () => { ctx.navigate(`plugins/${r.id}`); });
      press(more, () => { void openRowMenu(r, more); });
      if (r.update) { const u = $(tpl('pg-upd-btn'), '.btn'); wireUpdate(u, r, r.update.review ? 'Review' : 'Update'); settings.after(u); }
    }
    del.hidden = !r.removable;
    del.dataset.focus = `del-${r.id}`;
    del.setAttribute('aria-label', `Uninstall ${r.name}`);
    press(del, () => { openUninstall(r, del); });
    const redden = (on_: boolean): void => { del.classList.toggle('bad', on_); };
    del.addEventListener('pointerenter', () => redden(true));
    del.addEventListener('pointerleave', () => redden(document.activeElement === del));
    del.addEventListener('focus', () => redden(true));
    del.addEventListener('blur', () => redden(del.matches(':hover')));
    return cells;
  }

  /** The actions of the revoked row: Update to the fixed version (when one is listed), Remove (not for a plugin the app cannot uninstall) and More. */
  function revokedActions(r: PluginRow, actC: HTMLElement, run: boolean, cells: HTMLElement[]): HTMLElement[] {
    const [upd, rm] = [...actC.querySelectorAll<HTMLElement>('.btn')];
    const more = $(actC, '.ib[title="More"]');
    if (r.update && !run) wireUpdate(upd, r, r.update.review ? 'Review' : `Update to ${r.update.version}`); else upd.remove();
    if (r.removable) {
      rm.dataset.focus = `del-${r.id}`;
      rm.setAttribute('aria-label', `Remove ${r.name}`);
      press(rm, () => { openUninstall(r, rm); });
    } else rm.remove();
    if (run) more.remove(); else {
      more.dataset.focus = `more-${r.id}`;
      more.setAttribute('aria-label', `More for ${r.name}`);
      press(more, () => { void openRowMenu(r, more); });
    }
    return cells;
  }

  // ---- the row menu -----------------------------------------------------------------------------------------------------------------------

  async function openRowMenu(r: PluginRow, from: HTMLElement): Promise<void> {
    const menu = $(tpl('pg-menu'), '.menu');
    setLabel($(menu, '.mh'), r.name);
    const [dis, mute, del] = [...menu.querySelectorAll<HTMLElement>('.mi')];
    setLabel(dis, r.on ? 'Disable' : 'Enable');
    dis.dataset.act = r.on ? 'disable' : 'enable';
    dis.hidden = r.revoked === true; // enabling a revoked plugin is refused, and it is not running to disable
    setLabel(mute, r.muted ? 'Unmute notifications' : 'Mute notifications');
    mute.dataset.act = 'mute';
    mute.hidden = !r.canNotify || r.revoked === true; // a revoked plugin cannot run
    del.dataset.act = 'uninstall';
    del.hidden = !r.removable;
    $(menu, '.ms').hidden = !r.removable; // the separator stays only before a visible Uninstall
    for (const mi of [dis, mute, del]) mi.classList.remove('on');
    await present(menu, from, m => {
      const b = from.getBoundingClientRect();
      m.style.left = '';
      m.style.right = `${Math.max(4, window.innerWidth - b.right)}px`;
      m.style.top = `${b.bottom + 4}px`;
      clamp(m);
    }, act => {
      if (act === 'disable' || act === 'enable') quiet(call('plugin.enable', { id: r.id, on: act === 'enable' }));
      else if (act === 'mute') quiet(call('notify.mute', { pluginId: r.id, on: !r.muted }));
      else if (act === 'uninstall') openUninstall(r, from);
    }).catch(() => {});
  }

  // ---- the uninstall dialog --------------------------------------------------------------------------------------------------------

  /** Shows the dialog for a row: the question; a run that is going on shows its step; one that stopped shows its error and Retry. */
  function openUninstall(r: PluginRow, from: HTMLElement | null): void {
    if (dlg || !r.removable) return;
    const u = r.uninstall;
    const d: Dlg = { id: r.id, name: r.name, version: r.version, colorClass: r.colorClass, popped: r.popped, phase: 'confirm', step: 1, label: FIRST_STEP };
    if (u?.phase === 'running') { d.phase = 'running'; d.step = u.step; d.label = u.label; }
    else if (u?.phase === 'failed') { d.phase = 'failed'; d.step = u.step; d.label = u.label; d.error = u.error ?? START_FAILED; }
    void openDialog(d, from);
  }

  async function openDialog(d: Dlg, from: HTMLElement | null): Promise<void> {
    if (dlg) return;
    dlg = d;
    opener = from;
    closeAllPopups();
    try {
      await withLayer(() => {
        if (gone || dlg !== d) throw new Error('page gone');
        scrim = $(tpl('scrim-below'), '.scrim');
        win.append(scrim);
        holdInert(win, true);
        drawDialog();
      });
    } catch { if (dlg === d) { dlg = null; opener = null; } } // a permission prompt is on screen: nothing opens beside it
  }

  function closeDialog(): void {
    if (!dlg) return;
    dlg = null;
    if (scrim) leaveScrim(scrim);
    scrim = undefined;
    holdInert(win, false);
    releaseLayer();
    // the row that opened it, else (a finished run, a question asked from a tile menu) the page's own current item, never <body>
    const back = opener?.isConnected ? opener : document.querySelector<HTMLElement>('.snav .si.on, .stabs .on');
    back?.focus({ preventScroll: true });
    opener = null;
  }

  /** The dialog for its state, replacing the one shown (the confirm, then the pending state, then the failed one, in the same place). */
  function drawDialog(): void {
    const d = dlg;
    if (!d || !scrim) return;
    const id = d.phase === 'running' ? 'pg-dlg-pending' : d.phase === 'failed' ? 'pg-dlg-failed' : d.popped ? 'pg-dlg-popped' : 'pg-dlg';
    const el = $(tpl(id), '.dlg');
    const box = $(el, '.pbox');
    setColor(box, d.colorClass);
    $(box, 'b').textContent = d.name;
    $(box, '.sub').textContent = `v${d.version}`; // not signed, no install date (divergence)
    $(el, 'h2').textContent = d.phase === 'running' ? `Uninstalling ${d.name}…` : `Uninstall ${d.name}?`;
    if (id === 'pg-dlg') $(el.querySelectorAll<HTMLElement>('.req')[1], '.d').textContent = 'Everything it saved, its own settings too.';
    if (id === 'pg-dlg-popped') $(el, '.note span').textContent = `${d.name} is open in its own window. Uninstalling closes it.`;
    if (id === 'pg-dlg-pending') setLabel($(el, '.stl'), `${d.label}, ${d.step} of 4`);
    if (id === 'pg-dlg-failed') $(el, '.err span').textContent = d.error ?? START_FAILED;
    const [cancel, go] = [...el.querySelectorAll<HTMLElement>('.dlg-f .btn')];
    if (d.phase === 'running') { cancel.setAttribute('aria-disabled', 'true'); go.setAttribute('aria-disabled', 'true'); } else {
      press(cancel, closeDialog);
      pressArmed(go, begin); // Uninstall, and Retry on a failure: armed from the moment this dialog is drawn
    }
    el.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (d.phase !== 'running') closeDialog(); } });
    scrim.replaceChildren(el);
    trap(el);
    if (d.phase === 'running') { el.tabIndex = -1; el.focus({ preventScroll: true }); } else (d.phase === 'failed' ? go : cancel).focus({ preventScroll: true }); // Cancel holds the keyboard on a question, Retry on a failure
  }

  /** Uninstall, and Retry: the host runs the four steps and tells each one; the answer is the state it ended in. */
  function begin(): void {
    const d = dlg;
    if (!d) return;
    d.phase = 'running'; delete d.error; // a resumed run keeps the step it stopped at until the host tells the next one
    if (d.step === 1) d.label = FIRST_STEP;
    drawDialog();
    call('plugins.uninstall', { id: d.id }).then(s => applyState(s), (e: unknown) => {
      if (dlg !== d) return;
      if ((e as { code?: string })?.code === 'not_found') { closeDialog(); void refresh(); return; } // already gone
      d.phase = 'failed'; d.error = START_FAILED;
      drawDialog();
    });
  }

  function applyState(s: UninstallState): void {
    if (gone || !dlg || dlg.id !== s.id) return;
    if (s.phase === 'done') { closeDialog(); void refresh(); return; }
    dlg.step = s.step;
    dlg.label = s.label;
    if (s.phase === 'failed') { dlg.phase = 'failed'; dlg.error = s.error ?? START_FAILED; } else dlg.phase = 'running';
    drawDialog();
    void refresh();
  }

  // ---- the page -----------------------------------------------------------------------------------------------------------------------------------

  const boardId = (): string => (ctx.narrow() ? 'pg-page-narrow' : 'pg-page');

  /** The width mode changed: the table takes the other board's columns, and the note under everything is the wide board's only. */
  function relayout(): void {
    const slab = nodes[0];
    if (!(slab instanceof HTMLElement)) return; // no answer of the host yet
    $(slab, '.tbl').style.cssText = $(tpl(boardId()), '.tbl').style.cssText;
    for (const n of nodes.splice(1)) (n as ChildNode).remove();
    if (!ctx.narrow()) { nodes.push(...tpl('pg-note').children); page.append(...nodes.slice(1)); }
    srcs.relayout();
  }

  function render(): void {
    const v = rows;
    if (!v || gone) return;
    const a = document.activeElement;
    const held = a instanceof HTMLElement && page.contains(a) ? a.dataset.focus ?? null : null;
    const wrap = tpl(boardId());
    $(wrap, '.tbl').append(...v.flatMap(rowCells));
    if (!ctx.narrow()) wrap.append(...tpl('pg-note').children);
    const next = [...wrap.childNodes];
    for (const n of nodes) (n as ChildNode).remove();
    page.append(...next);
    nodes = next;
    srcs.rows(v);
    const under = srcs.place(next[0] as Element | undefined); // The Plugin sources slab under the plugin list (and its notes), the developer slab under that
    placeDevSlab(page, under); // the developer slab
    for (const del of page.querySelectorAll<HTMLElement>('.ib[title="Uninstall"]')) if (del.matches(':hover') || document.activeElement === del) del.classList.add('bad');
    const want = held;
    const find = (k: string | null): HTMLElement | null => (k === null ? null : page.querySelector<HTMLElement>(`[data-focus="${CSS.escape(k)}"]`));
    const el = find(want);
    if (el && !dlg) el.focus({ preventScroll: true });
    if (wanted !== undefined) { // a tile or header menu asked for this plugin's question
      const row = v.find(x => x.id === wanted);
      wanted = undefined;
      if (row) openUninstall(row, null);
    }
  }

  const off = [on('plugins.changed', v => { if (!gone) { rows = v; render(); } }), on('uninstall.state', applyState), onMarketChange(() => { if (!gone) render(); })]; // the Update buttons follow the install gate
  void refresh();
  const unmountDev = mountDevSlab(page);

  return {
    destroy(): void {
      gone = true;
      unmountDev();
      srcs.destroy();
      for (const f of off) f();
      closeDialog();
    },
    relayout,
  };
}
