// The appearance service: what the stored choices and the loaded packages make of the look right now. It
// resolves the effective theme (Cyno when the stored one is not available, the stored value kept), the attributes for
// `<html>`, the native window colour and the served stylesheet, and it validates every change before it reaches the store.
// Pure (no Electron).
import type { ThemeInfo } from '@eve-cyno/plugin-api';
import { PALETTE } from '../appearance';
import { coded } from '../errors';
import { TEXT_SIZES, isTextSize } from '../textsize';
import type { TextSize } from '../textsize';
import { AppearanceStore, isMotionLevel } from './appearancestore';
import type { MotionChoice, MotionLevel } from './appearancestore';
import { attrsFor, themesCss } from './css';
import { isThemeKey, MAX_PACKAGES, VARIANT_ID_RE } from './package';
import type { AddResult, ThemePackages } from './packages';
import { CYNO, FONT_NAMES, FONT_STACKS } from './roles';
import type { FontKey, FontRole, ThemeValues } from './roles';

export interface EffectiveAppearance {
  key: string;
  name: string;
  scheme: 'dark' | 'light';
  values: ThemeValues;
  accent: string | null;
  userFonts: Record<FontRole, FontKey | null>;
  fonts: Record<FontRole, FontKey>;
  density: 'normal' | 'compact';
  /** The resolved motion level: the stored choice wins; with none, the system's setting. */
  motion: MotionLevel;
  /** The stored choice; null follows the system. */
  motionChoice: MotionChoice;
  /** The stored text size in percent. The host applies it as a page zoom; it is not an `<html>` attribute and not in the plugin theme. */
  textSize: TextSize;
  fallback: boolean;
}

/** Compact density: until its design is drawn, the page and the attributes stay `normal`. */
export const DENSITY_AVAILABLE = false;

const ROLES: readonly FontRole[] = ['display', 'body', 'mono'];
const FONT_KEYS: ReadonlySet<string> = new Set(Object.values(FONT_NAMES));
const badParams = (msg: string) => coded('bad_params', msg);

export interface AppearancePatch {
  theme?: string;
  accent?: string;
  fonts?: Partial<Record<FontRole, FontKey | null>>;
  density?: 'normal' | 'compact';
  motion?: MotionChoice;
  textSize?: TextSize;
}

export class AppearanceService {
  private cssText: string | null = null;
  private rev = 1;
  private dirty = true;
  private fns = new Set<() => void>();
  /** What the system asks for (`prefers-reduced-motion`); not stored. */
  private systemReduce = false;
  /** Test builds only: the level used when nothing is stored, instead of the system's (existing GUI modes run at Off). */
  private testDefault: MotionLevel | null = null;
  private readonly store: AppearanceStore;
  private readonly packages: ThemePackages;

  constructor(deps: { store: AppearanceStore; packages: ThemePackages }) {
    this.store = deps.store;
    this.packages = deps.packages;
    const changed = () => { this.dirty = true; this.emit(); };
    this.store.onChange(changed);
    this.packages.onChange(changed);
  }

  /** Feeds the system's reduced-motion setting; a call that changes nothing resolved emits nothing. */
  setSystemReduce(b: boolean): void {
    if (typeof b !== 'boolean') throw badParams('systemReduce: not a boolean');
    const before = this.motionState();
    this.systemReduce = b;
    this.emitIfMotionMoved(before);
  }

  /** Test builds only: the level a follow-the-system state resolves to (null: the system's own). */
  setTestDefault(l: MotionLevel | null): void {
    const before = this.motionState();
    this.testDefault = l;
    this.emitIfMotionMoved(before);
  }

  /** What the system asks for, for Settings. */
  systemReduces(): boolean { return this.systemReduce; }

  private motionState(): string { const e = this.motionOf(this.store.get().motion); return `${e.level}|${e.choice ?? ''}`; }
  private motionOf(choice: MotionChoice): { level: MotionLevel; choice: MotionChoice } {
    return { level: choice ?? this.testDefault ?? (this.systemReduce ? 'reduced' : 'full'), choice };
  }
  private emitIfMotionMoved(before: string): void { if (this.motionState() !== before) this.emit(); }

