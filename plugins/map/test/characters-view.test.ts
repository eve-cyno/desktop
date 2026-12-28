// mountCharacters against the fake DOM: when the follow ring is asked for. A restore and a resent location draw none; a jump, a pick, the Active toggle,
// an active-window change and Re-centre draw one. A real feed over a fake api, a Views that counts the rings showFollow is asked for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mountCharacters } from '../src/pages/characters-view.js';
import { FOLLOW_POLL_MS } from '../src/app/characters.js';
import type { FeedApi } from '../src/app/characters.js';
import { clock } from './clock.js';
import { bundled } from './bundled.js';
import { El, doc } from './fakedom.js';

(globalThis as any).document = doc;
(globalThis as any).HTMLButtonElement = class {};
const u = bundled();
const JITA = 30000142, AMARR = 30002187;
const A = 90000101, B = 90000102;
let undrawnId = 0; for (let i = 0; i < u.count; i++) if (!u.drawn[i]) { undrawnId = u.ids[i]; break; }
const flush = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise<void>(r => setImmediate(r)); };

function rig(initial: { characterId: number | null; mode: 'char' | 'active' }) {
  const cl = clock(); let now = 0;
  const where = new Map<number, number>([[A, JITA], [B, JITA]]);
  let active: ((e: { id: number | null }) => void) | null = null;
  const api: FeedApi = {
    characters: { list: async () => [{ id: A, name: 'Aria One' }, { id: B, name: 'Aria Two' }] },
    esi: { get: async p => ({ status: 200, body: { solar_system_id: where.get(p.characterId) } }) },
    windows: { list: async () => [{ id: 1, kind: 'client', characterId: A }, { id: 2, kind: 'client', characterId: B }], subscribe: async () => true, onChanged: () => {}, onActiveChanged: h => { active = h; } },
  };
  const el = (t: string, tag = 'div'): El => { const e = new El(tag, doc); e.setAttribute('data-t', t); return e; };
  const root = new El('div', doc);
  const activeBtn = el('chars-active', 'button'); activeBtn.append(new El('small', doc));
  const recenter = el('recenter', 'button');
  root.append(el('btn-chars', 'button'), el('chars-panel'), activeBtn, el('chars-notes'), el('chars-list', 'ul'), el('chars-empty'), el('grants', 'ul'), recenter);
  const rings: number[] = [], shown: number[] = []; let moved: (() => void) | null = null;
  const views = { region: () => null, showFollow: (i: number, _s: boolean, _r: number, ring: boolean) => { shown.push(i); if (ring) rings.push(i); }, setFollowMark() {}, setWhere() {}, onUserMove: (f: () => void) => { moved = f; }, onLinkClick() {} };
  const app: { universe: typeof u | null; onChange(): void } = { universe: u, onChange() {} };
  const route = { setFollowedFrom() {} };
  const m = mountCharacters(app as never, root as never, views as never, route as never, { api, initial, onState() {}, now: () => now, schedule: (fn, ms) => { const id = cl.set(fn, ms); return () => cl.clear(id); } });
  const advance = async (ms: number): Promise<void> => { let left = ms; while (left > 0) { const s = Math.min(left, 1000); now += s; cl.advance(s); left -= s; await flush(); } };
  const rows = (id: number): El => root.querySelector('[data-t="chars-list"]')!.all().find(k => k.tag === 'li' && k.getAttribute('data-id') === String(id))!;
  return { m, app, rings, shown, advance, where, activeBtn, recenter, rows, moved: () => moved!, fireActive: (winId: number) => active!({ id: winId }),
    /** Runs `act` and returns how many rings it asked for. */
    ringsOf: async (act: () => unknown): Promise<number> => { const n = rings.length; await act(); await flush(); return rings.length - n; } };
}

