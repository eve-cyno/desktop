// The Ask field (board-l7-ask-dock-2026-11-11). Fakedom, the real app and shell, a fake AI Chat on the services port.
// The walk: two fits checked, Fly as pilot, the share question -> Share, running, a question answered, a batch, proposals under their request, Accept, Cancel -> cancelled; `askInfo` not ready -> absent;
// a restart without AI Chat -> no field; a script's click sends nothing. The ask text is the user's own: it reaches `askStart` and nothing else. Synthetic ids and names only.
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mount } from '../../src/pages/shell-view.js';
import { T0 } from '../clock.js';
import { RECORD, makeDom, resetRecord, type FakeNode } from '../fakedom.js';
import { CHARS, fakeServices, rejection, type FakeServices } from '../fakes.js';
import { fmRig, seedLocal, FIT_A, FIT_B, FIT_C, byClass, byName, shared, type FmRig, type Shared } from '../rig.js';
import { asDoc, asEl, override } from './shellrig.js';
import { makeHostStore, probe } from '../harness.js';
import type { LibraryStore } from '../../src/store/types.js';

beforeEach(() => resetRecord());
const open: FmRig[] = [];
afterEach(() => { for (const x of open.splice(0)) x.done(); });

const AI = 'dev.evecyno.aichat';
const PILOT_A = CHARS[0]!;                                              // 9990001 "Fixture Pilot A"
const PILOT_B = CHARS[1]!;
const SENTINEL = 'sentinel ask text 7f3a';
const REPLY = 'sentinel reply text 91bc';
const TEXT = `Refit these for the pilot, ${SENTINEL}. Keep the tank if you can.`;

type Answer = (p: Record<string, unknown>) => unknown;
const defaults = (): Record<string, Answer> => ({
  askInfo: () => ({ ready: true, needsGesture: false }), askStart: () => ({ status: 'started', askId: 'ask-1' }), askReply: () => ({ status: 'ok' }), askCancel: () => ({ status: 'ok' }), askStatus: () => ({ state: 'running' }),
});
interface Opts { answers?: Record<string, Answer>; esi?: 'fixture' | 'none'; share?: Shared; store?: LibraryStore; local?: string[]; services?: FakeServices; mountShell?: boolean }
async function mk(o: Opts = {}): Promise<FmRig & { answers: Record<string, Answer> }> {
  const answers = { ...defaults(), ...o.answers };
  const services = o.services ?? fakeServices({ aichat: (m, p) => { const f = answers[m]; if (f === undefined) throw rejection('not_found', 'no answer'); return f(p as Record<string, unknown>); } });
  const r = await fmRig({ services, allowTraffic: true, esi: o.esi ?? 'none', ...(o.share ? { share: o.share } : {}), ...(o.store ? { openStore: async () => o.store! } : {}), ...(o.mountShell === false ? { mountShell: false } : {}) });
  open.push(r);
  if (o.local) await seedLocal(r, ...o.local);
  return Object.assign(r, { answers });
}

const press = (n: FakeNode): void => { n.dispatch('click'); };
const typeIn = (n: FakeNode, v: string): void => { n.value = v; n.dispatch('input'); };
const settleAll = async (r: FmRig): Promise<void> => { await r.settle(); await r.settle(); };
/** The page read the services listing at start; this only lets everything settle. */
const wake = async (r: FmRig): Promise<void> => { await settleAll(r); };
/** The window gains focus (the fake document has no window: the view listens on the document then). */
const winFocus = async (r: FmRig): Promise<void> => { r.root.dispatch('focus'); await settleAll(r); };
const bar = (r: FmRig): FakeNode | undefined => byClass(r.root, 'fm-ask')[0];
const field = (r: FmRig): FakeNode => byClass(r.root, 'fm-ask-in').find((n) => n.getAttribute('id') === 'fm-ask-in')!;
const mainBtn = (r: FmRig): FakeNode => byClass(bar(r)!, 'fm-ask-r')[0]!.children.find((n) => n.tagName === 'button')!;
const msg = (r: FmRig): FakeNode | undefined => bar(r) === undefined ? undefined : byClass(bar(r)!, 'fm-msg')[0];
const ctxLine = (r: FmRig): string => bar(r)!.children.find((n) => n.getAttribute('id') === 'fm-ask-ctx')!.textContent;
const msgText = (r: FmRig): string => msg(r)?.children.map((n) => n.textContent).join(' | ') ?? '';
const btnsOf = (n: FakeNode): string[] => byClass(n, 'fm-acts')[0]?.children.map((b) => b.textContent) ?? [];
const act = (scope: FakeNode, name: string): FakeNode => { const b = byName(scope, name).filter((n) => n.tagName === 'button'); assert.equal(b.length, 1, `one button "${name}", found ${b.length}`); return b[0]!; };
const calls = (r: FmRig, method: string): Array<Record<string, unknown>> => r.services.calls.filter((c) => c.method === method).map((c) => c.params as Record<string, unknown>);
const svc = (r: FmRig) => r.app.assist().service()!;
const push = (r: FmRig, u: Record<string, unknown>) => svc(r).askUpdate({ askId: 'ask-1', ...u } as never, AI, { builtIn: true });
const EFT = '[Rifter, Swap]\nGyrostabilizer II\n\n1MN Afterburner II\n\n\n';
const submit = (r: FmRig, title: string, askId = 'ask-1') => svc(r).proposalSubmit({ title, kind: 'edit', eft: EFT, askId } as never, AI, { builtIn: true });

async function localIds(r: FmRig): Promise<string[]> {
  await r.app.expand('root:local'); await r.app.expand('folder:@unfiled'); await r.settle();
  return r.app.tree()!.flatten().flatMap((x) => (x.node?.row?.kind === 'fit' ? [x.node.row.id] : []));
}
/** Two fits checked, the field woken and focused (askInfo called once). */
async function ready(r: FmRig, o: { pilot?: number; picks?: number } = {}): Promise<void> {
  const ids = await localIds(r);
  for (const id of ids.slice(0, o.picks ?? 2)) r.app.togglePick(id);
  if (o.pilot !== undefined) r.app.skills().setShown({ kind: 'character', characterId: o.pilot });
  await wake(r);
  field(r).focus(); await settleAll(r);
}
/** Types the text and presses Ask (a person's click). */
async function ask(r: FmRig, text = TEXT): Promise<void> { typeIn(field(r), text); press(mainBtn(r)); await settleAll(r); }

