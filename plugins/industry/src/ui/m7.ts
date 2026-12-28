// The parts the Build and Jobs views share, as the boards plugin-industry-build.html and plugin-industry-jobs.html draw them:
// the notices (m7note), the ages of the two sources (plain, or one combined marker when a source is old) and the "Needs the official install"
// notice. Readers are tolerant: the engine's int64 fields may arrive as a number, a bigint or a numeric string.
import { aging, setText } from './ages.js';
import { el, icon } from './dom.js';
import { btn } from './wizard-steps.js';

export const HOOKS = ['age-jobs', 'age-stock', 'age-combined', 'age-src', 'rebaseline-notice', 'rebaseline-dismiss', 'recompute-offer', 'recompute', 'recompute-later',
  'recompute-versions', 'facility-places', 'facility-consent', 'stock-place', 'official-install', 'official-help', 'official-scope'];
export const CLASSES = ['in-ages', 'in-age', 'in-agesum', 'in-agesrc', 'in-notice', 'in-nact', 'in-ms', 'in-vers', 'in-ico', 'in-places', 'in-dim', 'in-check', 'in-note'];
export const STATES: string[] = [];

export const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {});
export const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** A finite number from a number, a bigint or a numeric string; null otherwise. */
export function num(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  return null;
}
export const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
export const fmtInt = (n: number): string => Math.round(n).toLocaleString('en-US');

/** A duration in seconds as "1 d 9 h", "5 h 20 min" or "42 min". */
export function span(sec: number): string {
  const m = Math.max(1, Math.round(sec / 60));
  if (m >= 1440) return `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h`;
  if (m >= 60) return `${Math.floor(m / 60)} h ${m % 60} min`;
  return `${m} min`;
}

// ---- notices -------------------------------------------------------------------------------------------------------------------------------
/** A notice: a clock (calm) or an alert (`k` set) icon, the title and text, an optional line, and the actions. */
export function note(k: string, t: string, title: string, text: string | Node, acts: HTMLElement[] = [], more?: Node | readonly Node[]): HTMLElement {
  const n = el('div', { cls: 'in-notice', t });
  n.setAttribute('role', 'status');
  if (k !== '') n.setAttribute('data-k', k);
  const body = el('div');
  const sp = el('span');
  if (typeof text === 'string') sp.textContent = text; else sp.append(text);
  body.append(el('b', { text: title }), sp);
  if (more) body.append(...(Array.isArray(more) ? more as readonly Node[] : [more as Node]));
  n.append(icon(k !== '' ? 'alert' : 'clock', 'in-ico'), body);
  if (acts.length > 0) { const a = el('span', { cls: 'in-nact' }); a.append(...acts); n.append(a); }
  return n;
}

/** The re-baseline notice: why the plan was recomputed, and Got it. */
export function rebaselineNotice(text: string, onDismiss: () => void): HTMLElement {
  return note('', 'rebaseline-notice', 'Plan recomputed for tracking', text, [btn('rebaseline-dismiss', 'Got it', { on: onDismiss })]);
}

/**
 * The notice a page shows: the runner's, held in the page's state from the first draw so redraws and later runs keep it, and the runner
 * is told it was shown (it stops carrying it). Undefined once dismissed.
 */
export function pageNotice(st: { dismissed: boolean; notice?: string | undefined }, run: { notice?: string }, runner: { noticeSeen(id: string): void }, id: string): string | undefined {
  if (st.dismissed) return undefined;
  if (st.notice === undefined && run.notice !== undefined) { st.notice = run.notice; runner.noticeSeen(id); }
  return st.notice;
}

/**
 * The recompute offer: both versions, and nothing runs until Recompute plan. `places` are the plan's facility places the project does not
 * read yet: listed pre-ticked under the consent line; `onRun` gets the ids still ticked and nothing is written before it.
 */
export function recomputeOffer(versions: string, onRun: (ticked: number[]) => void, onLater: () => void, places: ReadonlyArray<{ placeId: number; name: string }> = []): HTMLElement {
  const more = el('span', { cls: 'in-vers', t: 'recompute-versions', text: versions });
  const ticked = new Set(places.map((p) => p.placeId));
  const extra: Node[] = [more];
  if (places.length > 0) {
    const box = el('div', { cls: 'in-places', t: 'facility-places' });
    box.append(el('span', { cls: 'in-dim', text: 'Facilities of this plan that this project does not read yet. Pre-ticked so the plan counts what already sits where it builds. Nothing is added until you click Recompute plan.' }));
    // data-id as the Wizard's step 5 names its facility places (wizard-late.ts): f<index>, never the place id.
    for (const [i, p] of places.entries()) {
      const x = el('span', { cls: 'in-check', t: 'stock-place' });
      x.setAttribute('data-s', 'facility'); x.setAttribute('data-id', `f${i}`); x.setAttribute('role', 'checkbox'); x.setAttribute('aria-checked', 'true');
      const mark = el('i', { text: '✓' });
      x.append(mark, document.createTextNode(p.name));
      x.addEventListener('click', () => {
        const on = !ticked.has(p.placeId);
        if (on) ticked.add(p.placeId); else ticked.delete(p.placeId);
        x.setAttribute('aria-checked', on ? 'true' : 'false'); mark.textContent = on ? '✓' : '';
      });
      box.append(x);
    }
    const consent = el('p', { cls: 'in-note', t: 'facility-consent' });
    consent.append(icon('lock', 'in-ico'), document.createTextNode(' Ticking a facility lets Industry read the quantities you hold there through Assets. Untick it and that place is not read. Nothing leaves this computer.'));
    box.append(consent);
    extra.push(box);
  }
  return note('', 'recompute-offer', 'Newer game data or calculations are available',
    'The current revision keeps the versions it was planned with. Recompute plan makes a new revision with the new ones; the current one stays as it is. Nothing happens until you start it.',
    [btn('recompute', 'Recompute plan', { pri: true, on: () => onRun(places.map((p) => p.placeId).filter((x) => ticked.has(x))) }), btn('recompute-later', 'Not now', { on: onLater })], extra);
}

