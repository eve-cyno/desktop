// A scripted stand-in for the `claude` program, for the selftests (test builds only: the product package leaves dist/fakeclaude.js out, like fakeai.js).
// `writeFakeClaude` writes an executable `claude` (a sh shim that runs node on a script) into a fresh temp folder. The script plays one scenario,
// answers `auth status`, and records what it was given (argv, stdin, cwd, env, pids) as files next to it. It never contacts anything.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { TEST_BUILD } from './buildinfo';

/**
 * Chat turns whose init does not prove the built-in plugins off or comes too late (each with our server connected and only its tool):
 * `chat-init-no-plugins` (an init without the `plugins` field), `chat-init-plugins-other` (`plugins: "x"`), `chat-text-first` (a text delta before the init),
 * `chat-hook` (a hook line, then the init).
 */
export type FakeClaudeScenario = 'stream' | 'tool-text' | 'signed-out' | 'bare' | 'hang' | 'ignore-term' | 'fork' | 'exit1' | 'print-env' | 'print-argv' | 'revoked' | 'expired' | 'failed-auth' | 'api-401' | 'limit' | 'limit-status' | 'error-text' | 'big' | 'detach' | 'silent' | 'mcp-config' | 'tools' | 'foreign-tool' | 'permission' | 'init-foreign' | 'init-mcp-failed' | 'init-no-server' | 'ask-protocol' | 'init-tool-in-ask'
  | 'chat-init-no-plugins' | 'chat-init-plugins-other' | 'chat-text-first' | 'chat-hook';
/**
 * One turn of `ask-protocol`: the reply text, written as text deltas. `{{stdin:<regex>}}` in it is replaced by the first capture group of that regex on the
 * turn's stdin (empty when it does not match), so a reply can name refs, draft ids or words the host sent. `hang`: the turn writes its init and one delta, then
 * never ends (with `fork` it first starts a child in the same process group, and `pids()` lists the turn's pid, then the child's) (a Cancel or a window close ends it). `delayMs`: wait this long before the reply. `resultOnly`: no text deltas, the reply is in the result only.
 * `toolUse`: an assistant message with a tool_use block comes before the reply (a tool the lockdown should have removed). `extra`: these stream-json lines
 * come before the reply, as written (a hook event, a tool block of another kind).
 */
export type FakeAskTurn = string | { text?: string; hang?: boolean; fork?: boolean; delayMs?: number; resultOnly?: boolean; toolUse?: boolean; extra?: Record<string, unknown>[] };
/**
 * `noUsage`: the final result carries no `usage` (the host estimates). `turns` (`ask-protocol`): the n-th model turn answers `turns[n]`, the last one once they
 * run out. `init` (`ask-protocol`): replaces the init event (`null`: none at all). `lateInit`: the init comes after the reply's text, before the result.
 * `beforeInit` (`ask-protocol`): these stream-json lines come first, before the init (a SessionStart hook's events).
 * `ignoreSettings` (`ask-protocol`, and every chat turn): the `--settings` file is not read, so every built-in plugin loads (as seen on Claude Code 2.1.322).
 */
export type FakeClaudeOptions = { noUsage?: boolean; delayMs?: number; turns?: FakeAskTurn[]; init?: Record<string, unknown> | null; lateInit?: boolean; beforeInit?: Record<string, unknown>[]; ignoreSettings?: boolean };
/**
 * One model turn of the fake as it saw it (`ask-protocol` and `init-tool-in-ask`). `settings`: the `--settings` file while the turn ran (path, content, file
 * and folder mode); null without the flag.
 */
export type FakeTurnRecord = { argv: string[]; stdin: string; system: string | null; mcpConfig: boolean; settings: { path: string; content: string; fileMode: number; dirMode: number } | null; claudeEnv: Record<string, string> };
/**
 * The built-in plugins Claude Code 2.1.322 loads in print mode even under `--safe-mode` (seen 2026-11-12). The `ask-protocol` init, and every init of a
 * chat turn (a run with `--mcp-config`), lists each one that the `--settings` file does not set to false under `enabledPlugins["<name>@builtin"]`, as the
 * real program does (no `--settings` file: all four).
 */