describe('AQ-3: the field is drawn from the services listing (read at start), and askInfo waits for the first focus', () => {
  test('without AI Chat: ONE listing read at start, zero service calls, zero handler runs, zero askInfo, nothing drawn (the AI-off scan runs on every step)', async () => {
    const r = await fmRig(); open.push(r);
    await r.step('start');
    assert.equal(r.services.availableCalls, 1, 'the read happens at start');
    assert.deepEqual([r.services.calls, r.services.invocations], [[], []]);
    assert.equal(bar(r), undefined);
    r.root.dispatch('pointerdown'); r.root.dispatch('keydown', { key: 'a' }); await winFocus(r); await r.step('after gestures');
    assert.equal(r.services.availableCalls, 1, 'one read, whatever the person does');
    assert.deepEqual([r.services.calls, r.services.invocations], [[], []]);
    assert.equal(bar(r), undefined);
  });
  test('a listing that names only other interfaces (AI Chat absent as a key, as when it is switched off or revoked): nothing drawn, zero calls, zero askInfo', async () => {
    const services = fakeServices();
    services.available = async () => { services.availableCalls++; return { 'other.service': '1.0.0' }; };
    const r = await fmRig({ services }); open.push(r);
    await r.step('start');
    assert.equal(services.availableCalls, 1);
    assert.deepEqual([services.calls, services.invocations], [[], []]);
    assert.equal(bar(r), undefined);
    await winFocus(r); await r.step('after a window focus');
    assert.deepEqual([services.calls, services.invocations], [[], []]);
    assert.equal(bar(r), undefined);
  });
  test('with AI Chat listed: the field is drawn at start from the listing alone; the first focus calls askInfo, a later one within a minute does not', async () => {
    const r = await mk({ local: [FIT_A, FIT_B] });
    assert.equal(r.services.availableCalls, 1); assert.equal(r.services.calls.length, 0, 'no askInfo at start');
    assert.ok(bar(r), 'drawn at start, before any gesture');
    for (const id of (await localIds(r)).slice(0, 2)) r.app.togglePick(id);
    await wake(r);
    await winFocus(r);
    assert.equal(r.services.calls.length, 0, 'a window focus before the first askInfo calls nothing (Risk 1)');
    field(r).focus(); await settleAll(r);
    assert.equal(calls(r, 'askInfo').length, 1);
    field(r).blur(); field(r).focus(); await settleAll(r);
    assert.equal(calls(r, 'askInfo').length, 1, 'at most once a minute');
    await r.clock.advance(61_000); field(r).blur(); field(r).focus(); await settleAll(r);
    assert.equal(calls(r, 'askInfo').length, 2);
  });
  test('askInfo not ready: the field is gone after the first focus and the focus returns to the element that had it; a provider that appears brings the field back on the next window focus', async () => {
    const r = await mk({ local: [FIT_A], answers: { askInfo: () => ({ ready: false, reason: 'no_provider', needsGesture: false }) } });
    await wake(r);
    assert.ok(bar(r));
    const before = r.root.querySelector('input[type="search"]')!;
    before.focus();
    field(r).focus(); await settleAll(r);
    assert.equal(bar(r), undefined, 'AQ-3: nothing drawn');
    assert.equal(r.doc.activeElement, before, 'the focus is not dropped to the body');
    assert.deepEqual([calls(r, 'askStart').length, calls(r, 'askReply').length], [0, 0]);
    r.answers['askInfo'] = () => ({ ready: true, needsGesture: false });
    await winFocus(r);
    assert.equal(bar(r), undefined, 'rate-limited: a minute has not passed');
    await r.clock.advance(61_000); await winFocus(r);
    assert.ok(bar(r), 'the field comes back');
  });
  test('a window focus while an ask runs and focus is elsewhere detects AQ-14', async () => {
    const r = await mk({ local: [FIT_A] });
    await ready(r, { picks: 1 }); await ask(r);
    r.answers['askStatus'] = () => ({ state: 'failed', reason: 'unknown_ask' });
    const other = r.root.querySelector('input[type="search"]')!; other.focus();
    await r.clock.advance(61_000); await winFocus(r);
    assert.equal(msg(r)!.children[0]!.textContent, 'AI Chat stopped before it answered. Proposals that already arrived stay in the dock.');
    assert.equal(r.doc.activeElement, other);
  });
  test('Ask pressed before the text box was ever focused sends nothing (L7b: Ask is disabled until askInfo has answered)', async () => {
    const r = await mk({ local: [FIT_A] });
    for (const id of (await localIds(r)).slice(0, 1)) r.app.togglePick(id);
    await wake(r);
    typeIn(field(r), TEXT);
    assert.equal(calls(r, 'askInfo').length, 0);
    press(mainBtn(r)); await settleAll(r);
    assert.equal(calls(r, 'askStart').length, 0);
  });
  test('a restart without AI Chat (same storage): no field, no class, no call', async () => {
    const sh = shared();
    const a = await mk({ share: sh, local: [FIT_A] });
    await ready(a, { picks: 1 });
    assert.ok(bar(a));
    a.done(); open.splice(open.indexOf(a), 1);
    const b = await fmRig({ share: sh }); open.push(b);
    await wake(b); await b.step('restart without AI Chat');
    assert.equal(bar(b), undefined);
    assert.deepEqual([b.services.calls, b.services.invocations], [[], []]);
  });
});