  /** Only the resolved motion level (a toast close asks on every close: no need for the whole effective appearance). */
  motion(): MotionLevel { return this.motionOf(this.store.get().motion).level; }

  effective(): EffectiveAppearance {
    const d = this.store.get();
    const m = this.motionOf(d.motion);
    const t = d.theme === 'cyno' ? undefined : this.packages.theme(d.theme);
    const userFonts = d.fonts;
    const density = DENSITY_AVAILABLE ? d.density : 'normal';
    if (!t) {
      return {
        key: 'cyno', name: 'Cyno', scheme: CYNO.scheme, values: CYNO, accent: null, userFonts,
        fonts: this.fontsOf(CYNO, userFonts), density, motion: m.level, motionChoice: m.choice, textSize: d.textSize, fallback: d.theme !== 'cyno',
      };
    }
    // The user's variant for this theme if it still exists, else the theme's default; a theme without variants has none.
    const chosen = Object.hasOwn(d.accents, t.key) ? d.accents[t.key] : undefined;
    const variant = t.variants.find(v => v.id === chosen) ?? t.variants.find(v => v.id === t.defaultAccent);
    const values = variant ? variant.values : t.values;
    return {
      key: t.key, name: t.name, scheme: t.scheme, values, accent: variant ? variant.id : null, userFonts,
      fonts: this.fontsOf(values, userFonts), density, motion: m.level, motionChoice: m.choice, textSize: d.textSize, fallback: false,
    };
  }

  /** The attributes for `<html>`. */
  attrs(): Record<string, string> { return attrsFor(this.effective()); }

  /**
   * The theme as a plugin sees it: twelve colours, the base radius and the font stacks, no host accent. `own` is the
   * `--c-pal-<slot>` of the plugin's palette class (an unknown class falls back to the first palette slot, orange).
   */
  pluginInfo(paletteClass: string): ThemeInfo {
    const e = this.effective();
    const r = e.values.roles;
    const slot = (PALETTE.find(p => p.cls === paletteClass) ?? PALETTE[0]).slot;
    return {
      id: e.key, name: e.name, scheme: e.scheme, density: e.density,
      colors: {
        window: r['--c-window'], background: r['--c-void'], surface: r['--c-void-2'], raised: r['--c-nebula'], line: r['--c-line'],
        text: r['--c-fg'], textMuted: r['--c-fg-muted'], textDim: r['--c-fg-dim'], ok: r['--c-ok'], warn: r['--c-warn'], bad: r['--c-bad'],
        own: r[`--c-pal-${slot}`],
      },
      radius: e.values.radius.base,
      fonts: { display: FONT_STACKS.display[e.fonts.display], body: FONT_STACKS.body[e.fonts.body], mono: FONT_STACKS.mono[e.fonts.mono] },
      motion: e.motion, // API 1.28.0: always the resolved level
    };
  }

  /** The opaque native window colour of the effective theme. */
  windowColor(): string { return this.effective().values.roles['--c-window']; }

  /** The served stylesheet; `rev` starts at 1 and grows only when the text changes. */
  css(): { text: string; rev: number } {
    if (this.dirty || this.cssText === null) {
      const text = themesCss(this.packages.list().flatMap(p => p.themes));
      if (this.cssText !== null && text !== this.cssText) this.rev++;
      this.cssText = text;
      this.dirty = false;
    }
    return { text: this.cssText, rev: this.rev };
  }

