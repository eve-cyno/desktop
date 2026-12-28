// The host UI side of Settings > Privacy: `privacy.*` and `clipboard.setWatch`. Every call answers the main window only and builds its
// arguments from picked, type-checked fields. Character names appear only in the rows built for that page; no name, id or kind reaches a log line.
import { coded } from '../errors';
import { isRevokeKind } from '../grants';
import { fromKeys, optionalKeys, optionalOf } from '../optional';
import type { OptionalSet } from '../optional';
import type { GrantRecord, RevokeKind } from '../grants';
import type { ManifestV1 } from '../manifest';
import { privacyPlugin } from '../privacy';
import type { HostCalls, PrivacyPlugin, WindowId } from '../../shared/hostui';
import { mainOnly } from './characters';
import type { CallMeta, HostUiServer } from './server';

export type PrivacyUiDeps = {
  registry: {
    list(): { id: string }[];
    manifestOf(id: string): Readonly<ManifestV1> | undefined;
    /** `opts.deleteOwn`: the box "Also delete my own data" of a Characters revoke (read by privacy.revoke). */
    revoke(id: string, kind: RevokeKind, opts?: { deleteOwn?: boolean }): Promise<void>;
    allow(id: string, kinds: RevokeKind[]): Promise<'granted' | 'kept'>;
    /**
     * Optional permissions: switch one optional item on (the permission prompt asks first; 'kept' is a No) or off (no question; the item leaves the grant and the call
     * settles once that is saved, or throws). `by` (required) is who asked, passed on to grants.allowOptional: this page's switch passes the literal 'user' (the prompt
     * reads as the user's request, not as the plugin asking), and the permissions.request handler passes the literal 'plugin'. It is never read from a page's or a
     * plugin's params.
     */
    allowOptional(id: string, items: OptionalSet, by: 'user' | 'plugin'): Promise<'granted' | 'kept'>;
    declineOptional(id: string, items: OptionalSet): Promise<void>;
    /** Asks again about a denied version (the Edit link for a not-granted row). */
    reconsider(id: string): Promise<void>;
    onState(fn: (id: string) => void): void;
    onDropped(fn: (id: string) => void): void;
  };
  grants: { get(id: string): GrantRecord | undefined; onChange(fn: () => void): void };
  clipboard: { isEnabled(id: string): boolean; setEnabled(id: string, on: boolean): void; paused(): boolean; onWatchingChange(fn: () => void): void };
  /** The open permission questions (the queue): one for the plugin already open is brought to the front instead of asked again. */
  prompts?: { has(id: string): boolean; front(id: string): void };
  /** The home order of the plugins (ids) and a hook for when it moves; the page lists the plugins in it. Absent: the registry's own order. */
  order?: { ids(): string[]; onChange(fn: () => void): void };
  /** Whether a plugin is built-in by the host's own rule; absent: none is. */
  builtIn?: (id: string) => boolean;
  /** The registry's first-party verdict (the install record, firstpartyallow.ts; the Chat logs row only); absent: none is exempt. */
  firstPartyExempt?: (id: string) => boolean;
  /** The palette class of a plugin's tile colour. */
  colorClass: (m: Readonly<ManifestV1>) => string;
  /** The signed-in characters (vault). Names stay in this module's rows. */
  characters: () => { id: number; name: string }[];
  /** The user's order of the characters; a selected grant lists its characters in it. */
  characterOrder?: () => readonly number[];
  onCharacters: (fn: () => void) => void;
  /** A plugin's database size and quota, or undefined when it has none: file sizes only, the plugin is not started for it. */
  database?: (id: string) => { usedBytes: number; quotaMB: number } | undefined;
  /** Logs a line (codes only). */
  log?: (s: string) => void;
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const bad = (m: string) => coded('bad_params', m);

/** Registers the Privacy calls; pushes `privacy.changed` when what the page shows changed. */
export function registerPrivacyUi(server: HostUiServer, d: PrivacyUiDeps): void {
  const reg = <M extends keyof HostCalls>(m: M, fn: (p: HostCalls[M]['params'], from: WindowId, meta: CallMeta) => HostCalls[M]['result'] | Promise<HostCalls[M]['result']>): void =>
    server.register(m, (p, from, _wc, meta) => fn(p, from, meta));
  // Allow and Edit open the permission prompt; revoking needs no gesture. Turning the clipboard watch on needs one too; off needs none.
  const gesture = (meta: CallMeta, what: string): void => { if (!meta.gesture) throw coded('not_permitted', `${what} needs a user gesture`); };
  const log = d.log ?? (() => {});

  // The plugins in home order (the ones the order does not name follow, in the registry's order).
  const ordered = (): string[] => {
    const all = d.registry.list().map(e => e.id);
    const order = d.order?.ids() ?? [];
    const known = new Set(all);
    const first = order.filter(id => known.has(id));
    return [...first, ...all.filter(id => !first.includes(id))];
  };
  const view = (): PrivacyPlugin[] => {
    const chars = d.characters();
    const byId = new Map(chars.map(c => [c.id, c.name] as const));
    return ordered().flatMap(id => {
      const m = d.registry.manifestOf(id);
      if (!m) return [];
      return [privacyPlugin({
        id, name: m.name, colorClass: d.colorClass(m), manifest: m, record: d.grants.get(id), builtIn: d.builtIn?.(id) === true, firstPartyExempt: d.firstPartyExempt?.(id) === true,
        characterName: n => byId.get(n), ...(d.characterOrder ? { characterOrder: d.characterOrder() } : {}), characterCount: chars.length, clipboard: { enabled: d.clipboard.isEnabled(id), paused: d.clipboard.paused() },
        ...(d.database ? (() => { const u = d.database(id); return u ? { database: u } : {}; })() : {}),
        pluginName: pid => d.registry.manifestOf(pid)?.name, // a Services row names its providers
      })];
    });
  };
  const known = (id: unknown): string => {
    if (typeof id !== 'string' || id === '') throw bad('pluginId');
    if (!d.registry.manifestOf(id)) throw coded('not_found', 'plugin');
    return id;
  };
  // A permission question already open for the plugin comes to the front instead of a second one being queued.
  const asked = (id: string): boolean => { if (!d.prompts?.has(id)) return false; d.prompts.front(id); return true; };
  const later = (what: string, p: Promise<unknown>): void => { p.catch(e => log(`${what} failed: ${String((e as { code?: unknown })?.code ?? 'error')}`)); };

  reg('privacy.list', (_p, from) => { mainOnly(from); return view(); });
  reg('privacy.revoke', async (p, from) => {
    mainOnly(from);
    if (!isObj(p)) throw bad('params');
    if (!isRevokeKind(p.kind)) throw bad('kind');
    const id = known(p.pluginId);
    // "Also delete my own data" (omitted: off). Off deletes the plugin's owned rows on a Characters revoke; on deletes its database file.
    if (p.deleteOwn !== undefined && typeof p.deleteOwn !== 'boolean') throw bad('deleteOwn');
    // `bad_params` for a kind the manifest does not declare; a failed wipe leaves the grant as it was, and so does a change the permissions file
    // cannot keep (`unavailable`, with a host notice): the rows the page draws then still say granted
    await d.registry.revoke(id, p.kind, { deleteOwn: p.deleteOwn === true });
  });
  reg('privacy.allow', (p, from, meta) => {
    mainOnly(from);
    gesture(meta, 'Allowing');
    if (!isObj(p)) throw bad('params');
    if (!Array.isArray(p.kinds) || p.kinds.length === 0 || !p.kinds.every(isRevokeKind)) throw bad('kinds');
    const id = known(p.pluginId);
    const kinds = [...new Set(p.kinds as RevokeKind[])];
    if (asked(id)) return;
    // The question waits for the user. The rows follow `privacy.changed`, and an answer of No sends the same rows again so the page sees it ended.
    later('privacy.allow', d.registry.allow(id, kinds).finally(announce));
  });
  reg('privacy.setOptional', async (p, from, meta) => {
    mainOnly(from);
    if (!isObj(p)) throw bad('params');
    if (typeof p.on !== 'boolean') throw bad('on');
    // Switching an item on opens the permission prompt, so it needs a user gesture; switching it off asks nothing and needs none.
    if (p.on) gesture(meta, 'Allowing');
    const id = known(p.pluginId);
    // Only an item of the manifest's optional set, written as the host keeps it (the page supplies no other).
    if (typeof p.key !== 'string' || !optionalKeys(optionalOf(d.registry.manifestOf(id)!)).includes(p.key)) throw bad('key');
    const items = fromKeys([p.key]);
    if (p.on) {
      if (asked(id)) return;
      // The question waits for the user; the rows follow `privacy.changed`, and a No sends them again so the page sees it ended.
      later('privacy.setOptional', d.registry.allowOptional(id, items, 'user').finally(announce)); // the switch is the user's own ask (a literal, never from `p`)
      return;
    }
    await d.registry.declineOptional(id, items); // a store that cannot keep it refuses here (`unavailable`): the switch must not read off then
    announce();
  });
  reg('privacy.edit', (p, from, meta) => {
    mainOnly(from);
    gesture(meta, 'Reviewing permissions');
    if (!isObj(p)) throw bad('params');
    const id = known(p.pluginId);
    const rows = view().find(v => v.id === id)?.rows ?? [];
    const revoked = rows.filter(r => r.state === 'revoked').map(r => r.kind).filter(isRevokeKind);
    const denied = rows.some(r => r.state === 'not_granted');
    if (asked(id)) return;
    later('privacy.edit', (async () => {
      if (revoked.length > 0 && (await d.registry.allow(id, revoked)) === 'kept') return; // a No stops the walk
      if (denied) await d.registry.reconsider(id);
    })().finally(announce));
  });
  reg('clipboard.setWatch', (p, from, meta) => {
    mainOnly(from);
    if (!isObj(p)) throw bad('params');
    if (typeof p.on !== 'boolean') throw bad('on');
    if (p.on) gesture(meta, 'Watching the clipboard'); // the plugin then reads what the user copies
    const id = known(p.pluginId);
    if ((d.grants.get(id)?.granted.clipboard.length ?? 0) === 0) throw coded('not_permitted', 'the plugin has no clipboard grant');
    d.clipboard.setEnabled(id, p.on);
    push(); // a plugin that is not subscribed fires no watch change, but the row's switch moved
  });

  let last = JSON.stringify(view());
  /** Sends the rows even when they did not change (the end of a question the user answered No). */
  const announce = (): void => { const v = view(); last = JSON.stringify(v); server.emit('privacy.changed', v, 'main'); };
  const push = (): void => { const v = view(), now = JSON.stringify(v); if (now !== last) { last = now; server.emit('privacy.changed', v, 'main'); } };
  d.grants.onChange(push);
  d.clipboard.onWatchingChange(push);
  d.registry.onState(push);
  d.registry.onDropped(() => queueMicrotask(push)); // after the entry is gone
  d.onCharacters(push);
  d.order?.onChange(push);
}
