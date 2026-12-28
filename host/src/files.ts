// The `files` capability (API 1.1.0): `files.saveText` and `files.openText`. The host draws the OS dialog (main.ts: Electron's, parented to
// the main window) and the plugin never learns a path or a file name: a save answers true or false, an open the text or null. Text only, at
// most 1 MiB as UTF-8 each way, data extensions only (FILES_EXTENSIONS), the file IO bounded in time (FILES_IO_TIMEOUT_MS). Each call needs a user gesture in the plugin's MAIN page: its own credit store (`mainCredits`, granted only by
// the main page's input events), so a thumbnail click, a hotkey press or a click in an overlay page never opens a dialog. One gesture opens
// one dialog, a plugin has one dialog up at a time, and every overlay is hidden while a dialog is up. Pure Node (no Electron): the dialogs
// come in as a dependency.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renameWithRetryAsync, writeFileAtomicAsync } from './atomicfile';
import { coded, isHostError } from './errors';
import type { GestureCredits } from './gesture';
import { isDisplayText } from './manifest';

/** The most a text may be, as UTF-8, each way (a `saveText` text, an `openText` file). */
export const FILES_MAX_BYTES = 1024 * 1024;
/** The most one `files.writeChunk` may carry, in bytes (API 1.13.0). */
export const FILES_CHUNK_MAX_BYTES = 1024 * 1024;
/** The most one stream save may hold in all, in bytes (API 1.13.0; 512 MiB). Over it: `too_large` and no file. */
export const FILES_STREAM_MAX_BYTES = 512 * 1024 * 1024;
/**
 * The only extensions a plugin may name: data a plugin exports and reads back. No extension Windows or a Linux
 * desktop runs or renders as active content (bat, cmd, ps1, vbs, js, hta, url, lnk, desktop, html, svg...), so one click on Save never
 * leaves a plugin-written program behind.
 */
export const FILES_EXTENSIONS: readonly string[] = ['json', 'txt', 'csv', 'md', 'xml', 'yaml', 'yml', 'log'];
/** How long the file IO of one call may take (a hung network or FUSE mount): then `unavailable`. The dialog itself has no limit. */
export const FILES_IO_TIMEOUT_MS = 30_000;
const MAX_NAME = 64; // code points, as every display text of the host
const MAX_EXTENSIONS = 4;
const ALLOWED = new Set(FILES_EXTENSIONS);
const NAME_FORBIDDEN = /[/\\:*?"<>|]/; // path separators and the characters Windows refuses in a file name
// Windows drops trailing dots and spaces from a name, so `a.json .cmd.` would be `a.json .cmd`: refused, with any other trailing space.
const NAME_TRAILING = /[\s\p{Z}.]$/u;
// The Windows device names, alone or before any extension (`NUL.txt` and `nul.tar.json` are the device too), in any case.
const RESERVED = /^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[0-9¹²³]|LPT[0-9¹²³])$/i;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/; // not Unicode: UTF-8 cannot hold it as it is
/** The overlay hide-all reason while a dialog is up (reference-counted per reason: two plugins' dialogs restore once both are gone). */
const HIDE_REASON = 'files';

/**
 * The OS dialogs (main.ts: Electron's `dialog`, the parent is the main window). Each answers the picked absolute path, or null when the user
 * cancelled. `title` is the host's ("<plugin name>: Save file" / "Open file"); `extensions` are the filter (1 to 4 of FILES_EXTENSIONS).
 */
