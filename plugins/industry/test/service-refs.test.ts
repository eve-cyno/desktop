// Session refs, the accept rule and AI proposals of evecyno.industry.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ServiceCallContext } from '@eve-cyno/plugin-api';
import { createIndustryRefs, REF_PATTERN } from '../src/service/refs.js';
import { acceptsCaller, serve, ServiceFault, AICHAT_ID, REFUSAL, FAILED } from '../src/service/accept.js';
import { createAiProposals, AI_PROPOSALS_MAX } from '../src/track/ai-proposals.js';

// ---- refs ----

test('refs: p_/n_ and 16 hex digits, one per project or step, stable, and mapped back', () => {
  const r = createIndustryRefs();
  const p = r.projectRef('A'), q = r.projectRef('B');
  const s = r.stepRef({ projectId: 'A', rev: 1, key: '1000:1' });
  assert.match(p, REF_PATTERN);
  assert.match(s, REF_PATTERN);
  assert.ok(p.startsWith('p_') && s.startsWith('n_'));
  assert.notEqual(p, q);
  assert.equal(r.projectRef('A'), p);
  assert.equal(r.stepRef({ projectId: 'A', rev: 1, key: '1000:1' }), s);
  assert.notEqual(r.stepRef({ projectId: 'A', rev: 2, key: '1000:1' }), s);
  assert.equal(r.projectId(p), 'A');
  assert.deepEqual(r.step(s), { projectId: 'A', rev: 1, key: '1000:1' });
  assert.ok(!REF_PATTERN.test('p_0123456789abcde') && !REF_PATTERN.test('x_0123456789abcdef') && !REF_PATTERN.test('p_0123456789ABCDEF'));
});

test('refs: an unknown ref, a ref of the other kind and a ref of another page map to null; a drawn duplicate is redrawn', () => {
  const r = createIndustryRefs();
  const p = r.projectRef('A'), s = r.stepRef({ projectId: 'A', rev: 1, key: 'k' });
  assert.equal(r.projectId('p_0000000000000000'), null);
  assert.equal(r.projectId(s), null);
  assert.equal(r.step(p), null);
  assert.equal(createIndustryRefs().projectId(p), null);
  let n = 0;
  const seq = [0, 0, 1];
  const fixed = createIndustryRefs((b) => { b.fill(seq[Math.min(n++, seq.length - 1)]!); });
  const a = fixed.projectRef('A'), b = fixed.projectRef('B');
  assert.equal(a, 'p_0000000000000000');
  assert.equal(b, 'p_0101010101010101');
});

// ---- accept rule ----

const ctx = (o: Partial<ServiceCallContext> = {}): ServiceCallContext => ({ characterIds: [], builtIn: true, firstParty: false, canSendOut: true, egress: ['ai'], ...o } as ServiceCallContext);

test('acceptsCaller: only the built-in AI Chat', () => {
  assert.equal(acceptsCaller(AICHAT_ID, ctx()), true);
  assert.equal(acceptsCaller(AICHAT_ID, ctx({ builtIn: false })), false);
  assert.equal(acceptsCaller(AICHAT_ID, ctx({ builtIn: 1 as never })), false);
  assert.equal(acceptsCaller('dev.evecyno.fit', ctx()), false);
  assert.equal(acceptsCaller(AICHAT_ID, ctx({ builtIn: false, firstParty: true })), false);
  assert.equal(acceptsCaller(AICHAT_ID, null), false);
  assert.equal(acceptsCaller(AICHAT_ID, undefined), false);
});

type Handler = (params: unknown, consumer: string, ctx: ServiceCallContext) => unknown;
function served(h: { packGet?: () => unknown; toolsCall?: (p: unknown) => Promise<unknown> } = {}) {
  const handlers = new Map<string, Handler>();
  const log: string[] = [];
  serve({ handle: (iface, method, fn) => { handlers.set(`${iface}.${method}`, fn as Handler); } }, {
    packGet: h.packGet ?? (() => 'PACK'), toolsCall: h.toolsCall ?? ((p) => Promise.resolve({ echo: p })),
  }, (l) => log.push(l));
  return { handlers, log };
}

