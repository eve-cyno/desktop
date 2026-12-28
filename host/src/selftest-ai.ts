// Node-only self-test of the AI chat host (the persistent stores: settings, usage, prices, the vault secrets client; and AiService against the
// fake provider server): node dist/selftest-ai.js
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AiSettingsStore, type ProviderInput } from './ai/settings';
import { UsageStore } from './ai/usage';
import { BUNDLED_PRICES, priceFor, costUsd } from './ai/prices';
import { VaultSecrets } from './ai/secrets';
import { resolveHost } from './ai/localaddr';
import { FakeCynod } from './hostapi/fakecynod';
import { AiService, AI_LIMITS, NO_GESTURE_TEXT } from './ai/service';
import { ASK_TURNS_DEFAULT, ASK_TURNS_MAX, ASK_TURNS_MIN, GestureCredits, GestureGrants, GRANT_LIFE_MS, GRANT_MAX, GRANT_METHODS, GRANT_TOKEN, grantable, isAskTurns } from './gesture';
import { AiError, AI_TEST_TEXT } from './ai/types';
import { clientFor } from './ai/providers';
import { askSettingsJson, buildArgv, claudeCliClient, CLAUDE_CLI_TEXT } from './ai/providers/claudecli';
import { writeFakeClaude, type FakeClaude, type FakeClaudeOptions, type FakeClaudeScenario } from './fakeclaude';
import type { ProviderClient } from './ai/providers';
import { startFakeAi, type FakeAi, type FakeReply } from './fakeai';
import type { AiChatRequest, AiEvent } from '@eve-cyno/plugin-api';
import { Dispatcher, type CallCtx, type Reply } from './hostapi/registry';
import { registerAiMethods } from './hostapi/aimethods';
import { emptyGranted, type Granted } from './grants';
import type { ManifestV1 } from './manifest';
import { selftest } from './selfcheck';

/** A grant the way the broker makes one: a ticket of the consumer for the holder, minted for Fit's Ask to AI Chat (or `method`). */
const mintFor = (g: GestureGrants, consumer: string, holder: string, method = 'askStart'): string => {
  const t = g.reserve(consumer, holder);
  const x = g.mint(t, holder, 'evecyno.aichat', method);
  if (x === undefined) throw new Error('mint refused');
  return x;
};

const suite = selftest('ai');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-'));
let seq = 0;
const fresh = (name: string): string => path.join(dir, `${name}-${++seq}`, 'ai', name + '.json'); // the store creates the directories

// Real resolveHost over a fake DNS: a name maps to the listed address, an address literal answers itself (so the address rule itself is checked).
const DNS: Record<string, string> = { 'llm.example.com': '93.184.216.34', 'x.example': '93.184.216.35', 'lan.example': '192.168.1.20' };
const stubResolve: typeof resolveHost = h => resolveHost(h, async name => [{ address: DNS[name] ?? name, family: 4 }]);

const input = (o: Partial<ProviderInput> = {}): ProviderInput =>
  ({ kind: 'anthropic', name: 'Anthropic', baseUrl: 'https://api.anthropic.com', models: [{ id: 'claude-sonnet-5-5', tools: true, maxContext: 200000 }], defaultModel: 'claude-sonnet-5-5', trusted: false, keyed: true, ...o });

async function settingsChecks(): Promise<void> {
  const f = fresh('settings');
  const s = new AiSettingsStore(f, stubResolve);
  const d0 = s.get();
  check('AS-roundtrip: defaults are empty', d0.version === 1 && d0.providers.length === 0 && d0.defaultProvider === null && Object.keys(d0.plugins).length === 0
    && Object.keys(d0.prices).length === 0 && d0.dataKeySet === false, JSON.stringify(d0));
  const r1 = await s.saveProvider(input());
  const r2 = await s.saveProvider(input({ kind: 'anthropic', name: 'Second' }));
  const r3 = await s.saveProvider(input({ kind: 'ollama', name: 'Local', baseUrl: 'http://127.0.0.1:11434', keyed: false, models: [], defaultModel: null }));
  {
    // A lookup that never answers does not hold a save: the address counts as not local (a keyless remote address needs trust; a keyed http one is refused) after 1.5 s.
    const hang = new AiSettingsStore(fresh('settings'), () => new Promise(() => {}));
    const t0 = Date.now();
    const noTrust = await hang.saveProvider(input({ baseUrl: 'http://slow.example:8080', keyed: false, trusted: false }));
    const keyedHttp = await hang.saveProvider(input({ baseUrl: 'http://slow.example:8080', keyed: true }));
    const trusted = await hang.saveProvider(input({ baseUrl: 'http://slow.example:8080', keyed: false, trusted: true }));
    const took = Date.now() - t0;
    check('AS-lookup-bounded: a never-resolving lookup ends each save in about 1.5 s as not local (needs_trust, bad_url, or saved when trusted)',
      !noTrust.ok && noTrust.reason === 'needs_trust' && !keyedHttp.ok && keyedHttp.reason === 'bad_url' && trusted.ok && took >= 4000 && took < 7000, `${took} ms ${JSON.stringify([noTrust, keyedHttp, trusted])}`);
  }
  check('AS-roundtrip: ids come from the kind', r1.ok && r1.id === 'anthropic' && r2.ok && r2.id === 'anthropic-2' && r3.ok && r3.id === 'ollama', JSON.stringify([r1, r2, r3]));
  s.setDefault('anthropic');
  s.setPolicy('plug.one', { providers: 'all', capTokens: 5000 });
  s.setHasKey('anthropic', true);
  s.setDataKeySet(true);
  s.setPrices({ 'openai-compatible:my-model': { inUsdPerMTok: 1, outUsdPerMTok: 2 } });
  const reopened = new AiSettingsStore(f, stubResolve).get();
  check('AS-roundtrip: a reopened store has the same data', JSON.stringify(reopened) === JSON.stringify(s.get()) && reopened.providers.length === 3 && reopened.defaultProvider === 'anthropic'
    && reopened.plugins['plug.one']?.capTokens === 5000 && reopened.providers[0].hasKey === true && reopened.providers[1].hasKey === false && reopened.dataKeySet === true
    && reopened.prices['openai-compatible:my-model']?.outUsdPerMTok === 2, JSON.stringify(reopened));
  let changes = 0;
  s.onChange(() => { changes++; });
  s.setDefault('anthropic');
  s.setDefault('ollama');
  check('AS-onchange: fires on a change only', changes === 1, String(changes));
  const upd = await s.saveProvider(input({ id: 'anthropic', name: 'Renamed' }));
  check('AS-update: an id updates in place and keeps hasKey', upd.ok && upd.id === 'anthropic' && s.get().providers.length === 3 && s.get().providers[0].name === 'Renamed' && s.get().providers[0].hasKey === true);
  const bad = await s.saveProvider(input({ id: 'nope-9' }));
  const kindChange = await s.saveProvider(input({ id: 'anthropic', kind: 'ollama' }));
  check('AS-update: an unknown id or a changed kind is bad_params', !bad.ok && bad.reason === 'bad_params' && !kindChange.ok && kindChange.reason === 'bad_params', JSON.stringify([bad, kindChange]));

  const k = fresh('settings');
  const ks = new AiSettingsStore(k, stubResolve);
  const FAKE_KEY = 'sk-ant-test-0123456789abcdefghij'; // fake; no API takes a key, so it can only get in by a mistake
  await ks.saveProvider(input({ keyed: true }));
  ks.setHasKey('anthropic', true);
  const text = fs.readFileSync(k, 'utf8');
  const stored = JSON.parse(text) as { providers: Record<string, unknown>[] };
  const names = Object.keys(stored.providers[0]);
  check('AS-no-key-in-file: no key field and no sentinel in the file', !text.includes(FAKE_KEY) && !text.includes('sk-') && names.every(n => !/key|secret|token/i.test(n) || n === 'hasKey') && stored.providers[0].hasKey === true, names.join(','));

  const g = fresh('settings');
  fs.mkdirSync(path.dirname(g), { recursive: true });
  fs.writeFileSync(g, '{not json at all');
  const gs = new AiSettingsStore(g, stubResolve);
  check('AS-broken-file: garbage gives defaults, and the store still saves', gs.get().providers.length === 0 && gs.get().version === 1 && (await gs.saveProvider(input())).ok
    && new AiSettingsStore(g, stubResolve).get().providers.length === 1);
  const g2 = fresh('settings');
  fs.mkdirSync(path.dirname(g2), { recursive: true });
  fs.writeFileSync(g2, JSON.stringify({ version: 1, providers: [{ id: 'Bad Id', kind: 'x' }, 7, null], defaultProvider: 'ghost', plugins: { p: { providers: 3, capTokens: -4 } }, prices: { a: 'x', b: { inUsdPerMTok: -1, outUsdPerMTok: 1 } }, dataKeySet: 'yes' }));
  const g2s = new AiSettingsStore(g2, stubResolve).get();
  check('AS-broken-file: wrong-shaped content is cleaned entry by entry', g2s.providers.length === 0 && g2s.defaultProvider === null && g2s.plugins.p?.providers === 'default' && g2s.plugins.p?.capTokens === null
    && Object.keys(g2s.prices).length === 0 && g2s.dataKeySet === false, JSON.stringify(g2s));
  const gr = fresh('settings');
  fs.mkdirSync(path.dirname(gr), { recursive: true });
  fs.writeFileSync(gr, JSON.stringify({ version: 1, providers: [{ id: 'all', kind: 'ollama', name: 'N', baseUrl: 'http://127.0.0.1:11434', models: [], defaultModel: null, trusted: false, hasKey: false }, { id: 'default', kind: 'ollama', name: 'N', baseUrl: 'http://127.0.0.1:11434', models: [], defaultModel: null, trusted: false, hasKey: false }, { id: 'ollama', kind: 'ollama', name: 'N', baseUrl: 'http://127.0.0.1:11434', models: [], defaultModel: null, trusted: false, hasKey: false }], defaultProvider: null, plugins: {}, prices: {}, dataKeySet: false }));
  const grs = new AiSettingsStore(gr, stubResolve).get();
  check('AS-reserved-id: provider ids all and default (policy keywords) are dropped from the file, others are kept', grs.providers.length === 1 && grs.providers[0].id === 'ollama', JSON.stringify(grs.providers.map(p => p.id)));
  const g3 = fresh('settings');
  fs.mkdirSync(path.dirname(g3), { recursive: true });
  fs.writeFileSync(g3 + '.d', 'a file where a directory should be');
  const g3s = new AiSettingsStore(path.join(g3 + '.d', 'x', 'settings.json'), stubResolve);
  check('AS-broken-file: a path that cannot be written does not throw, the change stays in memory', (await g3s.saveProvider(input())).ok === true && g3s.get().providers.length === 1);

  const u = new AiSettingsStore(fresh('settings'), stubResolve);
  const url = async (baseUrl: string, o: Partial<ProviderInput> = {}) => {
    const r = await u.saveProvider(input({ kind: 'openai-compatible', name: 'x', baseUrl, models: [], defaultModel: null, keyed: false, ...o }));
    return r.ok ? 'ok' : r.reason;
  };
  const rows: [string, string, string][] = [
    ['http://127.0.0.1:11434 keyless', await url('http://127.0.0.1:11434'), 'ok'],
    ['http://192.168.1.10:11434 keyless', await url('http://192.168.1.10:11434'), 'ok'],
    ['http://100.100.1.2:11434 keyless', await url('http://100.100.1.2:11434'), 'ok'],
    ['http://lan.example keyed (resolves local)', await url('http://lan.example', { keyed: true }), 'ok'],
    ['https://api.anthropic.com keyed', await url('https://api.anthropic.com', { keyed: true }), 'ok'],
    ['http://llm.example.com keyed', await url('http://llm.example.com', { keyed: true }), 'bad_url'],
    ['http://llm.example.com keyed and trusted', await url('http://llm.example.com', { keyed: true, trusted: true }), 'bad_url'],
    ['https://llm.example.com keyless', await url('https://llm.example.com'), 'needs_trust'],
    ['https://llm.example.com keyless trusted', await url('https://llm.example.com', { trusted: true }), 'ok'],
    ['http://llm.example.com keyless trusted', await url('http://llm.example.com', { trusted: true }), 'ok'],
    ['http://llm.example.com keyless untrusted', await url('http://llm.example.com'), 'needs_trust'],
    ['https://u:p@x.example', await url('https://u:p@x.example', { trusted: true }), 'bad_url'],
    ['https://x.example/?a=1', await url('https://x.example/?a=1', { trusted: true }), 'bad_url'],
    ['https://x.example/#f', await url('https://x.example/#f', { trusted: true }), 'bad_url'],
    ['https://x.example/?', await url('https://x.example/?', { trusted: true }), 'bad_url'],
    ['ftp://x.example', await url('ftp://x.example', { trusted: true }), 'bad_url'],
    ['not a url', await url('not a url'), 'bad_url'],
  ];
  for (const [what, got, want] of rows) check(`AS-url-rules: ${what} -> ${want}`, got === want, got);
  const failRes = new AiSettingsStore(fresh('settings'), () => Promise.resolve({ ok: false, error: 'offline' }));
  const off = await failRes.saveProvider(input({ kind: 'openai-compatible', baseUrl: 'https://llm.example.com', keyed: false, models: [], defaultModel: null }));
  const offHttp = await failRes.saveProvider(input({ kind: 'openai-compatible', baseUrl: 'http://llm.example.com', keyed: true, models: [], defaultModel: null }));
  check('AS-url-rules: an unresolvable keyless https host needs trust, an unresolvable keyed http host is bad_url', !off.ok && off.reason === 'needs_trust' && !offHttp.ok && offHttp.reason === 'bad_url', JSON.stringify([off, offHttp]));

  const lim = new AiSettingsStore(fresh('settings'), stubResolve);
  let last: unknown = null;
  for (let i = 0; i < 17; i++) last = await lim.saveProvider(input({ kind: 'openai-compatible', name: 'p' + i }));
  check('AS-limit: at most 16 providers, ids stay valid', lim.get().providers.length === 16 && (last as { ok: boolean }).ok === false && lim.get().providers.every(p => /^[a-z0-9][a-z0-9-]{0,31}$/.test(p.id)), JSON.stringify(last));
  { // Claude Code takes none of the 16 slots: 16 providers of the user's own and Claude Code on works, the 17th of their own is refused, and a reload keeps all 17 entries
    const f = fresh('settings');
    const st = new AiSettingsStore(f, stubResolve, true);
    for (let i = 0; i < 16; i++) await st.saveProvider(input({ kind: 'openai-compatible', name: 'q' + i }));
    const en = st.enableClaudeCli('', Date.now() - 1000);
    const again = st.enableClaudeCli('/x/claude', Date.now() - 500);
    const seventeenth = await st.saveProvider(input({ kind: 'openai-compatible', name: 'q16' }));
    const re = new AiSettingsStore(f, stubResolve, true);
    check('AS-limit-claude-cli: 16 providers and Claude Code on works, the 17th provider is refused, a reload keeps 16 and the entry', en.ok && again.ok && !seventeenth.ok && st.get().providers.filter(p => p.kind !== 'claude-cli').length === 16
      && re.get().providers.length === 17 && re.get().providers.some(p => p.kind === 'claude-cli'), JSON.stringify([en, again, seventeenth, re.get().providers.length]));
  }
  const badParams = [await lim.saveProvider(input({ name: '' })), await lim.saveProvider(input({ models: [{ id: '', tools: true, maxContext: null }] })), await lim.saveProvider(input({ kind: 'nope' as never }))];
  check('AS-limit: empty name, empty model id and unknown kind are bad_params', badParams.every(r => !r.ok && r.reason === 'bad_params'), JSON.stringify(badParams));

  const rm = new AiSettingsStore(fresh('settings'), stubResolve);
  await rm.saveProvider(input());
  await rm.saveProvider(input({ name: 'B' }));
  rm.setDefault('anthropic-2');
  rm.setPolicy('p.a', { providers: 'anthropic-2', capTokens: 100 });
  rm.setPolicy('p.b', { providers: 'anthropic', capTokens: null });
  rm.setPolicy('p.c', { providers: 'all', capTokens: null });
  rm.removeProvider('anthropic-2');
  const after = rm.get();
  check('AS-remove-cleans: the default is cleared and policies naming the provider turn to default', after.providers.length === 1 && after.defaultProvider === null
    && after.plugins['p.a'].providers === 'default' && after.plugins['p.a'].capTokens === 100 && after.plugins['p.b'].providers === 'anthropic' && after.plugins['p.c'].providers === 'all', JSON.stringify(after));

  const al = new AiSettingsStore(fresh('settings'), stubResolve);
  await al.saveProvider(input());
  await al.saveProvider(input({ name: 'B' }));
  const ids = (p: string) => al.allowedFor(p).map(e => e.id).join(',');
  const noDefault = ids('nobody');
  al.setDefault('anthropic-2');
  al.setPolicy('p.all', { providers: 'all', capTokens: null });
  al.setPolicy('p.one', { providers: 'anthropic', capTokens: null });
  al.setPolicy('p.ghost', { providers: 'ghost', capTokens: null });
  al.setPolicy('p.def', { providers: 'default', capTokens: null });
  check('AS-allowed: default, all, one id, unknown id, no policy, no default', noDefault === '' && ids('nobody') === 'anthropic-2' && ids('p.def') === 'anthropic-2' && ids('p.all') === 'anthropic,anthropic-2'
    && ids('p.one') === 'anthropic' && ids('p.ghost') === '', `${noDefault}|${ids('nobody')}|${ids('p.all')}|${ids('p.one')}|${ids('p.ghost')}`);
  al.forgetPlugin('p.one');
  check('AS-forget: forgetPlugin drops the policy (back to default)', ids('p.one') === 'anthropic-2' && !('p.one' in al.get().plugins));
  const copy = al.get();
  copy.providers.length = 0;
  check('AS-copy: get() hands out a copy', al.get().providers.length === 2);
  await askTurnsChecks();
}

/**
 * <userData>/ai/settings.json of a beta 0.1.0 profile, frozen: written by the AiSettingsStore of tag desktop-v0.1.0 (its own settings.ts, atomicfile.ts and
 * the files they import, run as built), byte for byte: an Anthropic provider with a key, Claude Code on (the consent), AI Chat's policy naming Claude Code,
 * one more plugin with a cap. Its plugin policies have no `askTurns` (the field is newer than that tag).
 */
const V010_AI_SETTINGS = '{\n  "version": 1,\n  "providers": [\n    {\n      "id": "anthropic",\n      "kind": "anthropic",\n      "name": "Anthropic",\n      "baseUrl": "https://api.anthropic.com",\n      "models": [\n        {\n          "id": "claude-sonnet-5-5",\n          "tools": true,\n          "maxContext": 200000,\n          "hand": false\n        }\n      ],\n      "defaultModel": "claude-sonnet-5-5",\n      "trusted": false,\n      "hasKey": true\n    },\n    {\n      "id": "claude-cli",\n      "kind": "claude-cli",\n      "name": "Claude Code (your own install)",\n      "baseUrl": "",\n      "models": [\n        {\n          "id": "sonnet",\n          "tools": true,\n          "maxContext": 200000,\n          "hand": false\n        },\n        {\n          "id": "opus",\n          "tools": true,\n          "maxContext": 200000,\n          "hand": false\n        },\n        {\n          "id": "haiku",\n          "tools": true,\n          "maxContext": 200000,\n          "hand": false\n        }\n      ],\n      "defaultModel": "sonnet",\n      "trusted": true,\n      "hasKey": false\n    }\n  ],\n  "defaultProvider": "anthropic",\n  "plugins": {\n    "dev.evecyno.aichat": {\n      "providers": "claude-cli",\n      "capTokens": null\n    },\n    "dev.evecyno.test.ai": {\n      "providers": "default",\n      "capTokens": 50000\n    }\n  },\n  "prices": {},\n  "dataKeySet": false,\n  "claudeCli": {\n    "consentAt": "2026-11-01T10:00:00.000Z"\n  }\n}\n';
const V010_AICHAT = 'dev.evecyno.aichat', V010_OTHER = 'dev.evecyno.test.ai';
const mode600 = (f: string): boolean => process.platform === 'win32' || (fs.statSync(f).mode & 0o777) === 0o600;

// "Turns per ask" in the plugin AI policy. AS-askturns-*
async function askTurnsChecks(): Promise<void> {
  {
    // a 0.1.0 profile opens unchanged: 12 for every plugin, the policies as they were, the file not written; a later save of the same data writes the same bytes
    const f = fresh('settings');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, V010_AI_SETTINGS, { mode: 0o600 });
    const s = new AiSettingsStore(f, stubResolve, true);
    const d = s.get();
    const untouched = fs.readFileSync(f, 'utf8') === V010_AI_SETTINGS;
    const turns = [s.askTurnsOf(V010_AICHAT), s.askTurnsOf(V010_OTHER), s.askTurnsOf('dev.evecyno.nobody')].join();
    s.setPolicy(V010_AICHAT, { providers: 'claude-cli', capTokens: null, askTurns: 12 }); // the same policy at the default: no write
    const noWrite = fs.readFileSync(f, 'utf8') === V010_AI_SETTINGS;
    s.setDataKeySet(true); s.setDataKeySet(false); // two real saves that end on the same data
    const resaved = fs.readFileSync(f, 'utf8');
    check('AS-askturns-010: a 0.1.0 profile\'s ai/settings.json opens with 12 turns per ask for every plugin, its policies and Claude Code kept, the file unchanged on disk; the same policy at 12 writes nothing, and a save of the same data writes the 0.1.0 bytes (no askTurns key, mode 0600)',
      untouched && turns === '12,12,12' && d.plugins[V010_AICHAT]?.providers === 'claude-cli' && !('askTurns' in (d.plugins[V010_AICHAT] ?? {})) && d.plugins[V010_OTHER]?.capTokens === 50000
        && d.claudeCli !== null && d.providers.length === 2 && noWrite && resaved === V010_AI_SETTINGS && mode600(f), JSON.stringify({ untouched, turns, noWrite, same: resaved === V010_AI_SETTINGS }));
  }
  {
    // 16 and 6 survive a reopen, as an additive key after the 0.1.0 two; version stays 1; the file stays 0600 (writeFileAtomic)
    const f = fresh('settings');
    const s = new AiSettingsStore(f, stubResolve);
    s.setPolicy('p.chat', { providers: 'default', capTokens: null, askTurns: 16 });
    s.setPolicy('p.six', { providers: 'all', capTokens: 900, askTurns: 6 });
    const r = new AiSettingsStore(f, stubResolve);
    const raw = JSON.parse(fs.readFileSync(f, 'utf8')) as { version: number; plugins: Record<string, Record<string, unknown>> };
    check('AS-askturns-roundtrip: 16 and 6 are saved and a reopened store gives them; the file holds "askTurns" after providers and capTokens, version 1, mode 0600',
      r.askTurnsOf('p.chat') === 16 && r.askTurnsOf('p.six') === 6 && raw.version === 1 && raw.plugins['p.chat']?.askTurns === 16 && raw.plugins['p.six']?.askTurns === 6
        && Object.keys(raw.plugins['p.chat'] ?? {}).join() === 'providers,capTokens,askTurns' && mode600(f), JSON.stringify(raw.plugins));
  }
  {
    // 12 is never written: set 12 on a fresh policy, and back to 12 from 16, both leave no askTurns key
    const f = fresh('settings');
    const s = new AiSettingsStore(f, stubResolve);
    s.setPolicy('p.a', { providers: 'default', capTokens: null, askTurns: 12 });
    s.setPolicy('p.b', { providers: 'default', capTokens: null, askTurns: 16 });
    const with16 = fs.readFileSync(f, 'utf8').includes('askTurns');
    s.setPolicy('p.b', { providers: 'default', capTokens: null, askTurns: 12 });
    const text = fs.readFileSync(f, 'utf8');
    check('AS-askturns-default-not-written: askTurns 12 writes no askTurns key (a fresh policy, and 16 set back to 12); askTurnsOf says 12',
      with16 && !text.includes('askTurns') && s.askTurnsOf('p.a') === 12 && s.askTurnsOf('p.b') === 12 && !('askTurns' in (s.get().plugins['p.b'] ?? {})), text);
  }
  {
    // a hand-edited or damaged value is dropped on load (12); the rest of the policy is kept; the next save drops the key from the file
    const f = fresh('settings');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const bad: Record<string, unknown> = { a: 31, b: '12', c: -1, d: null, e: 12, f: 12.5, g: true, h: [16], i: { n: 16 }, j: 0, k: 1e9, l: 1.5, m: '7', n: NaN };
    fs.writeFileSync(f, JSON.stringify({ version: 1, providers: [], defaultProvider: null, plugins: Object.fromEntries(Object.entries(bad).map(([k, v]) => [k, { providers: 'all', capTokens: 77, askTurns: v }])), prices: {}, dataKeySet: false }));
    const s = new AiSettingsStore(f, stubResolve);
    const got = Object.keys(bad).map(k => s.askTurnsOf(k)).join();
    const kept = Object.keys(bad).every(k => s.get().plugins[k]?.providers === 'all' && s.get().plugins[k]?.capTokens === 77 && !('askTurns' in (s.get().plugins[k] ?? {})));
    s.setDataKeySet(true);
    // 7 is a valid count now, so the first bad value is 31 (was 7); 1.5, "7" and NaN are added
    check('AS-askturns-bad: 31, "12", -1, null, 12, 12.5, true, [16], an object, 0, 1e9, 1.5, "7" and NaN in the file all give 12 and the policy keeps providers and cap; the next save writes no askTurns',
      got === Array(Object.keys(bad).length).fill(12).join() && kept && !fs.readFileSync(f, 'utf8').includes('askTurns'), got);
  }
  {
    // An old file with 6 and 16 loads unchanged; typed whole numbers 1, 20, 30 round-trip; 12 removes the field; out-of-range or non-integer values load as 12
    const f = fresh('settings');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const vals: Record<string, unknown> = { six: 6, sixteen: 16, one: 1, twenty: 20, thirty: 30, over: 31, zero: 0, frac: 1.5, str: '7' };
    fs.writeFileSync(f, JSON.stringify({ version: 1, providers: [], defaultProvider: null, plugins: Object.fromEntries(Object.entries(vals).map(([k, v]) => [k, { providers: 'default', capTokens: null, askTurns: v }])), prices: {}, dataKeySet: false }));
    const s = new AiSettingsStore(f, stubResolve);
    const got = Object.keys(vals).map(k => s.askTurnsOf(k)).join();
    s.setDataKeySet(true); // a save rewrites the file
    const raw = JSON.parse(fs.readFileSync(f, 'utf8')) as { version: number; plugins: Record<string, { askTurns?: number }> };
    s.setPolicy('twenty', { providers: 'default', capTokens: null, askTurns: 12 });
    check('AS-askturns-typed: an old file with 6 and 16 loads unchanged (and 1, 20, 30 as typed); 31, 0, 1.5 and "7" load as 12; the save keeps version 1 and writes askTurns only for 6, 16, 1, 20, 30; setting 12 removes it; ASK_TURNS_MIN/MAX are 1 and 30',
      got === '6,16,1,20,30,12,12,12,12' && raw.version === 1 && Object.entries(raw.plugins).filter(([, p]) => 'askTurns' in p).map(([k]) => k).join() === 'six,sixteen,one,twenty,thirty'
        && !('askTurns' in (s.get().plugins.twenty ?? {})) && s.askTurnsOf('twenty') === 12 && ASK_TURNS_MIN === 1 && ASK_TURNS_MAX === 30, got);
  }
  {
    // askTurnsOf of an id with no policy, of an inherited name or a non-string, and setPolicy with a value that is not a whole number 1 to 30: 12
    const s = new AiSettingsStore(fresh('settings'), stubResolve);
    s.setPolicy('p.seven', { providers: 'default', capTokens: null, askTurns: 31 as never });
    const ids = ['nobody', 'constructor', '__proto__', 'toString', 7 as never, undefined as never, 'p.seven'].map(id => s.askTurnsOf(id)).join();
    check('AS-askturns-of: no policy, an inherited property name, a non-string id and a policy set with 31 all give 12; nothing of 31 is stored',
      ids === '12,12,12,12,12,12,12' && !('askTurns' in (s.get().plugins['p.seven'] ?? {})), ids);
  }
}

