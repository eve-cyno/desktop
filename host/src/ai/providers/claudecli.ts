// The claude-cli provider: starts the user's own, unmodified Claude Code (`claude -p`) on this machine for one chat turn. Nothing here touches a
// credential: the child gets a whitelisted environment, finds its own login through HOME, and the host reads only its stdout. The prompt goes
// over stdin and the system prompt through a file (never argv), built-in tools are off and only our MCP server is on (an ask turn, API 1.23.0: no tool, no server and no plugin at all, safe mode and project settings only, the built-in plugins off by a settings file), the working directory is one empty folder (setClaudeCwd) or a fresh temp one, and the whole process tree dies on abort or timeout.
// No text of a turn can make Claude Code read a file: every `@` of the prompt is defused, file mentions are off in the environment and Read is denied in the settings file (turnEnv).
// Never `--bare`: it skips the keychain, so a subscription login would not work. Argv verified against Claude Code 2.1.316 (`claude --help`); `--system-prompt-file` shows there only as `--system-prompt[-file]`, and running it with a missing file answers "System prompt file not found", so the flag is recognized.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { AI_BUSY, AiError, TOOL_EVENT_NAME, type AiMessage, type AiModelInfo, type ProviderEntry, type UpstreamEvent, type UpstreamRequest } from '../types';
import { STREAM_LIMITS, logDetail, type ProviderClient } from './common';
import { CLAUDE_CLI_ALIASES, CLAUDE_CLI_TEXT } from '../claudetext';
import { CLAUDE_CLI_MCP_SERVER, CLAUDE_CLI_MCP_URL, CLAUDE_CLI_SAFE_MODE } from '../claudeflag';

export { CLAUDE_CLI_ALIASES, CLAUDE_CLI_TEXT };