/** "Needs the official install": `scope` says which part of the view keeps working. */
export function officialNotice(scope: string, onHelp: () => void): HTMLElement {
  const text = el('span');
  text.append(document.createTextNode('Assets does not answer a copy of EVE-Cyno run from a developer folder. Install the signed build to read stock.'));
  const more = el('span', { cls: 'in-ms', t: 'official-scope', text: scope });
  return note('bad', 'official-install', 'Needs the official install', text, [btn('official-help', 'How to install', { on: onHelp })], more);
}

// ---- ages ----------------------------------------------------------------------------------------------------------------------------------
/** The read intervals of the two sources, in minutes: jobs every 5, stock every 60. */
const EVERY = { jobs: 5, stock: 60 } as const;
const MIN_MS = 60_000;

/** "2 min ago", "3 h ago". */
export function ago(asOf: number, now: number): string {
  const min = Math.max(0, Math.floor((now - asOf) / MIN_MS));
  return min < 60 ? `${Math.max(1, min)} min ago` : `${Math.floor(min / 60)} h ago`;
}

/** A source is old when its last read is more than twice its interval back; a source never read (0) is not "old by age", it is "not read". */
const isOld = (asOf: number, every: number, now: number): boolean => asOf > 0 && now - asOf > 2 * every * MIN_MS;

interface Src { id: 'jobs' | 'stock'; label: string; asOf: number }

/** The ages of both sources: plain lines while both are fresh, one combined marker listing each source once any is old. The page's tick keeps them current. */
export function agesBlock(jobsAsOf: number, stockAsOf: number, now: number): HTMLElement {
  const srcs: Src[] = [{ id: 'jobs', label: 'Jobs', asOf: jobsAsOf }, { id: 'stock', label: 'Stock', asOf: stockAsOf }];
  const box = el('div');
  let shown = '', texts: ((now: number) => void)[] = [];
  return aging(box, now, (at) => {
    const old = srcs.map((s) => isOld(s.asOf, EVERY[s.id], at));
    if (shown !== old.join()) { shown = old.join(); texts = fillAges(box, srcs, old); }
    for (const f of texts) f(at);
  });
}
/** Fills the block for one state of the marks; returns what writes the ages into it. */
function fillAges(box: HTMLElement, srcs: readonly Src[], old: readonly boolean[]): ((now: number) => void)[] {
  const texts: ((now: number) => void)[] = [];
  box.replaceChildren();
  if (!old.some(Boolean)) {
    box.className = 'in-ages';
    srcs.forEach((s) => {
      const p = el('p', { cls: 'in-age', t: s.id === 'jobs' ? 'age-jobs' : 'age-stock', text: `${s.label} not read` });
      if (s.asOf === 0) p.setAttribute('data-old', '1');
      if (s.asOf > 0) texts.push((now) => setText(p, `${s.label} read ${ago(s.asOf, now)}`));
      box.append(p);
    });
    return texts;
  }
  box.className = 'in-agesum';
  box.setAttribute('data-t', 'age-combined');
  box.setAttribute('data-old', '1');
  box.append(icon('alert', 'in-ico'), el('b', { text: 'Some data is old' }));
  srcs.forEach((s, i) => {
    const c = el('span', { cls: 'in-agesrc', t: 'age-src' });
    c.setAttribute('data-id', s.id);
    if (old[i]) c.setAttribute('data-old', '1');
    if (s.asOf === 0) { c.setAttribute('data-old', '1'); c.textContent = `${s.label} not read`; } else {
      const text = document.createTextNode('');
      texts.push((now) => setText(text, `${s.label} ${ago(s.asOf, now)} `));
      c.append(text, el('small', { text: `(read every ${EVERY[s.id]} min)` }));
    }
    box.append(c);
  });
  return texts;
}

// ---- copy ----------------------------------------------------------------------------------------------------------------------------------
/** The default copy: a hidden read-only textarea selected and copied inside the click; the focus goes back to where it was. */
export function copyInGesture(text: string): boolean {
  const d = document as Document & { execCommand?: (c: string) => boolean };
  if (!d.body || typeof d.execCommand !== 'function') return false;
  const prev = d.activeElement as HTMLElement | null;
  const ta = d.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.setAttribute('style', 'position:fixed;top:0;left:0;opacity:0');
  d.body.append(ta);
  ta.select();
  let ok = false;
  try { ok = d.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  if (prev && typeof prev.focus === 'function') prev.focus();
  return ok;
}
