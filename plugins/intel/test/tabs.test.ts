import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc } from './fakedom.js';

(globalThis as any).document = doc;
const { openOnly } = await import('../src/pages/tabs.js');

test('a tab switch opens the new view before it closes the others', () => {
  const log: string[] = [];
  const mk = (k: string) => ({ open: (on: boolean) => { log.push(`${k}:${on}`); } });
  const views = { camps: mk('camps'), route: mk('route'), roam: mk('roam') };
  openOnly(views, 'route');
  assert.deepEqual(log, ['route:true', 'camps:false', 'roam:false']);
  log.length = 0;
  openOnly(views, 'feed');
  assert.deepEqual(log, ['camps:false', 'route:false', 'roam:false']);
});
