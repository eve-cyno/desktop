// The Layers panel's source row (pages/source-row.ts) against board-map-connections-2026-12-19.html, frames 5a and 5b.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSourceNote, buildSourceRow } from '../src/pages/source-row.js';
import { El, doc } from './fakedom.js';

(globalThis as any).document = doc;
const board = readFileSync(new URL('../../design/board-map-connections-2026-12-19.html', import.meta.url), 'utf8');
const all = (e: El): El[] => [e, ...e.all()];
const hook = (e: El, t: string): El => { const f = all(e).find(x => x.attrs.get('data-t') === t); assert.ok(f, `data-t ${t}`); return f!; };
const src = { consumer: 'dev.evecyno.thera', credit: 'Thera and Turnur data: EvE-Scout / Signal Cartel', asOf: 1, count: 31, stale: false };

test('the Layers panel lists the source with its plugin id and credit', () => {
  let n = 0;
  const li = buildSourceRow(src, false, () => n++) as unknown as El;
  assert.equal(li.tag, 'li'); assert.equal(li.className, 'map-layer'); assert.equal(li.attrs.get('data-t'), 'layer-row layer-source'); assert.equal(li.attrs.get('data-hidden'), '0');
  assert.equal(hook(li, 'layer-source-id').textContent, 'dev.evecyno.thera');
  assert.equal(hook(li, 'layer-source-credit').textContent, 'Thera and Turnur data: EvE-Scout / Signal Cartel');
  assert.equal(li.querySelector('.map-layer-name')!.textContent, 'Thera and Turnur connections');
  assert.equal(li.querySelector('.map-layer-meta')!.textContent, '31 connections');
  const b = hook(li, 'layer-source-hide');
  assert.equal(b.attrs.get('aria-pressed'), 'false'); assert.equal(b.attrs.get('aria-label'), 'Hide layer');
  assert.equal(b.all().find(x => x.tag === 'use')!.attrs.get('href'), '#map-i-eye');
  b.fire('click'); assert.equal(n, 1);
  for (const e of all(li)) {
    for (const c of e.className.split(/\s+/).filter(Boolean)) assert.ok(board.includes(c), `class ${c} is on the board`);
    const t = e.attrs.get('data-t'); if (t) assert.ok(board.includes(`data-t="${t}"`) || board.includes(t), `hook ${t}`);
  }
});

test('a hidden source says hidden, offers Show and the panel says why a proposal is gone', () => {
  const li = buildSourceRow({ ...src, count: 1 }, true, () => {}) as unknown as El;
  assert.equal(li.attrs.get('data-hidden'), '1');
  assert.equal(li.querySelector('.map-layer-meta')!.textContent, '1 connection hidden');
  assert.equal(li.querySelector('.map-layer-hidden')!.textContent, 'hidden');
  const b = hook(li, 'layer-source-hide');
  assert.equal(b.attrs.get('aria-pressed'), 'true'); assert.equal(b.attrs.get('aria-label'), 'Show layer');
  assert.equal(b.all().find(x => x.tag === 'use')!.attrs.get('href'), '#map-i-eye-off');
  const note = buildSourceNote() as unknown as El;
  assert.equal(note.attrs.get('data-t'), 'layer-note');
  assert.equal(note.textContent, 'Hidden: no connection lines, no markers and no route proposals from this source.');
});
