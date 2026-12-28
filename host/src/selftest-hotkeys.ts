// Node-only self-test of the repeat gate, the chord grammar, the path router, the hotkey service and the DWM struct size (no Electron, any OS):
// node dist/selftest-hotkeys.js
import koffi from 'koffi';
import { accelerator, canonical, keysym, parseChord, portalTrigger, vk, win32Mods } from './chords';
import { GestureCredits } from './gesture';
import { HotkeyService, hotkeyRows } from './hotkeys';
import type { HotkeyBackend, KeypadGrab } from './hotkeys';
import { DedupeRouter, choosePath } from './hotkeyrouter';
import { OS_DEFAULTS } from './ossettings';
import type { OsSettingsData } from './ossettings';
import { createRepeatGate } from './repeatgate';
import { PROPS, PROPS_SIZE } from './win32-types';
import { selftest } from './selfcheck';

const suite = selftest('hotkeys');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

// Deterministic scheduler: wait() registers a timer, advance() fires timers in order and lets the promises settle.
function fakeTime() {
  let t = 0;
  const timers: { at: number; fn: () => void }[] = [];
  const flush = () => new Promise<void>(r => setImmediate(r));
  return {
    now: () => t,
    wait: (ms: number) => new Promise<void>(r => timers.push({ at: t + ms, fn: r })),
    async advance(ms: number) {
      const end = t + ms;
      for (;;) {
        await flush();
        timers.sort((a, b) => a.at - b.at);
        const next = timers[0];
        if (!next || next.at > end) break;
        timers.shift(); t = Math.max(t, next.at); next.fn();
      }
      t = end;
      await flush();
    },
  };
}

type Ev = { pluginId: string; event: string; data: unknown };

/** A fake system: records what the service asks of it and lets a test fire presses. */
function fakeBackend() {
  const b = {
    x11Reg: [] as string[], x11Unreg: [] as string[], cbs: new Map<string, () => void>(), x11Accept: (_a: string) => true, unregThrow: false,
    keyDownImpl: (_ks: number): Promise<boolean> => Promise.resolve(false), keyDowns: [] as number[],
    portalCalls: [] as { id: string; description: string; trigger: string }[][], unbinds: 0, order: [] as string[],
    unbindImpl: (): Promise<void> => Promise.resolve(),
    keypadCalls: [] as KeypadGrab[][],
    keypadImpl: (l: KeypadGrab[]): Promise<{ id: string; ok: boolean; code?: string }[]> => Promise.resolve(l.map(x => ({ id: x.id, ok: true }))),
    keypadHandler: (_id: string) => {},
    portalImpl: (l: { id: string; trigger: string }[]): Promise<{ id: string; trigger: string }[]> => Promise.resolve(l.map(x => ({ id: x.id, trigger: x.trigger }))),
    portalHandler: (_id: string, _p: 'down' | 'up') => {}, restartHandler: () => {},
    winReg: [] as { id: number; mods: number; vk: number }[], winUnreg: [] as number[], winHandler: (_id: number) => {}, winOk: true, winError: undefined as number | undefined, winThrow: false, winUnregThrow: false,
    /** GetAsyncKeyState of the release mode (API 1.29.0); undefined: the read throws (unreadable). */
    winKeyDownImpl: undefined as ((vk: number) => boolean) | undefined, winKeyDowns: [] as number[],
  };
  const be: HotkeyBackend = {
    x11Register: (a, cb) => { b.x11Reg.push(a); if (!b.x11Accept(a)) return false; b.cbs.set(a, cb); return true; },
    x11Unregister: a => { b.x11Unreg.push(a); if (b.unregThrow) throw new Error('boom'); b.cbs.delete(a); },
    keyDown: ks => { b.keyDowns.push(ks); return b.keyDownImpl(ks); },
    portalBind: l => { b.portalCalls.push(l); b.order.push(`bind:${l.length}`); return b.portalImpl(l); },
    portalUnbind: () => { b.unbinds++; b.order.push('unbind'); return b.unbindImpl(); },
    keypadGrabs: l => { b.keypadCalls.push(l); b.order.push(`keypad:${l.length}`); return b.keypadImpl(l); },
    onKeypad: f => { b.keypadHandler = f; },
    onPortal: f => { b.portalHandler = f; },
    onSidecarStarted: f => { b.restartHandler = f; },
    win32Register: (id, mods, k) => { if (b.winThrow) throw new Error('boom'); b.winReg.push({ id, mods, vk: k }); return b.winOk ? { ok: true } : { ok: false, error: b.winError }; },
    win32Unregister: id => { b.winUnreg.push(id); if (b.winUnregThrow) throw new Error('boom'); },
    onWin32: f => { b.winHandler = f; },
    keyDownWin32: k => { b.winKeyDowns.push(k); if (!b.winKeyDownImpl) throw new Error('unreadable'); return b.winKeyDownImpl(k); },
  };
  return { b, be };
}

function rig(o: { platform?: NodeJS.Platform; setting?: OsSettingsData['hotkeyPath']; noMove?: boolean } = {}) {
  let setting = o.setting ?? 'auto';
  const ft = fakeTime();
  const { b, be } = fakeBackend();
  const credits = new GestureCredits(ft.now);
  const moveCredits = new GestureCredits(ft.now); // API 1.29.0: OsServices.moveCredits (windows.setBounds); optional, `noMove` leaves it out
  const logs: string[] = [];
  const epochs = new Map<string, number>(); // the page epochs OsServices.begin keeps
  const begin = (id: string) => { const at = epochs.get(id) ?? 0; return { stale: () => (epochs.get(id) ?? 0) !== at }; };
  const svc = new HotkeyService({
    begin, platform: o.platform ?? 'linux', backend: be, settings: () => ({ ...OS_DEFAULTS, hotkeyPath: setting }), credits, now: ft.now, wait: ft.wait, log: s => logs.push(s),
    ...(o.noMove ? {} : { moveCredits }),
  });
  const events: Ev[] = [];
  const emit = (pluginId: string) => (event: string, data: unknown) => { events.push({ pluginId, event, data }); };
  const pressed = (pluginId: string) => events.filter(e => e.pluginId === pluginId && e.event === 'hotkeys.pressed').length;
  /** Lets fake time run while `p` is pending (a register may wait for the 500 ms portal spacing). */
  const settle = async <T>(p: Promise<T>): Promise<T> => { let done = false; void p.then(() => { done = true; }, () => { done = true; }); for (let i = 0; i < 50 && !done; i++) await ft.advance(100); return p; };
  const reg = (id: string, chords: Record<string, string>, live?: { stale(): boolean }) =>
    settle(svc.register(id, emit(id), Object.entries(chords).map(([k, v]) => ({ id: k, chord: v })), live));
  /** Whole binding objects (API 1.29.0 `trigger`). */
  const regB = (id: string, bindings: unknown[]) => settle(svc.register(id, emit(id), bindings));
  const forget = (id: string) => { epochs.set(id, (epochs.get(id) ?? 0) + 1); svc.forgetPlugin(id); }; // what resetPlugin does
  const setSetting = (v: OsSettingsData['hotkeyPath']) => { setting = v; };
  return { ft, b, svc, forget, credits, moveCredits, logs, events, pressed, settle, reg, regB, setSetting };
}

const codeOf = async (p: Promise<unknown>): Promise<string> => { try { await p; return 'none'; } catch (e) { return String((e as { code?: unknown }).code); } };

