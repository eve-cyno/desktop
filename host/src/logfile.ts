// The local log file: <userData>/logs/eve-cyno.log, rotated at 2 MiB with 3 files kept (.log, .1, .2), so at most about 6 MiB
// on disk. It holds every console line of main and every sidecar stderr line (prefixed "cynod: " by the caller), in product
// and test builds. It is never uploaded. Lines carry no names, ids or tokens (the same rule as every other log); in a Node process
// warning (Electron's frame that failed to load among them) a URL keeps at most a real scheme, also when it holds spaces, a network
// target (address, host:port, the name after an errno code or "host") goes, and a frame keeps only a code location; terminal control
// sequences (a child's colours) go first, then the home directory (a pass that cuts a path at a space must not leave the rest of
// the user name; the terminal copy of a warning is the file's text); the scrub reads the first 64 KiB of a warning and fails closed, and a console line that
// cannot be formatted leaves a fixed placeholder in both
// copies. teeConsole also takes over Node's warning printer, which keeps the console.error of the first warning it printed. A write
// failure is silent and the next line tries again.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { format } from 'node:util';

const NAME = 'eve-cyno.log';

// The home directory is the OS user name, which is owner data: it never reaches the file. Plain, forward-slash and
// doubled-backslash forms (slog's TextHandler quotes a Windows path) and the percent-encoded form a file: URL holds (an ES module's
// frame: file:///C:/Users/Pilot%20One/...); case-insensitive on Windows. `homes` is the home and its aliases (windowsHomeAliases);
// a trailing separator goes first (HOME=/home/al/ still scrubs "cwd /home/al failed"), and an empty one or a filesystem root is skipped.
export function homeScrubber(homes: string | readonly string[], ci: boolean): (s: string) => string {
  const kept = (typeof homes === 'string' ? [homes] : homes).map(h => h.replace(/[\\/]+$/, '')).filter(h => h && !/^(?:[A-Za-z]:)?[\\/]*$/.test(h));
  if (!kept.length) return s => s; // nothing to scrub
  const forms = [...new Set(kept.flatMap(h => [h, h.replaceAll('\\', '/'), h.replaceAll('\\', '\\\\'), fileUrlPath(h), fileUrlPath(h.replaceAll('\\', '/'))]))]
    .filter(Boolean).sort((a, b) => b.length - a.length);
  // Not when a name character follows: /home/al must not touch /home/alice or /home/al-x, but does scrub /home/al: and /home/al) (Go's PathError shape).
  const re = new RegExp(`(?:${forms.map(f => f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}\\p{N}_-])`, ci ? 'giu' : 'gu');
  return s => s.replace(re, '~');
}

// Windows 8.3 short names: TEMP, TMP and os.tmpdir() often hold the home's short form (C:\Users\ALPHAB~1\AppData\Local\Temp), which
// the long home never matches, and a temp path (claudecli's mkdtemp) can reach a log line. For each path, its first N components
// (N = the home's) are an alias when they differ from the home and `realpath` (fs.realpathSync.native, which expands a short name)
// resolves them to the home or to realpath(home) (a home that is a junction or a symlink: C:\Users\al -> D:\Profiles\al, whose
// target and its short form are aliases too, so N is also the target's); compared case-insensitively. A UNC path keeps its leading
// \\, and a \\?\ or \\.\ prefix goes first (\\?\UNC\srv\share is \\srv\share). A path that does not resolve is skipped.
export function windowsHomeAliases(home: string, paths: readonly (string | undefined)[], realpath: (p: string) => string): string[] {
  const split = (p: string): [string, string[]] => {
    const q = p.replace(/^[\\/]{2}[?.][\\/](?:UNC[\\/])?/i, m => /UNC/i.test(m) ? '\\\\' : '');
    return [/^[\\/]{2}/.test(q) ? '\\\\' : /^[\\/]/.test(q) ? '\\' : '', q.split(/[\\/]+/).filter(Boolean)];
  };
  const join = ([root, parts]: [string, string[]], k = parts.length) => root + parts.slice(0, k).join('\\');
  const norm = (p: string) => join(split(p)).toLowerCase(), same = (a: string, b: string) => norm(a) === norm(b);
  const h = join(split(home));
  let hReal: string | undefined;
  try { hReal = realpath(h); } catch { /* missing or unreadable: the home alone */ }
  const counts = [...new Set([split(h)[1].length, ...(hReal === undefined ? [] : [split(hReal)[1].length])])];
  const out: string[] = [];
  for (const p of paths) {
    if (!p) continue;
    const sp = split(p);
    for (const n of counts) {
      if (sp[1].length < n) continue;
      const prefix = join(sp, n);
      if (same(prefix, h) || out.some(a => same(a, prefix))) continue;
      try {
        const r = realpath(prefix);
        if (same(r, h) || (hReal !== undefined && same(r, hReal))) out.push(prefix);
      } catch { /* missing or unreadable: no alias */ }
    }
  }
  // The target itself always: a path under the home that went through a realpath names it, wherever TEMP and TMP point.
  if (hReal !== undefined && !same(hReal, h) && !out.some(a => same(a, hReal))) out.push(join(split(hReal)));
  return out;
}

