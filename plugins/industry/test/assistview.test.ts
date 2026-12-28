// The Assist tab of the Jobs page on the fake DOM, from the board plugin-industry-jobs.html (assistView): off by default and
// computing nothing, proposals with one reason line each, the source, slack's label, a delayed pin beside its proposal, the unplaced
// units, accept one / accept all (only on a click), a refused accept, the re-propose offer that leaves the list alone, and the left-out note.
// Asserts compare strings and attributes only (never a DOM node with deepEqual).
import { ACCEPT_STALE } from '../src/track/accept.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc } from './fakedom.js';
import type { El } from './fakedom.js';
import { FakeAssets } from './fakes/assets.js';
import { createAssetsSource } from '../src/assets/client.js';
import { mountJobs } from '../src/ui/jobs.js';
import type { JobsDeps } from '../src/ui/jobs.js';
import type { ProjectRun } from '../src/track/runner.js';
import type { Proposals, ProposalsResult } from '../src/track/propose.js';
import type { ReplanResult } from '../src/track/replan.js';
import type { AssistPin } from '../src/plan/assist.js';

(globalThis as unknown as { document: unknown }).document = doc;

const NOW = 1_764_849_600_000;
const PID = '01900000-0000-7000-8000-00000000000a';
const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const one = (root: El, t: string): El => { const x = byT(root, t); assert.equal(x.length, 1, `${t} x${x.length}`); return x[0]!; };
const tagOf = (n: El): string => n.tag.toLowerCase();
const below = (n: El): El[] => n.kids.flatMap((c) => [c, ...below(c)]);
const flush = (): Promise<void> => new Promise((r) => setImmediate(r));
const click = (root: El, t: string, id?: string): void => {
  const x = byT(root, t).find((n) => id === undefined || n.getAttribute('data-id') === id);
  assert.ok(x, `${t} ${id ?? ''} present`);
  x.fire('click', {});
};

const props = (over: Partial<Proposals> = {}): Proposals => ({
  at: NOW, headRev: 2, key: 'k1', finish: 1_000_000, finishAll: 900_000, finishSingle: 1_000_000, single: 91,
  proposals: [
    { pin: { target: '4051:1', characterId: 91 }, kind: 'assign', member: 'Pilot B', effect: -3600,
      reasons: ['Only candidate: no other pooled character can take it.', 'Free slots: 3 manufacturing slots are free when it starts.'], codes: ['only_candidate', 'free_slots'], warnings: [] },
    { pin: { target: '12005:1#0', characterId: 92, startAfter: 7200 }, kind: 'pin', member: 'Pilot A', effect: 0,
      reasons: ['On the critical path: the Jump Drive jobs wait for Construction Parts.'], codes: ['critical_path'], warnings: ['Delayed to Dec 5 18:00 (pinned Dec 5 06:00)'] },
  ],
  unplaced: [
    { target: 'Capital Jump Drive', character: 'Pilot A', reasons: ['No pooled character has the skills.'], codes: ['no_skill'] },
    { target: 'Reactions', reasons: ['Reactions use the reaction pool, and no character is in it.'], codes: ['no_pool'] },
  ],
  warnings: [], leftOut: 0, source: 'Industry: assist', slackNote: 'slack counts busy slots', ...over,
});

interface Rig { ai: { accepted: string[]; dismissed: string[]; fire(): void }; root: El; accepted: AssistPin[][]; keys: string[]; asked: number; settings: boolean[]; listening(): boolean; fire(): void; set(p: ProposalsResult | null): void; view: ReturnType<typeof mountJobs> }

