// Shared builders for the store, ownership, privacy, attribution and backup suites. Test code only.
// Fixture characters have recognisable ids and names so a scan can prove they never reach a NULL-owner row, a dataapi argument or the console.
import type { Draft, FitBody, LibraryRow, Origin, Provenance, SourceRef } from '../src/logic/model.js';
import type { EngineFit, ParsedFit } from '../src/engine/types.js';
import type { Owner } from '../src/store/types.js';

export const CHAR_A = { id: 90000001, name: 'Zyxwv Fixture Alpha' };
export const CHAR_B = { id: 90000002, name: 'Qrstu Fixture Beta' };
export const CHARACTERS = [CHAR_A, CHAR_B];

export interface Entry { row: LibraryRow; body: FitBody | Draft; owner: Owner }

export function fit(hull: number, mods: number[] = [], cargo: Array<{ typeId: number; quantity: number }> = []): EngineFit {
  return {
    hullTypeId: hull,
    modules: mods.map((typeId, index) => ({ group: 'high' as const, index, typeId, state: 'online' as const })),
    drones: [], cargo, implants: [],
  };
}

/** a source ref in the string form the store keys on is the store's business; tests only build the object form */
export function row(o: Partial<LibraryRow> & { id: string; hash: string; provenance: Provenance }): LibraryRow {
  return {
    root: 'local', ownerKey: 'local', folderId: null, name: `Fit ${o.id}`, hullTypeId: 587, hullName: 'Rifter', hullClass: 'Frigate',
    tags: [], hashVersion: 1, designKey: `d-${o.hash}`, kind: 'fit', badges: [], createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-01T10:00:00.000Z',
    ...o,
  };
}
export function body(id: string, name: string, f: EngineFit, extra: Partial<FitBody> = {}): FitBody {
  return { id, name, description: `Description of ${name}`, fit: f, unresolved: [], comments: [], ...extra };
}

let n = 0;
const next = () => ++n;
export const resetCounter = (): void => { n = 0; };

export function localEntry(name = `Local ${next()}`, o: Partial<LibraryRow> = {}): Entry {
  const k = next(); const id = `loc-${k}`;
  const ref: SourceRef = { kind: 'local', id };
  return { owner: null, row: row({ id, name, hash: `h-loc-${k}`, provenance: { source: 'local', ref, importedAt: '2026-11-01T10:00:00.000Z' }, ...o }), body: body(id, name, fit(587, [3001, 3002 + k])) };
}
export function communityEntry(fitId = `cf-${next()}`, o: Partial<LibraryRow> = {}): Entry {
  const k = next(); const id = `com-${k}`;
  const provenance: Provenance = {
    source: 'dataapi', ref: { kind: 'dataapi', fitId }, author: `Author ${k}`, sourceName: 'Example Fits Hub', sourceUrl: `https://example.invalid/fits/${fitId}`, license: 'CC-BY-SA-4.0',
    attribution: [{ name: 'Example Fits Hub', url: `https://example.invalid/fits/${fitId}`, license: 'CC-BY-SA-4.0' }], fetchedAt: '2026-11-02T10:00:00.000Z',
  };
  return { owner: null, row: row({ id, root: 'community', ownerKey: 'src:Example Fits Hub', name: `Community ${k}`, hash: `h-com-${k}`, provenance, ...o }), body: body(id, `Community ${k}`, fit(588, [3101, 3102 + k])) };
}
export function collectionEntry(collectionId: string, block: number, o: Partial<LibraryRow> = {}): Entry {
  const k = next(); const id = `col-${k}`;
  const provenance: Provenance = { source: 'file', ref: { kind: 'file', collectionId, block }, importedAt: '2026-11-01T10:00:00.000Z', doctrine: 'Doctrine X', author: `Fleet Author ${k}` };
  return { owner: null, row: row({ id, root: 'corporation', ownerKey: `coll:${collectionId}`, name: `Doctrine fit ${k}`, hash: `h-col-${k}`, provenance, ...o }), body: body(id, `Doctrine fit ${k}`, fit(589, [3201, 3202 + k])) };
}
/** a cached in-game fit of a character: owned; the id and name of the in-game fitting are free text, not the character's name */
export function esiEntry(characterId: number, fittingId: number, o: Partial<LibraryRow> = {}): Entry {
  const k = next(); const id = `esi-${characterId}-${fittingId}`;
  const provenance: Provenance = { source: 'esi', ref: { kind: 'esi', characterId, fittingId }, fetchedAt: '2026-11-03T10:00:00.000Z' };
  return { owner: characterId, row: row({ id, root: 'characters', ownerKey: `char:${characterId}`, name: `In-game ${k}`, hash: `h-esi-${k}`, provenance, ...o }), body: body(id, `In-game ${k}`, fit(587, [3301, 3302 + k])) };
}
/** a draft made from an in-game fit: NULL owner, derivedFrom null in the row's body; the link sits in `origins` */
export function draftFromEsi(characterId: number, fittingId: number): { entry: Entry; origin: Origin } {
  const k = next(); const id = `drf-${k}`;
  const provenance: Provenance = { source: 'local', ref: { kind: 'local', id } };
  const b: Draft = { ...body(id, `Draft ${k}`, fit(587, [3401, 3402 + k])), derivedFrom: null, reason: 'edit', baseChanged: false };
  return {
    entry: { owner: null, row: row({ id, name: `Draft ${k}`, hash: `h-drf-${k}`, kind: 'draft', provenance }), body: b },
    origin: { id, characterId, fittingId, baseHash: `h-esi-base-${k}` },
  };
}
export function plainDraft(): Entry {
  const k = next(); const id = `drl-${k}`;
  const b: Draft = { ...body(id, `Plain draft ${k}`, fit(587, [3501, 3502 + k])), derivedFrom: null, reason: 'new', baseChanged: false };
  return { owner: null, row: row({ id, name: b.name, hash: `h-drl-${k}`, kind: 'draft', provenance: { source: 'local', ref: { kind: 'local', id } } }), body: b };
}

