// Keeps the appearance of a host page in step with the host: the seven managed attributes on <html> and the themes.css link.
// The host already injected the current attributes into the served page; `appearance.applied` carries every later change.
// What to do with an event is decided by theme-apply (pure, unit-tested). Imported for its effect by every page entry.
import { call, on } from './bridge.js';
import { newApplyState, onAppearance, onSheetDone } from './theme-apply.gen.js';

const MANAGED = ['data-theme', 'data-accent', 'data-density', 'data-motion', 'data-font-display', 'data-font-body', 'data-font-mono'] as const;

const linkEl = (): HTMLLinkElement | null => document.querySelector<HTMLLinkElement>('link[rel="stylesheet"][href^="themes.css"]');
const revOf = (href: string | null): string | null => (href === null ? null : new URLSearchParams(href.split('?')[1] ?? '').get('v'));

function setAttrs(attrs: Record<string, string>): void {
  const root = document.documentElement;
  for (const name of MANAGED) {
    const v = Object.hasOwn(attrs, name) ? attrs[name] : undefined;
    if (typeof v === 'string') root.setAttribute(name, v); else root.removeAttribute(name);
  }
}

// The host writes the revision of the sheet the page will fetch into `data-css-rev` when it serves the page, so the first event does not reload
// the sheet. Without it (or a link that already carries `?v=`) the loaded revision is the link's, or unknown, and the first event reloads once.
const state = newApplyState(revOf(linkEl()?.getAttribute('href') ?? null) ?? document.documentElement.getAttribute('data-css-rev'));

const handle = (ev: { attrs: Record<string, string>; cssRev: number }): void => {
  const step = onAppearance(state, ev);
  if (step.do === 'apply') { setAttrs(step.attrs); return; }
  if (step.do === 'defer') return;
  const link = linkEl();
  const load = step.load;
  const done = (): void => {
    link?.removeEventListener('load', done);
    link?.removeEventListener('error', done);
    clearTimeout(timer);
    const attrs = onSheetDone(state, load);
    if (attrs) setAttrs(attrs);
  };
  const timer = setTimeout(done, 1500);
  if (!link) { done(); return; }
  link.addEventListener('load', done);
  link.addEventListener('error', done);
  link.setAttribute('href', `themes.css?v=${encodeURIComponent(String(ev.cssRev))}`);
};
on('appearance.applied', handle);
// A change that came while this page was loading was sent to nobody: ask for the current appearance once. The reply cannot roll the page back: the host answers from its live state
// and delivers the reply and any later event in order (see the handler in hostui/appearance.ts); applying the same state twice is a no-op.
void call('appearance.current', {}).then(handle).catch(() => {});
// The system's reduced-motion setting (Chromium follows the OS) goes to the host, which resolves the level (a stored choice wins). Errors are
// swallowed as for `appearance.current`: the page then keeps the host's attribute, or the first-paint rule of the stylesheet.
const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
if (mq) {
  const feed = (): void => { void call('appearance.systemMotion', { reduce: mq.matches }).catch(() => {}); };
  feed();
  mq.addEventListener('change', feed);
}
