// The host UI side of characters: `characters.*`, `groups.*`, `vault.*` and `round.*`, and the events that keep the pages current.
// Every handler builds its arguments from picked, type-checked fields (`bad_params` otherwise). The calls answer the main window and the
// overview window only: a pop-out or a toast page gets `not_permitted` (the view carries character names). No name or id is logged.
import { coded } from '../errors';
import { scopeLabel } from '../permtext';
import type { CharactersModel } from '../characters/model';
import type { RoundController, RoundState } from '../characters/rounds';
import type { GroupsStore } from '../groups';
import { BUNDLES } from '../vaultservice';
import type { VaultService } from '../vaultservice';
import type { CharactersView, HostCalls, OnboardingPlugin, WindowId } from '../../shared/hostui';
import type { CallMeta, HostUiServer } from './server';

/** The overview window's id. */
export const OVERVIEW_WINDOW: WindowId = 'view:characters';
const MAX_ID = 64;
const MAX_ORDER = 1024; // as many characters as a group may hold

export type CharactersDeps = {
  model: Pick<CharactersModel, 'view' | 'setMode' | 'focus' | 'collapse' | 'refresh' | 'has' | 'reorder' | 'pruneOrder'>;
  vault: Pick<VaultService, 'characters' | 'remove' | 'suggestions' | 'retry' | 'setAside' | 'setBundle' | 'addScopeIds' | 'optionalLacking'>;
  /** The removal goes through the owner-delete layer (the character's rows leave every plugin database, the selections are pruned). Absent: the vault alone. */
  ownerDeletes?: { removeCharacter(characterId: number): Promise<void>; /** After "Start empty" the plugins' rows of characters the vault no longer holds go (a trusted list only). */ sweepAfterSetAside(): Promise<void> };
  groups: Pick<GroupsStore, 'create' | 'rename' | 'remove' | 'moveMember' | 'prune'>;
  rounds: Pick<RoundController, 'startAdd' | 'startReauth' | 'skipStopped' | 'skip' | 'reopen' | 'cancel' | 'currentView'>;
  /** The overview's own window: open or focus it, send it back to the main window, bring it forward when open (false: it is not). */
  view?: { open(): void; back(): void; focus(): boolean };
  /** Brings the main window forward (the wizard and the re-authorisation dialog live there); the overview window asks for it when it starts a round. */
  showMain?: () => void;
  /** "Add characters" from the overview window: the main window opens the wizard. */
  addCharacters?: () => void;
  /** The wizard dialog opened or closed in the main window: the host hides the plugin overlays meanwhile. */
  wizard?: { setOpen(open: boolean): void; /** The page's first ask: a request that came before it was up (once). */ pending(): { mode: 'add' | 'reauth'; characterId?: number; by?: string } | null };
  /** A re-authorisation asked for from the overview window: the main window opens the dialog and starts it (the dialog owns the round). */
  reauthInMain?: (characterId?: number) => void;
  /**
   * The plugin whose characters.open asked to re-authorise this character, as the host recorded it (main.ts openCharacters,
   * characters/reauthasks.ts); `ask` is the number of that ask, which the dialog got with `wizard.open` and sends back. A `byPlugin` round adds that
   * plugin's per-character scopes. The page never names the plugin of a `byPlugin` round; it only picks one of the host's records.
   */
  reauthAsker?: (characterId: number, ask: number | undefined) => string | undefined;
  /** A plugin's display name (the dialog's Adds note). */
  pluginName?: (id: string) => string;
  /** The first-run wizard: whether it opens, the plugin rows, the switch and the end. */
  onboarding?: { state(): Promise<boolean>; plugins(): OnboardingPlugin[]; setPlugin(id: string, on: boolean): void; finish(skipped: boolean, later?: boolean): void };
  /** The About page: the app version, and the browser opening the project's Discord invite (a fixed address; the page supplies none). */
  about?: { version: string; openDiscord(): void };
  log?: (s: string) => void;
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const body = (p: unknown): Record<string, unknown> => { if (!isObj(p)) throw coded('bad_params', 'params'); return p; };
const pickId = (p: unknown, key = 'characterId'): number => {
  const n = body(p)[key];
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n <= 0) throw coded('bad_params', key);
  return n;
};
const pickStr = (p: unknown, key: string, max = MAX_ID): string => {
  const s = body(p)[key];
  if (typeof s !== 'string' || s.length === 0 || s.length > max) throw coded('bad_params', key);
  return s;
};
const pickBool = (p: unknown, key: string): boolean => {
  const b = body(p)[key];
  if (typeof b !== 'boolean') throw coded('bad_params', key);
  return b;
};
const pickOne = <T extends string>(p: unknown, key: string, allowed: readonly T[]): T => {
  const s = body(p)[key];
  if (typeof s !== 'string' || !(allowed as readonly string[]).includes(s)) throw coded('bad_params', key);
  return s as T;
};
const allowed = (from: WindowId): void => { if (from !== 'main' && from !== OVERVIEW_WINDOW) throw coded('not_permitted', 'not a characters page'); };
/** The main window only (the Settings page and the wizard live there); any other host page gets `not_permitted`. */
export const mainOnly = (from: WindowId): void => { if (from !== 'main') throw coded('not_permitted', 'main window only'); };

