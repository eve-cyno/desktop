// The item cell of the shell board: type icon (1.34.0 hosts only, placeholder otherwise), name, copy button, with the toast and the Ctrl+C fallback.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc, El, mount } from './fakedom.js';
import { IconLoader, bootIconPort, copyName, copyNameButton, itemCell, itemThumb, setIconPort, typeIconPort, type TypeIconCall } from '../src/ui/item.js';

const g = globalThis as unknown as Record<string, unknown>;
g['document'] = doc;
const fd = doc as unknown as { body?: El; execCommand?: (c: string) => boolean };
(El.prototype as unknown as { select(this: El & { selected?: boolean }): void }).select = function () { this.selected = true; };

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const tick = (): Promise<void> => new Promise(r => setImmediate(r));
/** A detached element: only a test's root is marked with `mount`, so a subtree nobody attached cannot take the focus (as in the browser). */
const mk = (tag = 'div', cls = ''): El => { const e = doc.createElement(tag); if (cls) e.className = cls; return e; };
const hooks = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const hook = (root: El, t: string): El => { const e = hooks(root, t)[0]; assert.ok(e, `no ${t}`); return e; };
const imgs = (root: El): number => root.all().filter(e => e.tag === 'img').length;
const attr = (e: El, k: string): string | null => e.getAttribute(k);
const useHref = (e: El): string | null => e.all().find(x => x.tag === 'use')?.getAttribute('href') ?? null;
const asEl = (e: unknown): El => e as El;
const asNode = (e: El): HTMLElement => e as unknown as HTMLElement;

/** A port that records its calls and answers when the test says so. */
function held() {
  const calls: { typeId: number; variant?: string; size?: number; done: (v: string | null) => void; fail: (e: unknown) => void }[] = [];
  const port: TypeIconCall = p => new Promise((done, fail) => { calls.push({ ...p, done, fail }); });
  return { calls, port };
}
/** A port that answers at once. */
function answering(v: string | null) {
  const calls: number[] = [];
  const port: TypeIconCall = async p => { calls.push(p.typeId); return v; };
  return { calls, port };
}

/** The 13 keys of a 1.33.0 host: no `images`. */
const host133 = (): Record<string, unknown> => Object.fromEntries(
  ['characters', 'commands', 'data', 'esi', 'host', 'permissions', 'services', 'settings', 'status', 'storage', 'theme', 'tile', 'window'].map(k => [k, {}]));

test('the cell is the board markup: placeholder slot, name as text, copy button', () => {
  const icons = new IconLoader(null);
  const name = '<img src=x onerror=1> Plates';
  const cell = asEl(itemCell(icons, { typeId: 34, name }));
  assert.equal(cell.tag, 'span'); assert.equal(cell.className, 'in-item'); assert.equal(attr(cell, 'data-t'), 'item');
  assert.equal(cell.kids.map(k => `${k.tag}.${k.className}`).join(' '), 'span.in-thumb span.in-name button.in-copy-name');
  const [thumb, label, copy] = cell.kids as [El, El, El];
  assert.equal(attr(thumb, 'data-t'), 'item-ico'); assert.equal(attr(thumb, 'data-s'), 'wait'); assert.equal(attr(thumb, 'data-v'), 'icon'); assert.equal(attr(thumb, 'aria-hidden'), 'true');
  assert.equal(thumb.kids[0]?.getAttribute('class'), 'in-ico'); assert.equal(useHref(thumb), '#in-i-cube');
  assert.equal(label.textContent, name); assert.equal(imgs(cell), 0);
  assert.equal(attr(copy, 'type') ?? copy.type, 'button'); assert.equal(attr(copy, 'data-t'), 'copy-name');
  assert.equal(attr(copy, 'aria-label'), `Copy ${name}`); assert.equal(attr(copy, 'title'), 'Copy name'); assert.equal(useHref(copy), '#in-i-copy');
});

