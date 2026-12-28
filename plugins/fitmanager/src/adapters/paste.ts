// Paste adapter: the clipboard chip and the size rule of the paste box and Ctrl+V.
// The host sends no clipboard text over 16 KiB, so the too-large notice is shown by the page through inspect() when it sees such a text some other way (a paste event).
import type { ClipboardNamespace } from '@eve-cyno/plugin-api';
import { t } from '../logic/strings.js';

export const CLIPBOARD_LIMIT = 16 * 1024;
export const BOX_LIMIT = 1024 * 1024;

export type ChipResult =
  | { kind: 'chip'; id: 'fm.im.2'; message: string; action: 'fm.im.2.act.import'; ship: string; name: string; text: string }
  | { kind: 'tooLarge'; id: 'fm.im.3'; message: string }
  | { kind: 'none' };
export type BoxCheck = { ok: true } | { ok: false; id: 'fm.im.4'; message: string };

const utf8 = (s: string): number => new TextEncoder().encode(s).length;
const HEADER = /^\[([^,\]]+),\s*(.+)\]$/;

export interface PasteAdapter {
  start(): Promise<{ enabled: boolean }>;
  onChip(handler: (chip: Extract<ChipResult, { kind: 'chip' }>) => void): void;
  inspect(text: string): ChipResult;
  checkBox(text: string): BoxCheck;
}

export function createPasteAdapter(deps: { clipboard?: Pick<ClipboardNamespace, 'subscribe' | 'onChanged'> }): PasteAdapter {
  const handlers: Array<(chip: Extract<ChipResult, { kind: 'chip' }>) => void> = [];
  const inspect = (text: string): ChipResult => {
    if (utf8(text) > CLIPBOARD_LIMIT) return { kind: 'tooLarge', id: 'fm.im.3', message: t('fm.im.3') };
    const first = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l !== '' && !l.startsWith('//'));
    const m = first === undefined ? null : HEADER.exec(first);
    if (!m) return { kind: 'none' };
    const ship = m[1]!.trim(); const name = m[2]!.trim();
    return { kind: 'chip', id: 'fm.im.2', message: t('fm.im.2', { ship, name }), action: 'fm.im.2.act.import', ship, name, text };
  };
  let wired = false;
  return {
    async start() {
      if (!deps.clipboard) return { enabled: false };
      if (!wired) {
        wired = true;
        deps.clipboard.onChanged((c) => { const r = inspect(c.text); if (r.kind === 'chip') for (const h of handlers) h(r); });
      }
      return { enabled: (await deps.clipboard.subscribe()).enabled };
    },
    onChip(h) { handlers.push(h); },
    inspect,
    checkBox(text) { return utf8(text) > BOX_LIMIT ? { ok: false, id: 'fm.im.4', message: t('fm.im.4') } : { ok: true }; },
  };
}
