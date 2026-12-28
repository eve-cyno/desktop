// Settings > Privacy: what each plugin can see, one slab per plugin in home order. The page clones the templates
// `pv-*` (board fragments of desktop-host-settings-privacy.html) and binds `privacy.list` / `privacy.changed`. It keeps no grant of its own: every
// click is a host call and the page draws what the host says. Revoke shows on hover or focus (the stylesheet's rule: the link stays in the tab order),
// asks first (a popover under the row), and Allow asks again through the permission prompt, so a revoked part is never granted by a click alone.
import { call, on } from './bridge.js';
import { $, tpl } from './dom.js';
import { press, pressArmed, setColor, setLabel } from './common.js';
import { thousands } from './fmt.js';
import type { PrivacyPlugin, PrivacyRow, RevokeKind } from '../shared/hostui';
import type { PageContext, PageHandle } from './settings.js';

const GRANTED_TEXT: Partial<Record<PrivacyRow['kind'], string>> = { ai: 'Allowed', gamelogs: 'Allowed', gameEvents: 'Allowed', background: 'Keeps running without its view' };
const LOG_FOLDER: Partial<Record<PrivacyRow['kind'], string>> = { gamelogs: 'Only the gamelogs folder.', chatlogs: 'Only the channels you picked.' };
const IDLE_LINE = 'Off while Characters is revoked.';
/** An optional item that is allowed while Characters is revoked: still allowed (its switch is on), only unused (n3). */
const IDLE_ON = 'Allowed, unused while Characters is revoked.';
/** An idle optional row's text, visibly dimmer than a row in use (n3: --c-fg-dim alone is within a few per cent of --c-fg-muted), in Cyno still above 4.5:1 on the window; a light scheme mixes less (95%) so Latte's idle row is 4.5:1 or more too (contrast 2026-11-09). */
const IDLE_COLOR = 'light-dark(color-mix(in srgb, var(--c-fg-dim) 95%, var(--c-void-2)), color-mix(in srgb, var(--c-fg-dim) 88%, var(--c-void-2)))';
const REVOKED_BACKGROUND = 'Revoked, it stops when you close its view.';

/**
 * The host names of a Hosts row as one span (seen in the Latte theme, 2026-11-09): the names joined with ", ", each an inline block no wider than the column with
 * a break opportunity after each of its dots. A name that fits the column moves to the next line whole ("eve.test," over "cdn.zkb.test", never "eve.test, cdn.zkb."
 * over "test"); a name too wide for the column wraps between its labels ("optional.example." over "test"), not inside one ("optional.example.tes" over "t").
 * The span's text is the names joined with ", ", so the value's first child still reads them; `overflow-wrap: anywhere` still breaks a single label
 * wider than the column.
 */
function hostNode(names: string[]): HTMLElement {
  const s = document.createElement('span');
  names.forEach((name, k) => {
    if (k > 0) s.append(', ');
    const one = document.createElement('span');
    one.style.display = 'inline-block';
    one.style.maxWidth = '100%';
    name.split(/(?<=\.)/).forEach((part, i) => { if (i > 0) one.append(document.createElement('wbr')); one.append(part); });
    s.append(one);
  });
  return s;
}

