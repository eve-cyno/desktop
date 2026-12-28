// The live skill reads of the wizard: esiSkillsReader reads /characters/{id}/skills on lane 1 and maps a scope_missing
// refusal (only that one) to null, skillsFailure sorts any other failure into sign-in-again or failed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import { esiSkillsReader, parseEsiSkills, skillsFailure } from '../src/plan/esi-skills.js';

const CLOCK = { now: () => 0 };
const ok = (body: unknown, status = 200): EsiResult => ({ status, body, pages: 1, lastModified: null, etag: null } as unknown as EsiResult);
const coded = (code: string, message = code): Error & { code: string } => Object.assign(new Error(message), { code });
// The host's real refusals (host/src/hostapi/registry.ts): scope_missing arrives as not_permitted, a dead sign-in as unavailable.
const NO_SCOPE = coded('not_permitted', 'character has not granted esi-skills.read_skills.v1; re-authorise it');
const NO_SCOPE_PLUGIN = coded('not_permitted', 'plugin does not list esi-skills.read_skills.v1');
const DEAD = coded('unavailable', 're-authorization needed');

function lane(answer: (p: EsiGetParams) => Promise<EsiResult>) {
  const calls: Array<{ lane: number; p: EsiGetParams }> = [];
  return { calls, get: (l: 1 | 2 | 3, p: EsiGetParams) => { calls.push({ lane: l, p }); return answer(p); } };
}

const BODY = { skills: [{ skill_id: 3380, active_skill_level: 5, trained_skill_level: 5 }, { skill_id: 3388, active_skill_level: 3 }], total_sp: 1 };

test('skills are read on lane 1 for the character named in the path', async () => {
  const g = lane(async () => ok(BODY));
  const r = await esiSkillsReader(g, CLOCK).skills(90000001);
  assert.deepEqual(r, { skills: [{ skill_id: 3380, active_skill_level: 5, trained_skill_level: 5 }, { skill_id: 3388, active_skill_level: 3 }] });
  assert.deepEqual(g.calls.map((c) => [c.lane, c.p.characterId, c.p.path]), [[1, 90000001, '/characters/90000001/skills']]);
});

test('only the host\'s no-scope refusal is no scope (null); any other refusal throws as it came, a non-200 status throws http_<status>', async () => {
  assert.equal(await esiSkillsReader(lane(async () => { throw NO_SCOPE; }), CLOCK).skills(1), null);
  assert.equal(await esiSkillsReader(lane(async () => { throw NO_SCOPE_PLUGIN; }), CLOCK).skills(1), null);
  for (const e of [coded('not_permitted', 'rate limit'), coded('not_permitted'), coded('rate_limited'), DEAD, coded('scope_missing')]) await assert.rejects(esiSkillsReader(lane(async () => { throw e; }), CLOCK).skills(1), { code: (e as { code: string }).code });
  await assert.rejects(esiSkillsReader(lane(async () => { throw new Error('host gone'); }), CLOCK).skills(1), /host gone/);
  await assert.rejects(esiSkillsReader(lane(async () => ok({ error: 'x' }, 502)), CLOCK).skills(1), { code: 'http_502', message: /502/ });
  await assert.rejects(esiSkillsReader(lane(async () => ok({ error: 'x' }, 403)), CLOCK).skills(1), { code: 'http_403' });
});

test('skillsFailure: a 403 or an unavailable "re-authorization needed" is sign in again; anything else is a failure with its code', () => {
  assert.deepEqual(skillsFailure(coded('http_403')), { state: 'reauth', code: 'http_403' });
  assert.deepEqual(skillsFailure(DEAD), { state: 'reauth', code: 'unavailable' });
  assert.deepEqual(skillsFailure(coded('unavailable', 'Re-authorisation needed')), { state: 'failed', code: 'unavailable' }, 'only the host\'s own wording');
  for (const e of [coded('unavailable', 'service unavailable'), coded('not_permitted'), NO_SCOPE, coded('rate_limited'), coded('http_502'), coded('bad_body'), coded('invalid_grant'), coded('invalid_token')]) {
    assert.deepEqual(skillsFailure(e), { state: 'failed', code: (e as { code: string }).code });
  }
  assert.deepEqual(skillsFailure(new Error('x')), { state: 'failed', code: 'error' });
  assert.deepEqual(skillsFailure('x'), { state: 'failed', code: 'error' });
  assert.deepEqual(skillsFailure({ code: 'unavailable', message: 're-authorization needed' }), { state: 'reauth', code: 'unavailable' });
});

test('a malformed skills body throws', async () => {
  for (const body of [null, [], {}, { skills: {} }, { skills: [null] }, { skills: [{ skill_id: '3380', active_skill_level: 5 }] },
    { skills: [{ skill_id: 3380, active_skill_level: 6 }] }, { skills: [{ skill_id: 3380, active_skill_level: 1.5 }] }, { skills: [{ skill_id: 0, active_skill_level: 1 }] }]) {
    assert.equal(parseEsiSkills(body), null, JSON.stringify(body));
    await assert.rejects(esiSkillsReader(lane(async () => ok(body)), CLOCK).skills(1), { code: 'bad_body', message: /skills/ });
  }
  assert.deepEqual(parseEsiSkills({ skills: [] }), { skills: [] });
});

// ---- skill reads over the real gateway: a bucket per character, shared in-flight reads ----
import { EsiGateway, MAX_IN_FLIGHT } from '../src/prices/gateway.js';
import { FakeClock } from './fakes/esi.js';

