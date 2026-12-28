// Node-only self-test of PluginPrefs (order, corrupt file, busy file, persistence): node dist/selftest-prefs.js
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { PluginPrefs } from './pluginprefs';
import { selftest } from './selfcheck';

const suite = selftest('prefs');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prefs-'));
let n = 0;
const file = (): string => path.join(dir, `p${n++}.json`);
const quiet = <T>(fn: () => T): T => { const w = console.warn; console.warn = () => {}; try { return fn(); } finally { console.warn = w; } };

{ // PP-order
  const p = new PluginPrefs(file());
  p.setOrder(['b', 'a', 'b']);
  check('PP-order', p.order().join() === 'b,a', p.order().join());
  p.setOrder(['a', '', 5 as unknown as string]);
  check('PP-order-junk', p.order().join() === 'a', p.order().join());
}
{ // PP-persist
  const f = file();
  const p = new PluginPrefs(f);
  let changes = 0;
  p.onChange(() => changes++);
  p.setDisabled('x.y.z', true); p.setDisabled('x.y.z', true); p.setMuted('x.y.z', true); p.setOrder(['x.y.z', 'a.b.c']);
  const q = new PluginPrefs(f);
  check('PP-persist', q.isDisabled('x.y.z') && q.isMuted('x.y.z') && q.order().join() === 'x.y.z,a.b.c' && changes === 3, `changes ${changes}`);
  q.forget('x.y.z');
  const r = new PluginPrefs(f);
  check('PP-forget', !r.isDisabled('x.y.z') && !r.isMuted('x.y.z') && r.order().join() === 'a.b.c');
  const c0 = changes, mtime = fs.statSync(f).mtimeMs;
  p.setMuted('x.y.z', true); p.setOrder(p.order()); p.setDisabled('nobody.here.x', false);
  check('PP-no-op-no-event', changes === c0 && fs.statSync(f).mtimeMs === mtime, `${changes} vs ${c0}`);
}
{ // PP-corrupt
  const f = file();
  fs.writeFileSync(f, '{not json');
  const p = quiet(() => new PluginPrefs(f));
  const moved = fs.readdirSync(dir).some(x => x.startsWith(path.basename(f) + '.corrupt-'));
  check('PP-corrupt', moved && !fs.existsSync(f) && !p.isDisabled('a') && p.order().length === 0 && !p.readOnly);
  const g = file();
  fs.writeFileSync(g, JSON.stringify({ version: 2, disabled: [] }));
  const q = quiet(() => new PluginPrefs(g));
  check('PP-wrong-shape', !fs.existsSync(g) && q.order().length === 0);
}
{ // PP-busy: the file stays untouched, the session's changes live in memory and are replayed once the file can be read
  const f = file();
  fs.writeFileSync(f, JSON.stringify({ version: 1, disabled: ['keep.me.x'], order: [], muted: [] }));
  const before = fs.readFileSync(f, 'utf8');
  let busy = true;
  const io = { win32: true, sleep: () => {}, readFileSync: (file: string, enc: 'utf8'): string => {
    if (busy) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
    return fs.readFileSync(file, enc);
  } };
  const p = quiet(() => new PluginPrefs(f, io));
  p.setDisabled('new.one.x', true);
  check('PP-busy', p.readOnly && p.isDisabled('new.one.x') && fs.readFileSync(f, 'utf8') === before && !fs.readdirSync(dir).some(x => x.includes('.corrupt-') && x.startsWith(path.basename(f))));
  p.flush();
  check('PP-busy-flush-still-busy', p.readOnly && fs.readFileSync(f, 'utf8') === before);
  busy = false;
  p.flush();
  const q = new PluginPrefs(f);
  check('PP-busy-replayed', !p.readOnly && q.isDisabled('keep.me.x') && q.isDisabled('new.one.x'));
}

