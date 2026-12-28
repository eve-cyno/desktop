// The proposals dock (board-l7-ask-dock) and its actions. Fakedom, the real app and shell, a fake AI Chat on the services port.
// Cards are computed (checking, pending, bad, uncertain, stale, accepted) from the stored proposals and from evaluations the page makes; the actions (Preview, Accept as draft, Reject, Dismiss, Dismiss all, the share prompt) are the last block. Synthetic ids and names only.
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createDock, type CardModel, type Dock, type DockModel } from '../../src/app/dock.js';
import { mount as mountDock } from '../../src/pages/dock-view.js';
import type { Evaluation } from '../../src/engine/types.js';
import { typeByName } from '../../src/engine/faketypes.js';
import { clean, ownerOf, type Proposal } from '../../src/logic/proposals.js';
import { t } from '../../src/logic/strings.js';
import { makeDom, resetRecord, type FakeNode } from '../fakedom.js';
import { T0 } from '../clock.js';
import { CHARS, fakeServices, type FakeServices } from '../fakes.js';
import { makeHostStore, probe } from '../harness.js';
import { byClass, byName, fmRig, shared, type FmRig, type Shared } from '../rig.js';
import { body, esiEntry, fit, localEntry } from '../storefixtures.js';
import type { Draft } from '../../src/logic/model.js';
import type { LibraryStore } from '../../src/store/types.js';

beforeEach(() => resetRecord());
const open: FmRig[] = [];
afterEach(() => { for (const x of open.splice(0)) x.done(); });

const AI = 'dev.evecyno.aichat';
const DAY = 24 * 3600 * 1000;
/** A fake AI Chat that answers askInfo ready. */
const aiChat = (): FakeServices => fakeServices({ aichat: (method) => (method === 'askInfo' ? { ready: true, needsGesture: false } : {}) });

const base = localEntry('Base fit', { hashVersion: 0 });             // the fake engine's hashVersion: the start does not rehash the row (a new hash would make every card out of date)
const modsOf = (f: { modules: Array<{ typeId: number }> }): string => f.modules.map((m) => m.typeId).join(',');
const BASE_KEY = modsOf(base.body.fit);

function prop(id: string, mods: number[], o: Partial<Proposal> = {}): Proposal {
  return clean({
    id, title: `Proposal ${id}`, kind: 'refit', body: body(`b-${id}`, `Proposed ${id}`, fit(587, mods)), skill: { kind: 'allV' }, consumer: AI, createdAt: T0 - 3 * 60_000,
    base: { libraryId: base.row.id, hash: base.row.hash, name: base.row.name }, ...o,
  });
}

/** `fits` = no violation, nothing unmodelled: a card that can be pending. */
const OK: Forged = { violations: [], unmodelled: [] };
interface Forged { dps?: number; ehp?: number; violations?: Evaluation['violations']; unmodelled?: Evaluation['flags']['unmodelled'] }
/** The engine's answer for a fit, replaced where a test needs fixed numbers (keyed by the type ids of the modules). */
function forge(r: FmRig, answers: Record<string, Forged>, hold?: { key: string; gate: Promise<void> }): { calls: string[] } {
  const calls: string[] = [];                                                  // `<module type ids>|<skills kind>|<priority>` per evaluation
  const real = r.engine.evaluate.bind(r.engine);
  r.engine.evaluate = async (f, sk, o, p) => {
    const key = modsOf(f);
    calls.push(`${key}|${sk.kind}|${p ?? 'now'}`);
    if (hold && hold.key === key) await hold.gate;
    const ev = await real(f, sk, o, p);
    const x = answers[key];
    if (!x) return ev;
    const c = structuredClone(ev);
    if (x.dps !== undefined) c.stats.dps.total = x.dps;
    if (x.ehp !== undefined) c.stats.tank.ehp = x.ehp;
    if (x.violations !== undefined) c.violations = x.violations;
    if (x.unmodelled !== undefined) c.flags.unmodelled = x.unmodelled;
    return c;
  };
  return { calls };
}

interface Seed { esi?: 'fixture' | 'none'; proposals?: Proposal[]; share?: Shared; store?: LibraryStore; services?: FakeServices; withBase?: boolean; forge?: Record<string, Forged>; hold?: { key: string; gate: Promise<void> } }
async function mk(o: Seed = {}): Promise<FmRig & { store: LibraryStore; evals: string[] }> {
  const store = o.store ?? await makeHostStore();
  if (o.store === undefined && o.withBase !== false) await store.put([base]);
  for (const p of o.proposals ?? []) await store.proposals.put(p, ownerOf(p));
  const r = await fmRig({ openStore: async () => store, services: o.services ?? aiChat(), allowTraffic: true, esi: o.esi ?? 'none', start: false, ...(o.share ? { share: o.share } : {}) });
  open.push(r);
  const evals = o.forge ? forge(r, o.forge, o.hold).calls : [];                  // before the start: the dock computes its cards as soon as the inbox is loaded
  await r.app.start(); await r.settle();
  return Object.assign(r, { store, evals });
}

const main = (r: FmRig): FakeNode => byClass(r.root, 'fm-main')[0]!;
const dockOf = (r: FmRig): FakeNode | undefined => byClass(r.root, 'fm-dock')[0];
const cards = (r: FmRig): FakeNode[] => byClass(r.root, 'fm-card');
const cardText = (c: FakeNode): string[] => c.children.filter((k) => !k.classNames().includes('fm-acts')).map((k) => k.textContent);
/** The texts of the buttons in the card's own action row (a group header has its own). */
const actsOf = (c: FakeNode): string[] => (c.children.find((k) => k.classNames().includes('fm-acts'))?.children ?? []).map((b) => b.textContent);
const stateOf = (c: FakeNode): string | null => c.getAttribute('data-state');
const settleAll = async (r: FmRig): Promise<void> => { await r.settle(); await r.settle(); };

describe('DK-0: nothing drawn', () => {
  test('without AI Chat and without stored proposals: no dock, no class on main, no evaluation, no service call (AI-off scan on every step)', async () => {
    const r = await fmRig(); open.push(r);
    const seen: string[] = [];
    const real = r.engine.evaluate.bind(r.engine);
    r.engine.evaluate = async (...a) => { seen.push('evaluate'); return real(...a); };
    await r.step('dock off');
    assert.equal(dockOf(r), undefined);
    assert.equal(byClass(r.root, 'fm-dock-l').length, 0);
    assert.equal(main(r).classNames().includes('has-dock'), false);
    assert.equal(main(r).children.length, 3);
    assert.deepEqual(r.app.dock().model().visible, false);
    assert.deepEqual(seen, []);
  });
  test('a stale pin without AI Chat and without rows draws nothing', async () => {
    const sh = shared();
    await sh.storage.set({ key: 'ui:v1', value: { lastFit: null, expanded: [], picks: [], lastCharacter: null, damagePattern: 'uniform', dockPinned: true } });
    const r = await fmRig({ share: sh }); open.push(r);
    await r.step('stale pin');
    assert.equal(r.app.dock().model().pinned, true, 'the restored pin reached the dock (it emitted after the restore)');
    assert.equal(r.app.dock().model().visible, false);
    assert.equal(dockOf(r), undefined);
    assert.equal(main(r).classNames().includes('has-dock'), false);
  });
  test('AI Chat ready, not pinned, no rows: still nothing', async () => {
    const r = await mk();
    await r.app.ask().focus(); await settleAll(r);
    assert.equal(r.app.ask().availability(), 'ready');
    assert.equal(dockOf(r), undefined);
    assert.equal(main(r).classNames().includes('has-dock'), false);
  });
});

describe('DK-10 is gated on AI Chat being listed, not on askInfo', () => {
  test('pinned, no rows, AI Chat listed but askInfo says not ready: the empty dock is drawn (the ask bar is drawn from the listing too)', async () => {
    const sh = shared();
    await sh.storage.set({ key: 'ui:v1', value: { lastFit: null, expanded: [], picks: [], lastCharacter: null, damagePattern: 'uniform', dockPinned: true } });
    const svc = fakeServices({ aichat: (m) => (m === 'askInfo' ? { ready: false } : {}) });
    const r = await mk({ share: sh, services: svc });
    assert.equal(r.services.calls.length, 0, 'nothing is asked of AI Chat before the field is focused (the listing was read at start)');
    assert.equal(r.app.dock().model().visible, true, 'the listing alone opens the pinned dock');
    await r.app.ask().focus(); await settleAll(r);
    assert.equal(r.app.ask().availability(), 'hidden');
    assert.equal(r.app.ask().listed(), true);
    assert.equal(byClass(dockOf(r)!, 'fm-hint')[0]!.textContent, 'No proposals.');
  });
  test('pinned, no rows, AI Chat not listed: nothing, even after a focus', async () => {
    const sh = shared();
    await sh.storage.set({ key: 'ui:v1', value: { lastFit: null, expanded: [], picks: [], lastCharacter: null, damagePattern: 'uniform', dockPinned: true } });
    const r = await mk({ share: sh, services: fakeServices() });
    await r.app.ask().focus(); await settleAll(r);
    assert.equal(r.app.ask().listed(), false);
    assert.equal(dockOf(r), undefined);
  });
  test('open() brings back a dock that Close hid, never touches the pin; Close never changes the pin either', async () => {
    const r = await mk({ proposals: [prop('po', [3001, 3211])] });
    await settleAll(r);
    byName(dockOf(r)!, 'Keep open')[0]!.click(); byName(dockOf(r)!, 'Close')[0]!.click();
    assert.equal(r.app.dock().model().visible, false); assert.equal(r.app.dock().model().pinned, true);
    r.app.dock().open();
    assert.equal(r.app.dock().model().visible, true); assert.equal(r.app.dock().model().pinned, true);
    assert.equal(dockOf(r)?.parentNode === main(r), true);
  });
});

describe('DK-1 the pane in the window', () => {
  test('a stored proposal draws the dock as the fourth child of main with has-dock; header, pin and Close; the list is a polite live region', async () => {
    const r = await mk({ proposals: [prop('p1', [3001, 3050])] });
    await settleAll(r);
    const d = dockOf(r)!;
    assert.ok(d, 'the dock is drawn (layout() has it in `want`)');
    assert.equal(d.tagName, 'aside'); assert.deepEqual(d.classNames(), ['fm-pane', 'fm-dock']);
    assert.equal(d.getAttribute('aria-label'), 'Proposals');
    const kids = main(r).children;
    assert.equal(kids.length, 4); assert.equal(kids[3], d, 'the dock is main\'s last child');
    assert.ok(main(r).classNames().includes('has-dock'));
    const head = d.children[0]!;
    assert.equal(head.tagName, 'header'); assert.deepEqual(head.classNames(), ['fm-dock-h']);
    assert.equal(head.children[0]!.textContent, 'Proposals');
    const pin = byName(head, 'Keep open')[0]!;
    assert.deepEqual(pin.classNames(), ['fm-ib', 'fm-pin']); assert.equal(pin.getAttribute('aria-pressed'), 'false');
    assert.equal(pin.getAttribute('title'), 'Keep open. The dock stays when it has no proposals.', 'the tooltip says what Keep open does (board-dock-pin-tooltip-2026-11-13)');
    const close = byName(head, 'Close')[0]!;
    assert.deepEqual(close.classNames(), ['fm-ib']);
    assert.equal(byClass(d, 'fm-dock-l')[0]!.getAttribute('aria-live'), 'polite');
  });
  test('the pin tooltip follows the pressed state; the label stays Keep open', async () => {
    const r = await mk({ proposals: [prop('p1', [3001, 3050])] });
    await settleAll(r);
    byName(byClass(dockOf(r)!, 'fm-dock-h')[0]!, 'Keep open')[0]!.click();
    await settleAll(r);
    const pin = byName(byClass(dockOf(r)!, 'fm-dock-h')[0]!, 'Keep open')[0]!;
    assert.equal(pin.getAttribute('aria-pressed'), 'true');
    assert.equal(pin.getAttribute('title'), 'Keep open is on. Press to let the dock close when it has no proposals.');
    assert.equal(pin.getAttribute('aria-label'), 'Keep open');
  });
  test('the dock leaves the main area (and the class goes) when the model is not visible: Close, then a new proposal opens it again', async () => {
    const r = await mk({ proposals: [prop('p1', [3001, 3050])] });
    await settleAll(r);
    byName(dockOf(r)!, 'Close')[0]!.click();
    assert.equal(dockOf(r)?.parentNode === main(r), false);
    assert.equal(main(r).classNames().includes('has-dock'), false);
    assert.equal(main(r).children.length, 3);
    const svc = r.app.assist().service()!;
    const res = await svc.proposalSubmit({ title: 'Second', kind: 'edit', eft: '[Rifter, Swap]\nGyrostabilizer II\n\n1MN Afterburner II\n\n\n' }, AI, { builtIn: true });
    assert.equal(res.status, 'queued');
    await settleAll(r);
    assert.equal(dockOf(r)?.parentNode === main(r), true, 'a new arrival opens a closed dock');
    assert.equal(cards(r).length, 2);
  });
  test('Close hands the focus back to the library and acknowledges DK-11', async () => {
    const r = await mk({ proposals: [prop('p1', [3001, 3050])] });
    await settleAll(r);
    const close = byName(dockOf(r)!, 'Close')[0]!;
    close.focus(); close.click();
    const inLibrary = byClass(r.root, 'fm-tree-pane')[0]!;
    assert.ok(inLibrary.contains(r.doc.activeElement as FakeNode), 'focus is in the tree pane');
  });
});

