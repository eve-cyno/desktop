// The user's appearance settings: the chosen theme, one accent per theme, fonts per role, density and the bundled
// packages turned on. Persisted as <userData>/appearance.json ({version: 1, theme, accents, fonts, density, motion, textSize, bundled}).
// Writes are atomic. A corrupt file is quarantined and the defaults are used. A busy file (Windows lock) is never
// overwritten: the store is read-only for the session and `set` throws `unavailable`. Pure (no Electron). Never logs a value.
// `motion` and `textSize` came after build 0.1.0; the version stays 1, so 0.1.0 still reads the file and ignores the keys it does not know.
import { readJsonDetailed, writeFileAtomic } from '../atomicfile';
import type { ReadIO } from '../atomicfile';
import { coded } from '../errors';
import { DEFAULT_TEXT_SIZE, TEXT_SIZES, isTextSize, normalizeTextSize } from '../textsize';
import type { TextSize } from '../textsize';
import { FONT_NAMES } from './roles';
import type { FontKey, FontRole } from './roles';
import { MAX_PACKAGES, VARIANT_ID_RE, isPackageId, isThemeKey } from './package';

/** The limit: the oldest accent is dropped first. */
export const MAX_ACCENTS = 64;

export type MotionLevel = 'full' | 'reduced' | 'off';
export type MotionChoice = MotionLevel | null;
export const isMotionLevel = (v: unknown): v is MotionLevel => v === 'full' || v === 'reduced' || v === 'off';

export interface AppearanceData {
  theme: string;
  accents: Record<string, string>;
  fonts: Record<FontRole, FontKey | null>;
  density: 'normal' | 'compact';
  /** The motion level the user chose; null follows the system. */
  motion: MotionChoice;
  /** The text size in percent, one of `TEXT_SIZES`; 100 by default. */
  textSize: TextSize;
  bundled: string[];
}

const ROLES: readonly FontRole[] = ['display', 'body', 'mono'];
const FONT_KEYS: ReadonlySet<string> = new Set(Object.values(FONT_NAMES));
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isFontKey = (v: unknown): v is FontKey => typeof v === 'string' && FONT_KEYS.has(v);
const isVariantId = (v: unknown): v is string => typeof v === 'string' && VARIANT_ID_RE.test(v);

export const APPEARANCE_DEFAULTS: Readonly<AppearanceData> = Object.freeze({
  theme: 'cyno',
  accents: Object.freeze({}) as Record<string, string>,
  fonts: Object.freeze({ display: null, body: null, mono: null }) as Record<FontRole, FontKey | null>,
  density: 'normal',
  motion: null,
  textSize: DEFAULT_TEXT_SIZE,
  bundled: Object.freeze([]) as unknown as string[],
});

const fresh = (): AppearanceData => ({ theme: 'cyno', accents: {}, fonts: { display: null, body: null, mono: null }, density: 'normal', motion: null, textSize: DEFAULT_TEXT_SIZE, bundled: [] });
const copy = (d: AppearanceData): AppearanceData =>
  ({ theme: d.theme, accents: { ...d.accents }, fonts: { ...d.fonts }, density: d.density, motion: d.motion, textSize: d.textSize, bundled: [...d.bundled] });

/** The accents map without its oldest entries beyond the cap (insertion order is age). */
const capped = (a: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(a).slice(-MAX_ACCENTS));

/** A stored file read leniently: a bad field falls back to its default, it never refuses the file. */
function lenient(o: Record<string, unknown>): AppearanceData {
  const d = fresh();
  if (typeof o.theme === 'string' && isThemeKey(o.theme)) d.theme = o.theme;
  if (isObj(o.accents)) {
    const a: Record<string, string> = {};
    for (const [k, v] of Object.entries(o.accents)) if (isThemeKey(k) && k !== 'cyno' && isVariantId(v)) a[k] = v;
    d.accents = capped(a);
  }
  if (isObj(o.fonts)) for (const r of ROLES) { const v = o.fonts[r]; if (isFontKey(v)) d.fonts[r] = v; }
  if (o.density === 'compact') d.density = 'compact';
  if (isMotionLevel(o.motion)) d.motion = o.motion;
  // Missing or not a number: 100; otherwise clamped and snapped to the nearest step, so a size a later build added reads as the nearest known one.
  d.textSize = normalizeTextSize(o.textSize);
  if (Array.isArray(o.bundled)) d.bundled = [...new Set(o.bundled.filter((x): x is string => typeof x === 'string' && isPackageId(x)))].slice(0, MAX_PACKAGES);
  return d;
}

const bad = (msg: string) => coded('bad_params', `appearance: ${msg}`);

