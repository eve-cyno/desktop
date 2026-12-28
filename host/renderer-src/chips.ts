// The top bar's character chips: the groups in the store's order, each expanded (a `.gl` label and one chip per member) or collapsed
// (one `.chip.coll`); the state is the host's (`characters-ui.json`). The chips are drawn from the board's templates. When they do not fit
// left of the search box the page measures them and `fitChips` (host/shared/characters-fit.ts, the same code the host tests) decides: the
// last expanded groups collapse first, then the chips that fit are shown and the rest become one "+N" chip that opens the overview.
// Narrow windows draw initials only. Every name goes in as text.
import { call, on } from './bridge.js';
import { $, tpl } from './dom.js';
import { applyPortrait, press, setInitials, setLabel } from './common.js';
import { collapsedText, fitChips } from './characters-fit.gen.js';
import type { FitWidths } from './characters-fit.gen.js';
import { attachCard, characterCard, closeCard, focusQuietly, groupCard } from './hovercard.js';
import type { CharacterRow, CharactersView, GroupRow } from '../shared/hostui';

/** What the chips do. `add`: the add-characters wizard (the dashed chip is hidden without it). */
export type ChipActions = { focus(id: number): void; overview(): void; add?(): void };

const MAX_STACK = 5;
const first = (name: string): string => name.split(/\s+/)[0] || name;
const fire = (p: Promise<unknown>): void => { p.catch(() => {}); };

/** The view the chips draw from, and the lookups the cards use when they open (the freshest data, not the data at build time). */
class Source {
  view: CharactersView | undefined;
  rows(): Map<number, CharacterRow> { return new Map((this.view?.characters ?? []).map(c => [c.id, c])); }
  groupName(id: number): string | null {
    return this.view?.groups.find(g => g.characterIds.includes(id))?.name ?? null;
  }
  members(g: GroupRow): CharacterRow[] {
    const rows = this.rows();
    return g.characterIds.flatMap(id => (rows.has(id) ? [rows.get(id)!] : []));
  }
}