describe('Close puts the focus on something that is shown', () => {
  test('below 900 px the library is a drawer, closed: the focus goes to the drawer button, not to a hidden pane', async () => {
    const r = await mk({ proposals: [prop('pw', [3001, 3221])] });
    await settleAll(r);
    r.root.clientWidth = 700;
    const close = byName(dockOf(r)!, 'Close')[0]!;
    close.focus(); close.click();
    assert.equal(r.doc.activeElement, byClass(r.root, 'fm-drawer-btn')[0]);
  });
});

describe('DK-2, DK-3: checking, then the pending card with recomputed numbers', () => {
  test('a stored proposal is DK-2 while its numbers are computed, then DK-3: changes, base and proposal figures under the same skills, signed changes, Fits, the note as a quote', async () => {
    let release!: () => void; const gate = new Promise<void>((res) => { release = res; });
    const p = prop('p-live', [3001, 3060], { note: 'Swapped one hardener for a compact one.' });
    const r = await mk({ proposals: [p], forge: { [BASE_KEY]: { ...OK, dps: 402, ehp: 58_200 }, '3001,3060': { ...OK, dps: 396, ehp: 58_900 } }, hold: { key: '3001,3060', gate } });
    await settleAll(r);
    const card = cards(r)[0]!;
    assert.equal(stateOf(card), 'checking');
    assert.deepEqual(cardText(card), ['Proposal p-live', 'From AI Chat · All skills V', ' Checking the proposal…']);
    assert.equal(byClass(card, 'fm-spin').length, 1); assert.equal(byClass(card, 'fm-spin')[0]!.getAttribute('aria-hidden'), 'true');
    release(); await settleAll(r);
    const done = cards(r)[0]!;
    assert.equal(stateOf(done), 'pending');
    assert.deepEqual(cardText(done), [
      'Proposal p-live', 'From AI Chat · All skills V',
      '1 change · DPS 402 \u2192 396 (\u22121.5 %) · EHP 58,200 \u2192 58,900 (+1.2 %) · Fits',
      'Swapped one hardener for a compact one.',
    ]);
    assert.deepEqual(done.children.map((k) => k.classNames()[0]), ['fm-card-t', 'fm-card-m', 'fm-card-n', 'fm-quote', 'fm-acts']);
    assert.deepEqual(actsOf(done), ['Preview', 'Accept as draft', 'Reject']);
    assert.equal(done.children[0]!.getAttribute('dir'), 'auto'); assert.equal(done.children[3]!.tagName, 'blockquote'); assert.equal(done.children[3]!.getAttribute('dir'), 'auto');
  });
  test('a proposal pushed through the service arrives as a card (DK-2 then a state), and the number of changes is the slots that differ', async () => {
    const r = await mk();
    const res = await r.app.assist().service()!.proposalSubmit({ title: 'Pushed', kind: 'edit', eft: '[Rifter, Swap]\nGyrostabilizer II\n\n1MN Afterburner II\n\n\n' }, AI, { builtIn: true });
    assert.equal(res.status, 'queued');
    await settleAll(r);
    assert.equal(cards(r).length, 1);
    assert.equal(cards(r)[0]!.children[0]!.textContent, 'Pushed');
    assert.notEqual(stateOf(cards(r)[0]!), 'checking', 'the engine answered: the card has left DK-2');
  });
  test('the numbers are computed under the proposal\'s skills: All skills 0 reaches the engine for the proposal and its base, and is named on the card; nothing is taken from the proposal (it has none)', async () => {
    const r = await mk({ proposals: [prop('p0', [3001, 3070], { skill: { kind: 'allZero' } })], forge: {} });
    await settleAll(r);
    assert.ok(r.evals.includes('3001,3070|allZero|idle'), r.evals.join(' '));
    assert.ok(r.evals.includes(`${BASE_KEY}|allZero|idle`), 'the base fit is computed under the same skills');
    assert.match(cards(r)[0]!.children[1]!.textContent, /^From AI Chat · All skills 0$/);
  });
  test('model text is untrusted: markup stays text, bidi controls are gone, dir="auto" on title and note', async () => {
    const evil = `<img src=x onerror=1>‮evil title`;
    const r = await mk({ proposals: [prop('pe', [3001, 3081], { title: evil, note: '<b>note</b>‮ text' })] });
    forge(r, { [BASE_KEY]: { dps: 100, ehp: 1000 }, '3001,3081': { dps: 100, ehp: 1000 } });
    await settleAll(r);
    const c = cards(r)[0]!;
    assert.equal(byClass(c, 'fm-card-t')[0]!.textContent, '<img src=x onerror=1>evil title');
    assert.equal(c.descendants().some((n) => n.tagName === 'img' || n.tagName === 'b'), false);
    assert.equal(byClass(c, 'fm-card-t')[0]!.getAttribute('dir'), 'auto');
  });
});

describe('DK-4, DK-5, DK-7, DK-6: the other card states', () => {
  test('DK-4 does not fit: the first violation, no figures line; DK-5 uncertain: the effect that is not modelled', async () => {
    const r = await mk({ proposals: [prop('pb', [3001, 3091]), prop('pu', [3001, 3092])], forge: {
      [BASE_KEY]: { ...OK, dps: 100, ehp: 1000 },
      '3001,3091': { violations: [{ code: 'cpu', severity: 'hard', use: { used: 471, capacity: 425 } }] },
      '3001,3092': { ...OK, dps: 100, ehp: 1000, unmodelled: [{ what: 'ancillary repairer charge use', affects: ['tank'] }] },
    } });
    await settleAll(r);
    const bad = cards(r).find((c) => stateOf(c) === 'bad')!;
    assert.deepEqual(cardText(bad), ['Proposal pb', 'From AI Chat · All skills V', 'Does not fit: CPU 471 / 425 tf: over by 46.']);
    const unsure = cards(r).find((c) => stateOf(c) === 'uncertain')!;
    assert.deepEqual(cardText(unsure), ['Proposal pu', 'From AI Chat · All skills V', 'Uncertain: relies on ancillary repairer charge use, which is not modelled.']);
  });
  test('DK-7 out of date: the base row changed (a reload of the library re-checks it), and when the base row is gone', async () => {
    const other = localEntry('Throwaway', { hashVersion: 0 });
    const store = await makeHostStore();
    await store.put([base, other]);
    const r = await mk({ store, proposals: [prop('ps', [3001, 3101])], forge: { [BASE_KEY]: { ...OK, dps: 100, ehp: 1000 }, '3001,3101': { ...OK, dps: 110, ehp: 1100 } } });
    await settleAll(r);
    assert.equal(stateOf(cards(r)[0]!), 'pending');
    await store.put([{ ...base, row: { ...base.row, hash: 'h-changed' } }]);
    await r.app.deleteRows([other.row.id]); await settleAll(r);                    // a library reload, as any change makes
    const c = cards(r)[0]!;
    assert.equal(stateOf(c), 'stale');
    assert.deepEqual(cardText(c), ['Proposal ps', 'From AI Chat · All skills V', 'Out of date: the fit it was based on changed.']);
    await r.app.deleteRows([base.row.id]); await settleAll(r);
    assert.equal(stateOf(cards(r)[0]!), 'stale', 'a base that is gone is out of date too');
  });
  test('a proposal with no library base has no figures line (nothing to compare with)', async () => {
    const p = prop('pn', [3001, 3111]); delete (p as { base?: unknown }).base;
    const r = await mk({ proposals: [p], forge: { '3001,3111': { ...OK, dps: 5, ehp: 5 } } });
    await settleAll(r);
    const c = cards(r)[0]!;
    assert.equal(stateOf(c), 'pending');
    assert.deepEqual(cardText(c), ['Proposal pn', 'From AI Chat · All skills V']);
  });
  test('DK-6 accepted: the card names the draft and drops the meta line; its one action is Open draft', async () => {
    const r = await mk({ proposals: [prop('pa', [3001, 3121])], forge: { [BASE_KEY]: { ...OK, dps: 1, ehp: 1 }, '3001,3121': { ...OK, dps: 1, ehp: 1 } } });
    await settleAll(r);
    r.app.dock().noteAccepted('pa', 'Base fit (draft)');
    const c = cards(r)[0]!;
    assert.equal(stateOf(c), 'accepted');
    assert.deepEqual(cardText(c), ['Proposal pa', "Accepted as draft 'Base fit (draft)'."]);
    assert.deepEqual(actsOf(c), ['Open draft']);
  });
});