describe('AQ-1, AQ-2: the field, its label, its context line, and where it stands', () => {
  test('markup of the board: section.fm-ask between main and the status lines, the disclaimer last; label for, textarea with placeholder and aria-describedby, the context line', async () => {
    const r = await mk({ local: [FIT_A, FIT_B] });
    await ready(r);
    const b = bar(r)!;
    assert.equal(b.tagName, 'section'); assert.equal(b.getAttribute('aria-label'), 'Ask about these fits');
    const kids = r.root.children;
    const iMain = kids.findIndex((k) => k.classNames().includes('fm-main')); const iAsk = kids.indexOf(b);
    assert.equal(iAsk, iMain + 1, 'right after main');
    assert.ok(kids[kids.length - 1]!.classNames().includes('fm-legal'), 'the disclaimer stays last');
    assert.deepEqual(kids.slice(iAsk + 1, -1).map((k) => k.classNames().join(' ')).filter((c) => c !== 'fm-status' && c !== ''), [], 'only status lines (and the classless dialog hosts, which are absolute) between the field and the disclaimer');
    const row = byClass(b, 'fm-ask-r')[0]!;
    const [label, area, btn] = row.children;
    assert.deepEqual([label!.tagName, label!.classNames(), label!.getAttribute('for'), label!.textContent], ['label', ['fm-ask-l'], 'fm-ask-in', 'Ask about these fits']);
    assert.deepEqual([area!.tagName, area!.classNames(), area!.getAttribute('id'), area!.getAttribute('rows'), area!.getAttribute('placeholder'), area!.getAttribute('aria-describedby')],
      ['textarea', ['fm-ask-in'], 'fm-ask-in', '1', 'For example: refit for this character, it lacks CPU', 'fm-ask-ctx']);
    assert.deepEqual([btn!.tagName, btn!.classNames(), btn!.textContent, btn!.getAttribute('type')], ['button', ['fm-btn', 'is-pri'], 'Ask', 'button']);
    const ctx = b.children.find((n) => n.getAttribute('id') === 'fm-ask-ctx')!;
    assert.deepEqual([ctx.tagName, ctx.classNames(), ctx.textContent], ['p', ['fm-ask-c'], '2 fits \u00b7 as All skills V']);
    assert.equal(msg(r), undefined);
  });
  test('the context line follows the selection and the pilot: one fit, Fly as pilot, the open fit when nothing is checked', async () => {
    const r = await mk({ local: [FIT_A, FIT_B], esi: 'fixture' });
    const ids = await localIds(r);
    await wake(r);
    r.app.togglePick(ids[0]!); await settleAll(r);
    assert.equal(ctxLine(r), '1 fit \u00b7 as All skills V');
    r.app.togglePick(ids[1]!); r.app.skills().setShown({ kind: 'character', characterId: PILOT_A.id }); await settleAll(r);
    assert.equal(ctxLine(r), `2 fits \u00b7 as ${PILOT_A.name}`);
    r.app.skills().setShown({ kind: 'allZero' }); await settleAll(r);
    assert.equal(ctxLine(r), '2 fits \u00b7 as All skills 0');
    r.app.clearPicks(); await settleAll(r);
    assert.match(ctxLine(r), /^(1 fit \u00b7 as All skills 0|Select fits)/, 'with no pick the open fit (if any) is the context');
  });
  test('AQ-2: nothing checked and no fit open: the line and a disabled Ask', async () => {
    const r = await mk();
    await wake(r);
    assert.equal(ctxLine(r), 'Select fits in the library, or open one, to ask about them.');
    assert.equal(mainBtn(r).hasAttribute('disabled'), true);
    typeIn(field(r), 'x'); assert.equal(mainBtn(r).hasAttribute('disabled'), true);
  });
  test('Ask is disabled while the text is empty or blank; the hint of the field is the placeholder only', async () => {
    const r = await mk({ local: [FIT_A] });
    await ready(r, { picks: 1 });
    assert.equal(mainBtn(r).hasAttribute('disabled'), true);
    typeIn(field(r), '   '); assert.equal(mainBtn(r).hasAttribute('disabled'), true);
    typeIn(field(r), 'x'); assert.equal(mainBtn(r).hasAttribute('disabled'), false);
  });
});

describe('AQ-12, AQ-13, Claude Code', () => {
  test('AQ-13: over 2,000 characters shows the counter {n}/2,000 (fm-ask-n, named by aria-describedby) and disables Ask; at 2,000 it is quiet', async () => {
    const r = await mk({ local: [FIT_A] });
    await ready(r, { picks: 1 });
    typeIn(field(r), 'a'.repeat(2000));
    assert.equal(byClass(bar(r)!, 'fm-ask-n').length, 0); assert.equal(mainBtn(r).hasAttribute('disabled'), false);
    typeIn(field(r), 'a'.repeat(2140));
    const n = byClass(bar(r)!, 'fm-ask-n')[0]!;
    assert.deepEqual([n.getAttribute('id'), n.textContent, n.classNames()], ['fm-ask-n', '2,140/2,000', ['fm-ask-n', 'is-over']]);
    assert.equal(field(r).getAttribute('aria-describedby'), 'fm-ask-ctx fm-ask-n');
    assert.equal(mainBtn(r).hasAttribute('disabled'), true);
    press(mainBtn(r)); await settleAll(r);
    assert.equal(calls(r, 'askStart').length, 0);
    typeIn(field(r), 'short');
    assert.equal(byClass(bar(r)!, 'fm-ask-n').length, 0); assert.equal(field(r).getAttribute('aria-describedby'), 'fm-ask-ctx');
  });
  test('AQ-12: over 2,000 fits checked: the message, Ask disabled, nothing sent', async () => {
    const r = await mk({ local: [FIT_A], mountShell: false });
    const ids = Array.from({ length: 2412 }, (_, i) => `local/fit-${i}`);
    const app = override(r.app, { picks: ids });
    mount(asDoc(r.doc), asEl(r.root), app, { clock: r.clock, copyText: () => true });
    await wake(r); field(r).focus(); await settleAll(r);
    assert.equal(ctxLine(r), '2,412 fits \u00b7 as All skills V');
    assert.equal(msgText(r), 'Ask works on up to 2,000 selected fits at a time. Select fewer.');
    assert.equal(msg(r)!.getAttribute('data-tone'), 'warn');
    typeIn(field(r), 'x'); assert.equal(mainBtn(r).hasAttribute('disabled'), true);
  });
  test('Claude Code as AI Chat\'s provider: the field works, the call carries the grant; a synthetic click sends nothing', async () => {
    const r = await mk({ local: [FIT_A], answers: { askInfo: () => ({ ready: true, needsGesture: true }) } });
    await ready(r, { picks: 1 });
    assert.equal(msg(r), undefined);
    typeIn(field(r), 'x'); assert.equal(mainBtn(r).hasAttribute('disabled'), false);
    mainBtn(r).dispatch('click', { isTrusted: false }); await settleAll(r);
    assert.equal(calls(r, 'askStart').length, 0);
    press(mainBtn(r)); await settleAll(r);
    assert.equal(calls(r, 'askStart').length, 1);
    assert.deepEqual(r.services.calls.filter((c) => c.method === 'askStart').map((c) => c.gesture), ['grant']);
  });
});

describe('markup pins', () => {
  test('for and aria-describedby name the four port ids only; every id drawn is one of them', async () => {
    const r = await mk({ local: [FIT_A] });
    await ready(r, { picks: 1 }); typeIn(field(r), 'a'.repeat(2100)); await ask(r, 'x'); await push(r, { state: 'question', question: 'Which?' }); await settleAll(r);
    const ports = new Set(['fm-ask-in', 'fm-ask-ctx', 'fm-ask-n', 'fm-ask-q']);
    for (const v of [...(RECORD.attrs.get('for') ?? []), ...[...(RECORD.attrs.get('aria-describedby') ?? [])].flatMap((x) => x.split(' '))]) assert.ok(ports.has(v), v);
    for (const v of RECORD.attrs.get('id') ?? []) assert.ok(ports.has(v) || /^fa-l\d+$/.test(v), v);
  });
});

