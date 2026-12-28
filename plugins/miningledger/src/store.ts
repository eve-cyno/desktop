// Storage for the ledger: settings, character names by key, the price cache, baselineT.
// Every read validates: junk or a wrong type gives the default and never throws. A null storage keeps everything in memory.
import type { Basis } from './prices.js';

export interface StorageLike {
  get(p: { key: string }): Promise<unknown>;
  set(p: { key: string; value: unknown }): Promise<true>;
  delete(p: { key: string }): Promise<boolean>;
}

export const KEYS = { names: 'names', baselineT: 'baselineT', basis: 'basis', prices: 'prices' } as const;
export const MAX_NAMES = 200;
export const MAX_NAME_CHARS = 60;

/** Display text only: control characters (C0, DEL, C1) out, trimmed, cut to MAX_NAME_CHARS code points. */
export function cleanName(s: unknown): string {
  if (typeof s !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const t = s.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
  return [...t].slice(0, MAX_NAME_CHARS).join('').trim();
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function createStore(s: StorageLike | null) {
  const mem = new Map<string, unknown>();
  let names: Record<string, string> | null = null;

  async function read(key: string): Promise<unknown> {
    if (s === null) return mem.has(key) ? mem.get(key) : null;
    try { return await s.get({ key }); } catch { return mem.has(key) ? mem.get(key) : null; }
  }
  async function write(key: string, value: unknown): Promise<void> {
    mem.set(key, value);
    if (s === null) return;
    try { await s.set({ key, value }); } catch { /* kept in memory for this page */ }
  }

  async function loadNames(): Promise<Record<string, string>> {
    const raw = await read(KEYS.names);
    const out: Record<string, string> = {};
    if (isRecord(raw)) {
      for (const [k, v] of Object.entries(raw)) {
        if (Object.keys(out).length >= MAX_NAMES) break;
        if (k === '__proto__' || k === '') continue;
        const n = cleanName(v);
        if (n !== '') out[k] = n;
      }
    }
    names = out;
    return { ...out };
  }

  return {
    loadNames,
    /** An empty name (after cleaning) removes the entry. The oldest entry goes when the cap is passed. */
    async saveName(key: string, name: string): Promise<void> {
      if (typeof key !== 'string' || key === '' || key === '__proto__') return;
      if (names === null) await loadNames();
      const cur = names!;
      const n = cleanName(name);
      delete cur[key];
      if (n !== '') {
        cur[key] = n;
        const ks = Object.keys(cur);
        for (const old of ks.slice(0, Math.max(0, ks.length - MAX_NAMES))) delete cur[old];
      }
      await write(KEYS.names, { ...cur });
    },
    async loadBaseline(): Promise<number | null> {
      const v = await read(KEYS.baselineT);
      return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
    },
    async saveBaseline(t: number | null): Promise<void> {
      if (t === null) {
        mem.delete(KEYS.baselineT);
        if (s !== null) { try { await s.delete({ key: KEYS.baselineT }); } catch { /* ignore */ } }
        return;
      }
      await write(KEYS.baselineT, t);
    },
    async loadBasis(): Promise<Basis> {
      const v = await read(KEYS.basis);
      return v === 'jita' ? 'jita' : 'average';
    },
    async saveBasis(b: Basis): Promise<void> {
      await write(KEYS.basis, b === 'jita' ? 'jita' : 'average');
    },
    priceCacheIO: {
      load: (): Promise<unknown> => read(KEYS.prices),
      save: (v: unknown): Promise<void> => write(KEYS.prices, v),
    },
  };
}
