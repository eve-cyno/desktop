// The inbound size cap of the plugin API. A call whose params are larger than MAX_INBOUND_BYTES is refused with `too_large`:
// by the preload before the message is posted, and again by the host on receipt, before any JSON or clone-heavy work.
// Pure (no Electron).
export const MAX_INBOUND_BYTES = 2 * 1024 * 1024;

/**
 * True when `root` is estimated to serialise to more than `cap` bytes. A bounded, iterative walk over the structure that
 * stops as soon as the running estimate passes the cap, so its cost is O(cap) whatever the input (a cycle, a sparse array
 * with a huge length, a 300 MB string). Strings count their length, a number the width of its text, other primitives their JSON width, typed
 * arrays and DataViews the byteLength of their WHOLE underlying buffer (structured clone sends all of it, not only the viewed region), ArrayBuffers their byteLength, and every key, array slot, Map and Set entry at least one byte. An Error counts its name, message and stack (and its cause), a RegExp its source. An allow-list of types: anything else (a Blob, a File, a Promise, another host object) is refused as over the cap, because its size cannot be counted.
 * (The preload keeps a copy of this function: it is sandboxed and cannot require a module. selftest-preload covers both.)
 */
export function exceedsBytes(root: unknown, cap: number = MAX_INBOUND_BYTES): boolean {
  let n = 0;
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const v = stack.pop();
    switch (typeof v) {
      case 'string': n += v.length + 2; break;
      case 'number': n += Number.isFinite(v) ? String(v).length : 4; break;
      case 'boolean': n += 5; break;
      case 'bigint': if (v < -9223372036854775808n || v > 18446744073709551615n) return true; n += 8; break; // cloned in full: only a 64-bit value is 8 bytes (no API method takes a larger one)
      case 'undefined': case 'function': case 'symbol': n += 1; break;
      case 'object': {
        if (v === null) { n += 4; break; }
        if (ArrayBuffer.isView(v)) { n += v.buffer.byteLength + 1; break; }
        const tag = Object.prototype.toString.call(v);
        if (tag === '[object ArrayBuffer]' || tag === '[object SharedArrayBuffer]') { n += (v as ArrayBuffer).byteLength + 1; break; }
        if (Array.isArray(v)) {
          n += v.length + 2;
          if (n > cap) return true;
          for (let i = 0; i < v.length; i++) stack.push(v[i]);
        } else if (tag === '[object Map]') {
          const m = v as Map<unknown, unknown>;
          n += m.size * 2 + 2;
          if (n > cap) return true;
          for (const [k, x] of m) { stack.push(k); stack.push(x); }
        } else if (tag === '[object Set]') {
          const s = v as Set<unknown>;
          n += s.size + 2;
          if (n > cap) return true;
          for (const x of s) stack.push(x);
        } else if (tag === '[object Error]' || tag === '[object RegExp]' || tag === '[object Date]' || tag === '[object Object]' || tag === '[object String]' || tag === '[object Number]' || tag === '[object Boolean]') {
          // An Error (name, message, stack and cause) and a RegExp (source) are cloned in full but have no enumerable keys: count what the clone sends, then the keys.
          if (tag === '[object Error]') {
            const e = v as { name?: unknown; message?: unknown; stack?: unknown; cause?: unknown };
            for (const f of [e.name, e.message, e.stack]) if (typeof f === 'string') n += f.length;
            if (Object.prototype.hasOwnProperty.call(v, 'cause')) stack.push(e.cause);
          } else if (tag === '[object RegExp]') n += (v as RegExp).source.length + 8;
          else if (tag === '[object String]') { n += String.prototype.valueOf.call(v).length; if (n > cap) return true; } // before Object.keys, which throws from 64M characters up
          const keys = Object.keys(v);
          n += keys.length * 4 + 2;
          if (n > cap) return true;
          for (const k of keys) { n += k.length; stack.push((v as Record<string, unknown>)[k]); }
        } else return true; // an allow-list: no API method takes a Blob, a File, a Promise or another host object, and their size is not countable
        break;
      }
    }
    if (n > cap) return true;
  }
  return false;
}
