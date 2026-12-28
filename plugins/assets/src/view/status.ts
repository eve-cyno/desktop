// Status lines and banners: the status line, the needs-attention banner, the Incomplete chip and the first-sync banner.
// Markup is ported from design/board-sync-2026-11-03.html (frames 1.1, 1.2, 3.1, 4.2) and board-first-run (S04); test/design-sync.test.ts compares them.
//
//   .as-status[role=status]   p.as-sline  text, then button.as-link "Details" (attention) and button.as-tag.as-tagb "Incomplete", one line per p
//   .as-banner[data-tone=warn] icon, p, button.as-btn.sm "Details"            (needs attention; the first-sync banner has no data-tone and "Show progress")
//   .as-sr[aria-live=assertive] "<name> needs re-authorising."                   (announce.ts, once per character that newly needs it)
//
// The board draws tooltips as board chrome (`bd-tip`), so the chip carries its note as `title`. Times are text with the both-bases `title` on the line; only in
// the UTC basis (status frame 1.3) each time is a <time datetime title> and the line has no title of its own. A line also has a prices-problem and a paused variant
// (`data-tone=warn`, an icon, `span.as-stext` + `Try now` for the prices problem) and the storage banner, which takes the banner slot before the needs-attention one.
// The entry of a job stopped for this session is one more such line, its button `Try again` (onTryAgain with the job), or `Details`.
// All sentences are built by logic/statusline.ts from strings.ts.
import { el, icon, clear, type DocLike } from './dom.js';
import { statusModel, type SyncState, type Line, type StatusInput, type StatusModel, type StorageBanner } from '../logic/statusline.js';
import { S04, S26, S36, S37, S38, S41, S50 } from '../strings.js';
import type { Shell } from './shell.js';
import type { JobKind } from '../logic/scheduler.js';

export interface StatusViewOpts {
  /** The Details link in the status line and the Details button in the banner (opens the sync details). */
  onDetails(): void;
  /** Prices problem Try now: runs the prices job as user-asked. */
  onPricesNow?(): void;
  /** Refresh (the hub line) and `About these prices` (opens the source help; the argument is the link, the help's anchor). */
  onHubRefresh?(): void;
  onAbout?(link: any): void;
  /** Data and backup. */
  onDataBackup?(): void;
  /** Try again of the entry of one stopped job (the prices job included): runs that job as user-asked. */
  onTryAgain?(job: { ownerCharId: number; kind: JobKind; subjectId: number }): void;
}
export interface StatusView {
  /** Recomputes the model from the input and redraws the status lines and the banner; announces newly attention-needing characters. */
  update(input: StatusInput): StatusModel;
}