/** A host port: every call takes 100 ms; `refuse` makes the first call of a path fail as the broker's per-character share does. */
function port(clock: FakeClock, o: { refuse?: Set<string>; answer?: (path: string, n: number) => Promise<EsiResult> | EsiResult } = {}) {
  const log = { calls: [] as Array<{ at: number; path: string }>, out: 0, maxOut: 0, perPath: new Map<string, number>() };
  return {
    log,
    get: (p: EsiGetParams): Promise<EsiResult> => {
      const n = (log.perPath.get(p.path) ?? 0) + 1;
      log.perPath.set(p.path, n);
      if (o.refuse?.delete(p.path)) return Promise.reject(coded('rate_limited', 'plugin rate share exhausted'));
      log.calls.push({ at: clock.now(), path: p.path });
      log.out++; log.maxOut = Math.max(log.maxOut, log.out);
      return new Promise((resolve, reject) => {
        clock.set(() => {
          log.out--;
          Promise.resolve().then(() => (o.answer ? o.answer(p.path, n) : ok(BODY))).then(resolve, reject);
        }, 100);
      });
    },
  };
}
const PILOTS22 = Array.from({ length: 22 }, (_, i) => 90000201 + i);
const rigSkills = (o: Parameters<typeof port>[1] = {}) => {
  const clock = new FakeClock(0);
  const p = port(clock, o);
  const gw = new EsiGateway({ esi: p, clock, timer: clock });
  return { clock, p, gw, reader: esiSkillsReader(gw, clock) };
};

test('22 pilots read three times over go out with no wait for a refill, never more than MAX_IN_FLIGHT out, and leave the public bucket full', async () => {
  const { clock, p, gw, reader } = rigSkills();
  const all = Promise.all([0, 1, 2].map(() => Promise.all(PILOTS22.map((id) => reader.skills(id)))));
  // The three asks of one pilot overlap, so they share one request: 22 calls.
  let done = false; void all.then(() => { done = true; });
  await clock.advance(22 / MAX_IN_FLIGHT * 100 + 200);
  assert.ok(done, 'settled in a few hundred ms of fake time, not seconds of refill');
  assert.ok(p.log.maxOut <= MAX_IN_FLIGHT);
  assert.equal(gw.bucket.tokens(), 20, 'the public bucket is untouched');
  assert.ok(p.log.calls.every((c) => c.at < 1000), 'no call waited for a refill');
});

test('22 pilots read three times one after another (no overlap) are 66 calls, all out with no refill wait; public calls still find the full bucket', async () => {
  const { clock, p, gw, reader } = rigSkills();
  for (let round = 0; round < 3; round++) {
    const r = Promise.all(PILOTS22.map((id) => reader.skills(id)));
    await clock.advance(22 / MAX_IN_FLIGHT * 100 + 150);
    await r;
  }
  assert.equal(p.log.calls.length, 66);
  assert.ok(p.log.maxOut <= MAX_IN_FLIGHT);
  assert.ok(clock.now() < 3000, 'no refill wait: well under the 40 s of one shared bucket');
  assert.equal(gw.bucket.tokens(), 20);
  const t0 = clock.now();
  const pub = gw.get(1, { characterId: 1, path: '/universe/systems/1' });
  await clock.advance(100);
  await pub;
  assert.equal(p.log.calls[p.log.calls.length - 1]!.at, t0, 'a public call goes at once');
});

test('overlapping reads of one pilot make one call; a read after it settled makes a new one', async () => {
  const { clock, p, reader } = rigSkills();
  const a = reader.skills(90000001), b = reader.skills(90000001);
  assert.equal(a, b);
  await clock.advance(150);
  assert.deepEqual(await Promise.all([a, b]), [parseEsiSkills(BODY), parseEsiSkills(BODY)]);
  assert.equal(p.log.calls.length, 1);
  const c = reader.skills(90000001);
  await clock.advance(150);
  await c;
  assert.equal(p.log.calls.length, 2, 'a finished answer is not kept');
});

test('a null (no scope) or failed read is not remembered: the next call asks again', async () => {
  let mode: 'null' | 'fail' | 'ok' = 'null';
  const { clock, p, reader } = rigSkills({ answer: () => { if (mode === 'null') throw NO_SCOPE; if (mode === 'fail') throw coded('unavailable', 'service unavailable'); return ok(BODY); } });
  const ask = async () => { const r = reader.skills(7).then((v) => ({ v }), (e: unknown) => ({ e })); await clock.advance(150); return r; };
  assert.deepEqual(await ask(), { v: null });
  mode = 'fail';
  assert.equal(((await ask()) as { e: { code: string } }).e.code, 'unavailable');
  mode = 'ok';
  assert.deepEqual(await ask(), { v: parseEsiSkills(BODY) });
  assert.equal(p.log.calls.length, 3);
});

test('a rate refusal of one pilot does not pause the gateway; that pilot\'s read succeeds after its own bucket refills', async () => {
  const refuse = new Set(['/characters/90000203/skills']);
  const { clock, p, gw, reader } = rigSkills({ refuse });
  const ids = [90000201, 90000202, 90000203, 90000204];
  const res = ids.map((id) => reader.skills(id));
  await clock.advance(150);
  assert.equal(gw.pausedUntil, 0, 'no whole-gateway pause');
  const early = p.log.calls.filter((c) => c.at < 1000).map((c) => c.path);
  assert.ok(early.includes('/characters/90000201/skills') && early.includes('/characters/90000202/skills'), 'the pilots before it were not held');
  await clock.advance(1200);
  const all = await Promise.all(res);
  assert.ok(all.every((v) => v !== null), 'every pilot, the refused one too, has its skills');
  assert.equal(p.log.perPath.get('/characters/90000203/skills'), 2, 'asked again after the refusal');
  assert.equal(gw.bucket.tokens(), 20);
});
