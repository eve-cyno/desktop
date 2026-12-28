// UUID version 7 (RFC 9562 section 5.7): 48 bits of Unix time in ms, version 7, a 12-bit counter in rand_a (section 6.2, method 1),
// variant 10, then 62 random bits. Ids from one generator sort in creation order, also within one ms and when the wall clock
// steps back (the generator then keeps its last ms). The random bits come from crypto.getRandomValues; there is no Math.random path.

export type RandomFill = (bytes: Uint8Array) => void;
export type Uuid7Options = { now?: () => number; random?: RandomFill };

const RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const isUuid7 = (s: unknown): s is string => typeof s === 'string' && RE.test(s);

const MAX_MS = 2 ** 48 - 1;

function cryptoFill(b: Uint8Array): void {
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (!c?.getRandomValues) throw new Error('crypto.getRandomValues is not available');
  c.getRandomValues(b);
}

const hex = (n: number, width: number): string => n.toString(16).padStart(width, '0');

export function createUuid7(o: Uuid7Options = {}): () => string {
  const now = o.now ?? Date.now;
  const fill = o.random ?? cryptoFill;
  let lastMs = -1;
  let counter = 0;
  const buf = new Uint8Array(10);
  return () => {
    fill(buf);
    let ms = Math.floor(now());
    if (!Number.isSafeInteger(ms) || ms < 0) ms = 0;
    ms = Math.min(ms, MAX_MS);
    if (ms > lastMs) {
      lastMs = ms;
      counter = ((buf[0]! << 8) | buf[1]!) & 0x7ff; // a fresh random seed with the top bit clear leaves room to count up
    } else {
      counter++;
      if (counter > 0xfff) { // the counter ran out within this ms: borrow the next ms
        lastMs = Math.min(lastMs + 1, MAX_MS);
        counter = 0;
      }
    }
    const tsHi = Math.floor(lastMs / 2 ** 16); // the top 32 bits
    const tsLo = lastMs % 2 ** 16;            // the low 16 bits
    const varHi = 0x8000 | ((buf[2]! & 0x3f) << 8) | buf[3]!; // variant 10 and 14 random bits
    let tail = '';
    for (let i = 4; i < 10; i++) tail += hex(buf[i]!, 2);
    return `${hex(tsHi, 8)}-${hex(tsLo, 4)}-${hex(0x7000 | counter, 4)}-${hex(varHi, 4)}-${tail}`;
  };
}

/** The default generator: the system clock and crypto.getRandomValues. */
export const uuid7 = createUuid7();