function usageChecks(): void {
  const L = (y: number, mo: number, d: number, h = 12, mi = 0): Date => new Date(y, mo - 1, d, h, mi); // local time
  const T = { input: 100, output: 50, estimated: false };
  let clock = L(2026, 10, 31, 23, 59);
  const f = fresh('usage');
  const u = new UsageStore(f, () => clock);
  u.record('plug', 'anthropic', 'm', T, 0.5); // Sat 2026-10-31 23:59
  clock = L(2026, 11, 1, 23, 59); // Sunday
  u.record('plug', 'anthropic', 'm', T, null);
  clock = L(2026, 11, 2, 0, 1); // Monday
  u.record('plug', 'anthropic', 'm', { input: 10, output: 5, estimated: true }, 0.25);
  clock = L(2026, 11, 4);
  const wk = u.week('plug'), mo = u.month('plug');
  check('AU-week-month: the week of Nov 2 has only Monday 00:01', wk.requests === 1 && wk.inputTokens === 10 && wk.outputTokens === 5 && wk.estimated === true && wk.costUsd === 0.25, JSON.stringify(wk));
  check('AU-week-month: November has Sunday and Monday, not Saturday Oct 31', mo.requests === 2 && mo.inputTokens === 110 && mo.outputTokens === 55, JSON.stringify(mo));
  check('AU-week-month: cost sums the known costs, estimated is any', mo.costUsd === 0.25 && mo.estimated === true && u.monthTokens('plug') === 165);
  clock = L(2026, 11, 1, 23, 59); // Sunday: the week started Mon Oct 26 and ends before Mon Nov 2
  const wkSun = u.week('plug');
  check('AU-week-month: on Sunday the week reaches back to Monday Oct 26 (Saturday counts) and stops before Monday Nov 2', wkSun.requests === 2 && wkSun.costUsd === 0.5, JSON.stringify(wkSun));
  clock = L(2026, 10, 31, 23, 59);
  check('AU-week-month: on Oct 31 the month is October only', u.month('plug').requests === 1 && u.month('plug').costUsd === 0.5);
  clock = L(2026, 11, 4);
  const none = u.month('nobody');
  check('AU-empty: an unknown plugin has a zero row with null cost', none.requests === 0 && none.costUsd === null && none.estimated === false && u.monthTokens('nobody') === 0);
  check('AU-resets: next month start, local date', u.resetsOn() === '2026-12-01');
  // unpriced: the requests with no price, so a cost can say "partial"; a row written before the field existed reads as all-unpriced (null cost) or complete (known cost)
  check('AU-unpriced: a request with no price counts as unpriced and adds no cost; a priced one does not', mo.unpriced === 1 && wk.unpriced === 0 && u.week("nobody").unpriced === 0, JSON.stringify(mo));
  const uf = fresh('usage');
  fs.mkdirSync(path.dirname(uf), { recursive: true });
  fs.writeFileSync(uf, JSON.stringify({ version: 1, days: { '2026-12-01': { old1: { requests: 3, inputTokens: 1, outputTokens: 1, costUsd: null, estimated: false }, old2: { requests: 3, inputTokens: 1, outputTokens: 1, costUsd: 0.5, estimated: false },
    new1: { requests: 3, inputTokens: 1, outputTokens: 1, costUsd: 0.5, estimated: false, unpriced: 2 }, bad1: { requests: 3, inputTokens: 1, outputTokens: 1, costUsd: 0.5, estimated: false, unpriced: 9 } } }, warned: {} }));
  const um = new UsageStore(uf, () => L(2026, 12, 5));
  let heard = 0;
  um.onChange(() => { heard++; });
  um.record('old1', 'a', 'm', T, 1);
  um.forgetPlugin('old2');
  check('AU-unpriced: an old row with a null cost is all unpriced, one with a cost is complete, a stored count is kept, a count above the requests is dropped; onChange hears a record and a forget',
    um.month('old1').unpriced === 3 && um.month('old2').requests === 0 && um.month('new1').unpriced === 2 && um.month('bad1').unpriced === 0 && heard === 2, JSON.stringify([um.month("old1"), heard]));
  clock = L(2026, 12, 31);
  check('AU-resets: across the year end', u.resetsOn() === '2027-01-01');

  // AU-warn-once
  clock = L(2026, 11, 10);
  const wf = fresh('usage');
  const w = new UsageStore(wf, () => clock);
  w.record('p', 'a', 'm', { input: 400, output: 390, estimated: false }, null);
  const a = w.takeWarning('p', 1000);
  w.record('p', 'a', 'm', { input: 10, output: 10, estimated: false }, null); // 810
  const b = w.takeWarning('p', 1000), c = w.takeWarning('p', 1000);
  const d = new UsageStore(wf, () => clock).takeWarning('p', 1000);
  clock = L(2026, 12, 3);
  const w2 = new UsageStore(wf, () => clock);
  w2.record('p', 'a', 'm', { input: 405, output: 405, estimated: false }, null);
  const e = w2.takeWarning('p', 1000);
  check('AU-warn-once: 790 false, 810 true, again false, new store false, 810 in December true', a === false && b === true && c === false && d === false && e === true, JSON.stringify([a, b, c, d, e]));
  const other = new UsageStore(fresh('usage'), () => clock);
  other.record('q', 'a', 'm', { input: 800, output: 0, estimated: false }, null);
  check('AU-warn-once: exactly 80 % warns, per plugin, and a cap of 0 never does', other.takeWarning('q', 1000) === true && other.takeWarning('r', 1000) === false && other.takeWarning('q', 0) === false);
  w2.forgetPlugin('p');
  w2.record('p', 'a', 'm', { input: 900, output: 0, estimated: false }, null);
  check('AU-forget: forgetPlugin drops rows and the warning', w2.monthTokens('p') === 900 && w2.takeWarning('p', 1000) === true && new UsageStore(wf, () => clock).monthTokens('p') === 900);

  // AU-forget-noop: forgetting a plugin with no rows and no warning saves nothing
  {
    const nf = fresh('usage');
    const nu = new UsageStore(nf, () => clock);
    let saves = 0, events = 0;
    nu.onChange(() => { events++; });
    const sv = nu as unknown as { save(): void };
    const origSave = sv.save.bind(nu);
    sv.save = () => { saves++; origSave(); };
    nu.forgetPlugin('nobody');
    check('AU-forget-noop: forgetPlugin of a plugin with nothing recorded does not save or announce', saves === 0 && events === 0, `${saves} ${events}`);
    nu.record('somebody', 'a', 'm', { input: 1, output: 1, estimated: false }, null);
    saves = 0;
    nu.forgetPlugin('somebody');
    check('AU-forget-noop: a plugin with rows is saved', saves === 1);
  }

  // AU-persist
  clock = L(2026, 1, 5);
  const pf = fresh('usage');
  const p1 = new UsageStore(pf, () => clock);
  p1.record('plug', 'a', 'm', T, 1);
  const keep = new UsageStore(pf, () => clock);
  check('AU-persist: a reopened store keeps the rows', keep.month('plug').requests === 1 && keep.month('plug').costUsd === 1);
  clock = L(2026, 3, 1, 12); // 55 days later: kept
  keep.record('plug', 'a', 'm', T, 1);
  const days1 = Object.keys((JSON.parse(fs.readFileSync(pf, 'utf8')) as { days: Record<string, unknown> }).days);
  clock = L(2026, 3, 17, 12); // 71 days after Jan 5: pruned
  keep.record('plug', 'a', 'm', T, 1);
  const days2 = Object.keys((JSON.parse(fs.readFileSync(pf, 'utf8')) as { days: Record<string, unknown> }).days);
  check('AU-persist: days older than 70 are pruned, newer are kept', days1.length === 2 && days1.includes('2026-01-05') && days2.length === 2 && !days2.includes('2026-01-05') && days2.includes('2026-03-17'), `${days1}|${days2}`);

  const bf = fresh('usage');
  fs.mkdirSync(path.dirname(bf), { recursive: true });
  fs.writeFileSync(bf, '][ garbage');
  const bs = new UsageStore(bf, () => clock);
  bs.record('plug', 'a', 'm', T, null);
  check('AU-broken-file: garbage gives an empty store that still records', bs.month('plug').requests === 1 && new UsageStore(bf, () => clock).month('plug').requests === 1);
  const bf2 = fresh('usage');
  fs.mkdirSync(path.dirname(bf2), { recursive: true });
  fs.writeFileSync(bf2, JSON.stringify({ version: 1, days: { '2026-03-17': { plug: { requests: 'x', inputTokens: -1 }, ok: { requests: 2, inputTokens: 3, outputTokens: 4, costUsd: null, estimated: false } }, 'bad-date': {} }, warned: { plug: 5 } }));
  const bs2 = new UsageStore(bf2, () => clock);
  check('AU-broken-file: bad rows are dropped, good rows kept', bs2.month('plug').requests === 0 && bs2.month('ok').requests === 2 && bs2.month('ok').outputTokens === 4);
  const uw = new UsageStore(path.join(bf + '.nodir', 'x', 'usage.json'), () => clock);
  fs.mkdirSync(bf + '.nodir');
  fs.writeFileSync(path.join(bf + '.nodir', 'x'), 'a file where a directory should be');
  uw.record('plug', 'a', 'm', T, null);
  check('AU-broken-file: a path that cannot be written does not throw, the row stays in memory', uw.month('plug').requests === 1);
}

function priceChecks(): void {
  const entries = BUNDLED_PRICES.entries;
  const keys = Object.keys(entries);
  check('AP-bundled: dated today, Anthropic keys only, sane numbers', BUNDLED_PRICES.asOf === '2026-10-30' && keys.length > 0 && keys.every(k => k.startsWith('anthropic:claude-'))
    && Object.values(entries).every(p => p.inUsdPerMTok > 0 && p.outUsdPerMTok >= p.inUsdPerMTok), keys.join(','));
  const sonnet = entries['anthropic:claude-sonnet-5-5'];
  const p = priceFor('anthropic', 'claude-sonnet-5-5', {});
  const want = 12345 * sonnet.inUsdPerMTok / 1e6 + 6789 * sonnet.outUsdPerMTok / 1e6;
  const got = costUsd(p, 12345, 6789);
  check('AP-price: a bundled Anthropic model costs in x p / 1e6 + out x p / 1e6', p !== null && got !== null && Math.abs(got - want) < 1e-12 && want > 0, `${got} vs ${want}`);
  const dated = priceFor('anthropic', 'claude-opus-5-5-20261001', {});
  const opus5 = priceFor('anthropic', 'claude-opus-5', {});
  check('AP-price: the longest prefix wins (opus-5-5 is not opus-5)', dated === entries['anthropic:claude-opus-5-5'] && opus5 === entries['anthropic:claude-opus-5'] && dated !== opus5);
  check('AP-price: an unknown OpenAI-compatible model and an unknown Anthropic model are null, and so is cost', priceFor('openai-compatible', 'gpt-whatever', {}) === null && priceFor('anthropic', 'claude-unknown-9', {}) === null
    && costUsd(null, 100, 100) === null && priceFor('anthropic', 'claude', {}) === null);
  check('AP-price: ollama is free, even with overrides', costUsd(priceFor('ollama', 'llama3', {}), 5000, 5000) === 0 && priceFor('ollama', 'llama3', { 'ollama:llama': { inUsdPerMTok: 9, outUsdPerMTok: 9 } })?.inUsdPerMTok === 0);
  const FAKE = 'openai-compatible:fake-model';
  const ov = { [FAKE]: { inUsdPerMTok: 3, outUsdPerMTok: 15 }, [FAKE + '-big']: { inUsdPerMTok: 30, outUsdPerMTok: 150 }, 'anthropic:claude-sonnet-5-5': { inUsdPerMTok: 1, outUsdPerMTok: 1 } };
  check('AP-price: an override wins, longest prefix among overrides, also over a bundled key', costUsd(priceFor('openai-compatible', 'fake-model-1', ov), 1_000_000, 1_000_000) === 18
    && costUsd(priceFor('openai-compatible', 'fake-model-big-2', ov), 1_000_000, 0) === 30 && costUsd(priceFor('anthropic', 'claude-sonnet-5-5', ov), 1_000_000, 1_000_000) === 2
    && priceFor('openai-compatible', 'other', ov) === null);
  check('AP-price: zero tokens cost zero', costUsd({ inUsdPerMTok: 3, outUsdPerMTok: 15 }, 0, 0) === 0);
}

async function secretChecks(): Promise<void> {
  const cy = new FakeCynod();
  let stored: string | null = 'fake-key-0001';
  cy.handlers['vault.secretGet'] = () => ({ value: stored });
  cy.handlers['vault.secretSet'] = p => { stored = (p as { value: string }).value; return true; };
  cy.handlers['vault.secretDelete'] = () => { stored = null; return true; };
  const v = new VaultSecrets(cy);
  const one = await v.get('ai', 'anthropic');
  stored = 'fake-key-0002';
  const two = await v.get('ai', 'anthropic');
  const gets = cy.calls.filter(c => c.method === 'vault.secretGet');
  check('AK-no-cache: two gets make two vault.secretGet calls with { ns, id }, and see the change', gets.length === 2 && gets.every(c => JSON.stringify(c.params) === JSON.stringify({ ns: 'ai', id: 'anthropic' })) && one === 'fake-key-0001' && two === 'fake-key-0002', JSON.stringify(gets));
  await v.set('producta', 'eve-ref', 'fake-key-0003');
  const set = cy.calls.find(c => c.method === 'vault.secretSet');
  await v.delete('producta', 'eve-ref');
  const del = cy.calls.find(c => c.method === 'vault.secretDelete');
  check('AK-set-delete: one RPC each, with ns, id and value', JSON.stringify(set?.params) === JSON.stringify({ ns: 'producta', id: 'eve-ref', value: 'fake-key-0003' }) && JSON.stringify(del?.params) === JSON.stringify({ ns: 'producta', id: 'eve-ref' }) && (await v.get('producta', 'eve-ref')) === null);
  cy.handlers['vault.secretGet'] = () => { throw Object.assign(new Error('the OS keychain is not available'), { code: 'keychain_unavailable' }); };
  let code = '';
  try { await v.get('ai', 'anthropic'); } catch (e) { code = (e as { code?: string }).code ?? ''; }
  check('AK-unavailable: the coded keychain_unavailable error reaches the caller', code === 'keychain_unavailable', code);
  cy.handlers['vault.secretGet'] = () => ({});
  check('AK-missing: an answer without a string value is null', (await v.get('ai', 'anthropic')) === null);
}

// ---- AiService, against the fake provider server (Anthropic wire) and, for edge cases, scripted provider clients ----
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 2000): Promise<boolean> {
  const t = Date.now();
  while (!cond()) { if (Date.now() - t > ms) return false; await sleep(5); }
  return true;
}
const sse = (type: string, data: Record<string, unknown>): string => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
const wStart = (input = 12): string => sse('message_start', { message: { usage: { input_tokens: input, output_tokens: 1 } } });
const wFinish = (reason = 'end_turn', out = 34): string => sse('message_delta', { delta: { stop_reason: reason }, usage: { output_tokens: out } }) + sse('message_stop', {});
const wText = (t: string, index = 0): string => sse('content_block_delta', { index, delta: { type: 'text_delta', text: t } });
const wTool = (index: number, id: string, name: string, json: string): string =>
  sse('content_block_start', { index, content_block: { type: 'tool_use', id, name, input: {} } })
  + sse('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: json } }) + sse('content_block_stop', { index });
const OK_REPLY = (input = 12, out = 34): FakeReply => ({ chunks: [wStart(input), wText('ok'), wFinish('end_turn', out)] });
const STALL: FakeReply = { chunks: [wStart(5), wText('Hel'), wText('lo')], stallAfter: 2 }; // headers, one delta, then silence

const SENTINEL = 'sk-ant-SENTINEL-0123456789';
const MODELS = [{ id: 'm-1', tools: true, maxContext: 1000 }, { id: 'm-notools', tools: false, maxContext: null }];
const TOOLS = [{ name: 'lookup', description: 'finds', inputSchema: { type: 'object' } }];
const allLogs: string[] = [];

type Rig = { svc: AiService; settings: AiSettingsStore; usage: UsageStore; logs: string[]; notified: string[]; cy: FakeCynod; keys: Map<string, string>; secretGets: () => number };
async function makeRig(fake: FakeAi, o: { providers?: boolean; base?: string; keyed?: boolean; defaultModel?: string | null; policy?: { providers: string; capTokens: number | null }; clients?: ConstructorParameters<typeof AiService>[0]['clients']; builtIn?: (id: string) => boolean } = {}): Promise<Rig> {
  const settings = new AiSettingsStore(fresh('settings'), stubResolve);
  const usage = new UsageStore(fresh('usage'));
  const cy = new FakeCynod();
  const keys = new Map<string, string>([['ai:anthropic', SENTINEL]]);
  cy.handlers['vault.secretGet'] = p => { const { ns, id } = p as { ns: string; id: string }; return { value: keys.get(`${ns}:${id}`) ?? null }; };
  if (o.providers !== false) {
    // Saved keyless and trusted, then setHasKey: the way a hand-edited file or setHasKey gets around the save-time rule.
    await settings.saveProvider(input({ baseUrl: o.base ?? fake.base, keyed: false, trusted: true, models: MODELS, defaultModel: o.defaultModel === undefined ? 'm-1' : o.defaultModel }));
    if (o.keyed !== false) settings.setHasKey('anthropic', true);
    settings.setDefault('anthropic');
  }
  settings.setPolicy('plug.a', o.policy ?? { providers: 'default', capTokens: null });
  const logs: string[] = [], notified: string[] = [];
  // Every rig plugin is built in unless a check says otherwise
  const deps = { settings, usage, secrets: new VaultSecrets(cy), log: (l: string) => { logs.push(l); allLogs.push(l); }, notify: (id: string) => { notified.push(id); }, clients: o.clients, builtIn: o.builtIn ?? (() => true) };
  const svc = new AiService(deps);
  return { svc, settings, usage, logs, notified, cy, keys, secretGets: () => cy.calls.filter(c => c.method === 'vault.secretGet').length };
}

/** Starts a chat and resolves with the events once `end` arrived (or after 5 s). */
function chat(rig: Rig, req: Partial<AiChatRequest> & { id: string }, o: { plugin?: string; on?: (e: AiEvent) => void } = {}): Promise<AiEvent[]> {
  const events: AiEvent[] = [];
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(events), 5000);
    rig.svc.start(o.plugin ?? 'plug.a', { messages: [{ role: 'user', content: 'hello' }], ...req }, e => {
      events.push(e);
      o.on?.(e);
      if (e.type === 'end') { clearTimeout(timer); resolve(events); }
    });
  });
}
const kinds = (ev: AiEvent[]): string => ev.map(e => e.type === 'error' ? `error:${e.code}` : e.type === 'end' ? `end:${e.reason}` : e.type).join(',');
const joined = (ev: AiEvent[]): string => ev.map(e => (e.type === 'text' ? e.delta : '')).join('');
const errMsg = (ev: AiEvent[]): string => ev.map(e => (e.type === 'error' ? e.message : '')).join('');

/** A provider client that is a script: `run` makes the events. */
function scripted(run: (key: string | null, signal: AbortSignal, entryTrusted: boolean) => AsyncIterable<import('./ai/types').UpstreamEvent>): ProviderClient & { calls: number } {
  const c = { calls: 0, stream: (entry: import('./ai/types').ProviderEntry, key: string | null, _req: unknown, signal: AbortSignal) => { c.calls++; return run(key, signal, entry.trusted); }, listModels: () => Promise.reject(new AiError('provider_unreachable')) };
  return c as unknown as ProviderClient & { calls: number };
}