export function initChips(win: HTMLElement, acts: ChipActions): { ready: Promise<void> } {
  const top = $(win, '.top');
  const src = new Source();
  let drawn: HTMLElement[] = [];
  let widths: { key: string; w: FitWidths } | undefined;
  let lastKey = '';
  let timer: ReturnType<typeof setTimeout> | undefined;

  const collapse = (groupId: string, collapsed: boolean): void => { fire(call('characters.collapse', { groupId, where: 'chips', collapsed })); };

  // ---- the elements, from the board's templates ----------------------------------------------------------------------------

  const characterEl = (row: CharacterRow, narrow: boolean): HTMLElement => {
    const online = row.presence.online === true;
    const clash = [...src.rows().values()].some(r => r.id !== row.id && first(r.name).toLowerCase() === first(row.name).toLowerCase());
    const label = clash ? row.name : first(row.name); // look-alike first names: show the full nickname (board 3), the chip may grow to 132px
    let el: HTMLElement, av: HTMLElement;
    if (narrow) {
      if (row.needsReauth) { el = $(tpl('chip-narrow-ra'), '.chip'); av = $(el, '.av'); } else { el = $(tpl('chip-narrow'), '.av'); av = el; }
    } else {
      el = $(tpl('chip'), '.chip');
      av = $(el, '.av');
      el.dataset.c = first(row.name);
      setLabel(el, label);
      if (row.needsReauth) { el.classList.add('ra'); el.append(tpl('chip-key')); } else el.classList.toggle('off', !online);
    }
    av.classList.toggle('on', online);
    setInitials(av, row.initials);
    applyPortrait(av, row.portrait, online && !row.needsReauth);
    if (row.portrait !== undefined && el !== av) { // board 3: the chip takes 3px of padding on the left, its text sits in .nm
      el.classList.add('px');
      const t = [...el.childNodes].find(n => n.nodeType === Node.TEXT_NODE);
      if (t) { const nm = document.createElement('span'); nm.className = clash ? 'nm w' : 'nm'; nm.textContent = t.textContent; t.replaceWith(nm); }
    }
    el.dataset.id = String(row.id); // a hook for the page script (no styling)
    el.setAttribute('aria-label', `${row.name}, ${row.needsReauth ? 're-authorisation needed' : online ? 'online' : 'offline'}`);
    press(el, () => acts.focus(row.id));
    attachCard(el, () => {
      const r = src.rows().get(row.id);
      return r ? characterCard(r, src.groupName(r.id), closeCard) : null;
    });
    return el;
  };

  const collapsedEl = (g: GroupRow, narrow: boolean): HTMLElement => {
    const members = src.members(g);
    const t = collapsedText(g.name, members.map(m => ({ online: m.presence.online })));
    let el: HTMLElement;
    if (narrow) {
      el = $(tpl('chip-coll'), '.chip');
      setLabel(el, `${g.name} · ${members.length}`);
      if (t.on) $(el, '.sd').removeAttribute('style'); // the board's dot: dim for a group nobody is in, the default colour otherwise
    } else if (t.on) {
      el = $(tpl('chip-coll-on'), '.chip');
      const proto = $(el, '.stack .av');
      proto.remove();
      for (const m of members.slice(0, MAX_STACK)) {
        const mini = proto.cloneNode(true) as HTMLElement;
        mini.classList.toggle('on', m.presence.online === true);
        setInitials(mini, [...m.initials][0] ?? '');
        $(el, '.stack').append(mini);
      }
      setLabel(el, t.text);
    } else {
      el = $(tpl('chip-coll'), '.chip');
      setLabel(el, t.text);
    }
    if (members.some(m => m.needsReauth)) { el.classList.add('ra'); el.append(tpl('chip-key')); }
    el.dataset.group = g.id;
    el.setAttribute('aria-label', members.some(m => m.needsReauth) ? `${t.text}, re-authorisation needed` : t.text);
    press(el, () => collapse(g.id, false));
    attachCard(el, () => {
      const cur = src.view?.groups.find(x => x.id === g.id);
      if (!cur) return null;
      const ms = src.members(cur);
      return groupCard(collapsedText(cur.name, ms.map(m => ({ online: m.presence.online }))).text, ms);
    });
    return el;
  };

  const moreEl = (n: number): HTMLElement => {
    const el = $(tpl('chip-more'), '.chip');
    setLabel(el, `+${n}`);
    el.setAttribute('aria-label', `${n} more characters, open the overview`);
    el.dataset.more = '1'; // a hook for restoring the keyboard focus after a redraw (no styling)
    press(el, () => acts.overview());
    return el;
  };

  const groupEl = (g: GroupRow, rows: Map<number, CharacterRow>, shown: number, more: number, narrow: boolean): HTMLElement => {
    const grp = $(tpl('chip-grp'), '.grp');
    const gl = $(grp, '.gl');
    if (narrow) gl.remove();
    else {
      gl.textContent = `${g.name} · ${g.characterIds.length}`;
      gl.dataset.gl = g.id; // hook for the focus restore (no styling)
      gl.setAttribute('aria-expanded', 'true');
      press(gl, () => collapse(g.id, true));
    }
    for (const id of g.characterIds.slice(0, shown)) { const r = rows.get(id); if (r) grp.append(characterEl(r, narrow)); }
    if (more > 0) grp.append(moreEl(more));
    return grp;
  };

  const addEl = (): HTMLElement => {
    const el = $(tpl('chip-add'), '.chip');
    if (acts.add) { const add = acts.add; press(el, () => add()); } else el.hidden = true; 
    return el;
  };

  // ---- fitting -------------------------------------------------------------------------------------------------------------

  /** Measures every element the fit may need, once per data change; the `+6` and `+17` fold the group box and the larger gap between groups into fitChips' single gap. */
  function measure(groups: GroupRow[], rows: Map<number, CharacterRow>, narrow: boolean): FitWidths {
    const box = document.createElement('div');
    box.setAttribute('data-repo-only', 'true');
    box.style.cssText = 'position:fixed;left:0;top:0;width:max-content;visibility:hidden;pointer-events:none;display:flex;align-items:center;gap:6px';
    win.append(box);
    const total = groups.reduce((a, g) => a + g.characterIds.length, 0);
    const w = { gap: 6, label: {} as Record<string, number>, coll: {} as Record<string, number>, chip: {} as Record<number, number>, more: 0 };
    const els: { read: () => void }[] = [];
    const add = (el: HTMLElement, set: (px: number) => void): void => { box.append(el); els.push({ read: () => set(el.getBoundingClientRect().width) }); };
    add(moreEl(total), px => { w.more = px; });
    for (const g of groups) {
      // The label is measured where its CSS applies (`.grp .gl`: the mono 10 px caps with letter spacing): inside a `.grp` that holds only it. That width
      // already has the box's padding and border; the 6 is the larger gap between two groups. Narrow: the empty box.
      const lab = $(tpl('chip-grp'), '.grp');
      if (narrow) $(lab, '.gl').remove(); else $(lab, '.gl').textContent = `${g.name} · ${g.characterIds.length}`;
      add(lab, px => { w.label[g.id] = narrow ? px : px + 6; });
      add(collapsedEl(g, narrow), px => { w.coll[g.id] = px + 6; });
      for (const id of g.characterIds) { const r = rows.get(id); if (r) add(characterEl(r, narrow), px => { w.chip[id] = px; }); }
    }
    for (const e of els) e.read();
    box.remove();
    return w;
  }

  /** The room for the chips: the bar's inner width less what is not chips (the search box, the status area, the buttons) and the gaps between them. */
  function available(): number {
    const cs = getComputedStyle(top);
    const gap = parseFloat(cs.columnGap) || 12;
    const inner = top.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    for (const el of drawn) el.style.display = 'none'; // the other items shrink while the chips overflow: measure them without
    let others = 0, n = 0;
    for (const k of top.children) {
      const el = k as HTMLElement;
      if (drawn.includes(el) || el.classList.contains('sp') || el.hidden) continue;
      others += el.getBoundingClientRect().width;
      n++;
    }
    for (const el of drawn) el.style.display = '';
    return inner - others - gap * (n + 1) + 6; // `.sp` is one more item; the 6 is the group gap fitChips counts after the last group
  }

  // ---- drawing -------------------------------------------------------------------------------------------------------------

  /** Where the keyboard is among the chips, so a redraw can put it back (the chip it was on may be gone: the group's label takes over from its collapsed chip). */
  function focusKey(): string | undefined {
    const a = document.activeElement as HTMLElement | null;
    if (!a || !drawn.some(d => d.contains(a))) return undefined;
    if (a.dataset.id) return `id:${a.dataset.id}`;
    if (a.dataset.group) return `group:${a.dataset.group}`;
    if (a.dataset.gl) return `group:${a.dataset.gl}`;
    if (a.dataset.more) return 'more';
    return undefined;
  }
  function restoreFocus(key: string | undefined): void {
    if (!key) return;
    const sel = key === 'more' ? '[data-more]' : key.startsWith('id:') ? `[data-id="${CSS.escape(key.slice(3))}"]` : `[data-group="${CSS.escape(key.slice(6))}"], [data-gl="${CSS.escape(key.slice(6))}"]`;
    for (const d of drawn) { const t = d.matches(sel) ? d : d.querySelector<HTMLElement>(sel); if (t) { focusQuietly(t); return; } }
  }

  function clear(): void {
    closeCard(top); // a row's card in the overview stays
    for (const el of drawn) el.remove();
    drawn = [];
  }

  // A redraw replaces every chip: while a pointer is down inside the bar the press would lose its click (the chip it went down on is gone by the
  // release). The redraw waits for the release (or the cancel, or the window losing the pointer) and then runs once.
  let down = false;
  let held = false;
  let downTimer: ReturnType<typeof setTimeout> | undefined;
  const release = (): void => {
    clearTimeout(downTimer);
    if (!down) return;
    down = false;
    if (held) { held = false; setTimeout(() => schedule(), 0); } // after the click event of this release
  };
  top.addEventListener('pointerdown', () => { down = true; clearTimeout(downTimer); downTimer = setTimeout(release, 5000); }, true); // a release that never comes must not freeze the chips
  for (const ev of ['pointerup', 'pointercancel'] as const) window.addEventListener(ev, release, true);
  window.addEventListener('blur', release);

  function draw(): void {
    timer = undefined;
    if (down) { held = true; return; }
    const view = src.view;
    const narrow = win.dataset.mode === 'narrow';
    const groups = (view?.groups ?? []).filter(g => g.characterIds.length > 0);
    const rows = src.rows();
    const sig = JSON.stringify([narrow, view?.vault.available, groups.map(g => [g.id, g.name, g.chipsCollapsed, g.characterIds]),
      [...rows.values()].map(r => [r.id, r.name, r.initials, r.presence.online, r.needsReauth])]);
    const room = !view || !view.vault.available || groups.length === 0 ? 0 : available();
    const key = `${sig}|${Math.round(room)}`;
    if (key === lastKey) return;
    lastKey = key;
    const focused = focusKey();
    clear();
    if (!view || !view.vault.available) return; // no keychain, no characters to show (the overview says why)
    const anchor = $(top, '.sp');
    const put = (el: HTMLElement): void => { top.insertBefore(el, anchor); drawn.push(el); };
    if (groups.length === 0) { put(addEl()); return; }
    if (!widths || widths.key !== sig) widths = { key: sig, w: measure(groups, rows, narrow) };
    const res = fitChips(groups.map(g => ({ id: g.id, expanded: !g.chipsCollapsed, chipIds: g.characterIds })), widths.w, room);
    const shown = res.overflow ? groups.slice(0, res.fit) : groups;
    for (const g of shown) {
      const f = res.groups.find(x => x.id === g.id)!;
      put(f.expanded ? groupEl(g, rows, f.shown, f.more, narrow) : collapsedEl(g, narrow));
    }
    if (res.overflow) put(moreEl(groups.slice(res.fit).reduce((a, g) => a + g.characterIds.length, 0)));
    restoreFocus(focused);
  }

  const schedule = (): void => { if (timer === undefined) timer = setTimeout(draw, 0); };

  let seen = false;
  on('characters.changed', v => { seen = true; src.view = v; schedule(); });
  on('window.state', () => schedule());
  new ResizeObserver(() => schedule()).observe(top);
  const st = top.querySelector('.st');
  if (st) new ResizeObserver(() => schedule()).observe(st);
  void document.fonts?.ready.then(() => { widths = undefined; lastKey = ''; schedule(); });

  const ready = (async () => {
    try { const v = await call('characters.view', {}); if (!seen) src.view = v; } catch { /* the host is not serving characters: no chips */ }
    schedule();
  })();
  return { ready };
}
