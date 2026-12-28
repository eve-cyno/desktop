// Node-only self-test of the contributions (commands, settings, status items, tile) and the validator worker:
// node dist/selftest-contributions.js
// After changing validator.ts, contributions.ts or this file, also run the opt-in load test: npm --prefix host run test:load
// (or EVECYNO_LOAD_TESTS=1 ./test.sh --unit): it runs this selftest twice under one busy loop per core.
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { inspect } from 'node:util';
import { Worker } from 'node:worker_threads';
import { Contributions, SETTINGS_KEY } from './contributions';
import type { UnknownSettings } from './contributions';
import { TileStore } from './tiles';
import { emptyGranted } from './grants';
import { parseManifest } from './manifest';
import type { ManifestV1 } from './manifest';
import { PluginStorage, storageFor } from './storage';
import { Dispatcher } from './hostapi/registry';
import type { CallCtx, Reply } from './hostapi/registry';
import { registerCoreMethods } from './hostapi/methods';
import { FakeCynod, noServices } from './hostapi/fakecynod';
import { BREAKER_MS, BUDGET_MS, STRIKE_MS, WALL_MS, WORKER_OPTIONS, judge, resetValidatorBreakers, setValidatorClock, starveNextCheck, stopValidator, validate } from './validator';
import type { ValidationResult } from './validator';
import { selftest } from './selfcheck';

const suite = selftest('contributions');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contrib-'));
const j = (v: unknown) => JSON.stringify(v);
const codeOf = async (p: Promise<unknown> | (() => unknown)): Promise<string> => {
  try { await (typeof p === 'function' ? p() : p); return 'ok'; } catch (e) { return (e as { code?: string }).code ?? 'other'; }
};

const SCHEMA = {
  type: 'object',
  properties: { interval: { type: 'integer', minimum: 1, default: 30 }, label: { type: 'string', maxLength: 10 }, free: { type: 'string' }, big: { type: 'array' } },
};
const manifest = (id: string, over: Record<string, unknown> = {}): ManifestV1 => parseManifest({
  id, name: 'Contrib test', version: '1.0.0', engines: { 'eve-cyno-api': '^1.0' }, main: 'index.html',
  contributes: { commands: [{ id: 'ping', title: 'Ping' }, { id: 'pong', title: 'Pong' }], statusItems: [{ id: 'main' }], settings: SCHEMA },
  ...over,
});
const m1 = manifest('dev.test.one');
const m2 = manifest('dev.test.two', { contributes: { commands: [{ id: 'other', title: 'Other' }], statusItems: [{ id: 'main' }] } });

const mk = (storage?: (m: ManifestV1) => PluginStorage, now?: () => number) => {
  const c = new Contributions({ storage: storage ?? (m => storageFor(dir, m, emptyGranted())), tiles: new TileStore('', { now }) });
  const sent: [string, unknown][] = [];
  c.add(m1); c.add(m2);
  c.connect(m1.id, (e, d) => sent.push([e, d]));
  return { c, sent };
};

// A compiled validator keeps the errors of its last run (`fn.errors`), and so does every `$defs` entry it calls. With a `contains` over 20 constants that is
// 21 errors per item: a plugin with a few such methods filled the worker's heap, and V8 can end the whole app there, not only the worker. The end itself is
// random, so this measures what the worker still holds. It starts the real worker code itself, to be able to collect its garbage first.
async function validatorMemory(): Promise<void> {
  const w = new Worker(`
    require('node:v8').setFlagsFromString('--expose-gc');
    const gc = require('node:vm').runInNewContext('gc');
    const { parentPort, workerData } = require('node:worker_threads');
    require(workerData.file);
    parentPort.on('message', m => { if (m.forget === '') { gc(); parentPort.postMessage({ held: process.memoryUsage().heapUsed }); } });`,
  { ...WORKER_OPTIONS, eval: true, workerData: { evecynoValidator: true, file: require.resolve('./validator') } });
  type Said = { held?: number; ready?: true; result?: ValidationResult };
  const until = <T>(pick: (m: Said) => T | undefined): Promise<T> => new Promise((done, fail) => {
    const hear = (m: Said): void => { const v = pick(m); if (v !== undefined) { w.off('message', hear); w.off('error', fail); done(v); } };
    w.on('message', hear);
    w.once('error', fail);
  });
  const held = (): Promise<number> => { const r = until(m => m.held); w.postMessage({ forget: '' }); return r; };
  try {
    await until(m => m.ready);
    const many = { type: 'array', contains: { anyOf: Array.from({ length: 20 }, (_, i) => ({ const: `c${i}` })) } };
    const shapes: Record<string, object> = {
      refused: { anyOf: [many] },
      'refused in $defs': { $defs: { d: { anyOf: [many] } }, $ref: '#/$defs/d' },
      'accepted after $defs': { $defs: { d: { anyOf: [many] } }, anyOf: [{ $ref: '#/$defs/d' }, { type: 'array' }] },
    };
    const value = Array<number>(8000).fill(0); // about 22 MB of errors in each check
    for (const [name, schema] of Object.entries(shapes)) {
      const before = await held();
      const oks: boolean[] = [];
      for (let i = 0; i < 2; i++) {
        const r = until(m => m.result);
        w.postMessage({ seq: 1, pluginId: 'dev.test.mem', schemaKey: `${name}${i}`, schema, value });
        oks.push((await r).ok);
      }
      const grew = Math.round(((await held()) - before) / 1e6);
      check(`V-memory: two methods whose answer was ${name} leave no error lists in the worker`, oks.every(ok => ok === name.startsWith('accepted')) && grew < 10, `${oks.join()} ${grew} MB`);
    }
  } finally { await w.terminate(); }
}

