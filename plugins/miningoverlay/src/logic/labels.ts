// Row labels (plan "Labels and ESI ship type"). A row's label is, in this order: the name `characters.list()` gives for the
// characterId of the row's events; else the `character` of the client window with the same key (`windows.list()`: the windows
// namespace comes with `overlays`, and the host gives names because this plugin cannot send data out); else "Client N", the Mining
// Ledger's wording, N the row's place in the list. Names live here and in the DOM only: this module has no storage and prints
// nothing, and no name ever goes into a row model, a stored record or a console call. Pure: the host lists come in through ports.
import type { CharactersNamespace, WindowsNamespace } from '@eve-cyno/plugin-api';
import { MAX_LABEL } from './bus.js';
import { isCharKey } from './store.js';

/** The label of a row whose name is not known: the Mining Ledger's "Client N", N counted from 1. */
export const fallbackLabel = (n: number): string => `Client ${n}`;

/** At most this many code points of a name (EVE names are at most 37 characters): the bus's own cap on a label. */
const MAX_NAME = MAX_LABEL;
// C0 and C1 controls, the bidi marks, embeddings, overrides and isolates, and the zero-width characters.
const STRIP = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

/** A name as text the overlay can draw: controls, bidi and zero-width characters out, trimmed, at most 64 code points; null when nothing is left. */
export function cleanName(x: unknown): string | null {
  if (typeof x !== 'string') return null;
  const t = [...x.replace(STRIP, '').trim()].slice(0, MAX_NAME).join('').trim();
  return t === '' ? null : t;
}

const isId = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0;

export interface LabelPorts {
  characters?: Pick<CharactersNamespace, 'list'>;
  windows?: Pick<WindowsNamespace, 'list'>;
}

/** A row as the labels see it: its key and, when its events carry one, the characterId. */
export interface LabelRow { readonly key: string; readonly characterId?: number }

export class Labels {
  private byId = new Map<number, string>();
  private byKey = new Map<string, string>();

  constructor(private readonly ports: LabelPorts) {}

  /** Reads the vault and the window list again. Never rejects: a list that fails keeps the names it gave last time. */
  async refresh(): Promise<void> {
    const c = this.ports.characters, w = this.ports.windows;
    await Promise.all([
      c === undefined ? null : c.list().then((l) => this.setVault(l), () => undefined),
      w === undefined ? null : w.list().then((l) => this.setWindows(l), () => undefined),
    ]);
  }

  /** The vault list (`characters.list()`). Anything but an array keeps the last list; a bad entry is left out. */
  setVault(list: unknown): void {
    if (!Array.isArray(list)) return;
    const m = new Map<number, string>();
    for (const c of list) {
      try {
        const id: unknown = c?.id, name = cleanName(c?.name);
        if (isId(id) && name !== null) m.set(id, name);
      } catch { /* a member that throws on read: left out */ }
    }
    this.byId = m;
  }

  /** The window list (`windows.list()` or `windows.onChanged`). Anything but an array keeps the last list; only client windows count. */
  setWindows(list: unknown): void {
    if (!Array.isArray(list)) return;
    const m = new Map<string, string>();
    for (const w of list) {
      try {
        const key: unknown = w?.key, name = w?.kind === 'client' ? cleanName(w?.character) : null;
        if (isCharKey(key) && name !== null) m.set(key, name);
      } catch { /* left out */ }
    }
    this.byKey = m;
  }

  /** The name of a row: by characterId from the vault first, by key from the windows second; null when neither knows one. */
  name(key: string, characterId?: number): string | null {
    const byId = isId(characterId) ? this.byId.get(characterId) : undefined;
    return byId ?? this.byKey.get(key) ?? null;
  }

  /** The labels of the rows in their order: the name, else "Client N" with N the row's place (from 1), as the Mining Ledger counts. */
  labels(rows: readonly LabelRow[]): string[] {
    return rows.map((r, i) => this.name(r.key, r.characterId) ?? fallbackLabel(i + 1));
  }
}