describe('DK-11, DK-10, DK-13', () => {
  test('DK-11 at the 51st: the oldest goes and the notice stands first in the list; Close acknowledges it', async () => {
    const seeded = Array.from({ length: 50 }, (_, i) => prop(`s${String(i).padStart(2, '0')}`, [3001, 4000 + i], { createdAt: T0 - (100 - i) * 60_000 }));
    const r = await mk({ proposals: seeded });
    await settleAll(r);
    assert.equal(cards(r).length, 50);
    assert.equal(byClass(r.root, 'fm-msg').length, 0);
    const res = await r.app.assist().service()!.proposalSubmit({ title: 'The 51st', kind: 'edit', eft: '[Rifter, Swap]\nGyrostabilizer II\n\n1MN Afterburner II\n\n\n' }, AI, { builtIn: true });
    assert.equal(res.status, 'queued');
    await settleAll(r);
    assert.equal(cards(r).length, 50);
    const msg = byClass(r.root, 'fm-msg')[0]!;
    assert.equal(msg.textContent, 'Older proposals were removed: at most 50 wait here.');
    assert.equal(msg.getAttribute('role'), null, 'no role=status inside the polite live list: it would be read twice (B1 dropped it for DK-2 too; the class names stay the board\'s)'); assert.equal(msg.getAttribute('data-tone'), 'own');
    assert.equal(byClass(dockOf(r)!, 'fm-dock-l')[0]!.children[0], msg, 'the notice is first');
    byName(dockOf(r)!, 'Close')[0]!.click();
    assert.equal(r.app.assist().state().removedOldest, false);
  });
  test('DK-10 pinned and empty: "No proposals." (only with AI Chat ready); the pin survives a restart; Close with nothing pending is DK-0', async () => {
    const sh = shared();
    const first = await mk({ proposals: [prop('pp', [3001, 3141])], share: sh });
    await settleAll(first);
    const pin = byName(dockOf(first)!, 'Keep open')[0]!;
    pin.click(); await settleAll(first);
    assert.equal(byName(dockOf(first)!, 'Keep open')[0]!.getAttribute('aria-pressed'), 'true');
    assert.equal(((await sh.storage.get({ key: 'ui:v1' })) as { dockPinned?: boolean }).dockPinned, true);
    first.done(); open.splice(open.indexOf(first), 1);
    // restart: the proposal is gone from the store
    const empty = await makeHostStore(); await empty.put([base]);
    const r = await mk({ store: empty, share: sh });
    await r.app.ask().focus(); await settleAll(r);
    assert.equal(r.app.dock().model().pinned, true);
    const d = dockOf(r)!;
    assert.ok(d, 'pinned and AI Chat ready: the dock is drawn empty');
    assert.equal(byClass(d, 'fm-hint')[0]!.textContent, 'No proposals.');
    assert.equal(byName(d, 'Keep open')[0]!.getAttribute('aria-pressed'), 'true');
    byName(d, 'Close')[0]!.click();
    assert.equal(dockOf(r)?.parentNode === main(r), false);
    assert.equal(main(r).classNames().includes('has-dock'), false);
  });
  test('the pin is written only while it is on: unpinning removes the key (a 0.1.0 shape again)', async () => {
    const sh = shared();
    const r = await mk({ proposals: [prop('pk', [3001, 3151])], share: sh });
    await settleAll(r);
    const pin = (): FakeNode => byName(dockOf(r)!, 'Keep open')[0]!;
    pin().click(); await settleAll(r);
    assert.equal('dockPinned' in ((await sh.storage.get({ key: 'ui:v1' })) as object), true);
    pin().click(); await settleAll(r);
    assert.equal('dockPinned' in ((await sh.storage.get({ key: 'ui:v1' })) as object), false);
  });
  test('DK-13 an answer with no proposal: the header, the source and time, the answer as a quote, the fixed line, and Dismiss', async () => {
    const r = await mk();
    const svc = r.app.assist().service()!;
    svc.asks.register('ask-a', { consumer: AI, askedAt: T0 - 120_000 });
    await svc.askUpdate({ askId: 'ask-a', state: 'done', answer: 'Both fits are over CPU. <b>CPU Management</b> V helps.' }, AI, { builtIn: true });
    await settleAll(r);
    const c = cards(r)[0]!;
    assert.equal(stateOf(c), 'answer');
    assert.deepEqual(cardText(c), ['Answer', 'From AI Chat · 12:00', 'Both fits are over CPU. <b>CPU Management</b> V helps.', "These are the assistant's words. Numbers you can rely on are in the editor and on proposal cards, computed by the engine."]);
    assert.equal(c.children[2]!.tagName, 'blockquote'); assert.equal(c.children[2]!.getAttribute('dir'), 'auto');
    assert.equal(c.descendants().some((n) => n.tagName === 'b'), false);
    assert.deepEqual(actsOf(c), ['Dismiss']);
  });
  test('DK-13 is for an ask with no proposal: an ask that produced a proposal shows the card only', async () => {
    const r = await mk({ proposals: [prop('pq', [3001, 3161], { askId: 'ask-b', askedAt: T0 - 60_000 })] });
    const svc = r.app.assist().service()!;
    svc.asks.register('ask-b', { consumer: AI, askedAt: T0 - 60_000 });
    await svc.askUpdate({ askId: 'ask-b', state: 'done', answer: 'Done, see the card.' }, AI, { builtIn: true });
    await settleAll(r);
    assert.equal(cards(r).filter((c) => stateOf(c) === 'answer').length, 0);
  });
});

describe('DK-14: the cards of one ask', () => {
  test('in the session the header quotes the request cut at 80 characters (whole text in the tooltip and a screen-reader span); after a restart it says "Asked {time}" only; older days read "D Mon HH:MM"', async () => {
    const long = 'Refit these for Orsa Kell, she lacks CPU. Keep the tank if you can, and tell me which skill to train first, please.';
    const askedAt = T0 - 20 * 60_000;                                              // 11:40 on the rig's day
    const oldAt = Date.UTC(2026, 10, 3, 14, 20);
    const r = await mk({ proposals: [
      prop('g1', [3001, 3171], { askId: 'ask-s', askedAt, createdAt: T0 - 19 * 60_000 }), prop('g2', [3001, 3172], { askId: 'ask-s', askedAt, createdAt: T0 - 18 * 60_000 }),
      prop('g3', [3001, 3173], { askId: 'ask-o', askedAt: oldAt, createdAt: T0 - DAY + 60_000 }),
      prop('g4', [3001, 3174], { createdAt: T0 - 5 * 60_000 }),
    ] });
    r.app.dock().noteAsk('ask-s', long);
    await settleAll(r);
    const groups = byClass(r.root, 'fm-dkg');
    assert.equal(groups.length, 2, 'two asks make two groups; the proposal with no ask stands loose');
    const session = groups.find((g) => g.getAttribute('aria-label') === 'Asked 11:40')!;
    const restart = groups.find((g) => g.getAttribute('aria-label') === 'Asked 3 Nov 14:20')!;
    assert.ok(session && restart);
    const title = byClass(session, 'fm-dkg-t')[0]!;
    const shown = title.children[0]!; const sr = title.children[1]!;
    const cut = Array.from(long).slice(0, 80).join('').trimEnd();
    assert.equal(shown.textContent, `Asked 11:40: '${cut}…'`);
    assert.equal(shown.getAttribute('aria-hidden'), 'true'); assert.equal(shown.getAttribute('title'), long);
    assert.deepEqual(sr.classNames(), ['fm-sr-only']); assert.equal(sr.textContent, `Asked 11:40: '${long}'`);
    assert.equal(title.getAttribute('dir'), 'auto');
    assert.equal(byClass(restart, 'fm-dkg-t')[0]!.textContent, 'Asked 3 Nov 14:20');
    assert.equal(byClass(restart, 'fm-dkg-t')[0]!.children.length, 0);
    const counts = (g: FakeNode): string => byClass(g, 'fm-dkg-h')[0]!.children[1]!.textContent;
    assert.equal(counts(session), '2 proposals'); assert.equal(counts(restart), '1 proposal');
    assert.equal(byClass(session, 'fm-card').length, 2);
    // the loose proposal is a card of the list itself, outside any group
    const loose = byClass(dockOf(r)!, 'fm-dock-l')[0]!.children.filter((k) => k.classNames().includes('fm-card'));
    assert.equal(loose.length, 1); assert.equal(loose[0]!.children[0]!.textContent, 'Proposal g4');
  });
  test('Collapse hides the cards of the group and reads Expand with aria-expanded false; Expand shows them again; the focus stays on the toggle; Dismiss all stands beside it', async () => {
    const r = await mk({ proposals: [prop('c1', [3001, 3181], { askId: 'ask-c', askedAt: T0 - 60_000 })] });
    await settleAll(r);
    const toggle = (): FakeNode => byClass(r.root, 'fm-dkg-h')[0]!.descendants().filter((n) => n.tagName === 'button')[0]!;
    assert.equal(toggle().textContent, 'Collapse'); assert.equal(toggle().getAttribute('aria-expanded'), 'true');
    toggle().focus(); toggle().click();
    assert.equal(toggle().textContent, 'Expand'); assert.equal(toggle().getAttribute('aria-expanded'), 'false');
    assert.equal(cards(r).length, 0);
    assert.equal(r.doc.activeElement, toggle(), 'focus survives the redraw');
    toggle().click();
    assert.equal(toggle().textContent, 'Collapse'); assert.equal(cards(r).length, 1);
    assert.deepEqual(byClass(r.root, 'fm-dkg-h')[0]!.descendants().filter((n) => n.tagName === 'button').map((b) => b.textContent), ['Collapse', 'Dismiss all']);
  });
});

describe('the dock controller (fakes): DK-8 the batch card, a character pilot, the AI-off rule', () => {
  const sliceDeps = (o: { state?: unknown; ask?: unknown; inbox?: Proposal[]; input?: () => unknown; evaluate?: () => void } = {}) => {
    const listeners = new Set<() => void>();
    const calls = { evaluate: 0, read: 0 };
    const assist = {
      state: () => ({ inbox: o.inbox ?? [], removedOldest: false, shared: [], shareNeeded: false, shareRequests: [], asks: [] }), subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
      ackRemoved: () => undefined,
    };
    const askState = { availability: 'ready', ask: null, job: null, ...(o.ask as object ?? {}) };
    const ask = { state: () => askState, subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; } };
    let held: unknown = o.input === undefined ? { kind: 'allV' } : null;
    const skills = { inputFor: () => held, snapshot: () => ({ asOf: T0 }), read: async () => { calls.read++; held = { kind: 'allV' }; }, onChange: () => () => undefined };
    const engine = { onState: () => () => undefined, evaluate: async () => { calls.evaluate++; throw new Error('not expected'); }, itemInfo: async () => new Map() };
    const deps = { assist, ask, engine, skills, store: () => null, characters: () => [{ id: 1, name: 'Fixture Pilot A' }], formatTime: (ms: number) => new Date(ms).toISOString().slice(11, 16), now: () => T0, pinned: () => false, setPinned: () => undefined };
    return { deps: deps as unknown as Parameters<typeof createDock>[0], calls, fire: () => { for (const f of [...listeners]) f(); } };
  };
  test('DK-8: a finished batch ask shows "{title}: {ok} drafts ready, {nc} without a fit." (the request text when the session has it, else the consumer); a running one shows nothing', () => {
    const s = sliceDeps({ ask: { ask: { askId: 'a1', state: 'done', jobId: 'j1' }, job: { state: 'done', total: 5, done: 5, withFit: 3, noFit: 2 } } });
    const dock: Dock = createDock(s.deps);
    assert.deepEqual(dock.model().batches.map((b) => b.text), ['AI Chat: 3 drafts ready, 2 without a fit.']);
    assert.equal(dock.model().visible, true);
    dock.noteAsk('a1', 'Alliance doctrines for Orsa Kell');
    assert.deepEqual(dock.model().batches.map((b) => b.text), ['Alliance doctrines for Orsa Kell: 3 drafts ready, 2 without a fit.']);
    const running = createDock(sliceDeps({ ask: { ask: { askId: 'a1', state: 'job', jobId: 'j1' }, job: { state: 'running', total: 5, done: 2, withFit: 1, noFit: 1 } } }).deps);
    assert.deepEqual(running.model().batches, []); assert.equal(running.model().visible, false);
  });
  test('AI-off: with no proposal the controller makes no engine call, no store read and no skills read; it only listens', () => {
    const s = sliceDeps({ ask: { availability: 'unknown' } });
    const dock = createDock(s.deps);
    s.fire();
    assert.equal(dock.model().visible, false);
    assert.deepEqual([s.calls.evaluate, s.calls.read], [0, 0]);
  });
  test('a character pilot whose skills are not held is read once, then the card is computed: meta "From AI Chat · {name} · as of {time}"', async () => {
    const p = prop('pc', [3001, 3191], { skill: { kind: 'character', characterId: 1 } });
    const s = sliceDeps({ inbox: [p], input: () => null });
    const forged = s.deps.engine as unknown as { evaluate: () => Promise<unknown> };
    forged.evaluate = async () => { s.calls.evaluate++; return { stats: { dps: { total: 10 }, tank: { ehp: 20 } }, resources: { cpu: { used: 1, capacity: 2 }, pg: { used: 1, capacity: 2 }, calibration: { used: 0, capacity: 0 }, turrets: { used: 0, capacity: 0 }, launchers: { used: 0, capacity: 0 }, droneBandwidth: { used: 0, capacity: 0 }, droneBay: { used: 0, capacity: 0 }, slots: {} }, violations: [], flags: { estimated: [], unmodelled: [] }, perModule: [] }; };
    const dock = createDock(s.deps);
    s.fire();
    await new Promise((res) => setTimeout(res, 20));
    assert.equal(s.calls.read, 1, 'read once');
    const c = dock.model().groups[0]!.cards[0]!;
    assert.equal(c.meta, 'From AI Chat · Fixture Pilot A · as of 12:00');
    assert.equal(s.calls.evaluate >= 1, true);
  });
});