const KILL_GRACE_MS = 500; // from SIGTERM to SIGKILL
const EXIT_WAIT_MS = 5_000; // the longest the cleanup waits for a killed child to be gone
const STATUS_LIMIT_MS = 15_000; // `claude auth status`
const STATUS_MAX_BYTES = 64 * 1024;
const EXACT_ENV = new Set(['PATH', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'LANG', 'TERM', 'SYSTEMROOT', 'TMPDIR', 'TEMP', 'TMP', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS', 'CLAUDE_CONFIG_DIR']);
const PROXY_ENV = new Set(['HTTP_PROXY', 'HTTPS_PROXY']); // passed only when the value is a URL without credentials (guard 4: no secret of the host reaches the child)
const cleanProxy = (v: string): boolean => { try { const u = new URL(v); return u.username === '' && u.password === '' && !v.includes('@'); } catch { return false; } };

/** The environment of the child: these names, XDG_*, the proxy variables (HTTP_PROXY, HTTPS_PROXY without userinfo), NO_PROXY, NODE_EXTRA_CA_CERTS and CLAUDE_CONFIG_DIR, nothing else (no API key, token or cloud secret of the host reaches it; no OTEL_* either, so OTEL_LOG_USER_PROMPTS of the host's own environment cannot make Claude Code export the prompt text). Names compare case-insensitively (Windows). */
export function childEnv(src: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(src)) {
    const name = k.toUpperCase();
    if (typeof v === 'string' && (EXACT_ENV.has(name) || name.startsWith('XDG_') || (PROXY_ENV.has(name) && cleanProxy(v)))) out[k] = v;
  }
  return out;
}

/**
 * Measured 2026-11-14 on Claude Code 2.1.325: print mode reads a file the stdin text names as a whitespace-delimited `@<path>` or `@"<path>"`
 * (a Read the init does not show; `--tools ""` and `--safe-mode` do not stop it) and sends its content to the model. Four layers keep it out: defuse() in flatten,
 * the Read deny rules of askSettingsJson, and these switches in the environment of every turn (on top of childEnv, which drops every CLAUDE_CODE_* of the host):
 * CLAUDE_CODE_DISABLE_FILE_MENTIONS (2.1.325: a mention stays a bare reference, the file is not read) and CLAUDE_CODE_DISABLE_CLAUDE_MDS (no CLAUDE.md, the
 * user's home one included, in a chat turn; an ask turn's --safe-mode sets it already). An ask turn also gets CLAUDE_CODE_DISABLE_ATTACHMENTS (every automatic
 * attachment off); a chat turn does not, because in 2.1.325 it also drops the MCP server's instructions and the deferred tool list of our server.
 */
export function turnEnv(ask: boolean): Record<string, string> {
  return ask
    ? { CLAUDE_CODE_DISABLE_FILE_MENTIONS: '1', CLAUDE_CODE_DISABLE_ATTACHMENTS: '1', CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1' }
    : { CLAUDE_CODE_DISABLE_FILE_MENTIONS: '1', CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1' };
}

/**
 * The argv of a turn. Neither the prompt (stdin) nor the system prompt (a file, `systemFile`) is in it, so no size limit of argv applies and `ps` shows neither. `--tools ""` turns every built-in tool off.
 * A chat turn: `--mcp-config <file>` with `--strict-mcp-config` loads the one Product A server (the file, `mcpFile`, holds no key or header) and `--allowedTools` allows only that server's tools, so Claude Code runs the EVE tool loop itself. `--safe-mode` turns every other customization off (user, project and local settings and hooks, CLAUDE.md files up the tree, the plugins the user installed; Claude Code's built-in plugins load regardless, see ASK_OFF_BUILTINS) and keeps the sign-in; with `safeMode` false the settings sources are limited to the empty project folder instead.
 * An ask turn (`ask`, API 1.23.0, a turn paid by a gesture grant): no tool at all. `--safe-mode` and `--tools ""`, and no `--mcp-config` or `--allowedTools` (`mcpFile` and `safeMode` are not used; `settingsFile` is required); safe mode also drops MCP servers (measured 2026-11-12, Claude Code 2.1.322: init `tools: []`, `mcp_servers: []`).
 * `--setting-sources project` as well, so the user's own settings (and the hooks in them, a prompt-capturing UserPromptSubmit hook for one) stay off
 * even if `--safe-mode` ever stops covering them; the cwd is the empty folder (takeCwd), so the project source loads nothing. Both flags together are accepted (Claude Code 2.1.322: the argv check passes and validates the source).
 * `--settings <settingsFile>` too, the file of askSettingsJson, which turns Claude Code's built-in plugins off (ASK_OFF_BUILTINS), so the init lists no plugin.
 * A chat turn carries the same `--settings <settingsFile>` (after `--allowedTools`), so its init lists no plugin either; `settingsFile` is required in both modes.
 */
export function buildArgv(model: string, systemFile: string | null, mcpFile: string | null, safeMode: boolean = CLAUDE_CLI_SAFE_MODE, ask = false, settingsFile: string | null = null): string[] {
  if (settingsFile === null) throw new Error(`claude argv: ${ask ? 'an ask' : 'a chat'} turn needs its settings file`);
  if (ask) {
    const a = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--tools', '', '--no-session-persistence', '--safe-mode', '--setting-sources', 'project', '--settings', settingsFile, '--model', model];
    if (systemFile) a.push('--system-prompt-file', systemFile);
    return a;
  }
  if (mcpFile === null) throw new Error('claude argv: a chat turn needs its MCP config');
  const argv = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--tools', '', '--no-session-persistence', '--mcp-config', mcpFile, '--strict-mcp-config', '--allowedTools', `mcp__${CLAUDE_CLI_MCP_SERVER}__*`, '--settings', settingsFile];
  argv.push(...(safeMode ? ['--safe-mode'] : ['--setting-sources', 'project']), '--model', model);
  if (systemFile) argv.push('--system-prompt-file', systemFile);
  return argv;
}

const MCP_PREFIX = `mcp__${CLAUDE_CLI_MCP_SERVER}__`;
const initError = (why: string): AiError => new AiError('provider_unreachable', logDetail(`claude init: ${why}`, undefined, null), undefined, why.startsWith('mcp') ? CLAUDE_CLI_TEXT.dataDown : CLAUDE_CLI_TEXT.failed); // counts and a status word only, never a tool name (built-in plugin ids aside: builtinIds); only a failure of our MCP server (`mcp ...`) gives the data-service sentence
/** Claude Code's own id of a built-in plugin (`cc-plugin-<name>@builtin`); only such vendor ids are ever written to the log, never another plugin's name. */
const BUILTIN_ID = /^cc-plugin-[a-z0-9-]{1,64}@builtin$/;
/**
 * The init's plugin entries that are Claude Code built-ins, by their id (an entry's `source`, or the entry itself when it is a string), in order, once each,
 * so a built-in a later release adds is named in the host log. Any other entry (a plugin the user installed) is counted by the caller and never named.
 */
const builtinIds = (pl: unknown[]): string[] => [...new Set(pl.map(e => (typeof e === 'string' ? e : isObject(e) ? e.source : undefined)).filter((v): v is string => typeof v === 'string' && BUILTIN_ID.test(v)))];
/**
 * The plugins rule of an init, for both modes (asks and chats): null when `plugins` is present, a list and empty; otherwise the log words
 * `<mode> plugins=<n|none|other>`, plus ` builtin=<ids>` when built-in ids are listed (builtinIds). An init without the list cannot show that no plugin loaded
 * (Claude Code 2.1.322 always sends it).
 */
const pluginsBad = (mode: 'ask' | 'chat', pl: unknown): string | null => {
  if (Array.isArray(pl) && pl.length === 0) return null;
  const ids = Array.isArray(pl) ? builtinIds(pl) : [];
  return `${mode} plugins=${Array.isArray(pl) ? pl.length : pl === undefined ? 'none' : 'other'}${ids.length > 0 ? ` builtin=${ids.join(',')}` : ''}`;
};

/** The MCP config of a turn: one http server, nothing else (no header, token or env). */
export const mcpConfigJson = (): string => JSON.stringify({ mcpServers: { [CLAUDE_CLI_MCP_SERVER]: { type: 'http', url: CLAUDE_CLI_MCP_URL } } });

/**
 * Claude Code 2.1.322): the built-in plugins an ask turn turns off (and a chat turn: the same file). `--safe-mode` turns off the plugins the user installed (claude-mem
 * and the like: none of their hooks loads), but the plugins the binary carries load regardless (its help: "built-in tools and plugins ... work normally";
 * its debug log: "built-in plugins load regardless"). In print mode four of them load (agents-md, telemetry, plugin-authoring, privacy), the init lists
 * them, and the strict init check failed every ask with `ask plugins=4`. (cc-plugin-telemetry only relays other plugins' events, `$.telemetry.log` and
 * `$.telemetry.mark`; it is not Claude Code's own analytics, see the residuals below.) Claude Code decides a built-in's state from `enabledPlugins["<name>@builtin"]`
 * of the active settings, and the flag source (`--settings`) stays active under `--safe-mode` and `--setting-sources project` (the privacy plugin
 * reads only user, flag and managed settings). With these all false the 2.1.322 debug log reads "Found 5 plugins (0 enabled, 5 disabled)" and
 * "Registered 0 hooks from 0 plugins", and the sign-in stays (probes 2026-11-12, no model call). The list is every built-in 2.1.322 registers that a
 * setting can turn off, not only the four: mods-guide and you-should-know register in print mode but their own availability check keeps them off here (it
 * can change without a release), and the other seven register only in an interactive or remote session. A built-in a later release adds shows in the
 * init (named in the log, builtinIds) and fails the ask, and the chat turn, closed until it is named here.
 * Residuals (not closed by this list): cc-plugin-sec-default is decided by managed settings only, so it is not here; it is seated on a machine with managed
 * settings and for Team and Enterprise organizations unless a managed prependPlugins leaves it out, and managed settings-file hooks still run under
 * `--safe-mode` (none were on the machine that was measured). Claude Code's own analytics stay on in an ask (`tengu_input_prompt` sends the prompt's
 * length and flags such as is_negative and is_keep_going, not its text); the OpenTelemetry `user_prompt` text is exported only when OTEL_LOG_USER_PROMPTS
 * is set, which childEnv drops but a managed settings `env` could set without the host or the init showing it.
 * Residuals of the file-mention block (verified in the 2.1.325 binary): a managed `allowManagedPermissionRulesOnly: true` ignores the permission rules of --settings files, so the Read deny layer
 * (READ_DENY) is gone; a managed `env` could override the turn switches (turnEnv). Chat then rests on the defuse plus FILE_MENTIONS, or on the defuse alone. Windows was not
 * measured (a typed mention skips the UNC check there; the defuse and FILE_MENTIONS apply on every platform). A chat turn (no ATTACHMENTS) still turns `@eve-cyno:<uri>`
 * into an MCP resource read; only the defuse stops it (our own server, public data).
 */
export const ASK_OFF_BUILTINS: readonly string[] = Object.freeze(['cc-plugin-agents-md', 'cc-plugin-telemetry', 'cc-plugin-plugin-authoring', 'cc-plugin-privacy', 'cc-plugin-mods-guide', 'cc-plugin-you-should-know',
  'cc-plugin-tips', 'cc-plugin-mermaid', 'cc-plugin-responsive-mode', 'cc-plugin-diff', 'cc-plugin-easel', 'cc-plugin-claude-platform', 'cc-plugin-claude-test']);
/**
 * The Read deny rules of every turn. Claude Code 2.1.325 checks an at-mentioned path against the Read deny rules only (the flag settings source
 * counts, under --safe-mode and --setting-sources project too): the bare `Read` denies every path; `Read(//**)` (the whole file system) and `Read(~/**)` (the home
 * folder) deny them again should a later release read the bare rule as the Read tool alone. Every built-in tool is off anyway (`--tools ""`).
 */
export const READ_DENY: readonly string[] = Object.freeze(['Read', 'Read(//**)', 'Read(~/**)']);
/** The settings file of every turn (`--settings`; an ask turn and a chat turn alike): every name of ASK_OFF_BUILTINS as `<name>@builtin: false` under enabledPlugins, and READ_DENY as permissions.deny, nothing else. */
export const askSettingsJson = (): string => JSON.stringify({ enabledPlugins: Object.fromEntries(ASK_OFF_BUILTINS.map(n => [`${n}@builtin`, false])), permissions: { deny: [...READ_DENY] } });

const isFile = (p: string): boolean => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const isRunnable = (p: string, platform: NodeJS.Platform): boolean => {
  if (!isFile(p)) return false;
  if (platform === 'win32') return true;
  try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; }
};
const isScript = (p: string): boolean => /\.(cmd|bat)$/i.test(p);

/** The executable to start: the user's path (`pathSetting`, checked) or the first `claude` on PATH. On Windows only a `.exe` is accepted; a `.cmd` or `.bat` is a shim (starting one needs a shell). `platform` is a parameter for the selftests. */
export function resolveClaude(pathSetting: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): { ok: true; file: string } | { ok: false; why: 'missing' | 'not_file' | 'shim' } {
  const win = platform === 'win32';
  const abs = (win ? path.win32 : path).isAbsolute; // a relative path would be searched from the host's cwd
  if (pathSetting !== '') {
    if (!abs(pathSetting)) return { ok: false, why: 'missing' };
    let st: fs.Stats;
    try { st = fs.statSync(pathSetting); } catch { return { ok: false, why: 'missing' }; } // absent, or a symlink loop
    if (!st.isFile()) return { ok: false, why: 'not_file' };
    if (win && isScript(pathSetting)) return { ok: false, why: 'shim' };
    if (win && !/\.exe$/i.test(pathSetting)) return { ok: false, why: 'not_file' };
    return isRunnable(pathSetting, platform) ? { ok: true, file: pathSetting } : { ok: false, why: 'not_file' };
  }
  const pathVar = win ? (env.Path ?? env.PATH ?? env.path ?? '') : (env.PATH ?? '');
  const dirs = pathVar.split(win ? ';' : ':').filter(d => d !== '' && abs(d));
  let shim = false;
  for (const d of dirs) {
    if (isRunnable(path.join(d, win ? 'claude.exe' : 'claude'), platform)) return { ok: true, file: path.join(d, win ? 'claude.exe' : 'claude') };
    if (win && (isFile(path.join(d, 'claude.cmd')) || isFile(path.join(d, 'claude.bat')))) shim = true;
  }
  return { ok: false, why: shim ? 'shim' : 'missing' };
}

/**
 * A tool name as the label of its result: letters, digits, `_`, `.` and `-` stay, anything else becomes `_`. A name the model wrote (AI Chat's text
 * protocol) reaches the host in a tool message, and a newline or a colon in it could otherwise forge a `User:` line of the conversation.
 */
const toolLabel = (name: string): string => name.replace(/[^\w.-]/g, '_');

/**
 * U+2060 WORD JOINER right before every `@`. Claude Code 2.1.325 starts an at-mention only at an `@` that opens a run of non-space characters or
 * follows 。、？！, or at `@"` after a space; the joiner is neither, so no mention is left, and the model reads the text as before (the joiner is invisible). Every `@`
 * of every message: a fit name, a description, EFT text, a tool result or the user's own chat line all reach stdin.
 */
export const defuse = (text: string): string => text.replace(/@/g, '\u2060@');
/** The reply's text without U+2060: the model may copy the joiner back (an e-mail address, a fit name), and it must never reach the clipboard, a Markdown copy or name matching. defuse adds it again on the next turn. A single code point, so a delta boundary cannot split it. */
export const undefuse = (text: string): string => text.replace(/\u2060/g, '');

/**
 * The conversation as one stdin text, roles labelled (the system prompt is not part of it: it goes in a file), each message's text defused (against file mentions). The text always
 * starts with a role label, so it never starts with `/` (a slash command in print mode). Tool calls and tool messages are text here; the host drops a plugin's tool
 * list for this kind (Claude Code runs the tools itself), so a plugin does not normally send them.
 */
export function flatten(messages: AiMessage[]): string {
  return messages.map(m => `${m.role === 'user' ? 'User' : m.role === 'assistant' ? 'Assistant' : `Tool result (${toolLabel(m.name)})`}: ${defuse(m.content)}`).join('\n\n');
}

const estimate = (chars: number): number => Math.ceil(chars / 4);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** A content block of any tool kind (its type names tool_use or tool_result). An ask turn fails on one. */
const isToolBlock = (b: unknown): boolean => isObject(b) && typeof b.type === 'string' && /tool_use|tool_result/.test(b.type);
/**
 * A line about a hook, which an ask turn fails on: its `type` or `subtype` names a hook (any case, anywhere in the word: `hook_started`,
 * `hook_response`, a future `PreToolUseHook`), or it is a `system` line other than `init` with a field whose name starts with `hook` (`hook_name`,
 * `hook_event_name`). The init itself is judged by its own fields only.
 */
const isHookLine = (j: Record<string, unknown>): boolean =>
  [j.type, j.subtype].some(v => typeof v === 'string' && /hook/i.test(v)) || (j.type === 'system' && j.subtype !== 'init' && Object.keys(j).some(k => /^hook/i.test(k)));
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

type Launched = { child: ChildProcess; exited: Promise<number | null> };
const live = new Set<ChildProcess>(); // every child this module started and has not seen close: the quit path kills them without waiting

/**
 * Linux and macOS: `claude` runs under this sh, which the host starts in a new process group (detached) with one extra pipe as fd 3 that the
 * host never writes. A background subshell blocks reading fd 3; the read ends only at EOF, which the kernel delivers when the host process is gone
 * (SIGKILL, OOM, a crash: its end of the pipe closes with it). It then sends SIGKILL to its own process group (`kill 0`): sh, claude, everything
 * claude started in that group, and the watcher itself. No pid is named, so a reused pid can never be hit, and nothing is left behind.
 * A normal end: claude exits, sh kills the watcher (its own child, not yet reaped, so `$w` cannot be reused) and exits with claude's code.
 * killTree's SIGTERM to the group: sh catches it (`trap :`, so claude still starts with the default action) and waits for claude, so the host's exit
 * wait still tracks claude, as before; the watcher ignores it and lives until claude is gone or the SIGKILL that follows. claude does not get fd 3
 * (`3<&-`); the watcher holds no stdout. The cost is one sh and one fork per process, a few milliseconds.
 */
const WATCH_SH = 'trap : TERM\n( trap \'\' TERM; while read -r x <&3; do :; done; kill -s KILL 0 ) </dev/null >/dev/null 2>&1 &\nw=$!\n"$@" 3<&-\nc=$?\nkill -s KILL "$w" 2>/dev/null\nexit "$c"\n';

/** `extra`: variables set on top of the whitelist (a turn's turnEnv; none for `--version` and `auth status`). */
function launch(file: string, args: string[], cwd: string, extra: Record<string, string> = {}): Launched {
  let child: ChildProcess;
  const win = process.platform === 'win32'; // Windows: not detached; libuv puts such a child in its kill-on-close job, so it dies with the host (libuv src/win/process.c); its own children do not (measured 2026-11-09, docs/platform-notes.md)
  const env = { ...childEnv(process.env), ...extra };
  try {
    child = win
      ? spawn(file, args, { cwd, env, detached: false, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, shell: false })
      : spawn('/bin/sh', ['-c', WATCH_SH, 'claude', file, ...args], { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'ignore', 'pipe'], shell: false });
  } catch (e) { // a synchronous failure (E2BIG and the like)
    throw new AiError('provider_unreachable', logDetail(`spawn ${(e as NodeJS.ErrnoException).code ?? 'failed'}`, undefined, null), undefined, CLAUDE_CLI_TEXT.failed);
  }
  const watch = child.stdio[3] as (NodeJS.ReadableStream & { on(ev: 'error', f: () => void): unknown }) | null | undefined;
  if (watch) { watch.on('error', () => { /* the group is gone */ }); watch.resume(); } // read to EOF so the pipe closes and 'close' fires when sh and the watcher end
  child.stdin?.on('error', () => { /* the child ended before it read everything: its exit tells */ });
  live.add(child);
  const exited = new Promise<number | null>(resolve => { child.once('error', () => resolve(null)); child.once('close', code => { live.delete(child); resolve(code); }); });
  child.once('error', () => { if (child.pid === undefined) live.delete(child); });
  return { child, exited };
}

/** Stops the child and everything it started: the group on Linux (the sh of WATCH_SH leads it; claude is in it) (SIGTERM, then SIGKILL after a short grace; also when the leader is gone and a forked child is not), `taskkill /T /F` on Windows. Safe to call twice. */
function killTree(l: Launched): void {
  const pid = l.child.pid;
  l.child.stdout?.destroy(); // a descendant that outlives the kill (its own session) may hold these pipes open: the reader must still end
  l.child.stdin?.destroy();
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    if (l.child.exitCode !== null || l.child.signalCode !== null) return; // the pid may belong to another process by now
    const k = spawn(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true });
    k.on('error', () => { /* taskkill missing: nothing more to do */ });
    return;
  }
  const send = (sig: number): void => { try { process.kill(-pid, sig); } catch { /* the group is gone */ } }; // by number: hardening.ts is the one module that names a quit signal (QUIT-no-early-listener)
  send(os.constants.signals.SIGTERM);
  setTimeout(() => send(os.constants.signals.SIGKILL), KILL_GRACE_MS).unref(); // the group id stays ours until the group is empty; a leader that left already is no reason to skip the stragglers
}