/** Sends `characters.changed` / `round.state` to the main window and the overview window only. */
export function emitToCharacterPages<E extends 'characters.changed' | 'round.state'>(
  server: Pick<HostUiServer, 'emit'>, event: E, data: E extends 'characters.changed' ? CharactersView : RoundState,
): void {
  server.emit(event, data as never, 'main');
  server.emit(event, data as never, OVERVIEW_WINDOW);
}

export function registerCharacters(server: HostUiServer, d: CharactersDeps): void {
  const reg = <M extends keyof HostCalls>(m: M, fn: (p: HostCalls[M]['params'], from: WindowId, meta: CallMeta) => HostCalls[M]['result'] | Promise<HostCalls[M]['result']>): void =>
    server.register(m, (p, from, _wc, meta) => { allowed(from); return fn(p, from, meta); });

  reg('characters.view', () => d.model.view());
  reg('characters.setMode', p => d.model.setMode(pickOne(p, 'mode', ['rows', 'cards'] as const)));
  reg('characters.focus', p => d.model.focus(pickId(p)));
  reg('characters.collapse', p => d.model.collapse(pickStr(p, 'groupId'), pickOne(p, 'where', ['chips', 'overview'] as const), pickBool(p, 'collapsed')));
  reg('characters.refresh', p => {
    const id = body(p).characterId;
    d.model.refresh(id === undefined ? undefined : pickId(p));
  });
  // The page's new order, every character group by group as it shows them. A list that is not one of distinct positive integers is
  // bad_params; an id the vault does not hold is not_found (the page's view was stale: it asks for the view again); characters it leaves out keep their order after it.
  reg('characters.reorder', p => {
    const ids = body(p).ids;
    if (!Array.isArray(ids) || ids.length > MAX_ORDER || !ids.every(n => typeof n === 'number' && Number.isSafeInteger(n) && n > 0) || new Set(ids).size !== ids.length) throw coded('bad_params', 'ids');
    if (!ids.every(id => d.model.has(id as number))) throw coded('not_found', 'character');
    d.model.reorder(ids as number[]);
    d.log?.('characters: reordered');
  });
  reg('characters.remove', async p => {
    const id = pickId(p);
    if (!d.model.has(id)) throw coded('not_found', 'character');
    await (d.ownerDeletes ? d.ownerDeletes.removeCharacter(id) : d.vault.remove(id));
    d.groups.prune(new Set(d.vault.characters().map(c => c.id))); // the vault's own event may not come (and does not in a test)
    d.model.pruneOrder(); // the same for the stored order
    d.log?.('characters: one removed');
  });
  reg('characters.suggestions', (_p, from) => { mainOnly(from); return d.vault.suggestions(); }); // names go to the wizard, which is the main window's

  reg('characters.popout', (_p, from) => { mainOnly(from); d.view?.open(); });
  reg('characters.back', (_p, from) => { if (from !== OVERVIEW_WINDOW) throw coded('not_permitted', 'overview window only'); d.view?.back(); });
  reg('characters.focusWindow', (_p, from) => { mainOnly(from); return d.view?.focus() ?? false; });
  reg('characters.add', () => { d.addCharacters?.(); });

  reg('groups.create', p => ({ id: d.groups.create(pickStr(p, 'name', 200)).id }));
  reg('groups.rename', p => d.groups.rename(pickStr(p, 'id'), pickStr(p, 'name', 200)));
  reg('groups.remove', p => d.groups.remove(pickStr(p, 'id')));
  reg('groups.move', p => {
    const id = pickId(p);
    const to = body(p).groupId;
    if (to !== null && (typeof to !== 'string' || to.length === 0 || to.length > MAX_ID)) throw coded('bad_params', 'groupId');
    if (!d.model.has(id)) throw coded('not_found', 'character');
    d.groups.moveMember(id, to); // one change, one write; an unknown group is not_found
  });

  reg('vault.retry', () => d.vault.retry());
  reg('vault.setAside', async () => {
    await d.vault.setAside();
    try { await d.ownerDeletes?.sweepAfterSetAside(); } catch { d.log?.('characters: sweep after set-aside failed'); } // the vault is already empty; a failed sweep stays owed or runs at the next trusted state
  });
  reg('vault.setBundle', p => d.vault.setBundle(pickOne(p, 'bundle', BUNDLES)));

  reg('round.start', (p, from) => {
    pickOne(p, 'kind', ['add'] as const);
    if (from !== 'main') d.showMain?.(); // the dialog is the main window's
    return d.rounds.startAdd();
  });
  reg('round.reauth', (p, from) => {
    const id = body(p).characterId;
    const one = id === undefined ? undefined : pickId(p);
    if (one !== undefined && !d.model.has(one)) throw coded('not_found', 'character');
    const resume = body(p).resume;
    if (resume !== undefined && typeof resume !== 'boolean') throw coded('bad_params', 'resume'); // before the overview window's branch: it checks too
    // A plugin's characters.open (the dialog passes it on): that character only, and not pinned as the user's own request
    const byPlugin = body(p).byPlugin;
    if (byPlugin !== undefined && (typeof byPlugin !== 'boolean' || one === undefined)) throw coded('bad_params', 'byPlugin');
    const ask = body(p).ask;
    if (ask !== undefined && (byPlugin !== true || typeof ask !== 'number' || !Number.isSafeInteger(ask) || ask < 1)) throw coded('bad_params', 'ask');
    // Settings > Characters' Turn on. The page names the plugin, never a scope: the host checks that the plugin holds a grant covering
    // the character (not_found) with per-character scopes its sign-in lacks (bad_params), computes them, and starts that character's round pinned.
    // Main window only: the line and its Turn on live on the main window's Settings page (the overview window has none).
    // `group` names the line (a plugin holding both groups has two); only that group's scopes are asked.
    const turnOn = body(p).turnOn;
    const group = body(p).group;
    if (group !== undefined && turnOn === undefined) throw coded('bad_params', 'group');
    if (turnOn !== undefined) {
      if (typeof turnOn !== 'string' || turnOn.length === 0 || turnOn.length > 256 || one === undefined || byPlugin !== undefined || resume !== undefined) throw coded('bad_params', 'turnOn');
      if (typeof group !== 'string' || group.length === 0 || group.length > MAX_ID) throw coded('bad_params', 'group');
      mainOnly(from);
      const lack = d.vault.optionalLacking(one, turnOn, { group });
      if (lack === null) throw coded('not_found', 'plugin');
      if (lack.length === 0) throw coded('bad_params', 'nothing to turn on');
      return d.rounds.startReauth(one, false, true, { scopes: lack, plugin: d.pluginName?.(turnOn) ?? turnOn, pluginId: turnOn });
    }
    if (from !== 'main' && d.reauthInMain) { d.reauthInMain(one); return null; }
    if (from !== 'main') d.showMain?.();
    if (byPlugin === true && one !== undefined) {
      // The plugin is the one the host recorded for this character's characters.open, never one the page names. Its read scopes only:
      // saving fittings is switched on by the user's Turn on alone.
      const asker = d.reauthAsker?.(one, ask as number | undefined);
      const lack = asker === undefined ? [] : d.vault.optionalLacking(one, asker, { reads: true }) ?? [];
      if (asker !== undefined && lack.length > 0) return d.rounds.startReauth(one, resume === true, false, { scopes: lack, plugin: d.pluginName?.(asker) ?? asker, pluginId: asker });
    }
    return d.rounds.startReauth(one, resume === true, byPlugin !== true);
  });
  reg('round.skip', p => d.rounds.skip(pickStr(p, 'roundId')));
  reg('round.skipStopped', (p, from) => {
    mainOnly(from);
    return d.rounds.skipStopped(pickBool(p, 'chain'), pickId(p)); // the stopped item is named: never "the head of the queue"

  });
  reg('round.reopen', p => d.rounds.reopen(pickStr(p, 'roundId')));
  reg('round.cancel', () => d.rounds.cancel());
  reg('round.current', () => d.rounds.currentView());
  reg('round.scopes', (_p, from) => { mainOnly(from); return [...new Set(d.vault.addScopeIds().map(scopeLabel))]; });
  reg('about.info', (_p, from) => { mainOnly(from); return { version: d.about?.version ?? '' }; });
  reg('about.open', (p, from) => { mainOnly(from); pickOne(p, 'what', ['discord'] as const); d.about?.openDiscord(); });
  reg('wizard.pending', (_p, from) => { mainOnly(from); return d.wizard?.pending() ?? null; });
  reg('wizard.state', (p, from) => { mainOnly(from); d.wizard?.setOpen(pickBool(p, 'open')); });
  reg('onboarding.state', async (_p, from) => { mainOnly(from); return { show: (await d.onboarding?.state()) ?? false }; });
  reg('onboarding.plugins', (_p, from) => { mainOnly(from); return d.onboarding?.plugins() ?? []; });
  reg('onboarding.setPlugin', (p, from, meta) => {
    mainOnly(from);
    const id = pickStr(p, 'id', 256), on = pickBool(p, 'on');
    // On is plugin.enable's effect (a standing grant then starts the plugin with no prompt), so it needs the user's gesture as plugin.enable does; off needs none
    if (on && !meta.gesture) throw coded('not_permitted', 'enabling a plugin needs a user gesture');
    d.onboarding?.setPlugin(id, on);
  });
  reg('onboarding.finish', (p, from) => { // `later`: the page gave up before the wizard showed: release the hold, do not mark the run done
    mainOnly(from);
    const skipped = pickBool(p, 'skipped');
    const later = body(p).later;
    if (later !== undefined && typeof later !== 'boolean') throw coded('bad_params', 'later');
    d.onboarding?.finish(skipped, later === true);
  });
}
