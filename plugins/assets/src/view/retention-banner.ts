// The "Fewer hourly points" banner. Markup ported from its frame in design/board-history-2026-11-03.html; test/design-history.test.ts
// compares it.
//
//   .as-banner[data-tone=warn][role=region][aria-label="Value point retention"]
//     svg.as-ico (disk), .as-bcol > p (the question) + p.as-help (until you choose), button.as-btn.sm.danger "Thin now", button.as-btn.sm "Not now"
//   status line: p.as-sline "Thinned <n> hourly points. ..." after Thin now; p.as-sline[data-tone=bad] the failure line
//
// The banner sits after the status line and before the body, so its buttons come after the toolbar in the tab order. It never takes focus by itself;
// when it goes while focus is inside it, focus moves to the selected tab, the next stop in the tab order.
import { el, icon, type DocLike } from './dom.js';
import { fmtInt } from '../logic/format.js';
import { S48 } from '../strings.js';
import type { Retention } from '../sync/retention-run.js';
import type { Shell } from './shell.js';

export interface RetentionAsk { from: number; to: number; count: number }

export function createRetentionBanner<D extends DocLike>(doc: D, a: RetentionAsk, on: { onThin(): void; onNotNow(): void }): ReturnType<D['createElement']> {
  return el(doc, 'div', { class: 'as-banner', 'data-tone': 'warn', role: 'region', 'aria-label': S48.region }, [
    icon(doc, 'disk'),
    el(doc, 'div', { class: 'as-bcol' }, [
      el(doc, 'p', {}, [S48.lowered(a.from, a.to, fmtInt(a.count))]),
      el(doc, 'p', { class: 'as-help' }, [S48.until(a.from)]),
    ]),
    el(doc, 'button', { type: 'button', class: 'as-btn sm danger', onclick: () => on.onThin() }, [S48.thinNow]),
    el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => on.onNotNow() }, [S48.notNow]),
  ]);
}

export type RetentionLine = { kind: 'thinned'; count: number; to: number } | { kind: 'failed' };
/** The status line after `Thin now`: the after-text, or the failure line. */
export function retentionLine<D extends DocLike>(doc: D, l: RetentionLine): ReturnType<D['createElement']> {
  return l.kind === 'thinned'
    ? el(doc, 'p', { class: 'as-sline' }, [S48.thinned(fmtInt(l.count), l.to)])
    : el(doc, 'p', { class: 'as-sline', 'data-tone': 'bad' }, [S48.failed]);
}

/**
 * The page side of the retention banner: shows the banner the run asks for (right after the status line), wires its buttons to the run, and puts the outcome of
 * `Thin now` into the status line through `say`. Returns the `onAsk` the run calls.
 */
export function retentionBannerHost<D extends DocLike>(doc: D, shell: Pick<Shell, 'root' | 'status' | 'tabs'>, run: () => Retention | null, say: (line: object) => void) {
  let banner: any = null, shown: RetentionAsk | null = null;
  const drop = (): void => {
    if (banner === null) return;
    const active = (doc as any).activeElement;
    const had = active != null && typeof banner.contains === 'function' && banner.contains(active);
    banner.remove();
    banner = null;
    shown = null;
    if (had) {
      const tabs = Array.from((shell.tabs as any).childNodes as ArrayLike<any>);
      tabs.find((t) => t.getAttribute?.('aria-selected') === 'true')?.focus();
    }
  };
  return (d: RetentionAsk | null): void => {
    if (d === null) { drop(); return; }
    if (shown && shown.from === d.from && shown.to === d.to && shown.count === d.count) return; // the same question: the banner (and its focus) stays
    drop();
    shown = { from: d.from, to: d.to, count: d.count };
    banner = createRetentionBanner(doc, shown, {
      onThin: () => {
        const r = run();
        if (r === null) return;
        void r.thinNow().then((res) => { if (res !== null) say(retentionLine(doc, res.ok ? { kind: 'thinned', count: res.thinned, to: res.to } : { kind: 'failed' })); });
      },
      onNotNow: () => { void run()?.notNow(); },
    });
    const kids = Array.from((shell.root as any).childNodes as ArrayLike<any>);
    (shell.root as any).insertBefore(banner, kids[kids.indexOf(shell.status) + 1] ?? null);
  };
}