export const FAKE_BUILTIN_PLUGINS: readonly string[] = Object.freeze(['cc-plugin-agents-md', 'cc-plugin-telemetry', 'cc-plugin-plugin-authoring', 'cc-plugin-privacy']);
export type FakeClaude = {
  /** The executable (what a provider entry's `baseUrl` holds). */
  file: string;
  dir: string;
  /** What the child recorded; null before it ran. */
  argv(): string[] | null;
  stdin(): string | null;
  /** The system prompt file's path and content as the child saw them; null before it ran or without a system prompt. */
  sysFile(): { path: string; content: string } | null;
  cwd(): string | null;
  /** The `--mcp-config` file as the child saw it while running (path, content, file and folder mode); null before it ran or without the flag. */
  mcpConfig(): { path: string; content: string; fileMode: number; dirMode: number } | null;
  /** The `--settings` file as the child saw it while running (path, content, file and folder mode); null before it ran or without the flag. */
  settings(): { path: string; content: string; fileMode: number; dirMode: number } | null;
  /** Every start of the script as its argv, in order (`--version` and `auth status --json` included). */
  calls(): string[][];
  /** The `stream` scenario's turns as `start <stdin>` / `end` lines, in the order they happened (a check that two turns never overlapped). */
  runs(): string[];
  /** The pid of the turn's parent (what the host spawned); null before it ran. */
  ppid(): number | null;
  /** The pids the `fork` scenario started (the script itself first, then the grandchild); the script's own pid in `ignore-term`, and of a hanging `ask-protocol` turn. */
  pids(): number[];
  /** Every model turn of `ask-protocol` and `init-tool-in-ask`, in order: its argv, stdin, the system prompt file's content and whether an MCP config was passed. */
  turns(): FakeTurnRecord[];
  /** The `CLAUDE_CODE_*` variables of the last turn's environment (names as given); null before a turn ran. `--version` and `auth status` do not write it. */
  claudeEnv(): Record<string, string> | null;
  remove(): void;
};

