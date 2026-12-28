// Uninstall an installed plugin with its data, step by step. Each step is idempotent and a failed step stops the run with its error
// line; the next `run` for the same id resumes at that step, never repeating the ones before it. Deletes only real paths under the installed-plugins
// directory (`isRemovable`) and `<userData>/plugins/<id>/`, never following a link. No log line carries a name or an id.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { readJsonDetailed, writeFileAtomic } from './atomicfile';
import type { ReadIO } from './atomicfile';
import { coded } from './errors';
import { esiErrorCode } from './esiforget';
import { forgetGrant } from './grants';
import { isRemovable } from './paths';
import { isPluginId } from './manifest';
import type { UninstallState } from '../shared/hostui';

export type { UninstallState };

/** The calls, in the order each step makes them. Every one is idempotent. */
export type UninstallDeps = {
  /** The plugin's registered name, the row it shows and its directory, or undefined when it is not registered. */
  info(id: string): { name: string; version: string; colorClass: string; icon: string; dir: string } | undefined;
  /** The only directory step 4 may delete for the plugin: `<installed root>/<id>`. It comes from the id, never from a record. */
  pluginDir(id: string): string;
  /** True when `<root>/<id>` exists in a root other than the installed one (a bundled or fixture id): never uninstallable, whether or not it registered. */
  bundled(id: string): boolean;
  /** The uninstall guard (`isRemovable` with the live installed-plugins directory). */
  removable(dir: string): boolean;
  // 1 Closing its windows
  /** The plugin's pop-out closes with no reopen flag. */
  closePopout(id: string): void;
  /** The registry stops and unregisters the plugin; resolves once its pages are destroyed (`PluginRegistry.remove`). */
  unregister(id: string): Promise<void>;
  /** Its clipboard subscriptions go. */
  forgetClipboardSubs(id: string): void;
  // 2 Removing its storage
  forgetStorage(id: string): void;
  /** The plugin's database through the store (close, await the exit, delete `db/`), after step 1 and before `removeDataDir`; a throw fails step 2 and the retry runs it again. */
  removeDatabase?(id: string): Promise<void>;
  disposeStorage(id: string): void;
  /** `<userData>/plugins/<id>/` removed. */
  removeDataDir(id: string): void;
  /** The partition's `clearStorageData` and `clearCache`. */
  clearPartition(id: string): Promise<void>;
  /** cynod's `esi.forget` for the plugin's whole partition. Best effort: a rejection is logged by its code and the step still finishes. */
  forgetEsi(id: string): Promise<unknown>;
  // 3 Forgetting its layout and tile
  forgetTile(id: string): void;
  clearTexts(id: string): void;
  /** The settings keys kept unknown for this session after a failed marker write go: the storage is gone, so nothing is left to protect. */
  forgetLostSettings(id: string): void;
  dropNotifications(id: string): void;
  forgetPrefs(id: string): void;
  /** Its AI policy and usage rows go, and its open AI streams are aborted (`AiService.forgetPlugin`). */
  forgetAi(id: string): void;
  /** The grant record goes, after any grant change of the plugin still queued or running (`forgetGrant`). */
  revokeGrant(id: string): void | Promise<void>;
  forgetIssuedKeys(id: string): void;
  dropClipboardFlag(id: string): void;
  /** `windows.json`: the plugin's pop-out spot goes. */
  forgetPopout(id: string): void;
  /** The debounced stores of step 3 (tiles, issued keys, windows.json) are written now; throws when one did not persist. */
  flushStores(): void;
  // 4 Removing its files
  /** The plugin directory removed recursively; a link inside is removed, never followed. */
  removeFiles(dir: string): void;
  /** Hears every state, in order. */
  onState(s: UninstallState): void;
  /** The end of step 4, once the files are gone: the install record goes. A throw fails step 4, and the retry runs it again. */
  afterRemove?(id: string): void | Promise<void>;
};

export const STEP_LABELS = ['Closing its windows', 'Removing its storage', 'Forgetting its layout and tile', 'Removing its files'] as const;
const STEP_FAILED = ['its windows could not be closed', 'its storage could not be removed', 'its layout and tile could not be forgotten', 'its files could not be removed'] as const;
const IN_USE = new Set(['EBUSY', 'EPERM', 'EACCES']);
const codeOf = (e: unknown): string => (typeof (e as { code?: unknown })?.code === 'string' ? (e as { code: string }).code : 'error');

