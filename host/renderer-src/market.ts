// The Marketplace pages (the Marketplace boards): the list of listings in `.main` and one
// listing's page, ported from the templates `mp-*`, `ms-*` and `mi-*` (verbatim board fragments, selftest-parity PAR-market). The page draws what the
// host says (`market.view`, `market.entry`, `market.updates`, the events `market.changed`, `market.install.state`, `market.updates.changed`) and keeps no
// trust state of its own: Install and Update are off whenever the host's install gate (`MarketView.gate`: installGate, a block kept across a
// restart and the head's expiry included) is closed or the index state is one the "not reachable" or "not verified" boards draw, so the page never offers what the host refuses;
// whatever the page leaves on, the host still decides (an install it refuses answers `not_allowed` and the page draws the state again). Every listing and manifest string goes in as text
// (`textContent`), never as markup. A call that installs, updates or opens a source page is made from a click or key handler only, never on load,
// refresh or an event: the host needs the user's gesture for each of them.
import { call, on } from './bridge.js';
import { $, leaveScrim, text, tpl } from './dom.js';
import { press, setColor, setLabel } from './common.js';
import { holdInert, reqRow, trap } from './prompt.js';
import { closeAllPopups, releaseLayer, withLayer } from './layer.js';
import { OFFICIAL_NAME, OFF, offLine, offOf, quotedName, sourceOff, srcOffTitle, updLine } from './marketgate.js';
import type { Off } from './marketgate.js';
import { KIND_WORD, identityLines, lookalike, updateKind } from './identity.js';
import { FAILED, ago, dayOr, mb } from './fmt.js';
import type { HomeItem, MarketCard, MarketCategory, MarketInstallState, MarketPage, MarketShotInfo, MarketView, PluginUpdateRow, PluginUpdatesView } from '../shared/hostui';

/** The official index's name where a card, a filter chip or a page names its source: the board's own words (the host sends a name for private sources only). */
/**
 * A listing's route key: its id, and a private source's id before it (`<16 hex>/<id>`), so two sources that list the same plugin id are two pages. The page-main route
 * carries it as an opaque string; the host calls take the two parts.
 */
const keyOf = (id: string, sourceId?: string): string => (sourceId === undefined ? id : `${sourceId}/${id}`);
const KEY = /^([0-9a-f]{16})\/(.+)$/;
const splitKey = (k: string): { id: string; sourceId?: string } => { const m = KEY.exec(k); return m ? { id: m[2], sourceId: m[1] } : { id: k }; };
/** A name the user typed: text, with the whole name in the title where the ellipsis cuts it. */
function nameIn(el: HTMLElement, name: string): void { text(el, name); el.title = name; }

/** An install as the page follows it: the host's states, and `other` for a call the host rejected (it says nothing of the download). */
type PageInstall = MarketInstallState | { id: string; phase: 'failed'; error: 'other' };
/** How long a revoked card's reason is left alone after the host failed to give it (the next event after that asks again). */
const REASON_BACKOFF_MS = 30_000;
/** How long "Check now" stays off after a check that ended well (the host holds a manual check back for as long: hostui/market.ts MANUAL_CHECK_MIN_MS). */
const CHECK_COOLDOWN_MS = 30_000;
const CHECK_OFF = 'Update checks are off. Turn them on in Settings > Updates.';
const CHECK_SOON = 'Checked a moment ago. You can check again in 30 seconds.';
/** "just now", "12 min ago", then the hours and days of `ago`. */
const checkedWord = (ms: number): string => { const min = Math.floor((Date.now() - ms) / 60_000); return min < 1 ? 'just now' : min < 60 ? `${min} min ago` : ago(ms); };

/** What the page asks of the main window. */
export type MarketCtx = {
  /** True in the narrow window (two columns of cards). */
  narrow(): boolean;
  /** Goes to the page of listing `id`, or (null) to the list. */
  open(id: string | null): void;
  /** Opens an installed plugin in the main window. */
  openPlugin(id: string): void;
  /** Settings, Plugins, with the uninstall question for the plugin. */
  uninstall(id: string): void;
  /** Settings, Appearance. */
  appearance(): void;
  /** No verified list is held any more: back to Home. */
  leave(): void;
  /** Settings, Plugins, the Plugin sources slab (the banner's Details). */
  sources(): void;
};
export type MarketHandle = { destroy(): void; show(id: string | null): void; relayout(): void };

let wanted: string | undefined;
/**
 * The palette's "No match? Browse the marketplace": the next draw of the list starts with this search. The text becomes the search field's
 * value (`input.value`) and the filter, never markup.
 */
export function requestSearch(q: string): void { wanted = q; }

const CATEGORY_LABEL: Record<MarketCategory, string> = {
  intel: 'Intel', industry: 'Industry', fleet: 'Fleet', fitting: 'Fitting', logistics: 'Logistics', tools: 'Tools', themes: 'Themes',
};

/** A reason as a sentence of its own: the listing's text with a full stop at the end when it has none. */
const sentence = (s: string): string => (/[.!?]$/.test(s) ? s : `${s}.`);
const one = (id: string): HTMLElement => tpl(id).firstElementChild as HTMLElement;
/**
 * A click or Enter or Space on `el`, and the click goes no further (a button inside a card is not the card). A held key's repeat does
 * nothing (one press, one call).
 */
function act(el: HTMLElement, fn: () => void): void {
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  el.addEventListener('click', e => { e.stopPropagation(); fn(); });
  el.addEventListener('keydown', e => { if (e.target === el && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); if (!e.repeat) fn(); } });
}
function off(el: HTMLElement, title?: string): void {
  el.setAttribute('aria-disabled', 'true');
  if (title !== undefined) el.title = title;
}
/** The theme card's tag: "Theme package · 4 themes" with the count of an added package (the catalog has none: a listing not added reads "Theme package"). */
const themeTag = (c: MarketCard): string => (c.themes === undefined ? 'Theme package' : `Theme package · ${c.themes} ${c.themes === 1 ? 'theme' : 'themes'}`);
/** The text node(s) beside an icon of `el`. */
const label = (el: Element, s: string): void => setLabel(el, s);
/** The tag of a card whose id another origin holds (`id_taken`): the app, the user's own copy, or an index; a removed source only when the record says so. */
const takenTag = (t: NonNullable<MarketCard['idTaken']>): string => (t.origin === 'bundled' ? 'Built in the app' : t.origin === 'manual' ? 'Installed by hand' : `Installed from ${t.by ?? 'a removed source'}`);

