// The characters page's own preferences: the overview's layout (rows or cards) and which groups are collapsed in the top bar's
// chips and in the overview. Persisted as <userData>/characters-ui.json ({version: 1, mode, chips, overview}). Pure (no Electron).
// What the user never set is absent: the model applies the default (the first group expanded, the rest collapsed). A corrupt file is
// moved aside and the defaults are used; a busy file (Windows lock) is never overwritten, so the session's changes stay in memory.
// Never logs a group id.
import { readJsonDetailed, writeFileAtomic } from '../atomicfile';
import type { ReadIO } from '../atomicfile';

export type Where = 'chips' | 'overview';
export type Mode = 'rows' | 'cards';
export const UNGROUPED_ID = 'ungrouped';

const MAX_ENTRIES = 1024;
const GROUP_ID = /^(?:g[1-9]\d{0,8}|ungrouped)$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const codeOf = (e: unknown): string => (e as { code?: unknown })?.code as string ?? 'error';

function cleanMap(v: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (!isObj(v)) return out;
  for (const [k, x] of Object.entries(v)) {
    if (Object.keys(out).length >= MAX_ENTRIES) break;
    if (GROUP_ID.test(k) && typeof x === 'boolean') out[k] = x;
  }
  return out;
}

export class CharactersUiPrefs {
  private modeNow: Mode = 'rows';
  private coll: Record<Where, Record<string, boolean>> = { chips: {}, overview: {} };
  private locked = false;
  private fns: (() => void)[] = [];

  constructor(private readonly file: string, io?: ReadIO) {
    const r = readJsonDetailed(file, v => isObj(v) && typeof v.version === 'number' && Number.isInteger(v.version) && v.version >= 1, io);
    if (r.status === 'busy') { this.locked = true; console.warn('characters ui: file busy, changes stay in memory this session'); return; }
    if (r.status !== 'ok') return;
    const v = r.value as Record<string, unknown>;
    if (v.version !== 1) { this.locked = true; console.warn('characters ui: file is from a newer version, kept as it is'); return; } // read-only, never rewritten or moved aside
    if (v.mode === 'rows' || v.mode === 'cards') this.modeNow = v.mode;
    this.coll = { chips: cleanMap(v.chips), overview: cleanMap(v.overview) };
  }

  mode(): Mode { return this.modeNow; }
  setMode(m: Mode): void {
    if (m === this.modeNow) return;
    this.modeNow = m;
    this.changed();
  }

  /** `undefined`: the user never chose, the default applies. */
  collapsed(where: Where, groupId: string): boolean | undefined { return this.coll[where][groupId]; }
  setCollapsed(where: Where, groupId: string, collapsed: boolean): void {
    if (!GROUP_ID.test(groupId) || this.coll[where][groupId] === collapsed) return;
    this.coll[where][groupId] = collapsed;
    this.changed();
  }

  /** Forgets the choices for groups that are gone (`ungrouped` is always kept). */
  keep(groupIds: ReadonlySet<string>): void {
    let any = false;
    for (const w of ['chips', 'overview'] as const) {
      for (const id of Object.keys(this.coll[w])) if (id !== UNGROUPED_ID && !groupIds.has(id)) { delete this.coll[w][id]; any = true; }
    }
    if (any) this.save();
  }

  onChange(fn: () => void): void { this.fns.push(fn); }

  private changed(): void {
    this.save();
    for (const f of this.fns) try { f(); } catch { /* a listener must not stop the store */ }
  }
  private save(): void {
    if (this.locked) return;
    try { writeFileAtomic(this.file, JSON.stringify({ version: 1, mode: this.modeNow, chips: this.coll.chips, overview: this.coll.overview })); }
    catch (e) { console.warn(`characters ui: not saved (${codeOf(e)})`); }
  }
}
