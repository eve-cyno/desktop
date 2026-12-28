// Fake `files` namespace of API 1.13.0: saveText plus the stream save, with the rules of host/src/files.ts.
//   gesture()        grants one user-gesture credit; beginSave and saveText spend it when they show the dialog (a refusal before the dialog keeps it)
//   answer           what the save dialog gives: the suggested name (default), another name, or null (the user cancels)
//   files            the log of finished files, in order: { name, bytes } (saveText and endSave); nothing is logged on abort, failure or cancel
//   failAt           one fault: the nth (default 1st) writeChunk or endSave fails `unavailable`, the stream is closed and nothing is written
//   stall()          the next writeChunk or endSave stays unfinished until the returned function runs (backpressure: a second call is rate_limited)
//   retain           false: chunks are counted and hashed, not kept (the 512 MiB cap test); `files` then holds the size and sha256 only
// One stream at a time; a chunk is a Uint8Array of at most 1 MiB (too_large, the stream stays open); at most 512 MiB in all (too_large, the stream
// is closed and removed). Errors are { code, message } like the host's.
import { createHash } from 'node:crypto';
import type { FilesPort, SaveStreamPort } from '../../src/ports.js';

export const CHUNK_MAX_BYTES = 1024 * 1024;
export const STREAM_MAX_BYTES = 512 * 1024 * 1024;
const TEXT_MAX_BYTES = 1024 * 1024;
const EXTENSIONS = ['json', 'txt', 'csv', 'md', 'xml', 'yaml', 'yml', 'log'];
const NAME_FORBIDDEN = /[/\\:*?"<>|]/;
const NAME_HIDDEN = /[\p{Cc}\p{Cf}​-‏‪-‮⁦-⁩]/u;
const RESERVED = /^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])$/i;

export type FilesCode = 'not_permitted' | 'bad_params' | 'unavailable' | 'rate_limited' | 'too_large';
export type FilesError = Error & { code: FilesCode };
const coded = (code: FilesCode, message: string): FilesError => Object.assign(new Error(message), { code }) as FilesError;

/** What the plugin codes against for the stream save: the port of src/ports.ts, plus saveText. */
export type StreamFilesPort = SaveStreamPort & FilesPort;
export interface SavedFile { name: string; bytes: Uint8Array; size: number; sha256: string; text(): string }
export interface FakeFilesOptions { retain?: boolean; capBytes?: number }

interface Stream { name: string; chunks: Uint8Array[]; total: number; hash: ReturnType<typeof createHash>; busy: boolean }

