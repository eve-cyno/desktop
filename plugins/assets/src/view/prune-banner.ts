// Prune. Markup ported from the prune frames of design/board-history-2026-11-03.html; test/design-prune.test.ts compares it.
//
//   asking:  .as-banner[data-tone=warn] > svg.as-ico (disk), .as-bcol > [p "Assets uses <n> MB of its <q> MB.", .as-inl > span#pr-l + .as-seg[role=radiogroup][aria-labelledby]
//            > button[role=radio]*3, p.as-help], button.as-btn.sm.danger "Delete", button.as-btn.sm "Not now"
//   after:   .as-banner > svg.as-ico (check), p "Deleted <n> old rows from before <date>.[ Assets now uses <n> MB.]", button.as-ib[aria-label=Close]
//   failed:  the banner stays (asking) and p.as-sline[data-tone=bad] joins the status line
//
// The banner is the question (nothing is deleted without the user's yes): the choice, what goes and what stays are in front of `Delete`, and the
// delete is irreversible. Nothing here deletes by itself; only a click on `Delete` writes.
// The after-text never claims a freed size it did not measure: it says what was deleted (business rows and the cutoff date) and shows the size only when
// `db.usage()` after the delete is smaller than before it (SQLite keeps freed pages in the file).
import { el, icon, type DocLike } from './dom.js';
import { fmtInt, inSentence, type TimeBasis } from '../logic/format.js';
import { prunedOf, pruneCutoff, shouldAskPrune, type PruneChoice } from '../logic/prune.js';
import { pruneWrite } from '../store/queries-prune.js';
import type { Store } from '../store/store.js';
import type { NamedQuery } from '../store/queries.js';
import type { Clock, DbPort, SettingsPort } from '../ports.js';
import { S29 } from '../strings.js';
import type { Shell } from './shell.js';

export const CHOICES: readonly PruneChoice[] = ['1y', '6m', '3m'];
/** The 5.6 usage cadence: the banner is checked again this often (and after each swap). */
export const PRUNE_CHECK_MS = 10 * 60_000;
const MB = 1_048_576;
export const mbOf = (bytes: number): number => Math.round(bytes / MB);

export interface PruneDone { rows: number; /** The cutoff as a date in the time basis. */ before: string; /** Only when the measured size fell. */ usedMb?: number }
export interface PruneModel { usedMb: number; quotaMb: number; /** Present: the after-banner of a finished delete instead of the question. */ done?: PruneDone }
/** `onDelete` may return a promise: the Delete button is disabled and aria-busy until it settles; 'failed' keeps the banner and gives the button the focus back. */
export interface PruneCallbacks { onDelete(c: PruneChoice): Promise<'failed' | void> | void; onNotNow(): void; onClose(): void }

/** The text of the after-banner; the size sentence only with a measured `usedMb`. */
export function afterText(r: PruneDone): string {
  const first = S29.deleted(fmtInt(r.rows), r.rows === 1, r.before);
  return r.usedMb === undefined ? first : `${first} ${S29.now(fmtInt(r.usedMb))}`;
}

export type PruneLine = ({ kind: 'deleted' } & PruneDone) | { kind: 'failed' };
/** The failure line (status block), or the after-text as a bare paragraph (the after-banner holds it). */
export function pruneLine<D extends DocLike>(doc: D, r: PruneLine): ReturnType<D['createElement']> {
  return r.kind === 'deleted' ? el(doc, 'p', {}, [afterText(r)]) : el(doc, 'p', { class: 'as-sline', 'data-tone': 'bad' }, [S29.failed]);
}