  /** Checks the whole patch first, then saves it in one write. */
  set(p: AppearancePatch): void {
    if (typeof p !== 'object' || p === null || Array.isArray(p)) throw badParams('appearance.set: not an object');
    for (const k of Object.keys(p)) if (!['theme', 'accent', 'fonts', 'density', 'motion', 'textSize'].includes(k)) throw badParams('appearance.set: unknown field');
    const cur = this.store.get();
    const patch: Parameters<AppearanceStore['set']>[0] = {};

    let key = cur.theme;
    if (p.theme !== undefined) {
      if (typeof p.theme !== 'string' || !isThemeKey(p.theme)) throw badParams('appearance.set: theme is not a theme key');
      if (p.theme !== 'cyno' && !this.packages.theme(p.theme)) throw coded('not_found', 'no such theme');
      key = p.theme;
      patch.theme = key;
    }
    if (p.accent !== undefined) {
      if (typeof p.accent !== 'string' || !VARIANT_ID_RE.test(p.accent)) throw badParams('appearance.set: accent is not an accent id');
      const t = key === 'cyno' ? undefined : this.packages.theme(key);
      if (!t || !t.variants.some(v => v.id === p.accent)) throw coded('not_found', 'no such accent');
      // Delete and re-add, so the newest choice is the last one the cap would drop.
      const next = { ...cur.accents };
      delete next[key];
      next[key] = p.accent;
      patch.accents = next;
    }
    if (p.fonts !== undefined) {
      if (typeof p.fonts !== 'object' || p.fonts === null || Array.isArray(p.fonts)) throw badParams('appearance.set: fonts is not an object');
      const f: Partial<Record<FontRole, FontKey | null>> = {};
      for (const [r, v] of Object.entries(p.fonts)) {
        if (!(ROLES as readonly string[]).includes(r)) throw badParams('appearance.set: unknown font role');
        if (v !== null && !(typeof v === 'string' && FONT_KEYS.has(v))) throw badParams(`appearance.set: fonts.${r} is not a bundled font`);
        f[r as FontRole] = v as FontKey | null;
      }
      patch.fonts = f as Record<FontRole, FontKey | null>;
    }
    if (p.density !== undefined) {
      if (p.density !== 'normal' && p.density !== 'compact') throw badParams('appearance.set: density is not normal or compact');
      if (p.density === 'compact' && !DENSITY_AVAILABLE) throw badParams('appearance.set: compact density is not available yet');
      patch.density = p.density;
    }
    if (p.motion !== undefined) {
      if (p.motion !== null && !isMotionLevel(p.motion)) throw badParams('appearance.set: motion is not full, reduced, off or null');
      patch.motion = p.motion;
    }
    if (p.textSize !== undefined) {
      if (!isTextSize(p.textSize)) throw badParams(`appearance.set: textSize is not one of ${TEXT_SIZES.join(', ')}`);
      patch.textSize = p.textSize;
    }
    // The store saves and emits only when something changed, so a repeated or default value sends no event.
    this.store.set(patch);
  }

  /** Turns a bundled package on: recorded in the settings, no copy. */
  addBundled(id: string): AddResult {
    if (typeof id !== 'string') throw badParams('appearance.addBundled: id is not a string');
    const offer = this.packages.offers().find(o => o.id === id);
    if (!offer) throw coded('not_found', 'no such bundled theme package');
    if (!this.packages.hasRoomFor(id)) throw coded('too_large', `at most ${MAX_PACKAGES} theme packages`);
    const refused = this.packages.bundledRefusals(id);
    this.store.set({ bundled: [...this.store.get().bundled, id] });
    return { result: 'added', id, name: offer.name, themes: offer.themes, refused };
  }

  /** Removes an added package, or turns a bundled one off; the stored theme goes back to Cyno when it was in the package. */
  async remove(id: string): Promise<void> {
    if (typeof id !== 'string') throw badParams('appearance.remove: id is not a string');
    if (this.packages.hasAdded(id)) {
      // Settings first: a locked settings file keeps the stored choice, and the missing package then falls back to Cyno.
      if (!this.store.readOnly) this.store.forgetPackage(id);
      await this.packages.remove(id);
      return;
    }
    if (this.store.get().bundled.includes(id)) { this.store.forgetPackage(id, true); return; }
    throw coded('not_found', 'no such theme package');
  }

  onChange(fn: () => void): () => void {
    this.fns.add(fn);
    return () => { this.fns.delete(fn); };
  }

  private fontsOf(values: ThemeValues, user: Record<FontRole, FontKey | null>): Record<FontRole, FontKey> {
    return { display: user.display ?? values.fonts.display, body: user.body ?? values.fonts.body, mono: user.mono ?? values.fonts.mono };
  }

  private emit(): void {
    for (const fn of [...this.fns]) try { fn(); } catch { /* a listener must not stop the service */ }
  }
}