interface AiRig { rev: number | null; flips: Array<{ stepKey: string; choice: 'build' | 'buy'; reason: string }>; requested?: boolean; offAsk?: boolean; accept?: ReplanResult; splits?: Record<string, number> }
async function rig(o: { ai?: AiRig; on?: boolean; res?: ProposalsResult | null; accept?: ReplanResult; noAssist?: boolean; typeName?: (id: number) => string | undefined; onAccept?: (set: (p: ProposalsResult | null) => void, pins: readonly AssistPin[]) => void } = {}): Promise<Rig> {
  const root = doc.createElement('div');
  const run: ProjectRun = { id: PID, ok: true, result: { engineVersion: '2.2.0', rev: 2, jobs: [], steps: [], next: [], ask: [], insideJobs: [], drift: [], claimsOpen: [], warnings: [], jobsAsOf: NOW, stockAsOf: NOW }, carried: [], asOf: NOW };
  const st = { on: o.on ?? false, res: o.res === undefined ? props() : o.res, asked: 0 };
  const accepted: AssistPin[][] = [];
  const keys: string[] = [];
  const settings: boolean[] = [];
  let listener: ((p: ProposalsResult) => void) | undefined;
  const aiLog = { accepted: [] as string[], dismissed: [] as string[], fire: () => aiFire?.() };
  let aiFire: (() => void) | undefined;
  const fake = new FakeAssets();
  const deps: JobsDeps = {
    runner: { noticeSeen: () => undefined, latest: () => run, asks: () => [], answer: async () => undefined, runOnce: async () => ({ projects: [run], stockAsOf: null, jobsAsOf: null }) },
    store: { getProjectIndex: () => [], getRev: () => ({ basis: { carried: {} } }), appendFact: async () => undefined } as unknown as JobsDeps['store'],
    projectId: PID, nowMs: () => NOW,
    ...(o.typeName ? { typeName: o.typeName } : {}),
    characters: [{ id: 91, name: 'Pilot B' }],
    assets: createAssetsSource({ call: fake.call }),
    ...(o.noAssist ? {} : { assist: {
      on: () => st.on,
      setOn: async (v: boolean) => { st.on = v; settings.push(v); },
      proposals: async () => { st.asked++; return st.res; },
      accept: async (key: string, pins: readonly AssistPin[]) => { keys.push(key); accepted.push([...pins]); if (o.accept === undefined || o.accept.ok) o.onAccept?.((p) => { st.res = p; }, pins); return o.accept ?? { ok: true, rev: { rev: 3 }, ignoredFacts: [] } as unknown as ReplanResult; },
      onProposals: (fn: (p: ProposalsResult) => void) => { listener = fn; return () => { listener = undefined; }; },
      ...(o.ai === undefined ? {} : { ai: {
      flips: () => ({ rev: o.ai!.rev, flips: o.ai!.flips }),
      requested: () => o.ai!.requested === true,
      splitOf: (k: string) => o.ai!.splits?.[k],
      askedWhileOff: () => o.ai!.offAsk === true,
      accept: async (key: string) => { aiLog.accepted.push(key); return o.ai!.accept ?? { ok: true, rev: { rev: 3 }, ignoredFacts: [] } as unknown as ReplanResult; },
      dismiss: (key: string) => { aiLog.dismissed.push(key); },
      onChange: (fn: () => void) => { aiFire = fn; return () => { aiFire = undefined; }; },
      } }),
    } }),
  };
  const view = mountJobs(root as unknown as HTMLElement, deps);
  await view.ready; await flush();
  byT(root, 'view-tab').find((n) => n.getAttribute('data-id') === 'assist')?.fire('click', {});
  await flush();
  return { ai: aiLog, root, accepted, keys, get asked() { return st.asked; }, settings, listening: () => listener !== undefined, fire: () => listener?.(st.res ?? { error: 'none' }), set: (p) => { st.res = p; }, view };
}

test('IND-M8 assist: the opening tab stays Slots; Assist is the fourth tab and reads off', async () => {
  const r = await rig({ on: false });
  const ids = byT(r.root, 'view-tab').map((n) => n.getAttribute('data-id'));
  assert.deepEqual(ids, ['jobs', 'slots', 'timeline', 'assist']);
  assert.ok(/off/.test(byT(r.root, 'view-tab')[3]!.textContent));
});

