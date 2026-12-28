// The overlay page: draws what the main page posts on the bus, nothing else. It reads the host through ../host.js only (the theme), runs
// no timer and no animation frame (the one-second tick lives in the main page), and reports its content height when it changes.
import { api } from '../host.js';
import { CHANNEL, isToOverlay, type ToMain } from '../logic/bus.js';
import { themeVars } from '../logic/theme.js';
import { OverlayView } from './overlayview.js';

const root = document.querySelector<HTMLElement>('[data-t="overlay"]');
if (root !== null) {
  const channel = new BroadcastChannel(CHANNEL);
  const send = (m: ToMain): void => { try { channel.postMessage(m); } catch { /* the channel is closed: the page is going away */ } };
  // The edit frame's drag and Done go to the main page, which owns the window bounds.
  const view = new OverlayView(document, root, () => document.visibilityState !== 'hidden', send);

  channel.onmessage = (e: MessageEvent): void => {
    const m: unknown = e.data;
    if (!isToOverlay(m)) return;
    if (m.t === 'config') view.setConfig({ density: m.density, unit: m.unit, scheme: m.scheme, opacity: m.opacity });
    else if (m.t === 'rows') view.setRows({ logFound: m.logFound, rows: m.rows });
    else if (m.t === 'move') view.setMove(m.on, m.grip);
    else view.setHidden(m.hidden);
  };
  document.addEventListener('visibilitychange', () => view.flush());

  try {
    const theme = api().theme;
    void theme.get().then((t) => view.setTheme(themeVars(t)), () => undefined);
    theme.onChanged((t) => view.setTheme(themeVars(t)));
  } catch { /* a page opened outside the host keeps the stylesheet's own fallbacks */ }

  // The main page sizes the window from this height (overlays.setBounds); only a changed whole number is posted.
  let height = 0;
  const report = (): void => {
    const h = Math.ceil(root.getBoundingClientRect().height);
    if (h >= 1 && h !== height) { height = h; send({ t: 'size', height: h }); }
  };
  new ResizeObserver(report).observe(root);
  send({ t: 'hello' });
}