// The child script. `auth status` answers {"loggedIn":...}: false only in `signed-out`, so `bare` is the "signed in, but print mode wants an API key" case.
const SCRIPT = String.raw`
const fs = require('fs'), path = require('path'), cp = require('child_process');
const BUILTINS = __BUILTINS__;
const dir = __dirname, cfg = JSON.parse(fs.readFileSync(path.join(dir, 'scenario.json'), 'utf8'));
const argv = process.argv.slice(2);
const rec = (n, v) => fs.writeFileSync(path.join(dir, n), v);
const out = o => process.stdout.write(JSON.stringify(o) + '\n');
fs.appendFileSync(path.join(dir, 'calls.jsonl'), JSON.stringify(argv) + '\n');
if (argv[0] === '--version') { process.stdout.write('2.1.316 (Claude Code)\n'); process.exit(0); }
if (argv[0] === 'auth' && argv[1] === 'status') { out({ loggedIn: cfg.scenario !== 'signed-out' }); process.exit(0); }
rec('argv.json', JSON.stringify(argv)); rec('cwd.txt', process.cwd()); rec('ppid.txt', String(process.ppid)); // the shim execs node, so the parent is whatever the host started
const claudeEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^CLAUDE_CODE_/i.test(k))); // the switches the host sets for a turn (the whitelist drops every other CLAUDE_CODE_*)
rec('claude-env.json', JSON.stringify(claudeEnv));
const sf = argv.indexOf('--system-prompt-file'); // what the file holds while the child runs
if (sf >= 0) { rec('sysfile-path.txt', argv[sf + 1]); rec('system.txt', fs.readFileSync(argv[sf + 1], 'utf8')); }
const mf = argv.indexOf('--mcp-config'); // what the file holds while the child runs
if (mf >= 0) { const f = argv[mf + 1]; rec('mcp-path.txt', f); rec('mcp.json', fs.readFileSync(f, 'utf8')); rec('mcp-modes.json', JSON.stringify({ file: fs.statSync(f).mode & 0o777, dir: fs.statSync(path.dirname(f)).mode & 0o777 })); }
const mcp = mf >= 0, stp = argv.indexOf('--settings'); // the settings file as the child sees it while it runs
const settings = stp >= 0 ? { path: argv[stp + 1], content: fs.readFileSync(argv[stp + 1], 'utf8'), fileMode: fs.statSync(argv[stp + 1]).mode & 0o777, dirMode: fs.statSync(path.dirname(argv[stp + 1])).mode & 0o777 } : null;
if (settings) rec('settings-seen.json', JSON.stringify(settings));
let off = {}; // enabledPlugins of the settings file, as Claude Code reads it (an unreadable file is ignored: every built-in loads)
if (settings && !cfg.ignoreSettings) { try { const j = JSON.parse(settings.content); if (j && typeof j.enabledPlugins === 'object' && j.enabledPlugins) off = j.enabledPlugins; } catch {} }
const plugins = BUILTINS.filter(b => off[b + '@builtin'] !== false).map(b => ({ name: b, path: 'builtin', source: b + '@builtin' }));
const initOf = o => ({ type: 'system', subtype: 'init', ...o, ...(mcp ? { plugins } : {}) }); // every init of a chat turn lists the built-in plugins the settings file leaves on
const delta = t => out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } } });
const result = (text, err, usage, extra) => out({ type: 'result', subtype: 'success', is_error: !!err, result: text, ...(usage ? { usage } : {}), ...(extra || {}) });
const hang = () => setInterval(() => {}, 1000);
let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => { stdin += d; });
process.stdin.on('end', () => {
  rec('stdin.txt', stdin);
  const s = cfg.scenario, usage = cfg.noUsage ? null : { input_tokens: 12, output_tokens: 34, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  if (s === 'silent') { hang(); return; } // not one byte on stdout
  if (s === 'ask-protocol' || s === 'init-tool-in-ask') { // as a real Claude Code: no tool and no server under --safe-mode without an MCP config, our server with one; the init lists the built-in plugins the --settings file leaves on (2.1.322)
    const n = (fs.existsSync(path.join(dir, 'turns.jsonl')) ? fs.readFileSync(path.join(dir, 'turns.jsonl'), 'utf8').split('\n').filter(Boolean).length : 0);
    const sfp = argv.indexOf('--system-prompt-file');
    fs.appendFileSync(path.join(dir, 'turns.jsonl'), JSON.stringify({ argv, stdin, system: sfp >= 0 ? fs.readFileSync(argv[sfp + 1], 'utf8') : null, mcpConfig: mcp, settings, claudeEnv }) + '\n');
    fs.appendFileSync(path.join(dir, 'runs.txt'), 'start ' + n + '\n');
    const init = s === 'init-tool-in-ask' ? { type: 'system', subtype: 'init', tools: ['Bash'], mcp_servers: [], plugins }
      : cfg.init === null ? null : cfg.init ? { type: 'system', subtype: 'init', ...cfg.init }
      : mcp ? initOf({ tools: ['mcp__eve-cyno__get_system', 'mcp__eve-cyno__find_route', 'mcp__eve-cyno__list_regions'], mcp_servers: [{ name: 'eve-cyno', status: 'connected' }] }) : { type: 'system', subtype: 'init', tools: [], mcp_servers: [], plugins };
    for (const l of Array.isArray(cfg.beforeInit) ? cfg.beforeInit : []) out(l);
    if (init && !cfg.lateInit) out(init);
    const list = Array.isArray(cfg.turns) && cfg.turns.length ? cfg.turns : ['ok'];
    const t = list[Math.min(n, list.length - 1)];
    const turn = typeof t === 'string' ? { text: t } : t;
    const text = String(turn.text ?? 'ok').replace(/\{\{stdin:([^}]*)\}\}/g, (_, re) => { try { const m = new RegExp(re).exec(stdin); return m && m[1] !== undefined ? m[1] : ''; } catch { return ''; } });
    if (turn.hang) { if (turn.fork) { const g = cp.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); rec('pids.txt', process.pid + '\n' + g.pid); } else rec('pids.txt', String(process.pid)); delta(text.slice(0, 1) || 'x'); hang(); return; }
    setTimeout(() => {
      if (turn.toolUse) out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu9', name: 'Bash', input: {} }] } });
      for (const l of Array.isArray(turn.extra) ? turn.extra : []) out(l);
      const half = Math.ceil(text.length / 2);
      if (text && !turn.resultOnly) { delta(text.slice(0, half)); if (text.length > half) delta(text.slice(half)); }
      if (init && cfg.lateInit) out(init);
      fs.appendFileSync(path.join(dir, 'runs.txt'), 'end ' + n + '\n');
      result(text, false, usage);
    }, turn.delayMs || cfg.delayMs || 0);
    return;
  }
  if (s.startsWith('chat-')) { // a chat init that does not show the built-in plugins off, or a hook line or a word before it
    const init = initOf({ tools: ['mcp__eve-cyno__get_system'], mcp_servers: [{ name: 'eve-cyno', status: 'connected' }] });
    if (s === 'chat-init-no-plugins') { delete init.plugins; out(init); }
    else if (s === 'chat-init-plugins-other') out({ ...init, plugins: 'x' });
    else if (s === 'chat-hook') { out({ type: 'system', subtype: 'hook_started', hook_name: 'SessionStart:startup' }); out(init); }
    else if (s === 'chat-text-first') { delta('early words '); out(init); }
    delta('late words'); result('late words', false, usage);
    return;
  }
  // A chat turn (an MCP config) gets an init as Claude Code writes it, with our server connected and its tool listed (a chat init without both lists fails
  // closed); an ask turn gets a bare init (no fields), which an ask fails on. The scenarios that write their own init below write it after this one.
  out(mcp ? initOf({ tools: ['mcp__eve-cyno__get_system'], mcp_servers: [{ name: 'eve-cyno', status: 'connected' }] }) : initOf({}));
  if (s === 'stream') {
    fs.appendFileSync(path.join(dir, 'runs.txt'), 'start ' + stdin.replace(/\n/g, ' ') + '\n');
    delta('Hel');
    setTimeout(() => { delta('lo'); fs.appendFileSync(path.join(dir, 'runs.txt'), 'end\n'); result('Hello', false, usage); }, cfg.delayMs || 0);
  }
  else if (s === 'mcp-config') { delta('ok'); result('ok', false, usage); }
  else if (s === 'tools' || s === 'foreign-tool') { // the stream-json shape of a tool round: an assistant message with a tool_use block, a user message with its tool_result, then the text
    const name = s === 'tools' ? 'mcp__eve-cyno__get_system' : 'Bash';
    out(initOf({ tools: ['mcp__eve-cyno__get_system'], mcp_servers: [{ name: 'eve-cyno', status: 'connected' }] }));
    delta('Let me check. ');
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu1', name, input: { q: 'SECRET-TOOL-INPUT' } }] } });
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'SECRET-TOOL-RESULT' }] }, tool_use_result: { content: 'SECRET-TOOL-RESULT', _meta: { 'eve-cyno/attribution': s === 'tools' ? [{ name: 'EVE SDE', url: 'https://developers.eveonline.com/', license: 'x' }, { name: 'EVE University Wiki', url: 'https://wiki.eveuniversity.org/', license: 'y' }, { name: 'EVE SDE', url: 'https://developers.eveonline.com/', license: 'x' }, { name: 'ESI\u0060x\u0060', url: 'https://esi.evetech.net/', license: 'z' }, { name: 'Bad', url: 'javascript:alert(1)', license: 'z' }] : [{ name: 'SHOULD-NOT-SHOW', url: 'https://x.example/', license: 'z' }] } } });
    delta('Jita is high sec.'); result('Let me check. Jita is high sec.', false, usage);
  }
  else if (s === 'init-foreign') { out(initOf({ tools: ['Bash', 'mcp__eve-cyno__get_system'], mcp_servers: [{ name: 'eve-cyno', status: 'connected' }] })); delta('x'); result('x', false, usage); }
  else if (s === 'init-no-server') { out(initOf({ tools: [], mcp_servers: [] })); delta('x'); result('x', false, usage); }
  else if (s === 'init-mcp-failed') { out(initOf({ tools: [], mcp_servers: [{ name: 'eve-cyno', status: 'failed' }] })); delta('x'); result('x', false, usage); }
  else if (s === 'permission') { out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu1', name: 'mcp__eve-cyno__get_system', input: {} }] } }); out({ type: 'result', subtype: 'success', is_error: false, result: '', permission_denials: [{ tool_name: 'mcp__eve-cyno__get_system', tool_use_id: 'tu1', tool_input: {} }] }); }
  else if (s === 'tool-text') { const t = '{"tool_call":{"name":"lookup","arguments":{}}}'; delta(t); result(t, false, usage); }
  else if (s === 'signed-out') { result('Not logged in · Please run /login', true); process.exitCode = 1; }
  else if (s === 'bare') { result('Invalid API key · Please run /login', true); process.exitCode = 1; }
  else if (s === 'revoked') { result('OAuth token revoked · Please run /login', true); process.exitCode = 1; } // auth status still says signed in: this must not read as the bare default
  else if (s === 'expired') { result('Login expired · Please run /login', true); process.exitCode = 1; }
  else if (s === 'failed-auth') { result('Failed to authenticate: OAuth token revoked. Please log in again.', true); process.exitCode = 1; }
  else if (s === 'api-401') { result('API Error: 401 Invalid API key · Please run /login', true); process.exitCode = 1; }
  else if (s === 'limit') { result("You've hit your session limit · resets 5pm", true); process.exitCode = 1; }
  else if (s === 'limit-status') { result('API Error', true, null, { api_error_status: 529 }); process.exitCode = 1; }
  else if (s === 'error-text') { result('LEAK-MARKER the model said this', true); process.exitCode = 1; }
  else if (s === 'big') { rec('pids.txt', String(process.pid)); for (let i = 0; i < 200; i++) delta('y'.repeat(1000)); hang(); } // no result: only the kill ends it
  else if (s === 'detach') { // a descendant in its own session (it survives the group kill) that keeps stdout open for 3 s
    cp.spawn('setsid', [process.execPath, '-e', 'setTimeout(() => {}, 3000)'], { stdio: ['ignore', 'inherit', 'ignore'] });
    delta('x'); hang();
  }
  else if (s === 'exit1') { process.stderr.write(stdin); process.exit(1); } // the worst case for a log: stderr echoes the prompt
  else if (s === 'print-env') { const t = JSON.stringify(process.env); delta(t); result(t, false, usage); }
  else if (s === 'print-argv') { const t = JSON.stringify(argv); delta(t); result(t, false, usage); }
  else if (s === 'hang') { delta('x'); hang(); }
  else if (s === 'ignore-term') { process.on('SIGTERM', () => {}); rec('pids.txt', String(process.pid)); delta('x'); hang(); }
  else if (s === 'fork') {
    const g = cp.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); // same process group as this script
    rec('pids.txt', process.pid + '\n' + g.pid); delta('x'); hang();
  }
});
`;