test('IND-M8 assist: off shows the assist-off state and computes nothing', async () => {
  const r = await rig({ on: false });
  one(r.root, 'assist-off');
  assert.equal(r.asked, 0);
  assert.equal(byT(r.root, 'proposal').length, 0);
  assert.ok(/Assist: off/.test(one(r.root, 'assist-toggle').textContent));
});

test('IND-M8 assist: the toggle writes the setting, then the proposals are asked for', async () => {
  const r = await rig({ on: false });
  below(one(r.root, 'assist-toggle')).find((n) => tagOf(n) === 'button')!.fire('click', {});
  await flush(); await flush();
  assert.deepEqual(r.settings, [true]);
  assert.equal(r.asked, 1);
  assert.equal(byT(r.root, 'proposal').length, 2);
});

test('IND-M8 assist: proposals carry reasons with codes, the source and the effect; nothing is applied on open', async () => {
  const r = await rig({ on: true });
  const [a, b] = byT(r.root, 'proposal');
  assert.equal(a!.getAttribute('data-kind'), 'assign');
  assert.equal(b!.getAttribute('data-kind'), 'pin');
  assert.deepEqual(a!.querySelectorAll('[data-t="proposal-reason"]').map((n) => n.getAttribute('data-code')), ['only_candidate', 'free_slots']);
  assert.deepEqual(a!.querySelectorAll('[data-t="proposal-source"]').map((n) => n.textContent), ['Industry: assist']);
  assert.ok(/Pilot B/.test(below(a!).find((n) => tagOf(n) === 'b')!.textContent));
  assert.equal(r.accepted.length, 0, 'never applied without a click');
  assert.ok(/proposals/.test(r.root.textContent));
});

test('IND-M8 assist: a delayed pin shows beside its proposal', async () => {
  const r = await rig({ on: true });
  const [a, b] = byT(r.root, 'proposal');
  assert.equal(a!.querySelectorAll('[data-t="pin-warn"]').length, 0);
  const w = b!.querySelectorAll('[data-t="pin-warn"]');
  assert.equal(w.length, 1);
  assert.equal(w[0]!.getAttribute('data-code'), 'assist_pin_delayed');
});

test('IND-M8 assist: finish lines, with and without a single character', async () => {
  const r = await rig({ on: true });
  assert.ok(/All proposals accepted: finish/.test(one(r.root, 'finish-all').textContent));
  // Assist compares with the live plan, the finish the card and the Timeline print too, and says so.
  assert.ok(/earlier than if re-planned now$/.test(one(r.root, 'finish-all').textContent));
  assert.ok(/Pilot B alone/.test(one(r.root, 'finish-single').textContent));
  const { single: _s, ...rest } = props();
  void _s;
  const r2 = await rig({ on: true, res: rest as Proposals });
  assert.equal(one(r2.root, 'finish-single').textContent, 'No one character can build it all alone.');
});

test('IND-M8 assist: slack is labelled and unplaced units show their reasons', async () => {
  const r = await rig({ on: true });
  assert.equal(one(r.root, 'slack-note').textContent, 'Slack counts each character\'s job slots, and a busy slot from the time it frees. A job with no character, or whose character\'s slots are unknown, is counted as if it had a free slot.');
  const rows = byT(r.root, 'unplaced-row');
  assert.equal(rows.length, 2);
  assert.deepEqual(byT(r.root, 'unplaced-reason').map((n) => [n.getAttribute('data-code'), n.textContent]), [['no_skill', 'No skill'], ['no_pool', 'Not in a pool']]);
});

test('IND-M8 assist: no unplaced units, no Not placed section', async () => {
  const r = await rig({ on: true, res: props({ unplaced: [] }) });
  assert.equal(byT(r.root, 'unplaced-list').length, 0);
});