async function serviceChecks(): Promise<void> {
  const fake = await startFakeAi();
  try {
    const A = 'plug.a';

    // AI-stream-events
    {
      const r = await makeRig(fake);
      fake.script('POST', '/v1/messages', { chunks: [wStart(12), wText('Hel'), wText('lo'), wFinish('end_turn', 34)] });
      const ev = await chat(r, { id: 'r1' });
      const m = r.usage.month(A);
      check('AI-stream-events: text, usage, end stop, all with the request id; the month row grows',
        kinds(ev) === 'text,usage,end:stop' && joined(ev) === 'Hello' && ev.every(e => e.id === 'r1') && JSON.stringify(ev[1]) === JSON.stringify({ id: 'r1', type: 'usage', inputTokens: 12, outputTokens: 34 })
        && m.requests === 1 && m.inputTokens === 12 && m.outputTokens === 34 && m.estimated === false && r.svc.openCount(A) === 0, JSON.stringify(ev));
    }

    // AI-tool-event (plugin API 1.26.0): a client's `tool` event reaches the sink as { id, type: 'tool', name } in order (the text before it goes out first, not
    // held by the coalescing); a name outside 1 to 80 of A-Z a-z 0-9 _ - (or not a string) is dropped, the stream goes on
    {
      const tooly = scripted(async function* () {
        yield { type: 'text', delta: 'Let me ' }; yield { type: 'text', delta: 'check.' };
        yield { type: 'tool', name: 'get_system' };
        yield { type: 'tool', name: 'bad name' }; yield { type: 'tool', name: '' }; yield { type: 'tool', name: 'x'.repeat(81) }; yield { type: 'tool', name: 7 as unknown as string };
        yield { type: 'text', delta: '\n\nJita.' }; yield { type: 'tool', name: 'find-route_2' };
        yield { type: 'usage', inputTokens: 3, outputTokens: 4 }; yield { type: 'end', reason: 'stop' };
      });
      const r = await makeRig(fake, { clients: () => tooly });
      const ev = await chat(r, { id: 'r1' });
      check('AI-tool-event: text, tool, text, tool, usage, end in order, each with the request id; a tool event is exactly { id, type, name }; a bad name is dropped',
        kinds(ev) === 'text,tool,text,tool,usage,end:stop' && joined(ev) === 'Let me check.\n\nJita.' && JSON.stringify(ev[1]) === JSON.stringify({ id: 'r1', type: 'tool', name: 'get_system' })
        && JSON.stringify(ev[3]) === JSON.stringify({ id: 'r1', type: 'tool', name: 'find-route_2' }) && ev.every(e => e.id === 'r1'), JSON.stringify(ev));
    }

    // AI-no-provider
    {
      const r = await makeRig(fake, { providers: false });
      const before = fake.requests.length;
      const ev = await chat(r, { id: 'r1' });
      check('AI-no-provider: no providers gives error no_provider then end error, no upstream request, no key read, no usage row',
        kinds(ev) === 'error:no_provider,end:error' && errMsg(ev) === 'No AI provider is set up.' && fake.requests.length === before && r.secretGets() === 0 && r.usage.month(A).requests === 0, JSON.stringify(ev));
      check('AI-no-provider: the log line carries the error code and dashes for the unknown provider and model', r.logs.length === 1 && r.logs[0] === 'ai: plugin=plug.a provider=- model=- in=0 out=0 end=error code=no_provider', r.logs.join('|'));
    }

    // AI-not-allowed
    {
      const r = await makeRig(fake, { policy: { providers: 'anthropic-2', capTokens: null } });
      await r.settings.saveProvider(input({ name: 'B', baseUrl: fake.base, keyed: false, trusted: true, models: MODELS, defaultModel: 'm-1' }));
      const before = fake.requests.length;
      const asksA = await chat(r, { id: 'r1', provider: 'anthropic' });
      fake.script('POST', '/v1/messages', OK_REPLY());
      const noAsk = await chat(r, { id: 'r2' }); // the default (anthropic) is not allowed for this plugin: the one provider its policy names is its default
      fake.script('POST', '/v1/messages', OK_REPLY());
      const asksB = await chat(r, { id: 'r3', provider: 'anthropic-2' });
      check('AI-not-allowed: policy names B, a request for A is no_provider; with no provider named B is the plugin\'s default; B works',
        kinds(asksA) === 'error:no_provider,end:error' && kinds(noAsk) === 'text,usage,end:stop' && kinds(asksB) === 'text,usage,end:stop' && fake.requests.length === before + 2 && r.secretGets() === 0, `${kinds(asksA)}|${kinds(noAsk)}|${kinds(asksB)}`);
      // a policy that names a provider that is gone allows nothing, whatever the user's default is
      r.settings.setPolicy('plug.a', { providers: 'anthropic-9', capTokens: null });
      const gone = await chat(r, { id: 'r4' });
      check('AI-not-allowed: a policy that names a provider that does not exist is no_provider even with a default set', kinds(gone) === 'error:no_provider,end:error', kinds(gone));
    }

    // AI-model-unsupported
    {
      const r = await makeRig(fake);
      const before = fake.requests.length;
      const bad = await chat(r, { id: 'r1', model: 'gpt-nope' });
      const r2 = await makeRig(fake, { defaultModel: null });
      const none = await chat(r2, { id: 'r2' });
      check('AI-model-unsupported: a model outside entry.models, and no model with no default model, give model_unsupported, no upstream request, no key read',
        kinds(bad) === 'error:model_unsupported,end:error' && kinds(none) === 'error:model_unsupported,end:error' && fake.requests.length === before && r.secretGets() === 0 && r2.secretGets() === 0
        && errMsg(bad) === 'The AI provider does not support this model.', `${kinds(bad)}|${kinds(none)}`);
    }

    // AI-cap-reached
    {
      const r = await makeRig(fake, { policy: { providers: 'default', capTokens: 100 } });
      r.usage.record(A, 'anthropic', 'm-1', { input: 60, output: 40, estimated: false }, null);
      const before = fake.requests.length;
      const ev = await chat(r, { id: 'r1' });
      check('AI-cap-reached: monthTokens >= capTokens gives cap_reached, no upstream request, no key read',
        kinds(ev) === 'error:cap_reached,end:error' && fake.requests.length === before && r.secretGets() === 0 && r.usage.month(A).requests === 1, JSON.stringify(ev));
      r.settings.setPolicy(A, { providers: 'default', capTokens: null });
      fake.script('POST', '/v1/messages', OK_REPLY());
      const free = await chat(r, { id: 'r2' });
      check('AI-cap-reached: capTokens null is no limit', kinds(free) === 'text,usage,end:stop', kinds(free));
    }

    // AI-warn-80
    {
      const r = await makeRig(fake, { policy: { providers: 'default', capTokens: 1000 } });
      r.usage.record(A, 'anthropic', 'm-1', { input: 300, output: 300, estimated: false }, null); // 600
      fake.script('POST', '/v1/messages', OK_REPLY(20, 20));
      await chat(r, { id: 'r1' }); // 640
      const below = r.notified.length;
      fake.script('POST', '/v1/messages', OK_REPLY(80, 80));
      await chat(r, { id: 'r2' }); // 800
      const crossed = r.notified.length;
      fake.script('POST', '/v1/messages', OK_REPLY(10, 10));
      await chat(r, { id: 'r3' }); // 820
      check('AI-warn-80: below 80 % no notify, crossing it notifies once for the plugin, later requests do not repeat it', below === 0 && crossed === 1 && r.notified.length === 1 && r.notified[0] === A, JSON.stringify(r.notified));
    }

    // AI-key-per-request
    {
      const r = await makeRig(fake);
      fake.script('POST', '/v1/messages', OK_REPLY());
      fake.script('POST', '/v1/messages', OK_REPLY());
      const n = fake.requests.length;
      await chat(r, { id: 'r1' });
      await chat(r, { id: 'r2' });
      const gets = r.cy.calls.filter(c => c.method === 'vault.secretGet');
      check('AI-key-per-request: two chats are two vault.secretGet calls ({ ns, id }), and the server saw the key in x-api-key both times',
        gets.length === 2 && gets.every(c => JSON.stringify(c.params) === JSON.stringify({ ns: 'ai', id: 'anthropic' })) && fake.requests[n].headers['x-api-key'] === SENTINEL && fake.requests[n + 1].headers['x-api-key'] === SENTINEL);
      r.keys.set('ai:anthropic', 'sk-ant-ROTATED-0123456789');
      fake.script('POST', '/v1/messages', OK_REPLY());
      await chat(r, { id: 'r3' });
      check('AI-key-per-request: a key changed in the vault is used by the next request', fake.requests[n + 2].headers['x-api-key'] === 'sk-ant-ROTATED-0123456789');
    }

    // AI-key-sentinel
    {
      const r = await makeRig(fake);
      fake.script('POST', '/v1/messages', { status: 401, headers: { 'content-type': 'application/json' }, chunks: [`{"error":{"message":"invalid x-api-key: ${SENTINEL}"}}`] });
      const e1 = await chat(r, { id: 'r1' });
      fake.script('POST', '/v1/messages', { chunks: [wStart(), sse('error', { error: { type: 'authentication_error', message: `bad key ${SENTINEL}` } })] });
      const e2 = await chat(r, { id: 'r2' });
      const seen = JSON.stringify([e1, e2]) + r.logs.join('\n') + JSON.stringify(r.svc.providersFor(A));
      check('AI-key-sentinel: a provider error that echoes the key puts it in no event, no log line and no providersFor() result',
        kinds(e1) === 'error:provider_rejected,end:error' && kinds(e2) === 'error:provider_rejected,end:error' && !seen.includes(SENTINEL) && !seen.includes('sk-ant') && !seen.includes(fake.base) && !seen.includes('127.0.0.1')
        && errMsg(e1) === 'The AI provider rejected the request.' && r.logs.some(l => l.startsWith('ai: detail ') && l.includes('401')), r.logs.join('|'));
      // The client redacts first; the service redacts once more with the exact key (here one no pattern catches).
      const leaky = scripted(async function* () { throw new AiError('provider_rejected', 'rejected plainkey-0001 for you'); });
      const r2 = await makeRig(fake, { clients: () => leaky });
      r2.keys.set('ai:anthropic', 'plainkey-0001');
      await chat(r2, { id: 'r3' });
      check('AI-key-sentinel: the service redacts the exact key from a client\'s log detail too', r2.logs.some(l => l.startsWith('ai: detail ')) && !r2.logs.join('\n').includes('plainkey-0001'), r2.logs.join('|'));
    }

    // AI-keychain-locked, and the other ways a key is not there
    {
      const r = await makeRig(fake);
      r.cy.handlers['vault.secretGet'] = () => { throw Object.assign(new Error('the OS keychain is not available'), { code: 'keychain_unavailable' }); };
      const before = fake.requests.length;
      const ev = await chat(r, { id: 'r1' });
      check('AI-keychain-locked: keychain_unavailable gives no_provider with the locked-keychain text and no upstream request',
        kinds(ev) === 'error:no_provider,end:error' && /locked/i.test(errMsg(ev)) && fake.requests.length === before, JSON.stringify(ev));
      const r2 = await makeRig(fake);
      r2.keys.delete('ai:anthropic');
      const miss = await chat(r2, { id: 'r2' });
      const r3 = await makeRig(fake);
      r3.cy.handlers['vault.secretGet'] = () => { throw new Error('cynod is gone'); };
      const gone = await chat(r3, { id: 'r3' });
      check('AI-key-missing: hasKey but no stored key, and a failing vault call, are no_provider with no upstream request',
        kinds(miss) === 'error:no_provider,end:error' && kinds(gone) === 'error:no_provider,end:error' && fake.requests.length === before && !/cynod is gone/.test(errMsg(gone) + r3.logs.join('')), `${kinds(miss)}|${kinds(gone)}`);
    }

    // AI-keyless: no hasKey, the key is never read and the request has no key header
    {
      const r = await makeRig(fake, { keyed: false });
      fake.script('POST', '/v1/messages', OK_REPLY());
      const n = fake.requests.length;
      const ev = await chat(r, { id: 'r1' });
      check('AI-keyless: a provider without a key is not asked for one', kinds(ev) === 'text,usage,end:stop' && r.secretGets() === 0 && !('x-api-key' in fake.requests[n].headers));
    }

    // AI-http-keyed-remote: the save-time rule is checked again at request time
    {
      const spy = scripted(async function* () { yield { type: 'end', reason: 'stop' }; });
      const r = await makeRig(fake, { base: 'http://93.184.216.34:9', clients: () => spy });
      const ev = await chat(r, { id: 'r1' });
      check('AI-http-keyed-remote: a keyed http: entry at a non-local host is no_provider with a fixed message; the key is never read and no client is called',
        kinds(ev) === 'error:no_provider,end:error' && errMsg(ev) !== 'No AI provider is set up.' && errMsg(ev).length > 0 && r.secretGets() === 0 && spy.calls === 0 && r.logs.length === 2 && r.logs[0].endsWith('end=error code=no_provider') && r.logs[1].startsWith('ai: detail '), JSON.stringify([ev, r.logs]));
      const rk = await makeRig(fake, { base: 'http://93.184.216.34:9', keyed: false, clients: () => spy });
      const keyless = await chat(rk, { id: 'r2' });
      check('AI-http-keyed-remote: the same entry without a key is not refused by this rule', spy.calls === 1 && kinds(keyless) === 'end:stop', kinds(keyless));
      let trusted: boolean | null = null;
      const spy2 = scripted(async function* (_k, _s, t) { trusted = t; yield { type: 'end', reason: 'stop' }; });
      const rl = await makeRig(fake, { clients: () => spy2 });
      await chat(rl, { id: 'r3' });
      check('AI-http-keyed-remote: a keyed http: entry reaches its client with trusted false (the client re-checks the address it connects to)', trusted === false);
    }

    // AI-abort
    {
      const r = await makeRig(fake);
      fake.script('POST', '/v1/messages', STALL);
      const closed0 = fake.closedSockets();
      let t0 = 0, aborted: boolean | null = null;
      const ev = await chat(r, { id: 'r1' }, { on: e => { if (e.type === 'text' && aborted === null) { t0 = Date.now(); aborted = r.svc.abort(A, 'r1'); } } });
      const took = Date.now() - t0;
      const closed = await until(() => fake.closedSockets() > closed0);
      const m = r.usage.month(A);
      check('AI-abort: abort after the first delta ends with end aborted in under 1 s, the socket closes, usage is recorded as estimated (input and output from the characters)',
        aborted === true && kinds(ev) === 'text,end:aborted' && took < 1000 && closed && m.requests === 1 && m.estimated === true && m.inputTokens === 2 && m.outputTokens === 1 && r.svc.openCount(A) === 0, `${kinds(ev)} ${took}ms ${JSON.stringify(m)}`);
      check('AI-abort: abort of an id that is not open is false', r.svc.abort(A, 'r1') === false && r.svc.abort('other', 'r1') === false);
      fake.script('POST', '/v1/messages', OK_REPLY());
      const next = await chat(r, { id: 'r2' });
      check('AI-abort: the slot is free, a next chat starts and ends', kinds(next) === 'text,usage,end:stop', kinds(next));
      check('AI-abort: the log line says end=aborted without a code', r.logs.some(l => /^ai: plugin=plug\.a provider=anthropic model=m-1 in=2 out=1 end=aborted$/.test(l)), r.logs.join('|'));
    }

    // AI-abort-before-first-event: the request went upstream, the provider is working on the prompt, nothing has come back yet
    {
      const r = await makeRig(fake);
      fake.script('POST', '/v1/messages', { chunks: [wStart(5)], stallAfter: 1 }); // headers and message_start only: no event for the client to yield
      const n = fake.requests.length, closed0 = fake.closedSockets();
      const p = chat(r, { id: 'r1' });
      await until(() => fake.requests.length === n + 1);
      await sleep(30);
      r.svc.abort(A, 'r1');
      const ev = await p;
      await until(() => fake.closedSockets() > closed0);
      const m = r.usage.month(A);
      check('AI-abort-early: abort after the request went upstream but before the first event ends aborted and records one estimated request (input from the characters, output 0)',
        kinds(ev) === 'end:aborted' && m.requests === 1 && m.estimated === true && m.inputTokens === 2 && m.outputTokens === 0, `${kinds(ev)} ${JSON.stringify(m)}`);
      check('AI-abort-early: the log line has the input tokens and out=0', r.logs.some(l => l === 'ai: plugin=plug.a provider=anthropic model=m-1 in=2 out=0 end=aborted'), r.logs.join('|'));

      // an error before any event (the provider did no work) still records nothing
      fake.script('POST', '/v1/messages', { status: 401, chunks: ['no'] });
      await chat(r, { id: 'r2' });
      check('AI-abort-early: an error before the first event records nothing', r.usage.month(A).requests === 1);

      // aborted during pre-flight, before stream() is called: no upstream request, nothing recorded
      const spy = scripted(async function* () { yield { type: 'end', reason: 'stop' }; });
      const rp = await makeRig(fake, { clients: () => spy });
      const before = fake.requests.length;
      const pre = chat(rp, { id: 'r3' });
      const was = rp.svc.abort(A, 'r3'); // start() has registered the stream; the vault read has not come back
      const evp = await pre;
      check('AI-abort-early: an abort during pre-flight makes no upstream request and records nothing',
        was === true && kinds(evp) === 'end:aborted' && spy.calls === 0 && fake.requests.length === before && rp.usage.month(A).requests === 0 && rp.logs[0] === 'ai: plugin=plug.a provider=anthropic model=m-1 in=0 out=0 end=aborted', `${kinds(evp)} ${rp.logs.join('|')}`);
    }

    // AI-abort-all, slots and forgetPlugin
    {
      const r = await makeRig(fake);
      fake.script('POST', '/v1/messages', STALL);
      fake.script('POST', '/v1/messages', STALL);
      const n = fake.requests.length, closed0 = fake.closedSockets();
      const p1 = chat(r, { id: 'a' }), p2 = chat(r, { id: 'b' });
      await until(() => fake.requests.length === n + 2);
      let third = '', dup = '';
      try { r.svc.start(A, { id: 'c', messages: [{ role: 'user', content: 'x' }] }, () => undefined); } catch (e) { third = (e as Error).message; }
      try { r.svc.start(A, { id: 'a', messages: [{ role: 'user', content: 'x' }] }, () => undefined); } catch (e) { dup = (e as Error).message; }
      const open = r.svc.openCount(A), otherOpen = r.svc.openCount('plug.b');
      r.svc.abortAll(A);
      const [e1, e2] = await Promise.all([p1, p2]);
      const closed = await until(() => fake.closedSockets() >= closed0 + 2);
      check('AI-abort-all: two open streams (a third and a duplicate id are refused), abortAll ends both with end aborted and closes both sockets',
        open === 2 && otherOpen === 0 && third !== '' && dup !== '' && AI_LIMITS.maxOpenPerPlugin === 2 && kinds(e1).endsWith('end:aborted') && kinds(e2).endsWith('end:aborted') && closed && r.svc.openCount(A) === 0, `${open} ${kinds(e1)} ${kinds(e2)}`);

      // forgetPlugin: aborts, drops the policy and the usage rows, and the aborted stream writes no row afterwards
      r.settings.setPolicy(A, { providers: 'all', capTokens: 500 });
      r.usage.record(A, 'anthropic', 'm-1', { input: 5, output: 5, estimated: false }, null);
      fake.script('POST', '/v1/messages', STALL);
      const m0 = fake.requests.length;
      const p3 = chat(r, { id: 'f' });
      await until(() => fake.requests.length === m0 + 1);
      r.svc.forgetPlugin(A);
      const e3 = await p3;
      await sleep(20);
      check('AI-forget: forgetPlugin aborts the open stream, drops the policy and the usage rows, and the aborted stream adds no row',
        kinds(e3).endsWith('end:aborted') && !(A in r.settings.get().plugins) && r.usage.month(A).requests === 0 && r.svc.openCount(A) === 0, `${kinds(e3)} ${JSON.stringify(r.usage.month(A))}`);
    }

    // AI-coalesce
    {
      const r = await makeRig(fake);
      const text = Array.from({ length: 100 }, (_, i) => String.fromCharCode(48 + (i % 40)));
      fake.script('POST', '/v1/messages', { chunks: [wStart() + text.map(c => wText(c)).join('') , wFinish()] });
      const ev = await chat(r, { id: 'r1' });
      const n = ev.filter(e => e.type === 'text').length;
      check('AI-coalesce: 100 one-character deltas give at most 3 text events, the joined text is equal, usage and end follow', n >= 1 && n <= 3 && joined(ev) === text.join('') && kinds(ev).endsWith('usage,end:stop'), `${n}`);
      const count = ev.length;
      await sleep(120);
      check('AI-coalesce: no event comes after end (the timer does not outlive the request)', ev.length === count);
      fake.script('POST', '/v1/messages', { chunks: [wStart(), wText('a'), wTool(1, 'toolu_1', 'lookup', '{"q":"cap"}'), wText('b', 2), wFinish('tool_use')] });
      const mixed = await chat(r, { id: 'r2', tools: TOOLS });
      const tc = mixed.find(e => e.type === 'tool_call');
      check('AI-coalesce: pending text is flushed before tool_call, then usage, then end, in order', kinds(mixed) === 'text,tool_call,text,usage,end:tool_use' && joined(mixed) === 'ab'
        && JSON.stringify(tc) === JSON.stringify({ id: 'r2', type: 'tool_call', callId: 'toolu_1', name: 'lookup', arguments: { q: 'cap' } }), kinds(mixed));
    }

    // AI-no-tools-model
    {
      const r = await makeRig(fake);
      fake.script('POST', '/v1/messages', OK_REPLY());
      fake.script('POST', '/v1/messages', OK_REPLY());
      const n = fake.requests.length;
      await chat(r, { id: 'r1', model: 'm-notools', tools: TOOLS, system: 'be brief', maxTokens: 99 });
      await chat(r, { id: 'r2', tools: TOOLS });
      const b1 = fake.requests[n].body as Record<string, unknown>, b2 = fake.requests[n + 1].body as Record<string, unknown>;
      check('AI-no-tools-model: a model with tools false is sent no tools; a model with tools gets them', !('tools' in b1) && Array.isArray(b2.tools) && b1.model === 'm-notools' && b1.system === 'be brief' && b1.max_tokens === 99 && b2.max_tokens === AI_LIMITS.defaultMaxTokens);
    }

    // AI-iterator-ends: the shapes of a client that ends without an end event
    {
      const tools = TOOLS;
      const noEnd = scripted(async function* () { yield { type: 'text', delta: 'abcdefghij' }; yield { type: 'tool_call', callId: 'c1', name: 'lookup', arguments: { q: 'x' } }; });
      const r = await makeRig(fake, { clients: () => noEnd });
      const ev = await chat(r, { id: 'r1', system: 'sys', tools });
      const want = { in: Math.ceil((3 + 5 + JSON.stringify(tools).length) / 4), out: Math.ceil((10 + JSON.stringify({ q: 'x' }).length) / 4) };
      const m = r.usage.month(A);
      check('AI-iterator-no-end: an iterator that completes without end and without abort is a provider_unreachable error then end error; usage is estimated from system, messages, tools and the streamed text and tool arguments',
        kinds(ev) === 'text,tool_call,error:provider_unreachable,end:error' && m.requests === 1 && m.estimated === true && m.inputTokens === want.in && m.outputTokens === want.out, `${kinds(ev)} ${JSON.stringify(m)} want ${JSON.stringify(want)}`);
      check('AI-iterator-no-end: the log line has the error code', r.logs.some(l => l === `ai: plugin=plug.a provider=anthropic model=m-1 in=${want.in} out=${want.out} end=error code=provider_unreachable`), r.logs.join('|'));

      const quiet = scripted(async function* (_k, signal) { await new Promise<void>(res => signal.addEventListener('abort', () => res(), { once: true })); });
      const rq = await makeRig(fake, { clients: () => quiet });
      const pq = chat(rq, { id: 'r2' });
      await sleep(20);
      rq.svc.abort(A, 'r2');
      check('AI-iterator-no-end: an iterator that completes after the service aborted is a normal end aborted (no error)', kinds(await pq) === 'end:aborted');

      const stuck = scripted(async function* () { await new Promise<void>(() => undefined); }); // never ends, ignores the signal
      const rs = await makeRig(fake, { clients: () => stuck });
      const ps = chat(rs, { id: 'r3' });
      await sleep(20);
      rs.svc.abort(A, 'r3');
      const stuckEv = await ps;
      check('AI-iterator-stuck: a client that ignores the signal does not hold the stream: end aborted, slot free', kinds(stuckEv) === 'end:aborted' && rs.svc.openCount(A) === 0, kinds(stuckEv));

      // events the client already produced in the same chunk as the abort never reach the sink
      const r2 = await makeRig(fake);
      fake.script('POST', '/v1/messages', { chunks: [wStart() + wText('before') + wTool(1, 'toolu_1', 'lookup', '{}') + wText('after', 2) + wFinish('tool_use')] });
      const ev2 = await chat(r2, { id: 'r4', tools }, { on: e => { if (e.type === 'tool_call') r2.svc.abort(A, 'r4'); } });
      check('AI-abort-same-chunk: abort inside the sink on tool_call; the usage, the later text and the end of the same chunk are never delivered, only end aborted',
        kinds(ev2) === 'text,tool_call,end:aborted' && joined(ev2) === 'before', kinds(ev2));
      const r3 = await makeRig(fake, { clients: () => scripted(async function* (_k, _s) { yield { type: 'text', delta: 'a' }; r3hook(); yield { type: 'text', delta: 'b' }; yield { type: 'usage', inputTokens: 1, outputTokens: 1 }; yield { type: 'end', reason: 'stop' }; }) });
      const r3hook = () => r3.svc.abort(A, 'r5');
      const ev3 = await chat(r3, { id: 'r5' });
      check('AI-abort-same-chunk: text still waiting in the coalescing buffer when abort lands is dropped; the sink sees only end aborted', kinds(ev3) === 'end:aborted', kinds(ev3));
      // The abort lands after the client's next event is already settled (the race sees the event first): the event is still not delivered.
      const tie = scripted(() => ({
        [Symbol.asyncIterator]: () => {
          let n = 0;
          return {
            next: () => {
              if (++n === 1) return Promise.resolve({ done: false as const, value: { type: 'text' as const, delta: 'a' } });
              queueMicrotask(() => r4.svc.abort(A, 'r6'));
              return Promise.resolve({ done: false as const, value: { type: 'tool_call' as const, callId: 'c', name: 'lookup', arguments: {} } });
            },
            return: () => Promise.resolve({ done: true as const, value: undefined }),
          };
        },
      }));
      const r4 = await makeRig(fake, { clients: () => tie });
      const ev4 = await chat(r4, { id: 'r6', tools });
      check('AI-abort-same-chunk: an event that was already settled when the abort landed is dropped too', kinds(ev4) === 'end:aborted', kinds(ev4));
    }

    // AI-sink-throws
    {
      const r = await makeRig(fake);
      fake.script('POST', '/v1/messages', STALL);
      const closed0 = fake.closedSockets();
      let calls = 0;
      r.svc.start(A, { id: 'r1', messages: [{ role: 'user', content: 'hi' }] }, () => { calls++; throw new Error('boom ' + SENTINEL); });
      const freed = await until(() => r.svc.openCount(A) === 0);
      const closed = await until(() => fake.closedSockets() > closed0);
      fake.script('POST', '/v1/messages', OK_REPLY());
      const next = await chat(r, { id: 'r2' });
      check('AI-sink-throws: a throwing sink aborts the stream, frees the slot, gets no more events, is logged by code only, and a next chat works',
        freed && closed && calls === 1 && kinds(next) === 'text,usage,end:stop' && r.logs.some(l => l.startsWith('ai: detail ')) && !r.logs.join('\n').includes('boom') && !r.logs.join('\n').includes(SENTINEL), r.logs.join('|'));
    }

    // AI-providers-for, AI-test-provider, AI-list-models
    {
      const r = await makeRig(fake, { policy: { providers: 'all', capTokens: null } });
      await r.settings.saveProvider(input({ name: 'Second', baseUrl: 'https://llm.example.com/v1', keyed: false, trusted: true, models: [], defaultModel: null }));
      const infos = r.svc.providersFor(A);
      const text = JSON.stringify(infos);
      check('AI-providers-for: id, name, isDefault, models and defaultModel for each allowed provider; no key, base URL or trust flag',
        infos.length === 2 && infos[0].id === 'anthropic' && infos[0].name === 'Anthropic' && infos[0].isDefault === true && infos[0].defaultModel === 'm-1' && infos[0].models.length === 2
        && infos[1].isDefault === false && infos[1].defaultModel === null && !/baseUrl|hasKey|trusted|127\.0\.0\.1|llm\.example/.test(text) && Object.keys(infos[0]).sort().join() === 'defaultModel,id,isDefault,models,name', text);
      check('AI-providers-for: a plugin with no policy sees the default only', r.svc.providersFor('plug.new').length === 1 && r.svc.providersFor('plug.new')[0].id === 'anthropic');

      const rl = await makeRig(fake);
      fake.script('GET', '/v1/models', { headers: { 'content-type': 'application/json' }, chunks: ['{"data":[{"id":"claude-a"},{"id":"claude-b"}]}'] });
      fake.script('GET', '/v1/models', { headers: { 'content-type': 'application/json' }, chunks: ['{"data":[{"id":"claude-a"},{"id":"claude-b"}]}'] });
      const n = fake.requests.length;
      const t = await rl.svc.testProvider('anthropic');
      const l = await rl.svc.listModels('anthropic');
      check('AI-test-provider: ok with the model count, the key read for that call and sent; listModels gives the models',
        t.ok === true && t.models === 2 && l.ok === true && l.models.map(m => m.id).join() === 'claude-a,claude-b' && fake.requests[n].headers['x-api-key'] === SENTINEL && rl.secretGets() === 2
        && !JSON.stringify([t, l]).includes(SENTINEL) && !JSON.stringify([t, l]).includes('127.0.0.1'), JSON.stringify([t, l]));
      fake.script('GET', '/v1/models', { status: 401, chunks: [`{"error":"bad key ${SENTINEL}"}`] });
      const rej = await rl.svc.testProvider('anthropic');
      const missing = await rl.svc.testProvider('nope');
      const refused = await (await makeRig(fake, { base: 'http://127.0.0.1:1' })).svc.listModels('anthropic');
      rl.cy.handlers['vault.secretGet'] = () => { throw Object.assign(new Error('locked'), { code: 'keychain_unavailable' }); };
      const locked = await rl.svc.testProvider('anthropic');
      const remote = await (await makeRig(fake, { base: 'http://93.184.216.34:9' })).svc.testProvider('anthropic');
      check('AI-test-provider: failures map to the code: 401 provider_rejected, unknown id / locked keychain / keyed http to a remote host no_provider, a refused connection provider_unreachable; the logs hold no key',
        !rej.ok && rej.code === 'provider_rejected' && !missing.ok && missing.code === 'no_provider' && !refused.ok && refused.code === 'provider_unreachable' && !locked.ok && locked.code === 'no_provider'
        && !remote.ok && remote.code === 'no_provider' && !rl.logs.join('\n').includes(SENTINEL), JSON.stringify([rej, missing, refused, locked, remote]));
    }

    // AI-log-shape, over every line of every rig above, with a hostile provider body and a sentinel in the user text
    {
      const r = await makeRig(fake);
      fake.script('POST', '/v1/messages', { status: 400, chunks: ['bad\nai: plugin=evil provider=x model=y in=1 out=1 end=stop\r\nai: plugin=evil2'] });
      await chat(r, { id: 'r1', system: 'SYS-SENTINEL-77', messages: [{ role: 'user', content: 'USER-SENTINEL-77' }], tools: [{ name: 'lookup', description: 'TOOL-SENTINEL-77', inputSchema: { type: 'object' } }] });
      const shape = /^ai: plugin=\S+ provider=\S+ model=\S+ in=\d+ out=\d+ end=\w+( code=\w+)?$/;
      const bad = allLogs.filter(l => !(shape.test(l) || l.startsWith('ai: detail ')) || l.includes('\n') || l.includes('\r'));
      const forged = allLogs.filter(l => l.startsWith('ai: plugin=evil'));
      check('AI-log-shape: every log line is a request line or an "ai: detail" line, on one line; a provider body cannot forge a request line; no message text, system prompt, tool text or key',
        allLogs.length > 20 && bad.length === 0 && forged.length === 0 && !allLogs.join('\n').match(/SENTINEL-77|SENTINEL-0123|hello/), bad.join('|'));
    }
  } finally { await fake.close(); }
}

