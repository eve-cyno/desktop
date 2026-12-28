// The AppImage's desktop integration: the XDG portal (global shortcuts) identifies the app by its app id and wants
// <appId>.desktop in the user's applications directory, the app menu lists the product entry, and the icon theme finds the
// packaged icon set under the app id. --remove-desktop-integration undoes it. Pure Node, no Electron.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { writeFileAtomic } from './atomicfile';

export const appId = (testBuild: boolean): string => testBuild ? 'dev.evecyno.desktop.test' : 'dev.evecyno.desktop';

// The packaged icon set (host/build/icons/<n>x<n>.png, written by scripts/build-icons.cjs): 16-32 px from the favicon, 48-512 px from the app tile.
export const ICON_SIZES: readonly number[] = [16, 24, 32, 48, 64, 128, 256, 512];

// Every file the integration writes carries this marker, and only marked files are ever removed: the entry as its own key line, each
// icon as a PNG tEXt chunk (build-icons.cjs writes it into the PNGs).
export const MARKER = { key: 'X-EVE-Cyno-Generated', value: 'true' } as const;
const MARKER_LINE = `${MARKER.key}=${MARKER.value}`;

// $APPIMAGE is the AppImage file itself; process.execPath inside it is the extracted launcher, which dies once the mount goes away.
export const launchCommand = (env: NodeJS.ProcessEnv, execPath: string): string => env.APPIMAGE || execPath;

// Desktop Entry spec: an argument with a reserved character is double-quoted and " ` $ \ are backslash-escaped inside;
// the value is then a string, so every backslash doubles again; % is a field code, so a literal one is %%.
const RESERVED = /[ \t\n"'\\><~|&;$*?#()`]/;
export function execLine(cmd: string): string {
  const quoted = RESERVED.test(cmd) ? `"${cmd.replace(/["`$\\]/g, '\\$&')}"` : cmd;
  return `${quoted.replace(/\\/g, '\\\\').replace(/%/g, '%%')} %u`;
}

const dataHome = (env: NodeJS.ProcessEnv, home: string): string => {
  const x = env.XDG_DATA_HOME;
  return x && path.isAbsolute(x) ? x : path.join(home, '.local', 'share');
};

export const desktopEntryPath = (env: NodeJS.ProcessEnv, home: string, id: string): string => path.join(dataHome(env, home), 'applications', `${id}.desktop`);

// The icon theme lookup for Icon=<appId>: the user's hicolor theme, one directory per size.
export const iconPath = (env: NodeJS.ProcessEnv, home: string, id: string, size: number): string =>
  path.join(dataHome(env, home), 'icons', 'hicolor', `${size}x${size}`, 'apps', `${id}.png`);

// StartupWMClass: measured from a running AppImage window (xprop): Electron derives WM_CLASS from package.json desktopName, which is the app id
// plus .desktop (the test build sets its own via extraMetadata), so the product and test classes differ.
// No MimeType line: production sign-in uses the loopback callback, so no URL scheme is registered.
// NoDisplay: the product entry is in the app menu (Categories places it under Games); the test entry stays hidden.
export const desktopEntry = (o: { id: string; name: string; exec: string; noDisplay: boolean }): string =>
  ['[Desktop Entry]', 'Type=Application', `Name=${o.name}`, `Exec=${o.exec}`, `Icon=${o.id}`, 'Terminal=false', `NoDisplay=${o.noDisplay}`, 'Categories=Game;',
    `StartupWMClass=${o.id}`, MARKER_LINE, ''].join('\n');

// An AppImage run: the runtime sets APPIMAGE (the file) and APPDIR (the mount) and starts us from inside APPDIR. A value
// inherited by a dev or test run fails the last test, so it never writes the real entry.
export const isAppImageRun = (env: NodeJS.ProcessEnv, execPath: string): boolean => {
  if (!env.APPIMAGE || !path.isAbsolute(env.APPIMAGE) || !env.APPDIR) return false;
  try { return !path.relative(fs.realpathSync(env.APPDIR), execPath).startsWith('..'); } // the mount may be reached through a link
  catch { return false; }
};

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The tEXt chunks of a PNG (keyword -> text, Latin-1), read up to IDAT or the end of the buffer; empty for anything that is not a PNG. */
export function pngText(b: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  if (b.length < 8 || !b.subarray(0, 8).equals(PNG_SIGNATURE)) return out;
  for (let i = 8; i + 8 <= b.length;) {
    const len = b.readUInt32BE(i), type = b.toString('latin1', i + 4, i + 8);
    if (type === 'IDAT' || type === 'IEND' || i + 12 + len > b.length) break;
    if (type === 'tEXt') {
      const data = b.subarray(i + 8, i + 8 + len), nul = data.indexOf(0);
      if (nul > 0) out.set(data.toString('latin1', 0, nul), data.toString('latin1', nul + 1));
    }
    i += 12 + len;
  }
  return out;
}

