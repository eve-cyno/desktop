// Settings > Updates (the Updates boards): the app's update state with Check now
// and Restart now, the two switches "Check for updates" and "Update automatically", and the plugins block (the update rows, the index line, "Update plugins
// automatically"). A release waiting because "Update automatically" is off has Download now, the host's
// verified download (`updates.downloadNow`); the Discord button is left for the `manual` states only, where a download cannot be applied. The page clones the templates `up-*` (verbatim board fragments, selftest-parity PAR-updates) and keeps no state of its own that the host
// does not know: every switch is drawn from the host's last view (`updates.app`, `updates.app.changed`, `market.updates`, `market.updates.changed`), never
// from a click; an answer to a call that was asked before a newer event came is dropped (the sequence numbers below, as the Marketplace page's `viewSeq`).
// Release notes, names, versions and reasons go in as text (`textContent`), never as markup. Update, Review, Update now, Retry and Update anyway are off with
// the reason (`.dis`, the title and the line under the heading) while the install gate is closed (marketgate.ts); the host still decides. A call that installs,
// restarts or quits is made from a click or a key press only (a held key's repeat does nothing), never on load or on an event.
import { call, on } from './bridge.js';
import { $, tpl } from './dom.js';
import { press, setColor, setLabel } from './common.js';
import { OFFICIAL_NAME, marketView, offOf, onMarketChange, srcOffTitle, srcWaits, updateOffInfo } from './marketgate.js';
import { updateWaits } from './identity.js';
import { FAILED, ago, mb, mbWhole } from './fmt.js';
import type { AppUpdateError, AppUpdateView, IndexState, MarketInstallError, MarketUpdateError, PluginUpdateRow, PluginUpdatesView, SourceStateView } from '../shared/hostui';
import type { PageContext, PageHandle } from './settings.js';

const MANUAL_WHY = { portable: 'it is not an installed copy', dev: 'it runs from a development build', not_writable: 'its folder cannot be written', unsupported: 'this system is not supported' } as const;
// The "Download" row: the three failures of the download itself.
const DOWNLOAD_WHY: Partial<Record<AppUpdateError, string>> = { hash_mismatch: 'the download does not match the signed list', too_large: 'the download is too large', disk: 'not enough disk space, or the folder cannot be written' };
// The reasons of a failed plugin update that the Marketplace's table (fmt.ts FAILED) does not hold; the board draws "Could not update to <v>: <reason>".
const ROW_FAILED: Partial<Record<MarketUpdateError, string>> = {
  refused: 'the app could not load the new version.', revoked: 'that version was revoked.', busy: 'another install is running.', not_found: 'it is no longer listed.',
  not_allowed: 'updating is off.', built_in: 'a bundled plugin updates with EVE-Cyno.',
};
const TONES = ['ok', 'warn', 'bad', 'ice'] as const;
type Tone = '' | (typeof TONES)[number];
const NOTES_MAX = 2000; // the manifest's cap (the host holds the same)
const pad = (n: number): string => String(n).padStart(2, '0');
/** Local wall-clock "14:02", as the board draws "checked 14:02". */
const clock = (ms: number): string => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

/** The board's `.meter` as a progress bar for assistive technology: attributes only. */
function meterAttrs(m: HTMLElement, pct: number, label: string): void {
  m.setAttribute('role', 'progressbar');
  m.setAttribute('aria-label', label);
  m.setAttribute('aria-valuemin', '0');
  m.setAttribute('aria-valuemax', '100');
  m.setAttribute('aria-valuenow', String(pct));
}
/** Updates that cannot succeed when asked again (the plugin is revoked or bundled, or no longer listed): their failed row has no Retry. */
const NO_RETRY: ReadonlySet<MarketUpdateError> = new Set<MarketUpdateError>(['revoked', 'built_in', 'not_found']);

/** A `.stl` line's tone, icon and spin; the text goes in as text. */
type Line = { tone: Tone; icon: string; spin?: boolean; text: string };
/** What the app's version row shows below "Version x": a status line or a download, `.sub` lines, the notes and links, and the row's button. */
type AppRow = { line?: Line; prog?: { text: string; pct: number; label: string }; subs: string[]; notes?: { text: string; download: boolean }; button: 'check' | 'wait' | 'restart' | 'discord' | 'none' };

