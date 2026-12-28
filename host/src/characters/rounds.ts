// The sign-in round as the dialog sees it: one round at a time, a re-authorisation chain that runs the queue, and the outcome of
// each round in words. Pure (no Electron): drives `VaultService`. The page gets a character name only in `RoundView.expect` (a character
// it already has from `characters.view`) and `RoundOutcome.name`. The log carries no name and no id.
import { coded } from '../errors';
import { scopeLabel } from '../permtext';
import { NO_PROGRESS_CODES } from '../vaultservice';
import type { QueueItem, Round, RoundResult, VaultCharacter, VaultService } from '../vaultservice';
import type { RoundOutcome, RoundView } from '../../shared/hostui';

export type RoundState = { round: RoundView | null; outcome?: RoundOutcome };

export type RoundDeps = {
  vault: Pick<VaultService, 'startAddRound' | 'startReauthFor' | 'startNextReauth' | 'skipPending' | 'skip' | 'cancelStart' | 'reopen' | 'queue' | 'characters' | 'onRound' | 'beginReauthRun'>;
  emit: (s: RoundState) => void;
  log?: (s: string) => void;
};

const busy = (): Error => Object.assign(new Error('a sign-in round is already open'), { code: 'busy' });

const DETAIL: Record<string, string> = {
  keychain_unavailable: 'Your keychain is locked. Unlock it, then try again.',
  port_busy: 'Another program is using the sign-in port.',
  sso_unavailable: 'The EVE login service could not be reached.',
  vault_corrupt: 'Your character list could not be read.',
  cancelled: 'Cancelled.',
  internal: 'The sign-in could not be started.',
};

/** What the dialog shows for a round's result. `name` is the character that signed in, when known. */
export function outcomeOf(res: RoundResult, kind: 'add' | 'reauth', name?: string): RoundOutcome {
  const base = { roundId: res.roundId };
  const code = res.code ?? '';
  if (code === '') {
    if (res.duplicate) return { ...base, result: 'already', ...(name !== undefined ? { name } : {}), detail: 'This character is already in EVE-Cyno.' };
    return { ...base, result: 'added', ...(name !== undefined ? { name } : {}), detail: kind === 'reauth' ? 'Signed in again.' : 'Added to EVE-Cyno.' };
  }
  switch (code) {
    case 'skipped': return { ...base, result: 'skipped', code, detail: 'Skipped.' };
    case 'cancelled': return { ...base, result: 'skipped', code, detail: DETAIL.cancelled };
    case 'access_denied': return { ...base, result: 'denied', code, detail: 'You declined access on the EVE login page.' };
    case 'timeout': return { ...base, result: 'timeout', code, detail: 'The sign-in page was not completed in time.' };
    case 'wrong_character': return { ...base, result: 'wrong_character', code, detail: 'That is not the character that was expected. Sign in as the character shown.' };
    default: return { ...base, result: 'error', code, detail: DETAIL[code] ?? 'The sign-in failed.' };
  }
}

/**
 * The re-authorisation dialog's reason for one character (wizard.ts, the row's subtitle): `more access needed` when the round asks a scope the
 * character's sign-in lacks (a missing scope, or the per-character scopes a turn-on adds, whose sign-in is valid), else `sign-in no longer valid`.
 */
export function reauthReason(held: readonly string[], asked: readonly string[]): 'more access needed' | 'sign-in no longer valid' {
  const h = new Set(held);
  return asked.some(s => !h.has(s)) ? 'more access needed' : 'sign-in no longer valid';
}

/** A result after which a re-authorisation goes on with the next pending item. */
const CHAINS = new Set<RoundOutcome['result']>(['added', 'already', 'skipped', 'denied']);

export class RoundController {
  private current: RoundView | null = null;
  private kind: 'add' | 'reauth' = 'add';
  private starting = false;
  private chain = false;
  /** The queue items of the current re-authorisation round: the dialog's "k of n" counts these only. */
  private run = new Set<string>();
  private cancelWanted = false;
  private buffered: RoundResult[] = [];
  /** The plugin (display name) whose per-character scopes a character's queued round adds: the dialog's Adds note. */
  private addsBy = new Map<number, string>();

