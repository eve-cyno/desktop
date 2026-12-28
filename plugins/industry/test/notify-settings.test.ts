// The Notifications settings panel on the fake DOM: the master switch and its five permission states, the per-kind switches in settings.notifications,
// and the one call that asks the host for the grant, made from the switch's click only. Strings and attributes only (never a DOM node in deepEqual).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc, mount } from './fakedom.js';
import type { El } from './fakedom.js';
import { mountNotify } from '../src/ui/notify-settings.js';
import type { NotifyDeps } from '../src/ui/notify-settings.js';
import { mountProjects } from '../src/ui/projects.js';
import type { ProjectsDeps } from '../src/ui/projects.js';
import type { NotifyApi } from '../src/track/notify.js';

const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const one = (root: El, t: string): El => { const x = byT(root, t); assert.equal(x.length, 1, `${t} x${x.length}`); return x[0]!; };
const tick = (): Promise<void> => new Promise((f) => setTimeout(f, 0));

function rig(o: { reject?: string; granted?: boolean; none?: boolean; answer?: Promise<'granted' | 'declined'>; settings?: Record<string, unknown> } = {}) {
  (globalThis as { document: unknown }).document = doc;
  const calls = { request: 0, get: 0 };
  const settings: Record<string, unknown> = { ...(o.settings ?? {}) };
  const writes: Array<Record<string, unknown>> = [];
  const api: NotifyApi = o.none === true ? {} : {
    permissions: {
      get: () => { calls.get++; if (o.reject !== undefined) return Promise.reject(Object.assign(new Error('no'), { code: o.reject })); return Promise.resolve({ granted: { notifications: o.granted === true }, declined: {} }); },
      request: () => { calls.request++; if (o.reject !== undefined) return Promise.reject(Object.assign(new Error('no'), { code: o.reject })); return o.answer ?? Promise.resolve('declined' as const); },
    },
  };
  const deps = {
    api,
    store: { getSettings: () => ({ ...settings }), setSettings: (s: Record<string, unknown>) => { writes.push(s); Object.keys(settings).forEach((k) => delete settings[k]); Object.assign(settings, s); return Promise.resolve(); } },
  } as unknown as NotifyDeps;
  const p = mountNotify(deps);
  return { p, calls, writes, settings, el: p.el as unknown as El };
}
const sw = (r: { el: El }): El => one(r.el, 'notify-toggle');
const dis = (e: El): boolean => e.getAttribute('disabled') !== null;

test('the panel is the board section: the heading, the switch, the note, the three events, the rate note', async () => {
  const r = rig();
  await r.p.ready;
  assert.equal(r.el.getAttribute('data-t'), 'notify-settings');
  assert.equal(r.el.getAttribute('aria-label'), 'Notifications');
  assert.equal(r.el.kids[0]!.textContent, 'Notifications');
  assert.equal(sw(r).getAttribute('role'), 'switch');
  assert.equal(sw(r).textContent, 'Desktop notifications');
  assert.deepEqual(byT(r.el, 'notify-event').map((x) => x.getAttribute('data-id')), ['job-finished', 'step-unblocked', 'stock-short']);
  assert.deepEqual(byT(r.el, 'notify-event').map((x) => x.textContent), [
    'Job ready an ESI job of a project is ready to deliver', 'Step unblocked a blocked step can start', 'Stock short a running plan needs more than free stock holds']);
  assert.equal(r.el.textContent.endsWith('Off by default. At most 3 at once, then one every 10 s.'), true);
});

test('not granted: Off, the kind switches disabled, and nothing asked until the click', async () => {
  const r = rig();
  await r.p.ready;
  assert.equal(one(r.el, 'notify-permission').getAttribute('data-s'), 'off');
  assert.equal(one(r.el, 'notify-permission').textContent, 'Off: alerts show in this page only. Switch on to ask the host for desktop notifications.');
  assert.equal(sw(r).getAttribute('aria-checked'), 'false');
  assert.equal(one(r.el, 'notify-permission').getAttribute('data-k'), null);
  assert.equal(dis(sw(r)), false);
  assert.deepEqual(byT(r.el, 'notify-event').map((x) => dis(x.kids[0]!)), [true, true, true]);
  assert.equal(r.calls.request, 0, 'permissions.request is for the click');
});

test('granted: On, an unset kind is on, a false one is off, and the kind switches work', async () => {
  const r = rig({ granted: true, settings: { priority: ['p1'], notifications: { stockShort: false } } });
  await r.p.ready;
  assert.equal(one(r.el, 'notify-permission').getAttribute('data-s'), 'on');
  assert.equal(one(r.el, 'notify-permission').textContent, 'On: desktop notifications for the kinds ticked below.');
  assert.equal(sw(r).getAttribute('aria-checked'), 'true');
  const boxes = byT(r.el, 'notify-event').map((x) => x.kids[0]!);
  assert.deepEqual(boxes.map((b) => b.checked), [true, true, false]);
  assert.deepEqual(boxes.map(dis), [false, false, false]);
  boxes[0]!.checked = false;
  boxes[0]!.fire('change');
  await tick();
  assert.deepEqual(r.writes[0]!.notifications, { stockShort: false, jobFinished: false });
  assert.deepEqual(r.writes[0]!.priority, ['p1'], 'the other settings stay');
  boxes[2]!.checked = true;
  boxes[2]!.fire('change');
  await tick();
  assert.deepEqual(r.writes[1]!.notifications, { stockShort: true, jobFinished: false });
  assert.equal(r.calls.request, 0);
});