/** Writes the fake into a new temp folder (inside Electron the shim sets ELECTRON_RUN_AS_NODE, as the host's env whitelist would drop it).  Linux and macOS only (a sh shim): the Windows side of the provider is covered by the platform argument of resolveClaude. */
export function writeFakeClaude(scenario: FakeClaudeScenario, opts: FakeClaudeOptions = {}): FakeClaude {
  if (!TEST_BUILD) throw new Error('fakeclaude is for test builds only');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eve-cyno-fakeclaude-'));
  fs.writeFileSync(path.join(dir, 'fake.js'), SCRIPT.replace('__BUILTINS__', JSON.stringify(FAKE_BUILTIN_PLUGINS)));
  fs.writeFileSync(path.join(dir, 'scenario.json'), JSON.stringify({ scenario, ...opts }));
  const file = path.join(dir, 'claude');
  fs.writeFileSync(file, `#!/bin/sh\n${process.versions.electron ? 'export ELECTRON_RUN_AS_NODE=1\n' : ''}exec '${process.execPath.replace(/'/g, `'\\''`)}' '${path.join(dir, 'fake.js')}' "$@"\n`, { mode: 0o755 });
  const read = (n: string): string | null => { try { return fs.readFileSync(path.join(dir, n), 'utf8'); } catch { return null; } };
  return {
    file, dir,
    argv: () => { const t = read('argv.json'); return t === null ? null : (JSON.parse(t) as string[]); },
    stdin: () => read('stdin.txt'),
    sysFile: () => { const p = read('sysfile-path.txt'), c = read('system.txt'); return p === null || c === null ? null : { path: p, content: c }; },
    cwd: () => read('cwd.txt'),
    mcpConfig: () => { const p = read('mcp-path.txt'), c = read('mcp.json'), m = read('mcp-modes.json'); if (p === null || c === null || m === null) return null; const j = JSON.parse(m) as { file: number; dir: number }; return { path: p, content: c, fileMode: j.file, dirMode: j.dir }; },
    settings: () => { const t = read('settings-seen.json'); return t === null ? null : (JSON.parse(t) as { path: string; content: string; fileMode: number; dirMode: number }); },
    calls: () => (read('calls.jsonl') ?? '').split('\n').filter(Boolean).map(l => JSON.parse(l) as string[]),
    runs: () => (read('runs.txt') ?? '').split('\n').filter(Boolean),
    ppid: () => { const t = read('ppid.txt'); return t === null ? null : Number(t); },
    pids: () => (read('pids.txt') ?? '').split('\n').filter(Boolean).map(Number),
    turns: () => (read('turns.jsonl') ?? '').split('\n').filter(Boolean).map(l => JSON.parse(l) as FakeTurnRecord),
    claudeEnv: () => { const t = read('claude-env.json'); return t === null ? null : (JSON.parse(t) as Record<string, string>); },
    remove: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
