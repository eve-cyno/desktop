// The skills and implants scopes are optional items; app.ts wires the skills adapter's seam to the permission gate (host.ts optionalSeam).
// The adapter is the real one (adapters/skills.ts); only the host namespaces are fakes.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createSkillsAdapter } from '../src/adapters/skills.js';
import { createPermissionGate, IMPLANTS_SCOPE, optionalSeam, permissionsPort, SKILLS_SCOPE } from '../src/host.js';

type Set = { esi?: string[]; network?: string[] };
const VELA = 9001;
function hostFake(granted: Set, answer: 'granted' | 'declined' = 'declined') {
  const requests: Set[] = []; const esiCalls: string[] = [];
  const api = {
    settings: { get: async () => ({}), onChanged: () => undefined },
    esi: { get: async (p: { path: string }) => {
      esiCalls.push(p.path);
      const body = p.path.endsWith('/skills') ? { skills: [{ skill_id: 3300, active_skill_level: 4, trained_skill_level: 4 }] } : p.path.endsWith('/implants') ? [9899] : [];
      return { status: 200, body, pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false };
    } },
    permissions: { get: async () => ({ granted, declined: {} }), request: async (items: Set) => { requests.push(items); return answer; } },
  };
  return { api, requests, esiCalls };
}
async function adapterOn(h: ReturnType<typeof hostFake>) {
  const gate = createPermissionGate(permissionsPort(() => h.api as never));
  await gate.ready;
  return createSkillsAdapter({ esi: h.api.esi as never, optional: optionalSeam(gate) });
}

describe('the real skills adapter over the permission seam', () => {
  test('implants declined, skills granted: skills are read, /implants is never called, Fly as keeps working with no implants (SK-D4)', async () => {
    const h = hostFake({ esi: [SKILLS_SCOPE] });
    const a = await adapterOn(h);
    assert.deepEqual([a.optionalState(), a.implantsState()], ['granted', 'declined']);
    const r = await a.read(VELA);
    assert.equal(r.kind, 'ok');
    assert.equal(r.kind === 'ok' && r.snapshot.implants.length, 0);
    assert.ok(h.esiCalls.some((c) => c.endsWith('/skills')));
    assert.ok(!h.esiCalls.some((c) => c.endsWith('/implants')), h.esiCalls.join());
  });
  test('skills declined: the read is declined (SK-D1, not SK-5 reauth) and ESI is not called', async () => {
    const h = hostFake({ esi: [IMPLANTS_SCOPE] });
    const a = await adapterOn(h);
    assert.equal(a.optionalState(), 'declined');
    assert.deepEqual(await a.read(VELA), { kind: 'declined' });
    assert.deepEqual(h.esiCalls, []);
  });
  test('both declined: Allow reading skills is ONE permissions.request with both scopes; a granted answer lets the next read through', async () => {
    const h = hostFake({}, 'granted');
    const a = await adapterOn(h);
    assert.equal(await a.request(), 'granted');
    assert.deepEqual(h.requests, [{ esi: [SKILLS_SCOPE, IMPLANTS_SCOPE] }]);
    assert.equal((await a.read(VELA)).kind, 'ok');
    assert.ok(h.esiCalls.some((c) => c.endsWith('/implants')));
  });
  test('skills declined, implants granted: the ask is for skills only', async () => {
    const h = hostFake({ esi: [IMPLANTS_SCOPE] }, 'declined');
    const a = await adapterOn(h);
    assert.equal(await a.request(), 'declined');
    assert.deepEqual(h.requests, [{ esi: [SKILLS_SCOPE] }]);
  });
});

describe('app.ts wires the seam (mutation: dropping `optional` from createSkillsAdapter or from bootApp fails this)', () => {
  async function booted(h: ReturnType<typeof hostFake>) {
    const { bootApp } = await import('../src/app/app.js');
    const g = globalThis as unknown as { eveCyno?: unknown };
    const before = g.eveCyno;
    g.eveCyno = h.api;
    try { return { app: await bootApp(), restore: () => { g.eveCyno = before; } }; } catch (e) { g.eveCyno = before; throw e; }
  }
  test('bootApp: skills declined by the user show as declined in the app, and allow() asks once for both scopes', async () => {
    const h = hostFake({}, 'granted');
    const { app, restore } = await booted(h);
    try {
      assert.equal(app.skills().access(), 'declined');
      await app.skills().allow();
      assert.deepEqual(h.requests, [{ esi: [SKILLS_SCOPE, IMPLANTS_SCOPE] }]);
      assert.equal(app.skills().access(), 'granted');
    } finally { app.stop(); restore(); }
  });
  test('bootApp: granted skills show as granted', async () => {
    const h = hostFake({ esi: [SKILLS_SCOPE, IMPLANTS_SCOPE] });
    const { app, restore } = await booted(h);
    try { assert.equal(app.skills().access(), 'granted'); } finally { app.stop(); restore(); }
  });
});