describe('trust: only a person sends', () => {
  test('a script\'s click sends nothing; an untrusted Enter sends nothing; Shift+Enter is a new line; a trusted Enter sends', async () => {
    const r = await mk({ local: [FIT_A] });
    await ready(r, { picks: 1 });
    typeIn(field(r), TEXT);
    mainBtn(r).click(); await settleAll(r);
    assert.equal(calls(r, 'askStart').length, 0, 'a script\'s click');
    const untrusted = field(r).dispatch('keydown', { key: 'Enter', isTrusted: false }); await settleAll(r);
    assert.equal(calls(r, 'askStart').length, 0, 'a script\'s key');
    assert.equal(untrusted.defaultPrevented, false);
    const shift = field(r).dispatch('keydown', { key: 'Enter', shiftKey: true }); await settleAll(r);
    assert.equal(calls(r, 'askStart').length, 0); assert.equal(shift.defaultPrevented, false, 'the new line is the browser\'s');
    const enter = field(r).dispatch('keydown', { key: 'Enter' }); await settleAll(r);
    assert.equal(enter.defaultPrevented, true);
    assert.equal(calls(r, 'askStart').length, 1);
  });
  test('Enter during composition (an IME) sends nothing', async () => {
    const r = await mk({ local: [FIT_A] });
    await ready(r, { picks: 1 }); typeIn(field(r), TEXT);
    field(r).dispatch('keydown', { key: 'Enter', isComposing: true }); await settleAll(r);
    assert.equal(calls(r, 'askStart').length, 0);
  });
});

describe('AQ-4: nothing is sent, and nobody is shared, before the choice', () => {
  test('the pilot is not shared: the message names the character, three actions, the focus is not on Share, nothing is sent; a script\'s Share click shares nothing', async () => {
    const r = await mk({ local: [FIT_A, FIT_B], esi: 'fixture' });
    await ready(r, { pilot: PILOT_A.id });
    await ask(r);
    const m = msg(r)!;
    assert.equal(m.getAttribute('data-tone'), 'warn'); assert.equal(m.getAttribute('role'), 'status');
    assert.equal(m.children[0]!.textContent, `To answer, AI Chat needs ${PILOT_A.name}'s skills, implants and fittings. What it uses goes to your AI provider.`);
    assert.deepEqual(btnsOf(m), ['Share until Fit manager closes', 'Ask without them', 'Cancel']);
    assert.deepEqual(byClass(m, 'fm-acts')[0]!.children.map((b) => b.classNames()), [['fm-btn', 'is-sm', 'is-pri'], ['fm-btn', 'is-sm'], ['fm-btn', 'is-sm']]);
    assert.equal(mainBtn(r).hasAttribute('disabled'), true);
    assert.equal(calls(r, 'askStart').length, 0, 'nothing is sent before a choice');
    assert.equal(r.app.assist().state().shared.length, 0);
    const on = r.doc.activeElement as FakeNode;
    assert.ok(msg(r)!.contains(on), 'the focus is in the message');
    assert.notEqual(on.textContent, 'Share until Fit manager closes', 'Share is never the default focus');
    assert.notEqual(on, mainBtn(r));
    act(m, 'Share until Fit manager closes').click(); await settleAll(r);
    assert.equal(r.app.assist().state().shared.length, 0, 'a script\'s click shares nothing');
    assert.equal(calls(r, 'askStart').length, 0);
  });
  test('Escape in AQ-4 gives the focus back to the field, shares nothing, and does not reach the window (the narrow drawer stays)', async () => {
    const r = await mk({ local: [FIT_A, FIT_B], esi: 'fixture' });
    await ready(r, { pilot: PILOT_A.id }); await ask(r);
    const inMsg = r.doc.activeElement as FakeNode;
    assert.ok(msg(r)!.contains(inMsg));
    const e = inMsg.dispatch('keydown', { key: 'Escape' }); await settleAll(r);
    assert.equal(e.propagationStopped, true, 'the drawer handler of the window never sees it');
    assert.equal(msg(r), undefined); assert.equal(r.doc.activeElement, field(r));
    assert.deepEqual([calls(r, 'askStart').length, r.app.assist().state().shared.length], [0, 0]);
  });
  test('Share until Fit manager closes (a person) shares the shown character and sends the ask with a session ref, never the id', async () => {
    const r = await mk({ local: [FIT_A, FIT_B], esi: 'fixture' });
    await ready(r, { pilot: PILOT_A.id });
    await ask(r);
    press(act(msg(r)!, 'Share until Fit manager closes')); await settleAll(r);
    assert.deepEqual(r.app.assist().state().shared.map((c) => c.label), [PILOT_A.name]);
    const sent = calls(r, 'askStart');
    assert.equal(sent.length, 1);
    const p = sent[0] as { text: string; fits: { refs: string[] }; pilot: { kind: string; ref: string } };
    assert.equal(p.text, TEXT);
    assert.equal(p.pilot.kind, 'character'); assert.match(p.pilot.ref, /^c_[0-9a-f]{16}$/);
    assert.equal(p.fits.refs.length, 2); assert.ok(p.fits.refs.every((x) => /^f_[0-9a-f]{16}$/.test(x)));
    assert.equal(JSON.stringify(sent).includes(String(PILOT_A.id)), false, 'no character id on the wire');
    assert.equal(JSON.stringify(sent).includes('local/'), false, 'no library id on the wire');
  });
  test('Ask without them sends All skills V and shares nobody; Cancel sends nothing, shares nobody, and gives the focus back to the field', async () => {
    const r = await mk({ local: [FIT_A, FIT_B], esi: 'fixture' });
    await ready(r, { pilot: PILOT_A.id });
    await ask(r);
    press(act(msg(r)!, 'Cancel')); await settleAll(r);
    assert.equal(msg(r), undefined); assert.equal(r.doc.activeElement, field(r));
    assert.deepEqual([calls(r, 'askStart').length, r.app.assist().state().shared.length], [0, 0]);
    assert.equal(field(r).value, TEXT, 'the text stays');
    press(mainBtn(r)); await settleAll(r);
    press(act(msg(r)!, 'Ask without them')); await settleAll(r);
    const p = calls(r, 'askStart')[0] as { pilot: { kind: string } };
    assert.equal(p.pilot.kind, 'allV'); assert.equal(r.app.assist().state().shared.length, 0);
  });
  test('the owner of a checked in-game fit is the character AQ-4 asks about, even when the pilot is All skills V; two characters are named together', async () => {
    const r = await mk({ esi: 'fixture' });
    await r.app.expand('root:characters'); await r.app.expand(`owner:char:${PILOT_A.id}`); await r.app.expand(`owner:char:${PILOT_B.id}`); await settleAll(r);
    const ids = await characterRows(r);
    const a = ids.find((x) => x.ownerKey === `char:${PILOT_A.id}`)!; const b = ids.find((x) => x.ownerKey === `char:${PILOT_B.id}`)!;
    r.app.togglePick(a.id); await wake(r); field(r).focus(); await settleAll(r);
    await ask(r);
    assert.equal(msg(r)!.children[0]!.textContent, `To answer, AI Chat needs ${PILOT_A.name}'s skills, implants and fittings. What it uses goes to your AI provider.`);
    press(act(msg(r)!, 'Cancel')); await settleAll(r);
    r.app.togglePick(b.id); await settleAll(r);
    press(mainBtn(r)); await settleAll(r);
    assert.equal(msg(r)!.children[0]!.textContent, `To answer, AI Chat needs the skills, implants and fittings of ${PILOT_A.name} and ${PILOT_B.name}. What it uses goes to your AI provider.`);
    assert.equal(calls(r, 'askStart').length, 0);
    press(act(msg(r)!, 'Ask without them')); await settleAll(r);
    const p = calls(r, 'askStart')[0] as { fits?: unknown };
    assert.equal(p, undefined, 'both fits are in-game fits of unshared characters: nothing is left to ask about, so nothing is sent');
  });
  test('a set that grew while AQ-4 was shown asks again and shares nobody', async () => {
    const r = await mk({ local: [FIT_A, FIT_B], esi: 'fixture' });
    await ready(r, { pilot: PILOT_A.id });
    await ask(r);
    const stale = act(msg(r)!, 'Share until Fit manager closes');
    r.app.skills().setShown({ kind: 'character', characterId: PILOT_B.id }); await settleAll(r);
    press(stale); await settleAll(r);
    assert.equal(r.app.assist().state().shared.length, 0, 'the old button shares nothing');
    assert.equal(calls(r, 'askStart').length, 0);
  });
});