test('the switch asks once, shows requesting while it waits, then declined with the board reason', async () => {
  let answer!: (v: 'granted' | 'declined') => void;
  const r = rig({ answer: new Promise((f) => { answer = f; }) });
  await r.p.ready;
  sw(r).fire('click');
  assert.equal(r.calls.request, 1);
  assert.equal(one(r.el, 'notify-permission').getAttribute('data-s'), 'requesting');
  assert.equal(one(r.el, 'notify-permission').textContent, 'Asking for permission… Until the answer comes, alerts show in this page.');
  assert.equal(sw(r).getAttribute('aria-checked'), 'true');
  assert.equal(sw(r).getAttribute('aria-busy'), 'true');
  sw(r).fire('click');
  assert.equal(r.calls.request, 1, 'a second click while asking asks nothing');
  answer('declined');
  await tick();
  const n = one(r.el, 'notify-permission');
  assert.equal(n.getAttribute('data-s'), 'declined');
  assert.equal(n.getAttribute('data-k'), 'warn');
  assert.equal(n.getAttribute('role'), 'status');
  assert.equal(n.textContent, "Notifications were declined. Alerts stay in this page. Allow them in the host's plugin permissions.");
  assert.equal(sw(r).getAttribute('aria-checked'), 'false');
  assert.equal(sw(r).getAttribute('aria-busy'), null);
});

test('a granted answer turns it On; no permissions namespace is Unavailable with a disabled switch that asks nothing', async () => {
  const g = rig({ answer: Promise.resolve('granted') });
  await g.p.ready;
  sw(g).fire('click');
  await tick();
  assert.equal(one(g.el, 'notify-permission').getAttribute('data-s'), 'on');
  assert.deepEqual(byT(g.el, 'notify-event').map((x) => dis(x.kids[0]!)), [false, false, false]);
  const u = rig({ none: true });
  await u.p.ready;
  assert.equal(one(u.el, 'notify-permission').getAttribute('data-s'), 'unavailable');
  assert.equal(one(u.el, 'notify-permission').textContent, 'Not available: this host has no notifications for plugins. Alerts stay in this page.');
  assert.equal(dis(sw(u)), true);
  assert.equal(sw(u).getAttribute('aria-checked'), 'false');
  sw(u).fire('click');
  assert.equal(u.calls.request, 0);
});

test('Projects: Notifications in the bar opens the panel before the tabs and closes it again; focus goes to its switch; no panel dep, no button', async () => {
  const r = rig({ granted: true });
  await r.p.ready;
  const mk = (withPanel: boolean) => {
    const root = mount(doc.createElement('div'));
    const tools = mount(doc.createElement('div'));
    const deps = { store: { getProjectIndex: () => [], getFacts: () => [] }, onNew: () => undefined, tools: tools as unknown as HTMLElement, ...(withPanel ? { notify: r.p.el } : {}) } as unknown as ProjectsDeps;
    mountProjects(root as unknown as HTMLElement, deps).refresh();
    return { root, tools };
  };
  assert.equal(byT(mk(false).tools, 'notify-open').length, 0);
  const m = mk(true);
  assert.equal(byT(m.root, 'notify-settings').length, 0, 'closed at first');
  one(m.tools, 'notify-open').fire('click');
  assert.equal(byT(m.root, 'notify-settings').length, 1);
  assert.equal(m.root.kids[0]!.getAttribute('data-t'), 'notify-settings', 'before the tabs');
  assert.equal(doc.activeElement === sw(r), true, 'focus on the switch');
  assert.equal(one(m.tools, 'notify-open').getAttribute('aria-expanded'), 'true');
  one(m.tools, 'notify-open').fire('click');
  assert.equal(byT(m.root, 'notify-settings').length, 0);
});

test('a refused permissions read shows Off with the reason and a usable switch; a refused ask shows Declined with the reason', async () => {
  const r = rig({ reject: 'not_permitted' });
  await r.p.ready;
  const n = one(r.el, 'notify-permission');
  assert.equal(n.getAttribute('data-s'), 'off');
  assert.equal(n.textContent.endsWith('The host did not allow it.'), true);
  assert.equal(n.textContent.includes('not_permitted'), false, 'no raw host code');
  assert.equal(dis(sw(r)), false);
  sw(r).fire('click');
  await tick();
  const d = one(r.el, 'notify-permission');
  assert.equal(d.getAttribute('data-s'), 'declined');
  assert.equal(d.textContent.endsWith('The host did not allow it.'), true);
  assert.equal(d.textContent.includes('not_permitted'), false, 'no raw host code');
  assert.equal(dis(sw(r)), false);
});

test('M7 smoke: the footer says Off by default only while the state is not On; On says alerts are on', async () => {
  const off = rig();
  await off.p.ready;
  assert.equal(off.el.textContent.includes('Off by default'), true);
  const on = rig({ granted: true });
  await on.p.ready;
  assert.equal(on.el.textContent.includes('Off by default'), false);
  assert.equal(on.el.textContent.endsWith('Alerts are on. At most 3 at once, then one every 10 s. Switch off above.'), true);
});