describe('the strings and the board', () => {
  test('the DK strings are the spec wording', () => {
    assert.equal(t('fm.dk.2'), 'Checking the proposal…');
    assert.equal(t('fm.dk.4', { violation: 'x' }), 'Does not fit: x.');
    assert.equal(t('fm.dk.14.collapse'), 'Collapse'); assert.equal(t('fm.dk.14.expand'), 'Expand');
  });
});

// ---- further cases -------------------------------------------------------------------------------------------------------------

describe('one polite announcement per arriving card: the list is updated in place', () => {
  test('an emit that changes nothing keeps every DOM node; a new card inserts one node and keeps the others', async () => {
    const r = await mk({ proposals: [prop('k1', [3001, 3201]), prop('k2', [3001, 3202])], forge: { [BASE_KEY]: { ...OK, dps: 1, ehp: 1 }, '3001,3201': { ...OK, dps: 1, ehp: 1 }, '3001,3202': { ...OK, dps: 1, ehp: 1 } } });
    await settleAll(r);
    const list = byClass(dockOf(r)!, 'fm-dock-l')[0]!;
    const before = [...list.children];
    assert.equal(before.length, 2);
    r.app.dock().noteAsk('zz-unused', 'nothing on screen changes');
    r.app.dock().recheck(); await settleAll(r);
    assert.equal(byClass(dockOf(r)!, 'fm-dock-l')[0], list, 'the live region itself is the same node');
    assert.deepEqual(list.children.map((c, i) => c === before[i]), [true, true], 'every card is the same node');
    const res = await r.app.assist().service()!.proposalSubmit({ title: 'Third', kind: 'edit', eft: '[Rifter, Swap]\nGyrostabilizer II\n\n1MN Afterburner II\n\n\n' }, AI, { builtIn: true });
    assert.equal(res.status, 'queued'); await settleAll(r);
    assert.equal(list.children.length, 3);
    assert.equal(list.children.filter((c) => before.includes(c)).length, 2, 'the two old cards are untouched; one node is new');
  });
  test('a card whose state changes is rebuilt, its neighbours are not', async () => {
    let release!: () => void; const gate = new Promise<void>((res) => { release = res; });
    const r = await mk({ proposals: [prop('s1', [3001, 3231]), prop('s2', [3001, 3232])], forge: { [BASE_KEY]: { ...OK, dps: 1, ehp: 1 }, '3001,3231': { ...OK, dps: 1, ehp: 1 }, '3001,3232': { ...OK, dps: 1, ehp: 1 } }, hold: { key: '3001,3232', gate } });
    await settleAll(r);
    const [a, b] = [...byClass(dockOf(r)!, 'fm-dock-l')[0]!.children];
    assert.deepEqual([stateOf(a!), stateOf(b!)].sort(), ['checking', 'pending']);
    release(); await settleAll(r);
    const after = [...byClass(dockOf(r)!, 'fm-dock-l')[0]!.children];
    const pendingBefore = [a!, b!].find((c) => stateOf(c) === 'pending')!;
    assert.ok(after.includes(pendingBefore), 'the card that did not change is the same node');
    assert.deepEqual(after.map(stateOf), ['pending', 'pending']);
  });
  test('the cards of a group are kept when one arrives; the toggle keeps the focus when the header is redrawn', async () => {
    const r = await mk({ proposals: [prop('q1', [3001, 3241], { askId: 'ask-q', askedAt: T0 - 60_000, createdAt: T0 - 90_000 })] });
    await settleAll(r);
    const group = byClass(r.root, 'fm-dkg')[0]!; const first = cards(r)[0]!;
    const p2 = prop('q2', [3001, 3242], { askId: 'ask-q', askedAt: T0 - 60_000, createdAt: T0 - 80_000 });
    await r.store.proposals.put(p2, ownerOf(p2));
    r.app.assist().stop(); await r.app.assist().start(r.store); await settleAll(r);
    assert.equal(byClass(r.root, 'fm-dkg')[0], group, 'the group node is reused');
    assert.ok(cards(r).includes(first)); assert.equal(cards(r).length, 2);
  });
});

describe('evaluations are idle work and are redone only for a card whose input changed', () => {
  test('every evaluation for a card runs at idle priority', async () => {
    const r = await mk({ proposals: [prop('i1', [3001, 3251])], forge: {} });
    await settleAll(r);
    const mine = r.evals.filter((e) => e.startsWith('3001,3251|') || e.startsWith(`${BASE_KEY}|`));
    assert.ok(mine.length >= 2, mine.join(' '));
    assert.deepEqual(mine.filter((e) => !e.endsWith('|idle')), []);
  });
  test('a change of the Skills choice that does not change a card\'s input redoes nothing and leaves the card as it is', async () => {
    const r = await mk({ proposals: [prop('i2', [3001, 3261])], forge: { [BASE_KEY]: { ...OK, dps: 5, ehp: 5 }, '3001,3261': { ...OK, dps: 6, ehp: 6 } } });
    await settleAll(r);
    const card = cards(r)[0]!; assert.equal(stateOf(card), 'pending');
    const n = r.evals.length;
    r.app.skills().select({ kind: 'allZero' }); await settleAll(r);
    assert.equal(r.evals.slice(n).filter((e) => e.startsWith('3001,3261|')).length, 0, 'no evaluation for the card');
    assert.equal(cards(r)[0], card); assert.equal(stateOf(cards(r)[0]!), 'pending', 'it did not fall back to Checking');
  });
});

describe('skills that cannot be read: SK-4 and All skills V', () => {
  test('a character pilot whose read fails is computed under All skills V, with the SK-4 line, uncertain, no spinner', async () => {
    const pilot = CHARS[0]!;
    const r = await mk({ proposals: [prop('f1', [3001, 3271], { skill: { kind: 'character', characterId: pilot.id } })], forge: { [BASE_KEY]: { ...OK, dps: 5, ehp: 5 }, '3001,3271': { ...OK, dps: 6, ehp: 6 } } });
    await settleAll(r);
    const c = cards(r)[0]!;
    assert.equal(stateOf(c), 'uncertain');
    assert.deepEqual(cardText(c).slice(-1), [`Could not read skills for ${pilot.name}. Using all skills V.`]);
    assert.equal(byClass(c, 'fm-spin').length, 0);
    assert.ok(r.evals.includes('3001,3271|allV|idle'), r.evals.join(' '));
  });
});

describe('DK-3 SV-14: the rule that was used', () => {
  test('a draft the solver made under the fallback says so: Fix names the tolerance and the baseline; the others say the loss does not stop it; no policy, no line', async () => {
    const ok = { ...OK, dps: 5, ehp: 5 };
    const r = await mk({ proposals: [
      prop('v1', [3001, 3281], { policy: { from: 'fallback', kind: 'refit', baseline: 'flown' } }),
      prop('v2', [3001, 3282], { policy: { from: 'fallback', kind: 'convert', baseline: 'flown' } }),
      prop('v3', [3001, 3283]),
    ], forge: { [BASE_KEY]: ok, '3001,3281': ok, '3001,3282': ok, '3001,3283': ok } });
    await settleAll(r);
    const by = (title: string): FakeNode => cards(r).find((c) => c.children[0]!.textContent === title)!;
    assert.equal(cardText(by('Proposal v1')).at(-1), 'No rule was given, so Fix kept DPS and EHP at 98 % of as flown.');
    assert.equal(by('Proposal v1').children.find((k) => !k.classNames().includes('fm-acts') && k.textContent.startsWith('No rule'))!.classNames()[0], 'fm-card-s');
    assert.equal(cardText(by('Proposal v2')).at(-1), 'No rule was given, so the change is reported and a loss does not stop it.');
    assert.equal(byClass(by('Proposal v3'), 'fm-card-s').length, 0);
  });
  test('a stored policy that is not the exact shape is ignored (the page does not trust the row)', async () => {
    const ok = { ...OK, dps: 5, ehp: 5 };
    const bad = prop('v4', [3001, 3284]); (bad as unknown as { policy: unknown }).policy = { from: 'request', kind: 'refit', baseline: 'flown' };
    const r = await mk({ proposals: [bad], forge: { [BASE_KEY]: ok, '3001,3284': ok } });
    await settleAll(r);
    assert.equal(byClass(cards(r)[0]!, 'fm-card-s').length, 0);
  });
});

describe('DK-4 with a violation that has no line', () => {
  test('the card still reads as a sentence: "Does not fit."', async () => {
    const r = await mk({ proposals: [prop('e1', [3001, 3291])], forge: { [BASE_KEY]: { ...OK, dps: 1, ehp: 1 }, '3001,3291': { violations: [{ code: 'rigSize', severity: 'hard' }] } } });
    await settleAll(r);
    assert.deepEqual(cardText(cards(r)[0]!).slice(-1), ['Does not fit.']);
  });
});

describe('the view cleans what the model wrote (the model it is given is not trusted to be clean)', () => {
  const card = (o: Partial<CardModel> = {}): CardModel => ({ id: 'c', state: 'pending', title: 'T', meta: 'M', line: null, figures: null, note: null, rule: null, actions: [], acceptDisabled: false, ...o });
  const viewOf = (m: Partial<DockModel>, extra: Partial<Record<keyof Dock, unknown>> = {}, hooks: Parameters<typeof mountDock>[2] = {}): { pane: FakeNode; doc: ReturnType<typeof makeDom>['doc'] } => {
    const model: DockModel = { visible: true, pinned: false, removedOldest: false, empty: false, groups: [], batches: [], answers: [], shares: [], preview: null, ...m };
    const dock = {
      model: () => model, subscribe: () => () => undefined, setPinned: () => undefined, close: () => undefined, toggleGroup: () => undefined, noteAsk: () => undefined,
      noteAccepted: () => undefined, open: () => undefined, refresh: () => undefined, recheck: () => undefined, stop: () => undefined, ...(extra as object),
    } as unknown as Dock;
    const { doc } = makeDom();
    const v = mountDock(doc as unknown as Document, dock, hooks);
    return { pane: v.pane() as unknown as FakeNode, doc };
  };
  test('title, note, answer and the DK-8 line: bidi controls gone, markup as text, dir="auto"', () => {
    const evil = 'a‮b <i>x</i>';
    const { pane } = viewOf({
      groups: [{ key: '', header: null, cards: [card({ title: evil, note: evil })] }],
      batches: [{ askId: 'b', text: `${evil}: 3 drafts ready, 2 without a fit.` }], answers: [{ askId: 'a', meta: 'm', text: evil }],
    });
    const texts = byClass(pane, 'fm-card-t')[0]!;
    assert.equal(texts.textContent, 'ab <i>x</i>'); assert.equal(texts.getAttribute('dir'), 'auto');
    const quotes = byClass(pane, 'fm-quote');
    assert.deepEqual(quotes.map((q) => q.textContent), ['ab <i>x</i>', 'ab <i>x</i>']);
    for (const q of quotes) assert.equal(q.getAttribute('dir'), 'auto');
    const batch = byClass(pane, 'fm-card').find((c) => c.getAttribute('data-state') === 'batch')!;
    assert.equal(batch.children[0]!.textContent, 'ab <i>x</i>: 3 drafts ready, 2 without a fit.'); assert.equal(batch.children[0]!.getAttribute('dir'), 'auto');
    assert.equal(pane.descendants().some((n) => n.tagName === 'i'), false);
  });
  test('the list is the only live region: no role=status on DK-2 or DK-11', () => {
    const { pane } = viewOf({ removedOldest: true, groups: [{ key: '', header: null, cards: [card({ state: 'checking' })] }] });
    assert.deepEqual(pane.descendants().filter((n) => n.getAttribute('role') === 'status'), []);
    assert.equal(byClass(pane, 'fm-dock-l')[0]!.getAttribute('aria-live'), 'polite');
    assert.equal(byClass(pane, 'fm-msg')[0]!.getAttribute('data-tone'), 'own');
  });
  test('a finished model batch offers no Open results: its results are not in the library (M14), so nothing is drawn or clicked for a folder', () => {
    const { pane } = viewOf({ batches: [{ askId: 'b', text: 'AI Chat: 3 drafts ready, 2 without a fit.' }] });
    const batches = byClass(pane, 'fm-card').filter((c) => c.getAttribute('data-state') === 'batch');
    assert.equal(batches.length, 1); assert.deepEqual(actsOf(batches[0]!), []);
    assert.equal(byName(pane, 'Open results').length, 0);
    assert.equal(byClass(batches[0]!, 'fm-acts').length, 0, 'no action row');
  });
});

