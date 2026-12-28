// --test=aichat-plugin: the bundled AI chat plugin's page in the real host, end to end, headless. Besides the Ollama answer path it drives Anthropic and OpenAI-compatible tool rounds, provider failures (the exact error block on the page), a crash / forget / uninstall during an answer, a long non-ASCII answer and 200 conversations. The plugin is the built folder plugins/aichat/dist/dev.evecyno.aichat
// (`node plugins/aichat/scripts/build.mjs`). The real AiService and DataApiBroker run against a fake `ollama` provider and a fake Product A on 127.0.0.1 (fakeai.ts;
// nothing leaves this machine). The settings are seeded through the real stores and the two keys (the sentinels below) live in a stand-in for the vault, so the only
// way the page, its storage or the log could hold one is a leak. The grants come from the test seam (allowAll). Input into the page is DOM events, except Copy, which
// is a real mouse click (sendInputEvent) so that the clipboard write runs inside a user gesture. Checks run in order and the first failure ends the run:
// `TEST_FAIL <check>: <why>`. No key, address or answer text is printed.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { app, BaseWindow, clipboard } from 'electron';
import type { Cynod } from './cynod';
import { PluginHost } from './plugins';
import { AiService } from './ai/service';
import { AiSettingsStore } from './ai/settings';
import { UsageStore } from './ai/usage';
import { VaultSecrets } from './ai/secrets';
import { DataApiBroker } from './ai/dataapi';
import { AI_MESSAGES } from './ai/types';
import { anthropicWire as an, jsonReply, mcpToolsReply, openaiWire as oa, startFakeAi, toolReply } from './fakeai';
import type { FakeReply } from './fakeai';
import { allowAll, copyPlugin, done, mkTemp } from './testmodes';
import { writeFakeClaude } from './fakeclaude';
import { runLogLines } from './testmode-helpers';
import { setPluginLevel } from './testmode-motion';
import type { AiEvent, ThemeInfo } from '@eve-cyno/plugin-api';


const ID = 'dev.evecyno.aichat';
const PROVIDER_KEY = 'ollama-key-SENTINEL-1357924680';
const DATAKEY = 'pa-key-SENTINEL-2468013579';
const ANTHROPIC_KEY = 'sk-ant-SENTINEL-1122334455';
const OPENAI_KEY = 'sk-oa-SENTINEL-5544332211';
const SENTINELS = [PROVIDER_KEY, DATAKEY, ANTHROPIC_KEY, OPENAI_KEY, 'SENTINEL-'];
// This test host has no appearance service: the motion check hands the page a theme with the level it drives (setPluginLevel).
const AC_THEME: ThemeInfo = {
  id: 'cyno', name: 'Cyno', scheme: 'dark', density: 'normal', motion: 'full', radius: 2,
  colors: { window: '#080b11', background: '#0b0f17', surface: '#121a28', raised: '#1b2638', line: '#2a3a55', text: '#e8eef7', textMuted: '#8595b0', textDim: '#7e8da9', ok: '#6ed878', warn: '#ffb84d', bad: '#ff5b6a', own: '#7d8bff' },
  fonts: { display: 'sans-serif', body: 'sans-serif', mono: 'monospace' },
};
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

// The Ollama wire (POST /api/chat, NDJSON), as much of it as the checks need.
const nd = (o: unknown): string => JSON.stringify(o) + '\n';
const oText = (t: string): string => nd({ message: { role: 'assistant', content: t }, done: false });
const oDone = (): string => nd({ done: true, done_reason: 'stop', prompt_eval_count: 10, eval_count: 5 });
const oTool = (name: string, args: unknown): string =>
  nd({ message: { role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: args } }] }, done: true, done_reason: 'stop', prompt_eval_count: 10, eval_count: 5 });
const NDJSON = { 'content-type': 'application/x-ndjson' };
const ollama = (chunks: string[], extra: Partial<FakeReply> = {}): FakeReply => ({ headers: NDJSON, chunks, ...extra });

const ATTRIBUTION = [{ name: 'EVE Static Data Export (via Fuzzwork)', url: 'https://www.fuzzwork.co.uk/dump/', license: 'Fenris Creations game data under the EVE Developer License Agreement; converted by Fuzzwork Enterprises' }];
const TOOLS = [{ name: 'appraise', description: 'Appraise items', inputSchema: { type: 'object' } }];
const ANSWER = 'The total is 5 ISK.';

async function waitFor(what: string, ms: number, ok: () => boolean | Promise<boolean>): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    if (await ok()) return;
    if (Date.now() >= end) break;
    await sleep(25);
  }
  throw new Error(`${what} did not happen within ${ms} ms`);
}