test('a blueprint slot has the sheet placeholder and its variant', () => {
  for (const v of ['bp', 'bpc'] as const) {
    const slot = asEl(itemThumb(new IconLoader(null), 691, v));
    assert.equal(attr(slot, 'data-v'), v); assert.equal(useHref(slot), '#in-i-sheet');
  }
});

test('a cell with a sub line and its own name element uses the stacked markup', () => {
  const label = mk('h3'); label.textContent = 'Rifter x 10';
  const sub = mk('span', 'in-sub2'); sub.textContent = 'sub';
  const cell = asEl(itemCell(new IconLoader(null), { typeId: 587, name: 'Rifter', nameEl: asNode(label), sub: asNode(sub) }));
  assert.equal(cell.kids.map(k => `${k.tag}.${k.className}`).join(' '), 'span.in-thumb span.in-itx');
  const itx = cell.kids[1]!;
  assert.equal(itx.kids.map(k => `${k.tag}.${k.className}`).join(' '), 'span.in-itn span.in-sub2');
  assert.equal(itx.kids[0]!.kids.map(k => k.tag).join(' '), 'h3 button');
  assert.equal(attr(hook(cell, 'copy-name'), 'aria-label'), 'Copy Rifter');
});

test('a data URL answer becomes the img of the slot, asked with size 64', async () => {
  const { calls, port } = held();
  const cell = asEl(itemCell(new IconLoader(port), { typeId: 34, name: 'Tritanium', variant: 'bpc' }));
  const slot = hook(cell, 'item-ico');
  await tick();
  assert.equal(attr(slot, 'data-s'), 'wait'); assert.equal(imgs(cell), 0);
  assert.equal(calls.map(c => `${c.typeId}:${c.variant}:${c.size}`).join(), '34:bpc:64');
  calls[0]!.done(PNG); await tick();
  assert.equal(attr(slot, 'data-s'), 'ready'); assert.equal(slot.kids.length, 1);
  const img = slot.kids[0]!;
  assert.equal(img.tag, 'img'); assert.equal(attr(img, 'src'), PNG); assert.equal(attr(img, 'alt'), '');
});

test('an img that fails to decode goes back to the placeholder', async () => {
  const slot = asEl(itemThumb(new IconLoader(answering(PNG).port), 34));
  await tick();
  slot.kids[0]!.fire('error');
  assert.equal(attr(slot, 'data-s'), 'wait'); assert.equal(imgs(slot), 0); assert.equal(useHref(slot), '#in-i-cube');
});

test('anything but a png or jpeg data URL keeps the placeholder', async () => {
  for (const v of [null, 'https://images.evetech.net/types/34/icon', 'data:image/svg+xml;base64,PHN2Zz4=', 'javascript:alert(1)', ' data:image/png;base64,AA==', 7, {}]) {
    const slot = asEl(itemThumb(new IconLoader((async () => v) as unknown as TypeIconCall), 34));
    await tick();
    assert.equal(attr(slot, 'data-s'), 'wait', String(v)); assert.equal(imgs(slot), 0, String(v));
  }
  const jpeg = asEl(itemThumb(new IconLoader(answering('data:image/jpeg;base64,/9j/').port), 34));
  await tick();
  assert.equal(attr(jpeg, 'data-s'), 'ready');
});

test('a port that rejects or throws leaves the placeholder', async () => {
  const bad: TypeIconCall[] = [async () => { throw { code: 'rate_limited' }; }, () => { throw new Error('sync'); }];
  for (const port of bad) {
    const slot = asEl(itemThumb(new IconLoader(port), 34));
    await tick();
    assert.equal(attr(slot, 'data-s'), 'wait'); assert.equal(imgs(slot), 0);
  }
});