// ---- the actions (board-l7-ask-dock, board-proposals Preview) ----------------------------------------------------------------
// A user click is `dispatch('click')` (trusted); `.click()` is a script's (untrusted). Nothing here is reachable from the service: only the person at the window accepts, rejects, dismisses or shares.

const press = (n: FakeNode): void => { n.dispatch('click'); };
const disabledOf = (c: FakeNode): string[] => (c.children.find((k) => k.classNames().includes('fm-acts'))?.children ?? []).filter((b) => b.hasAttribute('disabled')).map((b) => b.textContent);
/** Named synthetic items: the fake engine knows no names, so Preview lines would be empty. */
const nameItems = (r: FmRig): void => { r.engine.itemInfo = async (ids: number[]) => new Map(ids.map((i) => [i, { name: `Module ${i}` }])) as never; };
const LATER = 1100;                                                       // a share prompt ignores a Share click for a second after the card appears
const act = (scope: FakeNode, name: string): FakeNode => { const b = byName(scope, name).filter((n) => n.tagName === 'button'); assert.equal(b.length, 1, `one button "${name}", found ${b.length}`); return b[0]!; };
const SWAP_EFT = '[Rifter, Swap]\nGyrostabilizer II\n\n1MN Afterburner II\n\n\n';
const FIXED: Record<string, Forged> = { [BASE_KEY]: { ...OK, dps: 100, ehp: 1000 } };
const withFixed = (more: Record<string, Forged>): Record<string, Forged> => ({ ...FIXED, ...more });
const tablesOf = async (r: { store: LibraryStore }): Promise<Record<string, unknown[]>> => (await probe(r.store).tables()) as Record<string, unknown[]>;
/** The tables that differ, and in each the records that are new and the ones that went. */
function tableDiff(a: Record<string, unknown[]>, b: Record<string, unknown[]>): Record<string, { added: unknown[]; removed: unknown[] }> {
  const out: Record<string, { added: unknown[]; removed: unknown[] }> = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = (a[k] ?? []).map((v) => JSON.stringify(v)); const y = (b[k] ?? []).map((v) => JSON.stringify(v));
    const added = y.filter((v) => !x.includes(v)); const removed = x.filter((v) => !y.includes(v));
    if (added.length > 0 || removed.length > 0) out[k] = { added: added.map((v) => JSON.parse(v) as unknown), removed: removed.map((v) => JSON.parse(v) as unknown) };
  }
  return out;
}
const localDrafts = async (store: LibraryStore) => (await store.rows({ root: 'local', limit: 500 })).rows.filter((x) => x.kind === 'draft');

describe('T15 the actions of each card (DK-3 to DK-7)', () => {
  test('pending: Preview, Accept as draft (primary), Reject; DK-4 and DK-7: the same with Accept disabled; uncertain: all three; checking: none', async () => {
    let release!: () => void; const gate = new Promise<void>((res) => { release = res; });
    const r = await mk({ proposals: [prop('a1', [3001, 3301]), prop('a2', [3001, 3302]), prop('a3', [3001, 3303]), prop('a4', [3001, 3304], { base: { libraryId: base.row.id, hash: 'h-old', name: 'Base fit' } }), prop('a5', [3001, 3305])], forge: withFixed({
      '3001,3301': { ...OK, dps: 110, ehp: 1100 },
      '3001,3302': { violations: [{ code: 'cpu', severity: 'hard', use: { used: 471, capacity: 425 } }] },
      '3001,3303': { ...OK, dps: 110, ehp: 1100, unmodelled: [{ what: 'ancillary repairer charge use', affects: ['tank'] }] },
      '3001,3304': { ...OK, dps: 110, ehp: 1100 }, '3001,3305': { ...OK, dps: 1, ehp: 1 },
    }), hold: { key: '3001,3305', gate } });
    await settleAll(r);
    const by = (id: string): FakeNode => cards(r).find((c) => c.children[0]!.textContent === `Proposal ${id}`)!;
    assert.deepEqual([stateOf(by('a1')), stateOf(by('a2')), stateOf(by('a3')), stateOf(by('a4')), stateOf(by('a5'))], ['pending', 'bad', 'uncertain', 'stale', 'checking']);
    assert.deepEqual(actsOf(by('a1')), ['Preview', 'Accept as draft', 'Reject']);
    assert.deepEqual(actsOf(by('a2')), ['Preview', 'Accept as draft', 'Reject']); assert.deepEqual(disabledOf(by('a2')), ['Accept as draft'], 'DK-4: Accept is drawn, disabled (board, spec)');
    assert.deepEqual(actsOf(by('a3')), ['Preview', 'Accept as draft', 'Reject']);
    assert.deepEqual(actsOf(by('a4')), ['Preview', 'Accept as draft', 'Reject']); assert.deepEqual(disabledOf(by('a4')), ['Accept as draft'], 'DK-7: same');
    assert.deepEqual(disabledOf(by('a1')), []);
    assert.deepEqual(actsOf(by('a5')), []);
    for (const id of ['a1', 'a2', 'a3', 'a4', 'a5']) assert.equal(by(id).getAttribute('tabindex'), '-1', 'a card takes the focus by itself (never a button that commits)');
    const acts = byClass(by('a1'), 'fm-acts')[0]!;
    assert.deepEqual(acts.children.map((b) => b.classNames()), [['fm-btn', 'is-sm'], ['fm-btn', 'is-sm', 'is-pri'], ['fm-btn', 'is-sm']]);
    assert.ok(acts.children.every((b) => b.tagName === 'button' && b.getAttribute('type') === 'button'));
    assert.equal(acts.parentNode, by('a1'), 'the row is the last child of the card');
    release(); await settleAll(r);
  });
});

