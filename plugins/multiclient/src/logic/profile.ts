// Profile defaults and the strict validator. A stored or imported profile is never trusted: migrateProfile rebuilds it field by field.
import type { Anchor9, CharKey, CycleGroup, LinkedOverride, OverlayKey, Profile, Rect, Region, Size, StatusLook } from './types.js';
import { BAND_DEFAULT, LIMITS, OUTLINE_DEFAULT, PLACEHOLDER_DEFAULT } from './limits.js';
import { isCharKey, isOverlayKey, isProfileId } from './ids.js';
import { HOST_ID } from './linked.js';

const ANCHORS: readonly Anchor9[] = ['tl', 't', 'tr', 'l', 'c', 'r', 'bl', 'b', 'br'];
const LABEL_PX: readonly [number, number] = [8, 48];
const LOOKS: readonly StatusLook[] = ['chip', 'strip', 'badges'];
const STR_MAX = 64; // chords, font names

export function defaultProfile(id: string, name: string): Profile {
  return {
    v: 1, id, name, accent: '#4aa3ff',
    size: { width: 320, height: 180 }, sizes: {},
    label: { show: true, anchor: 'tl', color: '#ffffff', font: 'sans-serif', px: 14, bg: BAND_DEFAULT.bg, bgOpacity: BAND_DEFAULT.opacity },
    highlight: { on: true, width: 2, color: '#4aa3ff', perChar: {} },
    hide: { activeClient: false, onlyWhenEveActive: false, login: false, chars: [] },
    opacity: 1, locked: false, zoomAnchor: 'c', layoutMode: 'flat',
    groups: [], look: 'chip',
    bindings: { activate: {}, loginCycle: [], minimizeAll: [], toggleHide: [], focusUrgent: [] },
  };
}

export function newProfileId(taken: readonly string[]): string {
  for (;;) {
    const id = 'p' + Math.floor(Math.random() * 36 ** 6).toString(36);
    if (!taken.includes(id)) return id;
  }
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const own = (o: Rec, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);
const isColor = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);

const REGION_SIZE_MAX = 8192; // same bounds as an imported layout rect (transfer.ts)
const REGION_POS_MAX = 100000;
/** A region's rect when it has finite numbers, a positive size and sane bounds; the same object shape, nothing else carried. */
function regionRect(v: unknown): Rect | null {
  if (!isRec(v)) return null;
  const x = own(v, 'x'), y = own(v, 'y'), w = own(v, 'width'), h = own(v, 'height');
  if (typeof x !== 'number' || typeof y !== 'number' || typeof w !== 'number' || typeof h !== 'number') return null;
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0 || w > REGION_SIZE_MAX || h > REGION_SIZE_MAX || Math.abs(x) > REGION_POS_MAX || Math.abs(y) > REGION_POS_MAX) return null;
  return { x, y, width: w, height: h };
}