async function characterRows(r: FmRig): Promise<Array<{ id: string; ownerKey: string }>> {
  const st = await probeStore(r);
  return (await st.rows({ root: 'characters', limit: 50 })).rows.map((x) => ({ id: x.id, ownerKey: x.ownerKey }));
}
async function probeStore(r: FmRig): Promise<LibraryStore> {
  const { createIdbStore } = await import('../../src/store/idb.js');
  const { installIdbGlobals } = await import('../fakeidb.js');
  installIdbGlobals();
  const s = createIdbStore({ idb: r.share.idb.factory, files: r.share.sf, engine: r.engine, now: () => new Date(r.clock.now()).toISOString() });
  await s.open();
  return s;
}

describe('AQ-5, AQ-6, AQ-7, AQ-8, AQ-10, AQ-11, AQ-14: an ask', () => {
  test('AQ-5: the field is read-only, its button is Cancel, the context line stays, "Asking AI Chat…" then AI Chat\'s step (quoted); the announcement is made once', async () => {
    const r = await mk({ local: [FIT_A, FIT_B] });
    await ready(r);
    await ask(r);
    assert.equal(calls(r, 'askStart').length, 1);
    assert.equal(field(r).hasAttribute('readonly'), true); assert.equal(field(r).value, TEXT);
    assert.deepEqual([mainBtn(r).textContent, mainBtn(r).classNames()], ['Cancel', ['fm-btn']]);
    assert.equal(ctxLine(r), '2 fits \u00b7 as All skills V');
    const m = msg(r)!;
    assert.deepEqual([m.getAttribute('data-tone'), m.getAttribute('role')], ['own', 'status']);
    assert.match(m.textContent, /Asking AI Chat\u2026/);
    assert.equal(m.children[1]!.getAttribute('aria-hidden'), 'true', 'the first line is announced by the sr-only span, not twice');
    assert.equal(byClass(m, 'fm-spin').length, 1);
    const sr = byClass(m, 'fm-sr-only');
    assert.deepEqual(sr.map((n) => n.textContent), ['Asking AI Chat.'], 'announced once');
    await push(r, { state: 'running', step: 'Checking 2 fits' }); await settleAll(r);
    assert.equal(msg(r), m, 'the same node: a new step is not announced again');
    assert.match(m.textContent, /Checking 2 fits/);
    assert.equal(m.textContent.includes('Asking AI Chat\u2026'), false);
    assert.deepEqual(byClass(m, 'fm-sr-only').map((n) => n.textContent), ['Asking AI Chat.']);
    const visible = m.children[1]!;
    assert.equal(visible.getAttribute('aria-hidden'), null, 'the step is readable: one announcement per change, the first line was the sr-only span');
    await push(r, { state: 'running', step: '<b>Reading the library</b>' }); await settleAll(r);
    assert.equal(byClass(m, 'fm-spin').length, 1); assert.match(m.textContent, /<b>Reading the library<\/b>/, 'a step is text, never markup');
    assert.equal(r.app.assist().state().asks.length, 1);
  });
  test('AQ-6: a clarifying question: the reply box has the focus and is named by the question; Reply sends the answer (capped at 2,000), Go on without an answer sends an empty one', async () => {
    const r = await mk({ local: [FIT_A, FIT_B] });
    await ready(r);
    await ask(r);
    await push(r, { state: 'question', question: 'Keep DPS and EHP? How much loss do you accept?' }); await settleAll(r);
    const m = msg(r)!;
    assert.deepEqual([m.children[0]!.tagName, m.children[0]!.textContent], ['p', 'AI Chat asks:']);
    const q = byClass(m, 'fm-quote')[0]!;
    assert.deepEqual([q.tagName, q.getAttribute('id'), q.getAttribute('dir'), q.textContent], ['blockquote', 'fm-ask-q', 'auto', 'Keep DPS and EHP? How much loss do you accept?']);
    const reply = byClass(m, 'fm-ask-in')[0]!;
    assert.deepEqual([reply.tagName, reply.getAttribute('rows'), reply.getAttribute('aria-label'), reply.getAttribute('aria-describedby'), reply.getAttribute('id')], ['textarea', '2', 'Your answer', 'fm-ask-q', null]);
    assert.equal(r.doc.activeElement, reply, 'the reply box has the focus');
    assert.equal(byClass(m, 'fm-ask-c')[0]!.textContent, 'Without an answer, Fix keeps DPS and EHP at 98 % of as flown; Downgrade and Convert report the change.');
    assert.deepEqual(btnsOf(m), ['Reply', 'Go on without an answer']);
    assert.equal(mainBtn(r).textContent, 'Cancel'); assert.equal(field(r).hasAttribute('readonly'), true);
    reply.value = `${REPLY} ${'z'.repeat(2100)}`;
    act(m, 'Reply').click(); await settleAll(r);
    assert.equal(calls(r, 'askReply').length, 0, 'a script\'s click');
    press(act(m, 'Reply')); await settleAll(r);
    const sent = calls(r, 'askReply');
    assert.equal(sent.length, 1);
    assert.equal(Array.from((sent[0] as { text: string }).text).length, 2000); assert.ok((sent[0] as { text: string }).text.startsWith(REPLY));
    assert.equal((sent[0] as { askId: string }).askId, 'ask-1');
    assert.match(msg(r)!.textContent, /Asking AI Chat/, 'back to running');
    await push(r, { state: 'question', question: 'Second?' }); await settleAll(r);
    press(act(msg(r)!, 'Go on without an answer')); await settleAll(r);
    assert.equal((calls(r, 'askReply')[1] as { text: string }).text, '');
  });
  test('L7b: a trusted click and a trusted Enter issue askStart with the grant in the press tick, even when askInfo is stale', async () => {
    const r = await mk({ local: [FIT_A] });
    await ready(r, { picks: 1 });
    await r.clock.advance(61_000);
    typeIn(field(r), TEXT);
    const n = r.services.calls.length;
    press(mainBtn(r));
    const sent = r.services.calls.slice(n);
    assert.deepEqual(sent.map((c) => [c.method, c.gesture]), [['askStart', 'grant']], 'no await between the press and the call');
    await settleAll(r);
    assert.equal(calls(r, 'askStart').length, 1);
    await push(r, { state: 'done' }); await settleAll(r);
    await r.clock.advance(61_000);
    typeIn(field(r), TEXT);
    const m = r.services.calls.length;
    field(r).dispatch('keydown', { key: 'Enter' });
    assert.deepEqual(r.services.calls.slice(m).map((c) => [c.method, c.gesture]), [['askStart', 'grant']], 'Enter too');
    await settleAll(r);
  });
  test('L7b: a press while availability is unknown sends nothing (Ask is disabled); once askInfo has answered, the next press sends askStart with the grant in its tick', async () => {
    const r = await mk({ local: [FIT_A] });
    const ids = await localIds(r);
    r.app.togglePick(ids[0]!);
    await wake(r);
    typeIn(field(r), TEXT);
    assert.equal(r.app.ask().availability(), 'unknown');
    assert.equal(mainBtn(r).hasAttribute('disabled'), true);
    press(mainBtn(r)); field(r).dispatch('keydown', { key: 'Enter' }); await settleAll(r);
    assert.equal(calls(r, 'askStart').length, 0);
    field(r).focus(); await settleAll(r);
    assert.equal(mainBtn(r).hasAttribute('disabled'), false);
    const n = r.services.calls.length;
    press(mainBtn(r));
    assert.deepEqual(r.services.calls.slice(n).map((c) => [c.method, c.gesture]), [['askStart', 'grant']]);
    await settleAll(r);
  });
  test('L7b: Reply and Go on without an answer issue askReply with the grant in the press tick', async () => {
    const r = await mk({ local: [FIT_A] });
    await ready(r, { picks: 1 }); await ask(r);
    await push(r, { state: 'question', question: 'Which?' }); await settleAll(r);
    const reply = byClass(msg(r)!, 'fm-ask-in')[0]!;
    reply.value = 'a';
    let n = r.services.calls.length;
    reply.dispatch('keydown', { key: 'Enter' });
    assert.deepEqual(r.services.calls.slice(n).map((c) => [c.method, c.gesture]), [['askReply', 'grant']], 'Enter in the reply box');
    await settleAll(r);
    await push(r, { state: 'question', question: 'Again?' }); await settleAll(r);
    n = r.services.calls.length;
    press(act(msg(r)!, 'Go on without an answer'));
    assert.deepEqual(r.services.calls.slice(n).map((c) => [c.method, c.gesture]), [['askReply', 'grant']], 'Go on without an answer');
    await settleAll(r);
  });
  test('L7b review L2: while a reply is on its way Reply, Go on without an answer and Enter are locked (one askReply); a failed reply unlocks them', { timeout: 5000 }, async () => {
    let release!: (v: unknown) => void;
    let mode: 'hold' | 'fail' = 'hold';
    const r = await mk({ local: [FIT_A], answers: { askReply: () => (mode === 'fail' ? Promise.reject(rejection('timeout', 'slow')) : new Promise((res) => { release = res; })) } });
    await ready(r, { picks: 1 }); await ask(r);
    await push(r, { state: 'question', question: 'Which?' }); await settleAll(r);
    const m = msg(r)!;
    const reply = byClass(m, 'fm-ask-in')[0]!;
    const locked = (): boolean[] => [act(m, 'Reply').hasAttribute('disabled'), act(m, 'Go on without an answer').hasAttribute('disabled'), reply.hasAttribute('readonly')];
    assert.deepEqual(locked(), [false, false, false]);
    reply.value = 'a';
    press(act(m, 'Reply'));
    assert.deepEqual(locked(), [true, true, true], 'locked in the press tick');
    press(act(m, 'Reply')); press(act(m, 'Go on without an answer')); reply.value = 'b'; reply.dispatch('keydown', { key: 'Enter' }); await settleAll(r);
    assert.equal(calls(r, 'askReply').length, 1, 'a double press, a skip and an Enter while the first reply is on its way send nothing');
    mode = 'fail';
    release({ status: 'ok' }); await settleAll(r);
    assert.match(msg(r)!.textContent, /Asking AI Chat/, 'the first reply went through');
    await push(r, { state: 'question', question: 'Again?' }); await settleAll(r);
    const m2 = msg(r)!;
    const reply2 = byClass(m2, 'fm-ask-in')[0]!;
    reply2.value = 'c';
    press(act(m2, 'Reply')); await settleAll(r);
    assert.equal(calls(r, 'askReply').length, 2);
    assert.equal(msg(r), m2, 'a failed reply keeps the question');
    assert.deepEqual([act(m2, 'Reply').hasAttribute('disabled'), act(m2, 'Go on without an answer').hasAttribute('disabled'), reply2.hasAttribute('readonly')], [false, false, false], 'unlocked again');
  });
  test('AQ-6: Enter in the reply box (a person) sends it; Shift+Enter is a new line; the question\'s markup is text', async () => {
    const r = await mk({ local: [FIT_A] });
    await ready(r, { picks: 1 }); await ask(r);
    await push(r, { state: 'question', question: '<img src=x> Which?' }); await settleAll(r);
    assert.equal(byClass(msg(r)!, 'fm-quote')[0]!.textContent, '<img src=x> Which?');
    const reply = byClass(msg(r)!, 'fm-ask-in')[0]!;
    reply.value = 'a';
    assert.equal(reply.dispatch('keydown', { key: 'Enter', shiftKey: true }).defaultPrevented, false);
    reply.dispatch('keydown', { key: 'Enter', isTrusted: false }); await settleAll(r);
    assert.equal(calls(r, 'askReply').length, 0);
    reply.dispatch('keydown', { key: 'Enter' }); await settleAll(r);
    assert.equal(calls(r, 'askReply').length, 1);
  });
  test('AQ-7: a batch the ask started: the job\'s own counts and a meter; Cancel stops the job and the ask', async () => {
    const r = await mk({ local: [FIT_A, FIT_B] });
    const cancelled: string[] = [];
    await ready(r);
    const s = svc(r);
    (s.jobs as { counts: unknown }).counts = async () => ({ state: 'running', total: 412, done: 120, withFit: 98, noFit: 14 });
    (s.jobs as { cancel: unknown }).cancel = async (id: string) => { cancelled.push(id); return true; };
    await ask(r);
    await push(r, { state: 'running', step: 'Converting 2 fits', jobId: 'job-1' }); await settleAll(r);
    const m = msg(r)!;
    assert.equal(m.children[0]!.textContent, 'Working on it: 120 of 412 pairs. 98 found, 14 without a fit.');
    const meter = byClass(m, 'fm-meter')[0]!;
    assert.equal(meter.getAttribute('aria-hidden'), 'true');
    assert.equal(meter.children[0]!.style.getPropertyValue('--v-x'), '0.29');
    assert.equal(meter.children[0]!.style.getPropertyValue('--v'), '', 'the meter is a scaleX bar: no width in percent');
    const bar = meter.children[0]!;
    (s.jobs as { counts: unknown }).counts = async () => ({ state: 'running', total: 412, done: 206, withFit: 180, noFit: 14 });
    await push(r, { state: 'running', step: 'Converting 2 fits', jobId: 'job-1' }); await settleAll(r);
    assert.equal(byClass(msg(r)!, 'fm-meter')[0]!.children[0], bar, 'the same <i> after the next update: the bar grows, a rebuilt one would jump');
    assert.equal(bar.style.getPropertyValue('--v-x'), '0.5');
    press(mainBtn(r)); await settleAll(r);
    assert.deepEqual(cancelled, ['job-1']);
    assert.equal(calls(r, 'askCancel').length, 1);
    assert.equal(msgText(r), 'Cancelled. Proposals that already arrived stay in the dock.');
  });
  test('AQ-8: AI Chat could not finish: the reason is quoted text; cap_reached and busy have their own lines; Try again asks again; typing clears the message', async () => {
    const r = await mk({ local: [FIT_A] });
    await ready(r, { picks: 1 }); await ask(r);
    await push(r, { state: 'failed', reason: 'The request <b>failed</b>' }); await settleAll(r);
    let m = msg(r)!;
    assert.equal(m.getAttribute('data-tone'), 'bad');
    assert.equal(m.children[0]!.textContent, 'AI Chat could not finish: The request <b>failed</b>.');   // the frame has no period; the reason got its own
    const qd = byClass(m, 'fm-quote')[0] ?? m.children[0]!.descendants().find((n) => n.tagName === 'q')!;
    assert.deepEqual([qd.tagName, qd.getAttribute('dir'), qd.textContent], ['q', 'auto', 'The request <b>failed</b>.']);
    assert.deepEqual(btnsOf(m), ['Try again']);
    assert.equal(field(r).hasAttribute('readonly'), false); assert.equal(field(r).value, TEXT); assert.equal(mainBtn(r).textContent, 'Ask');
    r.answers['askStart'] = () => ({ status: 'started', askId: 'ask-2' });
    act(m, 'Try again').click(); await settleAll(r);
    assert.equal(calls(r, 'askStart').length, 1, 'a script\'s click');
    press(act(msg(r)!, 'Try again')); await settleAll(r);
    assert.equal(calls(r, 'askStart').length, 2); assert.match(msg(r)!.textContent, /Asking AI Chat/);
    await svc(r).askUpdate({ askId: 'ask-2', state: 'failed', reason: 'cap_reached' } as never, AI, { builtIn: true }); await settleAll(r);
    assert.equal(msg(r)!.children[0]!.textContent, 'AI Chat reached its monthly limit for this provider.');
    press(act(msg(r)!, 'Try again')); await settleAll(r);
    await svc(r).askUpdate({ askId: 'ask-2', state: 'failed', reason: 'busy' } as never, AI, { builtIn: true }); await settleAll(r);
    assert.equal(msg(r)!.children[0]!.textContent, 'AI Chat is answering another request. Try again when it is done.');
    typeIn(field(r), 'edited'); assert.equal(msg(r), undefined, 'typing clears a finished message');
  });
  test('AQ-8: codes are never shown; every reason line ends with one period and no line in the bar or the message ends in ".."', async () => {
    const cases: Array<[string, string]> = [
      ['The request failed.', 'AI Chat could not finish: The request failed.'], ['The request failed', 'AI Chat could not finish: The request failed.'],
      ['Stopped after too many steps.', 'AI Chat could not finish: Stopped after too many steps.'], ['The request was stopped.', 'AI Chat could not finish: The request was stopped.'],
      ['Fit manager tools are not available now.', 'AI Chat could not finish: Fit manager tools are not available now.'],
      ['unknown_ask', 'AI Chat could not finish: The request failed.'], ['invalid_answer', 'AI Chat could not finish: The request failed.'], ['no_engine', 'AI Chat could not finish: The request failed.'],
      ['cap_reached', 'AI Chat reached its monthly limit for this provider.'], ['busy', 'AI Chat is answering another request. Try again when it is done.'],
    ];
    for (const [reason, line] of cases) {
      const r = await mk({ local: [FIT_A] });
      await ready(r, { picks: 1 }); await ask(r);
      await push(r, { state: 'failed', reason }); await settleAll(r);
      assert.equal(msg(r)!.children[0]!.textContent, line, reason);
      for (const n of [...bar(r)!.descendants(), ...msg(r)!.descendants()]) assert.ok(!/\.\./.test(n.textContent), `${reason}: ${n.textContent}`);
    }
  });
  test('AQ-8 for a refused start: busy and cap_reached answers of askStart draw their lines', async () => {
    const r = await mk({ local: [FIT_A], answers: { askStart: () => ({ status: 'cap_reached' }) } });
    await ready(r, { picks: 1 }); await ask(r);
    assert.equal(msg(r)!.children[0]!.textContent, 'AI Chat reached its monthly limit for this provider.');
    assert.equal(msg(r)!.getAttribute('data-tone'), 'bad');
    r.answers['askStart'] = () => ({ status: 'busy' });
    press(act(msg(r)!, 'Try again')); await settleAll(r);
    assert.equal(msg(r)!.children[0]!.textContent, 'AI Chat is answering another request. Try again when it is done.');
    assert.equal(msg(r)!.getAttribute('data-tone'), 'warn');
    typeIn(field(r), 'edited'); assert.equal(msg(r), undefined, 'typing clears a finished message');
  });
  test('AQ-11: Cancel at any point: askCancel is sent, arrived proposals stay, the message is the board\'s, the field is free again', async () => {
    const r = await mk({ local: [FIT_A, FIT_B] });
    await ready(r); await ask(r);
    await submit(r, 'Arrived'); await settleAll(r);
    press(mainBtn(r)); await settleAll(r);
    assert.equal(calls(r, 'askCancel').length, 1);
    assert.deepEqual([msg(r)!.getAttribute('data-tone'), msgText(r)], ['own', 'Cancelled. Proposals that already arrived stay in the dock.']);
    assert.equal(field(r).hasAttribute('readonly'), false); assert.equal(mainBtn(r).textContent, 'Ask');
    assert.equal(byClass(r.root, 'fm-card').length, 1, 'the proposal that arrived is still in the dock');
    await push(r, { state: 'failed', reason: 'cancelled' }); await settleAll(r);
    assert.equal(msgText(r), 'Cancelled. Proposals that already arrived stay in the dock.', 'AI Chat\'s forced update does not turn AQ-11 into AQ-8');
  });
  test('AQ-11 from a clarifying question', async () => {
    const r = await mk({ local: [FIT_A] });
    await ready(r, { picks: 1 }); await ask(r);
    await push(r, { state: 'question', question: 'Which?' }); await settleAll(r);
    press(mainBtn(r)); await settleAll(r);
    assert.equal(msgText(r), 'Cancelled. Proposals that already arrived stay in the dock.');
    assert.equal(byClass(bar(r)!, 'fm-quote').length, 0);
  });
  test('AQ-14: AI Chat stopped before it answered (the next check does not know the ask): the line and Try again', async () => {
    const r = await mk({ local: [FIT_A] });
    await ready(r, { picks: 1 }); await ask(r);
    r.answers['askStatus'] = () => ({ state: 'failed', reason: 'unknown_ask' });
    await r.clock.advance(61_000); field(r).blur(); field(r).focus(); await settleAll(r);
    const m = msg(r)!;
    assert.equal(m.getAttribute('data-tone'), 'bad');
    assert.equal(m.children[0]!.textContent, 'AI Chat stopped before it answered. Proposals that already arrived stay in the dock.');
    assert.deepEqual(btnsOf(m), ['Try again']);
    assert.equal(field(r).hasAttribute('readonly'), false);
  });
});

