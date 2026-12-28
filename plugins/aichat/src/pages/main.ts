// The page: the one place that wires the real eveCyno global and the real IndexedDB history to the app and the view, and applies the host theme.
import { getEveCyno } from '../host.js';
import { MainApp } from '../app/app.js';
import { IdbHistory } from '../app/idbhistory.js';
import { AskService } from '../app/asks.js';
import { servicesFitPort } from '../app/fittools.js';
import { servicesIndustryPort } from '../app/industrytools.js';
import { motionOf, themeVars } from '../logic/theme.js';
import { mountChat } from './chatview.js';
import type { ThemeInfo } from '@eve-cyno/plugin-api';

const eve = getEveCyno();
const root = document.getElementById('ac-root');

function applyTheme(t: ThemeInfo): void {
  // On the document element: the page background behind #ac-root reads the same variables.
  for (const [k, v] of Object.entries(themeVars(t))) document.documentElement.style.setProperty(k, v);
  document.documentElement.style.setProperty('color-scheme', t.scheme);
  root?.setAttribute('data-density', t.density === 'compact' ? 'compact' : 'normal');
  const motion = motionOf(t);
  if (motion === null) root?.removeAttribute('data-motion'); else root?.setAttribute('data-motion', motion);
}

if (root !== null && eve.ai !== undefined) {
  eve.theme.onChanged(applyTheme);
  void eve.theme.get().then(applyTheme, () => undefined);
  const fit = servicesFitPort(eve.host, eve.services);
  const app = new MainApp({ ai: eve.ai, dataapi: eve.dataapi ?? null, storage: eve.storage, fitService: fit, industryService: servicesIndustryPort(eve.host, eve.services) }, new IdbHistory());
  // The ask service of the Fit manager: registered now, before anything is awaited (a call waits only 2 s for its handler). It calls nothing on evecyno.fit until an ask runs.
  new AskService(app, { fit }).register(eve.services);
  mountChat(root, app);
  app.start().catch((e: unknown) => { console.warn(`aichat: start failed (${String((e as { code?: unknown } | null)?.code ?? 'error')})`); });
}