export function migrateProfile(raw: unknown): { ok: true; profile: Profile; changed: boolean } | { ok: false; error: 'invalid' | 'newer' } {
  if (!isRec(raw)) return { ok: false, error: 'invalid' };
  const v = own(raw, 'v');
  if (typeof v === 'number' && v > 1) return { ok: false, error: 'newer' };
  const id = own(raw, 'id');
  const name = own(raw, 'name');
  if (v !== 1 || !isProfileId(id) || typeof name !== 'string') return { ok: false, error: 'invalid' };

  let changed = false;
  const mark = (): void => { changed = true; };
  /** A record to read from; anything else counts as dropped and reads as empty. Unknown own keys count as dropped. */
  const section = (x: unknown, known: readonly string[]): Rec => {
    if (x === undefined) { mark(); return {}; }
    if (!isRec(x)) { mark(); return {}; }
    if (Object.keys(x).some((k) => !known.includes(k))) mark();
    return x;
  };
  const bool = (x: unknown, d: boolean): boolean => { if (typeof x === 'boolean') return x; mark(); return d; };
  const num = (x: unknown, d: number, [lo, hi]: readonly [number, number] | readonly number[], round = false): number => {
    if (typeof x !== 'number' || !Number.isFinite(x)) { mark(); return d; }
    let n = Math.min(Math.max(x, lo), hi);
    if (round) n = Math.round(n);
    if (n !== x) mark();
    return n;
  };
  const str = (x: unknown, d: string, max: number): string => {
    if (typeof x !== 'string') { mark(); return d; }
    if (x.length > max) { mark(); return x.slice(0, max); }
    return x;
  };
  const color = (x: unknown, d: string): string => { if (isColor(x)) return x; mark(); return d; };
  const oneOf = <T extends string>(x: unknown, set: readonly T[], d: T): T => { if (typeof x === 'string' && (set as readonly string[]).includes(x)) return x as T; mark(); return d; };
  const list = (x: unknown): unknown[] => { if (Array.isArray(x)) return x; mark(); return []; };
  const chords = (x: unknown, budget: { left: number }): string[] => {
    const out: string[] = [];
    for (const c of list(x)) {
      if (typeof c !== 'string' || c.length === 0 || c.length > STR_MAX || out.length >= LIMITS.chordsPerAction || budget.left <= 0 || out.includes(c)) { mark(); continue; }
      out.push(c); budget.left--;
    }
    return out;
  };
  const size = (x: unknown, d: Size): Size => {
    const s = section(x, ['width', 'height']);
    return {
      width: num(own(s, 'width'), d.width, [LIMITS.sizeMin.width, LIMITS.sizeMax.width], true),
      height: num(own(s, 'height'), d.height, [LIMITS.sizeMin.height, LIMITS.sizeMax.height], true),
    };
  };
  const charKeys = (x: unknown, cap: number): CharKey[] => {
    const out: CharKey[] = [];
    for (const k of list(x)) {
      if (!isCharKey(k) || out.length >= cap || out.includes(k)) { mark(); continue; }
      out.push(k);
    }
    return out;
  };

  const d = defaultProfile(id, '');
  const top = section(raw, ['v', 'id', 'name', 'accent', 'size', 'sizes', 'label', 'highlight', 'hide', 'opacity', 'locked', 'zoomAnchor', 'layoutMode', 'groups', 'linked', 'bindings', 'look', 'zoomAnchors', 'placeholder', 'regions', 'regionOf', 'hotkeyTrigger', 'other']);
  const nm = str(name, '', LIMITS.nameChars);

  const lab = section(own(top, 'label'), ['show', 'anchor', 'color', 'font', 'px', 'bg', 'bgOpacity', 'outlineColor', 'outlineWidth']);
  const label: Profile['label'] = {
    show: bool(own(lab, 'show'), d.label.show), anchor: oneOf(own(lab, 'anchor'), ANCHORS, d.label.anchor),
    color: color(own(lab, 'color'), d.label.color), font: str(own(lab, 'font'), d.label.font, STR_MAX),
    px: num(own(lab, 'px'), d.label.px, LABEL_PX, true),
    bg: color(own(lab, 'bg'), d.label.bg), bgOpacity: num(own(lab, 'bgOpacity'), d.label.bgOpacity, LIMITS.bandOpacity, true),
  };

  // Outline (added after the first stored profiles): absent reads as none and is not a change; width 0 (or a bad value) drops both fields.
  const owRaw = own(lab, 'outlineWidth');
  const ocRaw = own(lab, 'outlineColor');
  if (owRaw === undefined) { if (ocRaw !== undefined) mark(); }
  else {
    const ow = num(owRaw, 0, LIMITS.outlineWidth, true);
    if (ow > 0) {
      label.outlineWidth = ow;
      label.outlineColor = ocRaw === undefined ? (mark(), OUTLINE_DEFAULT.color) : color(ocRaw, OUTLINE_DEFAULT.color);
    } else mark();
  }

  const hl = section(own(top, 'highlight'), ['on', 'width', 'color', 'perChar']);
  const perChar: Record<CharKey, string> = {};
  const pcRaw = own(hl, 'perChar');
  if (isRec(pcRaw)) {
    for (const [k, c] of Object.entries(pcRaw)) {
      if (!isCharKey(k) || !isColor(c) || Object.keys(perChar).length >= LIMITS.overlays) { mark(); continue; }
      perChar[k] = c;
    }
  } else mark();
  const highlight = { on: bool(own(hl, 'on'), d.highlight.on), width: num(own(hl, 'width'), d.highlight.width, LIMITS.highlightWidth, true), color: color(own(hl, 'color'), d.highlight.color), perChar };

  const hd = section(own(top, 'hide'), ['activeClient', 'onlyWhenEveActive', 'login', 'chars']);
  const hide = {
    activeClient: bool(own(hd, 'activeClient'), false), onlyWhenEveActive: bool(own(hd, 'onlyWhenEveActive'), false),
    login: bool(own(hd, 'login'), false), chars: charKeys(own(hd, 'chars'), LIMITS.overlays),
  };

  const sizes: Record<string, Size> = {};
  const szRaw = own(top, 'sizes');
  if (isRec(szRaw)) {
    let chars = 0; // `login` is one extra scope next to the character keys, so the cap counts character keys only (login + LIMITS.overlays), whatever the order
    for (const [k, s] of Object.entries(szRaw)) {
      if ((!isCharKey(k) && k !== 'login') || (k !== 'login' && chars >= LIMITS.overlays)) { mark(); continue; }
      if (k !== 'login') chars++;
      sizes[k] = size(s, d.size);
    }
  } else mark();

  const groups: CycleGroup[] = [];
  const budget = { left: LIMITS.bindings }; // chords across all of the profile's bindings
  for (const g of list(own(top, 'groups'))) {
    if (!isRec(g) || groups.length >= LIMITS.groups || !isProfileId(own(g, 'id')) || groups.some((x) => x.id === own(g, 'id'))) { mark(); continue; }
    const gs = section(g, ['id', 'name', 'members', 'forward', 'backward', 'includeLogin']);
    groups.push({
      id: own(gs, 'id') as string, name: str(own(gs, 'name'), '', LIMITS.nameChars), members: charKeys(own(gs, 'members'), LIMITS.members),
      forward: chords(own(gs, 'forward'), budget), backward: chords(own(gs, 'backward'), budget), includeLogin: bool(own(gs, 'includeLogin'), false),
    });
  }

  // Host groups the user gave an order or hotkeys here (added after the first stored profiles): an absent key reads as none and is not a change; an empty list is
  // not kept (the key is written only when there is an entry, so a profile of the 0.1.0 shape saves unchanged). Spent from the chord budget after the own groups.
  const linked: LinkedOverride[] = [];
  const linkedRaw = own(top, 'linked');
  if (linkedRaw !== undefined) {
    for (const e of list(linkedRaw)) {
      if (!isRec(e) || linked.length >= LIMITS.linked || typeof own(e, 'host') !== 'string' || !HOST_ID.test(own(e, 'host') as string) || linked.some((x) => x.host === own(e, 'host'))) { mark(); continue; }
      const es = section(e, ['host', 'name', 'order', 'forward', 'backward']);
      linked.push({ host: own(es, 'host') as string, name: str(own(es, 'name'), '', LIMITS.nameChars), order: charKeys(own(es, 'order'), LIMITS.members), forward: chords(own(es, 'forward'), budget), backward: chords(own(es, 'backward'), budget) });
    }
    if (linked.length === 0) mark();
  }

  const bd = section(own(top, 'bindings'), ['activate', 'loginCycle', 'minimizeAll', 'toggleHide', 'focusUrgent', 'undo', 'restorePositions']);
  const activate: Record<CharKey, string[]> = {};
  const actRaw = own(bd, 'activate');
  if (isRec(actRaw)) {
    for (const [k, c] of Object.entries(actRaw)) {
      if (!isCharKey(k) || Object.keys(activate).length >= LIMITS.bindings) { mark(); continue; }
      activate[k] = chords(c, budget);
    }
  } else mark();
  const bindings = { activate, loginCycle: chords(own(bd, 'loginCycle'), budget), minimizeAll: chords(own(bd, 'minimizeAll'), budget), toggleHide: chords(own(bd, 'toggleHide'), budget),
    // Added after the first stored profiles: an absent key reads as no chord and is not a change (the next save writes it).
    focusUrgent: own(bd, 'focusUrgent') === undefined ? [] : chords(own(bd, 'focusUrgent'), budget) };
  // Row 42 (after the first stored profiles): an absent undo key is none and no change; an empty list is not written (a change).
  if (own(bd, 'undo') !== undefined) {
    const undo = chords(own(bd, 'undo'), budget);
    if (undo.length > 0) (bindings as Profile['bindings']).undo = undo; else mark();
  }
  // Row 53: same rule as undo.
  if (own(bd, 'restorePositions') !== undefined) {
    const restore = chords(own(bd, 'restorePositions'), budget);
    if (restore.length > 0) (bindings as Profile['bindings']).restorePositions = restore; else mark();
  }
  // Only 'release' is stored; absent is press and no change. Any other value is dropped and marked.
  const trig = own(top, 'hotkeyTrigger');
  const hotkeyTrigger = trig === 'release' ? 'release' as const : undefined;
  if (trig !== undefined && hotkeyTrigger === undefined) mark();

  // Previews of other programs (row 2): only `{ show: true }` is kept; absent is off and no change, anything else is dropped and marked.
  const otherRaw = own(top, 'other');
  const otherOn = isRec(otherRaw) && Object.keys(otherRaw).length === 1 && own(otherRaw, 'show') === true;
  if (otherRaw !== undefined && !otherOn) mark();

  // Per-character zoom anchors and the colour box (added after the first stored profiles): absent reads as none and is not a change; empty or default is not written.
  const zoomAnchors: Record<CharKey, Anchor9> = {};
  const zaRaw = own(top, 'zoomAnchors');
  if (zaRaw !== undefined) {
    if (isRec(zaRaw)) {
      for (const [k, a] of Object.entries(zaRaw)) {
        if (!isCharKey(k) || typeof a !== 'string' || !ANCHORS.includes(a as Anchor9) || Object.keys(zoomAnchors).length >= LIMITS.overlays) { mark(); continue; }
        zoomAnchors[k] = a as Anchor9;
      }
    } else mark();
    if (Object.keys(zoomAnchors).length === 0) mark();
  }
  let placeholder: Profile['placeholder'];
  const phRaw = own(top, 'placeholder');
  if (phRaw !== undefined) {
    const ph = section(phRaw, ['all', 'color', 'chars']);
    const chars: Record<CharKey, string> = {};
    const chRaw = own(ph, 'chars');
    if (isRec(chRaw)) {
      for (const [k, c] of Object.entries(chRaw)) {
        if (!isCharKey(k) || !isColor(c) || Object.keys(chars).length >= LIMITS.overlays) { mark(); continue; }
        chars[k] = c;
      }
    } else mark();
    const all = bool(own(ph, 'all'), false);
    const col = color(own(ph, 'color'), PLACEHOLDER_DEFAULT.color);
    if (all || col !== PLACEHOLDER_DEFAULT.color || Object.keys(chars).length > 0) placeholder = { all, color: col, chars };
    else mark();
  }

  // Regions and the docks (added after the first stored profiles): absent reads as none and is not a change; an empty list is not kept.
  // Only the shape is checked here (finite, positive size, bounded); that a region lies on a display is the UI and host check.
  const regions: Region[] = [];
  const regionsRaw = own(top, 'regions');
  if (regionsRaw !== undefined) {
    for (const e of list(regionsRaw)) {
      const rect = isRec(e) ? regionRect(own(e, 'rect')) : null;
      if (rect !== null && isRec(e) && Object.keys(own(e, 'rect') as object).some((k) => k !== 'x' && k !== 'y' && k !== 'width' && k !== 'height')) mark(); // extra keys on the stored rect were dropped
      if (!isRec(e) || regions.length >= LIMITS.regions || !isProfileId(own(e, 'id')) || regions.some((x) => x.id === own(e, 'id')) || rect === null) { mark(); continue; }
      const es = section(e, ['id', 'name', 'rect']);
      regions.push({ id: own(es, 'id') as string, name: str(own(es, 'name'), '', LIMITS.nameChars), rect });
    }
    if (regions.length === 0) mark();
  }
  const regionOf: Record<OverlayKey, string> = {};
  const roRaw = own(top, 'regionOf');
  if (roRaw !== undefined) {
    if (isRec(roRaw)) {
      for (const [k, id] of Object.entries(roRaw)) {
        if (!isOverlayKey(k) || typeof id !== 'string' || !regions.some((x) => x.id === id) || Object.keys(regionOf).length >= LIMITS.overlays) { mark(); continue; }
        regionOf[k] = id;
      }
    } else mark();
    if (Object.keys(regionOf).length === 0) mark();
  }

  const profile: Profile = {
    v: 1, id, name: nm, accent: color(own(top, 'accent'), d.accent),
    size: size(own(top, 'size'), d.size), sizes, label, highlight, hide,
    opacity: num(own(top, 'opacity'), d.opacity, LIMITS.opacity), locked: bool(own(top, 'locked'), false),
    zoomAnchor: oneOf(own(top, 'zoomAnchor'), ANCHORS, d.zoomAnchor), layoutMode: oneOf(own(top, 'layoutMode'), ['flat', 'perActive'] as const, d.layoutMode),
    groups, ...(linked.length > 0 ? { linked } : {}), bindings,
    ...(Object.keys(zoomAnchors).length > 0 ? { zoomAnchors } : {}), ...(placeholder ? { placeholder } : {}),
    ...(hotkeyTrigger !== undefined ? { hotkeyTrigger } : {}), ...(otherOn ? { other: { show: true } } : {}), ...(regions.length > 0 ? { regions } : {}), ...(Object.keys(regionOf).length > 0 ? { regionOf } : {}),
    // Added after the first stored profiles: an absent key reads as chip and is not a change; an unknown value is.
    look: own(top, 'look') === undefined ? 'chip' : oneOf(own(top, 'look'), LOOKS, 'chip'),
  };
  return { ok: true, profile, changed };
}