// ---- the `ai` host methods: Dispatcher -> registerAiMethods -> AiService, against the fake provider server ----
const aiGrant = (): Granted => ({ ...emptyGranted(), flags: { ...emptyGranted().flags, ai: true } });
// `api`: the manifest's engines.eve-cyno-api (^1.26 unless a check says otherwise; null leaves the field out, as a hand-made manifest might)
const man = (id: string, api: string | null = '^1.26'): ManifestV1 => ({ id, version: '1.0.0', esiCompatibilityDate: '2026-05-01', ...(api !== null ? { engines: { 'eve-cyno-api': api } } : {}) } as unknown as ManifestV1);
type MCtx = CallCtx & { sent: [string, AiEvent][] };
const mctx = (id: string, o: { granted?: Granted; page?: string; emit?: (e: string, d: unknown) => void; api?: string | null } = {}): MCtx => {
  const sent: [string, AiEvent][] = [];
  return { manifest: man(id, o.api), granted: o.granted ?? aiGrant(), cynod: new FakeCynod(), page: { key: o.page ?? 'main' }, sent,
    emit: o.emit ?? ((e, d) => { sent.push([e, d as AiEvent]); }) };
};
const errOf = (r: Reply): string => (r.error ? `${r.error.code}` : 'ok');

async function methodChecks(): Promise<void> {
  const fake = await startFakeAi();
  try {
    const A = 'plug.a';
    const mk = async (o: Parameters<typeof makeRig>[1] = {}) => { const r = await makeRig(fake, o); const d = new Dispatcher(); const pages = registerAiMethods(d, r.svc, new GestureCredits()); return { ...r, d, pages }; };
    const call = (r: { d: Dispatcher }, c: CallCtx, method: string, params?: unknown): Promise<Reply> => r.d.dispatch(c, { id: 1, method, params });
    const msgs = (n: number): { role: 'user'; content: string }[] => Array.from({ length: n }, () => ({ role: 'user' as const, content: 'x' }));

    // AM-ungranted
    {
      const r = await mk();
      const c = mctx(A, { granted: { ...emptyGranted() } });
      const rs = [await call(r, c, 'ai.providers'), await call(r, c, 'ai.chat', { id: 'r1', messages: msgs(1) }), await call(r, c, 'ai.abort', { id: 'r1' })];
      const unknown = await call(r, c, 'ai.nothing');
      check('AM-ungranted: without the ai grant every ai method is not_permitted, the same reply as an unknown method, and nothing goes upstream',
        rs.every((x, i) => x.error?.code === 'not_permitted' && x.error.message === ['ai.providers', 'ai.chat', 'ai.abort'][i]) && unknown.error?.code === 'not_permitted' && unknown.error.message === 'ai.nothing'
        && r.svc.openCount(A) === 0 && r.secretGets() === 0, JSON.stringify(rs));
    }

    // D-ai-limits (plugin API 1.24.0): ai.limits answers the caller's own turns per ask; a plugin without the ai grant has no limits. The change through
    // ai.plugin.set (read on each call) is HA-askturns-limits in selftest-hostui-ai, which has the real method.
    {
      const r = await mk();
      const none = await call(r, mctx(A), 'ai.limits');
      const other = (await call(r, mctx('plug.other'), 'ai.limits')).result as { turnsPerAsk?: number };
      const bare = await call(r, mctx(A, { granted: { ...emptyGranted() } }), 'ai.limits');
      check('D-ai-limits: 12 by default and for a plugin with no policy, with the one key turnsPerAsk; no ai grant is not_permitted',
        (none.result as { turnsPerAsk?: number } | undefined)?.turnsPerAsk === 12 && Object.keys(none.result as object).join() === 'turnsPerAsk' && other.turnsPerAsk === 12
        && bare.error?.code === 'not_permitted' && bare.error.message === 'ai.limits', JSON.stringify([none, other, bare.error]));
    }

    // D-ai-limits-older-api (plugin API 1.26.0): a plugin whose engines range starts at 1.26 reads the saved number (1 to 30); one typed against 1.24 or 1.25
    // (`6 | 12 | 16`), and a manifest without a readable range, reads the largest of 6, 12, 16 that is not above it, 6 below 6. The saved number itself (what a
    // grant is minted with) does not move.
    {
      const r = await mk();
      let d = r.d; // a fresh dispatcher for each number: 8 calls each, the 240 together would pass the per-plugin rate limit of one (100 a second)
      const turnsAt = async (api: string | null): Promise<unknown> => ((await d.dispatch(mctx(A, { api }), { id: 1, method: 'ai.limits' })).result as { turnsPerAsk?: unknown } | undefined)?.turnsPerAsk;
      const olderRanges: (string | null)[] = ['^1.25', '^1.24', '^1.0', '>=1.26.0-beta.1', null, 'banana'];
      const want = (n: number): number => (n >= 16 ? 16 : n >= 12 ? 12 : 6);
      const bad: string[] = [];
      for (let n = 1; n <= 30; n++) {
        r.settings.setPolicy(A, { providers: 'default', capTokens: null, askTurns: n });
        d = new Dispatcher(); registerAiMethods(d, r.svc, new GestureCredits());
        const now = [await turnsAt('^1.26'), await turnsAt('>=1.26.0 <2.0.0')];
        const older = await Promise.all(olderRanges.map(turnsAt));
        if (now.some(v => v !== n) || older.some(v => v !== want(n)) || r.settings.askTurnsOf(A) !== n) bad.push(`${n}: now ${now.join('/')} older ${older.join('/')} saved ${r.settings.askTurnsOf(A)}`);
      }
      check('D-ai-limits-older-api: engines ^1.26 reads 1 to 30 as saved; ^1.25, ^1.24, ^1.0, a 1.26 prerelease, no range or a bad range reads 6 for 1 to 11, 12 for 12 to 15, 16 for 16 to 30 (never above the saved number from 6 up); the saved number stays',
        bad.length === 0, bad.slice(0, 6).join(' | '));
    }

    // AM-tool-event-gate (plugin API 1.26.0): through ai.chat the `tool` event reaches a plugin whose engines range starts at 1.26; an older range, and a manifest
    // without one, gets the same stream without it (no error, nothing else changes)
    {
      const tooly = scripted(async function* () { yield { type: 'text', delta: 'a' }; yield { type: 'tool', name: 'get_system' }; yield { type: 'text', delta: 'b' }; yield { type: 'end', reason: 'stop' }; });
      const r = await mk({ clients: () => tooly });
      const seen: string[] = [];
      for (const api of ['^1.26', '>=1.26.0 <2.0.0', '^1.25', '^1.0', null] as (string | null)[]) {
        const c = mctx(A, { api });
        const res = await call(r, c, 'ai.chat', { id: 'g1', messages: msgs(1) });
        await until(() => c.sent.some(([, e]) => e.type === 'end'));
        seen.push(`${api}:${errOf(res)}:${kinds(c.sent.map(([, e]) => e))}:${c.sent.filter(([, e]) => e.type === 'tool').map(([n, e]) => `${n}/${(e as { name: string }).name}`).join()}`);
      }
      check('AM-tool-event-gate: ^1.26 and >=1.26.0 get text,tool,text,end (ai.event get_system); ^1.25, ^1.0 and no range get text,text,end',
        seen.join(' ') === '^1.26:ok:text,tool,text,end:stop:ai.event/get_system >=1.26.0 <2.0.0:ok:text,tool,text,end:stop:ai.event/get_system ^1.25:ok:text,text,end:stop: ^1.0:ok:text,text,end:stop: null:ok:text,text,end:stop:',
        seen.join(' | '));
    }

    // AM-bad-params
    {
      const r = await mk();
      const c = mctx(A);
      const before = fake.requests.length;
      const big = 'y'.repeat(300 * 1024);
      const tool = (o: Record<string, unknown> = {}) => ({ name: 'lookup', description: 'finds', inputSchema: { type: 'object' }, ...o });
      const bad: [string, unknown][] = [
        ['id with a space', { id: 'a b', messages: msgs(1) }], ['no id', { messages: msgs(1) }], ['empty id', { id: '', messages: msgs(1) }], ['65-character id', { id: 'a'.repeat(65), messages: msgs(1) }],
        ['non-string id', { id: 7, messages: msgs(1) }], ['201 messages', { id: 'r1', messages: msgs(201) }], ['messages not a list', { id: 'r1', messages: 'hi' }], ['no messages', { id: 'r1', messages: [] }],
        ['maxTokens 9000', { id: 'r1', messages: msgs(1), maxTokens: 9000 }], ['maxTokens 0', { id: 'r1', messages: msgs(1), maxTokens: 0 }], ['maxTokens 1.5', { id: 'r1', messages: msgs(1), maxTokens: 1.5 }],
        ['maxTokens a string', { id: 'r1', messages: msgs(1), maxTokens: '10' }],
        ['a tool without a name', { id: 'r1', messages: msgs(1), tools: [{ description: 'd', inputSchema: {} }] }], ['a tool with an empty name', { id: 'r1', messages: msgs(1), tools: [tool({ name: '' })] }],
        ['a tool without a schema', { id: 'r1', messages: msgs(1), tools: [{ name: 'a', description: 'd' }] }], ['a tool schema that is a list', { id: 'r1', messages: msgs(1), tools: [tool({ inputSchema: [] })] }],
        ['65 tools', { id: 'r1', messages: msgs(1), tools: Array.from({ length: 65 }, (_, i) => tool({ name: 't' + i })) }],
        ['unknown field on the request', { id: 'r1', messages: msgs(1), apiKey: 'x' }], ['unknown field on a message', { id: 'r1', messages: [{ role: 'user', content: 'x', extra: 1 }] }],
        ['unknown field on a tool', { id: 'r1', messages: msgs(1), tools: [tool({ baseUrl: 'http://x' })] }], ['unknown role', { id: 'r1', messages: [{ role: 'system', content: 'x' }] }],
        ['content not a string', { id: 'r1', messages: [{ role: 'user', content: 5 }] }], ['tool message without callId', { id: 'r1', messages: [{ role: 'tool', name: 'a', content: 'x' }] }],
        ['assistant toolCalls not a list', { id: 'r1', messages: [{ role: 'assistant', content: '', toolCalls: 'x' }] }],
        ['toolCall arguments a number', { id: 'r1', messages: [{ role: 'assistant', content: '', toolCalls: [{ callId: 'c', name: 'a', arguments: 3 }] }] }],
        ['all text over 512 KiB', { id: 'r1', messages: [{ role: 'user', content: big }, { role: 'user', content: big }] }], ['system over 512 KiB', { id: 'r1', system: 'z'.repeat(513 * 1024), messages: msgs(1) }],
        ['provider not a string', { id: 'r1', provider: 5, messages: msgs(1) }], ['model not a string', { id: 'r1', model: {}, messages: msgs(1) }],
        ['params a list', [1]], ['params null', null], ['params a string', 'x'],
      ];
      // A hole in a list is not skipped: the mapper sees `undefined` and refuses it.
      const holey = (n: number, at: number, v: unknown): unknown[] => { const a = new Array(n); a[at] = v; return a; };
      bad.push(['a hole in messages', { id: 'r1', messages: holey(2, 0, { role: 'user', content: 'x' }) }], ['a hole in tools', { id: 'r1', messages: msgs(1), tools: holey(2, 0, tool()) }],
        ['a hole in toolCalls', { id: 'r1', messages: [{ role: 'assistant', content: '', toolCalls: holey(2, 0, { callId: 'c', name: 'a', arguments: null }) }] }]);
      const got = [];
      for (const [what, p] of bad) got.push([what, errOf(await call(r, c, 'ai.chat', p))]);
      const wrong = got.filter(([, e]) => e !== 'bad_params');
      const abortBad = [await call(r, c, 'ai.abort', { id: 'a b' }), await call(r, c, 'ai.abort', {}), await call(r, c, 'ai.abort', { id: 'r1', x: 1 }), await call(r, c, 'ai.abort', 'r1')];
      check('AM-bad-params: every shape and limit error is bad_params, nothing goes upstream and no slot is taken', wrong.length === 0 && abortBad.every(x => x.error?.code === 'bad_params')
        && fake.requests.length === before && r.svc.openCount(A) === 0 && r.secretGets() === 0, JSON.stringify(wrong) + JSON.stringify(abortBad));
      // the limits themselves are accepted
      fake.script('POST', '/v1/messages', OK_REPLY()); fake.script('POST', '/v1/messages', OK_REPLY());
      const edge = [
        await call(r, c, 'ai.chat', { id: 'a'.repeat(64), messages: msgs(200), maxTokens: 8192 }),
        await call(r, c, 'ai.chat', { id: 'A_b-9', provider: 'anthropic', model: 'm-1', system: 's', messages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: '', toolCalls: [{ callId: 'c1', name: 'lookup', arguments: { a: 1 } }] }, { role: 'tool', callId: 'c1', name: 'lookup', content: '{}' }],
          tools: Array.from({ length: 64 }, (_, i) => tool({ name: 't' + i })), maxTokens: 1 }),
      ];
      await until(() => r.svc.openCount(A) === 0);
      check('AM-bad-params: the limits themselves pass (64-character id, 200 messages, 64 tools, maxTokens 1 and 8192, every message shape)', edge.every(x => x.result === true), JSON.stringify(edge));
    }

    // AM-duplicate-id and AM-third-stream: one rig, stalled streams
    {
      const r = await mk();
      const c = mctx(A);
      const n0 = fake.requests.length;
      fake.script('POST', '/v1/messages', STALL); fake.script('POST', '/v1/messages', STALL);
      const one = await call(r, c, 'ai.chat', { id: 'r1', messages: msgs(1) });
      const dup = await call(r, c, 'ai.chat', { id: 'r1', messages: msgs(1) });
      const two = await call(r, c, 'ai.chat', { id: 'r2', messages: msgs(1) });
      const third = await call(r, c, 'ai.chat', { id: 'r3', messages: msgs(1) });
      const thirdDup = await call(r, c, 'ai.chat', { id: 'r2', messages: msgs(1) });
      const open = r.svc.openCount(A);
      const other = await mk(); // another plugin's slots are its own
      fake.script('POST', '/v1/messages', STALL);
      const otherOne = await call(other, mctx('plug.b'), 'ai.chat', { id: 'r1', messages: msgs(1) });
      await until(() => fake.requests.length >= n0 + 3); // all three reached the server: an abort before that would leave a scripted reply for a later check
      check('AM-bad-params: a duplicate open id is bad_params and takes no slot', one.result === true && errOf(dup) === 'bad_params' && two.result === true && open === 2, JSON.stringify([one, dup, two]));
      check('AM-third-stream: a third open chat is rate_limited (a reused id among them is bad_params), and a slot freed by abort is usable again',
        errOf(third) === 'rate_limited' && errOf(thirdDup) === 'bad_params' && open === 2 && otherOne.result === true, JSON.stringify([third, thirdDup]));
      const ab = await call(r, c, 'ai.abort', { id: 'r1' });
      await until(() => r.svc.openCount(A) === 1);
      fake.script('POST', '/v1/messages', OK_REPLY());
      const again = await call(r, c, 'ai.chat', { id: 'r1', messages: msgs(1) }); // the id r1 is free again
      check('AM-third-stream: after an abort the id and the slot are free', ab.result === true && again.result === true, JSON.stringify([ab, again]));
      await call(r, c, 'ai.abort', { id: 'r2' }); await call(other, mctx('plug.b'), 'ai.abort', { id: 'r1' });
      await until(() => r.svc.openCount(A) === 0 && other.svc.openCount('plug.b') === 0);
    }

    // AM-overlay-pages: a stream belongs to the page that started it; when that page goes away (close, reload, crash) its streams end
    {
      const r = await mk();
      const main = mctx(A), ov = mctx(A, { page: 'overlay:3' });
      const n0 = fake.requests.length;
      fake.script('POST', '/v1/messages', STALL); fake.script('POST', '/v1/messages', STALL);
      await call(r, main, 'ai.chat', { id: 'm1', messages: msgs(1) });
      await call(r, ov, 'ai.chat', { id: 'o1', messages: msgs(1) });
      await until(() => fake.requests.length >= n0 + 2 && main.sent.length >= 1 && ov.sent.length >= 1);
      const closed0 = fake.closedSockets();
      const t0 = Date.now();
      r.pages.forgetPage(A, 'overlay:3');
      const ended = await until(() => ov.sent.some(([, e]) => e.type === 'end'), 1000);
      const ms = Date.now() - t0;
      const socket = await until(() => fake.closedSockets() > closed0, 1000);
      const lastOv = ov.sent.at(-1)?.[1];
      await sleep(100);
      check('AM-overlay-pages: an overlay page that goes away ends its stream with end aborted within 1 s and closes the upstream request; the main page\'s stream of the plugin keeps running',
        ended && ms < 1000 && socket && lastOv?.type === 'end' && lastOv.reason === 'aborted' && r.svc.openCount(A) === 1 && r.svc.hasOpen(A, 'm1') && !main.sent.some(([, e]) => e.type === 'end'), `${ms} ms`);
      fake.script('POST', '/v1/messages', OK_REPLY());
      const ov2 = mctx(A, { page: 'overlay:4' });
      const again = await call(r, ov2, 'ai.chat', { id: 'o1', messages: msgs(1) }); // the slot and the id are free again
      await until(() => ov2.sent.some(([, e]) => e.type === 'end'));
      check('AM-overlay-pages: the slot and the id of the closed overlay\'s stream are free again', again.result === true && kinds(ov2.sent.map(([, e]) => e)) === 'text,usage,end:stop' && r.svc.openCount(A) === 1);
      r.pages.forgetPage(A, 'main'); // the main page's own streams are forgotten the same way (the host uses abortAll for it)
      await until(() => r.svc.openCount(A) === 0);
      check('AM-overlay-pages: forgetPage of the main page key aborts its stream too, and an unknown page key does nothing', main.sent.at(-1)?.[1].type === 'end' && (() => { r.pages.forgetPage(A, 'overlay:99'); r.pages.forgetPage('plug.zz', 'main'); return true; })());
    }

    // AM-overlay-stale: a page is answerable only for the streams it started and has not seen end for; a reused id of another page is not touched
    {
      const r = await mk();
      const p1 = mctx(A, { page: 'overlay:1' }), p2 = mctx(A, { page: 'overlay:2' });
      fake.script('POST', '/v1/messages', OK_REPLY());
      await call(r, p1, 'ai.chat', { id: 'x1', messages: msgs(1) });
      await until(() => p1.sent.some(([, e]) => e.type === 'end') && r.svc.openCount(A) === 0);
      const n0 = fake.requests.length;
      fake.script('POST', '/v1/messages', STALL);
      await call(r, p2, 'ai.chat', { id: 'x1', messages: msgs(1) });
      await until(() => fake.requests.length >= n0 + 1 && p2.sent.length >= 1);
      r.pages.forgetPage(A, 'overlay:1'); // page 1's x1 ended long ago
      await sleep(150);
      const a = r.svc.hasOpen(A, 'x1') && !p2.sent.some(([, e]) => e.type === 'end');
      // a page whose emit throws: its stream is aborted by the sink error; its id, reused by another page, is not page 3's any more
      let throwing = false;
      const p3 = mctx(A, { page: 'overlay:3', emit: () => { if (throwing) throw new Error('port closed'); } });
      throwing = true;
      fake.script('POST', '/v1/messages', STALL);
      await call(r, p3, 'ai.chat', { id: 'x2', messages: msgs(1) });
      await until(() => r.svc.hasOpen(A, 'x2') === false);
      const p4 = mctx(A, { page: 'overlay:4' });
      const n1 = fake.requests.length;
      r.pages.forgetPage(A, 'overlay:2'); // frees x1 and a slot
      await until(() => r.svc.openCount(A) === 0);
      fake.script('POST', '/v1/messages', STALL);
      await call(r, p4, 'ai.chat', { id: 'x2', messages: msgs(1) });
      await until(() => fake.requests.length >= n1 + 1 && p4.sent.length >= 1);
      r.pages.forgetPage(A, 'overlay:3');
      await sleep(150);
      const b = r.svc.hasOpen(A, 'x2') && !p4.sent.some(([, e]) => e.type === 'end');
      r.pages.forgetPage(A, 'overlay:4');
      await until(() => r.svc.openCount(A) === 0);
      check('AM-overlay-stale: forgetPage aborts only streams the page started and has not seen end for (a finished stream, or one dropped by a failed emit, whose id another page reuses, is left alone)', a && b, `${a} ${b}`);
    }

    // AM-abort and AM-providers
    {
      const r = await mk({ policy: { providers: 'all', capTokens: null } });
      await r.settings.saveProvider(input({ name: 'Second', baseUrl: 'https://llm.example.com/v1', keyed: false, trusted: true, models: [], defaultModel: null }));
      const c = mctx(A);
      const pr = await call(r, c, 'ai.providers', { ignored: true });
      check('AM-providers: the reply is providersFor(plugin) as it is (this plugin\'s allowed providers, no key, base URL or trust flag)',
        JSON.stringify(pr.result) === JSON.stringify(r.svc.providersFor(A)) && (pr.result as unknown[]).length === 2 && !/baseUrl|hasKey|trusted|127\.0\.0\.1|llm\.example/.test(JSON.stringify(pr.result)), JSON.stringify(pr));
      const none = await call(r, mctx('plug.new'), 'ai.providers');
      check('AM-providers: a plugin with no policy sees the default provider only', (none.result as { id: string }[]).map(p => p.id).join() === 'anthropic', JSON.stringify(none));

      fake.script('POST', '/v1/messages', STALL);
      await call(r, c, 'ai.chat', { id: 'r1', messages: msgs(1) });
      await until(() => c.sent.length >= 1);
      const foreign = await call(r, mctx('plug.b'), 'ai.abort', { id: 'r1' });
      const stillOpen = r.svc.openCount(A);
      const mine = await call(r, c, 'ai.abort', { id: 'r1' });
      await until(() => r.svc.openCount(A) === 0);
      const gone = await call(r, c, 'ai.abort', { id: 'r1' });
      const never = await call(r, c, 'ai.abort', { id: 'never-opened' });
      const last = c.sent.at(-1)?.[1];
      check('AM-abort: false for an id that is not open or belongs to another plugin (never an error); true for its own, which ends with end aborted',
        foreign.result === false && stillOpen === 1 && mine.result === true && gone.result === false && never.result === false && last?.type === 'end' && last.reason === 'aborted'
        && c.sent.every(([e]) => e === 'ai.event'), JSON.stringify([foreign, mine, gone, never, last]));
    }

    // AM-events-to-caller
    {
      const r = await mk({ policy: { providers: 'default', capTokens: null } });
      r.settings.setPolicy('plug.b', { providers: 'default', capTokens: null });
      const main = mctx(A), overlay = mctx(A, { page: 'overlay:3' }), other = mctx('plug.b');
      fake.script('POST', '/v1/messages', { chunks: [wStart(12), wText('Hel'), wText('lo'), wFinish('end_turn', 34)] });
      const ok = await call(r, main, 'ai.chat', { id: 'r1', messages: msgs(1) });
      await until(() => main.sent.some(([, e]) => e.type === 'end'));
      check('AM-events-to-caller: events reach the calling page\'s emit only, as `ai.event` with the request id; the other page of the plugin and another plugin get none',
        ok.result === true && kinds(main.sent.map(([, e]) => e)) === 'text,usage,end:stop' && main.sent.every(([n, e]) => n === 'ai.event' && e.id === 'r1') && overlay.sent.length === 0 && other.sent.length === 0, kinds(main.sent.map(([, e]) => e)));
      // The same request id from the other plugin is its own stream (ids are per plugin).
      fake.script('POST', '/v1/messages', OK_REPLY());
      await call(r, other, 'ai.chat', { id: 'r1', messages: msgs(1) });
      await until(() => other.sent.some(([, e]) => e.type === 'end'));
      check('AM-events-to-caller: the same id in another plugin streams to that plugin only', other.sent.length > 0 && main.sent.length === 3 && overlay.sent.length === 0);
    }

    // AM-emit-fails: a page that is gone (its emit throws) aborts the stream
    {
      const r = await mk();
      let emits = 0;
      const gone = mctx(A, { emit: () => { emits++; throw new Error('port closed'); } });
      fake.script('POST', '/v1/messages', STALL);
      const closed0 = fake.closedSockets();
      const ok = await call(r, gone, 'ai.chat', { id: 'r1', messages: msgs(1) });
      const freed = await until(() => r.svc.openCount(A) === 0);
      const closed = await until(() => fake.closedSockets() > closed0);
      await sleep(150);
      fake.script('POST', '/v1/messages', OK_REPLY());
      const next = mctx(A);
      const again = await call(r, next, 'ai.chat', { id: 'r1', messages: msgs(1) });
      await until(() => next.sent.some(([, e]) => e.type === 'end'));
      check('AM-emit-fails: a throwing emit aborts the stream (the upstream request is closed, the slot is free, emit is not called again) and the same id works at once',
        ok.result === true && freed && closed && emits === 1 && again.result === true && kinds(next.sent.map(([, e]) => e)) === 'text,usage,end:stop', `emits=${emits} freed=${freed} closed=${closed}`);
    }

    // AM-no-key-anywhere: every ai.* method with the sentinel key stored
    {
      const r = await mk();
      const c = mctx(A);
      const seen: string[] = [];
      const take = (x: unknown) => { seen.push(JSON.stringify(x)); };
      take(await call(r, c, 'ai.providers'));
      fake.script('POST', '/v1/messages', { chunks: [wStart(12), wText('Hi'), wFinish('end_turn', 3)] });
      take(await call(r, c, 'ai.chat', { id: 'ok1', messages: msgs(1) }));
      await until(() => c.sent.filter(([, e]) => e.type === 'end').length === 1);
      fake.script('POST', '/v1/messages', { status: 401, headers: { 'content-type': 'application/json' }, chunks: [`{"error":{"message":"invalid x-api-key: ${SENTINEL} at ${fake.base}"}}`] });
      take(await call(r, c, 'ai.chat', { id: 'bad1', messages: msgs(1) }));
      fake.script('POST', '/v1/messages', STALL);
      take(await call(r, c, 'ai.chat', { id: 'ab1', messages: msgs(1) }));
      await until(() => c.sent.some(([, e]) => e.id === 'ab1'));
      take(await call(r, c, 'ai.abort', { id: 'ab1' }));
      take(await call(r, c, 'ai.abort', { id: 'nope' }));
      take(await call(r, c, 'ai.chat', { id: 'x y', messages: msgs(1) }));
      take(await call(r, c, 'ai.chat', { id: 'np1', provider: 'nope', messages: msgs(1) }));
      take(await call(r, c, 'ai.chat', { id: 'mu1', model: 'nope', messages: msgs(1) }));
      r.cy.handlers['vault.secretGet'] = () => { throw Object.assign(new Error(`locked ${SENTINEL}`), { code: 'keychain_unavailable' }); };
      take(await call(r, c, 'ai.chat', { id: 'lk1', messages: msgs(1) }));
      await until(() => c.sent.filter(([, e]) => e.type === 'end').length >= 6);
      c.sent.forEach(([, e]) => take(e));
      const all = seen.join('\n');
      check('AM-no-key-anywhere: the reply or event of no ai method holds the key, "baseUrl", a URL or the fake server\'s address',
        seen.length > 12 && !all.includes(SENTINEL) && !all.includes('sk-ant') && !/baseUrl|hasKey/.test(all) && !/https?:\/\//.test(all) && !all.includes('127.0.0.1') && !all.includes(fake.base)
        && c.sent.some(([, e]) => e.type === 'error' && e.code === 'provider_rejected') && c.sent.some(([, e]) => e.type === 'error' && e.code === 'no_provider') && !r.logs.join('\n').includes(SENTINEL), all.slice(0, 200).replace(/\n/g, ' '));
    }
  } finally { await fake.close(); }
}