test('at most 4 calls are in flight and one type is asked once', async () => {
  const { calls, port } = held();
  const icons = new IconLoader(port);
  const slots = [1, 2, 3, 4, 5, 6, 1, 5].map(id => asEl(itemThumb(icons, id)));
  await tick();
  assert.equal(calls.map(c => c.typeId).join(), '1,2,3,4');
  calls[0]!.done(PNG); await tick();
  assert.equal(calls.map(c => c.typeId).join(), '1,2,3,4,5');
  calls[1]!.fail(new Error('x')); await tick();
  assert.equal(calls.map(c => c.typeId).join(), '1,2,3,4,5,6');
  for (const c of calls.slice(2)) c.done(PNG);
  await tick();
  assert.equal(slots.map(s => attr(s, 'data-s')).join(), 'ready,wait,ready,ready,ready,ready,ready,ready');
});

test('variants of one type are separate pictures', async () => {
  const { calls, port } = held();
  const icons = new IconLoader(port);
  itemThumb(icons, 1, 'bp'); itemThumb(icons, 1, 'bpc');
  await tick();
  assert.equal(calls.map(c => c.variant).join(), 'bp,bpc');
});

test('512 answers are remembered, the least recently used one is dropped first', async () => {
  const { calls, port } = answering(PNG);
  const icons = new IconLoader(port);
  const ask = async (id: number): Promise<El> => { const s = asEl(itemThumb(icons, id)); await tick(); return s; };
  for (let id = 1; id <= 512; id++) itemThumb(icons, id);
  for (let i = 0; i < 200 && calls.length < 512; i++) await tick();
  await tick();
  const again = asEl(itemThumb(icons, 1));
  assert.equal(attr(again, 'data-s'), 'ready', 'a remembered picture is drawn at once');
  assert.equal(calls.length, 512);
  await ask(513);            // evicts 2: 1 was just used
  await ask(1); assert.equal(calls.length, 513);
  await ask(2); assert.equal(calls.length, 514);
});

test('a null answer is remembered for 60 seconds', async () => {
  let t = 1000;
  const { calls, port } = answering(null);
  const icons = new IconLoader(port, { now: () => t });
  const ask = async (): Promise<void> => { itemThumb(icons, 34); await tick(); };
  await ask(); await ask();
  assert.equal(calls.length, 1);
  t += 59_999; await ask(); assert.equal(calls.length, 1);
  t += 1; await ask(); assert.equal(calls.length, 2);
});

test('with an IntersectionObserver only rows that come within 200px are asked', async () => {
  type Entry = { target: unknown; isIntersecting: boolean };
  const seen: { cb: (e: Entry[]) => void; margin: unknown; observed: unknown[]; dropped: unknown[] }[] = [];
  g['IntersectionObserver'] = class {
    private r: (typeof seen)[number];
    constructor(cb: (e: Entry[]) => void, o: { rootMargin?: string }) { this.r = { cb, margin: o.rootMargin, observed: [], dropped: [] }; seen.push(this.r); }
    observe(t: unknown): void { this.r.observed.push(t); }
    unobserve(t: unknown): void { this.r.dropped.push(t); }
  };
  try {
    const { calls, port } = answering(PNG);
    const icons = new IconLoader(port);
    const a = asEl(itemThumb(icons, 1)), b = asEl(itemThumb(icons, 2));
    await tick();
    assert.equal(calls.length, 0);
    assert.equal(seen.length, 1); assert.equal(seen[0]!.margin, '200px'); assert.equal(seen[0]!.observed.length, 2);
    seen[0]!.cb([{ target: a, isIntersecting: true }, { target: b, isIntersecting: false }]);
    await tick();
    assert.equal(calls.join(), '1'); assert.equal(attr(a, 'data-s'), 'ready'); assert.equal(attr(b, 'data-s'), 'wait');
    assert.equal(seen[0]!.dropped.length, 1); assert.ok(seen[0]!.dropped[0] === a);
    const inert = new IconLoader(null);
    itemThumb(inert, 3);
    assert.equal(seen.length, 1, 'a loader without a port makes no observer');
  } finally { delete g['IntersectionObserver']; }
});

