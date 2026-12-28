// --test=ai: the `ai` and `dataapi` namespaces (API 1.4.0) end to end, headless: a fixture plugin (dev.evecyno.test.ai, `permissions.ai` and the data API
// origin in `permissions.network`), the real AiService and DataApiBroker, and a fake provider / Product A server on 127.0.0.1 (fakeai.ts; nothing leaves this machine). The settings are seeded through the real store and the key
// (the sentinel below) lives in a stand-in for the vault, so the only way the page could ever see it is a leak (the data key likewise). Checks run in order and the
// first failure ends the run: `TEST_FAIL <check>: <why>`. No key, address or provider text is printed.
import fs from 'node:fs';
import path from 'node:path';
import { app, BaseWindow } from 'electron';
import type { Cynod } from './cynod';
import { PluginHost } from './plugins';
import { sharedPlugin } from './paths';
import { AiService } from './ai/service';
import { AiSettingsStore } from './ai/settings';
import { UsageStore } from './ai/usage';
import { VaultSecrets } from './ai/secrets';
import { DataApiBroker } from './ai/dataapi';
import { jsonReply, mcpToolsReply, startFakeAi, toolReply } from './fakeai';
import { allowAll, copyPlugin, done, mkTemp } from './testmodes';
import { runLogLines } from './testmode-helpers';
import { Cynod as RealCynod } from './cynod';
import { cynodBin } from './paths';
import { appId } from './desktopentry';
import { waitVaultUsable } from './vaultwait';
import { HostUiServer, type IpcEvt } from './hostui/server';
import { registerAiUi } from './hostui/settings-ai';
import { emptyGranted } from './grants';
import type { ManifestV1 } from './manifest';
import type { HostReply, WindowId } from '../shared/hostui';
import type { AiChatRequest, AiEvent } from '@eve-cyno/plugin-api';

const ID = 'dev.evecyno.test.ai';
const SENTINEL = 'sk-ant-SENTINEL-0123456789';
const DATAKEY = 'pa-key-SENTINEL-9876543210';
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

// The Anthropic wire, as much of it as the checks need.
const sse = (type: string, data: Record<string, unknown>): string => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
const wStart = (input: number): string => sse('message_start', { message: { usage: { input_tokens: input, output_tokens: 1 } } });
const wText = (t: string): string => sse('content_block_delta', { index: 0, delta: { type: 'text_delta', text: t } });
const wFinish = (out: number): string => sse('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: out } }) + sse('message_stop', {});
const STALL = { chunks: [wStart(5), wText('Hel'), wText('lo')], stallAfter: 2 }; // headers, one delta, then silence

async function waitFor(what: string, ms: number, ok: () => boolean | Promise<boolean>): Promise<number> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await ok()) return Date.now() - t0; await sleep(20); }
  throw new Error(`${what} did not happen within ${ms} ms`);
}