// The OS user's home and, on Windows, its 8.3 aliases from the temp directories.
function osHomes(): string[] {
  const home = os.homedir();
  if (process.platform !== 'win32') return [home];
  try { return [home, ...windowsHomeAliases(home, [os.tmpdir(), process.env.TEMP, process.env.TMP], p => fs.realpathSync.native(p))]; } catch { return [home]; }
}

// A path as Node's pathToFileURL writes it into a file: URL: every character outside its kept set percent-encoded (a space is %20,
// a non-ASCII letter its UTF-8 bytes, ~ is %7E). '' for a path with a lone surrogate, which has no UTF-8 form.
function fileUrlPath(p: string): string {
  let out = '';
  for (const ch of p) {
    if (/^[A-Za-z0-9!$&'()*+,\-./:;=@_]$/.test(ch)) out += ch;
    else if (ch === '~') out += '%7E';
    else { try { out += encodeURIComponent(ch); } catch { return ''; } }
  }
  return out;
}

// API keys never reach the file. Known key shapes, the value after Bearer / x-api-key, a JSON api_key field, and every
// string in `exact` (a key the caller holds) become <redacted>. Plain words such as ask-me or sk-1 stay.
export function redactSecrets(s: string, exact: readonly string[] = []): string {
  let r = s;
  for (const x of [...exact].filter(Boolean).sort((a, b) => b.length - a.length)) r = r.split(x).join('<redacted>'); // before the patterns, so a key that holds a pattern goes whole
  // A key name (x-api-key, api_key, apiKey) in any log shape: quoted, escaped-quoted (JSON inside a string) or bare; separator :, = or =>.
  return r
    .replace(/(\b(?:x-api-key|api_?key)\\?["']?\s*(?::|=>|=)\s*\\?["']?)[^\s"',;\\}]+/gi, '$1<redacted>')
    .replace(/(\bBearer\s+)[^\s"',;\\}]+/gi, '$1<redacted>')
    .replace(/("api_?key"\s*:\s*")[^"]*(")/gi, '$1<redacted>$2')
    .replace(/sk-ant-[A-Za-z0-9_-]{8,}/g, '<redacted>')
    .replace(/sk-[A-Za-z0-9_-]{16,}/g, '<redacted>');
}

// The scrubber of every caller that passes none (safeError, scrubRefusal, scrubProcessOutput, wireEgressProc): the OS user's home, and
// while teeConsole runs, its LogFile's (so main's callers scrub what the file scrubs). Nested tees form a stack: a restore takes its own
// entry out, wherever it is, and the default becomes the latest tee still running, or the OS one when none runs.
const osScrub = homeScrubber(osHomes(), process.platform === 'win32');
// The running tees, oldest first. Each wrapper forwards to its entry's `originals`, so a tee restored out of order hands its own
// originals to the tee above it and drops out of the chain; only the top one writes the console methods back.
type Tee = { scrub: (s: string) => string; originals: ((...a: unknown[]) => void)[]; giveBack: () => void };
const teeScrubs: Tee[] = [];
let defaultScrub = osScrub;

// For text that is not under our control: quoted segments that hold a path go whole, then any remaining path-like token.
// Run it after the home scrubber (a home with a space would otherwise be cut at the space).
export function safeText(s: string): string {
  return s.replace(/(["'`])[^"'`\n]*[\\/][^"'`\n]*\1/g, '<path>').replace(/(?:[A-Za-z]:)?[\\/][^\s'"`]*/g, '<path>').slice(0, 300);
}

// For a message that may carry a character id or a URL (the broker's `invalid ESI path "/characters/90000101/wallet/"`) or text a plugin
// chose: control characters (newlines, NEL, line and paragraph separators) become a space first, so it cannot forge a log line; the home
// scrubber runs before the path pass (a home with a space); URLs (scheme://...) and quoted or bare paths become <url> / <path>, any run
// of 5 or more digits becomes <id>, and the text is capped at 200.
export function scrubRefusal(s: string, scrub: (s: string) => string = defaultScrub): string {
  const flat = s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ');
  return safeText(scrub(flat).replace(/[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s'"`]*/g, '<url>')).replace(/\d{5,}/g, '<id>').slice(0, 200);
}

// The text of a fatal error: name, code, message and stack, each through the home scrubber only (the locations stay
// debuggable). Never throws. A plain {code, message} rejection renders as code + message.
export function safeError(e: unknown, scrub: (s: string) => string = defaultScrub): string {
  try { return safeErrorText(e, scrub); } catch { return 'non-error'; } // a throwing getter or a hostile object never stops the FATAL path
}

function safeErrorText(e: unknown, scrub: (s: string) => string): string {
  if (e instanceof Error) {
    const code = (e as NodeJS.ErrnoException).code;
    const frames = String(e.stack ?? '').split('\n').filter(l => /^\s+at /.test(l)).join('\n');
    return scrub(`${e.name}${typeof code === 'string' ? ` ${code}` : ''}: ${e.message}${frames ? '\n' + frames : ''}`);
  }
  if (typeof e === 'string') return safeText(scrub(e));
  if (e !== null && typeof e === 'object') {
    const { code, message } = e as { code?: unknown; message?: unknown };
    if (typeof code === 'string' || typeof message === 'string') {
      return scrub([typeof code === 'string' ? code : '', typeof message === 'string' ? message : ''].filter(Boolean).join(': '));
    }
  }
  return 'non-error';
}

export class LogFile {
  readonly scrubHome: (s: string) => string; // the home scrubber of this file (teeConsole runs it before the warning scrub)
  private readonly maxBytes: number;
  private readonly keep: number;
  private size: number | undefined; // unknown until the file has been looked at (also after a failure)
  private closed = false;

  constructor(private readonly dir: string, o: { maxBytes?: number; keep?: number; home?: string; homeAliases?: readonly string[] } = {}) {
    // homeAliases is the test seam for windowsHomeAliases (a Linux run has no 8.3 names); by default the OS home's own aliases.
    this.scrubHome = homeScrubber(o.home === undefined ? [...osHomes(), ...(o.homeAliases ?? [])] : [o.home, ...(o.homeAliases ?? [])], process.platform === 'win32');
    this.maxBytes = o.maxBytes ?? 2 * 1024 * 1024;
    this.keep = Math.max(1, o.keep ?? 3);
  }

  private file(n: number): string { return path.join(this.dir, n === 0 ? NAME : `${NAME}.${n}`); }

  // Rotation: the oldest kept file goes, each other file moves one up, and the live file becomes .1. False when the live
  // file could not be moved (a Windows lock, a directory in the way): the caller then keeps it.
  private rotate(): boolean {
    for (let n = this.keep - 1; n >= 2; n--) {
      try { fs.renameSync(this.file(n - 1), this.file(n)); } catch { /* missing: nothing to move */ }
    }
    try {
      if (this.keep > 1) fs.renameSync(this.file(0), this.file(1)); else fs.rmSync(this.file(0), { force: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return false;
    }
    this.size = 0;
    return true;
  }

  // One text, possibly several lines: each line gets its own timestamp.
  line(s: string): void {
    if (this.closed) return;
    try {
      const ts = new Date().toISOString();
      const data = redactSecrets(this.scrubHome(s)).split(/\r?\n/).map(l => `${ts} ${l}\n`).join('');
      const bytes = Buffer.byteLength(data);
      if (this.size === undefined) {
        fs.mkdirSync(this.dir, { recursive: true });
        try { this.size = fs.statSync(this.file(0)).size; } catch { this.size = 0; }
      }
      if (this.size > 0 && this.size + bytes > this.maxBytes && !this.rotate() && this.size > 2 * this.maxBytes) return; // stuck: bounded at about twice the cap
      fs.appendFileSync(this.file(0), data, { mode: 0o600 });
      this.size += bytes;
    } catch {
      this.size = undefined; // look again (and recreate the directory) on the next line
    }
  }

  close(): void { this.closed = true; }
}

// Node's process warnings, as Node prints them through console.error: "(node:<pid>) ", then "[<code>] " for a deprecation, then
// "<type>: <message>" (Warning, DeprecationWarning, MaxListenersExceededWarning, UnhandledPromiseRejectionWarning with the rejected
// error's stack, Electron's "electron"), possibly followed by --trace-warnings frames and Node's hint line. A helper process's warning
// reaches main's console behind its tag ("[egress] (node:<pid>) ...", egresshost.ts). Their text can carry a URL or a network target a
// page or a plugin chose: Electron's "Failed to load URL", DEP0170's "The URL <url> is invalid", a rejection's "connect ECONNREFUSED
// <address>:<port>", "getaddrinfo ENOTFOUND <name>", TLS's "Host: <name>. is not in the cert's altnames: DNS:<name>" or "loading '<url>'".
// The targets go first: IPv6 (compressed or full, bracketed, with a zone or a port) and IPv4 addresses (four octets of at most 255)
// with or without a port, host:port (also with non-ASCII labels), the token after a network errno code (ECONNREFUSED, ENOTFOUND,
// EAI_AGAIN, ...; not any capitals word), and a dotted name after "host", "Host:", "hostname" or "CN:". After a word that names a
// version ("version", "Electron", "node", ...) only a bare dotted quad of single digits stays ("version 1.2.3.4"); "release 10.0.0.5"
// and an address with a port ("Electron 10.0.0.5:8443") go. Then the URLs: every URL keeps at most its scheme, and only a real one
// (KEPT_SCHEMES, lower-cased): http://<redacted>, data:<redacted>; any other scheme-shaped word (pilot:, eve:, also with non-ASCII
// letters) is text a plugin chose and goes with the rest. A URL is a scheme followed by non-whitespace (closing brackets and
// punctuation at its end stay), or, after a quote, everything up to the same quote on the line, spaces included; the quotes stay.
// When that quote is followed by anything but whitespace, punctuation or the end of the line, it was a quote inside the URL
// ('.../Pilot O'Neil'): the URL goes to the end of the line, and no closing quote is written; the same when the line holds no
// closing quote (a line cut at 4 KiB, egresshost.ts forwardLines).
// A frame line ("    at ...") is read as V8 writes it: "at <name> (<location>)" or "at <location>", "async " before an anonymous
// function's location, and an eval location "eval at <name> (<location or eval origin>), <location>" (nested up to four deep);
// the " {" Node writes after the last frame of an error with properties of its own stays, and the frame before it is read as any other.
// A location stays only when it is code the process loaded: an absolute path (C:\... or /..., never //host or \\host) with line
// and column, or without spaces; node:<module>; a file:/// URL with line and column; a relative script name with line and column
// (main.js:3:4, evalmachine.<anonymous>:1:2); a WebAssembly frame (wasm://wasm/<hash>:wasm-function[N]:0x<offset>);
// <anonymous>, native, unknown location or index N. Any other location goes, also with line and column (a host, //host or
// \\host, file://host, a scheme a plugin chose), keeping only a kept scheme. The name stays only when it is made of name
// characters, dots, spaces, brackets, < > and # (Type.method [as alias], new X, get x, Object.<anonymous>); a name with a colon,
// a parenthesis, a slash, a hyphen or a quote goes. Electron builds its line as
// "Failed to load URL: " + spec + " with error: " + code; the spec may hold spaces (Chromium keeps them in data:, about: and
// javascript: URLs) and the code never does. So a first line that starts with
// "electron: Failed to load URL: " is never scrubbed per token: the spec keeps only a leading kept scheme (with none, all of it
// goes) and goes up to the last " with error: ", including any " with error: " inside it. What follows that last one stays only
// when it is a single token (the code, possibly empty); otherwise the spec goes to the end of the line. A trailing \r stays.
// Before any pass the terminal control sequences go (CONTROLS): a child with FORCE_COLOR in its environment colours a dump even on a
// pipe, and "  hostname: \x1b[32m'secret'\x1b[39m," hid the value from the property rule (its bare token stopped at the '[').
// Then the home directory goes (`home`, by default the OS user's, or the LogFile's while teeConsole runs; teeConsole passes its
// LogFile's): the URL rule reads a drive letter as a scheme and stops at a space, so "open C:\Users\alpha beta\x" scrubbed first left "<redacted> beta\x", which the file's home
// scrubber no longer matched. The frame rule keeps a location under the home (~\..., ~/..., file:///~/..., file://~/...).
// Each pass runs once over the whole text (no per-line work), so a text of many short lines costs no more than one long line, and
// the passes read only the whole lines within the first 64 KiB (MAX_SCRUBBED): the rest becomes one <truncated>, so a first line
// longer than that goes whole ("(node:<pid>) <truncated>"). Electron's first line is read with plain string searches only and is not
// cut. The scrub fails closed: when a pass throws anyway (V8's regular expressions run on a backtrack stack of their own), the
// result is "(node:<pid>) <redacted>", never the text. Any other text is returned unchanged: our own lines carry no URL, so this is
// not a general URL filter.
const NODE_WARNING = /^(?:\[[a-z][a-z0-9-]{0,15}\] )?\(node:\d+\) /;
const FAILED_TO_LOAD = 'electron: Failed to load URL: ';
const WITH_ERROR = ' with error: ';
const MAX_SCRUBBED = 64 * 1024;
// Terminal control sequences: a CSI (ESC [ or the 8-bit CSI; SGR colours among them), an OSC, DCS, SOS, PM or APC up to its terminator
// (BEL or ST; with none, up to the next ESC or the end of the line: its text goes with it, a hyperlink's target among it), every other
// ESC sequence, a lone \r (not before \n, not at the end: it would rewrite the terminal's line), and every other C0 and C1 control and
// DEL. Tab, \n and those \r stay. Linear: each run stops at a character the next alternative does not repeat.
const CONTROLS = /(?:\x1b\[|\x9b)[0-?]*[ -\/]*[@-~]?|(?:\x1b[\]PX^_]|[\x90\x98\x9d-\x9f])[^\x07\x1b\x9c\n]*(?:\x07|\x1b\\|\x9c)?|\x1b[ -\/]*[0-~]?|\r(?!\n|$)|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;
const withoutControls = (s: string): string => s.replace(CONTROLS, '');
const KEPT_SCHEMES = new Set(['http', 'https', 'file', 'data', 'blob', 'about', 'chrome', 'devtools', 'ws', 'wss', 'ftp']);
const SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):(\/\/)?/;
const HEX = '[0-9A-Fa-f]{1,4}';
const V4_LOOSE = String.raw`\d{1,3}(?:\.\d{1,3}){3}`;
const IPV6 = new RegExp(String.raw`(?<![\w:.[])\[?(?:(?=[0-9A-Fa-f:]*::)(?:[0-9A-Fa-f]{0,4}:){2,7}(?:${HEX}|${V4_LOOSE})?|(?:${HEX}:){7}${HEX}|(?:${HEX}:){6}${V4_LOOSE})` +
  String.raw`(?:%[\w.-]{1,20})?\]?(?::\d+)?(?![\w:]|\.\w)`, 'g');
const OCTET = String.raw`(?:25[0-5]|2[0-4]\d|[01]?\d?\d)`;
const V4 = String.raw`(?:${OCTET}\.){3}${OCTET}`;
// An address with a port always goes. A bare one stays only as a version: single-digit parts after a word that names a version
// ("version 1.2.3.4", "Electron 1.2.3.4"); v1.2.3.4 is not an address either (a letter before it).
const VERSION_WORD = String.raw`\b(?:version|ver|release|build|section|node(?:\.js)?|electron|chrome|chromium|v8)[ \t]{1,2}`;
const IPV4 = new RegExp(String.raw`(?<![\w.])(?:${V4}:\d+|(?!(?<=${VERSION_WORD})\d\.\d\.\d\.\d(?!\d|:\d))${V4})(?!\w|\.\w)`, 'gi');
const HOST_PORT = /(?<![\p{L}\p{N}_.\/\\:-])(?:[\p{L}\p{N}-]+\.)*\p{L}[\p{L}\p{N}-]*:\d+(?![\p{L}\p{N}_:\/]|\.[\p{L}\p{N}_])/gu;
// The network errno codes Node puts before a target (net, dns, c-ares, libuv), then spaces or tabs, then the target.
const ERRNO_TARGET = /\b(EAI_[A-Z]+|E(?:CONN(?:REFUSED|RESET|ABORTED)|NOTFOUND|TIMEDOUT|TIMEOUT|ADDRINUSE|ADDRNOTAVAIL|HOSTUNREACH|HOSTDOWN|NETUNREACH|NETDOWN|NOTCONN|PIPE|PROTO|NODATA|SERVFAIL|REFUSED|FORMERR|NOTIMP|BADRESP|BADNAME|BADQUERY|BADFAMILY|NONAME|CANCELLED|CANCELED))([ \t]+)(\S+)/g;
const HOST_WORD = /(\b(?:[Hh]ost(?:name)?|CN):?[ \t]+)(["']?)[\p{L}\p{N}](?:[\p{L}\p{N}-]*\.)+[\p{L}\p{N}-]*\2/gu;
// A property Node prints in an error or object dump ("  hostname: 'secret-host',", "  port: 8443", "{ address: '10.0.0.5', port: 1 }",
// also JSON's "host":"x"): the value goes when the key names a network target or a part of a URL. Node's error properties (address, port,
// hostname, host, servername, path, dest, localAddress, localPort, remoteAddress, remotePort), a URL's fields (href, origin, pathname,
// search, hash, username, password), a certificate's CN and subjectaltname, and ip, url, target; case-sensitive, as Node writes them, and
// not after a name character, '.', ':', '/' or '\' (so node:path:12:3 and x.host: stay). The value is a quoted string (up to its closing
// quote, or to the end of the line when it has none; the quotes stay) or a bare token (a number, undefined); an object or array ({ or [)
// stays: its own lines are read the same way.
const TARGET_KEYS = 'host|hostname|address|ip|port|servername|path|dest|localAddress|localPort|remoteAddress|remotePort|href|origin|pathname|search|hash|username|password|url|target|CN|subjectaltname';
const quotedValue = (q: string) => String.raw`${q}(?:[^${q}\\\n]|\\.)*(?:${q}|(?=\n|$))`;
const PROPERTY = new RegExp(String.raw`((?<![\p{L}\p{N}_$.:/\\-])(["']?)(?:${TARGET_KEYS})\2:[ \t]*)(?:${quotedValue("'")}|${quotedValue('"')}|${quotedValue('\x60')}|[^\s,{}[\]]+)`, 'gu');
// A scheme-shaped word: scheme characters, at least one letter, then ':' (and '//'). Leading digits, '+', '.' or '-' belong to it,
// so "1pilot:" goes whole; "12:30" (no letter) is no scheme.
const SCHEMEISH = String.raw`[\p{N}+.-]*\p{L}[\p{L}\p{N}+.-]*:(?:\/\/)?`;
// A quoted URL ends at the same quote when whitespace, the end or punctuation follows it (groups 1, 3, 5); a quote followed by
// anything else was inside the URL, which then goes to the end of the line, and so does a URL with no closing quote on its line
// (groups 2, 4, 6). Group 7 is a bare URL.
const QUOTE_END = String.raw`[\s)\]}>,;:.!?]|$`;
const quoted = (q: string) => String.raw`${q}(${SCHEMEISH})[^${q}\n]+${q}(?=${QUOTE_END})|${q}(${SCHEMEISH})[^${q}\n]*(?:${q}(?!${QUOTE_END})[^\n]*|(?=\n|$))`;
const URL_TOKEN = String.raw`(?<![\p{L}\p{N}+.-])(?:${quoted('"')}|${quoted("'")}|${quoted('\\x60')}|(${SCHEMEISH})\S+)`;
// A frame line whole (the first alternative), else one URL token.
const FRAME_OR_URL = new RegExp(String.raw`(?<![^\n])([^\S\n]+at [^\n]*)|` + URL_TOKEN, 'gu');
const QUOTES = '"\'`';
const FRAME_AT = /^\s+at /;
const LINE_COL = /:\d+:\d+$/;
const LOCATION_WORD = /^(?:<anonymous>|native|unknown location|index \d+|<redacted>)$/;
const WASM_LOCATION = /^wasm:\/\/wasm\/[0-9a-f]{8}:wasm-function\[\d+\]:0x[0-9a-f]+$/; // V8's frame of a module without a name
const ABSOLUTE_PATH = /^(?:[A-Za-z]:[\\/]|~[\\/]|[\\/](?![\\/]))/; // C:\, C:/, the home's ~ or one leading separator: a path, not //host or \\host
const SCRIPT_NAME = /(?:\.[cm]?[jt]sx?|<anonymous>)$/;
const NOT_NAME = /[^\p{L}\p{N}_$.<>[\]# ]/u; // a character V8 never writes in a function name it prints
const MAX_EVAL_DEPTH = 4;
const TRAILING = ')]}>,;.:!?\'"`';

// A URL's leading scheme as it may stay ("https://", "data:"), or '' when it has none or its scheme is not a kept one. The longest
// kept scheme is 11 characters, so the anchored pattern reads at most 32.
function keptScheme(spec: string): string {
  const m = SCHEME.exec(spec.slice(0, 32));
  return m && KEPT_SCHEMES.has(m[1].toLowerCase()) ? `${m[1].toLowerCase()}:${m[2] ?? ''}` : '';
}
// The length of `s` without its run of closing brackets and punctuation (a plain loop: no regex backtracking over a long run); the
// '>' of a <redacted> an earlier pass wrote is not punctuation.
function trimmedEnd(s: string): number {
  let e = s.length;
  while (e > 0 && TRAILING.includes(s[e - 1]) && !(s[e - 1] === '>' && s.endsWith('<redacted', e - 1))) e--;
  return e;
}
// One URL token outside a frame line: the groups of URL_TOKEN (see above).
function scrubUrl(all: string, g: (string | undefined)[]): string {
  for (let i = 0; i < 6; i++) {
    if (g[i] === undefined) continue;
    const q = QUOTES[i >> 1], k = keptScheme(g[i]!);
    return i % 2 === 0 ? `${q}${k}<redacted>${q}` : `${q}${k}<redacted>${all.endsWith('\r') ? '\r' : ''}`;
  }
  const end = Math.max(trimmedEnd(all), g[6]!.length);
  return `${keptScheme(g[6]!)}<redacted>${all.slice(end)}`;
}
// The index of the '(' that the ')' ending `s` closes, or -1 (a plain loop over the text, once).
function openParen(s: string): number {
  let depth = 0;
  for (let i = s.length - 1; i >= 0; i--) {
    if (s[i] === ')') depth++;
    else if (s[i] === '(' && --depth === 0) return i;
  }
  return -1;
}
function isCodeLocation(loc: string): boolean {
  if (LOCATION_WORD.test(loc) || WASM_LOCATION.test(loc)) return true;
  const lc = LINE_COL.exec(loc);
  const f = lc ? loc.slice(0, lc.index) : loc;
  if (ABSOLUTE_PATH.test(f)) return lc !== null || !/\s/.test(f);
  if (/\s/.test(f)) return false;
  if (f.startsWith('node:')) return f.length > 5 && !/[^a-z0-9_/-]/.test(f.slice(5)); // node:internal/..., node:electron/js2c/...
  if (/^file:\/\/(?:\/(?![\\/])|~[\\/])/i.test(f)) return lc !== null; // file:///..., or file://~/... once a POSIX home went
  return lc !== null && !/^[\\/]/.test(f) && !f.includes(':') && (/[\\/]/.test(f) || SCRIPT_NAME.test(f));
}
// A frame's location; an eval origin ("eval at <name> (<origin>)", then ", <position>" in a frame's own location; a position never
// ends in ')') has each part read on its own.
function scrubLocation(loc: string, depth: number): string {
  if (loc.startsWith('eval at ') && depth < MAX_EVAL_DEPTH) {
    const rest = loc.slice('eval at '.length);
    if (rest.endsWith(')')) return 'eval at ' + scrubCall(rest, depth + 1);
    const comma = rest.lastIndexOf(', ');
    if (comma > 0) return 'eval at ' + scrubCall(rest.slice(0, comma), depth + 1) + ', ' + scrubLocation(rest.slice(comma + 2), depth + 1);
  }
  return isCodeLocation(loc) ? loc : keptScheme(loc) + '<redacted>';
}
// "<name> (<location>)" or "[async ]<location>".
function scrubCall(s: string, depth: number): string {
  const open = s.endsWith(')') ? openParen(s) : -1;
  if (open > 0 && s[open - 1] === ' ') {
    const name = s.slice(0, open - 1);
    return (NOT_NAME.test(name) ? '<redacted>' : name) + ' (' + scrubLocation(s.slice(open + 1, -1), depth) + ')';
  }
  const a = s.startsWith('async ') ? 'async ' : '';
  return a + scrubLocation(s.slice(a.length), depth);
}
// A frame line; Node ends the last frame of an error that has properties of its own with " {" (they follow on the next lines).
function scrubFrame(line: string): string {
  const cr = line.endsWith('\r') ? '\r' : '';
  let l = cr ? line.slice(0, -1) : line;
  const brace = l.endsWith(' {') ? ' {' : '';
  if (brace) l = l.slice(0, -brace.length);
  const at = FRAME_AT.exec(l)?.[0].length ?? 0; // the indent and 'at ' stay
  return l.slice(0, at) + scrubCall(l.slice(at), 0) + brace + cr;
}
// One PROPERTY match: the key stays, and a quoted value keeps its quotes (an unclosed one only its opening quote).
function scrubProperty(all: string, key: string): string {
  const v = all.slice(key.length), q = v[0];
  if (!QUOTES.includes(q)) return key + '<redacted>';
  return key + q + '<redacted>' + (v.length > 1 && v.endsWith(q) ? q : '');
}
function scrubWarningText(t: string): string {
  return t.replace(PROPERTY, scrubProperty).replace(IPV6, '<redacted>').replace(IPV4, '<redacted>').replace(HOST_PORT, '<redacted>')
    .replace(ERRNO_TARGET, (_all, code: string, sp: string, target: string) => `${code}${sp}<redacted>${target.slice(trimmedEnd(target))}`)
    .replace(HOST_WORD, '$1$2<redacted>$2')
    .replace(FRAME_OR_URL, (all: string, frame?: string, ...g: (string | undefined)[]) => frame !== undefined ? scrubFrame(frame) : scrubUrl(all, g));
}
// The passes over the whole lines within MAX_SCRUBBED; the rest becomes one <truncated>.
function scrubCapped(t: string): string {
  if (t.length <= MAX_SCRUBBED) return scrubWarningText(t);
  const cut = t.lastIndexOf('\n', MAX_SCRUBBED);
  return (cut < 0 ? '' : scrubWarningText(t.slice(0, cut)) + '\n') + '<truncated>';
}
export function scrubElectronWarning(s: string, home: (s: string) => string = defaultScrub): string {
  let prefix = '';
  try {
    const m = NODE_WARNING.exec(s);
    if (!m) return s;
    prefix = m[0];
    const body = home(withoutControls(s.slice(prefix.length)));
    if (!body.startsWith(FAILED_TO_LOAD)) return prefix + scrubCapped(body);
    const nl = body.indexOf('\n');
    let line = body.slice(FAILED_TO_LOAD.length, nl < 0 ? body.length : nl); // spec + " with error: " + code, the first line only
    const cr = line.endsWith('\r') ? '\r' : '';
    if (cr) line = line.slice(0, -1);
    const at = line.lastIndexOf(WITH_ERROR); // plain string searches and an anchored scheme: linear in the line
    const code = at < 0 ? '' : line.slice(at + WITH_ERROR.length);
    const suffix = at >= 0 && !/\s/.test(code) ? WITH_ERROR + code : '';
    return prefix + FAILED_TO_LOAD + keptScheme(line) + '<redacted>' + suffix + cr + (nl < 0 ? '' : scrubCapped(body.slice(nl)));
  } catch {
    return prefix + '<redacted>'; // fail closed: never the text a pass could not read
  }
}

// A line a helper process printed (the egress process's stdout and stderr, egresshost.ts `wireEgressProc`): not under our control, and
// any of it can name a target a plugin chose, also the lines of a dump that carry no "(node:<pid>) " prefix (an uncaught exception's
// frames, its [errors] and [cause], its properties). A Node warning line goes through scrubElectronWarning; every other line gets the
// same passes as a warning's text (the property rule, the targets, the URLs, the frame rule), within the first 64 KiB. The terminal
// control sequences go first (CONTROLS), so a coloured dump reads as a plain one. The header of an uncaught exception thrown in Node's
// own code (node:events:487) stays. The home directory goes after the controls, before every pass (see scrubElectronWarning). Fails
// closed: "<redacted>".
export function scrubProcessOutput(s: string, home: (s: string) => string = defaultScrub): string {
  try {
    const t = home(withoutControls(s));
    if (NODE_WARNING.test(t)) return scrubElectronWarning(t, home);
    if (/^node:[a-z0-9_/-]{1,100}:\d{1,9}$/.test(t)) return t;
    return scrubCapped(t);
  } catch {
    return '<redacted>';
  }
}

const LEVELS = ['log', 'info', 'warn', 'error', 'debug'] as const;
// What both copies get when the arguments cannot be formatted or the line cannot be scrubbed: never the raw arguments.
const UNPRINTABLE = '<console line dropped: it could not be formatted or scrubbed>';

// Node prints a process warning with its own 'warning' listener (internal/process/warning.js, a function named onWarning) through
// console.error, but it reads console.error once, at the first warning it prints, and keeps that function. A warning printed before
// teeConsole (by Electron's startup or a preload) would send every later warning around the tee: raw to the terminal, never to the
// file. So teeConsole takes the printing over: printWarning writes what Node 24's onWarning writes (the --disable-warning codes and
// names, --no-deprecation, --trace-warnings and --trace-deprecation, the code, the detail, the hint once per process), through
// console.error as it is at each warning. Node's printer stays with --redirect-warnings on the command line (it writes to a file,
// not the console); with --no-warnings there is no printer to take over.
let warningHintShown = false;
// Node's own flags: the command line, then NODE_OPTIONS (space-separated, a double-quoted value may hold spaces).
function nodeFlags(): string[] {
  const env = [...(process.env.NODE_OPTIONS ?? '').matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)].map(m => m[2] ?? m[1].replace(/\\(.)/g, '$1'));
  return [...process.execArgv, ...env];
}
// The warning codes and names --disable-warning names (--disable-warning=X or --disable-warning X, repeatable).
function disabledWarnings(): Set<string> {
  const out = new Set<string>(), a = nodeFlags();
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith('--disable-warning=')) out.add(a[i].slice('--disable-warning='.length));
    else if (a[i] === '--disable-warning' && i + 1 < a.length) out.add(a[++i]);
  }
  return out;
}
let disabledSet: Set<string> | undefined;
function printWarning(w: unknown): void {
  try {
    disabledSet ??= disabledWarnings();
    const { code, name, detail } = (w ?? {}) as { code?: unknown; name?: unknown; detail?: unknown };
    if ((typeof code === 'string' && code && disabledSet.has(code)) || (typeof name === 'string' && name && disabledSet.has(name))) return;
    if (!(w instanceof Error)) return;
    const deprecation = w.name === 'DeprecationWarning';
    if (deprecation && process.noDeprecation) return;
    const trace = Boolean((process as { traceProcessWarnings?: boolean }).traceProcessWarnings || (deprecation && process.traceDeprecation));
    let msg = `(${process.release.name}:${process.pid}) `;
    if (code) msg += `[${String(code)}] `;
    if (trace && w.stack) msg += `${w.stack}`;
    else msg += typeof w.toString === 'function' ? `${w.toString()}` : Error.prototype.toString.call(w);
    if (typeof detail === 'string') msg += `\n${detail}`;
    if (!trace && !warningHintShown) {
      const argv0 = path.basename(process.argv0 || 'node', '.exe');
      msg += `\n(Use \`${argv0} ${deprecation ? '--trace-deprecation' : '--trace-warnings'} ...\` to show where the warning was created)`;
      warningHintShown = true;
    }
    console.error(msg);
  } catch {
    // A warning whose fields throw: a fixed line, never an exception in Node's tick queue.
    try { console.error(`(${process.release.name}:${process.pid}) <redacted>`); } catch { /* nowhere left to print */ }
  }
}
// Replaces Node's printer with printWarning; returns the function that puts it back.
function takeOverWarnings(): () => void {
  const node = process.listeners('warning').filter(f => f.name === 'onWarning');
  if (!node.length || process.execArgv.some(a => a === '--redirect-warnings' || a.startsWith('--redirect-warnings='))) return () => {};
  for (const f of node) process.off('warning', f);
  process.prependListener('warning', printWarning);
  return () => {
    process.off('warning', printWarning);
    for (const f of [...node].reverse()) process.prependListener('warning', f);
  };
}

// Copies every console.* call into the log (the original output stays, with secrets redacted like the log's, and the URLs and
// network targets of Node's process warnings scrubbed), takes over Node's warning printer (takeOverWarnings), and returns a function
// that puts the methods and the printer back.
export function teeConsole(log: LogFile): () => void {
  const entry: Tee = { scrub: log.scrubHome, originals: LEVELS.map(l => console[l]), giveBack: () => {} };
  LEVELS.forEach((l, i) => {
    console[l] = (...args: unknown[]) => {
      // One formatted text for both: the log file and the terminal (Electron's own output, a CI log) get the same secret-free line.
      let text = UNPRINTABLE, shown = UNPRINTABLE;
      try {
        const t = scrubElectronWarning(format(...args), log.scrubHome);
        shown = redactSecrets(t);
        text = t;
      } catch { /* the app never sees a formatting failure; both copies get the placeholder */ }
      try { log.line(text); } catch { /* the app never sees a log failure */ }
      entry.originals[i].call(console, shown);
    };
  });
  entry.giveBack = takeOverWarnings();
  teeScrubs.push(entry);
  defaultScrub = entry.scrub;
  let done = false;
  // A second call is a no-op. A hand-back that throws still puts the default scrubber and the console methods back (then the error
  // goes on to the caller). A tee that is not the top one passes its originals and its hand-back to the tee above it.
  return () => {
    if (done) return;
    done = true;
    const at = teeScrubs.indexOf(entry);
    const above = at >= 0 ? teeScrubs[at + 1] : undefined;
    if (above) {
      teeScrubs.splice(at, 1);
      above.originals = entry.originals;
      const mine = entry.giveBack, theirs = above.giveBack;
      above.giveBack = () => { try { theirs(); } finally { mine(); } };
      return;
    }
    try { entry.giveBack(); } finally {
      if (at >= 0) teeScrubs.splice(at, 1);
      defaultScrub = teeScrubs.at(-1)?.scrub ?? osScrub;
      LEVELS.forEach((l, i) => { console[l] = entry.originals[i]; });
    }
  };
}