test('a 1.33 host: no port, no call, the placeholder, nothing thrown, and copy still works', async () => {
  const host = host133();
  assert.equal(Object.keys(host).length, 13); assert.ok(!('images' in host));
  const port = typeIconPort(host);
  assert.ok(port === null);
  const root = mk('div', 'in-body'), copied: string[] = [];
  const icons = new IconLoader(port);
  for (const [typeId, name] of [[34, 'Tritanium'], [35, 'Pyerite']] as const) root.append(asEl(itemCell(icons, { typeId, name, copy: t => { copied.push(t); return true; } })));
  await tick();
  assert.equal(imgs(root), 0);
  assert.equal(root.all().filter(e => attr(e, 'src') !== null).length, 0);
  assert.equal(hooks(root, 'item-ico').map(s => attr(s, 'data-s')).join(), 'wait,wait');
  hooks(root, 'copy-name')[1]!.fire('click');
  assert.equal(copied.join('|'), 'Pyerite');
});

test('typeIconPort detects by presence and never trusts the answer', async () => {
  for (const api of [undefined, null, 3, {}, { images: null }, { images: {} }, { images: { typeIcon: 'x' } }]) assert.ok(typeIconPort(api) === null);
  assert.ok(typeIconPort({ get images(): never { throw new Error('no'); } }) === null);
  const call = (answer: () => Promise<unknown>) => typeIconPort({ images: { typeIcon: answer } })!({ typeId: 34 });
  assert.equal(await call(async () => PNG), PNG);
  assert.equal(await call(async () => 'https://images.evetech.net/types/34/icon'), null);
  assert.equal(await call(async () => 5), null);
  assert.equal(await call(async () => { throw { code: 'not_permitted' }; }), null);
  const got: unknown[] = [];
  await typeIconPort({ images: { typeIcon: async (p: unknown) => { got.push(p); return null; } } })!({ typeId: 34, variant: 'bp', size: 64 });
  assert.equal(JSON.stringify(got), '[{"typeId":34,"variant":"bp","size":64}]');
});

test('the copy button copies the exact name inside the click and shows the toast for a second', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const body = mk(), written: string[] = [];
  fd.body = body;
  fd.execCommand = c => { written.push(`${c}:${body.kids[0]!.value}`); return true; };
  try {
    const panel = mk('div', 'in-body'), row = mk('div', 'in-row');
    let rowClicks = 0;
    row.addEventListener('click', () => { rowClicks++; });
    panel.append(row);
    row.append(asEl(itemCell(new IconLoader(null), { typeId: 34, name: 'Capital Armor Plates' })));
    hook(panel, 'copy-name').dispatch('click');
    assert.equal(written.join(), 'copy:Capital Armor Plates');
    assert.equal(rowClicks, 0, 'copying does not act on the row');
    const toast = hook(panel, 'toast');
    assert.ok(toast.parent === panel);
    assert.equal(toast.className, 'in-toast'); assert.equal(attr(toast, 'role'), 'status'); assert.equal(toast.textContent, 'Copied');
    assert.equal(useHref(toast), '#in-i-check');
    t.mock.timers.tick(600);
    hook(panel, 'copy-name').dispatch('click');
    assert.equal(hooks(panel, 'toast').length, 1);
    t.mock.timers.tick(999);
    assert.equal(hooks(panel, 'toast').length, 1);
    t.mock.timers.tick(1);
    assert.equal(hooks(panel, 'toast').length, 0);
  } finally { delete fd.body; delete fd.execCommand; }
});

