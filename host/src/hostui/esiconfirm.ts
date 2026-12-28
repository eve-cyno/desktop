// The host's confirmation of an ESI fitting write, as EsiWriteDeps.confirm opens it. Pure Node (no Electron): the
// prompt queue, the window that draws the confirmation and its input events are the caller's (PromptUi feeds them in).
//
//   - A confirmation is one entry of the one prompt queue (PromptView kind `esiWrite`): it waits behind an open permission prompt, shows in the main
//     window or the plugin's own pop-out (a small pop-out draws a notice that it moved to the main window), never in another window (PromptUi opens the main window for it, or
//     cancels it), and goes with its plugin (the queue's cancel).
//   - The user's press on the confirm button counts only through the ConfirmPress of that entry (hostapi/esiwrite.ts): a trusted press, after ARM_MS
//     from the drawing or the window's focus, with a real input event of the window that draws the confirmation. Cancel always counts. Nothing else answers 'go'.
//   - The handle's `answer` is 'cancel' for Cancel, Escape, a page of the plugin that stopped or reloaded (`cancelPlugin`), the plugin's prompts
//     cancelled (disabled, replaced, dropped), and the entry closed before an answer; 'unshown' when PromptUi could not open the main window for it
//     (`fail`). Only one answer per entry is taken.
//   - After 'go' the entry stays on screen in the Saving state (`saving()`) until `close()`, which esiwrite.ts calls on every result.
import { ConfirmPress, esiWriteView, shownName } from '../hostapi/esiwrite';
import type { EsiConfirmHandle, EsiWriteConfirm } from '../hostapi/esiwrite';
import type { PromptQueue } from '../prompts';
import type { PromptView } from '../../shared/hostui';

/** The PromptView of a confirmation: the plugin's manifest version and palette class from the host, everything else from esiWriteView. */
export function esiWritePrompt(id: string, req: EsiWriteConfirm, m: { version: string; colorClass: string }): PromptView {
  return {
    id, pluginId: req.pluginId, name: shownName(req.pluginName), version: m.version, colorClass: m.colorClass, // `name`: the title bar's "Confirmation · <plugin>"
    kind: 'esiWrite', lines: [], unchanged: [], charactersAsked: false, esiWrite: esiWriteView(req),
  };
}

type Open = { id: string; pluginId: string; view: PromptView; press: ConfirmPress; settled: boolean; closed: boolean; settle(a: 'go' | 'cancel' | 'unshown'): void };

export type EsiConfirmsDeps = {
  queue: PromptQueue<PromptView>;
  /** The view of a request; it throws when the plugin is not registered (esiwrite.ts then answers `unavailable` and nothing is written). */
  view(req: EsiWriteConfirm, id: string): PromptView;
  /** The clock of every ConfirmPress (performance.now by default). */
  now?: () => number;
};

export class EsiConfirms {
  private open = new Map<string, Open>();
  constructor(private readonly d: EsiConfirmsDeps) {}

  /** EsiWriteDeps.confirm: one queue entry and its ConfirmPress. */
  confirm(req: EsiWriteConfirm): EsiConfirmHandle {
    const id = this.d.queue.reserve();
    const view = this.d.view(req, id);
    if (view.kind !== 'esiWrite' || view.esiWrite === undefined || view.id !== id || view.pluginId !== req.pluginId) throw new Error('not a confirmation view');
    let resolve!: (a: 'go' | 'cancel' | 'unshown') => void;
    const answer = new Promise<'go' | 'cancel' | 'unshown'>(r => { resolve = r; });
    const o: Open = {
      id, pluginId: req.pluginId, view, press: new ConfirmPress(this.d.now), settled: false, closed: false,
      settle: a => { if (o.settled) return; o.settled = true; resolve(a); },
    };
    this.open.set(id, o);
    // The entry leaves the queue: closed below (withdraw), or its plugin's prompts were cancelled. Either way no 'go' can come any more.
    const gone = (): void => { o.settle('cancel'); this.open.delete(id); };
    this.d.queue.enqueue(req.pluginId, view, id).then(gone, gone);
    return {
      answer,
      saving: () => {
        if (o.closed || !this.open.has(id)) return;
        o.view = { ...o.view, esiWrite: { ...o.view.esiWrite!, busy: true } };
        this.d.queue.replace(id, o.view);
      },
      close: () => {
        if (o.closed) return;
        o.closed = true;
        o.settle('cancel');
        this.open.delete(id);
        this.d.queue.withdraw(id, { decision: 'deny' });
      },
    };
  }

  /** Whether `id` is an open confirmation (the queue's entry of kind esiWrite this object made). */
  has(id: string): boolean { return this.open.has(id); }

  /**
   * The page's answer for the confirmation `id` (PromptUi checked that it is the current prompt and comes from the window that draws it). `go` counts only
   * when its ConfirmPress accepts the press; `cancel` always counts. False: the answer did not count (the dialog stays, and arms again on the page).
   */
  answer(id: string, a: 'go' | 'cancel', trusted: boolean): boolean {
    const o = this.open.get(id);
    if (!o || o.settled || o.closed) return false;
    if (!o.press.answer(a, trusted)) return false;
    o.settle(a);
    return true;
  }

  /** The confirmation was drawn in a window (again: another window, its move to the main window): a press counts from ARM_MS on. */
  drawn(id: string): void { this.open.get(id)?.press.arm(); }
  /** The window that draws the confirmation gained the focus: the click that activated it never answers. */
  focused(id: string): void { this.open.get(id)?.press.focused(); }
  /** The window that draws the confirmation lost the focus: no press counts until it gains it again. */
  blurred(id: string): void { this.open.get(id)?.press.blurred(); }
  /** One Electron `input-event` of the webContents that draws the confirmation. */
  input(id: string, e: { type?: unknown; modifiers?: unknown } | null | undefined): void { this.open.get(id)?.press.input(e); }

  /** The confirmation `id` answers 'cancel' (PromptUi: no window may draw it); nothing is written. */
  cancel(id: string): void { this.open.get(id)?.settle('cancel'); }
  /**
   * The confirmation `id` answers 'unshown' (PromptUi: the main window it opened for it failed to open): the call fails with unavailable and nothing
   * is written. Like every answer it counts only when none came before it.
   */
  fail(id: string): void { this.open.get(id)?.settle('unshown'); }

  /**
   * The plugin's main page stopped, crashed or reloaded, or its grant changed (a character may have left it): each of its confirmations that has no answer yet
   * answers 'cancel', so nothing is written (esiwrite.ts then closes it). A write already confirmed runs on.
   */
  cancelPlugin(pluginId: string): void {
    for (const o of [...this.open.values()]) if (o.pluginId === pluginId) o.settle('cancel');
  }
}
