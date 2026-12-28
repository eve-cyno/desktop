// The host UI side of Settings > Plugins: `plugins.list` and `plugins.uninstall`. Both answer the main window only and build their
// arguments from picked, type-checked fields. No name, id or path reaches a log line.
import { coded } from '../errors';
import { iconFor } from '../appearance';
import type { ManifestV1 } from '../manifest';
import type { Tombstone } from '../uninstall';
import { fieldErrors, formFor, MAX_HELP } from '../settingsform';
import type { FormShape } from '../settingsform';
import type { UnknownSettings } from '../contributions';
import type { FormView, HomeItem, HostCalls, PluginRow, PluginSourceView, UninstallState, WindowId } from '../../shared/hostui';
import { mainOnly } from './characters';
import type { HostUiServer } from './server';

export type PluginsUiDeps = {
  registry: { manifestOf(id: string): Readonly<ManifestV1> | undefined; dirOf(id: string): string | undefined };
  /** The plugins in home order (ids), and a hook for when anything a row shows changed. */
  order: { ids(): string[]; onChange(fn: () => void): void };
  prefs: { isDisabled(id: string): boolean; isMuted(id: string): boolean };
  grants: { get(id: string): { granted: { flags: { notifications?: boolean } } } | undefined };
  /** The state the home page shows (`HomeModel.stateOf`). */
  stateOf(id: string): HomeItem['state'];
  popped(id: string): boolean;
  colorClass: (m: Readonly<ManifestV1>) => string;
  /** The uninstall guard on a plugin directory. */
  removable(dir: string): boolean;
  uninstaller: { run(id: string): Promise<UninstallState>; has(id: string): boolean; tombstones(): Tombstone[]; onChange(fn: () => void): void };
  onDropped(fn: (id: string) => void): void;
  /** The update on offer for the plugin (PluginUpdates.updateOf), or null; its changes reach the rows through `order.onChange`. */
  updateOf?: (id: string) => { version: string; review: boolean } | null;
  /** The plugin's contributed schema, its values and the atomic save (`Contributions`). */
  settings: { preview(id: string, key: string, values: Record<string, unknown>): boolean; schema(id: string): object | undefined; get(id: string): Record<string, unknown>; ready(id: string): Promise<UnknownSettings | void>; set(id: string, patch: Record<string, unknown>): Promise<{ errors: Record<string, string> }> };
  /** The plugin is the one loaded from the developer folder (DevPluginLoader.isFolderPlugin): its row is marked and never removable. */
  fromFolder?: (id: string) => boolean;
  /** The folder plugin changed (its queue step ended). A reload or re-pick inside the home model's debounce drops the row and brings it back with the home signature unchanged, so the rows are pushed again here. */
  onFolderChange?: (fn: () => void) => void;
  /** The private source the plugin is bound to (hostui/sourceview.ts pluginSourceOf); a throw shows none. */
  sourceOf?: (id: string) => PluginSourceView | undefined;
};

const MAX_KEYS = 64;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

// A throw reads as not from the folder (the row then follows the uninstall guard alone).
const fromFolder = (d: PluginsUiDeps, id: string): boolean => { try { return d.fromFolder?.(id) === true; } catch { return false; } };

// The update on offer (a revoked plugin keeps its fix on offer); a throw shows none.
function updateOf(d: PluginsUiDeps, id: string): Pick<PluginRow, 'update'> {
  try { const u = d.updateOf?.(id); return u ? { update: { version: u.version, review: u.review === true } } : {}; } catch { return {}; }
}

// The private source of a plugin (its name, or the off state of a removed or unknown source); a throw shows none.
function sourceOf(d: PluginsUiDeps, id: string): Pick<PluginRow, 'source'> {
  try { const s = d.sourceOf?.(id); return s ? { source: s } : {}; } catch { return {}; }
}

/** The host sentence on a field whose stored value the plugin does not see yet. */
export const UNCONFIRMED = 'Saved value not confirmed: the plugin treats this setting as unset until you change it and save.';