test('IND-M8 assist: a capped pin count shows the Pins capped notice above the list, its sentence and no code', async () => {
  const capped = { code: 'assist_pins_capped', text: '12 pin proposals were left out: a plan holds at most 10000 pins.' };
  const r = await rig({ on: true, res: props({ warnings: [capped, { code: 'assist_budget_exhausted', text: 'The plan is large.' }] }) });
  const n = one(r.root, 'assist-warning');
  assert.equal(n.getAttribute('data-code'), 'assist_pins_capped');
  assert.equal(n.getAttribute('data-k'), 'warn');
  assert.ok(/^Pins capped/.test(n.textContent));
  assert.ok(n.textContent.includes(capped.text));
  assert.ok(!n.textContent.includes('assist_pins_capped'));
  const list = one(r.root, 'assist-list');
  const all = below(r.root);
  assert.ok(all.indexOf(n) < all.indexOf(list), 'above the list');
  const r0 = await rig({ on: true });
  assert.equal(byT(r0.root, 'assist-warning').length, 0);
});

test('IND-M8 assist: characters left out are counted', async () => {
  const r = await rig({ on: true, res: props({ leftOut: 42 }) });
  assert.ok(/^42 characters left out/.test(one(r.root, 'assist-left-out').textContent));
  const r0 = await rig({ on: true });
  assert.equal(byT(r0.root, 'assist-left-out').length, 0);
});

test('IND-M8 assist: accept one sends that pin only, then the proposal reads pinned', async () => {
  const r = await rig({ on: true });
  const id = byT(r.root, 'proposal')[0]!.getAttribute('data-id')!;
  click(r.root, 'proposal-accept', id);
  await flush(); await flush();
  assert.deepEqual(r.accepted, [[{ target: '4051:1', characterId: 91 }]]);
  const p = byT(r.root, 'proposal')[0]!;
  assert.equal(p.getAttribute('data-pinned'), '1');
  assert.ok(/Pinned, revision 3/.test(one(p, 'pin').textContent));
});

test('IND-M8 assist: accept all sends every pin in one call', async () => {
  const r = await rig({ on: true });
  click(r.root, 'proposal-accept-all');
  await flush(); await flush();
  assert.equal(r.accepted.length, 1);
  assert.deepEqual(r.accepted[0]!.map((p) => p.target), ['4051:1', '12005:1#0']);
  assert.equal(byT(r.root, 'proposal-accept-all').length, 0);
});

test('IND-M8 assist: a dismissed proposal is left out of Accept all', async () => {
  const r = await rig({ on: true });
  click(r.root, 'proposal-dismiss', byT(r.root, 'proposal')[0]!.getAttribute('data-id')!);
  await flush();
  assert.equal(byT(r.root, 'proposal').length, 1);
  click(r.root, 'proposal-accept-all');
  await flush(); await flush();
  assert.deepEqual(r.accepted[0]!.map((p) => p.target), ['12005:1#0']);
});

test('IND-M8 assist: a refused accept shows its reason and pins nothing', async () => {
  const r = await rig({ on: true, accept: { ok: false, state: 'failed', message: 'The plan changed since these proposals were made.' } });
  click(r.root, 'proposal-accept-all');
  await flush(); await flush();
  const n = one(r.root, 'accept-refused');
  assert.ok(/The plan changed since these proposals were made\./.test(n.textContent));
  assert.equal(byT(r.root, 'proposal').filter((p) => p.getAttribute('data-pinned') === '1').length, 0);
  assert.equal(byT(r.root, 'proposal').length, 2);
});

test('IND-M8 assist: an accept sends the key of the proposals it shows; a stale refusal also offers Re-propose', async () => {
  const r = await rig({ on: true, res: props({ key: 'shown-key' }), accept: { ok: false, state: 'failed', message: ACCEPT_STALE } });
  click(r.root, 'proposal-accept-all');
  await flush(); await flush();
  assert.deepEqual(r.keys, ['shown-key']);
  assert.ok(one(r.root, 'accept-refused').textContent.includes(ACCEPT_STALE));
  one(r.root, 'repropose-offer');
  click(r.root, 'repropose');
  await flush(); await flush();
  assert.equal(r.asked, 2, 'Re-propose asks again');
});

