// Board-l7-ask-dock: the share switch in the Skills picker and the status line that follows it.
// Only after a consumer needed a character the picker has one switch per character row; turning it on shares that character until the page ends; the status line names
// the shared characters and stops all of them. Nothing is stored (a restart shares nothing). Invented pilots (test/fakes.ts), no real character.
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetRecord, type FakeNode } from '../fakedom.js';
import { t } from '../../src/logic/strings.js';
import { CHARS } from '../fakes.js';
import { btn, byClass, byName, byRole, fmRig, shared, type FmRig } from '../rig.js';

beforeEach(() => resetRecord());
const open: FmRig[] = [];
afterEach(() => { for (const x of open.splice(0)) x.done(); });
const mk = async (o: Parameters<typeof fmRig>[0] = {}): Promise<FmRig> => { const x = await fmRig({ release: true, ...o }); open.push(x); return x; };

const [A, B] = [CHARS[0]!, CHARS[1]!];
const sentence = (name: string): string => `Let AI Chat use ${name}'s skills, implants and fittings until Fit manager closes. What it uses goes to your AI provider.`;
const switches = (r: FmRig): FakeNode[] => byRole(r.root, 'menuitemcheckbox');
const status2 = (r: FmRig): FakeNode[] => byClass(r.root, 'fm-status').filter((f) => f.textContent.startsWith('Shared with AI Chat'));
/** Opens the share gate the way AI Chat does: a character tool call for a character that is not shared yet (answers not_shared, marks the gate). */
async function needCharacter(r: FmRig): Promise<void> {
  const a = r.app.assist();
  const res = await a.service()!.toolsCall({ tool: 'fit_evaluate', args: { eft: '[Rifter, Swap]\nGyrostabilizer II\n\n1MN Afterburner II\n\n\n', characterRef: a.refs.charRef(A.id) } }, 'dev.evecyno.aichat', { builtIn: true });
  assert.equal(res.status, 'not_shared');
  await r.settle();
}
const picker = (r: FmRig): FakeNode => byName(r.root, /^Skills:/).filter((n) => n.tagName === 'button')[0]!;
const openPicker = async (r: FmRig): Promise<FakeNode> => { picker(r).click(); await r.settle(); return byRole(r.root, 'menu').find((m) => m.getAttribute('aria-label') === 'Skills')!; };

describe('SK-11 before D19', () => {
  test('the picker is today\'s: no switch, no ST-2, nothing from L7 (the AI-off scan passes)', async () => {
    const r = await mk();
    const menu = await openPicker(r);
    assert.equal(byRole(menu, 'menuitemradio').length > 3, true);
    assert.deepEqual(switches(r), []); assert.equal(byClass(r.root, 'fm-swl').length, 0); assert.deepEqual(status2(r), []);
    await r.step('picker before D19');
  });
});

