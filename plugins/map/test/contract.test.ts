import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { METHODS, SHIP_CLASSES } from '../src/contract/types.js';
import { LIMITS, STR } from '../src/logic/limits.js';
import { CONN_LIMITS, SHIP_SIZES } from '../src/logic/connections.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const m = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'));
const svc = m.contributes.services[0];
const samples = JSON.parse(readFileSync(join(root, 'test', 'fixtures', 'samples.json'), 'utf8')) as {
  ok: { method: string; params: unknown }[]; bad: { method: string; params: unknown; why: string }[]; results: { method: string; result: unknown }[];
};

type Schema = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const params = (method: string): Schema => svc.methods[method].params;
/** A property of a method's params schema. */
const prop = (method: string, name: string): Schema => params(method).properties[name];
/** A named definition in a method's params schema. */
const def = (method: string, name: string): Schema => params(method).$defs[name];
const marker = def('setLayer', 'Marker');
const SYS_MAX = 99999999;

test('no result schema can carry layer content', () => {
  const walkSchema = (s: unknown, path: string, out: string[]): void => {
    if (Array.isArray(s)) { s.forEach((x, i) => walkSchema(x, `${path}[${i}]`, out)); return; }
    if (typeof s !== 'object' || s === null) return;
    const o = s as Schema;
    for (const [k, v] of Object.entries(o.properties ?? {})) {
      // accepted.markers and ignored.areas are counts; only an integer may carry these names
      if (/^(markers|routes|areas|layers)$/.test(k) && (v as Schema).type !== 'integer') out.push(`${path}.${k}`);
    }
    for (const [k, v] of Object.entries(o)) walkSchema(v, `${path}.${k}`, out);
  };
  for (const k of METHODS) {
    const bad: string[] = [];
    walkSchema(svc.methods[k].result, k, bad);
    assert.deepEqual(bad, []);
  }
});
test('every object schema forbids extra fields', () => {
  const missing: string[] = [];
  const walkSchema = (s: unknown, path: string): void => {
    if (Array.isArray(s)) { s.forEach((x, i) => walkSchema(x, `${path}[${i}]`)); return; }
    if (typeof s !== 'object' || s === null) return;
    const o = s as Schema;
    if (o.type === 'object' && o.additionalProperties !== false) missing.push(path);
    for (const [k, v] of Object.entries(o)) walkSchema(v, `${path}.${k}`);
  };
  walkSchema(svc, 'svc');
  assert.deepEqual(missing, []);
});
test('schema bounds equal LIMITS and STR', () => {
  // setLayer
  assert.equal(prop('setLayer', 'layerId').maxLength, STR.layerId);
  assert.equal(prop('setLayer', 'label').maxLength, STR.label);
  assert.equal(prop('setLayer', 'markers').maxItems, LIMITS.markersPerCall);
  assert.equal(prop('setLayer', 'routes').maxItems, LIMITS.routesPerConsumer);
  // marker
  assert.equal(marker.properties.id.maxLength, STR.itemId);
  assert.equal(marker.properties.label.maxLength, STR.markerLabel);
  assert.equal(marker.properties.text.maxLength, STR.text);
  assert.equal(marker.properties.text2.maxLength, STR.text);
  assert.equal(marker.properties.tags.maxItems, STR.tags);
  assert.equal(marker.properties.tags.items.maxLength, STR.tag);
  assert.equal(marker.properties.system.minimum, 1);
  assert.equal(marker.properties.system.maximum, SYS_MAX);
  assert.deepEqual([marker.properties.count.minimum, marker.properties.count.maximum], [0, 9999]);
  for (const k of ['at', 'expiresAt']) assert.deepEqual([marker.properties[k].minimum, marker.properties[k].maximum], [0, 8.64e15]);
  assert.deepEqual(marker.properties.kind.enum, ['report', 'hostile', 'friendly', 'ping', 'status', 'info']);
  // route item
  const ri = def('setLayer', 'RouteItem');
  assert.equal(ri.properties.id.maxLength, STR.itemId);
  assert.equal(ri.properties.legs.maxItems, LIMITS.legsPerRoute);
  assert.equal(ri.properties.label.maxLength, STR.label);
  // areas
  const ar = def('setLayer', 'Areas');
  assert.equal(ar.properties.legend.maxLength, STR.legend);
  assert.equal(ar.properties.items.maxItems, LIMITS.areaItems);
  assert.equal(ar.properties.items.items.properties.ids.maxItems, LIMITS.idsPerArea);
  assert.equal(ar.properties.items.items.properties.id.maxLength, STR.itemId);
  assert.equal(ar.properties.items.items.properties.label.maxLength, STR.label);
  assert.equal(ar.properties.items.items.properties.text.maxLength, STR.areaText);
  // ships (1.1.0)
  const ships = marker.properties.ships;
  assert.equal(ships.maxItems, SHIP_CLASSES.length);
  assert.equal(ships.items.additionalProperties, false);
  assert.deepEqual(ships.items.required, ['class', 'count']);
  assert.deepEqual(ships.items.properties.class.enum, [...SHIP_CLASSES]);
  assert.deepEqual([ships.items.properties.count.minimum, ships.items.properties.count.maximum], [1, 9999]);
  // updateMarkers, removeMarkers, clearLayer
  assert.equal(prop('updateMarkers', 'layerId').maxLength, STR.layerId);
  assert.equal(prop('updateMarkers', 'markers').maxItems, LIMITS.markersPerCall);
  assert.deepEqual(def('updateMarkers', 'Marker'), marker);
  assert.equal(prop('removeMarkers', 'layerId').maxLength, STR.layerId);
  assert.equal(prop('removeMarkers', 'ids').maxItems, LIMITS.removeIds);
  assert.equal(prop('removeMarkers', 'ids').items.maxLength, STR.itemId);
  assert.equal(prop('clearLayer', 'layerId').maxLength, STR.layerId);
  // route
  assert.equal(prop('route', 'avoid').maxItems, LIMITS.avoid);
  assert.deepEqual([prop('route', 'jdc').minimum, prop('route', 'jdc').maximum], [0, 5]);
  assert.equal(prop('route', 'useJumpBridges').type, 'boolean', 'the opt-in for the user\'s jump bridges (additive)');
  const ref = def('route', 'SystemRef').anyOf;
  assert.deepEqual([ref[0].minimum, ref[0].maximum], [1, SYS_MAX]);
  assert.deepEqual([ref[1].minLength, ref[1].maxLength], [1, STR.name]);
  assert.deepEqual(def('systemsWithin', 'SystemRef'), def('route', 'SystemRef'));
  // system
  assert.equal(prop('system', 'name').maxLength, STR.name);
  assert.equal(params('system').minProperties, 1);
  assert.equal(params('system').maxProperties, 1);
  // systemsWithin
  assert.equal(prop('systemsWithin', 'jumps').maximum, LIMITS.withinMaxJumps);
  assert.equal(svc.methods.systemsWithin.result.properties.systems.maxItems, LIMITS.withinResult);
  // results: the skipped list
  assert.equal(svc.methods.setLayer.result.properties.skipped.maxItems, LIMITS.skippedListed);
  assert.equal(svc.methods.updateMarkers.result.properties.skipped.maxItems, LIMITS.skippedListed);
  assert.equal(svc.methods.route.result.properties.legs.maxItems, LIMITS.legsPerRoute);
});
test('setConnections and clearConnections schemas carry the store bounds (1.3.0)', () => {
  const sc = params('setConnections');
  assert.deepEqual(sc.required, ['asOf', 'credit', 'connections']);
  assert.deepEqual([prop('setConnections', 'credit').minLength, prop('setConnections', 'credit').maxLength], [1, CONN_LIMITS.creditMax]);
  assert.equal(prop('setConnections', 'connections').maxItems, CONN_LIMITS.perConsumer);
  assert.deepEqual([prop('setConnections', 'asOf').minimum, prop('setConnections', 'asOf').maximum], [0, 8.64e15]);
  const cn = def('setConnections', 'Connection');
  assert.deepEqual(cn.required, ['id', 'hub', 'system', 'maxShip', 'eol', 'expiresAt']);
  assert.deepEqual([cn.properties.id.minLength, cn.properties.id.maxLength], [1, STR.itemId]);
  assert.deepEqual(cn.properties.hub.enum, ['thera', 'turnur']);
  assert.deepEqual([cn.properties.system.minimum, cn.properties.system.maximum], [1, SYS_MAX]);
  assert.equal(cn.properties.sigHub.maxLength, 16); assert.equal(cn.properties.sigExit.maxLength, 16);
  assert.deepEqual(cn.properties.maxShip.enum, [...SHIP_SIZES]);
  assert.deepEqual([cn.properties.expiresAt.minimum, cn.properties.expiresAt.maximum], [0, 8.64e15]);
  const po = def('setConnections', 'Policy');
  assert.equal(po.required, undefined, 'every policy field is optional');
  assert.deepEqual(po.properties.maxShip.enum, [...SHIP_SIZES]);
  const range = (k: string) => [po.properties[k].type, po.properties[k].minimum, po.properties[k].maximum];
  assert.deepEqual(range('minSaving'), ['integer', 1, 50]);
  assert.deepEqual(range('penalty'), ['integer', 0, 10]);
  assert.deepEqual(range('minutesPerJump'), ['number', 0.5, 5]);
  assert.deepEqual(range('bufferMin'), ['integer', 0, 240]);
  const res = svc.methods.setConnections.result;
  assert.deepEqual(res.required, ['epoch', 'stored', 'skipped', 'stale']);
  assert.equal(res.properties.skipped.maxItems, CONN_LIMITS.perConsumer);
  assert.equal(res.properties.skipped.items.$ref, '#/$defs/Skip');
  assert.deepEqual(res.$defs.Skip.required, ['id', 'code']);
  assert.equal(res.$defs.Skip.properties.id.maxLength, STR.itemId);
  assert.deepEqual(res.$defs.Skip.properties.code.enum, ['unknown_system', 'wspace', 'limit', 'expired']);
  assert.deepEqual(params('clearConnections').properties, {});
  assert.deepEqual(svc.methods.clearConnections.result.required, ['epoch', 'cleared']);
});
test('no schema uses pattern or format', () => assert.doesNotMatch(JSON.stringify(svc), /"(pattern|format)"/));
test('no $ref inside $defs and no remote $ref', () => {
  const refs = [...JSON.stringify(svc).matchAll(/"\$ref":"([^"]*)"/g)].map((r) => r[1]);
  for (const r of refs) assert.match(r, /^#\/\$defs\/[A-Za-z]+$/);
  for (const k of METHODS) for (const w of ['params', 'result'] as const) {
    for (const d of Object.values((svc.methods[k][w].$defs ?? {}) as Record<string, unknown>)) assert.doesNotMatch(JSON.stringify(d), /\$ref/);
  }
});
test('samples cover every method with at least one ok and one bad params sample', () => {
  for (const k of METHODS) {
    assert.ok(samples.ok.some((s) => s.method === k), `ok sample for ${k}`);
    assert.ok(samples.bad.some((s) => s.method === k), `bad sample for ${k}`);
    assert.ok(samples.results.some((s) => s.method === k), `result sample for ${k}`);
  }
  for (const s of [...samples.ok, ...samples.bad, ...samples.results]) assert.ok((METHODS as readonly string[]).includes(s.method), s.method);
  for (const s of samples.bad) assert.ok(s.why.length > 0);
});
test('ok samples stay inside the declared top-level fields', () => {
  for (const s of samples.ok) {
    const known = Object.keys(params(s.method).properties ?? {});
    for (const k of Object.keys(s.params as object)) assert.ok(known.includes(k), `${s.method}.${k}`);
  }
});

test('1.3.0 route opt-ins, wormhole legs and distances bounds are pinned', () => {
  assert.equal(prop('route', 'useConnections').type, 'boolean');
  assert.equal(prop('route', 'allowEol').type, 'boolean');
  assert.deepEqual(prop('route', 'maxShip').enum, [...SHIP_SIZES]);
  const leg = svc.methods.route.result.$defs.Leg.properties;
  assert.equal(leg.wormhole.const, true);
  assert.equal(leg.sig.type, 'string');
  const to = prop('distances', 'to');
  assert.equal(to.maxItems, LIMITS.distanceTargets);
  assert.equal(LIMITS.distanceTargets, 256);
  assert.equal(to.minItems, 1);
  assert.deepEqual(svc.methods.distances.result.$defs.Distance.properties.jumps.anyOf.map((x: Schema) => x.type), ['integer', 'null']);
});