test('IND-M8 assist: a new proposals event offers Re-propose and leaves the list as it was until asked', async () => {
  const r = await rig({ on: true });
  const first = r.asked;
  r.set(props({ key: 'k2', proposals: props().proposals.slice(0, 1) }));
  r.fire(); await flush();
  one(r.root, 'repropose-offer');
  assert.equal(r.asked, first, 'nothing is asked on the event');
  assert.equal(byT(r.root, 'proposal').length, 2, 'the list stays');
  click(r.root, 'repropose-later'); await flush();
  assert.equal(byT(r.root, 'repropose-offer').length, 0);
  assert.equal(byT(r.root, 'proposal').length, 2);
  r.fire(); await flush();
  click(r.root, 'repropose'); await flush(); await flush();
  assert.equal(byT(r.root, 'repropose-offer').length, 0);
  assert.equal(byT(r.root, 'proposal').length, 1, 'now the list is the new one');
});

test('IND-M8 assist: an engine error shows as a message, not a list', async () => {
  const r = await rig({ on: true, res: { error: 'The engine could not be reached.' } });
  assert.equal(byT(r.root, 'proposal').length, 0);
  assert.ok(/could not be reached/.test(one(r.root, 'msg-error').textContent));
});

test('IND-M8 assist: with no assist dependency the tab is not offered', async () => {
  const r = await rig({ noAssist: true });
  assert.deepEqual(byT(r.root, 'view-tab').map((n) => n.getAttribute('data-id')), ['jobs', 'slots', 'timeline']);
});

test('IND-M8 assist: accepting one by one works, each accept after a re-propose with the new key, with no refused note', async () => {
  const all = props().proposals;
  const r = await rig({ on: true, res: props({ key: 'k1' }), onAccept: (set) => set(props({ key: 'k2', headRev: 3, proposals: all.slice(1) })) });
  click(r.root, 'proposal-accept', byT(r.root, 'proposal')[0]!.getAttribute('data-id')!);
  await flush(); await flush(); await flush();
  assert.equal(r.asked, 2, 'the proposals were asked again after the accept');
  assert.equal(byT(r.root, 'proposal').length, 1);
  click(r.root, 'proposal-accept', byT(r.root, 'proposal')[0]!.getAttribute('data-id')!);
  await flush(); await flush(); await flush();
  assert.deepEqual(r.keys, ['k1', 'k2'], 'the second accept carries the fresh key');
  assert.deepEqual(r.accepted.map((p) => p.map((x) => x.target)), [['4051:1'], ['12005:1#0']]);
  assert.equal(byT(r.root, 'accept-refused').length, 0);
});

test('IND-M8 assist: a new answer key clears what was pinned or dismissed, so the new first row is not Pinned and Accept all sends it', async () => {
  const r = await rig({ on: true, res: props({ key: 'k1' }), onAccept: (set) => set(props({ key: 'k2', headRev: 3 })) });
  click(r.root, 'proposal-dismiss', byT(r.root, 'proposal')[1]!.getAttribute('data-id')!);
  await flush();
  click(r.root, 'proposal-accept', byT(r.root, 'proposal')[0]!.getAttribute('data-id')!);
  await flush(); await flush(); await flush();
  const rows = byT(r.root, 'proposal');
  assert.equal(rows.length, 2, 'the dismissed row is back with the new key');
  assert.equal(rows.filter((p) => p.getAttribute('data-pinned') === '1').length, 0);
  click(r.root, 'proposal-accept-all');
  await flush(); await flush();
  assert.deepEqual(r.accepted[1]!.map((p) => p.target), ['4051:1', '12005:1#0']);
});

test('IND-M8 assist: a refusal says "nothing was accepted" once and no "Nothing was pinned."', async () => {
  const r = await rig({ on: true, accept: { ok: false, state: 'failed', message: ACCEPT_STALE } });
  click(r.root, 'proposal-accept-all');
  await flush(); await flush();
  const t = one(r.root, 'accept-refused').textContent;
  assert.equal(t.split('nothing was accepted').length - 1, 1);
  assert.ok(!/Nothing was pinned/.test(t));
});

