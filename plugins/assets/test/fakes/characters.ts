import type { CharactersPort } from '../../src/ports.js';

export class FakeCharacters implements CharactersPort {
  private chars: { id: number; name: string }[];

  constructor(chars: { id: number; name: string }[] = []) { this.chars = chars.map(c => ({ ...c })); }

  async list(): Promise<{ id: number; name: string }[]> { return this.chars.map(c => ({ ...c })); }

  /** `open` (API 1.17.0): the calls the plugin made, in order (an empty object for a call without params). */
  readonly opened: { characterId?: number; reauth?: boolean }[] = [];

  /** The host's checks: `reauth: true` needs a `characterId`, a `characterId` must be one `list()` gives; resolves `true` once taken. */
  async open(p: { characterId?: number; reauth?: boolean } = {}): Promise<true> {
    if (p.reauth === true && p.characterId === undefined) throw Object.assign(new Error('reauth needs a characterId'), { code: 'bad_params' });
    if (p.characterId !== undefined && !this.chars.some((c) => c.id === p.characterId)) throw Object.assign(new Error(`character ${p.characterId} is unknown`), { code: 'not_found' });
    this.opened.push({ ...p });
    return true;
  }

  // Test hook: replace the signed-in list (a character added or removed in the host).
  set(chars: { id: number; name: string }[]): void { this.chars = chars.map(c => ({ ...c })); }
}