export function createStatusView<D extends DocLike>(doc: D, shell: Pick<Shell, 'setStatus' | 'setBanner' | 'announcer'>, opts: StatusViewOpts): StatusView {
  let announced = new Set<number>();
  const attentionBanner = (text: string, title?: string): any => el(doc, 'div', { class: 'as-banner', 'data-tone': 'warn' }, [
    icon(doc, 'alert'), el(doc, 'p', { title }, [text]),
    el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => opts.onDetails() }, [S38.details]),
  ]);
  const storageBanner = (b: StorageBanner): any => el(doc, 'div', { class: 'as-banner', 'data-tone': b.tone }, [
    icon(doc, b.icon), el(doc, 'p', {}, [b.text]),
    b.button ? el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => opts.onDataBackup?.() }, [S41.dataBackup]) : null,
  ]);
  /** The line's text, each marked time wrapped in its <time> element, in order. */
  const textOf = (l: Line): any[] => {
    if (!l.times) return [l.text];
    const out: any[] = [];
    let rest = l.text;
    for (const t of l.times) {
      const at = rest.indexOf(t.text);
      if (at < 0) continue;
      if (at > 0) out.push(rest.slice(0, at));
      out.push(el(doc, 'time', { datetime: t.iso, title: t.title }, [t.text]));
      rest = rest.slice(at + t.text.length);
    }
    if (rest) out.push(rest);
    return out;
  };
  const aboutLink = (): any => { const a: any = el(doc, 'button', { type: 'button', class: 'as-link', onclick: () => opts.onAbout?.(a) }, [S50.about]); return a; };
  const lineNode = (l: Line): any => el(doc, 'p', { class: 'as-sline', title: l.times ? undefined : l.title, 'data-tone': l.tone }, [
        l.icon ? icon(doc, l.icon) : null,
        ...(l.action || l.about || l.stext ? [el(doc, 'span', { class: 'as-stext' }, textOf(l))] : textOf(l)),
        l.about ? aboutLink() : null,
        l.action ? el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => (l.action === 'refresh' ? opts.onHubRefresh?.() : l.action === 'try-again' ? (l.job ? opts.onTryAgain?.(l.job) : undefined) : opts.onPricesNow?.()) },
          [l.action === 'refresh' ? S50.refresh : l.action === 'try-again' ? S37.tryAgain : S26.tryNow]) : null,
        l.details ? el(doc, 'button', { type: 'button', class: 'as-link', onclick: () => opts.onDetails() }, [S36.details]) : null,
        l.chip ? el(doc, 'button', { type: 'button', class: 'as-tag as-tagb', 'data-tone': 'warn', title: l.chip.note, onclick: () => opts.onDetails() }, [icon(doc, 'alert'), l.chip.text]) : null,
  ]);
  // The p.as-sline nodes stay in the page from one update to the next (by line id), so a redraw never replays the fade of `.as-sline[data-rev]`; the sync line
  // flips data-rev (a <-> b, which restarts the animation) only when its state changes, never for the counts and times inside one state.
  const kept = new Map<string, any>();
  let lastState: SyncState | null | undefined;
  const refill = (node: any, fresh: any): any => {
    clear(node);
    for (const a of ['title', 'data-tone']) { const v = fresh.getAttribute(a); if (v === null) node.removeAttribute(a); else node.setAttribute(a, v); }
    while (fresh.childNodes.length > 0) node.appendChild(fresh.childNodes[0]);
    return node;
  };
  return {
    update(input) {
      const m = statusModel(input);
      const flip = lastState !== undefined && m.state !== null && m.state !== lastState;
      lastState = m.state;
      const seen = new Set<string>();
      const drawn = m.lines.map((l) => {
        const fresh = lineNode(l);
        let node = kept.get(l.id);
        node = node === undefined ? fresh : refill(node, fresh);
        kept.set(l.id, node);
        seen.add(l.id);
        if (flip && l.id === 'sync') node.setAttribute('data-rev', node.getAttribute('data-rev') === 'a' ? 'b' : 'a');
        return node;
      });
      for (const id of [...kept.keys()]) if (!seen.has(id)) kept.delete(id);
      shell.setStatus(drawn);
      shell.setBanner(m.storage ? storageBanner(m.storage) : m.banner ? attentionBanner(m.banner.text, m.banner.title) : null);
      const now = new Set(m.attention.map((a) => a.ownerCharId));
      const fresh = m.attention.filter((a) => !announced.has(a.ownerCharId));
      announced = now;
      if (fresh.length > 0) shell.announcer.assertive(fresh.map((a) => S38.tooltipTitle(a.who)).join(' '));
      return m;
    },
  };
}
/** The banner while some characters are still on their first sync. `Show progress` goes back to the first sync screen. */
export function firstSyncBanner<D extends DocLike>(doc: D, done: number, total: number, onShow: () => void): ReturnType<D['createElement']> {
  return el(doc, 'div', { class: 'as-banner' }, [
    icon(doc, 'sync'), el(doc, 'p', {}, [S04.banner(done, total)]),
    el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: onShow }, [S04.showProgress]),
  ]);
}

/** Storage "cannot open": the banner alone, for the page that has no database to work with. */
export function cannotOpenBanner<D extends DocLike>(doc: D): ReturnType<D['createElement']> {
  return el(doc, 'div', { class: 'as-banner', 'data-tone': 'bad' }, [icon(doc, 'alert'), el(doc, 'p', {}, [S41.cannotOpen])]);
}