describe('T15 Accept as draft', () => {
  test('a user click makes exactly one Local draft from the proposal, computed again by the engine; the stored library changes by that draft only; the card turns DK-6 and the focus goes to Open draft', async () => {
    const r = await mk({ proposals: [prop('pa', [3001, 3311]), prop('pb', [3001, 3312])], forge: withFixed({ '3001,3311': { ...OK, dps: 110, ehp: 1100 }, '3001,3312': { ...OK, dps: 120, ehp: 1200 } }) });
    await settleAll(r);
    const before = await tablesOf(r);
    const card = cards(r).find((c) => c.children[0]!.textContent === 'Proposal pa')!;
    card.querySelectorAll('button').find((b) => b.textContent === 'Accept as draft')!.focus();
    act(card, 'Accept as draft').click(); await settleAll(r);                              // a script's click: nothing
    assert.deepEqual(await tablesOf(r), before); assert.equal(stateOf(cards(r).find((c) => c.children[0]!.textContent === 'Proposal pa')!), 'pending');
    press(act(card, 'Accept as draft')); await settleAll(r);
    const drafts = await localDrafts(r.store);
    assert.equal(drafts.length, 1);
    const d = drafts[0]!; const b = (await r.store.body(d.id))! as Draft;
    assert.equal(d.root, 'local'); assert.equal(d.kind, 'draft'); assert.equal(d.name, 'Proposed pa');
    assert.deepEqual(d.provenance, { source: 'assistant', ref: { kind: 'assistant', runId: 'pa' } });
    assert.equal(b.reason, 'assistant'); assert.equal(b.baseChanged, false);
    assert.deepEqual(b.derivedFrom, { ref: base.row.provenance.ref, baseHash: base.row.hash });
    assert.equal(modsOf(b.fit), '3001,3311', 'the modules are the proposal\'s');
    assert.equal(d.hash, (await r.engine.hash(b.fit)).hash, 'the hash is the engine\'s, not anything the proposal said');
    assert.equal(d.hullTypeId, 587);
    const diff = tableDiff(before, await tablesOf(r));
    for (const [table, x] of Object.entries(diff)) {
      if (x.removed.length > 0) { assert.equal(x.added.length, 0, `${table}: only the accepted proposal went`); assert.ok(x.removed.every((v) => (v as { id?: string }).id === 'pa'), `${table}: it is the proposal of the card`); }
      else assert.ok(JSON.stringify(x.added).includes(d.id), `${table}: only the new draft was added`);
    }
    assert.ok(Object.values(diff).some((x) => x.removed.length === 1), 'the accepted proposal row went (+1 draft, -that row)');
    assert.deepEqual((await r.store.proposals.list()).map((p) => p.id), ['pb']);
    const done = cards(r).find((c) => c.children[0]!.textContent === 'Proposal pa')!;
    assert.equal(stateOf(done), 'accepted');
    assert.deepEqual(cardText(done), ['Proposal pa', "Accepted as draft 'Proposed pa'."]); assert.deepEqual(actsOf(done), ['Open draft']);
    assert.equal(r.doc.activeElement, act(done, 'Open draft'), 'the focus is on the one action the card has now');
    assert.equal(stateOf(cards(r).find((c) => c.children[0]!.textContent === 'Proposal pb')!), 'pending', 'the other card is untouched');
  });
  test('Open draft opens the draft in the editor', async () => {
    const r = await mk({ proposals: [prop('po', [3001, 3321])], forge: withFixed({ '3001,3321': { ...OK, dps: 110, ehp: 1100 } }) });
    await settleAll(r);
    press(act(cards(r)[0]!, 'Accept as draft')); await settleAll(r);
    const d = (await localDrafts(r.store))[0]!;
    press(act(cards(r)[0]!, 'Open draft')); await settleAll(r);
    assert.equal(r.app.editorRow()?.id, d.id);
    assert.equal(r.app.state().focus, 'editor');
  });
  test('the engine decides at the click: a proposal that no longer fits is not accepted, no draft is made, and the card says so', async () => {
    const r = await mk({ proposals: [prop('pf', [3001, 3331])], forge: withFixed({ '3001,3331': { ...OK, dps: 110, ehp: 1100 } }) });
    await settleAll(r);
    assert.equal(stateOf(cards(r)[0]!), 'pending');
    const real = r.engine.evaluate.bind(r.engine);
    r.engine.evaluate = async (f, sk, o, p) => { const ev = structuredClone(await real(f, sk, o, p)); if (modsOf(f) === '3001,3331') ev.violations = [{ code: 'cpu', severity: 'hard', use: { used: 471, capacity: 425 } }]; return ev; };
    const before = await tablesOf(r);
    press(act(cards(r)[0]!, 'Accept as draft')); await settleAll(r);
    assert.deepEqual(await tablesOf(r), before);
    assert.equal(stateOf(cards(r)[0]!), 'bad'); assert.deepEqual(actsOf(cards(r)[0]!), ['Preview', 'Accept as draft', 'Reject']); assert.deepEqual(disabledOf(cards(r)[0]!), ['Accept as draft']);
  });
  test('an in-game base: the draft gets its owned origins row (as L3 drafts do), derivedFrom stays null', async () => {
    const store = await makeHostStore();
    const esi = esiEntry(CHARS[0]!.id, 7001, { hashVersion: 0 });
    await store.put([esi]);
    const p = prop('pe', [3001, 3341], { base: { libraryId: esi.row.id, hash: esi.row.hash, name: esi.row.name } });
    const r = await mk({ store, withBase: false, proposals: [p], forge: { [modsOf(esi.body.fit)]: { ...OK, dps: 100, ehp: 1000 }, '3001,3341': { ...OK, dps: 110, ehp: 1100 } } });
    await settleAll(r);
    press(act(cards(r)[0]!, 'Accept as draft')); await settleAll(r);
    const d = (await localDrafts(store))[0]!;
    assert.ok(d, 'a draft was made');
    assert.deepEqual(await store.origins.get(d.id), { id: d.id, characterId: CHARS[0]!.id, fittingId: 7001, baseHash: esi.row.hash });
    const owned = Object.values(await tablesOf({ store })).flat().filter((v) => JSON.stringify(v).includes(`"id":"${d.id}"`) && JSON.stringify(v).includes('fittingId'));
    assert.ok(owned.length === 1 && (owned[0] as { owner?: unknown }).owner === CHARS[0]!.id, 'the origins row is owned by the fit\'s character');
    assert.equal(((await store.body(d.id)) as Draft).derivedFrom, null);
    assert.equal(d.ownerKey, 'local'); assert.equal((await tablesOf({ store })).fits === undefined, false);
  });
  test('a proposal with no library base is accepted too: no link back', async () => {
    const p = prop('pn', [3001, 3351]); delete (p as { base?: unknown }).base;
    const r = await mk({ proposals: [p], forge: { '3001,3351': { ...OK, dps: 5, ehp: 5 } } });
    await settleAll(r);
    press(act(cards(r)[0]!, 'Accept as draft')); await settleAll(r);
    const d = (await localDrafts(r.store))[0]!;
    assert.equal(((await r.store.body(d.id)) as Draft).derivedFrom, null);
    assert.equal(await r.store.origins.get(d.id), null);
  });
  test('a held row (tied to a pilot) is accepted into a NULL-owner Local draft with every listed character name stripped from name, description, comments and unresolved lines', async () => {
    const who = CHARS[0]!.name;
    const p = prop('ph', [3001, 3371], { title: `${who} brawl`, heldBy: [CHARS[0]!.id], body: { ...body('b-ph', `${who} special`, fit(587, [3001, 3371])), description: `Made for ${who.toUpperCase()}`, comments: [`for ${who}`], unresolved: [{ line: `${who} extra` }] } });
    delete (p as { base?: unknown }).base;
    const r = await mk({ proposals: [p], forge: { '3001,3371': { ...OK, dps: 5, ehp: 5 } } });
    await settleAll(r);
    press(act(cards(r)[0]!, 'Accept as draft')); await settleAll(r);
    const d = (await localDrafts(r.store))[0]!; const b = (await r.store.body(d.id)) as Draft;
    assert.equal(d.ownerKey, 'local');
    assert.ok(!JSON.stringify([d, b]).toLowerCase().includes(who.toLowerCase()), 'no listed character name reaches the NULL-owner draft');
    assert.ok(b.name.includes('[character]') && b.description.includes('[character]') && b.comments[0]!.includes('[character]'));
  });
  test('the stored row goes after the draft is written; a restart shows nothing again, and a double click makes one draft', async () => {
    const store = await makeHostStore(); await store.put([base]);
    const first = await mk({ store, proposals: [prop('pr', [3001, 3361])], forge: withFixed({ '3001,3361': { ...OK, dps: 110, ehp: 1100 } }) });
    await settleAll(first);
    const b = act(cards(first)[0]!, 'Accept as draft');
    press(b); press(b); await settleAll(first);
    assert.equal((await localDrafts(store)).length, 1);
    assert.equal(stateOf(cards(first)[0]!), 'accepted', 'the card stays (page memory)');
    first.done(); open.splice(open.indexOf(first), 1);
    const r = await mk({ store, forge: withFixed({}) });
    await settleAll(r);
    assert.equal(cards(r).length, 0); assert.equal((await localDrafts(store)).length, 1);
  });
  test('Accept in flight, then Reject: no draft is made after the row is gone', async () => {
    let release!: () => void; const gate = new Promise<void>((res) => { release = res; });
    const r = await mk({ proposals: [prop('pj', [3001, 3365])], forge: withFixed({ '3001,3365': { ...OK, dps: 110, ehp: 1100 } }) });
    await settleAll(r);
    const real = r.engine.hash.bind(r.engine);
    r.engine.hash = async (...a) => { await gate; return real(...a); };
    press(act(cards(r)[0]!, 'Accept as draft')); await settleAll(r);
    assert.equal(await r.app.dock().reject('pj', true), true);
    release(); await settleAll(r);
    assert.equal((await localDrafts(r.store)).length, 0);
  });
  test('M17: Accept evaluates and hashes the fit it writes: without the cargo and implants the card does not show', async () => {
    const implant = typeByName('Low-grade Snake Alpha')!.typeId;
    const extras = { ...fit(587, [3001, 3381], [{ typeId: 3001, quantity: 5 }]), implants: [implant] };
    const r = await mk({ proposals: [prop('pk', [3001, 3381], { body: body('b-pk', 'Proposed pk', extras) })], forge: withFixed({ '3001,3381': { ...OK, dps: 110, ehp: 1100 } }) });
    await settleAll(r);
    const seen: Array<{ what: string; cargo: unknown; implants: unknown }> = [];   // the calls of the click (priority now); the card's own checks run at idle
    const ev = r.engine.evaluate.bind(r.engine), hs = r.engine.hash.bind(r.engine);
    r.engine.evaluate = async (f, sk, o, p) => { if (p !== 'idle') seen.push({ what: 'evaluate', cargo: f.cargo, implants: f.implants }); return ev(f, sk, o, p); };
    r.engine.hash = async (f, p) => { if (p !== 'idle') seen.push({ what: 'hash', cargo: f.cargo, implants: f.implants }); return hs(f, p); };
    press(act(cards(r)[0]!, 'Accept as draft')); await settleAll(r);
    const d = (await localDrafts(r.store))[0]!;
    assert.ok(d, 'a draft was made');
    assert.ok(seen.some((s) => s.what === 'evaluate') && seen.some((s) => s.what === 'hash'), JSON.stringify(seen));
    for (const s of seen) assert.deepEqual([s.cargo, s.implants], [[], []], `${s.what}: the fit Accept writes`);
    assert.equal(d.hash, (await hs(((await r.store.body(d.id)) as Draft).fit)).hash, 'the stored hash is of the stored fit');
  });
  test('the Accept click computes under the proposal\'s skills (All skills 0 here), not All skills V', async () => {
    const r = await mk({ proposals: [prop('pz', [3001, 3366], { skill: { kind: 'allZero' } })], forge: withFixed({ '3001,3366': { ...OK, dps: 110, ehp: 1100 } }) });
    await settleAll(r);
    const calls = (r.evals as string[]); const n = calls.length;
    press(act(cards(r)[0]!, 'Accept as draft')); await settleAll(r);
    const at = calls.slice(n).filter((c) => c.startsWith('3001,3366|'));
    assert.deepEqual(at, ['3001,3366|allZero|now']);
  });
});

describe('T15 Reject, and the focus after it', () => {
  test('a user click removes the stored row and the card; the focus goes to the next card (a container, not a button that commits); a script click does nothing', async () => {
    const r = await mk({ proposals: [prop('r1', [3001, 3371], { createdAt: T0 - 5 * 60_000 }), prop('r2', [3001, 3372], { createdAt: T0 - 4 * 60_000 })], forge: withFixed({ '3001,3371': { ...OK, dps: 110, ehp: 1100 }, '3001,3372': { ...OK, dps: 110, ehp: 1100 } }) });
    await settleAll(r);
    const first = (): FakeNode => cards(r)[0]!;
    assert.equal(first().children[0]!.textContent, 'Proposal r1');
    act(first(), 'Reject').click(); await settleAll(r);
    assert.equal(cards(r).length, 2); assert.equal((await r.store.proposals.list()).length, 2);
    act(first(), 'Reject').focus(); press(act(first(), 'Reject')); await settleAll(r);
    assert.deepEqual(cards(r).map((c) => c.children[0]!.textContent), ['Proposal r2']);
    assert.deepEqual((await r.store.proposals.list()).map((p) => p.id), ['r2']);
    assert.equal(r.app.assist().state().inbox.length, 1);
    assert.equal(r.doc.activeElement, cards(r)[0], 'the next card itself, never its Accept as draft');
  });
  test('the last card: the dock goes (nothing pending, not pinned) and the focus goes to the library, never to a pane that went', async () => {
    const r = await mk({ proposals: [prop('r3', [3001, 3381])], forge: withFixed({ '3001,3381': { ...OK, dps: 110, ehp: 1100 } }) });
    await settleAll(r);
    act(cards(r)[0]!, 'Reject').focus(); press(act(cards(r)[0]!, 'Reject')); await settleAll(r);
    assert.equal(dockOf(r)?.parentNode === main(r), false);
    assert.ok(byClass(r.root, 'fm-tree-pane')[0]!.contains(r.doc.activeElement as FakeNode), 'the focus is in the tree pane');
  });
  test('pinned: the last Reject leaves DK-10 and the focus on the pane\'s Close button', async () => {
    const r = await mk({ proposals: [prop('r4', [3001, 3391])], forge: withFixed({ '3001,3391': { ...OK, dps: 110, ehp: 1100 } }) });
    await settleAll(r);
    press(byName(dockOf(r)!, 'Keep open')[0]!);
    await r.app.ask().focus(); await settleAll(r);                                  // the pinned empty dock shows while AI Chat is listed
    act(cards(r)[0]!, 'Reject').focus(); press(act(cards(r)[0]!, 'Reject')); await settleAll(r);
    assert.equal(byClass(dockOf(r)!, 'fm-hint')[0]!.textContent, 'No proposals.');
    assert.equal(r.doc.activeElement, byName(dockOf(r)!, 'Close')[0]);
  });
  test('below 900 px the library is a closed drawer: the focus goes to the drawer button', async () => {
    const r = await mk({ proposals: [prop('r5', [3001, 3392])], forge: withFixed({ '3001,3392': { ...OK, dps: 110, ehp: 1100 } }) });
    await settleAll(r);
    r.root.clientWidth = 700;
    act(cards(r)[0]!, 'Reject').focus(); press(act(cards(r)[0]!, 'Reject')); await settleAll(r);
    assert.equal(r.doc.activeElement, byClass(r.root, 'fm-drawer-btn')[0]);
  });
});