/** `png` with one tEXt chunk (keyword, text) inserted right after IHDR; the CRC is computed. The same layout as build-icons.cjs writes. */
export function withPngText(png: Buffer, keyword: string, text: string): Buffer {
  if (png.length < 16 || !png.subarray(0, 8).equals(PNG_SIGNATURE) || png.toString('latin1', 12, 16) !== 'IHDR') throw new Error('not a PNG');
  const at = 8 + 12 + png.readUInt32BE(8);
  const data = Buffer.from(`${keyword}\0${text}`, 'latin1'), head = Buffer.alloc(8), crc = Buffer.alloc(4);
  head.writeUInt32BE(data.length, 0); head.write('tEXt', 4, 'latin1');
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([png.subarray(0, at), head, data, crc, png.subarray(at)]);
}

let crcTable: Uint32Array | undefined;
function crc32(b: Buffer): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
  }
  let c = 0xffffffff;
  for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function ensureDesktopEntry(o: { env: NodeJS.ProcessEnv; home: string; execPath: string; testBuild: boolean; iconDir?: string }): 'written' | 'unchanged' | 'skipped' {
  if (!isAppImageRun(o.env, o.execPath)) { // only an AppImage run owns a desktop entry
    if (o.env.APPIMAGE) console.error('DESKTOP_ENTRY_SKIPPED', 'not-appimage'); // an inherited or odd value: said once, by code only
    return 'skipped';
  }
  const cmd = launchCommand(o.env, o.execPath);
  // A control character would end the Exec line and inject keys or groups into the entry.
  if (/[\x00-\x1f\x7f]/.test(cmd)) { console.error('DESKTOP_ENTRY_REFUSED', 'control'); return 'skipped'; }
  // GLib refuses an entry whose Exec path has a literal %% (it looks up the raw string), so the portal cannot find this app.
  if (cmd.includes('%')) console.error('DESKTOP_ENTRY_WARN', 'percent');
  const id = appId(o.testBuild);
  const file = desktopEntryPath(o.env, o.home, id);
  const content = desktopEntry({ id, name: o.testBuild ? 'EVE-Cyno Test' : 'EVE-Cyno', exec: execLine(cmd), noDisplay: o.testBuild });
  let changed = false;
  // The icons go first, so a fresh entry never names an icon that is not there yet. Each size is best effort (written only when its
  // bytes differ): a missing source or an unwritable theme directory never blocks the entry, and is said once.
  if (o.iconDir) {
    let warned = false;
    for (const n of ICON_SIZES) {
      try {
        const bytes = fs.readFileSync(path.join(o.iconDir, `${n}x${n}.png`));
        const dest = iconPath(o.env, o.home, id, n);
        let have: Buffer | null = null;
        try { have = fs.readFileSync(dest); } catch { /* missing */ }
        if (!have || !have.equals(bytes)) {
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          writeFileAtomic(dest, bytes);
          changed = true;
        }
      } catch { if (!warned) { warned = true; console.error('DESKTOP_ENTRY_WARN', 'icon'); } }
    }
  }
  let current: string | null = null;
  try { current = fs.readFileSync(file, 'utf8'); } catch { /* missing: write it */ }
  if (current !== content) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeFileAtomic(file, content);
    changed = true;
  }
  return changed ? 'written' : 'unchanged';
}

/**
 * --remove-desktop-integration: removes this build's desktop entry and icons, but only the files that carry the marker (the entry's
 * `X-EVE-Cyno-Generated=true` line, the icon's tEXt chunk); a file of the same name without it stays. A symbolic link is never
 * followed or removed. Returns how many files went.
 */
export function removeDesktopIntegration(o: { env: NodeJS.ProcessEnv; home: string; testBuild: boolean }): number {
  const id = appId(o.testBuild);
  const isEntry = (b: Buffer) => b.toString('utf8').split(/\r?\n/).includes(MARKER_LINE);
  const isIcon = (b: Buffer) => pngText(b).get(MARKER.key) === MARKER.value;
  const candidates: [string, (b: Buffer) => boolean][] = [
    [desktopEntryPath(o.env, o.home, id), isEntry],
    ...ICON_SIZES.map(n => [iconPath(o.env, o.home, id, n), isIcon] as [string, (b: Buffer) => boolean]),
  ];
  let removed = 0;
  for (const [file, ours] of candidates) {
    const head = readRegularFile(file, 64 * 1024); // the entry is small; an icon's chunk sits right after IHDR
    if (head === null || !ours(head)) continue;
    try { fs.unlinkSync(file); removed++; } catch { /* gone already, or not ours to delete: left alone */ }
  }
  return removed;
}

// The first `max` bytes of a regular file, or null: a missing file, a directory, a symbolic link (never followed: lstat, and O_NOFOLLOW
// where the platform has it) or a read error.
function readRegularFile(file: string, max: number): Buffer | null {
  try { if (!fs.lstatSync(file).isFile()) return null; } catch { return null; }
  let fd: number;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)); } catch { return null; }
  try {
    if (!fs.fstatSync(fd).isFile()) return null;
    const buf = Buffer.alloc(max);
    return buf.subarray(0, fs.readSync(fd, buf, 0, max, 0));
  } catch { return null; } finally { fs.closeSync(fd); }
}
