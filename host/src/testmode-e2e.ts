// --test=e2e-esi --phase=first|restart (test builds only): the product end to end against the fake EVE SSO and ESI
// (tools/fake-sso/server.mjs). cynod is the real test sidecar: the testhooks overrides point it at the fake's metadata and ESI
// and its vault at a secrets file. The vault service, the rounds, the grants and the plugin API are the product's; the browser is
// the `openExternal` stub, which takes the canonical authorize URL (it has passed the host's check), swaps the fake's origin
// in and follows its redirect to cynod's loopback callback, as a browser would.
// test.sh starts the fake once and runs both phases on one profile and one cynod data dir: `restart` is a new app and a new cynod on
// the disk `first` left behind (the persistent ESI cache). The fixture plugin dev.evecyno.test.esi is driven from its page.
// Nothing here prints a token, a pilot's name or a character id (the name guard watches the console).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { app } from 'electron';
import esiScopes from './schemas/esi-scopes.json';
import type { Cynod } from './cynod';
import { ScriptedPrompter } from './grants';
import { installNameGuard } from './nameguard';
import { sharedPlugin } from './paths';
import type { EsiGet } from './presence';
import type { StartProduct } from './testmode-tray';
import { done } from './testmodes';
import type { RoundResult } from './vaultservice';

const PID = 'dev.evecyno.test.esi';
// The fake's two pilots (fixtures) and an id no vault holds. The grant selects ONE and NOBODY: TWO is refused as outside the grant,
// NOBODY as unknown to the vault, two different refusals that must look the same to the plugin.
const ONE = 90000101, TWO = 90000102, NOBODY = 99999999;
const LOCATION = `/characters/${ONE}/location`, ONLINE = `/characters/${ONE}/online`;
const FAKE_LOCATION = { solar_system_id: 30000142 }; // what the fake answers for ONE's location (tools/fake-sso/README.md)
const SSO_PATHS = /^\/(\.well-known\/|v2\/|oauth\/)/;
type Counters = { requests: number; ok: number; notModified: number; ifNoneMatch: number; inFlightMax: number; closedEarly: number; failed: number };
type Stats = Record<string, Counters>;
type Outcome = { ok: boolean; status?: number; body?: unknown; code?: string; message?: string; at: number };
type Phase1 = { location: unknown; status: unknown; statusAt: number; endedAt: number };

// The ESI disk cache holds public answers only (cynod esicache.MemoryOnly): the files under <cynod data dir>/esi-cache, listed with their text, to look for a route in.
const cacheFiles = (dataDir: string | undefined): string[] => {
  const out: string[] = [];
  const walk = (d: string): void => { for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else out.push(fs.readFileSync(f, 'latin1')); } };
  if (dataDir) walk(path.join(dataDir, 'esi-cache'));
  return out;
};
const PUBLIC_EXPIRES = 20;   // s: the /status/ entry E2E-cache-fresh reads from the disk after the restart, and E2E-cache-revalidate finds stale after waiting it out

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
async function until(ms: number, f: () => boolean | Promise<boolean>): Promise<boolean> {
  for (let t = 0; t < ms; t += 50) { if (await f()) return true; await sleep(50); }
  return await f();
}
const J = JSON.stringify;
const zero: Counters = { requests: 0, ok: 0, notModified: 0, ifNoneMatch: 0, inFlightMax: 0, closedEarly: 0, failed: 0 };
const at = (s: Stats, p: string): Counters => ({ ...zero, ...s[p] });
// The ESI requests the fake saw (its SSO endpoints left out: a token refresh after a restart is allowed).
const esiRequests = (s: Stats): number => Object.entries(s).filter(([p]) => !SSO_PATHS.test(p)).reduce((n, [, c]) => n + c.requests, 0);

