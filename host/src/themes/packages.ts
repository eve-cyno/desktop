// The theme package store: which theme packages are active, read from the folders of the added packages
// (`<userData>/themes/<id>/`) and from the bundled ones shipped with the app. Untrusted input: a package is parsed and
// checked by package.ts before it is kept, the bytes that were validated are the bytes that are written, and nothing
// that names a file path is ever logged or put in an error. Pure Node, no Electron.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as semver from 'semver';
import { coded } from '../errors';
import { readRegularFile } from '../manifest';
import { renameWithRetry, writeFileAtomic } from '../atomicfile';
import { MAX_LICENSE_BYTES, MAX_PACKAGES, MAX_THEME_JSON_BYTES, isPackageId, parsePackage, resolvePackage } from './package';
import type { Refusal, ResolvedPackage, ResolvedTheme } from './package';

export interface LoadedPackage extends ResolvedPackage { source: 'added' | 'bundled'; licenseText: string | null }
export interface BundledOffer { id: string; name: string; version: string; themes: number }
export interface AddResult { result: 'added' | 'updated' | 'already'; id: string; name: string; themes: number; refused: Refusal[] }

/** The licence file names, in the order the first existing one is taken. */
const LICENSE_NAMES = ['LICENSE', 'LICENSE.txt', 'LICENSE.md'] as const;

const badParams = (msg: string) => coded('bad_params', msg);
const rand = () => crypto.randomBytes(6).toString('hex');

/** Reads the picked `theme.json` and the first sibling licence: regular files only (a link is refused), within the caps. */
export async function readPickedPackage(file: string): Promise<{ json: Buffer; license: Buffer | null }> {
  const json = readRegularFile(file, 'theme.json', MAX_THEME_JSON_BYTES, badParams);
  const dir = path.dirname(file);
  for (const name of LICENSE_NAMES) {
    const sibling = path.join(dir, name);
    let exists = true;
    try { fs.lstatSync(sibling); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') exists = false; }
    // A name that exists but cannot be read (a link, a directory, too large) refuses the package: nothing is silently skipped.
    if (exists) return { json, license: readRegularFile(sibling, name, MAX_LICENSE_BYTES, badParams) };
  }
  return { json, license: null };
}

/** Licence text for display: valid UTF-8 only (else null), control characters other than \n and \t removed. */
function licenseText(bytes: Buffer): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
  } catch { return null; }
}

const noLinkDir = (p: string): boolean => { try { return fs.lstatSync(p).isDirectory(); } catch { return false; } };

export class ThemePackages {
  private added = new Map<string, LoadedPackage>();
  private bundled = new Map<string, LoadedPackage>();
  private fns = new Set<() => void>();
  /** Adds and removes run one at a time, so the package cap cannot be raced. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: { addedDir: string; bundledDir: string; bundledOn: () => string[]; log: (line: string) => void }) {}

  /** Scans both folders, validates every package and removes leftover `.incoming-*` and `.old-*` folders of the added one. */
  load(): void {
    this.cleanup();
    this.added = this.scan(this.deps.addedDir, 'added');
    this.bundled = this.scan(this.deps.bundledDir, 'bundled');
    this.emit();
  }

