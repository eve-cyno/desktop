// The AI features of Fit in the real host, part of the `fitmanager` step: run by testmode-fitmanager.ts after its own checks, in the same host and the same profile.
//   FM-ai-off-absent   AI Chat is not installed: over the whole earlier run the Fit manager made ZERO `services.call` and ZERO `services.result` (no service call, no handler run), the page
//                      draws no AI element (no ask field, no dock, none of their words) and `capabilities().services` is empty. The page's startup is tallied (host method -> count): the baseline.
//   FM-ai-off-denied   AI Chat is installed (a provider is registered, never started) and the person Denies the new service in the update prompt (the plugin keeps running, services unset and
//                      revoked): the same zero counters, no AI element, no AI Chat page started, no model request, and the startup tally is the baseline's (the same methods, the same counts).
//   FM-dock            Allow in Privacy: AI Chat is listed; the ask field is drawn; a real click focuses it (the first askInfo), a real typed ask and a real click on Ask run a scripted ask through the real
//                      AI Chat page (a fake Ollama, fakeai.ts): its model proposes two fits through `propose_fit`, which reach Fit through the real `evecyno.fit` service. The dock draws both cards (two
//                      proposal cards); Accept as draft makes one draft and removes that proposal row; Reject removes the other; Keep open persists in ui:v1 over a restart; a 0.1.0 ui:v1 opens.
//   FM-ai-switched-off AI Chat is switched off in the plugin list: the restarted Fit page draws no AI element and makes no service call.
//   FM-ask-flow        AI Chat's window is never opened. Two fits ticked by a real Ctrl-click, a Fly pilot picked, a real click on the field and a typed ask: Ask -> the share question (nothing sent), a real click on Share ->
//                      running -> the model's question (a question, the reply typed for real) -> a character tool on the shared pilot, two proposals, an answer -> the answer group (header, count, Collapse) and the done line; Accept makes a draft.
//   FM-ask-batch-cancel a batch request shows the batch bar (counts and meter); a real click on Cancel shows the cancelled line.
//   FM-ask-claude-cli   AI Chat's policy on claude-cli over a fake claude (ask-protocol): the full ask (Ctrl-click two fits, Fly as pilot, typing, Ask, the share question, Share, the model's question, Reply, a character tool,
//                      two proposals, the answer group, the done line, Accept); every turn in ask mode (no MCP file), two grant mints, no data API call, stdin free of ids, skills, keys and tokens, no AI Chat credit; forged, replayed and
//                      other-plugin grants refused.
//   FM-ask-claude-cli-cancel  a hanging turn, a real click on Cancel: the cancelled line, the fake's process group gone, the old grant refused.
//   FM-ask-claude-cli-close   the Fit window closed during an ask: the next turn is refused, the fake starts no more, the bar says the ask stopped.
//   FM-ask-claude-cli-many the first 12 fits of the tree ticked, a fake claude whose first turn is one fit_evaluate_many call (refs from the stdin) and whose second is the answer: the done line, two `ai:` lines (blocks=1, blocks=0),
//                      one `service: fit tool=fit_evaluate_many status=ok` line, no refusal, no token or id in the stdin, the language rule in the system prompt.
//   FM-ask-claude-cli-last a fake claude that calls four tools on every turn: 12 turns on one grant, the 12th (blocks=4, no service line) is the partial answer; the done line, no "Stopped after too many steps".
//   FM-ask-claude-cli-last-bare the same, but the 12th reply holds calls only: the ask stops ("Stopped after too many steps"), still no call of that reply runs.
//   FM-privacy-recorder the fake Ollama's recorder holds no character id, skill map, token, owner key or data key (testmode-fitmanager-ai-scan.ts), holds the user's own words (control); the fake data API got no
//                      call during the asks (and its counter sees a call of AI Chat's page); the proposals as stored hold no ask text and no fixture pilot in a NULL-owner row.
//   FM-privacy-disk     the profile (Fit db and storage, AI Chat's IndexedDB, logs): no ask, reply or answer sentinel, no fixture skill points or level pattern, no fixture character id in a file that did not hold it before
//                      the asks; both pages' browser storage dumped (with control markers) and clean. Controls: a file, the accepted draft's name in the Fit db.
// Input into the page is real where the page asks for a person (isTrusted): a mouse press for a button, `insertText` for typing. Synthetic fits only; the ask text is a sentinel, never printed.
import fs from 'node:fs';
import path from 'node:path';
import type { BaseWindow } from 'electron';
import { AiService } from './ai/service';
import { AiSettingsStore } from './ai/settings';
import { UsageStore } from './ai/usage';
import { VaultSecrets } from './ai/secrets';
import { DataApiBroker } from './ai/dataapi';
import { startFakeAi, mcpToolsReply } from './fakeai';
import type { FakeAi } from './fakeai';
import { writeFakeClaude } from './fakeclaude';
import { askSettingsJson } from './ai/providers/claudecli';
import type { FakeAskTurn, FakeClaude } from './fakeclaude';
import { holdsToken, scanForLeaks } from './testmode-privacy';
import type { LeakNeedle } from './testmode-privacy';
import { askRefs, recorderLeaks } from './testmode-fitmanager-ai-scan';
import { statusNarrowCheck } from './testmode-fitmanager-ai-status';
import { copyPlugin, mkTemp } from './testmodes';
import { setPluginLevel } from './testmode-motion';
import type { PluginHost } from './plugins';
import type { ThemeInfo } from '@eve-cyno/plugin-api';
import type { ScriptedPrompter } from './grants';

export const AIC_ID = 'dev.evecyno.aichat';
const FIT_ID = 'dev.evecyno.fitmanager';
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const ASK_TEXT = 'Refit this one, sentinel ask text 4e1d.';
// Sentinels (never printed): the asks' texts, the user's clarifying reply and the model's final answer; none may reach a disk.
const ASK_1 = 'Refit these for my pilot, sentinel ask 3d9a.';
const ASK_2 = 'Convert both to many hulls, sentinel ask 6e41.';
const REPLY = 'Keep both numbers, sentinel reply 9f3a.';
const ANSWER = 'Done, sentinel answer 5c8d.';
// Sentinels (asks under a fake Claude Code; never printed, none may reach a disk).
const CLI_ASK = 'Refit these under Claude Code, sentinel ask 8b52.';
const CLI_ASK_2 = 'Cancel this one, sentinel ask 2f6c.';
const CLI_ASK_3 = 'Close the window on this one, sentinel ask 71d9.';
const CLI_REPLY = 'Keep both numbers, sentinel reply c40e.';
const CLI_QUESTION = 'Which matters more, sentinel question 7c21?';
const CLI_ANSWER = 'Done under Claude Code, sentinel answer e17a.';
const CLI_ASK_4 = 'Compare all of these, sentinel ask 6e04.';
const CLI_ASK_5 = 'Check every fit one by one, sentinel ask b317.';
const MANY_ANSWER = 'All of them compared under Claude Code, sentinel answer 4d1b.';
const LAST_ANSWER = 'Partial result under Claude Code, sentinel answer 9a6c.';
const LAST_12TH = 'Twelfth reply under Claude Code, sentinel answer d52e.';
/**
 * How long each turn of the twelve-round fakes takes before it answers. A round of four fit calls costs AI Chat eight calls of the host's service bucket (each call's askUpdate
 * and its toolsCall; host/src/services.ts allows 20 a second per consumer and provider, burst 20). A fake that answers at once ran the rounds at about 30 calls a second on the
 * reference PC (fit_evaluate in ~50 ms), so a toolsCall in calls 6 to 11 was refused and never ran. A real Claude Code turn takes seconds; with 500 ms the eleven rounds stay below
 * 16 calls a second however fast the calls are.
 */
const TURN_MS = 500;
// 20 ship names (a batch of 2 fits x 20 hulls is long enough to be seen and cancelled).
export const HULLS = ['Merlin', 'Kestrel', 'Condor', 'Atron', 'Incursus', 'Tristan', 'Rifter', 'Slasher', 'Breacher', 'Punisher', 'Executioner', 'Tormentor', 'Crucifier', 'Maulus', 'Vigil', 'Griffin', 'Heron', 'Imicus', 'Magnate', 'Probe'];

/** The data API key the broker reads from the (fake) vault: a secret that must never reach the model provider. */
export const DATA_KEY = 'pa-key-FMASK-8842017365';
export interface AiRig { ai: AiService; fake: FakeAi; settings: AiSettingsStore; dataApi: DataApiBroker; providerId: string; close(): Promise<void> }

/** The AI service of the host: one fake Ollama on 127.0.0.1 and a settings store in a throwaway folder. Built before the host (the host takes it at construction); nothing starts from it. */
export async function prepareAi(): Promise<AiRig> {
  const out = mkTemp('evecyno-fmai-');
  const fake = await startFakeAi();
  const settings = new AiSettingsStore(path.join(out, 'ai', 'settings.json'));
  const saved = await settings.saveProvider({ kind: 'ollama', name: 'Fake ollama', baseUrl: fake.base, models: [{ id: 'm-1', tools: true, maxContext: 16000 }], defaultModel: 'm-1', trusted: false, keyed: false });
  if (!saved.ok) throw new Error(`the fake provider was not saved (${saved.reason})`);
  settings.setDefault(saved.id);
  settings.setPolicy(AIC_ID, { providers: 'all', capTokens: null });
  const usage = new UsageStore(path.join(out, 'ai', 'usage.json'));
  // The host also has a data API broker over the same fake server (its key is in the fake vault), so AI Chat sees data API tools and a call of it would be RECORDED: the asks must make none.
  settings.setDataKeySet(true);
  const vault = { async call<T>(method: string, params?: unknown): Promise<T> {
    const p = params as { ns?: string; id?: string } | null;
    if (method === 'vault.secretGet' && p?.ns === 'producta' && p.id === 'default') return { value: DATA_KEY } as T;
    throw Object.assign(new Error('unscripted'), { code: 'unsupported' });
  } };
  const ai = new AiService({ settings, usage, secrets: new VaultSecrets(vault), log: l => console.log(l), notify: () => undefined, builtIn: id => id === AIC_ID || id === FIT_ID }); // Both bundled plugins are built in. The `ai:` lines go to the console, where the many-fit steps read them
  const dataApi = new DataApiBroker({ base: fake.base, secrets: new VaultSecrets(vault), settings, log: () => undefined });
  for (let i = 0; i < 8; i++) fake.script('POST', '/v1/mcp', mcpToolsReply([{ name: 'appraise', description: 'Appraise items', inputSchema: { type: 'object' } }]));
  return { ai, fake, settings, dataApi, providerId: saved.id, close: () => fake.close() };
}

// The Ollama wire (POST /api/chat, NDJSON), as much of it as the scripted ask needs.
const nd = (o: unknown): string => JSON.stringify(o) + '\n';
export const oTool = (name: string, args: unknown): string => nd({ message: { role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: args } }] }, done: true, done_reason: 'stop', prompt_eval_count: 10, eval_count: 5 });
export const oText = (t: string): string => nd({ message: { role: 'assistant', content: t }, done: false }) + nd({ done: true, done_reason: 'stop', prompt_eval_count: 10, eval_count: 5 });
export const NDJSON = { 'content-type': 'application/x-ndjson' };
// Two proposals as EFT: a Hawk that fits (the 'FMR good' Hawk with its afterburner swapped) and one that cannot (too many launchers and a capital extender).
export const PROP_OK = ['[Hawk, FMR prop ok]', 'Ballistic Control System II', 'Ballistic Control System II', '', 'Medium Shield Extender II', '1MN Afterburner I', 'Warp Scrambler II', '',
  ...Array<string>(4).fill('Rocket Launcher II, Scourge Rocket'), '', 'Small Core Defense Field Extender I', 'Small Core Defense Field Extender I', ''].join('\n');
export const PROP_BAD = ['[Hawk, FMR prop bad]', 'Capital Shield Extender I', 'Large Shield Extender II', 'Large Shield Extender II', '', ...Array<string>(7).fill('Heavy Assault Missile Launcher II'), ''].join('\n');

export interface AiCtx {
  host: PluginHost; win: BaseWindow; prompter: ScriptedPrompter & { mode: string }; rig: AiRig; aichatSrc: string;
  js<T>(code: string): Promise<T>;
  waitFor(what: string, ms: number, ok: () => boolean | Promise<boolean>): Promise<void>;
  has(sel: string): Promise<boolean>;
  page(): Promise<string>;
  shot(name: string): Promise<void>;
  openGood(): Promise<void>;
  pickSkills(label: string, wait?: boolean): Promise<void>;
  draftCount(): Promise<number>;
  /** The startup tally of the Fit page with no AI Chat (set by FM-ai-off-absent). */
  baseline?: Record<string, number>;
  /** The three fixture pilots of the earlier checks (ids and names are theirs; nothing new is written here). */
  fx: Record<'alpha' | 'beta' | 'gamma', { id: number; name: string }>;
  /** The profile folders the privacy scan reads: the Electron user data and cynod's data dir. */
  profileRoots: string[];
}