/**
 * The app is quitting: every child still alive (a chat turn, `--version`, `auth status`) and its group dies now, with no grace and no wait (the process exits right after).
 * Synchronous on purpose. POSIX: SIGKILL to the group; Windows: `taskkill /T /F` by full path, skipping a child that has exited.
 */
function killAllNow(): void {
  for (const child of live) {
    const pid = child.pid;
    if (pid === undefined) continue;
    if (process.platform === 'win32') {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      try { spawnSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true, timeout: 3000 }); } catch { /* taskkill missing */ }
    } else {
      try { process.kill(-pid, os.constants.signals.SIGKILL); } catch { /* the group is gone */ } // by number, as killTree
    }
  }
  live.clear();
}

const bounded = (p: Promise<unknown>, ms: number): Promise<unknown> => Promise.race([p, new Promise<void>(r => setTimeout(r, ms).unref())]);

const SIGNED_OUT_TEXT = /oauth token (has )?(been )?(expired|revoked)|login expired/i; // "OAuth token revoked · Please run /login", "Login expired · ...", "Failed to authenticate: OAuth token revoked. ..." (an "API Error: 401 Invalid API key" is not here: auth status decides) // the login is gone: no need to ask auth status
const NEEDS_STATUS_TEXT = /not logged in|please run \/login|invalid api key|api key required/i; // signed out, or print mode no longer uses the plan login: auth status tells
const BUSY_FAILURE = /(hit|reached) your .{0,40}limit|usage limit|rate.?limit|overloaded|\b429\b|\b529\b/i; // plan limits (session, weekly, Opus, Sonnet), a rate limit, an overloaded model