describe('SK-11 after D19', () => {
  test('one switch per character row, off, named by the sentence; the visible sentence is aria-hidden; All skills and What if have none', async () => {
    const r = await mk();
    await needCharacter(r);
    const menu = await openPicker(r);
    const sw = switches(r);
    assert.equal(sw.length, CHARS.length);
    sw.forEach((s, i) => {
      assert.equal(s.tagName, 'button'); assert.equal(s.getAttribute('type'), 'button'); assert.ok(s.classNames().includes('fm-sw'));
      assert.equal(s.getAttribute('aria-checked'), 'false');
      assert.equal(s.getAttribute('aria-label'), sentence(CHARS[i]!.name));
      const row = s.parentNode!;
      assert.deepEqual(row.classNames(), ['fm-menu-note', 'fm-swl']); assert.equal(row.tagName, 'div');
      const text = row.children[1]!;
      assert.equal(text.getAttribute('aria-hidden'), 'true'); assert.equal(text.textContent, sentence(CHARS[i]!.name));
    });
    // the row stands right after its character's item
    const kids = menu.children;
    for (const s of sw) { const prev = kids[kids.indexOf(s.parentNode!) - 1]!; assert.equal(prev.getAttribute('role'), 'menuitemradio'); assert.ok(prev.textContent.includes(CHARS[sw.indexOf(s)]!.name)); }
    for (const label of ['All skills V', 'All skills 0', 'What if…']) {
      const item = byRole(menu, 'menuitemradio').find((m) => m.textContent.trim() === label)!;
      const next = kids[kids.indexOf(item) + 1];
      assert.ok(!(next?.classNames().includes('fm-swl')), label);
    }
  });
  test('the switch appears in an open picker when D19 happens while it is open', async () => {
    const r = await mk();
    await openPicker(r);
    assert.deepEqual(switches(r), []);
    await needCharacter(r);
    assert.equal(switches(r).length, CHARS.length);
  });
  test('a trusted click shares the character: sharedCharacters gives the ref and the label, the switch is on, ST-2 names it, the menu stays open', async () => {
    const r = await mk();
    await needCharacter(r);
    await openPicker(r);
    switches(r)[0]!.dispatch('click');
    await r.settle();
    const a = r.app.assist();
    assert.deepEqual(a.state().shared, [{ ref: a.refs.charRef(A.id), label: A.name }]);
    const out = await a.service()!.sharedCharacters({}, 'dev.evecyno.aichat', { builtIn: true });
    assert.deepEqual(out.characters, [{ ref: a.refs.charRef(A.id), label: A.name }]);
    assert.equal(switches(r).length, CHARS.length, 'the menu is still open');
    assert.deepEqual(switches(r).map((s) => s.getAttribute('aria-checked')), ['true', 'false', 'false']);
    const st = status2(r);
    assert.equal(st.length, 1);
    assert.equal(st[0]!.tagName, 'footer'); assert.equal(st[0]!.getAttribute('role'), 'status');
    assert.equal(st[0]!.children[0]!.textContent, `Shared with AI Chat: ${A.name}`);
    assert.equal(byName(st[0]!, 'Stop sharing').length, 1);
    assert.equal(st[0]!.children[1]!.textContent, t('fm.st.2.act'));
  });
  test('ST-2 stands under ST-1 and lists the shared characters in the order they were shared; a switch off unshares one', async () => {
    const r = await mk();
    await needCharacter(r);
    await openPicker(r);
    switches(r)[1]!.dispatch('click'); switches(r)[0]!.dispatch('click');
    await r.settle();
    const foots = byClass(r.root, 'fm-status');
    const i2 = foots.findIndex((f) => f.textContent.startsWith('Shared with AI Chat'));
    assert.ok(i2 > 0); assert.ok(foots[i2 - 1]!.textContent.includes('Engine:'), 'ST-1 is right above');
    assert.equal(foots[i2]!.children[0]!.textContent, `Shared with AI Chat: ${B.name} and ${A.name}`);
    switches(r)[1]!.dispatch('click'); await r.settle();
    assert.equal(status2(r)[0]!.children[0]!.textContent, `Shared with AI Chat: ${A.name}`);
    assert.deepEqual(switches(r).map((s) => s.getAttribute('aria-checked')), ['true', 'false', 'false']);
  });
  test('Stop sharing clears every share, every switch and ST-2', async () => {
    const r = await mk();
    await needCharacter(r);
    await openPicker(r);
    switches(r)[0]!.dispatch('click'); switches(r)[2]!.dispatch('click'); await r.settle();
    assert.equal(r.app.assist().state().shared.length, 2);
    btn(r.root, 'Stop sharing').dispatch('click'); await r.settle();
    assert.deepEqual(r.app.assist().state().shared, []);
    assert.deepEqual(status2(r), []);
    assert.deepEqual(switches(r).map((s) => s.getAttribute('aria-checked')), ['false', 'false', 'false']);
  });
  test('an untrusted event (a script click, a synthetic key) changes nothing, for the switch and for Stop sharing', async () => {
    const r = await mk();
    await needCharacter(r);
    await openPicker(r);
    switches(r)[0]!.dispatch('click', { isTrusted: false }); await r.settle();
    assert.deepEqual(r.app.assist().state().shared, []);
    const sw = switches(r)[0]!; sw.focus();
    sw.key(' ', { isTrusted: false }); sw.key('Enter', { isTrusted: false }); await r.settle();
    assert.deepEqual(r.app.assist().state().shared, []);
    switches(r)[0]!.dispatch('click'); await r.settle();
    btn(r.root, 'Stop sharing').dispatch('click', { isTrusted: false }); await r.settle();
    assert.equal(r.app.assist().state().shared.length, 1);
  });
  test('keyboard: the arrow keys reach the switch after its character, Space and Enter toggle it and keep the menu open and the focus on it', async () => {
    const r = await mk();
    await needCharacter(r);
    const menu = await openPicker(r);
    const radios = byRole(menu, 'menuitemradio');
    const first = radios.find((m) => m.textContent.includes(A.name))!;
    first.focus();
    first.key('ArrowDown');
    assert.equal(r.doc.activeElement, switches(r)[0]); assert.equal(switches(r)[0]!.getAttribute('tabindex'), '0');
    switches(r)[0]!.key(' '); await r.settle();
    assert.equal(r.app.assist().state().shared.length, 1);
    assert.equal(r.doc.activeElement, switches(r)[0], 'focus stays on the switch after the redraw');
    assert.equal(switches(r)[0]!.getAttribute('aria-checked'), 'true');
    switches(r)[0]!.key('Enter'); await r.settle();
    assert.deepEqual(r.app.assist().state().shared, []);
    assert.equal(r.doc.activeElement, switches(r)[0]);
    assert.equal(byRole(r.root, 'menu').length, 1, 'the menu is still open');
    switches(r)[0]!.key('ArrowDown');
    assert.ok(r.doc.activeElement!.textContent.includes(B.name));
  });
  test('the visible text of a character name is not read twice: the switch row is the only place the sentence is a name', async () => {
    const r = await mk();
    await needCharacter(r);
    await openPicker(r);
    assert.equal(switches(r).length, CHARS.length);
    for (const s of switches(r)) assert.equal(s.textContent, '');
  });
});