describe('T15 Dismiss all (DK-14) and Dismiss (DK-13)', () => {
  test('Dismiss all removes the stored proposals of that ask only; a script click does nothing; the focus goes on to the next group', async () => {
    const r = await mk({ proposals: [
      prop('d1', [3001, 3401], { askId: 'ask-1', askedAt: T0 - 600_000, createdAt: T0 - 500_000 }), prop('d2', [3001, 3402], { askId: 'ask-1', askedAt: T0 - 600_000, createdAt: T0 - 490_000 }),
      prop('d3', [3001, 3403], { askId: 'ask-2', askedAt: T0 - 300_000, createdAt: T0 - 200_000 }),
    ], forge: withFixed({}) });
    await settleAll(r);
    const groups = (): FakeNode[] => byClass(r.root, 'fm-dkg');
    const of = (askId: string): FakeNode => groups().find((g) => byClass(g, 'fm-card').some((c) => c.children[0]!.textContent === (askId === 'ask-1' ? 'Proposal d1' : 'Proposal d3')))!;
    act(of('ask-1'), 'Dismiss all').click(); await settleAll(r);
    assert.equal((await r.store.proposals.list()).length, 3);
    act(of('ask-1'), 'Dismiss all').focus(); press(act(of('ask-1'), 'Dismiss all')); await settleAll(r);
    assert.deepEqual((await r.store.proposals.list()).map((p) => p.id), ['d3']);
    assert.equal(groups().length, 1); assert.deepEqual(cards(r).map((c) => c.children[0]!.textContent), ['Proposal d3']);
    assert.ok(r.doc.activeElement !== null && dockOf(r)!.contains(r.doc.activeElement as FakeNode), 'the focus stays in the dock');
  });
  test('Dismiss on an answer removes it, for good in this session; the answer was never stored; a script click does nothing', async () => {
    const r = await mk();
    const svc = r.app.assist().service()!;
    const long = `A${'x'.repeat(2600)}`;
    svc.asks.register('ask-a', { consumer: AI, askedAt: T0 - 120_000 });
    await svc.askUpdate({ askId: 'ask-a', state: 'done', answer: long }, AI, { builtIn: true });
    await settleAll(r);
    const c = (): FakeNode => cards(r)[0]!;
    assert.equal(byClass(c(), 'fm-quote')[0]!.textContent.length, 2000, 'cut at ANSWER_MAX');
    act(c(), 'Dismiss').click(); await settleAll(r);
    assert.equal(cards(r).length, 1);
    act(c(), 'Dismiss').focus(); press(act(c(), 'Dismiss')); await settleAll(r);
    assert.equal(dockOf(r)?.parentNode === main(r), false, 'nothing left to show: DK-0');
    await svc.askUpdate({ askId: 'ask-a', state: 'done', answer: long }, AI, { builtIn: true }); await settleAll(r);
    assert.equal(cards(r).length, 0, 'a repeated update of a dismissed answer does not bring it back');
    const stored = JSON.stringify(await tablesOf(r)) + JSON.stringify(await r.storage.get({ key: 'ui:v1' })) + JSON.stringify(await r.storage.get({ key: 'asks:v1' }));
    assert.equal(stored.includes('xxxxxxxxxx'), false, 'the answer is page memory only');
  });
});

const lisNamed = (pane: FakeNode): boolean => { const l = byClass(pane, 'fm-diff')[0]!.querySelectorAll('li'); return l.length > 0 && l.every((x) => x.children[0]!.textContent.trim() !== ''); };
describe('T15 Preview: the proposal beside its base', () => {
  test('opens the before-and-after pane in the editor\'s place: Base and Proposal, the module changes, the two-column table; Accept as draft, Reject and Close preview in its header; Close preview gives the focus back to the card', async () => {
    const r = await mk({ proposals: [prop('v1', [3001, 3411])], forge: withFixed({ '3001,3411': { ...OK, dps: 110, ehp: 1100 } }) });
    nameItems(r); await settleAll(r);
    const editor = main(r).children[1]!;
    act(cards(r)[0]!, 'Preview').focus(); press(act(cards(r)[0]!, 'Preview')); await settleAll(r);
    const pane = main(r).children[1]!;
    assert.notEqual(pane, editor); assert.equal(pane.getAttribute('aria-label'), 'Preview'); assert.deepEqual(pane.classNames(), ['fm-pane', 'fm-ed-pane']);
    assert.equal(main(r).children.length, 4, 'library, preview, rail, dock');
    const head = byClass(pane, 'fm-ed-h')[0]!;
    assert.deepEqual(byClass(head, 'fm-ed-tools')[0]!.children.map((b) => b.textContent), ['Accept as draft', 'Reject', 'Close preview']);
    assert.equal(r.doc.activeElement, act(head, 'Close preview'), 'the focus opens on the button that commits nothing');
    assert.ok(lisNamed(pane), 'every module line names a module');
    assert.equal(byClass(head, 'fm-ed-name')[0]!.textContent, 'Proposal v1'); assert.equal(byClass(head, 'fm-ed-name')[0]!.getAttribute('dir'), 'auto');
    assert.deepEqual(byClass(pane, 'fm-ba')[0]!.querySelectorAll('h4').map((h) => h.textContent), ['Base', 'Proposal']);
    const lis = byClass(pane, 'fm-diff')[0]!.querySelectorAll('li');
    assert.ok(lis.length >= 2); assert.deepEqual([...new Set(lis.map((l) => l.getAttribute('data-op')))].sort(), ['in', 'out']);
    const heads = pane.querySelectorAll('thead th');
    assert.equal(heads.length, 4, 'empty corner, Base, Proposal, the delta column');
    assert.ok(byClass(heads[1]!, 'fm-colh')[0]!.children[0]!.textContent === 'Base' && byClass(heads[2]!, 'fm-colh')[0]!.children[0]!.textContent === 'Proposal');
    assert.ok(byClass(heads[1]!, 'fm-colh')[0]!.textContent.includes('Base fit'), 'the base column names the base fit');
    const dps = pane.querySelectorAll('tbody tr').find((tr) => tr.children[0]!.textContent === 'DPS')!;
    assert.equal(dps.children[1]!.textContent, '100'); assert.equal(dps.children[2]!.textContent, '110');
    assert.ok(pane.contains(r.doc.activeElement as FakeNode), 'the focus is in the preview');
    press(act(head, 'Close preview')); await settleAll(r);
    assert.equal(main(r).children[1], editor, 'the editor is back');
    assert.equal(r.doc.activeElement, act(cards(r)[0]!, 'Preview'));
  });
  test('Accept as draft in the preview makes the draft, closes the preview and leaves the focus on Open draft; Reject there removes the proposal', async () => {
    const r = await mk({ proposals: [prop('v2', [3001, 3421]), prop('v3', [3001, 3422])], forge: withFixed({ '3001,3421': { ...OK, dps: 110, ehp: 1100 }, '3001,3422': { ...OK, dps: 120, ehp: 1200 } }) });
    await settleAll(r);
    const cardOf = (title: string): FakeNode => cards(r).find((c) => c.children[0]!.textContent === title)!;
    press(act(cardOf('Proposal v2'), 'Preview')); await settleAll(r);
    press(act(main(r).children[1]!, 'Accept as draft')); await settleAll(r);
    assert.equal((await localDrafts(r.store)).length, 1);
    assert.equal(main(r).children[1]!.getAttribute('aria-label') === 'Preview', false, 'the preview closed');
    assert.equal(r.doc.activeElement, act(cardOf('Proposal v2'), 'Open draft'));
    press(act(cardOf('Proposal v3'), 'Preview')); await settleAll(r);
    press(act(main(r).children[1]!, 'Reject')); await settleAll(r);
    assert.deepEqual((await r.store.proposals.list()).map((p) => p.id), [], 'v2 went with its Accept, v3 with its Reject');
    assert.equal(main(r).children[1]!.getAttribute('aria-label') === 'Preview', false);
  });
  test('a bad or out-of-date proposal can be previewed but not accepted there', async () => {
    const r = await mk({ proposals: [prop('v4', [3001, 3431])], forge: withFixed({ '3001,3431': { violations: [{ code: 'cpu', severity: 'hard', use: { used: 471, capacity: 425 } }] } }) });
    await settleAll(r);
    press(act(cards(r)[0]!, 'Preview')); await settleAll(r);
    const tools = byClass(main(r).children[1]!, 'fm-ed-tools')[0]!;
    assert.deepEqual(tools.children.map((b) => b.textContent), ['Accept as draft', 'Reject', 'Close preview']);
    assert.deepEqual(tools.children.filter((b) => b.hasAttribute('disabled')).map((b) => b.textContent), ['Accept as draft']);
  });
  test('the header count is the card\'s (drones too), the lines include drones, and a character\'s numbers carry the Estimated flag', async () => {
    const withDrone = (f: ReturnType<typeof fit>): ReturnType<typeof fit> => ({ ...f, drones: [{ typeId: 2488, quantity: 5 }] }) as ReturnType<typeof fit>;
    const pb = prop('v6', [3001, 3451]); pb.body = { ...pb.body, fit: withDrone(pb.body.fit) };
    const r = await mk({ proposals: [pb], forge: withFixed({ '3001,3451': { ...OK, dps: 110, ehp: 1100 } }) });
    nameItems(r); await settleAll(r);
    const card = cards(r)[0]!;
    const n = /^(\d+) changes?/.exec(cardText(card)[2]!)![1]!;
    press(act(card, 'Preview')); await settleAll(r);
    const pane = main(r).children[1]!;
    assert.equal(byClass(pane, 'fm-cmp-h')[0]!.children[1]!.textContent, `${n} change${n === '1' ? '' : 's'}`);
    assert.ok(byClass(pane, 'fm-diff')[0]!.querySelectorAll('li').some((l) => l.textContent.includes('Module 2488')), 'the drone line');
    assert.equal(byClass(pane, 'fm-flag').length, 0, 'All skills V is not an estimate');
    const r2 = await mk({ proposals: [prop('v7', [3001, 3452], { skill: { kind: 'character', characterId: CHARS[0]!.id } })], forge: withFixed({ '3001,3452': { ...OK, dps: 110, ehp: 1100 } }) });
    (r2.app.skills() as unknown as { inputFor: () => unknown }).inputFor = () => ({ kind: 'allV' });        // the pilot's skills are held (the rig has no skills to read)
    await settleAll(r2);
    press(act(cards(r2)[0]!, 'Preview')); await settleAll(r2);
    const fl = byClass(main(r2).children[1]!, 'fm-flag');
    assert.equal(fl.length, 1); assert.equal(fl[0]!.getAttribute('data-flag'), 'est'); assert.equal(fl[0]!.textContent, 'Estimated');
  });
  test('the header states the basis used: a pilot whose skills cannot be read is All skills V, with the SK-4 sentence', async () => {
    const ghost = prop('v8', [3001, 3453], { skill: { kind: 'character', characterId: 90000099 } });
    const r = await mk({ forge: withFixed({ '3001,3453': { ...OK, dps: 110, ehp: 1100 } }) });
    await r.store.proposals.put(ghost, ownerOf(ghost));
    r.app.assist().stop(); await r.app.assist().start(r.store); await settleAll(r);
    press(act(cards(r)[0]!, 'Preview')); await settleAll(r);
    const pane = main(r).children[1]!;
    assert.match(byClass(pane, 'fm-cmp-h')[0]!.children[2]!.textContent, /All skills V/);
    assert.equal(pane.textContent.includes('90000099'), false);
    assert.ok(pane.textContent.includes(t('fm.sk.4', { name: t('fm.dk.char.unknown') })), 'the SK-4 wording of the card');
  });
  test('a proposal with no library base previews on its own: one column, every module an addition', async () => {
    const p = prop('v9', [3001, 3454]); delete (p as { base?: unknown }).base;
    const r = await mk({ proposals: [p], forge: { '3001,3454': { ...OK, dps: 5, ehp: 5 } } });
    nameItems(r); await settleAll(r);
    assert.deepEqual(actsOf(cards(r)[0]!), ['Preview', 'Accept as draft', 'Reject']);
    press(act(cards(r)[0]!, 'Preview')); await settleAll(r);
    const pane = main(r).children[1]!;
    const lis = byClass(pane, 'fm-diff')[0]!.querySelectorAll('li');
    assert.ok(lis.length > 0 && lis.every((l) => l.getAttribute('data-op') === 'in'));
    assert.equal(pane.querySelectorAll('thead th').filter((h) => byClass(h, 'fm-colh').length > 0 && !h.classNames().includes('is-delta')).length, 1);
  });
  test('the preview goes when its proposal goes (Dismiss all, a 7-day prune), and the editor returns', async () => {
    const r = await mk({ proposals: [prop('v5', [3001, 3441], { askId: 'ask-9', askedAt: T0 - 600_000 })], forge: withFixed({ '3001,3441': { ...OK, dps: 110, ehp: 1100 } }) });
    await settleAll(r);
    const editor = main(r).children[1]!;
    press(act(cards(r)[0]!, 'Preview')); await settleAll(r);
    press(act(byClass(r.root, 'fm-dkg')[0]!, 'Dismiss all')); await settleAll(r);
    assert.equal(main(r).children.includes(editor), true);
    assert.equal(byName(r.root, 'Close preview').length, 0);
  });
});

