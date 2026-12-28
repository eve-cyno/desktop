// Shares end when the Fit window closes (plugin API 1.22.0 window.onClosed; rule: the window closes => every share ends). Page memory only; AI Chat learns through its next call.
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { windowPort } from '../src/host.js';
import { CHARS, fakeServices } from './fakes.js';
import { fmRig, type FmRig } from './rig.js';

const open: FmRig[] = [];
afterEach(() => { for (const r of open.splice(0)) r.done(); });
const EFT = '[Rifter, Swap]\nGyrostabilizer II\n\n1MN Afterburner II\n\n\n';
const CONSUMER = 'dev.evecyno.aichat';

describe('window closed', () => {
  test('the listener is registered once, at boot', async () => {
    const r = await fmRig(); open.push(r);
    assert.equal(r.closeListeners.length, 1);
  });
  test('close ends every share; the next character call is refused with the existing not_shared; reopen shares nothing until the user shares again', async () => {
    const r = await fmRig({ services: fakeServices({ aichat: true }), allowTraffic: true }); open.push(r);
    const a = r.app.assist(); const svc = a.service()!;
    a.share.markNeeded(); a.share.share(CHARS[0]!.id);
    const call = () => svc.toolsCall({ tool: 'fit_evaluate', args: { eft: EFT, characterRef: a.refs.charRef(CHARS[0]!.id) } }, CONSUMER, { builtIn: true });
    assert.notEqual((await call()).status, 'not_shared', 'shared: the gate lets the call in (the rig has no skills read, so it is not ok)');
    r.fireClosed(); await r.settle();
    assert.deepEqual(a.state().shared, []);
    assert.equal((await call()).status, 'not_shared');
    r.fireClosed(); await r.settle();                       // the window is opened and closed again; idempotent
    assert.deepEqual(a.state().shared, []);
    assert.equal((await call()).status, 'not_shared', 'reopened: still nothing shared');
    a.setShared(CHARS[0]!.id, true, true);
    assert.notEqual((await call()).status, 'not_shared', 'the user shares again');
  });
  test('closing with nothing shared changes nothing and prints nothing', async () => {
    const seen: unknown[][] = [];
    const saved = { log: console.log, warn: console.warn, error: console.error };
    console.log = console.warn = console.error = (...x: unknown[]) => { seen.push(x); };
    try {
      const r = await fmRig(); open.push(r);
      r.fireClosed(); r.fireClosed(); await r.settle();
      assert.deepEqual(r.app.assist().state().shared, []);
    } finally { Object.assign(console, saved); }
    assert.deepEqual(seen, []);
  });
  test('an older host (no window port) boots without it', async () => {
    const r = await fmRig({ window: null }); open.push(r);
    assert.equal(r.closeListeners.length, 0);
  });
});

describe('windowPort (host.ts)', () => {
  test('without a window namespace nothing is registered and nothing throws', () => {
    assert.doesNotThrow(() => windowPort(() => ({}) as never).onClosed(() => undefined));
    assert.doesNotThrow(() => windowPort(() => undefined).onClosed(() => undefined));
    assert.doesNotThrow(() => windowPort(() => { throw new Error('no global'); }).onClosed(() => undefined));
  });
  test('registers the handler once; a throwing listener never reaches the host', () => {
    const hs: Array<() => void> = [];
    windowPort(() => ({ window: { onClosed: (h: () => void) => { hs.push(h); } } }) as never).onClosed(() => { throw new Error('x'); });
    assert.equal(hs.length, 1);
    assert.doesNotThrow(() => hs[0]!());
  });
});