type Step = 1 | 2 | 3 | 4;
/** A run that was started and has not finished: the row it keeps showing, where it stands and why it stopped. */
export type PendingRun = { name: string; version: string; colorClass: string; icon: string; next: Step; error?: string };
/** What Settings > Plugins shows for a run that has not finished (the plugin is no longer registered). */
export type Tombstone = { id: string; name: string; version: string; colorClass: string; icon: string; state: UninstallState };

const RESTART_ERROR = 'Uninstall did not finish. Retry.';
const isStep = (n: unknown): n is Step => n === 1 || n === 2 || n === 3 || n === 4;
const MAX_FILE_BYTES = 256 * 1024, MAX_RUNS = 256;
const TOKEN = /^[a-z0-9][a-z0-9-]{0,39}$/;
const short = (v: unknown, max: number): v is string => typeof v === 'string' && v.length >= 1 && v.length <= max;
/** The strings of a record reach the page: a record that does not look like one this module wrote is dropped. The path of step 4 is never stored. */
const isRun = (v: unknown): v is PendingRun => {
  const r = v as Record<string, unknown> | null;
  return typeof r === 'object' && r !== null && short(r.name, 200) && short(r.version, 64) && typeof r.colorClass === 'string' && TOKEN.test(r.colorClass) && typeof r.icon === 'string' && TOKEN.test(r.icon)
    && isStep(r.next) && (r.error === undefined || short(r.error, 500));
};

/**
 * The unfinished uninstalls, kept in `<userData>/uninstall-pending.json` (atomic writes). The registry skips these ids when it scans, so a half-removed
 * plugin is never loaded again, and the Uninstaller offers them for Retry. A finished run deletes its record. A store that cannot be written throws.
 */
export class PendingUninstalls {
  private runs = new Map<string, PendingRun>();
  /** The file was locked (Windows) for the whole read: nothing is known yet, and nothing may be written over it. */
  private busy = false;
  private retried = false;
  constructor(private readonly file: string, private readonly io?: ReadIO) {
    if (file === '') return;
    this.load();
  }
  private load(): void {
    try { if (fs.statSync(this.file).size > MAX_FILE_BYTES) { console.warn('PLUGIN_UNINSTALL_RECORDS_IGNORED'); this.busy = false; return; } } catch { /* missing: nothing pending */ }
    const r = readJsonDetailed(this.file, v => typeof v === 'object' && v !== null && (v as { version?: unknown }).version === 1 && typeof (v as { runs?: unknown }).runs === 'object', this.io);
    this.busy = r.status === 'busy';
    if (r.status !== 'ok') return;
    let dropped = 0;
    for (const [id, v] of Object.entries((r.value as { runs: Record<string, unknown> }).runs ?? {})) {
      if (this.runs.size < MAX_RUNS && isPluginId(id) && isRun(v)) { const { name, version, colorClass, icon, next, error } = v; this.runs.set(id, { name, version, colorClass, icon, next, ...(error !== undefined ? { error } : {}) }); } else dropped++;
    }
    if (dropped > 0) console.warn('PLUGIN_UNINSTALL_RECORD_DROPPED', dropped); // a record that is not one of ours or names no valid plugin id is ignored
  }
  /** A busy read is tried once more at the first question; a write tries again and refuses while the file is still locked (the records in it would be lost). */
  private settle(forWrite: boolean): void {
    if (!this.busy || (this.retried && !forWrite)) return;
    this.retried = true;
    this.load();
    if (this.busy && forWrite) throw coded('unavailable', 'the uninstall records are locked');
  }
  has(id: string): boolean { this.settle(false); return this.runs.has(id); }
  get(id: string): PendingRun | undefined { this.settle(false); return this.runs.get(id); }
  ids(): string[] { this.settle(false); return [...this.runs.keys()]; }
  set(id: string, r: PendingRun): void { this.settle(true); const was = this.runs.get(id); this.runs.set(id, r); try { this.save(); } catch (e) { if (was) this.runs.set(id, was); else this.runs.delete(id); throw e; } }
  delete(id: string): void { this.settle(true); const was = this.runs.get(id); if (!was) return; this.runs.delete(id); try { this.save(); } catch (e) { this.runs.set(id, was); throw e; } }
  private save(): void {
    if (this.file === '') return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileAtomic(this.file, JSON.stringify({ version: 1, runs: Object.fromEntries(this.runs) }));
  }
}