export type FileDialogs = {
  save(o: { defaultName: string; extensions: string[]; title: string }): Promise<string | null>;
  open(o: { extensions: string[]; title: string }): Promise<string | null>;
  /** A yes/no question of the host (db.restore: "replace the database?"). Absent: the question is `unavailable` and the restore does not run. */
  confirm?(o: { title: string; message: string; detail: string; ok: string }): Promise<boolean>;
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const bad = (m: string) => coded('bad_params', m);
const codeOf = (e: unknown): string => {
  const c = (e as NodeJS.ErrnoException | null)?.code;
  return typeof c === 'string' && /^[A-Z0-9_]{1,32}$/.test(c) ? c : 'error';
};

function extensionsOf(v: unknown): string[] {
  if (v === undefined) return ['txt'];
  if (!Array.isArray(v) || v.length < 1 || v.length > MAX_EXTENSIONS) throw bad('extensions must be a list of 1 to 4 extensions');
  const out: string[] = [];
  for (const e of v) {
    if (typeof e !== 'string' || !ALLOWED.has(e)) throw bad(`an extension is one of ${FILES_EXTENSIONS.join(', ')}`);
    if (!out.includes(e)) out.push(e);
  }
  return out;
}

/**
 * The name the save dialog proposes, from a plugin's `suggestedName`: 1 to 64 code points of display text (no control, format, bidi or
 * zero-width character), none of / \ : * ? " < > |, not starting with a dot, not ending with a dot or a space, not a Windows device name
 * (CON, PRN, AUX, NUL, COM0-9, LPT0-9, alone or with an extension). Its own extension (after the last dot) must be one of FILES_EXTENSIONS
 * (any case); a name without a dot gets `.<first requested extension>`.
 */
function suggestedNameOf(name: unknown, extensions: string[]): string {
  if (!isDisplayText(name, MAX_NAME) || NAME_FORBIDDEN.test(name) || name.startsWith('.')) {
    throw bad('suggestedName must be 1 to 64 characters of display text, none of / \\ : * ? " < > |, not starting with a dot');
  }
  if (NAME_TRAILING.test(name)) throw bad('suggestedName must not end with a dot or a space');
  const dot = name.lastIndexOf('.');
  if (RESERVED.test((dot < 0 ? name : name.slice(0, name.indexOf('.'))).trimEnd())) throw bad('suggestedName is a name Windows reserves for a device');
  if (dot < 0) return `${name}.${extensions[0]}`;
  const ext = name.slice(dot + 1);
  if (!/^[A-Za-z0-9]{1,8}$/.test(ext) || !ALLOWED.has(ext.toLowerCase())) throw bad(`the extension of suggestedName must be one of ${FILES_EXTENSIONS.join(', ')}`);
  return name;
}

/**
 * The params of `files.saveText`, rebuilt field by field. `suggestedName`: see suggestedNameOf (the result is the name the dialog gets).
 * `text`: a string of valid Unicode (no lone surrogate), at most 1 MiB as UTF-8 (`too_large`; measured on the text itself: the 2 MiB
 * envelope of a call was checked before, on the whole params). `extensions`: 1 to 4 of FILES_EXTENSIONS, default ["txt"].
 */
export function pickSave(raw: unknown): { suggestedName: string; text: string; extensions: string[] } {
  if (!isObj(raw)) throw bad('params must be an object');
  const extensions = extensionsOf(raw.extensions);
  const suggestedName = suggestedNameOf(raw.suggestedName, extensions);
  const text = raw.text;
  if (typeof text !== 'string') throw bad('text must be a string');
  if (Buffer.byteLength(text, 'utf8') > FILES_MAX_BYTES) throw coded('too_large', 'text larger than 1 MiB');
  if (LONE_SURROGATE.test(text)) throw bad('text is not valid Unicode');
  return { suggestedName, text, extensions };
}

/** The params of `files.beginSave` (API 1.13.0): `suggestedName` and `extensions` as in `saveText`. */
export function pickBegin(raw: unknown): { suggestedName: string; extensions: string[] } {
  if (!isObj(raw)) throw bad('params must be an object');
  const extensions = extensionsOf(raw.extensions);
  return { suggestedName: suggestedNameOf(raw.suggestedName, extensions), extensions };
}

/**
 * The params of `files.writeChunk` (API 1.13.0): `{ data }`, a Uint8Array of at most 1 MiB (`too_large`; counted in bytes of the view). The
 * host reads the view only (no copy); the 2 MiB call envelope counts the whole underlying buffer, so a view over a larger buffer can fail there.
 */
export function pickChunk(raw: unknown): { data: Uint8Array } {
  if (!isObj(raw)) throw bad('params must be an object');
  const d = raw.data;
  if (!ArrayBuffer.isView(d) || Object.prototype.toString.call(d) !== '[object Uint8Array]') throw bad('data must be a Uint8Array');
  if (d.byteLength > FILES_CHUNK_MAX_BYTES) throw coded('too_large', 'chunk larger than 1 MiB');
  return { data: new Uint8Array(d.buffer, d.byteOffset, d.byteLength) };
}

/** The params of `files.endSave` and `files.abortSave`: none. */
export function pickNone(raw: unknown): undefined {
  if (raw !== undefined && raw !== null && !(isObj(raw) && Object.keys(raw).length === 0)) throw bad('this method takes no params');
  return undefined;
}

/** The params of `files.openText` (optional): `extensions`, default ["txt"]. */
export function pickOpen(raw: unknown): { extensions: string[] } {
  if (raw === undefined) return { extensions: ['txt'] };
  if (!isObj(raw)) throw bad('params must be an object');
  return { extensions: extensionsOf(raw.extensions) };
}

/** A picked file's bytes as text: strict UTF-8 (`unavailable` otherwise), one leading BOM dropped, line endings as they are. */
export function decodeText(b: Buffer): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } // ignoreBOM false: the decoder drops one leading BOM
  catch { throw coded('unavailable', 'the file is not UTF-8 text'); }
}

