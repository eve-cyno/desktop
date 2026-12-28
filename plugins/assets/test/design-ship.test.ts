// S35: the fitted-ship part of the details panel against frames 6.1-6.4 of board-business, and the tooltip of the unpriced frame.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBoard, framesOf, frameByCaption, findAll, type BNode } from './helpers/boards.js';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { createDetails, type DetailData, type DetailsClient, type DetailsEnv, type ShipData } from '../src/view/details.js';
import { S35 } from '../src/strings.js';

const board = loadBoard('business');
const NOW = Date.UTC(2026, 10, 3, 15, 0);
const env: DetailsEnv = { time: () => ({ basis: 'local', now: NOW, timeZone: 'UTC' }), priceFetchedAt: () => NOW - 12 * 60_000, customSetAt: () => null };
const raw = (n: BNode): string => (n.tag === '#text' ? n.text ?? '' : n.kids.map(raw).join(''));
const rawF = (n: FakeNode): string => n.textContent;

// ---- the board frame as data ----------------------------------------------------------------------------------------------------
interface Parsed { name: string; modules: number; isk: number; title: string; sections: { title: string; lines: { name: string; flag?: string; qty: number }[] }[] }
function parse(root: BNode): Parsed {
  const aside = findAll(root, 'as-detail')[0]!;
  const sects = findAll(aside, 'as-sects')[0]!;
  const h3 = sects.kids.find((k) => k.tag === 'h3')!;
  const span = h3.kids.find((k) => k.tag === 'span')!;
  const text = raw(h3);
  const modules = Number(/Fitted: ([\d,]+) module/.exec(text)![1]!.replace(/,/g, ''));
  const title = (span.attrs.title ?? '').replace(/&#10;|\n/g, '\n');
  const isk = Number(/^([\d,]+) ISK/.exec(title)![1]!.replace(/,/g, ''));
  const sections = sects.kids.filter((k) => k.tag === 'section').map((sec) => ({
    title: raw(findAll(sec, 'as-sect-h')[0]!),
    lines: findAll(sec, 'as-sect-l')[0]!.kids.filter((k) => k.tag === 'li').map((li) => {
      const [a, b] = li.kids.filter((k) => k.tag === 'span');
      const small = a!.kids.find((k) => k.tag === 'small');
      return { name: a!.kids.filter((k) => k.tag === '#text').map(raw).join(''), ...(small ? { flag: raw(small) } : {}), qty: Number(raw(b!).replace(/,/g, '')) };
    }),
  }));
  return { name: raw(aside.kids[0]!.kids.find((k) => k.tag === 'h2')!), modules, isk, title, sections };
}

function fields(name: string, over: Partial<DetailData> = {}): DetailData {
  return {
    row: 1, itemId: 77, typeId: 626, state: 'fresh', cells: { name, group: 'Cruiser', category: 'Ship', quantity: '1', volume: '112,000 m³', place: 'Somewhere', container: 'Ship hangar', flag: 'Hangar', owner: 'Dask Morrow', copy: 'No', price: '74.5 M', value: '74.5 M', itemId: '77' },
    labels: {}, titles: { value: '74,500,000 ISK' }, quantity: 1, single: true, copy: false, customName: null,
    owner: { holder: 2, ownerId: 9001, name: 'Dask Morrow', dataAsOf: NOW - 3_600_000 }, attention: false, place: null, unitVolume: 112000, ...over,
  } as DetailData;
}
function shipOf(p: Parsed, unpriced: number): ShipData {
  const names = new Map<number, string>();
  let next = 100;
  const typeOf = (n: string): number => { for (const [k, v] of names) if (v === n) return k; names.set(next, n); return next++; };
  return {
    modules: p.modules, isk: p.isk, unpriced, names,
    sections: p.sections.map((s) => ({ title: s.title, lines: s.lines.map((l) => ({ typeId: typeOf(l.name), quantity: l.qty, ...(l.flag ? { flagLabel: l.flag } : {}) })) })),
  };
}
async function open(f: DetailData, ship: ShipData | null, narrow = false) {
  const { doc } = makeDom();
  const body = doc.createElement('div');
  const client: DetailsClient = { detail: async () => f, find: async () => f, ship: async () => ship };
  const d = createDetails(doc, { body, client, env, narrow });
  await d.open(1);
  return { aside: byClass(body, 'as-detail')[0]!, body };
}

for (const [i, frame] of framesOf(board, 'S35').entries()) {
  test(`S35 frame 6.${i + 1}: the fit part is the board markup (headings, sections, lines, quantities)`, async () => {
    const want = parse(frame.root);
    const { aside } = await open(fields(want.name), shipOf(want, 0), i === 3);
    const sects = byClass(aside, 'as-sects')[0]!;
    assert.equal(sects.parentNode, aside);
    assert.equal(aside.childNodes[1], sects);
    assert.equal(aside.childNodes[0]!.getAttribute('class'), 'as-detail-h');
    const h3 = sects.childNodes[0]!;
    assert.equal(h3.tagName, 'h3');
    assert.equal(rawF(h3), `Fitted: ${want.modules} modules · ${rawF(h3.childNodes[1]!)} ISK`);
    assert.equal(h3.childNodes[1]!.getAttribute('title'), want.title.split('\n')[0]);
    const got = sects.childNodes.slice(1).map((sec) => ({
      title: rawF(byClass(sec, 'as-sect-h')[0]!),
      lines: byClass(sec, 'as-sect-l')[0]!.childNodes.map((li) => ({
        name: li.childNodes[0]!.childNodes[0]!.data ?? rawF(li.childNodes[0]!),
        ...(li.childNodes[0]!.childNodes[1] ? { flag: rawF(li.childNodes[0]!.childNodes[1]!) } : {}),
        qty: Number(rawF(li.childNodes[1]!).replace(/,/g, '')),
      })),
    }));
    assert.deepEqual(got, want.sections);
    for (const sec of sects.childNodes.slice(1)) {
      assert.equal(sec.tagName, 'section');
      assert.equal(byClass(sec, 'as-sect-h')[0]!.tagName, 'h4');
      assert.equal(byClass(sec, 'as-sect-l')[0]!.tagName, 'ul');
    }
    // the ship fields follow the fit
    assert.equal(byClass(aside, 'as-dl').length, 1);
    assert.equal(byClass(aside, 'as-actions').length, 1);
  });
}

test('S35: the tooltip of the figure is the full ISK; unpriced modules add a line (plural and singular)', async () => {
  const frame = frameByCaption(board, 'Ship heading with unpriced modules');
  const want = parse(frame.root);
  assert.equal(want.title, '21,640,000 ISK\n2 modules without a price');
  const two = await open(fields(want.name), shipOf(want, 2));
  assert.equal(byClass(two.aside, 'as-sects')[0]!.childNodes[0]!.childNodes[1]!.getAttribute('title'), want.title);
  const one = await open(fields(want.name), shipOf(want, 1));
  assert.equal(byClass(one.aside, 'as-sects')[0]!.childNodes[0]!.childNodes[1]!.getAttribute('title'), '21,640,000 ISK\n1 module without a price');
  const none = await open(fields(want.name), shipOf(want, 0));
  assert.equal(byClass(none.aside, 'as-sects')[0]!.childNodes[0]!.childNodes[1]!.getAttribute('title'), '21,640,000 ISK');
  assert.equal(S35.unpriced('2', false), '2 modules without a price');
  assert.equal(S35.unpriced('1', true), '1 module without a price');
  assert.equal(S35.fitted('1', true), 'Fitted: 1 module · ');
});

test('S35: the panel shows only for a singleton of category Ship with children', async () => {
  const ship = shipOf(parse(framesOf(board, 'S35')[0]!.root), 0);
  const asks: string[] = [];
  const mk = (f: DetailData, s: ShipData | null) => { const { doc } = makeDom(); const body = doc.createElement('div'); const d = createDetails(doc, { body, env, client: { detail: async () => f, find: async () => f, ship: async (h, i) => { asks.push(`${h}:${i}`); return s; } } }); return d.open(1).then(() => byClass(body, 'as-sects').length); };
  assert.equal(await mk(fields('Vexor'), ship), 1);
  assert.deepEqual(asks, ['2:77']);
  assert.equal(await mk(fields('Vexor', { single: false }), ship), 0, 'a stack of ships');
  assert.equal(await mk(fields('Isogen', { cells: { name: 'Isogen', category: 'Material' } as never }), ship), 0, 'not a ship');
  assert.equal(await mk(fields('Vexor'), { ...ship, sections: [] }), 0, 'an empty hull');
  assert.equal(await mk(fields('Vexor'), null), 0, 'no reply');
  assert.deepEqual(asks, ['2:77', '2:77', '2:77'], 'asked only for singleton ships');
});

test('S35: a failing ship read still opens the panel, without a fit part', async () => {
  const { doc } = makeDom();
  const body = doc.createElement('div');
  const d = createDetails(doc, { body, env, client: { detail: async () => fields('Vexor'), find: async () => fields('Vexor'), ship: async () => { throw new Error('store busy'); } } });
  await d.open(1);
  assert.equal(byClass(body, 'as-detail').length, 1, 'the panel opens');
  assert.equal(byClass(body, 'as-sects').length, 0, 'no fit part');
});

test('S35: a ship reply that arrives after a newer open is dropped (the older panel is not drawn over the newer one)', async () => {
  const ship = shipOf(parse(framesOf(board, 'S35')[0]!.root), 0);
  const { doc } = makeDom();
  const body = doc.createElement('div');
  const releases: Array<() => void> = [];
  const client: DetailsClient = {
    detail: async (row) => fields(row === 1 ? 'First' : 'Second', { row }),
    find: async () => null,
    ship: (_h, _i) => new Promise((res) => { releases.push(() => res(ship)); }),
  };
  const d = createDetails(doc, { body, env, client });
  const first = d.open(1);
  await new Promise((r) => setImmediate(r));
  const second = d.open(2);
  await new Promise((r) => setImmediate(r));
  assert.equal(releases.length, 2);
  releases[1]!(); await second; // the newer reply first
  assert.equal(byClass(body, 'as-detail')[0]!.getAttribute('aria-label'), 'Second');
  releases[0]!(); await first; // the older one late
  assert.equal(byClass(body, 'as-detail').length, 1);
  assert.equal(byClass(body, 'as-detail')[0]!.getAttribute('aria-label'), 'Second', 'the late reply of the first open draws nothing');
});