test('IND-M8 assist: unmount stops listening to the session', async () => {
  const r = await rig({ on: true });
  assert.ok(r.listening());
  r.view.unmount();
  assert.ok(!r.listening());
});

const FLIPS = [{ stepKey: '21018:1', choice: 'buy' as const, reason: 'Cheaper to buy.' }, { stepKey: '4051:1', choice: 'build' as const, reason: '' }];

test('IND-M9 assist: an AI flip is a row above the engine rows, from AI Chat, with its reason; nothing is applied on open', async () => {
  const r = await rig({ on: true, ai: { rev: 2, flips: FLIPS } });
  const rows = byT(r.root, 'proposal');
  assert.deepEqual(rows.map((n) => n.getAttribute('data-kind')), ['flip', 'flip', 'assign', 'pin']);
  const f = rows[0]!;
  assert.deepEqual(f.querySelectorAll('[data-t="proposal-source"]').map((n) => n.textContent), ['AI Chat']);
  assert.ok(/Reason given by AI Chat: Cheaper to buy\./.test(f.querySelectorAll('[data-t="proposal-reason"]')[0]!.textContent));
  assert.equal(f.querySelectorAll('[data-t="proposal-reason"]')[0]!.getAttribute('data-code'), 'ai_reason');
  assert.ok(/Buy it/.test(f.querySelectorAll('[data-t="proposal-accept"]')[0]!.textContent));
  assert.equal(r.ai.accepted.length + r.accepted.length, 0);
});

test('IND-M9 assist: a flip of an item that has a split says the split is cleared; a flip of one without a split does not', async () => {
  const r = await rig({ on: true, ai: { rev: 2, flips: FLIPS, splits: { '21018:1': 2500, '4051:1': 800 } } });
  const eff = byT(r.root, 'proposal').slice(0, 2).map((n) => n.querySelectorAll('[data-t="proposal-effect"]')[0]!.textContent);
  assert.match(eff[0]!, /the 2,500 bought is cleared/);
  assert.match(eff[1]!, /the 800 bought is cleared/);
  const plain = await rig({ on: true, ai: { rev: 2, flips: FLIPS, splits: { '99:1': 5 } } });
  for (const n of byT(plain.root, 'proposal').slice(0, 2)) assert.doesNotMatch(n.querySelectorAll('[data-t="proposal-effect"]')[0]!.textContent, /cleared/);
});

test('IND-M9 assist: an AI reason renders as text only: markup in it is never an element', async () => {
  const evil = `<img src=x onerror=1><b>bold</b> ' "`;
  const r = await rig({ on: true, ai: { rev: 2, flips: [{ stepKey: '21018:1', choice: 'buy', reason: evil }] } });
  const n = byT(r.root, 'proposal')[0]!.querySelectorAll('[data-t="proposal-reason"]')[0]!;
  assert.equal(n.textContent, `Reason given by AI Chat: ${evil}`);
  assert.equal(n.kids.length, 0, 'no element child: no img, no b');
});

test('IND-M9 assist: Accept all counts and sends the engine proposals only, never a flip', async () => {
  const r = await rig({ on: true, ai: { rev: 2, flips: FLIPS } });
  assert.ok(/Accept all \(2\)/.test(one(r.root, 'proposal-accept-all').textContent));
  click(r.root, 'proposal-accept-all');
  await flush(); await flush();
  assert.equal(r.accepted.length, 1);
  assert.equal(r.accepted[0]!.length, 2);
  assert.equal(r.ai.accepted.length, 0);
});

test('IND-M9 assist: Accept on a flip sends only that flip; the flip is gone after it', async () => {
  const r = await rig({ on: true, ai: { rev: 2, flips: FLIPS } });
  const id = byT(r.root, 'proposal')[1]!.getAttribute('data-id')!;
  click(r.root, 'proposal-accept', id);
  await flush(); await flush();
  assert.deepEqual(r.ai.accepted, ['4051:1']);
  assert.equal(r.accepted.length, 0);
});