/** Whether `claude auth status --json` says signed in. Only the `loggedIn` flag is read; the rest of its output (account details) is dropped unread. */
async function signedIn(file: string, cwd: string, signal: AbortSignal): Promise<boolean> {
  const l = launch(file, ['auth', 'status', '--json'], cwd);
  const timer = setTimeout(() => killTree(l), STATUS_LIMIT_MS);
  const onAbort = (): void => killTree(l);
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    l.child.stdin?.end();
    let text = '';
    for await (const c of l.child.stdout as AsyncIterable<Buffer>) { if (text.length < STATUS_MAX_BYTES) text += c.toString('utf8'); }
    await bounded(l.exited, EXIT_WAIT_MS);
    const j: unknown = JSON.parse(text);
    return isObject(j) && j.loggedIn === true;
  } catch { return false; } finally { clearTimeout(timer); signal.removeEventListener('abort', onAbort); killTree(l); }
}

function pathError(why: 'missing' | 'not_file' | 'shim'): AiError {
  return new AiError('provider_unreachable', `claude ${why}`, { net: why }, why === 'shim' ? CLAUDE_CLI_TEXT.shim : CLAUDE_CLI_TEXT.missing);
}

let fixedCwd: string | null = null;
/** The one folder every chat turn runs in (the product sets it under userData, mode 0700), so Claude Code records at most one project for it. Unset (selftests): a fresh temp folder per turn. */
export function setClaudeCwd(dir: string | null): void { fixedCwd = dir; }

