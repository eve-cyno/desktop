// Usage: node scripts/read-fuses.mjs <electron binary> [--expect]
// Prints one "FUSE <name>=<on|off|removed|inherit>" line per fuse in the binary's fuse wire (a fuse this @electron/fuses does not know prints as
// fuse<index>). With --expect it then checks the R14 values of fuse-config.cjs, and that every other fuse (enableCookieEncryption first of all)
// equals the stock Electron binary of node_modules: it prints "FUSE-CHECK PASS", or one "FUSE-CHECK FAIL <name>: ..." line per miss and exits 1.
// Exit 2: no binary given, or no fuse wire in it.
import { createRequire } from 'node:module';
import { FuseState, FuseV1Options, getCurrentFuseWire } from '@electron/fuses';

const require = createRequire(import.meta.url);
const bin = process.argv[2];
if (!bin || bin.startsWith('--')) { console.error('usage: read-fuses.mjs <electron binary> [--expect]'); process.exit(2); }

const camel = (n) => n[0].toLowerCase() + n.slice(1);
const word = (s) => (s === FuseState.ENABLE ? 'on' : s === FuseState.DISABLE ? 'off' : s === FuseState.REMOVED ? 'removed' : 'inherit');

/** name -> state word, in wire order. */
async function read(file) {
  const wire = await getCurrentFuseWire(file);
  const out = new Map();
  for (const k of Object.keys(wire)) {
    if (k === 'version') continue;
    const i = Number(k);
    const name = typeof FuseV1Options[i] === 'string' ? camel(FuseV1Options[i]) : `fuse${i}`;
    out.set(name, word(wire[k]));
  }
  return out;
}

let got;
// An fs error's message names the path: print its code only (the sentinel error names none).
try { got = await read(bin); } catch (e) { console.error(`read-fuses: ${e?.code ?? String(e?.message ?? e).split('\n')[0]}`); process.exit(2); }
for (const [n, v] of got) console.log(`FUSE ${n}=${v}`);
if (process.argv.includes('--expect')) {
  const { R14, KEEP_DEFAULT } = require('./fuse-config.cjs');
  const stock = await read(require('electron')); // the electron npm package exports the path of its stock binary
  const bad = [];
  for (const [n, on] of Object.entries(R14)) if (got.get(n) !== (on ? 'on' : 'off')) bad.push(`${n}: want ${on ? 'on' : 'off'}, got ${got.get(n) ?? 'missing'}`);
  for (const n of KEEP_DEFAULT) if (!got.has(n)) bad.push(`${n}: missing from the wire`);
  for (const [n, v] of got) if (!(n in R14) && v !== stock.get(n)) bad.push(`${n}: want Electron's default ${stock.get(n) ?? 'missing'}, got ${v}`);
  for (const b of bad) console.log(`FUSE-CHECK FAIL ${b}`);
  if (bad.length) process.exit(1);
  console.log('FUSE-CHECK PASS');
}