export async function runAiTest(cynod: Cynod) {
  const runStart = new Date().toISOString(); // before this run logs anything: the log-file checks scan only the lines from here on
  setTimeout(() => done(false, 'timeout'), 120_000); // armed first: nothing below may hang the run
  // Everything this process prints, and every line the AI service logs, before the log file's own redaction sees it.
  const printed: string[] = [], aiLines: string[] = [];
  for (const k of ['log', 'warn', 'error', 'info'] as const) {
    const orig = console[k].bind(console);
    console[k] = (...a: unknown[]) => { printed.push(a.map(String).join(' ')); orig(...a); };
  }
  const out = mkTemp('evecyno-ai-');
  const fake = await startFakeAi();
  // What an earlier step of the shared profile left: a line 1 s before this run that holds the provider address. The scan must ignore it.
  const seedDir = path.join(app.getPath('userData'), 'logs');
  fs.mkdirSync(seedDir, { recursive: true });
  fs.appendFileSync(path.join(seedDir, 'eve-cyno.log'), `${new Date(Date.parse(runStart) - 1000).toISOString()} test-seed: ${fake.base}/f.html (an earlier step's line)\n`);
  const settings = new AiSettingsStore(path.join(out, 'ai', 'settings.json'));
  const saved = await settings.saveProvider({ kind: 'anthropic', name: 'Fake provider', baseUrl: fake.base, models: [{ id: 'm-1', tools: true, maxContext: 1000 }], defaultModel: 'm-1', trusted: false, keyed: true });
  if (!saved.ok) return done(false, `the provider was not saved (${saved.reason})`);
  settings.setHasKey(saved.id, true);
  settings.setDefault(saved.id);
  settings.setPolicy(ID, { providers: 'default', capTokens: null });
  settings.setDataKeySet(true);
  const usage = new UsageStore(path.join(out, 'ai', 'usage.json'));
  // The vault stand-in: two secrets, the sentinels; any other call is not scripted.
  const vault = { async call<T>(method: string, params?: unknown): Promise<T> {
    const p = params as { ns?: string; id?: string } | null;
    if (method === 'vault.secretGet' && p?.ns === 'ai' && p.id === saved.id) return { value: SENTINEL } as T;
    if (method === 'vault.secretGet' && p?.ns === 'producta' && p.id === 'default') return { value: DATAKEY } as T;
    throw Object.assign(new Error('unscripted'), { code: 'unsupported' });
  } };
  const ai = new AiService({ settings, usage, secrets: new VaultSecrets(vault), log: l => { aiLines.push(l); console.log(l); }, notify: id => console.log(`ai: cap-warning plugin=${id}`), builtIn: () => true }); // This mode's plugins stand in for bundled ones
  const dataLines: string[] = [];
  const dataApi = new DataApiBroker({ base: fake.base, secrets: new VaultSecrets(vault), settings, log: l => { dataLines.push(l); console.log(l); } });

  const reports: Record<string, string> = {};
  const win = new BaseWindow({ width: 400, height: 300, title: 'EVE-Cyno ai' });
  const host = new PluginHost(win, cynod, (_id, r) => { Object.assign(reports, r); }, { prompter: allowAll(), ai, dataApi });
  const dir = copyPlugin(sharedPlugin(ID), ID);
  if ((await host.open(dir, { x: 0, y: 0, width: 400, height: 300 })) === null) { await fake.close(); return done(false, 'fixture plugin did not load'); }

  // Runs `expr` in the page; a rejected API call comes back as `ERR <code>` text (the fixture's own helpers do the same).
  const call = (expr: string): Promise<unknown> => host.evalIn(ID, `(async () => { try { return await (${expr}); } catch (e) { return 'ERR ' + (e && e.code); } })()`);
  const ready = (): Promise<number> => waitFor('the page ready', 15_000, async () => host.isReady(ID) && (await call(`typeof window.runStream === 'function'`).catch(() => false)) === true);
  const events = async (id: string): Promise<string> => String(await call(`window.events(${JSON.stringify(id)})`));
  const msgs = `[{ role: 'user', content: 'hello' }]`;
  const gone = (what: string, since: number): Promise<number> => waitFor(what, 1000, () => fake.closedSockets() > since && ai.openCount(ID) === 0);

  const checks: [string, () => Promise<void>][] = [
    ['AI-T-stream', async () => {
      await ready();
      const shape = await call('window.shape()') as { ai: string; keys: string; characters: string; esi: string };
      if (shape.ai !== 'object' || shape.keys !== 'abort,chat,limits,onEvent,providers' || shape.characters !== 'undefined' || shape.esi !== 'undefined') throw new Error(`namespace shape ${JSON.stringify(shape)}`);
      const caps = await call('eveCyno.host.capabilities()') as { features?: Record<string, boolean> };
      if (caps?.features?.ai !== true) throw new Error('features.ai is not true');
      fake.script('POST', '/v1/messages', { chunks: [wStart(12), wText('Hel'), wText('lo'), wFinish(34)] });
      const r = await call(`window.runStream('s1')`);
      if (r !== true) throw new Error(`runStream gave ${String(r)}`);
      if (reports.providers !== `${saved.id}:true:1`) throw new Error(`providers reported ${String(reports.providers)}`);
      if (reports.stream !== 'text=Hello;end=stop') throw new Error(`stream reported ${String(reports.stream)}`);
      const sent = fake.requests.filter(q => q.method === 'POST' && q.path === '/v1/messages');
      if (sent.length !== 1 || sent[0].headers['x-api-key'] !== SENTINEL) throw new Error('the host did not send the stored key upstream');
      const seen = JSON.stringify([await call('window.__ev'), await call('window.providers()'), reports]);
      if (seen.includes(SENTINEL) || seen.includes('sk-ant') || seen.includes('127.0.0.1') || /baseUrl|https?:\/\//.test(seen)) throw new Error('the page saw a key or an address');
      if (usage.month(ID).requests !== 1 || ai.openCount(ID) !== 0) throw new Error('usage or open streams after the stream');
    }],
    ['AI-T-abort', async () => {
      fake.script('POST', '/v1/messages', STALL);
      const started = await call(`window.chat({ id: 'a1', messages: ${msgs} })`);
      if (started !== true) throw new Error(`chat gave ${String(started)}`);
      await waitFor('the first delta in the page', 5000, async () => (await events('a1')) === 'text');
      const since = fake.closedSockets();
      if ((await call(`window.abort('a1')`)) !== true) throw new Error('abort of an open stream was not true');
      await waitFor('end aborted in the page', 2000, async () => (await events('a1')) === 'text,end:aborted');
      await gone('the upstream request closed', since);
      if ((await call(`window.abort('a1')`)) !== false) throw new Error('abort of a closed stream was not false');
      if ((await call(`window.abort('never-opened')`)) !== false) throw new Error('abort of an unknown id was not false');
      if ((await call(`window.chat({ id: 'bad id', messages: ${msgs} })`)) !== 'ERR bad_params') throw new Error('a bad id was not bad_params');
    }],
    // The plugin is reloaded (registry.reload: stop, then start) with a stream open: the upstream request is closed within 1 s.
    ['AI-T-reload-closes', async () => {
      fake.script('POST', '/v1/messages', STALL);
      if ((await call(`window.chat({ id: 'rl1', messages: ${msgs} })`)) !== true) throw new Error('chat was not accepted');
      await waitFor('the first delta in the page', 5000, async () => (await events('rl1')) === 'text');
      const since = fake.closedSockets();
      const t0 = Date.now();
      await host.registry.reload(ID);
      await gone('the upstream request closed by the reload', since);
      console.log(`INFO AI-T-reload-closes closed ${Date.now() - t0} ms after the reload started`);
      await ready();
    }],
    // A page reload (a new document in the same plugin) with a stream open: the old page's stream does not run on.
    ['AI-T-page-reload-closes', async () => {
      fake.script('POST', '/v1/messages', STALL);
      if ((await call(`window.chat({ id: 'pr1', messages: ${msgs} })`)) !== true) throw new Error('chat was not accepted');
      await waitFor('the first delta in the page', 5000, async () => (await events('pr1')) === 'text');
      const since = fake.closedSockets();
      void host.evalIn(ID, 'location.reload()').catch(() => undefined);
      await gone('the upstream request closed by the page reload', since);
      await sleep(300); // the new document must come up (a stale ready flag would pass the first poll)
      await ready();
      fake.script('POST', '/v1/messages', { chunks: [wStart(3), wText('ok'), wFinish(4)] });
      if ((await call(`window.runStream('after-reload')`)) !== true || reports.stream !== 'text=ok;end=stop') throw new Error(`a stream after the reload gave ${String(reports.stream)}`);
    }],
    // The data API: the page lists the tools and calls one; the host adds the data key, the page never holds it.
    ['DA-T-call', async () => {
      await ready();
      const shape = await call('window.dataShape()') as { type: string; keys: string };
      if (shape.type !== 'object' || shape.keys !== 'call,dataset,status,tools') throw new Error(`dataapi shape ${JSON.stringify(shape)}`);
      const caps = await call('eveCyno.host.capabilities()') as { features?: Record<string, boolean> };
      if (caps?.features?.dataapi !== true) throw new Error('features.dataapi is not true');
      fake.script('POST', '/v1/mcp', mcpToolsReply([{ name: 'appraise', description: 'Appraise items', inputSchema: { type: 'object' } }]));
      const tools = await call('window.dataTools()') as { name?: string }[] | string;
      if (!Array.isArray(tools) || tools.length !== 1 || tools[0].name !== 'appraise') throw new Error(`tools gave ${JSON.stringify(tools)}`);
      const attribution = [{ name: 'EVE Static Data Export (via Fuzzwork)', url: 'https://www.fuzzwork.co.uk/dump/', license: 'Fenris Creations game data under the EVE Developer License Agreement; converted by Fuzzwork Enterprises' }];
      fake.script('POST', '/v1/tool/appraise', toolReply('appraise', 'Total 5 ISK', { total: 5 }, attribution));
      const res = await call(`window.dataCall('appraise', { items: 'Tritanium 3' })`) as { ok?: boolean; text?: string; data?: unknown; attribution?: unknown[] };
      if (res?.ok !== true || res.text !== 'Total 5 ISK' || JSON.stringify(res.data) !== '{"total":5}' || JSON.stringify(res.attribution) !== JSON.stringify(attribution)) throw new Error(`call gave ${JSON.stringify(res)}`);
      const sent = fake.requests.filter(q => q.path === '/v1/tool/appraise');
      if (sent.length !== 1 || sent[0].headers['x-api-key'] !== DATAKEY || JSON.stringify(sent[0].body) !== '{"items":"Tritanium 3"}') throw new Error('the host did not send the stored data key and the arguments upstream');
      const tl = fake.requests.filter(q => q.path === '/v1/mcp');
      if (tl.length !== 1 || tl[0].headers['x-api-key'] !== DATAKEY) throw new Error('the tool list request was not one request with the stored data key');
      if (JSON.stringify(await call('window.dataStatus()')) !== '{"keyed":true}') throw new Error('status was not keyed');
      if ((await call(`window.dataCall('../x', {})`)) !== 'ERR bad_params') throw new Error('a bad tool name was not bad_params');
      const seen = JSON.stringify([tools, res, await call('window.dataTools()')]);
      if (seen.includes(DATAKEY) || seen.includes('pa-key') || seen.includes('127.0.0.1')) throw new Error('the page saw a key or an address');
    }],
    ['DA-T-quota', async () => {
      fake.script('POST', '/v1/tool/appraise', jsonReply({ error: { code: 'quota_exceeded', message: 'SERVER-TEXT' } }, 429, { 'retry-after': '45' }));
      const res = await call(`window.dataCall('appraise', { items: 'x' })`) as { ok?: boolean; reason?: string; message?: string; retryAfterSec?: number };
      if (res?.ok !== false || res.reason !== 'quota' || res.retryAfterSec !== 45 || !String(res.message).startsWith('Product A quota reached') || String(res.message).includes('SERVER-TEXT')) throw new Error(`quota gave ${JSON.stringify(res)}`);
    }],
    // The plugin is stopped (no new document follows to end the stream some other way): the stalled stream's upstream request is closed.
    ['AI-T-stop-closes', async () => {
      fake.script('POST', '/v1/messages', STALL);
      if ((await call(`window.chat({ id: 'st1', messages: ${msgs} })`)) !== true) throw new Error('chat was not accepted');
      await waitFor('the first delta in the page', 5000, async () => (await events('st1')) === 'text');
      const since = fake.closedSockets();
      host.unload(ID);
      await gone('the upstream request closed by the stop', since);
    }],
    ['AI-T-no-key-in-log', async () => {
      const lines = aiLines.filter(l => l.startsWith('ai: plugin='));
      if (lines.length < 5) throw new Error(`${lines.length} request lines logged (want at least 5)`);
      const raw = [...aiLines, ...printed].join('\n');
      if (raw.includes(SENTINEL) || raw.includes('sk-ant')) throw new Error('a key reached a log line or the console');
      const text = runLogLines(path.join(app.getPath('userData'), 'logs'), runStart); // this run's lines only
      if (!text.includes('ai: plugin=')) throw new Error('the AI request lines are not in the log file');
      if (text.includes(SENTINEL) || text.includes('sk-ant')) throw new Error('the log file holds a key');
      if (text.includes(fake.base)) throw new Error('the log file holds the provider address');
    }],
    ['DA-T-no-key-in-log', async () => {
      const lines = dataLines.filter(l => l.startsWith('dataapi: plugin='));
      if (lines.length < 3 || !lines.every(l => /^dataapi: plugin=\S+ tool=\S+ status=\S+ ms=\d+$/.test(l))) throw new Error(`${lines.length} data API lines, or one is not in the exact shape`);
      const raw = [...dataLines, ...printed].join('\n');
      if (raw.includes(DATAKEY) || raw.includes('Tritanium')) throw new Error('the data key or an argument reached a log line or the console');
      const text = runLogLines(path.join(app.getPath('userData'), 'logs'), runStart); // this run's lines only
      if (!text.includes('dataapi: plugin=')) throw new Error('the data API lines are not in the log file');
      if (text.includes(DATAKEY) || text.includes('Tritanium')) throw new Error('the log file holds the data key or an argument');
    }],
  ];
  for (const [name, run] of checks) {
    try { await run(); console.log(`PASS ${name}`); }
    catch (e) { await fake.close(); return done(false, `${name}: ${String((e as Error)?.message ?? e).split(out).join('<tmp>')}`); }
  }
  await fake.close();
  done(true);
}

// --test=ai-vault (AI-T-real-vault): the key path with nothing replaced. The real cynod (a second sidecar of this test build, on a throwaway data dir and with
// EVECYNO_TEST_SECRETS_FILE, so no OS keychain is touched) holds the key; it goes in through the Settings > AI host handler (ai.provider.save), one chat request
// goes to the fake provider through the real AiService, and the provider must have received exactly that key. Removing the provider through the handler must
// leave the key nowhere in the secrets file. The key is never printed: every check reports booleans.
export async function runAiVaultTest(_mainCynod: Cynod) {
  setTimeout(() => done(false, 'timeout'), 90_000);
  const KEY = 'sk-ant-REALVAULT-0123456789abcdef';
  const out = mkTemp('evecyno-aivault-');
  const secretsFile = path.join(out, 'secrets.json');
  const fake = await startFakeAi();
  const cy = new RealCynod(cynodBin(), {
    CYNOD_DATA_DIR: path.join(out, 'cynod'), CYNOD_APP_ID: appId(true), CYNOD_HOST_VERSION: app.getVersion(), CYNOD_KEYCHAIN_SERVICE: 'eve-cyno-desktop-test-run',
    EVECYNO_TEST_SECRETS_FILE: secretsFile, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/dev/null/no-bus',
  }, { testBuild: true });
  const finish = async (ok: boolean, why = ''): Promise<void> => { await fake.close().catch(() => undefined); await cy.stop().catch(() => undefined); done(ok, why); };
  const fileText = (): string => fs.existsSync(secretsFile) ? fs.readFileSync(secretsFile, 'utf8') : '';
  try {
    await cy.start();
    const usable = await waitVaultUsable(m => cy.call(m), Date.now, sleep, 20_000);
    if (!usable.ok) return await finish(false, `AI-T-real-vault: the vault was not usable (${usable.reason})`);

    const PLUGIN = 'dev.evecyno.test.aivault';
    const settings = new AiSettingsStore(path.join(out, 'ai', 'settings.json'));
    const usage = new UsageStore(path.join(out, 'ai', 'usage.json'));
    const secrets = new VaultSecrets(cy);
    const lines: string[] = [];
    const service = new AiService({ settings, usage, secrets, log: l => { lines.push(l); }, notify: () => undefined, builtIn: () => true });
    const manifest = { id: PLUGIN, name: 'AI vault', version: '1.0.0', permissions: { ai: true } } as unknown as ManifestV1;
    const handlers = new Map<string, (e: IpcEvt, ...a: unknown[]) => unknown>();
    const srv = new HostUiServer({ handle: (ch, fn) => { handlers.set(ch, fn); } });
    srv.attach({ id: 1, send: () => undefined }, 'main');
    registerAiUi(srv, {
      settings, usage, secrets, service, gestureGrants: { endAll: () => undefined, endHolder: () => undefined },
      registry: { list: () => [{ id: PLUGIN }], manifestOf: id => (id === PLUGIN ? manifest : undefined), onState: () => undefined, onDropped: () => undefined },
      grants: { get: () => ({ pluginId: PLUGIN, version: '1.0.0', granted: { ...emptyGranted(), flags: { ...emptyGranted().flags, ai: true } }, decidedAt: '2026-10-30T00:00:00Z' }), onChange: () => undefined },
      builtIn: () => true, colorClass: () => 'c-x', log: l => { lines.push(l); },
    });
    const main = async <T>(method: string, params: unknown): Promise<T> => {
      const r = await (handlers.get('host:call')!({ sender: { id: 1 }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, method, params, true) as Promise<HostReply>); // A save with a key needs a user gesture; this stands in for the Save click
      if (!r.ok) throw new Error(`${method}: ${r.error.code}`);
      return r.result as T;
    };

    // 1. Save the provider and its key through the handler: the key lands in the real cynod's store, and the page-side view says only hasKey.
    const saved = await main<{ ok: boolean; id?: string; reason?: string }>('ai.provider.save', {
      entry: { kind: 'anthropic', name: 'Vault provider', baseUrl: fake.base, models: [{ id: 'm-1', tools: false, maxContext: null }], defaultModel: 'm-1', trusted: false },
      key: KEY,
    });
    if (!saved.ok || !saved.id) return await finish(false, `AI-T-real-vault: the provider was not saved (${String(saved.reason)})`);
    const id = saved.id;
    if (!fileText().includes(KEY)) return await finish(false, 'AI-T-real-vault: the key is not in the secrets file after the save (the real cynod did not store it)');
    if ((await secrets.get('ai', id)) !== KEY) return await finish(false, 'AI-T-real-vault: the real cynod did not return the stored key');
    settings.setPolicy(PLUGIN, { providers: 'default', capTokens: null });
    settings.setDefault(id);

    // 2. One chat request: the fake provider must receive exactly that key, once.
    fake.script('POST', '/v1/messages', { chunks: [wStart(3), wText('ok'), wFinish(2)] });
    const events: AiEvent[] = [];
    await new Promise<void>(res => service.start(PLUGIN, { id: 'v1', messages: [{ role: 'user', content: 'hello' }] } as AiChatRequest, e => { events.push(e); if (e.type === 'end') res(); }));
    const end = events.find(e => e.type === 'end') as { reason?: string } | undefined;
    if (end?.reason !== 'stop') return await finish(false, `AI-T-real-vault: the chat ended with ${String(end?.reason)}`);
    const sent = fake.requests.filter(q => q.method === 'POST' && q.path === '/v1/messages');
    if (sent.length !== 1) return await finish(false, `AI-T-real-vault: ${sent.length} provider requests (want 1)`);
    if (sent[0].headers['x-api-key'] !== KEY) return await finish(false, 'AI-T-real-vault: the provider did not receive exactly the saved key');
    console.log('PASS AI-T-real-vault-sent');

    // 3. Remove the provider through the handler: the secret is gone from the real store and from the file.
    await main<unknown>('ai.provider.remove', { id });
    if (fileText().includes(KEY)) return await finish(false, 'AI-T-real-vault: the key is still in the secrets file after the provider was removed');
    if ((await secrets.get('ai', id)) !== null) return await finish(false, 'AI-T-real-vault: the real cynod still returns a key after the removal');
    if (settings.get().providers.some(p => p.id === id)) return await finish(false, 'AI-T-real-vault: the provider is still in the settings');
    console.log('PASS AI-T-real-vault-removed');

    // The key reached no log line of the service or the handler.
    if (lines.some(l => l.includes(KEY) || l.includes('sk-ant'))) return await finish(false, 'AI-T-real-vault: a key reached a log line');
    await finish(true);
  } catch (e) {
    await finish(false, `AI-T-real-vault: ${String((e as Error)?.message ?? e).split(out).join('<tmp>').split(KEY).join('<key>')}`);
  }
}