export class Uninstaller {
  private flight = new Map<string, Promise<UninstallState>>();
  private last = new Map<string, UninstallState>();
  private fns: (() => void)[] = [];

  constructor(private readonly d: UninstallDeps, private readonly pending: PendingUninstalls = new PendingUninstalls('')) {}

  /** A run for the plugin was started and has not finished (a failed one waits for a retry, also after a restart). */
  has(id: string): boolean { return this.record(id) !== undefined; }

  /**
   * The record of an unfinished run. A record whose id is registered with a directory that is not removable (a bundled or fixture plugin: the registry
   * skips the installed root only) is not a run of ours: it is dropped, so it can neither list a row nor delete anything.
   */
  private record(id: string): PendingRun | undefined {
    const r = this.pending.get(id);
    if (!r) return undefined;
    const info = this.d.info(id);
    if ((info && !this.d.removable(info.dir)) || (!info && this.d.bundled(id))) { try { this.pending.delete(id); } catch { /* the record is ignored while it names a non-removable plugin */ } this.last.delete(id); return undefined; }
    return r;
  }

  /** `fn` runs after every state of a run, once the record is up to date (the Plugins page follows it). */
  onChange(fn: () => void): void { this.fns.push(fn); }

  /** The unfinished runs as rows: they stay listed with their last state although the plugin is no longer registered. */
  tombstones(): Tombstone[] {
    return this.pending.ids().flatMap(id => {
      const r = this.record(id);
      return r ? [{ id, name: r.name, version: r.version, colorClass: r.colorClass, icon: r.icon, state: this.last.get(id) ?? { id, phase: 'failed' as const, step: r.next, label: STEP_LABELS[r.next - 1], error: r.error ?? RESTART_ERROR } }] : [];
    });
  }

  /**
   * Runs (or resumes) the uninstall. Throws `not_found` for an unknown plugin and `not_permitted` for a directory that is not removable (nothing
   * is touched). A failing step does not throw: it answers `{phase:'failed', step}` and the next call resumes there.
   */
  run(id: string): Promise<UninstallState> {
    const f = this.flight.get(id);
    if (f) return f;
    const p = this.go(id).finally(() => { this.flight.delete(id); });
    this.flight.set(id, p);
    return p;
  }

  private async go(id: string): Promise<UninstallState> {
    let pr = this.record(id);
    const info = this.d.info(id);
    if (!info && this.d.bundled(id)) {
      if (this.pending.has(id)) { try { this.pending.delete(id); } catch { /* ignored while it names a bundled plugin */ } }
      throw coded('not_permitted', 'plugin is not removable');
    }
    if (info && (!this.d.removable(info.dir) || path.resolve(info.dir) !== path.resolve(this.d.pluginDir(id)))) {
      if (this.pending.has(id)) { try { this.pending.delete(id); } catch { /* ignored while it names a non-removable plugin */ } }
      throw coded('not_permitted', 'plugin is not removable');
    }
    if (!pr) {
      if (!info) throw coded('not_found', 'plugin');
      pr = { name: info.name, version: info.version, colorClass: info.colorClass, icon: info.icon, next: 1 };
      this.pending.set(id, pr); // before step 1: from here on the plugin is never loaded again until it is gone
    }
    const emit = (phase: UninstallState['phase'], step: Step, error?: string): UninstallState => {
      const s: UninstallState = { id, phase, step, label: STEP_LABELS[step - 1], ...(error !== undefined ? { error } : {}) };
      if (phase === 'done') this.last.delete(id); else this.last.set(id, s);
      try { this.d.onState(s); } catch { /* a listener must not stop the run */ }
      for (const fn of [...this.fns]) { try { fn(); } catch { /* idem */ } }
      return s;
    };
    // A registered plugin is live: whatever the record says, it is stopped, torn down and revoked first (every step is idempotent).
    if (info && pr.next > 1) pr = { ...pr, next: 1 };
    for (let step = pr.next; step <= 4; step = (step + 1) as Step) {
      emit('running', step);
      try { await this.runStep(step, id, pr); }
      catch (e) {
        const error = `Uninstall failed: ${STEP_FAILED[step - 1]}${IN_USE.has(codeOf(e)) ? ' (a file is in use)' : ''}. ${pr.name} is still installed and stopped.`;
        console.warn('PLUGIN_UNINSTALL_FAILED', step, codeOf(e));
        try { this.pending.set(id, { ...pr, next: step, error }); } catch { /* the earlier record still names the step to resume from */ }
        return emit('failed', step, error);
      }
      if (step < 4) { const { error: _stale, ...rest } = pr; try { this.pending.set(id, { ...rest, next: (step + 1) as Step }); pr = { ...rest, next: (step + 1) as Step }; } catch { /* a step is idempotent: a resume repeats it */ } }
    }
    try { this.pending.delete(id); }
    catch { return emit('failed', 4, RESTART_ERROR); } // the record stays: the next start must not load it
    return emit('done', 4);
  }