export function mountMarket(main: HTMLElement, ctx: MarketCtx, first: string | null): MarketHandle {
  let gone = false;
  let view: MarketView | null = null;
  let updates: PluginUpdatesView | null = null;
  let colors = new Map<string, string>();      // plugin id -> palette class, from the home list
  let states = new Map<string, string>();      // plugin id -> its state, from the home list (a running plugin restarts with its update)
  let homeSig = '';
  const installs = new Map<string, PageInstall>(); // the install this page started or follows, by listing id
  const working = new Set<string>();           // ids whose update call is in flight
  const reasons = new Map<string, { reason: string; date: string }>(); // revoked listings' reason and date (from their page data)
  let routeId: string | null = first;
  let query = '';
  let category: MarketCategory | null = null;
  let sourceFilter: string | null = null;      // null every source, '' the official index, else a private source's id
  /** The palette's pending search, if any: it replaces the filter (a category would hide matches). */
  const takeWanted = (): void => { if (wanted === undefined) return; query = wanted.slice(0, 200); category = null; wanted = undefined; };
  takeWanted();
  let entry: MarketPage | null = null;
  let token = 0;                                // a newer show() or refresh makes an older answer stale
  // A market.changed is newer than any market.view answer asked for before it: a refresh keeps its view only when no event came while it
  // waited. (A market.updates.changed always runs a refresh of its own, which corrects the rows.)
  let viewSeq = 0;
  let verified: HTMLElement | null = null;        // the template's "Signed index verified" tag
  let listNodes: { count: HTMLElement; bar: HTMLElement; cats: HTMLElement; feedback: HTMLElement | null; srcRow?: HTMLElement; scroller?: HTMLElement; slots: HTMLElement[]; input: HTMLInputElement } | null = null;
  let refreshing: Promise<void> | null = null;
  let again = false;
  let retrying = false;                         // The unreachable state's Retry: its market.check has not been answered
  let manual: 'none' | 'running' | 'done' = 'none'; // the bar's "Check now": pressed and waiting, or answered (the result line shows after a press only)
  let coolTimer: ReturnType<typeof setTimeout> | undefined; // draws the list again when the button comes back on
  const unsub: (() => void)[] = [];

  const hasSrc = (): boolean => (view?.sources?.length ?? 0) > 0; // The source line, the filter and the bar's label draw once a private source is added
  const rowOf = (id: string): PluginUpdateRow | undefined => updates?.rows.find(r => r.id === id);

  // ---- data ------------------------------------------------------------------------------------------------------------------------------------

  // One ask per revoked card at a time, and none for a while after the host failed to answer (N revoked cards are not N calls at every event).
  const askingReason = new Set<string>();
  const reasonFailedAt = new Map<string, number>();
  const needsReason = (): void => {
    for (const c of view?.cards ?? []) {
      if (!c.revoked || reasons.has(keyOf(c.id, c.sourceId)) || askingReason.has(keyOf(c.id, c.sourceId))) continue;
      const id = c.id, key = keyOf(c.id, c.sourceId);
      const failedAt = reasonFailedAt.get(key);
      if (failedAt !== undefined && Date.now() - failedAt < REASON_BACKOFF_MS) continue;
      askingReason.add(key);
      void call('market.entry', c.sourceId === undefined ? { id } : { id, sourceId: c.sourceId }).then(p => {
        if (gone) return;
        if (p.revokedReason === undefined || p.revokedDate === undefined) { reasonFailedAt.set(key, Date.now()); return; }
        reasonFailedAt.delete(key);
        reasons.set(key, { reason: p.revokedReason, date: p.revokedDate });
        if (routeId === null) drawList();
      }, () => { reasonFailedAt.set(key, Date.now()); }).finally(() => { askingReason.delete(key); });
    }
  };

  /** Reads everything again (the view, the update rows, the page of the open listing); calls that arrive meanwhile share one more run. */
  function refresh(): Promise<void> {
    if (refreshing) { again = true; return refreshing; }
    const run = async (): Promise<void> => {
      const t = ++token;
      const id = routeId;
      const vs = viewSeq;
      const [v, u, p] = await Promise.all([
        call('market.view', {}).catch(() => null),
        call('market.updates', {}).catch(() => null),
        id === null ? Promise.resolve(null) : call('market.entry', splitKey(id)).catch(() => undefined),
      ]);
      if (gone || t !== token) return;
      if (v && vs === viewSeq) view = v;
      if (u) updates = u;
      if (view && !view.visible) { ctx.leave(); return; } // The marketplace shows only while a verified list is held
      if (id !== null) {
        if (p === undefined) { ctx.open(null); return; } // the listing is gone
        if (p) entry = p;
      }
      needsReason();
      draw();
    };
    refreshing = run().finally(() => {
      refreshing = null;
      if (again) { again = false; void refresh(); }
    });
    return refreshing;
  }

  // ---- calls made from clicks only (the host needs the gesture) ----------------------------------------------------------------------------------

  const settle = (s: PageInstall): void => {
    installs.set(s.id, s);
    if (s.phase === 'failed' && s.error === 'not_allowed') installs.delete(s.id); // the index state says why: the page draws it again
    if (s.phase === 'denied') installs.delete(s.id);
    if (s.phase === 'installed' || s.phase === 'failed' || s.phase === 'denied') void refresh(); else draw();
  };
  function install(id: string, sourceId?: string): void {
    const cur = installs.get(id);
    if (cur && (cur.phase === 'downloading' || cur.phase === 'checking' || cur.phase === 'prompt' || cur.phase === 'installing')) return; // one at a time
    installs.set(id, { id, phase: 'downloading', received: 0, total: 0 });
    draw();
    // A call the host rejects: `not_allowed` and `not_permitted` (no gesture) draw the page again from the index state, as before. Any other code (bad_params, internal, ...)
    // is not a download that did not finish: the failure box says that something went wrong. A download that did not finish is the install's own `failed` state.
    call('market.install', sourceId === undefined ? { id } : { id, sourceId }).then(settle, (e: unknown) => settle({ id, phase: 'failed', error: /^not_(allowed|permitted)$/.test((e as { code?: string } | null)?.code ?? '') ? 'not_allowed' : 'other' }));
  }
  function update(id: string, force: boolean): void {
    if (working.has(id)) return;
    working.add(id);
    draw();
    call('market.update', force ? { id, force: true } : { id }).catch(() => {}).then(() => { working.delete(id); void refresh(); });
  }
  // One call at a time: the second click of a double click, or a press while the browser opens, opens nothing more.
  let opening = false;
  const once = (p: () => Promise<unknown>): void => {
    if (opening) return;
    opening = true;
    void p().catch(() => {}).finally(() => { opening = false; });
  };
  const openSource = (id: string, sourceId?: string): void => once(() => call('market.openSource', sourceId === undefined ? { id } : { id, sourceId }));
  // "Report on Discord" names no plugin (`market.report` opens the project's fixed invite): a listing that is not installed has none to name.
  const report = (): void => once(() => call('market.report', {}));

  // ---- the list ---------------------------------------------------------------------------------------------------------------------------------

  /**
   * The index tag of the bar and what goes with it, from offOf first (unreachable, unverified or expired: Install off), then the state with
   * Install on: checking, not saved, update checks off, verified. An idle state with checks on is the moment before the first
   * check: no tag.
   */
  function indexParts(v: MarketView): { tag: HTMLElement | null; slots: HTMLElement[]; over: boolean } {
    const s = v.state;
    const held = s.held;
    const slots: HTMLElement[] = [];
    const why = offOf(v);
    if (why === 'offline') return { tag: one('ms-tag-offline'), slots, over: true };
    if (why === 'unverified' || why === 'older') {
      const banner = one('ms-banner-unverified');
      const b = $($(banner, ':scope > div'), 'span');
      const on = held ? dayOr(held.verifiedAt) : null; // no date to name: the sentence leaves the first clause out
      text(b, `${on === null ? '' : `EVE-Cyno kept the list it verified on ${on}. `}Installing and updating are off until a list verifies again. Nothing was installed.`);
      act($(banner, '.btn'), report);
      return { tag: one('ms-tag-unverified'), slots: [banner], over: false };
    }
    if (why === 'stale') {
      const note = one('ms-note-stale');
      const signed = held ? dayOr(Date.parse(held.generated)) : null;
      text($(note, 'span'), `The plugin list is out of date${signed === null ? '' : ` (signed ${signed})`}. Installing and updating are off until it refreshes. If your computer's clock is wrong, set it right.`);
      return { tag: one('ms-tag-stale'), slots: [note], over: false };
    }
    if (s.phase === 'checking') return { tag: one('ms-tag-checking'), slots, over: false };
    if (s.phase === 'error' && s.reason === 'disk') return { tag: one('ms-tag-disk'), slots: [one('ms-note-disk')], over: false };
    if (!v.checksOn && held) return { tag: one('ms-tag-off'), slots: [one('ms-note-off')], over: false };
    return { tag: null, slots, over: false };
  }

  function card(c: MarketCard, why: Off | null): HTMLElement {
    const el = one('mp-card');
    text($(el, '.pn'), c.name);
    text($(el, '.by'), `${c.author} · v${c.version}`);
    const key = keyOf(c.id, c.sourceId);
    const reason = reasons.get(key);
    const priv = c.sourceId !== undefined; // a private source's listing
    // a private source revokes its own plugins only: the card says by whom, with no date
    text($(el, 'p'), c.revoked && reason ? (priv ? `Revoked by ${quotedName(c.sourceName ?? '')}: ${reason.reason}` : `Revoked on ${reason.date}: ${reason.reason}`) : c.summary);
    if (hasSrc()) { // the source under the maker line
      const line = one('src-card-source');
      nameIn($(line, 'span'), c.sourceName ?? OFFICIAL_NAME);
      $(el, '.by').after(line);
    }
    const perms = $(el, '.perms');
    if (c.type === 'theme') { const tp = one('mi-perms-theme'); label($(tp, '.tag'), themeTag(c)); perms.replaceWith(tp); }
    else {
      const tag = $(perms, '.tag');
      // a plugin that asks for nothing says so ("no permissions")
      perms.replaceChildren(...(c.permTags.length === 0 ? ['no permissions'] : c.permTags).map(t => { const x = tag.cloneNode(false) as HTMLElement; text(x, t); return x; }));
    }
    const cls = colors.get(c.id);
    if (cls !== undefined && (c.installed !== null || c.builtIn)) setColor(el, cls);
    const ft = $(el, '.ft');
    const install$ = (): void => { ctx.open(key); install(c.id, c.sourceId); }; // a click on the card's own Install: the page shows the steps
    let next: HTMLElement;
    let asof = 'signed by source';
    if (c.revoked) {
      el.classList.add('rev');
      next = $(tpl('ms-ft-rev'), '.ft'); // a revoked built-in plugin reads revoked, not built in
      if (priv) { const tag = one('src-rev-ft'); nameIn($(tag, 'span'), c.sourceName ?? ''); next.replaceChildren(tag); }
    }
    else if (c.builtIn) next = $(tpl('ms-ft-builtin'), '.ft');
    else if (c.idTaken) { // another index's copy is installed (`id_taken`): this listing cannot install or update it
      next = document.createElement('div');
      next.className = 'ft';
      next.append(...tpl('src-card-taken').childNodes);
      label($(next, '.tag'), takenTag(c.idTaken));
    }
    else if (c.installed !== null && (c.update ?? rowOf(c.id)?.to ?? null) !== null) {
      // Why the update waits for the user is one word on the tag (looks alike > changed > needs review); a version the user kept the old one over is plain
      const row = rowOf(c.id);
      const kind = row && !row.skipped ? updateKind(row) : null;
      next = $(tpl(kind === null ? 'mi-ft-update' : kind === 'alike' ? 'mi-ft-update-alike' : 'mi-ft-update-changed'), '.ft');
      label($(next, '.tag'), `Update ${c.update ?? row?.to}${kind === null ? '' : ` \u00b7 ${KIND_WORD[kind]}`}`);
    }
    else if (c.installed !== null) next = $(tpl('mi-ft-installed'), '.ft');
    else if (why !== null) {
      next = $(tpl('ms-ft-dis'), '.ft');
      off($(next, '.btn'), priv ? srcOffTitle(why, c.sourceName ?? '', 'Installing') : offLine(why)); // a private source gives its own reason, as the title
      if (priv && why !== 'stale' && why !== 'offline') asof = 'not verified';
    }
    else { next = $(tpl('mp-ft-install'), '.ft'); act($(next, '.btn'), install$); }
    if (priv && !c.revoked && !c.builtIn && !c.idTaken) { // "Not reviewed" and "signed by source", never the official "signed"
      const a = next.querySelector<HTMLElement>('.asof');
      next.insertBefore(one('src-card-notrev'), a);
      if (a) text(a, asof);
    }
    ft.replaceWith(next);
    press(el, () => ctx.open(key));
    el.setAttribute('aria-label', c.name);
    return el;
  }

  function matches(c: MarketCard): boolean {
    if (category !== null && !c.categories.includes(category)) return false;
    if (sourceFilter !== null && (c.sourceId ?? '') !== sourceFilter) return false; // the Source row
    const q = query.trim().toLowerCase();
    return q === '' || c.name.toLowerCase().includes(q) || c.author.toLowerCase().includes(q) || c.summary.toLowerCase().includes(q);
  }

  /** The board's columns: two in the narrow window, three otherwise. */
  const columns = (): string => `tiles ${ctx.narrow() ? 'g2' : 'g3'}`;

  /** The list container: the cards, or the empty block. While the index is unreachable the cards sit inert behind the panel and the list does not scroll. */
  function fillList(): void {
    const n = listNodes!;
    if (!view) return;
    const s = view.state;
    const why = offOf(view);
    const over = why === 'offline';
    const keep = n.scroller?.scrollTop ?? 0;
    n.scroller?.remove();
    const cards = (view?.cards ?? []).filter(matches);
    let scroller: HTMLElement;
    if (cards.length === 0) {
      scroller = one('ms-nomatch'); // the Home empty block, directly in `.main`
      text($(scroller, 'p'), query.trim() !== '' ? `No plugin matches “${query.trim()}”.` : 'No plugins are listed yet.');
    } else {
      scroller = one('mp-list');
      const grid = $(scroller, '.tiles');
      grid.className = columns();
      grid.append(...cards.map(c => card(c, c.sourceId === undefined ? why : sourceOff(view, c.sourceId))));
      if (over) {
        const dim = one('ms-dim');
        dim.inert = true; // the cards sit behind the panel: no click and no Tab
        dim.append(grid);
        scroller.replaceChildren(dim);
        scroller.classList.remove('scroll');
        const panel = one('ms-over');
        const held = s.held;
        text($(panel, 'p'), `Showing the list from ${held ? ago(held.verifiedAt) : 'earlier'}. Installing needs a connection.`);
        const retry = $(panel, '.btn');
        act(retry, () => {
          if (retry.getAttribute('aria-disabled') === 'true' || retrying) return; // one check at a time: off while the host has not answered
          retrying = true;
          off(retry);
          void call('market.check', {}).catch(() => {}).then(() => { retrying = false; if (!gone) void refresh(); });
        });
        scroller.append(panel);
      } else scroller.addEventListener('scroll', () => scroller.classList.toggle('sc', scroller.scrollTop > 0), { passive: true });
    }
    n.scroller = scroller;
    main.append(scroller);
    if (keep > 0) scroller.scrollTop = keep;
  }

  function drawList(): void {
    if (!view) return;
    if (!listNodes) {
      const head = tpl('mp-page');
      const input = $(head, '.mp-bar .search > input.mp-in') as HTMLInputElement; // the board's own input: type=search, aria-label and placeholder come with it
      input.maxLength = 200;
      input.spellcheck = false;
      input.autocomplete = 'off';
      input.value = query;
      input.addEventListener('input', () => { query = input.value; fillList(); });
      input.addEventListener('keydown', e => { if (e.key === 'Escape' && input.value !== '') { e.preventDefault(); input.value = ''; query = ''; fillList(); } });
      verified = $(head, '.mp-bar .tag').cloneNode(true) as HTMLElement;
      act($(head, '.mp-bar .btn'), checkNow);
      listNodes = { count: $(head, '.ph .meta span'), bar: $(head, '.mp-bar'), cats: $(head, '.cats'), feedback: head.querySelector<HTMLElement>('.mp-bar > .note2'), slots: [], input };
      main.replaceChildren(...head.children);
    }
    const n = listNodes;
    const s = view.state;
    const total = view.cards.length;
    text(n.count, `${total} ${total === 1 ? 'plugin' : 'plugins'}`);
    // the index tag: "Signed index verified" (the template's own) while a check ended well, the state's tag otherwise
    const parts = indexParts(view);
    const next = parts.tag ?? (s.phase === 'ok' ? (verified!.cloneNode(true) as HTMLElement) : null);
    barSource(n);
    const now = n.bar.querySelector('.tag');
    if (now && next) now.replaceWith(next); else if (now) now.remove(); else if (next) (n.bar.querySelector('.lbl') ?? $(n.bar, '.search')).after(next);
    drawCheckNow(n.bar, view);
    drawListRest(parts);
  }

  /**
   * Once a private source is added the bar names the index the verified tag speaks for (a label before the tag) and drops the Feedback note (each
   * plugin's page says where to send feedback, by source); with none added the bar stays as the earlier boards draw it.
   */
  function barSource(n: NonNullable<typeof listNodes>): void {
    const lbl = n.bar.querySelector('.lbl');
    if (hasSrc()) {
      if (!lbl) $(n.bar, '.search').after(one('src-bar-lbl'));
      n.feedback?.remove();
    } else {
      lbl?.remove();
      if (n.feedback && !n.feedback.isConnected) n.bar.append(n.feedback);
    }
  }

  /**
   * The bar's "Check now": off with the reason as its title while update checks are off, while a check runs and for
   * CHECK_COOLDOWN_MS after one that ended well. After a press the line names the result: nothing new, or how many plugin updates the check found.
   */
  function drawCheckNow(bar: HTMLElement, v: MarketView): void {
    const btn = $(bar, '.btn');
    const s = v.state;
    const soon = s.phase === 'ok' && Date.now() - s.checkedAt < CHECK_COOLDOWN_MS;
    const busy = manual === 'running' || s.phase === 'checking';
    const title = !v.checksOn ? CHECK_OFF : soon ? CHECK_SOON : '';
    const disabled = !v.checksOn || busy || soon;
    btn.classList.toggle('dis', disabled);
    if (disabled) btn.setAttribute('aria-disabled', 'true'); else btn.removeAttribute('aria-disabled');
    if (title !== '') btn.title = title; else btn.removeAttribute('title');
    btn.querySelector('svg')?.classList.toggle('spin', busy);
    bar.querySelector('[data-ck]')?.remove();
    if (manual === 'done' && s.phase === 'ok') {
      const note = one('mp-ck-note');
      note.dataset.ck = 'true';
      const found = (updates?.rows ?? []).filter(r => !r.skipped).length;
      text(note, `Checked ${checkedWord(s.checkedAt)}. ${found === 0 ? 'Nothing new.' : `${found} ${found === 1 ? 'update' : 'updates'} found.`}`);
      btn.after(note);
    }
    clearTimeout(coolTimer);
    if (soon && s.phase === 'ok') coolTimer = setTimeout(() => { if (!gone && routeId === null) drawList(); }, CHECK_COOLDOWN_MS - (Date.now() - s.checkedAt) + 50);
  }

  /** A press on "Check now": one call, flagged manual (the host holds a second one back); the page is read again when it answers. */
  function checkNow(): void {
    const b = view && listNodes ? listNodes.bar.querySelector('.btn') : null;
    if (!b || b.getAttribute('aria-disabled') === 'true' || manual === 'running') return;
    manual = 'running';
    drawList();
    void call('market.check', { manual: true }).catch(() => {}).then(() => { manual = 'done'; if (!gone) void refresh(); });
  }

  /** The Source row above the categories: All sources, the official index, then each private source (its name cut with an ellipsis, in full as the title). */
  function drawSourceRow(n: NonNullable<typeof listNodes>): void {
    n.srcRow?.remove();
    n.srcRow = undefined;
    const sources = view?.sources ?? [];
    if (sources.length === 0) { sourceFilter = null; return; }
    if (sourceFilter !== null && sourceFilter !== '' && !sources.some(x => x.id === sourceFilter)) sourceFilter = null; // that source was removed
    const row = $(tpl('src-cats'), '.cats');
    const [all, official] = [...row.querySelectorAll<HTMLElement>('.cat')];
    const pick = (el: HTMLElement, key: string | null): void => {
      el.classList.toggle('on', sourceFilter === key);
      press(el, () => { sourceFilter = key; row.querySelectorAll('.cat').forEach(x => x.classList.toggle('on', x === el)); fillList(); });
    };
    pick(all, null);
    pick(official, '');
    for (const x of sources) {
      const chip = $(tpl('src-cat-name'), '.cat');
      nameIn($(chip, 'span'), x.name);
      pick(chip, x.id);
      row.append(chip);
    }
    n.cats.before(row);
    n.srcRow = row;
  }

  function drawListRest(parts: { slots: HTMLElement[] }): void {
    const n = listNodes!;
    // categories: All, then the ones the listings use
    const proto = $(tpl('mp-page'), '.cats .cat');
    const mk = (word: string, key: MarketCategory | null): HTMLElement => {
      const el = proto.cloneNode(true) as HTMLElement;
      text(el, word);
      el.classList.toggle('on', category === key);
      press(el, () => { category = key; n.cats.querySelectorAll('.cat').forEach(x => x.classList.toggle('on', x === el)); fillList(); });
      return el;
    };
    n.cats.replaceChildren(mk('All', null), ...(view?.categories ?? []).map(c => mk(CATEGORY_LABEL[c], c)));
    drawSourceRow(n);
    // the notes and the banners between the categories and the list
    for (const x of n.slots) x.remove();
    const slots = [...parts.slots];
    for (const src of view?.sources ?? []) { // a source whose list does not verify gets the plain red banner of its own; the others say why on their cards' Install
      const why = offOf(src);
      if (why !== 'unverified' && why !== 'older') continue;
      const banner = one('src-banner');
      text($(banner, 'b'), `${quotedName(src.name)}: plugin list not verified.`);
      act($(banner, '.btn'), ctx.sources);
      slots.push(banner);
    }
    const revokedAll = (view?.cards ?? []).filter(c => c.revoked);
    const revoked = revokedAll[0];
    if (revokedAll.length >= 2) {
      // several revoked listings are one banner with the count; it names none of them (their cards say so) and has no button
      const banner = one('mp-banner-many');
      text($(banner, 'b'), `${revokedAll.length} listed plugins were revoked.`);
      slots.push(banner);
    } else if (revoked) {
      const banner = one('mp-banner');
      const r = reasons.get(keyOf(revoked.id, revoked.sourceId));
      const byIt = revoked.sourceId !== undefined; // a private source's revocation is named for the source, never "by the marketplace"
      text($(banner, 'b'), byIt ? `${revoked.name} was revoked by ${quotedName(revoked.sourceName ?? '')}.` : `${revoked.name} was revoked.`);
      text($(banner, 'div > span'), `${byIt ? 'It cannot be installed and is turned off.' : 'It cannot be installed and is disabled where it was installed.'}${r ? ` Reason: ${sentence(r.reason)}` : ''}`);
      act($(banner, '.btn'), () => ctx.open(keyOf(revoked.id, revoked.sourceId)));
      slots.push(banner);
    }
    n.slots = slots;
    n.cats.after(...slots);
    fillList();
  }

  // ---- a listing's page ---------------------------------------------------------------------------------------------------------------------------

  /** The index tone of the open page: the line under a disabled Install. */
  function reasonLine(slab: HTMLElement, why: Off): void {
    const stl = $(slab, '.stl');
    stl.classList.remove('bad', 'warn');
    stl.classList.add(OFF[why].tone);
    $(stl, 'use').setAttribute('href', `#i-${OFF[why].icon}`);
    label(stl, offLine(why));
  }

  /** The visible reason under a disabled Update: the same words as the button's title, in the tone and with the icon of the Install line. */
  function updReason(why: Off): HTMLElement {
    const line = one('mi-stl-off');
    line.classList.remove('bad', 'warn');
    line.classList.add(OFF[why].tone);
    $(line, 'use').setAttribute('href', `#i-${OFF[why].icon}`);
    text($(line, 'span'), updLine(why));
    return line;
  }

  /** The sentence under an update that needs the user: what the permissions or the identity say. The permissions come first, as the prompt has it. */
  function reviewSentence(row: PluginUpdateRow | undefined, to: string): string {
    if (!row?.identity) return `${to} asks for new permissions.`;
    return `${to} ${row.newPermissions ? 'asks for new permissions.' : 'needs your review.'} ${identityLines(row.identity).join(' ')}`;
  }

  /** The version of a revoked plugin's fix that is listed and on offer, or null: none, or a plugin that comes with the app (nothing to update). */
  const fixOf = (p: MarketPage): string | null => (p.revoked && p.installed !== null && !p.builtIn ? (p.update ?? rowOf(p.id)?.to ?? null) : null);

  function progressOf(s: Extract<MarketInstallState, { phase: 'downloading' }>, box: HTMLElement): void {
    const known = s.total > 0;
    label($(box, '.inst-r'), known ? `Downloading ${mb(s.received)} of ${mb(s.total)} MB` : 'Downloading…');
    $(box, '.meter i').style.width = known ? `${Math.min(100, Math.round((s.received / s.total) * 100))}%` : '0%';
  }

  /** The box in the right column's first place: the install button, the steps, the result, the update row, or the state the page is in. */
  function boxFor(p: MarketPage, why: Off | null, plain: HTMLElement): HTMLElement {
    const id = p.id;
    const priv = p.sourceId !== undefined; // a private source's page
    const theme = p.type === 'theme';
    const st = installs.get(id);
    const row = rowOf(id);
    const build = (tid: string): HTMLElement => one(tid);
    // Revoked as drawn: Remove only. With a fixed version listed the box offers Update to it (Review where it asks for more) as well; the fix is gated like
    // every update. A revoked built-in plugin cannot be removed: the box without its Remove.
    if (p.idTaken && p.installed === null) { // another index's copy is installed: Install is off, and the page says whose copy it is
      const box = build(p.idTaken.by === null && p.idTaken.origin === 'source' ? 'src-slab-removed' : 'src-slab-taken');
      if (p.idTaken.by !== null) text($(box, '.note2'), `Installed from ${quotedName(p.idTaken.by)}. Uninstall that copy first, or update it from its own source.`);
      else if (p.idTaken.origin === 'bundled') text($(box, '.note2'), 'This plugin comes with the app, so this listing is not offered.');
      else if (p.idTaken.origin === 'manual') text($(box, '.note2'), 'A copy you added by hand is installed. Remove it first to install this one.');
      if (!priv) $(box, '.sum').remove(); // the official listing: no "Not reviewed"
      return box;
    }
    if (p.revoked) {
      if (p.installed === null && !p.builtIn) return build('mi-box-revoked-off');
      const fix = fixOf(p);
      if (fix !== null) {
        const box = build('mi-box-revoked-fix');
        label($(box, '.inst-r'), priv ? `Installed ${p.installed} \u00b7 revoked by ${p.sourceName ?? 'its source'}` : `Installed ${p.installed} \u00b7 disabled by the marketplace`);
        const [go, rm] = [...box.querySelectorAll<HTMLElement>('.inst-b .btn')];
        if (row?.review) {
          go.classList.replace('p', 'g');
          go.querySelector('svg')?.remove();
          label(go, 'Review');
          const line = $(tpl('mi-box-review'), '.stl');
          text($(line, 'span'), reviewSentence(row, fix));
          if (row.identity && lookalike(row.identity)) line.classList.replace('warn', 'bad');
          $(box, '.inst-b').before(line);
        } else label(go, `Update to ${fix}`);
        if (why !== null) {
          go.classList.remove('p', 'g');
          go.classList.add('dis');
          off(go, updLine(why));
          $(box, '.inst-b').before(updReason(why));
        } else if (working.has(id)) off(go);
        else act(go, () => update(id, row?.skipped === true)); // a Deny of the review skipped this version (no Keep for a revoked one): the host leaves a skipped version alone without `force`; the prompt still opens, the gate still holds
        act(rm, () => ctx.uninstall(id));
        return box;
      }
      const box = build('mi-box-revoked');
      if (priv) label($(box, '.inst-r'), `Revoked by ${p.sourceName ?? 'its source'}`);
      const rm = $(box, '.inst-b');
      if (p.builtIn) rm.remove(); else act($(rm, '.btn'), () => ctx.uninstall(id));
      return box;
    }
    if (p.builtIn) return build('mi-box-builtin');
    if (st) {
      if (st.phase === 'downloading') { const box = build('mi-box-downloading'); progressOf(st, box); return box; }
      if (st.phase === 'checking' || st.phase === 'prompt' || st.phase === 'installing') return build('mi-box-checking');
      // the host's answers that are a page of their own: built in, revoked (nothing installed), one already running
      if (st.phase === 'failed' && st.error === 'built_in') return build('mi-box-builtin');
      if (st.phase === 'failed' && st.error === 'revoked') return build('mi-box-revoked-off');
      if (st.phase === 'failed' && st.error === 'busy') return build('mi-box-checking');
      if (st.phase === 'failed') {
        const why$ = FAILED[st.error];
        if (why$ !== undefined) {
          // a private source's failure box has Retry and a line to ask the source's operators; EVE-Cyno's Discord does not moderate it
          const box = build(priv ? 'src-fail' : 'mi-box-failed');
          text($(box, '.err span'), `Install failed: ${why$}`);
          if (priv) text($(box, '.note2'), `Ask the operators of ${quotedName(p.sourceName ?? '')} about this plugin. EVE-Cyno's Discord does not moderate private sources.`);
          const [retry, rep] = [...box.querySelectorAll<HTMLElement>('.inst-b .btn')];
          if (why !== null) {
            // the host refuses every install while the gate is closed: Retry is drawn off as the Install is (`.dis`, aria-disabled, the reason as its title)
            retry.classList.remove('p', 'g');
            retry.classList.add('dis');
            off(retry, offLine(why));
          } else act(retry, () => install(id, p.sourceId));
          if (rep) act(rep, report);
          return box;
        }
      }
    }
    // The result of a theme card: a theme package just installed, or one that was added before (MarketCard.installed); never Install or a plugin's Open
    if (theme && (p.installed !== null || st?.phase === 'installed')) {
      const box = build('mi-box-theme-done');
      act($(box, '.btn'), () => ctx.appearance());
      return box;
    }
    if (p.installed !== null || (st && st.phase === 'installed')) {
      const version = p.installed ?? (st && st.phase === 'installed' ? st.version : p.version);
      const to = p.update ?? row?.to ?? null; // a version the user kept the old one over is no longer the page's `update`, but its row is still listed
      if (to !== null) {
        const box = build(row?.skipped ? 'mi-box-skipped' : row?.review ? 'mi-box-review' : 'mi-box-update');
        label($(box, '.inst-r'), `Installed ${version} · Update to ${to}`);
        // A review without a change of who the plugin is asks for more (the prompt lists what); with one, the line says what changed (identity.ts) and
        // the prompt shows it again, beside the permission rows. One that does both keeps the design's "asks for new permissions" first.
        if (row?.review && !row.skipped) {
          text($(box, '.stl span'), reviewSentence(row, to));
          if (row.identity && lookalike(row.identity)) $(box, '.stl').classList.replace('warn', 'bad'); // a look-alike is the bad tone
        }
        if (row?.skipped) text($(box, '.stl span'), `You kept ${version}.`);
        const [go, open$, remove$] = [...box.querySelectorAll<HTMLElement>('.inst-b .btn')]; // Update, Review or Update anyway; then Open and Uninstall
        if (why !== null) {
          // the host refuses every update while installing is off (updates.ts userUpdate: not_allowed): drawn as the disabled Install is: `.dis`,
          // aria-disabled, the reason as its title and as a line under the version row
          go.classList.remove('p', 'g');
          go.classList.add('dis');
          off(go, updLine(why));
          $(box, '.inst-b').before(updReason(why));
        } else if (working.has(id)) off(go);
        else act(go, () => update(id, row?.skipped === true));
        act(open$, () => ctx.openPlugin(id));
        act(remove$, () => ctx.uninstall(id)); // not gated: removing a plugin needs no verified list
        // a running plugin restarts with its update; the page says so beside a plain Update (a review has its own line, a kept version its own)
        const run = states.get(id);
        if (why === null && !row?.review && !row?.skipped && (run === 'running' || run === 'starting' || run === 'suspended')) {
          const line = one('mi-stl-run');
          text($(line, 'span'), `${p.name} is running. Updating restarts it.`);
          $(box, '.inst-b').before(line);
        }
        return box;
      }
      const box = build('mi-box-installed');
      label($(box, '.inst-r'), `Installed · v${version}`);
      const [open$, remove$] = [...box.querySelectorAll<HTMLElement>('.inst-b .btn')];
      act(open$, () => ctx.openPlugin(id));
      act(remove$, () => ctx.uninstall(id));
      return box;
    }
    if (theme) {
      const box = build('mi-box-theme');
      const btn = $(box, '.btn');
      if (why !== null) off(btn, offLine(why)); else act(btn, () => install(id));
      return box;
    }
    if (why !== null) {
      const box = build('ms-install-dis');
      reasonLine(box, why);
      if (priv) box.append(one('src-sum-notrev'));
      return box;
    }
    if (priv) { const box = build('src-slab-install'); act($(box, '.btn'), () => install(id, p.sourceId)); return box; } // the not-reviewed line sits under Install
    act($(plain, '.btn'), () => install(id)); // the template's own install box
    return plain;
  }

  /** The page's permission rows (a plugin that asks for nothing says so; an optional item carries the prompt's Optional tag: the tag, no switch). */
  function fillPerms(perms: HTMLElement, p: MarketPage): void {
    const proto = $(perms, '.req');
    for (const r of [...perms.querySelectorAll('.req')]) r.remove();
    perms.append(...(p.lines.length === 0 ? [one('mi-req-none')] : p.lines.map(l => {
      const r = reqRow(proto, l, false);
      if (l.optional) $(r, 'b').after($(tpl('prompt-opt-row'), '.tag'));
      return r;
    })));
  }

  // ---- screenshots -----------------------------------------------------------------------------------------------------------------
  // The page is drawn again from scratch at every change, so what a screenshot is lives here, by id, version and index (`id@version#index`): loading, failed, off (not cached and
  // not allowed to fetch) or the data URL. A reply changes its own tile in place and never draws the page; at most two asks are open at a time.
  const shots = new Map<string, string>();
  const shotTiles = new Map<string, HTMLElement>(); // the current page's tile (an `li`) by key
  let shotGal: HTMLElement | null = null;           // the current page's gallery block
  let shotAsk: HTMLElement | null = null;           // its "Load screenshots" row, while it is drawn
  let shotsOpen = 0;
  const shotWait: (() => void)[] = [];
  type Viewer = { p: MarketPage; i: number; scrim: HTMLElement | null; opener: HTMLElement | null };
  let viewer: Viewer | null = null;
  const shotKey = (p: MarketPage, i: number): string => `${p.id}@${p.version}#${i}`;
  const isUrl = (v: string | undefined): v is string => v !== undefined && v !== 'loading' && v !== 'failed' && v !== 'off';
  const shotSpace = (el: HTMLElement, s: MarketShotInfo): void => { el.style.aspectRatio = `${s.width} / ${s.height}`; };

  /** A tile for its state; a picture's tile is a button that opens the larger view. */
  function shotTile(p: MarketPage, i: number): HTMLElement {
    const v = shots.get(shotKey(p, i));
    const s = p.shots[i];
    if (isUrl(v)) {
      const li = one('mp-shot');
      const box = $(li, '.mp-shot');
      const img = $(li, 'img') as HTMLImageElement;
      shotSpace(box, s);
      img.src = v;
      img.alt = s.caption;
      box.setAttribute('aria-label', s.caption);
      act(box, () => openViewer(p, i, box));
      return li;
    }
    const li = one(v === 'failed' ? 'mp-shot-failed' : v === 'off' ? 'mp-shot-off' : 'mp-shot-ld');
    shotSpace($(li, '.mp-shot'), s);
    return li;
  }

  /** Load screenshots: while update checks are off and a screenshot is not cached; gone when none is `off` any more. */
  function syncShotAsk(p: MarketPage): void {
    const some = p.shotsOff && p.shots.some((_, j) => shots.get(shotKey(p, j)) === 'off');
    if (!some) { shotAsk?.remove(); shotAsk = null; return; }
    if (shotAsk?.isConnected || !shotGal?.isConnected) return;
    const ask = one('mp-shots-load');
    const btn = $(ask, '.mp-shots-load');
    act(btn, () => {
      if (btn.getAttribute('aria-disabled') === 'true') return;
      off(btn);
      call('market.shotsAllow', { id: p.id }).then(() => { if (!gone) { ask.remove(); if (shotAsk === ask) shotAsk = null; askShots(p); } }, () => btn.removeAttribute('aria-disabled'));
    });
    shotGal.append(ask);
    shotAsk = ask;
  }

  function paintShot(p: MarketPage, i: number): void {
    const k = shotKey(p, i);
    const old = shotTiles.get(k);
    if (old?.isConnected) { const li = shotTile(p, i); old.replaceWith(li); shotTiles.set(k, li); }
    syncShotAsk(p);
    if (viewer && viewer.p.id === p.id && viewer.p.version === p.version && viewer.i === i) drawViewer();
  }

  function pumpShots(): void {
    while (shotsOpen < 2 && shotWait.length > 0) { shotsOpen++; shotWait.shift()!(); }
  }

  function askShot(p: MarketPage, i: number): void {
    const k = shotKey(p, i);
    const v = shots.get(k);
    if (v !== undefined && v !== 'off') return; // loading, failed, or here: nothing to ask
    shots.set(k, 'loading');
    if (v === 'off') paintShot(p, i);
    shotWait.push(() => {
      call('market.shot', { id: p.id, index: i }).then(r => (r.state === 'ok' ? r.url : r.state), () => 'failed').then(r => {
        shotsOpen--;
        pumpShots();
        if (gone) return;
        shots.set(k, r);
        paintShot(p, i);
      });
    });
    pumpShots();
  }

  const askShots = (p: MarketPage): void => { for (let i = 0; i < p.shots.length; i++) askShot(p, i); };

  /** The gallery block of a page (tiles in whatever state they are in; the asks go out once it is on screen). */
  function shotsBlock(p: MarketPage): HTMLElement {
    const gal = one('mp-shots');
    const list = $(gal, '.mp-shots-l');
    shotTiles.clear();
    shotAsk = null;
    shotGal = gal;
    for (let i = 0; i < p.shots.length; i++) { const li = shotTile(p, i); shotTiles.set(shotKey(p, i), li); list.append(li); }
    return gal;
  }

  async function openViewer(p: MarketPage, i: number, from: HTMLElement): Promise<void> {
    if (viewer) return;
    const mine: Viewer = { p, i, scrim: null, opener: from }; // claimed before any await: a second click while the layer is raised opens nothing
    viewer = mine;
    closeAllPopups();
    try {
      await withLayer(() => {
        if (gone || viewer !== mine) throw new Error('page gone');
        const win = $(document, '.win');
        const scrim = $(tpl('scrim-below'), '.scrim');
        mine.scrim = scrim;
        win.append(scrim);
        holdInert(win, true);
        drawViewer();
      });
    } catch { if (viewer === mine) { if (mine.scrim) closeViewer(); else viewer = null; } }
  }

  function closeViewer(): void {
    const v = viewer;
    if (!v) return;
    viewer = null;
    if (!v.scrim) return; // claimed but never shown: the layer was not held
    leaveScrim(v.scrim);
    const win = $(document, '.win');
    holdInert(win, false);
    releaseLayer();
    const back = v.opener?.isConnected ? v.opener : shotTiles.get(shotKey(v.p, v.i))?.querySelector<HTMLElement>('.mp-shot');
    back?.focus({ preventScroll: true });
  }

  /** The larger view for the shot the viewer is on: the picture, or its state's tile, the caption and the position. */
  function drawViewer(): void {
    const v = viewer;
    if (!v || !v.scrim) return;
    const { p, i } = v;
    const n = p.shots.length;
    const s = p.shots[i];
    const val = shots.get(shotKey(p, i));
    const el = $(tpl('mp-shot-view'), '.dlg');
    el.setAttribute('aria-label', `Screenshot ${i + 1} of ${n}`);
    text($(el, '.mp-shotv-n'), `${i + 1} of ${n}`);
    text($(el, '.mp-shotv-c'), s.caption);
    const body = $(el, '.mp-shotv-b');
    if (isUrl(val)) {
      const img = $(el, '.mp-shotv-im') as HTMLImageElement;
      img.src = val;
      img.alt = s.caption;
    } else {
      const li = one(val === 'failed' ? 'mp-shot-failed' : val === 'off' ? 'mp-shot-off' : 'mp-shot-ld');
      const box = $(li, '.mp-shot');
      shotSpace(box, s);
      body.replaceChildren(box);
      if (val === undefined) askShot(p, i);
    }
    const [prev, next] = [$(el, '.mp-shotv-p'), $(el, '.mp-shotv-nx')];
    const go = (d: number): void => { const j = i + d; if (j < 0 || j >= n || viewer !== v) return; v.i = j; drawViewer(); };
    press(prev, () => go(-1));
    press(next, () => go(1));
    if (i === 0) off(prev);
    if (i === n - 1) off(next);
    const close = $(el, '.mp-shotv-x');
    press(close, closeViewer);
    el.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeViewer(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
    });
    const hadFocus = v.scrim.contains(document.activeElement);
    const was = document.activeElement instanceof HTMLElement ? document.activeElement.className : '';
    v.scrim.replaceChildren(el);
    trap(el);
    const keep = hadFocus ? (['.mp-shotv-p', '.mp-shotv-nx'].map(c => $(el, c)).find(b => was === b.className && b.getAttribute('aria-disabled') !== 'true') ?? close) : close;
    keep.focus({ preventScroll: true });
  }

  function drawPage(): void {
    const p = entry;
    if (!p || !view || keyOf(p.id, p.sourceId) !== routeId) return; // a page of another listing is never drawn under this route
    const priv = p.sourceId !== undefined; // a private source's listing; its install gate is its own (the official list's state says nothing about it)
    const why = priv ? sourceOff(view, p.sourceId) : offOf(view);
    const pg = one('mp-plugin');
    const [left, right] = [...pg.children] as HTMLElement[];
    const theme = p.type === 'theme';
    // left column
    const crumb = $(left, '.crumb span');
    act(crumb, () => ctx.open(null));
    text($(left, '.crumb span:last-child'), p.name);
    text($(left, 'h1'), p.name);
    const cls = colors.get(p.id);
    if (cls !== undefined && (p.installed !== null || p.builtIn)) setColor($(left, '.pd'), cls);
    text($(left, '.by'), `by ${p.author} · v${p.version}${p.builtIn ? '' : ` · updated ${p.released}`}`);
    if (priv) { // the source as a tag under the maker line, with Not reviewed
      const tags = one('src-page-tags');
      nameIn($(tags, '.tag > span'), p.sourceName ?? '');
      $(left, '.by').after(tags);
    }
    const [desc, fixed] = [...left.querySelectorAll<HTMLElement>(':scope > p')];
    text(desc, p.description !== '' ? p.description : p.summary);
    const gallery = p.shots.length > 0 ? shotsBlock(p) : null;
    if (gallery) desc.after(gallery);
    const changes = $(left, '.slab');
    const fix = fixOf(p);
    if (p.changes !== '' && !theme && (!p.revoked || fix !== null)) { text($(changes, 'h4'), `What changed in ${p.version}`); text($(changes, '.gr'), p.changes); } else changes.remove();
    if (theme) { fixed.replaceWith(one('mi-note-theme')); }
    else if (p.revoked || p.builtIn) { fixed.remove(); desc.style.marginBottom = '14px'; }
    if (p.revoked && priv && fixOf(p) === null && !p.builtIn) { // a private source's revocation is named for the source, never "by the marketplace"
      const note = one('src-rev-page');
      text($(note, 'b'), `${p.name} was revoked by ${quotedName(p.sourceName ?? '')}.`);
      text($(note, 'span'), `It cannot be installed and is turned off. ${p.revokedReason ? `Reason: ${sentence(p.revokedReason)} ` : ''}Only plugins from that source can be revoked by it.`);
      $(left, '.by').after(note);
    } else if (p.revoked) {
      const revp = one('mi-revp');
      const reason = p.revokedReason ? `Reason: ${sentence(p.revokedReason)} ` : '';
      // With a fix listed the notice names the installed version and the fix; a bundled plugin says why it cannot be removed
      text($(revp, 'b'), `${p.name}${fix !== null ? ` ${p.installed}` : ''} was revoked${p.revokedDate ? ` on ${p.revokedDate}` : ''}.`);
      text($(revp, '.d'), fix !== null ? `${reason}It is disabled where it was installed. ${fix} is listed and is not revoked.`
        : p.builtIn ? `${reason}It is disabled, and it cannot be removed because it comes with EVE-Cyno.` : `${reason}It cannot be installed, and it is disabled where it was installed.`);
      $(left, '.by').after(revp);
    }
    // right column: the box, the permissions, the source
    const [boxOld, perms, source] = [...right.children] as HTMLElement[];
    const box = boxFor(p, why, boxOld);
    if (box !== boxOld) boxOld.replaceWith(box);
    if (theme || p.builtIn || p.revoked) { perms.remove(); source.remove(); }
    else if (priv || hasSrc()) { // Source first, the old Source row (the code link) is now Code, Signed names the key for a private source, Feedback goes to its operators
      fillPerms(perms, p);
      const facts = one('src-facts');
      const [src, code, signed, feedback] = [...facts.querySelectorAll<HTMLElement>('.hr')];
      nameIn($(src, '.num > span'), p.sourceName ?? OFFICIAL_NAME);
      if (p.source !== null) {
        const link = $(code, '.num');
        link.replaceChildren(link.querySelector('svg')!, document.createTextNode(` ${p.source.replace(/^https:\/\//, '').replace(/\/$/, '')}`));
        link.tabIndex = 0;
        link.setAttribute('role', 'button');
        const go = (): void => openSource(p.id, p.sourceId);
        link.addEventListener('click', go);
        link.addEventListener('keydown', e => { if (e.target === link && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); if (!e.repeat) go(); } });
      } else code.remove();
      if (!priv) {
        const held = view.state.held;
        const verified = why !== null || view.state.phase === 'error';
        const heldDay = held ? dayOr(held.verifiedAt) : null;
        text($(signed, '.num'), `${p.firstParty ? 'EVE-Cyno' : p.author}, ${verified && heldDay !== null ? `from the list verified on ${heldDay}` : 'index verified'}`);
        text($(feedback, '.num'), 'Discord #plugins');
      }
      source.replaceWith(facts);
    }
    else {
      fillPerms(perms, p);
      const [src, signed] = [...source.querySelectorAll<HTMLElement>('.hr')];
      const link = p.source !== null ? $(src, '.num') : null;
      if (link && p.source !== null) {
        label(link, ` ${p.source.replace(/^https:\/\//, '').replace(/\/$/, '')}`);
        link.tabIndex = 0;
        link.setAttribute('role', 'button');
        const go = (): void => openSource(p.id);
        link.addEventListener('click', go);
        link.addEventListener('keydown', e => { if (e.target === link && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); if (!e.repeat) go(); } });
      } else src.remove();
      const held = view.state.held;
      const verified = why !== null || view.state.phase === 'error';
      const heldDay = held ? dayOr(held.verifiedAt) : null;
      text($(signed, '.num'), `${p.firstParty ? 'EVE-Cyno' : p.author}, ${verified && heldDay !== null ? `from the list verified on ${heldDay}` : 'index verified'}`);
    }
    const keep = main.querySelector<HTMLElement>(':scope > .tscroll')?.scrollTop ?? 0;
    const sc = one('mp-list'); // the page scrolls in the list's own `.tscroll.scroll`, without its grid
    $(sc, '.tiles').remove();
    sc.addEventListener('scroll', () => sc.classList.toggle('sc', sc.scrollTop > 0), { passive: true });
    sc.append(pg);
    main.replaceChildren(sc);
    if (keep > 0) sc.scrollTop = keep;
    if (gallery) { askShots(p); syncShotAsk(p); }
  }

  // ---- drawing ------------------------------------------------------------------------------------------------------------------------------------

  function draw(): void {
    if (gone || !view) return;
    if (routeId === null) { entry = null; drawList(); } else { listNodes = null; drawPage(); }
  }

  const homeChanged = (items: HomeItem[]): void => {
    colors = new Map(items.map(i => [i.id, i.colorClass]));
    const before = states;
    states = new Map(items.map(i => [i.id, i.state]));
    // What the host's view and listings depend on: a plugin's state alone (running, crashed) only changes the page's "is running" line, which is a redraw.
    const sig = items.map(i => `${i.id}:${i.colorClass}:${i.version}`).join('|');
    if (sig !== homeSig) { const first$ = homeSig === ''; homeSig = sig; if (!first$) void refresh(); return; }
    if (items.some(i => before.get(i.id) !== i.state)) draw();
  };

  unsub.push(on('market.changed', v => { viewSeq++; view = v; if (!v.visible) { ctx.leave(); return; } needsReason(); draw(); if (routeId !== null) void refresh(); }));
  unsub.push(on('market.install.state', s => { if (installs.has(s.id) || (routeId !== null && splitKey(routeId).id === s.id)) settle(s); }));
  unsub.push(on('market.updates.changed', u => { updates = u; draw(); void refresh(); }));
  unsub.push(on('home.changed', homeChanged));
  void call('home.list', {}).then(items => { if (!gone) homeChanged(items); }, () => {});
  void refresh();

  return {
    destroy(): void { closeViewer(); gone = true; clearTimeout(coolTimer); for (const u of unsub) u(); },
    show(id: string | null): void {
      const asked = wanted !== undefined;
      takeWanted();
      if (asked && listNodes && id === null) { listNodes.input.value = query; fillList(); } // the list is up already: the search goes into its field
      if (id === routeId) return;
      token++; // an answer asked for under the earlier route is stale now: it must not draw under this one
      for (const [k, s] of installs) if (s.phase === 'failed' || s.phase === 'installed') installs.delete(k); // a result is shown on its page once
      closeViewer();
      for (const [k, v] of shots) if (v === 'failed') shots.delete(k); // a page opened again asks for what failed
      routeId = id;
      entry = null;
      listNodes = null;
      main.replaceChildren();
      draw(); // from the view the page holds: an answer still on its way for the earlier route must not hold this one up
      void refresh();
    },
    relayout(): void { const grid = routeId === null ? listNodes?.scroller?.querySelector<HTMLElement>('.tiles') : null; if (grid) grid.className = columns(); },
  };
}
