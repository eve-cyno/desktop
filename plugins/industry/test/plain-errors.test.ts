// A sweep over the places a failed engine call can reach the player. Whatever the engine client throws, no text
// may show its raw `industry: ...` form.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NOW, ONE, PRICED_FROM_START, byT, click, flush, one, rig, text, until } from './fakes/guard-rig.js';
import { FakeStorage } from './fakes/storage.js';
import { A as ID, B as OLD, SKILLS, T0, setup } from './fakes/runner.js';
import { Store } from '../src/store/store.js';
import { createFromDraft } from '../src/project/create.js';
import { reprice } from '../src/project/reprice.js';
import { livePlan } from '../src/track/live.js';
import { proposals } from '../src/track/propose.js';
import { rebaseline } from '../src/track/rebaseline.js';
import { planReplan, previewReplan } from '../src/track/replan.js';
import type { TrackLive } from '../src/track/input.js';

const coded = (code: string, message: string): Error => Object.assign(new Error(message), { name: 'IndustryError', code });
/** What `src/engine.ts` and the engine client behind it throw, word for word. */
const RAW: ReadonlyArray<readonly [string, Error]> = [
  ['timeout', coded('timeout', 'industry: timed out')],
  ['cancelled', coded('cancelled', 'industry: cancelled')],
  ['answer too large', coded('too_large', 'industry: the answer is larger than the client takes')],
  ['request too large', coded('too_large', 'params: the request is larger than the industry engine takes')],
  ['worker failed', coded('worker_failed', 'the industry engine stopped; the next call starts it again')],
  ['unavailable', coded('unavailable', 'the industry engine is not available')],
  ['no source text access', new Error('industry: this runtime lacks JSON.parse source text access, so exact numbers cannot be read')],
];
const clean = (what: string, shown: string): void => assert.doesNotMatch(shown, /industry:|params:|larger than the|too_large|IndustryError/, what);

/** A draft saved in Review, its answers cached by nothing: every step after it asks the engine anew. */
async function draftStorage(): Promise<FakeStorage | null> {
  const a = await rig(ONE, undefined, PRICED_FROM_START);
  if (a === null) return null;
  try {
    await a.add('Ishtar', 1);
    await a.to(7);
    await until(() => (a.store.getDraft() as { step?: number } | null)?.step === 7, 'the draft');
  } finally { a.dispose(); }
  return a.storage;
}

for (const [name, error] of RAW) {
  test(`sweep: no wizard step shows a raw engine text (${name})`, { timeout: 30_000 }, async (t) => {
    const storage = await draftStorage();
    if (storage === null) { t.skip('no industry-wasm dist'); return; }
    const draft = structuredClone((await Store.open(storage, { now: () => NOW })).getDraft()!);
    for (const step of [1, 2, 3, 4, 5, 6, 7] as const) {
      await (await Store.open(storage, { now: () => NOW })).putDraft({ ...structuredClone(draft), step });
      const w = (await rig(ONE, storage, { ...PRICED_FROM_START, fail: error }))!;
      try {
        await until(() => byT(w.root, 'draft-continue').length === 1, 'the draft offer');
        await click(one(w.root, 'draft-continue'));
        await until(() => w.stepId() === String(step), `step ${step}`);
        await flush();
        if (step >= 6) await w.failed();
        clean(`${name}, step ${step}`, text(w.root));
      } finally { w.dispose(); }
    }
  });
}

test('sweep: no Track answer, re-plan, re-price or creation carries a raw engine text', { timeout: 30_000 }, async () => {
  const live: { ok: true; value: TrackLive } = { ok: true, value: { now: T0, skills: SKILLS, stock: [], stockAsOf: T0, jobs: [], jobsAsOf: T0 } };
  for (const [name, error] of RAW) {
    const no = (): Promise<never> => Promise.reject(error);
    // `planOnly`: Track answers and the plan call alone fails, so the errors behind the Track read are reached too.
    for (const planOnly of [false, true]) {
      const { store, client, runner } = await setup([{ id: ID, created: T0, target: 34 }]);
      client.plan = no;
      if (!planOnly) client.track = no;
      const all = { ...client, assist: no, recipe: no, search: no } as unknown as Parameters<typeof planReplan>[1] & Parameters<typeof proposals>[1];
      const p = { id: ID };
      // A revision of an older version, which the re-baseline plans anew; a store of its own, so the runner does not reach it first.
      const old = await Store.open(new FakeStorage(), { now: () => T0 });
      await old.createProject({ ...store.getProjectIndex()[0]!, id: OLD }, { ...store.getRev(ID, 1)!, id: OLD, basis: null });
      await store.setSettings({ ...store.getSettings(), assist: true });
      const answers: Record<string, unknown> = {
        runner: await runner.runOnce(),
        previewReplan: await previewReplan(store, all, p, live),
        planReplan: await planReplan(store, all, p, live),
        planReplanCap: await planReplan(store, all, p, live, {}, { assume: { longestJobS: 3_600, fromSlots: true } }),
        rebaseline: await rebaseline(old, all as unknown as Parameters<typeof rebaseline>[1], { id: OLD }, live),
        reprice: await reprice(store, all as unknown as Parameters<typeof reprice>[1], p, live, { v: 1, side: 'buy', hub: 'jita' }),
        proposals: await proposals(store, all, p, live.value, {}, { characters: [{ characterId: 90000001, member: 'alpha' }] }),
        livePlan: await livePlan(store, all as unknown as Parameters<typeof livePlan>[1], p, live.value, {}),
        create: await createFromDraft({ name: 'Run', input: { targets: [{ typeId: 34, quantity: 1 }] }, profiles: [] } as Parameters<typeof createFromDraft>[0],
          { store, client: all as unknown as Parameters<typeof createFromDraft>[1]['client'], live: { now: T0, skills: SKILLS }, clock: { now: () => T0 } }),
      };
      const failed = Object.entries(answers).filter(([, a]) => /"ok":false|"error":/.test(JSON.stringify(a))).map(([k]) => k);
      if (!planOnly) assert.deepEqual(failed, Object.keys(answers), `${name}: every path met the error`);
      for (const [k, a] of Object.entries(answers)) clean(`${name}, ${k}`, JSON.stringify(a));
    }
  }
});
