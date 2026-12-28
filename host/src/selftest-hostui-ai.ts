// Node-only self-test of the Settings > AI host calls (hostui/settings-ai.ts): node dist/selftest-hostui-ai.js
// A real HostUiServer over a fake ipc, the real stores and AiService over the fake provider server (fakeai.ts), and a scripted vault (FakeCynod
// with a secret map). Both keys are sentinels: no reply, event or log line may ever hold either.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AiService } from './ai/service';
import { AiSettingsStore } from './ai/settings';
import { VaultSecrets } from './ai/secrets';
import { UsageStore } from './ai/usage';
import { FakeCynod } from './hostapi/fakecynod';
import { GestureCredits, GestureGrants } from './gesture';
import { Dispatcher } from './hostapi/registry';
import { registerAiMethods } from './hostapi/aimethods';
import { HostUiServer } from './hostui/server';
import type { IpcEvt } from './hostui/server';
import { capNotice, capNotifier, fmtDay, fmtTokens, registerAiUi } from './hostui/settings-ai';
import { fmtDate } from './aifmt.gen';
import { emptyGranted, type GrantRecord } from './grants';
import type { ManifestV1 } from './manifest';
import { PendingUninstalls, Uninstaller, storeDeps } from './uninstall';
import { startFakeAi, type FakeAi, type FakeReply } from './fakeai';
import type { AiChatRequest, AiEvent } from '@eve-cyno/plugin-api';
import { writeFakeClaude } from './fakeclaude';
import { AI_TEST_TEXT } from './ai/types';
import { CLAUDE_CLI_TEXT } from './ai/providers/claudecli';
import type { AiSettingsView, AiTestResult, HostReply, WindowId } from '../shared/hostui';
import { selftest } from './selfcheck';

/** A grant the way the broker makes one: a ticket of the consumer for the holder, minted for Fit's Ask to AI Chat (or `method`). */
const mintFor = (g: GestureGrants, consumer: string, holder: string, method = 'askStart'): string => {
  const t = g.reserve(consumer, holder);
  const x = g.mint(t, holder, 'evecyno.aichat', method);
  if (x === undefined) throw new Error('mint refused');
  return x;
};

const suite = selftest('hostui-ai');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const code = (r: HostReply): string => (r.ok ? 'ok' : r.error.code);
const J = JSON.stringify;

const KEY = 'sk-test-SENTINEL-provider-0123456789';
const DATA_KEY = 'pa-SENTINEL-datakey-0123456789';
const SENTINELS = ['SENTINEL-provider', 'SENTINEL-datakey'];
const NOW = new Date(2026, 9, 30, 12, 0, 0); // Fri 30 Oct 2026: the month resets on 1 Nov
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hostui-ai-'));
let seq = 0;
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 2000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (cond()) return true; await sleep(10); }
  return cond();
}

const FIT = 'dev.evecyno.fitting', CHAT = 'dev.evecyno.chat', PLAIN = 'dev.evecyno.plain', GUEST = 'org.example.guest'; // GUEST: an AI plugin that is not built in
/** `aichat`: the plugin provides AI Chat's interface (`evecyno.aichat`): its row has "Turns per ask". */
const manifest = (id: string, name: string, ai: boolean, aichat = false): ManifestV1 =>
  ({ id, name, version: '1.0.0', permissions: ai ? { ai: true } : {}, contributes: aichat ? { services: [{ id: 'evecyno.aichat', version: '1.0.0', methods: {} }] } : {} } as unknown as ManifestV1);
const record = (id: string, o: { ai: boolean; revoked?: boolean }): GrantRecord =>
  ({ pluginId: id, version: '1.0.0', granted: { ...emptyGranted(), flags: { ...emptyGranted().flags, ai: o.ai } }, decidedAt: '2026-10-01T00:00:00Z', ...(o.revoked ? { revoked: ['ai' as const] } : {}) });

const everything: string[] = []; // every reply, event and log line of every rig: the sentinel scan reads this