test('a restored character: the first answer and the same system resent draw no ring', async () => {
  const t = rig({ characterId: A, mode: 'char' });
  await t.m.feed.ready(); await flush();
  assert.deepEqual(t.shown, [u.byId.get(JITA)], 'the view moved to the saved character');
  assert.equal(t.rings.length, 0, 'no ring on the first answer after a start');
  assert.equal(await t.ringsOf(() => t.advance(FOLLOW_POLL_MS * 2)), 0, 'the same system resent');
  t.m.dispose();
});

test('a ring on a jump, a pick, the Active toggle, an active-window change and Re-centre', async () => {
  const t = rig({ characterId: A, mode: 'char' });
  await t.m.feed.ready(); await flush();
  assert.equal(t.rings.length, 0);
  t.where.set(A, AMARR);
  assert.equal(await t.ringsOf(() => t.advance(FOLLOW_POLL_MS + 1000)), 1, 'a jump');
  assert.equal(await t.ringsOf(() => t.advance(FOLLOW_POLL_MS)), 0, 'and no second one');
  assert.equal(await t.ringsOf(() => t.rows(B).kids[0].fire('click')), 1, 'a pick');
  assert.equal(await t.ringsOf(() => t.rows(B).kids[0].fire('click')), 1, 'a pick of the followed character again');
  t.fireActive(2); await flush();   // B, the character followed now: the toggle changes no one, only the reset makes it ring
  assert.equal(await t.ringsOf(() => t.activeBtn.fire('click')), 1, 'the Active toggle');
  assert.equal(await t.ringsOf(() => t.fireActive(1)), 1, 'an active-window change');
  t.moved()();
  assert.equal(await t.ringsOf(() => t.recenter.fire('click')), 1, 'Re-centre');
  t.m.dispose();
});

test('a saved character that starts in an undrawn system: the first jump into a drawn one rings', async () => {
  assert.ok(undrawnId > 0);
  const t = rig({ characterId: A, mode: 'char' });
  t.where.set(A, undrawnId);
  await t.m.feed.ready(); await flush();
  assert.equal(t.shown.length, 0, 'an undrawn system moves nothing');
  t.where.set(A, AMARR);
  assert.equal(await t.ringsOf(() => t.advance(FOLLOW_POLL_MS + 1000)), 1, 'the first real jump is not swallowed by the restore');
  t.m.dispose();
});

test('the universe not decoded at the first answer: the restore keeps its quiet, no ring once the pack is there', async () => {
  const t = rig({ characterId: A, mode: 'char' });
  t.app.universe = null;
  await t.m.feed.ready(); await flush();
  t.app.universe = u;
  assert.equal(await t.ringsOf(() => t.advance(FOLLOW_POLL_MS * 2)), 0, 'the answer that arrived before the pack does not use up the quiet');
  assert.equal(t.rings.length, 0);
  t.m.dispose();
});

test('a pick of a character with a cached location rings once, not twice (the gate resets before the feed emits)', async () => {
  const t = rig({ characterId: A, mode: 'char' });
  await t.m.feed.ready(); await flush();
  assert.equal(await t.ringsOf(() => t.rows(B).kids[0].fire('click')), 1, 'follow B');
  t.where.set(B, AMARR);
  await t.advance(FOLLOW_POLL_MS + 1000);
  assert.equal(await t.ringsOf(() => t.rows(A).kids[0].fire('click')), 1, 'pick A, its Jita location known, the gate holds B at Amarr');
  t.m.dispose();
});

test('the Active toggle with another character in the active window rings once', async () => {
  const t = rig({ characterId: A, mode: 'char' });
  await t.m.feed.ready(); await flush();
  assert.equal(await t.ringsOf(() => t.rows(B).kids[0].fire('click')), 1, 'follow B');
  t.where.set(B, AMARR);
  await t.advance(FOLLOW_POLL_MS + 1000);
  t.fireActive(1); await flush();   // A is in the active window, B is followed
  assert.equal(await t.ringsOf(() => t.activeBtn.fire('click')), 1, 'the toggle moves to A, whose location is known and differs from the gate');
  t.m.dispose();
});