describe('the walk of 24.4 (FM-ask): two fits, Fly as pilot, Share, running, a question, proposals under DK-14, Accept, Cancel', () => {
  test('from the first gesture to Accept as draft; the ask text is in no storage, no store, no console', async () => {
    const logged: string[] = [];
    const saved = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
    for (const k of Object.keys(saved) as Array<keyof typeof saved>) console[k] = ((...a: unknown[]) => { logged.push(a.map(String).join(' ')); }) as never;
    try {
      const store = await makeHostStore();
      const r = await mk({ local: [FIT_A, FIT_B, FIT_C], esi: 'fixture', store });
      await ready(r, { pilot: PILOT_A.id });
      await ask(r, TEXT);
      press(act(msg(r)!, 'Share until Fit manager closes')); await settleAll(r);
      assert.match(msgText(r), /Asking AI Chat/);
      await push(r, { state: 'running', step: 'Checking 2 fits' }); await settleAll(r);
      await push(r, { state: 'question', question: 'How much loss?' }); await settleAll(r);
      byClass(msg(r)!, 'fm-ask-in')[0]!.value = REPLY; press(act(msg(r)!, 'Reply')); await settleAll(r);
      await push(r, { state: 'running', step: 'Looking for a refit' }); await settleAll(r);
      await submit(r, 'Proposal one'); await submit(r, 'Proposal two'); await settleAll(r);
      await push(r, { state: 'done', answer: 'Both fit now.' }); await settleAll(r);
      // done
      const m = msg(r)!;
      assert.deepEqual([m.getAttribute('data-tone'), m.children[0]!.textContent, btnsOf(m)], ['ok', 'Done: 2 proposals in the dock.', ['Show in dock']]);
      assert.equal(field(r).value, '', 'the field clears'); assert.equal(field(r).hasAttribute('readonly'), false);
      // the proposals are under their request
      const heads = byClass(r.root, 'fm-dkg-t');
      assert.equal(heads.length, 1);
      assert.match(heads[0]!.textContent, /^Asked \d\d:\d\d: 'Refit these for the pilot, /);
      assert.equal(byClass(r.root, 'fm-card').filter((c) => c.getAttribute('data-state') !== 'answer').length >= 2, true);
      // Show in dock: the dock is open and the focus is in it
      r.app.dock().close(); await settleAll(r);
      assert.equal(byClass(r.root, 'fm-dock')[0], undefined, 'the dock starts closed');
      press(act(msg(r)!, 'Show in dock')); await settleAll(r);
      const dockPane = byClass(r.root, 'fm-dock')[0];
      assert.ok(dockPane, 'the dock opens');
      const on = r.doc.activeElement as FakeNode;
      assert.ok(dockPane.contains(on), 'the focus is in the dock');
      assert.equal(on.getAttribute('data-state') === null && /Accept|Share|Reject/.test(on.textContent), false, 'never on a button that commits');
      // Accept
      const card = byClass(r.root, 'fm-card').find((c) => c.children[0]!.textContent === 'Proposal one')!;
      const accept = act(card, 'Accept as draft');
      assert.equal(accept.hasAttribute('disabled'), false);
      press(accept); await settleAll(r);
      assert.equal(byClass(r.root, 'fm-card').some((c) => c.getAttribute('data-state') === 'accepted'), true);
      // a second ask is cancelled
      r.answers['askStart'] = () => ({ status: 'started', askId: 'ask-2' });
      await ask(r, 'again');
      press(mainBtn(r)); await settleAll(r);
      assert.equal(msgText(r), 'Cancelled. Proposals that already arrived stay in the dock.');
      // the text is nowhere but askStart
      const everything = JSON.stringify({
        keys: await Promise.all((await r.storage.keys()).map(async (k) => [k, await r.storage.get({ key: k })])),
        asks: await r.storage.get({ key: 'asks:v1' }),
      });
      assert.equal(everything.includes(SENTINEL), false); assert.equal(everything.includes(REPLY), false);
      const tables = JSON.stringify(await probe(store).tables());
      assert.equal(tables.includes(SENTINEL), false); assert.equal(tables.includes(REPLY), false);
      assert.deepEqual(logged.filter((l) => l.includes(SENTINEL) || l.includes(REPLY)), []);
      assert.deepEqual(logged, [], 'the page logs nothing');
      assert.equal((calls(r, 'askStart')[0] as { text: string }).text, TEXT);
      assert.equal((calls(r, 'askReply')[0] as { text: string }).text, REPLY);
    } finally { Object.assign(console, saved); }
  });
});