/** every string and number inside a value, as one searchable text (JSON of the whole value) */
export const dump = (v: unknown): string => JSON.stringify(v);
/** true when the value holds a fixture character id (as a whole number or inside digits) or name */
export function leaksCharacter(v: unknown, chars = CHARACTERS): string[] {
  const text = dump(v); const found: string[] = [];
  for (const c of chars) { if (text.includes(String(c.id))) found.push(`id ${c.id}`); if (text.includes(c.name)) found.push(`name ${c.name}`); }
  return found;
}

/** A stub engine for the logic that needs `render` and `parse` (backup). The text format is ours: a header line and the fit as one JSON line. Fits are separated by a blank line. */
export function stubEngine(): { render(f: EngineFit, name: string): Promise<string>; parse(text: string): Promise<{ fits: ParsedFit[] }>; renders: number; parses: number } {
  const e = {
    renders: 0, parses: 0,
    async render(f: EngineFit, name: string) { e.renders++; return `[Hull ${f.hullTypeId}, ${name}]\n${JSON.stringify(f)}\n`; },
    async parse(text: string) {
      e.parses++;
      const fits: ParsedFit[] = []; const lines = text.split('\n'); let comments: string[] = [];
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i]!;
        if (l.startsWith('//')) { comments.push(l); continue; }
        const m = /^\[Hull (\d+), (.*)\]$/.exec(l);
        if (m) { fits.push({ name: m[2]!, fit: JSON.parse(lines[i + 1] ?? '{}') as EngineFit, comments, unresolved: [], warnings: [], line: i + 1 }); comments = []; i++; }
      }
      return { fits };
    },
  };
  return e;
}

/** A fake of the `files` namespace: every dialog is one gesture. `saveAnswers` lets a test cancel the i-th save; `opens` is the queue of texts openText hands out (null = cancelled). */
export function fakeFiles(o: { cancelSaveAt?: Set<number> } = {}): {
  saveText(p: { suggestedName: string; text: string; extensions?: string[] }): Promise<boolean>;
  openText(p?: { extensions?: string[] }): Promise<string | null>;
  saved: Array<{ suggestedName: string; text: string }>; attempts: number; opens: Array<string | null>; openCalls: number;
} {
  const f = {
    saved: [] as Array<{ suggestedName: string; text: string }>, attempts: 0, opens: [] as Array<string | null>, openCalls: 0,
    async saveText(p: { suggestedName: string; text: string }) {
      const i = f.attempts++;
      if (new TextEncoder().encode(p.text).length > 1048576) throw Object.assign(new Error('too large'), { code: 'too_large' });
      if (o.cancelSaveAt?.has(i)) return false;
      f.saved.push({ suggestedName: p.suggestedName, text: p.text }); return true;
    },
    async openText() { f.openCalls++; return f.opens.length ? f.opens.shift()! : null; },
  };
  return f;
}