test('IND-M9 assist: a refused flip shows accept-refused; Dismiss drops it from the session', async () => {
  const r = await rig({ on: true, ai: { rev: 2, flips: FLIPS, accept: { ok: false, state: 'failed', message: 'The plan changed; this suggestion was dropped. Nothing was accepted.' } } });
  click(r.root, 'proposal-accept', byT(r.root, 'proposal')[0]!.getAttribute('data-id')!);
  await flush(); await flush();
  assert.ok(/this suggestion was dropped/.test(one(r.root, 'accept-refused').textContent));
  click(r.root, 'proposal-dismiss', byT(r.root, 'proposal')[0]!.getAttribute('data-id')!);
  assert.deepEqual(r.ai.dismissed, ['21018:1']);
});

test('IND-M9 assist: a flip the plan outran stays as a greyed row, Accept disabled, until dismissed', async () => {
  const ai: AiRig = { rev: 2, flips: FLIPS };
  const r = await rig({ on: true, ai });
  ai.rev = 3; ai.flips = [];
  r.ai.fire();
  await flush();
  const rows = byT(r.root, 'proposal').filter((n) => n.getAttribute('data-kind') === 'flip');
  assert.equal(rows.length, 2);
  assert.ok(rows.every((n) => n.getAttribute('data-stale') === '1'));
  assert.equal(rows[0]!.querySelectorAll('[data-t="proposal-stale"]').length, 1);
  assert.ok(/The plan changed; this suggestion was dropped\./.test(rows[0]!.querySelectorAll('[data-t="proposal-stale"]')[0]!.textContent));
  assert.ok(rows[0]!.querySelectorAll('[data-t="proposal-accept"]')[0]!.hasAttribute('disabled'));
  click(r.root, 'proposal-accept', rows[0]!.getAttribute('data-id')!);
  await flush();
  assert.equal(r.ai.accepted.length, 0, 'a stale flip cannot be accepted');
  click(r.root, 'proposal-dismiss', rows[0]!.getAttribute('data-id')!);
  await flush();
  assert.equal(byT(r.root, 'proposal').filter((n) => n.getAttribute('data-kind') === 'flip').length, 1);
});

test('IND-M9 assist: the tab badge counts open flips plus engine proposals', async () => {
  const r = await rig({ on: true, ai: { rev: 2, flips: FLIPS } });
  assert.ok(/4/.test(byT(r.root, 'view-tab').find((n) => n.getAttribute('data-id') === 'assist')!.textContent));
});

test('IND-M9 assist: flips show with no engine proposals, and a new flip redraws the pane', async () => {
  const ai: AiRig = { rev: 2, flips: [] };
  const r = await rig({ on: true, res: props({ proposals: [], unplaced: [] }), ai });
  assert.equal(byT(r.root, 'proposal').length, 0);
  ai.flips = FLIPS; r.ai.fire(); await flush();
  assert.equal(byT(r.root, 'proposal').length, 2);
});

test('IND-M9 assist: when AI Chat asked for the run, the header says so and the engine rows read "AI Chat: assist"', async () => {
  const r = await rig({ on: true, ai: { rev: 2, flips: [], requested: true } });
  assert.ok(/AI Chat asked Industry to run assist/.test(one(r.root, 'ai-assist-header').textContent));
  assert.deepEqual(byT(r.root, 'proposal').flatMap((n) => n.querySelectorAll('[data-t="proposal-source"]').map((c) => c.textContent)), ['AI Chat: assist', 'AI Chat: assist']);
  const q = await rig({ on: true, ai: { rev: 2, flips: [] } });
  assert.equal(byT(q.root, 'ai-assist-header').length, 0);
  assert.deepEqual(byT(q.root, 'proposal')[0]!.querySelectorAll('[data-t="proposal-source"]').map((c) => c.textContent), ['Industry: assist']);
});