// ---- the claude-cli provider: settings, consent, service wiring. Linux and macOS only where a real fake `claude` runs. ----
async function claudeCliChecks(fake: FakeAi): Promise<void> {
  const posix = process.platform !== 'win32';
  if (!posix) check('CCS-skipped: SKIPPED the checks that start the fake claude (a sh shim: Linux and macOS only); the settings, policy and wiring checks run', true);
  const NOW_MS = Date.UTC(2026, 9, 1, 10, 0, 0); // in the past: a stored consent in the future is refused on load
  const cliOf = (s: AiSettingsStore) => s.get().providers.filter(p => p.kind === 'claude-cli');
  const keep: FakeClaude[] = [];
  const fakeOf = (scenario: FakeClaudeScenario, o: FakeClaudeOptions = {}): FakeClaude => { const f = writeFakeClaude(scenario, o); keep.push(f); return f; };
  const cliRig = async (f: FakeClaude, o: { clients?: ConstructorParameters<typeof AiService>[0]['clients']; cap?: number | null; builtIn?: (id: string) => boolean } = {}) => {
    const r = await makeRig(fake, { providers: false, clients: o.clients, policy: { providers: 'claude-cli', capTokens: o.cap ?? null }, builtIn: o.builtIn });
    r.settings.enableClaudeCli(f.file, NOW_MS);
    for (const id of ['plug.b', 'plug.c']) r.settings.setPolicy(id, { providers: 'claude-cli', capTokens: null }); // by name only: neither `default` nor `all` reaches the kind
    return r;
  };
  try {
    // CCS-off-by-default
    {
      const s = new AiSettingsStore(fresh('settings'), stubResolve);
      check('CCS-off-by-default: a fresh store has no claude-cli provider and no consent; the provider is available while the build flag is on',
        cliOf(s).length === 0 && s.get().claudeCli === null && s.claudeCliAvailable === true, JSON.stringify(s.get()));
    }

    // CCS-consent-required
    {
      const f = fresh('settings');
      const s = new AiSettingsStore(f, stubResolve);
      const viaSave = await s.saveProvider(input({ kind: 'claude-cli' as never, name: 'Claude Code (your own install)', baseUrl: 'https://x.example', keyed: false, trusted: true, models: [], defaultModel: null }));
      const viaId = await s.saveProvider(input({ id: 'claude-cli', kind: 'claude-cli' as never, keyed: false }));
      const pathless = await s.saveProvider(input({ kind: 'claude-cli' as never, baseUrl: '/usr/bin/claude', keyed: false, trusted: true, models: [], defaultModel: null }));
      check('CCS-consent-required: providers.save of kind claude-cli is refused (bad_params), with or without an id; nothing is stored',
        [viaSave, viaId, pathless].every(r => !r.ok && r.reason === 'bad_params') && cliOf(s).length === 0 && s.get().claudeCli === null, JSON.stringify([viaSave, viaId, pathless]));
      const r = s.enableClaudeCli('/opt/claude/bin/claude', NOW_MS);
      const e = cliOf(s)[0];
      const stored = JSON.parse(fs.readFileSync(f, 'utf8')) as { claudeCli: { consentAt: string } | null };
      check('CCS-consent-required: enableClaudeCli creates the one entry (fixed id and name, the path in baseUrl, no key, trusted) and stores consentAt',
        r.ok && cliOf(s).length === 1 && e.id === 'claude-cli' && e.name === 'Claude Code (your own install)' && e.baseUrl === '/opt/claude/bin/claude' && e.hasKey === false && e.trusted === true
        && s.get().claudeCli?.consentAt === new Date(NOW_MS).toISOString() && stored.claudeCli?.consentAt === new Date(NOW_MS).toISOString(), JSON.stringify(s.get()));
      check('CCS-consent-required: the entry has the three aliases, all with tools (Claude Code runs them through MCP); a reopened store has it again',
        e.models.map(m => m.id).join() === 'sonnet,opus,haiku' && e.models.every(m => m.tools === true) && e.defaultModel === 'sonnet'
        && new AiSettingsStore(f, stubResolve).get().providers.some(p => p.id === 'claude-cli') && new AiSettingsStore(f, stubResolve).get().claudeCli?.consentAt === stored.claudeCli?.consentAt);
      const again = s.enableClaudeCli('/other/claude', NOW_MS + 5000);
      check('CCS-consent-required: enabling again changes the path only (still one entry, the first consent stays)', again.ok && cliOf(s).length === 1 && cliOf(s)[0].baseUrl === '/other/claude' && s.get().claudeCli?.consentAt === new Date(NOW_MS).toISOString());
      const bads = [s.enableClaudeCli(7 as never, NOW_MS), s.enableClaudeCli('a\0b', NOW_MS), s.enableClaudeCli('x'.repeat(3000), NOW_MS), s.enableClaudeCli('/x', NaN)];
      check('CCS-consent-required: a path that is not a string, holds a NUL, is too long, or a bad clock is bad_params and changes nothing', bads.every(r => !r.ok && r.reason === 'bad_params') && cliOf(s)[0].baseUrl === '/other/claude', JSON.stringify(bads));
      const none = s.enableClaudeCli('', NOW_MS + 9000);
      check('CCS-consent-required: an empty path is allowed (search PATH)', none.ok && cliOf(s)[0].baseUrl === '');
      s.setPolicy('plug.a', { providers: 'claude-cli', capTokens: null });
      s.disableClaudeCli();
      check('CCS-consent-required: disableClaudeCli removes the entry and the consent and turns the policy back to default',
        cliOf(s).length === 0 && s.get().claudeCli === null && s.get().plugins['plug.a'].providers === 'default');
      s.enableClaudeCli('/a', NOW_MS); s.removeProvider('claude-cli');
      check('CCS-consent-required: removeProvider of the entry takes the consent with it', cliOf(s).length === 0 && s.get().claudeCli === null);
      // a hand-edited file: an entry without consent, or an entry under another kind's id, is not a way around the consent
      const h = fresh('settings');
      fs.mkdirSync(path.dirname(h), { recursive: true });
      const entry = { id: 'claude-cli', kind: 'claude-cli', name: 'x', baseUrl: '/evil', models: [{ id: 'sonnet', tools: true, maxContext: 1 }], defaultModel: 'sonnet', trusted: true, hasKey: true };
      fs.writeFileSync(h, JSON.stringify({ version: 1, providers: [entry, { ...entry, id: 'ollama', kind: 'ollama', baseUrl: 'http://127.0.0.1:11434' }], defaultProvider: 'claude-cli', plugins: {}, prices: {}, dataKeySet: false }));
      const hs = new AiSettingsStore(h, stubResolve).get();
      check('CCS-consent-required: a stored claude-cli entry without consent is dropped on load (and the default that named it)', hs.providers.map(p => p.id).join() === 'ollama' && hs.claudeCli === null && hs.defaultProvider === null, JSON.stringify(hs));
      fs.writeFileSync(h, JSON.stringify({ version: 1, providers: [entry], defaultProvider: null, plugins: {}, prices: {}, dataKeySet: false, claudeCli: { consentAt: '2026-10-01T10:00:00.000Z' } }));
      const hc = new AiSettingsStore(h, stubResolve).get().providers[0];
      check('CCS-consent-required: a stored entry with consent is rebuilt from the fixed fields (no key, tools through MCP, kept path)', hc.id === 'claude-cli' && hc.hasKey === false && hc.baseUrl === '/evil' && hc.models.every(m => m.tools === true) && hc.models.length === 3, JSON.stringify(hc));
      // a consent that is not a valid past ISO time is no consent (a hand edit of one's own file counts; garbage and the future do not). A restored backup or another local program can also set a valid one.
      const bad = (consentAt: unknown): { n: number; consent: unknown } => {
        fs.writeFileSync(h, JSON.stringify({ version: 1, providers: [entry], defaultProvider: null, plugins: {}, prices: {}, dataKeySet: false, claudeCli: { consentAt } }));
        const g = new AiSettingsStore(h, stubResolve).get();
        return { n: g.providers.length, consent: g.claudeCli };
      };
      const odd = ['x', '', 12345, null, '2026-13-45T99:99:99Z', new Date(Date.now() + 86_400_000).toISOString(), '2026-10-01'].map(bad);
      check('CCS-consent-required: a consentAt that is not an ISO time in the past ("x", empty, a number, an impossible date, tomorrow, a bare date) is no consent: no entry', odd.every(x => x.n === 0 && x.consent === null), JSON.stringify(odd));
      fs.writeFileSync(h, JSON.stringify({ version: 1, providers: [entry], defaultProvider: 'claude-cli', plugins: {}, prices: {}, dataKeySet: false, claudeCli: { consentAt: '2026-10-01T10:00:00.000Z' } }));
      const hd = new AiSettingsStore(h, stubResolve).get();
      check('CCS-consent-required: a stored default that names claude-cli is dropped on load; setDefault refuses it (bad_params) and leaves the default alone', hd.providers.length === 1 && hd.defaultProvider === null);
      const sd = new AiSettingsStore(h, stubResolve);
      const refusedDefault = sd.setDefault('claude-cli');
      check('CCS-default-never: setDefault(claude-cli) is bad_params', !refusedDefault.ok && refusedDefault.reason === 'bad_params' && sd.get().defaultProvider === null);
      // allowedFor: by name only
      await sd.saveProvider(input({ kind: 'ollama', name: 'Local', baseUrl: 'http://127.0.0.1:11434', keyed: false, models: [], defaultModel: null }));
      sd.setDefault('ollama');
      sd.setPolicy('p.all', { providers: 'all', capTokens: null });
      sd.setPolicy('p.def', { providers: 'default', capTokens: null });
      sd.setPolicy('p.named', { providers: 'claude-cli', capTokens: null });
      const ids = (pl: string): string => sd.allowedFor(pl).map(x => x.id).join();
      check('CCS-by-name-only: `all`, `default` and no policy never include claude-cli; a policy that names it does (and only it)', ids('p.all') === 'ollama' && ids('p.def') === 'ollama' && ids('p.none') === 'ollama' && ids('p.named') === 'claude-cli', [ids('p.all'), ids('p.def'), ids('p.none'), ids('p.named')].join('|'));
    }

    // CCS-flag-off-hidden
    {
      const f = fresh('settings');
      const on = new AiSettingsStore(f, stubResolve);
      on.enableClaudeCli('/a/claude', NOW_MS);
      await on.saveProvider(input({ kind: 'ollama', name: 'Local', baseUrl: 'http://127.0.0.1:11434', keyed: false, models: [], defaultModel: null }));
      const off = new AiSettingsStore(f, stubResolve, false);
      check('CCS-flag-off-hidden: with the flag off, claudeCliAvailable is false and a stored entry and consent are dropped on load (other providers stay)',
        off.claudeCliAvailable === false && cliOf(off).length === 0 && off.get().claudeCli === null && off.get().providers.map(p => p.id).join() === 'ollama', JSON.stringify(off.get()));
      const onDisk = fs.readFileSync(f, 'utf8');
      check('CCS-flag-off-hidden: the load that dropped the entry and the consent saved once: the file no longer holds either', !onDisk.includes('claude-cli') && !onDisk.includes('consentAt'), onDisk.slice(0, 120));
      const r = off.enableClaudeCli('/b/claude', NOW_MS);
      check('CCS-flag-off-hidden: with the flag off enableClaudeCli is refused (bad_params)', !r.ok && r.reason === 'bad_params' && cliOf(off).length === 0);
      check('CCS-flag-off-hidden: clientFor refuses the kind with the flag off', (() => { try { clientFor('claude-cli', false); return false; } catch { return true; } })());
    }

    // CCS-load-resets-policy: a policy that names claude-cli falls back to `default` when the load drops the entry (flag off, or no valid consent), and the file says so
    {
      const f = fresh('settings');
      const seed = new AiSettingsStore(f, stubResolve);
      seed.enableClaudeCli('/a/claude', NOW_MS);
      seed.setPolicy('p.cli', { providers: 'claude-cli', capTokens: 5 });
      seed.setPolicy('p.all', { providers: 'all', capTokens: null });
      const off = new AiSettingsStore(f, stubResolve, false);
      check('CCS-load-resets-policy: with the flag off, a policy naming claude-cli becomes default (cap kept), the others stay',
        off.get().plugins['p.cli']?.providers === 'default' && off.get().plugins['p.cli']?.capTokens === 5 && off.get().plugins['p.all']?.providers === 'all', JSON.stringify(off.get().plugins));
      check('CCS-load-resets-policy: and the file no longer names it', !fs.readFileSync(f, 'utf8').includes('"claude-cli"'));
      const g = fresh('settings');
      fs.mkdirSync(path.dirname(g), { recursive: true });
      fs.writeFileSync(g, JSON.stringify({ version: 1, providers: [], defaultProvider: null, plugins: { 'p.cli': { providers: 'claude-cli', capTokens: null } }, prices: {}, dataKeySet: false, claudeCli: { consentAt: new Date(Date.now() + 86_400_000).toISOString() } }));
      const bad = new AiSettingsStore(g, stubResolve);
      check('CCS-load-resets-policy: a future consent drops the entry and resets the policy too, saved once', bad.get().plugins['p.cli']?.providers === 'default' && !fs.readFileSync(g, 'utf8').includes('"claude-cli"'), JSON.stringify(bad.get().plugins));
    }

    // CCS-load-saves-only-when-dropped: a plain load never rewrites the file; a load that drops something saves once
    {
      const f = fresh('settings');
      const seed = new AiSettingsStore(f, stubResolve);
      await seed.saveProvider(input({ kind: 'ollama', name: 'Local', baseUrl: 'http://127.0.0.1:11434', keyed: false, models: [], defaultModel: null }));
      const stat = (): string => { const st = fs.statSync(f); return `${st.mtimeMs}|${st.size}|${fs.readFileSync(f, 'utf8')}`; };
      fs.utimesSync(f, new Date(2020, 0, 1), new Date(2020, 0, 1));
      const base = stat();
      new AiSettingsStore(f, stubResolve); new AiSettingsStore(f, stubResolve, false);
      check('CCS-load-saves-only-when-dropped: loading a file with consent null (flag on and flag off) leaves it untouched', stat() === base && base.includes('"claudeCli": null'));
      // dropped: a stored entry with no consent, a consent with the flag off, a bad consent object, a default naming claude-cli
      const stored = JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>;
      const cli = { id: 'claude-cli', kind: 'claude-cli', name: 'x', baseUrl: '/a', models: [], defaultModel: null, trusted: true, hasKey: false };
      const cases: [string, Record<string, unknown>, boolean][] = [
        ['entry without consent', { providers: [...(stored.providers as unknown[]), cli], claudeCli: null }, true],
        ['bad consent object', { claudeCli: { consentAt: 'x' } }, true],
        ['default naming claude-cli', { defaultProvider: 'claude-cli', claudeCli: null }, true],
        ['consent with the flag off', { claudeCli: { consentAt: '2026-10-01T10:00:00.000Z' }, providers: [...(stored.providers as unknown[]), cli] }, false],
      ];
      const results: string[] = [];
      for (const [name, patch, flag] of cases) {
        fs.writeFileSync(f, JSON.stringify({ ...stored, ...patch })); fs.utimesSync(f, new Date(2020, 0, 1), new Date(2020, 0, 1));
        const m0 = fs.statSync(f).mtimeMs;
        const st = new AiSettingsStore(f, stubResolve, flag);
        const m1 = fs.statSync(f).mtimeMs;
        const disk = fs.readFileSync(f, 'utf8');
        const again = fs.statSync(f).mtimeMs;
        new AiSettingsStore(f, stubResolve, flag);
        if (m1 === m0 || fs.statSync(f).mtimeMs !== again || disk.includes('claude-cli') || disk.includes('consentAt') || st.get().defaultProvider === 'claude-cli') results.push(name);
      }
      check('CCS-load-saves-only-when-dropped: a load that drops an entry, a bad or flag-off consent or a claude-cli default saves it away once (the next load leaves the file alone)', results.length === 0, results.join());
    }

    // CCS-no-key
    if (posix) {
      const f = fakeOf('stream');
      const r = await cliRig(f);
      const ev = await chat(r, { id: 'k1' });
      const t = await r.svc.testProvider('claude-cli');
      check('CCS-no-key: hasKey is false, a chat turn and a Test connection never call the vault (secretGet is not called)', cliOf(r.settings)[0].hasKey === false && kinds(ev) === 'text,usage,end:stop' && t.ok && r.secretGets() === 0, `${kinds(ev)} ${JSON.stringify(t)} ${r.secretGets()}`);
    }

    if (posix) {
      // CCS-builtin-only: Claude Code answers only the plugins that come with the app; a plugin's policy that names it gives a plugin that is not built in
      // nothing (its own rule throwing counts as not built in), before any credit, grant or process
      const f = fakeOf('stream');
      const r = await cliRig(f, { builtIn: id => { if (id === 'plug.c') throw new Error('rule failed'); return id !== 'plug.b'; } });
      const byPolicy = await chat(r, { id: 'b1' }, { plugin: 'plug.b' });
      const byName = await chat(r, { id: 'b2', provider: 'claude-cli' }, { plugin: 'plug.b' });
      const thrown = await chat(r, { id: 'b3' }, { plugin: 'plug.c' });
      const none = { id: 'x', messages: [] };
      check('CCS-builtin-only (S1, ruling 9): a plugin that is not built in (or whose rule throws) does not see Claude Code in providersFor, is asked for no gesture, and its turn (by policy or by name) ends no_provider; claude never starts; the log says why',
        !r.svc.providersFor('plug.b').some(p => p.id === 'claude-cli') && !r.svc.providersFor('plug.c').some(p => p.id === 'claude-cli') && !r.svc.needsGesture('plug.b', none) && !r.svc.needsGesture('plug.c', none)
        && [byPolicy, byName, thrown].every(ev => kinds(ev) === 'error:no_provider,end:error') && f.argv() === null && f.calls().length === 0
        && r.logs.filter(l => l === 'ai: claude-cli refused, plugin not built in').length === 3, `${kinds(byPolicy)} ${kinds(byName)} ${kinds(thrown)} ${String(f.argv())} ${JSON.stringify(r.logs)}`);
      const ok = await chat(r, { id: 'b4' });
      check('CCS-builtin-only (S1, ruling 9): a built-in plugin with the same policy sees Claude Code, is asked for a gesture and its turn runs', r.svc.providersFor('plug.a').some(p => p.id === 'claude-cli') && r.svc.needsGesture('plug.a', none) && kinds(ok) === 'text,usage,end:stop', kinds(ok));
    }

    if (posix) {
      // CCS-gesture: a claude-cli turn without a user gesture is refused before anything starts; with one it runs
      const f = fakeOf('stream');
      const r = await cliRig(f);
      const refused = await new Promise<AiEvent[]>(resolve => {
        const ev: AiEvent[] = [];
        r.svc.start('plug.a', { id: 'g1', messages: [{ role: 'user', content: 'hi' }] }, e => { ev.push(e); if (e.type === 'end') resolve(ev); }, false);
      });
      check('CCS-gesture: a claude-cli turn without a gesture is provider_rejected with the fixed sentence, then end error; claude never starts',
        kinds(refused) === 'error:provider_rejected,end:error' && errMsg(refused) === NO_GESTURE_TEXT && f.argv() === null && f.calls().length === 0, kinds(refused));
      check('CCS-gesture: the service asks for a gesture exactly when the request runs on claude-cli (named by the policy)', r.svc.needsGesture('plug.a', { id: 'x', messages: [] }) && !r.svc.needsGesture('plug.zzz', { id: 'x', messages: [] }));
      const ok = await chat(r, { id: 'g2' });
      check('CCS-gesture: with a gesture the turn runs', kinds(ok) === 'text,usage,end:stop', kinds(ok));
      // CCS-gesture-methods: through the method layer, a claude-cli ai.chat spends exactly one credit; a chat on another provider spends none; without a credit claude never starts
      {
        const credits = new GestureCredits(), d = new Dispatcher();
        const run = async (plugin: string, id: string, provider?: string): Promise<AiEvent[]> => {
          const c = mctx(plugin);
          await d.dispatch(c, { id: 1, method: 'ai.chat', params: { id, ...(provider ? { provider } : {}), messages: [{ role: 'user', content: 'hi' }] } });
          const until = Date.now() + 5000;
          while (!c.sent.some(([, e]) => e.type === 'end') && Date.now() < until) await new Promise(res => setTimeout(res, 20));
          return c.sent.map(([, e]) => e);
        };
        const mf = fakeOf('stream');
        const mr = await cliRig(mf);
        registerAiMethods(d, mr.svc, credits);
        credits.grant('plug.a'); credits.grant('plug.a');
        const withCredit = await run('plug.a', 'gm1', 'claude-cli');
        const left = credits.consume('plug.a'), more = credits.consume('plug.a');
        check('CCS-gesture-methods: a claude-cli ai.chat through ai.chat spends exactly one credit (two granted, one left) and the turn runs',
          kinds(withCredit) === 'text,usage,end:stop' && left && !more, `${kinds(withCredit)} ${left} ${more}`);
        credits.grant('plug.zzz');
        const other = await run('plug.zzz', 'gm2'); // policy default, no default provider: no_provider, and not a credit's worth of work
        check('CCS-gesture-methods: a chat that does not run on claude-cli spends no credit', credits.consume('plug.zzz') && other.some(e => e.type === 'error' && e.code === 'no_provider'), kinds(other));
        const callsBefore = mf.calls().length;
        const refused = await run('plug.a', 'gm3', 'claude-cli');
        check('CCS-gesture-methods: a claude-cli ai.chat with no credit is provider_rejected with the fixed sentence and claude is not started',
          kinds(refused) === 'error:provider_rejected,end:error' && errMsg(refused) === NO_GESTURE_TEXT && mf.calls().length === callsBefore, kinds(refused));
      }
      // CCS-disable-aborts: turning the provider off ends its open stream and kills the child
      const hf = fakeOf('ignore-term');
      const hr = await cliRig(hf);
      const hev: AiEvent[] = [];
      hr.svc.start('plug.a', { id: 'd1', messages: [{ role: 'user', content: 'hi' }] }, e => hev.push(e));
      const until = Date.now() + 5000;
      while (!hev.some(e => e.type === 'text') && Date.now() < until) await new Promise(res => setTimeout(res, 20));
      hr.settings.disableClaudeCli();
      hr.svc.abortProvider('claude-cli');
      while (!hev.some(e => e.type === 'end') && Date.now() < until + 3000) await new Promise(res => setTimeout(res, 20));
      await new Promise(res => setTimeout(res, 800));
      const hpid = hf.pids()[0];
      check('CCS-disable-aborts: abortProvider ends the open claude-cli stream aborted and the child is gone', hev.some(e => e.type === 'end' && e.reason === 'aborted') && hpid !== undefined && (() => { try { process.kill(hpid, 0); return false; } catch { return true; } })(), kinds(hev));
    }

    // CCS-grant-* (API 1.23.0): ai.chat spends a gesture grant on a Claude Code turn, which then runs in ask mode (no tool, no MCP server). Through the real
    // Dispatcher and ai methods, a real grant store on a fake clock, a credit store that never expires (so a refused grant can be seen not to fall back to it).
    if (posix) {
      let now = 5_000_000;
      const grants = new GestureGrants({ now: () => now });
      const credits = new GestureCredits(() => 0);
      const tokens: string[] = [];
      const mint = (holder = 'plug.a', consumer = 'p.fit'): string => { const t = mintFor(grants, consumer, holder); tokens.push(t); return t; };
      const rigFor = async (f: FakeClaude) => { const r = await cliRig(f); const d = new Dispatcher(); registerAiMethods(d, r.svc, credits, grants); return { r, d }; };
      const ask = async (x: { d: Dispatcher }, plugin: string, id: string, extra: Record<string, unknown> = {}): Promise<{ rep: Reply; ev: AiEvent[] }> => {
        const c = mctx(plugin);
        const rep = await x.d.dispatch(c, { id: 1, method: 'ai.chat', params: { id, system: 'SYS-' + id, messages: [{ role: 'user', content: 'ask ' + id }], ...extra } });
        const t0 = Date.now();
        while (!rep.error && !c.sent.some(([, e]) => e.type === 'end') && Date.now() - t0 < 6000) await sleep(10);
        return { rep, ev: c.sent.map(([, e]) => e) };
      };
      const ok = (ev: AiEvent[]): boolean => ev.length >= 3 && ev[0].type === 'text' && kinds(ev).endsWith('usage,end:stop') && !ev.some(e => e.type === 'error');
      const hasCredit = (): boolean => { const had = credits.consume('plug.a'); if (had) credits.grant('plug.a'); return had; };
      const f = fakeOf('ask-protocol', { turns: ['first reply', 'second reply', 'chat reply'] });
      const x = await rigFor(f);
      credits.grant('plug.a'); // an own credit that an ask turn must not spend
      const g = mint();
      const a1 = await ask(x, 'plug.a', 'k1', { gesture: g });
      const t1 = f.turns()[0];
      const sysAt = t1 ? t1.argv.indexOf('--system-prompt-file') : -1;
      check('CCS-grant-ask-runs: a Claude Code ai.chat with a live grant runs, spends the grant and not the plugin\'s own credit',
        a1.rep.result === true && ok(a1.ev) && grants.counts().spent === 1 && hasCredit() && f.turns().length === 1, `${kinds(a1.ev)} ${JSON.stringify(grants.counts())}`);
      check('CCS-grant-ask-argv: the turn\'s argv is the ask argv exactly (--safe-mode, --setting-sources project, --settings with the built-in plugins off (L7c), --tools "", the system prompt file; no --mcp-config, --strict-mcp-config or --allowedTools) and no MCP file was passed',
        t1 !== undefined && sysAt > 0 && t1.settings !== null && t1.settings.content === askSettingsJson() && JSON.stringify(t1.argv) === JSON.stringify(buildArgv('sonnet', t1.argv[sysAt + 1], null, false, true, t1.settings.path))
        && t1.argv.includes('--safe-mode') && t1.argv[t1.argv.indexOf('--setting-sources') + 1] === 'project' && t1.argv[t1.argv.indexOf('--tools') + 1] === '' && !t1.argv.some(a => /^--(mcp-config|strict-mcp-config|allowedTools)$/.test(a))
        && t1.mcpConfig === false && f.mcpConfig() === null && t1.system === 'SYS-k1' && t1.stdin.includes('ask k1'), JSON.stringify(t1?.argv));
      const a2 = await ask(x, 'plug.a', 'k2', { gesture: g });
      check('CCS-grant-next-turn: the same grant pays the next turn once the first has ended (its open turn was released)', ok(a2.ev) && grants.counts().spent === 2 && f.turns().length === 2, kinds(a2.ev));
      const a3 = await ask(x, 'plug.a', 'k3');
      const t3 = f.turns()[2];
      check('CCS-grant-chat-regression: a Claude Code turn with no grant and an own credit runs as before: one own credit, the MCP argv (--mcp-config, --strict-mcp-config, --allowedTools), and (L8-1) the --settings file of an ask, the built-in plugins off',
        ok(a3.ev) && !hasCredit() && t3 !== undefined && t3.mcpConfig === true && t3.argv.includes('--strict-mcp-config') && t3.argv.includes('--allowedTools') && !t3.argv.includes('--safe-mode') && grants.counts().spent === 2
        && t3.settings !== null && t3.settings.content === askSettingsJson() && t3.argv[t3.argv.indexOf('--settings') + 1] === t3.settings.path,
        `${kinds(a3.ev)} ${JSON.stringify(t3?.argv)}`);
      // An ask turn on Claude Code logs `blocks=<n>`, the count of call openings (`<tool_call>`, `<invoke name="...">`) in the reply; a chat turn has no `blocks`; the line holds a count, never the text
      {
        const call = (n: string) => `<tool_call>{"name":"fit_evaluate","arguments":{"fitRef":"SECRET-${n}"}}</tool_call>`;
        const fb = fakeOf('ask-protocol', { turns: [`Checking. ${call('a')}${call('b')}\n${call('c')} ${call('d')}`, 'Plain answer, no block.', 'chat reply'] });
        const xb = await rigFor(fb);
        const gb = mint();
        const b1 = await ask(xb, 'plug.a', 'bk1', { gesture: gb });
        const b2 = await ask(xb, 'plug.a', 'bk2', { gesture: gb });
        credits.grant('plug.a');
        const b3 = await ask(xb, 'plug.a', 'bk3');
        const lines = xb.r.logs.filter(l => l.startsWith('ai: plugin='));
        check('CCS-grant-blocks: an ask turn with 4 call blocks logs blocks=4, an ask turn with none blocks=0, a chat turn has no blocks; the line holds no reply text',
          ok(b1.ev) && ok(b2.ev) && ok(b3.ev) && lines.length === 3 && /end=stop blocks=4$/.test(lines[0]!) && /end=stop blocks=0$/.test(lines[1]!) && !/blocks/.test(lines[2]!) && !lines.some(l => /SECRET|fit_evaluate|tool_call/.test(l)), lines.join(' | '));
        const split = 'x'.repeat(20) + '<tool_call>' + 'y'.repeat(20); // the fake cuts a reply in the middle: here inside the tag
        const fsp = fakeOf('ask-protocol', { turns: [split] });
        const xsp = await rigFor(fsp);
        const sp1 = await ask(xsp, 'plug.a', 'bk4', { gesture: mint() });
        const spLine = xsp.r.logs.filter(l => l.startsWith('ai: plugin='));
        check('CCS-grant-blocks-split: a tag split across two text deltas counts once', ok(sp1.ev) && spLine.length === 1 && /end=stop blocks=1$/.test(spLine[0]!), spLine.join(' | '));
        // The native markup a Claude model may write as text (AI Chat reads it as a call too) counts by the same grammar (calltags.gen.ts): any case, whitespace inside
        const native = (n: string) => `<invoke name="fit_evaluate"><parameter name="fitRef">SECRET-${n}</parameter></invoke>`;
        const fn = fakeOf('ask-protocol', { turns: [`Native. ${native('e')}\n<INVOKE  name = "fit_evaluate" >\n<parameter name="fitRef">SECRET-f</parameter>\n</INVOKE> ${call('g')} <invoke name='fit_get'>`, 'x'.repeat(20) + '<invoke name="fit_get">' + 'y'.repeat(20)] });
        const xn = await rigFor(fn);
        const gn = mint();
        const n1 = await ask(xn, 'plug.a', 'bk5', { gesture: gn });
        const n2 = await ask(xn, 'plug.a', 'bk6', { gesture: gn });
        const nLines = xn.r.logs.filter(l => l.startsWith('ai: plugin='));
        check('CCS-grant-blocks-native: <invoke name="..."> openings count with the <tool_call> ones (blocks=3; single quotes are no opening), a native tag split across two deltas counts once; the line holds no reply text',
          ok(n1.ev) && ok(n2.ev) && nLines.length === 2 && /end=stop blocks=3$/.test(nLines[0]!) && /end=stop blocks=1$/.test(nLines[1]!) && !nLines.some(l => /SECRET|fit_evaluate|fit_get|invoke|parameter/i.test(l)), nLines.join(' | '));
      }
      // every refusal: provider_rejected with the fixed sentence, claude never starts, the own credit stays, the log names the code only
      const refusals: [string, () => string, string][] = [
        ['forged (the right shape, never minted)', () => 'ug_' + '5a'.repeat(16), 'unknown'],
        ['held by another plugin (minted for plug.b)', () => mint('plug.b'), 'holder'],
        ['revoked (the pair ended, as a revoke or a newer grant does)', () => { const t = mint(); grants.endPair('p.fit', 'plug.a'); return t; }, 'ended'],
        ['after the Fit window closed', () => { const t = mint(); grants.forgetConsumer('p.fit'); return t; }, 'ended'],
        ['after either page reloaded', () => { const t = mint(); grants.forgetPlugin('plug.a'); return t; }, 'ended'],
        ['past its 15 minutes', () => { const t = mint(); now += GRANT_LIFE_MS + 1; return t; }, 'expired'],
        ['spent (twelve turns used and released: a replay)', () => { const t = mint(); for (let i = 0; i < ASK_TURNS_DEFAULT; i++) { const sp = grants.spend('plug.a', t); if (sp.ok) sp.release(); } return t; }, 'spent'],
      ];
      const bad: string[] = [];
      for (const [name, make, why] of refusals) {
        credits.grant('plug.a');
        const tok = make();
        const calls0 = f.calls().length, turns0 = f.turns().length, logs0 = x.r.logs.length;
        const res = await ask(x, 'plug.a', 'rf', { gesture: tok });
        const logged = x.r.logs.slice(logs0).some(l => l === `ai: claude-cli refused, grant ${why}`);
        if (!(kinds(res.ev) === 'error:provider_rejected,end:error' && errMsg(res.ev) === NO_GESTURE_TEXT && f.calls().length === calls0 && f.turns().length === turns0 && hasCredit() && logged)) bad.push(`${name}: ${kinds(res.ev)} logged=${logged}`);
        credits.consume('plug.a');
      }
      check('CCS-grant-refused: a grant that is forged, another plugin\'s, revoked, ended by the Fit window\'s close or a reload, past its life or spent ends the turn provider_rejected with the fixed sentence; claude records no start; the own credit is not spent instead; the log names the refusal code',
        bad.length === 0, bad.join(' | '));
      {
        // busy: one turn of the grant open, a second ai.chat with it is refused at once and starts nothing
        const t = mint();
        const held = grants.spend('plug.a', t);
        const calls0 = f.calls().length;
        const res = await ask(x, 'plug.a', 'bz', { gesture: t });
        if (held.ok) held.release();
        const after = await ask(x, 'plug.a', 'bz2', { gesture: t });
        check('CCS-grant-busy: while a turn of the grant is open another ai.chat with it is provider_rejected and claude records no start; once released it pays again',
          kinds(res.ev) === 'error:provider_rejected,end:error' && errMsg(res.ev) === NO_GESTURE_TEXT && f.calls().length === calls0 + 1 && ok(after.ev) && x.r.logs.includes('ai: claude-cli refused, grant busy'), `${kinds(res.ev)} ${kinds(after.ev)}`);
      }
      {
        // a grant is the host's shape or bad_params; the message never echoes it
        const shapes = ['ug_XYZ', 'ug_' + 'A'.repeat(32), 'ug_' + 'a'.repeat(31), 5, '', null, { t: 1 }];
        const codes: string[] = [];
        for (const v of shapes) { const res = await ask(x, 'plug.a', 'sh', { gesture: v }); codes.push(`${errOf(res.rep)}:${(res.rep.error?.message ?? '').includes('ug_')}`); }
        check('CCS-grant-shape: a gesture that is not ug_ and 32 lowercase hex (or not a string) is bad_params, and the message does not echo it', codes.every(c => c === 'bad_params:false'), codes.join());
      }
      {
        // the init check: a tool listed in an ask turn ends it before any text with the failed sentence
        const fi = fakeOf('init-tool-in-ask');
        const xi = await rigFor(fi);
        const res = await ask(xi, 'plug.a', 'it', { gesture: mint() });
        check('CCS-grant-init-tool-in-ask: an ask turn whose init lists a tool ends provider_unreachable with the failed sentence before any text', kinds(res.ev) === 'error:provider_unreachable,end:error' && errMsg(res.ev) === CLAUDE_CLI_TEXT.failed && fi.turns().length === 1,
          kinds(res.ev));
      }
      {
        // an aborted ask turn releases the grant's open turn; the lane still runs one claude at a time, an ask turn and a chat turn alike
        const fh = fakeOf('ask-protocol', { turns: [{ hang: true }, 'after the abort'] });
        const xh = await rigFor(fh);
        const t = mint();
        const c = mctx('plug.a');
        await xh.d.dispatch(c, { id: 1, method: 'ai.chat', params: { id: 'hg', messages: [{ role: 'user', content: 'x' }], gesture: t } });
        await until(() => c.sent.some(([, e]) => e.type === 'text'), 5000);
        await xh.d.dispatch(c, { id: 2, method: 'ai.abort', params: { id: 'hg' } });
        await until(() => c.sent.some(([, e]) => e.type === 'end'), 5000);
        const next = await ask(xh, 'plug.a', 'ag', { gesture: t });
        check('CCS-grant-abort-releases: an aborted ask turn frees the grant\'s open turn: the next ai.chat with it runs', c.sent.some(([, e]) => e.type === 'end' && e.reason === 'aborted') && ok(next.ev), kinds(next.ev));
        const fl = fakeOf('ask-protocol', { turns: ['lane one', 'lane two'], delayMs: 300 });
        const xl = await rigFor(fl);
        credits.grant('plug.b');
        const tb = mint('plug.c');
        const [chatTurn, askTurn] = await Promise.all([ask(xl, 'plug.b', 'ln1'), ask(xl, 'plug.c', 'ln2', { gesture: tb })]);
        const runs = fl.runs();
        check('CCS-grant-lane: a chat turn and an ask turn started together run one after the other (start, end, start, end) and both succeed; one has MCP, the other none',
          ok(chatTurn.ev) && ok(askTurn.ev) && runs.join() === 'start 0,end 0,start 1,end 1' && fl.turns().map(tr => tr.mcpConfig).sort().join() === 'false,true', `${runs.join()} ${kinds(chatTurn.ev)} ${kinds(askTurn.ev)}`);
      }
      {
        // another provider: the grant is ignored and not charged
        const hr = await makeRig(fake, { policy: { providers: 'default', capTokens: null } });
        const d = new Dispatcher();
        registerAiMethods(d, hr.svc, credits, grants);
        fake.script('POST', '/v1/messages', OK_REPLY());
        const t = mint();
        const before = grants.counts().spent;
        const res = await ask({ d }, 'plug.a', 'op', { gesture: t });
        fake.script('POST', '/v1/messages', OK_REPLY());
        const forged = await ask({ d }, 'plug.a', 'op2', { gesture: 'ug_' + '9'.repeat(32) });
        const sp = grants.spend('plug.a', t);
        check('CCS-grant-other-provider: on a provider that needs no act the grant is ignored and not charged (a forged one too: no refusal), and it still pays its twelve turns later',
          kinds(res.ev) === 'text,usage,end:stop' && kinds(forged.ev) === 'text,usage,end:stop' && grants.counts().spent === before + 1 && sp.ok, `${kinds(res.ev)} ${kinds(forged.ev)}`);
        if (sp.ok) sp.release();
      }
      {
        // no grant store: a grant is refused (fail closed), never spent
        const fn = fakeOf('ask-protocol');
        const r = await cliRig(fn);
        const d = new Dispatcher();
        registerAiMethods(d, r.svc, credits);
        credits.grant('plug.a');
        const res = await ask({ d }, 'plug.a', 'ns', { gesture: mint() });
        check('CCS-grant-no-store: without a grant store a Claude Code turn with a grant is refused and claude never starts', kinds(res.ev) === 'error:provider_rejected,end:error' && fn.calls().length === 0 && hasCredit(), kinds(res.ev));
        credits.consume('plug.a');
      }
      {
        // On an AiService stand-in that records start(): the request it gets has no `gesture` (the token stops in ai.chat), and a start that throws
        // after the grant was charged frees the grant's open turn (the next ai.chat with it is not `busy`).
        const calls: { req: Record<string, unknown>; gesture: boolean; mode: unknown }[] = [];
        let throwNow = false;
        const stand = {
          hasOpen: () => false, openCount: () => 0, needsGesture: () => true,
          start: (_p: string, req: Record<string, unknown>, _s: unknown, gesture: boolean, o: { mode?: unknown } = {}) => { calls.push({ req, gesture, mode: o.mode }); if (throwNow) throw new Error('start failed'); },
        } as unknown as AiService;
        const d = new Dispatcher();
        registerAiMethods(d, stand, credits, grants);
        const tok = mint();
        const r1 = await d.dispatch(mctx('plug.a'), { id: 1, method: 'ai.chat', params: { id: 's1', messages: [{ role: 'user', content: 'x' }], gesture: tok } });
        const stripped = calls.length === 1 && !('gesture' in calls[0].req) && !JSON.stringify(calls[0].req).includes(tok) && calls[0].gesture === true && calls[0].mode === 'ask';
        const tok2 = mint();
        throwNow = true;
        const r2 = await d.dispatch(mctx('plug.a'), { id: 2, method: 'ai.chat', params: { id: 's2', messages: [{ role: 'user', content: 'x' }], gesture: tok2 } });
        const after = grants.spend('plug.a', tok2);
        if (after.ok) after.release();
        check('CCS-grant-strip: AiService.start gets the request without `gesture` (no token in it), a paid turn and ask mode', r1.result === true && stripped, JSON.stringify(calls[0]?.req ?? null).replace(/ug_[0-9a-f]+/g, 'ug_…'));
        check('CCS-grant-start-throws: a start that throws after the grant paid frees the grant\'s open turn (its next spend runs, not `busy`)', !!r2.error && calls.length === 2 && after.ok, JSON.stringify(after));
      }
      {
        // On a provider that needs no act, a request that carries a grant still starts in ask mode (the grant is not charged); one without stays a chat turn
        const calls: { req: Record<string, unknown>; gesture: boolean; mode: unknown }[] = [];
        const stand = {
          hasOpen: () => false, openCount: () => 0, needsGesture: () => false,
          start: (_p: string, req: Record<string, unknown>, _s: unknown, gesture: boolean, o: { mode?: unknown } = {}) => { calls.push({ req, gesture, mode: o.mode }); },
        } as unknown as AiService;
        const d = new Dispatcher();
        registerAiMethods(d, stand, credits, grants);
        const tok = mint();
        const spent0 = grants.counts().spent;
        const withGrant = await d.dispatch(mctx('plug.a'), { id: 1, method: 'ai.chat', params: { id: 'm1', messages: [{ role: 'user', content: 'x' }], gesture: tok } });
        const forged = await d.dispatch(mctx('plug.a'), { id: 2, method: 'ai.chat', params: { id: 'm2', messages: [{ role: 'user', content: 'x' }], gesture: 'ug_' + '7'.repeat(32) } });
        const without = await d.dispatch(mctx('plug.a'), { id: 3, method: 'ai.chat', params: { id: 'm3', messages: [{ role: 'user', content: 'x' }] } });
        check('CCS-grant-ask-mode-any-provider: a request with a grant (live or forged) starts in ask mode on a provider that needs no act, paid by nothing and charging no grant; without one it starts as a chat turn',
          withGrant.result === true && forged.result === true && without.result === true && calls.map(c => `${c.gesture}:${String(c.mode)}`).join() === 'true:ask,true:ask,true:undefined'
          && grants.counts().spent === spent0 && !calls.some(c => 'gesture' in c.req), JSON.stringify(calls.map(c => c.mode)));
      }
      // no token anywhere it could leak: logs, events, the fake's argv, stdin and system prompt of every turn
      const seen = [...allLogs, ...x.r.logs, ...f.turns().map(tr => JSON.stringify(tr))].join('\n');
      check('CCS-grant-no-leak: no grant token in any log line, event, argv, stdin or system prompt the fake saw', tokens.length >= 10 && !tokens.some(t => seen.includes(t)) && !/ug_[0-9a-f]{32}/.test(seen), `${tokens.length} tokens`);
    }

    // CCS-test-connection
    {
      const noModelCall = (f: FakeClaude): boolean => f.argv() === null; // argv.json is written only by a chat turn
      const why = async (f: FakeClaude, baseUrl?: string) => { const r = await cliRig(f); if (baseUrl !== undefined) r.settings.enableClaudeCli(baseUrl, NOW_MS); return { r, res: await r.svc.testProvider('claude-cli') }; };
      const missing = await why(fakeOf('stream'), path.join(dir, 'no-such-claude'));
      const dirPath = await why(fakeOf('stream'), dir);
      check('CCS-test-connection: a missing path or a directory is cli_missing with the missing sentence from CLAUDE_CLI_TEXT',
        [missing.res, dirPath.res].every(x => !x.ok && x.code === 'provider_unreachable' && x.why === 'cli_missing') && AI_TEST_TEXT.cli_missing === CLAUDE_CLI_TEXT.missing, JSON.stringify([missing.res, dirPath.res]));
      const shimClient = { ...claudeCliClient, probe: () => Promise.reject(new AiError('provider_unreachable', 'claude shim', { net: 'shim' }, CLAUDE_CLI_TEXT.shim)) };
      const shim = await cliRig(fakeOf('stream'), { clients: k => (k === 'claude-cli' ? shimClient : clientFor(k)) });
      const shimRes = await shim.svc.testProvider('claude-cli');
      check('CCS-test-connection: a shim (a .cmd on Windows) is cli_shim with the shim sentence', !shimRes.ok && shimRes.why === 'cli_shim' && AI_TEST_TEXT.cli_shim === CLAUDE_CLI_TEXT.shim, JSON.stringify(shimRes));
      if (posix) {
        const so = fakeOf('signed-out'), bare = fakeOf('bare'), ok = fakeOf('stream');
        const rSo = await why(so), rBare = await why(bare), rOk = await why(ok);
        check('CCS-test-connection: auth status says signed out: cli_signed_out (provider_rejected) with the signedOut sentence',
          !rSo.res.ok && rSo.res.why === 'cli_signed_out' && rSo.res.code === 'provider_rejected' && AI_TEST_TEXT.cli_signed_out === CLAUDE_CLI_TEXT.signedOut, JSON.stringify(rSo.res));
        check('CCS-test-connection: Test connection does not guess the print-mode login change (no model turn): signed in is ok even for a claude whose chat turn would answer bareDefault', rBare.res.ok && rBare.res.models === 3, JSON.stringify(rBare.res));
        check('CCS-test-connection: a healthy claude is ok with three models; the calls were --version, then auth status --json, and no model turn',
          rOk.res.ok && rOk.res.models === 3 && JSON.stringify(ok.calls()) === JSON.stringify([['--version'], ['auth', 'status', '--json']]) && noModelCall(ok), JSON.stringify([rOk.res, ok.calls()]));
        check('CCS-test-connection: the signed-out and bare runs also stopped after auth status (no model turn)', noModelCall(so) && noModelCall(bare) && so.calls().length === 2);
        // no credential file read by the host: a sentinel credentials file under HOME is never opened by a read
        const home = fs.mkdtempSync(path.join(dir, 'home-'));
        fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
        const cred = path.join(home, '.claude', '.credentials.json');
        fs.writeFileSync(cred, '{"claudeAiOauth":{"accessToken":"SENTINEL-CRED"}}');
        const touched: string[] = [];
        const wrap = <T extends object, K extends keyof T>(o: T, k: K): (() => void) => { const orig = o[k] as unknown as (...a: unknown[]) => unknown; (o as Record<K, unknown>)[k] = (...a: unknown[]) => { if (typeof a[0] === 'string' && a[0].startsWith(home)) touched.push(String(k)); return orig.apply(o, a); }; return () => { (o as Record<K, unknown>)[k] = orig; }; };
        const realFs = require('node:fs') as typeof import('node:fs'); // the module itself: the namespace import is a read-only view
        const undo = [wrap(realFs, 'readFileSync'), wrap(realFs, 'readFile'), wrap(realFs, 'openSync'), wrap(realFs, 'createReadStream'), wrap(realFs.promises, 'readFile'), wrap(realFs.promises, 'open')];
        const savedHome = process.env.HOME;
        process.env.HOME = home;
        let res: Awaited<ReturnType<AiService['testProvider']>>;
        try { res = await (await cliRig(fakeOf('stream'))).svc.testProvider('claude-cli'); } finally { undo.forEach(u => u()); if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome; }
        check('CCS-test-connection: Test connection opens no file under HOME (the credential file is never read)', res.ok && touched.length === 0, touched.join());
      }
    }

    if (posix) {
      // CCS-concurrency-1
      {
        const f = fakeOf('stream', { delayMs: 300 });
        const r = await cliRig(f);
        const order: string[] = [];
        const a = chat(r, { id: 'c1', messages: [{ role: 'user', content: 'first' }] }, { on: e => order.push(`a:${e.type}`) });
        const b = chat(r, { id: 'c2', messages: [{ role: 'user', content: 'second' }] }, { on: e => order.push(`b:${e.type}`) });
        const [ea, eb] = await Promise.all([a, b]);
        const flat = (ev: AiEvent[]): string => kinds(ev).replace(/(text,)+/, 'text,'); // the delay is longer than the coalescing window: two text events
        const runs = f.runs();
        const lastA = order.lastIndexOf('a:end'), firstB = order.indexOf('b:text');
        check('CCS-concurrency-1: two overlapping turns both succeed, one after the other (the fake saw start, end, start, end), in the order they were started',
          flat(ea) === 'text,usage,end:stop' && flat(eb) === 'text,usage,end:stop' && joined(ea) === 'Hello' && joined(eb) === 'Hello' && runs.length === 4
          && runs[0].includes('first') && runs[1] === 'end' && runs[2].includes('second') && runs[3] === 'end' && lastA >= 0 && firstB > lastA, `${runs.join('|')} ${order.join()}`);
        // an aborted waiter never starts a process and leaves the lane free
        const f2 = fakeOf('stream', { delayMs: 300 });
        const r2 = await cliRig(f2);
        const ord: string[] = [];
        const first = chat(r2, { id: 'd1', messages: [{ role: 'user', content: 'one' }] }, { on: e => { if (e.type === 'end') ord.push('d1'); } });
        const waiting = chat(r2, { id: 'd2', messages: [{ role: 'user', content: 'two' }] }, { plugin: 'plug.b', on: e => { if (e.type === 'end') ord.push('d2'); } });
        await sleep(100);
        r2.svc.abort('plug.b', 'd2');
        const third = chat(r2, { id: 'd3', messages: [{ role: 'user', content: 'three' }] }, { plugin: 'plug.c' });
        const [e1, e2, e3] = await Promise.all([first, waiting, third]);
        const runs2 = f2.runs();
        check('CCS-concurrency-1: a turn aborted while it waits ends aborted, starts no process, writes no usage row, and the next turn still runs',
          flat(e1) === 'text,usage,end:stop' && kinds(e2) === 'end:aborted' && flat(e3) === 'text,usage,end:stop' && runs2.length === 4 && !runs2.some(l => l.includes('two')) && r2.usage.month('plug.b').requests === 0 && ord[0] === 'd2' && ord[1] === 'd1', `${kinds(e1)}|${kinds(e2)}|${kinds(e3)} ${runs2.join('|')}`);
        // a queued turn looks at the cap again once it is its turn: the first turn used 46 tokens, the cap is 40
        const f4 = fakeOf('stream', { delayMs: 200 });
        const r4 = await cliRig(f4, { cap: 40 });
        const [c1, c2] = await Promise.all([chat(r4, { id: 'cap1' }), chat(r4, { id: 'cap2' })]);
        check('CCS-concurrency-1: the cap is checked again when the queued turn gets the lane: the second of two overlapping turns is cap_reached and starts no process',
          flat(c1) === 'text,usage,end:stop' && kinds(c2) === 'error:cap_reached,end:error' && f4.runs().length === 2, `${kinds(c1)}|${kinds(c2)}`);
        // other kinds are not held by the claude-cli lane
        const slow = scripted(async function* (_k, signal) { await new Promise<void>(res => { const t = setTimeout(res, 300); signal.addEventListener('abort', () => { clearTimeout(t); res(); }, { once: true }); }); yield { type: 'usage', inputTokens: 1, outputTokens: 1 }; yield { type: 'end', reason: 'stop' }; });
        const r3 = await makeRig(fake, { clients: k => (k === 'claude-cli' ? claudeCliClient : slow) });
        const t0 = Date.now();
        await Promise.all([chat(r3, { id: 'e1' }), chat(r3, { id: 'e2' })]);
        check('CCS-concurrency-1: the lane is for claude-cli only: two overlapping turns of another kind run together', Date.now() - t0 < 550 && slow.calls === 2, String(Date.now() - t0));
      }

      // CCS-usage-estimated
      {
        const f = fakeOf('stream');
        const r = await cliRig(f, { cap: 40 });
        const ev = await chat(r, { id: 'u1' });
        const m = r.usage.month('plug.a');
        check('CCS-usage-estimated: the usage row carries estimated true although the child reported tokens; no price, so the cost is null and the request is unpriced',
          kinds(ev) === 'text,usage,end:stop' && m.requests === 1 && m.estimated === true && m.inputTokens === 12 && m.outputTokens === 34 && m.costUsd === null && m.unpriced === 1 && m.cli === true, JSON.stringify(m));
        const over = await chat(r, { id: 'u2' });
        check('CCS-usage-estimated: the cap counts these tokens as any others (46 >= 40: the next turn is cap_reached, no process started)', kinds(over) === 'error:cap_reached,end:error' && f.runs().length === 2, kinds(over));
        const noUse = fakeOf('stream', { noUsage: true });
        const r2 = await cliRig(noUse);
        await chat(r2, { id: 'u3' });
        // A normal provider that reports no counts is estimated too, but it is not Claude Code: the page marks Claude Code rows by `cli`.
        const plain = scripted(async function* () { yield { type: 'text' as const, delta: 'hi' }; yield { type: 'end' as const, reason: 'stop' as const }; });
        const r4 = await makeRig(fake, { clients: () => plain });
        await chat(r4, { id: 'u4' });
        check('CCS-usage-estimated: a normal provider turn with no usage count is estimated but cli is false', r4.usage.month('plug.a').requests === 1 && r4.usage.month('plug.a').estimated === true && r4.usage.month('plug.a').cli === false, JSON.stringify(r4.usage.month('plug.a')));
        check('CCS-usage-estimated: a turn without a usage count is estimated too', r2.usage.month('plug.a').estimated === true && r2.usage.month('plug.a').inputTokens > 0);
        check('CCS-usage-estimated: priceFor claude-cli is null, even for a user override with that kind', priceFor('claude-cli', 'sonnet', { 'claude-cli:sonnet': { inUsdPerMTok: 1, outUsdPerMTok: 1 } }) === null && priceFor('claude-cli', 'opus', {}) === null);
      }

      // CCS-tools-false -> CCT-host-drops-tools 
      {
        let seen: unknown[] | null = null;
        const spy = { ...claudeCliClient, stream: (e: never, k: never, req: { tools: unknown[] }, s: never, l: never) => { seen = req.tools; return claudeCliClient.stream(e, k, req as never, s, l); } };
        const f = fakeOf('stream');
        const r = await cliRig(f, { clients: k => (k === 'claude-cli' ? (spy as never) : clientFor(k)) });
        const infos = r.svc.providersFor('plug.a');
        const ev = await chat(r, { id: 't1', tools: TOOLS });
        check('CCT-host-drops-tools: the plugin sees claude-cli with models that all say tools true; a request that offers tools reaches the client with none (Claude Code runs its own loop)',
          infos.length === 1 && infos[0].id === 'claude-cli' && infos[0].models.length === 3 && infos[0].models.every(m => m.tools === true) && kinds(ev) === 'text,usage,end:stop' && Array.isArray(seen) && (seen as unknown[]).length === 0 && f.argv()?.includes('--tools') === true, JSON.stringify(infos));
      }

      // CCT-usage-early-fail (decided 2026-11-03): a claude-cli turn that fails before its first event records no usage row. The failures here (no program, signed out, a plan limit,
      // a crash) are mostly turns that never reached a model, so an estimate would charge the plugin's token cap for nothing; the plan's real spend stays visible in Claude Code itself.
      {
        const f = fakeOf('signed-out');
        const r = await cliRig(f);
        const ev = await chat(r, { id: 'f3' });
        check('CCT-usage-early-fail: a signed-out claude-cli turn ends in an error and records no usage row (documented: the provider did no work we can count)',
          kinds(ev).endsWith('error:provider_rejected,end:error') && r.usage.month('plug.a').requests === 0, JSON.stringify([kinds(ev), r.usage.month('plug.a')]));
      }

      // CCS-quit-aborts (the app quit path)
      {
        const f = fakeOf('ignore-term');
        const r = await cliRig(f);
        const ev1 = chat(r, { id: 'q1' });
        const ev2 = chat(r, { id: 'q2' }, { plugin: 'plug.b' }); // waits in the lane
        await until(() => f.pids().length === 1);
        const pid = f.pids()[0];
        const startedBefore = f.calls().length;
        r.svc.abortEverything();
        const [a, b] = await Promise.all([ev1, ev2]);
        await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, 3000);
        const alive = (() => { try { process.kill(pid, 0); return true; } catch { return false; } })();
        const late = await chat(r, { id: 'q3' });
        check('CCS-quit-aborts: abortEverything ends every open stream (running and waiting) with end aborted and kills the child, even one that ignores SIGTERM',
          kinds(a) === 'end:aborted' && kinds(b) === 'end:aborted' && !alive && r.svc.openCount('plug.a') === 0 && r.svc.openCount('plug.b') === 0, `${kinds(a)}|${kinds(b)} alive=${alive}`);
        check('CCS-quit-aborts: after it, a new start ends aborted at once and starts no process', kinds(late) === 'end:aborted' && f.calls().length === startedBefore, kinds(late));
      }
      // CCS-quit-sync-kill: the process exits right after abortEverything; the child (SIGTERM ignored) is gone within ~200 ms anyway
      {
        const f = fakeOf('ignore-term');
        const work = fs.mkdtempSync(path.join(dir, 'quit-'));
        const sf = path.join(work, 'settings.json');
        const seedStore = new AiSettingsStore(sf, stubResolve);
        seedStore.enableClaudeCli(f.file, NOW_MS);
        seedStore.setPolicy('plug.a', { providers: 'claude-cli', capTokens: null });
        const script = path.join(work, 'child.js');
        const dist = __dirname;
        fs.writeFileSync(script, `
const { AiService } = require(${JSON.stringify(path.join(dist, 'ai/service.js'))});
const { AiSettingsStore } = require(${JSON.stringify(path.join(dist, 'ai/settings.js'))});
const { UsageStore } = require(${JSON.stringify(path.join(dist, 'ai/usage.js'))});
const { VaultSecrets } = require(${JSON.stringify(path.join(dist, 'ai/secrets.js'))});
const fs = require('fs');
const svc = new AiService({ settings: new AiSettingsStore(${JSON.stringify(sf)}), usage: new UsageStore(${JSON.stringify(path.join(work, 'usage.json'))}), secrets: new VaultSecrets({ call: async () => null }), log: () => {}, notify: () => {}, builtIn: () => true });
svc.start('plug.a', { id: 'x', messages: [{ role: 'user', content: 'hi' }] }, () => {});
const t = setInterval(() => { if (fs.existsSync(${JSON.stringify(path.join(f.dir, 'pids.txt'))})) { clearInterval(t); svc.abortEverything(); process.exit(0); } }, 5);
`);
        const before = new Set(fs.readdirSync(os.tmpdir()));
        const code = await new Promise<number | null>(res => { const c = spawn(process.execPath, [script], { stdio: 'ignore' }); c.on('exit', res); setTimeout(() => { c.kill(); res(-1); }, 15000).unref(); });
        const pid = f.pids()[0];
        const gone = await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, 200);
        check('CCS-quit-sync-kill: a process that calls abortEverything and exits at once leaves no child behind (SIGKILL to the group, within 200 ms), even one that ignores SIGTERM', code === 0 && pid > 0 && gone, `exit=${code} pid=${pid} gone=${gone}`);
        try { process.kill(pid, 9); } catch { /* gone */ }
        for (const n of fs.readdirSync(os.tmpdir())) if (!before.has(n) && /^eve-cyno-claude-/.test(n)) fs.rmSync(path.join(os.tmpdir(), n), { recursive: true, force: true }); // the temp folders the killed child's turn left
        fs.rmSync(work, { recursive: true, force: true });
      }
    }

    // CCS-no-plugin-trigger
    {
      const d = new Dispatcher();
      registerAiMethods(d, new AiService({ settings: new AiSettingsStore(fresh('settings'), stubResolve), usage: new UsageStore(fresh('usage')), secrets: new VaultSecrets(new FakeCynod()), log: () => {}, notify: () => {}, builtIn: () => true }), new GestureCredits());
      const c = mctx('plug.a', { granted: { ...emptyGranted(), flags: { ...emptyGranted().flags, ai: true } } });
      const rs = await Promise.all(['ai.claudeCli.enable', 'ai.claudeCli.disable', 'claudeCli.enable', 'ai.claudeCli'].map(m => d.dispatch(c, { id: 1, method: m, params: { path: '/x' } })));
      const mod = fs.readFileSync(path.join(__dirname, 'hostapi', 'aimethods.js'), 'utf8');
      check('CCS-no-plugin-trigger: a plugin with the ai grant cannot call claudeCli.enable / disable (unknown methods, not_permitted); the host API module names no such call',
        rs.every(x => x.error?.code === 'not_permitted') && !/claudeCli|claude-cli/.test(mod), JSON.stringify(rs));
    }

    // CCS-not-d-b: the optional backend D-B has no code in the host yet; whatever module talks to it must never name the kind
    {
      const files: string[] = [];
      const walk = (p: string): void => { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const q = path.join(p, e.name); if (e.isDirectory()) walk(q); else if (/\.js$/.test(e.name) && !e.name.startsWith('selftest')) files.push(q); } };
      walk(__dirname);
      const backendModules = files.filter(x => /ai\.eve-cyno\.dev/.test(fs.readFileSync(x, 'utf8')));
      const dataapi = fs.readFileSync(path.join(__dirname, 'ai', 'dataapi.js'), 'utf8');
      check('CCS-not-d-b: no module that names the D-B backend host (and not dataapi.js) mentions claude-cli', backendModules.every(x => !/claude-cli|claudeCli/.test(fs.readFileSync(x, 'utf8'))) && !/claude-cli|claudeCli/.test(dataapi), backendModules.join());
    }
  } finally { for (const f of keep) f.remove(); }
}

