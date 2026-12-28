// Notifications: the optional `notifications` grant, requested only from the toggle's click; per-kind switches;
// at most 3 at once, a `rate_limited` answer dropped, not queued; with no grant the alerts stay in the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askNotifications, diffChanges, notify, notificationsState, notificationsStatus, requestNotifications } from '../src/track/notify.js';
import type { NotifyApi, NotifyChange, NotifySnapshot } from '../src/track/notify.js';

type Shown = { title: string; body?: string; severity?: string };
function fake(over: { reject?: (n: number) => unknown } = {}): { api: NotifyApi; shown: Shown[]; calls: { request: unknown[]; get: number } } {
  const shown: Shown[] = [];
  const calls = { request: [] as unknown[], get: 0 };
  const api: NotifyApi = {
    notifications: {
      show: (p) => {
        const e = over.reject?.(shown.length);
        if (e !== undefined) return Promise.reject(e);
        if (p.severity !== undefined && !['normal', 'attention', 'alert'].includes(p.severity)) return Promise.reject(Object.assign(new Error('severity must be normal, attention or alert'), { code: 'bad_params' }));
        shown.push(p);
        return Promise.resolve({ id: String(shown.length) });
      },
    },
    permissions: {
      get: () => { calls.get++; return Promise.resolve({ granted: { notifications: true }, declined: {} }); },
      request: (items) => { calls.request.push(items); return Promise.resolve('declined' as const); },
    },
  };
  return { api, shown, calls };
}
const job = (key: string, label = key): NotifyChange => ({ kind: 'jobReady', key, label });
const step = (key: string, label = key): NotifyChange => ({ kind: 'stepUnblocked', key, label });
const short = (key: string, label = key): NotifyChange => ({ kind: 'stockShort', key, label });
const ON = { jobFinished: true, stepUnblocked: true, stockShort: true };
const rl = { code: 'rate_limited', message: 'too many' };

test('each kind fires once per change, with its own title', async () => {
  const { api, shown } = fake();
  const r = await notify([job('j1', 'Hull'), step('s1', 'Fuel'), short('t34', 'Tritanium')], ON, api);
  assert.equal(shown.length, 3);
  assert.deepEqual(r, { sent: 3, dropped: 0, skipped: 0, reason: null });
  assert.ok(shown[0]!.title.includes('Hull') && shown[1]!.title.includes('Fuel') && shown[2]!.title.includes('Tritanium'));
  assert.notEqual(shown[0]!.title, shown[1]!.title);
});

test('a kind switched off never fires; the others do', async () => {
  const { api, shown } = fake();
  const r = await notify([job('j1'), step('s1'), short('t1')], { jobFinished: false, stepUnblocked: true, stockShort: false }, api);
  assert.equal(shown.length, 1);
  assert.equal(r.skipped, 2);
});

test('a kind with no switch yet follows the master toggle: on', async () => {
  const { api, shown } = fake();
  await notify([job('j1')], undefined, api);
  assert.equal(shown.length, 1);
});

test('rate_limited is dropped, not queued: the rest of the batch stops, a later call starts clean', async () => {
  const { api } = fake({ reject: (n) => (n >= 1 ? rl : undefined) });
  const r = await notify([job('a'), job('b'), job('c')], ON, api);
  assert.deepEqual([r.sent, r.dropped, r.reason], [1, 2, 'rate_limited']);
  const again = fake();
  assert.equal((await notify([job('d')], ON, again.api)).sent, 1, 'nothing carried over');
});

test('at most 3 per call, the rest dropped', async () => {
  const { api, shown } = fake();
  const r = await notify([job('1'), job('2'), job('3'), job('4'), job('5')], ON, api);
  assert.equal(shown.length, 3);
  assert.deepEqual([r.sent, r.dropped], [3, 2]);
});

test('with no grant (no notifications namespace) nothing is sent and the call says so', async () => {
  const { api } = fake();
  const r = await notify([job('j1')], ON, { permissions: api.permissions });
  assert.deepEqual(r, { sent: 0, dropped: 0, skipped: 1, reason: 'no_grant' });
});

