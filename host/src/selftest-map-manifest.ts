// Node-only self-test of the bundled map plugin's manifest and its service contract: node dist/selftest-map-manifest.js
// The host parses plugins/map/plugin.json with parseManifest (node budget, depth, total size, built-in data allowlist) and the contributed
// schemas are run through newPluginAjv(), the validator the host runs for service calls; plugins/map/test/fixtures/samples.json supplies
// the good and bad params and the handler results. A few samples are generated here because JSON cannot repeat items. No output names a path.
import * as fs from 'node:fs';
import * as cp from 'node:child_process';
import path from 'node:path';
import { readZip } from './market/zipread';
import { INTERFACE_ID, newPluginAjv, parseManifest } from './manifest';
import type { ManifestV1 } from './manifest';
import { stopValidator, validate } from './validator';
import { fieldErrors, formFor } from './settingsform';
import { requested } from './grants';
import { IMPLEMENTED, namespacesFor } from './namespaces';
import { selftest } from './selfcheck';

const suite = selftest('map-manifest');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

type Sample = { method: string; params?: unknown; result?: unknown; why?: string };
const repo = path.resolve(__dirname, '..', '..');
const dir = path.join(repo, 'plugins', 'map');
const json = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8')) as unknown;
const samples = JSON.parse(fs.readFileSync(path.join(dir, 'test', 'fixtures', 'samples.json'), 'utf8')) as { ok: Sample[]; bad: Sample[]; results: Sample[] };

// The contributed schemas as the host compiles them for a call: one Ajv per schema, strict, no ref inlining.
type Methods = Record<string, { params: object; result: object }>;
let methods: Methods = {};
let parsed: ManifestV1 | null = null;
try { parsed = parseManifest(json); } catch (e) { check('MM-parse', false, String((e as Error).message).slice(0, 300)); }
if (parsed) {
  check('MM-parse: the host parses plugin.json (node budget, depth, size, data allowlist) and its id is dev.evecyno.map', parsed.id === 'dev.evecyno.map', parsed.id);
  check('MM-data-allowlist: permissions.data is exactly sde.universe', JSON.stringify(parsed.permissions.data) === '["sde.universe"]');
  {
    const { storage: _storage, ...rest } = parsed.permissions as Record<string, unknown>;   // storage is the page's own quota, not a grant
    check('MM-grants: data, all characters, the location and waypoint scopes and the window list, nothing else', JSON.stringify(rest) === JSON.stringify({ data: ['sde.universe'], characters: 'all', esi: ['esi-location.read_location.v1', 'esi-ui.write_waypoint.v1'], windows: true }), JSON.stringify(rest));
  }
  check('MM-no-network: the map asks for no network host (it would hide the character names)', parsed.permissions.network === undefined);
  {
    const ns = namespacesFor(requested(parsed), IMPLEMENTED, parsed, true);
    check('NS-map-windows-list-only: windows gives the list without thumbnails, hotkeys or overlays; characters and esi come with the grants', ['windows', 'characters', 'esi', 'services', 'data'].every(n => (ns as string[]).includes(n)) && !['thumbnails', 'hotkeys', 'overlays'].some(n => (ns as string[]).includes(n)), ns.join(','));
  }
  const svc = parsed.contributes?.services?.[0];
  check('MM-iface-id', svc !== undefined && INTERFACE_ID.test(svc.id) && svc.id === 'evecyno.map' && svc.version === '1.3.0', svc?.id);
  methods = svc?.methods ?? {};
  const form = formFor(parsed.contributes?.settings, {});
  const f = form.kind === 'form' ? form.fields.find(x => x.key === 'jumpBridges') : undefined;
  const sc = form.kind === 'form' ? form.fields.find(x => x.key === 'clickShortcuts') : undefined;
  check('MM-settings-form: the settings form draws one multi-line text field "Jump bridge network" with an empty default and a 65536 cap',
    form.kind === 'form' && form.fields.length === 3 && f?.key === 'jumpBridges' && f.widget === 'text' && f.multiline === true && f.label === 'Jump bridge network' && f.value === '' && f.maxLength === 65536
    && f.help === 'One bridge per line, for example C-N4OD --> J5A-IX (a leading structure id is ignored). Works both ways.', JSON.stringify(form).slice(0, 200));
  check('MM-settings-form: the form also draws the boolean "Click shortcuts on the map", on by default', sc !== undefined && sc.widget === 'toggle' && sc.label === 'Click shortcuts on the map' && sc.value === true, JSON.stringify(sc));
  const am = form.kind === 'form' ? form.fields.find(x => x.key === 'animateMap') : undefined;
  check('MM-settings-form: the form also draws the boolean "Animate the map", on by default, with its ring help text',
    am !== undefined && am.widget === 'toggle' && am.label === 'Animate the map' && am.value === true
    && am.help === 'The camera eases to a system, the follow mark sends one ring when your character jumps, and layers fade in. Switched off, the map cuts from one view to the next. While Settings, Appearance, Motion is Reduced the map only cross-fades; at Off it cuts.', JSON.stringify(am));
  check('MM-settings-form: a 65536 character list is accepted and 65537 refused', f !== undefined && fieldErrors([f], { jumpBridges: 'x'.repeat(65536) }).jumpBridges === undefined && fieldErrors([f], { jumpBridges: 'x'.repeat(65537) }).jumpBridges === 'At most 65536 characters.');
}
const compiled = new Map<string, (v: unknown) => boolean>();
const ajvFor = (method: string, kind: 'params' | 'result'): ((v: unknown) => boolean) => {
  const key = `${method}:${kind}`;
  let fn = compiled.get(key);
  if (!fn) {
    const schema = (methods[method] as Record<string, object> | undefined)?.[kind];
    fn = schema ? (newPluginAjv().compile(schema) as unknown as (v: unknown) => boolean) : () => false;
    compiled.set(key, fn);
  }
  return fn;
};
const labelOf = (s: Sample) => s.method + (s.why ? ` (${s.why})` : '');

