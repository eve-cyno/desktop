// --test=industry-ai: AI Chat and the built Industry plugin in the real host, end to end, against a fake Ollama and a fake Assets that answers MARKER data.
// The Industry project is seeded through a storage fixture (host/test/industry-ai-storage.json, written by the plugin's own Store validators; no test code ships in the plugin).
// A scripted model calls industry_plan_summary, industry_explain_job, industry_propose and industry_run_assist in turn. Checks, in order (the first failure ends the run: `TEST_FAIL <check>: <why>`):
//   IA-results   every tool result reached the model (a role 'tool' message with the tool's own keys)
//   IA-privacy   the fake Ollama's recorder holds no marker (stock place, blueprint item key, job owner key, character id) and nothing recorderLeaks names; it holds the ask (control)
//   IA-flip      the Assist pane shows the AI flip with the "AI Chat" chip and an Accept button
//   IA-not-applied  before Accept the project is unchanged (no new revision, no 'assist' decision on disk)
//   IA-accept    after a real Accept click the head revision is 2 and the project decision reads decidedBy 'assist'
//   IA-leak-control  the scan fails a request that holds a marker (a built-in control run on the recorded bodies with one marker added)
// Stdout carries states and counts only; no marker, ask text or answer is printed. Deviation from the plan: Industry is not attested through the market install record
// (FIRST_PARTY_ALLOWLIST needs one); it is built in and bundled instead (isBuiltIn + sourceOfPlugin), the same seam the other bundled-plugin modes use.
import fs from 'node:fs';
import path from 'node:path';
import { app, BaseWindow } from 'electron';
import type { Cynod } from './cynod';
import { PluginHost } from './plugins';
import { AIC_ID, NDJSON, oText, oTool, prepareAi } from './testmode-fitmanager-ai';
import { markerLeaks, MARKERS } from './testmode-industry-ai-scan';
import { fakeControl, signInFixtures } from './testmode-fitmanager-eye';
import { allowAll, copyPlugin, done, mkTemp } from './testmodes';

const IND_ID = 'dev.evecyno.industry';
const ASSETS_ID = 'dev.evecyno.assets';
const ASK = 'Plan the fixture project and flip one step, sentinel ask 5b27.';
const STEP_NAME = 'Capital Construction Parts';
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const root = path.resolve(__dirname, '..', '..');

async function waitFor(what: string, ms: number, f: () => Promise<boolean>): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await f()) return; await sleep(100); }
  throw new Error(`${what} did not happen within ${ms} ms`);
}

/** The fake Assets: the real manifest's assets.stock and assets.industry contracts, a page that answers marker data. Written to a fresh folder named by its id. */
function writeFakeAssets(): string {
  const real = JSON.parse(fs.readFileSync(path.join(root, 'plugins', 'assets', 'plugin.json'), 'utf8')) as { contributes: { services: Array<{ id: string }> } };
  const manifest = {
    id: ASSETS_ID, name: 'Assets (fake)', version: '0.0.1', engines: real['engines' as never], main: 'main.html', activationEvents: ['onStartup'], background: true,
    permissions: {}, contributes: { services: real.contributes.services.filter(s => s.id === 'assets.stock' || s.id === 'assets.industry') },
  };
  const dir = path.join(mkTemp('evecyno-ia-assets-'), ASSETS_ID);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, 'main.html'), '<!doctype html><html><head><meta charset="utf-8"><title>fake assets</title></head><body><script src="main.js"></script></body></html>');
  const M = MARKERS;
  fs.writeFileSync(path.join(dir, 'main.js'), `
const now = () => Date.now();
const owner = ${JSON.stringify(M.job)};
const answers = {
  'assets.stock': {
    stockAt: () => ({ asOf: now(), rows: [{ typeId: 34, placeId: 60003760, holder: 'char', ownerKey: owner, flagClass: 'hangar', quantity: 1000 }] }),
    places: () => ({ asOf: now(), places: [{ placeId: 60003760, name: ${JSON.stringify(M.stock)}, systemId: 30000142, kind: 'station', holderKinds: ['char'] }] }),
  },
  'assets.industry': {
    blueprints: () => ({ asOf: now(), rows: [{ typeId: 588, kind: 'original', quantity: 1, me: 10, te: 20, runs: null, placeId: 60003760, holder: 'char', ownerKey: owner, itemKey: ${JSON.stringify(M.blueprint)} }] }),
    jobs: () => ({ asOf: now(), rows: [{ jobId: 7700001, activity: 1, blueprintTypeId: 588, productTypeId: 587, runs: 1, licensedRuns: 1, status: 'active', startAt: now() - 3600000, endAt: now() + 3600000, facilityId: 60003760, placeId: 60003760, holder: 'char', ownerKey: owner, installedByCountedCharacter: true }] }),
  },
};
for (const [iface, methods] of Object.entries(answers)) for (const [m, f] of Object.entries(methods)) window.eveCyno.services.handle(iface, m, () => f());
`);
  return dir;
}