test('any other failure of show is dropped too, and never throws', async () => {
  const { api } = fake({ reject: () => ({ code: 'not_permitted' }) });
  const r = await notify([job('j1'), job('j2')], ON, api);
  assert.deepEqual([r.sent, r.dropped], [0, 2]);
});

test('texts are one line and cut to 60 and 200 code points', async () => {
  const { api, shown } = fake();
  await notify([job('j1', `${'x'.repeat(80)}\nsecond`)], ON, api);
  assert.ok([...shown[0]!.title].length <= 60 && !/[\r\n]/.test(shown[0]!.title));
  assert.ok([...(shown[0]!.body ?? '')].length <= 200 && !/[\r\n]/.test(shown[0]!.body ?? ''));
});

test('muted answers are accepted as sent', async () => {
  const { api } = fake();
  api.notifications = { show: () => Promise.resolve({ id: '1', muted: true }) };
  assert.equal((await notify([job('j1')], ON, api)).sent, 1);
});

test('diffChanges: a job that became ready, a step that left blocked, a new shortfall; nothing for what was already so', () => {
  const prev: NotifySnapshot = { ready: ['j0'], blocked: ['s1', 's2'], short: ['t1'] };
  const next: NotifySnapshot = { ready: ['j0', 'j1'], blocked: ['s2'], short: ['t1', 't2'] };
  assert.deepEqual(diffChanges(prev, next).map((c) => [c.kind, c.key]), [['jobReady', 'j1'], ['stepUnblocked', 's1'], ['stockShort', 't2']]);
  assert.deepEqual(diffChanges(next, next), []);
});

test('diffChanges: a step that vanished from the plan, or is blocked again, is not reported as unblocked', () => {
  const prev: NotifySnapshot = { ready: [], blocked: ['gone', 'still', 's1'], short: [] };
  const next: NotifySnapshot = { ready: [], blocked: ['still'], short: [], present: ['still', 's1'] };
  assert.deepEqual(diffChanges(prev, next).map((c) => [c.kind, c.key]), [['stepUnblocked', 's1']]);
});

test('diffChanges: the first snapshot (no previous) fires nothing, so a restart does not replay old alerts', () => {
  assert.deepEqual(diffChanges(null, { ready: ['j'], blocked: [], short: ['t'] }), []);
});

test('the toggle asks only when clicked: requestNotifications calls permissions.request once with notifications: true; state reads never ask', async () => {
  const { api, calls } = fake();
  assert.equal(await notificationsState(api), 'on');
  assert.equal(calls.request.length, 0);
  assert.equal(await requestNotifications(api), 'declined');
  assert.deepEqual(calls.request, [{ notifications: true }]);
});

test('notificationsState: declined when the manifest item is not granted; unavailable with no permissions namespace', async () => {
  const { api } = fake();
  api.permissions = { get: () => Promise.resolve({ granted: {}, declined: { notifications: true } }), request: () => Promise.resolve('granted' as const) };
  assert.equal(await notificationsState(api), 'declined');
  assert.equal(await notificationsState({}), 'unavailable');
  assert.equal(await requestNotifications({}), 'unavailable');
});

test('a refused permissions call is declined with the reason, not unavailable; only a missing namespace is unavailable', async () => {
  const { api } = fake();
  api.permissions = { get: () => Promise.reject(Object.assign(new Error('x'), { code: 'not_permitted' })), request: () => Promise.reject(Object.assign(new Error('y'), { code: 'rate_limited' })) };
  assert.deepEqual(await notificationsStatus(api), { state: 'declined', reason: 'not_permitted' });
  assert.deepEqual(await askNotifications(api), { state: 'declined', reason: 'rate_limited' });
  assert.equal(await requestNotifications(api), 'declined');
  assert.deepEqual(await askNotifications({}), { state: 'unavailable' });
});
