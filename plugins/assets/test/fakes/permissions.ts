import type { PermissionsPort } from '../../src/ports.js';

// Fake `permissions` namespace (API 1.17.0): the optional ESI items of the manifest, which are granted and which declined.
//   get()       { granted, declined }: the granted optional items, and every other optional item as declined (a kind with no item is left out)
//   request()   every item must be one of the manifest's optional items, and the set not empty (else bad_params); an item all granted already resolves 'granted' with no
//               question; else the fake "asks": `answer` 'granted' (default) grants the items, 'declined' (Not now) changes nothing. The real host restarts the page on an Allow;
//               the fake does not, a test reads get() again. `requests` lists the items of every call that reached the question or the shortcut.
//   grantedScopes()   the scopes the plugin holds now: the required ones plus the granted optional ones (fakeHost wires it to the fake ESI as its plugin-level check)
// Not modelled: the user gesture, the open-question rate limit, the per-character part (that is the token: FakeEsi account scopes).
export interface FakePermissionsOptions {
  /** The manifest's required ESI scopes (default none). */
  required?: string[];
  /** The manifest's `permissions.optional.esi`. */
  optional?: string[];
  /** Granted from the start (a subset of `optional`). */
  granted?: string[];
  /** What the next questions are answered with. */
  answer?: 'granted' | 'declined';
}

const bad = (message: string): Error => Object.assign(new Error(message), { code: 'bad_params' });

export class FakePermissions implements PermissionsPort {
  answer: 'granted' | 'declined';
  readonly requests: string[][] = [];
  private readonly required: string[];
  private readonly optional: string[];
  private readonly granted: Set<string>;

  constructor(o: FakePermissionsOptions = {}) {
    this.required = [...(o.required ?? [])];
    this.optional = [...(o.optional ?? [])];
    this.granted = new Set(o.granted ?? []);
    this.answer = o.answer ?? 'granted';
    for (const s of this.granted) if (!this.optional.includes(s)) throw new Error(`${s} is not an optional item of the manifest`);
  }

  async get(): Promise<{ granted: { esi?: string[] }; declined: { esi?: string[] } }> {
    const g = this.optional.filter((s) => this.granted.has(s)).sort();
    const d = this.optional.filter((s) => !this.granted.has(s)).sort();
    return { granted: g.length ? { esi: g } : {}, declined: d.length ? { esi: d } : {} };
  }

  async request(p: { esi: string[] }): Promise<'granted' | 'declined'> {
    const items = p?.esi;
    if (!Array.isArray(items) || items.length === 0) throw bad('an empty set');
    for (const s of items) if (!this.optional.includes(s)) throw bad(`${s} is not an optional item of the manifest`);
    this.requests.push([...items]);
    if (items.every((s) => this.granted.has(s))) return 'granted';
    if (this.answer === 'granted') { for (const s of items) this.granted.add(s); return 'granted'; }
    return 'declined';
  }

  /** Test hook: the user switches an item off in Settings > Privacy. */
  decline(...items: string[]): void { for (const s of items) this.granted.delete(s); }
  grantedScopes(): ReadonlySet<string> { return new Set([...this.required, ...this.granted]); }
}