export async function runIndustryAiTest(cynod: Cynod): Promise<void> {
  setTimeout(() => done(false, 'timeout'), 600_000); // armed first: nothing below may hang the run
  const fail = (check: string, why: string): never => { throw new Error(`${check}: ${why}`); };
  try { await run(cynod, fail); } catch (e) { done(false, String((e as Error).message)); }
}

async function run(cynod: Cynod, fail: (check: string, why: string) => never): Promise<void> {
  const indSrc = path.join(root, 'plugins', 'industry', 'dist', IND_ID);
  const aicSrc = path.join(root, 'plugins', 'aichat', 'dist', AIC_ID);
  if (!fs.existsSync(path.join(indSrc, 'plugin.json'))) return fail('setup', 'Industry not built (node plugins/industry/scripts/build.mjs)');
  if (!fs.existsSync(path.join(aicSrc, 'plugin.json'))) return fail('setup', 'AI Chat not built (node plugins/aichat/scripts/build.mjs)');
  const seed = path.join(root, 'host', 'test', 'industry-ai-storage.json');
  const seedText = fs.readFileSync(seed, 'utf8');
  const seedKeys = Object.keys(JSON.parse(seedText) as Record<string, unknown>);
  const projectKey = seedKeys.find(k => /^proj:[^:]+:rev:1$/.test(k)) ?? fail('setup', 'the fixture holds no project revision');
  const projectId = projectKey.split(':')[1]!;
  const storageFile = path.join(app.getPath('userData'), 'plugins', IND_ID, 'storage.json');
  const readStorage = (): Record<string, unknown> => { try { return JSON.parse(fs.readFileSync(storageFile, 'utf8')) as Record<string, unknown>; } catch { return {}; } };

  const rig = await prepareAi();
  const fake = rig.fake;
  // The scripted model: each reply is built when it is written, from the tool results the earlier requests carried.
  const chats = (): Array<{ messages: Array<{ role: string; content?: string }> }> => fake.requests.filter(r => r.method === 'POST' && r.path === '/api/chat').map(r => r.body as { messages: Array<{ role: string; content?: string }> });
  const toolTexts = (): string[] => { const last = chats().at(-1); return (last?.messages ?? []).filter(m => m.role === 'tool').map(m => String(m.content ?? '')); };
  const parse = (t: string): unknown => { try { return JSON.parse(t); } catch { return null; } };
  const find = (re: RegExp): string | null => { for (const t of toolTexts()) { const m = re.exec(t); if (m) return m[1]!; } return null; };
  const projectRef = (): string => find(/"ref"\s*:\s*"([^"]+)"/) ?? 'missing';
  const stepRef = (): string => {
    for (const t of toolTexts()) {
      type St = Array<{ ref: string; name: string; choice: string }>;
      const v = parse(t) as { data?: { steps?: St } } | null;
      const steps = v?.data?.steps;
      const hit = steps?.find(s => s.name === STEP_NAME) ?? steps?.find(s => s.choice === 'build');
      if (hit) return hit.ref;
    }
    return find(new RegExp(`"ref"\\s*:\\s*"([^"]+)"\\s*,\\s*"name"\\s*:\\s*"${STEP_NAME}"`)) ?? 'missing';
  };
  const reply = (args: () => Record<string, unknown>, name: string) => ({ headers: NDJSON, get chunks() { return [oTool(name, args())]; } });
  fake.script('POST', '/api/chat', reply(() => ({}), 'industry_plan_summary'));
  fake.script('POST', '/api/chat', reply(() => ({ projectRef: projectRef() }), 'industry_plan_summary'));
  fake.script('POST', '/api/chat', reply(() => ({ stepRef: stepRef() }), 'industry_explain_job'));
  fake.script('POST', '/api/chat', reply(() => ({ stepRef: stepRef(), choice: 'buy', reason: 'Buying is cheaper here.' }), 'industry_propose'));
  fake.script('POST', '/api/chat', reply(() => ({ projectRef: projectRef() }), 'industry_run_assist'));
  fake.script('POST', '/api/chat', { headers: NDJSON, chunks: [oText('Done, sentinel answer 7c3e.')] });

  const win = new BaseWindow({ width: 1280, height: 800, title: 'EVE-Cyno industry AI' });
  const builtIn = (id: string): boolean => id === AIC_ID || id === IND_ID || id === ASSETS_ID;
  const host = new PluginHost(win, cynod, () => undefined, { prompter: allowAll(), ai: rig.ai, dataApi: rig.dataApi, isBuiltIn: builtIn, sourceOfPlugin: () => 'bundled' });
  for (const id of [IND_ID, AIC_ID, ASSETS_ID]) host.grants.revoke(id);
  await signInFixtures(cynod, fakeControl); // the Track session reads each pooled character's skills: three fixture pilots through the fake SSO (test.sh industry_ai_check)
  // The seed goes in after the revoke (a revoke filters the plugin's storage file) and before the plugin starts.
  fs.rmSync(path.join(app.getPath('userData'), 'plugins', IND_ID), { recursive: true, force: true });
  fs.mkdirSync(path.dirname(storageFile), { recursive: true });
  fs.writeFileSync(storageFile, seedText);
  const rect = { x: 0, y: 0, width: 1280, height: 800 };
  for (const [dir, id] of [[writeFakeAssets(), ASSETS_ID], [copyPlugin(indSrc, IND_ID), IND_ID], [copyPlugin(aicSrc, AIC_ID), AIC_ID]] as const) {
    if ((await host.open(dir, rect)) === null) return fail('setup', `${id} did not load`);
  }
  const q = <T>(id: string, expr: string): Promise<T> => host.evalIn(id, `(() => { try { return (${expr}); } catch (e) { return null; } })()`) as Promise<T>;
  const ind = <T>(expr: string): Promise<T> => q<T>(IND_ID, expr);
  const aic = <T>(expr: string): Promise<T> => q<T>(AIC_ID, expr);
  const clickIn = (id: string, sel: string): Promise<boolean> => q<boolean>(id, `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e || e.disabled) return false; e.click(); return true; })()`);
  const has = (sel: string): Promise<boolean> => ind<boolean>(`document.querySelector(${JSON.stringify(sel)}) !== null`);
  /** The data-t hooks on the page, deduplicated: the state of the UI when a step fails, with no text of it. */
  const hooks = async (): Promise<string> => (await ind<string[] | null>(`[...new Set([...document.querySelectorAll('[data-t]')].map(e => e.getAttribute('data-t')))]`) ?? []).join(',');
  const clickWhen = async (what: string, sel: string): Promise<void> => {
    try { await waitFor(what, 20_000, async () => (await has(sel)) && await clickIn(IND_ID, sel)); } catch (e) { console.log(`INDUSTRY_AI hooks=${await hooks()}`); throw e; }
  };

  // Industry: the shell, then the seeded project opened and the Assist view up (the track session the AI tools need).
  await waitFor('the Industry shell', 60_000, async () => host.isReady(IND_ID) && (await has('[data-t="nav"]')));
  await clickWhen('the Projects tab', '[data-t="nav-projects"]');
  await clickWhen('the Planned tab', '[data-t="tab-planned"]'); // a project with no linked job is Planned, not Active
  await clickWhen('the project card', '[data-t="project-card"] [data-t="card-title"]');
  await clickWhen('the Jobs view', '[data-t="proj-nav-jobs"]');
  await clickWhen('the Assist tab', '[data-t="view-tab"][data-id="assist"]');
  // The engine (Worker and WASM) loads on the first plan: wait for the Assist list so the tool calls below find it warm, inside the host's 30 s call deadline.
  try { await waitFor('the Assist list', 120_000, async () => has('[data-t="assist-list"], [data-t="assist-finish"], [data-t="unplaced-list"]')); } catch (e) { console.log(`INDUSTRY_AI hooks=${await hooks()}`); throw e; }
  const revKeysOf = (st: Record<string, unknown>): string[] => Object.keys(st).filter(k => k.startsWith(`proj:${projectId}:rev:`));
  // The plugin may re-plan the seed once on open: the baseline is what is on disk once the count has held for 3 s, before the model is asked.
  let revsAtStart = -1, held = 0;
  await waitFor('the revision count to settle', 60_000, async () => { const n = revKeysOf(readStorage()).length; held = n === revsAtStart ? held + 1 : 0; revsAtStart = n; await sleep(100); return held >= 30; });
  console.log('INDUSTRY_AI state=project-open');

  // AI Chat: the ask, typed into the page's own field.
  await waitFor('AI Chat ready', 30_000, async () => host.isReady(AIC_ID) && (await aic<boolean>(`document.querySelector('[data-t="composer"]')?.getAttribute('data-state') === 'ready' && !!document.querySelector('[data-t="picker"]') && !document.querySelector('[data-t="no-data-warning"]')`)) === true);
  const sent = await aic<boolean>(`(() => { const i = document.querySelector('[data-t="input"]'); i.value = ${JSON.stringify(ASK)}; i.dispatchEvent(new Event('input', { bubbles: true })); const b = document.querySelector('[data-t="send"]'); if (!b || b.disabled) return false; b.click(); return true; })()`);
  if (!sent) return fail('setup', 'the ask was not sent');
  await waitFor('the answer to end', 90_000, async () => (await aic<number>(`document.querySelectorAll('[data-t="msg-writing"]').length`)) === 0
    && (await aic<number>(`document.querySelectorAll('[data-t="msg"][data-role="assistant"]').length`)) > 0
    && (await aic<boolean>(`document.querySelector('[data-t="composer"]')?.getAttribute('data-state') === 'ready'`)) === true);

  // IA-results: the tool results in the model's last request.
  const wants: Array<[string, string]> = [['industry_plan_summary', '"steps"'], ['industry_explain_job', '"perRun"'], ['industry_propose', '"posted"'], ['industry_run_assist', '"count"']];
  const texts = toolTexts();
  const got = wants.filter(([, key]) => texts.some(t => t.includes(key))).length;
  console.log(`INDUSTRY_AI tools=${wants.length} results=${got} toolMessages=${texts.length} requests=${chats().length}`);
  if (got !== wants.length) return fail('IA-results', `${got} of ${wants.length} tool results reached the model`);

  // IA-privacy: no marker in any request, and the ask is there (control).
  const leaks = markerLeaks(fake.requests);
  console.log(`INDUSTRY_AI recorder requests=${fake.requests.length} leaks=${leaks.length}`);
  if (leaks.length > 0) return fail('IA-privacy', leaks.slice(0, 5).join('; '));
  if (!JSON.stringify(fake.requests).includes('sentinel ask 5b27')) return fail('IA-privacy', 'the recorder does not hold the ask: the scan proves nothing');

  // IA-flip: the Assist pane shows the AI flip, chip "AI Chat".
  await clickIn(IND_ID, '[data-t="view-tab"][data-id="assist"]');
  await waitFor('the AI flip in the Assist pane', 20_000, async () => has('[data-t="proposal"][data-kind="flip"]'));
  const chip = await ind<string | null>(`document.querySelector('[data-t="proposal"][data-kind="flip"] [data-t="proposal-source"]')?.textContent?.trim() ?? null`);
  const accept = await has('[data-t="proposal"][data-kind="flip"] [data-t="proposal-accept"]');
  console.log(`INDUSTRY_AI flip=shown chip=${chip === 'AI Chat' ? 'ok' : 'wrong'} accept=${accept ? 'present' : 'missing'}`);
  if (chip !== 'AI Chat') return fail('IA-flip', 'the chip does not read AI Chat');
  if (!accept) return fail('IA-flip', 'no Accept button on the flip');

  // IA-not-applied: nothing on disk changed yet.
  await sleep(1500);
  const before = readStorage();
  const revKeys = revKeysOf(before);
  const assistBefore = revKeys.some(k => /"decidedBy"\s*:\s*"assist"/.test(JSON.stringify(before[k])));
  console.log(`INDUSTRY_AI before-accept revisions=${revKeys.length} assistDecisions=${assistBefore ? 'some' : 'none'}`);
  if (revKeys.length !== revsAtStart || assistBefore) return fail('IA-not-applied', 'the flip changed the project before Accept');

  // IA-accept: a real click on Accept; the new head revision reads decidedBy 'assist'.
  await clickWhen('the Accept button', '[data-t="proposal"][data-kind="flip"] [data-t="proposal-accept"]');
  await waitFor('a new revision on disk', 30_000, async () => revKeysOf(readStorage()).length > revsAtStart);
  const after = readStorage();
  const newKey = `proj:${projectId}:rev:${revsAtStart + 1}`;
  const decided = /"decidedBy"\s*:\s*"assist"/.test(JSON.stringify(after[newKey]));
  console.log(`INDUSTRY_AI after-accept revisions=${revKeysOf(after).length} decidedBy=${decided ? 'assist' : 'other'}`);
  if (!decided) return fail('IA-accept', "the new head revision holds no decidedBy 'assist'");

  // IA-leak-control: the scan must fail a recorded request that carries a marker.
  const planted = [...fake.requests, { method: 'POST', path: '/api/chat', headers: {}, body: { messages: [{ role: 'tool', content: `x ${MARKERS.blueprint} y` }] } }];
  const control = markerLeaks(planted);
  console.log(`INDUSTRY_AI leak-control leaks=${control.length}`);
  if (control.length === 0) return fail('IA-leak-control', 'a planted marker was not found: the scan is blind');

  await rig.close();
  console.log('INDUSTRY_AI done');
  done(true);
}
