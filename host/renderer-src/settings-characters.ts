// Settings > Characters: the ESI access choice, the groups as slabs with their
// characters, and what you can do to them: rename or delete a group, make a new one, move a character (drag the grip onto another slab, or the
// row menu's "Move to ..."), re-authorise, remove (after a question). The data is the host's `characters.view`; every change is a host call
// (`groups.*`, `characters.remove`, `vault.setBundle`) and the page redraws from the next `characters.changed`. Every name goes in as text.
import { call, on } from './bridge.js';
import { $, text, tpl, leaveScrim } from './dom.js';
import { press, pressArmed, setInitials, setLabel } from './common.js';
import { closeAllPopups, releaseLayer, withLayer } from './layer.js';
import { holdInert, trap } from './prompt.js';
import { clamp, present } from './menus.js';
import { vaultPanel } from './panel.js';
import { turnOnCharacter } from './reauthhook.js';
import type { CharacterRow, CharactersView, GroupRow, OptionalScopesRow, VaultView } from '../shared/hostui';
import type { PageContext, PageHandle } from './settings.js';

const NAME_MAX = 40; // the host's limit for a group name (GroupsStore)
const NO_GROUP = 'ungrouped';
const el1 = (id: string): HTMLElement => tpl(id).firstElementChild as HTMLElement;

/** The line's look per state (off: key; waiting for the sign-in: ice, clock; on: ok, check). */
const OPT_LOOK: Record<OptionalScopesRow['state'], { cls: string; icon: string }> = {
  off: { cls: 'stl', icon: '#i-key' }, partial: { cls: 'stl', icon: '#i-key' }, asked: { cls: 'stl ice', icon: '#i-clock' }, on: { cls: 'stl ok', icon: '#i-check' },
};
/** An off line and a line whose group needs more permissions open the popup and carry Turn on; on and waiting do not. */
const turnable = (o: OptionalScopesRow): boolean => o.state === 'off' || o.state === 'partial';

type Editing = { kind: 'rename'; id: string } | { kind: 'new' } | null;

/** The user's group of a character, null for none (the host's view names the virtual "Characters" group `ungrouped`). */
const groupOfRow = (r: CharacterRow): string | null => (r.groupId === NO_GROUP ? null : r.groupId);
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const initialsOf = (name: string): string => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase();
};

/** The panel the vault state asks for, or null when the list is shown (an unreachable SSO keeps the list). */
function panelKind(v: CharactersView): 'locked' | 'corrupt' | 'probing' | null {
  if (v.vault.available || v.vault.reason === 'sso_unavailable') return null;
  return v.vault.reason === 'vault_corrupt' ? 'corrupt' : v.vault.reason === 'probing' ? 'probing' : 'locked';
}

/** What the page shows of a view: when this is unchanged a presence tick does not redraw (a field being edited, a menu, a drag stay). */
function signature(v: CharactersView): string {
  return JSON.stringify([
    v.vault, v.groupsNote ?? '', v.groups.map(g => [g.id, g.name, g.characterIds]),
    v.characters.map(c => [c.id, c.name, c.initials, c.groupId, c.scopeCount, c.missing, c.needsReauth, c.presence.online === true, c.optional ?? []]),
  ]);
}

