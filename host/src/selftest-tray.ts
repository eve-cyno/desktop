// Node-only self-test of tray mode's pure rules (no Electron): node dist/selftest-tray.js
import fs from 'node:fs';
import path from 'node:path';
import { IDLE_MS, IdleTracker } from './idle';
import { OS_DEFAULTS } from './ossettings';
import { handleMainClosed, mainClosedAction, makeQuit, trayTooltip } from './tray';
import { selftest } from './selfcheck';

const suite = selftest('tray');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const s = (closeToTray: boolean) => ({ ...OS_DEFAULTS, closeToTray });

// TR-tooltip: the product's icon says EVE-Cyno, a test build's EVE-Cyno Test, and the tray hands Electron exactly that text.
check('TR-tooltip', trayTooltip(false) === 'EVE-Cyno' && trayTooltip(true) === 'EVE-Cyno Test', `${trayTooltip(false)} | ${trayTooltip(true)}`);
{
  const src = fs.readFileSync(path.resolve(__dirname, '../src/tray.ts'), 'utf8').replace(/\/\/.*$/gm, '');
  const sets = src.match(/setToolTip\([^)]*\)/g) ?? [];
  check('TR-tooltip-wired', sets.join() === 'setToolTip(this.tooltip)' && /this\.tooltip = trayTooltip\(TEST_BUILD\);/.test(src), sets.join());
}
check('TR-close-tray', mainClosedAction(s(true), false) === 'tray' && mainClosedAction(s(false), false) === 'quit' && mainClosedAction(s(true), true) === 'quit');
{
  let quits = 0;
  const a = handleMainClosed(s(false), false, () => { quits++; });
  check('TR-close-handler quit', a === 'quit' && quits === 1);
  const b = handleMainClosed(s(true), false, () => { quits++; });
  check('TR-close-handler tray', b === 'tray' && quits === 1);
  handleMainClosed(s(true), true, () => { quits++; });
  check('TR-close-handler quitting', quits === 2);
}
{
  const calls: string[] = [];
  let quit!: () => void;
  quit = makeQuit({
    onQuit: () => calls.push('onQuit'), stopCynod: () => calls.push('stop'), destroyTray: () => calls.push('tray'), flush: () => calls.push('flush'),
    exit: c => { calls.push(`exit${c}`); quit(); /* app.exit() emits `closed`, whose handler quits again */ },
  });
  quit(); quit();
  check('TR-quit-once', calls.join() === 'onQuit,stop,tray,flush,exit0', calls.join());
}
{
  let t = 0;
  const tr = new IdleTracker(() => t);
  const none = () => false;
  check('I-idle-ms', IDLE_MS === 1_800_000);
  tr.touch('a');
  t = IDLE_MS;
  check('I-idle', tr.idle(['a'], none).join() === 'a', 'never touched since ready at 0, checked at 30 min');
  check('I-idle held', tr.idle(['a'], id => id === 'a').length === 0);
  t = IDLE_MS - 1;
  check('I-idle just before', tr.idle(['a'], none).length === 0);
  tr.touch('b'); // touched at 29 min 59.999 s
  t = IDLE_MS + 10;
  check('I-idle touched later', tr.idle(['a', 'b'], none).join() === 'a');
  tr.touch('a');
  tr.forget('a');
  check('I-idle forgotten or unknown is not idle', tr.idle(['a', 'zzz'], none).length === 0);
}
suite.end();