async function hotkeyTests() {
  // ---- chords ----
  {
    const c = parseChord('ctrl+shift+f9')!, n = parseChord('Alt+Num1')!;
    check('C-parse', canonical(c) === 'Control+Shift+F9' && canonical(n) === 'Alt+Num1' && accelerator(n) === 'Alt+num1' && parseChord('F13') !== null &&
      ['A', 'Control+Shift', 'Control+F9+F10', 'Super+F1', 'Control+Control+F1', 'Ctrl+Control+F1', '', 'Control++F1', 'Alt+F25', 'Alt+F0', 'Alt+Num'].every(x => parseChord(x) === null) &&
      parseChord('Alt+f') !== null && canonical(parseChord('shift+alt+ctrl+7')!) === 'Control+Alt+Shift+7', canonical(c));
    check('C-codes', keysym('F20') === 0xffd1 && keysym('F1') === 0xffbe && keysym('F24') === 0xffd5 && keysym('A') === 0x61 && keysym('Z') === 0x7a && keysym('0') === 0x30 && keysym('Num0') === 0xffb0 && keysym('Num9') === 0xffb9 &&
      vk('F20') === 0x83 && vk('F1') === 0x70 && vk('F24') === 0x87 && vk('Num0') === 0x60 && vk('A') === 0x41 && vk('9') === 0x39 && win32Mods(parseChord('Control+Shift+F9')!) === 0x4006 && win32Mods(parseChord('Alt+F1')!) === 0x4001 &&
      portalTrigger(c) === 'CTRL+SHIFT+F9' && portalTrigger(parseChord('Control+Alt+Shift+F9')!) === 'CTRL+ALT+SHIFT+F9');
  }
  // ---- Bare numpad keys ----
  {
    const digits = Array.from({ length: 10 }, (_, i) => i);
    const bare = digits.map(i => parseChord(`Num${i}`));
    check('C-parse-bare-numpad: Num0 to Num9 parse without a modifier, in any case',
      bare.every((c, i) => c !== null && !c.ctrl && !c.alt && !c.shift && c.key === `Num${i}`) && JSON.stringify(parseChord('Num5')) === JSON.stringify({ ctrl: false, alt: false, shift: false, key: 'Num5' })
      && parseChord('num7')?.key === 'Num7' && parseChord(' NUM3 ')?.key === 'Num3' && canonical(parseChord('Num5')!) === 'Num5' && accelerator(parseChord('Num5')!) === 'num5', JSON.stringify(bare));
    check('C-parse-bare-digit-refused: a top-row digit still needs a modifier', digits.every(i => parseChord(String(i)) === null) && parseChord('Alt+5')?.key === '5');
    check('C-parse-bare-letter-refused: a letter still needs a modifier', [...'AZaz'].every(l => parseChord(l) === null) && parseChord('Shift+a')?.key === 'A');
    check('C-parse-numpad-others-refused: only the keypad digits (no NumDecimal, NumEnter, Num10, Num.)',
      ['Num10', 'NumDecimal', 'NumEnter', 'Num.', 'Num+', 'NumLock', 'Num-1', 'Num 5', 'KP_5', 'Alt+Num10'].every(x => parseChord(x) === null));
    check('C-portal-kp: a bare numpad key is KP_5 on the portal, with modifiers CTRL+KP_5',
      portalTrigger(parseChord('Num5')!) === 'KP_5' && portalTrigger(parseChord('Control+Num5')!) === 'CTRL+KP_5' && portalTrigger(parseChord('Num0')!) === 'KP_0', portalTrigger(parseChord('Num5')!));
    check('C-win32-bare-num: vk(Num5) is 0x65 and a bare chord is MOD_NOREPEAT only', vk('Num5') === 0x65 && win32Mods(parseChord('Num5')!) === 0x4000, `${vk('Num5')} ${win32Mods(parseChord('Num5')!)}`);
    // VK_NUMPAD0-9 is 0x60-0x69: never VK_SEPARATOR (0x6C) or VK_DECIMAL (0x6E), never the NumLock-off keys (VK_CLEAR 0x0C, arrows 0x25-0x28,
    // Home/End/PgUp/PgDn 0x21-0x24, Insert 0x2D). X11: KP_0-KP_9 is 0xffb0-0xffb9, never their NumLock-off keysyms (KP_Insert 0xff9e,
    // KP_End 0xff9c, KP_Begin 0xff9d, KP_Up 0xff97, ...).
    check('C-numpad-codes: VK_NUMPAD0-9 and KP_0-KP_9, nothing else', digits.every(i => vk(`Num${i}`) === 0x60 + i && keysym(`Num${i}`) === 0xffb0 + i));
  }
  {
    const t = rig({ setting: 'auto' });
    const r = await t.reg('a', { n5: 'Num5', n0: 'num0' });
    const w = rig({ platform: 'win32' });
    const rw = await w.reg('a', { n5: 'Num5' });
    w.b.winHandler(w.b.winReg[0].id);
    const p = rig({ setting: 'portal' });
    const rp = await p.reg('a', { n5: 'Num5' });
    const sent = t.b.keypadCalls[t.b.keypadCalls.length - 1] ?? [];
    check('HK-bare-numpad-registers: Num5 is a chord on every path (Linux: cynod\'s keypad grab of KP_5, never Electron\'s; win32 VK_NUMPAD5 without modifiers; portal KP_5)',
      r.every(x => x.ok && x.path === 'x11') && r[0].chord === 'Num5' && t.b.x11Reg.length === 0 && t.b.keyDowns.includes(0xffb5) && t.b.keyDowns.includes(0xffb0)
      && JSON.stringify(sent.map(x => [x.keysym, x.ctrl, x.alt, x.shift])) === JSON.stringify([[0xffb5, false, false, false], [0xffb0, false, false, false]])
      && rw[0].ok && rw[0].path === 'win32' && w.b.winReg[0].vk === 0x65 && w.b.winReg[0].mods === 0x4000 && w.pressed('a') === 1
      && rp[0].ok && rp[0].path === 'portal' && p.b.portalCalls[0][0].trigger === 'KP_5' && (await t.svc.testPress('Num5', 'x11', 0)) === 1 && t.pressed('a') === 1,
      JSON.stringify([r, rw, rp, t.b.x11Reg, w.b.winReg, sent]));
  }
  // ---- On X11 (decided 2026-10-23) a keypad chord is cynod's grab, which fires only with NumLock on ----
  {
    const t = rig({ setting: 'auto' });
    const r = await t.reg('a', { n: 'Control+Num5', f: 'Control+F9', d: 'Alt+5', m: 'Shift+Alt+Num0' });
    const one = t.b.keypadCalls[t.b.keypadCalls.length - 1] ?? [];
    const p = rig({ setting: 'portal' });
    await p.reg('a', { n: 'Control+Num5' });
    const w = rig({ platform: 'win32' });
    await w.reg('a', { n: 'Control+Num5' });
    check('HK-keypad-routes-to-cynod: keypad chords go to cynod\'s grab, every other chord to Electron\'s; the portal path and Windows are unchanged',
      r.every(x => x.ok && x.path === 'x11') && t.b.x11Reg.join() === 'Control+F9,Alt+5'
      && JSON.stringify(one.map(x => [x.keysym, x.ctrl, x.alt, x.shift])) === JSON.stringify([[0xffb5, true, false, false], [0xffb0, false, true, true]])
      && p.b.keypadCalls.length === 0 && p.b.portalCalls[0][0].trigger === 'CTRL+KP_5' && w.b.keypadCalls.length === 0 && w.b.winReg[0].vk === 0x65 && w.b.winReg[0].mods === 0x4002,
      JSON.stringify([r, t.b.x11Reg, one, p.b.keypadCalls, w.b.winReg]));
  }
  {
    // a press is cynod's hotkey.keypad event: one press per hold (the X11 gate polls the key), credited and delivered as x11
    const t = rig({ setting: 'x11' });
    await t.reg('a', { n: 'Num5' });
    const id = t.b.keypadCalls[0][0].id;
    let down = true;
    t.b.keyDownImpl = ks => Promise.resolve(ks === 0xffb5 && down);
    t.b.keypadHandler(id);
    for (let i = 0; i < 30; i++) { await t.ft.advance(33); t.b.keypadHandler(id); } // auto-repeat for 1 s
    const held = t.pressed('a');
    down = false; await t.ft.advance(300);
    t.b.keypadHandler(id); await t.ft.advance(50);
    t.b.keypadHandler('kp-nobody'); await t.ft.advance(50);
    check('HK-keypad-press: a held keypad chord is one press, the next press another; an unknown id is nothing', held === 1 && t.pressed('a') === 2 && t.credits.consume('a'), `${held} ${t.pressed('a')}`);
  }
  {
    // the cynod grab refused: other_app when another X client holds the key, invalid for any other failure (a failed call too);
    // under auto the chord goes to the portal, as a refused Electron grab does; a sidecar restart grabs the set again (repair)
    const names = new Map<string, { name: string; colorClass: string }>();
    const t = rig({ setting: 'x11' });
    t.b.keypadImpl = l => Promise.resolve(l.map(x => ({ id: x.id, ok: false, code: x.keysym === 0xffb5 ? 'taken' : 'internal' })));
    const r = await t.reg('a', { n5: 'Num5', n6: 'Num6' });
    const rows = hotkeyRows(t.svc.all(), names).rows.slice(1).map(x => x.state).join();
    const f = rig({ setting: 'x11' });
    f.b.keypadImpl = () => Promise.reject({ code: 'sidecar_down', message: 'down' });
    const rf = await f.reg('a', { n5: 'Num5' });
    const failedWhy = hotkeyRows(f.svc.all(), names).rows[1].state;
    f.b.keypadImpl = l => Promise.resolve(l.map(x => ({ id: x.id, ok: true })));
    f.b.restartHandler(); await f.ft.advance(100);
    const repaired = f.svc.list('a')[0];
    const a = rig({ setting: 'auto' });
    a.b.keypadImpl = l => Promise.resolve(l.map(x => ({ id: x.id, ok: false, code: 'taken' })));
    const ra = await a.reg('a', { n5: 'Num5' });
    const k = rig({ setting: 'x11' });
    k.b.keyDownImpl = ks => ks === 0xffb5 ? Promise.reject({ code: 'bad_params', message: 'no such key' }) : Promise.resolve(false);
    const rk = await k.reg('a', { n5: 'Num5' });
    check('HK-keypad-refused: taken -> other_app, other -> invalid, a failed call -> invalid and repaired on restart; auto -> the portal; no key -> no_key, nothing grabbed',
      r.every(x => !x.ok && x.reason === 'os_refused') && rows === 'other_app,invalid' && t.svc.count('a') === 0
      && !rf[0].ok && failedWhy === 'invalid' && repaired.ok && repaired.path === 'x11' && f.b.keypadCalls.length === 2 && f.svc.count('a') === 1
      && ra[0].ok && ra[0].path === 'portal' && a.b.portalCalls[0][0].trigger === 'KP_5' && a.b.keypadCalls.length === 1
      && !rk[0].ok && k.svc.all()[0].why === 'no_key' && k.svc.all()[0].missingKey === 'Num5' && k.b.keypadCalls.length === 0,
      JSON.stringify([r, rows, rf, failedWhy, repaired, ra, rk]));
  }
  {
    // Under auto only a refusal of the key (taken, no NumLock modifier, no such key) moves the chord to the portal; a failed call
    // or an internal error keeps it on the grab as invalid, and a restarted sidecar repairs it, as under x11. No NumLock
    // modifier reads as no_key naming NumLock (an existing state line, no new UI)
    const names = new Map<string, { name: string; colorClass: string }>();
    const f = rig({ setting: 'auto' });
    f.b.keypadImpl = () => Promise.reject({ code: 'sidecar_down', message: 'down' });
    const rf = await f.reg('a', { n5: 'Num5' });
    const fWhy = f.svc.all()[0].why;
    f.b.keypadImpl = l => Promise.resolve(l.map(x => ({ id: x.id, ok: true })));
    f.b.restartHandler(); await f.ft.advance(100);
    const fr = f.svc.list('a')[0];
    const i = rig({ setting: 'auto' });
    i.b.keypadImpl = l => Promise.resolve(l.map(x => ({ id: x.id, ok: false, code: 'internal' })));
    const ri = await i.reg('a', { n5: 'Num5' });
    const moved = await Promise.all(['unsupported', 'no_key'].map(async code => {
      const u = rig({ setting: 'auto' });
      u.b.keypadImpl = l => Promise.resolve(l.map(x => ({ id: x.id, ok: false, code })));
      return (await u.reg('a', { n5: 'Num5' }))[0].path;
    }));
    const n = rig({ setting: 'x11' });
    n.b.keypadImpl = l => Promise.resolve(l.map(x => ({ id: x.id, ok: false, code: 'unsupported' })));
    await n.reg('a', { n5: 'Num5' });
    const nrow = hotkeyRows(n.svc.all(), names).rows[1];
    check('HK-keypad-auto-fallback: auto moves only a refused key to the portal; a failed call or internal stays on the grab (invalid, repaired); no NumLock modifier is no_key NumLock',
      !rf[0].ok && rf[0].path === undefined && fWhy === 'invalid' && f.b.portalCalls.length === 0 && fr.ok && fr.path === 'x11'
      && !ri[0].ok && ri[0].path === undefined && i.svc.all()[0].why === 'invalid' && i.b.portalCalls.length === 0 && i.b.keypadCalls.length === 1
      && moved.join() === 'portal,portal' && nrow.state === 'no_key' && nrow.missingKey === 'NumLock',
      JSON.stringify([rf, fr, ri, moved, nrow]));
  }
  {
    // On Windows a register that throws (here RegisterHotKey's undo) leaves cynod alone: no keypad set, no portal call
    const w = rig({ platform: 'win32' });
    await w.reg('a', { x: 'Control+Shift+F9', y: 'Control+Shift+F8' });
    w.b.winUnregThrow = true;
    const code = await codeOf(w.settle(w.svc.register('a', () => {}, [{ id: 'x', chord: 'Control+Shift+F9' }])));
    await w.ft.advance(1000);
    check('HK-throw-win32-no-cynod: a throw on Windows sends no keypad set and no portal call', code !== 'none' && w.b.keypadCalls.length === 0 && w.b.portalCalls.length === 0 && w.b.unbinds === 0,
      `${code} ${w.b.order.join()}`);
  }
  {
    // A released Windows chord leaves the id map before UnregisterHotKey runs, so a throw there leaves no stale id behind
    // (a stale one would stay taken for good: release() runs once per entry)
    const w = rig({ platform: 'win32' });
    await w.reg('a', { x: 'Control+Shift+F9' });
    const byWin = (w.svc as unknown as { byWin: Map<number, unknown> }).byWin;
    const id = w.b.winReg[0]?.id;
    w.b.winUnregThrow = true;
    await codeOf(w.settle(w.svc.clear('a')));
    check('HK-win32-unregister-throw-frees-id: a throwing UnregisterHotKey still frees the id', id !== undefined && w.b.winUnreg.includes(id) && !byWin.has(id) && byWin.size === 0,
      `${id} unreg=${w.b.winUnreg.join()} left=${[...byWin.keys()].join()}`);
  }
  {
    // the set shrinks with its plugins: a register without the chord, a clear, a page gone; another plugin can take a refused chord
    const t = rig({ setting: 'x11' });
    await t.reg('a', { n5: 'Num5', n6: 'Num6' });
    await t.reg('a', { n5: 'Num5' });
    const afterShrink = t.b.keypadCalls[t.b.keypadCalls.length - 1].map(x => x.keysym);
    await t.reg('b', { n7: 'Num7' });
    await t.svc.clear('a');
    const afterClear = t.b.keypadCalls[t.b.keypadCalls.length - 1].map(x => x.keysym);
    t.forget('b'); await t.ft.advance(100);
    const afterForget = t.b.keypadCalls[t.b.keypadCalls.length - 1];
    const x = rig({ setting: 'x11' });
    await x.reg('a', { f: 'Control+F9' }); await x.svc.clear('a'); x.forget('a'); await x.ft.advance(100);
    const o = rig({ setting: 'x11' });
    o.b.keypadImpl = l => Promise.resolve(l.map(y => ({ id: y.id, ok: false, code: 'taken' })));
    await o.reg('a', { n5: 'Num5' });
    o.b.keypadImpl = l => Promise.resolve(l.map(y => ({ id: y.id, ok: true })));
    const rb = await o.reg('b', { n5: 'Num5' });
    check('HK-keypad-release: the set sent is the live keypad chords (shrink, clear, page gone: an empty set); x11-only plugins send none; a refused holder is no owner',
      JSON.stringify(afterShrink) === JSON.stringify([0xffb5]) && JSON.stringify(afterClear) === JSON.stringify([0xffb7]) && afterForget.length === 0 && x.b.keypadCalls.length === 0
      && rb[0].ok && o.svc.count('b') === 1 && o.b.keypadCalls[o.b.keypadCalls.length - 1].length === 1 && t.b.x11Reg.length === 0 && t.b.x11Unreg.length === 0,
      JSON.stringify([afterShrink, afterClear, afterForget, x.b.keypadCalls, rb, t.b.x11Unreg]));
  }
  {
    // the setting moves keypad chords off the grab (portal) and back (x11): each move sends the new set
    const t = rig({ setting: 'x11' });
    await t.reg('a', { n5: 'Num5' });
    t.setSetting('portal'); t.svc.settingsChanged(); await t.ft.advance(1500);
    const onPortal = t.svc.list('a')[0].path, emptied = t.b.keypadCalls[t.b.keypadCalls.length - 1].length;
    t.setSetting('x11'); t.svc.settingsChanged(); await t.ft.advance(1500);
    check('HK-keypad-setting-moves: to the portal the grab is released, back on x11 it is grabbed again',
      onPortal === 'portal' && emptied === 0 && t.svc.list('a')[0].path === 'x11' && t.b.keypadCalls[t.b.keypadCalls.length - 1].length === 1 && t.b.unbinds === 1,
      `${onPortal} ${emptied} ${t.b.order.join()}`);
  }
  {
    // A register that throws midway (here Electron's unregister, which keeps throwing for the next chord too) has released
    // every chord of its set: the portal is unbound and the keypad grabs are released, before the error reaches the plugin
    const t = rig({ setting: 'auto' });
    t.b.x11Accept = a => a !== 'Control+F9';
    await t.reg('a', { p: 'Control+F9', n: 'Num5', x: 'Control+F8', y: 'Control+F7' });
    const pBefore = t.svc.list('a').map(x => x.path).join();
    const calls = t.b.order.length;
    t.b.unregThrow = true; t.setSetting('portal');
    const code = await codeOf(t.settle(t.svc.register('a', () => {}, [{ id: 'p', chord: 'Control+F9' }, { id: 'n', chord: 'Num5' }, { id: 'x', chord: 'Control+F8' }, { id: 'y', chord: 'Control+F7' }])));
    await t.ft.advance(1000);
    const after = t.b.order.slice(calls);
    check('HK-throw-syncs: a register that throws unbinds the portal and releases the keypad grabs it held',
      pBefore === 'portal,x11,x11,x11' && code !== 'none' && after.includes('unbind') && after.includes('keypad:0') && t.svc.count('a') === 0, `${pBefore} ${code} ${after.join()}`);
  }
  {
    // A page that goes while the system's unregister throws still lets every chord go (each one is asked), nothing reaches the
    // caller, and the chords are free for the next holder
    const t = rig({ setting: 'x11' });
    await t.reg('a', { x: 'Control+F8', y: 'Control+F7', z: 'Control+F6' });
    const held = t.svc.count('a'), asked = t.b.x11Unreg.length;
    t.b.unregThrow = true;
    let threw = false;
    try { t.forget('a'); } catch { threw = true; }
    t.b.unregThrow = false;
    const unreg = t.b.x11Unreg.length - asked, left = t.svc.count('a'), listed = t.svc.all().filter(x => x.pluginId === 'a').length;
    await t.reg('b', { x: 'Control+F8', y: 'Control+F7', z: 'Control+F6' });
    check('HK-forget-throwing-unregister: every chord is released, no throw, and another plugin gets them',
      held === 3 && !threw && unreg === 3 && left === 0 && listed === 0 && t.svc.count('b') === 3, `${held} ${threw} ${unreg} ${left} ${listed} ${t.svc.count('b')}`);
  }
  {
    // A sidecar that started again holds no portal session: a release during the rebind's spacing unbinds nothing
    const t = rig({ setting: 'portal' });
    await t.reg('a', { x: 'Control+Shift+F9' });
    t.b.restartHandler();
    await t.svc.clear('a');
    await t.ft.advance(1000);
    check('HK-portal-bound-reset-on-restart: no unbind goes to a sidecar that never bound', t.b.unbinds === 0 && t.b.order.join() === 'bind:1', t.b.order.join());
  }
  // ---- The portal session ends when no portal chord is left ----
  {
    // the last release: one plugin clears, another one's page goes; the unbind comes once, after the last bind, and never twice
    const t = rig({ setting: 'portal' });
    await t.reg('a', { x: 'Control+Shift+F9' });
    await t.reg('b', { y: 'Control+Shift+F8' });
    await t.settle(t.svc.clear('a')); await t.ft.advance(700);
    const whileB = t.b.unbinds;
    t.forget('b'); await t.ft.advance(700);
    const afterLast = t.b.unbinds;
    await t.settle(t.svc.clear('b')); t.forget('a'); await t.ft.advance(700); // nothing left on the portal: no second unbind
    // again after a new portal chord: one more
    await t.reg('d', { w: 'Control+Shift+F7' }); await t.settle(t.svc.clear('d')); await t.ft.advance(700);
    check('HK-portal-unbind-when-empty: the last portal chord released (clear, page gone) unbinds once, after the last bind',
      whileB === 0 && afterLast === 1 && t.b.unbinds === 2 && t.b.order.join() === 'bind:1,bind:2,bind:1,unbind,bind:1,unbind' && t.logs.filter(l => l === 'HOTKEY_UNBIND portal').length === 2,
      `${whileB} ${afterLast} ${t.b.unbinds} ${t.b.order.join()}`);
    // auto: a chord the grab refused sits on the portal; once the grab takes it, the portal holds nothing and is unbound once
    const u = rig({ setting: 'auto' });
    u.b.x11Accept = () => false;
    const r1 = await u.reg('a', { x: 'Control+Shift+F9' });
    u.b.x11Accept = () => true;
    const r2 = await u.reg('a', { x: 'Control+Shift+F9' }); await u.ft.advance(700);
    await u.reg('a', { x: 'Control+Shift+F9' }); await u.ft.advance(700);
    // the setting moves every chord off the portal (settingsChanged, no register): unbound once
    const v = rig({ setting: 'portal' });
    await v.reg('a', { x: 'Control+Shift+F9' }); await v.reg('b', { y: 'Control+Shift+F8' });
    v.setSetting('x11'); v.svc.settingsChanged(); await v.ft.advance(2000);
    check('HK-portal-unbind-when-empty: an auto move of the last portal chord to the grab unbinds once; so does a setting that moves them all',
      r1[0].path === 'portal' && r2[0].path === 'x11' && u.b.unbinds === 1 && u.b.order[u.b.order.length - 1] === 'unbind'
      && v.svc.all().every(x => x.ok && x.path === 'x11') && v.b.unbinds === 1 && v.b.order[v.b.order.length - 1] === 'unbind',
      `${r1[0].path} ${r2[0].path} ${u.b.unbinds} ${u.b.order.join()} | ${v.b.unbinds} ${v.b.order.join()}`);
    // a bind still waiting for the system dialog when the last chord goes: the unbind waits for it, then comes once
    const q = rig({ setting: 'portal' });
    let answer: (v: { id: string; trigger: string }[]) => void = () => {};
    q.b.portalImpl = l => new Promise(res => { answer = () => res(l.map(x => ({ id: x.id, trigger: x.trigger }))); });
    const pending = q.svc.register('a', () => {}, [{ id: 'x', chord: 'Control+Shift+F9' }]);
    await q.ft.advance(100);
    const cleared = q.svc.clear('a'); await q.ft.advance(100);
    const before = q.b.unbinds;
    answer([]); await q.settle(pending); await q.settle(cleared); await q.ft.advance(700);
    // the page goes while its bind waits (forgetPlugin does not wait on the plugin's chain): the unbind still comes after the answer
    const g = rig({ setting: 'portal' });
    let answerG: () => void = () => {};
    g.b.portalImpl = l => new Promise(res => { answerG = () => res(l.map(x => ({ id: x.id, trigger: x.trigger }))); });
    const pendingG = g.svc.register('a', () => {}, [{ id: 'x', chord: 'Control+Shift+F9' }]);
    await g.ft.advance(100);
    g.forget('a'); await g.ft.advance(100);
    const beforeG = g.b.unbinds;
    answerG(); await g.settle(pendingG); await g.ft.advance(700);
    check('HK-portal-unbind-when-empty: a pending bind is answered first, then one unbind (clear, page gone)', before === 0 && q.b.unbinds === 1 && q.b.order.join() === 'bind:1,unbind'
      && beforeG === 0 && g.b.unbinds === 1 && g.b.order.join() === 'bind:1,unbind', `${before} ${q.b.order.join()} | ${beforeG} ${g.b.order.join()}`);
  }
  {
    // no unbind while a portal chord is still bound, nor when nothing ever went to the portal (x11 only, Windows)
    const t = rig({ setting: 'portal' });
    await t.reg('a', { x: 'Control+Shift+F9', y: 'Control+Shift+F8' });
    await t.reg('a', { x: 'Control+Shift+F9' }); await t.ft.advance(700);
    await t.reg('b', { z: 'Control+Shift+F7' }); t.forget('b'); await t.ft.advance(700);
    const x = rig({ setting: 'x11' });
    await x.reg('a', { x: 'Control+Shift+F9' }); await x.svc.clear('a'); x.forget('a'); await x.ft.advance(700);
    const w = rig({ platform: 'win32' });
    await w.reg('a', { x: 'Control+Shift+F9' }); await w.svc.clear('a'); await w.ft.advance(700);
    // a failing unbind (the sidecar gone) is not retried by itself and breaks nothing: the next portal chord binds as usual
    const f = rig({ setting: 'portal' });
    f.b.unbindImpl = () => Promise.reject({ code: 'sidecar_down', message: 'down' });
    await f.reg('a', { x: 'Control+Shift+F9' }); await f.settle(f.svc.clear('a')); await f.ft.advance(700);
    const rf = await f.reg('a', { x: 'Control+Shift+F9' });
    check('HK-portal-unbind-not-while-bound: a shrinking set rebinds, never unbinds; x11-only and Windows never unbind; a failed unbind breaks nothing',
      t.b.unbinds === 0 && t.svc.count('a') === 1 && t.b.portalCalls[t.b.portalCalls.length - 1].map(e => e.id).join() === 'a/x' && x.b.unbinds === 0 && w.b.unbinds === 0
      && f.b.unbinds === 1 && rf[0].ok && rf[0].path === 'portal' && f.b.order.join() === 'bind:1,unbind,bind:1',
      `${t.b.unbinds} ${x.b.unbinds} ${w.b.unbinds} ${f.b.order.join()}`);
  }
  // ---- router ----
  check('R-path', choosePath('win32', 'auto', false) === 'win32' && choosePath('linux', 'auto', true) === 'x11' && choosePath('linux', 'auto', false) === 'portal' &&
    choosePath('linux', 'x11', false) === null && choosePath('linux', 'portal', true) === 'portal' && choosePath('linux', 'x11', true) === 'x11' && choosePath('darwin', 'auto', true) === null);
  {
    let t = 0; const r = new DedupeRouter(() => t);
    const a = r.accept('X', 'x11'); t = 100; const b = r.accept('X', 'portal'); t = 400; const c = r.accept('X', 'portal');
    const r2 = new DedupeRouter(() => t); t = 0; const d = r2.accept('Y', 'x11'); t = 50; const e = r2.accept('Y', 'x11');
    check('R-dedupe', a && !b && c && d && e, `${a} ${b} ${c} ${d} ${e}`);
  }
  // ---- conflicts and lifetime ----
  {
    const t = rig();
    const ra = await t.reg('a', { one: 'Control+Shift+F9' }), rb = await t.reg('b', { one: 'ctrl+shift+f9', two: 'Control+Shift+F8' });
    const n = await t.svc.testPress('Control+Shift+F9', 'x11', 0);
    check('H-conflict', ra[0].ok && ra[0].path === 'x11' && !rb[0].ok && rb[0].reason === 'taken' && rb[1].ok && n === 1 && t.pressed('a') === 1 && t.pressed('b') === 0 &&
      t.svc.count('a') === 1 && t.svc.count('b') === 1 && t.b.x11Reg.length === 2, JSON.stringify([ra, rb]));
  }
  {
    const t = rig({ setting: 'x11' });
    t.b.x11Accept = a => a !== 'Control+Shift+F8';
    const r = await t.reg('a', { bad: 'Control+Shift+F8', good: 'Control+Shift+F7', junk: 'Super+F1' });
    check('H-os-refused', !r[0].ok && r[0].reason === 'os_refused' && r[1].ok && r[1].path === 'x11' && r[2].reason === 'invalid' && t.svc.count('a') === 1 && t.b.portalCalls.length === 0, JSON.stringify(r));
  }
  {
    const t = rig({ setting: 'auto' });
    t.b.x11Accept = () => false;
    const r = await t.reg('a', { k: 'Control+Shift+F8' });
    check('H-grab-fails-goes-portal', r[0].ok && r[0].path === 'portal' && r[0].assigned === true && t.b.portalCalls.length === 1 && t.b.portalCalls[0][0].trigger === 'CTRL+SHIFT+F8', JSON.stringify(r));
  }
  {
    const t = rig();
    await t.reg('a', { one: 'Control+Shift+F9' });
    t.forget('a');
    const rb = await t.reg('b', { one: 'Control+Shift+F9' });
    check('H-release-on-stop', t.b.x11Unreg.join() === 'Control+Shift+F9' && rb[0].ok && t.svc.count('a') === 0 && (await t.svc.testPress('Control+Shift+F9', 'x11', 0)) === 1 && t.pressed('b') === 1 && t.pressed('a') === 0);
  }
  {
    const t = rig();
    await t.reg('a', { x: 'Control+Shift+F9', y: 'Control+Shift+F8' });
    const r = await t.reg('a', { x: 'Control+Shift+F9' });
    await t.svc.clear('a');
    check('H-replace-set', r.length === 1 && r[0].ok && t.b.x11Unreg.filter(a => a === 'Control+Shift+F8').length === 1 && t.b.x11Reg.filter(a => a === 'Control+Shift+F9').length === 1 &&
      t.b.x11Unreg.filter(a => a === 'Control+Shift+F9').length === 1 && t.svc.count('a') === 0 && t.svc.list('a').length === 0, `${t.b.x11Reg} | ${t.b.x11Unreg}`);
  }
  // ---- presses ----
  {
    const t = rig();
    await t.reg('a', { x: 'Control+Alt+Shift+F9' });
    let p = t.svc.testPress('Control+Alt+Shift+F9', 'x11', 2000); await t.ft.advance(3000); const first = await p;
    p = t.svc.testPress('Control+Alt+Shift+F9', 'x11', 0); await t.ft.advance(300); const second = await p;
    check('H-hold-one', first === 1 && second === 1 && t.pressed('a') === 2, `${first} ${second} ${t.pressed('a')}`);
  }
  {
    const t = rig({ setting: 'portal' });
    await t.reg('a', { x: 'Control+Shift+F9' });
    const pid = t.b.portalCalls[0][0].id;
    t.b.portalHandler(pid, 'down');
    for (let i = 0; i < 30; i++) { await t.ft.advance(33); t.b.portalHandler(pid, 'down'); }
    const held = t.pressed('a');
    t.b.portalHandler(pid, 'up'); await t.ft.advance(200);
    t.b.portalHandler(pid, 'down'); await t.ft.advance(50);
    t.b.portalHandler(pid, 'up'); await t.ft.advance(200);
    check('H-portal-hold', held === 1 && t.pressed('a') === 2, `${held} ${t.pressed('a')}`);
  }
  {
    const t = rig();
    await t.reg('a', { x: 'Control+Shift+F9' });
    const one = await t.svc.testPress('Control+Shift+F9', 'x11', 0);
    await t.ft.advance(50);
    const two = await t.svc.testPress('Control+Shift+F9', 'portal', 0);
    await t.ft.advance(400);
    const three = await t.svc.testPress('Control+Shift+F9', 'portal', 0);
    check('H-dup-paths', one === 1 && two === 0 && three === 1 && t.pressed('a') === 2, `${one} ${two} ${three}`);
  }
  {
    const t = rig();
    await t.reg('a', { x: 'Control+Shift+F9' });
    await t.svc.testPress('Control+Shift+F9', 'x11', 0);
    const first = t.credits.consume('a'), second = t.credits.consume('a');
    check('H-credit', first && !second);
  }
  {
    const t = rig();
    await t.reg('a', { x: 'Control+Shift+F9' });
    t.b.cbs.get('Control+Shift+F9')!(); // the grab itself fires (the callback Electron holds)
    await t.ft.advance(10);
    check('H-grab-callback', t.pressed('a') === 1);
  }
  // ---- limits and portal state ----
  {
    const t = rig();
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `b${i}`, chord: 'Control+Shift+F9' }));
    const c65 = await codeOf(t.svc.register('a', () => {}, many(65)));
    const ok64 = await t.svc.register('a', () => {}, many(64));
    check('H-cap', c65 === 'too_large' && ok64.length === 64 && ok64[0].ok && ok64[1].reason === 'taken', c65);
  }
  {
    const t = rig();
    const codes = await Promise.all([
      codeOf(t.svc.register('a', () => {}, [{ id: 'Bad', chord: 'Control+F1' }])), codeOf(t.svc.register('a', () => {}, [{ id: '1x', chord: 'Control+F1' }])),
      codeOf(t.svc.register('a', () => {}, [{ id: 'a'.repeat(65), chord: 'Control+F1' }])), codeOf(t.svc.register('a', () => {}, [{ id: 'x', chord: 'Control+F1' }, { id: 'x', chord: 'Control+F2' }])),
      codeOf(t.svc.register('a', () => {}, [{ id: 'x', chord: 5 }])), codeOf(t.svc.register('a', () => {}, 'no')), codeOf(t.svc.register('a', () => {}, [null])),
    ]);
    const good = await t.svc.register('a', () => {}, [{ id: 'a.b-C1', chord: 'Control+F1' }]);
    check('H-invalid-id', codes.every(c => c === 'bad_params') && good[0].ok && t.svc.count('a') === 1, codes.join());
  }
  {
    const t = rig({ setting: 'portal' });
    t.b.portalImpl = l => Promise.resolve(l.map(x => ({ id: x.id, trigger: x.id === 'a/off' ? '' : x.trigger })));
    const r = await t.reg('a', { off: 'Control+Shift+F9', on: 'Control+Shift+F8' });
    check('H-portal-assigned', r[0].ok && r[0].path === 'portal' && r[0].assigned === false && r[1].assigned === true, JSON.stringify(r));
  }
  {
    const t = rig({ setting: 'x11' });
    t.b.keyDownImpl = ks => ks === keysym('F20') ? Promise.reject({ code: 'bad_params', message: 'keysym is not on this keyboard' }) : Promise.resolve(false);
    const rx = await t.reg('a', { f20: 'Control+F20', f9: 'Control+F9' });
    const ta = rig({ setting: 'auto' });
    ta.b.keyDownImpl = t.b.keyDownImpl;
    const rp = await ta.reg('a', { f20: 'Control+F20' });
    const tf = rig({ setting: 'x11' });
    tf.b.keyDownImpl = () => Promise.reject({ code: 'sidecar_down', message: 'down' });
    const rf = await tf.reg('a', { k: 'Control+F20' });
    check('H-unmapped-keysym', !rx[0].ok && rx[0].reason === 'os_refused' && rx[1].ok && t.b.x11Reg.join() === 'Control+F9' && rp[0].ok && rp[0].path === 'portal' && ta.b.x11Reg.length === 0 &&
      rf[0].ok && rf[0].path === 'x11', JSON.stringify([rx, rp, rf]));
  }
  {
    const t = rig({ setting: 'portal' });
    await t.reg('a', { x: 'Control+Shift+F9' });
    const n0 = t.b.portalCalls.length;
    t.b.restartHandler(); await t.ft.advance(700);
    const same = JSON.stringify(t.b.portalCalls[1]) === JSON.stringify(t.b.portalCalls[0]);
    const none = rig({ setting: 'x11' }); await none.reg('a', { x: 'Control+Shift+F9' }); none.b.restartHandler(); await none.ft.advance(700);
    check('H-portal-rebind', n0 === 1 && t.b.portalCalls.length === 2 && same && none.b.portalCalls.length === 0, `${n0} ${t.b.portalCalls.length}`);
  }
  {
    // a second register inside 500 ms binds the whole set (both chords) after the spacing; a bind a newer one replaced is not a refusal
    const t = rig({ setting: 'portal' });
    await t.reg('a', { x: 'Control+Shift+F9' });
    let first = true;
    t.b.portalImpl = l => { if (first) { first = false; return Promise.reject({ code: 'not_permitted', message: 'superseded by a newer bind' }); } return Promise.resolve(l.map(x => ({ id: x.id, trigger: x.trigger }))); };
    const r = await t.reg('b', { y: 'Control+Shift+F8' });
    check('H-portal-superseded', t.b.portalCalls.length === 3 && t.b.portalCalls[1].length === 2 && t.b.portalCalls[2].length === 2 && r[0].ok && r[0].assigned === true && r[0].path === 'portal' && t.ft.now() >= 500, `${t.b.portalCalls.length} ${r[0].ok}`);
    const f = rig({ setting: 'portal' });
    f.b.portalImpl = () => Promise.reject({ code: 'unavailable', message: 'no portal' });
    const rf = await f.reg('a', { x: 'Control+Shift+F9' });
    check('H-portal-failed', !rf[0].ok && rf[0].reason === 'os_refused' && f.svc.count('a') === 0 && f.logs.some(l => l === 'HOTKEY_REGISTER portal ok=0 refused=1'), JSON.stringify(rf));
  }
  {
    const t = rig({ platform: 'win32' });
    const r = await t.reg('a', { x: 'Control+Shift+F9', y: 'Alt+Num1' });
    const id = t.b.winReg[0].id;
    t.b.winHandler(id); t.b.winHandler(id);
    t.b.winOk = false;
    const r2 = await t.reg('b', { z: 'Control+Shift+F7' });
    await t.svc.clear('a');
    check('H-win32', r[0].path === 'win32' && t.b.winReg[0].mods === 0x4006 && t.b.winReg[0].vk === 0x78 && t.b.winReg[1].mods === 0x4001 && t.b.winReg[1].vk === 0x61 &&
      t.pressed('a') === 2 && !r2[0].ok && r2[0].reason === 'os_refused' && t.b.winUnreg.length === 2 && t.b.x11Reg.length === 0 && t.b.portalCalls.length === 0 && t.b.winReg.every(w => w.id >= 1 && w.id <= 0xbfff), JSON.stringify(t.b.winReg));
    const m = rig({ platform: 'darwin' });
    const rm = await m.reg('a', { x: 'Control+Shift+F9', y: 'junk' });
    check('H-unsupported', rm[0].reason === 'unsupported' && rm[1].reason === 'unsupported' && !rm[0].ok && m.svc.count('a') === 0);
  }
  {
    // a page that went away while the sidecar was asked gets nothing installed
    const t = rig();
    const code = await codeOf(t.reg('a', { x: 'Control+Shift+F9' }, { stale: () => true }));
    check('H-stale-page', code === 'unavailable' && t.b.x11Reg.length === 0 && t.svc.count('a') === 0 && t.svc.all().length === 0, code);
  }
  {
    // the log carries counts only; all() lists every plugin's results
    const t = rig();
    await t.reg('a', { x: 'Control+Shift+F9' }); await t.reg('b', { x: 'Control+Shift+F9', y: 'Control+Shift+F8' });
    await t.svc.testPress('Control+Shift+F9', 'x11', 0);
    check('H-log-all', t.logs.join('|') === 'HOTKEY_REGISTER x11 ok=1 refused=0|HOTKEY_REGISTER x11 ok=1 refused=0|HOTKEY x11 pressed' && t.svc.all().length === 3 && t.svc.all().filter(x => x.pluginId === 'b').length === 2, t.logs.join('|'));
  }
  {
    // The portal id is the plugin and the binding, so the desktop's saved trigger survives a reload and a restart
    const t = rig({ setting: 'portal' });
    await t.reg('a', { cycle: 'Control+Shift+F9' }); await t.reg('b', { cycle: 'Control+Shift+F8' });
    t.forget('a'); await t.reg('a', { cycle: 'Control+Shift+F9' });
    const u = rig({ setting: 'portal' });
    await u.reg('a', { cycle: 'Control+Shift+F9' });
    const ids = t.b.portalCalls.map(l => l.map(x => x.id).sort().join());
    await t.reg('a', { other: 'Control+Shift+F9' }); // the kept chord gets a new binding id
    const last = t.b.portalCalls[t.b.portalCalls.length - 1].map(x => x.id).sort().join();
    check('H-portal-id-stable', t.b.portalCalls[0][0].id === 'a/cycle' && u.b.portalCalls[0][0].id === 'a/cycle' && ids[1] === 'a/cycle,b/cycle' && ids[2] === 'a/cycle,b/cycle' && last === 'a/other,b/cycle', `${ids.join(' | ')} ${last}`);
  }
  {
    // A changed hotkeyPath moves the chords, with a new register of the same set and without one (the settings event)
    const t = rig({ setting: 'auto' });
    const r1 = await t.reg('a', { x: 'Control+Shift+F9' });
    t.setSetting('portal');
    const r2 = await t.reg('a', { x: 'Control+Shift+F9' });
    t.setSetting('x11');
    const r3 = await t.reg('a', { x: 'Control+Shift+F9' });
    const u = rig({ setting: 'auto' });
    await u.reg('a', { x: 'Control+Shift+F9' });
    u.setSetting('portal'); u.svc.settingsChanged(); await u.ft.advance(700);
    const toPortal = u.svc.list('a')[0].path;
    u.setSetting('x11'); u.svc.settingsChanged(); await u.ft.advance(700);
    const toX11 = u.svc.list('a')[0].path;
    check('H-setting-moves', r1[0].path === 'x11' && r2[0].path === 'portal' && r3[0].path === 'x11' && t.b.x11Unreg.includes('Control+Shift+F9') && toPortal === 'portal' && toX11 === 'x11' && u.svc.count('a') === 1, `${r1[0].path} ${r2[0].path} ${r3[0].path} ${toPortal} ${toX11}`);
  }
  {
    // An identical register that holds portal chords binds again (repairs a session the portal closed)
    const t = rig({ setting: 'portal' });
    await t.reg('a', { x: 'Control+Shift+F9' }); await t.reg('a', { x: 'Control+Shift+F9' });
    check('H-portal-rebind-on-register', t.b.portalCalls.length === 2, String(t.b.portalCalls.length));
  }
  {
    // A backend that throws leaves nothing held
    const t = rig({ setting: 'x11' });
    const real = t.b.x11Accept; let boom = true;
    t.b.x11Accept = a => { if (boom && a === 'Control+Shift+F8') throw new Error('boom'); return real(a); };
    const r = await t.reg('a', { ok: 'Control+Shift+F9', bad: 'Control+Shift+F8' });
    t.forget('a'); boom = false;
    const rb = await t.reg('b', { ok: 'Control+Shift+F9', bad: 'Control+Shift+F8' });
    const w = rig({ platform: 'win32' });
    w.b.winThrow = true;
    const rw = await w.reg('a', { x: 'Control+Shift+F9' });
    w.forget('a');
    check('H-backend-throws', r[0].ok && !r[1].ok && r[1].reason === 'os_refused' && rb.every(x => x.ok) && t.svc.count('a') === 0 && !rw[0].ok && rw[0].reason === 'os_refused' && w.svc.count('a') === 0 && w.svc.all().length === 0, JSON.stringify([r, rb, rw]));
  }
  {
    // A chord the portal refused is not held, not counted, and does not keep another plugin out
    const t = rig({ setting: 'portal' });
    let fail = true;
    t.b.portalImpl = l => fail ? Promise.reject({ code: 'unavailable', message: 'no portal' }) : Promise.resolve(l.map(x => ({ id: x.id, trigger: x.trigger })));
    const ra = await t.reg('a', { x: 'Control+Shift+F9' });
    const heldBefore = t.svc.count('a');
    fail = false;
    const rb = await t.reg('b', { x: 'Control+Shift+F9' });
    check('H-refused-holds-nothing', !ra[0].ok && heldBefore === 0 && rb[0].ok && rb[0].path === 'portal' && t.svc.count('b') === 1 && t.svc.count('a') === 0 && t.b.portalCalls[t.b.portalCalls.length - 1].length === 1, JSON.stringify([ra, rb]));
  }
  {
    // A rename that swaps or reuses binding ids keeps every portal id pointing at its own chord
    const press = (t: ReturnType<typeof rig>, want: Record<string, string>) => {
      const sent = t.b.portalCalls[t.b.portalCalls.length - 1];
      const before = t.events.length;
      for (const x of sent) t.b.portalHandler(x.id, 'down');
      const got = t.events.slice(before).map(e => (e.data as { id: string }).id).sort().join();
      return sent.map(x => x.id).sort().join() === Object.keys(want).sort().join() && got === Object.values(want).sort().join();
    };
    const sw = rig({ setting: 'portal' });
    await sw.reg('p', { a: 'Control+F9', b: 'Control+F8' });
    await sw.reg('p', { b: 'Control+F9', a: 'Control+F8' });
    const swapOk = press(sw, { 'p/a': 'a', 'p/b': 'b' }) && sw.svc.count('p') === 2;
    const ru = rig({ setting: 'portal' });
    await ru.reg('p', { a: 'Control+F9' });
    await ru.reg('p', { a: 'Control+F8', b: 'Control+F9' });
    check('H-portal-id-swap', swapOk);
    check('H-portal-id-reuse', press(ru, { 'p/a': 'a', 'p/b': 'b' }) && ru.svc.count('p') === 2);
  }
  {
    // A re-place after a settings change reads the set when it runs, and never outlives the page
    const gateRig = (setting: OsSettingsData['hotkeyPath'] = 'x11') => {
      const t = rig({ setting });
      let gate: Promise<void> | null = null, open: () => void = () => {};
      t.b.keyDownImpl = async () => { if (gate) await gate; return false; };
      return { t, hold: () => { gate = new Promise<void>(r => { open = r; }); }, release: () => { gate = null; open(); } };
    };
    const g = gateRig();
    await g.t.reg('a', { old: 'Control+F9' });
    g.hold();
    const inflight = g.t.svc.register('a', () => {}, [{ id: 'new', chord: 'Control+F8' }]);
    g.t.setSetting('portal'); g.t.svc.settingsChanged();
    g.release(); await g.t.settle(inflight); await g.t.ft.advance(700);
    const l = g.t.svc.list('a');
    check('H-setting-newer-set-wins', l.length === 1 && l[0].id === 'new' && l[0].path === 'portal' && g.t.svc.count('a') === 1, JSON.stringify(l));
    const h = gateRig('portal');
    await h.t.reg('a', { x: 'Control+F9' });
    h.hold(); h.t.setSetting('x11'); h.t.svc.settingsChanged(); await h.t.ft.advance(10);
    h.t.forget('a'); h.release(); await h.t.ft.advance(1500);
    const regs = h.t.b.x11Reg.length, calls = h.t.b.portalCalls.length;
    check('H-setting-then-reload', h.t.svc.count('a') === 0 && h.t.svc.list('a').length === 0 && calls === 1 && regs === 0, `${h.t.svc.count('a')} ${calls} ${regs}`);
    const q = gateRig('portal');
    await q.t.reg('a', { x: 'Control+F9' });
    q.hold(); let dead = false;
    const blocked = q.t.svc.register('a', () => {}, [{ id: 'y', chord: 'Control+F8' }], { stale: () => dead });
    q.t.setSetting('x11'); q.t.svc.settingsChanged();
    dead = true; q.t.forget('a'); q.release();
    const code = await codeOf(q.t.settle(blocked)); await q.t.ft.advance(1500);
    check('H-setting-queued-then-reload', code === 'unavailable' && q.t.svc.count('a') === 0 && q.t.svc.all().length === 0 && q.t.b.x11Reg.length === 0, code);
  }
  {
    // A reload while a register is still waiting on the system must not stall the new page's register (forgetPlugin starts a fresh chain)
    const t = rig({ setting: 'x11' });
    let n = 0, open: () => void = () => {};
    const gate = new Promise<void>(r => { open = r; });
    t.b.keyDownImpl = async () => { if (++n === 1) await gate; return false; };
    let dead = false;
    const old = t.svc.register('a', () => {}, [{ id: 'old', chord: 'Control+F9' }], { stale: () => dead });
    await t.ft.advance(10);
    dead = true; t.forget('a'); // the page reloaded while its register waits
    let fresh: unknown = 'pending';
    void t.reg('a', { x: 'Control+F8' }).then(r => { fresh = r; });
    await t.ft.advance(1500);
    const stalled = fresh === 'pending';
    open();
    const oldCode = await codeOf(t.settle(old)); await t.ft.advance(700);
    check('H-reload-no-stall', !stalled && oldCode === 'unavailable' && t.svc.list('a').length === 1 && t.svc.list('a')[0].id === 'x' && t.svc.count('a') === 1,
      `${stalled} ${oldCode} ${JSON.stringify(t.svc.list('a'))}`);
    // a plugin with no state yet (its first register is the one in flight) is reset too
    const u = rig({ setting: 'x11' });
    let m = 0, open2: () => void = () => {};
    const gate2 = new Promise<void>(r => { open2 = r; });
    u.b.keyDownImpl = async () => { if (++m === 1) await gate2; return false; };
    let dead2 = false;
    const first = u.svc.register('b', () => {}, [{ id: 'old', chord: 'Control+F9' }], { stale: () => dead2 });
    await u.ft.advance(10);
    dead2 = true; u.forget('b');
    const second = await Promise.race([u.reg('b', { x: 'Control+F8' }).then(() => 'done'), u.ft.advance(1500).then(() => 'stalled')]);
    open2(); await codeOf(u.settle(first));
    check('H-reload-no-stall-first-register', second === 'done' && u.svc.count('b') === 1, second);
  }
  {
    // The portal cap (32) counts every plugin's live portal chords after the index is rebuilt; the latest chords of the call are refused.
    const mods = ['Control', 'Alt', 'Shift', 'Control+Alt', 'Control+Shift'];
    const set = (prefix: string, n: number, off = 0) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${prefix}${i}`, `${mods[Math.floor((i + off) / 12)]}+F${((i + off) % 12) + 1}`]));
    const portalLive = (t: ReturnType<typeof rig>) => t.svc.all().filter(x => x.ok && x.path === 'portal').length;
    const maxBind = (t: ReturnType<typeof rig>) => Math.max(0, ...t.b.portalCalls.map(c => c.length));
    // a second plugin gets what is left
    const t = rig({ setting: 'portal' });
    await t.reg('a', set('k', 20));
    const r = await t.reg('b', set('n', 20, 20));
    const refused = r.filter(x => !x.ok && x.reason === 'os_refused').map(x => x.id).join();
    check('H-portal-cap', t.svc.count('a') === 20 && t.svc.count('b') === 12 && refused === 'n12,n13,n14,n15,n16,n17,n18,n19', `${t.svc.count('a')} ${t.svc.count('b')} ${refused}`);
    // 40 chords on the grab, then the setting moves to the portal: at most 32 live, and cynod is never sent more than 32
    const m = rig({ setting: 'x11' });
    await m.reg('a', set('k', 40));
    m.setSetting('portal'); m.svc.settingsChanged();
    for (let i = 0; i < 6; i++) await m.ft.advance(700);
    const l = m.svc.list('a');
    check('H-portal-cap-move', portalLive(m) === 32 && maxBind(m) <= 32 && m.svc.count('a') === 32 && l.slice(32).every(x => !x.ok && x.reason === 'os_refused'), `${portalLive(m)} ${maxBind(m)} ${m.svc.count('a')}`);
    // a rename whose two new chords reuse old ids, at the cap: still at most 32
    const q = rig({ setting: 'portal' });
    await q.reg('a', set('k', 31));
    const res = await q.reg('a', { ...set('r', 31), k0: 'Control+Shift+F1', k1: 'Control+Shift+F2' });
    check('H-portal-cap-rename', portalLive(q) === 32 && maxBind(q) <= 32 && res.filter(x => !x.ok).length === 1 && !res[res.length - 1].ok, `${portalLive(q)} ${maxBind(q)} ${res.filter(x => !x.ok).length}`);
  }
  {
    // Moving the setting back to auto lets a portal chord try the grab again
    const t = rig({ setting: 'portal' });
    await t.reg('a', { x: 'Control+Shift+F9' });
    t.setSetting('auto');
    const r = await t.reg('a', { x: 'Control+Shift+F9' });
    check('H-auto-retries-grab', r[0].path === 'x11' && t.b.x11Reg.join() === 'Control+Shift+F9', JSON.stringify(r));
  }
  // ---- per-entry states and labels  ----
  const why = (r: { why?: string; takenById?: string; missingKey?: string }[]) => r.map(x => x.why).join();
  {
    const t = rig({ setting: 'x11' });
    t.b.x11Accept = a => a !== 'Control+F9';
    await t.reg('a', { k: 'Control+F9' });
    check('HK-why-other-app: a refused grab is other_app', why(t.svc.all()) === 'other_app', why(t.svc.all()));
  }
  {
    const t = rig({ setting: 'x11' });
    t.b.keyDownImpl = ks => ks === keysym('F14') ? Promise.reject({ code: 'bad_params', message: 'no such key' }) : Promise.resolve(false);
    await t.reg('a', { k: 'Control+F14' });
    const [r] = t.svc.all();
    check('HK-why-no-key: an unmapped key is no_key and names the key', r.why === 'no_key' && r.missingKey === 'F14', JSON.stringify(r));
  }
  {
    const t = rig({ setting: 'portal' });
    const set = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, `Control+Shift+${i < 10 ? i : 'F' + (i - 9)}`]));
    await t.reg('a', set(33));
    const all = t.svc.all();
    check('HK-why-portal-limit: the 33rd portal chord is portal_limit', all.length === 33 && all.slice(0, 32).every(x => x.ok) && all[32].why === 'portal_limit', why(all.slice(30)));
  }
  {
    const t = rig({ setting: 'portal' });
    t.b.portalImpl = () => Promise.reject({ code: 'internal', message: 'boom' });
    await t.reg('a', { k: 'Control+Shift+F9' });
    check('HK-why-portal-failed: a rejected bind is portal_failed', why(t.svc.all()) === 'portal_failed', why(t.svc.all()));
  }
  {
    const t = rig({ platform: 'win32' });
    t.b.winOk = false; t.b.winError = 1409;
    await t.reg('a', { k: 'Control+Shift+F9' });
    const taken = why(t.svc.all());
    const u = rig({ platform: 'win32' });
    u.b.winOk = false; u.b.winError = 87;
    await u.reg('a', { k: 'Control+Shift+F9' });
    check('HK-why-win32-1409: error 1409 is other_app, another error is not', taken === 'other_app' && why(u.svc.all()) === 'invalid', `${taken} ${why(u.svc.all())}`);
  }
  {
    const t = rig();
    const ok = async (label: unknown) => { try { await t.svc.register('a', () => {}, [{ id: 'x', chord: 'Control+F9', label }]); return 'ok'; } catch (e) { return String((e as { code?: unknown }).code); } };
    const res = [await ok('x'.repeat(40)), await ok('x'.repeat(41)), await ok('bad\u0007bell'), await ok(''), await ok(5), await ok('a\u202Eb')];
    await t.svc.register('a', () => {}, [{ id: 'x', chord: 'Control+F9', label: 'Cycle windows' }]);
    check('HK-label: 40 characters kept; 41, a control character, an empty or non-string label is bad_params', res.join() === 'ok,bad_params,bad_params,bad_params,bad_params,bad_params' && t.svc.all()[0].label === 'Cycle windows'
      && !JSON.stringify(t.svc.list('a')).includes('Cycle'), res.join());
  }
  {
    // one binding per state; the second plugin takes the first one's chord
    const names = new Map([['a', { name: 'Alpha', colorClass: 'c-teal' }], ['b', { name: 'Beta', colorClass: 'c-red' }]]);
    const t = rig({ setting: 'auto' });
    t.b.x11Accept = a => a !== 'Control+F6' && a !== 'Control+F7' && a !== 'Control+F8';
    t.b.keyDownImpl = ks => ks === keysym('F20') ? Promise.reject({ code: 'bad_params', message: 'no key' }) : Promise.resolve(false);
    t.b.portalImpl = l => Promise.resolve(l.filter(x => x.id !== 'a/fail').map(x => ({ id: x.id, trigger: x.id === 'a/unset' ? '' : x.trigger })));
    await t.reg('b', { first: 'Control+Shift+E' });
    await t.reg('a', { dup: 'Control+Shift+E', good: 'Control+F5', other: 'Control+F6', bad: 'Control+Shift', unset: 'Control+F7', fail: 'Control+F8' }); // F6: refused grab goes to the portal
    // the portal: F6 is on it, unset has no trigger
    const v = hotkeyRows(t.svc.all(), names);
    const by = Object.fromEntries(v.rows.map(r => [`${r.pluginId}/${r.id}`, r]));
    check('HK-rows: the host row is first; states per binding; taken names the other plugin; keys are split',
      v.rows[0].pluginId === null && v.rows[0].state === 'working' && v.rows[0].keys.join() === 'Ctrl,K'
      && by['a/good'].state === 'working' && by['a/dup'].state === 'taken' && by['a/dup'].takenBy === 'Beta' && by['b/first'].keys.join() === 'Ctrl,Shift,E'
      && by['a/bad'].state === 'invalid' && by['a/unset'].state === 'portal_unassigned' && by['a/fail'].state === 'portal_failed' && by['a/other'].state === 'working' && by['a/good'].plugin === 'Alpha' && by['a/good'].colorClass === 'c-teal',
      JSON.stringify(v.rows.map(r => `${r.id}:${r.state}`)));
    const f = rig({ setting: 'x11' });
    f.b.keyDownImpl = ks => ks === keysym('F20') ? Promise.reject({ code: 'bad_params', message: 'no key' }) : Promise.resolve(false);
    f.b.x11Accept = a => a !== 'Control+F6';
    await f.reg('a', { nokey: 'Control+F20', other: 'Control+F6' });
    const fv = hotkeyRows(f.svc.all(), names);
    const pf = rig({ setting: 'portal' });
    pf.b.portalImpl = () => Promise.reject({ code: 'internal', message: 'x' });
    await pf.reg('a', { x: 'Control+F5' });
    check('HK-rows: no_key names the key; other_app; portal_failed',
      fv.rows[1].state === 'no_key' && fv.rows[1].missingKey === 'F20' && fv.rows[2].state === 'other_app' && hotkeyRows(pf.svc.all(), names).rows[1].state === 'portal_failed', JSON.stringify(fv.rows.slice(1)));
    const lim = rig({ setting: 'portal' });
    await lim.reg('a', Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${i}`, `Control+Shift+${i < 10 ? i : 'F' + (i - 9)}`])));
    const lv = hotkeyRows(lim.svc.all(), names);
    check('HK-rows: the 33rd portal chord is portal_limit', lv.rows[33].state === 'portal_limit' && lv.rows[32].state === 'working', lv.rows[33].state);
  }
  {
    const names = new Map([['a', { name: 'Alpha', colorClass: 'c-teal' }]]);
    const t = rig({ setting: 'auto' });
    t.b.x11Accept = a => a !== 'Control+F6';
    await t.reg('a', { x1: 'Control+F5', x2: 'Control+F8', p1: 'Control+F6' }); // F6 refused by the grab: the portal takes it
    const v = hotkeyRows(t.svc.all(), names);
    const bad = rig({ setting: 'x11' });
    bad.b.x11Accept = () => false;
    await bad.reg('a', { z: 'Control+F5' });
    const bv = hotkeyRows(bad.svc.all(), names);
    check('HK-counts: direct counts the ok grabs, portal the ok portal rows; refused rows count nowhere', v.direct === 2 && v.portal === 1 && v.portalMax === 32 && bv.direct === 0 && bv.portal === 0, JSON.stringify(v));
  }
  {
    const t = rig();
    let n = 0; t.svc.onChange(() => { n++; });
    await t.reg('a', { x: 'Control+F9' });
    const afterReg = n;
    t.forget('a');
    check('HK-changed: register and release tell the listeners', afterReg > 0 && n > afterReg, `${afterReg} ${n}`);
  }
  // ---- labels survive, pending binds, counts, edge cases ----
  const emitNone = () => {};
  {
    const t = rig({ setting: 'auto' });
    await t.settle(t.svc.register('a', emitNone, [{ id: 'cycle', chord: 'Control+F9', label: 'Cycle windows' }, { id: 'plain', chord: 'Control+F8' }]));
    t.setSetting('portal'); t.svc.settingsChanged();
    await t.ft.advance(2000);
    const v = hotkeyRows(t.svc.all(), new Map());
    check('HK-label-path-change: a hotkey path change keeps the labels (and a binding without one reads its id)',
      t.svc.all().every(x => x.path === 'portal') && v.rows[1].label === 'Cycle windows' && v.rows[2].label === 'plain', JSON.stringify(v.rows.map(r => r.label)));
  }
  {
    const t = rig();
    await t.settle(t.svc.register('a', emitNone, [{ id: 'cycle', chord: 'Control+F9', label: 'One' }]));
    await t.settle(t.svc.register('a', emitNone, [{ id: 'cycle', chord: 'Control+F9', label: 'Two' }]));
    const second = t.svc.all()[0].label;
    await t.settle(t.svc.register('a', emitNone, [{ id: 'cycle', chord: 'Control+F9' }]));
    check('HK-label-kept-update: a chord that stays takes the new label, and loses it when none is sent', second === 'Two' && t.svc.all()[0].label === 'cycle', `${second} ${t.svc.all()[0].label}`);
  }
  {
    const t = rig();
    const try1 = async (label: unknown) => { try { await t.svc.register('a', emitNone, [{ id: 'x', chord: 'Control+F9', label } as never]); return 'ok'; } catch (e) { return String((e as { code?: unknown }).code); } };
    const r40 = await try1('y'.repeat(40));
    const stored40 = t.svc.all()[0]?.label;
    const emoji = [await try1('\u{1F600}'.repeat(40)), await try1('\u{1F600}'.repeat(41))];
    const odd = [await try1('   '), await try1('\t \u00a0'), await try1('ab\ud800'), await try1('\udc00')];
    check('HK-label: the 40-character label is the one stored', r40 === 'ok' && stored40 === 'y'.repeat(40), String(stored40?.length));
    check('HK-label-codepoints: 40 emoji are fine, 41 are not; whitespace-only and lone surrogates are bad_params', emoji.join() === 'ok,bad_params' && odd.join() === 'bad_params,bad_params,bad_params,bad_params', emoji.join() + ' ' + odd.join());
  }
  {
    const t = rig({ setting: 'portal' });
    let release: (v: { id: string; trigger: string }[]) => void = () => {};
    t.b.portalImpl = () => new Promise(r => { release = r; });
    const pending = t.svc.register('a', emitNone, [{ id: 'k', chord: 'Control+F9' }]);
    await t.ft.advance(1000);
    const during = hotkeyRows(t.svc.all(), new Map()).rows[1].state;
    release([{ id: 'a/k', trigger: 'CTRL+F9' }]);
    await t.settle(pending);
    const after = hotkeyRows(t.svc.all(), new Map()).rows[1].state;
    check('HK-pending-bind: a portal chord reads portal_unassigned until the portal answers, then working', during === 'portal_unassigned' && after === 'working', `${during} ${after}`);
  }
  {
    const t = rig({ platform: 'win32' });
    await t.reg('a', { one: 'Control+Shift+F9', two: 'Control+Shift+F8' });
    const v = hotkeyRows(t.svc.all(), new Map());
    check('HK-counts: Windows chords count as direct', v.direct === 2 && v.portal === 0, JSON.stringify(v));
  }
  // ---- API 1.29.0 row 73: trigger on key release ----
  const F9 = 'Control+Shift+F9';
  {
    // the press starts a watch of the chord's own key; the binding fires once, when a read says up; the credit and the move credit come then
    const t = rig({ setting: 'x11' });
    const r = await t.regB('a', [{ id: 'x', chord: F9, trigger: 'release' }]);
    let down = true;
    t.b.keyDownImpl = ks => Promise.resolve(ks === keysym('F9') && down);
    const reads = t.b.keyDowns.length, cb = t.b.cbs.get(F9)!;
    cb();
    for (let i = 0; i < 15; i++) { await t.ft.advance(33); cb(); } // auto-repeat for 0.5 s
    const atHold = [t.pressed('a'), t.credits.has('a'), t.moveCredits.has('a')];
    down = false; await t.ft.advance(100);
    const readKeys = [...new Set(t.b.keyDowns.slice(reads))];
    check('HK-release-x11: a release binding fires once when the key goes up, never at the press; credit and move credit at the release; only the chord key is read',
      r[0].ok && r[0].path === 'x11' && r[0].trigger === 'release' && atHold.join() === '0,false,false' && t.pressed('a') === 1 && t.credits.has('a') && t.moveCredits.has('a')
      && readKeys.join() === String(keysym('F9')) && t.logs.includes('HOTKEY x11 pressed'), JSON.stringify([r, atHold, t.pressed('a'), readKeys]));
  }
  {
    const t = rig({ setting: 'x11' });
    await t.regB('a', [{ id: 'x', chord: F9, trigger: 'release' }]);
    const p = t.svc.testPress(F9, 'x11', 3000);
    await t.ft.advance(2500); const mid = t.pressed('a');
    await t.ft.advance(1000); const n = await p;
    const p2 = t.svc.testPress(F9, 'x11', 0); await t.ft.advance(200); const n2 = await p2;
    check('HK-release-one-per-hold: a 3 s hold with auto-repeat is one event, at the release; the next press is another', mid === 0 && n === 1 && n2 === 1 && t.pressed('a') === 2,
      `${mid} ${n} ${n2} ${t.pressed('a')}`);
  }
  {
    const w = rig({ platform: 'win32' });
    const r = await w.regB('a', [{ id: 'x', chord: F9, trigger: 'release' }, { id: 'y', chord: 'Control+Shift+F8' }]);
    // the test seam: testPress win32 runs the release watch, the hold read from the override
    const p = w.svc.testPress(F9, 'win32', 500);
    await w.ft.advance(300); const mid = w.pressed('a');
    await w.ft.advance(400); const n = await p;
    // the real WM_HOTKEY handler: GetAsyncKeyState of the chord's key (VK_F9 0x78) until it reads up
    let down = true;
    w.b.winKeyDownImpl = k => k === 0x78 && down;
    w.b.winHandler(w.b.winReg[0].id);
    await w.ft.advance(200); const held = w.pressed('a');
    down = false; await w.ft.advance(100);
    // a press binding on the same host still fires at WM_HOTKEY itself, synchronously
    const before = w.pressed('a');
    w.b.winHandler(w.b.winReg[1].id);
    const sync = w.pressed('a') - before;
    check('HK-release-win32: the testPress win32 seam runs the release watch; WM_HOTKEY polls GetAsyncKeyState(VK_F9) until up; a press binding is unchanged',
      r[0].trigger === 'release' && r[0].path === 'win32' && !('trigger' in r[1]) && mid === 0 && n === 1 && held === 1 && w.pressed('a') === 3 && sync === 1
      && [...new Set(w.b.winKeyDowns)].join() === '120', JSON.stringify([r, mid, n, held, w.pressed('a'), sync, [...new Set(w.b.winKeyDowns)]]));
  }
  {
    // The portal falls back to press in v1, never silently: the result says trigger press
    const t = rig({ setting: 'portal' });
    const r = await t.regB('a', [{ id: 'x', chord: F9, trigger: 'release' }]);
    const pid = t.b.portalCalls[0][0].id;
    t.b.portalHandler(pid, 'down'); await t.ft.advance(10);
    const atPress = t.pressed('a');
    t.b.portalHandler(pid, 'up'); await t.ft.advance(200);
    // auto: a chord the grab refused sits on the portal and says press; a grabbed one says release
    const u = rig({ setting: 'auto' });
    u.b.x11Accept = a => a !== 'Control+F6';
    const ru = await u.regB('a', [{ id: 'p', chord: 'Control+F6', trigger: 'release' }, { id: 'g', chord: 'Control+F5', trigger: 'release' }]);
    check('HK-release-portal-press: on the portal a release binding fires on press and its result says trigger press (never silent)',
      r[0].ok && r[0].path === 'portal' && r[0].trigger === 'press' && atPress === 1 && t.pressed('a') === 1 && t.svc.list('a')[0].trigger === 'press'
      && ru[0].path === 'portal' && ru[0].trigger === 'press' && ru[1].path === 'x11' && ru[1].trigger === 'release', JSON.stringify([r, ru]));
  }
  {
    // the first read fails: the binding fires at once, as a press, logged; the hold stays one press; the next press is another
    const t = rig({ setting: 'x11' });
    await t.regB('a', [{ id: 'x', chord: F9, trigger: 'release' }]);
    t.b.keyDownImpl = () => Promise.reject({ code: 'sidecar_down', message: 'down' });
    const cb = t.b.cbs.get(F9)!;
    cb(); await t.ft.advance(10);
    const atOnce = t.pressed('a');
    for (let i = 0; i < 30; i++) { await t.ft.advance(33); cb(); } // auto-repeat for 1 s
    const held = t.pressed('a');
    await t.ft.advance(2100); cb(); await t.ft.advance(10);
    // a reader that does not answer counts as unreadable too, after 250 ms
    const h = rig({ setting: 'x11' });
    await h.regB('a', [{ id: 'x', chord: F9, trigger: 'release' }]);
    h.b.keyDownImpl = () => new Promise<boolean>(() => {});
    h.b.cbs.get(F9)!(); await h.ft.advance(200);
    const hungEarly = h.pressed('a'); await h.ft.advance(100);
    // Windows: GetAsyncKeyState throws
    const w = rig({ platform: 'win32' });
    await w.regB('a', [{ id: 'x', chord: F9, trigger: 'release' }]);
    w.b.winHandler(w.b.winReg[0].id); await w.ft.advance(10);
    check('HK-release-unreadable: a first read that fails fires once at once, as a press, and logs it; a hung reader and Windows the same',
      atOnce === 1 && held === 1 && t.pressed('a') === 2 && t.logs.filter(l => l === 'HOTKEY release unreadable').length === 2
      && hungEarly === 0 && h.pressed('a') === 1 && h.logs.includes('HOTKEY release unreadable') && w.pressed('a') === 1 && w.logs.includes('HOTKEY release unreadable'),
      JSON.stringify([atOnce, held, t.pressed('a'), hungEarly, h.pressed('a'), w.pressed('a'), t.logs]));
  }
  {
    // a key held longer than the cap (10 s) fires nothing, logged; the next press fires
    const t = rig({ setting: 'x11' });
    await t.regB('a', [{ id: 'x', chord: F9, trigger: 'release' }]);
    const p = t.svc.testPress(F9, 'x11', 11000); await t.ft.advance(12000); const n = await p;
    const p2 = t.svc.testPress(F9, 'x11', 100); await t.ft.advance(300); const n2 = await p2;
    const w = rig({ platform: 'win32' });
    await w.regB('a', [{ id: 'x', chord: F9, trigger: 'release' }]);
    const pw = w.svc.testPress(F9, 'win32', 10500); await w.ft.advance(11000); const nw = await pw;
    check('HK-release-cap: a key held longer than 10 s fires nothing (logged); the next press fires',
      n === 0 && n2 === 1 && t.pressed('a') === 1 && t.logs.includes('HOTKEY release held too long') && nw === 0 && w.pressed('a') === 0, `${n} ${n2} ${nw} ${t.logs.join('|')}`);
  }
  {
    // the existing keep rule: a register that keeps the chord and changes only its trigger keeps the grab
    const t = rig({ setting: 'x11' });
    const r1 = await t.regB('a', [{ id: 'x', chord: F9 }]);
    const r2 = await t.regB('a', [{ id: 'x', chord: F9, trigger: 'release' }]);
    let down = true; t.b.keyDownImpl = () => Promise.resolve(down);
    t.b.cbs.get(F9)!(); await t.ft.advance(100); const held = t.pressed('a');
    down = false; await t.ft.advance(100); const released = t.pressed('a');
    const r3 = await t.regB('a', [{ id: 'x', chord: F9 }]);
    const w = rig({ platform: 'win32' });
    await w.regB('a', [{ id: 'x', chord: F9, trigger: 'release' }]);
    const rw = await w.regB('a', [{ id: 'x', chord: F9, trigger: 'press' }]);
    w.b.winHandler(w.b.winReg[0].id);
    check('HK-release-keep-grab: a register that changes only the trigger keeps the grab (no unregister, no new grab) and switches the mode',
      !('trigger' in r1[0]) && r2[0].trigger === 'release' && !('trigger' in r3[0]) && held === 0 && released === 1
      && t.b.x11Reg.length === 1 && t.b.x11Unreg.length === 0 && rw[0].trigger === 'press' && w.b.winReg.length === 1 && w.b.winUnreg.length === 0 && w.pressed('a') === 1,
      JSON.stringify([r1, r2, r3, t.b.x11Reg, t.b.x11Unreg, rw, w.b.winReg, w.b.winUnreg]));
  }
  {
    // the default stays today's press path: no trigger (or press) fires while the key is still down, also on cynod's keypad grab
    const t = rig({ setting: 'x11' });
    const r = await t.regB('a', [{ id: 'x', chord: F9 }, { id: 'y', chord: 'Control+Shift+F8', trigger: 'press' }]);
    t.b.keyDownImpl = () => Promise.resolve(true);
    t.b.cbs.get(F9)!(); await t.ft.advance(10); const x = t.pressed('a');
    t.b.cbs.get('Control+Shift+F8')!(); await t.ft.advance(10); const y = t.pressed('a') - x;
    const k = rig({ setting: 'x11' });
    await k.regB('a', [{ id: 'n', chord: 'Num5' }]);
    k.b.keyDownImpl = () => Promise.resolve(true);
    k.b.keypadHandler(k.b.keypadCalls[0][0].id); await k.ft.advance(10);
    const nm = rig({ setting: 'x11', noMove: true });
    await nm.regB('a', [{ id: 'x', chord: F9 }]);
    const n = await nm.svc.testPress(F9, 'x11', 0);
    check('HK-press-default-unchanged: no trigger (or press) fires at the press while the key is down; no trigger in the result unless asked; a press grants the move credit; the move credit is optional',
      !('trigger' in r[0]) && r[1].trigger === 'press' && x === 1 && y === 1 && k.pressed('a') === 1 && t.moveCredits.has('a') && n === 1 && nm.pressed('a') === 1,
      JSON.stringify([r, x, y, k.pressed('a'), n]));
  }
  {
    const t = rig();
    const codes = await Promise.all(['up', 5, null, 'Release', ''].map(v => codeOf(t.svc.register('a', () => {}, [{ id: 'x', chord: 'Control+F1', trigger: v }]))));
    const ok = await t.svc.register('a', () => {}, [{ id: 'x', chord: 'Control+F1', trigger: 'release' }, { id: 'y', chord: 'Control+F2', trigger: 'press' }, { id: 'z', chord: 'Control+F3', trigger: undefined }]);
    check('HK-trigger-bad-params: a trigger other than press or release is bad_params; absent, press and release pass',
      codes.every(c => c === 'bad_params') && ok.length === 3 && ok.every(x => x.ok) && ok[0].trigger === 'release' && ok[1].trigger === 'press' && !('trigger' in ok[2]), `${codes.join()} ${JSON.stringify(ok)}`);
  }
  {
    const t = rig({ setting: 'x11' });
    await t.reg('b', { held: 'Control+F9' });
    t.b.x11Accept = a => a !== 'Control+F8';
    const r = await t.regB('a', [{ id: 'dup', chord: 'Control+F9', trigger: 'release' }, { id: 'no', chord: 'Control+F8', trigger: 'release' }, { id: 'bad', chord: 'Super+F1', trigger: 'release' }]);
    check('HK-release-not-ok: a refused binding carries no trigger', r.every(x => !x.ok && !('trigger' in x)), JSON.stringify(r));
  }
  {
    const t = rig({ setting: 'x11' });
    await t.regB('a', [{ id: 'x', chord: F9, trigger: 'release', label: 'Cycle' }]);
    t.setSetting('portal'); t.svc.settingsChanged(); await t.ft.advance(1500);
    const onPortal = t.svc.list('a')[0];
    t.setSetting('x11'); t.svc.settingsChanged(); await t.ft.advance(1500);
    const back = t.svc.list('a')[0];
    check('HK-release-setting-moves: a hotkey path change keeps the trigger (the portal says press, the grab release again)',
      onPortal.path === 'portal' && onPortal.trigger === 'press' && back.path === 'x11' && back.trigger === 'release' && t.svc.all()[0].label === 'Cycle', JSON.stringify([onPortal, back]));
  }
  {
    // cynod's keypad grab watches KP_5 the same way; a chord let go while its key is held never fires at the release
    const t = rig({ setting: 'x11' });
    await t.regB('a', [{ id: 'n', chord: 'Num5', trigger: 'release' }]);
    const id = t.b.keypadCalls[0][0].id;
    let down = true; t.b.keyDownImpl = ks => Promise.resolve(ks === 0xffb5 && down);
    t.b.keypadHandler(id);
    for (let i = 0; i < 10; i++) { await t.ft.advance(33); t.b.keypadHandler(id); }
    const held = t.pressed('a');
    down = false; await t.ft.advance(100);
    const c = rig({ setting: 'x11' });
    await c.regB('a', [{ id: 'x', chord: F9, trigger: 'release' }]);
    let cdown = true; c.b.keyDownImpl = () => Promise.resolve(cdown);
    c.b.cbs.get(F9)!(); await c.ft.advance(100);
    await c.settle(c.svc.clear('a')); cdown = false; await c.ft.advance(200);
    check('HK-release-keypad: the keypad grab watches KP_5 the same way; a chord released mid-hold fires nothing', held === 0 && t.pressed('a') === 1 && c.pressed('a') === 0,
      `${held} ${t.pressed('a')} ${c.pressed('a')}`);
  }
}