/** "A", "A and B", "A, B and C". */
function list(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** The ESI row's text in the narrow card: up to three labels as they are, more as a count with the first two as examples (the full list goes in the title). */
const ESI_INLINE = 3;
function esiText(labels: string[]): string {
  return labels.length <= ESI_INLINE ? labels.join(', ') : `${labels.length} permissions (e.g. ${labels[0]}, ${labels[1].charAt(0).toLowerCase()}${labels[1].slice(1)})`;
}

/** The confirm's question and its second line; `p` and `r` come from the host. */
function confirmCopy(p: PrivacyPlugin, r: PrivacyRow): { title: string; sub: string } {
  switch (r.kind) {
    case 'characters': {
      const all = r.values.length === 1 && /^All \d+$/.test(r.values[0]);
      return {
        title: `Revoke character access for ${p.name}?`,
        sub: `${p.name} no longer sees ${all || r.values.length === 0 ? 'your characters' : list(r.values)}. You can grant it again with Edit permissions.`,
      };
    }
    case 'network': return r.values.length === 1
      ? { title: `Revoke ${r.values[0]} for ${p.name}?`, sub: 'It can no longer contact that host.' }
      : { title: `Revoke ${r.values.length} hosts for ${p.name}?`, sub: 'It can no longer contact them.' };
    case 'esi': return { title: `Revoke permissions for ${p.name}?`, sub: 'It can no longer use them.' };
    case 'ai': return { title: `Revoke AI for ${p.name}?`, sub: 'It can no longer use AI.' };
    case 'gamelogs': return { title: `Revoke game logs for ${p.name}?`, sub: 'It can no longer read your game logs.' };
    case 'chatlogs': return { title: `Revoke chat logs for ${p.name}?`, sub: 'It can no longer read your chat logs.' };
    case 'gameEvents': return { title: `Revoke game events for ${p.name}?`, sub: 'It can no longer read what your game logs say happened.' };
    // Board "Settings, Privacy, services": the row's values are the providers' names ("A", "A and B").
    case 'services': return { title: `Revoke services for ${p.name}?`, sub: `It can no longer use services from ${list(r.values)}.` };
    // Only `background` is left here; a kind added later needs its own approved copy above, not this fallback.
    default: return { title: `Revoke background running for ${p.name}?`, sub: 'It stops when you close its view.' };
  }
}

const isRevokeKind = (k: PrivacyRow['kind']): k is RevokeKind => k !== 'clipboard' && k !== 'notifications' && k !== 'localNetwork';

export function mountPrivacyPage(page: HTMLElement, ctx: PageContext): PageHandle {
  let gone = false;
  let view: PrivacyPlugin[] | null = null;
  let confirm: { pluginId: string; kind: RevokeKind; at: number } | null = null; // `at`: when it opened (the Revoke button's arming; a redraw keeps it)
  let scrolled = false;
  let focusNext: string | null = null; // the control to focus once it exists (a confirm just opened, or closed)
  let deleteOwn = false; // the box "Also delete my own data in <name>" of a Characters revoke confirm (off whenever a confirm opens)
  let nodes: Node[] = [];
  const switching = new Set<string>(); // the optional switches whose call has not come back
  const lanSwitched = new Map<string, boolean>(); // plugin id -> the way its local network switch was last pressed here
  let images: boolean | null = null; // "Item images" (pv-images): the host's global switch; the row is drawn only once the host has said
  let placers: (() => void)[] = []; // each puts an open confirm under its row (the offsets follow the layout)

  const refresh = (): Promise<void> => call('privacy.list', {}).then(v => { if (!gone) { view = v; render(); } }).catch(() => {});
  const quiet = (p: Promise<unknown>): void => { void p.catch(() => {}).then(() => { if (!gone) void refresh(); }); };
  const readImages = (): Promise<void> => call('itemImages.get', {}).then(v => { if (!gone) { images = v.on; render(); } }).catch(() => {});

  // ---- rows ---------------------------------------------------------------------------------------------------------------------------------------

  /** The leading `.lbl` and the value span of a row template. */
  function fill(row: HTMLElement, r: PrivacyRow, value: string): void {
    $(row, '.lbl').textContent = r.label;
    const v = row.querySelector<HTMLElement>(':scope > span:not(.lbl):not(.lnk):not(.chips2):not(.tog)');
    if (v) v.textContent = value;
  }

  function chips(row: HTMLElement, values: string[]): void {
    const box = $(row, '.chips2');
    const proto = $(box, '.tag');
    box.replaceChildren(...(values.length > 0 ? values : ['None']).map(n => { const t = proto.cloneNode(false) as HTMLElement; t.textContent = n; return t; }));
  }

  /** A line under a row. */
  function line(s: string): HTMLElement {
    const l = $(tpl('pv-line'), '.stl');
    l.textContent = s;
    return l;
  }

  /**
   * The row of one optional item (optional permissions; boards `op-4`, `op-4b`): the item, the Optional tag, Allowed or Off, and a switch. No Revoke: the switch is the
   * control. On asks first in the permission prompt (the host opens it), off asks nothing; the page draws what the host pushes next. With Characters revoked a scope is not in use:
   * the row is dimmer than a row in use, the switch disabled, and the state word itself says why, in words that agree with the switch ("Allowed, unused while Characters is
   * revoked." or "Off while Characters is revoked."), inside the row: one state, and no line under the divider that would read as the next row's.
   */
  function optEls(p: PrivacyPlugin, r: PrivacyRow): HTMLElement[] {
    const key = r.optional!.key;
    const on = r.state === 'granted';
    const idle = r.needsCharacters === true;
    const row = $(tpl('pv-row-opt'), '.pr2');
    row.dataset.state = r.state; row.dataset.optional = key; // no `data-kind`: that hook is the row of the kind itself (required items)
    $(row, '.lbl').textContent = r.label;
    const val = $(row, ':scope > span:not(.lbl):not(.tog)');
    val.firstChild!.textContent = r.values.join(', ');
    // The value column can be narrower than a host name (a card of the three-column grid, the 106 px label column): the name breaks inside the column
    // instead of running under the switch, and is never ellipsized (its end is the registrable domain, so all of it stays readable); the tag and the state word share a line
    // where they fit and the word goes under the tag where they do not (inline glue).
    val.style.overflowWrap = 'anywhere';
    const word = $(val, ':scope > span > span:last-child');
    word.textContent = idle ? (on ? IDLE_ON : IDLE_LINE) : on ? 'Allowed' : 'Off'; // the words agree with the switch (n3)
    if (!on || idle) word.style.color = idle ? IDLE_COLOR : 'var(--c-fg-dim)';
    word.parentElement!.style.flexWrap = 'wrap';
    if (idle) word.style.flexBasis = '100%'; // the reason takes its own line under the tag, inside the row (inline glue)
    const tog = $(row, '.tog');
    tog.classList.toggle('on', on);
    tog.setAttribute('aria-label', r.values.join(', '));
    tog.dataset.focus = `opt-${p.id}-${key}`;
    if (idle) {
      val.style.color = IDLE_COLOR;
      tog.tabIndex = -1;
      tog.style.opacity = '.5';
      tog.setAttribute('aria-disabled', 'true');
    } else {
      press(tog, () => {
        const id = `${p.id}\u0000${key}`;
        if (switching.has(id)) return; // a second click while the first is on its way is not a second question
        switching.add(id);
        if (key === 'localNetwork') lanSwitched.set(p.id, !on);
        void call('privacy.setOptional', { pluginId: p.id, key, on: !on }).catch(() => {}).then(() => { switching.delete(id); if (!gone) void refresh(); });
      });
    }
    tog.setAttribute('role', 'switch');
    tog.setAttribute('aria-checked', String(on));
    // A press of the local network switch restarts the plugin's page either way: the line says so once the row shows what was pressed (Not now shows none).
    if (key !== 'localNetwork' || lanSwitched.get(p.id) !== on) return [wrapHosts(row, r)];
    const said = line(on ? `Allowed. ${p.name} restarted its page to use it.` : `Off. ${p.name} restarted its page without it.`);
    if (on) said.classList.add('ok');
    said.style.margin = '0 0 6px 92px';
    return [wrapHosts(row, r), said];
  }

  /**
   * A Hosts row's value breaks inside its column (a long host name), never under the row's Revoke, Allow or switch, and is never ellipsized (inline
   * glue); the name breaks after a dot where it can (hostNode). Required, revoked and optional Hosts rows alike.
   */
  function wrapHosts(row: HTMLElement, r: PrivacyRow): HTMLElement {
    const v = r.kind === 'network' ? row.querySelector<HTMLElement>(':scope > span:not(.lbl):not(.lnk):not(.chips2):not(.tog)') : null;
    if (!v) return row;
    v.style.overflowWrap = 'anywhere';
    const name = v.firstChild; // the names, or a state word ("Not granted", "Revoked by you") that stays as it is
    if (name?.nodeType === Node.TEXT_NODE && r.values.length > 0 && name.textContent === r.values.join(', ')) name.replaceWith(hostNode(r.values));
    return row;
  }

  function rowEls(p: PrivacyPlugin, r: PrivacyRow): HTMLElement[] {
    if (r.optional) return optEls(p, r);
    const key = `${p.id}-${r.kind}`;
    const out: HTMLElement[] = [];
    const log = r.kind === 'gamelogs' || r.kind === 'chatlogs';
    const value = r.kind === 'esi' ? esiText(r.values) : r.kind === 'characters' || r.kind === 'network' || r.kind === 'services' ? r.values.join(', ') : GRANTED_TEXT[r.kind] ?? '';
    const full = (row: HTMLElement): void => { if (r.kind === 'esi' && r.values.length > ESI_INLINE) row.querySelector<HTMLElement>(':scope > span:not(.lbl):not(.lnk)')!.title = r.values.join(', '); };
    if (r.state === 'granted' && r.needsCharacters) {
      const row = $(tpl('pv-row'), '.pr2');
      fill(row, r, value || r.values.join(', '));
      $(row, ':scope > span:not(.lbl)').style.color = 'var(--c-fg-dim)';
      row.dataset.kind = r.kind; full(row);
      out.push(wrapHosts(row, r), line(IDLE_LINE));
      return out;
    }
    if (r.state === 'granted') {
      const row = $(tpl(log ? 'pv-row-log' : r.kind === 'characters' ? 'pv-row-hv-chips' : 'pv-row-hv'), '.pr2');
      row.dataset.kind = r.kind; row.dataset.state = 'granted';
      if (r.kind === 'characters') { $(row, '.lbl').textContent = r.label; chips(row, r.values); } else fill(row, r, r.kind === 'chatlogs' ? r.values.join(', ') || 'No channels picked' : log ? 'Allowed' : value);
      full(row);
      const rev = $(row, '.lnk');
      rev.dataset.focus = `rev-${key}`;
      rev.setAttribute('aria-label', `Revoke ${r.label} for ${p.name}`);
      press(rev, () => { confirm = { pluginId: p.id, kind: r.kind as RevokeKind, at: performance.now() }; deleteOwn = false; focusNext = 'cfm-cancel'; render(); });
      out.push(wrapHosts(row, r));
      if (log) out.push(line(LOG_FOLDER[r.kind]!));
      return out;
    }
    const revoked = r.state === 'revoked';
    // A revoked Hosts or Permissions row keeps its item named and says "Revoked by you" under it, so the user sees what Allow gives back (optional permissions boards, `op-4b` state 7).
    const named = revoked && (r.kind === 'network' || r.kind === 'esi') && r.values.length > 0;
    const row = $(tpl(named ? 'pv-row-rev-named' : revoked ? 'pv-row-rev' : 'pv-row-off'), '.pr2');
    row.dataset.kind = r.kind; row.dataset.state = r.state;
    if (named) { $(row, '.lbl').textContent = r.label; $(row, ':scope > span:not(.lbl):not(.lnk)').firstChild!.textContent = value; full(row); } else fill(row, r, revoked ? 'Revoked by you' : 'Not granted');
    const allow = $(row, '.lnk');
    allow.dataset.focus = `allow-${key}`;
    allow.setAttribute('aria-label', `Allow ${r.label} for ${p.name}`);
    press(allow, () => {
      if (revoked && isRevokeKind(r.kind)) quiet(call('privacy.allow', { pluginId: p.id, kinds: [r.kind] }));
      else quiet(call('plugin.review', { id: p.id }));
    });
    out.push(wrapHosts(row, r));
    if (log) out.push(line(revoked ? 'Keeps running without logs.' : `${p.name} asks for it; Allow opens the permission prompt.`));
    if (r.kind === 'background' && revoked) out.push(line(REVOKED_BACKGROUND));
    return out;
  }

  /** The Database row (board 'Settings, Privacy, plugin database', states 1 to 3): what the files take of the quota; 90 % or more is drawn in the warn colour. No Revoke. */
  function databaseEl(p: PrivacyPlugin): HTMLElement {
    const d = p.database!;
    const row = $(tpl(d.near ? 'pv-row-db-near' : 'pv-row-db'), '.pr2');
    $(row, ':scope > span:not(.lbl)').textContent = `${thousands(d.usedMB)} MB of ${thousands(d.quotaMB)} MB`;
    return row;
  }

  /** The Clipboard row: the switch, then what it does. Only a plugin that holds the permission has one. */
  function clipEls(p: PrivacyPlugin, r: PrivacyRow): HTMLElement[] {
    const row = $(tpl('pv-clip'), '.pr2');
    row.dataset.kind = 'clipboard';
    $(row, '.lbl').textContent = r.label;
    const on = r.watch === 'on' || r.watch === 'paused';
    const tog = $(row, '.tog');
    tog.classList.toggle('on', on);
    tog.setAttribute('aria-label', `Watch the clipboard for ${p.name}`);
    tog.setAttribute('aria-checked', String(on));
    tog.dataset.focus = `tog-${p.id}`;
    press(tog, () => { quiet(call('clipboard.setWatch', { pluginId: p.id, on: !on })); });
    tog.setAttribute('role', 'checkbox'); // `press` sets role=button
    const tail = r.watch === 'paused' ? [...tpl('pv-watch-paused').children] : r.watch === 'on' ? [...tpl('pv-clip-on').children] : [...tpl('pv-clip-off').children];
    return [row, ...(tail as HTMLElement[])];
  }

  /**
   * The "Item images" row (board pv-images): the host's global switch for images.evetech.net. A host call, then the value read
   * back (as the clipboard switch's `quiet` path), so a set that fails or changes nothing still draws what the host holds.
   */
  function imagesEl(on: boolean): HTMLElement {
    const row = $(tpl('pv-images'), '.slab');
    const tog = $(row, '.tog');
    tog.classList.toggle('on', on);
    tog.setAttribute('aria-label', 'Item images');
    tog.setAttribute('aria-checked', String(on));
    tog.dataset.focus = 'item-images';
    press(tog, () => { void call('itemImages.set', { on: !on }).catch(() => {}).then(() => { if (!gone) void readImages(); }); });
    tog.setAttribute('role', 'checkbox'); // `press` sets role=button
    return row;
  }

  // ---- the revoke confirm --------------------------------------------------------------------------------------------------

  function confirmEl(p: PrivacyPlugin, r: PrivacyRow, shownAt: number): HTMLElement {
    const withDb = r.kind === 'characters' && p.database !== undefined; // a plugin with a database: the data-delete box instead of the reset note
    const reset = r.kind === 'characters' && !withDb;
    const menu = $(tpl(withDb ? 'pv-cfm-db' : reset ? 'pv-cfm-reset' : r.kind === 'services' ? 'pv-cfm-svc' : 'pv-cfm'), '.menu'); // pv-cfm-svc: board 6's 340 px confirm
    const copy = confirmCopy(p, r);
    const body = $(menu, '.cfm-b');
    $(body, 'b').textContent = withDb ? `Revoke characters for ${p.name}?` : copy.title;
    const br = $(body, 'br');
    const sub = withDb ? `Everything ${p.name} read with your characters is deleted. Your own rows in its database stay.` : copy.sub;
    const after = br.nextSibling;
    if (after && after.nodeType === Node.TEXT_NODE) after.textContent = sub; else br.after(document.createTextNode(sub));
    if (reset) setLabel($(menu, '.rnote span'), `${p.name} is reset: it could see character names, so it starts again with its data cleared.`);
    if (withDb) {
      const row = $(body, '.row[data-t="cfm-delete-data"]');
      const label = `Also delete my own data in ${p.name}`;
      let box = $(row, '.chk');
      const paint = (): void => {
        const fresh = deleteOwn ? $(tpl('pv-chk-on'), '.chk') : null;
        if (fresh) { box.replaceWith(fresh); box = fresh; } else if (box.classList.contains('on')) { const off = $(tpl('pv-cfm-db'), '.chk'); box.replaceWith(off); box = off; }
        box.setAttribute('aria-label', label);
        box.dataset.focus = 'cfm-own';
        box.tabIndex = 0;
        box.onkeydown = e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); flip(); } };
      };
      const flip = (): void => { deleteOwn = !deleteOwn; paint(); box.focus({ preventScroll: true }); };
      row.addEventListener('click', flip); // the box and its label both toggle (a click on the box bubbles to the row once)
      $(row, ':scope > span:not(.chk)').textContent = label;
      paint();
    }
    const [cancel, go] = [...menu.querySelectorAll<HTMLElement>('.cfm-f .btn')];
    cancel.dataset.focus = 'cfm-cancel';
    go.dataset.focus = 'cfm-revoke';
    const close = (): void => { confirm = null; deleteOwn = false; focusNext = `rev-${p.id}-${r.kind}`; render(); };
    press(cancel, close);
    pressArmed(go, () => {
      confirm = null;
      const own = withDb && deleteOwn;
      deleteOwn = false;
      const allowKey = `allow-${p.id}-${r.kind}`;
      focusNext = allowKey; // the row reads "Revoked by you" once the host has pushed it
      render();
      // A revoke that fails leaves the grant, so Allow never appears: the focus goes back to the Revoke link (never to `body`).
      quiet(call('privacy.revoke', { pluginId: p.id, kind: r.kind as RevokeKind, ...(own ? { deleteOwn: true } : {}) }).catch(() => { if (focusNext === allowKey) focusNext = `rev-${p.id}-${r.kind}`; }));
    }, shownAt);
    return menu;
  }

  // ---- the page -----------------------------------------------------------------------------------------------------------------------------------

  /**
   * "NOTIFICATIONS" (10 px mono, .16em) is wider than the board's 84 px label column: while any card shows that row, every card sets the column to 106 px on all of its rows
   * (the Database row, which is appended last, and the clipboard row included) and moves the watch lines, whose 92 px margin is that column and its gap, to 114 px, so the values
   * stay aligned within a card and between cards (inline glue, the stylesheet stays the design's; one name for one thing).
   */
  function widen(slab: HTMLElement): void {
    for (const row of slab.querySelectorAll<HTMLElement>('.pr2')) row.style.gridTemplateColumns = row.classList.contains('ctl') ? '106px minmax(0, 1fr) auto' : '106px 1fr';
    for (const stl of slab.querySelectorAll<HTMLElement>('.stl')) if (stl.style.marginLeft === '92px') stl.style.marginLeft = '114px';
  }

  function slabEl(p: PrivacyPlugin, wide: boolean): HTMLElement {
    const slab = $(tpl('pv-slab'), '.slab');
    slab.dataset.plugin = p.id;
    setColor(slab, p.colorClass);
    const name = $(slab, '.pn2');
    setColor(name, p.colorClass);
    setLabel(name, p.name);
    const edit = $(slab, '.btn');
    if (p.canEdit) { edit.dataset.focus = `edit-${p.id}`; press(edit, () => { quiet(call('privacy.edit', { pluginId: p.id })); }); } else edit.remove();
    for (const r of p.rows) {
      if (r.kind === 'clipboard' && r.state === 'granted' && !r.optional) { slab.append(...clipEls(p, r)); continue; }
      const els = rowEls(p, r);
      slab.append(...els);
      if (confirm && confirm.pluginId === p.id && confirm.kind === r.kind && !r.optional) {
        const menu = confirmEl(p, r, confirm.at);
        slab.style.position = 'relative'; // the popover is placed inside the slab
        slab.append(menu);
        placers.push(() => { menu.style.top = `${els[0].offsetTop + els[0].offsetHeight + 4}px`; });
      }
    }
    const off = p.rows.filter(r => r.optional !== undefined && r.state !== 'granted');
    // Right after the local network switch is turned off here, its own line says the plugin runs without it (board lan-3, state 4): the note is for other items.
    const justSaid = lanSwitched.get(p.id) === false && off.every(r => r.optional!.key === 'localNetwork');
    if (off.length > 0 && !justSaid) { // an optional item is off: the plugin runs without it
      const note = $(tpl('pv-opt-note'), '.stl');
      $(note, 'span').textContent = `${p.name} runs without the permissions that are off.`;
      slab.append(note);
    }
    if (p.database) slab.append(databaseEl(p));
    if (wide) widen(slab);
    return slab;
  }

  function render(): void {
    const v = view;
    if (!v || gone) return;
    if (confirm && !v.some(p => p.id === confirm!.pluginId && p.rows.some(r => r.kind === confirm!.kind && r.state === 'granted' && !r.optional))) confirm = null; // the row changed under the question
    const a = document.activeElement;
    const held = a instanceof HTMLElement && page.contains(a) ? a.dataset.focus ?? null : null;
    placers = [];
    const wrap = tpl(ctx.narrow() ? 'pv-page-narrow' : 'pv-page');
    const grid = $(wrap, 'div[style*="grid"]');
    if (images !== null) grid.before(imagesEl(images)); // after the key sentence, before the plugin slabs; not drawn until the value is known
    const wide = v.some(p => p.rows.some(r => r.kind === 'notifications'));
    grid.append(...v.map(p => slabEl(p, wide)));
    const next = [...wrap.childNodes];
    for (const n of nodes) (n as ChildNode).remove();
    page.append(...next);
    nodes = next;
    for (const f of placers) f();
    const want = focusNext ?? held;
    const find = (k: string | null): HTMLElement | null => (k === null ? null : page.querySelector<HTMLElement>(`[data-focus="${CSS.escape(k)}"]`));
    const el = find(want) ?? find(held); // a control that is not (yet) there never takes the focus from the one the user holds
    if (el) { el.focus({ preventScroll: true }); if (focusNext === want && el === find(want)) focusNext = null; }
    if (!scrolled) { // "Manage in Settings" opens the page at that plugin
      scrolled = true;
      const at = ctx.arg();
      if (at !== undefined) page.querySelector<HTMLElement>(`.slab[data-plugin="${CSS.escape(at)}"]`)?.scrollIntoView({ block: 'start' });
    }
  }

  /** The other width: the board changes the note's margin and the number of columns, and nothing in a card. */
  function relayout(): void {
    const board = tpl(ctx.narrow() ? 'pv-page-narrow' : 'pv-page');
    for (const sel of ['.note', 'div[style*="grid"]']) {
      const el = page.querySelector<HTMLElement>(`:scope > ${sel}`);
      if (el) el.style.cssText = $(board, sel).style.cssText;
    }
    for (const f of placers) f();
  }

  const escape = (e: KeyboardEvent): void => {
    if (!confirm || e.key !== 'Escape') return;
    e.preventDefault();
    const { pluginId, kind } = confirm;
    confirm = null;
    deleteOwn = false;
    render();
    page.querySelector<HTMLElement>(`[data-focus="rev-${CSS.escape(`${pluginId}-${kind}`)}"]`)?.focus({ preventScroll: true });
  };
  document.addEventListener('keydown', escape);
  const off = on('privacy.changed', v => { if (!gone) { view = v; render(); } });
  const offImages = on('itemImages.changed', v => { if (!gone) { images = v.on; render(); } });
  void readImages();
  void refresh();

  return {
    relayout,
    destroy(): void {
      gone = true;
      off();
      offImages();
      document.removeEventListener('keydown', escape);
    },
  };
}