// A setLayer at every schema maximum: markers per call, longest ids, texts and eight full tags each.
const maxMarker = (i: number) => ({ id: `m${i}`.padEnd(64, 'x'), system: 30000142, kind: 'report', count: 9999, label: 'l'.repeat(24), text: 't'.repeat(200), text2: 'u'.repeat(200),
  tags: Array.from({ length: 8 }, () => 'g'.repeat(24)), at: 8.64e15, expiresAt: 8.64e15 });
const maxSetLayer = () => ({ layerId: 'l'.repeat(32), label: 'L'.repeat(40), markers: Array.from({ length: 1000 }, (_, i) => maxMarker(i)) });
const manyMarkers = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `m${i}`, system: 30000142, kind: 'ping' }));

async function main(): Promise<void> {
  if (parsed) {
    check('MM-samples-ok: every ok sample passes its params schema', samples.ok.length > 0 && samples.ok.every(s => ajvFor(s.method, 'params')(s.params)),
      samples.ok.filter(s => !ajvFor(s.method, 'params')(s.params)).map(labelOf).join(', '));
    check('MM-samples-bad: every bad sample fails its params schema', samples.bad.length > 0 && samples.bad.every(s => !ajvFor(s.method, 'params')(s.params)),
      samples.bad.filter(s => ajvFor(s.method, 'params')(s.params)).map(labelOf).join(', '));
    check('MM-results-ok: every result sample passes its result schema', samples.results.length === 13 && samples.results.every(s => ajvFor(s.method, 'result')(s.result)),
      samples.results.filter(s => !ajvFor(s.method, 'result')(s.result)).map(s => s.method).join(', '));
    const covered = (list: Sample[]) => Object.keys(methods).every(m => list.some(s => s.method === m));
    check('MM-samples-cover: every method has an ok sample, a bad sample and a result sample', covered(samples.ok) && covered(samples.bad) && covered(samples.results));

    // Generated bad samples (JSON cannot repeat items).
    check('MM-bad-1001-markers: setLayer with 1001 markers is refused, 1000 is accepted',
      !ajvFor('setLayer', 'params')({ layerId: 'intel', label: 'Intel', markers: manyMarkers(1001) }) && ajvFor('setLayer', 'params')({ layerId: 'intel', label: 'Intel', markers: manyMarkers(1000) }));
    check('MM-bad-1001-update: updateMarkers with 1001 markers is refused', !ajvFor('updateMarkers', 'params')({ layerId: 'intel', markers: manyMarkers(1001) }));
    check('MM-bad-1001-ids: removeMarkers with 1001 ids is refused, 1000 is accepted',
      !ajvFor('removeMarkers', 'params')({ layerId: 'intel', ids: Array.from({ length: 1001 }, (_, i) => `m${i}`) })
      && ajvFor('removeMarkers', 'params')({ layerId: 'intel', ids: Array.from({ length: 1000 }, (_, i) => `m${i}`) }));
    const conn = (i: number) => ({ id: `c${i}`, hub: 'thera', system: 30002187, maxShip: 'large', eol: false, expiresAt: 1790003600000 });
    check('MM-bad-201-connections: setConnections with 201 connections is refused, 200 is accepted',
      !ajvFor('setConnections', 'params')({ asOf: 1790000000000, credit: 'X', connections: Array.from({ length: 201 }, (_, i) => conn(i)) })
      && ajvFor('setConnections', 'params')({ asOf: 1790000000000, credit: 'X', connections: Array.from({ length: 200 }, (_, i) => conn(i)) }));
    check('MM-bad-avoid: route with 257 avoid ids is refused', !ajvFor('route', 'params')({ from: 1, to: 2, type: 'gate', avoid: Array.from({ length: 257 }, (_, i) => i + 1) }));
    check('MM-bad-tags: nine tags and a 25 character tag are refused',
      !ajvFor('setLayer', 'params')({ layerId: 'a', label: 'A', markers: [{ id: 'm', system: 1, kind: 'ping', tags: Array.from({ length: 9 }, () => 't') }] })
      && !ajvFor('setLayer', 'params')({ layerId: 'a', label: 'A', markers: [{ id: 'm', system: 1, kind: 'ping', tags: ['t'.repeat(25)] }] }));
    // `system` takes exactly one of id and name: both or neither is refused by the schema itself (minProperties/maxProperties 1), so the handler
    // never sees it. (Were one to arrive anyway, the handler uses id when present and answers bad_params for neither.)
    const sys = ajvFor('system', 'params');
    check('MM-system-one-of: system refuses neither and both of id and name, accepts either one',
      !sys({}) && !sys({ id: 30000142, name: 'Jita' }) && sys({ id: 30000142 }) && sys({ name: 'Jita' }) && !sys({ id: 'Jita' }) && !sys({ name: '' }) && !sys({ id: 30000142, x: 1 }));

    // The call at schema maxima: valid for the schema, but over the broker's 256 KiB, whose too_large binds first.
    const big = maxSetLayer();
    check('MM-max-call-over-256k: a setLayer at the schema maxima is over 262144 bytes', Buffer.byteLength(JSON.stringify(big)) > 262144);
    check('MM-max-call-valid: that call satisfies the setLayer params schema', ajvFor('setLayer', 'params')(big));

    // The host's own worker validator (250 ms budget): an ok sample, a bad sample and the largest call that fits the broker's limit.
    const schemaOf = (m: string, k: 'params' | 'result') => (methods[m] as Record<string, object>)[k];
    const okSample = samples.ok.find(s => s.method === 'setLayer' && (s.params as { routes?: unknown }).routes) as Sample;
    const r1 = await validate('dev.evecyno.map', 'evecyno.map:setLayer:params', schemaOf('setLayer', 'params'), okSample.params);
    check('MM-worker-ok: the host validator accepts the full ok setLayer sample', r1.ok === true, r1.ok ? '' : r1.code);
    const r2 = await validate('dev.evecyno.map', 'evecyno.map:setLayer:params', schemaOf('setLayer', 'params'), { layerId: 'a', label: 'A', markers: manyMarkers(1001) }, 1 << 24);
    check('MM-worker-bad: the host validator refuses 1001 markers with bad_params', r2.ok === false && r2.code === 'bad_params', r2.ok ? 'accepted' : r2.code);
    const fit = { layerId: 'a', label: 'A', markers: Array.from({ length: 1000 }, (_, i) => ({ ...maxMarker(i), tags: ['g'.repeat(24)], text2: undefined })) };
    const t0 = Date.now();
    const r3 = await validate('dev.evecyno.map', 'evecyno.map:setLayer:params', schemaOf('setLayer', 'params'), fit, 1 << 24);
    check('MM-worker-1000-markers: 1000 markers validate inside the 250 ms budget', r3.ok === true, r3.ok ? `${Date.now() - t0} ms` : r3.code);
    const r4 = await validate('dev.evecyno.map', 'evecyno.map:system:params', schemaOf('system', 'params'), { id: 1, name: 'Jita' });
    check('MM-worker-system-both: the host validator refuses system with id and name', r4.ok === false && r4.code === 'bad_params', r4.ok ? 'accepted' : r4.code);
  }
  // ---- version and the release archive  ---------------------------------------------------------------------------
  const hostPkg = JSON.parse(fs.readFileSync(path.join(repo, 'host', 'package.json'), 'utf8')) as { version: string };
  check('MM-version-follows-app', parsed !== null && parsed.version === hostPkg.version, parsed?.version ?? 'no manifest');
  if (parsed) {
    const zipName = `${parsed.id}-${parsed.version}.zip`;
    const released = path.join(dir, 'dist', zipName);
    fs.rmSync(released, { force: true });
    const b = cp.spawnSync(process.execPath, [path.join(dir, 'scripts', 'build.mjs'), '--release'], { encoding: 'utf8', timeout: 180_000 });
    check('MM-release: build.mjs --release exits 0 and writes dist/<id>-<version>.zip', b.status === 0 && fs.existsSync(released), `${b.status}`);
    const r = fs.existsSync(released) ? readZip(fs.readFileSync(released)) : null;
    const entries = r && r.ok ? r.entries : [];
    check('MM-archive: the host reader accepts it; plugin.json at the root, no name with ..', r !== null && r.ok === true && entries.some(e => e.name === 'plugin.json') && entries.every(e => !e.name.includes('..')), `${entries.length} entries`);
  }
  await stopValidator();
  suite.end();
  process.exit();
}

main().catch(e => { console.log('FAIL MM-run: ' + String((e as Error).message).slice(0, 200)); process.exit(1); });
