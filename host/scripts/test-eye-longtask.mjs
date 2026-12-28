// The long-task observer of the Industry UI walk in scripts/owner-eye.sh (EVECYNO_EYE_LONGTASKS=1): node --test scripts/test-eye-longtask.mjs. No Electron, no build:
// the walk's source is loaded with its types stripped and its imports left out, and the page script runs against a fake PerformanceObserver.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

const src = fs.readFileSync(fileURLToPath(new URL('../src/testmode-industry-eye.ts', import.meta.url)), 'utf8');
const js = stripTypeScriptTypes(src).replace(/^import .*$/gm, '').replace(/^export /gm, '');
const names = ['fs', 'os', 'path', 'BaseWindow', 'app', 'DataApiBroker', 'DatasetBroker', 'PluginHost', 'waitVaultUsable', 'done', 'mkTemp', 'fakeOrigin', 'waitFor'];
const loaded = new Function(...names, `${js}\nreturn { watchLongTasks: typeof watchLongTasks === 'function' ? watchLongTasks : undefined };`)(fs, os, path);
const { watchLongTasks } = loaded;

/** A view whose page runs what it is given: console lines come back as console-message events. */
function view() {
  const wc = new EventEmitter();
  const runs = [], observers = [];
  let page;
  wc.load = () => {
    page = vm.createContext({
      console: { info: (m) => wc.emit('console-message', { level: 'info', message: m }) },
      PerformanceObserver: class { constructor(cb) { this.cb = cb; } observe(o) { observers.push({ cb: this.cb, o }); } },
    });
    wc.emit('dom-ready');
  };
  wc.executeJavaScript = async (code) => { runs.push(code); return page === undefined ? undefined : vm.runInContext(code, page); };
  return { wc, runs, observers };
}

test('without the variable the walk is untouched: no listener and no script', () => {
  for (const raw of [undefined, '', '0', 'true']) {
    const { wc, runs } = view();
    const lines = [];
    watchLongTasks(wc, (l) => lines.push(l), raw);
    wc.load();
    assert.deepEqual([wc.eventNames(), runs.length, lines], [[], 0, []], String(raw));
  }
});

test('the default is the environment variable, unset here', () => {
  assert.equal(process.env.EVECYNO_EYE_LONGTASKS, undefined);
  const { wc } = view();
  watchLongTasks(wc, () => undefined);
  assert.deepEqual(wc.eventNames(), []);
});

test('with it, every long task of every page load is one log line, and other console lines are not', async () => {
  const { wc, observers } = view();
  const lines = [];
  wc.load();
  watchLongTasks(wc, (l) => lines.push(l), '1');
  await Promise.resolve();
  assert.equal(observers.length, 1, 'the page that is already open is observed');
  wc.emit('dom-ready');
  assert.equal(observers.length, 1, 'once per page');
  assert.deepEqual({ ...observers[0].o }, { type: 'longtask', buffered: true });
  observers[0].cb({ getEntries: () => [{ startTime: 1234.4, duration: 61.6 }, { startTime: 2000, duration: 212 }] });
  wc.emit('console-message', { level: 'info', message: 'something else' });
  wc.emit('console-message', {}, 1, 'LONGTASK start=5 ms=70');
  assert.deepEqual(lines, ['LONGTASK start=1234 ms=62', 'LONGTASK start=2000 ms=212', 'LONGTASK start=5 ms=70']);
  wc.load();
  assert.equal(observers.length, 2, 'a reload is observed again');
});

test('a page that refuses the script does not break the walk', async () => {
  const wc = new EventEmitter();
  wc.executeJavaScript = () => Promise.reject(new Error('gone'));
  watchLongTasks(wc, () => undefined, '1');
  wc.emit('dom-ready');
  await new Promise((r) => setImmediate(r));
});

test('the walk hands each new view to the observer', () => {
  assert.match(src, /onView: wc => watchLongTasks\(wc, log\),/);
  const world = fs.readFileSync(new URL('../src/testmode-industry-world.ts', import.meta.url), 'utf8');
  assert.match(world, /watched = wc;\s+opts\.onView\?\.\(wc\);/);
});