/** The working directory of a turn: the fixed folder, made empty (anything found in it is removed; if that fails the turn is refused), or a fresh temp folder. */
async function takeCwd(): Promise<string> {
  const dir = await takeCwdDir();
  if (await memoryAbove(dir)) { await emptyCwd(dir); throw new AiError('provider_unreachable', 'claude memory file above cwd', undefined, CLAUDE_CLI_TEXT.contextAbove); }
  return dir;
}

/** True when a memory file Claude Code reads from a parent folder (it does so even with `--setting-sources project`, spike 2026-11-04; a folder under the home also gets ~/.claude/CLAUDE.md) sits above `dir`: CLAUDE.md, CLAUDE.local.md, .claude/CLAUDE.md or .claude/rules. The user's own home folder is skipped (the home CLAUDE.md is the user's own file; CLAUDE_CODE_DISABLE_CLAUDE_MDS also keeps it, and every other CLAUDE.md, out of the turn anyway). Only the fact is used, never the file's content or path. */
async function memoryAbove(dir: string): Promise<boolean> {
  const has = (p: string): Promise<boolean> => fs.promises.access(p).then(() => true, () => false);
  const home = path.resolve(os.homedir());
  for (let d = path.dirname(path.resolve(dir)), prev = ''; d !== prev; prev = d, d = path.dirname(d)) {
    if (d === home) continue;
    if ((await Promise.all([has(path.join(d, 'CLAUDE.md')), has(path.join(d, 'CLAUDE.local.md')), has(path.join(d, '.claude', 'CLAUDE.md')), has(path.join(d, '.claude', 'rules'))])).some(Boolean)) return true;
  }
  return false;
}

async function takeCwdDir(): Promise<string> {
  if (fixedCwd === null) return fs.promises.mkdtemp(path.join(os.tmpdir(), 'eve-cyno-claude-'));
  const refuse = (): AiError => new AiError('provider_unreachable', 'claude cwd not empty', undefined, CLAUDE_CLI_TEXT.failed);
  try {
    const st = await fs.promises.lstat(fixedCwd).catch(() => null);
    if (st !== null && !st.isDirectory()) await fs.promises.rm(fixedCwd, { recursive: true, force: true }); // a file or a link where the folder belongs
    await fs.promises.mkdir(fixedCwd, { recursive: true, mode: 0o700 });
    await fs.promises.chmod(fixedCwd, 0o700).catch(() => { /* Windows: no modes */ });
    for (const n of await fs.promises.readdir(fixedCwd)) await fs.promises.rm(path.join(fixedCwd, n), { recursive: true, force: true });
    if ((await fs.promises.readdir(fixedCwd)).length !== 0) throw refuse();
  } catch (e) { throw e instanceof AiError ? e : refuse(); }
  return fixedCwd;
}

