// The delivery decision for clipboard text. Pure (no Electron, no timers): the service offers each polled text and the gate says
// whether it goes to the plugins. Only a SHA-256 of the last text is kept, never the text itself.
import * as crypto from 'node:crypto';

export const MAX_CLIPBOARD_BYTES = 16 * 1024;
export const POLL_MS = 500;

export type Offer = 'deliver' | 'paused' | 'hint' | 'same' | 'too_long';

const digest = (text: string): string => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

export class ClipboardGate {
  private last: string | null = null; // digest of the text already seen
  private pending = false;            // a sign-in round is pending: nothing is delivered
  private resync = false;             // a round just ended: the next offered text is taken as seen

  constructor(private readonly o: { maxBytes: number }) {}

  /** True while a round is pending (`VaultService.onPending`). The end of a round marks the text then on the clipboard as already seen. */
  pendingRound(on: boolean): void {
    if (on) { this.pending = true; return; }
    if (!this.pending) return; // an end without a start changes nothing
    this.pending = false;
    this.resync = true;
  }

  get paused(): boolean { return this.pending; }

  /** Takes `text` as already seen, without delivering it (watching starts, or a round has just ended). Ignored while a round is pending. */
  adopt(text: string): void {
    if (this.pending) return;
    this.last = digest(text);
    this.resync = false;
  }

  offer(text: string, hint: boolean): Offer {
    if (this.pending) return 'paused';
    const d = digest(text);
    if (this.resync) { this.resync = false; this.last = d; return 'same'; }
    // A password manager's copy is never delivered, not even later when its hint is gone and the text stays.
    if (hint) { this.last = d; return 'hint'; }
    if (d === this.last) return 'same';
    this.last = d;
    if (text === '') return 'same'; // a cleared clipboard is not a change worth reporting
    if (Buffer.byteLength(text, 'utf8') > this.o.maxBytes) return 'too_long';
    return 'deliver';
  }
}
