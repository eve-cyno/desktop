import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { METHODS } from '../src/contract/types.js';
import { registerHandlers } from '../src/service/handlers.js';
import { LayerStore } from '../src/logic/layers.js';
import { ConnectionStore } from '../src/logic/connections.js';
import { bundled } from './bundled.js';

// The map now holds character names (characters.list()) and provides a service. This file is the guard that the service stays blind to them:
// no result and no parameter of evecyno.map can carry a character name or a location, and the handlers cannot reach the follow code.
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const m = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'));
const svc = m.contributes.services[0];
type Schema = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const u = bundled();

/** Every string-typed property of a schema (any depth) with the path it sits at. */
function walkStrings(s: unknown, path = '$', out: { path: string; name: string; kind: 'free' | 'enum' | 'const' | 'bounded' }[] = []): typeof out {
  if (Array.isArray(s)) { s.forEach((x, i) => walkStrings(x, `${path}[${i}]`, out)); return out; }
  if (typeof s !== 'object' || s === null) return out;
  const o = s as Schema;
  for (const [k, v] of Object.entries(o.properties ?? {})) {
    const p = v as Schema;
    const str = (x: Schema): 'free' | 'enum' | 'const' | 'bounded' => x.enum ? 'enum' : x.const !== undefined ? 'const' : typeof x.maxLength === 'number' && typeof x.pattern === 'string' ? 'bounded' : 'free';
    if (p.type === 'string') out.push({ path: `${path}.${k}`, name: k, kind: str(p) });
    // An array of strings (`items`) is a string property too: its elements are checked under the property's name.
    else if (p.type === 'array' && (p.items as Schema | undefined)?.type === 'string') out.push({ path: `${path}.${k}[]`, name: k, kind: str(p.items as Schema) });
  }
  for (const [k, v] of Object.entries(o)) walkStrings(v, `${path}.${k}`, out);
  return out;
}
/** Every object schema must be closed. */
function open(s: unknown, path: string, out: string[]): void {
  if (Array.isArray(s)) { s.forEach((x, i) => open(x, `${path}[${i}]`, out)); return; }
  if (typeof s !== 'object' || s === null) return;
  const o = s as Schema;
  if ((o.type === 'object' || o.properties) && o.additionalProperties !== false) out.push(path);
  for (const [k, v] of Object.entries(o)) open(v, `${path}.${k}`, out);
}

// id: a skipped connection's id in setConnections, the caller's own string echoed back only to that caller (contract 1.3.0).
// sources: the credits of the sources a route used, the consumer's own text (a first-party plugin's), echoed back; the runtime case below pins that nothing else rides in it.
const RESULT_STRINGS = new Set(['epoch', 'name', 'regionName', 'constellationName', 'id', 'sig', 'sources']);

test('NN-results-closed: every result object is closed, and a result string is an id-like name or the epoch', () => {
  for (const k of METHODS) {
    const bad: string[] = [];
    open(svc.methods[k].result, k, bad);
    assert.deepEqual(bad, [], `${k}: open object in a result`);
    for (const s of walkStrings(svc.methods[k].result)) assert.ok(RESULT_STRINGS.has(s.name) || s.kind === 'enum' || s.kind === 'const', `${k}: result string ${s.path} is not on the allowlist`);
    const labels = walkStrings(svc.methods[k].result).filter(s => s.name === 'label');
    assert.deepEqual(labels, [], `${k}: label is never in a result`);
  }
});

test('NN-params-closed: parameters carry ids, system and region names and documented enums, nothing named like a character or a location', () => {
  const FORBID = /char|pilot|player|location|where|position|follow|account|owner/i;
  for (const k of METHODS) {
    const props = (s: unknown, out: string[] = []): string[] => {
      if (Array.isArray(s)) { s.forEach(x => props(x, out)); return out; }
      if (typeof s !== 'object' || s === null) return out;
      for (const [n, v] of Object.entries((s as Schema).properties ?? {})) { out.push(n); props(v, out); }
      for (const [n, v] of Object.entries(s as Schema)) if (n !== 'properties') props(v, out);
      return out;
    };
    const bad = props(svc.methods[k].params).filter(n => FORBID.test(n));
    assert.deepEqual(bad, [], `${k}: ${bad.join(',')}`);
  }
});

// The title must not hold the fake pilot name: node:test prints it into plugin-map.log, and the no-names step fails on any log that does.
test('NN-result-strings-from-pack: handlers fed a marker text of a fake pilot name never return it; every result string is the epoch, a pack name or a documented enum word', async () => {
  const handlers = new Map<string, (p: unknown, c: string) => unknown>();
  const store = new LayerStore(u, () => 1_790_000_000_000);
  store.setLayer('dev.x.y', { layerId: 'a', label: 'Pilot One', markers: [{ id: 'm1', system: 30000142, kind: 'hostile', label: 'Pilot One', text: 'Pilot One', text2: 'Pilot One', tags: ['Pilot One'] }] });
  registerHandlers({ handle: ((iface: string, method: string, fn: (p: unknown, c: string) => unknown) => { handlers.set(`${iface}/${method}`, fn); }) as never }, { store: () => store, universe: () => u });
  const names = new Set<string>([...u.names, ...[...u.regions.values()].map(r => r.name), ...[...u.constellations.values()].map(c => c.name), store.epoch]);
  const enums = new Set<string>();   // the documented words: every enum and const string of the result schemas
  const collect = (o: unknown): void => { if (Array.isArray(o)) o.forEach(collect); else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { if ((k === 'enum' || k === 'const') && v !== undefined) [v].flat().forEach(x => { if (typeof x === 'string') enums.add(x); }); else collect(v); } };
  for (const k of METHODS) collect(svc.methods[k].result);
  const strings = (v: unknown, out: string[] = []): string[] => { if (typeof v === 'string') out.push(v); else if (Array.isArray(v)) v.forEach(x => strings(x, out)); else if (v && typeof v === 'object') Object.values(v).forEach(x => strings(x, out)); return out; };
  const samples = JSON.parse(readFileSync(join(root, 'test', 'fixtures', 'samples.json'), 'utf8')) as { ok: { method: string; params: unknown }[] };
  let called = 0;
  for (const sm of samples.ok) {
    const fn = handlers.get(`evecyno.map/${sm.method}`);
    if (!fn) continue;
    let r: unknown;
    try { r = await fn(JSON.parse(JSON.stringify(sm.params)), 'dev.x.y'); } catch { continue; }   // a sample the handler refuses has no result to check
    called++;
    assert.ok(!JSON.stringify(r).includes('Pilot One'), `${sm.method} returned the marker text`);
    for (const str of strings(r)) assert.ok(names.has(str) || enums.has(str), `${sm.method} returned the string ${JSON.stringify(str)}`);
  }
  assert.ok(called >= 5, `a positive control: ${called} handler calls were made`);
});