// The help with the sentence at its end, within MAX_HELP: the plugin's description is cut first, never the sentence.
function unconfirmedHelp(help: string | undefined): string {
  if (help === undefined) return UNCONFIRMED;
  const room = MAX_HELP - Array.from(UNCONFIRMED).length - 1;
  const cps = Array.from(help);
  return `${cps.length <= room ? help : cps.slice(0, room - 1).join('') + '…'} ${UNCONFIRMED}`;
}

// A key getSettings leaves out (unknown) shows its raw stored value when the form's own rules accept it for that field (the
// type fits the widget, an option of radios or a select, a number in range), else its default (a stored null is no real value: the host
// cannot store one, so the default stays); its help says the value is not
// confirmed (formFor already drew the default: getSettings leaves the key out). `unknown` is what `ready` resolved to: anything
// but { keys, stored } (void from an old path) means no unknown key.
function markUnconfirmed(form: FormShape, unknown: unknown): FormShape {
  if (form.kind !== 'form' || !isObj(unknown) || !Array.isArray(unknown.keys)) return form;
  const keys = new Set(unknown.keys.filter((k): k is string => typeof k === 'string'));
  const stored = isObj(unknown.stored) ? unknown.stored : undefined;
  for (const f of form.fields) {
    if (!keys.has(f.key)) continue;
    if (stored !== undefined && Object.hasOwn(stored, f.key) && stored[f.key] !== null) {
      const one: Record<string, unknown> = {}; // a plugin-chosen key: never a plain assignment
      Object.defineProperty(one, f.key, { value: stored[f.key], enumerable: true, writable: true, configurable: true });
      if (Object.keys(fieldErrors([f], one)).length === 0) f.value = stored[f.key];
    }
    f.help = unconfirmedHelp(f.help);
  }
  return form;
}

/** Builds the rows. */
export function pluginRows(d: PluginsUiDeps): PluginRow[] {
  const rows = d.order.ids().flatMap((id): PluginRow[] => {
    const m = d.registry.manifestOf(id);
    if (!m) return [];
    const st = d.stateOf(id);
    const dir = d.registry.dirOf(id);
    const folder = fromFolder(d, id);
    return [{
      id, name: m.name, version: m.version, colorClass: d.colorClass(m), icon: iconFor(m), on: !d.prefs.isDisabled(id), muted: d.prefs.isMuted(id),
      canNotify: d.grants.get(id)?.granted.flags.notifications === true,
      tag: st === 'disabled' ? 'disabled' : st === 'needsConsent' ? 'needsConsent' : st === 'crashed' ? 'crashed' : null,
      removable: !folder && dir !== undefined && d.removable(dir), popped: d.popped(id), hasSettings: m.contributes.settings !== undefined,
      ...(st === 'revoked' ? { revoked: true } : {}), ...updateOf(d, id), ...(folder ? { fromFolder: true as const } : {}), ...sourceOf(d, id),
    }];
  });
  // A run that has not finished stays listed after the plugin left the registry (its row is the one the run kept).
  for (const t of d.uninstaller.tombstones()) {
    const live = rows.find(r => r.id === t.id);
    if (live) { live.uninstall = t.state; continue; } // step 1 failed with the plugin still registered: its row carries the run's state
    rows.push({ id: t.id, name: t.name, version: t.version, colorClass: t.colorClass, icon: t.icon, on: false, muted: false, canNotify: false, tag: null, removable: true, popped: false, hasSettings: false, uninstall: t.state });
  }
  return rows;
}