  constructor(private readonly d: RoundDeps) {
    d.vault.onRound(r => this.onResult(r));
  }

  currentView(): RoundView | null { return this.current ? { ...this.current, scopes: [...this.current.scopes] } : null; }

  /** An add round. `null`: it failed before it opened (the reason arrives as an outcome). Throws code `busy` while a round is open. */
  async startAdd(): Promise<RoundView | null> {
    if (this.starting || this.current) throw busy(); // a refused start changes nothing: a running chain goes on
    return this.track('add', () => this.d.vault.startAddRound());
  }

  /**
   * The next pending item, and after a success the ones behind it (a chain); with a character, that character only. `null`: nothing pending, or it failed before it opened.
   * `pin` false: a plugin asked for that character (characters.open), so its item is not kept as the user's own request (VaultService.startReauthFor).
   * `adds`: with a character, the per-character scope ids this round adds and the display name of the plugin they are for; the host
   * computed them (hostui/characters.ts), the vault cuts them again. `pluginId` owns the extra: another plugin's ask replaces it.
   */
  async startReauth(characterId?: number, resume = false, pin = true, adds?: { scopes: string[]; plugin: string; pluginId: string }): Promise<RoundView | null> {
    if (this.starting || this.current) throw busy();
    this.chain = characterId === undefined; // one character is never followed by the rest of the queue
    // A new run starts from who needs it now (skipped ones return); a retry inside a running chain (`resume`) keeps the run and reopens the stopped item.
    if (!(resume && characterId === undefined && this.run.size > 0)) this.run = new Set(characterId === undefined ? this.d.vault.beginReauthRun() : []);
    // Kept for the character's later rounds too (a Re-authorise of a waiting turn-on): the note shows only while the vault still asks extra scopes.
    if (characterId !== undefined && adds && adds.scopes.length > 0) this.addsBy.set(characterId, adds.plugin);
    try {
      return await this.track('reauth', () => (characterId === undefined ? this.d.vault.startNextReauth()
        : adds && adds.scopes.length > 0 ? this.d.vault.startReauthFor(characterId, pin, adds.scopes, adds.pluginId) : this.d.vault.startReauthFor(characterId, pin)));
    }
    catch (e) { this.chain = false; throw e; }
  }

  /** The Skip button: the open round ends; in a re-authorisation the chain goes on. */
  async skip(roundId: string): Promise<void> {
    if (this.current?.roundId !== roundId) throw coded('not_found', 'no such open round');
    await this.d.vault.skip(roundId);
  }

  /**
   * Skip on the timeout and wrong-character screens: no round is open, so the stopped item, named by `characterId`, is skipped here (never
   * "the head of the queue": an item that is not pending answers `not_found` and nothing is skipped or announced). With `chain` the queue goes
   * on with the next pending item in the same dialog; without it the dialog ends.
   */
  async skipStopped(chain: boolean, characterId: number): Promise<RoundView | null> {
    if (this.starting || this.current) throw busy();
    if (!this.d.vault.skipPending(characterId)) throw coded('not_found', 'no such stopped item');
    if (chain && this.run.size === 0) this.run = new Set(this.d.vault.queue().filter(i => i.state !== 'done').map(i => i.id)); // after a reload: the round is what is left
    const out: RoundOutcome = { roundId: '', result: 'skipped', code: 'skipped', detail: 'Skipped.' };
    if (!chain) { this.chain = false; this.d.emit({ round: null, outcome: out }); return null; }
    this.chain = true;
    try { return await this.track('reauth', () => this.d.vault.startNextReauth(), out); }
    catch (e) { this.chain = false; throw e; }
  }

  reopen(roundId: string): void { this.d.vault.reopen(roundId); }

  /** The main page went away (reset, crash, close): nothing shows the chain, so it stops after the open round; a reopened page still finds that round in `currentView`. */
  stopChain(): void { this.chain = false; }

  /**
   * Cancel / close: stops the chain; a start still waiting for the keychain or in `vault.beginAdd` ends as cancelled; a start that is
   * past that (the browser is being opened) is skipped as soon as its Round arrives without a code; an open round is skipped.
   */
  async cancel(): Promise<void> {
    this.chain = false;
    if (this.starting) { this.cancelWanted = true; await this.d.vault.cancelStart(); return; }
    const cur = this.current;
    if (cur) await this.d.vault.skip(cur.roundId);
  }

