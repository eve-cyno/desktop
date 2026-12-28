// The host UI side of appearance: `appearance.*`. Every handler builds its arguments from picked, type-checked fields
// (`bad_params` otherwise; a string id that names nothing is `not_found`, a non-string is `bad_params`). The state-changing calls answer
// the main window only. The picked file's path never leaves `addFile`: it is not logged, returned or put in an error.
import { coded } from '../errors';
import type { AppearanceService } from '../themes/service';
import { DENSITY_AVAILABLE } from '../themes/service';
import type { AppearanceStore } from '../themes/appearancestore';
import type { ThemePackages } from '../themes/packages';
import { readPickedPackage } from '../themes/packages';
import { CYNO, FONT_NAMES } from '../themes/roles';
import type { FontKey, FontRole } from '../themes/roles';
import { TEXT_SIZES } from '../textsize';
import type { TextSize } from '../textsize';
import type { AddReply, AppearanceView, HostCalls, ThemeCard, WindowId } from '../../shared/hostui';
import { mainOnly } from './characters';
import type { HostUiServer } from './server';
import type { CallMeta } from './server';

/** The parts the handlers work on; read on every call, because a test restart replaces them. */
export type AppearanceParts = { service: AppearanceService; packages: ThemePackages; store: AppearanceStore };

export type AppearanceDeps = {
  parts: () => AppearanceParts;
  /** The theme file picker: the chosen file's path, or null when it was closed. Never logs or returns the path. */
  pick: () => Promise<string | null>;
  /** Whether a text size step fits the main window's display (`textsize.fits`), asked on every view; without it every step fits. */
  textSizeFits?: (size: TextSize) => boolean;
};

const ALL_FIT = (): boolean => true;

const MAX_ID = 128;
const ROLES: readonly FontRole[] = ['display', 'body', 'mono'];
const NAME_OF = Object.fromEntries(Object.entries(FONT_NAMES).map(([name, key]) => [key, name])) as Record<FontKey, string>;
const namesOf = (f: Record<FontRole, FontKey>): Record<FontRole, string> => ({ display: NAME_OF[f.display], body: NAME_OF[f.body], mono: NAME_OF[f.mono] });
const busy = (): Error => Object.assign(new Error('a theme file is already being added'), { code: 'busy' });

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const pickId = (p: unknown): string => {
  const s = isObj(p) ? p.id : undefined;
  if (typeof s !== 'string' || s.length === 0 || s.length > MAX_ID) throw coded('bad_params', 'id');
  return s;
};

export function buildView(parts: AppearanceParts, textSizeFits: (size: TextSize) => boolean = ALL_FIT): AppearanceView {
  const { service, packages, store } = parts;
  const e = service.effective();
  const list = packages.list();
  const cards: ThemeCard[] = [{
    key: 'cyno', name: 'Cyno', scheme: CYNO.scheme, radius: CYNO.radius.base, packageId: null, suggests: namesOf(CYNO.fonts), accents: [], defaultAccent: null,
  }];
  for (const p of list) {
    for (const t of p.themes) {
      cards.push({
        key: t.key, name: t.name, scheme: t.scheme, radius: t.values.radius.base, packageId: p.id, suggests: namesOf(t.values.fonts),
        accents: t.variants.map(v => ({ id: v.id, name: v.name, low: v.low })), defaultAccent: t.defaultAccent,
      });
    }
  }
  return {
    theme: e.key, chosen: store.get().theme, fallback: e.fallback, accent: e.accent, fonts: { ...e.userFonts }, resolvedFonts: namesOf(e.fonts),
    density: e.density, densityAvailable: DENSITY_AVAILABLE, themes: cards,
    motion: { level: e.motion, choice: e.motionChoice, systemReduce: service.systemReduces() },
    packages: list.map(p => ({
      id: p.id, name: p.name, author: p.author, version: p.version, themes: p.themes.length, license: p.license, hasLicenseText: p.licenseText !== null,
      source: p.source, refused: p.refused.map(r => ({ ...r })),
    })),
    offers: packages.offers(), readOnly: store.readOnly,
    textSize: e.textSize, textSizes: TEXT_SIZES.map(pct => ({ pct, fits: textSizeFits(pct) })),
  };
}

export function registerAppearance(server: HostUiServer, d: AppearanceDeps): void {
  const reg = <M extends keyof HostCalls>(m: M, fn: (p: HostCalls[M]['params'], from: WindowId, meta: CallMeta) => HostCalls[M]['result'] | Promise<HostCalls[M]['result']>): void =>
    server.register(m, (p, from, _wc, meta) => fn(p, from, meta));
  let picking = false;

  reg('appearance.view', () => buildView(d.parts(), d.textSizeFits));
  // Answered synchronously from the live service at dispatch (server.ts), and the reply and a later `appearance.applied` reach the page over the same ordered IPC channel
  // (preload-host.ts), so a reply that is older than an event the page already got cannot arrive after it: the page is never rolled back by this call.
  reg('appearance.current', () => { const s = d.parts().service; return { attrs: s.attrs(), cssRev: s.css().rev }; });
  // Any host page reports what its system asks for; the service resolves the level (a stored choice wins) and emits only when that moves.
  reg('appearance.systemMotion', p => {
    if (!isObj(p) || typeof p.reduce !== 'boolean') throw coded('bad_params', 'reduce');
    d.parts().service.setSystemReduce(p.reduce);
  });
  reg('appearance.set', (p, from) => { mainOnly(from); d.parts().service.set(p); });
  reg('appearance.addFile', async (_p, from, meta) => {
    mainOnly(from);
    if (!meta.gesture) throw coded('not_permitted', 'adding a theme needs a user gesture');
    if (picking) throw busy();
    picking = true;
    try {
      const file = await d.pick();
      if (file === null) return { result: 'cancelled' };
      const { json, license } = await readPickedPackage(file);
      return toReply(await d.parts().packages.addBytes(json, license));
    } finally { picking = false; }
  });
  reg('appearance.addBundled', (p, from) => { mainOnly(from); return toReply(d.parts().service.addBundled(pickId(p))); });
  reg('appearance.remove', async (p, from) => { mainOnly(from); await d.parts().service.remove(pickId(p)); });
  reg('appearance.license', p => {
    const id = pickId(p);
    const pkg = d.parts().packages.list().find(x => x.id === id);
    if (!pkg) throw coded('not_found', 'no such theme package');
    return { spdx: pkg.license, text: pkg.licenseText };
  });
}

const toReply = (r: { result: 'added' | 'updated' | 'already'; id: string; name: string; themes: number; refused: AddReply['refused'] }): AddReply =>
  ({ result: r.result, id: r.id, name: r.name, themes: r.themes, refused: r.refused });