test('serve: registers packGet and toolsCall; AI Chat built in is answered, every other caller gets the one refusal; egress only logged', async () => {
  const { handlers, log } = served();
  assert.deepEqual([...handlers.keys()], ['evecyno.industry.packGet', 'evecyno.industry.toolsCall']);
  assert.equal(await handlers.get('evecyno.industry.packGet')!({}, AICHAT_ID, ctx()), 'PACK');
  assert.deepEqual(await handlers.get('evecyno.industry.toolsCall')!({ tool: 'x' }, AICHAT_ID, ctx()), { echo: { tool: 'x' } });
  for (const [consumer, c] of [['dev.evecyno.fit', ctx()], [AICHAT_ID, ctx({ builtIn: false })], ['dev.other', ctx({ egress: [] as never })]] as const) {
    for (const m of ['packGet', 'toolsCall']) {
      await assert.rejects(Promise.resolve(handlers.get(`evecyno.industry.${m}`)!({}, consumer, c)),
        (e: unknown) => e instanceof ServiceFault && e.code === 'unavailable' && e.message === REFUSAL);
    }
  }
  assert.ok(log.length >= 8);
  assert.equal(log[0], `evecyno.industry: call from ${AICHAT_ID}, egress [ai]`);
});

test('serve: a ServiceFault passes as it is; any other throw is internal with one text; no services or a refusing host is quiet', async () => {
  const fault = new ServiceFault('bad_params', 'bad');
  const a = served({ toolsCall: () => Promise.reject(fault) });
  await assert.rejects(Promise.resolve(a.handlers.get('evecyno.industry.toolsCall')!({}, AICHAT_ID, ctx())), (e) => e === fault);
  const b = served({ toolsCall: () => Promise.reject(new Error('secret detail')) });
  await assert.rejects(Promise.resolve(b.handlers.get('evecyno.industry.toolsCall')!({}, AICHAT_ID, ctx())),
    (e: unknown) => e instanceof ServiceFault && e.code === 'internal' && e.message === FAILED);
  assert.doesNotThrow(() => serve(undefined, { packGet: () => 1, toolsCall: () => Promise.resolve(1) }));
  assert.doesNotThrow(() => serve({ handle: () => { throw new Error('refused'); } }, { packGet: () => 1, toolsCall: () => Promise.resolve(1) }, () => {}));
});

// ---- AI proposals ----

test('ai proposals: posted, duplicate, replace, limit 20, stale, drop, requestedBy; a new head empties them', () => {
  let head: number | null = 1;
  const t = { now: 5 };
  const of = createAiProposals(() => head, () => t.now);
  const p = of('A');
  assert.equal(p.rev, 1);
  assert.equal(p.add(1, { stepKey: 'k0', choice: 'buy', reason: 'r' }), 'posted');
  assert.deepEqual(p.list(), [{ kind: 'flip', stepKey: 'k0', choice: 'buy', reason: 'r', source: 'ai', at: 5 }]);
  assert.equal(p.add(1, { stepKey: 'k0', choice: 'buy' }), 'duplicate');
  assert.equal(p.add(1, { stepKey: 'k0', choice: 'build' }), 'posted');
  assert.equal(p.list().length, 1);
  assert.equal(p.list()[0]!.reason, '');
  for (let i = 1; i < AI_PROPOSALS_MAX; i++) assert.equal(p.add(1, { stepKey: `k${i}`, choice: 'buy' }), 'posted');
  assert.equal(AI_PROPOSALS_MAX, 20);
  assert.equal(p.add(1, { stepKey: 'kx', choice: 'buy' }), 'limit');
  assert.equal(p.add(1, { stepKey: 'k1', choice: 'build' }), 'posted', 'replacing at the limit is fine');
  assert.equal(p.add(2, { stepKey: 'kx', choice: 'buy' }), 'stale');
  assert.equal(p.drop('k1'), true);
  assert.equal(p.drop('k1'), false);
  p.markRequested('key');
  assert.equal(p.requestedBy('key'), 'ai');
  assert.equal(p.requestedBy('other'), undefined);
  assert.equal(of('B').list().length, 0, 'per project');
  head = 2;
  assert.equal(p.rev, 2);
  assert.deepEqual(p.list(), []);
  assert.equal(p.requestedBy('key'), undefined);
  head = null;
  assert.equal(p.rev, null);
  assert.equal(p.add(2, { stepKey: 'k', choice: 'buy' }), 'stale');
  assert.equal(p.drop('k'), false);
});
