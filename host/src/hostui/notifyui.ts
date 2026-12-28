// The host UI side of notifications and status items: the `notify.*` and `status.*` calls, the events that keep the bell and the top bar
// current, and the rows of the top bar's status area (host rows beside the plugins' own items). No notification text and no
// plugin id or name is logged here.
import { coded } from '../errors';
import { REAUTH_ROW_ID, hostStatus, type EsiFailing } from '../hostnotices';
import type { Contributions } from '../contributions';
import type { NotificationCenter } from '../notify';
import type { PluginPrefs } from '../pluginprefs';
import type { PluginRegistry } from '../loader';
import type { VaultState } from '../vaultservice';
import type { NotificationItem, StatusRow } from '../../shared/hostui';
import { paletteClass } from '../appearance';
import type { HostUiServer } from './server';

const CHANGE_DEBOUNCE_MS = 50;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export type StatusDeps = {
  registry: Pick<PluginRegistry, 'list' | 'manifestOf' | 'state' | 'onState'>;
  contributions: Pick<Contributions, 'status' | 'invoke' | 'onStatus'>;
  /** The inputs of the host rows. `watching` returns display names. */
  esiPaused: () => number;
  /** The host's own ESI reads that fail now (absent: none). */
  esiFailing?: () => EsiFailing;
  vault: () => VaultState;
  sidecarDown: () => boolean;
  watching: () => string[];
  /** A sign-in round holds the clipboard (the strip reads "Clipboard paused"). */
  clipboardPaused?: () => boolean;
  /** How many characters wait to sign in again (the `vault.reauth` row). */
  reauth?: () => number;
  /** A click on the `vault.reauth` row: the main window opens the re-authorisation dialog. */
  openReauth?: () => void;
  /** Whether the plugin is running now (not off, starting, crashed, stopped or suspended): only a running plugin's items are shown. */
  running: (pluginId: string) => boolean;
  log?: (s: string) => void;
};

/** The rows of `.st`: the host's own first, then the plugins' status items (a plugin that is switched off has none). */
export class StatusModel {
  private fns: (() => void)[] = [];
  private timer: NodeJS.Timeout | undefined;
  private sig: string | undefined;
  private readonly commands = new Map<string, { pluginId: string; command: string }>(); // row id -> the command a click runs

  constructor(private readonly d: StatusDeps) {
    d.contributions.onStatus(() => this.changed());
    d.registry.onState(() => this.changed());
  }

  rows(): StatusRow[] {
    const out: StatusRow[] = hostStatus({
      esiPaused: this.d.esiPaused(), ...(this.d.esiFailing ? { esiFailing: this.d.esiFailing() } : {}), vault: this.d.vault(), sidecarDown: this.d.sidecarDown(), watching: this.d.watching(), reauth: this.d.reauth?.() ?? 0, clipboardPaused: this.d.clipboardPaused?.() ?? false,
    });
    this.commands.clear();
    for (const { id: pluginId } of this.d.registry.list()) {
      const m = this.d.registry.manifestOf(pluginId);
      if (!m || !this.d.running(pluginId)) continue; // a plugin that is off, crashed, stopped or suspended shows no stale row
      let items: ReturnType<StatusDeps['contributions']['status']>;
      try { items = this.d.contributions.status(pluginId); } catch { continue; }
      // The manifest's order of statusItems, not the order the plugin set them in.
      for (const decl of m.contributes.statusItems ?? []) {
        const v = items[decl.id];
        if (!v) continue;
        const id = `p:${pluginId}:${decl.id}`;
        if (v.command !== undefined) this.commands.set(id, { pluginId, command: v.command });
        out.push({
          id, text: v.text, tone: 'ok', pluginId, colorClass: paletteClass(m),
          ...(v.tooltip !== undefined ? { tooltip: v.tooltip } : {}), ...(v.command !== undefined ? { clickable: true } : {}),
        });
      }
    }
    return out;
  }

  /** `fn` runs after a change of the rows, at most once per 50 ms. */
  onChange(fn: () => void): void { this.fns.push(fn); }

  /** Announces that an input moved (a pause began or ended, the vault, the sidecar, the clipboard indicator, a plugin's item). */
  changed(): void {
    if (this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const sig = JSON.stringify(this.rows());
      if (sig === this.sig) return;
      this.sig = sig;
      for (const fn of [...this.fns]) { try { fn(); } catch { /* a listener must not stop the others */ } }
    }, CHANGE_DEBOUNCE_MS);
    this.timer.unref();
  }

  /** A click on a plugin row that has a command. */
  run(id: string): void {
    if (id === REAUTH_ROW_ID) { // a host row with an action
      if (!this.rows().some(r => r.id === id) || !this.d.openReauth) throw coded('not_found', 'status item');
      this.d.openReauth();
      return;
    }
    this.rows(); // the command map is built from the rows as they are now
    const c = this.commands.get(id);
    if (!c) throw coded('not_found', 'status item');
    this.d.contributions.invoke(c.pluginId, c.command).catch(e => this.d.log?.(`status.run failed: ${String((e as { code?: unknown })?.code ?? 'error')}`));
  }
}

export type NotifyDeps = {
  center: NotificationCenter;
  prefs: Pick<PluginPrefs, 'setMuted'>;
  registry: Pick<PluginRegistry, 'state'>;
  status: StatusModel;
  /** Shows what a notification is about (the plugin's view, or the main window for a host notice) and tells the plugin. */
  open: (n: NotificationItem) => void;
};

const pickId = (p: unknown, max = 64): string => {
  const id = isObj(p) ? p.id : undefined;
  if (typeof id !== 'string' || id.length === 0 || id.length > max) throw coded('bad_params', 'id');
  return id;
};

/** Registers `notify.*` and `status.*` and pushes `notify.added`, `notify.changed` and `status.changed` to the main window's page. */
export function registerNotify(server: HostUiServer, d: NotifyDeps): void {
  server.register('notify.list', () => d.center.list());
  server.register('notify.markRead', () => d.center.markAllRead());
  server.register('notify.open', p => {
    const n = d.center.open(pickId(p));
    if (!n) throw coded('not_found', 'notification');
    d.open(n);
  });
  server.register('notify.mute', p => {
    const id = isObj(p) ? p.pluginId : undefined;
    const on = isObj(p) ? p.on : undefined;
    if (typeof id !== 'string' || id.length === 0 || id.length > 256) throw coded('bad_params', 'pluginId');
    if (typeof on !== 'boolean') throw coded('bad_params', 'on');
    if (d.registry.state(id) === undefined) throw coded('not_found', 'plugin');
    d.prefs.setMuted(id, on);
  });
  server.register('status.list', () => d.status.rows());
  server.register('status.run', p => d.status.run(pickId(p, 512)));

  d.center.onAdded(n => server.emit('notify.added', n, 'main'));
  d.center.onChanged(() => server.emit('notify.changed', d.center.list(), 'main'));
  d.status.onChange(() => server.emit('status.changed', d.status.rows(), 'main'));
}