function extensionsOf(v: unknown): string[] {
  if (v === undefined) return ['txt'];
  if (!Array.isArray(v) || v.length < 1 || v.length > 4) throw coded('bad_params', 'extensions must be a list of 1 to 4 extensions');
  const out: string[] = [];
  for (const e of v) {
    if (typeof e !== 'string' || !EXTENSIONS.includes(e)) throw coded('bad_params', `an extension is one of ${EXTENSIONS.join(', ')}`);
    if (!out.includes(e)) out.push(e);
  }
  return out;
}
/** The name the dialog proposes (host/src/files.ts suggestedNameOf). */
function nameOf(name: unknown, extensions: string[]): string {
  if (typeof name !== 'string' || Array.from(name).length < 1 || Array.from(name).length > 64 || NAME_HIDDEN.test(name) || NAME_FORBIDDEN.test(name) || name.startsWith('.')) {
    throw coded('bad_params', 'suggestedName must be 1 to 64 characters of display text, none of / \\ : * ? " < > |, not starting with a dot');
  }
  if (/[. ]$/.test(name)) throw coded('bad_params', 'suggestedName must not end with a dot or a space');
  const dot = name.lastIndexOf('.');
  if (RESERVED.test((dot < 0 ? name : name.slice(0, name.indexOf('.'))).trimEnd())) throw coded('bad_params', 'suggestedName is a name Windows reserves for a device');
  if (dot < 0) return `${name}.${extensions[0]}`;
  const ext = name.slice(dot + 1);
  if (!/^[A-Za-z0-9]{1,8}$/.test(ext) || !EXTENSIONS.includes(ext.toLowerCase())) throw coded('bad_params', `the extension of suggestedName must be one of ${EXTENSIONS.join(', ')}`);
  return name;
}
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export class FakeFiles implements StreamFilesPort {
  /** Finished files, in order. */
  readonly files: SavedFile[] = [];
  /** Dialogs shown, in order: the name proposed (after the extension rule). A refusal before the dialog is not listed. */
  readonly dialogs: string[] = [];
  /** The dialog's answer: undefined = accept the proposed name; a string = that name; null = the user cancels. */
  answer: string | null | undefined = undefined;
  private credits = 0;
  private stream: Stream | null = null;
  private dialogUp = false;
  private fault: { at: 'write' | 'end'; nth: number; seen: number } | null = null;
  private stalled: Promise<void> | null = null;
  private readonly retain: boolean;
  private readonly capBytes: number;

  constructor(o: FakeFilesOptions = {}) { this.retain = o.retain ?? true; this.capBytes = o.capBytes ?? STREAM_MAX_BYTES; }

  // ---- test hooks
  /** The user pressed something: one credit for the next dialog. */
  gesture(n = 1): void { this.credits += n; }
  get gestures(): number { return this.credits; }
  get streamOpen(): boolean { return this.stream !== null; }
  /** Bytes accepted by the open stream so far (0 with none). */
  get streamBytes(): number { return this.stream?.total ?? 0; }
  failAt(at: 'write' | 'end', nth = 1): void { this.fault = { at, nth, seen: 0 }; }
  stall(): () => void {
    let release!: () => void;
    this.stalled = new Promise<void>((r) => { release = () => { this.stalled = null; r(); }; });
    return release;
  }
  /** The plugin stopped, reloaded or crashed (PluginHost.stop): an open stream is dropped, nothing written. */
  stop(): void { this.stream = null; this.dialogUp = false; }

  // ---- FilesNamespace
  async saveText(p: { suggestedName: string; text: string; extensions?: string[] }): Promise<boolean> {
    if (!isObj(p)) throw coded('bad_params', 'params must be an object');
    const extensions = extensionsOf(p.extensions);
    const name = nameOf(p.suggestedName, extensions);
    if (typeof p.text !== 'string') throw coded('bad_params', 'text must be a string');
    if (Buffer.byteLength(p.text, 'utf8') > TEXT_MAX_BYTES) throw coded('too_large', 'text larger than 1 MiB');
    if (/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(p.text)) throw coded('bad_params', 'text is not valid Unicode');
    const picked = await this.dialog(name);
    if (picked === null) return false;
    this.finish(picked, [Buffer.from(p.text, 'utf8')], Buffer.byteLength(p.text, 'utf8'), createHash('sha256').update(p.text, 'utf8'));
    return true;
  }

  async beginSave(p: { suggestedName: string; extensions?: string[] }): Promise<boolean> {
    if (!isObj(p)) throw coded('bad_params', 'params must be an object');
    const extensions = extensionsOf(p.extensions);
    const name = nameOf(p.suggestedName, extensions);
    if (this.stream) throw coded('rate_limited', 'a save stream is already open');
    const picked = await this.dialog(name);
    if (picked === null) return false;
    this.stream = { name: picked, chunks: [], total: 0, hash: createHash('sha256'), busy: false };
    return true;
  }

  async writeChunk(p: { data: Uint8Array }): Promise<void> {
    if (!isObj(p)) throw coded('bad_params', 'params must be an object');
    const d = p.data;
    if (!ArrayBuffer.isView(d) || Object.prototype.toString.call(d) !== '[object Uint8Array]') throw coded('bad_params', 'data must be a Uint8Array');
    if (d.byteLength > CHUNK_MAX_BYTES) throw coded('too_large', 'chunk larger than 1 MiB');
    const s = this.streamOf();
    if (s.total + d.byteLength > this.capBytes) { this.stream = null; throw coded('too_large', 'the stream is larger than 512 MiB'); }
    s.busy = true;
    try {
      await this.wait('write');
      if (this.stream !== s) throw coded('unavailable', 'the stream was closed');
      const view = new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
      s.hash.update(view);
      if (this.retain) s.chunks.push(view.slice());
      s.total += d.byteLength;
    } catch (e) { if (this.stream === s) this.stream = null; throw e; } finally { s.busy = false; }
  }

  async endSave(): Promise<void> {
    const s = this.streamOf();
    s.busy = true;
    try {
      await this.wait('end');
      if (this.stream !== s) throw coded('unavailable', 'the stream was closed');
    } catch (e) { if (this.stream === s) this.stream = null; throw e; } finally { s.busy = false; }
    this.stream = null;
    this.finish(s.name, s.chunks, s.total, s.hash);
  }

  async abortSave(): Promise<void> { this.stream = null; }

  // ---- internals
  private streamOf(): Stream {
    const s = this.stream;
    if (!s) throw coded('unavailable', 'no save stream is open');
    if (s.busy) throw coded('rate_limited', 'the previous call on the stream has not finished');
    return s;
  }
  /** The host's withDialog: a credit is needed, one dialog at a time, the credit is spent when the dialog shows. null = cancelled. */
  private async dialog(proposed: string): Promise<string | null> {
    if (this.credits < 1) throw coded('not_permitted', 'no user gesture');
    if (this.dialogUp) throw coded('rate_limited', 'a file dialog is already open');
    this.credits--;
    this.dialogUp = true;
    this.dialogs.push(proposed);
    try {
      await Promise.resolve();
      const a = this.answer;
      return a === null ? null : a === undefined ? proposed : a;
    } finally { this.dialogUp = false; }
  }
  private async wait(at: 'write' | 'end'): Promise<void> {
    await Promise.resolve();
    if (this.stalled) await this.stalled;
    const f = this.fault;
    if (f && f.at === at && ++f.seen === f.nth) { this.fault = null; throw coded('unavailable', 'the file could not be written'); }
  }
  private finish(name: string, chunks: Uint8Array[], size: number, hash: ReturnType<typeof createHash>): void {
    const bytes = this.retain ? Buffer.concat(chunks) : new Uint8Array(0);
    this.files.push({ name, bytes, size, sha256: hash.digest('hex'), text: () => Buffer.from(bytes).toString('utf8') });
  }
}