test('a refused copy shows the name selected in a read-only field, until Close', () => {
  const panel = mount(mk('div', 'in-body'));
  const name = 'Capital "Armor" <Plates>';
  const btn = asEl(copyNameButton(name, () => false));
  panel.append(btn);
  btn.fire('click');
  btn.fire('click');
  assert.equal(hooks(panel, 'toast').length, 0);
  assert.equal(hooks(panel, 'name-fallback').length, 1);
  const box = hook(panel, 'name-fallback');
  assert.equal(box.className, 'in-copy');
  assert.equal(box.kids.map(k => `${k.tag}.${k.className}`).join(' '), 'b. input.in-copyf in-copyf-name button.in-btn');
  assert.equal(box.kids[0]!.textContent, 'Press Ctrl+C');
  const field = hook(box, 'name-field') as El & { selected?: boolean };
  assert.equal(field.value, name); assert.equal(attr(field, 'value'), name); assert.ok(field.hasAttribute('readonly'));
  assert.equal(attr(field, 'aria-label'), 'Item name, selected');
  assert.ok(doc.activeElement === field); assert.equal(field.selected, true);
  const close = hook(box, 'name-close');
  assert.equal(close.textContent, 'Close');
  close.fire('click');
  assert.equal(hooks(panel, 'name-fallback').length, 0);
  assert.ok(doc.activeElement === btn);
});

test('without a body panel the message goes to the parent of the button, and a later success replaces the fallback', () => {
  const top = mk(), inner = mk(), btn = mk('button');
  top.append(inner); inner.append(btn);
  assert.equal(copyName('Tritanium', asNode(btn), () => false), false);
  assert.ok(hook(top, 'name-fallback').parent === inner);
  assert.equal(copyName('Tritanium', asNode(btn), () => true), true);
  assert.equal(hooks(top, 'name-fallback').length, 0);
  assert.equal(hooks(top, 'toast').length, 1);
});

/** #document > body > #in-root: an attached tree, whose document node refuses an element like the browser's does. */
function attached() {
  const document_ = mount(mk('#document')) as El & { nodeType?: number };
  document_.nodeType = 9;
  const body = mk('body'), root = mk('div', 'in'), foot = mk('footer', 'in-fc');
  root.id = 'in-root';
  document_.append(body); body.append(root); root.append(foot);
  document_.appendChild = () => { throw new Error('HierarchyRequestError'); };
  return { root, foot };
}

test('without a .in-body the message goes to the wizard body, else to #in-root before the footer, never to the document', () => {
  const { root, foot } = attached();
  const wiz = mk('div', 'in-wiz'), row = mk('div', 'in-row'), btn = mk('button'), bare = mk('button');
  root.insertBefore(wiz, foot); wiz.append(row); row.append(btn); root.insertBefore(bare, foot);
  assert.equal(copyName('Tritanium', asNode(btn), () => false), false);
  assert.ok(hook(root, 'name-fallback').parent === wiz);
  assert.equal(copyName('Tritanium', asNode(bare), () => true), true);
  assert.ok(hook(root, 'toast').parent === root);
  assert.equal(foot.nextSibling === null, true, 'the disclaimer stays last');
  hook(root, 'toast').remove();
  const loose = mk('button'), body = attached().root.parent!;
  body.append(loose);
  assert.equal(copyName('Tritanium', asNode(loose), () => true), true);
  assert.ok(hook(body, 'toast').parent === body);
});

/** A MutationObserver that tells its listener when the test says the tree changed. */
function mutations() {
  const live = new Set<() => void>();
  g['MutationObserver'] = class {
    constructor(private readonly cb: () => void) {}
    observe(): void { live.add(this.cb); }
    disconnect(): void { live.delete(this.cb); }
  };
  return { live, changed: () => { for (const cb of [...live]) cb(); }, restore: () => { delete g['MutationObserver']; } };
}

