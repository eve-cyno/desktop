import { defaultProfile } from '../src/logic/profile.js';
import type { Profile } from '../src/logic/types.js';

export const hex = (c: string): string => c.repeat(32);
export const KEYS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'].map(hex);

/** A full valid v1 profile (JSON round-tripped so tests may mutate it freely). */
export function v1(): Profile {
  const p = defaultProfile('p1abc', 'Main');
  p.sizes = { [KEYS[0]]: { width: 400, height: 225 }, login: { width: 200, height: 112 } };
  p.highlight.perChar = { [KEYS[0]]: '#ff0000' };
  p.hide.chars = [KEYS[1]];
  p.groups = [{ id: 'g1', name: 'Miners', members: [KEYS[0], KEYS[1]], forward: ['Ctrl+Alt+Right'], backward: ['Ctrl+Alt+Left'], includeLogin: true }];
  p.bindings = { activate: { [KEYS[0]]: ['F1'] }, loginCycle: ['F9'], minimizeAll: ['F10'], toggleHide: ['F11'], focusUrgent: ['F12'] };
  return JSON.parse(JSON.stringify(p)) as Profile;
}

/** 10 clients, 5 groups. */
export function big(): Profile {
  const p = defaultProfile('pbig', 'Big');
  for (const k of KEYS) {
    p.sizes[k] = { width: 320, height: 180 };
    p.highlight.perChar[k] = '#00ff00';
    p.bindings.activate[k] = ['Ctrl+Alt+Shift+F1', 'Ctrl+Alt+Shift+F2'];
  }
  p.hide.chars = KEYS.slice();
  p.groups = [0, 1, 2, 3, 4].map((i) => ({ id: `g${i}`, name: `Group number ${i}`, members: KEYS.slice(), forward: ['Ctrl+Alt+Right'], backward: ['Ctrl+Alt+Left'], includeLogin: false }));
  return p;
}
