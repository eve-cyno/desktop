// Node-only self-test of the `files` capability (API 1.1.0: files.ts, hostapi/filesmethods.ts): node dist/selftest-files.js
// The dialogs, the overlays and the gesture clock are fakes; the files are real, in a temp folder. No output line names a path: the temp
// folder's name is checked against every result, error message and log line instead (F-no-path).
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { GestureCredits } from './gesture';
import { FILES_EXTENSIONS, FILES_MAX_BYTES, FilesService, decodeText, pickOpen, pickSave } from './files';
import type { FileDialogs } from './files';
import { writeFileAtomicAsync } from './atomicfile';
import { registerFilesMethods } from './hostapi/filesmethods';
import { Dispatcher } from './hostapi/registry';
import type { CallCtx } from './hostapi/registry';
import { FakeCynod } from './hostapi/fakecynod';
import { OsServices } from './os';
import { emptyGranted } from './grants';
import type { ManifestV1 } from './manifest';
import { MAX_INBOUND_BYTES, exceedsBytes } from './sizecap';
import { installNameGuard } from './nameguard';
import { selftest } from './selfcheck';

const nameLeaks = installNameGuard();
const suite = selftest('files');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

const ID = 'dev.test.files', ID2 = 'dev.test.files2';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-files-'));
const TMP_NAME = path.basename(dir);
const results: unknown[] = []; // every value and every error message a plugin could see
const logs: string[] = [];
const events: string[] = []; // hide / show-dialog / restore, in order
const reasons: string[] = []; // the hide and restore reasons
let clock = 10_000;
const now = () => clock;
const mainCredits = new GestureCredits(now);
const osCredits = new GestureCredits(now); // stands for the thumbnail and hotkey credits: the service never sees this store

// What the next dialog answers: a path, null (cancelled), a throw, or a promise the test settles itself (a dialog left open).
type Answer = string | null | Error | Promise<string | null>;
const answers: Answer[] = [];
let shown = 0;
const asked: { kind: 'save' | 'open'; title: string; defaultName?: string; extensions: string[] }[] = [];
const answer = async (): Promise<string | null> => {
  const a = answers.shift();
  if (a === undefined) return null;
  if (a instanceof Error) throw a;
  return a;
};
const dialogs: FileDialogs = {
  async save(o) { shown++; events.push('show-dialog'); asked.push({ kind: 'save', title: o.title, defaultName: o.defaultName, extensions: [...o.extensions] }); return answer(); },
  async open(o) { shown++; events.push('show-dialog'); asked.push({ kind: 'open', title: o.title, extensions: [...o.extensions] }); return answer(); },
};
const svc = new FilesService({
  dialogs, mainCredits,
  overlays: { hideAll: r => { events.push('hide'); reasons.push(r); }, restoreAll: r => { events.push('restore'); reasons.push(r); } },
  nameOf: id => (id === ID ? 'Files Test' : 'Other Test'),
  log: c => { logs.push(c); },
});

// The code of a rejected call ('' when it resolved); the message goes to `results` too.
const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try { results.push(await p); return ''; } catch (e) { const x = e as { code?: unknown; message?: unknown }; results.push(x.message); return typeof x.code === 'string' ? x.code : 'uncoded'; }
};
const codeSync = (f: () => unknown): string => {
  try { results.push(f()); return ''; } catch (e) { const x = e as { code?: unknown; message?: unknown }; results.push(x.message); return typeof x.code === 'string' ? x.code : 'uncoded'; }
};
const msgOf = async (p: Promise<unknown>): Promise<string> => { try { await p; return ''; } catch (e) { return String((e as { message?: unknown }).message); } };
const later = () => { clock += 1001; }; // every credit given so far has expired
const p = pickSave({ suggestedName: 'layout.json', text: 'hello', extensions: ['json'] });
const o = pickOpen({ extensions: ['json', 'txt'] });
const TEXT = 'line one\r\nline two łódź ✓ \u{1F680}\n\ttabbed "quoted" \\ back\n';
const target = path.join(dir, 'export.json');