test('the open field survives a replaced body, selected again, and Close focuses the live copy button', () => {
  const m = mutations();
  try {
    const { root, foot } = attached();
    const box = mk(); // a Track page's own box under the root (track-pages.ts): its redraws replace what is inside it
    root.insertBefore(box, foot);
    const page = (): { body: El; btn: El } => {
      const body = mk('div', 'in-body'), btn = asEl(copyNameButton('Tritanium', () => false));
      body.append(btn);
      box.replaceChildren(body);
      return { body, btn };
    };
    const first = page();
    first.btn.fire('click');
    const field = hook(root, 'name-field') as El & { selected?: boolean };
    field.selected = false;
    const second = page();
    m.changed();
    assert.equal(hooks(root, 'name-fallback').length, 1);
    assert.ok(hook(root, 'name-fallback').parent === second.body);
    assert.ok(hook(root, 'name-field') === field);
    assert.equal(field.value, 'Tritanium'); assert.equal(field.selected, true); assert.ok(doc.activeElement === field);
    m.changed();
    assert.equal(hooks(root, 'name-fallback').length, 1);
    hook(root, 'name-close').fire('click');
    assert.equal(hooks(root, 'name-fallback').length, 0);
    assert.ok(doc.activeElement === second.btn);
    assert.equal(m.live.size, 0, 'nothing is watched once it is closed');
  } finally { m.restore(); }
});

test('a redraw inside the same body moves the field back to the end and leaves focus where the user put it', () => {
  const m = mutations();
  try {
    const { root, foot } = attached();
    const body = mk('div', 'in-body'), input = mk('input'), row = asEl(copyNameButton('Pyerite', () => false));
    body.append(input, row); root.insertBefore(body, foot);
    row.fire('click');
    input.focus();
    row.remove(); body.append(mk('div', 'in-rows'));
    m.changed();
    const box = hook(body, 'name-fallback');
    assert.equal(box.nextSibling === null, true);
    assert.ok(doc.activeElement === input);
    hook(box, 'name-close').fire('click');
    assert.ok(doc.activeElement === input, 'no live copy button of that name: Close focuses nothing');
  } finally { m.restore(); }
});

/** The shell (shell.ts render): root > nav, body > one kept `.in-panel` per tab; a render rebuilds the nav and puts the tab's panel in the body. */
function shellPage() {
  const { root, foot } = attached();
  const body = mk('div', 'in-body');
  const panel = (id: string): El => { const p = mk('div', 'in-panel'); p.setAttribute('data-id', id); return p; };
  const prices = panel('prices'), projects = panel('projects');
  const render = (tab: El): void => { body.replaceChildren(tab); root.replaceChildren(mk('div', 'in-tabs'), body, foot); };
  return { root, body, prices, projects, render };
}

test('leaving the page takes the field away: another tab, or another page of the project', () => {
  const m = mutations();
  try {
    const s = shellPage();
    const inner = mk('div', 'in-body'), btn = asEl(copyNameButton('Tritanium', () => false));
    inner.append(btn); s.prices.append(inner); s.render(s.prices);
    btn.fire('click');
    assert.equal(hooks(s.root, 'name-fallback').length, 1);
    s.projects.append(mk('div', 'in-cards'));
    s.render(s.projects); // focus drops to the body with the old nav
    m.changed();
    assert.equal(hooks(s.root, 'name-fallback').length, 0, 'not carried to the Projects tab');
    assert.equal(m.live.size, 0, 'nothing is watched once the page is left');
    assert.ok(doc.activeElement === null);
    s.render(s.prices);
    m.changed();
    assert.equal(hooks(s.root, 'name-fallback').length, 0, 'gone when the user comes back');

    const { root, foot } = attached();
    const page = (): El => { const box = mk(), body = mk('div', 'in-body'); box.append(body); root.replaceChildren(box, foot); return body; };
    const tree = page(), b2 = asEl(copyNameButton('Pyerite', () => false));
    tree.append(b2);
    b2.fire('click');
    page(); // Show materials: track-pages.ts draws the next page into a new box
    m.changed();
    assert.equal(hooks(root, 'name-fallback').length, 0, 'not carried to the next page of the project');
    assert.equal(m.live.size, 0);
  } finally { m.restore(); }
});

