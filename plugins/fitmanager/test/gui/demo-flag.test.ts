// status.demo (dev builds on the fake engine) must be drawn, with the existing elements only: the engine word of the status line and the "All skills V"
// label. A release build has status.demo null and shows no demo text. Divergence note: copy-only change, no new element, class or attribute.
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts, drawnOffBoards } from '../boards.js';
import { byClass, resetRecord, type FakeNode } from '../fakedom.js';
import { t } from '../../src/logic/strings.js';
import { statusLines } from '../../src/pages/status-view.js';
import { mount } from '../../src/pages/rail-view.js';
import type { AppState } from '../../src/app/app.js';
import { asDoc, asEl, rig, VALID } from './railrig.js';
import { makeDom } from '../fakedom.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(drawnOffBoards(facts), []); });

const status = (demo: string | null): AppState['status'] => {
  const x = { n: 3, esi: t('fm.st.1.esi', { ok: 3 }), community: t('fm.st.1.community.trial'), engine: t('fm.st.1.engine.ready') };
  return { ...x, text: t('fm.st.1', x), demo };
};
const lines = (demo: string | null): string[] => {
  const { doc } = makeDom();
  return statusLines(asDoc(doc), { offline: false, backend: 'host', status: status(demo), characters: { list: [] } } as unknown as AppState).map((l) => l.textContent);
};

describe('#11 the demo engine is flagged', () => {
  test('ST-1 names the demo numbers in place of the engine word', () => {
    const [l] = lines(t('fm.st.demo'));
    assert.ok(l!.includes(t('fm.st.demo')), l);
    assert.ok(!l!.includes(`Engine: ${t('fm.st.1.engine.ready')}`), l);
    assert.ok(l!.startsWith('3 fits · ESI: '), l);
  });
  test('a stopped or starting engine is not hidden behind the demo text', () => {
    const { doc } = makeDom();
    for (const engine of [t('fm.st.1.engine.stopped'), t('fm.st.1.engine.starting')]) {
      const x = { n: 3, esi: t('fm.st.1.esi', { ok: 3 }), community: t('fm.st.1.community.trial'), engine };
      const [l] = statusLines(asDoc(doc), { offline: false, backend: 'host', status: { ...x, text: t('fm.st.1', x), demo: t('fm.st.demo') }, characters: { list: [] } } as unknown as AppState);
      assert.ok(l!.textContent.endsWith(`Engine: ${engine}`), l!.textContent);
    }
  });
  test('a release build (demo null) shows the plain ST-1 and no demo text anywhere', () => {
    const [l] = lines(null);
    assert.equal(l, status(null).text);
    assert.ok(!/demo/i.test(l!));
  });
  test('ED-9 header: the label stays "All skills V"; the Demo flag follows it only for the demo engine (MN-12)', async () => {
    for (const demo of [t('fm.st.demo'), null]) {
      resetRecord();
      const r = await rig(VALID(), 'ready');
      (r.app as unknown as { state(): unknown }).state = () => ({ status: status(demo) });
      mount(asDoc(r.doc), asEl(r.root), r.app);
      assert.equal(byClass(r.root, 'fm-skl')[0]!.textContent.trim(), t('fm.ed.9.allV'));
      const flags = byClass(r.root, 'fm-flag').filter((b) => b.getAttribute('data-flag') === 'demo');
      assert.equal(flags.length, demo === null ? 0 : 1);
    }
  });
  test('MN-12: the flag is a button "Demo" named "Demo: details", between the label and Skills; focus or hover shows the tooltip, Escape and blur remove it', async () => {
    const r = await rig(VALID(), 'ready');
    (r.app as unknown as { state(): unknown }).state = () => ({ status: status(t('fm.st.demo')) });
    mount(asDoc(r.doc), asEl(r.root), r.app, { openSkills: () => undefined });
    const head = byClass(r.root, 'fm-rail-h')[0]!;
    const flag = byClass(head, 'fm-flag')[0]!;
    assert.equal(flag.tagName, 'button');
    assert.equal(flag.textContent, 'Demo'); assert.equal(flag.getAttribute('aria-label'), 'Demo: details'); assert.equal(flag.getAttribute('data-flag'), 'demo');
    assert.deepEqual(head.children.map((c) => (c.classList.contains('fm-skl') ? 'label' : c.classList.contains('fm-flag') ? 'flag' : 'button')), ['label', 'flag', 'button']);
    assert.equal(byClass(r.root, 'fm-tip').length, 0);
    flag.focus();
    const tip = byClass(r.root, 'fm-tip')[0]!;
    assert.equal(tip.getAttribute('role'), 'tooltip');
    assert.equal(tip.textContent, 'Demo numbers from the development build. They are not real fitting results.');
    flag.key('Escape');
    assert.equal(byClass(r.root, 'fm-tip').length, 0);
    flag.dispatch('mouseenter'); assert.equal(byClass(r.root, 'fm-tip').length, 1);
    flag.dispatch('mouseleave'); assert.equal(byClass(r.root, 'fm-tip').length, 0);
  });
});

describe('MN-13 the status line of the demo engine', () => {
  test('the words say "Engine: demo numbers (development build)" and the dot is warn; a release build keeps the ok dot', () => {
    const { doc } = makeDom();
    const of = (demo: string | null): FakeNode => statusLines(asDoc(doc), { offline: false, backend: 'host', status: status(demo), characters: { list: [] } } as unknown as AppState)[0] as unknown as FakeNode;
    const on = of(t('fm.st.demo'));
    assert.ok(on.textContent.endsWith('Engine: demo numbers (development build)'), on.textContent);
    assert.equal(byClass(on, 'fm-dot')[0]!.getAttribute('data-tone'), 'warn');
    assert.equal(byClass(of(null), 'fm-dot')[0]!.getAttribute('data-tone'), 'ok');
  });
});

describe('T11.8 ES-1: a refresh puts the spinner in the place of the dot', () => {
  const draw = (refreshing: boolean) => {
    const { doc } = makeDom();
    const x = { n: 3, esi: t('fm.st.1.esi.reading', { done: 7, total: 20 }), community: t('fm.st.1.community.trial'), engine: t('fm.st.1.engine.ready') };
    return statusLines(asDoc(doc), { offline: false, backend: 'host', refreshing, status: { ...x, text: t('fm.st.1', x), demo: null }, characters: { list: [] } } as unknown as AppState)[0]!;
  };
  test('while it runs: fm-spin, no fm-dot, the text as given', () => {
    const l = draw(true) as unknown as FakeNode;
    assert.equal(byClass(l, 'fm-spin').length, 1);
    assert.equal(byClass(l, 'fm-dot').length, 0);
    assert.match(l.textContent, /ESI: reading 7 of 20 · Community/);
  });
  test('idle: the dot, no spinner', () => {
    const l = draw(false) as unknown as FakeNode;
    assert.equal(byClass(l, 'fm-spin').length, 0);
    assert.equal(byClass(l, 'fm-dot').length, 1);
  });
});