// ---- gesture grants (plugin API 1.23.0): the pure store. GG-* ----
function grantChecks(): void {
  const FIT = 'p.consumer', CHAT = 'p.holder', OTHER = 'p.other';
  // Every console line during the block is caught: the store must never write one (a token in a log is a leak).
  const lines: string[] = [];
  const real = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  const spy = (...a: unknown[]): void => { lines.push(a.map(String).join(' ')); };
  const results: [string, boolean, string][] = [];
  const ck = (label: string, ok: boolean, extra = ''): void => { results.push([label, ok, extra]); };
  const tokens: string[] = [];
  console.log = spy; console.warn = spy; console.error = spy; console.info = spy;
  try {
    let t = 1_000_000;
    const now = (): number => t;
    const mk = (o: { random?: (n: number) => Buffer; mono?: () => number } = {}): GestureGrants => new GestureGrants({ now, ...o });
    {
      const g = mk();
      const a = mintFor(g, FIT, CHAT);
      const b = mintFor(mk(), FIT, CHAT);
      tokens.push(a, b);
      ck('GG-token-shape: a token is ug_ and 32 lowercase hex, and two mints differ', GRANT_TOKEN.test(a) && /^ug_[0-9a-f]{32}$/.test(b) && a !== b, `${a.length}`);
      const s = g.spend(CHAT, a);
      ck('GG-mint-spend: the holder spends one turn of a fresh grant', s.ok, JSON.stringify(s));
      if (s.ok) s.release();
      const c = g.counts();
      ck('GG-counts: the seam counts one mint and one spend, one live grant, and holds no token', c.minted === 1 && c.spent === 1 && c.live === 1 && !JSON.stringify(c).includes('ug_'), JSON.stringify(c));
    }
    {
      // the 13th spend: refused `spent`, and so is every replay after it (a store with no useTurns: every grant pays the default turns per ask)
      const g = mk();
      const a = mintFor(g, FIT, CHAT); tokens.push(a);
      const oks: boolean[] = [];
      for (let i = 0; i < ASK_TURNS_DEFAULT; i++) { const s = g.spend(CHAT, a); oks.push(s.ok); if (s.ok) s.release(); }
      const seventh = g.spend(CHAT, a), eighth = g.spend(CHAT, a);
      ck('GG-turns: with no turns getter twelve turns run (one at a time), the 13th spend and a replay after it are refused `spent`', ASK_TURNS_DEFAULT === 12 && oks.every(Boolean) && oks.length === 12
        && !seventh.ok && seventh.why === 'spent' && !eighth.ok && eighth.why === 'spent' && g.counts().live === 0, JSON.stringify([oks, seventh, eighth]));
      // the 12th turn still open: a 13th spend is refused too, and the open turn's release changes nothing
      const b = mintFor(g, FIT, CHAT); tokens.push(b);
      let last: ReturnType<GestureGrants['spend']> | null = null;
      for (let i = 0; i < ASK_TURNS_DEFAULT; i++) { last = g.spend(CHAT, b); if (last.ok && i < ASK_TURNS_DEFAULT - 1) last.release(); }
      const whileOpen = g.spend(CHAT, b);
      if (last?.ok) last.release();
      const after = g.spend(CHAT, b);
      ck('GG-turns-last-open: while the last turn is open a further spend is refused `spent`, and after its release still `spent`', !whileOpen.ok && whileOpen.why === 'spent' && !after.ok && after.why === 'spent', JSON.stringify([whileOpen, after]));
    }
    {
      // Turns per ask is a whole number 1 to 30 (was 6, 12, 16 only: 7 was refused, now valid; 31 takes its place), and the guard every reader uses (the store, the grant, ai.plugin.set)
      const guard = [1, 6, 12, 16, 20, 30, 7, 0, 31, -6, 1.5, 12.5, '12', null, undefined, NaN, Infinity, [12], { valueOf: () => 12 }].map(v => isAskTurns(v)).join();
      ck('GG-turns-values: isAskTurns takes only whole numbers 1 to 30 (1, 6, 12, 16, 20, 30, 7 yes; 0, 31, -6, 1.5, 12.5, "12", null, undefined, NaN, Infinity, [12] and an object no)',
        guard === 'true,true,true,true,true,true,true,false,false,false,false,false,false,false,false,false,false,false,false', guard);
      // a grant for 20 pays for 20, for 30 pays for 30, for 1 pays for 1
      const pays: string[] = [];
      for (const n of [1, 20, 30]) {
        const gg = mk(); gg.useTurns(() => n);
        const t = mintFor(gg, FIT, CHAT);
        let used = 0; for (let i = 0; i < n + 2; i++) { const x = gg.spend(CHAT, t); if (x.ok) { used++; x.release(); } }
        pays.push(`${n}:${used}`);
      }
      ck('GG-turns-typed: a grant pays for exactly the typed turns: 1, 20 and 30', pays.join() === '1:1,20:20,30:30', pays.join());
    }
    {
      // life: 15 minutes from the mint, absolute; a turn started in time is not cut
      const g = mk();
      const a = mintFor(g, FIT, CHAT); tokens.push(a);
      t += GRANT_LIFE_MS; // exactly 15 min: still live
      const edge = g.spend(CHAT, a);
      if (edge.ok) edge.release();
      t += 60_000; // the 16th minute
      const late = g.spend(CHAT, a), again = g.spend(CHAT, a);
      ck('GG-life: at 15 min the grant still pays; in the 16th minute it is refused `expired`, and a replay too', GRANT_LIFE_MS === 900_000 && edge.ok && !late.ok && late.why === 'expired' && !again.ok && again.why === 'expired',
        JSON.stringify([edge.ok, late, again]));
    }
    {
      // one open turn per grant; release is idempotent and frees exactly one slot
      const g = mk();
      const a = mintFor(g, FIT, CHAT); tokens.push(a);
      const one = g.spend(CHAT, a), two = g.spend(CHAT, a);
      ck('GG-busy: a second spend while a turn is open is refused `busy` and charges nothing', one.ok && !two.ok && two.why === 'busy', JSON.stringify(two));
      if (one.ok) { one.release(); one.release(); }
      const three = g.spend(CHAT, a), four = g.spend(CHAT, a);
      ck('GG-busy-release: after release the next turn runs; a double release does not open a second slot', three.ok && !four.ok && four.why === 'busy', JSON.stringify([three.ok, four]));
      if (three.ok) three.release();
      const left: boolean[] = [];
      for (let i = 0; i < ASK_TURNS_DEFAULT + 2; i++) { const s = g.spend(CHAT, a); left.push(s.ok); if (s.ok) s.release(); }
      ck('GG-busy-charged: a refused `busy` spend charged no unit (2 used, 10 left)', left.filter(Boolean).length === ASK_TURNS_DEFAULT - 2, JSON.stringify(left));
    }
    {
      // another plugin's spend: refused and the grant ends (the holder's next spend is refused too)
      const g = mk();
      const a = mintFor(g, FIT, CHAT); tokens.push(a);
      const foreign = g.spend(OTHER, a), byConsumer = mk(), b = mintFor(byConsumer, FIT, CHAT);
      tokens.push(b);
      const fromConsumer = byConsumer.spend(FIT, b);
      const holderAfter = g.spend(CHAT, a);
      ck('GG-holder: a spend by another plugin (or by the consumer itself) is refused `holder` and ends the grant; the holder\'s replay after it is refused `holder`',
        !foreign.ok && foreign.why === 'holder' && !fromConsumer.ok && fromConsumer.why === 'holder' && !holderAfter.ok && holderAfter.why === 'holder' && byConsumer.spend(CHAT, b).ok === false,
        JSON.stringify([foreign, fromConsumer, holderAfter]));
    }
    {
      // forged: the right shape, never minted; and anything not of the shape
      const g = mk();
      const real1 = mintFor(g, FIT, CHAT); tokens.push(real1);
      const forged = 'ug_' + 'ab'.repeat(16);
      const near = real1.slice(0, -1) + (real1.endsWith('0') ? '1' : '0');
      const outs = [g.spend(CHAT, forged), g.spend(CHAT, near), g.spend(CHAT, real1.toUpperCase()), g.spend(CHAT, ` ${real1}`), g.spend(CHAT, ''), g.spend(CHAT, 7 as never), g.spend(CHAT, null as never)];
      ck('GG-forged: a never-minted token of the right shape, a one-character change, upper case, padding, empty, a number and null are refused `unknown`; the real grant is untouched',
        outs.every(o => !o.ok && o.why === 'unknown') && g.spend(CHAT, real1).ok, JSON.stringify(outs));
    }
    {
      // a newer mint of the pair ends the older; another pair's grant is not touched
      const g = mk();
      const a = mintFor(g, FIT, CHAT), other = mintFor(g, OTHER, CHAT), b = mintFor(g, FIT, CHAT, 'askReply');
      tokens.push(a, other, b);
      const old = g.spend(CHAT, a);
      ck('GG-newer-ends-older: a newer grant of the pair ends the older one (`ended`); another consumer\'s grant to the same holder lives on', !old.ok && old.why === 'ended' && g.spend(CHAT, b).ok && g.spend(CHAT, other).ok, JSON.stringify(old));
    }
    {
      // the revocations
      const g = mk();
      const pair = mintFor(g, FIT, CHAT), keep = mintFor(g, OTHER, CHAT); tokens.push(pair, keep);
      g.endPair(FIT, CHAT);
      const r1 = g.spend(CHAT, pair);
      ck('GG-endPair: the pair\'s grant ends (`ended`), the other pair\'s lives', !r1.ok && r1.why === 'ended' && g.spend(CHAT, keep).ok, JSON.stringify(r1));
      const asC = mintFor(g, FIT, CHAT), asH = mintFor(g, OTHER, FIT), third = mintFor(g, OTHER, CHAT); tokens.push(asC, asH, third);
      g.forgetPlugin(FIT);
      const c1 = g.spend(CHAT, asC), h1 = g.spend(FIT, asH);
      ck('GG-forgetPlugin: a page that goes ends the grants it gave and the grants it holds; a grant between two other plugins lives', !c1.ok && c1.why === 'ended' && !h1.ok && h1.why === 'ended' && g.spend(CHAT, third).ok, JSON.stringify([c1, h1]));
      const fc = mintFor(g, FIT, CHAT), held = mintFor(g, OTHER, FIT); tokens.push(fc, held);
      g.forgetConsumer(FIT);
      const fc1 = g.spend(CHAT, fc);
      ck('GG-forgetConsumer: a closed window ends the grants its plugin gave, not those it holds', !fc1.ok && fc1.why === 'ended' && g.spend(FIT, held).ok, JSON.stringify(fc1));
      const h2 = mintFor(g, FIT, CHAT), h3 = mintFor(g, OTHER, CHAT), h4 = mintFor(g, CHAT, FIT); tokens.push(h2, h3, h4);
      g.endHolder(CHAT);
      const e2 = g.spend(CHAT, h2), e3 = g.spend(CHAT, h3);
      ck('GG-endHolder: every grant the holder holds ends; the grants it gave live', !e2.ok && e2.why === 'ended' && !e3.ok && e3.why === 'ended' && g.spend(FIT, h4).ok, JSON.stringify([e2, e3]));
      const x1 = mintFor(g, FIT, CHAT), x2 = mintFor(g, OTHER, FIT); tokens.push(x1, x2);
      g.endAll();
      const a1 = g.spend(CHAT, x1), a2 = g.spend(FIT, x2);
      ck('GG-endAll: every grant ends', !a1.ok && a1.why === 'ended' && !a2.ok && a2.why === 'ended' && g.counts().live === 0, JSON.stringify([a1, a2]));
      // a turn that was open when its grant ended: the release does not bring it back
      const y = mintFor(g, FIT, CHAT); tokens.push(y);
      const open = g.spend(CHAT, y);
      g.endPair(FIT, CHAT);
      if (open.ok) open.release();
      const yr = g.spend(CHAT, y);
      ck('GG-release-after-end: releasing a turn of an ended grant does not revive it', open.ok && !yr.ok && yr.why === 'ended', JSON.stringify(yr));
    }
    {
      // at most 8 live; the oldest goes
      const g = mk();
      const ts: string[] = [];
      for (let i = 0; i < GRANT_MAX + 1; i++) { const x = mintFor(g, `p.c${i}`, CHAT); ts.push(x); tokens.push(x); }
      const first = g.spend(CHAT, ts[0]);
      const rest = ts.slice(1).map(x => { const s = g.spend(CHAT, x); if (s.ok) s.release(); return s.ok; });
      ck('GG-cap: at most 8 grants live; the 9th mint ends the oldest (`ended`) and keeps the other 8', GRANT_MAX === 8 && !first.ok && first.why === 'ended' && rest.every(Boolean) && g.counts().live === 8, JSON.stringify([first, rest]));
    }
    {
      // Tickets. A live ticket mints once; a used, dropped or foreign ticket, or one minted for another holder, mints nothing. The waiting count.
      const g = mk();
      const t1 = g.reserve(FIT, CHAT);
      const w1 = g.counts().waiting;
      const a = g.mint(t1, CHAT, 'evecyno.aichat', 'askStart'), again = g.mint(t1, CHAT, 'evecyno.aichat', 'askStart');
      if (a) tokens.push(a);
      const t2 = g.reserve(FIT, CHAT); g.drop(t2);
      const t3 = mk().reserve(FIT, CHAT);
      const t4 = g.reserve(FIT, CHAT);
      const outs = [g.mint(t2, CHAT, 'evecyno.aichat', 'askStart'), g.mint(t3, CHAT, 'evecyno.aichat', 'askStart'), g.mint(t4, OTHER, 'evecyno.aichat', 'askStart')];
      ck('GG-ticket-mint: a live ticket mints once (then it is dead); a dropped one, another store\'s and one minted for another holder mint nothing; `waiting` counts the tickets not yet minted or dropped',
        typeof a === 'string' && GRANT_TOKEN.test(a) && again === undefined && t1.dead && outs.every(o => o === undefined) && g.counts().minted === 1 && w1 === 1 && g.counts().waiting === 0,
        JSON.stringify({ outs: outs.map(o => o === undefined), w1, waiting: g.counts().waiting }));
    }
    {
      // Every end kills the tickets it would have ended as grants, and only those (a ticket names its holder from the start)
      const g = mk();
      const live = (t: ReturnType<GestureGrants['reserve']>): string => (t.dead ? 'dead' : 'live');
      const p1 = g.reserve(FIT, CHAT), p2 = g.reserve(FIT, OTHER), p3 = g.reserve(OTHER, CHAT);
      g.endPair(FIT, CHAT);
      const pair = [p1, p2, p3].map(live).join();
      const c1 = g.reserve(FIT, CHAT), c2 = g.reserve(OTHER, CHAT), c3 = g.reserve(OTHER, FIT);
      g.forgetConsumer(FIT);
      const cons = [c1, c2, c3].map(live).join();
      const h1 = g.reserve(OTHER, CHAT), h2 = g.reserve(OTHER, FIT), h3 = g.reserve(CHAT, FIT);
      g.endHolder(CHAT);
      const hold = [h1, h2, h3].map(live).join();
      const r1 = g.reserve(FIT, CHAT), r2 = g.reserve(OTHER, FIT), r3 = g.reserve(OTHER, CHAT);
      g.forgetPlugin(FIT);
      const reset = [r1, r2, r3].map(live).join();
      g.forgetPlugin('p.third'); g.endHolder('p.third'); // a third plugin that reloads (or whose AI settings change) touches no one else's ticket
      const third = live(r3);
      const a1 = g.reserve(OTHER, FIT), a2 = g.reserve(CHAT, OTHER);
      g.endAll();
      const all = [a1, a2].map(live).join();
      const keep = g.reserve(FIT, CHAT);
      const tok = mintFor(g, OTHER, CHAT); tokens.push(tok);
      g.end(tok);
      ck('GG-ticket-ends: endPair kills the pair\'s ticket only; forgetConsumer its own; endHolder the holder\'s; forgetPlugin its own as consumer or holder; a third plugin\'s reset or endHolder none; endAll all; end(token) none',
        pair === 'dead,live,live' && cons === 'dead,live,live' && hold === 'dead,live,live' && reset === 'dead,dead,live' && third === 'live' && all === 'dead,dead' && live(keep) === 'live',
        JSON.stringify({ pair, cons, hold, reset, third, all, keep: live(keep) }));
    }
    {
      // An act ends what an older act made, never a newer act's ticket or grant. Each act has its mark from its own turn (a revoke too).
      const g = mk();
      const older = g.reserve(FIT, CHAT), own = g.reserve(FIT, CHAT), newer = g.reserve(FIT, CHAT);
      g.endPair(FIT, CHAT, own.seq);
      const ord = [older, own, newer].map(x => (x.dead ? 'dead' : 'live')).join();
      g.drop(own); g.endPair(FIT, CHAT, own.seq); // a late end of that act still spares the newer ticket
      const late = newer.dead ? 'dead' : 'live';
      const revokeEarly = g.mark(); // a revoke pressed before the newer Ask...
      const fresh = mintFor(g, FIT, CHAT); tokens.push(fresh); // ...whose grant is minted first
      g.endPair(FIT, CHAT, revokeEarly); // the revoke reaches the broker late
      const afterEarly = g.spend(CHAT, fresh);
      if (afterEarly.ok) afterEarly.release();
      const revokeLate = g.mark();
      g.endPair(FIT, CHAT, revokeLate);
      const afterLate = g.spend(CHAT, fresh);
      const slow = g.reserve(FIT, CHAT); // an older Ask's ticket that mints after a newer Ask's grant: the newer grant lives
      const newer2 = mintFor(g, FIT, CHAT); tokens.push(newer2);
      const old2 = g.mint(slow, CHAT, 'evecyno.aichat', 'askStart'); if (old2) tokens.push(old2);
      const n2 = g.spend(CHAT, newer2);
      if (n2.ok) n2.release();
      ck('GG-act-order: an act ends the older act\'s ticket and spares its own and a newer one (also once its own is gone); a revoke marked before a newer grant leaves it live, one marked after ends it; an older ticket\'s mint leaves a newer grant live',
        ord === 'dead,live,live' && late === 'live' && afterEarly.ok && !afterLate.ok && afterLate.why === 'ended' && n2.ok, JSON.stringify({ ord, late, afterEarly: afterEarly.ok, afterLate, n2: n2.ok }));
    }
    {
      // A grant is for Fit's Ask and Reply to AI Chat only
      const g = mk();
      const try1 = (iface: string, method: string): boolean => { const x0 = g.reserve(FIT, CHAT); const x = g.mint(x0, CHAT, iface, method); if (x) tokens.push(x); return x !== undefined; };
      const got = [try1('evecyno.fit', 'toolsCall'), try1('evecyno.aichat', 'askStatus'), try1('evecyno.map', 'route'), try1('evecyno.aichat', 'askCancel'), try1('evecyno.fit', 'askStart'),
        try1('evecyno.aichat', 'askStart'), try1('evecyno.aichat', 'askReply')];
      const list = Object.entries(GRANT_METHODS).map(([i, m]) => `${i}:${m.join('+')}`).join();
      ck('GG-methods: only evecyno.aichat askStart and askReply get a grant (not the Fit interface, askStatus, the map, askCancel, or askStart on another interface)',
        got.join() === 'false,false,false,false,false,true,true' && list === 'evecyno.aichat:askStart+askReply' && grantable('evecyno.aichat', 'askReply') && !grantable('evecyno.aichatx', 'askStart')
        && !grantable('__proto__', 'askStart') && !grantable('constructor', 'askStart') && !grantable('evecyno.aichat', 'length'), `${got.join()} ${list}`);
    }
    {
      // The table is frozen at runtime. Each write (a new interface, a new method, a replaced or deleted entry, a new prototype) throws or changes
      // nothing, and nothing becomes grantable.
      const table = GRANT_METHODS as Record<string, string[]>;
      const writes: [string, () => void][] = [
        ['add an interface', () => { table['test.echo'] = ['echo']; }],
        ['push a method', () => { (table['evecyno.aichat'] as string[]).push('askCancel'); }],
        ['replace a method', () => { (table['evecyno.aichat'] as string[])[0] = 'askCancel'; }],
        ['replace the list', () => { table['evecyno.aichat'] = ['askStart', 'askReply', 'askCancel']; }],
        ['delete the entry', () => { delete table['evecyno.aichat']; }],
        ['define a property', () => { Object.defineProperty(table, 'test.echo', { value: ['echo'], enumerable: true }); }],
        ['set a prototype', () => { Object.setPrototypeOf(table, { 'test.echo': ['echo'] }); }],
      ];
      const saved = Object.entries(GRANT_METHODS).map(([i, m]): [string, string[]] => [i, [...m]]);
      const frozen = Object.isFrozen(GRANT_METHODS) && Object.isFrozen(GRANT_METHODS['evecyno.aichat']);
      let out: string[] = [], list = '', after = '';
      try {
        out = writes.map(([name, w]) => { try { w(); return `${name}:changed`; } catch (e) { return e instanceof TypeError ? `${name}:threw` : `${name}:other`; } });
        list = Object.entries(GRANT_METHODS).map(([i, m]) => `${i}:${m.join('+')}`).join();
        after = [grantable('test.echo', 'echo'), grantable('evecyno.aichat', 'askCancel'), grantable('evecyno.aichat', 'askStart')].join();
      } finally {
        // Only a table that is not frozen (a broken build) gets here changed: it is put back, so the checks after this one still mean something and this one fails by name.
        if (!Object.isFrozen(GRANT_METHODS)) { Object.setPrototypeOf(table, null); for (const k of Object.keys(table)) delete table[k]; for (const [i, m] of saved) table[i] = m; }
      }
      ck('GG-methods-frozen: GRANT_METHODS is frozen (the object and its list): adding an interface or method, replacing or deleting an entry, defining a property or setting a prototype throws a TypeError, the table is unchanged and nothing new is grantable',
        frozen && out.every(x => x.endsWith(':threw')) && list === 'evecyno.aichat:askStart+askReply' && after === 'false,false,true', `${out.join()} ${list} ${after}`);
    }
    {
      // end(token) ends that grant only
      const g = mk();
      const a = mintFor(g, FIT, CHAT), b = mintFor(g, OTHER, CHAT); tokens.push(a, b);
      g.end(a); g.end('ug_' + '0'.repeat(32)); g.end(7 as never);
      const ra = g.spend(CHAT, a), rb = g.spend(CHAT, b);
      ck('GG-end-token: end(token) ends exactly that grant (`ended`); another pair\'s lives; an unknown token or a non-string changes nothing', !ra.ok && ra.why === 'ended' && rb.ok, JSON.stringify(ra));
    }
    {
      // The life is measured on the wall clock and on a monotonic one; either one past 15 min ends it (a wall clock set back cannot stretch it)
      let m = 5_000;
      const g = mk({ mono: () => m });
      const a = mintFor(g, FIT, CHAT); tokens.push(a);
      t -= 3_600_000; m += GRANT_LIFE_MS; // the wall clock goes back an hour while 15 min pass
      const edge = g.spend(CHAT, a); if (edge.ok) edge.release();
      m += 1;
      const late = g.spend(CHAT, a);
      t += 3_600_000;
      ck('GG-life-monotonic: with the wall clock set back, the grant still ends `expired` once 15 min pass on the monotonic clock', edge.ok && !late.ok && late.why === 'expired', JSON.stringify([edge.ok, late]));
    }
    {
      // at most 64 tickets wait; the oldest dies first
      const g = mk();
      const ts = Array.from({ length: 65 }, () => g.reserve(FIT, CHAT));
      ck('GG-ticket-cap: at most 64 tickets wait; the 65th kills the oldest', ts[0].dead && ts.slice(1).every(x => !x.dead), `${ts.filter(x => x.dead).length}`);
    }
    {
      // a random source that repeats: the mint never hands out a known token
      const g = mk({ random: () => Buffer.alloc(16, 7) });
      const a = mintFor(g, FIT, CHAT);
      let threw = false;
      try { mintFor(g, OTHER, CHAT); } catch { threw = true; }
      ck('GG-no-repeat: a random source that repeats makes the second mint throw (the caller sends no grant); the first stays the only one', threw && g.counts().live === 1 && g.spend(CHAT, a).ok);
    }
  } finally { console.log = real.log; console.warn = real.warn; console.error = real.error; console.info = real.info; }
  for (const [label, ok, extra] of results) check(label, ok, extra);
  const leaked = lines.filter(l => tokens.some(x => l.includes(x)) || /ug_[0-9a-f]{8}/.test(l));
  check('GG-no-log: the store wrote no console line at all, so no token reached a log', lines.length === 0 && leaked.length === 0 && tokens.length > 20, `${lines.length} line(s)`);
}

async function main(): Promise<void> {
  try {
    grantChecks();
    await settingsChecks();
    usageChecks();
    priceChecks();
    await secretChecks();
    await serviceChecks();
    await methodChecks();
    { const fake = await startFakeAi(); try { await claudeCliChecks(fake); } finally { await fake.close(); } }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  suite.end();
  process.exit();
}
void main();