test('a redraw of the same tab keeps the field, in that page, even when the row is filtered out', () => {
  const m = mutations();
  try {
    const s = shellPage();
    const first = mk('div', 'in-body'), btn = asEl(copyNameButton('Tritanium', () => false));
    first.append(btn); s.prices.append(first); s.render(s.prices);
    btn.fire('click');
    const field = hook(s.root, 'name-field') as El & { selected?: boolean };
    field.selected = false;
    const second = mk('div', 'in-body');
    second.append(mk('div', 'in-hits')); // a new search: no copy button for that name
    s.prices.replaceChildren(second);
    s.render(s.prices); // the same tab drawn again: new nav, the same panel
    m.changed();
    assert.equal(hooks(s.root, 'name-fallback').length, 1);
    assert.ok(hook(s.root, 'name-fallback').parent === second, 'in the Prices body, not the shell body');
    assert.ok(doc.activeElement === field); assert.equal(field.selected, true);
    assert.equal(m.live.size, 1);
    hook(s.root, 'name-close').fire('click');
    assert.equal(m.live.size, 0);
  } finally { m.restore(); }
});

test('the toast survives a redraw too, until its second is over', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const m = mutations();
  try {
    const { root, foot } = attached();
    const wiz = mk('div', 'in-wiz'), btn = mk('button');
    wiz.append(btn); root.insertBefore(wiz, foot);
    copyName('Tritanium', asNode(btn), () => true);
    wiz.replaceChildren(mk('div'));
    m.changed();
    assert.ok(hook(root, 'toast').parent === wiz);
    t.mock.timers.tick(1000);
    assert.equal(hooks(root, 'toast').length, 0); assert.equal(m.live.size, 0);
  } finally { m.restore(); }
});

type Entry = { target: unknown; isIntersecting: boolean };
function intersections() {
  const r = { cb: (_e: Entry[]) => {}, observed: new Set<unknown>(), disconnected: false };
  g['IntersectionObserver'] = class {
    constructor(cb: (e: Entry[]) => void) { r.cb = cb; }
    observe(t: unknown): void { r.observed.add(t); }
    unobserve(t: unknown): void { r.observed.delete(t); }
    disconnect(): void { r.disconnected = true; r.observed.clear(); }
  };
  return { r, restore: () => { delete g['IntersectionObserver']; } };
}

test('a slot removed before it was seen is unobserved and forgotten', async () => {
  const io = intersections();
  try {
    const { calls, port } = answering(PNG);
    const slot = asEl(itemThumb(new IconLoader(port), 1));
    slot.isConnected = false;
    io.r.cb([{ target: slot, isIntersecting: false }]);
    assert.equal(io.r.observed.size, 0);
    slot.isConnected = true;
    io.r.cb([{ target: slot, isIntersecting: true }]);
    await tick();
    assert.equal(calls.length, 0);
  } finally { io.restore(); }
});

test('dispose disconnects, drops the queue and paints nothing afterwards', async () => {
  const io = intersections();
  try {
    const { calls, port } = held();
    const icons = new IconLoader(port);
    const slots = [1, 2, 3, 4, 5].map(id => asEl(itemThumb(icons, id)));
    const unseen = asEl(itemThumb(icons, 6));
    io.r.cb(slots.map(target => ({ target, isIntersecting: true })));
    await tick();
    icons.dispose();
    assert.equal(io.r.disconnected, true);
    for (const c of calls.slice()) c.done(PNG);
    io.r.cb([{ target: unseen, isIntersecting: true }]);
    asEl(itemThumb(icons, 7));
    await tick();
    assert.equal(calls.map(c => c.typeId).join(), '1,2,3,4');
    assert.equal(slots.map(s => attr(s, 'data-s')).join(), 'wait,wait,wait,wait,wait');
    assert.equal(io.r.observed.size, 0);
  } finally { io.restore(); }
});