/** The host methods a plugin page called (Dispatcher.dispatch, counted by name), and the service calls, refusals and activations the broker saw. */
export interface Tally {
  methods: Map<string, number>;
  serviceCalls: string[];
  /** The service calls the broker refused as rate_limited (`consumer -> interface.method`): such a call never reached its provider and logged no `service:` line. */
  rateLimited: string[];
  activations: string[];
  reset(): void;
  snapshot(): Record<string, number>;
  stop(): void;
}
/** Wraps the host's dispatcher and broker so that every call of one plugin is counted. Test builds only; the wrappers call the real thing. */
export function startTally(host: PluginHost, pluginId: string): Tally {
  const dispatcher = (host as unknown as { dispatcher: { dispatch: (ctx: { manifest: { id: string } }, msg: { method: string }) => Promise<unknown> } }).dispatcher;
  const realDispatch = dispatcher.dispatch.bind(dispatcher);
  const methods = new Map<string, number>();
  dispatcher.dispatch = (ctx, msg) => {
    if (ctx.manifest.id === pluginId) { const m = typeof msg.method === 'string' ? msg.method.slice(0, 80) : '<none>'; methods.set(m, (methods.get(m) ?? 0) + 1); }
    return realDispatch(ctx, msg);
  };
  const services = host.services as unknown as { call: (...a: unknown[]) => Promise<unknown> };
  const realCall = services.call.bind(host.services);
  const serviceCalls: string[] = [];
  const rateLimited: string[] = [];
  services.call = (...a: unknown[]) => {
    const what = `${String(a[0])} -> ${String(a[2])}.${String(a[3])}`;
    serviceCalls.push(what);
    return realCall(...a).catch((e: unknown) => { if ((e as { code?: unknown } | null)?.code === 'rate_limited') rateLimited.push(what); throw e; });
  };
  const registry = host.registry as unknown as { activate: (id: string, why?: { service?: string; command?: string }) => Promise<unknown> };
  const realActivate = registry.activate.bind(host.registry);
  const activations: string[] = [];
  registry.activate = (id, why) => { if (why?.service !== undefined) activations.push(`${id} <- ${why.service}`); return realActivate(id, why); };
  return {
    methods, serviceCalls, rateLimited, activations,
    reset: () => { methods.clear(); serviceCalls.length = 0; rateLimited.length = 0; activations.length = 0; },
    snapshot: () => Object.fromEntries([...methods].sort(([a], [b]) => (a < b ? -1 : 1))),
    stop: () => { dispatcher.dispatch = realDispatch; services.call = realCall; registry.activate = realActivate; },
  };
}