test('IND-M9 assist: Assist off with an AI ask says so, computes nothing and shows no flip', async () => {
  const r = await rig({ on: false, ai: { rev: 2, flips: FLIPS, offAsk: true } });
  assert.ok(/Turn Assist on above/.test(one(r.root, 'ai-assist-off').textContent));
  assert.equal(r.asked, 0);
  assert.equal(byT(r.root, 'proposal').length, 0);
  const q = await rig({ on: false, ai: { rev: 2, flips: [] } });
  assert.equal(byT(q.root, 'ai-assist-off').length, 0);
});

test('T-U8 an unplaced unit whose item is known is the item cell; other targets stay plain', async () => {
  const unplaced = [
    { target: '21009:1', character: 'Pilot A', reasons: ['No skill'], codes: ['no_skill'] },
    { target: '999:8', reasons: ['Not in a pool'], codes: ['no_pool'] },
    { target: '21010:8', reasons: ['Not in a pool'], codes: ['no_pool'] },
  ];
  const names: Record<number, string> = { 21009: 'Capital Jump Drive', 21010: 'Jump Drive Blueprint' };
  const r = await rig({ on: true, res: props({ unplaced }), typeName: (id) => names[id] });
  const heads = byT(r.root, 'unplaced-row').map((x) => x.kids[0]!);
  const cell = heads[0]!.kids[0]!;
  assert.equal(cell.className, 'in-item');
  assert.equal(cell.getAttribute('data-t'), 'item');
  assert.deepEqual(cell.kids.map((k) => k.tag), ['span', 'b', 'button']);
  assert.equal(cell.kids[1]!.textContent, 'Capital Jump Drive (Pilot A)');
  assert.equal(one(cell, 'copy-name').getAttribute('aria-label'), 'Copy Capital Jump Drive');
  assert.equal(one(cell, 'item-ico').getAttribute('data-v'), 'icon');
  assert.equal(heads[1]!.kids[0]!.tag, 'b');
  assert.equal(heads[1]!.kids[0]!.textContent, '999:8');
  assert.equal(one(heads[2]!, 'item-ico').getAttribute('data-v'), 'bpc');
});

test('a proposal title never reads the activity id of its target as a run count', async () => {
  // The engine writes a node key "<typeId>:<activityId>" and a job id "<typeId>:<activityId>:<ordinal>"; neither carries runs.
  const base = props().proposals[0]!;
  const proposals = [
    { ...base, pin: { target: '16672:11', characterId: 91 }, kind: 'assign' as const },
    { ...base, pin: { target: '21009:8:2', characterId: 91 }, kind: 'pin' as const },
    { ...base, pin: { target: '999:11', characterId: 91 }, kind: 'assign' as const },
  ];
  const names: Record<number, string> = { 16672: 'Tungsten Carbide', 21009: 'Capital Jump Drive' };
  const r = await rig({ on: true, res: props({ proposals }), typeName: (id) => names[id] });
  assert.deepEqual(byT(r.root, 'proposal').map((x) => x.kids[0]!.kids[0]!.textContent), [
    'Start Tungsten Carbide on Pilot B',
    'Pin Capital Jump Drive to Pilot B',
    'Start 999:11 on Pilot B',
  ]);
});

test('a pin\'s start reads like every other date, and carries its year when that is not this year', async () => {
  const title = async (startAfter: number): Promise<string> => {
    const r = await rig({ on: true, typeName: (id) => (id === 12005 ? 'Ishtar' : undefined), res: props({ proposals: [{ ...props().proposals[1]!, pin: { target: '12005:1#0', characterId: 92, startAfter } }] }) });
    return one(r.root, 'proposal').textContent;
  };
  assert.match(await title(7_200), /Pin Ishtar to Pilot A at 4 Dec 14:00/);
  assert.match(await title(60 * 86_400), /Pin Ishtar to Pilot A at 2 Feb 2026 12:00/);
});