export function mountCharactersPage(page: HTMLElement, ctx: PageContext): PageHandle {
  const win = $(document, '.win');
  let view: CharactersView | null = null;
  let sig = '';
  let editing: Editing = null;
  let editError = '';
  let dragging = false;
  let dirty = false;           // a change came while an edit or a drag was going on: redraw when it ends
  let switchedBack = false;    // the user went back to Standard on this page (S:14's reassurance)
  let bundleError = false;
  let actionError = '';        // a failed remove, move or group delete: one line in the footer until the next action
  let gone = false;
  let drawn: Node[] = [];      // everything below the title
  let closeDialog: (() => void) | undefined;
  const offs: (() => void)[] = [];


  // ---- data ------------------------------------------------------------------------------------------------------------------
  const take = (v: CharactersView): void => {
    view = v;
    if (editing || dragging) { dirty = true; return; }
    const s = signature(v);
    if (s === sig && drawn.length > 0) return;
    sig = s;
    paint();
  };
  const refresh = (): void => { void call('characters.view', {}).then(v => { if (!gone) take(v); }).catch(() => {}); };
  const repaintNow = (): void => { dirty = false; sig = view ? signature(view) : ''; paint(); };
  const endHold = (): void => { editing = null; editError = ''; if (dirty) repaintNow(); else paint(); };

  // ---- focus: the keyboard goes back to the same control after a redraw -----------------------------------------------------------
  const tag = (el: HTMLElement, key: string): void => { el.dataset.focus = key; };
  const focusKey = (): string | null => {
    const a = document.activeElement;
    return a instanceof HTMLElement && page.contains(a) && a.dataset.focus ? a.dataset.focus : null;
  };

  // ---- the page --------------------------------------------------------------------------------------------------------------
  function paint(): void {
    if (gone || !view) return;
    const v = view;
    const held = focusKey();
    const keepTop = page.scrollTop;
    for (const n of drawn) n.parentNode?.removeChild(n);
    const parts: Node[] = [];
    const kind = panelKind(v);
    if (kind !== null) {
      ctx.blurb('Groups, re-authorise, remove.');
      parts.push(vaultPanel(kind));
    } else {
      ctx.blurb('ESI access, groups, re-authorise, remove.');
      parts.push(esiSlab(v));
      parts.push(groupsGrid(v));
      parts.push(footer());
    }
    drawn = parts;
    page.append(...parts);
    page.scrollTop = keepTop;
    if (held !== null) page.querySelector<HTMLElement>(`[data-focus="${CSS.escape(held)}"]`)?.focus({ preventScroll: true });
    const field = page.querySelector<HTMLInputElement>('input[data-repo-only]');
    if (field && editing && document.activeElement !== field) { field.focus(); field.select(); }
  }

  // ---- ESI access -----------------------------------------------------------------------
  function esiSlab(v: CharactersView): HTMLElement {
    const slab = $(tpl('set-esi'), '.slab');
    const opts = [...slab.querySelectorAll<HTMLElement>('.opt')];
    const bundles = ['standard', 'allRead', 'everything'] as const; // board order; the third spans both columns
    opts.forEach((o, i) => {
      const on = v.vault.bundle === bundles[i];
      o.classList.toggle('on', on);
      o.querySelector('.rad')?.classList.toggle('on', on);
      o.dataset.bundle = bundles[i];
      o.setAttribute('aria-pressed', String(on));
      tag(o, `opt:${bundles[i]}`);
      press(o, () => chooseBundle(bundles[i]));
    });
    const queued = v.vault.bundle !== 'standard' && v.vault.queue.pending > 0;
    const hint = $(slab, '.note2');
    if (bundleError) hint.textContent = 'The setting could not be saved.';
    hint.hidden = queued && !bundleError; // the queue note below says it, too; a failed save is shown even then
    if (queued) {
      const n = v.vault.queue.pending;
      const note = $(tpl('set-esi-note'), '.note');
      $(note, 'b').textContent = `${plural(n, 'character needs', 'characters need')} re-authorisation`;
      const btn = $(note, '.btn');
      setLabel(btn, `Re-authorise ${n}`);
      tag(btn, 'queue');
      press(btn, () => ctx.reauth());
      slab.append(note);
    } else if (v.vault.bundle === 'standard' && switchedBack) {
      slab.append($(tpl('set-esi-back'), '.note'));
    }
    return slab;
  }

  function chooseBundle(bundle: VaultView['bundle']): void {
    if (!view || view.vault.bundle === bundle) return;
    bundleError = false;
    switchedBack = bundle === 'standard';
    void call('vault.setBundle', { bundle }).then(refresh, () => { bundleError = true; refresh(); sig = ''; repaintNow(); });
  }

  // ---- groups ------------------------------------------------------------------------------------------------------------------
  const rowsOf = (v: CharactersView, g: GroupRow): CharacterRow[] =>
    g.characterIds.flatMap(id => { const r = v.characters.find(c => c.id === id); return r ? [r] : []; });

  function groupsGrid(v: CharactersView): HTMLElement {
    const grid = document.createElement('div');
    grid.className = 'g2c';
    const real = v.groups.filter(g => !g.virtual);
    for (const g of real) grid.append(groupSlab(v, g, rowsOf(v, g)));
    const ungrouped = v.characters.filter(c => groupOfRow(c) === null);
    if (v.characters.length > 0 || real.length > 0) grid.append(noGroupSlab(v, ungrouped));
    return grid;
  }

  function groupSlab(v: CharactersView, g: GroupRow, rows: CharacterRow[]): HTMLElement {
    const slab = $(tpl('set-slab'), '.slab');
    slab.dataset.group = g.id;
    if (editing?.kind === 'rename' && editing.id === g.id) {
      const edit = el1('set-slab-edit');
      slab.querySelector(':scope > div')!.replaceWith(edit);
      wireField(edit, g.name, name => void saveRename(g.id, name), () => endHold());
    } else {
      text($(slab, 'h4'), `${g.name} · ${rows.length}`);
      const [rename, del] = [...slab.querySelectorAll<HTMLElement>(':scope > div > .btn')];
      tag(rename, `rename:${g.id}`);
      tag(del, `delete:${g.id}`);
      press(rename, () => { editing = { kind: 'rename', id: g.id }; editError = ''; paint(); });
      press(del, () => deleteGroup(v, g, rows));
    }
    fillRows(v, slab, rows);
    return slab;
  }

  function noGroupSlab(v: CharactersView, rows: CharacterRow[]): HTMLElement {
    const slab = $(tpl('set-slab-nogroup'), '.slab');
    slab.dataset.group = NO_GROUP;
    text($(slab, 'h4'), `No group · ${rows.length}`);
    fillRows(v, slab, rows);
    return slab;
  }

  function fillRows(v: CharactersView, slab: HTMLElement, rows: CharacterRow[]): void {
    if (rows.length === 0) { slab.append($(tpl('set-empty'), '.note2')); return; }
    for (const r of rows) slab.append(rowEl(v, r));
  }

  function rowEl(v: CharactersView, r: CharacterRow): HTMLElement {
    // S:12: a dead sign-in shows the tag and "Re-authorise now"; S:19: a character that only lacks scopes shows "N permissions" (which opens what is
    // missing) and "Re-authorise"; S:13: right after the switch to all read-only every queued row shows the tag and the plain button.
    const dead = r.needsReauth && r.missing.length === 0;
    const queued = r.needsReauth && !dead && v.vault.bundle !== 'standard' && v.vault.queue.pending > 0;
    const el = $(tpl(dead || queued ? 'set-row-ra' : 'set-row'), '.hr');
    el.dataset.id = String(r.id);
    el.tabIndex = 0;
    el.setAttribute('aria-label', r.name);
    tag(el, `row:${r.id}`);
    const av = $(el, '.av');
    av.classList.toggle('on', r.presence.online === true);
    setInitials(av, r.initials);
    text($(el, '.gr b'), r.name);
    const sub = $(el, '.sub');
    if (queued) { const b = $(el, '.btn'); b.classList.remove('g'); b.textContent = 'Re-authorise'; }
    if (!dead && !queued) {
      text(sub, plural(r.scopeCount, 'permission', 'permissions'));
      if (r.missing.length > 0) { // "N permissions" opens what the character holds and lacks (S:19)
        sub.tabIndex = 0;
        sub.setAttribute('role', 'button');
        tag(sub, `scopes:${r.id}`);
        press(sub, () => void openScopes(r, sub));
      }
    }
    // One line per plugin with per-character scopes, the last child of `.gr`, under the subtitle
    for (const o of r.optional ?? []) $(el, '.gr').append(optLine(r, o));
    const reauth = $(el, '.btn');
    const waiting = (r.optional ?? []).some(o => o.state === 'asked'); // a turn-on waiting for its sign-in keeps Re-authorise
    if (!r.needsReauth && r.missing.length === 0 && !waiting) reauth.remove(); // a healthy sign-in has nothing to redo here (the row menu and the Characters page still re-authorise it)
    else { tag(reauth, `reauth:${r.id}`); press(reauth, () => ctx.reauth(r.id)); }
    const rm = $(el, '.ib[title="Remove"]');
    tag(rm, `remove:${r.id}`);
    press(rm, () => void confirmRemove(v, r));
    wireGrab($(el, '.grab'), r, el);
    el.addEventListener('contextmenu', e => { e.preventDefault(); void openRowMenu(r, el, e.clientX, e.clientY); });
    el.addEventListener('keydown', e => {
      if (e.target !== el) return;
      if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey) || e.key === 'Enter') {
        e.preventDefault();
        const b = el.getBoundingClientRect();
        void openRowMenu(r, el, b.left + 48, b.bottom - 4);
      }
    });
    return el;
  }

  /**
   * "<Plugin>: corporation data · <state>". Off, and "<n> more permission(s) needed": the text is a button that opens
   * what Turn on adds, and Turn on follows. On and waiting for the sign-in: plain status text, no popup
   * (no popup there). The host wrote every text.
   */
  function optLine(r: CharacterRow, o: OptionalScopesRow): HTMLElement {
    const ln = $(tpl('set-opt-line'), '.stl');
    const [label, turn] = [...ln.querySelectorAll<HTMLElement>(':scope > span')];
    ln.className = OPT_LOOK[o.state].cls; // class-from-table: 'stl', 'stl ice', 'stl ok'
    ln.querySelector('use')?.setAttribute('href', OPT_LOOK[o.state].icon);
    text(label, o.line);
    label.title = o.title;
    // A plugin holding both groups has two lines; the group keeps their ids (and the focus a redraw gives back) apart
    tag(label, `optline:${r.id}:${o.pluginId}:${o.group}`);
    if (turnable(o)) press(label, () => void openOptional(r, o, label));
    else for (const a of ['role', 'tabindex', 'aria-haspopup', 'aria-expanded']) label.removeAttribute(a); // the template's button attributes (off)
    if (!turnable(o)) turn.remove();
    else {
      turn.setAttribute('aria-label', o.turnOn);
      tag(turn, `opt:${r.id}:${o.pluginId}:${o.group}`);
      press(turn, () => turnOnCharacter(r.id, o.pluginId, o.group));
    }
    return ln;
  }

  /** What Turn on adds, by label and scope, the same popup as the scope detail. Only an off or partial line opens it (a partial line: the missing scopes only). */
  async function openOptional(r: CharacterRow, o: OptionalScopesRow, opener: HTMLElement): Promise<void> {
    const menu = $(tpl('set-menu-opt'), '.menu');
    setLabel($(menu, '.mh'), o.head);
    const list = $(menu, '.pr > span:not(.lbl)');
    const mono = list.querySelector<HTMLElement>(':scope > span')!.cloneNode() as HTMLElement;
    const last = list.querySelector<HTMLElement>(':scope > span:last-child')!;
    text(last, o.only);
    list.replaceChildren(...o.scopes.flatMap(x => { const m = mono.cloneNode() as HTMLElement; text(m, x.id); return [document.createTextNode(`${x.label} `), m, document.createElement('br')]; }), last);
    const btn = $(menu, '.btn');
    if (!turnable(o)) btn.parentElement?.remove();
    else { tag(btn, `optturn:${r.id}:${o.pluginId}:${o.group}`); press(btn, () => { closeAllPopups(); turnOnCharacter(r.id, o.pluginId, o.group); }); }
    opener.setAttribute('aria-expanded', 'true');
    await present(menu, opener, m => {
      const b = opener.getBoundingClientRect();
      m.style.right = '';
      m.style.left = `${b.left}px`;
      m.style.top = `${b.bottom + 4}px`;
      clamp(m);
    }, () => {}).catch(() => {});
    // present resolves once the popup is up; it closes on a press outside, Escape or a choice: aria-expanded follows the menu's presence
    const done = new MutationObserver(() => { if (!menu.isConnected) { opener.setAttribute('aria-expanded', 'false'); done.disconnect(); } });
    if (menu.parentNode) done.observe(menu.parentNode, { childList: true }); else opener.setAttribute('aria-expanded', 'false');
  }

  // ---- inline fields: rename and new group (S:18) ----------------------------------------------------------------------------------
  /** The board's `span.inp.f` holds a real `<input>` (repo-only glue, divergence.md); Enter saves, Escape cancels. */
  function wireField(row: HTMLElement, initial: string, save: (name: string) => void, cancel: () => void): void {
    const frame = $(row, '.inp');
    const input = document.createElement('input');
    input.setAttribute('data-repo-only', 'true');
    input.style.cssText = 'flex:1;min-width:0;background:none;border:0;outline:0;color:inherit;font:inherit;padding:0';
    input.value = initial;
    input.setAttribute('aria-label', 'Group name');
    input.autocomplete = 'off';
    input.spellcheck = false;
    frame.replaceChildren(input);
    const go = (): void => save(input.value);
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); go(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
    });
    const btns = [...row.querySelectorAll<HTMLElement>('.btn')];
    const ok = btns.find(b => b.classList.contains('g') && !b.querySelector('svg')); // not the footer's "Add characters"
    const no = btns.find(b => !b.classList.contains('g') && b !== ok && !b.querySelector('svg'));
    if (ok) { tag(ok, 'field-save'); press(ok, go); }
    if (no) { tag(no, 'field-cancel'); press(no, cancel); }
    if (editError) { // the refusal sits right of the buttons
      const e = document.createElement('span');
      e.className = 'tag warn';
      e.setAttribute('role', 'alert');
      e.textContent = editError;
      row.append(e);
    }
  }

  /** The name the host accepts, or the line that says why not. */
  function checkName(raw: string): { name: string } | { error: string } {
    const name = raw.trim();
    if (name.length === 0) return { error: 'Enter a name.' };
    if ([...name].length > NAME_MAX) return { error: `At most ${NAME_MAX} characters.` };
    return { name };
  }

  async function saveRename(id: string, raw: string): Promise<void> {
    const c = checkName(raw);
    if ('error' in c) { editError = c.error; paint(); return; }
    try { await call('groups.rename', { id, name: c.name }); } catch { editError = 'That name cannot be used.'; paint(); return; }
    editing = null; editError = '';
    repaintAfter();
  }

  async function createGroup(raw: string): Promise<void> {
    const c = checkName(raw);
    if ('error' in c) { editError = c.error; paint(); return; }
    try { await call('groups.create', { name: c.name }); } catch { editError = 'That name cannot be used.'; paint(); return; }
    editing = null; editError = '';
    repaintAfter();
  }

  /** After a change the host answered: show what it holds now (its event follows; asking again makes the page independent of its timing). */
  function repaintAfter(): void {
    void call('characters.view', {}).then(v => { if (gone) return; view = v; repaintNow(); }, () => repaintNow());
  }

  /** Runs a host change; when it fails the footer says so (the keychain may have locked, cynod may be restarting). */
  function change(p: Promise<unknown>, msg: string): void {
    actionError = '';
    p.then(refresh, () => { actionError = msg; refresh(); repaintNow(); });
  }

  function footer(): HTMLElement {
    const f = footerBase();
    if (actionError) {
      const e = document.createElement('span');
      e.className = 'tag warn';
      e.setAttribute('role', 'alert');
      e.textContent = actionError;
      f.append(e);
    }
    return f;
  }

  function footerBase(): HTMLElement {
    if (editing?.kind === 'new') {
      const f = el1('set-foot-new');
      const add = $(f, '.btn.g');
      tag(add, 'add');
      press(add, () => ctx.add());
      wireField(f, '', name => void createGroup(name), () => endHold());
      return f;
    }
    const f = el1('set-foot');
    const [add, create] = [...f.querySelectorAll<HTMLElement>('.btn')];
    tag(add, 'add');
    tag(create, 'newgroup');
    press(add, () => ctx.add());
    if (view?.groupsNote) { create.remove(); text($(f, '.note2'), view.groupsNote); return f; } // no name would be taken, so none is asked for
    press(create, () => { editing = { kind: 'new' }; editError = ''; paint(); });
    return f;
  }

  // ---- delete a group, remove a character (S:15, S:17, S:37) ----------------------------------------------------------------------
  function deleteGroup(v: CharactersView, g: GroupRow, rows: CharacterRow[]): void {
    const del = (): void => change(call('groups.remove', { id: g.id }), 'The group could not be deleted.');
    if (rows.length === 0) { del(); return; } // an empty group goes at once (S:16)
    const dlg = $(tpl('set-dlg-group'), '.dlg');
    text($(dlg, 'h2'), `Delete ${g.name}?`);
    const lead = $(dlg, '.lead');
    lead.firstChild!.textContent = `Its ${plural(rows.length, 'character is', 'characters are')} not removed. They move to `;
    const stack = $(dlg, '.stack');
    const mini = $(stack, '.av').cloneNode(false) as HTMLElement;
    stack.replaceChildren(...rows.slice(0, 6).map(r => { const a = mini.cloneNode(false) as HTMLElement; a.textContent = initialsOf(r.name)[0]; return a; }));
    const more = rows.length - 5;
    text($(dlg, '.hr .sub'), `${rows.slice(0, 5).map(r => r.name).join(', ')}${more > 0 ? ` and ${more} more` : ''}`);
    void v;
    void ask(dlg, del);
  }

  function confirmRemove(v: CharactersView, r: CharacterRow): Promise<void> {
    const dlg = $(tpl('set-dlg-remove'), '.dlg');
    const av = $(dlg, '.av');
    setInitials(av, r.initials);
    text($(dlg, '.hr .gr b'), r.name);
    text($(dlg, '.hr .sub'), v.groups.find(g => !g.virtual && g.characterIds.includes(r.id))?.name ?? 'No group');
    text($(dlg, 'h2'), `Remove ${r.name}?`);
    return ask(dlg, () => change(call('characters.remove', { characterId: r.id }), 'The character could not be removed.'));
  }

  /** A confirmation dialog on the host layer, over the inert page (as the wizard's). Cancel, Escape and a click on the scrim do nothing else. */
  async function ask(dlg: HTMLElement, confirm: () => void): Promise<void> {
    if (closeDialog) return;
    closeAllPopups();
    let scrim: HTMLElement | undefined;
    try {
      await withLayer(() => {
        scrim = $(tpl('scrim-below'), '.scrim');
        scrim.append(dlg);
        win.append(scrim);
        holdInert(win, true);
      });
    } catch { return; } // a permission prompt is on screen: nothing opens beside it
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const shut = (): void => {
      if (!closeDialog) return;
      closeDialog = undefined;
      if (scrim) leaveScrim(scrim);
      holdInert(win, false);
      releaseLayer();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
    closeDialog = shut;
    const [cancel, ok] = [...dlg.querySelectorAll<HTMLElement>('.dlg-f .btn')];
    press(cancel, shut);
    pressArmed(ok, () => { shut(); confirm(); }); // Remove, Delete group: armed from now, the dialog is on screen
    dlg.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); shut(); } });
    trap(dlg);
    cancel.focus(); // the safe answer holds the keyboard
  }

  // ---- menus: scope detail (S:19) and the row menu with "Move to" ---------------------------------------------------------------
  const nameOfGroup = (v: CharactersView, id: string | null): string => (id === null ? 'No group' : v.groups.find(g => g.id === id)?.name ?? 'No group');

  async function openScopes(r: CharacterRow, opener: HTMLElement): Promise<void> {
    const menu = $(tpl('set-menu-scopes'), '.menu');
    setLabel($(menu, '.mh'), `${r.name} · ${r.scopeCount} of ${r.scopeCount + r.missing.length} permissions`);
    const [held, missing] = [...menu.querySelectorAll<HTMLElement>('.pr')];
    held.remove(); // the page is given the count and the missing labels, not the held list
    const list = $(missing, ':scope > span:not(.lbl)');
    list.replaceChildren(...r.missing.flatMap((m, i) => (i === 0 ? [document.createTextNode(m)] : [document.createElement('br'), document.createTextNode(m)])));
    const btn = $(menu, '.btn');
    tag(btn, 'scopes-reauth');
    press(btn, () => { closeAllPopups(); ctx.reauth(r.id); });
    await present(menu, opener, m => {
      const b = opener.getBoundingClientRect();
      m.style.right = '';
      m.style.left = `${b.left}px`;
      m.style.top = `${b.bottom + 4}px`;
      clamp(m);
    }, () => {}).catch(() => {});
  }

  async function openRowMenu(r: CharacterRow, opener: HTMLElement, x: number, y: number): Promise<void> {
    if (!view || dragging) return;
    const v = view;
    const menu = $(tpl('set-menu-row'), '.menu');
    setLabel($(menu, '.mh'), r.name);
    const [mv, , reauth, rm] = [...menu.querySelectorAll<HTMLElement>('.mi')];
    const sep = $(menu, '.ms');
    const targets: { id: string | null; name: string }[] = [
      ...v.groups.filter(g => !g.virtual).map(g => ({ id: g.id as string | null, name: g.name })), { id: null, name: 'No group' },
    ].filter(t => t.id !== groupOfRow(r));
    for (const el of menu.querySelectorAll('.mi')) el.remove();
    const items = targets.map(t => {
      const mi = mv.cloneNode(true) as HTMLElement;
      setLabel(mi, `Move to ${t.name}`);
      mi.classList.remove('on');
      mi.dataset.act = `move:${t.id ?? NO_GROUP}`;
      return mi;
    });
    reauth.dataset.act = 'reauth';
    rm.dataset.act = 'remove';
    reauth.classList.remove('on');
    menu.append(...items, sep, reauth, rm);
    sep.hidden = items.length === 0;
    await present(menu, opener, m => {
      m.style.right = '';
      m.style.left = `${x}px`;
      m.style.top = `${y}px`;
      clamp(m);
    }, act => {
      if (act === 'reauth') ctx.reauth(r.id);
      else if (act === 'remove') void confirmRemove(v, r);
      else if (act.startsWith('move:')) { const to = act.slice(5); moveTo(r, to === NO_GROUP ? null : to); }
    }).catch(() => {});
  }

  function moveTo(r: CharacterRow, groupId: string | null): void {
    if (groupOfRow(r) === groupId) return;
    change(call('groups.move', { characterId: r.id, groupId }), 'The character could not be moved.');
  }

  // ---- drag: the grip of a row onto another slab (S:18) -------------------------------------------------------------------------
  function wireGrab(grab: HTMLElement, r: CharacterRow, rowElement: HTMLElement): void {
    grab.tabIndex = -1; // the keyboard moves a character through the row menu
    grab.setAttribute('role', 'button');
    grab.setAttribute('aria-label', `Move ${r.name}`);
    grab.addEventListener('pointerdown', e => {
      if (e.button !== 0 || dragging || closeDialog) return;
      e.preventDefault();
      beginDrag(grab, r, rowElement, e);
    });
  }

  function beginDrag(grab: HTMLElement, r: CharacterRow, rowElement: HTMLElement, start: PointerEvent): void {
    const v = view;
    if (!v) return;
    closeAllPopups();
    dragging = true;
    rowElement.classList.add('lift');
    const ghost = $(tpl('set-ghost'), '.ghost');
    const gr = $(ghost, '.hr');
    setInitials($(gr, '.av'), r.initials);
    $(gr, '.av').classList.toggle('on', r.presence.online === true);
    text($(gr, '.gr b'), r.name);
    text($(gr, '.sub'), plural(r.scopeCount, 'permission', 'permissions'));
    const lbl = $(ghost, '.lbl');
    lbl.textContent = '';
    const drop = $(tpl('set-drop'), '.drop');
    page.append(ghost);
    ghost.style.width = `${Math.min(420, Math.max(240, page.clientWidth - 48))}px`;
    let over: HTMLElement | null = null;
    const slabAt = (x: number, y: number): HTMLElement | null => {
      for (const el of document.elementsFromPoint(x, y)) { const s = el.closest<HTMLElement>('.slab[data-group]'); if (s && page.contains(s)) return s; }
      return null;
    };
    const place = (e: PointerEvent): void => {
      const box = page.getBoundingClientRect();
      ghost.style.left = `${e.clientX - box.left + 14}px`;
      ghost.style.top = `${e.clientY - box.top + page.scrollTop + 10}px`;
      const slab = slabAt(e.clientX, e.clientY);
      const gid = slab?.dataset.group ?? null;
      const here = (groupOfRow(r) ?? NO_GROUP);
      over = slab && gid !== null && gid !== here ? slab : null;
      drop.remove();
      if (over) {
        lbl.textContent = `Move to ${nameOfGroup(v, gid === NO_GROUP ? null : gid)}`;
        const rows = [...over.querySelectorAll<HTMLElement>(':scope > .hr')];
        const before = rows.find(x => { const b = x.getBoundingClientRect(); return e.clientY < b.top + b.height / 2; });
        if (before) before.before(drop); else over.append(drop);
      } else lbl.textContent = '';
    };
    place(start);
    try { grab.setPointerCapture(start.pointerId); } catch { /* the document listeners below do not need the capture */ }
    const finish = (commit: boolean): void => {
      document.removeEventListener('pointermove', place, true);
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', cancel, true);
      document.removeEventListener('keydown', esc, true);
      ghost.remove();
      drop.remove();
      rowElement.classList.remove('lift');
      dragging = false;
      const target = over;
      over = null;
      if (commit && target) { const gid = target.dataset.group!; moveTo(r, gid === NO_GROUP ? null : gid); }
      if (dirty) repaintNow();
    };
    const up = (e: PointerEvent): void => { place(e); finish(true); };
    const cancel = (): void => finish(false);
    const esc = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); } };
    document.addEventListener('pointermove', place, true);
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', cancel, true);
    document.addEventListener('keydown', esc, true);
  }

  // ---- go ------------------------------------------------------------------------------------------------------------------------
  offs.push(on('characters.changed', v => { if (!gone) take(v); }));
  refresh();

  return {
    destroy(): void {
      gone = true;
      for (const o of offs) o();
      closeDialog?.();
      for (const n of drawn) n.parentNode?.removeChild(n);
      drawn = [];
    },
  };
}