  /** Active packages: the added ones, and the bundled ones turned on that no added package shadows. Ordered by id. */
  list(): LoadedPackage[] {
    const on = new Set(this.deps.bundledOn());
    const out = [...this.added.values()];
    for (const b of this.bundled.values()) if (on.has(b.id) && !this.added.has(b.id)) out.push(b);
    return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  /** Bundled packages that are not turned on. */
  offers(): BundledOffer[] {
    const on = new Set(this.deps.bundledOn());
    return [...this.bundled.values()].filter(b => !on.has(b.id)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map(b => ({ id: b.id, name: b.name, version: b.version, themes: b.themes.length }));
  }

  /** The valid theme a key names (`pkg:<package id>/<theme id>`) in an active package. */
  theme(key: string): ResolvedTheme | undefined {
    for (const p of this.list()) for (const t of p.themes) if (t.key === key) return t;
    return undefined;
  }

  /** Whether `id` is an added package (a copy under the added folder). */
  hasAdded(id: string): boolean { return this.added.has(id); }

  /** Whether `id` is a package shipped with the app (on or off): a marketplace package of that id is refused `built_in`. */
  hasBundled(id: string): boolean { return this.bundled.has(id); }

  /** The refusals of a bundled package's themes and variants (empty for an unknown id). */
  bundledRefusals(id: string): Refusal[] { return [...(this.bundled.get(id)?.refused ?? [])]; }

  onChange(fn: () => void): () => void {
    this.fns.add(fn);
    return () => { this.fns.delete(fn); };
  }

  /** Validates the bytes and writes those same bytes to `<addedDir>/<id>/` (an `.incoming-*` folder renamed into place). */
  addBytes(json: Buffer, license: Buffer | null): Promise<AddResult> {
    return this.serial(() => this.addNow(json, license));
  }

  /** Deletes an added package's folder. */
  remove(id: string): Promise<void> {
    return this.serial(() => {
      if (!this.added.has(id)) throw coded('not_found', 'no such theme package');
      this.discard(path.join(this.deps.addedDir, id));
      this.added.delete(id);
      this.emit();
    });
  }

  /** Whether one more package can become active (at most MAX_PACKAGES, the bundled ones turned on included). */
  hasRoomFor(id: string): boolean {
    const ids = new Set(this.list().map(p => p.id));
    return ids.has(id) || ids.size < MAX_PACKAGES;
  }

  private serial<T>(fn: () => T): Promise<T> {
    const run = this.chain.then(fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private addNow(json: Buffer, license: Buffer | null): AddResult {
    const parsed = parsePackage(json);
    if (license !== null) {
      if (license.length > MAX_LICENSE_BYTES) throw badParams(`LICENSE: larger than ${MAX_LICENSE_BYTES} bytes`);
      if (licenseText(license) === null) throw badParams('LICENSE: not valid UTF-8');
    }
    const resolved = resolvePackage(parsed);
    if (resolved.themes.length === 0) throw badParams(`theme.json: no usable theme (${resolved.refused[0]?.reason ?? 'none declared'})`.slice(0, 200));
    const existing = this.added.get(resolved.id);
    const summary = (result: AddResult['result']): AddResult =>
      ({ result, id: resolved.id, name: resolved.name, themes: resolved.themes.length, refused: resolved.refused });
    if (existing && !semver.gt(resolved.version, existing.version)) return summary('already');
    if (!existing && !this.hasRoomFor(resolved.id)) throw coded('too_large', `at most ${MAX_PACKAGES} theme packages`);

    const target = path.join(this.deps.addedDir, resolved.id);
    const incoming = path.join(this.deps.addedDir, `.incoming-${rand()}`);
    let old: string | null = null;
    try {
      fs.mkdirSync(this.deps.addedDir, { recursive: true, mode: 0o700 });
      fs.mkdirSync(incoming, { mode: 0o700 });
      writeFileAtomic(path.join(incoming, 'theme.json'), json);
      if (license !== null) writeFileAtomic(path.join(incoming, 'LICENSE'), license);
      // Whatever is on disk under this id moves aside, loaded or not (a skipped or refused folder would block the rename).
      let onDisk = true;
      try { fs.lstatSync(target); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') onDisk = false; else throw e; }
      if (onDisk) { old = path.join(this.deps.addedDir, `.old-${rand()}`); renameWithRetry(target, old); }
      renameWithRetry(incoming, target);
    } catch (e) {
      if (old) { try { renameWithRetry(old, target); old = null; } catch { /* the next start cleans up */ } }
      try { fs.rmSync(incoming, { recursive: true, force: true }); } catch { /* the next start cleans up */ }
      throw coded('unavailable', `could not store the theme package (${(e as NodeJS.ErrnoException)?.code ?? 'error'})`);
    }
    if (old) { try { fs.rmSync(old, { recursive: true, force: true }); } catch { /* the next start cleans up */ } }
    this.added.set(resolved.id, { ...resolved, source: 'added', licenseText: license === null ? null : licenseText(license) });
    this.emit();
    return summary(existing ? 'updated' : 'added');
  }

  /** Moves a package folder aside (atomic for a scan) and deletes it; a failed delete is left to the next start. */
  private discard(dir: string): void {
    const aside = path.join(this.deps.addedDir, `.old-${rand()}`);
    try { renameWithRetry(dir, aside); } catch (e) { throw coded('unavailable', `could not remove the theme package (${(e as NodeJS.ErrnoException)?.code ?? 'error'})`); }
    try { fs.rmSync(aside, { recursive: true, force: true }); } catch { /* the next start cleans up */ }
  }

  private cleanup(): void {
    let names: string[] = [];
    try { names = fs.readdirSync(this.deps.addedDir); } catch { return; }
    for (const n of names) {
      if (!n.startsWith('.incoming-') && !n.startsWith('.old-')) continue;
      try { fs.rmSync(path.join(this.deps.addedDir, n), { recursive: true, force: true }); } catch { /* retried at the next start */ }
    }
  }

  private scan(dir: string, source: 'added' | 'bundled'): Map<string, LoadedPackage> {
    const out = new Map<string, LoadedPackage>();
    let names: string[] = [];
    try { names = fs.readdirSync(dir).sort(); } catch { return out; }
    for (const name of names) {
      if (name.startsWith('.')) continue;
      const folder = path.join(dir, name);
      if (!noLinkDir(folder)) continue;
      const shownId = isPackageId(name) ? name : '?';
      try {
        const bytes = readRegularFile(path.join(folder, 'theme.json'), 'theme.json', MAX_THEME_JSON_BYTES, badParams);
        const parsed = parsePackage(bytes);
        if (parsed.id !== name) throw badParams('theme.json: id does not match the folder name');
        const resolved = resolvePackage(parsed);
        // A package whose themes are all refused is still listed (with its refusals), so Appearance can show them and Remove works.
        let text: string | null = null;
        for (const ln of LICENSE_NAMES) {
          const f = path.join(folder, ln);
          if (!fs.existsSync(f)) continue;
          try { text = licenseText(readRegularFile(f, ln, MAX_LICENSE_BYTES, badParams)); } catch { text = null; }
          break;
        }
        out.set(resolved.id, { ...resolved, source, licenseText: text });
        for (const r of resolved.refused) this.deps.log(`THEME_PACKAGE_REFUSED ${shownId} ${this.clean(`${r.theme}${r.variant ? '/' + r.variant : ''}: ${r.reason}`)}`);
      } catch (e) {
        this.deps.log(`THEME_PACKAGE_REFUSED ${shownId} ${this.clean((e as Error).message)}`);
      }
    }
    return out;
  }

  /** A log reason never carries a path separator or a line break. */
  private clean(s: string): string { return s.replace(/[\\/\r\n]/g, '?').slice(0, 200); }

  private emit(): void {
    for (const fn of [...this.fns]) try { fn(); } catch { /* a listener must not stop the store */ }
  }
}