// A picked file's bytes, never blocking on a special file: opened non-blocking (a FIFO with no writer opens at once) and refused unless it
// is a regular file (`unavailable`). At most 1 MiB + 1 byte is read, so a file that grows while it is read is still `too_large`. Other
// failures are the fs error as it is (the caller logs its code only).
async function readFileBounded(file: string): Promise<Buffer> {
  const fh = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw coded('unavailable', 'the picked item is not a file');
    if (st.size > FILES_MAX_BYTES) throw coded('too_large', 'file larger than 1 MiB');
    const buf = Buffer.alloc(FILES_MAX_BYTES + 1);
    let n = 0;
    while (n < buf.length) {
      const { bytesRead } = await fh.read(buf, n, buf.length - n, n);
      if (bytesRead === 0) break;
      n += bytesRead;
    }
    if (n > FILES_MAX_BYTES) throw coded('too_large', 'file larger than 1 MiB');
    return buf.subarray(0, n);
  } finally {
    await fh.close().catch(() => undefined);
  }
}

const noGesture = () => coded('not_permitted', 'no user gesture');

/** The file IO of the service (the seam: a test passes one that never settles). */
export type FilesIo = { write(file: string, data: Uint8Array): Promise<void>; read(file: string): Promise<Buffer>; openSink(file: string): Promise<StreamSink> };

/**
 * One stream save on disk. The bytes go to a temp name next to the target (`<file>.<pid>.<random>.tmp`, mode 0600, O_EXCL); `commit` syncs and
 * renames it over the target; `discard` closes and removes it (idempotent, never throws). The final path is touched by the rename alone.
 */
export type StreamSink = { write(data: Uint8Array): Promise<void>; commit(): Promise<void>; discard(): Promise<void> };