export async function runAiChatTest(cynod: Cynod) {
  const runStart = new Date().toISOString(); // before this run logs anything: AC-T-key-header scans only the log lines from here on
  setTimeout(() => done(false, 'timeout'), 270_000); // armed first: nothing below may hang the run
  const src = path.resolve(__dirname, '..', '..', 'plugins', 'aichat', 'dist', ID);
  if (!fs.existsSync(path.join(src, 'plugin.json'))) return done(false, 'plugin not built (node plugins/aichat/scripts/build.mjs)');

  // Everything this process prints, and every line the AI service and the broker log, before the log file's own redaction sees it.
  const printed: string[] = [], lines: string[] = [];
  for (const k of ['log', 'warn', 'error', 'info'] as const) {
    const orig = console[k].bind(console);
    console[k] = (...a: unknown[]) => { printed.push(a.map(String).join(' ')); orig(...a); };
  }

  const out = mkTemp('evecyno-aichat-');
  const fake = await startFakeAi();
  // What an earlier step of the shared profile left: a line 1 s before this run that holds this fake server's address. The scan must ignore it.
  const seedDir = path.join(app.getPath('userData'), 'logs');
  fs.mkdirSync(seedDir, { recursive: true });
  fs.appendFileSync(path.join(seedDir, 'eve-cyno.log'), `${new Date(Date.parse(runStart) - 1000).toISOString()} test-seed: ${fake.base}/f.html (an earlier step's line)\n`);
  const settings = new AiSettingsStore(path.join(out, 'ai', 'settings.json'));
  const saved = await settings.saveProvider({ kind: 'ollama', name: 'Fake ollama', baseUrl: fake.base, models: [{ id: 'm-1', tools: true, maxContext: 8000 }], defaultModel: 'm-1', trusted: false, keyed: true });
  if (!saved.ok) { await fake.close(); return done(false, `the provider was not saved (${saved.reason})`); }
  settings.setHasKey(saved.id, true);
  settings.setDefault(saved.id);
  // Three more providers on the same fake server (and one that nothing listens at), all allowed for the plugin; the default stays the Ollama one.
  const models = [{ id: 'm-x', tools: true, maxContext: 8000 }];
  const extra = async (kind: 'anthropic' | 'openai-compatible' | 'ollama', name: string, baseUrl: string, keyed: boolean): Promise<string> => {
    const r = await settings.saveProvider({ kind, name, baseUrl, models, defaultModel: 'm-x', trusted: false, keyed });
    if (!r.ok) throw new Error(`the provider ${name} was not saved (${r.reason})`);
    if (keyed) settings.setHasKey(r.id, true);
    return r.id;
  };
  const closedPort = await new Promise<number>(res => { const l = net.createServer(); l.listen(0, '127.0.0.1', () => { const p = (l.address() as net.AddressInfo).port; l.close(() => res(p)); }); });
  let anthropicId: string, openaiId: string, downId: string;
  try {
    anthropicId = await extra('anthropic', 'Fake Anthropic', fake.base, true);
    openaiId = await extra('openai-compatible', 'Fake OpenAI-compatible', `${fake.base}/v1`, true);
    downId = await extra('ollama', 'Ollama that is down', `http://127.0.0.1:${closedPort}`, false);
  } catch (e) { await fake.close(); return done(false, String((e as Error).message)); }
  const providerKeys = new Map<string, string>([[saved.id, PROVIDER_KEY], [anthropicId, ANTHROPIC_KEY], [openaiId, OPENAI_KEY]]);
  const ALLOWED = { providers: 'all', capTokens: null } as const;
  settings.setPolicy(ID, ALLOWED);
  settings.setDataKeySet(true);
  const usage = new UsageStore(path.join(out, 'ai', 'usage.json'));
  const vault = { async call<T>(method: string, params?: unknown): Promise<T> {
    const p = params as { ns?: string; id?: string } | null;
    if (method === 'vault.secretGet' && p?.ns === 'ai' && p.id !== undefined && providerKeys.has(p.id)) return { value: providerKeys.get(p.id)! } as T;
    if (method === 'vault.secretGet' && p?.ns === 'producta' && p.id === 'default') return { value: DATAKEY } as T;
    throw Object.assign(new Error('unscripted'), { code: 'unsupported' });
  } };
  const ai = new AiService({ settings, usage, secrets: new VaultSecrets(vault), log: l => { lines.push(l); console.log(l); }, notify: () => undefined, builtIn: () => true }); // This mode's plugins (AI Chat and the stand-in ids of the claude-cli checks) count as built in, so the policy checks still test the policy (CCS-builtin-only tests the rule)
  const dataApi = new DataApiBroker({ base: fake.base, secrets: new VaultSecrets(vault), settings, log: l => { lines.push(l); console.log(l); } });

  const prompter = allowAll();
  const win = new BaseWindow({ width: 1000, height: 700, title: 'EVE-Cyno AI chat plugin' });
  const host = new PluginHost(win, cynod, () => undefined, { prompter, ai, dataApi });
  host.grants.revoke(ID); // the profile outlives a run
  // The tool list is asked for by the page at start, on focus and before a retry; more copies than it can ask for are harmless.
  const scriptTools = (): void => { for (let i = 0; i < 4; i++) fake.script('POST', '/v1/mcp', mcpToolsReply(TOOLS)); };
  scriptTools();
  if ((await host.open(copyPlugin(src, ID), { x: 0, y: 0, width: 1000, height: 700 })) === null) { await fake.close(); return done(false, 'the plugin did not load'); }

  const js = <T>(code: string): Promise<T> => host.evalIn(ID, code) as Promise<T>;
  const q = <T>(expr: string): Promise<T> => js<T>(`(() => { try { return (${expr}); } catch (e) { return null; } })()`);
  const text = (sel: string, nth = 0): Promise<string | null> => q<string | null>(`document.querySelectorAll('${sel}')[${nth}]?.textContent ?? null`);
  const count = (sel: string): Promise<number> => q<number>(`document.querySelectorAll('${sel}').length`);
  const click = (sel: string, nth = 0): Promise<boolean> => q<boolean>(`(() => { const e = document.querySelectorAll('${sel}')[${nth}]; if (!e || e.disabled) return false; e.click(); return true; })()`);
  const lastAssistant = `[data-t="msg"][data-role="assistant"]`;
  const ready = (): Promise<void> => waitFor('the page ready', 15_000, async () => host.isReady(ID)
    && (await q<boolean>(`document.querySelector('[data-t="composer"]')?.getAttribute('data-state') === 'ready' && !!document.querySelector('[data-t="picker"]') && !document.querySelector('[data-t="no-data-warning"]')`)) === true);
  const send = async (message: string): Promise<void> => {
    await ready();
    const ok = await q<boolean>(`(() => { const i = document.querySelector('[data-t="input"]'); i.value = ${JSON.stringify(message)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    if (!ok || !(await click('[data-t="send"]'))) throw new Error('the message was not sent');
  };
  const finished = (): Promise<void> => waitFor('the answer to end', 15_000, async () => (await count('[data-t="msg-writing"]')) === 0 && (await count(`${lastAssistant}`)) > 0
    && (await q<boolean>(`document.querySelector('[data-t="composer"]')?.getAttribute('data-state') === 'ready'`)) === true);
  const newConversation = async (): Promise<void> => { await click('[data-t="conv-new"]'); await waitFor('an empty chat', 3000, async () => (await count('[data-t="msg"]')) === 0); };
  const chatCalls = (): number => fake.requests.filter(r => r.method === 'POST' && r.path === '/api/chat').length;
  const idb = (): Promise<{ id: string }[]> => js<{ id: string }[]>(`new Promise((res, rej) => { const r = indexedDB.open('aichat'); r.onerror = () => rej(r.error);
    r.onsuccess = () => { const db = r.result; const g = db.transaction('conversations').objectStore('conversations').getAll(); g.onerror = () => rej(g.error); g.onsuccess = () => { db.close(); res(g.result); }; }; })`);

  const idbPut = (rows: unknown[]): Promise<void> => js<void>(`new Promise((res, rej) => { const r = indexedDB.open('aichat'); r.onerror = () => rej(r.error);
    r.onsuccess = () => { const db = r.result; const t = db.transaction('conversations', 'readwrite'); const st = t.objectStore('conversations'); for (const row of ${JSON.stringify(rows)}) st.put(row);
      t.onerror = () => rej(t.error); t.oncomplete = () => { db.close(); res(); }; }; })`);
  const reloadPage = async (): Promise<void> => {
    scriptTools();
    void js('location.reload()').catch(() => undefined);
    await sleep(300);
    await ready();
  };
  // The provider picker is a real <select>: change it the way a user does. A new conversation keeps the last pick, so every scenario says which provider it wants.
  const useProvider = async (id: string): Promise<void> => {
    await ready();
    const ok = await q<boolean>(`(() => { const s = document.querySelector('[data-t="pick-provider"]'); if (!s || s.disabled) return false; s.value = ${JSON.stringify(id)}; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    if (!ok) throw new Error('the provider picker is missing or disabled');
    await waitFor('the provider to be picked', 3000, async () => (await q<string | null>(`document.querySelector('[data-t="pick-provider"]')?.value ?? null`)) === id);
  };
  const messagesTo = (p: string, from = 0): { headers: Record<string, string>; body: any }[] => fake.requests.slice(from).filter(r => r.method === 'POST' && r.path === p); // eslint-disable-line @typescript-eslint/no-explicit-any
  const errOnPage = async (): Promise<{ code: string | null; message: string | null; next: string | null }> => ({
    code: await q<string | null>(`document.querySelector('[data-t="err"]')?.getAttribute('data-code') ?? null`), message: await text('[data-t="err-message"]'), next: await text('[data-t="err-next"]'),
  });
  const SECOND_CONVERSATION_FIX = 'Check the key in Settings > AI, or start a new conversation if this one is long.';
  const REJECTED = { code: 'provider_rejected', message: 'The AI provider rejected the request.', next: SECOND_CONVERSATION_FIX };
  // The two fixed host sentences of the design for a busy provider and a provider-side error: no next-step line (the sentence holds it).
  const BUSY = { code: 'provider_rejected', message: 'The AI provider is busy or limiting requests. Try again in a moment.', next: null };
  const PROVIDER_SIDE = { code: 'provider_unreachable', message: 'The AI provider is having a problem on its side. Try again in a moment.', next: null };
  const UNREACHABLE = { code: 'provider_unreachable', message: 'The AI provider could not be reached.', next: 'Check that the provider is running and that you are online, then try again.' };
  /** A fresh conversation on `provider`, one question, and the exact error block the page must show (text of the provider never reaches it). */
  const failsWith = (name: string, provider: () => string, script: (() => void) | null, want: { code: string; message: string; next: string | null }, kept?: string): [string, () => Promise<void>] => [name, async () => {
    await newConversation();
    await useProvider(provider());
    script?.();
    await send('Does this fail?');
    await waitFor('the error block', 10_000, async () => (await count('[data-t="err"]')) === 1);
    await waitFor('the composer', 5000, async () => (await q<boolean>(`document.querySelector('[data-t="composer"]')?.getAttribute('data-state') === 'ready'`)) === true);
    const got = await errOnPage();
    if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`the page shows ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
    if ((await q<string>('document.documentElement.outerHTML')).includes('SERVER-TEXT')) throw new Error('the provider\'s own text reached the page');
    if (kept !== undefined && await text(lastAssistant + ' [data-t="msg-text"]') !== kept) throw new Error(`the half answer was ${JSON.stringify(await text(lastAssistant + ' [data-t="msg-text"]'))}, want ${JSON.stringify(kept)}`);
    if (await count('[data-t="msg-stopped"]') !== 0) throw new Error('a failed answer says Stopped');
  }];
  const jsonErr = (status: number, type: string, headers: Record<string, string> = {}): FakeReply => jsonReply({ type: 'error', error: { type, message: 'SERVER-TEXT ' + type } }, status, headers);
  const STALL_ANSWER = (): void => fake.script('POST', '/api/chat', ollama([oText('Starting to wr'), oText('ite')], { stallAfter: 1 }));
  const startStalled = async (): Promise<void> => {
    await newConversation();
    await useProvider(saved.id);
    STALL_ANSWER();
    await send('Write a long answer');
    await waitFor('the first text', 8000, async () => ((await text(lastAssistant + ' [data-t="msg-text"]')) ?? '').startsWith('Starting'));
  };
  const clamp = (r: { id: string }[]): string => `${r.length} rows`;
  // A long answer in four scripts at once (Arabic and Hebrew, CJK, Thai, an emoji and a decomposed accent), no Markdown characters, no bidi controls (the sanitiser removes those).
  const LONG = Array.from({ length: 400 }, (_, i) => `سطر ${i} مرحبا بالعالم، هذا اختبار طويل. שורה ${i} שלום עולם, זו בדיקה ארוכה. 第${i}行：你好，世界。ทดสอบ ${i} 😀🚀 é`).join(' ');
  const USER_NON_ASCII = 'שלום, مرحبا — 你好 😀';

  // The claude-cli page states: the warning is shown (so ready() cannot be used), and Send is a real click (a gesture credit).
  const reloadWithoutTools = (): void => { void js('location.reload()').catch(() => undefined); };
  const waitCliPage = async (): Promise<void> => { await sleep(300); await waitFor('the page', 15_000, async () => host.isReady(ID) && (await q<boolean>(`document.querySelector('[data-t="composer"]')?.getAttribute('data-state') === 'ready' && !!document.querySelector('[data-t="picker"]')`)) === true); };
  const typeQuestion = async (message: string): Promise<void> => {
    const ok = await q<boolean>(`(() => { const i = document.querySelector('[data-t="input"]'); i.value = ${JSON.stringify(message)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    if (!ok) throw new Error('the message was not typed');
  };
  const realClickSend = async (): Promise<void> => {
    const rect = await q<{ x: number; y: number } | null>(`(() => { const b = document.querySelector('[data-t="send"]'); if (!b || b.disabled) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    if (rect === null) throw new Error('no enabled Send button');
    host.viewOf(ID)?.webContents.focus();
    await sleep(100);
    const at = { x: Math.round(rect.x), y: Math.round(rect.y) };
    host.inputIn(ID, { type: 'mouseMove', ...at });
    host.inputIn(ID, { type: 'mouseDown', ...at, button: 'left', clickCount: 1 });
    host.inputIn(ID, { type: 'mouseUp', ...at, button: 'left', clickCount: 1 });
  };

  const checks: [string, () => Promise<void>][] = [
    ['AC-T-answer', async () => {
      await ready();
      if (prompter.calls < 1) throw new Error('the plugin was not granted through the grant store');
      fake.script('POST', '/api/chat', ollama([oTool('appraise', { items: 'Tritanium 3' })]));
      fake.script('POST', '/v1/tool/appraise', toolReply('appraise', 'Total 5 ISK', { total: 5 }, ATTRIBUTION));
      fake.script('POST', '/api/chat', ollama([oText('The total '), oText('is 5 ISK.'), oDone()]));
      await send('What is Tritanium 3 worth?');
      await finished();
      if (await text(lastAssistant + ' [data-t="msg-text"]') !== ANSWER) throw new Error(`the final text was ${JSON.stringify(await text(lastAssistant + ' [data-t="msg-text"]'))}`);
      if (chatCalls() !== 2) throw new Error(`${chatCalls()} model requests (want 2: the tool call, then the answer)`);
      if (await text('[data-t="step-tool"]') !== 'appraise' || await text('[data-t="step-status"]') !== 'Done') throw new Error('the data tool step is not shown as done');
      if (await text('[data-t="cite-name"]') !== 'EVE Static Data Export (via Fuzzwork)' || await text('[data-t="cite-license"]') !== 'Fenris Creations game data under the EVE Developer License Agreement; converted by Fuzzwork Enterprises') throw new Error('the citation chip with the attribution name is missing');
    }],
    // Copy is a real click (mouse down and up into the view): the clipboard write must work inside the click. If it does not (execCommand blocked), stop: a design decision is needed.
    ['AC-T-copy', async () => {
      clipboard.writeText('before-copy');
      const rect = await q<{ x: number; y: number; w: number; h: number } | null>(`(() => { const b = document.querySelector('[data-t="msg-copy"]'); if (!b) return null; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; })()`);
      if (rect === null || rect.w === 0) throw new Error('no Copy button on the answer');
      host.viewOf(ID)?.webContents.focus();
      await sleep(100);
      const at = { x: Math.round(rect.x), y: Math.round(rect.y) };
      host.inputIn(ID, { type: 'mouseMove', ...at });
      host.inputIn(ID, { type: 'mouseDown', ...at, button: 'left', clickCount: 1 });
      host.inputIn(ID, { type: 'mouseUp', ...at, button: 'left', clickCount: 1 });
      try { await waitFor('the clipboard to change', 3000, async () => (await clipboard.readText()) !== 'before-copy'); }
      catch { throw new Error('Copy did not reach the system clipboard (execCommand blocked? ask the owner, D12)'); }
      if ((await clipboard.readText()) !== ANSWER) throw new Error('the clipboard holds other text than the answer');
      await waitFor('the Copied state', 3000, async () => (await q<string | null>(`document.querySelector('[data-t="msg-copy"]')?.getAttribute('data-state') ?? null`)) === 'copied');
    }],
    ['AC-T-html-inert', async () => {
      await newConversation();
      const evil = '<img src=x onerror="window.__pwn=1"> <script>window.__pwn=2</script> done';
      fake.script('POST', '/api/chat', ollama([oText(evil), oDone()]));
      await send('Say something');
      await finished();
      await sleep(300); // an onerror would have run by now
      if (await count('img') !== 0) throw new Error('an img element is in the page');
      if (await count('[data-t="msg-text"] script') !== 0) throw new Error('a script element is in the page');
      if (await q<unknown>('window.__pwn') !== undefined && await q<unknown>('window.__pwn') !== null) throw new Error('model text ran as code');
      if (!(await text(lastAssistant + ' [data-t="msg-text"]'))?.includes('<img src=x')) throw new Error('the markup is not shown as text');
    }],
    ['AC-T-stop', async () => {
      await newConversation();
      const since = fake.closedSockets();
      fake.script('POST', '/api/chat', ollama([oText('Starting to wr'), oText('ite')], { stallAfter: 1 }));
      await send('Write a long answer');
      await waitFor('the first text', 8000, async () => ((await text(lastAssistant + ' [data-t="msg-text"]')) ?? '').startsWith('Starting'));
      if (!(await click('[data-t="stop"]'))) throw new Error('no Stop button while the answer is written');
      await waitFor('Stopped', 3000, async () => (await text('[data-t="msg-stopped"]')) === 'Stopped');
      await waitFor('the upstream request to close', 3000, () => fake.closedSockets() > since);
    }],
    ['AC-T-quota', async () => {
      await newConversation();
      const asked = prompter.calls;
      fake.script('POST', '/api/chat', ollama([oTool('appraise', { items: 'x' })]));
      fake.script('POST', '/v1/tool/appraise', jsonReply({ error: { code: 'quota_exceeded', message: 'SERVER-TEXT' } }, 429, { 'retry-after': '45' }));
      fake.script('POST', '/api/chat', ollama([oText('I could not look that up.'), oDone()]));
      await send('Appraise x');
      await finished();
      const notice = await text('[data-t="notice"][data-notice="quota"]');
      if (notice === null || !notice.includes('Product A quota reached.')) throw new Error(`the quota notice was ${JSON.stringify(notice)}`);
      if (notice.includes('SERVER-TEXT')) throw new Error('server text reached the page');
      if (prompter.calls !== asked) throw new Error('a permission dialog was asked for');
      if (await count('[role="alertdialog"], [role="dialog"], dialog') !== 0) throw new Error('a dialog is in the page');
    }],
    ['AC-T-cap', async () => {
      await newConversation();
      if (usage.monthTokens(ID) <= 0) throw new Error('no tokens were recorded by the earlier answers');
      settings.setPolicy(ID, { providers: 'all', capTokens: 1 });
      const before = chatCalls();
      await send('One more question');
      await waitFor('the error', 8000, async () => (await count('[data-t="err"][data-code="cap_reached"]')) === 1);
      const msg = await text('[data-t="err-message"]');
      if (msg !== AI_MESSAGES.cap_reached) throw new Error(`the cap text was ${JSON.stringify(msg)}`);
      if (!(await text('[data-t="err-next"]'))?.startsWith('Raise the cap in Settings > AI')) throw new Error('the next-step line of cap_reached is missing');
      if (chatCalls() !== before) throw new Error('the model was asked although the cap was reached');
      settings.setPolicy(ID, ALLOWED);
    }],
    // Anthropic through the plugin and the real service: tool_use blocks in, tool_result blocks back, the key in x-api-key.
    ['AC-T-anthropic-tools', async () => {
      await newConversation();
      await useProvider(anthropicId);
      const from = fake.requests.length;
      fake.script('POST', '/v1/messages', { chunks: [an.start(), an.text('Let me look. '), an.toolUse(1, 'toolu_01ABC', 'appraise', { items: 'Tritanium 3' }), an.finish('tool_use')] });
      fake.script('POST', '/v1/tool/appraise', toolReply('appraise', 'Total 5 ISK', { total: 5 }, ATTRIBUTION));
      fake.script('POST', '/v1/messages', { chunks: [an.start(), an.text('The total '), an.text('is 5 ISK.'), an.finish('end_turn')] });
      await send('What is Tritanium 3 worth?');
      await finished();
      if (await text(lastAssistant + ' [data-t="msg-text"]') !== 'Let me look. The total is 5 ISK.') throw new Error(`the final text was ${JSON.stringify(await text(lastAssistant + ' [data-t="msg-text"]'))}`);
      if (await text('[data-t="step-tool"]') !== 'appraise' || await text('[data-t="step-status"]') !== 'Done') throw new Error('the data tool step is not shown as done');
      if (await text('[data-t="cite-name"]') !== 'EVE Static Data Export (via Fuzzwork)') throw new Error('the citation chip is missing');
      const sent = messagesTo('/v1/messages', from);
      if (sent.length !== 2) throw new Error(`${sent.length} Anthropic requests (want 2)`);
      if (sent.some(r => r.headers['x-api-key'] !== ANTHROPIC_KEY || r.headers['anthropic-version'] === undefined || r.headers.authorization !== undefined)) throw new Error('an Anthropic request lacks x-api-key or anthropic-version, or carries a Bearer');
      const tools = sent[0].body.tools;
      if (!Array.isArray(tools) || tools.length !== 1 || tools[0].name !== 'appraise' || tools[0].input_schema?.type !== 'object') throw new Error(`the first request's tools were ${JSON.stringify(tools)}`);
      const msgs = sent[1].body.messages as { role: string; content: unknown }[];
      const use = (msgs[1]?.content as { type: string; id?: string; name?: string; input?: unknown }[] | undefined)?.find(b => b.type === 'tool_use');
      const res = (msgs[2]?.content as { type: string; tool_use_id?: string; content?: string }[] | undefined)?.find(b => b.type === 'tool_result');
      if (msgs[1]?.role !== 'assistant' || use?.id !== 'toolu_01ABC' || use.name !== 'appraise' || JSON.stringify(use.input) !== JSON.stringify({ items: 'Tritanium 3' })) throw new Error(`the assistant turn was ${JSON.stringify(msgs[1])}`);
      if (msgs[2]?.role !== 'user' || res?.tool_use_id !== 'toolu_01ABC' || !String(res.content).includes('Total 5 ISK')) throw new Error(`the tool result turn was ${JSON.stringify(msgs[2])}`);
      if (!fake.requests.slice(from).some(r => r.path === '/v1/tool/appraise' && JSON.stringify(r.body).includes('Tritanium 3'))) throw new Error('Product A did not get the tool arguments');
    }],
    // OpenAI-compatible: tool_calls in the stream (id, name, arguments in fragments), then a tool message with the same id.
    ['AC-T-openai-tools', async () => {
      await newConversation();
      await useProvider(openaiId);
      const from = fake.requests.length;
      fake.script('POST', '/v1/chat/completions', { chunks: [oa.text('Checking. '), oa.toolCall(0, 'call_abc123', 'appraise', { items: 'Pyerite 9' }), oa.finish('tool_calls')] });
      fake.script('POST', '/v1/tool/appraise', toolReply('appraise', 'Total 9 ISK', { total: 9 }, ATTRIBUTION));
      fake.script('POST', '/v1/chat/completions', { chunks: [oa.text('It is '), oa.text('9 ISK.'), oa.finish('stop')] });
      await send('What is Pyerite 9 worth?');
      await finished();
      if (await text(lastAssistant + ' [data-t="msg-text"]') !== 'Checking. It is 9 ISK.') throw new Error(`the final text was ${JSON.stringify(await text(lastAssistant + ' [data-t="msg-text"]'))}`);
      if (await text('[data-t="step-tool"]') !== 'appraise' || await text('[data-t="step-status"]') !== 'Done') throw new Error('the data tool step is not shown as done');
      const sent = messagesTo('/v1/chat/completions', from);
      if (sent.length !== 2) throw new Error(`${sent.length} chat.completions requests (want 2)`);
      if (sent.some(r => r.headers.authorization !== `Bearer ${OPENAI_KEY}` || r.headers['x-api-key'] !== undefined)) throw new Error('a request lacks the Bearer key or carries x-api-key');
      const t0 = sent[0].body.tools;
      if (!Array.isArray(t0) || t0.length !== 1 || t0[0].type !== 'function' || t0[0].function?.name !== 'appraise') throw new Error(`the first request's tools were ${JSON.stringify(t0)}`);
      const msgs = sent[1].body.messages as { role: string; content: unknown; tool_calls?: { id: string; type: string; function: { name: string; arguments: string } }[]; tool_call_id?: string }[];
      const asst = msgs.find(m => m.role === 'assistant'), tool = msgs.find(m => m.role === 'tool');
      const tc = asst?.tool_calls?.[0];
      if (tc?.id !== 'call_abc123' || tc.type !== 'function' || tc.function.name !== 'appraise' || tc.function.arguments !== JSON.stringify({ items: 'Pyerite 9' })) throw new Error(`the assistant turn was ${JSON.stringify(asst)}`);
      if (tool?.tool_call_id !== 'call_abc123' || !String(tool.content).includes('Total 9 ISK')) throw new Error(`the tool turn was ${JSON.stringify(tool)}`);
    }],
    // Audit gap 2 end to end: Ollama's ids restart at call_1 in every answer. After two Ollama tool answers the conversation moves to Anthropic: its request must carry unique tool_use ids, each answered once.
    ['AC-T-ids-ollama-to-anthropic', async () => {
      await newConversation();
      await useProvider(saved.id);
      for (const [q1, a1] of [['First?', 'One.'], ['Second?', 'Two.']]) {
        fake.script('POST', '/api/chat', ollama([oTool('appraise', { items: q1 })]));
        fake.script('POST', '/v1/tool/appraise', toolReply('appraise', 'Total 1 ISK', { total: 1 }, ATTRIBUTION));
        fake.script('POST', '/api/chat', ollama([oText(a1), oDone()]));
        await send(q1);
        await waitFor('the answer', 15_000, async () => ((await text(`${lastAssistant}:last-of-type [data-t="msg-text"]`)) ?? '') === a1 || (await q<boolean>(`[...document.querySelectorAll('[data-t="msg-text"]')].some(e => e.textContent === ${JSON.stringify(a1)})`)) === true);
        await finished();
      }
      await useProvider(anthropicId);
      const from = fake.requests.length;
      fake.script('POST', '/v1/messages', { chunks: [an.start(), an.text('Three.'), an.finish('end_turn')] });
      await send('Third?');
      await finished();
      const sent = messagesTo('/v1/messages', from);
      if (sent.length !== 1) throw new Error(`${sent.length} Anthropic requests (want 1)`);
      const msgs = sent[0].body.messages as { role: string; content: unknown }[];
      const uses = msgs.flatMap(m => (Array.isArray(m.content) ? (m.content as { type: string; id: string }[]).filter(b => b.type === 'tool_use').map(b => b.id) : []));
      const results = msgs.flatMap(m => (Array.isArray(m.content) ? (m.content as { type: string; tool_use_id: string }[]).filter(b => b.type === 'tool_result').map(b => b.tool_use_id) : []));
      if (uses.length !== 2) throw new Error(`${uses.length} tool_use blocks in the history (want 2)`);
      if (new Set(uses).size !== uses.length) throw new Error(`duplicate tool_use ids: ${uses.join(',')}`);
      if (JSON.stringify(results) !== JSON.stringify(uses)) throw new Error(`the results ${results.join(',')} do not pair with the calls ${uses.join(',')}`);
    }],
    // Provider failures as the user sees them: the exact block on the page. The provider's own text (SERVER-TEXT) never reaches it.
    failsWith('AC-T-err-401', () => anthropicId, () => fake.script('POST', '/v1/messages', jsonErr(401, 'authentication_error')), REJECTED),
    failsWith('AC-T-err-429-busy', () => anthropicId, () => fake.script('POST', '/v1/messages', jsonErr(429, 'rate_limit_error', { 'retry-after': '30' })), BUSY),
    failsWith('AC-T-err-529-overloaded-status', () => anthropicId, () => fake.script('POST', '/v1/messages', jsonErr(529, 'overloaded_error')), PROVIDER_SIDE),
    failsWith('AC-T-err-503', () => openaiId, () => fake.script('POST', '/v1/chat/completions', { status: 503, headers: { 'content-type': 'text/plain' }, chunks: ['SERVER-TEXT unavailable'] }), PROVIDER_SIDE),
    failsWith('AC-T-err-stream-cut', () => anthropicId, () => fake.script('POST', '/v1/messages', { chunks: [an.start(), an.text('Half an ans')] }), UNREACHABLE, 'Half an ans'),
    // An "overloaded" error event inside the stream reads as the busy sentence, with the partial answer kept.
    failsWith('AC-T-err-stream-overloaded', () => anthropicId, () => fake.script('POST', '/v1/messages', { chunks: [an.start(), an.text('Partial '), an.error('overloaded_error', 'SERVER-TEXT')] }), BUSY, 'Partial '),
    failsWith('AC-T-err-malformed-stream', () => anthropicId, () => fake.script('POST', '/v1/messages', { chunks: [an.start(), 'event: content_block_delta\ndata: {not json SERVER-TEXT\n\n'] }), UNREACHABLE),
    failsWith('AC-T-err-ollama-down', () => downId, null, UNREACHABLE),
    // The plugin's page crashes with an answer open: the upstream request closes and the page comes back.
    ['AC-T-crash-closes', async () => {
      await startStalled();
      const since = fake.closedSockets();
      scriptTools();
      await host.crash(ID);
      await waitFor('the upstream request to close', 5000, async () => fake.closedSockets() > since && ai.openCount(ID) === 0);
      await ready();
    }],
    // The plugin's uninstall: first the real registry.remove and then the AI step (the service's forgetPlugin). Each alone closes an open upstream request.
    ['AC-T-forget-closes', async () => {
      await startStalled();
      const since = fake.closedSockets();
      ai.forgetPlugin(ID); // the uninstall's AI step: the policy and usage rows go, the open streams abort
      await waitFor('the upstream request to close', 3000, async () => fake.closedSockets() > since && ai.openCount(ID) === 0);
      settings.setPolicy(ID, ALLOWED);
      await reloadPage();
    }],
    ['AC-T-nonascii', async () => {
      await newConversation();
      await useProvider(saved.id);
      // The NDJSON goes out in 997-byte pieces: most cuts fall inside a multi-byte character.
      const whole = Buffer.from([...LONG.match(/[\s\S]{1,400}/g)!.map(oText), oDone()].join(''), 'utf8');
      let pieces: Buffer[] = [];
      for (let i = 0; i < whole.length; i += 997) pieces.push(whole.subarray(i, i + 997));
      const from = fake.requests.length;
      fake.script('POST', '/api/chat', { headers: NDJSON, chunks: pieces });
      await send(USER_NON_ASCII);
      await waitFor('the long answer', 15_000, async () => (await text(lastAssistant + ' [data-t="msg-text"]')) === LONG && (await count('[data-t="msg-writing"]')) === 0);
      await finished();
      const asked = messagesTo('/api/chat', from)[0]?.body?.messages as { role: string; content: string }[] | undefined;
      if (asked?.filter(m => m.role === 'user').at(-1)?.content !== USER_NON_ASCII) throw new Error('the user message did not reach the provider byte for byte');
      if (await text('[data-t="msg"][data-role="user"] [data-t="msg-text"]') !== USER_NON_ASCII) throw new Error('the user message is not shown byte for byte');
      if (await q<string | null>(`document.querySelector('${lastAssistant} [data-t="msg-text"]')?.getAttribute('dir') ?? null`) !== 'auto') throw new Error('the answer is not dir=auto');
      if (!JSON.stringify(await idb()).includes(JSON.stringify(LONG).slice(1, -1))) throw new Error('the stored conversation does not hold the answer');
      // After a reload the conversation opens from the IndexedDB with the same text.
      await reloadPage();
      await waitFor('the list', 5000, async () => (await count('[data-t="conv"]')) > 0);
      const title = await q<number>(`[...document.querySelectorAll('[data-t="conv"] .ac-conv-title')].findIndex(e => e.textContent.includes('שלום'))`);
      if (title < 0 || !(await click('[data-t="conv-open"]', title))) throw new Error('the conversation is not in the list');
      await waitFor('the opened answer', 5000, async () => (await text('[data-t="msg"][data-role="assistant"] [data-t="msg-text"]')) === LONG);
    }],
    // 200 conversations survive a reload: 199 rows are put into the store directly (the page's own writes are too slow for that many), two more are made through the UI, which is
    // what pushes the store over its cap of 200: the oldest row goes, the rest stay, newest first.
    ['AC-T-200-conversations', async () => {
      const have = await idb();
      const model = JSON.parse(JSON.stringify(have[0])) as Record<string, unknown> & { id: string; title: string; updatedAt: number; createdAt: number };
      const t0 = Math.min(...have.map(r => (r as unknown as { updatedAt: number }).updatedAt)) - 10_000_000;
      const seeds = Array.from({ length: 199 - have.length }, (_, i) => ({ ...model, id: `seed-${String(i).padStart(3, '0')}`, title: `Seed conversation ${i}`, createdAt: t0 + i, updatedAt: t0 + i }));
      await idbPut(seeds);
      if ((await idb()).length !== 199) throw new Error(`the store holds ${clamp(await idb())}, want 199 before the last two`);
      await reloadPage();
      for (const n of [1, 2]) {
        await newConversation();
        await useProvider(saved.id);
        fake.script('POST', '/api/chat', ollama([oText(`Answer ${n}.`), oDone()]));
        await send(`Cap question ${n}`);
        await finished();
      }
      await waitFor('the store at its cap', 5000, async () => (await idb()).length === 200);
      const ids = (await idb()).map(r => r.id);
      if (ids.includes('seed-000')) throw new Error('the oldest conversation was not dropped');
      if (!ids.includes('seed-001')) throw new Error('more than the oldest conversation was dropped');
      await reloadPage();
      await waitFor('200 rows', 8000, async () => (await count('[data-t="conv"]')) === 200);
      const titles = await q<string[]>(`[...document.querySelectorAll('[data-t="conv"] .ac-conv-title')].map(e => e.textContent)`);
      if (titles[0] !== 'Cap question 2' || titles[1] !== 'Cap question 1') throw new Error(`the list starts with ${JSON.stringify(titles.slice(0, 2))}`);
      if (titles.at(-1) !== 'Seed conversation 1') throw new Error(`the list ends with ${JSON.stringify(titles.at(-1))}`);
      if ((await text('[data-t="conv-count"]'))?.includes('200') !== true) throw new Error(`the count line reads ${JSON.stringify(await text('[data-t="conv-count"]'))}`);
    }],
    ['AC-T-key-header', async () => {
      const sent = fake.requests.filter(r => r.path === '/v1/tool/appraise' || r.path === '/v1/mcp');
      if (sent.length < 3 || !sent.every(r => r.headers['x-api-key'] === DATAKEY)) throw new Error('a Product A request did not carry X-API-Key with the stored key');
      const chats = fake.requests.filter(r => r.path === '/api/chat');
      if (chats.length < 4 || !chats.every(r => r.headers.authorization === `Bearer ${PROVIDER_KEY}`)) throw new Error('a provider request did not carry the stored key');
      const page = await q<string>('document.documentElement.outerHTML');
      const keys = await js<string[]>(`eveCyno.storage.keys()`);
      const stored = JSON.stringify(await Promise.all(keys.map(k => js<unknown>(`eveCyno.storage.get({ key: ${JSON.stringify(k)} })`))));
      const dump = JSON.stringify(await idb());
      if ((await idb()).length < 5) throw new Error('the IndexedDB holds fewer conversations than the run made');
      const log = runLogLines(path.join(app.getPath('userData'), 'logs'), runStart); // this run's lines only
      const raw = [...lines, ...printed].join('\n');
      for (const [where, hay] of [['the page', page], ['the plugin storage', stored], ['the IndexedDB', dump], ['the log file', log], ['the printed lines', raw]] as const) {
        for (const s of SENTINELS) if (hay.includes(s)) throw new Error(`a key leaked into ${where}`);
        if (hay.includes(fake.base) && where !== 'the printed lines') throw new Error(`an address leaked into ${where}`);
      }
      if (!log.includes('ai: plugin=')) throw new Error('the AI request lines are not in the log file (the scan would prove nothing)');
    }],
    ['AC-T-history', async () => {
      const before = await idb();
      scriptTools();
      void js('location.reload()').catch(() => undefined);
      await sleep(300);
      await ready();
      await waitFor('the list', 5000, async () => (await count('[data-t="conv"]')) === before.length);
      if (await count('[data-t="conv"]') !== before.length || before.length < 5) throw new Error(`the list shows ${await count('[data-t="conv"]')} conversations, the store holds ${before.length}`);
      const first = await text('[data-t="conv"] .ac-conv-title');
      await click('[data-t="conv-delete"]');
      await waitFor('the confirm', 3000, async () => (await count('[data-t="conv-delete-ok"]')) === 1);
      await click('[data-t="conv-delete-ok"]');
      await waitFor('the row to go', 5000, async () => (await count('[data-t="conv"]')) === before.length - 1 && (await idb()).length === before.length - 1);
      const titles = await q<string[]>(`[...document.querySelectorAll('[data-t="conv"] .ac-conv-title')].map(e => e.textContent)`);
      if (first === null || titles.length !== before.length - 1) throw new Error('the list does not show one conversation less');
      await click('[data-t="conv-clear"]');
      await waitFor('the confirm', 3000, async () => (await count('[data-t="conv-clear-ok"]')) === 1);
      await click('[data-t="conv-clear-ok"]');
      await waitFor('an empty store', 5000, async () => (await idb()).length === 0 && (await count('[data-t="conv"]')) === 0);
      if ((await count('[data-t="conv-empty"]')) !== 1) throw new Error('the empty list note is missing');
    }],
    // The Claude Code provider through the real plugin with the fake `claude`. Enabling is the call `ai.claudeCli.enable` makes (consent stored, path set);
    // the policy names the provider (by name only); the model reports tools (Claude Code runs them through MCP), so the page shows no "No EVE data" warning.
    ['AC-claude-cli-by-name', async () => {
      const f = writeFakeClaude('stream');
      try {
        if (!settings.enableClaudeCli(f.file, Date.now()).ok) throw new Error('enableClaudeCli was refused');
        const tryStart = (plugin: string, id: string): Promise<AiEvent[]> => new Promise(resolve => {
          const ev: AiEvent[] = [], timer = setTimeout(() => resolve(ev), 5000);
          ai.start(plugin, { id, provider: 'claude-cli', messages: [{ role: 'user', content: 'hi' }] }, e => { ev.push(e); if (e.type === 'end') { clearTimeout(timer); resolve(ev); } });
        });
        for (const which of ['all', 'default'] as const) {
          const plugin = `other.${which}`;
          settings.setPolicy(plugin, { providers: which, capTokens: null });
          if (ai.providersFor(plugin).some(p => p.id === 'claude-cli')) throw new Error(`policy ${which} lists claude-cli`);
          const ev = await tryStart(plugin, `by-name-${which}`);
          const err = ev.find(e => e.type === 'error');
          if (err?.type !== 'error' || err.code !== 'no_provider' || ev.some(e => e.type === 'text')) throw new Error(`policy ${which}: ${JSON.stringify(ev.map(e => e.type))}`);
        }
        if (f.calls().some(c => c.includes('--output-format'))) throw new Error('a claude turn started for a plugin without the policy');
        if (!ai.providersFor(ID).every(p => p.id !== 'claude-cli')) throw new Error('the aichat plugin on policy all can see claude-cli');
      } finally { f.remove(); }
    }],
    // A page that calls ai.chat on its own (no click, key press or other gesture in the last second) gets no Claude Code turn: the loop of a hidden page.
    ['AC-claude-cli-no-gesture', async () => {
      const f = writeFakeClaude('stream');
      try {
        if (!settings.enableClaudeCli(f.file, Date.now()).ok) throw new Error('enableClaudeCli was refused');
        settings.setPolicy(ID, { providers: 'claude-cli', capTokens: null });
        await sleep(1200); // any credit from the earlier clicks has expired
        const seen = await js<{ code: string | null; message: string | null; end: string | null }>(`new Promise(res => {
          const out = { code: null, message: null, end: null };
          eveCyno.ai.onEvent(e => { if (e.id !== 'loop-1') return; if (e.type === 'error') { out.code = e.code; out.message = e.message; } if (e.type === 'end') { out.end = e.reason; res(out); } });
          eveCyno.ai.chat({ id: 'loop-1', provider: 'claude-cli', messages: [{ role: 'user', content: 'loop' }] }).catch(() => res(out));
          setTimeout(() => res(out), 8000);
        })`);
        if (seen.code !== 'provider_rejected' || seen.end !== 'error' || !(seen.message ?? '').includes('Press Send again')) throw new Error(`the loop call got ${JSON.stringify(seen)}`);
        if (f.argv() !== null || f.calls().length !== 0) throw new Error('claude was started by a call without a gesture');
      } finally { f.remove(); settings.setPolicy(ID, ALLOWED); settings.disableClaudeCli(); await reloadPage(); } // the page's own event handler was replaced by the probe above
    }],
    ['AC-claude-cli-chat', async () => {
      if (process.platform === 'win32') { console.log('SKIPPED AC-claude-cli-chat: the fake claude is a sh shim (Linux and macOS only)'); return; }
      const f = writeFakeClaude('tools');
      const before = fake.requests.length, wk0 = usage.week(ID);
      try {
        if (!settings.enableClaudeCli(f.file, Date.now()).ok) throw new Error('enableClaudeCli was refused');
        settings.setPolicy(ID, { providers: 'claude-cli', capTokens: null });
        // reloadPage() waits for the absence of the warning, which is what this mode shows: wait for the composer only.
        scriptTools();
        void js('location.reload()').catch(() => undefined);
        await sleep(300);
        await waitFor('the page', 15_000, async () => host.isReady(ID) && (await q<boolean>(`document.querySelector('[data-t="composer"]')?.getAttribute('data-state') === 'ready' && !!document.querySelector('[data-t="picker"]')`)) === true);
        await newConversation();
        // useProvider() waits for the absence of the warning too; the policy names one provider, so the picker holds it.
        if ((await q<string | null>(`document.querySelector('[data-t="pick-provider"]')?.value ?? null`)) !== 'claude-cli') throw new Error('the picker does not hold claude-cli');
        // The model reports tools, so the page shows no "No EVE data" warning and sends no tool list (Claude Code uses MCP).
        if ((await count('[data-t="no-data-warning"]')) !== 0) throw new Error('the no-data warning is shown for a provider with tools');
        const ok = await q<boolean>(`(() => { const i = document.querySelector('[data-t="input"]'); i.value = 'What is Tritanium?'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
        if (!ok) throw new Error('the message was not typed');
        // Guard 6: a claude-cli turn spends a user-gesture credit, so Send is a real click (mouse down and up into the view), not element.click().
        const rect = await q<{ x: number; y: number } | null>(`(() => { const b = document.querySelector('[data-t="send"]'); if (!b || b.disabled) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
        if (rect === null) throw new Error('no enabled Send button');
        host.viewOf(ID)?.webContents.focus();
        await sleep(100);
        const at = { x: Math.round(rect.x), y: Math.round(rect.y) };
        host.inputIn(ID, { type: 'mouseMove', ...at });
        host.inputIn(ID, { type: 'mouseDown', ...at, button: 'left', clickCount: 1 });
        host.inputIn(ID, { type: 'mouseUp', ...at, button: 'left', clickCount: 1 });
        await finished();
        const answer = (await text(lastAssistant + ' [data-t="msg-text"]')) ?? '';
        // Since plugin API 1.26.0 the call of the EVE tool is a done step with its name (no citation chip), the answer has no "Used tool" text and no blank line first
        if (!answer.startsWith('Let me check.') || !answer.includes('Jita is high sec.') || answer.includes('Used tool') || !answer.includes('Sources: EVE SDE')) throw new Error(`the answer was ${JSON.stringify(answer)}`);
        const steps = await q<{ tool: string; status: string; state: string | null; cites: number }[]>(`[...document.querySelectorAll('${lastAssistant} [data-t="step"]')].map(s => ({ tool: s.querySelector('[data-t="step-tool"]')?.textContent ?? '', status: s.querySelector('[data-t="step-status"]')?.textContent ?? '', state: s.getAttribute('data-state'), cites: s.querySelectorAll('[data-t="cite"]').length }))`);
        if (JSON.stringify(steps) !== JSON.stringify([{ tool: 'get_system', status: 'Done', state: 'ok', cites: 0 }])) throw new Error(`the steps were ${JSON.stringify(steps)}`);
        if (await count('[data-t="err"]') !== 0) throw new Error('an error block is shown');
        const argv = f.argv();
        if (argv === null) throw new Error('the fake claude was not started');
        const ti = argv.indexOf('--tools');
        if (ti < 0 || argv[ti + 1] !== '' || !argv.includes('--no-session-persistence') || !argv.includes('--strict-mcp-config')) throw new Error('the argv does not switch built-in tools off');
        const ai2 = argv.indexOf('--allowedTools');
        if (ai2 < 0 || argv[ai2 + 1] !== 'mcp__eve-cyno__*' || !argv.includes('--mcp-config')) throw new Error('the argv does not allow the EVE MCP server');
        if (argv.some(a => /appraise|SENTINEL|sk-/i.test(a))) throw new Error('an EVE tool name or a key is in the argv');
        if (!(f.stdin() ?? '').includes('What is Tritanium?')) throw new Error('the question did not reach stdin');
        if (/appraise|SENTINEL/.test((f.stdin() ?? '') + (f.sysFile()?.content ?? ''))) throw new Error('an EVE tool or a key reached the model');
        if (fake.requests.slice(before).some(r => r.path.startsWith('/v1/tool/'))) throw new Error('a Product A tool was called');
        // The week's row sums the earlier checks' answers too: the Claude Code turn is the difference (12 + 34 tokens from the fake's result, no price, marked estimated and cli).
        const wk = usage.week(ID);
        if (wk0.cli || !wk.cli || !wk.estimated || wk.requests !== wk0.requests + 1 || wk.inputTokens !== wk0.inputTokens + 12 || wk.outputTokens !== wk0.outputTokens + 34 || wk.unpriced !== wk0.unpriced + 1) throw new Error(`the usage row went from ${JSON.stringify(wk0)} to ${JSON.stringify(wk)}`);
      } finally {
        f.remove();
        settings.setPolicy(ID, ALLOWED);
        settings.disableClaudeCli();
        await reloadPage();
      }
    }],
    // The data API hangs (its tools() list failed earlier, and every later fetch stalls): Send on claude-cli must not wait for it, or the 1 s gesture credit is gone before ai.chat opens.
    ['AC-claude-cli-slow-data-api', async () => {
      if (process.platform === 'win32') { console.log('SKIPPED AC-claude-cli-slow-data-api: the fake claude is a sh shim (Linux and macOS only)'); return; }
      const f = writeFakeClaude('stream');
      try {
        if (!settings.enableClaudeCli(f.file, Date.now()).ok) throw new Error('enableClaudeCli was refused');
        settings.setPolicy(ID, { providers: 'claude-cli', capTokens: null });
        fake.clear('POST', '/v1/mcp'); // the page's tools() now fails at once (nothing scripted): tools stay null
        (dataApi as unknown as { cache: unknown }).cache = null; // the broker's cached list would hide the failure
        reloadWithoutTools();
        await waitCliPage();
        for (let i = 0; i < 6; i++) fake.script('POST', '/v1/mcp', { chunks: [], stallAfter: 0 }); // from here every tools() fetch hangs
        await newConversation();
        await typeQuestion('Does the slow data API block me?');
        await realClickSend();
        await finished();
        const got = await text(lastAssistant + ' [data-t="msg-text"]');
        if (got !== 'Hello' || (await count('[data-t="err"]')) !== 0) throw new Error(`the answer was ${JSON.stringify(got)}, error blocks ${await count('[data-t="err"]')}`);
        if (f.argv() === null) throw new Error('claude was not started');
      } finally { f.remove(); fake.clear('POST', '/v1/mcp'); settings.setPolicy(ID, ALLOWED); settings.disableClaudeCli(); await reloadPage(); }
    }],
    // a tool step that joins the list plays ac-rise-1 for 120 ms, once; under the emulated system setting to reduce, --ac-motion is 0 (the fade stays).
    // Driven through the host level (ThemeInfo.motion, which wins over prefers-reduced-motion); the page root must show it as data-motion before the probe.
    ['AC-mo-step', async () => {
      const wc = host.viewOf(ID)?.webContents;
      if (wc === undefined) throw new Error('no plugin view');
      type Joined = { a: { name: string; dur: number }[]; motion: string };
      const play = async (reduce: boolean): Promise<{ joined: Joined[]; drawn: string[] }> => {
        setPluginLevel(host, () => AC_THEME, reduce ? 'reduced' : 'full');
        const want = reduce ? 'reduced' : 'full';
        await waitFor(`the page takes the ${want} level`, 5_000, async () => (await q<string | null>(`document.getElementById('ac-root')?.getAttribute('data-motion') ?? null`)) === want);
        await newConversation();
        await useProvider(saved.id);
        await q<boolean>(`(() => { window.__acObs?.disconnect(); window.__acSteps = []; const obs = new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) for (const li of (n.classList.contains('ac-step') ? [n] : n.querySelectorAll('.ac-step'))) {
          window.__acSteps.push({ a: li.getAnimations().map(x => ({ name: x.animationName, dur: x.effect.getTiming().duration })), motion: getComputedStyle(li.closest('.ac-root')).getPropertyValue('--ac-motion').trim() }); } }); window.__acObs = obs; obs.observe(document.body, { childList: true, subtree: true }); return true; })()`);
        fake.script('POST', '/api/chat', ollama([oTool('appraise', { items: 'Tritanium 3' })]));
        fake.script('POST', '/v1/tool/appraise', toolReply('appraise', 'Total 5 ISK', { total: 5 }, ATTRIBUTION));
        fake.script('POST', '/api/chat', ollama([oText('The total '), oText('is 5 ISK.'), oDone()]));
        await send('What is Tritanium 3 worth?');
        await finished();
        await sleep(100);
        return { joined: await q<Joined[]>('window.__acSteps'), drawn: await q<string[]>(`[...document.querySelectorAll('[data-t="step-tool"]')].map(e => e.textContent)`) };
      };
      const verdict = (r: { joined: Joined[]; drawn: string[] }, motion: string): string | null => {
        if (r.drawn.length !== 1 || r.joined.length !== r.drawn.length) return `${r.drawn.length} steps drawn, ${r.joined.length} nodes joined (each step joins once, replay none): ${JSON.stringify(r)}`;
        if (!r.joined[0].a.some(x => x.name === 'ac-rise-1' && x.dur === 120) || r.joined[0].motion !== motion) return `the step did not play ac-rise-1 for 120 ms with --ac-motion ${motion}: ${JSON.stringify(r)}`;
        return null;
      };
      try {
        const bad = verdict(await play(false), '1') ?? verdict(await play(true), '0');
        if (bad !== null) throw new Error(bad);
      } finally { setPluginLevel(host, () => AC_THEME, null); }
    }],
    // The last step of the uninstall's first half (loader.remove: stop and unregister): an open answer's upstream request closes.
    ['AC-T-uninstall-closes', async () => {
      await newConversation();
      await useProvider(saved.id);
      STALL_ANSWER();
      await send('Write a long answer');
      await waitFor('the first text', 8000, async () => ((await text(lastAssistant + ' [data-t="msg-text"]')) ?? '').startsWith('Starting'));
      const since = fake.closedSockets();
      await host.registry.remove(ID);
      await waitFor('the upstream request to close', 3000, async () => fake.closedSockets() > since && ai.openCount(ID) === 0);
    }],
    // Quit: abortEverything leaves no child (the `ignore-term` fake survives SIGTERM, so only the synchronous kill ends it). Last: the service refuses new streams afterwards.
    ['AC-claude-cli-quit', async () => {
      if (process.platform === 'win32') { console.log('SKIPPED AC-claude-cli-quit: the fake claude is a sh shim (Linux and macOS only)'); return; }
      const f = writeFakeClaude('ignore-term');
      try {
        if (!settings.enableClaudeCli(f.file, Date.now()).ok) throw new Error('enableClaudeCli was refused');
        settings.setPolicy('quit.plug', { providers: 'claude-cli', capTokens: null });
        const ev: AiEvent[] = [];
        ai.start('quit.plug', { id: 'quit-1', provider: 'claude-cli', messages: [{ role: 'user', content: 'hi' }] }, e => ev.push(e));
        await waitFor('the child', 8000, async () => f.pids().length === 1 && ev.some(e => e.type === 'text'));
        const pid = f.pids()[0];
        const alive = (): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
        if (!alive()) throw new Error('the child was not running');
        ai.abortEverything();
        await waitFor('the child to be gone', 3000, () => !alive());
        await waitFor('the stream to end', 3000, () => ev.some(e => e.type === 'end'));
      } finally { f.remove(); }
    }],
  ];
  for (const [name, run] of checks) {
    try { await run(); console.log(`PASS ${name}`); }
    catch (e) { await fake.close(); return done(false, `${name}: ${String((e as Error)?.message ?? e).split(out).join('<tmp>')}`); }
  }
  await fake.close();
  done(true);
}
