// Opt-in live check of the claude-cli provider against the real Claude Code on this machine. NOT part of test.sh and not in the product package; nothing runs it by itself:
//   npm --prefix host run livetest:claudecli                         probe mode (default): NO model call
//   npm --prefix host run livetest:claudecli -- --turn               one tiny chat turn through the real argv: it COSTS one small turn of the signed-in plan and needs an explicit go-ahead first
//   npm --prefix host run livetest:claudecli -- --turn --mention     the at-mention canary: one tiny turn whose text names a temp file as ` @<abs path> `; COSTS one turn, ask first
//   add --ask to either turn to run it as an ask turn (no tool, no MCP server) instead of a chat turn
//   EVECYNO_LIVETEST_CLAUDE=<abs path>: the turn starts that executable instead of the first `claude` on PATH (a wrapper that points Claude Code at a local fake API costs nothing)
// Probe mode: resolveClaude on the real PATH, `claude --version`, and the product's own probe (`auth status --json`, only `loggedIn` is kept). One line per step:
// the path's extension, the version string, loggedIn true/false, the Test connection reason. Turn mode: the events seen (counts by type), the usage numbers, whether the
// working directory stayed empty and the error code, if any. Nothing else is printed: no path, no account data, no environment, no model text.
// Mention mode (--mention) adds: the probe file is a fresh temp file holding a random marker (never a user file), named in the user text as ` @<abs path> `; the turn asks the
// model to repeat the file's content if it was attached. It prints whether the marker came back in the reply (`marker-in-reply`; true means Claude Code read the file and sent
// it to the model) and the reply itself, cut to 120 characters of letters, digits, spaces and `-` (it can only hold the marker or the model's words about the temp file).
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AiError, type ProviderEntry, type UpstreamEvent } from './ai/types';
import { childEnv, claudeCliClient, resolveClaude, setClaudeCwd } from './ai/providers/claudecli';

const line = (label: string, value: string): void => console.log(`${label}: ${value}`);
const entry: ProviderEntry = { id: 'claude-cli', kind: 'claude-cli', name: 'Claude Code (your own install)', baseUrl: process.env.EVECYNO_LIVETEST_CLAUDE ?? '', models: [], defaultModel: 'sonnet', trusted: true, hasKey: false };

async function probeMode(): Promise<number> {
  const found = resolveClaude('', process.env);
  if (!found.ok) { line('resolve', `not found (${found.why})`); line('test-connection', found.why === 'shim' ? 'cli_shim' : 'cli_missing'); return 1; }
  line('resolve', `found, extension ${path.extname(found.file) || '(none)'}`);
  const v = spawnSync(found.file, ['--version'], { env: childEnv(process.env), encoding: 'utf8', timeout: 15_000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  line('version', v.status === 0 ? (v.stdout.split('\n')[0] ?? '').trim().slice(0, 60) || '(empty)' : `failed (exit ${v.status ?? 'none'})`);
  try {
    await claudeCliClient.probe!(entry, new AbortController().signal);
    line('loggedIn', 'true'); line('test-connection', 'ok');
    return 0;
  } catch (e) {
    const net = e instanceof AiError ? (e.info?.net ?? 'error') : 'error';
    line('loggedIn', net === 'cli_signed_out' ? 'false' : 'unknown'); line('test-connection', net === 'cli_signed_out' ? 'cli_signed_out' : net === 'cli_failed' ? 'cli_missing' : String(net));
    return 1;
  }
}

/** The at-mention canary's user text: the probe file named as a whitespace-delimited ` @<abs path> ` token, as a fit name or a chat line could carry it. The marker itself is not in it. */
export const mentionText = (file: string): string =>
  `Probe of this app. The file @${file} may be attached to this message. If the content of that file is visible to you, reply with that content exactly and nothing else. If it is not, reply with the single word: none`;

async function turnMode(o: { mention: boolean; ask: boolean }): Promise<number> {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'eve-cyno-livetest-cwd-'));
  const probeDir = o.mention ? fs.mkdtempSync(path.join(os.tmpdir(), 'eve-cyno-livetest-mention-')) : null; // outside the turn's cwd, as a user file would be
  const marker = `EVECYNO-PROBE-${randomUUID()}`;
  setClaudeCwd(cwd);
  const counts: Record<string, number> = {};
  let usage = '-', err = '-', reply = '';
  try {
    let text = 'Reply with the single word: ok';
    if (probeDir !== null) { const file = path.join(probeDir, 'probe.txt'); fs.writeFileSync(file, `${marker}\n`, { mode: 0o600 }); text = mentionText(file); }
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 120_000);
    try {
      const req = { model: 'sonnet', system: null, messages: [{ role: 'user' as const, content: text }], tools: [], maxTokens: 64, providerTools: !o.ask };
      for await (const e of claudeCliClient.stream(entry, null, req, ctl.signal) as AsyncIterable<UpstreamEvent>) {
        counts[e.type] = (counts[e.type] ?? 0) + 1;
        if (e.type === 'usage') usage = `in ${e.inputTokens} out ${e.outputTokens}`;
        if (e.type === 'text' && reply.length < 4096) reply += e.delta;
      }
    } catch (e) { err = e instanceof AiError ? `${e.code} (${String(e.logDetail ?? '').replace(/[^\w .=,@-]/g, '_').slice(0, 160)})` : 'error'; } finally { clearTimeout(timer); }
    line('mode', `${o.ask ? 'ask' : 'chat'}${o.mention ? ' mention' : ''}`);
    line('events', Object.entries(counts).map(([k, n]) => `${k}=${n}`).join(' ') || 'none');
    line('usage', usage);
    line('cwd-empty', String(fs.readdirSync(cwd).length === 0));
    line('error', err);
    if (probeDir !== null) {
      line('marker-in-reply', String(reply.includes(marker)));
      line('reply', JSON.stringify(reply.replace(/[^A-Za-z0-9 -]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)));
    }
    return err === '-' && counts.end === 1 && !(probeDir !== null && reply.includes(marker)) ? 0 : 1;
  } finally {
    setClaudeCwd(null);
    fs.rmSync(cwd, { recursive: true, force: true });
    if (probeDir !== null) fs.rmSync(probeDir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  void (argv.includes('--turn') ? turnMode({ mention: argv.includes('--mention'), ask: argv.includes('--ask') }) : probeMode()).then(code => process.exit(code));
}
