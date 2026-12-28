// The command palette's rows and calls, in group order: plugin commands (every enabled plugin's `contributes.commands`, which includes its tile action,
// declared there), Plugin settings (an enabled plugin's `contributes.settings` titles, `set:<id>:<key>`, main window only, Enter opens the form), Characters and the Host rows (Home, Marketplace, Settings > Updates, Open <plugin>). `palette.query` searches them; `palette.run` runs a plugin command.
// Host rows are the page's own to run (they change what the page shows). Characters: one row per character (`char:<id>`, which
// `palette.run` runs: the overview opens at that character) and the host rows `host:characters:add`, `host:characters` and `host:reauth`.
import { coded } from '../errors';
import { paletteClass } from '../appearance';
import { searchPalette } from '../palettesearch';
import type { Contributions } from '../contributions';
import type { PluginRegistry } from '../loader';
import type { PaletteRow } from '../../shared/hostui';
import type { HostUiServer } from './server';

export const MAX_QUERY = 200;

/** The palette's view of the characters. */
export type PaletteCharacters = {
  list: () => { id: number; name: string; hint: string }[];
  /** How many characters wait to sign in again. */
  pending: () => number;
  /** Opens the overview at this character. */
  open: (id: number) => void;
};
export type PaletteDeps = {
  registry: PluginRegistry; contributions: Contributions; characters?: PaletteCharacters; log?: (s: string) => void;
  /** The Marketplace row shows only while a verified list is held (the client's `visible()`); absent or a throw: no row. */
  marketVisible?: () => boolean;
};

type Target = { pluginId: string; commandId: string };

/** The rows of the palette now, and what each plugin command row runs. */
/** Character names and their rows go to the main window and the overview window only (like `characters.view`). */
const seesCharacters = (from: string): boolean => from === 'main' || from === 'view:characters';

/** A source that throws shows no row (fail closed: the Marketplace is offered only on the client's word). */
function marketShown(d: PaletteDeps): boolean {
  try { return d.marketVisible?.() === true; } catch { return false; }
}

/** A plugin's setting title as a row title: control characters stripped, at most 60 characters; the key when nothing is left. */
function settingTitle(t: unknown, key: string): string {
  // eslint-disable-next-line no-control-regex
  const s = typeof t === 'string' ? Array.from(t.replace(/[\u0000-\u001f\u007f-\u009f]/g, '')).slice(0, 60).join('') : ''; // by code point: a surrogate pair is never cut in half
  return s !== '' ? s : key;
}

export function paletteRows(d: PaletteDeps, from = 'main'): { rows: PaletteRow[]; targets: Map<string, Target> } {
  const rows: PaletteRow[] = [];
  const targets = new Map<string, Target>();
  const enabled = d.registry.list().filter(e => e.state !== 'disabled').map(e => e.id);
  const live = new Set(enabled);
  for (const c of d.contributions.commands()) {
    if (!live.has(c.pluginId)) continue;
    const m = d.registry.manifestOf(c.pluginId);
    if (!m) continue;
    const key = `cmd:${c.pluginId}:${c.id}`;
    targets.set(key, { pluginId: c.pluginId, commandId: c.id });
    rows.push({ key, group: 'Plugin commands', title: c.title, pluginId: c.pluginId, pluginName: m.name, colorClass: paletteClass(m) });
  }
  // The titles of an enabled plugin's `contributes.settings`; Enter opens the plugin's settings form (the page runs it, like "Settings, Updates": Settings is the main window's).
  if (from === 'main') {
    for (const id of enabled) {
      const m = d.registry.manifestOf(id);
      const props = (d.contributions.settingsSchema(id) as { properties?: unknown } | undefined)?.properties;
      if (!m || typeof props !== 'object' || props === null) continue;
      for (const [k, v] of Object.entries(props)) {
        const t = (v as { title?: unknown } | null)?.title;
        rows.push({ key: `set:${id}:${k}`, group: 'Plugin settings', title: settingTitle(t, k), hint: 'Enter, open', pluginId: id, pluginName: m.name, colorClass: paletteClass(m) });
      }
    }
  }
  const chars = d.characters && seesCharacters(from) ? d.characters.list() : [];
  for (const c of chars) rows.push({ key: `char:${c.id}`, group: 'Characters', title: c.name, hint: c.hint });
  rows.push({ key: 'host:home', group: 'Host', title: 'Home' });
  if (from === 'main' && marketShown(d)) rows.push({ key: 'host:market', group: 'Host', title: 'Marketplace' }); // the page runs it: the Marketplace is the main window's
  if (d.characters && seesCharacters(from)) {
    rows.push({ key: 'host:characters:add', group: 'Host', title: 'Add characters' }, { key: 'host:characters', group: 'Host', title: 'Characters' });
    const n = d.characters.pending();
    if (n > 0) rows.push({ key: 'host:reauth', group: 'Host', title: `Re-authorise ${n}` });
  }
  if (from === 'main') rows.push({ key: 'host:settings:updates', group: 'Host', title: 'Settings, Updates' }); // the page runs it: Settings is the main window's
  for (const id of enabled) {
    const m = d.registry.manifestOf(id);
    if (m) rows.push({ key: `host:open:${id}`, group: 'Host', title: `Open ${m.name}`, pluginId: id, pluginName: m.name, colorClass: paletteClass(m) });
  }
  // After all `Open <plugin>` rows: typing "open <plugin>" still ranks the plain row first.
  for (const id of enabled) {
    const m = d.registry.manifestOf(id);
    if (m) rows.push({ key: `host:popout:${id}`, group: 'Host', title: `Open ${m.name} in its own window`, pluginId: id, pluginName: m.name, colorClass: paletteClass(m) });
  }
  return { rows, targets };
}

export function registerPalette(server: HostUiServer, d: PaletteDeps): void {
  const log = d.log ?? (() => {});
  server.register('palette.query', (p, from) => {
    const q = typeof p === 'object' && p !== null ? (p as { q?: unknown }).q : undefined;
    if (typeof q !== 'string' || q.length > MAX_QUERY) throw coded('bad_params', 'q');
    return searchPalette(q, paletteRows(d, from).rows);
  });
  server.register('palette.run', (p, from) => {
    const key = typeof p === 'object' && p !== null ? (p as { key?: unknown }).key : undefined;
    if (typeof key !== 'string' || key.length === 0 || key.length > 512) throw coded('bad_params', 'key');
    if (key.startsWith('char:')) { // a character row: the overview opens at it
      if (!seesCharacters(from)) throw coded('not_permitted', 'not a characters page');
      const m = /^char:([1-9]\d{0,15})$/.exec(key);
      const id = m ? Number(m[1]) : NaN;
      if (!d.characters || !d.characters.list().some(c => c.id === id)) throw coded('not_found', 'palette row');
      d.characters.open(id);
      return;
    }
    const t = paletteRows(d).targets.get(key);
    if (!t) throw coded('not_found', 'palette row');
    // A command that needs the plugin starts it first; its failure is not the page's to handle.
    d.contributions.invoke(t.pluginId, t.commandId).catch(e => log(`palette.run failed: ${String((e as { code?: unknown })?.code ?? 'error')}`));
  });
}