{ // PP-rail: the plugin rail is wide (names shown) or narrow; the default is narrow
  const f = file();
  const p = new PluginPrefs(f);
  let changes = 0;
  p.onChange(() => changes++);
  check('PP-rail-default: a new profile starts closed', p.railOpen() === false);
  p.setRailOpen(true);
  check('PP-rail-persist: open survives a reload', p.railOpen() === true && new PluginPrefs(f).railOpen() === true);
  const mtime = fs.statSync(f, { throwIfNoEntry: false })?.mtimeMs;
  p.setRailOpen(true);
  check('PP-rail-no-op: the same choice again writes nothing and tells nobody', changes === 1 && mtime !== undefined && fs.statSync(f).mtimeMs === mtime, `changes ${changes}`);
  p.setOrder(['a.b.c']); p.setDisabled('x.y.z', true); p.forget('x.y.z');
  const q = new PluginPrefs(f);
  check('PP-rail-kept: the other choices leave it alone', q.railOpen() === true && q.order().join() === 'a.b.c');
  q.setRailOpen(false);
  const r = new PluginPrefs(f);
  check('PP-rail-close: closed survives a reload, and the order stays', p.railOpen() === true && r.railOpen() === false && r.order().join() === 'a.b.c');
}
{ // PP-rail-file: a file of an older version has no `railOpen`; a hand-edited one may hold anything. Both read closed and lose nothing else.
  const read = (extra: object): { open: boolean; rest: boolean } => {
    const f = file();
    fs.writeFileSync(f, JSON.stringify({ version: 1, disabled: ['x.y.z'], order: ['a.b.c'], muted: [], ...extra }));
    const p = quiet(() => new PluginPrefs(f));
    return { open: p.railOpen(), rest: p.isDisabled('x.y.z') && p.order().join() === 'a.b.c' };
  };
  const old = read({}), on = read({ railOpen: true });
  check('PP-rail-old-file: a file without the key reads closed', old.open === false && old.rest);
  check('PP-rail-file-true: true in the file reads open', on.open === true && on.rest);
  const odd = ['true', 1, null, [], {}].map(v => read({ railOpen: v }));
  check('PP-rail-non-boolean: a value that is no boolean reads closed and keeps the rest', odd.every(o => o.open === false && o.rest), JSON.stringify(odd));
}
{ // PP-rail-busy: a choice made while the file is locked is replayed once it can be read; a file that is gone by then starts from the defaults
  const locked = (f: string) => {
    const st = { busy: true };
    const io = { win32: true, sleep: () => {}, readFileSync: (file: string, enc: 'utf8'): string => {
      if (st.busy) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
      return fs.readFileSync(file, enc);
    } };
    return { p: quiet(() => new PluginPrefs(f, io)), st };
  };
  const f = file();
  fs.writeFileSync(f, JSON.stringify({ version: 1, disabled: ['keep.me.x'], order: [], muted: [] }));
  const before = fs.readFileSync(f, 'utf8');
  const a = locked(f);
  a.p.setRailOpen(true);
  check('PP-rail-busy: in memory only while the file is busy', a.p.readOnly && a.p.railOpen() === true && fs.readFileSync(f, 'utf8') === before);
  a.st.busy = false;
  a.p.flush();
  const q = new PluginPrefs(f);
  check('PP-rail-busy-replayed: written on top of the file', !a.p.readOnly && q.railOpen() === true && q.isDisabled('keep.me.x'));
  const b = locked(f);
  b.p.setOrder(['a.b.c']);
  b.st.busy = false;
  b.p.flush();
  check('PP-rail-busy-file-wins: a stored open rail survives another replayed change', b.p.railOpen() === true && new PluginPrefs(f).railOpen() === true);
  const g = file();
  fs.writeFileSync(g, before);
  const c = locked(g);
  c.p.setOrder(['a.b.c']);
  c.st.busy = false;
  fs.rmSync(g);
  c.p.flush();
  check('PP-rail-reset-default: with the file gone the reset holds closed', c.p.railOpen() === false && (JSON.parse(fs.readFileSync(g, 'utf8')) as { railOpen?: unknown }).railOpen === false);
}

fs.rmSync(dir, { recursive: true, force: true });
suite.end();