async function main() {
  {
    // held 5 s (longer than the 2 s timeout), auto-repeat every 33 ms -> exactly one cycle; release -> next press cycles
    const ft = fakeTime(); let down = true, runs = 0;
    const g = createRepeatGate({ isDown: async () => down, now: ft.now, wait: ft.wait });
    g.trigger(async () => { runs++; });
    for (let ms = 0; ms < 5000; ms += 33) { await ft.advance(33); g.trigger(async () => { runs++; }); }
    check('hold 5 s with auto-repeat: exactly one cycle', runs === 1, `runs=${runs}`);
    down = false; await ft.advance(200);
    check('release then press: second cycle', g.trigger(async () => { runs++; }).fired && runs === 2, `runs=${runs}`);
  }
  {
    // key state unreadable: a 5 s hold with auto-repeat is still one cycle (repeats renew the deadline); after the
    // repeats stop, the gate re-opens 2 s after the last one
    const ft = fakeTime(); let runs = 0;
    const g = createRepeatGate({ isDown: async () => { throw new Error('cynod down'); }, now: ft.now, wait: ft.wait });
    g.trigger(async () => { runs++; });
    for (let ms = 0; ms < 5000; ms += 33) { await ft.advance(33); g.trigger(async () => { runs++; }); }
    check('read failure, 5 s hold: one cycle', runs === 1, `runs=${runs}`);
    await ft.advance(1900);
    check('read failure: still closed 1.9 s after the last repeat', !g.trigger(async () => { runs++; }).fired);
    await ft.advance(2100);
    check('read failure: re-opens after the timeout', g.trigger(async () => { runs++; }).fired && runs === 2, `runs=${runs}`);
  }
  {
    // a reader that never answers cannot keep the gate closed past the timeout
    const ft = fakeTime(); let runs = 0;
    const g = createRepeatGate({ isDown: () => new Promise<boolean>(() => {}), now: ft.now, wait: ft.wait });
    g.trigger(async () => { runs++; });
    await ft.advance(1500);
    check('hung reader: closed before the timeout', !g.trigger(async () => { runs++; }).fired);
    await ft.advance(2100);
    check('hung reader: re-opens after the timeout', g.trigger(async () => { runs++; }).fired && runs === 2, `runs=${runs}`);
  }
  {
    // a hung or failing action does not hold the gate either
    const ft = fakeTime();
    const g = createRepeatGate({ isDown: async () => false, now: ft.now, wait: ft.wait });
    g.trigger(() => new Promise<void>(() => {}));
    await ft.advance(100);
    check('hung action: gate re-opens once the key is up', g.trigger(async () => { throw new Error('boom'); }).fired);
    await ft.advance(100);
    check('failing action releases the gate', g.trigger(async () => {}).fired);
  }
  check('DWM_THUMBNAIL_PROPERTIES is packed to 45 bytes', koffi.sizeof(PROPS) === PROPS_SIZE && PROPS_SIZE === 45, String(koffi.sizeof(PROPS)));

  await hotkeyTests();
  suite.end();
  process.exit();
}
void main();