async function* stream(entry: ProviderEntry, _key: string | null, req: UpstreamRequest, signal: AbortSignal, limits?: Partial<typeof STREAM_LIMITS>): AsyncIterable<UpstreamEvent> {
  const lim = { ...STREAM_LIMITS, ...limits };
  const found = resolveClaude(entry.baseUrl, process.env);
  if (!found.ok) throw pathError(found.why);
  if (signal.aborted) return;
  const cwd = await takeCwd(); // empty; emptied (the fixed folder) or removed (a temp folder) below
  // API 1.23.0: anything but an explicit chat turn is an ask turn (fail closed): no MCP config is written, the argv has no tool and no server, and the init
  // event must prove it (below).
  const ask = req.providerTools !== true;
  let sysDir: string | null = null; // a sibling folder (mode 0700) for the MCP config and the system prompt file; never the cwd, which the model could list
  let run: Launched | null = null;
  let timedOut = false;
  let timer: NodeJS.Timeout | undefined;
  let idle: NodeJS.Timeout | undefined;
  const onAbort = (): void => { if (run) killTree(run); };
  try {
    if (signal.aborted) return;
    const prompt = flatten(req.messages);
    let sysFile: string | null = null;
    sysDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'eve-cyno-claude-sys-')); // mode 0700; holds the settings file, the MCP config (a chat turn) and, if any, the system prompt; removed in finally
    const mcpFile = ask ? null : path.join(sysDir, 'mcp.json');
    if (mcpFile !== null) await fs.promises.writeFile(mcpFile, mcpConfigJson(), { mode: 0o600 });
    const settingsFile = path.join(sysDir, 'settings.json'); // the built-in plugins off (askSettingsJson): an ask turn and a chat turn
    await fs.promises.writeFile(settingsFile, askSettingsJson(), { mode: 0o600 });
    if (req.system) {
      sysFile = path.join(sysDir, 'system.txt');
      await fs.promises.writeFile(sysFile, req.system, { mode: 0o600 });
    }
    if (signal.aborted) return; // an abort during the two awaits above: nothing has started yet
    run = launch(found.file, buildArgv(req.model, sysFile, mcpFile, CLAUDE_CLI_SAFE_MODE, ask, settingsFile), cwd, turnEnv(ask));
    signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => { timedOut = true; if (run) killTree(run); }, lim.totalMs);
    // First byte and idle: a child that says nothing for that long is killed and frees the lane (the same limits as the HTTP clients).
    const quiet = (ms: number): void => { if (idle) clearTimeout(idle); idle = setTimeout(() => { timedOut = true; if (run) killTree(run); }, ms); };
    quiet(lim.firstByteMs);
    run.child.stdin?.end(prompt);

    let result: Record<string, unknown> | null = null;
    let outChars = 0, textChars = 0, total = 0, buf = ''; // outChars: every character shown (the usage estimate); textChars: the model's own words only (the empty-reply checks)
    let toolSince = false, initBad: string | null = null, initSeen = false; // toolSince: a `tool` event went out after the last text delta
    const mcpIds = new Set<string>(), listed = new Set<string>(), sources: string[] = [], tools: string[] = []; // tools: the `tool` events of the line just handled, in order
    const dec = new StringDecoder('utf8');
    const lines: string[] = [];
    const take = (final: boolean): void => {
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) { lines.push(buf.slice(0, nl)); buf = buf.slice(nl + 1); }
      if (final && buf !== '') { lines.push(buf); buf = ''; }
    };
    const mode = ask ? 'ask' : 'chat';
    const handle = (line: string): string | null => { // the text delta of one line, or null; a result line is kept
      let j: unknown;
      try { j = JSON.parse(line); } catch { return null; }
      if (!isObject(j)) return null;
      if (j.type === 'result') { result = j; return null; }
      // Both modes (an ask since API 1.23.0, a chat turn too): no hook line and nothing but a system line before the init; counts only in the log, never a name
      if (isHookLine(j)) { initBad = initBad ?? `${mode} hook`; return null; } // a hook ran, so something besides the model did (any line about a hook, before or after the init)
      if (j.type === 'system' && j.subtype === 'init') {
        initSeen = true;
        if (ask) { // an ask turn: no tool and no MCP server and no plugin
          const t = j.tools, m = j.mcp_servers;
          if (!Array.isArray(t) || t.length > 0 || !Array.isArray(m) || m.length > 0) initBad = initBad ?? `ask tools=${Array.isArray(t) ? t.length : 'none'} servers=${Array.isArray(m) ? m.length : 'none'}`;
          else { const why = pluginsBad('ask', j.plugins); if (why !== null) initBad = initBad ?? why; } // a plugin loaded; an init without the list cannot show that none did
          return null;
        }
        // A chat turn, in this order: fail closed when Claude Code runs with a tool outside our server, with a plugin (the settings file turns the built-ins off), or our server did not connect.
        // An init without the tools list or the mcp_servers list (absent, or not a list) cannot show the lockdown or our server: it fails closed too.
        if (!Array.isArray(j.tools)) initBad = initBad ?? 'chat tools=none';
        else {
          for (const t of j.tools) if (typeof t === 'string' && t.startsWith(MCP_PREFIX)) listed.add(t); // only a name the init listed becomes a tool event; no list (or a list of another shape) leaves the set empty: nothing shown // a built-in tool or another server's tool means the tool lockdown did not hold
          const foreign = j.tools.filter(t => typeof t !== 'string' || !t.startsWith(MCP_PREFIX));
          if (foreign.length > 0) initBad = `foreign tools builtin=${foreign.filter(t => typeof t === 'string' && !t.startsWith('mcp__')).length} mcp=${foreign.filter(t => typeof t === 'string' && t.startsWith('mcp__')).length} other=${foreign.filter(t => typeof t !== 'string').length}`;
        }
        const why = pluginsBad('chat', j.plugins); // present, a list and empty, as in an ask
        if (why !== null) initBad = initBad ?? why;
        if (!Array.isArray(j.mcp_servers)) initBad = initBad ?? 'chat servers=none';
        else { // our server must be listed (else --safe-mode dropped the config) and not failed
          const ours = j.mcp_servers.find(m => isObject(m) && m.name === CLAUDE_CLI_MCP_SERVER);
          if (ours === undefined) initBad = initBad ?? 'mcp server missing';
          else if (isObject(ours) && typeof ours.status === 'string' && ours.status !== 'connected' && ours.status !== 'pending') initBad = initBad ?? `mcp status ${/^[\w-]{1,20}$/.test(ours.status) ? ours.status : 'other'}`;
        }
        return null;
      }
      if (j.type === 'system') return null; // a status line and the like, before the init as after it
      if (!initSeen) { initBad = initBad ?? `${mode} no init`; return null; } // a word, a tool or anything else before the init proved the lockdown
      if (ask) {
        // Any tool block (tool_use, server_tool_use, mcp_tool_use, tool_result, web_search_tool_result ...) in a message or at a streamed block's start
        if ((j.type === 'assistant' || j.type === 'user') && isObject(j.message) && Array.isArray(j.message.content) && j.message.content.some(isToolBlock)) { initBad = initBad ?? 'ask tool use'; return null; }
        if (j.type !== 'stream_event' || !isObject(j.event)) return null; // no tool results, no attribution: there are no tools
        if (j.event.type === 'content_block_start' && isToolBlock(j.event.content_block)) { initBad = initBad ?? 'ask tool use'; return null; }
        const ad = j.event.type === 'content_block_delta' && isObject(j.event.delta) ? j.event.delta : null;
        if (!ad || ad.type !== 'text_delta' || typeof ad.text !== 'string') return null;
        const shown = undefuse(ad.text);
        return shown !== '' ? shown : null;
      }
      if (j.type === 'assistant' && isObject(j.message) && Array.isArray(j.message.content)) { // a tool round: one `tool` event for each call of our MCP server (plugin API 1.26.0; the input and the result stay out, no text)
        const calls = j.message.content.filter((b): b is Record<string, unknown> => isObject(b) && b.type === 'tool_use' && typeof b.name === 'string' && b.name.startsWith(MCP_PREFIX) && listed.has(b.name) && /^[\w-]{1,80}$/.test(b.name)
          && TOOL_EVENT_NAME.test(b.name.slice(MCP_PREFIX.length)));
        for (const c of calls) {
          if (typeof c.id === 'string') { if (mcpIds.has(c.id)) continue; mcpIds.add(c.id); } // once per tool_use: the same block (its id) seen again is not a second call
          tools.push((c.name as string).slice(MCP_PREFIX.length));
        }
        return null;
      }
      if (j.type === 'user' && isObject(j.message) && Array.isArray(j.message.content)) { // the attribution of an MCP result is a licence condition: it is shown once, after the reply. Measured on Claude Code 2.1.317 (2026-11-03): the tool_result text is the first content block only, the attribution arrives structured in tool_use_result._meta["eve-cyno/attribution"] ([{name, url, license}])
        const ours = j.message.content.some(b => isObject(b) && b.type === 'tool_result' && typeof b.tool_use_id === 'string' && mcpIds.has(b.tool_use_id));
        const meta = isObject(j.tool_use_result) && isObject(j.tool_use_result._meta) ? j.tool_use_result._meta[`${CLAUDE_CLI_MCP_SERVER}/attribution`] : undefined;
        if (ours && Array.isArray(meta)) {
          for (const m of meta) {
            if (!isObject(m) || typeof m.name !== 'string' || typeof m.url !== 'string' || !m.url.startsWith('https://')) continue;
            const one = `${m.name} <${m.url}>`.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069`]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
            if (!sources.includes(one)) sources.push(one);
          }
        }
        return null;
      }
      if (j.type !== 'stream_event' || !isObject(j.event)) return null;
      const d = j.event.type === 'content_block_delta' && isObject(j.event.delta) ? j.event.delta : null;
      if (!d || d.type !== 'text_delta' || typeof d.text !== 'string') return null;
      const shown = undefuse(d.text);
      return shown !== '' ? shown : null;
    };
    try {
    for await (const c of run.child.stdout as AsyncIterable<Buffer>) {
      total += c.length;
      quiet(lim.idleMs);
      if (total > lim.maxBytes) { killTree(run); throw new AiError('provider_unreachable', 'claude output too large', undefined, CLAUDE_CLI_TEXT.failed); }
      buf += dec.write(c);
      take(false);
      while (lines.length) {
        const text = handle(lines.shift() as string);
        if (signal.aborted) return;
        for (const name of tools.splice(0)) { outChars += name.length; toolSince = true; yield { type: 'tool', name }; if (signal.aborted) return; }
        if (text !== null) { const delta = toolSince && textChars > 0 ? `\n\n${text}` : text; toolSince = false; outChars += delta.length; textChars += text.length; yield { type: 'text', delta }; if (signal.aborted) return; }
        if (initBad) { killTree(run); throw initError(initBad); }
      }
    }
    } catch (e) { if (e instanceof AiError) throw e; /* killTree destroyed the pipe (abort or timeout): what follows decides */ }
    if (idle) clearTimeout(idle); // stdout is closed: the exit wait below has its own bound
    buf += dec.end();
    take(true);
    for (const line of lines) {
      const text = handle(line);
      for (const name of tools.splice(0)) { outChars += name.length; toolSince = true; yield { type: 'tool', name }; if (signal.aborted) return; }
      if (text !== null) { const delta = toolSince && textChars > 0 ? `\n\n${text}` : text; toolSince = false; outChars += delta.length; textChars += text.length; yield { type: 'text', delta }; if (signal.aborted) return; }
    }
    if (initBad) throw initError(initBad);
    const code = await bounded(run.exited, EXIT_WAIT_MS).then(() => run?.child.exitCode ?? null);
    if (signal.aborted) return;
    if (timedOut) throw new AiError('provider_unreachable', logDetail('claude timeout', undefined, null), undefined, CLAUDE_CLI_TEXT.failed);

    const res = result as Record<string, unknown> | null;
    if (res && res.is_error === true) {
      const said = typeof res.result === 'string' ? res.result : '';
      const head = `claude result error ${typeof res.subtype === 'string' ? res.subtype : ''} exit ${code}`; // never the result text: it can quote the prompt
      const apiStatus = num(res.api_error_status);
      if (SIGNED_OUT_TEXT.test(said)) throw new AiError('provider_rejected', logDetail(head + ' signed out', undefined, null), undefined, CLAUDE_CLI_TEXT.signedOut);
      if (NEEDS_STATUS_TEXT.test(said)) {
        // Signed out, or print mode no longer uses the plan login: `claude auth status` tells which. Only its loggedIn flag is read.
        const still = await signedIn(found.file, cwd, signal);
        if (signal.aborted) return;
        throw new AiError('provider_rejected', logDetail(head + (still ? ' bare default' : ' signed out'), undefined, null), undefined, still ? CLAUDE_CLI_TEXT.bareDefault : CLAUDE_CLI_TEXT.signedOut);
      }
      throw new AiError('provider_rejected', logDetail(head, undefined, null), undefined, apiStatus === 429 || apiStatus === 529 || BUSY_FAILURE.test(said) ? AI_BUSY : CLAUDE_CLI_TEXT.failed);
    }
    if (!initSeen) throw initError(`${mode} no init`); // a successful turn whose init never came cannot show its lockdown (an ask: no tools; a chat: our server only, no plugin)
    if (res && textChars === 0 && Array.isArray(res.permission_denials) && res.permission_denials.length > 0) throw new AiError('provider_unreachable', logDetail('claude permission denied', undefined, null), undefined, CLAUDE_CLI_TEXT.failed); // an allowed tool was still refused and nothing was said: no tool name in the log
    if (!res || code !== 0) throw new AiError('provider_unreachable', logDetail(`claude ${res ? 'exit' : 'no result, exit'} ${code}`, undefined, null), undefined, CLAUDE_CLI_TEXT.failed);

    const fallback = typeof res.result === 'string' ? undefuse(res.result) : '';
    if (textChars === 0 && fallback !== '') { outChars += fallback.length; textChars = fallback.length; yield { type: 'text', delta: fallback }; if (signal.aborted) return; } // no partial messages arrived (or only U+2060 did): the final text is the reply, stripped like a delta
    if (sources.length > 0) { const tail = `\n\nSources: ${sources.join('; ')}`; outChars += tail.length; yield { type: 'text', delta: tail }; if (signal.aborted) return; }
    const u = isObject(res.usage) ? res.usage : null;
    const inputTokens = u && typeof u.input_tokens === 'number' ? num(u.input_tokens) + num(u.cache_creation_input_tokens) + num(u.cache_read_input_tokens) : estimate(prompt.length + (req.system?.length ?? 0));
    const outputTokens = u && typeof u.output_tokens === 'number' ? num(u.output_tokens) : estimate(outChars);
    yield { type: 'usage', inputTokens, outputTokens };
    if (signal.aborted) return;
    yield { type: 'end', reason: res.stop_reason === 'max_tokens' ? 'max_tokens' : 'stop' };
  } finally {
    if (timer) clearTimeout(timer);
    if (idle) clearTimeout(idle);
    signal.removeEventListener('abort', onAbort);
    if (run) { killTree(run); await bounded(run.exited, EXIT_WAIT_MS); }
    if (sysDir) await fs.promises.rm(sysDir, { recursive: true, force: true }).catch(() => { /* a leftover temp folder holds only the turn's system prompt, its settings.json and its mcp.json (a chat turn), no secret */ });
    await emptyCwd(cwd);
  }
}

/** After a turn: a temp folder goes; the fixed folder stays and is emptied (the next turn empties it again before it starts). */
async function emptyCwd(cwd: string): Promise<void> {
  if (cwd !== fixedCwd) { await fs.promises.rm(cwd, { recursive: true, force: true }).catch(() => { /* a leftover empty temp folder is harmless */ }); return; }
  try { for (const n of await fs.promises.readdir(cwd)) await fs.promises.rm(path.join(cwd, n), { recursive: true, force: true }); } catch { /* the next turn tries again and refuses if it cannot */ }
}

const ALIASES = CLAUDE_CLI_ALIASES;

/** The fixed aliases, once the executable is found; no process is started (a model list is not worth a turn of the user's plan). */
async function listModels(entry: ProviderEntry, _key: string | null, _signal: AbortSignal): Promise<AiModelInfo[]> {
  const found = resolveClaude(entry.baseUrl, process.env);
  if (!found.ok) throw pathError(found.why);
  return ALIASES.map(id => ({ id, tools: true, maxContext: 200000 }));
}

/**
 * Test connection: the executable is found (`resolveClaude`), `claude --version` runs, `claude auth status --json` says signed in. No model turn, and
 * nothing here opens a credential file: the child finds its own login through HOME. Failures are AiErrors whose `info.net` is the step
 * (`missing` / `not_file` / `shim` from the path, `cli_failed` when --version or auth status does not run, `cli_signed_out`).
 */
async function probe(entry: ProviderEntry, signal: AbortSignal): Promise<void> {
  const found = resolveClaude(entry.baseUrl, process.env);
  if (!found.ok) throw pathError(found.why);
  const cwd = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'eve-cyno-claude-'));
  try {
    let l: Launched;
    try { l = launch(found.file, ['--version'], cwd); } catch { throw new AiError('provider_unreachable', 'claude --version did not start', { net: 'cli_failed' }, CLAUDE_CLI_TEXT.missing); } // the file is there but does not start
    const timer = setTimeout(() => killTree(l), STATUS_LIMIT_MS);
    const onAbort = (): void => killTree(l);
    signal.addEventListener('abort', onAbort, { once: true });
    let text = '';
    try {
      l.child.stdin?.end();
      for await (const c of l.child.stdout as AsyncIterable<Buffer>) { if (text.length < STATUS_MAX_BYTES) text += c.toString('utf8'); }
      await bounded(l.exited, EXIT_WAIT_MS);
    } catch { /* killed: the exit code below tells */ } finally { clearTimeout(timer); signal.removeEventListener('abort', onAbort); killTree(l); }
    if (signal.aborted) return;
    if (l.child.exitCode !== 0 || text.trim() === '') throw new AiError('provider_unreachable', 'claude --version failed', { net: 'cli_failed' }, CLAUDE_CLI_TEXT.missing);
    let loggedIn: boolean;
    try { loggedIn = await signedIn(found.file, cwd, signal); } catch { throw new AiError('provider_unreachable', 'claude auth status did not start', { net: 'cli_failed' }, CLAUDE_CLI_TEXT.missing); }
    if (signal.aborted) return;
    if (!loggedIn) throw new AiError('provider_rejected', 'claude signed out', { net: 'cli_signed_out' }, CLAUDE_CLI_TEXT.signedOut); // bareDefault is for a chat turn only: print mode cannot be told apart without one
  } finally { await fs.promises.rm(cwd, { recursive: true, force: true }).catch(() => { /* a leftover empty temp folder is harmless */ }); }
}

export const claudeCliClient = { stream, listModels, probe, shutdown: killAllNow } satisfies ProviderClient;