/** The entries of the step, in order. `tally` has been running since before the Fit manager started. */
export function aiChecks(c: AiCtx, tally: Tally, setCurrent: (name: string) => void): [string, () => Promise<void>][] {
  const { host, js, waitFor, has } = c;
  const wc = (): Electron.WebContents => host.viewOf(FIT_ID)!.webContents;
  const L7_WORDS = /Ask about these fits|Proposals|AI Chat|Keep open|Accept as draft/;
  const L7_SEL = '.fm-ask, #fm-ask-in, .fm-dock, .fm-dock-h, .fm-pin';

  /** The page has loaded anew (timeOrigin changed), is ready, shows the library and the engine is ready. */
  async function readyPage(before: number): Promise<void> {
    await waitFor('the plugin page to load anew', 60_000, async () => { try { return (await js<number>(`performance.timeOrigin`)) !== before; } catch { return false; } });
    await waitFor('the page ready with the library and the engine', 90_000, async () => {
      try {
        if (!host.isReady(FIT_ID)) return false;
        return (await js<boolean>(`document.querySelectorAll('[role="treeitem"]').length > 0 && ([...document.querySelectorAll('.fm-status')].map((e) => e.innerText).join(' ') || document.body.innerText).includes('Engine: ready')`));
      } catch { return false; }
    });
  }
  const restartFit = async (): Promise<void> => {
    const before = await js<number>(`performance.timeOrigin`);
    host.registry.stop(FIT_ID);
    await host.restart(FIT_ID);
    await readyPage(before);
  };
  /** The tally once the page has stopped calling. The library is validated in the background after the page is ready and a loaded machine
   *  is still doing that seconds later, so a fixed window counts a different part of it each time (65, 75 and 101 `fit.validate` in one day). */
  async function settledTally(): Promise<Record<string, number>> {
    let seen = '', since = Date.now();
    await waitFor('the startup calls to stop for 3 s', 90_000, async () => {
      const now = JSON.stringify(tally.snapshot());
      if (now !== seen) { seen = now; since = Date.now(); }
      return Date.now() - since >= 3_000;
    });
    return tally.snapshot();
  }
  /** Restarts the page and tallies its startup: the methods it called from the restart until it stopped calling. */
  async function startupTally(): Promise<Record<string, number>> {
    tally.reset();
    await restartFit();
    return settledTally();
  }
  const noL7 = async (what: string): Promise<void> => {
    if (await has(L7_SEL)) throw new Error(`${what}: the page draws an L7 element (${L7_SEL})`);
    const text = await c.page();
    const m = L7_WORDS.exec(text);
    if (m !== null) throw new Error(`${what}: the page says "${m[0]}"`);
    const caps = await js<{ services: Record<string, string> }>(`eveCyno.host.capabilities()`);
    if (Object.keys(caps.services).length !== 0) throw new Error(`${what}: capabilities().services is ${JSON.stringify(caps.services)}, want none`);
  };
  const zeroServices = (what: string): void => {
    const svcMethods = [...tally.methods].filter(([m]) => m.startsWith('services.'));
    if (svcMethods.length > 0) throw new Error(`${what}: the Fit manager called ${JSON.stringify(svcMethods)}`);
    if (tally.serviceCalls.length > 0) throw new Error(`${what}: the broker saw ${tally.serviceCalls.length} service call(s): ${tally.serviceCalls.slice(0, 3).join(' | ')}`);
    if (tally.activations.length > 0) throw new Error(`${what}: a service started a plugin: ${tally.activations.join(' | ')}`);
  };
  // The same startup: the same methods, and the same count for each, except the two that follow the library's size and timing (the store's reads, the background validation of the rows): those
  // may differ by 5 %. No service method is among them (zeroServices fails on any).
  const LOOSE = new Set(['db.query', 'fit.validate']);
  const same = (a: Record<string, number>, b: Record<string, number>): boolean => {
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every(k => k in b && (LOOSE.has(k) ? Math.abs(a[k]! - b[k]!) <= Math.ceil(0.05 * Math.max(a[k]!, b[k]!)) : a[k] === b[k]));
  };

  // ---- real input ---------------------------------------------------------------------------------------------------------------------------------------
  const center = (sel: string, text?: string): Promise<{ x: number; y: number } | null> => js<{ x: number; y: number } | null>(`(() => {
    const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find(x => ${text === undefined ? 'true' : `x.textContent.trim() === ${JSON.stringify(text)}`} && !x.disabled && x.getAttribute('aria-disabled') !== 'true');
    if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
  /** A real press (mouse move, down, up): the page sees isTrusted. False when no enabled element matches. */
  async function press(sel: string, text?: string): Promise<boolean> {
    const pt = await center(sel, text);
    if (pt === null) return false;
    wc().sendInputEvent({ type: 'mouseMove', x: pt.x, y: pt.y });
    wc().sendInputEvent({ type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    wc().sendInputEvent({ type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    return true;
  }
  const pressWait = (what: string, sel: string, text?: string): Promise<void> => waitFor(what, 10_000, async () => { if (await press(sel, text)) { await sleep(150); return true; } return false; });
  const cards = (): Promise<{ state: string; text: string; buttons: string[] }[]> => js(`[...document.querySelectorAll('.fm-dock .fm-card')].map(e => ({ state: e.getAttribute('data-state'), text: e.innerText.replace(/\\s+/g, ' '), buttons: [...e.querySelectorAll('button')].map(b => b.textContent.trim() + (b.disabled ? ' (disabled)' : '')) }))`);
  const rows = (): Promise<number> => js<number>(`eveCyno.db.query({ sql: 'SELECT COUNT(*) FROM proposals' }).then(r => Number(r.rows[0][0]))`);
  const prefs = (): Promise<Record<string, unknown> | null> => js(`eveCyno.storage.get({ key: 'ui:v1' })`);
  const dockLine = async (): Promise<string> => (await cards()).map(x => `${x.state}: ${x.text.slice(0, 160)} [${x.buttons.join(', ')}]`).join(' || ');

  // ---- Ask helpers ---------------------------------------------------------------------------------------------------------------------------------------
  const gamma = c.fx.gamma;
  const ids = (): number[] => Object.values(c.fx).map(g => g.id);
  const chatReqs = (): FakeAi['requests'] => c.rig.fake.requests.filter(r => r.path === '/api/chat');
  const edText = (): Promise<string> => js<string>(`[...document.querySelectorAll('.fm-ed-pane, .fm-rail-pane')].map(e => e.innerText).join('\\n')`);
  const barText = (): Promise<string> => js<string>(`(document.querySelector('.fm-ask') || { innerText: '' }).innerText.replace(/\\s+/g, ' ')`);
  const barButtons = (): Promise<string[]> => js<string[]>(`[...document.querySelectorAll('.fm-ask .fm-acts button')].map(b => b.textContent.trim())`);
  /** Records every distinct message of the ask bar from now on (the page keeps them in window.__aqSeen): a state that lasts a blink is still seen. */
  const watchBar = (): Promise<void> => js<void>(`(() => {
    if (window.__aqObs) window.__aqObs.disconnect();
    window.__aqSeen = []; let last = '';
    const note = () => { const m = document.querySelector('.fm-ask .fm-msg'); const t = m ? m.innerText.replace(/\\s+/g, ' ').trim() : ''; if (t !== last) { last = t; if (t) window.__aqSeen.push(t); } };
    window.__aqObs = new MutationObserver(note); window.__aqObs.observe(document.body, { subtree: true, childList: true, characterData: true }); note();
  })()`);
  const seenBar = (): Promise<string[]> => js<string[]>(`window.__aqSeen || []`);
  /** A real Ctrl-click on the tree row whose name holds NAME: it ticks the row (the Ask field's fits). */
  async function tickRow(name: string): Promise<void> {
    await waitFor0(`the row ${name}`, 10_000, async () => {
      const pt = await js<{ x: number; y: number } | null>(`(() => { const e = [...document.querySelectorAll('[role="treeitem"]')].find(x => (x.querySelector('.fm-nm') ?? x).textContent.includes(${JSON.stringify(name)})); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
      if (pt === null) return false;
      wc().sendInputEvent({ type: 'mouseMove', x: pt.x, y: pt.y });
      wc().sendInputEvent({ type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount: 1, modifiers: ['control'] });
      wc().sendInputEvent({ type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount: 1, modifiers: ['control'] });
      await sleep(200);
      return true;
    });
  }
  /** A real Ctrl-click on the I-th fit row (rows with aria-checked), ticking it unless it is ticked. */
  async function tickIdx(i: number): Promise<void> {
    await waitFor0(`fit row ${i}`, 10_000, async () => {
      const pt = await js<{ x: number; y: number; on: boolean } | null>(`(() => { const e = document.querySelectorAll('[role="treeitem"][aria-checked]')[${i}]; if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), on: e.getAttribute('aria-checked') === 'true' }; })()`);
      if (pt === null) return false;
      if (pt.on) return true;
      wc().sendInputEvent({ type: 'mouseMove', x: pt.x, y: pt.y });
      wc().sendInputEvent({ type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount: 1, modifiers: ['control'] });
      wc().sendInputEvent({ type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount: 1, modifiers: ['control'] });
      await sleep(200);
      return true;
    });
  }
  /** A real Ctrl-click on the I-th fit row, whatever its state. */
  async function toggleIdx(i: number): Promise<void> {
    await waitFor0(`toggle row ${i}`, 10_000, async () => {
      const pt = await js<{ x: number; y: number } | null>(`(() => { const e = document.querySelectorAll('[role="treeitem"][aria-checked]')[${i}]; if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
      if (pt === null) return false;
      wc().sendInputEvent({ type: 'mouseMove', x: pt.x, y: pt.y });
      wc().sendInputEvent({ type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount: 1, modifiers: ['control'] });
      wc().sendInputEvent({ type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount: 1, modifiers: ['control'] });
      await sleep(250);
      return true;
    });
  }
  /** waitFor that names what the ask bar showed (and the bar's earlier messages) when it gave up. */
  const askWait = (check: string) => async (what: string, ms: number, ok: () => boolean | Promise<boolean>): Promise<void> => {
    try { await c.waitFor(what, ms, ok); } catch (e) {
      let seen = '';
      try { seen = `bar "${(await barText()).slice(0, 400)}"; seen ${JSON.stringify((await seenBar()).map(t => t.slice(0, 80)))}; model requests ${chatReqs().length}; service calls ${JSON.stringify(tally.serviceCalls.slice(-4))}`; } catch { seen = 'page gone'; }
      throw new Error(`${check}: ${(e as Error).message}; ${seen}`);
    }
  };
  // What the ask flows hand to the privacy checks.
  let idBaseline = new Set<string>();
  // A SQLite sidecar (-wal, -shm, -journal) holds pages of its own database: it is the same location as the database file. Windows keeps the pages in main.sqlite-wal (no restart after a CLI step, so no TRUNCATE checkpoint); Linux ends with them in main.sqlite.
  const hitKey = (h: { label: string; file: string }): string => `${h.label}|${h.file.replace(/-(wal|shm|journal)$/, '')}`;
  if (hitKey({ label: 'x', file: 'C:\\p\\db\\main.sqlite-wal' }) !== hitKey({ label: 'x', file: 'C:\\p\\db\\main.sqlite' })
    || hitKey({ label: 'x', file: '/p/db/main.sqlite-shm' }) !== hitKey({ label: 'x', file: '/p/db/main.sqlite' })
    || hitKey({ label: 'x', file: '/p/db/main.sqlite-journal' }) !== hitKey({ label: 'x', file: '/p/db/main.sqlite' })
    || hitKey({ label: 'x', file: '/p/db/other.sqlite-wal' }) === hitKey({ label: 'x', file: '/p/db/main.sqlite' })
    || hitKey({ label: 'x', file: '/p/db/main.sqlite-wal' }) === hitKey({ label: 'y', file: '/p/db/main.sqlite' })
    || hitKey({ label: 'x', file: '/p/db/main.sqlite-wal.txt' }) === hitKey({ label: 'x', file: '/p/db/main.sqlite' })) throw new Error('hitKey self-check: a sidecar must map to its own database, never to another file or label');
  let chatMark = 0, dataMark = 0, dataEnd = 0;
  let proposalRows: Array<[unknown, string]> = [];
  const waitFor0 = c.waitFor;
  /** The Fly as strip opened and the pilot row chosen with a real press (repeated: a click can be lost to a re-render), until the Fly as note shows. */
  async function pickPilot(waitFor: (what: string, ms: number, ok: () => boolean | Promise<boolean>) => Promise<void>): Promise<void> {
    await waitFor('the Fly as strip opened', 5_000, async () => { await js(`(() => { const t = document.querySelector('.fm-ed-pane .fm-fly-t'); if (t && t.getAttribute('aria-expanded') !== 'true') t.click(); })()`); return has('.fm-ed-pane .fm-fly-l'); });
    // The pilot row, clicked with a real press; the click can be lost to a re-render with two fits ticked, so it is repeated (up to 3 times) until the row is aria-selected.
    const pilotRow = `[...document.querySelectorAll('.fm-ed-pane .fm-flyr[role="option"]')].find(x => (x.querySelector('.fm-nm') || x).textContent.trim() === ${JSON.stringify(gamma.name)})`;
    const pilotState = (): Promise<string> => js<string>(`(() => { const r = ${pilotRow}; return r ? String(r.getAttribute('aria-selected')) : 'absent'; })()`);
    await waitFor('the pilot row', 60_000, async () => (await pilotState()) !== 'absent');
    let pilotSel = await pilotState();
    for (let i = 0; i < 3 && pilotSel !== 'true'; i++) {
      const pt = await js<{ x: number; y: number } | null>(`(() => { const e = ${pilotRow}; if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
      if (pt !== null) {
        wc().sendInputEvent({ type: 'mouseMove', x: pt.x, y: pt.y });
        wc().sendInputEvent({ type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
        wc().sendInputEvent({ type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
      }
      for (let k = 0; k < 6 && pilotSel !== 'true'; k++) { await sleep(250); pilotSel = await pilotState(); }
    }
    await waitFor(`the Fly as note (pilot row aria-selected="${pilotSel}" after the clicks)`, 20_000, async () => (await edText()).includes(`Stats show this fit as ${gamma.name}`));
  }

  // ---- Helpers: asks under a fake Claude Code ----------------------------------------------------------------------------------------------------------
  // Test seam: the host's grant store (host.os.grants) is the real one; these wrappers only note the tokens it mints and the spends it sees (the tokens stay in memory, never printed).
  type SpendNote = { holder: string; token: string; ok: boolean; why: string | undefined };
  const minted: string[] = [];
  const spends: SpendNote[] = [];
  let seamOn = false;
  let infosAtRestart = 0;
  const grantStore = (): { counts(): { minted: number; spent: number; refused: Record<string, number>; live: number }; spend(holder: string, token: string): { ok: boolean; why?: string; release?: () => void } } => host.os.grants as never;
  function grantSeam(): void {
    if (seamOn) return;
    seamOn = true;
    const g = host.os.grants as unknown as { mint: (...a: unknown[]) => string | undefined; spend: (h: string, t: string) => { ok: boolean; why?: string } };
    const realMint = g.mint.bind(g), realSpend = g.spend.bind(g);
    seamOff = () => { delete (g as Partial<typeof g>).mint; delete (g as Partial<typeof g>).spend; };
    g.mint = (...a) => { const t = realMint(...a); if (t !== undefined) minted.push(t); return t; };
    g.spend = (h, t) => { const r = realSpend(h, t); spends.push({ holder: h, token: t, ok: r.ok, why: r.ok ? undefined : r.why }); return r; };
  }
  let seamOff: (() => void) | null = null;
  /** Puts the grant store's own mint and spend back (the seam is for the CLI checks only). */
  function grantSeamOff(): void { seamOff?.(); seamOff = null; seamOn = false; }
  const call = (name: string, args: unknown): string => `<tool_call>${JSON.stringify({ name, arguments: args })}</tool_call>`;
  // A model reply that names the refs the host sent (the fake fills {{stdin:...}} from the turn's stdin): the first fit ref and the pilot's session ref.
  const REF_TOOL = (name: string, withPilot: boolean): string => String.raw`<tool_call>{"name":"${name}","arguments":{"fitRef":"{{stdin:Fits \(refs\): \["([^"]*)"}}"${withPilot ? String.raw`,"characterRef":"{{stdin:characterRef "([^"]*)"}}"` : ''}}}</tool_call>`;
  // a reply that asks for the numbers of all the ask's fits in one call (the fake fills the refs from the turn's stdin).
  const MANY_CALL = String.raw`<tool_call>{"name":"fit_evaluate_many","arguments":{"fitRefs":{{stdin:Fits \(refs\): (\[[^\]]*\])}}}}</tool_call>`;
  /**
   * A call the host's service bucket refused (host/src/services.ts: 20 calls a second per consumer and provider) never runs and logs no `service:` line; AI Chat spends two
   * calls of that bucket per fit tool call (the step's askUpdate and the toolsCall), so a fake that answers at machine speed drains it. Names that cause instead of a short count.
   */
  function noRateLimit(from: number): void {
    const rl = tally.rateLimited.slice(from);
    if (rl.length > 0) throw new Error(`${rl.length} service call(s) refused as rate_limited (${rl.slice(0, 4).join(' | ')}): the fake's turns outpace the host's service bucket`);
  }
  /** The console lines printed while `fn` runs (the host logs `ai:` and `service:` lines there); the console is put back at the end. */
  async function withLog(fn: (lines: string[]) => Promise<void>): Promise<void> {
    const lines: string[] = [], orig = console.log;
    console.log = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); orig(...a); };
    try { await fn(lines); } finally { console.log = orig; }
  }
  /** Runs `fn` with AI Chat's policy on claude-cli over a fake `claude` playing `turns` (ask-protocol), the Fit page restarted; always puts the settings back. */
  async function withCli(turns: FakeAskTurn[], fn: (f: FakeClaude) => Promise<void>): Promise<void> {
    grantSeam();
    const f = writeFakeClaude('ask-protocol', { turns });
    try {
      if (!c.rig.settings.enableClaudeCli(f.file, Date.now()).ok) throw new Error('enableClaudeCli was refused');
      c.rig.settings.setPolicy(AIC_ID, { providers: 'claude-cli', capTokens: null });
      infosAtRestart = tally.serviceCalls.filter(s => s.endsWith('.askInfo')).length;
      await restartFit();
      await fn(f);
    } finally {
      c.rig.settings.disableClaudeCli();
      c.rig.settings.setPolicy(AIC_ID, { providers: 'all', capTokens: null });
      f.remove();
    }
  }
  const rowChecked = (name: string): Promise<boolean> => js<boolean>(`(() => { const e = [...document.querySelectorAll('[role="treeitem"]')].find(x => (x.querySelector('.fm-nm') ?? x).textContent.includes(${JSON.stringify(name)})); return !!e && e.getAttribute('aria-checked') === 'true'; })()`);
  /** The page restores the cancelled batch's result dialog ("Convert for ... Cancelled after ..."), late: a real click on its Close, or it covers the page. */
  async function closeDialog(): Promise<void> {
    for (let i = 0; i < 3 && (await has('.fm-scrim')); i++) { await pressWait('a real click on Close of the restored dialog', '.fm-scrim button', 'Close'); await sleep(300); }
  }
  /** The two fits ticked (real Ctrl-clicks), the Fly as pilot chosen, the ask field focused by a real click, the bar watched. */
  async function prepCli(waitFor: (what: string, ms: number, ok: () => boolean | Promise<boolean>) => Promise<void>, all = false): Promise<number> {
    await waitFor('the ask field', 30_000, () => has('#fm-ask-in'));
    await sleep(2_000); await closeDialog();
    let count = 2;
    if (all) {
      // The first fit rows of the tree, by position (a name can be part of another name), each with a real Ctrl-click.
      // The tree can hold hundreds of fits by now (earlier steps import many): the first 12 rows are the many-fit selection.
      count = Math.min(12, await js<number>(`document.querySelectorAll('[role="treeitem"][aria-checked]').length`));
      if (count < 3) throw new Error(`the tree holds ${count} fit row(s): not a many-fit selection`);
      const want = count;
      for (let pass = 0; pass < 4; pass++) {   // more passes for a press the page lost
        for (let i = 0; i < want; i++) await tickIdx(i);
        await sleep(500);
        if ((await js<number>(`document.querySelectorAll('[role="treeitem"][aria-checked="true"]').length`)) === want) break;
      }
      const got = await js<number>(`document.querySelectorAll('[role="treeitem"][aria-checked="true"]').length`);
      if (got !== want) throw new Error(`${got} row(s) ticked, want ${want}`);
    } else {
      for (const n of ['FMR good', 'FMR fix']) if (!(await rowChecked(n))) await tickRow(n);
      // The selection survives a restart: rows ticked by an earlier step (the many-fit ask) are un-ticked with a Ctrl-click each.
      for (let k = 0; k < 40; k++) {
        const extra = await js<number>(`[...document.querySelectorAll('[role="treeitem"][aria-checked]')].findIndex(e => e.getAttribute('aria-checked') === 'true' && !/FMR (good|fix)\\b/.test(e.textContent))`);
        if (extra < 0) break;
        await toggleIdx(extra);
      }
    }
    await waitFor(`${count} ticked rows`, 10_000, async () => (await js<number>(`document.querySelectorAll('[role="treeitem"][aria-checked="true"]').length`)) === count);
    await pickPilot(waitFor);
    const infoCount = (): number => tally.serviceCalls.filter(s => s.endsWith('.askInfo')).length;
    const infos0 = infosAtRestart;
    let hit = '';
    // The restarted page learns that the ask is available from the askInfo of a focus (at most one a minute): a real click on the field, repeated after a blur until that call is made;
    // an Ask pressed before its answer is refused as hidden.
    await waitFor('the focus\'s askInfo', 40_000, async () => {
      await closeDialog();
      await pressWait('a real click on the ask field', '#fm-ask-in');
      await sleep(700);
      if (infoCount() > infos0) return true;
      hit = await js<string>(`(() => { const f = document.querySelector('#fm-ask-in'); const r = f.getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return (e ? e.tagName + '.' + e.className : 'none') + ' active=' + (document.activeElement ? document.activeElement.tagName + '#' + document.activeElement.id : 'none') + ' focus=' + document.hasFocus() + ' rect=' + Math.round(r.left) + ',' + Math.round(r.top) + ',' + Math.round(r.width) + 'x' + Math.round(r.height); })()`);
      hit += ` scrim="${await js<string>(`(document.querySelector('.fm-scrim') ? document.querySelector('.fm-scrim').parentElement.innerText : '').replace(/\\s+/g, ' ').slice(0, 300)`)}"`;
      await js(`document.activeElement && document.activeElement.blur()`);
      return false;
    }).catch((e: Error) => { throw new Error(`${e.message}; field hit: ${hit}`); });
    await waitFor('AQ-1: the context line', 20_000, async () => (await js<string>(`document.querySelector('#fm-ask-ctx').textContent`)) === `${count} fits · as ${gamma.name}`);
    await sleep(1_500);
    await watchBar();
    return count;
  }
  /** Real typing and a real click on Ask. */
  async function typeAsk(waitFor: (what: string, ms: number, ok: () => boolean | Promise<boolean>) => Promise<void>, text: string): Promise<void> {
    wc().insertText(text);
    await waitFor('the typed request in the field and Ask enabled', 5_000, async () => (await js<string>(`document.querySelector('#fm-ask-in').value`)) === text && (await center('.fm-ask-r button', 'Ask')) !== null);
    // A press can be lost to a re-render of the bar: repeated (up to 4 times) until the click took effect (an askStart call, the share question or the running bar).
    const starts = (): number => tally.serviceCalls.filter(s => s.endsWith('.askStart')).length;
    const s0 = starts();
    for (let i = 0; i < 4; i++) {
      await closeDialog();
      await pressWait('a real click on Ask', '.fm-ask-r button', 'Ask');
      for (let k = 0; k < 8; k++) {
        await sleep(250);
        const t = await barText();
        if (starts() > s0 || t.includes('To answer, AI Chat needs') || t.includes('Asking AI Chat')) return;
      }
      console.log(`INFO cli Ask press ${i + 1} had no effect: bar "${(await barText()).slice(0, 120)}", field ${(await js<string>(`document.querySelector('#fm-ask-in').value`)).length} chars`);
    }
  }
  const AQ4 = `To answer, AI Chat needs ${gamma.name}'s skills, implants and fittings. What it uses goes to your AI provider.`;
  const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const groupAlive = (pgid: number): boolean => { try { process.kill(-pgid, 0); return true; } catch { return false; } };
  /** The process group of a pid (field 5 of /proc/<pid>/stat, read after the closing parenthesis of the command name); null when it is gone. */
  const pgidOf = (pid: number): number | null => { try { const st = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); const f = st.slice(st.lastIndexOf(')') + 2).split(' '); return Number(f[2]); } catch { return null; } };
  /**
   * Whether the argv is an ask-mode turn: no tools, no session, safe mode and project settings only (review: the user's settings and hooks stay off), one
   * `--settings` file (the built-in plugins off; a path, never inline JSON; its content is checked from the turn record); no MCP config and no allowed tools.
   */
  function askArgvProblem(argv: string[]): string | null {
    const i = argv.indexOf('--tools');
    if (!argv.includes('--safe-mode')) return 'no --safe-mode';
    const s = argv.indexOf('--setting-sources');
    if (s < 0 || argv[s + 1] !== 'project' || argv.lastIndexOf('--setting-sources') !== s) return 'no --setting-sources project';
    const st = argv.indexOf('--settings');
    if (st < 0 || argv.lastIndexOf('--settings') !== st || !path.isAbsolute(argv[st + 1] ?? '')) return 'no --settings <file>';
    if (i < 0 || argv[i + 1] !== '') return 'no --tools ""';
    if (!argv.includes('--no-session-persistence')) return 'no --no-session-persistence';
    for (const bad of ['--mcp-config', '--allowedTools', '--strict-mcp-config']) if (argv.includes(bad)) return `has ${bad}`;
    if (argv.some(a => /^ug_/.test(a) || a.includes('ug_'))) return 'a grant-shaped argument';
    return null;
  }

  return [
    ['FM-ai-off-absent', async () => {
      setCurrent('FM-ai-off-absent');
      zeroServices('over the whole earlier run, with no AI Chat');
      if (c.rig.fake.requests.length !== 0) throw new Error(`the fake model got ${c.rig.fake.requests.length} request(s) before AI Chat existed`);
      await noL7('no AI Chat installed');
      c.prompter.mode = 'allow';
      const base = await startupTally();
      zeroServices('the startup tally with no AI Chat');
      await noL7('no AI Chat installed, after a restart');
      c.baseline = base;
      console.log(`INFO ai-off baseline startup calls ${JSON.stringify(base)}`);
      if (Object.keys(base).length === 0) throw new Error('the startup tally is empty: the counter does not see the page');
    }],
    ['FM-ai-off-denied', async () => {
      setCurrent('FM-ai-off-denied');
      const base = c.baseline!;
      // AI Chat joins: registered as a provider (as discovery does), not started. Its own grant is decided when it first starts.
      c.host.grants.revoke(AIC_ID);
      const r = host.registry.addPluginDir(copyPlugin(c.aichatSrc, AIC_ID));
      if (!r.ok) throw new Error(`AI Chat was not registered (${r.code})`);
      host.configure(AIC_ID, { x: 0, y: 0, width: 1000, height: 700 });
      // The profile is a 0.1.0 one: the grant record as that version wrote it (no services entry at all). A record that already holds the services grant, with no provider, would make the
      // appearing provider a CHANGED held grant, and a Deny of that is today's Deny (the plugin off): not the service upgrade this check is about (BG-l7-upgrade is its headless twin).
      const rec0 = host.grants.get(FIT_ID);
      if (!rec0) throw new Error('the Fit manager has no grant record');
      host.grants.set({ ...rec0, version: '0.1.0', granted: { ...rec0.granted, services: {} } });
      const asked = c.prompter.calls;
      c.prompter.mode = 'deny';
      tally.reset();
      try { await restartFit(); } finally { c.prompter.mode = 'allow'; }
      if (c.prompter.calls !== asked + 1) throw new Error(`${c.prompter.calls - asked} permission question(s) at the restart, want exactly the one update prompt for the new service`);
      const rec = host.grants.get(FIT_ID);
      if (!(rec?.revoked ?? []).includes('services') || Object.keys(rec?.granted.services ?? {}).length !== 0) throw new Error(`after the Deny the grant is ${JSON.stringify({ revoked: rec?.revoked, services: rec?.granted.services })}, want services unset and revoked`);
      const denied = await settledTally();
      zeroServices('Fit manager with AI Chat installed and the service denied');
      await noL7('the service denied');
      if (host.isReady(AIC_ID)) throw new Error('AI Chat was started although nothing asked for it');
      if (c.rig.fake.requests.length !== 0) throw new Error(`the fake model got ${c.rig.fake.requests.length} request(s)`);
      if (!same(base, denied)) throw new Error(`the startup calls changed with AI Chat installed and denied: before ${JSON.stringify(base)}, after ${JSON.stringify(denied)}`);
      console.log(`INFO ai-off denied: startup calls equal the baseline (${Object.values(base).reduce((a, b) => a + b, 0)} calls), zero service calls, zero handler runs`);
      // A second Fit page start (the grant is now decided): still nothing, and still no question.
      const asked2 = c.prompter.calls;
      const again = await startupTally();
      if (c.prompter.calls !== asked2) throw new Error('a later start asked a permission question');
      zeroServices('a later start with the service denied');
      if (!same(base, again)) throw new Error(`the startup calls of a later start differ: before ${JSON.stringify(base)}, after ${JSON.stringify(again)}`);
    }],
    ['FM-dock', async () => {
      setCurrent('FM-dock');
      /** waitFor that names what the ask bar, the dock and the fake model showed when it gave up. */
      const waitFor = async (what: string, ms: number, ok: () => boolean | Promise<boolean>): Promise<void> => {
        try { await c.waitFor(what, ms, ok); } catch (e) {
          let seen = '';
          try { seen = `ask bar "${(await js<string>(`(document.querySelector('.fm-ask') || { innerText: '' }).innerText.replace(/\\s+/g, ' ')`)).slice(0, 300)}"; dock "${(await dockLine()).slice(0, 500)}"; service calls ${JSON.stringify(tally.serviceCalls.slice(0, 6))}; model requests ${c.rig.fake.requests.length}; AI Chat page ${host.isReady(AIC_ID)}`; } catch { seen = 'page gone'; }
          throw new Error(`${(e as Error).message}; ${seen}`);
        }
      };
      const base = c.baseline!;
      // Allow in Privacy (the services kind): AI Chat is the provider now; the Fit manager restarts.
      c.prompter.mode = 'allow';
      const was = await js<number>(`performance.timeOrigin`);
      const res = await host.registry.allow(FIT_ID, ['services']);
      if (res !== 'granted') throw new Error(`Allow of the services kind answered ${res}`);
      await readyPage(was);
      tally.reset();
      await c.pickSkills('All skills V');
      await c.openGood();
      await waitFor('the ask field', 20_000, () => has('#fm-ask-in'));
      const caps = await js<{ services: Record<string, string> }>(`eveCyno.host.capabilities()`);
      if (typeof caps.services['evecyno.aichat'] !== 'string') throw new Error(`capabilities().services is ${JSON.stringify(caps.services)}, want evecyno.aichat`);
      if (tally.serviceCalls.length !== 0 || host.isReady(AIC_ID)) throw new Error(`before the field is focused: ${tally.serviceCalls.length} service call(s), AI Chat page started: ${host.isReady(AIC_ID)} (QUIET: nothing may reach AI Chat before the first focus)`);
      if (await has('.fm-dock')) throw new Error('the dock is drawn with no proposal and no pin');
      // The first real click on the field: askInfo, which starts AI Chat's hidden page.
      await pressWait('a real click on the ask field', '#fm-ask-in');
      await waitFor('askInfo reached AI Chat and it is ready', 60_000, async () => tally.serviceCalls.some(s => s.includes('askInfo')) && host.isReady(AIC_ID));
      await waitFor('the ask bar with a context line', 10_000, async () => /\d+ fits? · as/.test(await js<string>(`(document.querySelector('#fm-ask-ctx') || { textContent: '' }).textContent`)));
      console.log(`INFO dock ask context "${await js<string>(`document.querySelector('#fm-ask-ctx').textContent`)}"`);
      // The scripted model: propose two fits, then answer.
      for (const [title, eft] of [['FMR prop ok', PROP_OK], ['FMR prop bad', PROP_BAD]] as const) {
        c.rig.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: [oTool('propose_fit', { title, kind: 'edit', eft, note: 'A scripted change.' })] });
      }
      c.rig.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: [oText('Two proposals are waiting in the dock.')] });
      const fitsBefore = await c.draftCount();
      const rowsBefore = await rows();
      wc().insertText(ASK_TEXT);
      await waitFor('the typed text in the field and Ask enabled', 5_000, async () => (await js<string>(`document.querySelector('#fm-ask-in').value`)) === ASK_TEXT && (await center('.fm-ask-r button', 'Ask')) !== null);
      await pressWait('a real click on Ask', '.fm-ask-r button', 'Ask');
      await waitFor('two cards in the dock', 90_000, async () => (await cards()).length === 2);
      await waitFor('the cards settled (one fits, one does not)', 60_000, async () => { const s = (await cards()).map(x => x.state).sort(); return s.join() === 'bad,pending'; });
      if (c.rig.fake.requests.filter(r => r.path === '/api/chat').length !== 3) throw new Error(`the fake model got ${c.rig.fake.requests.filter(r => r.path === '/api/chat').length} chat requests, want 3`);
      console.log(`INFO dock cards ${(await dockLine()).replace(/\s+/g, ' ').slice(0, 600)}`);
      if (!(await js<boolean>(`document.querySelector('.fm-dock').getBoundingClientRect().width > 100`))) throw new Error('the dock has no width');
      if ((await rows()) !== rowsBefore + 2) throw new Error(`the proposals table holds ${await rows()} row(s), want ${rowsBefore + 2}`);
      await c.shot('fm-dock-cards');
      // Accept as draft on the card that fits: one more draft, and that proposal's row is gone.
      const ok = (await cards()).find(x => x.state === 'pending')!;
      if (!ok.buttons.includes('Accept as draft')) throw new Error(`the fitting card has the buttons ${JSON.stringify(ok.buttons)}`);
      const bad = (await cards()).find(x => x.state === 'bad')!;
      if (!bad.buttons.includes('Accept as draft (disabled)')) throw new Error(`the card that does not fit has the buttons ${JSON.stringify(bad.buttons)}, want Accept disabled`);
      await pressWait('a real click on Accept as draft', '.fm-card[data-state="pending"] button', 'Accept as draft');
      await waitFor('one more draft', 20_000, async () => (await c.draftCount()) === fitsBefore + 1);
      await waitFor('the proposal row removed', 10_000, async () => (await rows()) === rowsBefore + 1);
      await waitFor('the card says accepted', 10_000, async () => (await cards()).some(x => x.state === 'accepted' && x.buttons.includes('Open draft')));
      await c.shot('fm-dock-accepted');
      // Reject on the other one.
      await pressWait('a real click on Reject', '.fm-card[data-state="bad"] button', 'Reject');
      await waitFor('the rejected card gone and its row removed', 10_000, async () => (await cards()).every(x => x.state !== 'bad') && (await rows()) === rowsBefore);
      if ((await c.draftCount()) !== fitsBefore + 1) throw new Error('Reject changed the drafts');
      // Keep open: stored in ui:v1, and the dock stays after a restart with nothing in it.
      await pressWait('a real click on Keep open', '.fm-pin');
      await waitFor('the pin stored', 10_000, async () => (await prefs())?.dockPinned === true);
      await c.shot('fm-dock-pinned');
      await restartFit();
      await waitFor('the dock open and pinned after the restart', 20_000, async () => (await has('.fm-dock')) && (await js<string>(`document.querySelector('.fm-pin').getAttribute('aria-pressed')`)) === 'true');
      if (!(await c.page()).includes('No proposals.')) throw new Error('the pinned dock after a restart does not say "No proposals."');
      if ((await prefs())?.dockPinned !== true) throw new Error('the pin was lost over the restart');
      await c.shot('fm-dock-pinned-restart');
      // Unpin: the dock goes (nothing to show), and the key leaves ui:v1.
      await pressWait('a real click on Keep open (off)', '.fm-pin');
      await waitFor('the pin gone from ui:v1 and the dock closed', 10_000, async () => (await prefs())?.dockPinned === undefined && !(await has('.fm-dock')));
      // A 0.1.0 ui:v1 (no dockPinned, nothing else new) opens: the library, no dock.
      await js(`eveCyno.storage.set({ key: 'ui:v1', value: { lastFit: null, expanded: [], picks: [], lastCharacter: null, damagePattern: 'uniform' } })`);
      await sleep(500);
      await restartFit();
      if (await has('.fm-dock')) throw new Error('a 0.1.0 ui:v1 opened the dock');
      if ((await prefs())?.dockPinned !== undefined) throw new Error('the page wrote a pin into a 0.1.0 ui:v1');
      // Startup with the service granted but no ask made: only the one listing read; compare with the baseline (the same methods).
      tally.reset();
      await restartFit();
      await sleep(3_000);
      const granted = tally.snapshot();
      const extra = Object.keys(granted).filter(m => !(m in base));
      if (extra.length > 0) throw new Error(`with AI Chat granted the page's startup calls a method the baseline did not: ${extra.join(', ')}`);
      if (tally.serviceCalls.length !== 0) throw new Error(`the page start made ${tally.serviceCalls.length} service call(s) before any focus`);
      console.log(`INFO dock startup calls with the service granted ${JSON.stringify(granted)}`);
      if (c.prompter.mode !== 'allow') throw new Error(`the prompter ended in mode ${c.prompter.mode}`);
    }],
    // a proposal that arrives plays fm-rise for --fm-dur-2 (180 ms at Full, 120 ms at Reduced with --fm-motion 0, 0 at Off); an
    // answered card keeps its node, takes .mo-leave and inert for --fm-dur-1 + 30 ms, and goes. The level is the host's (ThemeInfo.motion through setPluginLevel, which wins over the system setting);
    // the arrival is observed in the page (a MutationObserver reads getAnimations() of each card that joins), so no timing of the test run is asserted: only what the animation says.
    ['FM-mo-dock', async () => {
      setCurrent('FM-mo-dock');
      const waitFor = askWait('FM-mo-dock');
      c.prompter.mode = 'allow';
      await c.openGood();
      await waitFor('the ask field', 20_000, () => has('#fm-ask-in'));
      await pressWait('a real click on the ask field', '#fm-ask-in');
      await waitFor('the ask bar with a context line', 30_000, async () => /\d+ fits? · as/.test(await js<string>(`(document.querySelector('#fm-ask-ctx') || { textContent: '' }).textContent`)));
      await js<boolean>(`(() => { window.__moObs?.disconnect(); window.__moJoin = []; window.__moLeave = [];  window.__moStarts = new Map(); window.__moStartFn && document.removeEventListener('animationstart', window.__moStartFn, true); window.__moStartFn = e => { if (e.animationName === 'fm-rise') window.__moStarts.set(e.target, (window.__moStarts.get(e.target) || 0) + 1); }; document.addEventListener('animationstart', window.__moStartFn, true);
        const obs = new MutationObserver(ms => { for (const m of ms) {
          if (m.type === 'childList') for (const a of m.addedNodes) if (a.nodeType === 1) for (const n of (a.classList.contains('fm-card') ? [a] : a.querySelectorAll('.fm-card'))) window.__moJoin.push({ via: m.target.className, text: n.textContent.slice(0, 24), at: Math.round(performance.now()), state: n.getAttribute('data-state'), a: n.getAnimations().map(x => ({ name: x.animationName, dur: x.effect.getTiming().duration })), motion: getComputedStyle(n.closest('.fm')).getPropertyValue('--fm-motion').trim() });
          if (m.type === 'attributes' && m.target.classList.contains('mo-leave') && !m.target.__moSeen) { m.target.__moSeen = true; window.__moLeave.push({ at: performance.now(), inert: m.target.inert === true, node: m.target.isConnected }); const t = m.target; const t0 = performance.now(); const poll = () => { if (!t.isConnected) window.__moLeave[window.__moLeave.length - 1].gone = performance.now() - t0; else setTimeout(poll, 10); }; poll(); }
        } });
        window.__moObs = obs; obs.observe(document.querySelector('.fm-main') || document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] }); return true; })()`);
      for (const [title, eft] of [['FMR motion ok', PROP_OK], ['FMR motion bad', PROP_BAD]] as const) {
        c.rig.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: [oTool('propose_fit', { title, kind: 'edit', eft, note: 'A scripted change.' })] });
      }
      c.rig.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: [oText('Two proposals are waiting in the dock.')] });
      const rowsBefore = await rows();
      wc().insertText(ASK_TEXT);
      await waitFor('the typed text in the field and Ask enabled', 5_000, async () => (await js<string>(`document.querySelector('#fm-ask-in').value`)) === ASK_TEXT && (await center('.fm-ask-r button', 'Ask')) !== null);
      await pressWait('a real click on Ask', '.fm-ask-r button', 'Ask');
      await waitFor('two cards in the dock', 90_000, async () => (await cards()).length === 2);
      await waitFor('the cards settled (one fits, one does not)', 60_000, async () => (await cards()).map(x => x.state).sort().join() === 'bad,pending');
      type Join = { via?: string; text?: string; at?: number; state: string; a: { name: string; dur: number }[]; motion: string };
      const joined = await js<Join[]>(`window.__moJoin`);
      // Each card joined once (a second add of a node is a failure: an insert restarts fm-rise; a move into its ask section is a moveBefore; checking, then pending or bad in place: the same node), and its arrival played fm-rise for 180 ms at Full.
      if (joined.length !== 2) throw new Error(`${joined.length} cards joined the dock, want 2 (a state change is the same node, replay none): ${JSON.stringify(joined)}`);
      const starts = await js<number[]>(`[...window.__moStarts.values()]`);
      if (starts.length !== 2 || starts.some(n => n !== 1)) throw new Error(`each arriving card starts fm-rise once (a move into its ask section keeps the state), got ${JSON.stringify(starts)}`);
      for (const j of joined) if (!j.a.some(x => x.name === 'fm-rise' && x.dur === 180) || j.motion !== '1') throw new Error(`a card arrived without fm-rise for 180 ms and --fm-motion 1 at Full: ${JSON.stringify(j)}`);
      // The three levels, read on a card that is on screen: the duration the rule resolves to and the token.
      const probe = (): Promise<{ dur: number; motion: string; lvl: string | null }> => js(`(() => { const c = document.querySelector('.fm-card'); const s = getComputedStyle(c); return { dur: parseFloat(s.animationDuration) * 1000, motion: getComputedStyle(c.closest('.fm')).getPropertyValue('--fm-motion').trim(), lvl: c.closest('.fm').getAttribute('data-motion') }; })()`);
      const baseFor = host.themeFor;
      const baseTheme = (): ThemeInfo => baseFor!('dark');                     // this mode's theme ignores the palette class
      try {
        for (const [lvl, dur, motion] of [['reduced', 120, '0'], ['off', 0, '0'], ['full', 180, '1']] as const) {
          setPluginLevel(host, baseTheme, lvl);
          await waitFor(`the page takes the ${lvl} level`, 5_000, async () => (await probe()).lvl === lvl);
          const got = await probe();
          if (got.dur !== dur || got.motion !== motion) throw new Error(`at ${lvl} the card's arrival lasts ${got.dur} ms with --fm-motion ${got.motion}, want ${dur} ms and ${motion}`);
        }
        // An answered card leaves: the same node takes .mo-leave and inert, and goes after --fm-dur-1 + 30 ms (150 ms at Full); the other card stays.
        await pressWait('a real click on Reject', '.fm-card[data-state="bad"] button', 'Reject');
        await waitFor('the rejected card gone', 10_000, async () => (await cards()).every(x => x.state !== 'bad') && (await rows()) === rowsBefore + 1);
        const left = await js<{ inert: boolean; gone?: number }[]>(`window.__moLeave`);
        if (left.length !== 1 || !left[0]!.inert) throw new Error(`the answered card did not take .mo-leave with inert: ${JSON.stringify(left)}`);
        if (left[0]!.gone === undefined || left[0]!.gone < 100 || left[0]!.gone > 600) throw new Error(`the leaving card went after ${left[0]!.gone} ms, want about 150 (--fm-dur-1 + 30)`);
        await new Promise<void>(r => setTimeout(r, 300));                    // the card below slid up over --fm-dur-2 (180 ms) when the other went: a real click aims at its settled place
        await pressWait('a real click on Reject', '.fm-card[data-state="pending"] button', 'Reject');
        try { await waitFor('both proposals gone (the answer card stays)', 10_000, async () => (await rows()) === rowsBefore && (await cards()).every(x => x.state === 'answer')); }   // the model's one-line answer stays in the dock until dismissed
        catch (e) { throw new Error(`${(e as Error).message} [rows ${await rows()} want ${rowsBefore}; cards ${JSON.stringify((await cards()).map(x => x.state))}; dock ${(await js<string>(`document.querySelector('.fm-dock')?.innerHTML.slice(0, 700) ?? ''`))}]`); }
        await pressWait('a real click on Dismiss', '.fm-card[data-state="answer"] button', 'Dismiss');
        await waitFor('the answer card gone', 10_000, async () => (await cards()).length === 0);                       // leave the dock as the next check expects it: empty
      } finally {
        await js(`window.__moObs?.disconnect()`).catch(() => undefined);
        host.themeFor = baseFor; host.broadcast('theme.changed', id => host.themeOf(id));
      }
    }],
    // ---- The ask field in the real host, AI Chat's window never opened (it has no window: only its hidden page runs) --------------------------------------------------------------
    ['FM-ask-flow', async () => {
      setCurrent('FM-ask-flow');
      const waitFor = askWait('FM-ask-flow');
      c.prompter.mode = 'allow';
      await c.openGood();
      await waitFor('the ask field', 20_000, () => has('#fm-ask-in'));
      if (c.rig.fake.requests.filter(r => r.path === '/v1/mcp').length === 0) throw new Error('AI Chat never asked the data API for its tools: the "no data API call in an ask" count below would prove nothing');
      // The baselines of the privacy checks: the profile files that already hold a fixture character id (by design: the picks, the vault) and the requests so far.
      const idNeedles = ids().map(id => ({ label: `character id ${id}`, value: id, strong: true }));
      idBaseline = new Set(scanForLeaks(c.profileRoots, idNeedles).hits.map(hitKey));
      chatMark = chatReqs().length;
      dataMark = c.rig.fake.requests.filter(r => r.path.startsWith('/v1/')).length;
      // Two fits ticked with a real Ctrl-click, a Fly pilot chosen, the field focused with a real click.
      await tickRow('FMR good'); await tickRow('FMR fix');
      await waitFor('two ticked rows', 5_000, async () => (await js<number>(`document.querySelectorAll('[role="treeitem"][aria-checked="true"]').length`)) === 2);
      await pickPilot(waitFor);
      await pressWait('a real click on the ask field', '#fm-ask-in');
      await waitFor('AQ-1: the context line for 2 fits and the pilot', 20_000, async () => (await js<string>(`document.querySelector('#fm-ask-ctx').textContent`)) === `2 fits · as ${gamma.name}`);
      await watchBar();
      const serviceAsks = (): number => tally.serviceCalls.filter(s => s.includes('askStart')).length;
      const starts0 = serviceAsks();
      // The scripted model: it asks one question; the rest is scripted when the question shows (it needs the refs of this ask).
      const QUESTION = 'Which matters more, sentinel question 2b7e?';
      c.rig.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: [oTool('ask_user', { question: QUESTION })] });
      wc().insertText(ASK_1);
      await waitFor('the typed request in the field and Ask enabled', 5_000, async () => (await js<string>(`document.querySelector('#fm-ask-in').value`)) === ASK_1 && (await center('.fm-ask-r button', 'Ask')) !== null);
      await pressWait('a real click on Ask', '.fm-ask-r button', 'Ask');
      // The pilot is not shared. Nothing was sent: no askStart, no model request.
      await waitFor('AQ-4', 10_000, async () => (await barText()).includes(`To answer, AI Chat needs ${gamma.name}'s skills, implants and fittings. What it uses goes to your AI provider.`));
      if (serviceAsks() !== starts0 || chatReqs().length !== chatMark) throw new Error(`AQ-4 is up but ${serviceAsks() - starts0} askStart call(s) and ${chatReqs().length - chatMark} model request(s) were made before the choice`);
      for (const b of ['Share until Fit manager closes', 'Ask without them', 'Cancel']) if (!(await barButtons()).includes(b)) throw new Error(`AQ-4 lacks the button "${b}": ${JSON.stringify(await barButtons())}`);
      await c.shot('fm-ask-aq4');
      await pressWait('a real click on Share until Fit manager closes', '.fm-ask .fm-acts button', 'Share until Fit manager closes');
      // Running, then the model's question: the question, quoted, with a reply box that has the focus.
      await waitFor('AQ-6: the question', 60_000, async () => (await js<string>(`(document.querySelector('#fm-ask-q') || { textContent: '' }).textContent`)) === QUESTION);
      if (serviceAsks() !== starts0 + 1) throw new Error(`${serviceAsks() - starts0} askStart call(s) after Share, want 1`);
      if (!(await c.page()).includes(`Shared with AI Chat: ${gamma.name}`)) throw new Error('ST-2: the status line does not say the pilot is shared');
      if (!(await js<boolean>(`!!document.activeElement && document.activeElement.tagName === 'TEXTAREA' && !!document.activeElement.closest('.fm-msg')`))) throw new Error('AQ-6: the reply box does not have the focus');
      if (!(await barText()).includes('Without an answer, Fix keeps DPS and EHP at 98 % of as flown; Downgrade and Convert report the change.')) throw new Error('AQ-6: the hint is missing');
      await c.shot('fm-ask-aq6');
      const first = chatReqs()[chatMark];
      if (first === undefined) throw new Error('the model got no request for the ask');
      const { refs, characterRef } = askRefs(first.body);
      if (refs.length !== 2 || characterRef === null) throw new Error(`the ask carried ${refs.length} fit ref(s) and ${characterRef === null ? 'no' : 'a'} pilot ref, want 2 and one`);
      // After the reply: one character-class tool (its result carries the shared pilot's numbers), two proposals, the answer.
      // One native fit_evaluate_many call (both fits, as flown) before the single-fit call.
      c.rig.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: [oTool('fit_evaluate_many', { fitRefs: refs })] });
      c.rig.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: [oTool('fit_evaluate', { fitRef: refs[0], characterRef })] });
      for (const [title, eft] of [['FMR prop ok', PROP_OK], ['FMR prop bad', PROP_BAD]] as const) c.rig.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: [oTool('propose_fit', { title, kind: 'edit', eft, note: 'A scripted change.' })] });
      c.rig.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: [oText(ANSWER)] });
      const fitsBefore = await c.draftCount();
      const rowsBefore = await rows();
      wc().insertText(REPLY);
      await waitFor('the typed reply', 5_000, async () => (await js<string>(`document.activeElement.value`)) === REPLY);
      await pressWait('a real click on Reply', '.fm-ask .fm-acts button', 'Reply');
      await waitFor('two cards in the dock', 90_000, async () => (await cards()).length === 2);
      await waitFor('the cards settled (one fits, one does not)', 60_000, async () => (await cards()).map(x => x.state).sort().join() === 'bad,pending');
      if (chatReqs().length - chatMark !== 6) throw new Error(`the model got ${chatReqs().length - chatMark} request(s) for this ask, want 6 (ask, reply, evaluate many, evaluate, two proposals)`);
      const reqs = chatReqs().slice(chatMark).map(r => JSON.stringify(r.body));
      if (!reqs[1]!.includes(REPLY)) throw new Error('the reply did not reach the model as the tool result of ask_user');
      const toolsOf = (i: number): string => (((chatReqs()[chatMark + i]!.body as { messages?: Array<{ role?: string; content?: string }> }).messages) ?? []).filter(m => m.role === 'tool').map(m => m.content ?? '').join('\n');
      // Request k carries the tool results of every round before it: 2 holds the many-fit result, 3 adds the single-fit one (4 and 5 follow the proposals).
      const manyText = toolsOf(2).slice(toolsOf(1).length), oneText = toolsOf(3).slice(toolsOf(2).length);
      const BAD_ROW = /not_shared|invalid_args|not_found|unknown_tool|timeout|busy|no_engine|fit_other|"error"/;
      if (manyText.length === 0 || !/dps/i.test(manyText) || BAD_ROW.test(manyText)) throw new Error(`the native fit_evaluate_many result is not the numbers of the fits: "${manyText.slice(0, 300)}"`);
      if (oneText.length === 0 || !/dps/i.test(oneText) || BAD_ROW.test(oneText)) throw new Error(`the character tool's result is not the shared pilot's numbers: "${oneText.slice(0, 300)}"`);
      // The group header (time, the text, count), Collapse; and the proposals as stored (kept for FM-privacy-recorder).
      const head = await js<string>(`(document.querySelector('.fm-dock .fm-dkg-h') || { innerText: '' }).innerText.replace(/\\s+/g, ' ')`);
      if (!/Asked \d{2}:\d{2}: '/.test(head) || !head.includes(ASK_1) || !/2 proposals/.test(head) || !head.includes('Collapse')) throw new Error(`DK-14: the group header reads "${head}"`);
      const stored = await js<Array<[unknown, string]>>(`eveCyno.db.query({ sql: 'SELECT owner, data FROM proposals' }).then(r => r.rows)`);
      if (stored.length !== rowsBefore + 2) throw new Error(`the proposals table holds ${stored.length} row(s), want ${rowsBefore + 2}`);
      proposalRows = stored;
      await c.shot('fm-ask-dk14');
      // The done line was shown (the bar's own messages were watched from the click on Ask): done, and the field cleared.
      const seen = await seenBar();
      for (const [id, want] of [['AQ-4', /needs .*skills, implants and fittings/], ['AQ-5', /Asking AI Chat…/], ['AQ-6', /AI Chat asks:/], ['AQ-10', /Done: 2 proposals in the dock\./]] as const) if (!seen.some(t => want.test(t))) throw new Error(`${id} was never on the bar: ${JSON.stringify(seen)}`);
      if ((await js<string>(`document.querySelector('#fm-ask-in').value`)) !== '') throw new Error('AQ-10: the field did not clear');
      // Accept the card that fits: a Local draft, its row gone.
      const bad = (await cards()).find(x => x.state === 'bad')!;
      if (!bad.buttons.includes('Accept as draft (disabled)')) throw new Error(`the card that does not fit has the buttons ${JSON.stringify(bad.buttons)}`);
      await pressWait('a real click on Accept as draft', '.fm-card[data-state="pending"] button', 'Accept as draft');
      await waitFor('one more draft', 20_000, async () => (await c.draftCount()) === fitsBefore + 1);
      await waitFor('the card says accepted', 10_000, async () => (await cards()).some(x => x.state === 'accepted' && x.buttons.includes('Open draft')));
      await pressWait('a real click on Reject', '.fm-card[data-state="bad"] button', 'Reject');
      await waitFor('the rejected card gone', 10_000, async () => (await cards()).every(x => x.state !== 'bad'));
      if (c.rig.fake.requests.filter(r => r.path.startsWith('/v1/')).length !== dataMark) throw new Error('the data API was called during the ask');
    }],
    ['FM-ask-batch-cancel', async () => {
      setCurrent('FM-ask-batch-cancel');
      const waitFor = askWait('FM-ask-batch-cancel');
      // The same two fits and the shared pilot. The model starts a batch (every flyable frigate hull of a short list: 2 fits x 20 hulls) and then goes silent, so the job is what the bar shows.
      await waitFor('the field', 10_000, () => has('#fm-ask-in'));
      await pressWait('a real click on the ask field', '#fm-ask-in');
      await waitFor('the context line', 10_000, async () => (await js<string>(`document.querySelector('#fm-ask-ctx').textContent`)) === `2 fits · as ${gamma.name}`);
      await watchBar();
      const mark = chatReqs().length;
      // The first reply waits 2 s on the wire so the fit refs of THIS ask (read from the request) can go into it; play() reads the chunk after the pause.
      const batch: string[] = ['{}'];
      c.rig.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: batch, gapMs: 2_000 });
      c.rig.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: [oText('Still working.')], gapMs: 120_000 });
      wc().insertText(ASK_2);
      await waitFor('the typed request and Ask', 5_000, async () => (await js<string>(`document.querySelector('#fm-ask-in').value`)) === ASK_2 && (await center('.fm-ask-r button', 'Ask')) !== null);
      await pressWait('a real click on Ask', '.fm-ask-r button', 'Ask');
      await waitFor('the first model request', 20_000, () => chatReqs().length > mark);
      const { refs, characterRef } = askRefs(chatReqs()[mark]!.body);
      if (refs.length !== 2 || characterRef === null) throw new Error(`the batch ask carried ${refs.length} fit ref(s) and ${characterRef === null ? 'no' : 'a'} pilot ref`);
      batch[0] = oTool('fit_batch_start', { kind: 'convert', fitRefs: refs, hulls: HULLS, characterRef });
      // The job's own counts and a meter.
      await waitFor('AQ-7', 90_000, async () => /Working on it: \d+ of \d+ pairs\. \d+ found, \d+ without a fit\./.test(await barText()));
      if ((await js<number>(`document.querySelectorAll('.fm-ask .fm-meter').length`)) !== 1) throw new Error('AQ-7: no meter');
      await c.shot('fm-ask-aq7');
      // Cancel (the button of the bar), and the field is usable again.
      await pressWait('a real click on Cancel', '.fm-ask-r button', 'Cancel');
      await waitFor('AQ-11', 20_000, async () => (await barText()).includes('Cancelled. Proposals that already arrived stay in the dock.'));
      if (await has('.fm-ask-in[readonly]')) throw new Error('AQ-11: the field is still read-only');
      await c.shot('fm-ask-aq11');
      dataEnd = c.rig.fake.requests.filter(r => r.path.startsWith('/v1/')).length;
      if (dataEnd !== dataMark) throw new Error('the data API was called during the batch ask');
    }],
    // ---- Asks under a fake Claude Code in the real host (AI Chat's window never opened; the grant is minted by the real press and spent by AI Chat's page) ----
    ['FM-ask-claude-cli', async () => {
      setCurrent('FM-ask-claude-cli');
      const waitFor = askWait('FM-ask-claude-cli');
      if (process.platform === 'win32') { console.log('SKIPPED FM-ask-claude-cli: the fake claude is a sh shim (Linux and macOS only)'); return; }
      const QUESTION = CLI_QUESTION;
      const turns: FakeAskTurn[] = [
        `One question first. ${call('ask_user', { question: QUESTION })}`,
        `Checking the fit. ${REF_TOOL('fit_evaluate', true)}`,
        call('propose_fit', { title: 'FMR prop ok', kind: 'edit', eft: PROP_OK, note: 'A scripted change.' }),
        call('propose_fit', { title: 'FMR prop bad', kind: 'edit', eft: PROP_BAD, note: 'A scripted change.' }),
        CLI_ANSWER,
      ];
      await withCli(turns, async f => {
        const chat0 = chatReqs().length, mint0 = minted.length, spend0 = spends.length, data0 = c.rig.fake.requests.filter(r => r.path.startsWith('/v1/')).length;
        const counts0 = grantStore().counts();
        await prepCli(waitFor);
        const dock0 = (await cards()).length, rowsBefore = await rows(), fitsBefore = await c.draftCount();
        await typeAsk(waitFor, CLI_ASK);
        // The pilot is not shared yet; nothing was sent, so no Claude Code turn started.
        await waitFor('AQ-4', 10_000, async () => (await barText()).includes(AQ4));
        if (f.turns().length !== 0 || f.calls().some(a => a.includes('--output-format'))) throw new Error('a Claude Code turn started before the choice at AQ-4');
        if (minted.length !== mint0) throw new Error(`${minted.length - mint0} grant(s) minted at AQ-4: the choice has not been made`);
        await pressWait('a real click on Share until Fit manager closes', '.fm-ask .fm-acts button', 'Share until Fit manager closes');
        await waitFor('AQ-6: the question', 60_000, async () => (await js<string>(`(document.querySelector('#fm-ask-q') || { textContent: '' }).textContent`)) === QUESTION);
        if (minted.length !== mint0 + 1) throw new Error(`${minted.length - mint0} grant(s) minted after Ask, want 1`);
        if (f.turns().length !== 1) throw new Error(`${f.turns().length} Claude Code turn(s) at the question, want 1`);
        await c.shot('fm-ask-cli-aq6');
        wc().insertText(CLI_REPLY);
        await waitFor('the typed reply', 5_000, async () => (await js<string>(`document.activeElement.value`)) === CLI_REPLY);
        await pressWait('a real click on Reply', '.fm-ask .fm-acts button', 'Reply');
        await waitFor('the two new cards (one fits, one does not)', 90_000, async () => { const cs = await cards(); return cs.length === dock0 + 2 && cs.filter(x => x.state === 'bad').length === 1 && cs.filter(x => x.state === 'pending').length === 1; });
        await waitFor('AQ-10', 20_000, async () => (await barText()).includes('Done: 2 proposals in the dock.'));
        // The five turns, each in ask mode.
        const t = f.turns();
        if (t.length !== 5) throw new Error(`Claude Code got ${t.length} turn(s), want 5 (ask, reply, evaluate, two proposals... answer)`);
        t.forEach((x, i) => { const bad = askArgvProblem(x.argv); if (bad !== null) throw new Error(`turn ${i}: argv is not ask mode (${bad})`); if (x.mcpConfig) throw new Error(`turn ${i}: an MCP config was passed`); if (x.system === null) throw new Error(`turn ${i}: no system prompt file`); if (x.settings?.content !== askSettingsJson()) throw new Error(`turn ${i}: the --settings file does not turn the built-in plugins off`); });
        if (f.mcpConfig() !== null) throw new Error('an MCP config file was written for a turn');
        if (chatReqs().length !== chat0) throw new Error('a model request reached the fake Ollama while the policy was claude-cli');
        if (c.rig.fake.requests.filter(r => r.path.startsWith('/v1/')).length !== data0) throw new Error('the data API was called during the ask');
        // The grant counter: two mints (Ask, Reply); every turn spent one unit of a grant minted here; no grant over 12 spends.
        const counts1 = grantStore().counts();
        if (minted.length !== mint0 + 2 || counts1.minted - counts0.minted !== 2) throw new Error(`${minted.length - mint0} mint(s) seen, counter ${counts1.minted - counts0.minted}, want 2 (Ask, Reply)`);
        const mine = minted.slice(mint0);
        const sp = spends.slice(spend0).filter(s => s.ok);
        if (sp.length !== 5 || counts1.spent - counts0.spent !== 5) throw new Error(`${sp.length} accepted spend(s), counter ${counts1.spent - counts0.spent}, want 5`);
        if (sp.some(s => !mine.includes(s.token) || s.holder !== AIC_ID)) throw new Error('a turn was paid by a grant that was not minted here or by a plugin other than AI Chat');
        if (sp.filter(s => s.token === mine[0]).length !== 1 || sp.filter(s => s.token === mine[1]).length !== 4) throw new Error(`the turns split ${sp.filter(s => s.token === mine[0]).length}/${sp.filter(s => s.token === mine[1]).length} between the Ask and the Reply grant, want 1/4`);
        if (spends.slice(spend0).some(s => !s.ok)) throw new Error('a spend was refused during the ask');
        // Privacy: what Claude Code was given (stdin and system prompt of every turn), searched as the fake Ollama's requests are; the minted tokens included.
        const sent = t.map(x => ({ method: 'POST', path: '/claude', headers: {}, body: { stdin: x.stdin, system: x.system } }));
        const leaks = recorderLeaks(sent, { characterIds: ids(), secrets: [DATA_KEY, ...mine] });
        if (leaks.length > 0) throw new Error(`Claude Code was given: ${leaks.slice(0, 5).join('; ')}`);
        if (t.some(x => /ug_[0-9a-f]{32}/.test(x.stdin) || /ug_[0-9a-f]{32}/.test(x.system ?? ''))) throw new Error('a grant-shaped token reached Claude Code');
        if (!t[0]!.stdin.includes(CLI_ASK)) throw new Error('control: the first turn does not hold the ask text');
        if (!t[1]!.stdin.includes(CLI_REPLY)) throw new Error('control: the second turn does not hold the reply');
        if (!t[0]!.system!.includes('<tool_call>')) throw new Error('control: the system prompt does not describe the text protocol');
        const toolText = t[2]!.stdin;
        if (!/Tool result \(fit_evaluate\)/.test(toolText) || !/dps/i.test(toolText) || /not_shared|invalid_args|not_found/.test(toolText)) throw new Error('the character tool result is not the shared pilot\'s numbers');
        // The answer group and the done line (watched from the click on Ask).
        const heads = await js<string[]>(`[...document.querySelectorAll('.fm-dock .fm-dkg-h')].map(e => e.innerText.replace(/\\s+/g, ' '))`);
        if (!heads.some(h => /Asked \d{2}:\d{2}: '/.test(h) && h.includes(CLI_ASK) && /2 proposals/.test(h))) throw new Error(`DK-14: no group header for the ask: ${JSON.stringify(heads.map(h => h.slice(0, 80)))}`);
        const seen = await seenBar();
        for (const [id, want] of [['AQ-4', /needs .*skills, implants and fittings/], ['AQ-5', /Asking AI Chat…/], ['AQ-6', /AI Chat asks:/], ['AQ-10', /Done: 2 proposals in the dock\./]] as const) if (!seen.some(x => want.test(x))) throw new Error(`${id} was never on the bar: ${JSON.stringify(seen)}`);
        if ((await js<string>(`document.querySelector('#fm-ask-in').value`)) !== '') throw new Error('AQ-10: the field did not clear');
        if ((await rows()) !== rowsBefore + 2) throw new Error(`the proposals table holds ${await rows()} row(s), want ${rowsBefore + 2}`);
        await c.shot('fm-ask-cli-dk14');
        // Accept makes a draft.
        await pressWait('a real click on Accept as draft', '.fm-card[data-state="pending"] button', 'Accept as draft');
        await waitFor('one more draft', 20_000, async () => (await c.draftCount()) === fitsBefore + 1);
        await pressWait('a real click on Reject', '.fm-card[data-state="bad"] button', 'Reject');
        await waitFor('the rejected card gone', 10_000, async () => (await cards()).every(x => x.state !== 'bad'));
        // Refusals through the real path: AI Chat's page sends ai.chat on claude-cli with a grant that was never minted, and with the Ask grant (ended: the Reply's mint superseded it).
        const viaChat = async (tok: string, what: string): Promise<SpendNote> => {
          const n = spends.length;
          await c.host.evalIn(AIC_ID, `eveCyno.ai.chat({ id: 'ft9-${what}', provider: 'claude-cli', messages: [{ role: 'user', content: 'x' }], gesture: ${JSON.stringify(tok)} }).then(() => 'ok', e => 'error ' + (e && e.code))`);
          await waitFor(`the host's spend for ${what}`, 10_000, () => spends.length > n);
          return spends[n]!;
        };
        const forged = await viaChat('ug_' + 'f'.repeat(32), 'forged');
        if (forged.ok || forged.why !== 'unknown' || forged.holder !== AIC_ID) throw new Error(`a forged grant through ai.chat: ${JSON.stringify([forged.ok, forged.why])}`);
        const superseded = await viaChat(mine[0]!, 'superseded');
        if (superseded.ok || superseded.why !== 'ended') throw new Error(`the superseded Ask grant through ai.chat: ${JSON.stringify([superseded.ok, superseded.why])}`);
        await sleep(500);
        if (f.turns().length !== 5) throw new Error('a refused ai.chat started a Claude Code turn');
        // On the host's store: another plugin's use of the live grant is refused and ends it; AI Chat's own use of that token afterwards is a replay of a used grant.
        const other = grantStore().spend(FIT_ID, mine[1]!);
        if (other.ok || other.why !== 'holder') throw new Error(`a grant used by another plugin: ${JSON.stringify(other)}`);
        const replay = await viaChat(mine[1]!, 'replay');
        if (replay.ok || replay.why !== 'holder') throw new Error(`a used grant replayed after a foreign spend ended it: ${JSON.stringify([replay.ok, replay.why])}`);
        if (f.turns().length !== 5) throw new Error('a refused spend started a Claude Code turn');
      });
    }],
    ['FM-ask-claude-cli-cancel', async () => {
      setCurrent('FM-ask-claude-cli-cancel');
      const waitFor = askWait('FM-ask-claude-cli-cancel');
      if (process.platform === 'win32') { console.log('SKIPPED FM-ask-claude-cli-cancel: the fake claude is a sh shim (Linux and macOS only)'); return; }
      await withCli([{ text: 'x', hang: true, fork: true }], async f => {
        const mint0 = minted.length;
        await prepCli(waitFor);
        await typeAsk(waitFor, CLI_ASK_2);
        await waitFor('AQ-4', 10_000, async () => (await barText()).includes(AQ4));
        await pressWait('a real click on Share until Fit manager closes', '.fm-ask .fm-acts button', 'Share until Fit manager closes');
        await waitFor('the fake hanging in its turn with its child', 60_000, async () => f.pids().length > 1);
        const [pid, kid] = f.pids() as [number, number];
        // The host starts `sh -c WATCH_SH` as the leader of a new process group and the fake is sh's child, so the group id is the sh's pid, not the fake's: read it from /proc.
        const pgid = pgidOf(pid);
        if (pgid === null || pgid === pid || pgidOf(kid) !== pgid) throw new Error(`the fake's group is ${pgid} (pid ${pid}, child ${kid} in ${pgidOf(kid)}): not the watcher sh's group`);
        if (!groupAlive(pgid) || !alive(pid) || !alive(kid)) throw new Error('the hanging turn or its child is not running');
        if (minted.length !== mint0 + 1) throw new Error(`${minted.length - mint0} grant(s) minted, want 1`);
        const tok = minted[mint0]!;
        await pressWait('a real click on Cancel', '.fm-ask-r button', 'Cancel');
        await waitFor('AQ-11', 20_000, async () => (await barText()).includes('Cancelled. Proposals that already arrived stay in the dock.'));
        await c.shot('fm-ask-cli-aq11');
        await waitFor('the fake\'s process group gone (the turn, its child and the shell)', 15_000, async () => !groupAlive(pgid) && !alive(pid) && !alive(kid));
        const old = grantStore().spend(AIC_ID, tok);
        if (old.ok || old.why !== 'ended') throw new Error(`the grant of the cancelled ask: ${JSON.stringify(old)}`);
        if (f.turns().length !== 1) throw new Error(`${f.turns().length} Claude Code turn(s), want 1`);
        if (await has('.fm-ask-in[readonly]')) throw new Error('AQ-11: the field is still read-only');
      });
    }],
    ['FM-ask-claude-cli-close', async () => {
      setCurrent('FM-ask-claude-cli-close');
      const waitFor = askWait('FM-ask-claude-cli-close');
      if (process.platform === 'win32') { console.log('SKIPPED FM-ask-claude-cli-close: the fake claude is a sh shim (Linux and macOS only)'); return; }
      // Turn 0 is slow and asks for a tool (a fit evaluation); if the grant lived on, turn 1 would answer. It must be refused.
      await withCli([{ text: REF_TOOL('fit_evaluate', false), delayMs: 4_000 }, 'The answer that must never be asked for.'], async f => {
        const mint0 = minted.length, spend0 = spends.length, refused0 = grantStore().counts().refused.ended ?? 0;
        await prepCli(waitFor);
        await typeAsk(waitFor, CLI_ASK_3);
        await waitFor('AQ-4', 10_000, async () => (await barText()).includes(AQ4));
        await pressWait('a real click on Share until Fit manager closes', '.fm-ask .fm-acts button', 'Share until Fit manager closes');
        await waitFor('the first turn started', 60_000, async () => f.turns().length === 1);
        if (minted.length !== mint0 + 1) throw new Error(`${minted.length - mint0} grant(s) minted, want 1`);
        // The Fit window is closed during the turn: the seam PopoutManager calls (the window is gone for the user; the page runs on hidden).
        host.registry.windowClosed(FIT_ID);
        await waitFor('AQ-8 on the bar', 90_000, async () => (await barText()).includes('AI Chat could not finish: '));
        const text = await barText();
        await c.shot('fm-ask-cli-aq8');
        await sleep(1_000);
        if (f.turns().length !== 1) throw new Error(`${f.turns().length} Claude Code turn(s) started, want 1: a turn ran after the window closed`);
        if (f.runs().filter(r => r.startsWith('start')).length !== 1) throw new Error(`the fake saw ${JSON.stringify(f.runs())}`);
        const later = spends.slice(spend0);
        if (later.filter(s => s.ok).length !== 1 || !later.some(s => !s.ok && s.why === 'ended')) throw new Error(`spends ${JSON.stringify(later.map(s => [s.ok, s.why]))}: want one accepted and the next refused as ended`);
        if ((grantStore().counts().refused.ended ?? 0) <= refused0) throw new Error('the refusal counter did not move');
        if (!/The request failed\./.test(text)) throw new Error(`AQ-8 reads "${text.slice(0, 160)}", want the failed reason`);
        // The window "reopened" (same page): the failed ask is still what the bar shows.
        if (!(await barText()).includes('AI Chat could not finish: ')) throw new Error('the bar lost AQ-8');
      });
    }],
    // ---- Many fits in one call, and the last round (a fake claude over the real host) ----
    ['FM-ask-claude-cli-many', async () => {
      setCurrent('FM-ask-claude-cli-many');
      const waitFor = askWait('FM-ask-claude-cli-many');
      if (process.platform === 'win32') { console.log('SKIPPED FM-ask-claude-cli-many: the fake claude is a sh shim (Linux and macOS only)'); return; }
      await withCli([`Checking all of them. ${MANY_CALL}`, MANY_ANSWER], async f => {
        const mint0 = minted.length, spend0 = spends.length;
        const n = await prepCli(waitFor, true);
        await withLog(async lines => {
          await typeAsk(waitFor, CLI_ASK_4);
          await waitFor('AQ-4', 10_000, async () => (await barText()).includes(AQ4));
          await pressWait('a real click on Share until Fit manager closes', '.fm-ask .fm-acts button', 'Share until Fit manager closes');
          await waitFor('AQ-10', 90_000, async () => (await barText()).includes('Done: the answer is in the dock.'));
          await waitFor('both ai: lines', 15_000, async () => lines.filter(l => l.startsWith('ai: plugin=')).length >= 2);
          await sleep(1_000);
          const ai = lines.filter(l => l.startsWith('ai: plugin='));
          if (ai.length !== 2 || !/ blocks=1$/.test(ai[0]!) || !/ blocks=0$/.test(ai[1]!)) throw new Error(`the ai: lines are ${JSON.stringify(ai)}, want two, blocks=1 then blocks=0`);
          const sv = lines.filter(l => l.startsWith('service: '));
          if (sv.length !== 1 || !/^service: fit tool=fit_evaluate_many status=ok /.test(sv[0]!)) throw new Error(`the service: lines are ${JSON.stringify(sv)}, want one fit_evaluate_many status=ok`);
          if (lines.some(l => /refused/.test(l))) throw new Error(`a refusal line: ${lines.find(l => /refused/.test(l))}`);
        });
        await c.shot('fm-ask-cli-many');
        const t = f.turns();
        if (t.length !== 2) throw new Error(`Claude Code got ${t.length} turn(s), want 2 (the call of all fits, the answer)`);
        t.forEach((x, i) => { const bad = askArgvProblem(x.argv); if (bad !== null) throw new Error(`turn ${i}: argv is not ask mode (${bad})`); if (x.system === null) throw new Error(`turn ${i}: no system prompt file`); });
        const refs = askRefs({ messages: [{ role: 'user', content: t[0]!.stdin }] }).refs;
        if (refs.length !== n) throw new Error(`the first turn carries ${refs.length} fit ref(s), want ${n} (the ticked fits)`);
        if (!/Tool result \(fit_evaluate_many\)/.test(t[1]!.stdin) || /not_shared|invalid_args|not_found|unknown_tool/.test(t[1]!.stdin) || !/Tool result \(fit_evaluate_many\)[\s\S]*dps/i.test(t[1]!.stdin)) throw new Error(`the second turn does not hold the numbers of the fits: "${t[1]!.stdin.slice(-300)}"`);
        const sys = t[0]!.system!;
        if (!sys.includes("Answer in the language of the user's request.") || sys.includes('Answer in English')) throw new Error('the ask prompt lacks the language rule (or still says English)');
        if (!sys.includes('fit_evaluate_many')) throw new Error('control: the ask prompt does not name fit_evaluate_many');
        const mine = minted.slice(mint0);
        const sent = t.map(x => ({ method: 'POST', path: '/claude', headers: {}, body: { stdin: x.stdin, system: x.system } }));
        const leaks = recorderLeaks(sent, { characterIds: ids(), secrets: [DATA_KEY, ...mine] });
        if (leaks.length > 0) throw new Error(`Claude Code was given: ${leaks.slice(0, 5).join('; ')}`);
        if (t.some(x => /ug_[0-9a-f]{32}/.test(x.stdin) || /ug_[0-9a-f]{32}/.test(x.system ?? ''))) throw new Error('a grant-shaped token reached Claude Code');
        const later = spends.slice(spend0);
        if (later.length !== 2 || later.some(s => !s.ok)) throw new Error(`spends ${JSON.stringify(later.map(s => [s.ok, s.why]))}: want two accepted`);
        const page = await c.page();
        if (!page.includes(MANY_ANSWER)) throw new Error('AQ-10: the answer is not on the page');
        if (page.includes('Stopped after too many steps')) throw new Error('the ask stopped for too many steps');
      });
    }],
    ['FM-ask-claude-cli-last', async () => {
      setCurrent('FM-ask-claude-cli-last');
      const waitFor = askWait('FM-ask-claude-cli-last');
      if (process.platform === 'win32') { console.log('SKIPPED FM-ask-claude-cli-last: the fake claude is a sh shim (Linux and macOS only)'); return; }
      // Every turn: some text and four per-fit calls. The 12th reply is the last round: its calls do not run and its text is the answer.
      const four4 = Array.from({ length: 4 }, () => REF_TOOL('fit_evaluate', false)).join('');
      await withCli([...Array.from({ length: 11 }, () => ({ text: `${LAST_ANSWER} ${four4}`, delayMs: TURN_MS })), { text: `${LAST_12TH} ${four4}`, delayMs: TURN_MS }], async f => {
        const mint0 = minted.length, spend0 = spends.length;
        await prepCli(waitFor);
        const limited0 = tally.rateLimited.length;
        await withLog(async lines => {
          await typeAsk(waitFor, CLI_ASK_5);
          await waitFor('AQ-4', 10_000, async () => (await barText()).includes(AQ4));
          await pressWait('a real click on Share until Fit manager closes', '.fm-ask .fm-acts button', 'Share until Fit manager closes');
          await waitFor('AQ-10', 180_000, async () => (await barText()).includes('Done: the answer is in the dock.'));
          await waitFor('12 ai: lines', 15_000, async () => lines.filter(l => l.startsWith('ai: plugin=')).length >= 12);
          await sleep(1_000);
          const ai = lines.filter(l => l.startsWith('ai: plugin='));
          if (ai.length !== 12 || !ai.every(l => / blocks=4$/.test(l))) throw new Error(`the ai: lines are ${JSON.stringify(ai.map(l => l.slice(-12)))}, want 12 with blocks=4`);
          noRateLimit(limited0);
          const sv = lines.filter(l => l.startsWith('service: '));
          if (sv.length !== 44 || !sv.every(l => /^service: fit tool=fit_evaluate status=ok /.test(l))) throw new Error(`${sv.length} service: line(s), want 44 fit_evaluate status=ok (11 rounds of 4; the 12th round ran no call)`);
          if (lines.some(l => /refused/.test(l))) throw new Error(`a refusal line: ${lines.find(l => /refused/.test(l))}`);
        });
        await c.shot('fm-ask-cli-last');
        if (f.turns().length !== 12) throw new Error(`Claude Code got ${f.turns().length} turn(s), want 12`);
        const later = spends.slice(spend0);
        if (later.length !== 12 || later.some(s => !s.ok) || new Set(later.map(s => s.token)).size !== 1 || minted.length !== mint0 + 1) throw new Error(`spends ${JSON.stringify(later.map(s => [s.ok, s.why]))}, ${minted.length - mint0} mint(s): want 12 accepted on one grant`);
        const page = await c.page();
        if (!page.includes(LAST_12TH)) throw new Error('AQ-10: the 12th reply is not the answer on the page');
        if (page.includes('Stopped after too many steps')) throw new Error('the ask stopped for too many steps');
      });
    }],
    ['FM-ask-claude-cli-last-bare', async () => {
      setCurrent('FM-ask-claude-cli-last-bare');
      const waitFor = askWait('FM-ask-claude-cli-last-bare');
      if (process.platform === 'win32') { console.log('SKIPPED FM-ask-claude-cli-last-bare: the fake claude is a sh shim (Linux and macOS only)'); return; }
      // Eleven turns of text and four calls, then a 12th reply of calls only: nothing to show as an answer, so the ask stops ("Stopped after too many steps"), and no call of the 12th reply runs.
      const four = Array.from({ length: 4 }, () => REF_TOOL('fit_evaluate', false)).join('');
      const turns: FakeAskTurn[] = [...Array.from({ length: 11 }, () => ({ text: `${LAST_ANSWER} ${four}`, delayMs: TURN_MS })), { text: four, delayMs: TURN_MS }];
      await withCli(turns, async f => {
        const mint0 = minted.length, spend0 = spends.length;
        await prepCli(waitFor);
        const limited0 = tally.rateLimited.length;
        await withLog(async lines => {
          await typeAsk(waitFor, CLI_ASK_5);
          await waitFor('AQ-4', 10_000, async () => (await barText()).includes(AQ4));
          await pressWait('a real click on Share until Fit manager closes', '.fm-ask .fm-acts button', 'Share until Fit manager closes');
          await waitFor('the stop', 180_000, async () => (await c.page()).includes('Stopped after too many steps'));
          await waitFor('12 ai: lines', 15_000, async () => lines.filter(l => l.startsWith('ai: plugin=')).length >= 12);
          await sleep(1_000);
          const ai = lines.filter(l => l.startsWith('ai: plugin='));
          if (ai.length !== 12 || !ai.every(l => / blocks=4$/.test(l))) throw new Error(`the ai: lines are ${JSON.stringify(ai.map(l => l.slice(-12)))}, want 12 with blocks=4`);
          noRateLimit(limited0);
          const sv = lines.filter(l => l.startsWith('service: '));
          if (sv.length !== 44 || !sv.every(l => /^service: fit tool=fit_evaluate status=ok /.test(l))) throw new Error(`${sv.length} service: line(s), want 44 fit_evaluate status=ok (the 12th reply's calls must not run)`);
        });
        if (f.turns().length !== 12) throw new Error(`Claude Code got ${f.turns().length} turn(s), want 12`);
        if ((await barText()).includes('Done:')) throw new Error('a done message after a stopped ask');
        const later = spends.slice(spend0);
        if (later.length !== 12 || later.some(s => !s.ok) || new Set(later.map(s => s.token)).size !== 1 || minted.length !== mint0 + 1) throw new Error(`spends ${JSON.stringify(later.map(s => [s.ok, s.why]))}, ${minted.length - mint0} mint(s): want 12 accepted on one grant`);
      });
    }],
    // ---- What the provider and the disk saw ---------------------------------------------------------------------------------------------------------------------------------------
    ['FM-privacy-recorder', async () => {
      setCurrent('FM-privacy-recorder');
      const sent = chatReqs();
      if (sent.length < chatMark + 6) throw new Error(`the recorder holds ${sent.length} chat request(s): the ask flows did not run`);
      const leaks = recorderLeaks(sent, { characterIds: ids(), secrets: [DATA_KEY] });
      if (leaks.length > 0) throw new Error(`the fake provider saw: ${leaks.slice(0, 5).join('; ')}`);
      // Positive controls: the recorder holds the user's own words and the pilot's opaque ref, so a clean result is not an empty one.
      const all = JSON.stringify(sent.map(r => r.body));
      for (const [what, w] of [['the ask text', ASK_1], ['the reply', REPLY], ['the batch ask text', ASK_2]] as const) if (!all.includes(w)) throw new Error(`the recorder does not hold ${what}: it reads nothing`);
      // The data API: no call between the first ask and now; and the counter works (a call of AI Chat's page itself is recorded).
      const calls = c.rig.fake.requests.filter(r => r.path.startsWith('/v1/')).slice(dataMark, dataEnd);
      if (calls.length !== 0) throw new Error(`the data API got ${calls.length} call(s) during the asks: ${calls.map(r => r.path).join(', ')}`);
      await c.host.evalIn(AIC_ID, `eveCyno.dataapi.call({ tool: 'appraise', arguments: {} }).then(() => 'ok', () => 'err')`);
      if (c.rig.fake.requests.filter(r => r.path === '/v1/tool/appraise').length !== 1) throw new Error('the data API counter does not see a call made by AI Chat itself');
      // The proposals as stored while the ask's two cards were up: nothing of the skill map or the ask in any row, and no fixture id or name in a row with no owner (NULL-owner rows are what the 7 days keep).
      if (proposalRows.length < 2) throw new Error('the proposals snapshot is empty');
      const cleanRows = proposalRows.filter(r => r[0] === null);
      const rowText = JSON.stringify(proposalRows.map(r => r[1]));
      for (const n of [ASK_1, ASK_2, REPLY, ANSWER]) if (rowText.includes(n)) throw new Error(`a proposal row holds "${n}"`);
      const ownerless = JSON.stringify(cleanRows.map(r => r[1]));
      for (const g of Object.values(c.fx)) if (ownerless.includes(String(g.id)) || ownerless.includes(g.name)) throw new Error(`a NULL-owner proposal row names a fixture pilot`);
      console.log(`INFO privacy recorder: ${sent.length} model requests searched, ${proposalRows.length} proposal rows (${cleanRows.length} without owner), data API calls during the asks 0`);
    }],
    ['FM-privacy-disk', async () => {
      setCurrent('FM-privacy-disk');
      // The skill map of every fixture pilot as the (fake) ESI serves it, read through the same broker the page uses: total points, points per skill, and the `"<key>":<level>` pattern.
      const maps = await Promise.all(Object.values(c.fx).map(g => js<{ skills: Array<{ skillpoints_in_skill: number }>; total_sp: number }>(`eveCyno.esi.get({ characterId: ${g.id}, path: '/characters/${g.id}/skills' }).then(r => r.body)`)));
      const skillNeedles: LeakNeedle[] = [
        ...maps.flatMap((m, i) => [{ label: `total skill points of pilot ${i}`, value: m.total_sp, strong: true }, ...m.skills.filter(k => String(k.skillpoints_in_skill).length >= 5).map(k => ({ label: `skill points ${k.skillpoints_in_skill}`, value: k.skillpoints_in_skill, strong: true }))]),
        ...[0, 1, 2, 3, 4, 5].flatMap(l => ['active_skill_level', 'trained_skill_level'].map(key => ({ label: `${key}:${l}`, value: l, jsonKey: key, strong: true }))),
      ];
      const textNeedles: LeakNeedle[] = [ASK_TEXT, ASK_1, ASK_2, REPLY, ANSWER, CLI_ASK, CLI_ASK_2, CLI_ASK_3, CLI_REPLY, CLI_ANSWER, CLI_QUESTION, CLI_ASK_4, CLI_ASK_5, MANY_ANSWER, LAST_ANSWER, LAST_12TH].map((v, i) => ({ label: `sentinel ${i}`, value: v, strong: true }));
      // Every gesture grant token the host minted in this run (kept in memory only; a token in a file or a page store is a leak).
      if (process.platform !== 'win32') {   // the CLI steps are skipped on Windows: no token was minted there
        if (minted.length === 0) throw new Error('no grant token was minted: the token needles would prove nothing');
        textNeedles.push(...minted.map((v, i) => ({ label: `grant token ${i}`, value: v, strong: true })));
      }
      const idNeedles: LeakNeedle[] = ids().map(id => ({ label: `character id ${id}`, value: id, strong: true }));
      // Controls: the scan reads a file of the profile; the Fit database holds the accepted draft's name; AI Chat's page storage dump is readable.
      const CONTROL = 'fmask-disk-control-6620';
      const cf = path.join(c.profileRoots[0]!, 'fmask-control.txt');
      fs.writeFileSync(cf, CONTROL);
      let ctl: ReturnType<typeof scanForLeaks>;
      try { ctl = scanForLeaks(c.profileRoots, [{ label: 'control', value: CONTROL, strong: true }, { label: 'draft', value: 'FMR prop ok' }]); } finally { fs.rmSync(cf, { force: true }); }
      if (!ctl.hits.some(h => h.label === 'control')) throw new Error(`the scan did not find its control file (${ctl.files} files read)`);
      if (!ctl.hits.some(h => h.label === 'draft' && /[\\/]db[\\/]/.test(h.file))) throw new Error(`the scan did not find the accepted draft's name in the Fit database: the store or the scan is wrong (${ctl.files} files, ${ctl.bytes} bytes)`);
      const leaked = scanForLeaks(c.profileRoots, [...textNeedles, ...skillNeedles]);
      if (leaked.hits.length > 0) throw new Error(`the profile holds what must stay in memory: ${leaked.hits.slice(0, 6).map(h => `${h.label} in ${h.file}`).join('; ')}`);
      const idHits = scanForLeaks(c.profileRoots, idNeedles).hits.filter(h => !idBaseline.has(hitKey(h)));
      if (idHits.length > 0) throw new Error(`a fixture character id is in a profile file it was not in before the asks: ${idHits.slice(0, 4).map(h => `${h.label} in ${h.file}`).join('; ')}`);
      // The pages' own browser storage (localStorage, sessionStorage, every IndexedDB), AI Chat's and the Fit manager's, with a marker written first: the dump must show it.
      const dump = (control: string): string => `(async () => {
        const mark = ${JSON.stringify(control)}; const o = { local: {}, session: {}, idb: {} };
        localStorage.setItem(mark, mark); sessionStorage.setItem(mark, mark);
        await new Promise((res, rej) => { const q = indexedDB.open(mark, 1); q.onupgradeneeded = () => q.result.createObjectStore('s'); q.onsuccess = () => { const db = q.result; const tx = db.transaction('s', 'readwrite'); tx.objectStore('s').put(mark, 'k'); tx.oncomplete = () => { db.close(); res(); }; tx.onerror = () => rej(tx.error); }; q.onerror = () => rej(q.error); });
        for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); o.local[k] = localStorage.getItem(k); }
        for (let i = 0; i < sessionStorage.length; i++) { const k = sessionStorage.key(i); o.session[k] = sessionStorage.getItem(k); }
        for (const info of await indexedDB.databases()) { const db = await new Promise((res, rej) => { const q = indexedDB.open(info.name); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); const st = {}; for (const n of [...db.objectStoreNames]) st[n] = await new Promise((res, rej) => { const r = db.transaction(n).objectStore(n).getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); db.close(); o.idb[info.name] = st; }
        localStorage.removeItem(mark); sessionStorage.removeItem(mark); indexedDB.deleteDatabase(mark);
        return JSON.stringify(o); })()`;
      const pages: Array<[string, string, LeakNeedle[]]> = [
        ['AI Chat', (await c.host.evalIn(AIC_ID, dump('fmask-aic-control-1904'))) as string, [...textNeedles, ...skillNeedles, ...idNeedles]],
        ['the Fit manager', await js<string>(dump('fmask-fit-control-1905')), [...textNeedles, ...skillNeedles]],
      ];
      for (const [who, text, needles] of pages) {
        const buf = Buffer.from(text, 'utf8');
        const o = JSON.parse(text) as { local: Record<string, string>; session: Record<string, string>; idb: Record<string, unknown> };
        const mk = (k: string): boolean => /^fmask-(aic|fit)-control-\d+$/.test(k);
        if (!Object.keys(o.local).some(mk) || !Object.keys(o.session).some(mk) || !Object.keys(o.idb).some(mk)) throw new Error(`the dump of ${who}'s storage does not show its control marker in localStorage, sessionStorage and IndexedDB (${text.length} chars)`);
        const hit = needles.filter(n => holdsToken(buf, n.value, n.jsonKey));
        if (hit.length > 0) throw new Error(`${who}'s browser storage holds: ${hit.map(n => n.label).join('; ')}`);
      }
      grantSeamOff();
      console.log(`INFO privacy disk: ${leaked.files} files, ${leaked.bytes} bytes, ${textNeedles.length + skillNeedles.length} needles (+ ${idNeedles.length} ids, ${idBaseline.size} known files), none found`);
    }],
    ['FM-status-narrow', async () => { setCurrent('FM-status-narrow'); await statusNarrowCheck(c, FIT_ID); }],   // Stop sharing in view at 400 and 320 px (testmode-fitmanager-ai-status.ts)
    ['FM-ai-switched-off', async () => {
      setCurrent('FM-ai-switched-off');
      await host.registry.setEnabled(AIC_ID, false);
      await waitFor('AI Chat stopped', 10_000, async () => !host.isReady(AIC_ID));
      const seen = c.rig.fake.requests.length;
      tally.reset();
      await restartFit();
      await sleep(3_000);
      // A plugin switched off in the list is not a registered provider: `capabilities().services` is empty, so the page draws no ask bar at start and makes no service call.
      zeroServices('AI Chat switched off, at start');
      await noL7('AI Chat switched off');
      if (c.rig.fake.requests.length !== seen) throw new Error('a model request was made while AI Chat was off');
      if (host.isReady(AIC_ID)) throw new Error('AI Chat started again');
      await c.shot('fm-ai-off');
    }],
  ];
}