async function openSink(file: string): Promise<StreamSink> {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const fh = await fs.promises.open(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
  let done = false;
  const discard = async () => {
    if (done) return;
    done = true;
    await fh.close().catch(() => undefined);
    await fs.promises.unlink(tmp).catch(() => undefined);
  };
  return {
    async write(data) {
      let off = 0;
      while (off < data.byteLength) off += (await fh.write(data, off, data.byteLength - off)).bytesWritten;
    },
    async commit() {
      try {
        await fh.sync();
        await fh.close();
        await renameWithRetryAsync(tmp, file);
        done = true;
      } catch (e) { await discard(); throw e; }
      if (process.platform === 'win32') return;
      try {
        const dh = await fs.promises.open(path.dirname(file), 'r');
        try { await dh.sync(); } finally { await dh.close(); }
      } catch { /* the rename happened; durability of the directory entry is best effort */ }
    },
    discard,
  };
}
const realIo: FilesIo = { write: writeFileAtomicAsync, read: readFileBounded, openSink };

type Stream = { sink: StreamSink; total: number; busy: boolean };

export class FilesService {
  private open = new Set<string>(); // plugins with a dialog up
  private epoch = new Map<string, number>(); // bumped by forget(): a dialog that ends after the plugin stopped opens no stream
  private streams = new Map<string, Stream>(); // plugins with a stream save open (API 1.13.0): one each
  private io: FilesIo;
  private ioTimeoutMs: number;

  constructor(private d: {
    dialogs: FileDialogs;
    /** Credits of the plugins' main pages only (OsServices.mainCredits). */
    mainCredits: GestureCredits;
    overlays: { hideAll(reason: string): void; restoreAll(reason: string): void };
    /** The plugin's name, for the dialog title. */
    nameOf(id: string): string;
    /** A failure line: codes only, never a path or a file name. */
    log(line: string): void;
    /** Default: writeFileAtomicAsync and a bounded, non-blocking read. */
    io?: FilesIo;
    /** Default FILES_IO_TIMEOUT_MS. */
    ioTimeoutMs?: number;
  }) {
    this.io = d.io ?? realIo;
    this.ioTimeoutMs = d.ioTimeoutMs ?? FILES_IO_TIMEOUT_MS;
  }

  /** Whether the plugin has a dialog up (PluginHost.isHeld: a plugin is not suspended for idleness while the user is in its dialog). */
  busy(pluginId: string): boolean { return this.open.has(pluginId) || this.streams.has(pluginId); }

  /** The plugin stopped, reloaded or crashed: an open stream save is dropped and its temp file removed (PluginHost.stop). */
  forget(pluginId: string): void { this.epoch.set(pluginId, (this.epoch.get(pluginId) ?? 0) + 1); void this.kill(pluginId); }

  private async kill(pluginId: string, only?: Stream): Promise<void> {
    const s = this.streams.get(pluginId);
    if (!s || (only && s !== only)) return;
    this.streams.delete(pluginId);
    await s.sink.discard().catch(() => undefined);
  }

  /**
   * API 1.13.0, one dialog and then chunks: asks for the file as `saveText` does (a main-page gesture, one dialog), then opens the temp file next to
   * it. true when the stream is open, false when the user cancelled. A plugin has one stream at a time (`rate_limited`, before any credit is spent).
   */
  beginSave(pluginId: string, page: 'main' | 'overlay', p: { suggestedName: string; extensions: string[] }): Promise<boolean> {
    if (page === 'main' && this.streams.has(pluginId)) return Promise.reject(coded('rate_limited', 'a save stream is already open'));
    const born = this.epoch.get(pluginId) ?? 0;
    return this.withDialog(pluginId, page,
      () => this.d.dialogs.save({ defaultName: p.suggestedName, extensions: [...p.extensions], title: `${this.d.nameOf(pluginId)}: Save file` }),
      async file => {
        const opening = this.io.openSink(file);
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            this.d.log('files: stream open timed out');
            void opening.then(s => s.discard(), () => undefined); // a sink that opens late is removed at once
            reject(coded('unavailable', 'the file did not answer in time'));
          }, this.ioTimeoutMs);
        });
        let sink: StreamSink;
        try { sink = await Promise.race([opening, late]); }
        catch (e) {
          if (isHostError(e)) throw e;
          this.d.log(`files: stream open failed (${codeOf(e)})`);
          throw coded('unavailable', 'the file could not be written');
        } finally { clearTimeout(timer); }
        if ((this.epoch.get(pluginId) ?? 0) !== born) { await sink.discard(); throw coded('unavailable', 'the plugin stopped'); }
        this.streams.set(pluginId, { sink, total: 0, busy: false });
        return true;
      }, false);
  }

  /**
   * db.backup / db.restore (API 1.13.0): one host dialog under the rules of the file methods (main page, a gesture, one dialog at a time, overlays hidden). `kind` picks the
   * dialog; `io` gets the path the user chose and runs while the dialog's guard still holds; `cancelled` is the answer when the user closed it. `confirm` asks a yes/no
   * question first (restore); a No is a cancel and `io` does not run. The title is the host's.
   */
  pickFor<T>(pluginId: string, page: 'main' | 'overlay', kind: 'save' | 'open', o: { defaultName: string; title: string; confirm?: { message: string; detail: string; ok: string } }, io: (file: string) => Promise<T>, cancelled: T): Promise<T> {
    const title = `${this.d.nameOf(pluginId)}: ${o.title}`;
    const show = kind === 'save' ? () => this.d.dialogs.save({ defaultName: o.defaultName, extensions: ['sqlite'], title }) : () => this.d.dialogs.open({ extensions: ['sqlite'], title });
    return this.withDialog(pluginId, page, show, async file => {
      if (o.confirm) {
        const ask = this.d.dialogs.confirm;
        if (!ask) throw coded('unavailable', 'the host cannot ask here');
        let yes: boolean;
        try { yes = await ask.call(this.d.dialogs, { title, ...o.confirm }); } catch { this.d.log('files: the question failed'); throw coded('unavailable', 'the host could not ask'); }
        if (!yes) return cancelled;
      }
      return io(file);
    }, cancelled);
  }

  private streamOf(pluginId: string, page: 'main' | 'overlay'): Stream {
    if (page !== 'main') throw coded('not_permitted', 'files belong to the main page');
    const s = this.streams.get(pluginId);
    if (!s) throw coded('unavailable', 'no save stream is open');
    if (s.busy) throw coded('rate_limited', 'the previous call on the stream has not finished');
    return s;
  }

  /**
   * Appends `data` (at most 1 MiB, checked by pickChunk) to the open stream. Resolves when the bytes are written, so a plugin that awaits each
   * call keeps no more than one chunk in flight (the backpressure); a call while another is unfinished is `rate_limited` and changes nothing.
   * Over FILES_STREAM_MAX_BYTES in all: `too_large`, and the stream is closed with its temp file removed. A write error or a write that takes
   * longer than the IO limit: `unavailable`, the same.
   */
  async writeChunk(pluginId: string, page: 'main' | 'overlay', p: { data: Uint8Array }): Promise<void> {
    const s = this.streamOf(pluginId, page);
    if (s.total + p.data.byteLength > FILES_STREAM_MAX_BYTES) {
      await this.kill(pluginId, s);
      throw coded('too_large', 'the stream is larger than 512 MiB');
    }
    s.busy = true;
    try { await this.bounded('save', s.sink.write(p.data)); s.total += p.data.byteLength; }
    catch (e) {
      await this.kill(pluginId, s);
      if (isHostError(e)) throw e;
      this.d.log(`files: stream write failed (${codeOf(e)})`);
      throw coded('unavailable', 'the file could not be written');
    } finally { s.busy = false; }
  }

  /** Closes the stream: the temp file is synced and renamed over the target. Any failure removes the temp file and leaves the target as it was. */
  async endSave(pluginId: string, page: 'main' | 'overlay'): Promise<void> {
    const s = this.streamOf(pluginId, page);
    s.busy = true;
    try { await this.bounded('save', s.sink.commit()); }
    catch (e) {
      await this.kill(pluginId, s);
      if (isHostError(e)) throw e;
      this.d.log(`files: stream commit failed (${codeOf(e)})`);
      throw coded('unavailable', 'the file could not be written');
    } finally { s.busy = false; }
    this.streams.delete(pluginId);
  }

  /** Drops the stream and its temp file; the target is untouched. Resolves with no stream open, too. */
  async abortSave(pluginId: string, page: 'main' | 'overlay'): Promise<void> {
    if (page !== 'main') throw coded('not_permitted', 'files belong to the main page');
    await this.kill(pluginId);
  }

  /** Writes `p.text` to the file the user picks: true, or false when the user cancelled. The file is replaced atomically. */
  saveText(pluginId: string, page: 'main' | 'overlay', p: { suggestedName: string; text: string; extensions: string[] }): Promise<boolean> {
    return this.withDialog(pluginId, page,
      () => this.d.dialogs.save({ defaultName: p.suggestedName, extensions: [...p.extensions], title: `${this.d.nameOf(pluginId)}: Save file` }),
      file => this.bounded('save', (async () => {
        try { await this.io.write(file, Buffer.from(p.text, 'utf8')); } // no BOM, the line endings as given
        catch (e) { this.d.log(`files: save failed (${codeOf(e)})`); throw coded('unavailable', 'the file could not be written'); }
        return true;
      })()), false);
  }

  /** The text of the file the user picks, or null when the user cancelled. */
  openText(pluginId: string, page: 'main' | 'overlay', p: { extensions: string[] }): Promise<string | null> {
    return this.withDialog(pluginId, page,
      () => this.d.dialogs.open({ extensions: [...p.extensions], title: `${this.d.nameOf(pluginId)}: Open file` }),
      file => this.bounded('read', (async () => {
        let b: Buffer;
        try { b = await this.io.read(file); }
        catch (e) {
          if (isHostError(e)) throw e;
          this.d.log(`files: read failed (${codeOf(e)})`);
          throw coded('unavailable', 'the file could not be read');
        }
        return decodeText(b);
      })()), null);
  }

  // The IO of one call ends within ioTimeoutMs (`unavailable`), so a hung mount cannot keep the overlays hidden and the plugin
  // `rate_limited`: withDialog's `finally` runs then. The hung operation itself cannot be stopped; a write that lands late still replaces
  // the file atomically (the plugin was told `unavailable`).
  private bounded<T>(what: 'save' | 'read', work: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { this.d.log(`files: ${what} timed out`); reject(coded('unavailable', 'the file did not answer in time')); }, this.ioTimeoutMs);
    });
    return Promise.race([work, late]).finally(() => clearTimeout(timer));
  }

  // The order is deliberate: the page, a credit held, a dialog already up (`rate_limited`, the credit is kept), the credit
  // spent, the overlays hidden, the dialog, the IO, and the overlays restored in `finally` whatever happened.
  private async withDialog<T>(pluginId: string, page: 'main' | 'overlay', show: () => Promise<string | null>, io: (file: string) => Promise<T>, cancelled: T): Promise<T> {
    if (page !== 'main') throw coded('not_permitted', 'files belong to the main page');
    if (!this.d.mainCredits.has(pluginId)) throw noGesture();
    if (this.open.has(pluginId)) throw coded('rate_limited', 'a file dialog is already open');
    if (!this.d.mainCredits.consume(pluginId)) throw noGesture();
    this.open.add(pluginId);
    let hidden = false;
    try {
      this.d.overlays.hideAll(HIDE_REASON);
      hidden = true;
      let file: string | null;
      try { file = await show(); }
      catch (e) {
        if (isHostError(e)) throw e;
        this.d.log('files: the dialog failed'); // its message may name a folder
        throw coded('unavailable', 'the file dialog failed');
      }
      if (file === null || file === '') return cancelled;
      if (typeof file !== 'string' || !path.isAbsolute(file)) { this.d.log('files: the dialog gave no absolute path'); throw coded('unavailable', 'the file dialog failed'); }
      return await io(file);
    } finally {
      this.open.delete(pluginId);
      if (hidden) this.d.overlays.restoreAll(HIDE_REASON);
    }
  }
}
