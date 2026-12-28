// Node-only self-test of the exit wiring (no Electron): node dist/selftest-exitflush.js
import { EventEmitter } from 'node:events';
import { wireFlushOnExit } from './exitflush';
import { selftest } from './selfcheck';

const suite = selftest('exitflush');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

const run = (event: 'before-quit' | 'shutdown' | 'session-end'): number => {
  const app = new EventEmitter();
  const power = new EventEmitter();
  const wins: EventEmitter[] = [new EventEmitter()];
  let n = 0;
  wireFlushOnExit(app, power, () => wins, () => { n++; });
  wins.push(new EventEmitter());
  app.emit('web-contents-created'); app.emit('browser-window-created'); // announced twice: still attached once
  if (event === 'before-quit') app.emit(event);
  else if (event === 'shutdown') power.emit(event);
  else for (const w of wins) w.emit(event);
  return n;
};

check('X-before-quit', run('before-quit') === 1);
check('X-shutdown', run('shutdown') === 1);
check('X-session-end-two-windows', run('session-end') === 2); // one flush per window event, none doubled by repeated announcements
check('X-window-from-event-arg', (() => {
  const app = new EventEmitter(); const w = new EventEmitter(); let n = 0;
  wireFlushOnExit(app, new EventEmitter(), () => [], () => { n++; });
  app.emit('browser-window-created', {}, w); // getWindows does not list it (yet)
  app.emit('browser-window-created', {}, w);
  w.emit('session-end');
  return n === 1;
})());
check('X-session-end-existing-window', (() => {
  const w = new EventEmitter(); let n = 0;
  wireFlushOnExit(new EventEmitter(), new EventEmitter(), () => [w], () => { n++; });
  w.emit('session-end');
  return n === 1;
})());

// The updater hears a session end (powerMonitor shutdown, a window's session-end) before the flush, never a plain quit; a throwing
// listener does not stop the flush.
{
  const ends = (event: 'before-quit' | 'shutdown' | 'session-end', throwing = false): { order: string[] } => {
    const app = new EventEmitter(), power = new EventEmitter(), w = new EventEmitter(), order: string[] = [];
    wireFlushOnExit(app, power, () => [w], () => { order.push('flush'); }, () => { order.push('end'); if (throwing) throw new Error('x'); });
    if (event === 'before-quit') app.emit(event); else if (event === 'shutdown') power.emit(event); else w.emit(event);
    return { order };
  };
  check('X-session-end-tells-updater-first', ends('session-end').order.join() === 'end,flush', ends('session-end').order.join());
  check('X-shutdown-tells-updater-first', ends('shutdown').order.join() === 'end,flush', ends('shutdown').order.join());
  check('X-before-quit-is-no-session-end', ends('before-quit').order.join() === 'flush', ends('before-quit').order.join());
  check('X-throwing-session-listener-still-flushes', ends('session-end', true).order.join() === 'end,flush');
  check('X-no-session-listener-ok', (() => { const w = new EventEmitter(); let n = 0; wireFlushOnExit(new EventEmitter(), new EventEmitter(), () => [w], () => { n++; }); w.emit('session-end'); return n === 1; })());
}

suite.end();