export async function runE2eEsiTest(start: StartProduct, cynod: Cynod): Promise<void> {
  const failed: string[] = [];
  const check = (name: string, ok: boolean, extra = ''): void => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ': ' + extra : ''}`); if (!ok) failed.push(name); };
  const leaks = installNameGuard();
  const phase = process.argv.find(a => a.startsWith('--phase='))?.slice('--phase='.length) ?? '';
  const timer = setTimeout(() => done(false, `timeout (phase ${phase})`), phase === 'first' ? 150_000 : 90_000);
  const finish = async (): Promise<void> => {
    clearTimeout(timer);
    // cynod ends first (it drains a token rotation, vault.Drain): the next phase's sidecar must find the files at rest.
    cynod.stop();
    await until(5_000, () => !cynod.running);
    const names = leaks();
    if (names.length > 0) failed.push(`name-guard (${names.length} line(s) named a fake pilot)`);
    done(failed.length === 0, failed.join(' | '));
  };
  if (phase !== 'first' && phase !== 'restart') { check('E2E-phase', false, 'want --phase=first or --phase=restart'); return finish(); }
  try {
    const meta = process.env.EVECYNO_TEST_SSO_METADATA_URL ?? '';
    if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(meta) || !process.env.EVECYNO_TEST_ESI_BASE_URL || !process.env.EVECYNO_TEST_SECRETS_FILE) {
      check('E2E-env', false, 'the fake SSO, ESI and secrets-file overrides are not set (test.sh sets them)');
      return finish();
    }
    const fake = new URL(meta).origin;
    const control = async (body: object): Promise<void> => {
      const r = await fetch(`${fake}/__control`, { method: 'POST', body: J(body) });
      if (!r.ok) throw new Error(`the fake refused a control (${r.status})`);
    };
    const stats = async (): Promise<Stats> => (await fetch(`${fake}/__stats`)).json() as Promise<Stats>;
    const callbackOrigin = `http://localhost:${process.env.EVECYNO_CALLBACK_PORT ?? ''}`;
    const browser: string[] = []; // what went wrong in the stub browser: error names and statuses only, never a URL (it holds the code)
    const openExternal = async (u: string): Promise<void> => {
      const url = new URL(u);
      if (url.origin !== 'https://login.eveonline.com') return; // nothing else is opened in this run
      void (async () => {
        const a = await fetch(new URL(url.pathname + url.search, fake), { redirect: 'manual' });
        const loc = a.headers.get('location');
        if (a.status !== 302 || loc === null) throw new Error(`authorize answered ${a.status}`);
        const cb = new URL(loc);
        if (cb.origin !== callbackOrigin || cb.pathname !== '/callback') throw new Error('the redirect is not the loopback callback');
        await (await fetch(cb)).text(); // cynod's callback page: the round ends here
      })().catch(e => browser.push(String((e as Error)?.message ?? 'error').slice(0, 60)));
    };
    // The plugin lives under the profile, so both phases load it from the same directory.
    const pluginRoot = path.join(app.getPath('userData'), 'e2e-plugins');
    if (phase === 'first') {
      fs.rmSync(pluginRoot, { recursive: true, force: true });
      fs.cpSync(sharedPlugin(PID), path.join(pluginRoot, PID), { recursive: true });
    }
    const esiGet: EsiGet = async () => ({ status: 404, body: null }); // the host's own presence calls stay off the fake ESI
    const h = await start({ hidden: true, dirs: [pluginRoot], prompter: new ScriptedPrompter([{ decision: 'allow', selected: [ONE, NOBODY] }]), openExternal, esiGet });
    const results: RoundResult[] = [];
    h.vault.onRound(r => results.push(r));
    const ready = await until(20_000, () => h.host.isReady(PID) && h.vault.state().available);
    check('E2E-start', ready, `plugin ready ${h.host.isReady(PID)}, vault ${h.vault.state().reason ?? 'available'}`);
    if (!ready) return finish();
    const t0 = { v: Date.now() };
    // One plugin call from its page; a rejection comes back as its code and message.
    const get = (characterId: number, p: string): Promise<Outcome> => (h.host.evalIn(PID, `(async () => {
      try { const r = await eveCyno.esi.get({ characterId: ${characterId}, path: ${J(p)} }); return { ok: true, status: r.status, body: r.body }; }
      catch (e) { return { ok: false, code: e && e.code, message: e && e.message }; } })()`) as Promise<Omit<Outcome, 'at'>>).then(o => ({ ...o, at: Date.now() - t0.v }));
    const addRound = async (pilot: number): Promise<RoundResult> => {
      await control({ next: pilot });
      const round = await h.vault.startAddRound();
      if (round.code) return { roundId: round.roundId, code: round.code };
      await until(30_000, () => results.some(r => r.roundId === round.roundId));
      return results.find(r => r.roundId === round.roundId) ?? { roundId: round.roundId, code: 'no result' };
    };
    const phaseFile = path.join(app.getPath('userData'), 'e2e-esi-phase1.json');

    if (phase === 'first') {
      // E2E-add-one: a round returns pilot ONE, and the vault holds it with the bundle's scopes.
      const r1 = await addRound(ONE);
      const list = await cynod.call<{ id: number; scopes: string[] }[]>('vault.list');
      const one = list.find(c => c.id === ONE);
      const want = [...esiScopes.standard].sort();
      check('E2E-add-one', !r1.code && r1.characterId === ONE && one !== undefined && J([...one.scopes].sort()) === J(want),
        `code ${r1.code ?? 'none'}, the pilot ${r1.characterId === ONE ? 'is' : 'is not'} the one asked for, ${one ? one.scopes.length : 0} scopes of ${want.length}, browser ${browser.join() || 'ok'}`);
      // E2E-selected-only: of two pilots only ONE is granted; TWO's route (outside the grant) and NOBODY's (granted, in no vault) fail
      // alike, and neither reaches ESI.
      const r2 = await addRound(TWO);
      const ids = await h.host.evalIn(PID, 'eveCyno.characters.list().then(l => l.map(c => c.id))') as number[];
      const before = await stats();
      const two = await get(TWO, `/characters/${TWO}/online`), nobody = await get(NOBODY, `/characters/${NOBODY}/online`);
      check('E2E-selected-only', !r2.code && r2.characterId === TWO && J(ids) === J([ONE]) && !two.ok && two.code === 'not_found' &&
        J({ c: two.code, m: two.message }) === J({ c: nobody.code, m: nobody.message }) && esiRequests(await stats()) === esiRequests(before),
        `second round ${r2.code ?? 'ok'}, the plugin sees ${ids.length} character(s), ${two.code ?? 'resolved'} vs ${nobody.code ?? 'resolved'}`);
      // E2E-scope-refused: a route whose scope the manifest does not list is refused before any request.
      const wallet = await get(ONE, `/characters/${ONE}/wallet`);
      check('E2E-scope-refused', !wallet.ok && wallet.code === 'not_permitted' && at(await stats(), `/characters/${ONE}/wallet/`).requests === 0,
        `${wallet.ok ? 'resolved' : wallet.code}`);
      // E2E-timeout: ESI holds /status/ for 40 s. Four calls take the plugin's four slots and end at cynod's 25 s deadline; a fifth
      // waits for a slot and is served after them. The four are one upstream request: the client shares identical calls (dedupe), so
      // the fake sees one request, closed early once all four callers left: the cancel reached HTTP. (Deviation from the plan's
      // "inFlightMax 4 and closedEarly 4": four identical calls cannot be four requests.) The fifth's route answers
      // 300 ms late: a slot is free a moment before the call that held it has its answer written, and the fifth must not win that race.
      await control({ delay: [{ path: '/status/', ms: 40_000 }, { path: `${ONLINE}/`, ms: 300 }] });
      t0.v = Date.now();
      const four = [1, 2, 3, 4].map(() => get(ONE, '/status'));
      await sleep(3000); // the fifth's own 25 s then ends about 3 s after the four's, well clear of its answer at about 25.3 s
      const fifth = get(ONE, ONLINE);
      const fr = await Promise.all(four), f5 = await fifth;
      const last = Math.max(...fr.map(o => o.at));
      const closed = await until(3_000, async () => at(await stats(), '/status/').closedEarly >= 1);
      const st = at(await stats(), '/status/');
      await control({ delay: null });
      check('E2E-timeout', fr.every(o => !o.ok && o.code === 'timeout') && last <= 27_000 && f5.ok && f5.status === 200 && f5.at > last && f5.at <= 29_000 &&
        closed && st.inFlightMax === 1 && st.closedEarly === 1,
        `four: ${fr.map(o => o.code ?? o.status).join(',')} by ${last} ms; fifth: ${f5.ok ? f5.status : f5.code} at ${f5.at} ms; /status/ inFlightMax ${st.inFlightMax}, closedEarly ${st.closedEarly}`);
      // The fake's failure and move controls. Expires 0 so every call reaches the fake; the location entry is put back to its first answer before E2E-esi-ok.
      await control({ expiresIn: 0 });
      const LOC_ONE = `/characters/${ONE}/location/`;
      await control({ move: { id: ONE, system: 30000144 } });
      const moved = await get(ONE, LOCATION);
      await control({ move: { id: ONE, system: FAKE_LOCATION.solar_system_id } });
      const badMove = await fetch(`${fake}/__control`, { method: 'POST', body: J({ move: { id: 1, system: 30000144 } }) });
      check('E2E-fake-move', moved.ok && J(moved.body) === J({ solar_system_id: 30000144 }) && badMove.status === 400, moved.ok ? J(moved.body) : moved.code);
      // After an injected failure the host may hold the route for a moment (its own backoff): ask until it answers 200 instead of sleeping a fixed time.
      const untilOk = async (ms: number) => { const end = Date.now() + ms; let o = await get(ONE, LOCATION); while (!(o.ok && o.status === 200) && Date.now() < end) { await sleep(250); o = await get(ONE, LOCATION); } return o; };
      const failedShapes: string[] = [];
      for (const status of [401, 403, 429, 503]) {
        await control({ fail: { path: LOC_ONE, status, times: 1 } });
        const o = await get(ONE, LOCATION);
        failedShapes.push(`${status} -> ${o.ok ? o.status : o.code}`);
        const back = await untilOk(8_000);
        if (!(back.ok && back.status === 200)) failedShapes.push(`no 200 within 8 s after the ${status}`);   // the shape check below fails here, not in a later step
      }
      await control({ fail: null });
      // What esi.get makes of them: 401, 403 and 503 reach the plugin as that status; a 429 is waited out by the host (Retry-After 1) and the plugin gets the retried 200.
      check('E2E-fake-fail-status', failedShapes.join(';') === '401 -> 401;403 -> 403;429 -> 200;503 -> 503' && at(await stats(), LOC_ONE).failed === 4, failedShapes.join('; '));
      await control({ fail: { path: LOC_ONE, status: 500, times: 1 } });
      const f1 = await get(ONE, LOCATION);
      const f2 = await untilOk(15_000);
      await control({ fail: null });
      check('E2E-fake-fail-times', f1.ok && f1.status === 500 && f2.ok && f2.status === 200 && at(await stats(), LOC_ONE).failed === 5, `${f1.ok ? f1.status : f1.code} then ${f2.ok ? f2.status : f2.code}`);
      await control({ expiresIn: 60 });
      // E2E-esi-ok, and the location answer (memory-only, fetched again after the restart): Expires 60 s.
      await control({ expiresIn: 60 });
      const loc = await get(ONE, LOCATION);
      check('E2E-esi-ok', loc.ok && loc.status === 200 && J(loc.body) === J(FAKE_LOCATION), `${loc.ok ? loc.status : loc.code}`);
      // The public /status/ entry, the one answer the disk keeps (a character route stays in memory, privacy rule 2026-11-10). E2E-cache-fresh reads it
      // after the restart while it is fresh; E2E-cache-revalidate waits it out and finds it stale.
      await control({ expiresIn: PUBLIC_EXPIRES });
      const status = await get(ONE, '/status');
      await control({ expiresIn: 60 });
      const seeded = status.ok && status.status === 200 && at(await stats(), '/status/').ok === 1;
      check('E2E-seed-revalidate', seeded, `${status.ok ? status.status : status.code}`);
      // The scoped location answer is in memory only: no cache file names the character's routes, the public one has its file.
      const files1 = cacheFiles(cynod.dataDir);
      check('E2E-disk-public-only', files1.some(f => f.includes('/status')) && !files1.some(f => f.includes(`/characters/${ONE}`)),
        `${files1.length} cache file(s); status ${files1.some(f => f.includes('/status'))}; character route ${files1.some(f => f.includes(`/characters/${ONE}`))}`);
      fs.writeFileSync(phaseFile, J({ location: loc.body, status: status.body, statusAt: Date.now(), endedAt: Date.now() } satisfies Phase1));
    } else {
      let p1: Phase1 | undefined;
      try { p1 = JSON.parse(fs.readFileSync(phaseFile, 'utf8')) as Phase1; } catch { /* checked below */ }
      if (!p1) { check('E2E-phase1', false, 'no phase-1 record: run --phase=first first, on the same profile'); return finish(); }
      // E2E-cache-fresh: the public /status/ entry (Expires 20 s, stored in the first run) comes from the disk: no ESI request. Not the character's
      // location: an authenticated answer is memory-only, so after a restart it is fetched again (E2E-cache-scoped-refetch).
      const age = Date.now() - p1.statusAt;
      const before = await stats();
      const st1 = await get(ONE, '/status');
      const after = await stats();
      check('E2E-cache-fresh', age < (PUBLIC_EXPIRES - 3) * 1000 && st1.ok && st1.status === 200 && J(st1.body) === J(p1.status) && esiRequests(after) === esiRequests(before),
        `phase 1 stored it ${age} ms ago; ${st1.ok ? st1.status : st1.code}; ${esiRequests(after) - esiRequests(before)} new ESI request(s)`);
      // E2E-cache-scoped-refetch: the location answer of the first run is not on the disk. The restart asks the ESI again (the token step is SSO, not counted),
      // gets the same body, and still no cache file names the character's routes.
      const bl = await stats();
      const loc = await get(ONE, LOCATION);
      const al = await stats();
      const files2 = cacheFiles(cynod.dataDir);
      check('E2E-cache-scoped-refetch', loc.ok && loc.status === 200 && J(loc.body) === J(p1.location) && esiRequests(al) - esiRequests(bl) === 1 &&
        at(al, `${LOCATION}/`).requests - at(bl, `${LOCATION}/`).requests === 1 && !files2.some(f => f.includes(`/characters/${ONE}`)),
        `${loc.ok ? loc.status : loc.code}; ${esiRequests(al) - esiRequests(bl)} new ESI request(s); ${files2.length} cache file(s), character route on disk ${files2.some(f => f.includes(`/characters/${ONE}`))}`);
      // E2E-cache-revalidate: the /status/ entry is stale once its 20 s are over: one If-None-Match, a 304, and the plugin gets 200 with the
      // phase-1 body.
      await until((PUBLIC_EXPIRES + 5) * 1000, () => Date.now() - p1!.statusAt > PUBLIC_EXPIRES * 1000 + 500);
      const b2 = at(await stats(), '/status/');
      const status = await get(ONE, '/status');
      const a2 = at(await stats(), '/status/');
      check('E2E-cache-revalidate', status.ok && status.status === 200 && J(status.body) === J(p1.status) &&
        a2.ifNoneMatch - b2.ifNoneMatch === 1 && a2.notModified - b2.notModified === 1 && a2.ok === b2.ok && a2.requests - b2.requests === 1,
        `${status.ok ? status.status : status.code}; If-None-Match +${a2.ifNoneMatch - b2.ifNoneMatch}, 304 +${a2.notModified - b2.notModified}, 200 +${a2.ok - b2.ok}`);
      // E2E-remove-clears: vault.remove drops the pilot's cached answers (memory and disk): after a new add round the route sends a
      // request without If-None-Match (the fresh entry would otherwise have been served with no request at all).
      await h.vault.remove(ONE);
      const r = await addRound(ONE);
      const b3 = at(await stats(), `${LOCATION}/`);
      const again = await get(ONE, LOCATION);
      const a3 = at(await stats(), `${LOCATION}/`);
      check('E2E-remove-clears', !r.code && r.characterId === ONE && again.ok && again.status === 200 && a3.requests - b3.requests === 1 &&
        a3.ifNoneMatch === b3.ifNoneMatch && a3.ok - b3.ok === 1,
        `round ${r.code ?? 'ok'}; ${again.ok ? again.status : again.code}; requests +${a3.requests - b3.requests}, If-None-Match +${a3.ifNoneMatch - b3.ifNoneMatch}, browser ${browser.join() || 'ok'}`);
    }
    check('E2E-browser', browser.length === 0, browser.join(', '));
  } catch (e) {
    check('E2E-run', false, String((e as Error)?.message ?? e).slice(0, 120));
  }
  return finish();
}