async function main() {
  // status
  {
    const { c } = mk();
    check('C-status-undeclared', await codeOf(() => c.setStatus(m1.id, { id: 'nope', text: 'x' })) === 'not_found');
    check('C-status-long', await codeOf(() => c.setStatus(m1.id, { id: 'main', text: 'x'.repeat(81) })) === 'bad_params');
    check('C-status-at-cap', await codeOf(() => c.setStatus(m1.id, { id: 'main', text: 'x'.repeat(80) })) === 'ok');
    check('C-status-foreign-command', await codeOf(() => c.setStatus(m1.id, { id: 'main', text: 'x', command: 'other' })) === 'not_found');
    check('C-status-own-command', await codeOf(() => c.setStatus(m1.id, { id: 'main', text: 'ok', tooltip: 'tip', command: 'ping' })) === 'ok' &&
      j(c.status(m1.id)) === j({ main: { text: 'ok', tooltip: 'tip', command: 'ping' } }) && j(c.status(m2.id)) === '{}');
    {
      const heard: string[] = [];
      c.onStatus(pid => { heard.push(pid); });
      await codeOf(() => c.setStatus(m1.id, { id: 'main', text: 'ok', tooltip: 'tip', command: 'ping' })); // the same value as before
      await codeOf(() => c.setStatus(m1.id, { id: 'nope', text: 'x' }));
      check('C-status-listener', j(heard) === j([m1.id]), j(heard)); // only an accepted change is announced
    }
    for (const [label, text] of [['newline', 'a\nb'], ['bidi', 'a‮b'], ['zero-width', 'a​b'], ['empty', ''], ['invisible', 'ㅤ']] as const) {
      check(`C-status-${label}`, await codeOf(() => c.setStatus(m1.id, { id: 'main', text })) === 'bad_params');
    }
    check('C-status-tooltip-newline', await codeOf(() => c.setStatus(m1.id, { id: 'main', text: 'x', tooltip: 'a\nb' })) === 'bad_params');
    const snap = c.status(m1.id); snap.main.text = 'mutated';
    check('C-status-copy', c.status(m1.id).main.text === 'ok');
  }

  // commands
  {
    const { c, sent } = mk();
    check('C-commands-list', j(c.commands().map(x => `${x.pluginId}/${x.id}`)) === j(['dev.test.one/ping', 'dev.test.one/pong', 'dev.test.two/other']));
    await c.invoke(m1.id, 'ping');
    check('C-invoke', j(sent) === j([['command', { id: 'ping' }]]));
    check('C-invoke-foreign', await codeOf(c.invoke(m1.id, 'other')) === 'not_found');
    check('C-invoke-not-loaded', await codeOf(c.invoke(m2.id, 'other')) === 'unavailable', 'no page connected');
    c.connect(m1.id, undefined);
    check('C-invoke-disconnected', await codeOf(c.invoke(m1.id, 'ping')) === 'unavailable');
    // Lazy activation: a plugin that is not running is started for the command, then receives it; a failed start is unavailable.
    const got: [string, unknown][] = [];
    const calls: string[] = [];
    const lazy = new Contributions({ storage: m => storageFor(dir, m, emptyGranted()), activate: async (id, cmd) => {
      calls.push(`${id}/${cmd}`);
      if (id === m2.id) throw Object.assign(new Error('plugin is disabled'), { code: 'unavailable' });
      lazy.connect(id, (e, d) => got.push([e, d])); // the page comes up and connects
    } });
    lazy.add(m1); lazy.add(m2);
    await lazy.invoke(m1.id, 'pong');
    await lazy.invoke(m1.id, 'ping'); // already running: not activated again
    const dis = await codeOf(lazy.invoke(m2.id, 'other'));
    check('C-invoke-activates', j(got) === j([['command', { id: 'pong' }], ['command', { id: 'ping' }]]) && j(calls) === j(['dev.test.one/pong', 'dev.test.two/other']) && dis === 'unavailable', `${j(got)} ${j(calls)} ${dis}`);
    c.remove(m1.id);
    check('C-removed', await codeOf(c.invoke(m1.id, 'ping')) === 'not_found' && c.commands().every(x => x.pluginId !== m1.id));
  }

  // settings
  {
    const { c, sent } = mk();
    check('C-settings-default', j(c.getSettings(m1.id)) === j({ interval: 30 }) && j(c.getSettings(m2.id)) === '{}', j(c.getSettings(m1.id)));
    await c.setSetting(m1.id, 'interval', 60);
    check('C-settings-set', j(c.getSettings(m1.id)) === j({ interval: 60 }));
    check('C-settings-event', sent.length === 1 && j(sent[0]) === j(['settings.changed', { key: 'interval' }]), j(sent));
    sent.length = 0;
    check('C-settings-preview: the page hears the form, nothing is stored and no change is told',
      c.previewSetting(m1.id, 'interval', { interval: 90 }) && j(sent) === j([['settings.preview', { key: 'interval', values: { interval: 90 } }]]) && j(c.getSettings(m1.id)) === j({ interval: 60 }), j(sent));
    sent.length = 0;
    check('C-settings-preview: a plugin that is not loaded is not heard', c.previewSetting('no.such.plugin', 'interval', {}) === false);
    check('C-settings-invalid', await codeOf(c.setSetting(m1.id, 'interval', 'sixty')) === 'bad_params' &&
      j(c.getSettings(m1.id)) === j({ interval: 60 }) && sent.length === 0);
    check('C-settings-invalid-range', await codeOf(c.setSetting(m1.id, 'label', 'x'.repeat(11))) === 'bad_params');
    check('C-settings-unknown-key', await codeOf(c.setSetting(m1.id, 'other', 1)) === 'bad_params' && await codeOf(c.setSetting(m1.id, '__proto__', 1)) === 'bad_params' &&
      await codeOf(c.setSetting(m1.id, 'constructor', 1)) === 'bad_params');
    check('C-settings-no-schema', await codeOf(c.setSetting(m2.id, 'a', 1)) === 'not_found');
    check('C-settings-hidden-from-storage', storageFor(dir, m1, emptyGranted()).keys().length === 0 && storageFor(dir, m1, emptyGranted()).getInternal(SETTINGS_KEY) !== null);
    // Concurrent writes of one plugin are applied in order.
    await Promise.all([c.setSetting(m1.id, 'interval', 1), c.setSetting(m1.id, 'label', 'a'), c.setSetting(m1.id, 'interval', 2)]);
    check('C-settings-ordered', j(c.getSettings(m1.id)) === j({ interval: 2, label: 'a' }), j(c.getSettings(m1.id)));
  }

  // setSettings: all keys are checked first, then one write and one event per key
  {
    const st = storageFor(dir, manifest('dev.test.atomic'), emptyGranted());
    let writes = 0;
    const real = st.setInternal.bind(st);
    st.setInternal = (k: string, v: unknown) => { writes++; real(k, v); };
    const mA = manifest('dev.test.atomic');
    const c = new Contributions({ storage: () => st, tiles: new TileStore('') });
    const sent: [string, unknown][] = [];
    c.add(mA); c.connect(mA.id, (e, d) => sent.push([e, d]));
    await c.ready(mA.id);
    const base = writes;
    const bad = await c.setSettings(mA.id, { interval: 60, label: 'x'.repeat(11) });
    check('C-set-settings-atomic: a two-key patch with one invalid key writes nothing and returns the error for that key', writes === base && sent.length === 0 && Object.keys(bad.errors).join() === 'label' && bad.errors.label === 'At most 10 characters.' && j(c.getSettings(mA.id)) === j({ interval: 30 }), j(bad));
    const good = await c.setSettings(mA.id, { interval: 60, label: 'ok' });
    check('C-set-settings-atomic: with both valid there is one storage write and two settings.changed events', Object.keys(good.errors).length === 0 && writes === base + 1 && j(sent) === j([['settings.changed', { key: 'interval' }], ['settings.changed', { key: 'label' }]]) && j(c.getSettings(mA.id)) === j({ interval: 60, label: 'ok' }), `${writes - base} ${j(sent)}`);
    const wrong = await c.setSettings(mA.id, { interval: 'sixty' });
    check('C-set-settings-atomic: a wrong type is refused with a message and writes nothing', writes === base + 1 && typeof wrong.errors.interval === 'string' && wrong.errors.interval.length > 0 && j(c.getSettings(mA.id)).includes('60'), j(wrong));
    const unk = await c.setSettings(mA.id, { nope: 1, interval: 5 });
    check('C-set-settings-unknown: an unknown key gives "Unknown setting." and nothing is written', unk.errors.nope === 'Unknown setting.' && Object.keys(unk.errors).length === 1 && writes === base + 1 && c.getSettings(mA.id).interval === 60, j(unk));
    const protoPatch = JSON.parse('{"__proto__": {"polluted": true}, "interval": 7}');
    const pr = await c.setSettings(mA.id, protoPatch);
    check('C-set-settings-unknown: __proto__ is ignored (no error for it, no pollution), the rest is saved', Object.keys(pr.errors).length === 0 && c.getSettings(mA.id).interval === 7 && ({} as Record<string, unknown>).polluted === undefined && !Object.hasOwn(st.getInternal(SETTINGS_KEY) as object, '__proto__'), j(pr));
    const ctor = await c.setSettings(mA.id, { constructor: 'x' });
    check('C-set-settings-unknown: constructor is an unknown key', Object.entries(ctor.errors).join() === 'constructor,Unknown setting.', j(ctor));
    check('C-set-settings-unknown: an empty patch writes nothing, a non-object patch is bad_params, a plugin with no settings reports unknown', (await c.setSettings(mA.id, {})).errors && writes === base + 2 && await codeOf(c.setSettings(mA.id, [] as never)) === 'bad_params' && await codeOf(c.setSettings(mA.id, null as never)) === 'bad_params');
    const huge = await c.setSettings(mA.id, { label: 'y'.repeat(100000) });
    check('C-set-settings-unknown: a huge string is refused before it reaches the validator', typeof huge.errors.label === 'string' && writes === base + 2, j(huge).slice(0, 100));
    const emp = await c.setSettings(mA.id, { interval: '' });
    check('C-set-settings-required: an emptied number is "Required." and writes nothing', emp.errors.interval === 'Required.' && writes === base + 2, j(emp));
    const emo = await c.setSettings(mA.id, { label: '\u{1F600}'.repeat(3000) });
    check('C-set-settings-required: 3000 emoji read the field\'s own limit, not the global one', emo.errors.label === 'At most 10 characters.', j(emo).slice(0, 80));
    const arr = await c.setSettings(mA.id, { big: 5 });
    check('C-set-settings-required: a value the form cannot judge gets an R21 message', arr.errors.big === 'Not in the expected format.', j(arr));
    const w0 = writes, label0 = c.getSettings(mA.id).label;
    const unsetN = await c.setSettings(mA.id, { label: null });
    const unsetU = await c.setSettings(mA.id, { label: undefined });
    check('C-set-settings-unset: null and undefined for an optional text REMOVE the stored key (the default applies): no error, one write each, the key is gone', Object.keys(unsetN.errors).length === 0 && Object.keys(unsetU.errors).length === 0 && writes === w0 + 2 && !Object.hasOwn(c.getSettings(mA.id), 'label') && label0 !== undefined, j(unsetN) + j(unsetU) + String(label0));
    const cps = await c.setSettings(mA.id, { free: '\u{1F600}'.repeat(3000) });
    check('C-set-settings-codepoints: 3000 emoji (6000 UTF-16 units) in a text with no maxLength are saved', Object.keys(cps.errors).length === 0 && writes === w0 + 3 && (c.getSettings(mA.id).free as string).length === 6000, j(cps).slice(0, 80));
    const cpsBig = await c.setSettings(mA.id, { free: '\u{1F600}'.repeat(4097) });
    check('C-set-settings-codepoints: 4097 emoji are over the cap', cpsBig.errors.free === 'At most 4096 characters.' && writes === w0 + 3, j(cpsBig).slice(0, 80));
    const m0 = manifest('dev.test.nosettings', { contributes: {} });
    c.add(m0);
    const none = await c.setSettings(m0.id, { a: 1 });
    check('C-set-settings-unknown: a plugin with no settings schema reports every key unknown; an unknown plugin is not_found', none.errors.a === 'Unknown setting.' && await codeOf(c.setSettings('dev.test.ghost', {})) === 'not_found');
  }

  // setSettings of an `x-multiline` text (the map's jump bridge list): up to 65536 characters, the single-line cap does not apply to it
  {
    const mm = manifest('dev.test.multiline', { contributes: { settings: { type: 'object', properties: {
      net: { type: 'string', 'x-multiline': true, maxLength: 65536, default: '' }, one: { type: 'string', maxLength: 65536 } } } } });
    const st = storageFor(dir, mm, emptyGranted());
    const c = new Contributions({ storage: () => st, tiles: new TileStore('') });
    c.add(mm); await c.ready(mm.id);
    const text = Array.from({ length: 1000 }, (_, i) => `SystemA${i} -> SystemB${i}`).join('\n');
    const okT = await c.setSettings(mm.id, { net: text });
    check('C-set-settings-multiline: a 20000 character multi-line text is saved and read back', Object.keys(okT.errors).length === 0 && c.getSettings(mm.id).net === text && text.length > 20000, j(okT).slice(0, 100));
    const edge = await c.setSettings(mm.id, { net: 'x'.repeat(65536) });
    check('C-set-settings-multiline: exactly 65536 characters are saved', Object.keys(edge.errors).length === 0, j(edge).slice(0, 100));
    const over = await c.setSettings(mm.id, { net: 'x'.repeat(65537) });
    check('C-set-settings-multiline: 65537 characters are refused with the multi-line limit', over.errors.net === 'At most 65536 characters.', j(over).slice(0, 100));
    const single = await c.setSettings(mm.id, { one: 'x'.repeat(4097) });
    check('C-set-settings-multiline: a single-line text beside it is still capped at 4096', single.errors.one === 'At most 4096 characters.', j(single).slice(0, 100));
  }

  // settings and storage: a full quota and a failing disk surface as clear errors
  {
    const q = new PluginStorage(path.join(dir, 'q.json'), 200, { write: () => {}, setTimer: () => 0, clearTimer: () => {} });
    const { c } = mk(() => q);
    await c.setSetting(m1.id, 'label', 'ok');
    const e = await (async () => { try { await c.setSetting(m1.id, 'big', Array.from({ length: 100 }, (_, i) => i)); return null; } catch (x) { return x as Error & { code: string }; } })();
    check('C-settings-quota', e?.code === 'too_large' && /quota/.test(e.message) && j(c.getSettings(m1.id)) === j({ interval: 30, label: 'ok' }), `${e?.code} ${e?.message}`);

    let fail = false;
    const w = new PluginStorage(path.join(dir, 'w.json'), 1 << 20, { write: () => { if (fail) throw Object.assign(new Error('EIO /secret/path'), { code: 'EIO' }); }, setTimer: () => 0, clearTimer: () => {} });
    const d = mk(() => w).c;
    await d.setSetting(m1.id, 'interval', 5);
    fail = true;
    w.flush(); // the write fails: the store is now unavailable
    const e2 = await (async () => { try { await d.setSetting(m1.id, 'interval', 6); return null; } catch (x) { return x as Error & { code: string }; } })();
    check('C-settings-unavailable', e2?.code === 'unavailable' && /not writable/.test(e2.message) && !/secret/.test(e2.message) && d.getSettings(m1.id).interval === 5, `${e2?.code} ${e2?.message}`);
  }

  // stored values from an older schema; defaults that do not fit their schema
  {
    const mem = () => new PluginStorage(path.join(dir, `stale-${Math.random()}.json`), 1 << 20, { write: () => {}, setTimer: () => 0, clearTimer: () => {} });
    const st = mem();
    st.setInternal(SETTINGS_KEY, { interval: 'abc', label: 'ok', gone: 1 }); // 'abc' no longer fits the integer; `gone` is not declared
    const { c } = mk(() => st);
    check('C-stored-pending-defaults', j(c.getSettings(m1.id)) === '{}', 'stored keys are left out (never their default) until the check finishes');
    await c.ready(m1.id);
    check('C-stored-stale', j(c.getSettings(m1.id)) === j({ interval: 30, label: 'ok' }) && j(st.getInternal(SETTINGS_KEY)) === j({ label: 'ok' }), `${j(c.getSettings(m1.id))} ${j(st.getInternal(SETTINGS_KEY))}`);

    const st2 = mem();
    st2.setInternal(SETTINGS_KEY, { interval: 'abc' });
    const d = mk(() => st2).c;
    check('C-set-isolated', await codeOf(d.setSetting(m1.id, 'label', 'fine')) === 'ok' && d.getSettings(m1.id).label === 'fine' && d.getSettings(m1.id).interval === 30);
    check('C-set-validates-its-key-only', await codeOf(d.setSetting(m1.id, 'interval', 0)) === 'bad_params' && await codeOf(d.setSetting(m1.id, 'interval', 7)) === 'ok');
    check('C-set-unknown-plugin-rejects', await codeOf(d.setSetting('dev.test.nobody', 'a', 1)) === 'not_found');

    check('C-default-invalid', (() => { try { manifest('dev.test.baddef', { contributes: { settings: { type: 'object', properties: { n: { type: 'integer', default: 'abc' } } } } }); return 'allowed'; } catch (e) { return (e as { code?: string }).code; } })() === 'bad_manifest');
  }

  // timeouts and a busy worker do not delete user data; settings.get waits for the stored-value check
  {
    const mem = () => new PluginStorage(path.join(dir, `keep-${Math.random()}.json`), 1 << 20, { write: () => {}, setTimer: () => 0, clearTimer: () => {} });
    const st = mem();
    st.setInternal(SETTINGS_KEY, { interval: 77, label: 'bad-one' });
    const timeoutOnInterval = async (_p: string, key: string): Promise<ValidationResult> =>
      key.endsWith(':interval') ? { ok: false, code: 'too_large', message: 'validation took too long' } : key.endsWith(':label') ? { ok: false, code: 'bad_params', message: 'no' } : { ok: true };
    const c = new Contributions({ storage: () => st, validate: timeoutOnInterval });
    c.add(m1);
    await c.ready(m1.id);
    check('C-stale-timeout-kept', j(st.getInternal(SETTINGS_KEY)) === j({ interval: 77 }) && !Object.hasOwn(c.getSettings(m1.id), 'interval'), j(st.getInternal(SETTINGS_KEY)));

    const st2 = mem();
    st2.setInternal(SETTINGS_KEY, { interval: 77 });
    const slow = new Contributions({ storage: () => st2, validate: async () => { await new Promise(r => setTimeout(r, 60)); return { ok: true }; } });
    slow.add(m1);
    const before = slow.getSettings(m1.id).interval;
    const dd = new Dispatcher();
    registerCoreMethods(dd, { testBuild: false, onReport: () => {}, cynodEvents: new EventEmitter(), userData: dir, contributions: slow, services: noServices() });
    const rep = await dd.dispatch({ manifest: m1, granted: emptyGranted(), cynod: new FakeCynod(), emit: () => {} }, { id: 1, method: 'settings.get' });
    check('C-get-waits-ready', before === undefined && j(rep.result) === j({ interval: 77 }), `${before} ${j(rep)}`);
  }

  // A stored value the host could not check is never served as its schema default; it is checked again on
  // the next read; a lost (quarantined) storage file marks every declared key unknown until the user saves it.
  {
    const FLAG = { type: 'object', properties: { flag: { type: 'boolean', default: true }, other: { type: 'integer', default: 5 } } };
    const mf = manifest('dev.test.flag', { contributes: { settings: FLAG } });
    const fileIn = (d: string) => path.join(d, 'plugins', mf.id, 'storage.json');
    const freshStorage = (d: string) => new PluginStorage(fileIn(d), 1 << 20);
    const seeded = (value: Record<string, unknown>) => {
      const d = fs.mkdtempSync(path.join(os.tmpdir(), 'contrib-m1-'));
      const st = freshStorage(d);
      st.setInternal(SETTINGS_KEY, value);
      st.flush();
      return { d, st };
    };
    // The validator's real non-ok codes (validator.ts): the breaker and a timeout answer `too_large`; a full queue `rate_limited`; a dead worker `internal`.
    const BREAKER: ValidationResult = { ok: false, code: 'too_large', message: 'validation suspended after a timeout' };
    const RATE: ValidationResult = { ok: false, code: 'rate_limited', message: 'too many validations pending' };
    const DOWN: ValidationResult = { ok: false, code: 'internal', message: 'validator unavailable' };
    const BAD: ValidationResult = { ok: false, code: 'bad_params', message: '/: must be true' };
    const has = (o: object, k: string) => Object.hasOwn(o, k);
    const keysOf = (u: unknown) => j((u as { keys?: unknown } | undefined)?.keys);
    const storedOf = (u: unknown) => (u as { stored?: Record<string, unknown> } | undefined)?.stored;
    type Deps = ConstructorParameters<typeof Contributions>[0];
    // A Contributions on a fake clock (the re-check throttle reads `now`).
    const onClock = (st: PluginStorage, validate: NonNullable<Deps['validate']>, now: () => number) => new Contributions({ storage: () => st, validate, now } as Deps);
    const pause = (ms: number) => new Promise(r => setTimeout(r, ms));
    const captureWarn = () => {
      const lines: string[] = [];
      const w = console.warn;
      console.warn = (...a: unknown[]) => { lines.push(a.join(' ')); };
      return { lines, restore: () => { console.warn = w; } };
    };

    // C-settings-unverified-not-default: a check the worker could not run leaves the key out (no default) and says so.
    {
      const { d, st } = seeded({ flag: false });
      const c = new Contributions({ storage: () => st, validate: async () => DOWN });
      c.add(mf);
      await c.ready(mf.id);
      const got = c.getSettings(mf.id);
      const u: unknown = await c.ready(mf.id);
      check('C-settings-unverified-not-default: the unchecked stored key is left out, the never-stored key keeps its default',
        !has(got, 'flag') && got.other === 5, j(got));
      check('C-settings-unverified-not-default: ready names the key and carries its raw stored value',
        keysOf(u) === j(['flag']) && storedOf(u)?.flag === false && Object.getPrototypeOf(storedOf(u) ?? {}) === null, `${keysOf(u)} ${j(storedOf(u))}`);
      fs.rmSync(d, { recursive: true, force: true });
    }

    // C-settings-recheck-next-read: once the validator answers again, the next read (after the gap) checks the key and serves the stored value.
    {
      const { d, st } = seeded({ flag: false });
      let answer: ValidationResult = RATE;
      let calls = 0, clock = 1_000_000;
      const c = onClock(st, async () => { calls++; return answer; }, () => clock);
      c.add(mf);
      await c.ready(mf.id);
      clock += BREAKER_MS;
      const before = calls;
      const [f1, f2]: unknown[] = await Promise.all([c.ready(mf.id), c.ready(mf.id)]);
      check('C-settings-recheck-next-read: two concurrent reads while the validator still fails start one check per unverified key',
        calls - before === 1 && keysOf(f1) === j(['flag']) && keysOf(f2) === j(['flag']), `${calls - before} ${keysOf(f1)} ${keysOf(f2)}`);
      answer = { ok: true };
      clock += BREAKER_MS;
      const [u1, u2]: unknown[] = await Promise.all([c.ready(mf.id), c.ready(mf.id)]);
      check('C-settings-recheck-next-read: the stored false is served after the re-check, nothing is unknown',
        c.getSettings(mf.id).flag === false && keysOf(u1) === '[]' && keysOf(u2) === '[]', `${j(c.getSettings(mf.id))} ${keysOf(u1)}`);
      const after = calls;
      clock += BREAKER_MS;
      await c.ready(mf.id);
      check('C-settings-recheck-next-read: nothing left to check, no new check', calls === after, String(calls));
      fs.rmSync(d, { recursive: true, force: true });
    }

    // C-settings-recheck-throttle: while the breaker answers at once, a stream of reads (the Assets kernel: up to 20 calls/s)
    // starts at most one check per key per gap (the breaker time) and writes one warn line per key per episode.
    {
      const { d, st } = seeded({ flag: false, other: 7 });
      let clock = 2_000_000;
      const seen: string[] = [];
      const cap = captureWarn();
      let c: Contributions;
      let results: string[] = [];
      let afterGap = 0, base = 0;
      try {
        c = onClock(st, async (_p, key) => { seen.push(key.split(':').pop()!); return BREAKER; }, () => clock);
        c.add(mf);
        await c.ready(mf.id);
        base = seen.length;
        for (let i = 0; i < 50; i++) results.push(keysOf(await c.ready(mf.id)));
        const inGap = seen.slice(base);
        check('C-settings-recheck-throttle: 50 reads inside the gap make at most one check per key',
          inGap.filter(k => k === 'flag').length <= 1 && inGap.filter(k => k === 'other').length <= 1, j(inGap));
        check('C-settings-recheck-throttle: every read inside the gap still names both keys unknown',
          results.every(r => r === j(['flag', 'other'])), j([...new Set(results)]));
        clock += BREAKER_MS;
        const mark = seen.length;
        results = [keysOf(await c.ready(mf.id))];
        afterGap = seen.length - mark;
      } finally { cap.restore(); }
      const warnsFor = (k: string) => cap.lines.filter(l => l.includes(`value of ${k} `)).length;
      check('C-settings-recheck-throttle: after the gap the next read checks again', afterGap === 2 && results[0] === j(['flag', 'other']), `${afterGap} ${results[0]}`);
      check('C-settings-recheck-throttle: one warn line per key for the whole episode', warnsFor('flag') === 1 && warnsFor('other') === 1, j(cap.lines));
      fs.rmSync(d, { recursive: true, force: true });
    }

    // Validator for the save races: the stored false first hits the breaker (kept), then a SLOW check (100 ms) finds it
    // wrong (bad_params, dropped); the saved true passes FAST (5 ms).
    const raceValidator = (phase: () => string) => async (_p: string, _k: string, _s: object, v: unknown): Promise<ValidationResult> => {
      if (v === false) { if (phase() === 'breaker') return BREAKER; await pause(100); return BAD; }
      await pause(5);
      return { ok: true };
    };

    // C-settings-recheck-vs-save: a save made while a re-check runs waits for it (the queue), so it is never dropped or un-verified.
    {
      const { d, st } = seeded({ flag: false });
      let phase = 'breaker', clock = 3_000_000;
      const c = onClock(st, raceValidator(() => phase), () => clock);
      c.add(mf);
      await c.ready(mf.id);
      phase = 'bad';
      clock += BREAKER_MS;
      const pending = c.ready(mf.id); // the re-check starts first: its slow check finds the stored false wrong
      const save = codeOf(c.setSetting(mf.id, 'flag', true));
      const [, saved] = await Promise.all([pending, save]);
      const u: unknown = await c.ready(mf.id);
      const storedNow = st.getInternal(SETTINGS_KEY) as Record<string, unknown> | null;
      check('C-settings-recheck-vs-save: the saved value wins on disk and in getSettings, nothing is unknown',
        saved === 'ok' && storedNow?.flag === true && c.getSettings(mf.id).flag === true && keysOf(u) === '[]',
        `${saved} ${j(c.getSettings(mf.id))} ${j(storedNow)} ${keysOf(u)}`);
      fs.rmSync(d, { recursive: true, force: true });
    }

    // C-settings-recheck-after-save: a save queued BEFORE the read: the re-check reads the stored values when it runs (the
    // saved true, already verified), not when it was queued (the stale false).
    {
      const { d, st } = seeded({ flag: false });
      let phase = 'breaker', clock = 4_000_000;
      const c = onClock(st, raceValidator(() => phase), () => clock);
      c.add(mf);
      await c.ready(mf.id);
      phase = 'bad';
      clock += BREAKER_MS;
      const save = codeOf(c.setSetting(mf.id, 'flag', true));
      const pending = c.ready(mf.id);
      const [saved, u] = await Promise.all([save, pending]);
      const storedNow = st.getInternal(SETTINGS_KEY) as Record<string, unknown> | null;
      check('C-settings-recheck-after-save: the saved value stays, nothing is unknown',
        saved === 'ok' && storedNow?.flag === true && c.getSettings(mf.id).flag === true && keysOf(u) === '[]',
        `${saved} ${j(c.getSettings(mf.id))} ${j(storedNow)} ${keysOf(u)}`);
      fs.rmSync(d, { recursive: true, force: true });
    }

    // C-settings-quarantine-marker-flushed: the marker reaches the disk at once (the corrupt file is already moved aside; a
    // crash inside the delayed-write window would otherwise read as a fresh install).
    {
      const d = fs.mkdtempSync(path.join(os.tmpdir(), 'contrib-m1-'));
      fs.mkdirSync(path.dirname(fileIn(d)), { recursive: true });
      fs.writeFileSync(fileIn(d), '{not json');
      const writes: string[] = [];
      const st = new PluginStorage(fileIn(d), 1 << 20, { write: (_f, data) => { writes.push(data); }, setTimer: () => 0, clearTimer: () => {} });
      const c = new Contributions({ storage: () => st, validate: async () => ({ ok: true }) });
      c.add(mf);
      await c.ready(mf.id);
      const last = writes.length > 0 ? JSON.parse(writes[writes.length - 1]) as Record<string, unknown> : {};
      check('C-settings-quarantine-marker-flushed: the marker is written without waiting for the delayed flush',
        j(last.__settingsUnknown) === j(['flag', 'other']), j(writes));
      fs.rmSync(d, { recursive: true, force: true });
    }

    // C-settings-lost-survives-add: when the marker cannot be written, the keys stay unknown for the session, also after the
    // plugin is added again (a reload), until saved.
    {
      const d = fs.mkdtempSync(path.join(os.tmpdir(), 'contrib-m1-'));
      fs.mkdirSync(path.dirname(fileIn(d)), { recursive: true });
      fs.writeFileSync(fileIn(d), '{not json');
      const st = new PluginStorage(fileIn(d), 1 << 20, { write: () => { throw Object.assign(new Error('disk'), { code: 'EIO' }); }, setTimer: () => 0, clearTimer: () => {} });
      const cap = captureWarn();
      let g1: Record<string, unknown> = {}, g2: Record<string, unknown> = {}, g3: Record<string, unknown> = {}, g4: Record<string, unknown> = {};
      let u3: UnknownSettings | undefined, u4: UnknownSettings | undefined;
      try {
        st.set('x', 1); // the load quarantines the file
        st.flush();     // the write fails: the store refuses changes, so the marker write will fail
        const c = new Contributions({ storage: () => st, validate: async () => ({ ok: true }) });
        c.add(mf);
        await c.ready(mf.id);
        g1 = c.getSettings(mf.id);
        c.add(mf);
        await c.ready(mf.id);
        g2 = c.getSettings(mf.id);
        c.remove(mf.id); // remove keeps the session's lost keys (fail closed): it also runs on a failed reload or a rollback
        c.add(mf);
        u3 = await c.ready(mf.id);
        g3 = c.getSettings(mf.id);
        c.remove(mf.id);
        c.forgetLost(mf.id); // the uninstall path only (its storage is gone): a reinstall gets its defaults
        c.add(mf);
        u4 = await c.ready(mf.id);
        g4 = c.getSettings(mf.id);
      } finally { cap.restore(); }
      check('C-settings-lost-survives-add: no default before or after the re-add',
        !has(g1, 'flag') && !has(g1, 'other') && !has(g2, 'flag') && !has(g2, 'other'), `${j(g1)} ${j(g2)}`);
      check('C-settings-lost-kept-on-remove: remove and add keep the session-only lost keys',
        !has(g3, 'flag') && !has(g3, 'other') && u3 !== undefined && u3.keys.includes('flag') && u3.keys.includes('other'), `${j(g3)} ${j(u3)}`);
      check('C-settings-lost-forgotten-on-uninstall: after forgetLost and add, the schema defaults are served and nothing is unknown',
        g4.flag === true && g4.other === 5 && u4 !== undefined && u4.keys.length === 0, `${j(g4)} ${j(u4)}`);
      fs.rmSync(d, { recursive: true, force: true });
    }

    // C-settings-busy-then-quarantined: the store is busy at add; a later read finds the file corrupt: the keys read unknown.
    {
      const d = fs.mkdtempSync(path.join(os.tmpdir(), 'contrib-m1-'));
      fs.mkdirSync(path.dirname(fileIn(d)), { recursive: true });
      fs.writeFileSync(fileIn(d), '{not json');
      let locked = true, sclock = 0;
      const read = {
        win32: true, sleep: () => {},
        readFileSync: (file: string, enc: 'utf8') => { if (locked) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return fs.readFileSync(file, enc); },
      };
      const st = new PluginStorage(fileIn(d), 1 << 20, { read, now: () => sclock, write: () => {}, setTimer: () => 0, clearTimer: () => {} });
      const cap = captureWarn();
      let u: unknown, g: Record<string, unknown> = {};
      try {
        const c = new Contributions({ storage: () => st, validate: async () => ({ ok: true }) });
        c.add(mf);
        await c.ready(mf.id);
        locked = false; sclock += 1001;
        u = await c.ready(mf.id);
        g = c.getSettings(mf.id);
      } finally { cap.restore(); }
      check('C-settings-busy-then-quarantined: no default, both keys unknown', !has(g, 'flag') && !has(g, 'other') && keysOf(u) === j(['flag', 'other']), `${j(g)} ${keysOf(u)}`);
      fs.rmSync(d, { recursive: true, force: true });
    }

    // C-settings-quarantine: a corrupt storage.json starts empty; every declared key is unknown, across restarts, until saved.
    {
      const d = fs.mkdtempSync(path.join(os.tmpdir(), 'contrib-m1-'));
      fs.mkdirSync(path.dirname(fileIn(d)), { recursive: true });
      fs.writeFileSync(fileIn(d), '{not json');
      const ok = async (): Promise<ValidationResult> => ({ ok: true });
      const boot = () => { const st = freshStorage(d); const c = new Contributions({ storage: () => st, validate: ok }); c.add(mf); return { st, c }; };
      const a = boot();
      const ua: unknown = await a.c.ready(mf.id);
      const ga = a.c.getSettings(mf.id);
      check('C-settings-quarantine: after a lost file no declared key is served as its default',
        !has(ga, 'flag') && !has(ga, 'other') && keysOf(ua) === j(['flag', 'other']), `${j(ga)} ${keysOf(ua)}`);
      a.st.flush();
      const b = boot();
      const ub: unknown = await b.c.ready(mf.id);
      const gb = b.c.getSettings(mf.id);
      check('C-settings-quarantine: a restart (fresh storage and Contributions) still serves no default',
        !has(gb, 'flag') && !has(gb, 'other') && keysOf(ub) === j(['flag', 'other']), `${j(gb)} ${keysOf(ub)}`);
      const r1 = await b.c.setSettings(mf.id, { flag: false });
      const gb2 = b.c.getSettings(mf.id);
      check('C-settings-quarantine: a saved key is served, the unsaved one stays unknown',
        Object.keys(r1.errors).length === 0 && gb2.flag === false && !has(gb2, 'other') && j(b.st.getInternal('__settingsUnknown')) === j(['other']), `${j(gb2)} ${j(b.st.getInternal('__settingsUnknown'))}`);
      b.st.flush();
      const c3 = boot();
      await c3.c.ready(mf.id);
      check('C-settings-quarantine: after a restart the saved key keeps its value', c3.c.getSettings(mf.id).flag === false && !has(c3.c.getSettings(mf.id), 'other'), j(c3.c.getSettings(mf.id)));
      await c3.c.setSetting(mf.id, 'other', 9);
      c3.st.flush();
      const c4 = boot();
      const u4: unknown = await c4.c.ready(mf.id);
      const onDisk = JSON.parse(fs.readFileSync(fileIn(d), 'utf8')) as Record<string, unknown>;
      check('C-settings-quarantine: once every declared key is saved the marker is gone',
        j(c4.c.getSettings(mf.id)) === j({ flag: false, other: 9 }) && keysOf(u4) === '[]' && !has(onDisk, '__settingsUnknown'), `${j(c4.c.getSettings(mf.id))} ${j(onDisk)}`);
      fs.rmSync(d, { recursive: true, force: true });
    }

    // C-settings-defaults-kept: a fresh install (no storage.json) is not a lost file: defaults are served.
    {
      const d = fs.mkdtempSync(path.join(os.tmpdir(), 'contrib-m1-'));
      const st = freshStorage(d);
      const c = new Contributions({ storage: () => st, validate: async () => ({ ok: true }) });
      c.add(mf);
      const u: unknown = await c.ready(mf.id);
      st.flush();
      check('C-settings-defaults-kept: a plugin whose settings were never stored gets its defaults',
        j(c.getSettings(mf.id)) === j({ flag: true, other: 5 }) && keysOf(u) === '[]' && !fs.existsSync(fileIn(d)), `${j(c.getSettings(mf.id))} ${keysOf(u)}`);
      fs.rmSync(d, { recursive: true, force: true });
    }
  }

  // tile
  {
    const at = Date.UTC(2026, 9, 18, 12, 0, 0);
    const { c } = mk(undefined, () => at);
    check('C-tile-empty', c.tile(m1.id) === undefined);
    c.setSummary(m1.id, { title: 'Hostiles', lines: ['3 in Jita'], severity: 'attention' });
    check('C-tile', j(c.tile(m1.id)) === j({ title: 'Hostiles', lines: ['3 in Jita'], severity: 'attention', asOf: '2026-10-18T12:00:00.000Z' }), j(c.tile(m1.id)));
    check('C-tile-severity', await codeOf(() => c.setSummary(m1.id, { lines: ['x'], severity: 'panic' })) === 'bad_params' &&
      await codeOf(() => c.setSummary(m1.id, { lines: ['x'], severity: 'warn' })) === 'bad_params');
    check('C-tile-lines', await codeOf(() => c.setSummary(m1.id, { lines: ['1', '2', '3', '4'] })) === 'bad_params' &&
      await codeOf(() => c.setSummary(m1.id, { lines: ['x'.repeat(61)] })) === 'ok');
    check('C-tile-newline', await codeOf(() => c.setSummary(m1.id, { lines: ['a\nb'] })) === 'bad_params');
    check('C-tile-unknown-plugin', await codeOf(() => c.setSummary('dev.test.none', { lines: ['x'] })) === 'not_found');
    check('C-tile-context-cap', await codeOf(() => c.setContext(m1.id, 'x'.repeat(31))) === 'bad_params' && await codeOf(() => c.setContext(m1.id, 'a‮b')) === 'bad_params' &&
      await codeOf(() => c.setContext(m1.id, 'x'.repeat(30))) === 'ok' && c.tile(m1.id)?.context === 'x'.repeat(30));
    // Context changes: unchanged text is a no-op, a change inside the 2 s window waits and the newest wins
    let ctxEvents = 0;
    c.onContext(() => { ctxEvents++; });
    c.setContext(m1.id, 'x'.repeat(30));
    c.setContext(m1.id, 'p');
    c.setContext(m1.id, 'q');
    check('C-tile-context-throttle', ctxEvents === 0 && c.tile(m1.id)?.context === 'x'.repeat(30));
    await new Promise(r => setTimeout(r, 2200));
    check('C-tile-context-newest-wins', ctxEvents === 1 && c.tile(m1.id)?.context === 'q');
    check('C-tile-isolated', c.tile(m2.id) === undefined);
  }

  // The time of a plugin's last `alert` summary REQUEST (the host guard's suppress rule). Recorded at the call, after validation,
  // whatever the TileStore's throttle does with it; normal and attention record nothing; a dropped plugin state starts clean.
  {
    let t = Date.UTC(2026, 11, 12, 12, 0, 0);
    const c = new Contributions({ storage: m => storageFor(dir, m, emptyGranted()), tiles: new TileStore('', { now: () => t }), now: () => t });
    c.add(m1); c.add(m2);
    check('C-alert-none', c.lastAlertRequestAt(m1.id) === undefined && c.lastAlertRequestAt('dev.test.none') === undefined);
    c.setSummary(m1.id, { lines: ['ok'], severity: 'normal' });
    c.setSummary(m1.id, { lines: ['hmm'], severity: 'attention' });
    check('C-alert-normal-attention-record-nothing', c.lastAlertRequestAt(m1.id) === undefined);
    t += 100;
    c.setSummary(m1.id, { title: 'Boot failed', lines: ['x'], severity: 'alert' }); // inside the 2 s window of the normal one: throttled
    check('C-alert-recorded-while-throttled', c.lastAlertRequestAt(m1.id) === t && c.tile(m1.id)?.severity === 'normal', `${c.lastAlertRequestAt(m1.id)} ${c.tile(m1.id)?.severity}`);
    const at = t;
    t += 100;
    const bad = await codeOf(() => c.setSummary(m1.id, { lines: ['1', '2', '3', '4'], severity: 'alert' }));
    check('C-alert-bad-params-records-nothing', bad === 'bad_params' && c.lastAlertRequestAt(m1.id) === at, `${bad} ${c.lastAlertRequestAt(m1.id)}`);
    t += 100;
    c.setSummary(m1.id, { lines: ['fine'], severity: 'normal' });
    check('C-alert-normal-keeps-the-last-alert', c.lastAlertRequestAt(m1.id) === at);
    check('C-alert-isolated', c.lastAlertRequestAt(m2.id) === undefined);
    c.forgetAlertRequest(m1.id);
    check('C-alert-forget', c.lastAlertRequestAt(m1.id) === undefined);
    c.setSummary(m1.id, { lines: ['x'], severity: 'alert' });
    c.remove(m1.id);
    check('C-alert-remove-drops', c.lastAlertRequestAt(m1.id) === undefined);
    c.add(m1);
    check('C-alert-reinstall-clean', c.lastAlertRequestAt(m1.id) === undefined);
    c.setSummary(m2.id, { lines: ['x'], severity: 'alert' });
    c.add(m2); // a reload resets the plugin's state
    check('C-alert-add-resets', c.lastAlertRequestAt(m2.id) === undefined);
  }

  // Only a MOVE INTO alert records the time. A plugin already in alert that re-sends a changed alert text (Intel) keeps the first
  // time, so a later host-guard miss still gets its notice. The previous requested severity starts fresh each run (forgetAlertRequest, remove, add).
  {
    let t = Date.UTC(2026, 11, 12, 13, 0, 0);
    const c = new Contributions({ storage: m => storageFor(dir, m, emptyGranted()), tiles: new TileStore('', { now: () => t }), now: () => t });
    c.add(m1);
    c.setSummary(m1.id, { lines: ['alarm 3j'], severity: 'alert' });
    const first = t;
    t += 3000;
    c.setSummary(m1.id, { lines: ['alarm 2j'], severity: 'alert' });
    check('C-alert-move-only: alert then a changed alert keeps the first time', c.lastAlertRequestAt(m1.id) === first, `${c.lastAlertRequestAt(m1.id)} vs ${first}`);
    t += 3000;
    c.setSummary(m1.id, { lines: ['clear'], severity: 'normal' });
    t += 3000;
    c.setSummary(m1.id, { lines: ['alarm 1j'], severity: 'alert' });
    check('C-alert-move-only: alert -> normal -> alert records the new time', c.lastAlertRequestAt(m1.id) === t, `${c.lastAlertRequestAt(m1.id)} vs ${t}`);
    t += 3000;
    c.setSummary(m1.id, { lines: ['clear'] });
    t += 3000;
    c.setSummary(m1.id, { lines: ['alarm 0j'], severity: 'alert' });
    check('C-alert-move-only: an omitted severity counts as normal (alert -> omitted -> alert records)', c.lastAlertRequestAt(m1.id) === t, `${c.lastAlertRequestAt(m1.id)} vs ${t}`);
    const lastAt = t;
    t += 3000;
    c.setSummary(m1.id, { lines: ['clear'], severity: 'normal' });
    t += 3000;
    const bad = await codeOf(() => c.setSummary(m1.id, { lines: ['1', '2', '3', '4'], severity: 'alert' }));
    check('C-alert-move-only: a bad_params alert after normal records nothing', bad === 'bad_params' && c.lastAlertRequestAt(m1.id) === lastAt, `${bad} ${c.lastAlertRequestAt(m1.id)}`);
    t += 3000;
    c.setSummary(m1.id, { lines: ['alarm'], severity: 'alert' });
    check('C-alert-move-only: the next valid alert after a bad_params one still records', c.lastAlertRequestAt(m1.id) === t, `${c.lastAlertRequestAt(m1.id)} vs ${t}`);
    c.forgetAlertRequest(m1.id);
    t += 3000;
    c.setSummary(m1.id, { lines: ['alarm again'], severity: 'alert' });
    check('C-alert-move-only: after forgetAlertRequest the first alert records, even after an alert (fresh run)', c.lastAlertRequestAt(m1.id) === t, `${c.lastAlertRequestAt(m1.id)} vs ${t}`);
    t += 3000;
    c.add(m1); // a reload: fresh state, though the TileStore still holds the alert
    c.setSummary(m1.id, { lines: ['boot failed'], severity: 'alert' });
    check('C-alert-move-only: after a reload the first alert records (not seeded from the stored tile)', c.lastAlertRequestAt(m1.id) === t, `${c.lastAlertRequestAt(m1.id)} vs ${t}`);
  }

  // The host methods: picked fields, own commands only, errors are coded
  {
    const fresh = new PluginStorage(path.join(dir, 'fresh.json'), 1 << 20, { write: () => {}, setTimer: () => 0, clearTimer: () => {} });
    const { c, sent } = mk(() => fresh);
    const d = new Dispatcher();
    registerCoreMethods(d, { testBuild: false, onReport: () => {}, cynodEvents: new EventEmitter(), userData: dir, contributions: c, services: noServices() });
    let n = 0;
    const ctx = (m: ManifestV1): CallCtx => ({ manifest: m, granted: emptyGranted(), cynod: new FakeCynod(), emit: () => {} });
    const call = (m: ManifestV1, method: string, params?: unknown): Promise<Reply> => d.dispatch(ctx(m), { id: ++n, method, params });
    check('C-exec-foreign', (await call(m1, 'commands.execute', { id: 'other' })).error?.code === 'not_found');
    check('C-exec-own', (await call(m1, 'commands.execute', { id: 'ping' })).result === true && sent.length === 1);
    check('C-method-settings-get', j((await call(m1, 'settings.get')).result) === j({ interval: 30 }));
    check('C-method-status', (await call(m1, 'status.set', { id: 'main', text: 'hi', extra: 1 })).result === true && j(c.status(m1.id)) === j({ main: { text: 'hi' } }));
    check('C-method-status-badtypes', (await call(m1, 'status.set', { id: 'main', text: 5 })).error?.code === 'bad_params' &&
      (await call(m1, 'status.set', 'x')).error?.code === 'bad_params' && (await call(m1, 'status.set', { id: 'main', text: 'a', tooltip: {} })).error?.code === 'bad_params');
    check('C-method-tile', (await call(m1, 'tile.setSummary', { title: 'a', lines: ['b'], severity: 'normal', extra: 1 })).result === true && (await call(m1, 'tile.setContext', { text: 'ctx' })).result === true &&
      c.tile(m1.id)?.context === 'ctx');
    check('C-method-too-long', /too long/.test((await call(m1, 'tile.setContext', { text: 'x'.repeat(2000) })).error?.message ?? ''));
    check('C-method-tile-bad', (await call(m1, 'tile.setSummary', { lines: ['a'], severity: 'x' })).error?.code === 'bad_params' &&
      (await call(m1, 'tile.setSummary', { lines: ['1', '2', '3', '4'] })).error?.code === 'bad_params' && (await call(m1, 'tile.setSummary', { lines: [5] })).error?.code === 'bad_params' &&
      (await call(m1, 'tile.setSummary', { text: 'old shape' })).result === true, 'old fields are ignored');
    // A plugin cannot write settings: there is no such method.
    check('C-method-no-settings-set', (await call(m1, 'settings.set', { key: 'interval', value: 1 })).error?.code === 'not_permitted');
  }

  // The validator worker
  {
    const ok1 = await validate('dev.test.v', 's1', { type: 'integer' }, 5);
    const bad = await validate('dev.test.v', 's1', { type: 'integer' }, 'x');
    check('V-validate', ok1.ok && !bad.ok && bad.code === 'bad_params' && /integer/.test(bad.message), j(bad));
    // The schema of a key is compiled once: a changed schema under the same key is the caller's bug, a new key is a new schema.
    const s2 = await validate('dev.test.v', 's2', { type: 'string' }, 'x');
    check('V-key-per-schema', s2.ok);
    // Quadratic work: uniqueItems over thousands of objects. The budget stops it and the worker is replaced.
    const heavy = { type: 'array', uniqueItems: true };
    const items = Array.from({ length: 6000 }, (_, i) => ({ a: i, b: [i, i + 1], c: { d: i } }));
    const t0 = performance.now();
    const slow = await validate('dev.test.v', 'heavy', heavy, items);
    const took = performance.now() - t0;
    check('V-timeout', !slow.ok && slow.code === 'too_large' && slow.message === 'validation took too long' && took < WALL_MS + 4 * BUDGET_MS, `${j(slow)} ${Math.round(took)} ms`);
    const after = await validate('dev.test.v2', 's1', { type: 'integer' }, 7);
    check('V-worker-recreated', after.ok);
    // The timeout opened a breaker for that plugin: its next validations fail at once, others are untouched, and it closes after 5 s.
    // The strikes and the breaker run on the monotonic clock: a system clock that is set forward changes nothing.
    {
      const wallClock = Date.now;
      let ahead = 0;
      const file = require.resolve('./validator');
      const loaded = require.cache[file];
      const jumped: ValidationResult[] = [];
      try {
        Date.now = () => wallClock() + ahead;
        delete require.cache[file]; // a copy of its own, loaded while the system clock can be moved, with the clock the app uses
        const own = require('./validator') as typeof import('./validator');
        const one = () => own.validate('dev.test.clock', 's1', { type: 'integer' }, 7);
        own.starveNextCheck(); jumped.push(await one());
        ahead += 10 * STRIKE_MS;
        own.starveNextCheck(); jumped.push(await one());
        ahead += 10 * STRIKE_MS;
        jumped.push(await one());
        await own.stopValidator();
      } finally { Date.now = wallClock; require.cache[file] = loaded; }
      const seen = jumped.map(r => (r.ok ? 'ok' : r.reason)).join();
      check('V-clock: a jump of the system clock neither forgets a strike nor closes a breaker', seen === 'starved,starved,breaker', seen);
    }
    await validatorMemory();
    let now = 1_000_000;
    setValidatorClock(() => now);
    resetValidatorBreakers();
    await validate('dev.test.brk', 'heavy', heavy, items); // burns its budget: the breaker opens at `now`
    // Beside a loaded machine that call can end as `starved` instead, which needs a second one (V-starved below); once the breaker is open this call never reaches the worker.
    await validate('dev.test.brk', 'heavy', heavy, items);
    const tb = performance.now();
    const fast = await validate('dev.test.brk', 's1', { type: 'integer' }, 7);
    const fastMs = performance.now() - tb; // only the breaker's answer is timed: the other plugin's call below may have to start a worker
    const other = await validate('dev.test.other', 's1', { type: 'integer' }, 7);
    check('V-breaker', !fast.ok && fast.code === 'too_large' && fast.message === 'validation suspended after a timeout' && fastMs < BUDGET_MS && other.ok, `${j(fast)} ${Math.round(fastMs)} ms ${j(other)}`);
    now += BREAKER_MS - 1;
    const still = await validate('dev.test.brk', 's1', { type: 'integer' }, 7);
    now += 2;
    const healed = await validate('dev.test.brk', 's1', { type: 'integer' }, 7);
    check('V-breaker-closes', !still.ok && healed.ok, `${j(still)} ${j(healed)}`);
    resetValidatorBreakers();
    // The judgement of a check that is still running. The processor time the check itself used decides; the wall clock alone never blames a plugin at once.
    check('V-judge: a check that used its processor time is burned, one that only waited goes on until the wall limit and is then starved, one that cannot be measured has the wall limit',
      judge(BUDGET_MS, BUDGET_MS) === 'burned' && judge(BUDGET_MS - 1, BUDGET_MS * 3) === null && judge(0, WALL_MS) === 'starved' && judge(null, BUDGET_MS) === null && judge(null, WALL_MS) === 'starved'
        && judge(BUDGET_MS, WALL_MS) === 'burned');
    // The host's own thread stands still for longer than the budget while the worker has long answered: the answer counts, and no breaker opens.
    const stalledCall = (key: string): Promise<ValidationResult> => new Promise(done => setImmediate(() => { // from setImmediate the event loop comes to its timers before the worker's answer
      void validate('dev.test.stall', key, { type: 'integer' }, 7).then(done);
      queueMicrotask(() => process.nextTick(() => { const end = performance.now() + WALL_MS + 100; while (performance.now() < end); })); // after every microtask: the call is on its way
    }));
    const warm = await validate('dev.test.stall', 's1', { type: 'integer' }, 7);
    const held = await stalledCall('s1');
    const heldNext = await validate('dev.test.stall', 's1', { type: 'integer' }, 7);
    check('V-host-stall: a host thread that stands still for longer than every limit refuses no answer and opens no breaker', warm.ok && held.ok && heldNext.ok, `${j(held)} ${j(heldNext)}`);
    const heldNew = await stalledCall('s-new');
    check('V-host-stall-schema: the same while the worker waits for the schema of a first check', heldNew.ok, j(heldNew));
    // A starved check is refused, but only a second one inside STRIKE_MS opens the breaker. `starve` makes the next checks of that id end that way.
    resetValidatorBreakers();
    const int = { type: 'integer' };
    const sv = async (starve: boolean): Promise<ValidationResult> => { if (starve) starveNextCheck(); return validate('dev.test.sv', 's1', int, 7); };
    const s1st = await sv(true);
    const sAfter = await sv(false);
    now += STRIKE_MS + 1;
    const sLater = await sv(true); // the first one is forgotten
    const sLaterAfter = await sv(false);
    const sSecond = await sv(true); // the second inside the window
    const sShut = await sv(false);
    now += BREAKER_MS + 1;
    const sHealed = await sv(false);
    const why = (r: ValidationResult) => (r.ok ? 'ok' : r.reason);
    check('V-starved: one check that got no processor time is refused alone; a second inside a minute opens the breaker for 5 s',
      [s1st, sAfter, sLater, sLaterAfter, sSecond, sShut, sHealed].map(why).join() === 'starved,ok,starved,ok,starved,breaker,ok', [s1st, sAfter, sLater, sLaterAfter, sSecond, sShut, sHealed].map(why).join());
    // A worker that ends under a call (out of memory) is a strike too: without it the plugin could repeat that as fast as a worker starts.
    resetValidatorBreakers();
    let latest: Worker | undefined;
    const onWorker = (w: Worker): void => { latest = w; };
    process.on('worker', onWorker);
    try {
      await stopValidator();
      const dies = async (): Promise<ValidationResult> => {
        await validate('dev.test.other', 's1', int, 7); // the worker is up
        const r = validate('dev.test.dies', 'heavy', heavy, items);
        await new Promise(done => setImmediate(done)); // the call is in the worker
        void latest?.terminate();
        return r;
      };
      const died = [await dies(), await validate('dev.test.dies', 's1', int, 7), await dies(), await validate('dev.test.dies', 's1', int, 7), await validate('dev.test.other', 's1', int, 7)].map(why).join();
      check('V-worker-died: a worker that ends under a call is a strike for that plugin; the second inside a minute opens its breaker, another plugin is served', died === 'worker_died,ok,worker_died,breaker,ok', died);
    } finally { process.off('worker', onWorker); }
    // Hostile input is still cut off, by its own processor time, and the reason is a fixed word. ReDoS: a manifest cannot carry a `pattern` (manifest.ts), the validator holds without that rule too.
    resetValidatorBreakers();
    const redos = { type: 'string', pattern: '^(a+)+$' };
    const evil = 'a'.repeat(40) + '!';
    const tr = performance.now();
    const re1 = await validate('dev.test.redos', 'redos', redos, evil);
    const reMs = performance.now() - tr;
    if (why(re1) === 'starved') await validate('dev.test.redos', 'redos', redos, evil); // a loaded machine
    const re2 = await validate('dev.test.redos', 's1', int, 7);
    check('V-hostile-redos: a regular expression that never ends is cut off and opens the breaker', ['check_budget', 'starved'].includes(why(re1) ?? '') && why(re2) === 'breaker' && reMs < WALL_MS + 4 * BUDGET_MS, `${why(re1)} ${why(re2)} ${Math.round(reMs)} ms`);
    // A schema whose compile alone burns: far over what a manifest may hold (128 nodes), as if that rule were gone.
    const wideSchema = { type: 'object', properties: Object.fromEntries(Array.from({ length: 20000 }, (_, i) => [`p${i}`, { type: 'object', properties: { a: { type: 'integer' }, b: { type: 'string' } }, required: ['a'] }])) };
    const tc = performance.now();
    const co1 = await validate('dev.test.compile', 'wide', wideSchema, {});
    const coMs = performance.now() - tc;
    if (why(co1) === 'starved') await validate('dev.test.compile', 'wide', wideSchema, {});
    const co2 = await validate('dev.test.compile', 's1', int, 7);
    check('V-hostile-compile: a schema that burns in its compile is cut off, named apart from the check, and opens the breaker', ['compile_budget', 'starved'].includes(why(co1) ?? '') && why(co2) === 'breaker' && coMs < WALL_MS + 6 * BUDGET_MS, `${why(co1)} ${why(co2)} ${Math.round(coMs)} ms`);
    const calm = await validate('dev.test.other', 's1', int, 7);
    check('V-hostile-others: another plugin is served right after them', calm.ok, j(calm));
    // The reasons carry nothing of the value.
    const secret = await validate('dev.test.v', 'closed', { type: 'object', additionalProperties: { type: 'integer' } }, { 'pilot-name': 'x' });
    check('V-reason: a value that breaks its schema has the reason `schema`', why(secret) === 'schema', j(secret));
    setValidatorClock(() => performance.now());
    resetValidatorBreakers();
    // Fairness: eight slow (about 40 ms, far under the budget, so a loaded machine does not push a call over it) calls of A are waiting; B's one call is served next, before A's 2nd
    // to 8th. First come first served would make B wait for all eight.
    const mk2 = (n: number) => Array.from({ length: n }, (_, i) => ({ a: i, b: [i, i + 1], c: { d: i } }));
    let n = 1500;
    for (let i = 0; i < 3; i++) { // quadratic work: scale n so one call takes about 40 ms on this machine
      const t = performance.now();
      await validate(`dev.test.cal${i}`, 'heavy', heavy, mk2(n));
      n = Math.max(100, Math.round(n * Math.sqrt(40 / Math.max(5, performance.now() - t))));
    }
    const slowItems = mk2(n);
    const done: string[] = [];
    const tag = (who: string, p: Promise<ValidationResult>) => p.then(r => { done.push(who); return r; });
    const hostile = Array.from({ length: 8 }, (_, i) => tag(`A${i + 1}`, validate('dev.test.A', 'heavy', heavy, slowItems)));
    const b = await tag('B', validate('dev.test.B', 's1', { type: 'integer' }, 7));
    const all = await Promise.all(hostile);
    check('V-fair', b.ok && all.every(r => r.ok) && done.indexOf('B') < done.indexOf('A2'), done.join(','));
    // No starvation: X and Y each keep one slow call in flight, one after the other, while A has four cheap calls waiting. A is
    // served after at most one call of each other plugin, however X and Y interleave (a cursor design made A wait without bound).
    // The order calls finish in is checked, not wall time; X and Y stop after a fixed window, so a regression fails the test
    // (A's first call comes too late) and cannot hang it.
    const ts = performance.now();
    await validate('dev.test.slot', 'heavy', heavy, slowItems);
    const slot = performance.now() - ts; // one slow call
    const finished: string[] = [];
    let stop = false;
    let keepFailed = ''; // a timed-out call opens the breaker, which answers at once: stop instead of spinning on it
    const keep = async (id: string, tagName: string) => { while (!stop) { const r = await validate(id, 'heavy', heavy, slowItems); if (!r.ok) { keepFailed = `${tagName}: ${r.message}`; return; } finished.push(tagName); } };
    const xl = keep('dev.test.X', 'X'); const yl = keep('dev.test.Y', 'Y');
    const stopTimer = setTimeout(() => { stop = true; }, Math.max(2000, 10 * slot));
    const aCalls = Array.from({ length: 4 }, () => validate('dev.test.A2', 's1', { type: 'integer' }, 1).then(r => { finished.push('A'); return r; }));
    const aDone = await Promise.all(aCalls);
    stop = true;
    clearTimeout(stopTimer);
    await Promise.all([xl, yl]);
    const firstA = finished.indexOf('A');
    check('V-no-starve', !keepFailed && aDone.every(r => r.ok) && firstA >= 0 && firstA <= 3, `${keepFailed} slot ${Math.round(slot)} ms, first A at ${firstA}, finish order ${finished.slice(0, 40).join('')}`);
    resetValidatorBreakers();
    // Global cap: 64 calls wait at most, whoever sends them (9 plugins x 8 calls = 72).
    const wide = await Promise.all(Array.from({ length: 72 }, (_, i) => validate(`dev.test.g${i % 9}`, 's', { type: 'integer' }, 1)));
    check('V-global-cap', wide.filter(r => !r.ok && r.code === 'rate_limited').length === 8 && wide.filter(r => r.ok).length === 64, `${wide.filter(r => r.ok).length} ok`);
    // Pre-cap: a value over maxBytes is refused before it is sent to the worker.
    const huge = { text: 'x'.repeat(300 * 1024) };
    const tp = performance.now();
    const refusedBig = await validate('dev.test.pre', 's', { type: 'object' }, huge, 262144);
    const refusedMs = performance.now() - tp; // only the refusal is timed: the call below needs a worker round trip
    const okBig = await validate('dev.test.pre', 's', { type: 'object' }, huge);
    check('V-precap', !refusedBig.ok && refusedBig.code === 'too_large' && /larger than 262144/.test(refusedBig.message) && okBig.ok && refusedMs < BUDGET_MS, `${j(refusedBig)} ${j(okBig)}`);
    const cyc: Record<string, unknown> = {}; cyc.self = cyc;
    const cannot = await validate('dev.test.pre', 's', {}, cyc);
    check('V-unserialisable', !cannot.ok && cannot.code === 'bad_params', j(cannot));
    // One plugin cannot fill the queue.
    const many = await Promise.all(Array.from({ length: 20 }, () => validate('dev.test.flood', 's', { type: 'integer' }, 1)));
    check('V-per-plugin-pending-cap', many.some(r => !r.ok && r.code === 'rate_limited') && many.filter(r => r.ok).length >= 1);
    // Through Contributions: the timeout is `too_large`, the old value stays.
    const { c } = mk();
    const heavyM = manifest('dev.test.heavy', { contributes: { settings: { type: 'object', properties: { list: { type: 'array', uniqueItems: true } } } } });
    c.add(heavyM);
    const e = await (async () => { try { await c.setSetting(heavyM.id, 'list', items); return null; } catch (x) { return x as Error & { code: string }; } })();
    check('C-settings-timeout', e?.code === 'too_large' && e.message === 'validation took too long' && j(c.getSettings(heavyM.id)) === '{}', `${e?.code} ${e?.message}`);
    await stopValidator();
  }

  // Permission wipe: the status items and the tile context of a plugin are cleared and the top bar / header are told; another plugin is left alone
  {
    const { c } = mk();
    await codeOf(() => c.setStatus(m1.id, { id: 'main', text: 'Kara docked' }));
    await codeOf(() => c.setStatus(m2.id, { id: 'main', text: 'other' }));
    c.setContext(m1.id, 'Kara docked');
    const heard: string[] = [];
    c.onStatus(id => heard.push(`s:${id}`));
    c.onContext(id => heard.push(`c:${id}`));
    c.clearTexts(m1.id);
    check('C-clearTexts', j(c.status(m1.id)) === '{}' && j(c.status(m2.id)) !== '{}' && c.tile(m1.id)?.context === undefined && heard.join() === `s:${m1.id},c:${m1.id}`, heard.join());
    c.clearTexts(m1.id);
    check('C-clearTexts-twice-silent', heard.length === 2);
  }

  fs.rmSync(dir, { recursive: true, force: true });
  suite.end();
  process.exit();
}

// An escaped error must name itself in the output (a bare stack trace leaves no FAIL line to find).
process.on('unhandledRejection', e => { console.log(`FAIL unhandled rejection: ${inspect(e)}`); console.log('SELFTEST FAILED contributions (unhandled)'); process.exit(1); });
void main();
