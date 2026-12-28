// --test=overlay-rect: the rect an overlay window is placed at, against Electron's own report of it (the rule of MC-overlay-bounds-exact,
// without the fake EVE or xdotool, so it also runs on Windows, where a fractional display scale makes the OS grow a new window by up to
// 5 px; test.ps1 -Gui runs it). The host's getBounds() is exact; Electron's report is within 1 DIP of the placed rect.
// Prints only numbers: a scale factor and rects.
import { screen } from 'electron';
import type { Rect } from '@eve-cyno/plugin-api';
import { ElectronOverlayWindow } from './overlaywin';
import { done } from './testmodes';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const J = JSON.stringify;

/** The first way `e` (Electron's report) is further than 1 DIP from `want` ('' when it is not). Same rule as MC-overlay-bounds-exact. */
export function rectDrift(e: Rect, want: Rect): string {
  return Math.abs(e.x - want.x) > 1 || Math.abs(e.y - want.y) > 1 || Math.abs(e.x + e.width - want.x - want.width) > 1 || Math.abs(e.y + e.height - want.y - want.height) > 1
    ? `Electron reports ${J(e)}, asked ${J(want)}` : '';
}

export async function runOverlayRectTest(): Promise<void> {
  setTimeout(() => done(false, 'timeout'), 60_000);
  const wins: ElectronOverlayWindow[] = [];
  try {
    const displays = screen.getAllDisplays();
    if (displays.length === 0) return done(false, 'no display');
    const findings: string[] = [];
    for (const [i, d] of displays.entries()) {
      const wa = d.workArea;
      console.log(`INFO overlay-rect display ${i} scale=${d.scaleFactor} workArea=${J(wa)}`);
      const base: Rect = { x: wa.x + 40, y: wa.y + 40, width: 384, height: 216 };
      const win = new ElectronOverlayWindow({ bounds: base, title: 'EVE-Cyno overlay - rect test' });
      wins.push(win);
      win.showInactive();
      await sleep(400);
      const steps: [string, Rect][] = [
        ['after creation', base],
        ['odd size', { x: base.x + 11, y: base.y + 7, width: 385, height: 217 }],
        ['wide', { x: base.x + 3, y: base.y + 3, width: 640, height: 360 }],
        ['small', { x: base.x + 100, y: base.y + 60, width: 97, height: 55 }],
      ];
      for (const [what, want] of steps) {
        if (what !== 'after creation') { win.setBounds(want); await sleep(250); }
        if (J(win.getBounds()) !== J(want)) findings.push(`display ${i} ${what}: getBounds is ${J(win.getBounds())}`);
        const drift = rectDrift(win.base.getBounds(), want);
        if (drift) findings.push(`display ${i} ${what}: ${drift}`);
      }
    }
    for (const w of wins) w.close();
    if (findings.length) return done(false, findings.join(' | '));
    console.log(`PASS overlay-rect: ${wins.length} window(s)`);
    done(true);
  } catch (e) {
    for (const w of wins) { try { w.close(); } catch { /* best effort */ } }
    done(false, String((e as Error)?.message ?? e).slice(0, 300));
  }
}