async function main() {
  // ---- the gesture rule ----------------------------------------------------------------------------------------------------------
  check('F-no-gesture', (await codeOf(svc.saveText(ID, 'main', p))) === 'not_permitted' && shown === 0 && events.length === 0);
  check('F-no-gesture-message', (await msgOf(svc.openText(ID, 'main', o))) === 'no user gesture' && shown === 0);
  mainCredits.grant(ID);
  check('F-overlay-page', (await codeOf(svc.openText(ID, 'overlay', o))) === 'not_permitted' && shown === 0 && mainCredits.has(ID)); // checked first: the credit stays
  check('F-overlay-page-message', (await msgOf(svc.saveText(ID, 'overlay', p))) === 'files belong to the main page' && mainCredits.has(ID));
  later();
  osCredits.grant(ID);
  check('F-hotkey-credit-not-enough', osCredits.has(ID) && (await codeOf(svc.openText(ID, 'main', o))) === 'not_permitted' && shown === 0);
  mainCredits.grant(ID);
  clock += 1001;
  check('F-gesture-1000ms', (await codeOf(svc.openText(ID, 'main', o))) === 'not_permitted' && shown === 0);
  mainCredits.grant(ID);
  clock += 1000;
  answers.push(null);
  check('F-gesture-at-1000ms', (await codeOf(svc.openText(ID, 'main', o))) === '' && shown === 1);
  // One gesture, one dialog: the credit is spent when the dialog opens.
  later();
  mainCredits.grant(ID);
  answers.push(null);
  const first = await codeOf(svc.openText(ID, 'main', o));
  check('F-one-gesture-one-dialog', first === '' && (await codeOf(svc.openText(ID, 'main', o))) === 'not_permitted' && shown === 2);

  // ---- one dialog per plugin at a time -------------------------------------------------------------------------------------------
  later();
  mainCredits.grant(ID); mainCredits.grant(ID);
  let release: (v: string | null) => void = () => {};
  answers.push(new Promise<string | null>(r => { release = r; }));
  const held = svc.openText(ID, 'main', o);
  await new Promise<void>(r => setImmediate(r));
  const second = await codeOf(svc.saveText(ID, 'main', p));
  check('F-one-dialog', second === 'rate_limited' && mainCredits.has(ID) && shown === 3); // first dialog still open, the credit kept
  const busyWhileOpen = svc.busy(ID) && !svc.busy(ID2);
  check('F-one-dialog-message', (await msgOf(svc.openText(ID, 'main', o))) === 'a file dialog is already open' && mainCredits.has(ID));
  mainCredits.grant(ID2);
  answers.push(null);
  check('F-one-dialog-per-plugin', (await codeOf(svc.openText(ID2, 'main', o))) === '' && shown === 4); // another plugin's dialog is its own
  release(null);
  check('F-one-dialog-cancelled', (await held) === null);
  check('F-busy-while-open', busyWhileOpen && !svc.busy(ID)); // PluginHost.isHeld: no idle suspension while the user is in the dialog
  answers.push(null);
  check('F-kept-credit-usable', (await codeOf(svc.openText(ID, 'main', o))) === '' && shown === 5 && !mainCredits.has(ID));

  // ---- params --------------------------------------------------------------------------------------------------------------------
  check('F-text-limit', codeSync(() => pickSave({ suggestedName: 'a.json', text: 'x'.repeat(FILES_MAX_BYTES + 1) })) === 'too_large' &&
    codeSync(() => pickSave({ suggestedName: 'a.json', text: 'x'.repeat(FILES_MAX_BYTES) })) === '');
  // UTF-8 bytes, not UTF-16 units: 2-byte characters reach the limit at half the length.
  const half = FILES_MAX_BYTES / 2;
  check('F-text-utf8-bytes', codeSync(() => pickSave({ suggestedName: 'a.json', text: 'é'.repeat(half) })) === '' &&
    codeSync(() => pickSave({ suggestedName: 'a.json', text: 'é'.repeat(half) + 'x' })) === 'too_large' &&
    codeSync(() => pickSave({ suggestedName: 'a.json', text: '\u{1F680}'.repeat(FILES_MAX_BYTES / 4 + 1) })) === 'too_large');
  // The 2 MiB call envelope (sizecap: a string counts its UTF-16 length) never refuses a text the 1 MiB UTF-8 rule accepts: UTF-16 length
  // <= UTF-8 bytes for every string, and escape-heavy text is not inflated by the measure.
  check('F-envelope-never-first', !exceedsBytes({ suggestedName: 'x'.repeat(64), text: '\u0001'.repeat(FILES_MAX_BYTES), extensions: ['abcdefgh', 'b', 'c', 'd'] }, MAX_INBOUND_BYTES) &&
    !exceedsBytes({ suggestedName: 'a', text: '"'.repeat(FILES_MAX_BYTES) }, MAX_INBOUND_BYTES) &&
    codeSync(() => pickSave({ suggestedName: 'a.json', text: '\u0001'.repeat(FILES_MAX_BYTES) })) === '');
  check('F-text-type', [undefined, 5, null, ['x']].every(t => codeSync(() => pickSave({ suggestedName: 'a.json', text: t })) === 'bad_params') &&
    codeSync(() => pickSave({ suggestedName: 'a.json', text: '' })) === '');
  check('F-text-lone-surrogate', codeSync(() => pickSave({ suggestedName: 'a.json', text: 'a\ud800b' })) === 'bad_params' &&
    codeSync(() => pickSave({ suggestedName: 'a.json', text: 'a\udc00' })) === 'bad_params' && codeSync(() => pickSave({ suggestedName: 'a.json', text: '\u{1F680}' })) === '');
  check('F-name-rules', ['', '.a', 'a/b.json', 'a\\b', 'x'.repeat(65), 'a‮b'].every(n => codeSync(() => pickSave({ suggestedName: n, text: '' })) === 'bad_params'));
  check('F-name-forbidden-chars', [':', '*', '?', '"', '<', '>', '|', '\n', '\u0000', '​'].every(c => codeSync(() => pickSave({ suggestedName: `a${c}b`, text: '' })) === 'bad_params') &&
    codeSync(() => pickSave({ suggestedName: 'my layout (2).json', text: '' })) === '' && [undefined, 5, null].every(n => codeSync(() => pickSave({ suggestedName: n, text: '' })) === 'bad_params'));
  // 64 code points, not 64 UTF-16 units: a name of 64 surrogate pairs (128 units) is fine, 65 is not.
  check('F-name-code-points', codeSync(() => pickSave({ suggestedName: '\u{1D400}'.repeat(64), text: '' })) === '' &&
    codeSync(() => pickSave({ suggestedName: '\u{1D400}'.repeat(65), text: '' })) === 'bad_params' && codeSync(() => pickSave({ suggestedName: 'x'.repeat(64), text: '' })) === '');
  check('F-ext-rules', codeSync(() => pickOpen({ extensions: ['JSON'] })) === 'bad_params' && pickOpen({}).extensions[0] === 'txt');
  check('F-ext-more', [[], ['a', 'b', 'c', 'd', 'e'], ['abcdefghi'], ['.json'], ['js on'], [''], [5], 'json', null].every(e => codeSync(() => pickOpen({ extensions: e })) === 'bad_params') &&
    JSON.stringify(pickOpen(undefined)) === '{"extensions":["txt"]}' && JSON.stringify(pickOpen({ extensions: ['json', 'json', 'txt'] })) === '{"extensions":["json","txt"]}' &&
    JSON.stringify(pickSave({ suggestedName: 'a', text: '' }).extensions) === '["txt"]' && pickOpen({ extensions: ['json', 'txt', 'csv', 'md'] }).extensions.length === 4 &&
    codeSync(() => pickOpen({ extensions: ['json', 'txt', 'csv', 'md', 'xml'] })) === 'bad_params');
  // Data extensions only, for the filter (save and open) and for the suggested name's own extension (as Windows reads it: after the
  // last dot; trailing dots and spaces, which Windows drops, are refused). A name without a dot gets the first requested extension.
  const RUNNABLE = ['bat', 'cmd', 'vbs', 'js', 'hta', 'url', 'ps1', 'desktop', 'exe', 'sh', 'lnk', 'scr', 'msi', 'jar', 'html', 'svg', 'reg', 'com', 'pif', 'wsf'];
  check('F-ext-allowlist', JSON.stringify(FILES_EXTENSIONS) === '["json","txt","csv","md","xml","yaml","yml","log"]' &&
    RUNNABLE.every(e => codeSync(() => pickOpen({ extensions: [e] })) === 'bad_params' && codeSync(() => pickSave({ suggestedName: 'a', text: '', extensions: ['json', e] })) === 'bad_params') &&
    FILES_EXTENSIONS.every(e => codeSync(() => pickOpen({ extensions: [e] })) === '' && codeSync(() => pickSave({ suggestedName: `a.${e}`, text: '', extensions: [e] })) === ''));
  const badNames = ['run.cmd', 'run.bat', 'x.ps1', 'a.desktop', 'a.vbs', 'a.hta', 'a.url', 'a.js', `layout.json${' '.repeat(30)}.cmd`, 'a.json.cmd', 'a.CMD', 'a.Cmd',
    'a.json.', 'a.json ', 'a.json　', 'a.', 'a ', 'a..', 'v1.2', 'a. json', 'a.Kml', 'a.jѕon', 'a.json '];
  check('F-name-ext-rules', badNames.every(n => codeSync(() => pickSave({ suggestedName: n, text: '', extensions: ['json'] })) === 'bad_params'),
    badNames.filter(n => codeSync(() => pickSave({ suggestedName: n, text: '', extensions: ['json'] })) !== 'bad_params').map(n => JSON.stringify(n)).join(' '));
  check('F-name-ext-ok', pickSave({ suggestedName: 'export.json', text: '' }).suggestedName === 'export.json' && pickSave({ suggestedName: 'a.JSON', text: '' }).suggestedName === 'a.JSON' &&
    pickSave({ suggestedName: 'my layout (2).yaml', text: '', extensions: ['json'] }).suggestedName === 'my layout (2).yaml' &&
    pickSave({ suggestedName: 'archive.tar.json', text: '' }).suggestedName === 'archive.tar.json');
  check('F-name-no-ext-gets-first', pickSave({ suggestedName: 'layout', text: '', extensions: ['yaml', 'json'] }).suggestedName === 'layout.yaml' &&
    pickSave({ suggestedName: 'layout', text: '' }).suggestedName === 'layout.txt' && pickSave({ suggestedName: 'x'.repeat(64), text: '', extensions: ['md'] }).suggestedName === `${'x'.repeat(64)}.md`);
  // Minor 5: the Windows device names, alone or with any extension, in any case.
  const reserved = ['CON', 'con', 'PRN.json', 'aux.txt', 'Nul.json', 'NUL.tar.json', 'COM1', 'com9.json', 'LPT1', 'lpt9.yaml', 'COM0.json', 'LPT0', 'COM¹.json', 'LPT³', 'CONIN$.txt', 'conout$', 'CON .json'];
  check('F-name-reserved', reserved.every(n => codeSync(() => pickSave({ suggestedName: n, text: '' })) === 'bad_params') &&
    ['CONSOLE.json', 'COM10.json', 'LPT10', 'nul2.txt', 'icon.json', 'auxiliary', 'my con.json'].every(n => codeSync(() => pickSave({ suggestedName: n, text: '' })) === ''),
    reserved.filter(n => codeSync(() => pickSave({ suggestedName: n, text: '' })) !== 'bad_params').join(' '));
  check('F-params-shape', [null, 'x', 5, []].every(r => codeSync(() => pickSave(r)) === 'bad_params' && codeSync(() => pickOpen(r)) === 'bad_params'));
  // `pick` builds a fresh object: nothing else of the plugin's params goes through.
  const picked = pickSave({ suggestedName: 'a.json', text: 't', extensions: ['json'], extra: 1, __proto__: { polluted: true } } as unknown);
  check('F-pick-fresh', JSON.stringify(Object.keys(picked).sort()) === '["extensions","suggestedName","text"]' && !('polluted' in picked));

  // ---- cancel, the round trip, the dialog's inputs ------------------------------------------------------------------------------
  later();
  mainCredits.grant(ID);
  answers.push(null);
  const saveCancelled = await svc.saveText(ID, 'main', pickSave({ suggestedName: 'export.json', text: TEXT, extensions: ['json'] }));
  mainCredits.grant(ID);
  answers.push(null);
  const openCancelled = svc.openText(ID, 'main', o);
  check('F-cancel', saveCancelled === false && (await openCancelled) === null && !fs.existsSync(target));
  events.length = 0; reasons.length = 0;
  mainCredits.grant(ID);
  answers.push(target);
  const saved = await svc.saveText(ID, 'main', pickSave({ suggestedName: 'export.json', text: TEXT, extensions: ['json'] }));
  results.push(saved);
  const events1 = [...events];
  mainCredits.grant(ID);
  answers.push(target);
  const back = svc.openText(ID, 'main', o);
  check('F-roundtrip', saved === true && fs.readFileSync(target, 'utf8') === TEXT && (await back) === TEXT);
  const lastSave = asked.filter(a => a.kind === 'save').at(-1), lastOpen = asked.filter(a => a.kind === 'open').at(-1);
  check('F-dialog-inputs', lastSave?.title === 'Files Test: Save file' && lastSave.defaultName === 'export.json' && JSON.stringify(lastSave.extensions) === '["json"]' &&
    lastOpen?.title === 'Files Test: Open file' && JSON.stringify(lastOpen.extensions) === '["json","txt"]', JSON.stringify([lastSave?.title, lastOpen?.title]));
  check('F-bytes-as-given', fs.readFileSync(target).equals(Buffer.from(TEXT, 'utf8'))); // no BOM added, CRLF kept, nothing converted
  // A save replaces an existing file.
  mainCredits.grant(ID);
  answers.push(target);
  await svc.saveText(ID, 'main', pickSave({ suggestedName: 'export.json', text: 'short' }));
  check('F-replace', fs.readFileSync(target, 'utf8') === 'short');

  // ---- what a picked file may be -------------------------------------------------------------------------------------------------
  const openOf = async (content: number | Buffer): Promise<unknown> => {
    const f = path.join(dir, 'in.txt');
    fs.writeFileSync(f, typeof content === 'number' ? Buffer.alloc(content, 0x61) : content);
    mainCredits.grant(ID);
    answers.push(f);
    return svc.openText(ID, 'main', o);
  };
  const codeOfOpen = async (c: number | Buffer) => codeOf(openOf(c) as Promise<unknown>);
  check('F-open-big', (await codeOfOpen(FILES_MAX_BYTES + 1)) === 'too_large' && (await codeOfOpen(Buffer.from([0xff, 0xfe, 0x00]))) === 'unavailable');
  check('F-open-at-limit', (await openOf(FILES_MAX_BYTES)) === 'a'.repeat(FILES_MAX_BYTES));
  check('F-open-bom-crlf', (await openOf(Buffer.from([0xef, 0xbb, 0xbf, 0x61, 0x0d, 0x0a, 0x62]))) === 'a\r\nb' && (await openOf(Buffer.alloc(0))) === '');
  check('F-open-not-utf8', (await codeOfOpen(Buffer.from([0xff, 0xfe, 0x61, 0x00]))) === 'unavailable' && (await codeOfOpen(Buffer.from([0xed, 0xa0, 0x80]))) === 'unavailable' &&
    (await codeOfOpen(Buffer.from([0xc0, 0xaf]))) === 'unavailable' && (await codeOfOpen(Buffer.from([0x61, 0xe2, 0x82]))) === 'unavailable');
  check('F-decode', decodeText(Buffer.from([0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf, 0x61])) === '﻿a' && decodeText(Buffer.from('ł\r\n', 'utf8')) === 'ł\r\n' &&
    codeSync(() => decodeText(Buffer.from([0x80]))) === 'unavailable');
  mainCredits.grant(ID);
  answers.push(dir); // a folder
  check('F-open-folder', (await codeOf(svc.openText(ID, 'main', o))) === 'unavailable');
  mainCredits.grant(ID);
  answers.push(path.join(dir, 'missing.txt'));
  check('F-open-missing', (await codeOf(svc.openText(ID, 'main', o))) === 'unavailable');
  mainCredits.grant(ID);
  answers.push('relative.txt');
  check('F-open-relative-path', (await codeOf(svc.openText(ID, 'main', o))) === 'unavailable');
  if (process.platform !== 'win32') {
    // A FIFO with no writer must not hang the host: it is not a regular file.
    const fifo = path.join(dir, 'fifo');
    let made = false;
    try { execFileSync('mkfifo', [fifo]); made = true; } catch { /* no mkfifo */ }
    if (made) {
      mainCredits.grant(ID);
      answers.push(fifo);
      const r = await Promise.race([codeOf(svc.openText(ID, 'main', o)), new Promise<string>(res => setTimeout(() => res('hung'), 3000))]);
      check('F-open-fifo', r === 'unavailable', r);
      fs.rmSync(fifo, { force: true });
    } else console.log('SKIP F-open-fifo: mkfifo is not available');
  }

  // ---- failures: no path, overlays always restored --------------------------------------------------------------------------------
  mainCredits.grant(ID);
  answers.push(path.join(dir, 'no-such-folder', 'x.json'));
  events.length = 0;
  const failCode = await codeOf(svc.saveText(ID, 'main', p));
  const eventsFail = [...events];
  check('F-save-fails-unavailable', failCode === 'unavailable' && logs.some(l => /ENOENT/.test(l)), logs.join(' | '));
  events.length = 0;
  mainCredits.grant(ID);
  answers.push(new Error(`dialog broke at ${dir}`));
  const thrown = await codeOf(svc.saveText(ID, 'main', p));
  const afterThrow = [...events];
  check('F-dialog-throws', thrown === 'unavailable');
  check('F-overlays-hidden', events1.join(',') === 'hide,show-dialog,restore' && afterThrow.join(',') === 'hide,show-dialog,restore' &&
    eventsFail.join(',') === 'hide,show-dialog,restore' && reasons.every(r => r === 'files'), `${events1.join(',')} / ${afterThrow.join(',')} / ${eventsFail.join(',')}`);
  // After a throw the plugin is not left "with a dialog open".
  mainCredits.grant(ID);
  answers.push(null);
  check('F-not-stuck-after-throw', (await codeOf(svc.openText(ID, 'main', o))) === '');
  check('F-no-path', !JSON.stringify(results).includes(TMP_NAME) && !logs.join('\n').includes(TMP_NAME) && logs.length > 0, logs.join(' | '));
  check('F-atomic', !fs.readdirSync(dir).some(f => f.endsWith('.tmp')));

  // ---- Minor 1: the save does not block the main process (writeFileAtomicAsync: the same temp file, O_EXCL, rename scheme) ---------
  {
    const f = path.join(dir, 'async.json');
    await writeFileAtomicAsync(f, 'one');
    await writeFileAtomicAsync(f, Buffer.from('two ł', 'utf8'));
    const mode = fs.statSync(f).mode & 0o777;
    check('F-async-write', fs.readFileSync(f, 'utf8') === 'two ł' && (process.platform === 'win32' || mode === 0o600) && !fs.readdirSync(dir).some(x => x.endsWith('.tmp')), mode.toString(8));
    const missing = await writeFileAtomicAsync(path.join(dir, 'nope', 'x.json'), 'x').then(() => 'ok', (e: NodeJS.ErrnoException) => e.code ?? 'error');
    const sub = path.join(dir, 'busy-dir');
    fs.mkdirSync(path.join(sub, 'inside'), { recursive: true }); // a non-empty folder as the target: the rename fails after the temp file was written
    const overDir = await writeFileAtomicAsync(sub, 'x').then(() => 'ok', (e: NodeJS.ErrnoException) => e.code ?? 'error');
    check('F-async-write-fails-clean', missing === 'ENOENT' && overDir !== 'ok' && !fs.readdirSync(dir).some(x => x.endsWith('.tmp')), `${missing} ${overDir}`);
    fs.rmSync(sub, { recursive: true, force: true });
    // The event loop turns while the file is written: with a synchronous write the save would finish inside the same microtask run.
    let turned = false;
    mainCredits.grant(ID);
    answers.push(path.join(dir, 'yield.json'));
    const saving = svc.saveText(ID, 'main', pickSave({ suggestedName: 'yield.json', text: 'y'.repeat(4096) }));
    setImmediate(() => { turned = true; });
    check('F-save-yields', (await saving) === true && turned && fs.readFileSync(path.join(dir, 'yield.json'), 'utf8').length === 4096);
  }

  // ---- Minor 2: an IO that never settles (a hung network mount) ends in `unavailable`, and the plugin is not left hidden or busy -----
  {
    const ev: string[] = [], lg: string[] = [];
    const never = () => new Promise<never>(() => {});
    let dialogAnswer: () => Promise<string | null> = async () => path.join(dir, 'hung.json');
    const slow = new FilesService({
      dialogs: { save: () => { ev.push('show-dialog'); return dialogAnswer(); }, open: () => { ev.push('show-dialog'); return dialogAnswer(); } },
      mainCredits, overlays: { hideAll: () => { ev.push('hide'); }, restoreAll: () => { ev.push('restore'); } },
      nameOf: () => 'Slow Test', log: c => { lg.push(c); },
      io: { write: never, read: never, openSink: never }, ioTimeoutMs: 40,
    });
    later();
    mainCredits.grant(ID);
    const t0 = Date.now();
    const saveCode = await codeOf(slow.saveText(ID, 'main', p));
    const saveMs = Date.now() - t0;
    const evSave = ev.splice(0).join(',');
    mainCredits.grant(ID);
    const readCode = await codeOf(slow.openText(ID, 'main', o));
    const evRead = ev.splice(0).join(',');
    check('F-io-timeout', saveCode === 'unavailable' && readCode === 'unavailable' && evSave === 'hide,show-dialog,restore' && evRead === 'hide,show-dialog,restore' &&
      !slow.busy(ID) && saveMs < 2000 && lg.join() === 'files: save timed out,files: read timed out', `${saveCode} ${readCode} ${evSave} ${evRead} ${lg.join()}`);
    mainCredits.grant(ID);
    dialogAnswer = async () => null;
    check('F-io-timeout-released', (await codeOf(slow.openText(ID, 'main', o))) === ''); // not rate_limited: the dialog mark went
    // The dialog itself has no time limit: the user may take as long as they like.
    let close: (v: string | null) => void = () => {};
    dialogAnswer = () => new Promise<string | null>(r => { close = r; });
    ev.length = 0;
    mainCredits.grant(ID);
    const open = slow.openText(ID, 'main', o);
    await new Promise<void>(r => setTimeout(r, 150)); // well past the 40 ms IO limit
    const whileOpen = ev.join(',');
    const busyOpen = slow.busy(ID);
    close(null);
    check('F-dialog-no-timeout', whileOpen === 'hide,show-dialog' && busyOpen && (await open) === null && ev.join(',') === 'hide,show-dialog,restore' && !slow.busy(ID), whileOpen);
  }

  // ---- through the dispatcher: the grant, the page, pick before the credit ------------------------------------------------------
  {
    const d = new Dispatcher({ now });
    registerFilesMethods(d, svc);
    const granted = { ...emptyGranted(), flags: { ...emptyGranted().flags, files: true } };
    const ctx = (g: typeof granted, page?: CallCtx['page']): CallCtx => ({
      manifest: { id: ID, contributes: {} } as unknown as ManifestV1, granted: g, cynod: { call: () => Promise.reject(new Error('unused')) }, emit: () => {}, ...(page ? { page } : {}),
    });
    const call = (c: CallCtx, method: string, params: unknown) => d.dispatch(c, { id: 1, method, params });
    later();
    mainCredits.grant(ID);
    const notGranted = await call(ctx(emptyGranted()), 'files.openText', {});
    check('F-dispatch-needs-grant', notGranted.error?.code === 'not_permitted' && notGranted.error.message === 'files.openText' && mainCredits.has(ID));
    const bad = await call(ctx(granted), 'files.saveText', { suggestedName: '.x', text: '' });
    check('F-dispatch-pick-first', bad.error?.code === 'bad_params' && mainCredits.has(ID)); // a bad param never costs a credit
    const overlay = await call(ctx(granted, { key: 'overlay:3', overlayId: 3 }), 'files.openText', {});
    check('F-dispatch-overlay-page', overlay.error?.code === 'not_permitted' && overlay.error.message === 'files belong to the main page' && mainCredits.has(ID));
    answers.push(null);
    const shownBefore = shown;
    const ok = await call(ctx(granted, { key: 'main' }), 'files.openText', undefined);
    check('F-dispatch-main', ok.error === undefined && ok.result === null && shown === shownBefore + 1 && !mainCredits.has(ID));
    const again = await call(ctx(granted), 'files.saveText', { suggestedName: 'a.json', text: 'x' });
    check('F-dispatch-no-gesture', again.error?.code === 'not_permitted' && again.error.message === 'no user gesture');
  }

  // ---- the host's credit stores: the main page's own store is cleared with the page ----------------------------------------------
  {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-files-os-'));
    try {
      const osr = new OsServices({ cynod: new FakeCynod([]), screen: { displays: () => [], toDip: r => ({ ...r }), fromDip: r => ({ ...r }), onChange: () => {} }, userData, platform: 'linux' });
      osr.mainCredits.grant(ID);
      osr.credits.grant(ID);
      const separate = osr.mainCredits !== osr.credits && osr.mainCredits.has(ID);
      osr.resetPlugin(ID);
      check('F-main-credits-reset', separate && !osr.mainCredits.has(ID) && !osr.credits.has(ID));
    } finally { fs.rmSync(userData, { recursive: true, force: true }); }
  }

  // ---- The source has exactly one main-page grant, after `if (!main) return;` (a thumbnail click or a hotkey can never earn one). Since API 1.29.0
  // it lives in OsServices.pagePress, which plugins.ts calls once, from the page's input-event, with `main` = the page is the main page. The move credits of
  // windows.setBounds have two grant sites: that same main-page branch and a delivered hotkey press (hotkeys.ts); a thumbnail press never grants one. ----
  {
    const src = path.join(__dirname, '..', 'src');
    const product = (rel: string) => rel.endsWith('.ts') && !/(^|\/)(selftest|testmode|loadtest|livetest)-[^/]*$/.test(rel);
    const files = (fs.readdirSync(src, { recursive: true }) as string[]).map(f => f.split(path.sep).join('/')).filter(product);
    const grants = (text: string) => text.split('\n').filter(l => l.includes('mainCredits.grant('));
    check('F-grant-scan-control', grants('a.mainCredits.grant(x);\nif (main) this.os.mainCredits.grant(m.id);').length === 2); // the scan can see two
    const sites = files.flatMap(f => grants(fs.readFileSync(path.join(src, f), 'utf8')).map(l => ({ f, l: l.trim() })));
    const users = files.filter(f => fs.readFileSync(path.join(src, f), 'utf8').includes('mainCredits')).sort();
    const j = (v: unknown) => JSON.stringify(v);
    const osSrc = fs.readFileSync(path.join(src, 'os.ts'), 'utf8'), pluginsSrc = fs.readFileSync(path.join(src, 'plugins.ts'), 'utf8');
    const pagePress = /\n  pagePress\(pluginId: string, main: boolean\): void \{\n([^]*?)\n  \}/.exec(osSrc)?.[1].split('\n').map(l => l.trim()) ?? [];
    const callers = files.flatMap(f => fs.readFileSync(path.join(src, f), 'utf8').split('\n').filter(l => l.includes('pagePress(')).map(l => ({ f, l: l.trim() })))
      .filter(c => !(c.f === 'os.ts' && c.l.startsWith('pagePress(pluginId')));
    check('F-one-main-grant', files.length > 50 && sites.length === 1 && sites[0].f === 'os.ts' && sites[0].l === 'this.mainCredits.grant(pluginId);' &&
      j(pagePress) === j(['this.credits.grant(pluginId);', 'if (!main) return;', 'this.mainCredits.grant(pluginId);', 'this.moveCredits.grant(pluginId);']) &&
      callers.length === 1 && callers[0].f === 'plugins.ts' && callers[0].l === 'this.os.pagePress(m.id, main);' && pluginsSrc.includes("const main = page.key === 'main';"),
      `${sites.map(s => `${s.f}: ${s.l}`).join(' | ')} ${j(pagePress)} ${j(callers)}`);
    const moveSites = files.flatMap(f => fs.readFileSync(path.join(src, f), 'utf8').split('\n').filter(l => l.includes('moveCredits') && l.includes('.grant(')).map(l => `${f}: ${l.trim()}`));
    check('F-move-grant-sites (API 1.29.0): move credits are granted only by a main-page press (OsServices.pagePress) and a delivered hotkey press',
      j(moveSites) === j(['hotkeys.ts: this.deps.moveCredits?.grant(e.pluginId);', 'os.ts: this.moveCredits.grant(pluginId);']), j(moveSites));
    // Nothing else holds the store under another name: only these files name it, and files.ts, hostapi/methods.ts and hostapi/permissionsmethods.ts (permissions.request,
    // API 1.17.0) only read and spend it. testmodes.ts (the test-build host methods) only reads it (`has`), to prove a grant call did not spend the credit; it never grants.
    // hostapi/esiwrite.ts (esi.saveFitting and esi.deleteFitting) only reads and spends it: the credit opens the host's confirmation.
    const spenders = ['files.ts', 'hostapi/esiwrite.ts', 'hostapi/methods.ts', 'hostapi/permissionsmethods.ts', 'testmodes.ts'];
    check('F-main-credits-users', users.join() === 'files.ts,hostapi/esiwrite.ts,hostapi/methods.ts,hostapi/permissionsmethods.ts,os.ts,plugins.ts,testmodes.ts'
      && !spenders.some(f => /mainCredits\.grant|\.grant\(/.test(fs.readFileSync(path.join(src, f), 'utf8'))), users.join());

    // A plugin host method that only test builds answer throws in the packaged app, where no test build can see it: `viewOf` under
    // `layer.raise` once refused every popup over a plugin view. Product code never calls one outside a TEST_BUILD line.
    const testOnly = [...fs.readFileSync(path.join(src, 'plugins.ts'), 'utf8').matchAll(/^ {2}(?:async )?(\w+)\([^\n]*\{\n\s+if \(!TEST_BUILD\)/gm)].map(m => m[1]);
    const callsTo = (names: string[], text: string) => text.split('\n')
      .filter(l => !l.includes('TEST_BUILD') && new RegExp(`\\b(?:host|hostRef)\\??\\.(?:${names.join('|')})\\(`).test(l));
    check('F-test-only-scan-control', testOnly.includes('viewOf') && callsTo(['viewOf'], 'a = host.viewOf(id);\nb = this.viewOf(r);\nif (TEST_BUILD) host.viewOf(id);').length === 1, testOnly.join());
    const misuse = files.filter(f => !/^(plugins|egress-test|testmodes)\.ts$/.test(f)).flatMap(f => callsTo(testOnly, fs.readFileSync(path.join(src, f), 'utf8')).map(l => `${f}: ${l.trim().slice(0, 90)}`));
    check('F-test-only-not-in-product', misuse.length === 0, misuse.join(' | '));
  }
}

main().catch(e => { suite.count(false); console.log(`FAIL selftest-files threw: ${String((e as Error)?.message ?? e).split(TMP_NAME).join('<tmp>')}`); }).then(() => {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  check('NO-NAMES-IN-OUTPUT', nameLeaks().length === 0, nameLeaks().join(' | '));
  suite.end();
  if (process.exitCode) process.exit();
});