describe('T15 DK-9 the share request', () => {
  const ask = async (r: FmRig): Promise<{ status: string }> => r.app.assist().service()!.toolsCall({ tool: 'fit_evaluate', args: { eft: SWAP_EFT, characterRef: r.app.assist().refs.charRef(CHARS[0]!.id) } }, AI, { builtIn: true });
  const shareCard = (r: FmRig): FakeNode | undefined => cards(r).find((c) => stateOf(c) === 'share');
  test('a tool call for a character that is not shared draws the card; Share until Fit manager closes (a user click) shares, and the next call passes the gate; the card goes', async () => {
    const r = await mk({ esi: 'fixture' });
    assert.equal((await ask(r)).status, 'not_shared'); await settleAll(r);
    const c = shareCard(r)!;
    assert.ok(c, 'the DK-9 card is drawn, and with it the dock');
    assert.deepEqual(cardText(c), [`AI Chat asks to use ${CHARS[0]!.name}'s skills, implants and fittings. What it uses goes to your AI provider.`]);
    assert.deepEqual(c.children.map((k) => k.classNames()[0]), ['fm-card-s', 'fm-acts']);
    assert.deepEqual(actsOf(c), ['Share until Fit manager closes', 'Not now']);
    assert.deepEqual(byClass(c, 'fm-acts')[0]!.children.map((b) => b.classNames()), [['fm-btn', 'is-sm', 'is-pri'], ['fm-btn', 'is-sm']]);
    await r.clock.advance(LATER); await settleAll(r);
    act(c, 'Share until Fit manager closes').click(); await settleAll(r);
    assert.equal((await ask(r)).status, 'not_shared', 'a script\'s click shares nothing');
    press(act(shareCard(r)!, 'Share until Fit manager closes')); await settleAll(r);
    assert.equal(r.app.assist().state().shared.length, 1);
    const after = (await ask(r)).status;
    assert.notEqual(after, 'not_shared', 'the gate lets the call through');
    assert.equal(after, 'not_found', 'and the rig has no skills for the pilot, so the tool has nothing to compute with (the gate was the only thing in the way)');
    await settleAll(r);
    assert.equal(shareCard(r), undefined);
  });
  test('a Share click in the first second after the card appears shares nothing (cards must not jump under the pointer)', async () => {
    const r = await mk({ esi: 'fixture' });
    await ask(r); await settleAll(r);
    press(act(shareCard(r)!, 'Share until Fit manager closes')); await settleAll(r);
    assert.equal(r.app.assist().state().shared.length, 0);
    await r.clock.advance(LATER); await settleAll(r);
    press(act(shareCard(r)!, 'Share until Fit manager closes')); await settleAll(r);
    assert.equal(r.app.assist().state().shared.length, 1);
  });
  test('the share cards stand after the groups and batches, and Not now on the first moves the focus to the second card, never to its Share button', async () => {
    const r = await mk({ esi: 'fixture', proposals: [prop('s1', [3001, 3470])], forge: withFixed({ '3001,3470': { ...OK, dps: 110, ehp: 1100 } }) });
    await settleAll(r);
    const a = r.app.assist().refs;
    for (const c of [CHARS[0]!, CHARS[1]!]) await r.app.assist().service()!.toolsCall({ tool: 'fit_evaluate', args: { eft: SWAP_EFT, characterRef: a.charRef(c.id) } }, AI, { builtIn: true });
    await settleAll(r); await r.clock.advance(LATER); await settleAll(r);
    const list = byClass(dockOf(r)!, 'fm-dock-l')[0]!.children;
    assert.deepEqual(list.map((c) => stateOf(c)), ['pending', 'share', 'share']);
    for (const c of list) assert.equal(c.getAttribute('tabindex'), '-1');
    act(list[1]!, 'Not now').focus(); press(act(list[1]!, 'Not now')); await settleAll(r);
    const now = byClass(dockOf(r)!, 'fm-dock-l')[0]!.children;
    assert.equal(now.length, 2);
    assert.equal(r.doc.activeElement, now[1], 'the remaining share card itself');
    r.doc.activeElement!.key('Enter'); await settleAll(r);                                 // an Enter on the card shares nothing
    assert.equal(r.app.assist().state().shared.length, 0);
  });
  test('Not now removes the card and shares nothing: the next call is still not_shared', async () => {
    const r = await mk();
    await ask(r); await settleAll(r);
    act(shareCard(r)!, 'Not now').focus(); press(act(shareCard(r)!, 'Not now')); await settleAll(r);
    assert.equal(shareCard(r), undefined); assert.equal(r.app.assist().state().shared.length, 0);
    assert.equal((await ask(r)).status, 'not_shared');
  });
  test('the card shows at most one request per character, and the person is named, never an id', async () => {
    const r = await mk();
    await ask(r); await ask(r); await settleAll(r);
    assert.equal(cards(r).filter((c) => stateOf(c) === 'share').length, 1);
    assert.equal(dockOf(r)!.textContent.includes(String(CHARS[0]!.id)), false);
  });
});

describe('T15 a character the page does not list is never shown as an id', () => {
  const GHOST = 90000099;
  test('the meta line and the SK-4 line name a neutral string; no digit of the id is drawn', async () => {
    const r = await mk({ forge: withFixed({ '3001,3451': { ...OK, dps: 110, ehp: 1100 } }) });
    const ghost = prop('g1', [3001, 3451], { skill: { kind: 'character', characterId: GHOST } });
    await r.store.proposals.put(ghost, ownerOf(ghost));                                 // after the start: the purge of absent owners has run (the character list can also fail to load, and the row then stays)
    r.app.assist().stop(); await r.app.assist().start(r.store); await settleAll(r);
    const text = dockOf(r)!.textContent;
    assert.equal(text.includes('90000099') || text.includes('#9'), false, text);
    assert.equal(r.app.dock().model().groups[0]!.cards[0]!.meta, `From AI Chat · ${t('fm.dk.char.unknown')}`);
    assert.equal(t('fm.dk.char.unknown'), 'Unlisted character');
    assert.match(r.app.dock().model().groups[0]!.cards[0]!.line ?? '', /Unlisted character/);
  });
});

describe('T15 no path from the service accepts, dismisses or shares', () => {
  test('a proposal submitted through the service stays pending: no draft, no removal, no share', async () => {
    const r = await mk();
    const svc = r.app.assist().service()!;
    const before = await tablesOf(r);
    const res = await svc.proposalSubmit({ title: 'Pushed', kind: 'edit', eft: SWAP_EFT }, AI, { builtIn: true });
    assert.equal(res.status, 'queued'); await settleAll(r);
    assert.equal((await localDrafts(r.store)).length, 0);
    assert.equal(r.app.assist().state().inbox.length, 1); assert.equal(r.app.assist().state().shared.length, 0);
    assert.deepEqual(Object.keys(tableDiff(before, await tablesOf(r))), Object.keys(tableDiff(before, await tablesOf(r))).filter((k) => /proposal/i.test(k)), 'only the proposals table changed');
  });
  test('the controller refuses an untrusted accept, reject, dismiss and share', async () => {
    const r = await mk({ proposals: [prop('u1', [3001, 3461], { askId: 'ask-u', askedAt: T0 - 60_000 })], forge: withFixed({ '3001,3461': { ...OK, dps: 110, ehp: 1100 } }) });
    await settleAll(r);
    const dock = r.app.dock();
    assert.equal(await dock.accept('u1', false), false); assert.equal(await dock.reject('u1', false), false); assert.equal(await dock.dismissGroup('ask-u', false), false);
    assert.equal(dock.dismissAnswer('x', false), false); assert.equal(dock.share(CHARS[0]!.id, false), false);
    assert.equal((await localDrafts(r.store)).length, 0); assert.equal((await r.store.proposals.list()).length, 1);
  });
});

describe('T15 the pane in the window: F6 and narrow layouts', () => {
  const fire = (r: FmRig, shift = false): void => { r.doc.activeElement!.key('F6', { shiftKey: shift }); };
  test('F6 walks library, editor, rail, dock and round; with the preview open the preview stands where the editor did', async () => {
    const r = await mk({ proposals: [prop('f1', [3001, 3471])], forge: withFixed({ '3001,3471': { ...OK, dps: 110, ehp: 1100 } }) });
    await settleAll(r);
    const panes = (): FakeNode[] => [...main(r).children];
    const seq: number[] = [];
    byClass(r.root, 'fm-bar')[0]!.querySelectorAll('button')[0]!.focus();           // from the top bar the first F6 enters the first pane
    for (let i = 0; i < 6; i++) { fire(r); seq.push(panes().findIndex((p) => p.contains(r.doc.activeElement as FakeNode))); }
    assert.deepEqual(seq, [0, 1, 2, 3, -1, 0], 'after the dock comes the ask bar (not in main), then the library');
    fire(r, true); assert.ok(byClass(r.root, 'fm-ask')[0]!.contains(r.doc.activeElement as FakeNode), 'backwards from the library: the ask bar');
    fire(r, true); assert.ok(dockOf(r)!.contains(r.doc.activeElement as FakeNode), 'then the dock');
    press(act(cards(r)[0]!, 'Preview')); await settleAll(r);
    assert.equal(main(r).children[1]!.getAttribute('aria-label'), 'Preview');
  });
  test('at 700 and 400 px the dock is still main\'s last pane with its actions, and a Reject sends the focus to the drawer button', async () => {
    for (const width of [700, 400]) {
      const r = await mk({ proposals: [prop(`n${width}`, [3001, 3480 + width % 7])], forge: withFixed({ [`3001,${3480 + width % 7}`]: { ...OK, dps: 110, ehp: 1100 } }) });
      await settleAll(r);
      r.root.clientWidth = width;
      assert.equal(main(r).children[main(r).children.length - 1], dockOf(r));
      assert.deepEqual(actsOf(cards(r)[0]!), ['Preview', 'Accept as draft', 'Reject']);
      act(cards(r)[0]!, 'Reject').focus(); press(act(cards(r)[0]!, 'Reject')); await settleAll(r);
      assert.equal(r.doc.activeElement, byClass(r.root, 'fm-drawer-btn')[0]);
      r.done(); open.splice(open.indexOf(r), 1);
    }
  });
});