export function createPruneBanner<D extends DocLike>(doc: D, m: PruneModel, cb: PruneCallbacks): ReturnType<D['createElement']> {
  if (m.done) {
    return el(doc, 'div', { class: 'as-banner' }, [
      icon(doc, 'check'),
      pruneLine(doc, { kind: 'deleted', ...m.done }),
      el(doc, 'button', { type: 'button', class: 'as-ib', 'aria-label': S29.close, onclick: () => cb.onClose() }, [icon(doc, 'close')]),
    ]);
  }
  let choice: PruneChoice = '1y';
  const radios = CHOICES.map((c) => el(doc, 'button', { type: 'button', role: 'radio', 'aria-checked': c === choice ? 'true' : 'false', tabindex: c === choice ? '0' : '-1' }, [S29.choices[c]]));
  const paint = (): void => radios.forEach((r, i) => { const on = CHOICES[i] === choice; r.setAttribute('aria-checked', on ? 'true' : 'false'); r.setAttribute('tabindex', on ? '0' : '-1'); });
  radios.forEach((r, i) => {
    r.addEventListener('click', () => { choice = CHOICES[i]!; paint(); });
    r.addEventListener('keydown', (e: any) => {
      const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      if (step === 0) return;
      e.preventDefault?.();
      const next = (i + step + CHOICES.length) % CHOICES.length;
      choice = CHOICES[next]!; paint(); radios[next]!.focus();
    });
  });
  const del: any = el(doc, 'button', { type: 'button', class: 'as-btn sm danger' }, [S29.delete]);
  del.addEventListener('click', () => {
    if (del.hasAttribute('disabled')) return;
    del.setAttribute('disabled', ''); del.setAttribute('aria-busy', 'true');
    const settle = (failed: boolean): void => {
      del.removeAttribute('disabled'); del.removeAttribute('aria-busy');
      if (failed) del.focus?.();
    };
    void Promise.resolve().then(() => cb.onDelete(choice)).then((r) => settle(r === 'failed'), () => settle(true));
  });
  return el(doc, 'div', { class: 'as-banner', 'data-tone': 'warn' }, [
    icon(doc, 'disk'),
    el(doc, 'div', { class: 'as-bcol' }, [
      el(doc, 'p', {}, [S29.uses(fmtInt(m.usedMb), fmtInt(m.quotaMb))]),
      el(doc, 'div', { class: 'as-inl' }, [
        el(doc, 'span', { id: 'pr-l' }, [S29.label]),
        el(doc, 'div', { class: 'as-seg', role: 'radiogroup', 'aria-labelledby': 'pr-l' }, radios),
      ]),
      el(doc, 'p', { class: 'as-help' }, [S29.help]),
    ]),
    del,
    el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => cb.onNotNow() }, [S29.notNow]),
  ]);
}

// ---- the page side ----------------------------------------------------------------------------------------------------------------
const ASKED_SQL = "SELECT value FROM meta WHERE key = 'prune_asked_at'";
const askedQuery: NamedQuery = { name: 'prune.asked', sql: ASKED_SQL, params: [] };
const setAsked = (now: number) => ({ sql: "INSERT OR REPLACE INTO meta (key, value) VALUES ('prune_asked_at', ?1)", params: [String(now)] });

export interface PruneHost {
  store: Store;
  db: Pick<DbPort, 'usage'> | undefined;
  clock: Clock;
  settings: Pick<SettingsPort, 'get'>;
  /** Puts a line into the status block (the failure line). */
  say(line: object): void;
  /** Rows were deleted: a page that shows some of them reads again (the open business tab). */
  pruned?(): void;
}

export interface PruneBanner {
  /** Reads the usage and `meta.prune_asked_at` and shows the question when the prune question is due. A banner already on screen stays as it is. */
  check(): Promise<void>;
  stop(): void;
}

/**
 * The page side of the prune: asks at 80 % of the quota (after each swap, at start, every 10 minutes), deletes only on `Delete` (one `history.prune` write),
 * stores `meta.prune_asked_at` on `Not now` and after a delete, and shows the after-text or the failure line. The banner sits right after the status line.
 * A stored `prune_asked_at` in the future (a clock change) is overwritten with now, so it silences the question for 7 days and not longer.
 */