  // ---- internals -------------------------------------------------------------------------------------------------------
  private async track(kind: 'add' | 'reauth', fn: () => Promise<Round | null>, prev?: RoundOutcome): Promise<RoundView | null> {
    if (this.starting || this.current) throw busy();
    this.starting = true;
    this.cancelWanted = false;
    this.kind = kind;
    let round: Round | null;
    try { round = await fn(); }
    catch (e) { this.starting = false; this.drain(); throw e; }
    this.starting = false;
    let view: RoundView | null = null;
    if (round && !round.code) {
      view = this.viewOf(round);
      this.current = view;
      if (this.cancelWanted) void this.d.vault.skip(round.roundId).catch(() => {});
    }
    const cancelled = this.cancelWanted;
    this.cancelWanted = false;
    this.d.log?.(`round: ${kind} ${view ? 'open' : 'did not open'}`);
    // A cancel landed while the browser was opening: the dialog is closed, so the round is never published as open; its skipped outcome follows.
    if (cancelled && view) { if (prev) this.d.emit({ round: null, outcome: prev }); this.drain(); return null; }
    this.d.emit({ round: view, ...(prev ? { outcome: prev } : {}) });
    this.drain(); // a result that came while the start was settling
    return view;
  }

  private drain(): void { for (const r of this.buffered.splice(0)) this.onResult(r); }

  private viewOf(round: Round): RoundView {
    const items: QueueItem[] = this.d.vault.queue();
    const item = round.itemId === undefined ? undefined : items.find(i => i.id === round.itemId);
    const chars: VaultCharacter[] = this.d.vault.characters();
    const who = item ? chars.find(c => c.id === item.characterId) : undefined;
    const expect = who?.name;
    const by = item ? this.addsBy.get(item.characterId) : undefined;
    const nextItem = round.kind === 'reauth' && this.chain ? items.find(i => i.state === 'pending' && i.id !== round.itemId) : undefined;
    const next = nextItem ? chars.find(c => c.id === nextItem.characterId)?.name : undefined;
    if (round.kind === 'reauth' && round.itemId !== undefined) this.run.add(round.itemId); // a single re-authorisation is its own round
    const mine = items.filter(i => this.run.has(i.id));
    const finished = mine.filter(i => i.state === 'done' || i.state === 'skipped').length;
    return {
      roundId: round.roundId, kind: round.kind, deadline: round.deadline,
      ...(expect !== undefined ? { expect } : {}),
      ...(next !== undefined ? { next } : {}),
      ...(round.kind === 'reauth' && mine.length > 0 ? { progress: { index: Math.min(mine.length, finished + 1), total: mine.length } } : {}),
      scopes: [...new Set((round.scopes ?? []).map(scopeLabel))],
      ...(round.kind === 'reauth' && round.extra && round.extra.length > 0 && by !== undefined ? { adds: { plugin: by, scopes: [...new Set(round.extra.map(scopeLabel))] } } : {}),
      ...(round.kind === 'reauth' && who ? { reason: reauthReason(who.scopes, round.scopes ?? []) } : {}),
    };
  }

  private onResult(res: RoundResult): void {
    if (this.starting) { this.buffered.push(res); return; }
    const cur = this.current;
    if (cur && cur.roundId !== res.roundId) return; // not this round's
    this.current = null;
    const name = res.characterId === undefined ? undefined : this.d.vault.characters().find(c => c.id === res.characterId)?.name;
    const outcome = outcomeOf(res, cur?.kind ?? this.kind, name);
    this.d.log?.(`round: ended as ${outcome.result}`);
    const again = cur !== null && cur.kind === 'reauth' && this.chain && CHAINS.has(outcome.result) && !(res.code && NO_PROGRESS_CODES.has(res.code));
    if (!again) { this.chain = false; this.d.emit({ round: null, outcome }); return; }
    // The vault is free again (it released before announcing): the next pending item opens in the same dialog.
    void this.track('reauth', () => this.d.vault.startNextReauth(), outcome).catch(() => { this.chain = false; this.d.emit({ round: null, outcome }); });
  }
}