test('NN-sources-runtime: with connections stored by a first-party caller, route sig and sources carry only the credit and the sigs that caller sent', async () => {
  const handlers = new Map<string, (p: unknown, c: string, ctx?: unknown) => unknown>();
  const NOW = 1_790_000_000_000, JITA = 30000142, AMARR = 30002187;
  const store = new LayerStore(u, () => NOW), cx = new ConnectionStore(u, () => NOW);
  registerHandlers({ handle: ((iface: string, method: string, fn: (p: unknown, c: string, ctx?: unknown) => unknown) => { handlers.set(`${iface}/${method}`, fn); }) as never }, { store: () => store, universe: () => u, connections: () => cx });
  const h = (m: string) => handlers.get(`evecyno.map/${m}`)!, ctx = { characterIds: [], builtIn: false, firstParty: true };
  const set = await h('setConnections')({ asOf: NOW, credit: 'EvE-Scout / Test Credit', connections: [
    { id: 'w1', hub: 'thera', system: JITA, sigHub: 'ABC-123', sigExit: 'JIT-456', maxShip: 'xlarge', eol: false, expiresAt: NOW + 7_200_000 },
    { id: 'w2', hub: 'thera', system: AMARR, sigHub: 'DEF-789', sigExit: 'AMA-012', maxShip: 'xlarge', eol: false, expiresAt: NOW + 7_200_000 }] }, 'dev.x.y', ctx) as { stored: number; skipped: { id: string }[] };
  assert.equal(set.stored, 2);
  const r = await h('route')({ from: JITA, to: AMARR, type: 'gate', useConnections: true }, 'dev.x.y', ctx) as { sources: string[]; legs: { sig?: string }[] };
  assert.deepEqual(r.sources, ['EvE-Scout / Test Credit']);
  const sigs = r.legs.map(l => l.sig).filter(x => x !== undefined);
  assert.ok(sigs.length > 0, 'a positive control: the route went through a wormhole');
  const names = new Set<string>([...u.names, ...[...u.regions.values()].map(x => x.name), ...[...u.constellations.values()].map(x => x.name), store.epoch, 'Thera']);
  const sent = new Set(['JIT-456', 'AMA-012', 'ABC-123', 'DEF-789']);
  const walk = (v: unknown, key = ''): void => {
    if (typeof v === 'string') { assert.ok(names.has(v) || sent.has(v) || key === 'sources' || ['gate', 'high', 'low', 'null'].includes(v), `unexpected result string ${JSON.stringify(v)} at ${key}`); return; }
    if (Array.isArray(v)) v.forEach(x => walk(x, key)); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  walk(r); walk(set);
});

// The closure of relative imports from the handlers.
function closure(entry: string): Map<string, string> {
  const seen = new Map<string, string>(), todo = [entry];
  while (todo.length) {
    const f = todo.pop()!;
    if (seen.has(f)) continue;
    const src = readFileSync(f, 'utf8'); seen.set(f, src);
    for (const mm of src.matchAll(/from '(\.[^']+)\.js'/g)) { const t = resolve(dirname(f), `${mm[1]}.ts`); if (existsSync(t)) todo.push(t); }
  }
  return seen;
}

test('NN-handlers-import-nothing: the handlers cannot reach the follow, characters, windows or location code', () => {
  const files = closure(join(root, 'src', 'service', 'handlers.ts'));
  const forbidden = /(^|\/)(follow|characters|windows|location|whereabouts)\.ts$/;
  for (const [f, src] of files) {
    assert.ok(!forbidden.test(f), `${f} is in the handlers' import closure`);
    assert.ok(!/eveCyno\.(windows|characters|esi)|\.windows\b|\.characters\b|\.esi\b/.test(src), `${f} mentions windows, characters or esi`);
  }
  assert.ok(files.size >= 4, 'a positive control: the closure was followed');
});

test('NN-deps-shape: registerHandlers takes exactly store, universe, loading, jumpBridges, connections and rules', () => {
  type Deps = Parameters<typeof registerHandlers>[1];
  const keys: Record<keyof Deps, true> = { store: true, universe: true, loading: true, jumpBridges: true, connections: true, rules: true };
  assert.deepEqual(Object.keys(keys).sort(), ['connections', 'jumpBridges', 'loading', 'rules', 'store', 'universe']);
});