export function pruneBannerHost<D extends DocLike>(doc: D, shell: Pick<Shell, 'root' | 'status' | 'tabs'> & Partial<Pick<Shell, 'announcer'>>, h: PruneHost): PruneBanner {
  let banner: any = null, busy = false, checking = false, dead = false, timer: unknown = null;
  let kind: 'ask' | 'done' | null = null;
  const drop = (): void => {
    if (banner === null) return;
    const active = (doc as any).activeElement;
    const had = active != null && typeof banner.contains === 'function' && banner.contains(active);
    banner.remove();
    banner = null; kind = null;
    if (had) Array.from((shell.tabs as any).childNodes as ArrayLike<any>).find((t) => t.getAttribute?.('aria-selected') === 'true')?.focus();
  };
  const place = (node: any, k: 'ask' | 'done'): void => {
    drop();
    banner = node; kind = k;
    const kids = Array.from((shell.root as any).childNodes as ArrayLike<any>);
    (shell.root as any).insertBefore(node, kids[kids.indexOf(shell.status) + 1] ?? null);
  };
  const writeAsked = async (now: number): Promise<void> => { try { await h.store.write('prune.asked', [setAsked(now)]); } catch { /* the question comes back at the next check */ } };

  async function basisOpts(): Promise<{ basis: TimeBasis; timeZone: string }> {
    const s = await h.settings.get().catch(() => ({} as Record<string, unknown>));
    return { basis: s.timeBasis === 'utc' ? 'utc' : 'local', timeZone: h.clock.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone };
  }

  async function doDelete(c: PruneChoice, usedMb: number, quotaMb: number): Promise<'failed' | void> {
    if (busy || dead || !h.db) return;
    busy = true;
    const now = h.clock.now();
    try {
      const before = await h.db.usage().catch(() => null); // an unreadable size before the delete: the delete still runs and the after-text has no size line
      const cutoff = pruneCutoff(c, now);
      const w = pruneWrite(cutoff);
      let changes: number[];
      try { changes = await h.store.write(w.name, w.statements); } catch { if (!dead) h.say(pruneLine(doc, { kind: 'failed' })); return 'failed'; }
      if (dead) return;
      const rows = prunedOf(changes);
      // The size line only when the measured size fell; a failed reading says nothing about the size.
      const after = await h.db.usage().catch(() => null);
      const fell = after !== null && before !== null && after.bytes < before.bytes;
      const o = await basisOpts();
      const date = inSentence(cutoff, { ...o, now });
      await writeAsked(now); // a delete that left the file as large must not ask again at the next check
      if (dead) return;
      const done: PruneDone = { rows, before: date, ...(fell ? { usedMb: mbOf(after!.bytes) } : {}) };
      place(createPruneBanner(doc, { usedMb, quotaMb, done }, cbs(usedMb, quotaMb)), 'done');
      try { h.pruned?.(); } catch { /* a page that cannot read again does not undo the delete */ }
      shell.announcer?.polite(afterText(done));
    } finally { busy = false; }
  }
  const cbs = (usedMb: number, quotaMb: number): PruneCallbacks => ({
    onDelete: (c) => doDelete(c, usedMb, quotaMb),
    onNotNow: () => { if (busy) return; drop(); void writeAsked(h.clock.now()); },
    onClose: () => drop(),
  });

  async function check(): Promise<void> {
    if (dead || checking || busy || kind !== null || !h.db) return;
    checking = true;
    try {
      const u = await h.db.usage();
      const now = h.clock.now();
      const raw = (await h.store.all(askedQuery)).rows[0]?.[0];
      let asked = raw === undefined || raw === null || !Number.isFinite(Number(raw)) ? null : Number(raw);
      if (asked !== null && asked > now) { await writeAsked(now); asked = now; }
      if (dead || kind !== null) return;
      if (!shouldAskPrune({ bytes: u.bytes, quotaBytes: u.quotaBytes }, asked, now)) return;
      place(createPruneBanner(doc, { usedMb: mbOf(u.bytes), quotaMb: mbOf(u.quotaBytes) }, cbs(mbOf(u.bytes), mbOf(u.quotaBytes))), 'ask');
    } catch { /* no reading: the next check tries again */ } finally { checking = false; }
  }
  const arm = (): void => { timer = h.clock.setTimeout(() => { timer = null; void check().then(() => { if (!dead) arm(); }); }, PRUNE_CHECK_MS); };
  arm();
  return { check, stop() { dead = true; if (timer !== null) h.clock.clearTimeout(timer); timer = null; drop(); } };
}
