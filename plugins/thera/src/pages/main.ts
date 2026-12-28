// The page: wires the real eveCyno global to the view and applies the host theme.
import type { ThemeInfo } from '@eve-cyno/plugin-api';
import { api, hasHost } from '../host.js';
import { LOCATION_SCOPE } from '../logic/location.js';
import { LAYER_ID, LAYER_LABEL } from '../logic/markers.js';
import { applyMotion, themeVars } from '../logic/theme.js';
import { el } from './dom.js';
import { withFooter } from './legal.js';
import { createView, type Ports } from './mainview.js';

const root = document.getElementById('th-root');

function applyTheme(eveTheme: ThemeInfo): void {
  for (const [k, v] of Object.entries(themeVars(eveTheme))) document.documentElement.style.setProperty(k, v);
  document.documentElement.style.setProperty('color-scheme', eveTheme.scheme);
  root?.setAttribute('data-scheme', eveTheme.scheme);
  applyMotion(root, eveTheme);
}

/** Copy through a hidden textarea inside the click: the plugin session refuses the clipboard permission, `execCommand` needs none. */
function copyText(text: string): boolean {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.setAttribute('style', 'position:fixed;left:-9999px;top:0;opacity:0');
  document.body.append(ta);
  let ok = false;
  try { ta.select(); ok = document.execCommand('copy'); } catch { ok = false; } finally { ta.remove(); }
  return ok;
}

if (root !== null && hasHost()) {
  const eve = api();
  eve.theme.onChanged(applyTheme);
  void eve.theme.get().then(applyTheme, () => undefined);
  const map = (method: string, params: unknown): Promise<unknown> => {
    if (eve.services === undefined) throw { code: 'not_permitted' };
    return eve.services.call({ interface: 'evecyno.map', method, params });
  };
  const ports: Ports = {
    clock: { now: () => Date.now(), setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: h => clearTimeout(h as number) },
    dataCall: p => { if (eve.dataapi === undefined) throw { code: 'not_permitted' }; return eve.dataapi.call(p); },
    route: (from, to) => map('route', { from, to, type: 'gate' }),
    mapSystem: async name => {
      try {
        const r = await map('system', { name }) as { name?: unknown } | null;
        return r !== null && typeof r === 'object' && typeof r.name === 'string' ? r.name : null;
      } catch { return null; }
    },
    settings: () => eve.settings.get(),
    onSettings: cb => eve.settings.onChanged(() => cb()),
    location: {
      granted: async () => eve.permissions !== undefined && ((await eve.permissions.get()).granted.esi ?? []).includes(LOCATION_SCOPE),
      firstCharacter: async () => (eve.characters === undefined ? null : (await eve.characters.list())[0]?.id ?? null),
      get: async id => {
        if (eve.esi === undefined) return null;
        const r = await eve.esi.get({ characterId: id, path: `/characters/${id}/location` });
        return r.status < 400 ? r.body : null;
      },
    },
    mapVersion: async () => (await eve.host.capabilities()).services['evecyno.map'],
    mapSet: async markers => { await map('setLayer', { layerId: LAYER_ID, label: LAYER_LABEL, markers }); },
    mapClear: async () => { await map('clearLayer', { layerId: LAYER_ID }); },
    mapCall: map,
    copy: copyText,
    visible: () => document.visibilityState !== 'hidden',
    onVisibility: cb => document.addEventListener('visibilitychange', () => cb(document.visibilityState !== 'hidden')),
  };
  void withFooter(root, async (footerLast) => { const view = createView(root, ports, footerLast); window.addEventListener('pagehide', () => view.dispose()); },
    () => el('div', { cls: 'th-msg', t: 'state-error', text: 'The page could not start.' }));
}