export function mountUpdatesPage(page: HTMLElement, ctx: PageContext): PageHandle {
  let gone = false;
  let app: AppUpdateView | null = null;
  let pv: PluginUpdatesView | null = null;
  // A call's answer is the host's word at the time it answered; an event that came meanwhile is newer (the Marketplace page's viewSeq).
  let appSeq = 0, pvSeq = 0;
  let checking = false;       // a "Check now" is in flight
  let fetching = false;       // a "Download now" is in flight
  let notesOpen = false;      // What's new is open (kept across redraws)
  let nodes: Node[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stamps: number[] = [];  // the instants the drawn "N minutes ago" lines count from

  const quiet = (p: Promise<unknown>): void => { void p.catch(() => {}); };

  // ---- data ------------------------------------------------------------------------------------------------------------------------------------

  /** Reads the app's view; an answer that arrives after an event is dropped. */
  function loadApp(): Promise<void> {
    const s = appSeq;
    return call('updates.app', {}).then(v => { if (!gone && s === appSeq) { app = v; render(); } }, () => {});
  }
  function loadPlugins(): Promise<void> {
    const s = pvSeq;
    return call('market.updates', {}).then(v => { if (!gone && s === pvSeq) { pv = v; render(); } }, () => {});
  }

  // ---- the app's version row -----------------------------------------------------------------------------------------------------

  const UNREAD_TEXT = 'The update settings could not be read yet. EVE-Cyno tries again.';

  function appRow(v: AppUpdateView): AppRow {
    const s = v.state;
    if (s.phase === 'ready') return { line: { tone: 'ok', icon: 'check', text: `EVE-Cyno ${s.version} is ready. It installs when you quit EVE-Cyno.` }, subs: [], button: 'restart' };
    if (v.unread === true) return { line: { tone: 'warn', icon: 'warn', text: UNREAD_TEXT }, subs: [], button: 'none' };
    if (!v.check) return { line: { tone: '', icon: 'power', text: 'Update checks are off.' }, subs: [], button: 'none' };
    const checked = (at: number | null): string => (at === null ? '' : ` (checked ${clock(at)})`);
    switch (s.phase) {
      case 'idle': return { subs: v.latest ? [`Latest release ${v.latest.version}, ${v.latest.released.slice(0, 10)}`] : [], button: 'check' };
      case 'checking': return { line: { tone: '', icon: 'refresh', spin: true, text: 'Checking for updates…' }, subs: [], button: 'wait' };
      case 'current': {
        stamps.push(s.checkedAt);
        return { subs: [`Up to date, checked ${ago(s.checkedAt)}`, ...(v.latest ? [`Latest release ${v.latest.version}, ${v.latest.released.slice(0, 10)}`] : [])], button: 'check' };
      }
      case 'available':
        return {
          line: { tone: 'ice', icon: 'down', text: `EVE-Cyno ${s.version} is out.` },
          // auto on: the release downloads by itself, so there is no Download now (the board has it with auto off only)
          subs: [v.auto ? 'It downloads in the background and installs when you quit EVE-Cyno.' : 'Update automatically is off. Download it now; it installs when you quit EVE-Cyno.'],
          notes: { text: s.notes.slice(0, NOTES_MAX), download: !v.auto }, button: 'check',
        };
      case 'downloading': {
        const pct = s.total > 0 ? Math.max(0, Math.min(100, Math.round((s.received / s.total) * 100))) : 0;
        return { prog: { label: `Downloading ${s.version}`, text: s.total > 0 ? `Downloading ${s.version}: ${mbWhole(s.received)} of ${mbWhole(s.total)} MB` : `Downloading ${s.version}…`, pct }, subs: [], button: 'wait' };
      }
      case 'manual': return { line: { tone: 'warn', icon: 'down', text: `EVE-Cyno ${s.version} is out. This copy cannot update itself (${MANUAL_WHY[s.reason]}).` }, subs: [], button: 'discord' };
      case 'error': {
        switch (s.reason) {
          case 'offline': return { line: { tone: 'warn', icon: 'wifioff', text: `The update server could not be reached${checked(s.checkedAt)}.` }, subs: [], button: 'check' };
          case 'unavailable': return { line: { tone: 'warn', icon: 'server', text: `The update server did not answer${checked(s.checkedAt)}.` }, subs: [], button: 'check' };
          case 'verify_failed': case 'bad_manifest': return { line: { tone: 'bad', icon: 'shieldx', text: 'The update could not be verified. Nothing was installed; EVE-Cyno tries again later.' }, subs: [], button: 'none' };
          case 'unconfigured': return { line: { tone: '', icon: 'info', text: 'Update checks are not set up in this build.' }, subs: [], button: 'none' };
          case 'install_failed': return { line: { tone: 'bad', icon: 'warn', text: `The update ${v.latest ? `to ${v.latest.version} ` : ''}did not install. Check now to try again.` }, subs: [], button: 'check' };
          case 'rollback': {
            const seen = v.latest ? ` (${v.latest.version} on ${v.latest.released.slice(0, 10)})` : '';
            return { line: { tone: 'bad', icon: 'shieldx', text: `The update server offers an older release than one seen before${seen}. Nothing was installed.` }, subs: [], button: 'check' };
          }
          default: return { line: { tone: 'warn', icon: 'warn', text: `The update could not be downloaded (${DOWNLOAD_WHY[s.reason] ?? 'it did not finish'}). EVE-Cyno tries again later.` }, subs: [], button: 'check' };
        }
      }
    }
  }

  function stl(l: Line): HTMLElement {
    const el = $(tpl('up-stl'), '.stl');
    for (const t of TONES) el.classList.toggle(t, l.tone === t);
    el.setAttribute('aria-live', 'polite'); // a state line that changes is announced
    const svg = $(el, 'svg');
    svg.classList.toggle('spin', l.spin === true);
    $(svg, 'use').setAttribute('href', `#i-${l.icon}`);
    $(el, 'span').textContent = l.text;
    return el;
  }

  /** A switch: the board's `.tog`, drawn from the host's view only (a click asks, the host's event redraws); `change` runs once per press. */
  function wireSwitch(tog: HTMLElement, label: string, isOn: boolean, key: string, change: () => void): void {
    tog.classList.toggle('on', isOn);
    tog.setAttribute('aria-label', label);
    tog.dataset.focus = key;
    press(tog, change);
    tog.setAttribute('role', 'checkbox'); // `press` sets role=button
    tog.setAttribute('aria-checked', String(isOn));
  }

  /** The disabled form: `.dis`, `role=button` + `aria-disabled` and a tab stop (as the Marketplace page keeps), the reason as the title. */
  const off = (btn: HTMLElement, title?: string): void => {
    btn.classList.remove('g', 'p');
    btn.classList.add('dis');
    btn.setAttribute('role', 'button');
    btn.setAttribute('aria-disabled', 'true');
    btn.tabIndex = 0;
    if (title !== undefined) btn.title = title;
  };

  function appSlab(v: AppUpdateView): HTMLElement {
    const slab = $(tpl('up-app'), '.slab');
    const [verRow, checkRow, autoRow, chanRow] = [...slab.querySelectorAll<HTMLElement>(':scope > .hr')];
    const gr = $(verRow, '.gr');
    for (const sub of [...gr.querySelectorAll(':scope > .sub')]) sub.remove();
    $(gr, 'b').textContent = `Version ${v.version}`;
    const r = appRow(v);
    if (r.line) gr.append(stl(r.line));
    if (r.prog) {
      const p = $(tpl('up-prog'), '.upd');
      $(p, 'span').textContent = r.prog.text;
      $(p, '.meter i').style.width = `${r.prog.pct}%`;
      meterAttrs($(p, '.meter'), r.prog.pct, r.prog.label);
      gr.append(p);
    }
    for (const s of r.subs) { const sub = $(tpl('up-sub'), '.sub'); sub.textContent = s; sub.setAttribute('aria-live', 'polite'); gr.append(sub); }
    if (r.notes) gr.append(...notesBlock(r.notes));
    // the row's button: Check now (the board's), off while a check or a download runs; Restart now or the Discord link in its place
    const check = $(verRow, ':scope > .btn');
    if (r.button === 'check' && !checking) {
      check.dataset.focus = 'check';
      press(check, checkNow);
    } else if (r.button === 'check' || r.button === 'wait') { check.dataset.focus = 'check'; off(check); } // keyboard focus stays on the button through the redraw
    else {
      const swap = r.button === 'restart' ? $(tpl('up-restart'), '.btn') : r.button === 'discord' ? $(tpl('up-discord'), '.btn') : null;
      if (swap) {
        if (r.button === 'restart') { swap.dataset.focus = 'restart'; press(swap, restartNow); } else { swap.dataset.focus = 'discord'; press(swap, openDiscord); }
        check.replaceWith(swap);
      } else check.remove();
    }
    wireSwitch($(checkRow, '.tog'), 'Check for updates', v.check, 'sw-check', () => { quiet(call('updates.setCheck', { on: !(app ?? v).check })); });
    wireSwitch($(autoRow, '.tog'), 'Update automatically', v.auto, 'sw-auto', () => { quiet(call('updates.setAuto', { on: !(app ?? v).auto })); });
    $(chanRow, '.num').textContent = v.channel;
    return slab;
  }

  /** "What's new" (open or collapsed, kept across redraws) and Download now (auto off only); the notes are plain text with a limited height that scrolls. */
  function notesBlock(n: { text: string; download: boolean }): HTMLElement[] {
    const links = $(tpl('up-links'), 'div');
    const lnk = $(links, '.lnk');
    const download = $(links, '.btn');
    if (!n.download) download.remove();
    else {
      download.dataset.focus = 'download';
      if (fetching) off(download); else press(download, downloadNow); // one press, one call until the host answers (as Check now)
    }
    const out: HTMLElement[] = [];
    if (n.text.trim() === '') lnk.remove();
    else {
      lnk.dataset.focus = 'notes';
      lnk.setAttribute('aria-expanded', String(notesOpen));
      press(lnk, () => { notesOpen = !notesOpen; render(); });
    }
    if (n.text.trim() === '' && !n.download) return out;
    out.push(links);
    if (notesOpen && n.text.trim() !== '') {
      const notes = $(tpl('up-notes'), '.relnotes');
      notes.textContent = n.text; // plain text from the release: never HTML
      notes.classList.add('scroll');
      notes.style.overflowY = 'scroll'; // port: `.relnotes` is declared after `.scroll` with overflow hidden, so the open notes scroll by this (divergence.md)
      notes.tabIndex = 0;
      notes.setAttribute('aria-label', 'Release notes');
      notes.dataset.focus = 'relnotes';
      notes.addEventListener('scroll', () => fadeNotes(notes));
      out.push(notes);
    }
    return out;
  }

  /** port: the fade (desktop-host.css) marks text past the box; `data-fit` takes it off when the notes fit, or when they are scrolled to their end. */
  function fadeNotes(notes: HTMLElement): void {
    notes.toggleAttribute('data-fit', notes.scrollHeight <= notes.clientHeight + 1 || notes.scrollTop + notes.clientHeight >= notes.scrollHeight - 1);
  }

  // ---- the app's calls ------------------------------------------------------------------------------------------------------------------------

  function checkNow(): void {
    if (checking || !app || !app.check) return;
    checking = true;
    const s = appSeq;
    render();
    call('updates.checkNow', {}).then(v => { if (!gone && s === appSeq) { app = v; } }, () => {}).then(() => { checking = false; if (!gone) render(); });
  }

  /** Download now: only for a release `available` with "Update automatically" off (the host checks again and downloads the release it holds). */
  function downloadNow(): void {
    if (fetching || !app || !app.check || app.auto || app.state.phase !== 'available') return;
    fetching = true;
    const s = appSeq;
    render();
    call('updates.downloadNow', {}).then(v => { if (!gone && s === appSeq) { app = v; } }, () => {}).then(() => { fetching = false; if (!gone) render(); });
  }

  let restarting = false; // Restart now: the host has not answered yet
  function restartNow(): void {
    if (app?.state.phase !== 'ready' || restarting) return; // nothing is ready: nothing to restart for (the host refuses too); one call until the host answers
    restarting = true;
    call('updates.restartNow', {}).then(r => { if (!r.restarting) void loadApp(); }, () => { void loadApp(); }).then(() => { restarting = false; });
  }

  function openDiscord(): void { quiet(call('about.open', { what: 'discord' })); }

  // ---- the plugins block --------------------------------------------------------------------------------------------------------

  /** The plugins whose `market.update` the host has not answered yet: one press, one call (as Check now), through redraws; cleared when the host answers or the call fails. */
  const asking = new Set<string>();
  function updateCall(r: PluginUpdateRow, force = false): void {
    if (asking.has(r.id)) return;
    asking.add(r.id);
    const s = pvSeq;
    call('market.update', force ? { id: r.id, force: true } : { id: r.id }).then(() => {}, () => {}).then(() => { asking.delete(r.id); if (!gone && s === pvSeq) void loadPlugins(); });
  }

  function rowEl(r: PluginUpdateRow, why: string | null, src: { show: boolean; waits: string | null } = { show: false, waits: null }): HTMLElement {
    const phaseId = r.phase === 'downloading' ? 'up-prow-dl' : r.phase === 'applying' ? 'up-prow-ap' : r.phase === 'failed' ? 'up-prow-fail' : 'up-prow';
    const row = $(tpl(phaseId), '.hr');
    row.dataset.plugin = r.id;
    const pn = $(row, '.pn2');
    setColor(pn, r.colorClass);
    setLabel(pn, r.name);
    if (src.show) { // The source under the name, as typed (a long one wraps; its whole text is the title)
      const line = $(tpl('src-up-src'), '.num');
      line.textContent = r.sourceId === undefined ? OFFICIAL_NAME : r.sourceName ?? '';
      line.title = line.textContent;
      const box = document.createElement('div');
      pn.replaceWith(box);
      box.append(pn, line);
    }
    // a button that installs: on, or off with the reason while the install gate is closed
    const arm = (btn: HTMLElement, key: string, go: () => void): void => {
      btn.dataset.focus = `${key}-${r.id}`;
      if (why !== null) off(btn, why); else press(btn, go);
    };
    if (r.phase === 'downloading') {
      const pr = r.progress && r.progress.total > 0 ? r.progress : null;
      $(row, '.upd .sub').textContent = pr ? `Downloading ${r.to}: ${mb(pr.received)} of ${mb(pr.total)} MB` : `Downloading ${r.to}…`;
      const pct = pr ? Math.max(0, Math.min(100, Math.round((pr.received / pr.total) * 100))) : 0;
      $(row, '.meter i').style.width = `${pct}%`;
      meterAttrs($(row, '.meter'), pct, `Downloading ${r.name} ${r.to}`);
    } else if (r.phase === 'applying') {
      $(row, '.stl span').textContent = `Applying ${r.to}…`;
      $(row, '.stl').setAttribute('aria-live', 'polite');
    } else if (r.phase === 'failed') {
      const e = r.error;
      const reason = (e !== undefined ? FAILED[e as MarketInstallError] ?? ROW_FAILED[e] : undefined) ?? 'something went wrong.';
      $(row, '.stl span').textContent = `Could not update to ${r.to}: ${reason}`;
      $(row, '.stl').setAttribute('aria-live', 'polite');
      // what the row said before it failed (who changed, new permissions) stays under the reason
      const waits = updateWaits(r);
      if (waits.length > 0) { const sub = $(tpl('up-sub'), '.sub'); sub.textContent = [`${r.from} to ${r.to}`, ...waits].join(' · '); $(row, '.gr').append(sub); }
      const retry = $(row, ':scope > .btn');
      if (e !== undefined && NO_RETRY.has(e)) retry.remove(); // asking again cannot succeed
      else { setLabel(retry, 'Retry'); arm(retry, 'upd', () => updateCall(r)); }
    } else {
      const staged = r.phase === 'staged';
      const parts = [`${r.from} to ${r.to}`, ...updateWaits(r), ...(src.waits !== null ? [src.waits] : [])];
      if (r.skipped) parts.push('skipped');
      if (staged) parts.push(`ready; it applies when ${r.name} stops or at the next start`);
      $(row, '.gr.sub').textContent = parts.join(' · ');
      const btn = $(row, ':scope > .btn');
      if (staged) {
        setLabel(btn, 'Update now');
        if (why === null) btn.title = `Restarts ${r.name} to apply ${r.to}`;
        arm(btn, 'upd', () => updateCall(r));
      } else if (r.skipped) {
        setLabel(btn, 'Update anyway');
        btn.classList.remove('g'); // the board draws it plain, as the Marketplace's secondary button
        arm(btn, 'upd', () => updateCall(r, true));
      } else {
        setLabel(btn, r.review ? 'Review' : 'Update');
        arm(btn, 'upd', () => updateCall(r));
      }
      btn.setAttribute('aria-label', `${btn.textContent?.trim() ?? 'Update'} ${r.name} to ${r.to}`);
    }
    return row;
  }

  /** The seven index lines (Verified, Checking, Not reachable, Not verified, Out of date, Not saved, Checks off). */
  function indexLine(v: PluginUpdatesView): string {
    if (app?.unread === true) return UNREAD_TEXT; // the switch is not known yet: not "off"
    if (app ? !app.check : marketView()?.checksOn === false) return 'Update checks are off.';
    const ix = v.index;
    const since = (): string => { const at = ix.held?.verifiedAt; if (at === undefined) return ''; stamps.push(at); return ago(at); };
    switch (ix.phase) {
      case 'checking': return 'Checking the plugin list…';
      case 'stale': return 'Plugin list out of date.';
      case 'error':
        switch (ix.reason) {
          case 'offline': case 'unavailable': return ix.held ? `Plugin list not reachable, last verified ${since()}.` : 'Plugin list not reachable.';
          case 'disk': return ix.held ? `Plugin list not saved, last verified ${since()}.` : 'Plugin list not saved.';
          default: return 'Plugin list not verified.';
        }
      default: // ok, idle
        if (!ix.held) return 'Plugin list not verified.';
        return `${v.upToDate === 1 ? '1 plugin is' : `${v.upToDate} plugins are`} up to date. Signed index verified, ${since()}.`;
    }
  }

  /** The off reason of the private source of an update row (its own list, not the official gate), or null. */
  const privOff = (r: PluginUpdateRow, v: PluginUpdatesView) => { const s = r.sourceId === undefined ? undefined : v.sources?.find(x => x.id === r.sourceId); return s ? offOf(s) : null; };

  /**
   * One line per source under "Plugins, the index lines": the official index first, then each private source by name, each with its own state tag; with
   * update checks off, the one line that applies to every source.
   */
  function indexSlab(v: PluginUpdatesView, checksOff: boolean): HTMLElement {
    const slab = $(tpl('src-up-idx-slab'), '.slab');
    if (checksOff) { slab.append($(tpl('src-up-idx-checks-off'), '.hr')); return slab; }
    const line = (name: string, st: IndexState, o: ReturnType<typeof offOf>, official: boolean): HTMLElement => {
      const held = st.held?.verifiedAt;
      const when = (): string => { if (held === undefined) return ''; stamps.push(held); return ago(held); };
      const checking = st.phase === 'checking' || (st.phase === 'idle' && st.held === null);
      const id = checking ? 'checking' : o === 'unverified' || o === 'older' ? 'bad' : o === 'offline' ? 'off' : o === 'stale' ? 'stale' : official ? 'ok-official' : 'ok';
      const row = $(tpl(`src-up-idx-${id}`), '.hr');
      const nm = $(row, '.lbl span');
      nm.textContent = name;
      nm.title = name;
      if (id === 'ok-official') $(row, '.sub').textContent = `Signed index verified, ${when()}.`;
      else if (id === 'ok') $(row, '.sub').textContent = `Plugin list verified, ${when()}.`;
      else if (id === 'off') $(row, '.sub').textContent = held === undefined ? 'Plugin list not reachable.' : `Plugin list not reachable, last verified ${when()}.`;
      return row;
    };
    const ix = v.index;
    slab.append(line(OFFICIAL_NAME, ix, offOf({ state: ix, gate: marketView()?.gate ?? 'none' }), true));
    for (const s of v.sources ?? []) slab.append(line(s.name, s.state, offOf(s), false));
    return slab;
  }

  function pluginsSlab(v: PluginUpdatesView): HTMLElement[] {
    const slab = $(tpl('up-plugins'), '.slab');
    const gate = updateOffInfo();
    if (gate) { // The reason is visible as a line under the heading, and the title of each disabled button
      const l = $(tpl('up-off'), '.stl');
      for (const t of TONES) l.classList.toggle(t, gate.tone === t);
      $(l, 'use').setAttribute('href', `#i-${gate.icon}`);
      $(l, 'span').textContent = gate.line;
      l.setAttribute('aria-live', 'polite');
      slab.append(l);
    }
    const withSrc = (v.sources?.length ?? 0) > 0;
    for (const r of v.rows) {
      const po = privOff(r, v);
      const sn = r.sourceName ?? '';
      slab.append(r.sourceId === undefined ? rowEl(r, gate?.line ?? null, { show: withSrc, waits: null })
        : rowEl(r, po === null ? null : srcOffTitle(po, sn, 'Updating'), { show: true, waits: po === null ? null : srcWaits(po, sn) }));
    }
    if (v.rows.some(r => r.phase === 'staged' || r.phase === 'applying')) slab.append(tpl('up-note'));
    const checksOff = app ? !app.check && app.unread !== true : marketView()?.checksOn === false;
    if (!withSrc) { // with no private source the one index line of the earlier boards
      const idx = $(tpl('up-index'), '.hr');
      $(idx, '.gr').textContent = indexLine(v);
      $(idx, '.gr').setAttribute('aria-live', 'polite');
      slab.append(idx);
    }
    const auto = $(tpl('up-auto'), '.hr');
    wireSwitch($(auto, '.tog'), 'Update plugins automatically', v.auto, 'sw-plugins', () => {
      const s = pvSeq;
      call('market.setAutoPlugins', { on: !(pv ?? v).auto }).then(r => { if (!gone && s === pvSeq) { pv = r; render(); } }, () => {});
    });
    slab.append(auto);
    return withSrc ? [slab, indexSlab(v, checksOff)] : [slab];
  }

  // ---- the page -------------------------------------------------------------------------------------------------------------------------------

  function render(): void {
    if (gone) return;
    if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
    const a = document.activeElement;
    const held = a instanceof HTMLElement && page.contains(a) ? a.dataset.focus ?? null : null;
    const old = page.querySelector<HTMLElement>('.relnotes')?.scrollTop ?? 0;
    stamps = [];
    const wrap = $(tpl(ctx.narrow() ? 'up-page-narrow' : 'up-page'), '.g2c');
    if (app) wrap.append(appSlab(app));
    if (pv) wrap.append(...pluginsSlab(pv));
    if (!app && !pv) return; // nothing answered yet: the page stays as the shell drew it
    for (const n of nodes) (n as ChildNode).remove();
    page.append(wrap);
    nodes = [wrap];
    const notes = page.querySelector<HTMLElement>('.relnotes');
    if (notes) {
      notes.scrollTop = old;
      fadeNotes(notes);
    }
    if (held !== null) page.querySelector<HTMLElement>(`[data-focus="${CSS.escape(held)}"]`)?.focus({ preventScroll: true });
    // "N minutes ago" moves on at each whole minute of its age: draw again then (never less than a second apart)
    if (stamps.length > 0) {
      const now = Date.now();
      const next = Math.min(...stamps.map(t => 60_000 - (Math.max(0, now - t) % 60_000)));
      timer = setTimeout(render, Math.max(1_000, next + 50));
    }
  }

  const stop = [
    on('updates.app.changed', v => { appSeq++; app = v; render(); }),
    on('market.updates.changed', v => { pvSeq++; pv = v; render(); }),
    onMarketChange(() => { if (!gone) render(); }), // the Update buttons and the reason line follow the install gate
  ];
  void loadApp();
  void loadPlugins();

  return {
    relayout(): void { // one column or two; the slabs are the same
      const grid = page.querySelector<HTMLElement>(':scope > .g2c');
      if (grid) grid.style.cssText = $(tpl(ctx.narrow() ? 'up-page-narrow' : 'up-page'), '.g2c').style.cssText;
      const notes = page.querySelector<HTMLElement>('.relnotes');
      if (notes) fadeNotes(notes);
    },
    destroy(): void {
      gone = true;
      if (timer !== undefined) clearTimeout(timer);
      for (const f of stop) f();
    },
  };
}