describe('SK-11 review fixes', () => {
  test('D19 landing while the picker is open and the focus is on another pilot\'s item: the focus stays there, no switch is focused, nothing is shared', async () => {
    const r = await mk();
    const menu = await openPicker(r);
    const itemB = byRole(menu, 'menuitemradio').find((m) => m.textContent.includes(B.name))!;
    itemB.focus();
    await needCharacter(r);
    assert.equal(switches(r).length, CHARS.length);
    const at = r.doc.activeElement!;
    assert.equal(at.getAttribute('role'), 'menuitemradio'); assert.ok(at.textContent.includes(B.name));
    assert.deepEqual(switches(r).map((s) => s.getAttribute('tabindex')), ['-1', '-1', '-1']);
    at.key(' ', { isTrusted: true });
    assert.deepEqual(r.app.assist().state().shared, []);
  });
  test('a forwarded .click() (untrusted, as the menu does for Enter) on a switch shares nothing; a real key on the switch does', async () => {
    const r = await mk();
    await needCharacter(r);
    await openPicker(r);
    switches(r)[0]!.click(); await r.settle();
    assert.deepEqual(r.app.assist().state().shared, []);
    switches(r)[0]!.key('Enter'); await r.settle();
    assert.equal(r.app.assist().state().shared.length, 1);
  });
  test('Stop sharing moves the focus to the Skills button when its line goes away', async () => {
    const r = await mk();
    await needCharacter(r);
    await openPicker(r);
    switches(r)[0]!.dispatch('click'); await r.settle();
    const stop = btn(r.root, 'Stop sharing'); stop.focus(); stop.dispatch('click'); await r.settle();
    assert.equal(r.doc.activeElement, picker(r));
  });
  test('setShared before D19 or untrusted turns nothing on', async () => {
    const r = await mk();
    const a = r.app.assist();
    assert.equal(a.setShared(A.id, true, true), false); assert.deepEqual(a.state().shared, []);
    await needCharacter(r);
    assert.equal(a.setShared(A.id, true, false), false); assert.deepEqual(a.state().shared, []);
    assert.equal(a.setShared(A.id, true, true), true); assert.equal(a.state().shared.length, 1);
  });
});

describe('SK-11 and a restart', () => {
  test('a new page session has no switch and no ST-2, and nothing about shares was stored', async () => {
    const sh = shared();
    const r1 = await mk({ share: sh });
    await needCharacter(r1);
    await openPicker(r1);
    switches(r1)[0]!.dispatch('click'); await r1.settle();
    assert.equal(r1.app.assist().state().shared.length, 1);
    const before = await dump(r1);
    assert.equal(JSON.stringify(before).includes(A.name), false); assert.equal(/share/i.test(JSON.stringify(before)), false);
    r1.done(); open.splice(open.indexOf(r1), 1);
    const r2 = await mk({ share: sh });
    await openPicker(r2);
    assert.deepEqual(switches(r2), []); assert.deepEqual(status2(r2), []); assert.deepEqual(r2.app.assist().state().shared, []);
    assert.deepEqual(await dump(r2), before, 'the storage keys and values are the same');
    await r2.step('after a restart');
  });
});
async function dump(r: FmRig): Promise<Array<[string, unknown]>> {
  const keys = (await r.storage.keys()).sort();
  return Promise.all(keys.map(async (k): Promise<[string, unknown]> => [k, await r.storage.get({ key: k })]));
}