/** Registers the Plugins calls; pushes `plugins.changed` when a row changed. (`uninstall.state` is sent by the Uninstaller's `onState`.) */
export function registerPluginsUi(server: HostUiServer, d: PluginsUiDeps): void {
  const reg = <M extends keyof HostCalls>(m: M, fn: (p: HostCalls[M]['params'], from: WindowId) => HostCalls[M]['result'] | Promise<HostCalls[M]['result']>): void =>
    server.register(m, (p, from) => fn(p, from));

  reg('plugins.list', (_p, from) => { mainOnly(from); return pluginRows(d); });
  reg('plugins.uninstall', (p, from) => {
    mainOnly(from);
    const id = isObj(p) ? p.id : undefined;
    if (typeof id !== 'string' || id.length === 0 || id.length > 256) throw coded('bad_params', 'id');
    if (!d.uninstaller.has(id)) { // a run that failed is retried even though the plugin is no longer registered
      const dir = d.registry.manifestOf(id) ? d.registry.dirOf(id) : undefined;
      if (dir === undefined) throw coded('not_found', 'plugin');
      if (fromFolder(d, id) || !d.removable(dir)) throw coded('not_permitted', 'plugin is not removable'); // the user's own folder is never deleted
    }
    return d.uninstaller.run(id);
  });

  // Settings > Plugins > a plugin's settings. The schema and the values are the plugin's: the form is drawn from them, and a save is checked again here and in the validator.
  const pickId = (p: unknown): string => {
    const id = isObj(p) ? p.id : undefined;
    if (typeof id !== 'string' || id.length === 0 || id.length > 256) throw coded('bad_params', 'id');
    return id;
  };
  reg('plugin.settingsForm', async (p, from): Promise<FormView> => {
    mainOnly(from);
    const id = pickId(p);
    if (!d.registry.manifestOf(id)) throw coded('not_found', 'plugin');
    const unknown = await d.settings.ready(id); // the stored values are checked first: a default is never drawn over a stored value
    const m = d.registry.manifestOf(id);
    if (!m) throw coded('not_found', 'plugin');
    return { pluginId: id, name: m.name, version: m.version, colorClass: d.colorClass(m), ...markUnconfirmed(formFor(d.settings.schema(id), d.settings.get(id)), unknown) };
  });
  reg('plugin.previewSetting', (p, from) => {
    mainOnly(from);
    const id = pickId(p);
    const { key, values: v } = p as { key?: unknown; values?: unknown };
    if (typeof key !== 'string' || !isObj(v) || Object.keys(v).length > MAX_KEYS) throw coded('bad_params', 'values');
    if (!d.registry.manifestOf(id)) throw coded('not_found', 'plugin');
    const form = formFor(d.settings.schema(id), d.settings.get(id));
    const fields = form.kind === 'form' ? form.fields : [];
    const f = fields.find(x => x.key === key && x.preview === true);
    if (f === undefined || !f.options?.some(o => o.value === v[key])) throw coded('bad_params', 'key');
    const sent: Record<string, unknown> = {}; // the declared keys only, and never by a plain assignment: a key comes from the page
    for (const { key: k } of fields) if (Object.hasOwn(v, k)) Object.defineProperty(sent, k, { value: v[k], enumerable: true, writable: true, configurable: true });
    return { heard: d.settings.preview(id, key, sent) };
  });
  reg('plugin.saveSettings', async (p, from) => {
    mainOnly(from);
    const id = pickId(p);
    const v = (p as Record<string, unknown>).values;
    if (!isObj(v)) throw coded('bad_params', 'values');
    const keys = Object.keys(v).filter(k => k !== '__proto__');
    if (keys.length > MAX_KEYS) throw coded('bad_params', 'values');
    if (!d.registry.manifestOf(id)) throw coded('not_found', 'plugin');
    const picked: Record<string, unknown> = {};
    for (const k of keys) Object.defineProperty(picked, k, { value: v[k], enumerable: true, writable: true, configurable: true });
    return await d.settings.set(id, picked);
  });

  let last = JSON.stringify(pluginRows(d));
  const push = (): void => { const rows = pluginRows(d), now = JSON.stringify(rows); if (now !== last) { last = now; server.emit('plugins.changed', rows, 'main'); } };
  d.order.onChange(push);
  d.onDropped(() => queueMicrotask(push));
  d.onFolderChange?.(push);
  d.uninstaller.onChange(push);
}