  private async runStep(step: Step, id: string, _pr: PendingRun): Promise<void> {
    const d = this.d;
    switch (step) {
      case 1:
        d.closePopout(id);
        await d.unregister(id);
        d.forgetClipboardSubs(id);
        return;
      case 2:
        d.forgetStorage(id);
        d.disposeStorage(id);
        await d.removeDatabase?.(id); // before the data dir: the store is closed and the file goes through the delete record (EBUSY: step 2 fails, the retry resumes here)
        d.removeDataDir(id);
        await d.clearPartition(id);
        // cynod's cached ESI answers of the plugin. Best effort: cynod may be down or have no cache; `esi.keepPartitions` at the next start
        // drops the partition of a plugin that is no longer registered, so the step never fails on it.
        try { await d.forgetEsi(id); } catch (e) { console.warn('PLUGIN_UNINSTALL_ESI_FORGET_FAILED', esiErrorCode(e)); }
        return;
      case 3:
        d.forgetTile(id); d.clearTexts(id); d.forgetLostSettings(id); d.dropNotifications(id); d.forgetPrefs(id); d.forgetAi(id); await d.revokeGrant(id); d.forgetIssuedKeys(id); d.dropClipboardFlag(id); d.forgetPopout(id);
        d.flushStores();
        return;
      case 4:
        // The path is built from the id and the installed root, never from a record, and is checked again right before the delete. One that is gone is done.
        { const dir = d.pluginDir(id);
          if (fs.existsSync(dir) || isLink(dir)) {
            if (!d.removable(dir)) throw coded('not_permitted', 'plugin is not removable');
            d.removeFiles(dir);
          } }
        await d.afterRemove?.(id);
        return;
    }
  }
}

const isLink = (p: string): boolean => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };

/** `<userData>/plugins/<id>/` for a valid plugin id, else undefined (an id is checked again before a path is built from it). */
export function dataDirOf(userData: string, id: string): string | undefined {
  if (!isPluginId(id)) return undefined;
  const dir = path.join(userData, 'plugins', id);
  return path.dirname(dir) === path.join(userData, 'plugins') && path.basename(dir) === id ? dir : undefined;
}

/**
 * Removes the plugin's data directory: a real directory directly under `<userData>/plugins/` (checked by realpath like the plugin directory), never
 * `installed`. A link at that path is unlinked, never followed. A missing directory is done.
 */