type Rig = ReturnType<typeof rig>;
function rig(fake: FakeAi, o: { guest?: boolean; file?: string; claudeCliOn?: boolean; resolve?: typeof import('./ai/localaddr').resolveHost; svcResolve?: typeof import('./ai/localaddr').resolveHost } = {}) {
  const n = ++seq;
  const file = o.file ?? path.join(dir, `s${n}`, 'ai', 'settings.json');
  const settings = new AiSettingsStore(file, undefined, o.claudeCliOn);
  const usage = new UsageStore(path.join(dir, `s${n}`, 'ai', 'usage.json'), () => NOW);
  const vault = new Map<string, string>();
  const state = { locked: false, getError: '' };
  const cy = new FakeCynod();
  const gate = (): void => { if (state.locked) throw Object.assign(new Error('locked'), { code: 'keychain_unavailable' }); };
  cy.handlers['vault.secretGet'] = p => { gate(); if (state.getError) throw Object.assign(new Error('x'), { code: state.getError }); const { ns, id } = p as { ns: string; id: string }; return { value: vault.get(`${ns}:${id}`) ?? null }; };
  cy.handlers['vault.secretSet'] = p => { gate(); const { ns, id, value } = p as { ns: string; id: string; value: string }; vault.set(`${ns}:${id}`, value); return true; };
  cy.handlers['vault.secretDelete'] = p => { gate(); const { ns, id } = p as { ns: string; id: string }; vault.delete(`${ns}:${id}`); return true; };
  const secrets = new VaultSecrets(cy);
  const logs: string[] = [], posts: { title: string; body: string; severity: string }[] = [];
  const manifests = new Map<string, ManifestV1>([[FIT, manifest(FIT, 'Fitting', true)], [CHAT, manifest(CHAT, 'AI Chat', true, true)], [PLAIN, manifest(PLAIN, 'Plain', false)]]);
  if (o.guest) manifests.set(GUEST, manifest(GUEST, 'Guest', true));
  const records = new Map<string, GrantRecord>([[FIT, record(FIT, { ai: true })], [CHAT, record(CHAT, { ai: true })]]);
  if (o.guest) records.set(GUEST, record(GUEST, { ai: true }));
  const fns = { state: [] as ((id: string) => void)[], dropped: [] as ((id: string) => void)[], grants: [] as (() => void)[] };
  const svc = new AiService({
    settings, usage, secrets, ...(o.svcResolve ? { resolve: o.svcResolve } : {}), log: l => { logs.push(l); everything.push(l); },
    notify: capNotifier({ settings, usage, nameOf: id => manifests.get(id)?.name ?? 'A plugin', post: nt => { posts.push(nt); } }),
    builtIn: () => true, // The rig's plugins stand in for bundled ones
  });

  const handlers = new Map<string, (e: IpcEvt, ...a: unknown[]) => unknown>();
  const srv = new HostUiServer({ handle: (ch, fn) => { handlers.set(ch, fn); } });
  const events: { ev: string; data: unknown; wc: number }[] = [];
  const wc = (id: number) => ({ id, send: (_c: string, ev: string, data: unknown) => { events.push({ ev, data, wc: id }); everything.push(J(data)); } });
  srv.attach(wc(1), 'main');
  srv.attach(wc(2), 'popout:a' as WindowId);
  srv.attach(wc(3), 'view:characters' as WindowId);
  const gg = new GestureGrants();
  registerAiUi(srv, {
    settings, usage, secrets, service: svc, gestureGrants: gg,
    registry: { list: () => [...manifests.keys()].map(id => ({ id })), manifestOf: id => manifests.get(id), onState: f => { fns.state.push(f); }, onDropped: f => { fns.dropped.push(f); } },
    grants: { get: id => records.get(id), onChange: f => { fns.grants.push(f); } },
    builtIn: id => id !== GUEST, colorClass: () => 'c-x', ...(o.resolve ? { resolve: o.resolve } : {}), log: l => { logs.push(l); everything.push(l); },
  });
  const call = async (wcId: number, method: string, params?: unknown, gesture = true): Promise<HostReply> => {
    const r = await (handlers.get('host:call')!({ sender: { id: wcId }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, method, params ?? {}, gesture) as Promise<HostReply>);
    everything.push(J(r));
    return r;
  };
  const main = async <T>(method: string, params?: unknown): Promise<T> => { const r = await call(1, method, params); if (!r.ok) throw new Error(`${method}: ${r.error.code}`); return r.result as T; };
  const secretCalls = (m?: string) => cy.calls.filter(c => (m ? c.method === m : /^vault\.secret/.test(c.method)));
  const views = () => events.filter(e => e.ev === 'ai.changed').map(e => e.data as AiSettingsView);
  return { file, settings, usage, svc, gg, vault, state, cy, logs, posts, manifests, records, fns, events, call, main, secretCalls, views, base: fake.base };
}

const entry = (r: Rig, o: Record<string, unknown> = {}) => ({
  kind: 'openai-compatible', name: 'Local LM', baseUrl: r.base, models: [{ id: 'm-1', tools: true, maxContext: null }], defaultModel: 'm-1', trusted: false, ...o,
});
const completion = (inTok: number, outTok: number): FakeReply => ({
  chunks: [`data: ${J({ choices: [{ delta: { content: 'ok' }, finish_reason: null }] })}\n\n`, `data: ${J({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`,
    `data: ${J({ choices: [], usage: { prompt_tokens: inTok, completion_tokens: outTok } })}\n\n`, 'data: [DONE]\n\n'],
});
async function chat(r: Rig, plugin: string, id: string): Promise<AiEvent[]> {
  const ev: AiEvent[] = [];
  await new Promise<void>(done => r.svc.start(plugin, { id, messages: [{ role: 'user', content: 'hi' }] } as AiChatRequest, e => { ev.push(e); if (e.type === 'end') done(); }));
  return ev;
}
const expectTrue = (v: unknown): void => { check('HA-remove-answers-true: a remove that succeeds answers true', v === true, J(v)); };
const modelsJson = (n: number): FakeReply => ({ status: 200, headers: { 'content-type': 'application/json' }, chunks: [J({ data: Array.from({ length: n }, (_, i) => ({ id: `model-${i}` })) })] });

async function main(): Promise<void> {
  const fake = await startFakeAi();
  try {
    // HA-main-only: every ai.* call from a pop-out or a view window is refused, and nothing is written or asked of the keychain
    {
      const r = rig(fake);
      const calls: [string, unknown][] = [
        ['ai.get', {}], ['ai.provider.save', { entry: entry(r), key: KEY }], ['ai.provider.remove', { id: 'x' }], ['ai.provider.test', { id: 'x' }], ['ai.provider.models', { id: 'x' }],
        ['ai.default.set', { id: null }], ['ai.plugin.set', { pluginId: FIT, policy: { providers: 'all', capTokens: 5 } }], ['ai.prices.set', { prices: null }], ['ai.dataKey.set', { key: DATA_KEY }],
        ['ai.claudeCli.enable', { path: '/x/claude' }], ['ai.claudeCli.disable', {}],
      ];
      const codes: string[] = [];
      for (const wcId of [2, 3]) for (const [m, p] of calls) codes.push(code(await r.call(wcId, m, p)));
      check('HA-main-only: all eleven ai.* calls from a pop-out and from a view window are not_permitted; no provider, no secret call',
        codes.length === 22 && codes.every(c => c === 'not_permitted') && r.secretCalls().length === 0 && r.settings.get().providers.length === 0 && !r.settings.get().dataKeySet, codes.join());
      check('HA-main-only: the main window is served (ai.get)', code(await r.call(1, 'ai.get')) === 'ok');
    }


    // HA-gesture: a key, a trusted provider, the Claude Code consent and a data key need a user gesture; turning off or clearing does not
    {
      const r = rig(fake);
      const ng = (m: string, p: unknown) => r.call(1, m, p, false);
      const refused = [await ng('ai.provider.save', { entry: entry(r), key: KEY }), await ng('ai.provider.save', { entry: entry(r, { trusted: true }) }),
        await ng('ai.claudeCli.enable', { path: '/x/claude' }), await ng('ai.dataKey.set', { key: DATA_KEY })];
      check('HA-gesture: save with a key, save of a trusted provider, claudeCli.enable and dataKey.set with a key are not_permitted without a gesture; nothing is written',
        refused.every(x => code(x) === 'not_permitted') && r.secretCalls().length === 0 && r.settings.get().providers.length === 0 && !r.settings.get().dataKeySet && r.settings.get().claudeCli === null, refused.map(code).join());
      const plain = await ng('ai.provider.save', { entry: entry(r) });
      check('HA-gesture: a keyless untrusted save needs none', code(plain) === 'ok' && r.settings.get().providers.length === 1);
      const id = r.settings.get().providers[0].id;
      const withG = await r.main<{ ok: boolean }>('ai.provider.save', { entry: { ...entry(r), id }, key: KEY });
      const dk = await r.main<{ ok: boolean }>('ai.dataKey.set', { key: DATA_KEY });
      check('HA-gesture: with a gesture the key save and the data key succeed', withG.ok === true && dk.ok === true && r.settings.get().dataKeySet);
      const off = [await ng('ai.provider.save', { entry: { ...entry(r), id }, key: null }), await ng('ai.dataKey.set', { key: null }), await ng('ai.claudeCli.disable', {})];
      check('HA-gesture: removing a key, clearing the data key and turning Claude Code off work without a gesture', off.every(x => code(x) === 'ok') && !r.settings.get().dataKeySet, off.map(code).join());
    }

    // HA-claude-cli: the consent, the view fields and the Test connection of the user's own Claude Code
    {
      const r = rig(fake);
      const v0 = await r.main<AiSettingsView>('ai.get');
      check('HA-claude-cli: off by default: the view says available, not enabled, no consent, and lists no such provider',
        J(v0.claudeCli) === J({ available: true, enabled: false, consentAt: null }) && !v0.providers.some(p => p.kind === 'claude-cli'), J(v0.claudeCli));
      const saved = await r.main<{ ok: boolean; reason?: string }>('ai.provider.save', { entry: { kind: 'claude-cli', name: 'Claude Code (your own install)', baseUrl: '/bin/true', models: [], defaultModel: null, trusted: true }, key: KEY });
      const saved2 = await r.main<{ ok: boolean; reason?: string }>('ai.provider.save', { entry: { kind: 'claude-cli', name: 'x', baseUrl: '/bin/true', models: [], defaultModel: null, trusted: true } });
      check('HA-claude-cli: ai.provider.save of kind claude-cli (with or without a key) is refused and writes nothing; only the consent call creates it',
        !saved.ok && saved.reason === 'bad_params' && !saved2.ok && r.settings.get().providers.length === 0 && r.settings.get().claudeCli === null && r.secretCalls().length === 0, J([saved, saved2]));
      const badArgs = [await r.call(1, 'ai.claudeCli.enable', {}), await r.call(1, 'ai.claudeCli.enable', { path: 5 }), await r.call(1, 'ai.claudeCli.enable', null)];
      check('HA-claude-cli: enable with a missing or non-string path is bad_params and changes nothing', badArgs.every(x => code(x) === 'bad_params') && r.settings.get().claudeCli === null, badArgs.map(code).join());
      const f = process.platform === 'win32' ? null : writeFakeClaude('stream');
      try {
        const file = f?.file ?? '/nonexistent/claude';
        const en = await r.main<{ ok: boolean }>('ai.claudeCli.enable', { path: file, extra: 'ignored' });
        await until(() => r.views().at(-1)?.claudeCli.enabled === true);
        const v1 = await r.main<AiSettingsView>('ai.get');
        const p = v1.providers.find(x => x.kind === 'claude-cli');
        check('HA-claude-cli: enable creates the provider (id claude-cli, no key, the path in baseUrl, local) and the view says enabled with a consent time; ai.changed carries it',
          en.ok === true && v1.claudeCli.enabled === true && typeof v1.claudeCli.consentAt === 'string' && !Number.isNaN(Date.parse(v1.claudeCli.consentAt as string))
          && p !== undefined && p.id === 'claude-cli' && p.hasKey === false && p.baseUrl === file && p.local === true && p.models.length === 3 && p.models.every(m => m.tools)
          && r.views().at(-1)?.claudeCli.enabled === true, J(v1.claudeCli));
        // Choosing Claude Code for a plugin lets that plugin start the program, so it needs a user gesture; every other policy does not
        const polOf = async () => (await r.main<AiSettingsView>('ai.get')).plugins.find(x => x.pluginId === FIT)?.policy.providers;
        const pNo = await r.call(1, 'ai.plugin.set', { pluginId: FIT, policy: { providers: 'claude-cli', capTokens: null } }, false);
        const afterNo = await polOf();
        const pDef = await r.call(1, 'ai.plugin.set', { pluginId: FIT, policy: { providers: 'all', capTokens: null } }, false);
        const pYes = await r.call(1, 'ai.plugin.set', { pluginId: FIT, policy: { providers: 'claude-cli', capTokens: null } }, true);
        check('HA-gesture: ai.plugin.set to claude-cli is not_permitted without a gesture and changes nothing; with one it is ok; another policy needs none',
          code(pNo) === 'not_permitted' && afterNo === 'default' && code(pDef) === 'ok' && code(pYes) === 'ok' && await polOf() === 'claude-cli', J([code(pNo), afterNo, code(pDef), code(pYes), await polOf()]));
        // Claude Code is for a plugin that comes with the app. A plugin that does not is refused (even with a gesture), its row says so,
        // and a saved choice of it stays (its cap can still change) with the row marked.
        {
          const g = rig(fake, { guest: true, claudeCliOn: true });
          await g.main('ai.claudeCli.enable', { path: file });
          const rowG = async () => (await g.main<AiSettingsView>('ai.get')).plugins.find(x => x.pluginId === GUEST);
          const pG = await g.call(1, 'ai.plugin.set', { pluginId: GUEST, policy: { providers: 'claude-cli', capTokens: null } }, true);
          const r0 = await rowG();
          const pAll = await g.call(1, 'ai.plugin.set', { pluginId: GUEST, policy: { providers: 'all', capTokens: null } }, true);
          check('HA-builtin-only: ai.plugin.set to claude-cli for a plugin that is not built in is refused and changes nothing; the row carries claudeCodeUnavailable',
            code(pG) === 'not_permitted' && r0?.policy.providers === 'default' && r0.claudeCodeUnavailable === true && code(pAll) === 'ok', J([code(pG), r0?.policy, r0?.claudeCodeUnavailable]));
          const pOnly = await g.call(1, 'ai.plugin.set', { pluginId: GUEST, policy: { providers: 'claude-cli' } }, true); // what the page's provider menu sends
          const rOnly = await rowG();
          check('HA-builtin-only: a request with only the provider is refused the same way, and changes nothing', code(pOnly) === 'not_permitted' && rOnly?.policy.providers === 'all', J([code(pOnly), rOnly?.policy]));
          g.settings.setPolicy(GUEST, { providers: 'claude-cli', capTokens: null, askTurns: 12 }); // a policy saved before the rule
          const pCapG = await g.call(1, 'ai.plugin.set', { pluginId: GUEST, policy: { providers: 'claude-cli', capTokens: 9000 } }, false);
          const r1 = await rowG(), rf = (await g.main<AiSettingsView>('ai.get')).plugins.find(x => x.pluginId === FIT);
          check('HA-builtin-only: a saved claude-cli choice of such a plugin keeps its value, its cap can change, the row is marked; a built-in plugin row is not',
            code(pCapG) === 'ok' && r1?.policy.providers === 'claude-cli' && r1.policy.capTokens === 9000 && r1.claudeCodeUnavailable === true && rf !== undefined && !('claudeCodeUnavailable' in rf), J([code(pCapG), r1?.policy]));
        }
        // Only a change TO Claude Code is gated. A cap change on a plugin already on it (the page's blur commit) needs no gesture; a switch back to it still does.
        const capOf = async () => (await r.main<AiSettingsView>('ai.get')).plugins.find(x => x.pluginId === FIT)?.policy.capTokens;
        const pCap = await r.call(1, 'ai.plugin.set', { pluginId: FIT, policy: { providers: 'claude-cli', capTokens: 50_000 } }, false);
        const capAfter = await capOf(), polAfterCap = await polOf();
        check('HA-gesture: a cap change on a plugin already on claude-cli needs no gesture', code(pCap) === 'ok' && capAfter === 50_000 && polAfterCap === 'claude-cli', J([code(pCap), capAfter, polAfterCap]));
        await r.call(1, 'ai.plugin.set', { pluginId: FIT, policy: { providers: 'all', capTokens: 50_000 } }, false);
        const pBack = await r.call(1, 'ai.plugin.set', { pluginId: FIT, policy: { providers: 'claude-cli', capTokens: 50_000 } }, false);
        const polAfterBack = await polOf();
        check('HA-gesture: a switch back to claude-cli still needs a gesture and changes nothing', code(pBack) === 'not_permitted' && polAfterBack === 'all', J([code(pBack), polAfterBack]));
        const pBackP = await r.call(1, 'ai.plugin.set', { pluginId: FIT, policy: { providers: 'claude-cli' } }, false);
        check('HA-gesture: a policy with the provider alone passes the same gate: to claude-cli without a gesture it is refused and changes nothing', code(pBackP) === 'not_permitted' && await polOf() === 'all' && await capOf() === 50_000, J([code(pBackP), await polOf(), await capOf()]));
        const pBackG = await r.call(1, 'ai.plugin.set', { pluginId: FIT, policy: { providers: 'claude-cli', capTokens: null } }, true);
        check('HA-gesture: with a gesture the switch back is ok', code(pBackG) === 'ok' && await polOf() === 'claude-cli' && await capOf() === null, J([code(pBackG), await polOf(), await capOf()]));
        if (f) {
          const t = await r.main<AiTestResult>('ai.provider.test', { id: 'claude-cli' });
          check('HA-claude-cli: Test connection on a healthy claude is ok with three models (version and auth status only)', t.ok && t.reason === 'ok' && t.models === 3 && J(f.calls()) === J([['--version'], ['auth', 'status', '--json']]), J(t));
        }
        if (process.platform !== 'win32') {
          const bad = writeFakeClaude('signed-out');
          try {
            await r.main('ai.claudeCli.enable', { path: bad.file });
            const t2 = await r.main<AiTestResult>('ai.provider.test', { id: 'claude-cli' });
            check('HA-claude-cli: a signed-out claude gives reason cli_signed_out and the signedOut sentence', !t2.ok && t2.reason === 'cli_signed_out' && t2.text === CLAUDE_CLI_TEXT.signedOut && t2.text === AI_TEST_TEXT.cli_signed_out, J(t2));
          } finally { bad.remove(); }
        } else check('HA-claude-cli: SKIPPED the signed-out case (the fake claude is a sh shim: Linux and macOS only)', true);
        await r.main('ai.claudeCli.enable', { path: '/nonexistent/claude' });
        const t3 = await r.main<AiTestResult>('ai.provider.test', { id: 'claude-cli' });
        check('HA-claude-cli: a missing claude gives reason cli_missing and the missing sentence', !t3.ok && t3.reason === 'cli_missing' && t3.text === CLAUDE_CLI_TEXT.missing, J(t3));
        const m = await r.main<{ ok: boolean; models?: unknown[] }>('ai.provider.models', { id: 'claude-cli' });
        check('HA-claude-cli: no vault call anywhere in these (no key for the kind), the log holds no path', r.secretCalls().length === 0 && !r.logs.join('\n').includes('nonexistent') && m.ok === false, J(r.secretCalls()));
        r.settings.setPolicy(FIT, { providers: 'claude-cli', capTokens: null });
        const dflt = await r.call(1, 'ai.default.set', { id: 'claude-cli' });
        const rm = await r.main('ai.provider.remove', { id: 'claude-cli' });
        const v2 = await r.main<AiSettingsView>('ai.get');
        check('HA-claude-cli: ai.provider.remove of the entry turns it off for good (consent gone, a policy that named it back to default); ai.default.set to it was bad_params and makes no keychain call',
          rm === true && v2.claudeCli.enabled === false && v2.claudeCli.consentAt === null && v2.providers.length === 0 && v2.defaultProvider === null && v2.plugins.find(x => x.pluginId === FIT)?.policy.providers === 'default' && code(dflt) === 'bad_params' && r.secretCalls().length === 0, J(v2.claudeCli));
        await r.main('ai.claudeCli.enable', { path: '' });
        check('HA-claude-cli: an empty path is accepted (search PATH)', r.settings.get().providers[0]?.baseUrl === '');
        const dis = await r.main('ai.claudeCli.disable', {});
        const v3 = await r.main<AiSettingsView>('ai.get');
        check('HA-claude-cli: ai.claudeCli.disable answers true and removes the provider and the consent', dis === true && !v3.claudeCli.enabled && v3.providers.length === 0 && r.secretCalls().length === 0);
        if (f) {
          // HA-claude-cli-disable-aborts: the real ai.claudeCli.disable call ends a claude-cli turn in flight (the child that ignores SIGTERM is gone too)
          const slow = writeFakeClaude('ignore-term');
          try {
            await r.main('ai.claudeCli.enable', { path: slow.file });
            r.settings.setPolicy(CHAT, { providers: 'claude-cli', capTokens: null });
            const ev: { type: string; reason?: string }[] = [];
            r.svc.start(CHAT, { id: 'hd1', messages: [{ role: 'user', content: 'hi' }] }, e => { ev.push(e as { type: string; reason?: string }); }, true);
            await until(() => ev.some(e => e.type === 'text'));
            await r.main('ai.claudeCli.disable', {});
            await until(() => ev.some(e => e.type === 'end'));
            const pid = slow.pids()[0];
            await sleep(700);
            check('HA-claude-cli-disable-aborts: ai.claudeCli.disable ends the open claude-cli stream aborted and its child is gone',
              ev.some(e => e.type === 'end' && e.reason === 'aborted') && pid !== undefined && (() => { try { process.kill(pid, 0); return false; } catch { return true; } })(), J(ev.map(e => e.type)));
          } finally { slow.remove(); }
        }
      } finally { f?.remove(); }
      const off = rig(fake, { claudeCliOn: false });
      const refused = await off.main<{ ok: boolean; reason?: string }>('ai.claudeCli.enable', { path: '/x' });
      const vo = await off.main<AiSettingsView>('ai.get');
      check('HA-claude-cli: with the build flag off the view says not available and enable is refused', J(vo.claudeCli) === J({ available: false, enabled: false, consentAt: null }) && !refused.ok && vo.providers.length === 0, J(vo.claudeCli));
    }

    // HUA-grants (API 1.23.0): the AI settings that end gesture grants. Claude Code removed, turned off or set up again ends every grant; a changed policy of a
    // plugin ends the grants it holds (and no other); the same policy sent again (the blur commit) and a change to another provider's entry end nothing.
    {
      const r = rig(fake);
      const pair = (): { chat: string; fit: string; other: string } => ({ chat: mintFor(r.gg, FIT, CHAT), fit: mintFor(r.gg, CHAT, FIT), other: mintFor(r.gg, PLAIN, CHAT) });
      const alive = (holder: string, token: string): string => { const s = r.gg.spend(holder, token); if (s.ok) { s.release(); return 'live'; } return s.why; };
      const all3 = (g: { chat: string; fit: string; other: string }): string => [alive(CHAT, g.chat), alive(FIT, g.fit), alive(CHAT, g.other)].join();
      const k = await r.main<{ ok: boolean; id: string }>('ai.provider.save', { entry: entry(r), key: KEY });
      let g = pair();
      await r.main('ai.plugin.set', { pluginId: CHAT, policy: { providers: k.id, capTokens: null } });
      check('HUA-grants-policy: a changed policy of a plugin ends the grants it holds (from every consumer), not the grants it gave', all3(g) === 'ended,live,ended', all3(g));
      g = pair();
      await r.main('ai.plugin.set', { pluginId: CHAT, policy: { providers: k.id, capTokens: null } });
      check('HUA-grants-same-policy: the same policy sent again ends nothing', all3(g) === 'live,live,live', all3(g));
      g = pair();
      await r.main('ai.plugin.set', { pluginId: CHAT, policy: { providers: k.id, capTokens: 1234 } });
      check('HUA-grants-cap: a cap change is a policy change: the holder\'s grants end', all3(g) === 'ended,live,ended', all3(g));
      g = pair();
      const bad = await r.call(1, 'ai.plugin.set', { pluginId: CHAT, policy: { providers: 'nope', capTokens: null } });
      check('HUA-grants-refused-set: a refused policy call ends nothing', code(bad) === 'bad_params' && all3(g) === 'live,live,live', all3(g));
      g = pair();
      await r.main('ai.claudeCli.enable', { path: '/nonexistent/claude' });
      check('HUA-grants-enable: setting Claude Code up (or changing its path) ends every grant', all3(g) === 'ended,ended,ended', all3(g));
      g = pair();
      expectTrue(await r.main('ai.provider.remove', { id: k.id }));
      check('HUA-grants-remove-other: removing a provider that is not Claude Code ends no grant', all3(g) === 'live,live,live', all3(g));
      g = pair();
      expectTrue(await r.main('ai.provider.remove', { id: 'claude-cli' }));
      check('HUA-grants-remove-cli: removing Claude Code ends every grant', all3(g) === 'ended,ended,ended', all3(g));
      await r.main('ai.claudeCli.enable', { path: '/nonexistent/claude' });
      g = pair();
      expectTrue(await r.main('ai.claudeCli.disable', {}));
      check('HUA-grants-disable: turning Claude Code off ends every grant', all3(g) === 'ended,ended,ended', all3(g));
      check('HUA-grants-no-token: no log line, event or reply of these calls holds a grant token', !/ug_[0-9a-f]{32}/.test(r.logs.join('\n') + J(r.events)), '');
    }

    // "Turns per ask". ai.plugin.set takes askTurns (a whole number 1 to 30) for the plugin that provides evecyno.aichat; the row carries it; a change ends the holder's
    // grants and the next grant pays the new number (the rig wires useTurns as main.ts does).
    {
      const r = rig(fake);
      r.gg.useTurns(id => r.settings.askTurnsOf(id));
      const v0 = await r.main<AiSettingsView>('ai.get');
      const rowOf = (v: AiSettingsView, id: string) => v.plugins.find(p => p.pluginId === id);
      check('HA-askturns-row: only the row of the plugin that provides evecyno.aichat has askTurns (12 with none saved); another AI plugin\'s row has no such key; the row\'s policy never carries it',
        rowOf(v0, CHAT)?.askTurns === 12 && !('askTurns' in (rowOf(v0, FIT) ?? {})) && !('askTurns' in (rowOf(v0, CHAT)?.policy ?? {})) && v0.plugins.length === 2, J(v0.plugins.map(p => [p.pluginId, p.askTurns])));

      const set6 = await r.call(1, 'ai.plugin.set', { pluginId: CHAT, policy: { providers: 'default', capTokens: null, askTurns: 6 } }, false);
      const saved = JSON.parse(fs.readFileSync(r.file, 'utf8')) as { plugins: Record<string, { askTurns?: number }> };
      const pushed = await until(() => rowOf(r.views().at(-1) ?? v0, CHAT)?.askTurns === 6);
      const keep = await r.call(1, 'ai.plugin.set', { pluginId: CHAT, policy: { providers: 'all', capTokens: 500 } }); // no askTurns: the saved value stays
      check('HA-askturns-set: ai.plugin.set with askTurns 6 saves it (no gesture needed), the file holds it, ai.changed carries it on the row; a later set without askTurns keeps 6',
        code(set6) === 'ok' && r.settings.askTurnsOf(CHAT) === 6 && saved.plugins[CHAT]?.askTurns === 6 && pushed && code(keep) === 'ok' && r.settings.askTurnsOf(CHAT) === 6
          && r.settings.get().plugins[CHAT]?.capTokens === 500, J([code(set6), saved.plugins[CHAT], code(keep)]));

      // ai.limits (plugin API 1.24.0) answers what ai.plugin.set saved, read on each call
      {
        const d = new Dispatcher(); registerAiMethods(d, r.svc, new GestureCredits());
        // engines ^1.26: the oldest range that gets the real turnsPerAsk (AI Chat's own manifest asks ^1.28 now; an older range reads 6, 12 or 16, D-ai-limits-older-api in selftest-ai)
        const ctx = { manifest: { id: CHAT, version: '1.0.0', esiCompatibilityDate: '2026-05-01', engines: { 'eve-cyno-api': '^1.26' } } as unknown as ManifestV1, granted: { ...emptyGranted(), flags: { ...emptyGranted().flags, ai: true } },
          cynod: new FakeCynod(), page: { key: 'main' }, emit: () => undefined };
        const turns = async (): Promise<unknown> => ((await d.dispatch(ctx, { id: 1, method: 'ai.limits' })).result as { turnsPerAsk?: number } | undefined)?.turnsPerAsk;
        const at6 = await turns();
        await r.call(1, 'ai.plugin.set', { pluginId: CHAT, policy: { providers: 'all', capTokens: 500, askTurns: 16 } });
        const at16 = await turns();
        await r.call(1, 'ai.plugin.set', { pluginId: CHAT, policy: { providers: 'all', capTokens: 500, askTurns: 6 } });
        check('HA-askturns-limits: ai.limits answers 6 after the set, 16 after the next set and 6 after the last (read on each call, through ai.plugin.set)', at6 === 6 && at16 === 16 && await turns() === 6, J([at6, at16]));
      }

      const alive = (holder: string, token: string): string => { const x = r.gg.spend(holder, token); if (x.ok) { x.release(); return 'live'; } return x.why; };
      const mint3 = () => ({ chat: mintFor(r.gg, FIT, CHAT), fit: mintFor(r.gg, CHAT, FIT), other: mintFor(r.gg, PLAIN, CHAT) });
      const all3 = (g: ReturnType<typeof mint3>): string => [alive(CHAT, g.chat), alive(FIT, g.fit), alive(CHAT, g.other)].join();
      const bads: [string, unknown, string][] = [['31', 31, CHAT], ['"12"', '12', CHAT], ['"7"', '7', CHAT], ['null', null, CHAT], ['12.5', 12.5, CHAT], ['1.5', 1.5, CHAT], ['NaN', NaN, CHAT], ['0', 0, CHAT], ['[16]', [16], CHAT], ['12 for a plugin without evecyno.aichat', 12, FIT], ['16 for a plugin without evecyno.aichat', 16, FIT]];
      let g = mint3();
      const badCodes: string[] = [];
      for (const [, v, id] of bads) badCodes.push(code(await r.call(1, 'ai.plugin.set', { pluginId: id, policy: { providers: 'all', capTokens: 500, askTurns: v } })));
      // 7 is valid now (was refused); 31, "7", 1.5 and NaN are refused in its place
      check('HA-askturns-bad: askTurns 31, "12", "7", null, 12.5, 1.5, NaN, 0 or [16], and any askTurns for a plugin that does not provide evecyno.aichat, is bad_params; nothing is saved and no grant ends',
        badCodes.every(c => c === 'bad_params') && r.settings.askTurnsOf(CHAT) === 6 && r.settings.askTurnsOf(FIT) === 12 && !('askTurns' in (r.settings.get().plugins[FIT] ?? {})) && all3(g) === 'live,live,live',
        J([badCodes, all3(g)]));

      // Typed whole numbers 1, 30, 20 are saved and read back through the row, ai.limits and a grant; 12 removes the stored field; old 6 and 16 still work
      {
        const d2 = new Dispatcher(); registerAiMethods(d2, r.svc, new GestureCredits());
        const ctx2 = { manifest: { id: CHAT, version: '1.0.0', esiCompatibilityDate: '2026-05-01', engines: { 'eve-cyno-api': '^1.26' } } as unknown as ManifestV1, granted: { ...emptyGranted(), flags: { ...emptyGranted().flags, ai: true } },
          cynod: new FakeCynod(), page: { key: 'main' }, emit: () => undefined };
        const typed: string[] = [];
        for (const n of [1, 30, 20, 6, 16]) {
          const c = code(await r.call(1, 'ai.plugin.set', { pluginId: CHAT, policy: { providers: 'all', capTokens: 500, askTurns: n } }));
          const row = await until(() => rowOf(r.views().at(-1) ?? v0, CHAT)?.askTurns === n);
          const lim = ((await d2.dispatch(ctx2, { id: 1, method: 'ai.limits' })).result as { turnsPerAsk?: number } | undefined)?.turnsPerAsk;
          const tok = mintFor(r.gg, FIT, CHAT);
          const paid = Array.from({ length: n + 2 }, () => alive(CHAT, tok)).filter(x => x === 'live').length;
          const onDisk = (JSON.parse(fs.readFileSync(r.file, 'utf8')) as { plugins: Record<string, { askTurns?: number }> }).plugins[CHAT]?.askTurns;
          typed.push(`${n}:${c},${r.settings.askTurnsOf(CHAT)},${row},${lim},${paid},${onDisk}`);
        }
        const c12 = code(await r.call(1, 'ai.plugin.set', { pluginId: CHAT, policy: { providers: 'all', capTokens: 500, askTurns: 12 } }));
        const gone = !fs.readFileSync(r.file, 'utf8').includes('askTurns');
        check('HA-askturns-typed: set 1, 30, 20, 6 and 16 each saves, shows on the row, answers ai.limits, pays that many grant turns and is written as is; set 12 removes the field',
          typed.join(' ') === '1:ok,1,true,1,1,1 30:ok,30,true,30,30,30 20:ok,20,true,20,20,20 6:ok,6,true,6,6,6 16:ok,16,true,16,16,16' && c12 === 'ok' && gone && r.settings.askTurnsOf(CHAT) === 12, typed.join(' '));
        await r.call(1, 'ai.plugin.set', { pluginId: CHAT, policy: { providers: 'all', capTokens: 500, askTurns: 6 } }); // back to what the checks below expect
      }

      // GG-turns-change-ends: the same provider and cap with only the turns changed ends the holder's grants (up and down); the same turns again, or a set that
      // omits them, ends nothing; the next grant pays the new number exactly
      g = mint3();
      await r.main('ai.plugin.set', { pluginId: CHAT, policy: { providers: 'all', capTokens: 500, askTurns: 6 } });
      const same = all3(g);
      await r.main('ai.plugin.set', { pluginId: CHAT, policy: { providers: 'all', capTokens: 500 } });
      const omitted = all3(g);
      await r.main('ai.plugin.set', { pluginId: CHAT, policy: { providers: 'all', capTokens: 500, askTurns: 16 } });
      const up = all3(g);
      const at16 = mintFor(r.gg, FIT, CHAT);
      const pays16 = Array.from({ length: 17 }, () => alive(CHAT, at16)).filter(x => x === 'live').length;
      g = mint3();
      await r.main('ai.plugin.set', { pluginId: CHAT, policy: { providers: 'all', capTokens: 500, askTurns: 12 } });
      const down = all3(g);
      const fileAt12 = fs.readFileSync(r.file, 'utf8');
      const at12 = mintFor(r.gg, FIT, CHAT);
      const pays12 = Array.from({ length: 13 }, () => alive(CHAT, at12)).filter(x => x === 'live').length;
      check('GG-turns-change-ends: a change of askTurns alone ends the grants the plugin holds, not the ones it gave (6 to 16, 16 to 12); the same value, or a set without it, ends nothing; the next grant pays 16, then 12; 12 leaves no askTurns in the file',
        same === 'live,live,live' && omitted === 'live,live,live' && up === 'ended,live,ended' && down === 'ended,live,ended' && pays16 === 16 && pays12 === 12 && !fileAt12.includes('askTurns'),
        J({ same, omitted, up, down, pays16, pays12 }));
      check('HA-askturns-no-token: no log line, event or reply of these calls holds a grant token', !/ug_[0-9a-f]{32}/.test(r.logs.join('\n') + J(r.events)), '');
      r.records.set(CHAT, record(CHAT, { ai: false, revoked: true }));
      const vOff = await r.main<AiSettingsView>('ai.get');
      check('HA-askturns-row-off: with AI off for the AI Chat plugin its row still carries askTurns (the page shows the control disabled)', rowOf(vOff, CHAT)?.state === 'revoked' && rowOf(vOff, CHAT)?.askTurns === 12, J(rowOf(vOff, CHAT)));
    }

    // HA-key-write-only
    {
      const r = rig(fake);
      const saved = await r.main<{ ok: boolean; id?: string }>('ai.provider.save', { entry: entry(r), key: `${KEY}\n` });
      const sets = r.secretCalls('vault.secretSet');
      check('HA-key-write-only: a save with a key makes one vault.secretSet { ns: ai, id, value } (the pasted newline trimmed) and the entry has hasKey',
        saved.ok === true && saved.id === 'openai-compatible' && sets.length === 1 && J(sets[0].params) === J({ ns: 'ai', id: 'openai-compatible', value: KEY }) && r.settings.get().providers[0].hasKey === true, J(sets));
      await until(() => r.views().at(-1)?.providers[0]?.hasKey === true);
      const get = await r.main<AiSettingsView>('ai.get');
      check('HA-key-write-only: ai.get and every ai.changed show hasKey and no key text', get.providers[0].hasKey === true && r.views().length > 0 && !J([get, r.views(), r.events]).includes('SENTINEL'), J(r.views().length));
      const before = r.secretCalls().length;
      const again = await r.main<{ ok: boolean }>('ai.provider.save', { entry: { ...entry(r), id: 'openai-compatible', name: 'Renamed' } });
      check('HA-key-write-only: a later save without key makes no secret call and keeps the key', again.ok === true && r.secretCalls().length === before && r.settings.get().providers[0].hasKey === true && r.settings.get().providers[0].name === 'Renamed');
      const badKey = await r.main<{ ok: boolean; reason?: string }>('ai.provider.save', { entry: entry(r, { kind: 'ollama', name: 'Bad' }), key: 'has a space' });
      const emptyKey = await r.main<{ ok: boolean; reason?: string }>('ai.provider.save', { entry: entry(r, { kind: 'ollama', name: 'Bad' }), key: '  ' });
      check('HA-key-write-only: a key that is not header text is bad_key (not bad_params) and nothing is written', badKey.reason === 'bad_key' && emptyKey.reason === 'bad_key' && r.secretCalls().length === before && r.settings.get().providers.length === 1);
      const wrong = await r.call(1, 'ai.provider.save', { entry: entry(r), key: 5 });
      check('HA-key-write-only: a key of another type is bad_params (thrown)', code(wrong) === 'bad_params');
    }

    // HA-key-remove, and a removed provider's id comes back with no key
    {
      const r = rig(fake);
      await r.main('ai.provider.save', { entry: entry(r), key: KEY });
      const id = 'openai-compatible';
      const rm = await r.main<{ ok: boolean }>('ai.provider.save', { entry: { ...entry(r), id }, key: null });
      const del = r.secretCalls('vault.secretDelete');
      check('HA-key-remove: key null makes one vault.secretDelete { ns: ai, id }, clears hasKey and the secret', rm.ok === true && del.length === 1 && J(del[0].params) === J({ ns: 'ai', id }) && r.settings.get().providers[0].hasKey === false && !r.vault.has(`ai:${id}`), J(del));
      await r.main('ai.provider.save', { entry: { ...entry(r), id }, key: KEY });
      await r.main('ai.default.set', { id });
      await r.main('ai.plugin.set', { pluginId: FIT, policy: { providers: id, capTokens: 100 } });
      const n = r.secretCalls('vault.secretDelete').length;
      expectTrue(await r.main('ai.provider.remove', { id }));
      const s = r.settings.get();
      check('HA-key-remove: removing a keyed provider makes a vault.secretDelete { ns: ai, id }; the default clears and a policy that named it goes back to default',
        r.secretCalls('vault.secretDelete').length === n + 1 && !r.vault.has(`ai:${id}`) && s.providers.length === 0 && s.defaultProvider === null && s.plugins[FIT]?.providers === 'default' && s.plugins[FIT]?.capTokens === 100, J(s.plugins));
      await r.main('ai.provider.save', { entry: entry(r) });
      check('HA-key-remove: the id is used again by a keyless provider: no key comes back (hasKey false, nothing in the vault)', r.settings.get().providers[0].id === id && r.settings.get().providers[0].hasKey === false && !r.vault.has(`ai:${id}`));
      const m = r.secretCalls('vault.secretDelete').length;
      await r.main('ai.provider.remove', { id });
      const sent = r.secretCalls('vault.secretDelete').slice(m);
      const gone = await r.main<boolean>('ai.provider.remove', { id });
      check('HA-key-remove: removing a keyless provider sends one best-effort vault.secretDelete { ns: ai, id } (a leftover of an id used before); an unknown id sends none; both answer true',
        gone === true && sent.length === 1 && J(sent[0].params) === J({ ns: 'ai', id }) && r.secretCalls('vault.secretDelete').length === m + 1);
      // the leftover delete never blocks the remove and its failure is ignored (a delete that never answers, a locked keychain)
      await r.main('ai.provider.save', { entry: entry(r) });
      const origDelete = r.cy.handlers['vault.secretDelete'];
      r.cy.handlers['vault.secretDelete'] = () => new Promise(() => {});
      const t0 = Date.now();
      const quick = await r.main<boolean>('ai.provider.remove', { id });
      check('HA-key-remove: a best-effort delete that never answers does not hold the remove', quick === true && Date.now() - t0 < 500 && r.settings.get().providers.length === 0);
      r.cy.handlers['vault.secretDelete'] = () => { throw Object.assign(new Error('locked'), { code: 'keychain_unavailable' }); };
      await r.main('ai.provider.save', { entry: entry(r) });
      check('HA-key-remove: a best-effort delete that fails is ignored', (await r.main<boolean>('ai.provider.remove', { id })) === true && r.settings.get().providers.length === 0);
      r.cy.handlers['vault.secretDelete'] = origDelete;
      // a key that cannot be deleted keeps the provider: the delete comes first
      await r.main('ai.provider.save', { entry: entry(r), key: KEY });
      await r.main('ai.default.set', { id });
      r.state.locked = true;
      const out = await r.main<{ ok: boolean; reason?: string }>('ai.provider.remove', { id });
      const kept = r.settings.get();
      check('HA-key-remove: with the keychain locked the remove answers keychain_unavailable and keeps the provider (hasKey, default) and its key; the failure is logged by its code only',
        out.ok === false && out.reason === 'keychain_unavailable' && kept.providers.length === 1 && kept.providers[0].hasKey === true && kept.defaultProvider === id && r.vault.get(`ai:${id}`) === KEY
        && r.logs.some(l => l === 'ai: key delete failed keychain_unavailable'));
      r.state.locked = false;
      expectTrue(await r.main('ai.provider.remove', { id }));
      check('HA-key-remove: once the keychain is unlocked the same remove deletes the key and the provider', r.settings.get().providers.length === 0 && !r.vault.has(`ai:${id}`));
      // Remove key on a provider that has no key: no keychain call, so a locked keychain cannot fail it
      await r.main('ai.provider.save', { entry: entry(r) });
      const k0 = r.secretCalls().length;
      r.state.locked = true;
      const nokey = await r.main<{ ok: boolean }>('ai.provider.save', { entry: { ...entry(r), id, name: 'Renamed' }, key: null });
      check('HA-key-remove: key null on a provider without a key sends only a best-effort delete, and succeeds with the keychain locked', nokey.ok === true && r.secretCalls().length === k0 + 1 && r.secretCalls().slice(k0).every(c => c.method === 'vault.secretDelete') && r.settings.get().providers[0].name === 'Renamed');
    }

    // HA-key-new-origin: a saved key is never sent to another origin on its own
    {
      const r = rig(fake);
      await r.main('ai.provider.save', { entry: entry(r), key: KEY });
      const id = 'openai-compatible';
      const sets0 = r.secretCalls().length;
      const other = 'http://127.0.0.1:1/v1';
      const refused = await r.main<{ ok: boolean; reason?: string }>('ai.provider.save', { entry: { ...entry(r), id, baseUrl: other, name: 'Moved' } });
      const p0 = r.settings.get().providers[0];
      check('HA-key-new-origin: a keyed provider whose origin changes with no key typed is key_required and nothing changes (address, name, hasKey, key, no secret call)',
        refused.ok === false && refused.reason === 'key_required' && p0.baseUrl === fake.base && p0.name === 'Local LM' && p0.hasKey === true && r.vault.get(`ai:${id}`) === KEY && r.secretCalls().length === sets0, J(refused));
      const scheme = await r.main<{ ok: boolean; reason?: string }>('ai.provider.save', { entry: { ...entry(r), id, baseUrl: fake.base.replace('http:', 'https:') } });
      const port = await r.main<{ ok: boolean; reason?: string }>('ai.provider.save', { entry: { ...entry(r), id, baseUrl: fake.base.replace(/:\d+$/, ':9') } });
      const host = await r.main<{ ok: boolean; reason?: string }>('ai.provider.save', { entry: { ...entry(r), id, baseUrl: fake.base.replace('127.0.0.1', 'localhost') } });
      check('HA-key-new-origin: a change of scheme, port or host each needs the key', [scheme, port, host].every(x => x.ok === false && x.reason === 'key_required') && r.settings.get().providers[0].baseUrl === fake.base);
      const path1 = await r.main<{ ok: boolean }>('ai.provider.save', { entry: { ...entry(r), id, baseUrl: `${fake.base.toUpperCase().replace('HTTP', 'http')}/v2/` } });
      const p1 = r.settings.get().providers[0];
      check('HA-key-new-origin: a change of the path only (and of the case of the host) is saved and keeps the key, with no secret call', path1.ok === true && p1.hasKey === true && p1.baseUrl.endsWith('/v2') && r.vault.get(`ai:${id}`) === KEY && r.secretCalls().length === sets0, p1.baseUrl);
      const withKey = await r.main<{ ok: boolean }>('ai.provider.save', { entry: { ...entry(r), id, baseUrl: other }, key: `${KEY}-2` });
      const p2 = r.settings.get().providers[0];
      check('HA-key-new-origin: the origin changes when a new key comes with it, and the new key is the one saved', withKey.ok === true && p2.baseUrl === other && p2.hasKey === true && r.vault.get(`ai:${id}`) === `${KEY}-2`);
      const dropKey = await r.main<{ ok: boolean }>('ai.provider.save', { entry: { ...entry(r), id, baseUrl: fake.base }, key: null });
      check('HA-key-new-origin: Remove key (null) with a new address is allowed: the provider is keyless and the key is deleted', dropKey.ok === true && r.settings.get().providers[0].hasKey === false && !r.vault.has(`ai:${id}`));
      const keyless = await r.main<{ ok: boolean }>('ai.provider.save', { entry: { ...entry(r), id, baseUrl: other } });
      check('HA-key-new-origin: a provider without a key may change its origin freely', keyless.ok === true && r.settings.get().providers[0].baseUrl === other);
      const long = await r.main<{ ok: boolean; reason?: string }>('ai.provider.save', { entry: entry(r, { name: 'Long' }), key: 'k'.repeat(1025) });
      const max = await r.main<{ ok: boolean }>('ai.provider.save', { entry: entry(r, { name: 'Max' }), key: 'k'.repeat(1024) });
      check('HA-key-length: a key of 1025 characters is bad_key (not keychain_unavailable, not bad_params) and writes nothing; 1024 is saved (cynod\'s limit)', long.ok === false && long.reason === 'bad_key' && max.ok === true && r.secretCalls('vault.secretSet').filter(c => (c.params as { value: string }).value.length === 1025).length === 0);
    }

    // HA-plugin-default: a plugin whose policy names one provider has that provider as its default
    {
      const r = rig(fake);
      await r.main('ai.provider.save', { entry: entry(r, { name: 'A', models: [{ id: 'm-a', tools: true, maxContext: null }], defaultModel: 'm-a' }) });
      await r.main('ai.provider.save', { entry: entry(r, { name: 'B', models: [{ id: 'm-b', tools: true, maxContext: null }], defaultModel: 'm-b' }) });
      await r.main('ai.default.set', { id: 'openai-compatible' });
      await r.main('ai.plugin.set', { pluginId: FIT, policy: { providers: 'openai-compatible-2', capTokens: null } });
      const infos = r.svc.providersFor(FIT);
      fake.script('POST', '/chat/completions', completion(5, 5));
      const n = fake.requests.length;
      const ev = await chat(r, FIT, 'x1');
      const body = fake.requests[n]?.body as { model?: string } | undefined;
      check('HA-plugin-default: with a policy that names exactly one provider it is the plugin\'s default (isDefault) and a chat without provider goes to it, with its default model',
        infos.length === 1 && infos[0].id === 'openai-compatible-2' && infos[0].isDefault === true && ev.at(-1)?.type === 'end' && !ev.some(e => e.type === 'error') && body?.model === 'm-b', J([infos.map(i => [i.id, i.isDefault]), body?.model]));
      await r.main('ai.plugin.set', { pluginId: CHAT, policy: { providers: 'all', capTokens: null } });
      const all = r.svc.providersFor(CHAT);
      check('HA-plugin-default: with all providers the user\'s default stays the default', all.length === 2 && all.find(i => i.isDefault)?.id === 'openai-compatible');
    }

    // HA-lookup-preflight: the key-over-http address lookup of a request is bounded and honours the abort
    {
      const hang: typeof import('./ai/localaddr').resolveHost = () => new Promise(() => {});
      const r = rig(fake, { svcResolve: hang });
      await r.main('ai.provider.save', { entry: entry(r), key: KEY }); // http://127.0.0.1: the save-time check is a literal, the stub is the service's
      await r.main('ai.default.set', { id: 'openai-compatible' });
      await r.main('ai.plugin.set', { pluginId: FIT, policy: { providers: 'default', capTokens: null } });
      const t0 = Date.now();
      const ev = await chat(r, FIT, 'h1');
      const took = Date.now() - t0;
      const err = ev.find(e => e.type === 'error') as { code?: string } | undefined;
      check('HA-lookup-preflight: a lookup that never answers ends the request in about 1.5 s as an error (the key is not read, not sent)', err?.code === 'no_provider' && took >= 1400 && took < 3500 && r.secretCalls('vault.secretGet').length === 0, `${took} ms ${J(err)}`);
      const ev2: AiEvent[] = [];
      const t1 = Date.now();
      const done = new Promise<void>(d => r.svc.start(FIT, { id: 'h2', messages: [{ role: 'user', content: 'hi' }] } as AiChatRequest, e => { ev2.push(e); if (e.type === 'end') d(); }));
      await sleep(100);
      r.svc.abort(FIT, 'h2');
      await done;
      check('HA-lookup-preflight: an abort during the lookup ends the request at once, aborted', ev2.at(-1)?.type === 'end' && (ev2.at(-1) as { reason?: string }).reason === 'aborted' && Date.now() - t1 < 800 && r.secretCalls('vault.secretGet').length === 0, `${Date.now() - t1} ms ${J(ev2)}`);
    }

    // HA-key-pending: while a new key is being written the entry is not hasKey (not with the new address either); it is hasKey only after the write
    {
      const r = rig(fake);
      await r.main('ai.provider.save', { entry: entry(r), key: KEY });
      const id = 'openai-compatible';
      const during: { hasKey: boolean; baseUrl: string }[] = [];
      let release = (): void => {};
      r.cy.handlers['vault.secretSet'] = p => {
        const e = r.settings.get().providers[0];
        during.push({ hasKey: e.hasKey, baseUrl: e.baseUrl });
        const { ns, id: i, value } = p as { ns: string; id: string; value: string };
        return new Promise<boolean>(done => { release = () => { r.vault.set(`${ns}:${i}`, value); done(true); }; });
      };
      const pending = r.main<{ ok: boolean }>('ai.provider.save', { entry: { ...entry(r), id, baseUrl: `${fake.base}/v2` }, key: `${KEY}-2` });
      await until(() => during.length === 1);
      const mid = r.settings.get().providers[0];
      release();
      const done = await pending;
      const end = r.settings.get().providers[0];
      check('HA-key-pending: during the key write the entry has the new address and hasKey false (not the old key at the new address); after it hasKey is true',
        done.ok === true && during.length === 1 && during[0].hasKey === false && during[0].baseUrl.endsWith('/v2') && mid.hasKey === false && end.hasKey === true && r.vault.get(`ai:${id}`) === `${KEY}-2`, J([during, mid.hasKey, end.hasKey]));
    }

    // HA-lookup-bounded: a lookup that never answers does not hold ai.get; the provider is not local, and the lookup is not repeated within the cache time
    {
      let lookups = 0;
      const r = rig(fake, { resolve: () => { lookups++; return new Promise(() => {}); } });
      await r.main('ai.provider.save', { entry: entry(r) });
      const t0 = Date.now();
      const v = await r.main<AiSettingsView>('ai.get');
      const took = Date.now() - t0;
      const t1 = Date.now();
      await r.main<AiSettingsView>('ai.get');
      check('HA-lookup-bounded: ai.get answers within about 1.5 s with local false when the address lookup hangs, and neither it nor the next ai.get starts a second lookup',
        v.providers[0].local === false && took < 3500 && lookups === 1 && Date.now() - t1 < 500, `${took} ms ${lookups} lookups`);
    }

    // HA-locked: a key that cannot be written changes nothing
    {
      const r = rig(fake);
      r.state.locked = true;
      const first = await r.main<{ ok: boolean; reason?: string }>('ai.provider.save', { entry: entry(r), key: KEY });
      check('HA-locked: a new provider whose key cannot be written answers keychain_unavailable and is not added', first.ok === false && first.reason === 'keychain_unavailable' && r.settings.get().providers.length === 0);
      r.state.locked = false;
      await r.main('ai.provider.save', { entry: entry(r) }); // keyless, local
      r.state.locked = true;
      const edit = await r.main<{ ok: boolean; reason?: string }>('ai.provider.save', { entry: { ...entry(r), id: 'openai-compatible', name: 'Changed' }, key: KEY });
      const p = r.settings.get().providers[0];
      check('HA-locked: an edit whose key cannot be written goes back as it was (name, hasKey false)', edit.reason === 'keychain_unavailable' && p.name === 'Local LM' && p.hasKey === false);
      r.state.locked = false;
      await r.main('ai.provider.save', { entry: { ...entry(r), id: 'openai-compatible' }, key: KEY });
      r.state.locked = true;
      const rmKey = await r.main<{ ok: boolean; reason?: string }>('ai.provider.save', { entry: { ...entry(r), id: 'openai-compatible', name: 'Changed' }, key: null });
      const rpKey = await r.main<{ ok: boolean; reason?: string }>('ai.provider.save', { entry: { ...entry(r), id: 'openai-compatible', name: 'Changed' }, key: `${KEY}-2` });
      const q = r.settings.get().providers[0];
      check('HA-locked: Remove key and Replace key with the keychain locked change nothing: the old key is still the provider\'s (hasKey, name)',
        rmKey.reason === 'keychain_unavailable' && rpKey.reason === 'keychain_unavailable' && q.hasKey === true && q.name === 'Local LM' && r.vault.get('ai:openai-compatible') === KEY);
      const dk = await r.main<{ ok: boolean; reason?: string }>('ai.dataKey.set', { key: DATA_KEY });
      check('HA-locked: the data key with the keychain locked is keychain_unavailable and the flag stays false', dk.ok === false && dk.reason === 'keychain_unavailable' && r.settings.get().dataKeySet === false);
    }

    // HA-key-late-write: a key write that times out (keychain_unavailable) but lands later must not leave the old address with hasKey true
    {
      const r = rig(fake);
      const id = 'openai-compatible';
      const other = 'http://127.0.0.1:1/v1';
      await r.main('ai.provider.save', { entry: entry(r), key: KEY });
      let late: (() => void) | null = null;
      r.cy.handlers['vault.secretSet'] = p => {
        const { ns, id: i, value } = p as { ns: string; id: string; value: string };
        late = () => { r.vault.set(`${ns}:${i}`, value); };
        throw Object.assign(new Error('keychain did not answer'), { code: 'keychain_unavailable' });
      };
      const moved = await r.main<{ ok: boolean; reason?: string }>('ai.provider.save', { entry: { ...entry(r), id, baseUrl: other }, key: 'KEY-NEW-9876543210' });
      (late as (() => void) | null)?.(); // the user answers the keychain prompt after cynod gave up
      const e1 = r.settings.get().providers[0];
      check('HA-key-late-write: a key write that fails with the origin changed restores the old address with hasKey false (a late write must not reach it)',
        moved.reason === 'keychain_unavailable' && e1.baseUrl === fake.base && e1.hasKey === false, J([moved, e1.baseUrl, e1.hasKey]));
      const sent = r.vault.get(`ai:${id}`);
      await r.main('ai.default.set', { id });
      fake.script('POST', '/chat/completions', completion(1, 1));
      const n0 = fake.requests.length;
      const ev = await chat(r, FIT, 'late-1');
      const sentKey = JSON.stringify(fake.requests.slice(n0));
      check('HA-key-late-write: the late key is in the vault but the next request does not send it to the old address',
        sent === 'KEY-NEW-9876543210' && !sentKey.includes('KEY-NEW') && !sentKey.includes('9876543210'), J([ev.slice(-1), fake.requests.length - n0]));
      // the same origin: the user's own key at the same address, the entry stays as it was
      const r2 = rig(fake);
      await r2.main('ai.provider.save', { entry: entry(r2), key: KEY });
      r2.cy.handlers['vault.secretSet'] = () => { throw Object.assign(new Error('x'), { code: 'keychain_unavailable' }); };
      const same = await r2.main<{ ok: boolean; reason?: string }>('ai.provider.save', { entry: { ...entry(r2), id, name: 'Renamed' }, key: `${KEY}-2` });
      check('HA-key-late-write: with the same origin a failed write goes back as it was (hasKey stays true)', same.reason === 'keychain_unavailable' && r2.settings.get().providers[0].hasKey === true && r2.settings.get().providers[0].name === 'Local LM');
    }

    // HA-test-words: the reason and the board's words for every line Test connection can end with
    {
      const r = rig(fake);
      await r.main('ai.provider.save', { entry: entry(r), key: KEY });
      const id = 'openai-compatible';
      const run = async (reply: FakeReply | null): Promise<AiTestResult> => { if (reply) fake.script('GET', '/models', reply); return r.main<AiTestResult>('ai.provider.test', { id }); };
      const body = (status: number, text = 'x'): FakeReply => ({ status, chunks: [text] });
      const T = {
        key: 'The provider rejected the key. Replace the key and test again.',
        rate: 'The provider refused the request (rate limit or billing).',
        server: 'The provider answered with a server error. Try again later.',
        rejected: 'The provider rejected the request. Check the address and test again.',
        down: 'Nothing answered at this address. Check that the provider is running and that the address is right.',
        notLocal: 'This is not a local address, and the host is not trusted. Check the address, or choose “I trust this host”.',
        locked: 'The OS keychain is locked, so the AI provider key cannot be read. Unlock it and try again.',
        notProvider: 'The address answered, but not like an AI provider. Check the address.',
        noKey: 'No key is stored for this provider. Add the key and test again.',
        unreadable: 'The key could not be read from the OS keychain. Replace the key and test again.',
        insecure: 'This AI provider would send its key over plain http to a host outside this machine and network. Use an https address.',
      };
      const t401 = await run(body(401, `bad key ${KEY}`)), t403 = await run(body(403));
      check('HA-test-words: a 401 or 403 with a key is key_rejected with the board\'s wrong-key text, and the text holds neither the key nor the address',
        t401.ok === false && t401.reason === 'key_rejected' && t401.text === T.key && t403.reason === 'key_rejected' && !J([t401, t403]).includes('SENTINEL') && !t401.text.includes('127.0.0.1'), J(t401));
      const t429 = await run(body(429)), t402 = await run(body(402));
      check('HA-test-words: 429 and 402 are rate_limited', t429.reason === 'rate_limited' && t429.text === T.rate && t402.reason === 'rate_limited');
      const t500 = await run(body(500)), t529 = await run(body(529)), t503 = await run(body(503));
      check('HA-test-words: 5xx (529 included) is server_error', [t500, t529, t503].every(t => t.reason === 'server_error' && t.text === T.server && t.ok === false));
      const t400 = await run(body(400)), t418 = await run(body(418));
      check('HA-test-words: any other 4xx is rejected', t400.reason === 'rejected' && t400.text === T.rejected && t418.reason === 'rejected');
      const t404 = await run(body(404)), tBad = await run({ status: 200, headers: { 'content-type': 'application/json' }, chunks: ['{"nope":1}'] });
      check('HA-test-words: a 404 on the list, or a 200 that is no model list, is not_a_provider', t404.reason === 'not_a_provider' && t404.text === T.notProvider && tBad.reason === 'not_a_provider');
      const ok9 = await run(modelsJson(9)), ok1 = await run(modelsJson(1)), ok0 = await run(modelsJson(0));
      check('HA-test-words: Connected with the model count: 9 models, 1 model, none',
        ok9.ok && ok9.reason === 'ok' && ok9.text === 'Connected. 9 models found.' && ok9.models === 9 && ok1.text === 'Connected. 1 model found.' && ok0.ok && ok0.text === 'Connected, but the provider lists no models. Add a model by hand.', J([ok9, ok1, ok0]).slice(0, 200));
      // a provider without a key: a 401 is the address's fault, not the key's
      const rk = rig(fake);
      await rk.main('ai.provider.save', { entry: entry(rk) });
      fake.script('GET', '/models', body(401));
      const t401k = await rk.main<AiTestResult>('ai.provider.test', { id });
      check('HA-test-words: a 401 from a provider without a key is rejected (not the key)', t401k.reason === 'rejected' && t401k.text === T.rejected);
      // nothing answers: a closed port, and the text names no address
      const rd = rig(fake);
      await rd.main('ai.provider.save', { entry: entry(rd, { baseUrl: 'http://127.0.0.1:1' }) });
      const down = await rd.main<AiTestResult>('ai.provider.test', { id });
      check('HA-test-words: a closed port is unreachable with the board\'s nothing-answers text, without the address', down.ok === false && down.reason === 'unreachable' && down.text === T.down && !J(down).includes('127.0.0.1') && !down.text.includes(':1'), J(down));
      // the key problems
      r.vault.delete(`ai:${id}`);
      const noKey = await run(null);
      r.vault.set(`ai:${id}`, KEY);
      r.state.locked = true;
      const locked = await run(null);
      r.state.locked = false;
      r.state.getError = 'internal';
      const unreadable = await run(null);
      r.state.getError = '';
      check('HA-test-words: no stored key is no_key, a locked keychain is locked, any other read failure is unreadable (the board\'s words)',
        noKey.reason === 'no_key' && noKey.text === T.noKey && locked.reason === 'locked' && locked.text === T.locked && unreadable.reason === 'unreadable' && unreadable.text === T.unreadable, J([noKey, locked, unreadable]));
      // a provider the settings file holds with a key at a plain-http host outside the network (a hand-edited file): the key is not read, not sent
      const rs = rig(fake);
      await rs.settings.saveProvider({ kind: 'openai-compatible', name: 'Far', baseUrl: 'http://93.184.216.34:9', models: [], defaultModel: null, trusted: true, keyed: false });
      rs.settings.setHasKey('openai-compatible', true);
      rs.vault.set('ai:openai-compatible', KEY);
      const insecure = await rs.main<AiTestResult>('ai.provider.test', { id });
      check('HA-test-words: a key over plain http to a host outside the network is insecure and the key is not read from the keychain', insecure.reason === 'insecure' && insecure.text === T.insecure && rs.secretCalls('vault.secretGet').length === 0, J(insecure));
      const rn = rig(fake);
      await rn.settings.saveProvider({ kind: 'openai-compatible', name: 'Far', baseUrl: 'http://93.184.216.34:9', models: [], defaultModel: null, trusted: true, keyed: false });
      const raw = JSON.parse(fs.readFileSync(path.join(dir, `s${seq}`, 'ai', 'settings.json'), 'utf8')) as { providers: { trusted: boolean }[] };
      raw.providers[0].trusted = false; // trust taken back by hand: http to a non-local host is refused by the request itself
      fs.writeFileSync(path.join(dir, `s${seq}`, 'ai', 'settings.json'), J(raw));
      const rn2 = rig(fake, { file: path.join(dir, `s${seq}`, 'ai', 'settings.json') });
      const notLocal = await rn2.main<AiTestResult>('ai.provider.test', { id });
      check('HA-test-words: an untrusted http host outside the network is not_local with the board\'s words', notLocal.reason === 'not_local' && notLocal.text === T.notLocal, J(notLocal));
      const unknown = await r.call(1, 'ai.provider.test', { id: 'nope' });
      check('HA-test-words: an unknown provider is not_found', code(unknown) === 'not_found');
    }

    // HA-models: Fetch list
    {
      const r = rig(fake);
      await r.main('ai.provider.save', { entry: entry(r, { kind: 'anthropic', name: 'A', baseUrl: fake.base }), key: KEY });
      fake.script('GET', '/v1/models', modelsJson(3));
      const n = fake.requests.length;
      const m = await r.main<{ ok: boolean; models?: { id: string }[]; truncated?: boolean }>('ai.provider.models', { id: 'anthropic' });
      check('HA-models: the Anthropic list asks for a page of 1000 (not the default 20) and answers the models', m.ok === true && m.models?.length === 3 && m.truncated === false && fake.requests[n].path === '/v1/models?limit=1000', fake.requests[n]?.path);
      await r.main('ai.provider.save', { entry: entry(r) });
      fake.script('GET', '/models', modelsJson(600));
      const big = await r.main<{ ok: boolean; models?: unknown[]; truncated?: boolean }>('ai.provider.models', { id: 'openai-compatible' });
      check('HA-models: a list of more than 512 models is cut to 512 and says truncated', big.ok === true && big.models?.length === 512 && big.truncated === true);
      fake.script('GET', '/models', { status: 401, chunks: [`bad ${KEY}`] });
      const bad = await r.main<{ ok: boolean; reason?: string; text?: string }>('ai.provider.models', { id: 'openai-compatible' });
      check('HA-models: a failure answers the reason and the board\'s text, no key', bad.ok === false && bad.reason === 'rejected' && !J(bad).includes('SENTINEL'), J(bad));
      check('HA-models: an unknown provider is not_found', code(await r.call(1, 'ai.provider.models', { id: 'nope' })) === 'not_found');
    }

    // HA-model-hand: a model the user added by hand keeps its flag (it survives a save, a reload of the file and a fetch); a plugin never sees it
    {
      const file = path.join(dir, 'hand', 'ai', 'settings.json');
      const r = rig(fake, { file });
      const models = [{ id: 'm-1', tools: true, maxContext: null, hand: false }, { id: 'mine', tools: false, maxContext: 4096, hand: true }];
      await r.main('ai.provider.save', { entry: entry(r, { models }) });
      type View = { providers: { id: string; models: { id: string; hand: boolean }[] }[] };
      const flags = (v: View): string => J(v.providers[0]?.models.map(m => [m.id, m.hand]));
      check('HA-model-hand: the saved view carries the flag of each model', flags(await r.main<View>('ai.get')) === J([['m-1', false], ['mine', true]]), flags(await r.main<View>('ai.get')));
      const again = rig(fake, { file }); // the file is read again, as at the next start
      check('HA-model-hand: the flag survives a reload of the settings file', flags(await again.main<View>('ai.get')) === J([['m-1', false], ['mine', true]]), flags(await again.main<View>('ai.get')));
      fake.script('GET', '/models', modelsJson(2));
      const got = await again.main<{ ok: boolean; models?: { id: string; hand: boolean }[] }>('ai.provider.models', { id: 'openai-compatible' });
      check('HA-model-hand: a fetched model is not by hand, and the fetch changes nothing stored', got.ok === true && got.models!.every(m => m.hand === false)
        && flags(await again.main<View>('ai.get')) === J([['m-1', false], ['mine', true]]), J(got));
      await again.main('ai.default.set', { id: 'openai-compatible' }); // a plugin on the default policy sees the default provider
      check('HA-model-hand: a plugin sees id, tools and maxContext only', J(again.svc.providersFor(CHAT)[0]?.models) === J([{ id: 'm-1', tools: true, maxContext: null }, { id: 'mine', tools: false, maxContext: 4096 }]), J(again.svc.providersFor(CHAT)[0]?.models));
      // A file from before the flag loads as false; a flag that is not a boolean drops the provider (the rest of the file is kept).
      const old = path.join(dir, 'hand-old', 'ai', 'settings.json');
      fs.mkdirSync(path.dirname(old), { recursive: true });
      const prov = (id: string, hand: unknown) => ({ id, kind: 'openai-compatible', name: id, baseUrl: 'http://127.0.0.1:1', models: [{ id: 'x', tools: true, maxContext: null, ...(hand === undefined ? {} : { hand }) }], defaultModel: 'x', trusted: false, hasKey: false });
      fs.writeFileSync(old, J({ version: 1, providers: [prov('old', undefined), prov('yes', true), prov('odd', 'yes')], defaultProvider: 'old', plugins: {}, prices: {}, dataKeySet: false }));
      const loaded = rig(fake, { file: old });
      const lv = await loaded.main<View>('ai.get');
      check('HA-model-hand: a file without the flag loads as false, a non-boolean flag drops that provider only', J(lv.providers.map(p => [p.id, p.models[0].hand])) === J([['old', false], ['yes', true]]), J(lv.providers.map(p => [p.id, p.models[0].hand])));
    }

    // HA-url-rules: the save answers the board's three errors (the rules live in AiSettingsStore; this is the page's path)
    {
      const r = rig(fake);
      const save = (o: Record<string, unknown>, key?: string | null) => r.main<{ ok: boolean; reason?: string }>('ai.provider.save', { entry: entry(r, { models: [], defaultModel: null, ...o }), ...(key !== undefined ? { key } : {}) });
      const far = 'http://93.184.216.34:8080/v1', farS = 'https://93.184.216.34/v1';
      const rs = [
        await save({ baseUrl: farS }), await save({ baseUrl: far }), await save({ baseUrl: farS, trusted: true }), await save({ baseUrl: far, trusted: true }),
        await save({ baseUrl: far, trusted: true }, KEY), await save({ baseUrl: farS }, KEY),
        await save({ baseUrl: 'https://user:pw@93.184.216.34/v1' }, KEY), await save({ baseUrl: `${farS}?a=1` }, KEY), await save({ baseUrl: `${farS}#x` }, KEY), await save({ baseUrl: `${farS}?` }, KEY),
        await save({ baseUrl: 'http://192.168.1.20:1234/v1' }, KEY), await save({ baseUrl: 'ftp://93.184.216.34/v1' }),
      ];
      const reasons = rs.map(x => (x.ok ? 'ok' : x.reason));
      check('HA-url-rules: a keyless address outside the network needs "I trust this host" (https too); a key over plain http outside the network is bad_url; credentials, ? and # are bad_url; a local http address takes a key',
        J(reasons) === J(['needs_trust', 'needs_trust', 'ok', 'ok', 'bad_url', 'ok', 'bad_url', 'bad_url', 'bad_url', 'bad_url', 'ok', 'bad_url']), reasons.join());
      check('HA-url-rules: a refused save writes no key to the keychain (only the two keyed saves that were accepted did)', r.secretCalls('vault.secretSet').length === 2 && r.vault.size === 2 && r.settings.get().providers.filter(p => p.hasKey).length === 2);
      const full = rig(fake);
      for (let i = 0; i < 16; i++) await full.main('ai.provider.save', { entry: entry(full, { name: `P${i}` }) });
      const over = await full.main<{ ok: boolean; reason?: string }>('ai.provider.save', { entry: entry(full, { name: 'P17' }), key: KEY });
      check('HA-url-rules: a 17th provider is bad_params and its key is not written', over.reason === 'bad_params' && full.settings.get().providers.length === 16 && full.secretCalls('vault.secretSet').length === 0);
      const view = await full.main<AiSettingsView>('ai.get');
      check('HA-view: the providers carry local (127.0.0.1 is local) and the view has the prices, the reset day and no key state but hasKey',
        view.providers.length === 16 && view.providers.every(p => p.local === true && p.hasKey === false) && view.prices.asOf === '2026-10-30' && Object.keys(view.prices.entries).length > 0 && view.prices.overridden === false
        && view.resetsOn === '2026-11-01' && view.dataKeySet === false && view.defaultProvider === null);
      const rem = rig(fake);
      await rem.main('ai.provider.save', { entry: entry(rem, { baseUrl: farS, trusted: true }) });
      check('HA-view: a provider outside the network has local false', (await rem.main<AiSettingsView>('ai.get')).providers[0].local === false);
    }

    // HA-rows: the plugins that declare AI, their grant, policy and use
    {
      const r = rig(fake);
      await r.main('ai.provider.save', { entry: entry(r) });
      await r.main('ai.default.set', { id: 'openai-compatible' });
      const v0 = await r.main<AiSettingsView>('ai.get');
      check('HA-rows: only plugins whose manifest declares ai are rows, in the registry order, with their colour class; granted is allowed',
        v0.plugins.map(p => p.pluginId).join() === `${FIT},${CHAT}` && v0.plugins.every(p => p.state === 'allowed' && p.colorClass === 'c-x' && p.pct === null && p.stopped === false && p.policy.providers === 'default' && p.policy.capTokens === null), J(v0.plugins.map(p => p.pluginId)));
      r.records.set(FIT, record(FIT, { ai: false, revoked: true }));
      r.records.delete(CHAT);
      const v1 = await r.main<AiSettingsView>('ai.get');
      r.records.set(CHAT, record(CHAT, { ai: false }));
      const v2 = await r.main<AiSettingsView>('ai.get');
      check('HA-rows: a revoked AI grant is revoked, and so are a missing record and a declared-but-not-granted one (there is no locked row)',
        v1.plugins[0].state === 'revoked' && v1.plugins[1].state === 'revoked' && v2.plugins[1].state === 'revoked');
      const seen = r.views().length;
      r.records.set(FIT, record(FIT, { ai: true }));
      for (const f of r.fns.grants) f();
      check('HA-rows: a grant change pushes ai.changed to the main window with the row allowed again (the re-grant itself is privacy.allow)',
        await until(() => r.views().length > seen && r.views().at(-1)!.plugins[0].state === 'allowed') && r.events.filter(e => e.ev === 'ai.changed').every(e => e.wc === 1));
      await r.main('ai.plugin.set', { pluginId: FIT, policy: { providers: 'all', capTokens: 1000 } });
      r.usage.record(FIT, 'p', 'm', { input: 500, output: 300, estimated: false }, 0.1);
      const at80 = (await r.main<AiSettingsView>('ai.get')).plugins[0];
      r.usage.record(FIT, 'p', 'm', { input: 150, output: 50, estimated: true }, null);
      const at100 = (await r.main<AiSettingsView>('ai.get')).plugins[0];
      check('HA-rows: pct and stopped follow the month\'s tokens and the cap (80 % not stopped; 100 % stopped), and the policy is carried',
        at80.pct === 80 && at80.stopped === false && at100.pct === 100 && at100.stopped === true && at100.policy.providers === 'all' && at100.policy.capTokens === 1000, J([at80.pct, at100.pct]));
      check('HA-rows: the week and month rows count the requests, say estimated, and count the request with no price (unpriced) so the cost is partial',
        at80.month.requests === 1 && at80.month.unpriced === 0 && at100.month.requests === 2 && at100.month.unpriced === 1 && at100.month.costUsd === 0.1 && at100.month.estimated === true && at100.week.requests === 2, J(at100.month));
      check('HA-rows: the push after a recorded request reaches the page (usage.onChange)', await until(() => r.views().at(-1)?.plugins[0].pct === 100));
      r.usage.forgetPlugin(FIT);
      r.usage.record(FIT, 'p', 'm', { input: 5000, output: 5000, estimated: false }, null);
      check('HA-rows: over the cap the percent stays 100', (await r.main<AiSettingsView>('ai.get')).plugins[0].pct === 100);
    }

    // HA-validation: default, policy, prices
    {
      const r = rig(fake);
      await r.main('ai.provider.save', { entry: entry(r) });
      const c = async (m: string, p: unknown) => code(await r.call(1, m, p));
      const codes = [
        await c('ai.default.set', { id: 'nope' }), await c('ai.default.set', { id: 7 }), await c('ai.default.set', {}),
        await c('ai.plugin.set', { pluginId: PLAIN, policy: { providers: 'all', capTokens: null } }), await c('ai.plugin.set', { pluginId: 'dev.unknown', policy: { providers: 'all', capTokens: null } }),
        await c('ai.plugin.set', { pluginId: FIT, policy: { providers: 'nope', capTokens: null } }), await c('ai.plugin.set', { pluginId: FIT, policy: { providers: 'all', capTokens: 0 } }),
        await c('ai.plugin.set', { pluginId: FIT, policy: { providers: 'all', capTokens: 1.5 } }), await c('ai.plugin.set', { pluginId: FIT, policy: { providers: 'all', capTokens: '5' } }),
        await c('ai.plugin.set', { pluginId: FIT, policy: {} }),
      ];
      check('HA-validation: an unknown default, a plugin without ai, an unknown provider and a cap that is not a positive whole number are refused (never a silent no cap), and so is a policy with no field',
        J(codes) === J(['not_found', 'bad_params', 'bad_params', 'not_found', 'not_found', 'bad_params', 'bad_params', 'bad_params', 'bad_params', 'bad_params']) && r.settings.get().plugins[FIT] === undefined, codes.join());
      await r.main('ai.plugin.set', { pluginId: FIT, policy: { providers: 'openai-compatible', capTokens: 2_000_000 } });
      await r.main('ai.plugin.set', { pluginId: FIT, policy: { providers: 'default', capTokens: null } });
      check('HA-validation: a valid policy is stored and a null cap clears the cap', r.settings.get().plugins[FIT]?.capTokens === null && r.settings.get().plugins[FIT]?.providers === 'default');
      await r.main('ai.default.set', { id: 'openai-compatible' });
      const d1 = r.settings.get().defaultProvider;
      await r.main('ai.default.set', { id: null });
      check('HA-validation: the default is set and cleared', d1 === 'openai-compatible' && r.settings.get().defaultProvider === null);
      const P = { inUsdPerMTok: 1.5, outUsdPerMTok: 7 };
      await r.main('ai.prices.set', { prices: { 'openai-compatible:my-model': P, 'anthropic:claude-x': P } });
      const withP = await r.main<AiSettingsView>('ai.get');
      const badP = [await c('ai.prices.set', { prices: { 'ollama:x': P } }), await c('ai.prices.set', { prices: { 'anthropic:': P } }), await c('ai.prices.set', { prices: { 'anthropic:x': { inUsdPerMTok: -1, outUsdPerMTok: 1 } } }),
        await c('ai.prices.set', { prices: { 'anthropic:x': { inUsdPerMTok: 'a', outUsdPerMTok: 1 } } }), await c('ai.prices.set', { prices: 5 }), await c('ai.prices.set', {})];
      check('HA-validation: prices are set (kept apart from the bundled list, overridden true), and bad keys or numbers are bad_params without a change',
        Object.keys(withP.prices.overrides).length === 2 && withP.prices.overridden === true && !('openai-compatible:my-model' in withP.prices.entries)
        && badP.every(x => x === 'bad_params') && Object.keys(r.settings.get().prices).length === 2, badP.join());
      await r.main('ai.prices.set', { prices: null });
      check('HA-validation: null puts the bundled prices back', Object.keys(r.settings.get().prices).length === 0 && (await r.main<AiSettingsView>('ai.get')).prices.overridden === false);
      check('HA-validation: a policy that names a provider that is not saved (a race with its removal) is bad_params', code(await r.call(1, 'ai.plugin.set', { pluginId: FIT, policy: { providers: 'gone', capTokens: null } })) === 'bad_params');
    }

    // HA-patch: ai.plugin.set and ai.prices.set change only what the request names. The page draws a row, and a save on its way makes that row old: a request that carried the
    // drawn siblings too put an old cap, provider or price back.
    {
      const r = rig(fake);
      await r.main('ai.provider.save', { entry: entry(r) });
      const set = async (pluginId: string, policy: unknown) => code(await r.call(1, 'ai.plugin.set', { pluginId, policy }, false));
      const pol = (id: string) => { const x = r.settings.get().plugins[id]; return x === undefined ? 'none' : `${x.providers}/${x.capTokens}/${r.settings.askTurnsOf(id)}`; };
      const onDisk = () => (JSON.parse(fs.readFileSync(r.file, 'utf8')) as { plugins: Record<string, unknown> }).plugins[CHAT];
      const first = [await set(CHAT, { capTokens: 1000 }), pol(CHAT), await set(FIT, { providers: 'all' }), pol(FIT)];
      check('HA-patch-first: a request with only a cap, or only a provider, for a plugin with no saved policy saves it beside the defaults',
        J(first) === J(['ok', 'default/1000/12', 'ok', 'all/null/12']), J(first));
      const steps: string[] = [];
      for (const policy of [{ askTurns: 6 }, { providers: 'all' }, { capTokens: 900 }, { askTurns: 9 }, { capTokens: null }, { providers: 'openai-compatible' }, { capTokens: 70, askTurns: 8 }]) steps.push(`${await set(CHAT, policy)} ${pol(CHAT)}`);
      check('HA-patch: a request with one field changes that field and keeps the saved others, in the store and in the file (a null cap clears the cap only); two fields change two',
        J(steps) === J(['ok default/1000/6', 'ok all/1000/6', 'ok all/900/6', 'ok all/900/9', 'ok all/null/9', 'ok openai-compatible/null/9', 'ok openai-compatible/70/8'])
        && J(onDisk()) === J({ providers: 'openai-compatible', capTokens: 70, askTurns: 8 }), J([steps, onDisk()]));
      const alive = (token: string): string => { const x = r.gg.spend(CHAT, token); if (x.ok) { x.release(); return 'live'; } return x.why; };
      const g = mintFor(r.gg, FIT, CHAT);
      const bads: unknown[] = [{}, { askTurns: undefined }, { provider: 'all' }, { capTokens: 5, cap: 5 }, { providers: undefined }, { capTokens: undefined }, { capTokens: 5, providers: undefined }, { providers: null }, { providers: 'nope' }, { providers: 7 },
        { capTokens: 0 }, { capTokens: 1.5 }, { capTokens: '5' }, { askTurns: null }, { askTurns: 31 }, { capTokens: 5, askTurns: 31 }, { providers: 'all', capTokens: 0 }, 'all', null, undefined,
        JSON.parse('{"__proto__":{"providers":"claude-cli"},"capTokens":5}')]; // JSON.parse makes __proto__ an own field: an unknown one, never the provider
      const badCodes: string[] = [];
      for (const b of bads) badCodes.push(await set(CHAT, b));
      check('HA-patch-bad: no field, an unknown field, a provider or cap that is there but undefined, and a bad value beside a good one are bad_params; nothing is saved and no grant ends',
        badCodes.every(x => x === 'bad_params') && pol(CHAT) === 'openai-compatible/70/8' && alive(g) === 'live', J([badCodes, pol(CHAT)]));
      // the grants a plugin holds: a field sent again as it is saved ends none; each changed field alone does
      const same = [await set(CHAT, { capTokens: 70 }), await set(CHAT, { providers: 'openai-compatible' }), await set(CHAT, { askTurns: 8 }), alive(g)];
      const ends: string[] = [];
      for (const policy of [{ capTokens: 71 }, { providers: 'all' }, { askTurns: 9 }]) { const t = mintFor(r.gg, FIT, CHAT), was = alive(t); await set(CHAT, policy); ends.push(`${was}>${alive(t) === 'live' ? 'live' : 'ended'}`); }
      check('HA-patch-grants: one field sent again as saved ends no grant; a change of the cap, the provider or the turns alone ends the grants the plugin holds',
        J(same) === J(['ok', 'ok', 'ok', 'live']) && ends.every(x => x === 'live>ended') && pol(CHAT) === 'all/71/9', J([same, ends, pol(CHAT)]));

      // The gesture for Claude Code: a request without a provider keeps the saved one, so it can never turn Claude Code on; one that names it is gated as before
      r.settings.setPolicy(FIT, { providers: 'claude-cli', capTokens: null, askTurns: 12 });
      const onCli = [await set(FIT, { capTokens: 4000 }), pol(FIT)];
      r.settings.setPolicy(FIT, { providers: 'all', capTokens: 4000, askTurns: 12 });
      const notCli = [await set(FIT, { capTokens: 5000 }), pol(FIT)];
      check('HA-patch-gesture: a request with only a cap needs no gesture and leaves the provider alone, on Claude Code or not', J([onCli, notCli]) === J([['ok', 'claude-cli/4000/12'], ['ok', 'all/5000/12']]), J([onCli, notCli]));

      const P = (n: number) => ({ inUsdPerMTok: n, outUsdPerMTok: n + 1 });
      const prices = async (x: unknown) => code(await r.call(1, 'ai.prices.set', { prices: x }));
      const saved = () => Object.entries(r.settings.get().prices).map(([k, v]) => `${k}=${v.inUsdPerMTok}/${v.outUsdPerMTok}`).sort().join(' ');
      const p2 = [await prices({ 'anthropic:claude-a': P(1) }), await prices({ 'anthropic:claude-b': P(3) }), saved(), await prices({ 'anthropic:claude-a': P(5) }), saved()];
      check('HA-patch-prices: a price set beside another keeps the other; the same key again replaces its price only',
        J(p2) === J(['ok', 'ok', 'anthropic:claude-a=1/2 anthropic:claude-b=3/4', 'ok', 'anthropic:claude-a=5/6 anthropic:claude-b=3/4']), J(p2));
      const none = await prices({}), two = saved();
      const fill = await prices(Object.fromEntries(Array.from({ length: 254 }, (_, i) => [`anthropic:fill-${i}`, P(1)]))), n256 = Object.keys(r.settings.get().prices).length;
      const over = await prices({ 'anthropic:one-more': P(1) }), n257 = Object.keys(r.settings.get().prices).length, again = await prices({ 'anthropic:claude-a': P(7) });
      check('HA-patch-prices-limit: no price is bad_params (it is not a reset); 256 are the most in all: one more is refused and drops nothing, a new price for a saved one still goes in',
        none === 'bad_params' && two === p2[4] && fill === 'ok' && n256 === 256 && over === 'bad_params' && n257 === 256 && again === 'ok' && r.settings.get().prices['anthropic:claude-a']?.inUsdPerMTok === 7, J([none, two, fill, n256, over, n257, again]));
      check('HA-patch-prices: null still removes them all', await prices(null) === 'ok' && saved() === '');
    }

    // HA-data-key
    {
      const r = rig(fake);
      const set = await r.main<{ ok: boolean }>('ai.dataKey.set', { key: ` ${DATA_KEY}\n` });
      const sets = r.secretCalls('vault.secretSet');
      const v = await r.main<AiSettingsView>('ai.get');
      check('HA-data-key: a key makes one vault.secretSet { ns: producta, id: default, value } (trimmed), dataKeySet is true, and the view holds no key',
        set.ok === true && sets.length === 1 && J(sets[0].params) === J({ ns: 'producta', id: 'default', value: DATA_KEY }) && v.dataKeySet === true && !J(v).includes('SENTINEL'), J(sets));
      const n = r.secretCalls().length;
      const bad = [await r.main<{ ok: boolean; reason?: string }>('ai.dataKey.set', { key: 'short' }), await r.main<{ ok: boolean; reason?: string }>('ai.dataKey.set', { key: 'has a space in it' }), await r.main<{ ok: boolean; reason?: string }>('ai.dataKey.set', { key: '' })];
      check('HA-data-key: a value that cannot be a header (short, a space, empty) is bad_params, with no secret call and the flag unchanged', bad.every(b => b.ok === false && b.reason === 'bad_params') && r.secretCalls().length === n && r.settings.get().dataKeySet === true);
      check('HA-data-key: another type is bad_params (thrown)', code(await r.call(1, 'ai.dataKey.set', { key: 5 })) === 'bad_params' && code(await r.call(1, 'ai.dataKey.set', {})) === 'bad_params');
      await until(() => r.views().at(-1)?.dataKeySet === true);
      const del = await r.main<{ ok: boolean }>('ai.dataKey.set', { key: null });
      const dels = r.secretCalls('vault.secretDelete');
      const v2 = await r.main<AiSettingsView>('ai.get');
      check('HA-data-key: null makes one vault.secretDelete { ns: producta, id: default } and dataKeySet is false', del.ok === true && dels.length === 1 && J(dels[0].params) === J({ ns: 'producta', id: 'default' }) && v2.dataKeySet === false && !r.vault.has('producta:default'));
      check('HA-data-key: the flag comes from the settings, never from reading the key (no secretGet for it)', r.secretCalls('vault.secretGet').length === 0);
    }

    // HA-notify-once: crossing 80 % posts one host notification with the board's words
    {
      const r = rig(fake);
      await r.main('ai.provider.save', { entry: entry(r) });
      await r.main('ai.default.set', { id: 'openai-compatible' });
      await r.main('ai.plugin.set', { pluginId: FIT, policy: { providers: 'default', capTokens: 1000 } });
      fake.script('POST', '/chat/completions', completion(300, 100)); // 400 of 1000: 40 %
      const e1 = await chat(r, FIT, 'c1');
      const none = r.posts.length;
      fake.script('POST', '/chat/completions', completion(250, 200)); // 850: 85 %
      const e2 = await chat(r, FIT, 'c2');
      check('HA-notify-once: below 80 % nothing is posted; the request that crosses 80 % posts exactly one host notice (attention) with the board\'s title and body',
        e1.at(-1)?.type === 'end' && none === 0 && e2.at(-1)?.type === 'end' && r.posts.length === 1 && r.posts[0].severity === 'attention'
        && r.posts[0].title === 'Fitting passed 80 % of its AI cap'
        && r.posts[0].body === '850 of 1 k tokens used this month. At 100 % its AI calls stop until 1 Nov, or until you raise the cap in Settings > AI.', J(r.posts));
      fake.script('POST', '/chat/completions', completion(30, 20)); // 900: still above 80 %, no second notice
      await chat(r, FIT, 'c3');
      check('HA-notify-once: a later request above 80 % in the same month posts nothing more', r.posts.length === 1, String(r.posts.length));
    }
    {
      const r = rig(fake);
      await r.main('ai.provider.save', { entry: entry(r) });
      await r.main('ai.default.set', { id: 'openai-compatible' });
      await r.main('ai.plugin.set', { pluginId: CHAT, policy: { providers: 'default', capTokens: 2_000_000 } });
      fake.script('POST', '/chat/completions', completion(1_000_000, 700_000)); // 1.70 M of 2 M: 85 %
      await chat(r, CHAT, 'c1');
      fake.script('POST', '/chat/completions', completion(10, 10));
      await chat(r, CHAT, 'c2');
      check('HA-notify-once: the notice comes once per month: a second request above 80 % posts nothing more; the body is "1.70 M of 2 M tokens ... until 1 Nov"',
        r.posts.length === 1 && r.posts[0].title === 'AI Chat passed 80 % of its AI cap'
        && r.posts[0].body === '1.70 M of 2 M tokens used this month. At 100 % its AI calls stop until 1 Nov, or until you raise the cap in Settings > AI.', J(r.posts));
      const n = capNotice('Fitting', 412_345, 500_000, '2026-12-25');
      check('HA-notify-once: capNotice words and the token format (412 k of 500 k, 25 Dec)', n.title === 'Fitting passed 80 % of its AI cap' && n.body === '412 k of 500 k tokens used this month. At 100 % its AI calls stop until 25 Dec, or until you raise the cap in Settings > AI.', n.body);
    }
    check('HA-token-format: under 1,000 as is; whole k rounded down (999,999 is 999 k); millions with two decimals, none when whole; the day is "1 Nov", the date "30 Oct 2026"',
      [0, 999, 1000, 412_999, 999_999, 1_000_000, 1_100_000, 1_700_000, 2_000_000, 1_999_999, 12_345_678].map(fmtTokens).join('|') === '0|999|1 k|412 k|999 k|1 M|1.10 M|1.70 M|2 M|1.99 M|12.34 M'
      && fmtDate('2026-10-30') === '30 Oct 2026' && fmtDate('2026-01-09') === '9 Jan 2026' && fmtDate('x') === 'x' && fmtDay('2026-11-01') === '1 Nov' && fmtDay('2026-12-25') === '25 Dec' && fmtDay('2026-01-09') === '9 Jan' && fmtDay('x') === 'x', [0, 999, 1000, 412_999, 999_999, 1_000_000, 1_100_000, 1_700_000, 2_000_000, 1_999_999, 12_345_678].map(fmtTokens).join('|'));

    // HA-uninstall-forgets: the Uninstaller's step 3 reaches the AI service
    {
      const r = rig(fake);
      await r.main('ai.provider.save', { entry: entry(r) });
      await r.main('ai.default.set', { id: 'openai-compatible' });
      await r.main('ai.plugin.set', { pluginId: FIT, policy: { providers: 'all', capTokens: 5000 } });
      await r.main('ai.plugin.set', { pluginId: CHAT, policy: { providers: 'all', capTokens: 6000 } });
      r.usage.record(FIT, 'p', 'm', { input: 10, output: 10, estimated: false }, null);
      r.usage.record(CHAT, 'p', 'm', { input: 10, output: 10, estimated: false }, null);
      const userData = path.join(dir, 'uninstall');
      const installed = path.join(userData, 'plugins', 'installed', FIT);
      const deps = storeDeps({
        userData, registry: { remove: async id => { r.manifests.delete(id); }, manifestOf: id => r.manifests.get(id) as ManifestV1 | undefined, dirOf: () => installed },
        removable: () => true, bundled: () => false, pluginDir: () => installed, popouts: { close: () => {} }, windowState: { setPopout: () => {}, flush: () => true },
        clipboard: { forget: () => {}, dropPlugin: () => {} }, tiles: { forget: () => {}, flush: () => true }, contributions: { clearTexts: () => {}, forgetLost: () => {} }, notifications: { dropFor: () => {} },
        prefs: { forget: () => {} }, ai: r.svc, grants: { revoke: () => ({ saved: true }) }, describe: () => ({ colorClass: 'c-x', icon: 'plugin' }), issuedKeys: { forget: () => {}, flush: () => true },
        storage: { forget: () => {}, dispose: () => {} },
        clearPartition: async () => {}, esi: { forget: async () => true }, onState: () => {},
      });
      const end = await new Uninstaller(deps, new PendingUninstalls('')).run(FIT);
      const s = r.settings.get();
      check('HA-uninstall-forgets: uninstalling a plugin removes its AI policy and its usage rows; another plugin keeps both',
        end.phase === 'done' && s.plugins[FIT] === undefined && r.usage.month(FIT).requests === 0 && s.plugins[CHAT]?.capTokens === 6000 && r.usage.month(CHAT).requests === 1, J({ end, plugins: s.plugins }));
    }

    // HA-no-key-any-call: a last pass over every method, then the scan over everything seen
    {
      const r = rig(fake);
      await r.main('ai.provider.save', { entry: entry(r), key: KEY });
      await r.main('ai.dataKey.set', { key: DATA_KEY });
      fake.script('GET', '/models', { status: 401, chunks: [`{"error":"bad key ${KEY}"}`] });
      fake.script('GET', '/models', { status: 500, chunks: [`${KEY}`] });
      for (const [m, p] of [['ai.get', {}], ['ai.provider.test', { id: 'openai-compatible' }], ['ai.provider.models', { id: 'openai-compatible' }], ['ai.default.set', { id: 'openai-compatible' }],
        ['ai.plugin.set', { pluginId: FIT, policy: { providers: 'all', capTokens: 100 } }], ['ai.prices.set', { prices: null }], ['ai.provider.save', { entry: { ...entry(r), id: 'openai-compatible' } }], ['ai.get', {}]] as [string, unknown][]) await r.call(1, m, p);
      await sleep(100);
      const scan = everything.join('\n');
      check('HA-no-key-any-call: over every call, event and log line of this run neither key nor any part of it appears', SENTINELS.every(s => !scan.includes(s)) && everything.length > 50, `${everything.length} items`);
    }
  } finally { await fake.close(); }

  fs.rmSync(dir, { recursive: true, force: true });
  suite.end();
  process.exit();
}

void main();