test('release lets go of a drawn page: its slots are neither watched nor painted, what was asked is not asked again', async () => {
  const io = intersections();
  try {
    const { calls, port } = held();
    const icons = new IconLoader(port);
    const old = asEl(itemThumb(icons, 1));
    const unseen = asEl(itemThumb(icons, 2));
    io.r.cb([{ target: old, isIntersecting: true }]);
    await tick();
    icons.release();
    assert.equal(io.r.observed.size, 0);
    const fresh = asEl(itemThumb(icons, 1));
    io.r.cb([{ target: fresh, isIntersecting: true }, { target: unseen, isIntersecting: true }]);
    await tick();
    assert.equal(calls.map(c => c.typeId).join(), '1', 'still in flight: not asked twice, and the unseen slot is gone');
    calls[0]!.done(PNG); await tick();
    assert.equal(attr(old, 'data-s'), 'wait');
    assert.equal(attr(fresh, 'data-s'), 'ready');
  } finally { io.restore(); }
});

test('a slot reused for another type ignores the late answer of the first', async () => {
  const { calls, port } = held();
  const icons = new IconLoader(port);
  const slot = asEl(itemThumb(icons, 1));
  await tick();
  icons.load(asNode(slot), 2, 'bp');
  assert.equal(attr(slot, 'data-v'), 'bp'); assert.equal(useHref(slot), '#in-i-sheet');
  await tick();
  calls[1]!.done('data:image/png;base64,Mg=='); await tick();
  calls[0]!.done(PNG); await tick();
  assert.equal(slot.kids[0]!.getAttribute('src'), 'data:image/png;base64,Mg==');
  icons.load(asNode(slot), 3);
  assert.equal(attr(slot, 'data-s'), 'wait'); assert.equal(attr(slot, 'data-v'), 'icon'); assert.equal(imgs(slot), 0);
});

test('a picture that fails to decode is not remembered', async () => {
  const { calls, port } = answering(PNG);
  const icons = new IconLoader(port);
  const slot = asEl(itemThumb(icons, 34));
  await tick();
  slot.kids[0]!.fire('error');
  itemThumb(icons, 34);
  await tick();
  assert.equal(calls.length, 2);
});

test('main.ts detects the icon port once at boot', async () => {
  let reads = 0;
  const calls: number[] = [];
  const host = { ...host133(), get images() { reads++; return { typeIcon: async (p: { typeId: number }) => { calls.push(p.typeId); return PNG; } }; } };
  assert.ok(bootIconPort() === null);
  const error = console.error;
  console.error = () => { /* no page here: main.ts reports it */ };
  delete g['document'];
  g['eveCyno'] = host;
  try { await import('../src/main.js'); } finally { console.error = error; g['document'] = doc; delete g['eveCyno']; }
  const port = bootIconPort();
  assert.ok(port !== null);
  assert.ok(bootIconPort() === port);
  assert.equal(reads, 1);
  assert.equal(await port({ typeId: 34 }), PNG);
  setIconPort(null);
});

test('a refused copy focuses the field without a jump, then scrolls it into view', { timeout: 30_000 }, () => {
  const calls: unknown[][] = [];
  const saved = { focus: El.prototype.focus, scroll: El.prototype.scrollIntoView };
  El.prototype.focus = function (this: El, o?: unknown): void { calls.push([this.getAttribute('data-t'), 'focus', o]); };
  El.prototype.scrollIntoView = function (this: El, o?: unknown): void { calls.push([this.getAttribute('data-t'), 'scroll', o]); };
  try {
    const page = mount(doc.createElement('div'));
    page.setAttribute('class', 'in');
    const from = doc.createElement('button');
    page.append(from);
    copyName('Tritanium', from as unknown as HTMLElement, () => false);
    assert.deepEqual(calls, [['name-field', 'focus', { preventScroll: true }], ['name-field', 'scroll', { block: 'nearest' }]]);
  } finally { El.prototype.focus = saved.focus; El.prototype.scrollIntoView = saved.scroll; }
});