export function removeDataDir(userData: string, id: string): void {
  const dir = dataDirOf(userData, id);
  if (!dir) throw coded('bad_params', 'invalid plugin id');
  let link: boolean;
  try { link = fs.lstatSync(dir).isSymbolicLink(); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; throw e; }
  if (!link && !isRemovable(dir, path.join(userData, 'plugins'))) throw coded('not_permitted', 'data directory is not removable');
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

/** Removes an installed plugin's directory recursively; a link inside is removed, never followed. The caller checked `isRemovable`. */
export function removePluginFiles(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

/** Test builds only: called before a step's work (`id`, step number); a throw there fails that step like the real call would. Only step 2 (the storage) is wired today. */
export type UninstallFault = (id: string, step: 1 | 2 | 3 | 4) => void;

/**
 * The fault seam of a test build. With `testBuild` false the deps come back unchanged and `fault` is never reachable (the product passes
 * `TEST_BUILD ? o.uninstallFault : undefined, TEST_BUILD`). Step 2 is the storage: the fault runs before its data directory is removed.
 */
export function withFault(d: UninstallDeps, fault: UninstallFault | undefined, testBuild: boolean): UninstallDeps {
  if (!testBuild || !fault) return d;
  return { ...d, forgetStorage: id => { fault(id, 2); d.forgetStorage(id); } };
}

/** The live stores an uninstall reaches (each is the real object in the product; the self-test hands real ones over a temp profile). */
export type UninstallStores = {
  userData: string;
  registry: { remove(id: string): Promise<void>; manifestOf(id: string): Readonly<{ name: string; version: string }> | undefined; dirOf(id: string): string | undefined };
  removable: (dir: string) => boolean;
  bundled: (id: string) => boolean;
  /** `<installed root>/<id>`. */
  pluginDir: (id: string) => string;
  popouts: { close(id: string): void };
  windowState: { setPopout(id: string, s: null): void; flush(): boolean };
  clipboard: { forget(id: string): void; dropPlugin(id: string): void };
  tiles: { forget(id: string): void; flush(): boolean };
  contributions: { clearTexts(id: string): void; forgetLost(id: string): void };
  notifications: { dropFor(id: string): void };
  prefs: { forget(id: string): void };
  /** The AI service: the plugin's policy, usage rows and open streams. */
  ai: { forgetPlugin(id: string): void };
  grants: { revoke(id: string): { saved: boolean } };
  /** The tile colour class and the icon of a registered plugin (what its row shows). */
  describe: (id: string) => { colorClass: string; icon: string };
  issuedKeys: { forget(id: string): void; flush(): boolean };
  storage: { forget(userData: string, id: string): void; dispose(userData: string, id: string): void };
  clearPartition: (id: string) => Promise<void>;
  /** The owner-delete layer's file delete of the plugin's database. */
  removeDatabase?: (id: string) => Promise<void>;
  /** cynod's ESI cache (`esiforget.ts`). */
  esi: { forget(id: string): Promise<unknown> };
  onState: (s: UninstallState) => void;
  /** UninstallDeps.afterRemove: the install record goes once the files are gone. */
  afterRemove?: (id: string) => void | Promise<void>;
};

/** The calls on the live stores. */
export function storeDeps(s: UninstallStores): UninstallDeps {
  return {
    info: id => { const m = s.registry.manifestOf(id), dir = s.registry.dirOf(id); return m && dir !== undefined ? { name: m.name, version: m.version, ...s.describe(id), dir } : undefined; },
    removable: s.removable,
    bundled: s.bundled,
    pluginDir: s.pluginDir,
    closePopout: id => s.popouts.close(id),
    unregister: id => s.registry.remove(id),
    forgetClipboardSubs: id => s.clipboard.forget(id),
    forgetStorage: id => s.storage.forget(s.userData, id),
    disposeStorage: id => s.storage.dispose(s.userData, id),
    ...(s.removeDatabase ? { removeDatabase: s.removeDatabase } : {}),
    removeDataDir: id => removeDataDir(s.userData, id),
    clearPartition: s.clearPartition,
    forgetEsi: id => s.esi.forget(id),
    forgetTile: id => s.tiles.forget(id),
    clearTexts: id => s.contributions.clearTexts(id),
    forgetLostSettings: id => s.contributions.forgetLost(id),
    dropNotifications: id => s.notifications.dropFor(id),
    forgetPrefs: id => s.prefs.forget(id),
    forgetAi: id => s.ai.forgetPlugin(id),
    revokeGrant: async id => { if (!(await forgetGrant(s.grants, id)).saved) throw coded('unavailable', 'grants could not be saved'); }, // in the plugin's grant queue
    forgetIssuedKeys: id => s.issuedKeys.forget(id),
    dropClipboardFlag: id => s.clipboard.dropPlugin(id),
    forgetPopout: id => s.windowState.setPopout(id, null),
    flushStores: () => { const ok = [s.tiles.flush(), s.issuedKeys.flush(), s.windowState.flush()]; if (ok.includes(false)) throw coded('unavailable', 'a store could not be saved'); },
    removeFiles: removePluginFiles,
    onState: s.onState,
    ...(s.afterRemove ? { afterRemove: s.afterRemove } : {}),
  };
}