/** A patch checked field by field; every problem is `bad_params`. Returns the fields to apply. */
function checkPatch(p: unknown): Partial<AppearanceData> {
  if (!isObj(p)) throw bad('not an object');
  const out: Partial<AppearanceData> = {};
  for (const k of Object.keys(p)) {
    const v = p[k];
    switch (k) {
      case 'theme':
        if (typeof v !== 'string' || !isThemeKey(v)) throw bad('theme: not a theme key');
        out.theme = v;
        break;
      case 'accents': {
        if (!isObj(v)) throw bad('accents: not an object');
        const a: Record<string, string> = {};
        for (const [tk, av] of Object.entries(v)) {
          if (!isThemeKey(tk) || tk === 'cyno') throw bad('accents: not a theme key');
          if (!isVariantId(av)) throw bad('accents: not an accent id');
          a[tk] = av;
        }
        out.accents = a;
        break;
      }
      case 'fonts': {
        if (!isObj(v)) throw bad('fonts: not an object');
        const f: Partial<Record<FontRole, FontKey | null>> = {};
        for (const [r, fv] of Object.entries(v)) {
          if (!(ROLES as readonly string[]).includes(r)) throw bad('fonts: unknown role');
          if (fv !== null && !isFontKey(fv)) throw bad(`fonts.${r}: not a font`);
          f[r as FontRole] = fv;
        }
        out.fonts = f as Record<FontRole, FontKey | null>;
        break;
      }
      case 'density':
        if (v !== 'normal' && v !== 'compact') throw bad('density: not normal or compact');
        out.density = v;
        break;
      case 'motion':
        if (v !== null && !isMotionLevel(v)) throw bad('motion: not full, reduced, off or null');
        out.motion = v;
        break;
      case 'textSize':
        if (!isTextSize(v)) throw bad(`textSize: not one of ${TEXT_SIZES.join(', ')}`);
        out.textSize = v;
        break;
      case 'bundled':
        if (!Array.isArray(v) || !v.every(x => typeof x === 'string' && isPackageId(x))) throw bad('bundled: not a list of package ids');
        out.bundled = [...new Set(v as string[])].slice(0, MAX_PACKAGES);
        break;
      default: throw bad('unknown field');
    }
  }
  return out;
}

/** The message of a failed save; the main-process tests throw the same text. */
export const SAVE_FAILED_MESSAGE = 'appearance settings could not be saved';

export class AppearanceStore {
  private data: AppearanceData = fresh();
  /** True when the file was busy for the whole retry: it is left alone and nothing can be saved this session. */
  readOnly = false;
  private fns = new Set<() => void>();

  constructor(private readonly file: string, private readonly io?: ReadIO) {}

  /** Reads the file. Corrupt (not an object, wrong version): quarantined, defaults. Busy: defaults and read-only. */
  load(): void {
    this.data = fresh();
    this.readOnly = false;
    const r = readJsonDetailed(this.file, v => isObj(v) && v.version === 1, this.io);
    if (r.status === 'busy') { this.readOnly = true; console.warn('appearance: file busy, read-only this session'); }
    else if (r.status === 'ok') this.data = lenient(r.value as Record<string, unknown>);
  }

  get(): AppearanceData { return copy(this.data); }

  /** Applies a checked patch (`fonts` merges per role) and saves it. Throws `unavailable` when read-only or when the save fails. */
  set(patch: Partial<AppearanceData>): void {
    const p = checkPatch(patch);
    if (this.readOnly) throw coded('unavailable', 'appearance settings are locked this session');
    const next = copy(this.data);
    if (p.theme !== undefined) next.theme = p.theme;
    if (p.accents !== undefined) next.accents = capped(p.accents);
    if (p.fonts !== undefined) next.fonts = { ...next.fonts, ...p.fonts };
    if (p.density !== undefined) next.density = p.density;
    if (p.motion !== undefined) next.motion = p.motion;
    if (p.textSize !== undefined) next.textSize = p.textSize;
    if (p.bundled !== undefined) next.bundled = p.bundled;
    this.commit(next);
  }

  /**
   * Drops the choices that name a package: the accents of its themes, and the stored theme when it is one of them.
   * `unbundle` also takes the package out of the turned-on bundled list. One save.
   */
  forgetPackage(id: string, unbundle = false): void {
    if (this.readOnly) throw coded('unavailable', 'appearance settings are locked this session');
    const next = copy(this.data);
    const prefix = `pkg:${id}/`;
    next.accents = Object.fromEntries(Object.entries(next.accents).filter(([k]) => !k.startsWith(prefix)));
    if (next.theme.startsWith(prefix)) next.theme = 'cyno';
    if (unbundle) next.bundled = next.bundled.filter(x => x !== id);
    this.commit(next);
  }

  onChange(fn: () => void): () => void {
    this.fns.add(fn);
    return () => { this.fns.delete(fn); };
  }

  private commit(next: AppearanceData): void {
    if (JSON.stringify(next) === JSON.stringify(this.data)) return;
    try {
      writeFileAtomic(this.file, JSON.stringify({ version: 1, ...next }, null, 2) + '\n');
    } catch (e) {
      console.warn(`appearance: saving failed (${(e as { code?: string })?.code ?? 'error'})`);
      throw coded('unavailable', SAVE_FAILED_MESSAGE);
    }
    this.data = next;
    for (const fn of [...this.fns]) try { fn(); } catch { /* a listener must not stop the store */ }
  }
}
