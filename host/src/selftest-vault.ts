// Node-only self-test of VaultService (bundles, coverage, add rounds, the re-auth queue): node dist/selftest-vault.js
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import esiScopes from './schemas/esi-scopes.json';
import { FakeCynod } from './hostapi/fakecynod';
import { EventEmitter } from 'node:events';
import { VaultService, grantsForVault, vaultGrants, plannedScopes, NO_PROGRESS_CODES } from './vaultservice';
import { GrantStore, ensureGrant } from './grants';
import { parseManifest } from './manifest';
import { GroupsStore, pruneOnVaultChange } from './groups';
import { Dispatcher } from './hostapi/registry';
import type { CallCtx } from './hostapi/registry';
import { registerCoreMethods } from './hostapi/methods';
import { noServices } from './hostapi/fakecynod';
import { Contributions } from './contributions';
import { emptyGranted, firstRunGrants, requested, withItems } from './grants';
import { optionalOf, perCharacterGroupOf } from './optional';
import type { Granted } from './grants';
import type { ManifestV1 } from './manifest';
import type { Round, RoundResult } from './vaultservice';
import { waitVaultUsable } from './vaultwait';
import { installNameGuard } from './nameguard';
import { selftest } from './selfcheck';

const nameLeaks = installNameGuard();

const suite = selftest('vault');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

const JOBS = 'esi-industry.read_character_jobs.v1';
const ASSETS = 'esi-assets.read_assets.v1';
const std = esiScopes.standard as string[];
const EXTRA = (esiScopes.allRead as string[]).find(x => !std.includes(x))!;
/** The three write scopes of the registration (cynod/tools/genroutes writeScopes): in the 'everything' bundle only. */
const WRITES = ['esi-ui.write_waypoint.v1', 'esi-ui.open_window.v1', 'esi-fittings.write_fittings.v1'];
const same = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
const sub = (a: string[], b: string[]) => a.every(x => b.includes(x));
const char = (id: number, name: string, scopes: string[]) => ({ id, name, scopes, addedAt: '2026-01-01T00:00:00Z', refreshedAt: '2026-02-03T04:05:06Z' });
type Grant = { pluginId: string; characters: 'none' | 'selected' | 'all'; selected: number[]; esi: string[] };
const tick = () => new Promise<void>(r => setImmediate(r));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaultsvc-'));
let n = 0;
const fresh = () => {
  const file = path.join(dir, `case${++n}`, 'vault-queue.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return file;
};
const build = (o: { fake?: FakeCynod; grants?: Grant[]; file?: string; open?: (u: string) => Promise<void>; planned?: () => string[] } = {}) => {
  const fake = o.fake ?? new FakeCynod();
  const opened: string[] = [];
  const grants = { list: o.grants ?? [] as Grant[] };
  const rounds: RoundResult[] = [];
  const pend: boolean[] = [];
  const clock = { t: 1000, onSleep: (_t: number) => {} };
  const svc = new VaultService({
    call: (m, p) => fake.call(m, p), clientId: 'cid', port: 47811, file: o.file ?? fresh(), now: () => clock.t,
    sleep: async ms => { clock.t += ms; clock.onSleep(clock.t); },
    open: o.open ?? (async u => { opened.push(u); }), grants: () => grants.list,
    ...(o.planned ? { planned: o.planned } : {}),
  });
  svc.onRound(r => rounds.push(r));
  svc.onPending(p => pend.push(p));
  return { fake, svc, opened, grants, rounds, pend, clock };
};
const scopesOfBegin = (fake: FakeCynod, i = 0): string[] =>
  (fake.calls.filter(c => c.method === 'vault.beginAdd')[i].params as { scopes: string[] }).scopes;

async function main() {
  // VS-grants-registered-only: a grant record of a plugin that is not registered adds no scopes
  {
    const recs = [
      { pluginId: 'p1', granted: { characters: 'all' as const, selected: [], esi: [JOBS] } },
      { pluginId: 'gone', granted: { characters: 'all' as const, selected: [], esi: [EXTRA] } },
    ];
    const a = build({ grants: vaultGrants(recs, id => id === 'p1') });
    await a.svc.init();
    await a.svc.setBundle('allRead').catch(() => {});
    await a.svc.setBundle('standard');
    await a.svc.startAddRound();
    const s = scopesOfBegin(a.fake);
    check('VS-grants-registered-only', s.includes(JOBS) && !s.includes(EXTRA) && vaultGrants(recs, () => false).length === 0, String(s.length));
    a.fake.finishWait('a1', { code: 'skipped' }); await tick();
  }
  // VS-planned-scopes: scopes planned by the first-run wizard join the add round only; the queue's needs stay as they were
  {
    const plan = { list: [JOBS, 'nope'] };
    const a = build({ planned: () => plan.list });
    await a.svc.init();
    check('VS-planned-add-ids', a.svc.addScopeIds().includes(JOBS) && !a.svc.addScopeIds().includes('nope'), String(a.svc.addScopeIds().length));
    await a.svc.startAddRound();
    const s = scopesOfBegin(a.fake);
    check('VS-planned-begin-scopes', s.includes(JOBS) && !s.includes('nope') && new Set(s).size === s.length, String(s.length));
    a.fake.finishWait('a1', { code: 'skipped' }); await tick();
    a.fake.vaultFull = [{ id: 7, name: 'P', scopes: std, addedAt: '2026-01-01T00:00:00Z', refreshedAt: '2026-01-01T00:00:00Z' }];
    await a.svc.init();
    const r = await a.svc.ensureScopes();
    check('VS-planned-needed-unchanged', a.svc.characters().every(c => c.missing.length === 0) && r.added === 0 && a.svc.queue().length === 0, JSON.stringify(a.svc.characters().map(c => c.missing)));
    plan.list = [];
    check('VS-planned-empty-reverts', !a.svc.addScopeIds().includes(JOBS));
    check('VS-planned-pure', JSON.stringify(plannedScopes([{ characters: 'none', esi: [EXTRA] }, { characters: 'all', esi: [JOBS] }, { characters: 'selected', esi: [ASSETS] }])) === JSON.stringify([JOBS, ASSETS]));
    // Optional permissions: the first sign-in asks the required scopes only; an optional scope the user allowed later is in the grant, so it
    // reaches the re-authorisation queue (vaultGrants) like any granted scope. Through firstRunGrants, the function main.ts plans the first sign-in with
    // (its `planned`), so a plan that took the optional items in fails here, not only a change of requested().
    const om = { id: 'dev.test.opt', version: '1.0.0', permissions: { characters: 'all', esi: [JOBS], optional: { esi: [ASSETS] } } } as unknown as ManifestV1;
    const allowedLater = withItems(requested(om), optionalOf(om));
    const firstRun = (eligible: boolean) => plannedScopes(firstRunGrants([om.id, 'dev.test.gone'], { eligible: () => eligible, manifestOf: id => (id === om.id ? om : undefined), builtIn: () => false }));
    check('VS-planned-optional: the first sign-in plans the required scopes only; an allowed optional scope reaches re-authorisation',
      JSON.stringify(firstRun(true)) === JSON.stringify([JOBS]) && JSON.stringify(firstRun(false)) === '[]'
        && JSON.stringify(vaultGrants([{ pluginId: 'p1', granted: allowedLater }], () => true)[0]?.esi) === JSON.stringify([JOBS, ASSETS]),
      JSON.stringify([firstRun(true), firstRun(false), allowedLater.esi]));
  }
  // VS-bundle-scopes
  {
    const a = build({ grants: [{ pluginId: 'p1', characters: 'all', selected: [], esi: [ASSETS, JOBS] }, { pluginId: 'p2', characters: 'selected', selected: [5], esi: [EXTRA] }] });
    await a.svc.init();
    check('VS-bundle-default', a.svc.bundle() === 'standard');
    await a.svc.startAddRound();
    const s1 = scopesOfBegin(a.fake);
    check('VS-bundle-scopes-standard', sub(std, s1) && s1.includes(JOBS) && !s1.includes(EXTRA) && new Set(s1).size === s1.length, String(s1.length));
    a.fake.finishWait('a1', { code: 'skipped' }); await tick();
    await a.svc.setBundle('allRead');
    await a.svc.startAddRound();
    const s2 = scopesOfBegin(a.fake, 1);
    const all = esiScopes.allRead as string[];
    check('VS-bundle-scopes-allread', sub(all, s2) && s2.includes(JOBS) && s2.length <= all.length + 1 && !s2.includes('nope'), String(s2.length));
    check('VS-bundle-allread-no-write', !WRITES.some(w => s2.includes(w)));
    a.fake.finishWait('a2', { code: 'skipped' }); await tick();
    // The third bundle asks every registered scope, the three write scopes included, and nothing else
    await a.svc.setBundle('everything');
    check('VS-bundle-everything', a.svc.bundle() === 'everything', a.svc.bundle());
    await a.svc.startAddRound();
    const s3 = scopesOfBegin(a.fake, 2);
    const reg = esiScopes.registered as string[];
    check('VS-bundle-scopes-everything', same(s3, reg) && WRITES.every(w => s3.includes(w)) && sub(all, s3) && new Set(s3).size === s3.length, String(s3.length));
    check('VS-bundle-everything-add-ids', same(a.svc.addScopeIds(), reg), String(a.svc.addScopeIds().length));
    a.fake.finishWait('a3', { code: 'skipped' }); await tick();
    // an unknown name changes nothing
    await a.svc.setBundle('all' as never);
    check('VS-bundle-unknown-ignored', a.svc.bundle() === 'everything', a.svc.bundle());
  }

  // VS-bundle-persist (settings file next to the queue, corrupt -> default)
  {
    const file = fresh();
    const a = build({ file }); await a.svc.setBundle('allRead');
    const b = build({ file }); await b.svc.init();
    check('VS-bundle-persist', b.svc.bundle() === 'allRead');
    fs.writeFileSync(path.join(path.dirname(file), 'vault-settings.json'), '{not json');
    const c = build({ file }); await c.svc.init();
    check('VS-bundle-corrupt-default', c.svc.bundle() === 'standard');
    // a settings file that cannot be written: the choice holds for the session and the caller is told
    const file2 = fresh();
    const d = build({ file: file2 });
    fs.mkdirSync(path.join(path.dirname(file2), 'vault-settings.json')); // after the read at init: the write then fails (a directory is in the way)
    const err = await d.svc.setBundle('allRead').then(() => 'none', e => String((e as { code?: unknown }).code));
    check('VS-bundle-save-failed-reported', err === 'internal' && d.svc.bundle() === 'allRead', err);
    // the third bundle persists like the others; an unknown name in the file reads as the default
    const file3 = fresh();
    const e = build({ file: file3 }); await e.svc.setBundle('everything');
    const f = build({ file: file3 }); await f.svc.init();
    check('VS-bundle-persist-everything', f.svc.bundle() === 'everything' && JSON.parse(fs.readFileSync(path.join(path.dirname(file3), 'vault-settings.json'), 'utf8')).bundle === 'everything', f.svc.bundle());
    fs.writeFileSync(path.join(path.dirname(file3), 'vault-settings.json'), JSON.stringify({ bundle: 'all' }));
    const g = build({ file: file3 }); await g.svc.init();
    check('VS-bundle-unknown-file-default', g.svc.bundle() === 'standard', g.svc.bundle());
  }

  // VS-coverage
  {
    const fake = new FakeCynod();
    fake.vaultFull = [char(11, 'Pilot One', std), char(12, 'Ąśka Test', std)];
    const a = build({ fake, grants: [{ pluginId: 'p1', characters: 'selected', selected: [11], esi: [JOBS] }] });
    await a.svc.init();
    const cs = a.svc.characters();
    check('VS-coverage-missing', same(cs.find(c => c.id === 11)!.missing, [JOBS]) && cs.find(c => c.id === 12)!.missing.length === 0);
    await a.svc.ensureScopes();
    check('VS-coverage-enqueued', a.svc.queue().length === 1 && a.svc.queue()[0].characterId === 11 && a.svc.queue()[0].state === 'pending');
    await a.svc.ensureScopes();
    check('VS-coverage-no-duplicate', a.svc.queue().length === 1);
  }

  // VS-invalid-grant-queued: a marked character is queued with its current scopes although nothing is missing
  {
    const fake = new FakeCynod();
    fake.vaultFull = [{ ...char(11, 'Pilot One', std), needsReauth: true } as ReturnType<typeof char>, char(12, 'Ąśka Test', std)];
    const a = build({ fake });
    await a.svc.init(); await a.svc.ensureScopes();
    const q = a.svc.queue();
    check('VS-invalid-grant-queued', q.length === 1 && q[0].characterId === 11 && q[0].state === 'pending' && same(q[0].scopes, std) && a.svc.characters()[0].needsReauth === true &&
      a.svc.characters()[1].needsReauth === false && a.svc.characters()[0].missing.length === 0, JSON.stringify(q));
    const r = await a.svc.startNextReauth();
    const p = fake.calls.find(c => c.method === 'vault.beginAdd')!.params as { scopes: string[]; expect: number };
    check('VS-invalid-grant-round', r !== null && p.expect === 11 && sub(std, p.scopes));
    fake.vaultFull = [char(11, 'Pilot One', std), char(12, 'Ąśka Test', std)]; // the re-authorization stored a token: the mark is gone
    fake.finishWait('a1', { character: char(11, 'Pilot One', std) }); await tick(); await tick();
    check('VS-invalid-grant-cleared', a.svc.queue()[0].state === 'done' && a.svc.queue().length === 1 && a.svc.characters()[0].needsReauth === false, JSON.stringify(a.svc.queue()));
  }

  // VS-wait-bounded: vault.wait carries deadline - now + 300 s, and its expiry ends the round with internal
  {
    const fake = new FakeCynod();
    fake.beginAdd = () => ({ attemptId: 'w1', authorizeUrl: new URL('?response_type=code&client_id=cid&redirect_uri=' + encodeURIComponent('http://localhost:47811/callback') + '&code_challenge_method=S256&code_challenge=x&state=s', 'https://login.eveonline.com/v2/oauth/authorize').href, deadline: 1000 + 180_000 });
    const seen: (number | undefined)[] = [];
    const rounds: RoundResult[] = [];
    const svc = new VaultService({
      call: (m, p, t) => { if (m === 'vault.wait') { seen.push(t); return Promise.reject({ code: 'timeout', message: 'vault.wait timed out' }); } return fake.call(m, p); },
      clientId: 'cid', port: 47811, file: fresh(), now: () => 1000, open: async () => {}, grants: () => [],
    });
    svc.onRound(r => rounds.push(r));
    await svc.startAddRound(); await tick(); await tick();
    check('VS-wait-bounded', seen.length === 1 && seen[0] === 180_000 + 300_000 && rounds.length === 1 && rounds[0].code === 'internal', JSON.stringify([seen, rounds]));
    const r2 = await svc.startAddRound();
    check('VS-wait-expiry-releases', r2.code === undefined, String(r2.code));
  }

  // VS-restart-probing: cynod.started resets the state to probing and reads state and list again
  {
    const fake = new FakeCynod();
    fake.vaultFull = [char(11, 'Pilot One', std)];
    const events = new EventEmitter();
    const svc = new VaultService({ call: (m, p) => fake.call(m, p), clientId: 'cid', port: 47811, file: fresh(), now: () => 1000, open: async () => {}, grants: () => [], events });
    await svc.init();
    check('VS-restart-precondition', svc.state().available === true && svc.characters().length === 1);
    const seen: string[] = [];
    svc.onChange(s => seen.push(s.available ? 'available' : String(s.reason)));
    fake.vaultStatus = { available: false, reason: 'keychain_unavailable' };
    const listCalls = fake.calls.filter(c => c.method === 'vault.list').length;
    events.emit('cynod.started');
    check('VS-restart-probing', seen[0] === 'probing', seen.join());
    await tick(); await tick();
    check('VS-restart-reinit', svc.state().reason === 'keychain_unavailable' && fake.calls.filter(c => c.method === 'vault.list').length > listCalls && fake.calls.filter(c => c.method === 'vault.state').length >= 2, seen.join());
  }

  // VS-reauth-never-narrows + expect + scopes union
  {
    const fake = new FakeCynod();
    const held = [...std, EXTRA, 'esi-mail.send_mail.v1'];
    fake.vaultFull = [char(11, 'Pilot One', held)];
    const a = build({ fake, grants: [{ pluginId: 'p1', characters: 'selected', selected: [11], esi: [JOBS] }] });
    await a.svc.init(); await a.svc.ensureScopes();
    const r = await a.svc.startNextReauth();
    const p = fake.calls.find(c => c.method === 'vault.beginAdd')!.params as { scopes: string[]; expect: number };
    check('VS-reauth-never-narrows', r !== null && sub(held, p.scopes) && p.scopes.includes(JOBS) && p.expect === 11);
    check('VS-reauth-running', a.svc.queue()[0].state === 'running');
    fake.vaultFull = [char(11, 'Pilot One', [...held, JOBS])];
    fake.finishWait(r!.roundId, { character: char(11, 'Pilot One', [...held, JOBS]) }); await tick(); await tick();
    check('VS-reauth-done', a.svc.queue()[0].state === 'done' && a.svc.progress().done === 1 && a.svc.progress().total === 1 && a.pend.join() === 'true,false');
    check('VS-round-result', a.rounds.length === 1 && a.rounds[0].characterId === 11 && a.rounds[0].code === undefined);
  }

  // VS-reauth-wrong-character
  {
    const fake = new FakeCynod();
    fake.vaultFull = [char(11, 'Pilot One', std), char(12, 'Ąśka Test', std)];
    const a = build({ fake, grants: [{ pluginId: 'p1', characters: 'all', selected: [], esi: [JOBS] }] });
    await a.svc.init(); await a.svc.ensureScopes();
    const before = a.svc.progress();
    fake.waitResults.push({ code: 'wrong_character', character: char(12, 'Ąśka Test', std) });
    await a.svc.startNextReauth(); await tick(); await tick();
    const it = a.svc.queue().find(i => i.characterId === 11)!;
    check('VS-reauth-wrong-character', it.state === 'pending' && it.reason === 'wrong_character' && a.svc.progress().done === before.done && a.pend.join() === 'true,false');
  }

  // VS-reason mapping (timeout pending, access_denied skipped, beginAdd error pending)
  {
    const fake = new FakeCynod();
    fake.vaultFull = [char(11, 'Pilot One', std), char(12, 'Ąśka Test', std)];
    const a = build({ fake, grants: [{ pluginId: 'p1', characters: 'all', selected: [], esi: [JOBS] }] });
    await a.svc.init(); await a.svc.ensureScopes();
    fake.waitResults.push({ code: 'timeout' });
    await a.svc.startNextReauth(); await tick(); await tick();
    const i11 = () => a.svc.queue().find(i => i.characterId === 11)!;
    check('VS-reason-timeout', i11().state === 'pending' && i11().reason === 'timeout');
    fake.waitResults.push({ code: 'access_denied' });
    await a.svc.startNextReauth(); await tick(); await tick();
    check('VS-reason-access-denied', i11().state === 'skipped');
    fake.handlers['vault.beginAdd'] = () => { throw Object.assign(new Error('x'), { code: 'port_busy' }); };
    await a.svc.startNextReauth(); await tick(); await tick();
    const i12 = a.svc.queue().find(i => i.characterId === 12)!;
    check('VS-reason-port-busy', i12.state === 'pending' && i12.reason === 'port_busy' && a.rounds[a.rounds.length - 1].code === 'port_busy' && a.pend.slice(-2).join() === 'true,false');
  }

  // VS-queue-resume
  {
    const file = fresh();
    const fake = new FakeCynod();
    fake.vaultFull = [char(11, 'Pilot One', std)];
    const a = build({ fake, file, grants: [{ pluginId: 'p1', characters: 'all', selected: [], esi: [JOBS] }] });
    await a.svc.init(); await a.svc.ensureScopes();
    await a.svc.startNextReauth();
    check('VS-queue-resume-precondition', a.svc.queue()[0].state === 'running');
    const b = build({ fake, file }); await b.svc.init();
    check('VS-queue-resume', b.svc.queue().length === 1 && b.svc.queue()[0].state === 'pending' && b.svc.progress().total === 1);
    fs.writeFileSync(file, '[1,2');
    const c = build({ fake, file }); await c.svc.init();
    check('VS-queue-corrupt-empty', c.svc.queue().length === 0);
  }

  // VS-skip + retrySkipped
  {
    const fake = new FakeCynod();
    fake.vaultFull = [char(11, 'Pilot One', std)];
    const a = build({ fake, grants: [{ pluginId: 'p1', characters: 'all', selected: [], esi: [JOBS] }] });
    await a.svc.init(); await a.svc.ensureScopes();
    const r = (await a.svc.startNextReauth())!;
    await a.svc.skip(r.roundId);
    check('VS-skip-cancels', fake.calls.some(c => c.method === 'vault.cancel' && (c.params as { attemptId: string }).attemptId === r.roundId));
    await tick(); await tick();
    check('VS-skip', a.svc.queue()[0].state === 'skipped' && a.pend.join() === 'true,false');
    await a.svc.ensureScopes();
    check('VS-skip-not-requeued', a.svc.queue().length === 1 && a.svc.queue()[0].state === 'skipped');
    a.svc.retrySkipped();
    check('VS-retry-skipped', a.svc.queue()[0].state === 'pending' && a.svc.queue()[0].reason === undefined);
    await a.svc.startNextReauth().then(r => a.svc.skip(r!.roundId)); await tick(); await tick();
    check('VS-skipped-counts', a.svc.reauthCount() === 1);
    check('VS-begin-run-returns-skipped', a.svc.beginReauthRun().length === 1 && a.svc.queue()[0].state === 'pending');
    fake.vaultFull = [char(11, 'Pilot One', std.concat([JOBS]))];
    await a.svc.startNextReauth().then(r => a.svc.skip(r!.roundId)); await tick(); await tick();
    await a.svc.ensureScopes();
    check('VS-skipped-pruned-when-fixed', a.svc.queue().length === 0 && a.svc.reauthCount() === 0, a.svc.queue().map(i => i.state).join());
  }

  // VS-one-round
  {
    const fake = new FakeCynod();
    fake.vaultFull = [char(11, 'Pilot One', std), char(12, 'Ąśka Test', std)];
    const a = build({ fake, grants: [{ pluginId: 'p1', characters: 'all', selected: [], esi: [JOBS] }] });
    await a.svc.init(); await a.svc.ensureScopes();
    const first = a.svc.startNextReauth();
    let code = '';
    try { await a.svc.startNextReauth(); } catch (e) { code = (e as { code?: string }).code ?? ''; }
    let code2 = '';
    try { await a.svc.startAddRound(); } catch (e) { code2 = (e as { code?: string }).code ?? ''; }
    await first;
    check('VS-one-round', code === 'busy' && code2 === 'busy' && fake.calls.filter(c => c.method === 'vault.beginAdd').length === 1);
  }

  // VS-pending-signal (failed open too) + VS-url-checked
  {
    const a = build({ open: async () => { throw new Error('no browser'); } });
    await a.svc.init();
    await a.svc.startAddRound(); await tick(); await tick();
    check('VS-pending-signal-failed-open', a.pend.join() === 'true,false' && a.rounds[0].code === 'internal' && a.fake.calls.some(c => c.method === 'vault.cancel'));
    const bad = build();
    bad.fake.beginAdd = () => ({ attemptId: 'x1', authorizeUrl: 'https://evil.example/v2/oauth/authorize?client_id=cid', deadline: 1 });
    await bad.svc.init();
    await bad.svc.startAddRound(); await tick(); await tick();
    check('VS-url-checked', bad.opened.length === 0 && bad.rounds[0].code === 'internal' && bad.pend.join() === 'true,false' && bad.fake.waits().length === 0);
  }

  // VS-vault-unavailable: retry once, then end without opening
  {
    const a = build(); a.fake.vaultStatus = { available: false, reason: 'keychain_unavailable' }; a.fake.retryFixes = true;
    await a.svc.init();
    await a.svc.startAddRound();
    check('VS-retry-fixes', a.fake.calls.filter(c => c.method === 'vault.retry').length === 1 && a.opened.length === 1);
    a.fake.finishWait('a1', { code: 'skipped' }); await tick();
    const b = build(); b.fake.vaultStatus = { available: false, reason: 'keychain_unavailable' };
    await b.svc.init();
    await b.svc.startAddRound(); await tick(); await tick();
    check('VS-unavailable-ends', b.fake.calls.filter(c => c.method === 'vault.retry').length === 1 && b.opened.length === 0 && b.rounds[0].code === 'keychain_unavailable' &&
      !b.fake.calls.some(c => c.method === 'vault.beginAdd') && b.pend.join() === 'true,false');
  }

  // VS-suggestions
  {
    const fake = new FakeCynod();
    fake.handlers['logs.localCharacters'] = () => [{ characterId: 1, name: 'Pilot One', lastSeen: 'x', authorised: false }, { characterId: 2, name: 'Ąśka Test', lastSeen: 'x', authorised: true }];
    const a = build({ fake });
    await a.svc.init();
    check('VS-suggestions', (await a.svc.suggestions()).join() === 'Pilot One');
  }

  // VS-remove
  {
    const fake = new FakeCynod();
    fake.vaultFull = [char(11, 'Pilot One', std)];
    const a = build({ fake, grants: [{ pluginId: 'p1', characters: 'all', selected: [], esi: [JOBS] }] });
    await a.svc.init(); await a.svc.ensureScopes();
    await a.svc.remove(11);
    check('VS-remove', fake.calls.some(c => c.method === 'vault.remove' && (c.params as { characterId: number }).characterId === 11) && a.svc.queue().length === 0);
  }
  // A second click behind a slow remove reaches the vault after the character is gone, and the vault says unknown_character:
  // that is removed, not a failure (the queue entry and the list are cleaned up as for the first). Any other error still fails the call.
  {
    const fake = new FakeCynod();
    fake.vaultFull = [char(11, 'Pilot One', std)];
    const a = build({ fake, grants: [{ pluginId: 'p1', characters: 'all', selected: [], esi: [JOBS] }] });
    await a.svc.init(); await a.svc.ensureScopes();
    fake.handlers['vault.remove'] = () => { fake.vaultFull = []; throw Object.assign(new Error('character 11 is not in the vault'), { code: 'unknown_character' }); };
    let gone = 'ok';
    try { await a.svc.remove(11); } catch (e) { gone = String((e as { code?: unknown }).code); }
    fake.handlers['vault.remove'] = () => { throw Object.assign(new Error('locked'), { code: 'keychain_unavailable' }); };
    let other = 'ok';
    try { await a.svc.remove(11); } catch (e) { other = String((e as { code?: unknown }).code); }
    check('VS-remove-unknown-is-removed', gone === 'ok' && a.svc.queue().length === 0 && other === 'keychain_unavailable', `${gone} ${other} ${a.svc.queue().length}`);
  }


  // VS-queue-survives-probing (critical): a list that is empty because the keychain is locked must not prune the queue
  {
    const file = fresh();
    const items = [
      { id: 'q1', characterId: 11, scopes: [JOBS], state: 'done', updatedAt: 1 },
      { id: 'q2', characterId: 12, scopes: [JOBS], state: 'running', updatedAt: 1 },
      { id: 'q3', characterId: 13, scopes: [JOBS], state: 'skipped', updatedAt: 1 },
    ];
    fs.writeFileSync(file, JSON.stringify({ version: 1, items }));
    const fake = new FakeCynod();
    fake.vaultFull = [char(11, 'A', [...std, JOBS]), char(12, 'B', std), char(13, 'Pilot One', std)];
    fake.vaultStatus = { available: false, reason: 'probing' };
    const a = build({ fake, file, grants: [{ pluginId: 'p1', characters: 'all', selected: [], esi: [JOBS] }] });
    await a.svc.init(); await a.svc.ensureScopes();
    const states = () => a.svc.queue().map(i => `${i.id}:${i.state}`).join();
    const disk = () => JSON.stringify((JSON.parse(fs.readFileSync(file, 'utf8')) as { items: { id: string; state: string }[] }).items.map(i => `${i.id}:${i.state}`));
    check('VS-queue-survives-probing', states() === 'q1:done,q2:pending,q3:skipped' && disk() === JSON.stringify(['q1:done', 'q2:running', 'q3:skipped']), states());
    fake.vaultStatus = { available: true };
    await a.svc.ensureScopes();
    check('VS-queue-kept-when-available', states() === 'q1:done,q2:pending,q3:skipped' && a.svc.progress().done === 1 && a.svc.progress().total === 3, states());
  }

  // VS-early-failure-order: the caller gets the Round (with its code) before onRound; pending goes true then false
  {
    const a = build(); a.fake.vaultStatus = { available: false, reason: 'keychain_unavailable' };
    await a.svc.init();
    const order: string[] = [];
    a.svc.onRound(() => order.push('round'));
    const r = await a.svc.startAddRound();
    order.push('returned');
    await tick(); await tick();
    check('VS-early-failure-order', order.join() === 'returned,round' && r.code === 'keychain_unavailable' && a.pend.join() === 'true,false', order.join());
  }

  // VS-refreshed-at: cynod sends RFC 3339 strings
  {
    const fake = new FakeCynod(); fake.vaultFull = [char(11, 'Pilot One', std)];
    const a = build({ fake }); await a.svc.init();
    check('VS-refreshed-at', a.svc.characters()[0].refreshedAt === Date.parse('2026-02-03T04:05:06Z'), String(a.svc.characters()[0].refreshedAt));
  }

  // VS-sso-unavailable-not-gated: only the keychain gates; beginAdd retries the SSO discovery
  {
    const a = build(); a.fake.vaultStatus = { available: false, reason: 'sso_unavailable' };
    await a.svc.init();
    await a.svc.startAddRound();
    check('VS-sso-unavailable-not-gated', a.fake.calls.some(c => c.method === 'vault.beginAdd') && !a.fake.calls.some(c => c.method === 'vault.retry') && a.opened.length === 1);
    a.fake.finishWait('a1', { code: 'skipped' }); await tick();
  }

  // VS-setup-throw: a throwing grants() ends the round with internal and clears busy
  {
    const a = build({ grants: [] });
    await a.svc.init();
    const orig = a.grants.list; Object.defineProperty(a.grants, 'list', { get() { throw new Error('boom'); } });
    const r = await a.svc.startAddRound(); await tick(); await tick();
    Object.defineProperty(a.grants, 'list', { value: orig, configurable: true });
    check('VS-setup-throw', r.code === 'internal' && a.rounds[0].code === 'internal' && a.pend.join() === 'true,false');
    const r2 = await a.svc.startAddRound();
    check('VS-setup-throw-not-wedged', r2.code === undefined);
    a.fake.finishWait(r2.roundId, { code: 'skipped' }); await tick();
  }

  // VS-scopes-sorted and VS-unknown-reason-dropped
  {
    const file = fresh();
    fs.writeFileSync(file, JSON.stringify({ version: 1, items: [{ id: 'q1', characterId: 1, scopes: [], state: 'pending', reason: 'bogus', updatedAt: 1 }] }));
    const a = build({ file }); await a.svc.init();
    check('VS-unknown-reason-dropped', a.svc.queue()[0].reason === undefined);
    await a.svc.startAddRound();
    const sc = scopesOfBegin(a.fake);
    check('VS-scopes-sorted', sc.join() === [...sc].sort().join());
    a.fake.finishWait('a1', { code: 'skipped' }); await tick();
  }

  // VS-coverage-sso-down: the store is open while only the SSO is down
  {
    const fake = new FakeCynod(); fake.vaultFull = [char(11, 'Pilot One', std)];
    fake.vaultStatus = { available: false, reason: 'sso_unavailable' };
    const a = build({ fake, grants: [{ pluginId: 'p1', characters: 'all', selected: [], esi: [JOBS] }] });
    await a.svc.init(); await a.svc.ensureScopes();
    check('VS-coverage-sso-down', a.svc.queue().length === 1);
  }

  // VS-failed-list-keeps-queue: a vault.list that fails after a probing start must not prune against the stale empty list
  {
    const file = fresh();
    const items = [
      { id: 'q1', characterId: 11, scopes: [JOBS], state: 'done', updatedAt: 1 },
      { id: 'q2', characterId: 12, scopes: [JOBS], state: 'running', updatedAt: 1 },
      { id: 'q3', characterId: 13, scopes: [JOBS], state: 'skipped', updatedAt: 1 },
    ];
    fs.writeFileSync(file, JSON.stringify({ version: 1, items }));
    const fake = new FakeCynod();
    fake.vaultFull = [char(11, 'A', std), char(12, 'B', std), char(13, 'Pilot One', std)];
    fake.vaultStatus = { available: false, reason: 'probing' };
    const a = build({ fake, file, grants: [{ pluginId: 'p1', characters: 'all', selected: [], esi: [JOBS] }] });
    await a.svc.init();
    fake.vaultStatus = { available: true };
    fake.handlers['vault.list'] = () => { throw Object.assign(new Error('x'), { code: 'internal' }); };
    await a.svc.ensureScopes();
    const disk = (JSON.parse(fs.readFileSync(file, 'utf8')) as { items: { id: string; state: string }[] }).items.map(i => `${i.id}:${i.state}`).join();
    check('VS-failed-list-keeps-queue', a.svc.queue().map(i => `${i.id}:${i.state}`).join() === 'q1:done,q2:pending,q3:skipped' && disk === 'q1:done,q2:running,q3:skipped', disk);
  }

  // VS-early-failure-releases: the caller can start the next round at once
  {
    const a = build(); a.fake.vaultStatus = { available: false, reason: 'keychain_unavailable' };
    await a.svc.init();
    await a.svc.startAddRound();
    let code = '';
    try { await a.svc.startAddRound(); } catch (e) { code = (e as { code?: string }).code ?? ''; }
    await tick(); await tick();
    check('VS-early-failure-releases', code === '' && a.pend.join() === 'true,false,true,false', `${code} ${a.pend.join()}`);
  }

  // VS-listener-starts-next: pending stays true while a round started from an onRound listener is open
  {
    const a = build(); await a.svc.init();
    a.fake.waitResults.push({ code: 'timeout' });
    let started = false;
    a.svc.onRound(() => { if (!started) { started = true; void a.svc.startAddRound(); } });
    await a.svc.startAddRound(); await tick(); await tick(); await tick();
    check('VS-listener-starts-next', a.pend[a.pend.length - 1] === true && a.fake.waits().length === 1, a.pend.join());
    a.fake.finishWait(a.fake.waits()[0], { code: 'skipped' }); await tick(); await tick();
  }

  // VS-retry-to-sso-goes-on: vault.retry turns keychain_unavailable into sso_unavailable -> beginAdd
  {
    const a = build(); a.fake.vaultStatus = { available: false, reason: 'keychain_unavailable' };
    a.fake.handlers['vault.retry'] = () => { a.fake.vaultStatus = { available: false, reason: 'sso_unavailable' }; return true; };
    await a.svc.init();
    const r = await a.svc.startAddRound();
    check('VS-retry-to-sso-goes-on', r.code === undefined && a.fake.calls.some(c => c.method === 'vault.beginAdd'));
    a.fake.finishWait(r.roundId, { code: 'skipped' }); await tick();
  }

  // VS-bad-begin-answer: a beginAdd answer that is not an object ends the round with internal; the service stays usable
  {
    const a = build(); await a.svc.init();
    a.fake.handlers['vault.beginAdd'] = () => null;
    const r = await a.svc.startAddRound(); await tick(); await tick();
    delete a.fake.handlers['vault.beginAdd'];
    const r2 = await a.svc.startAddRound();
    check('VS-bad-begin-answer', r.code === 'internal' && a.rounds[0].code === 'internal' && r2.code === undefined && a.opened.length === 1);
    a.fake.finishWait(r2.roundId, { code: 'skipped' }); await tick();
  }

  // VS-no-names-logged
  {
    const logged: string[] = [];
    const orig = { log: console.log, warn: console.warn, error: console.error, info: console.info };
    const grab = (...a: unknown[]) => { logged.push(a.map(String).join(' ')); };
    console.log = console.warn = console.error = console.info = grab;
    try {
      const fake = new FakeCynod();
      fake.vaultFull = [char(424242, 'Secretname', std)];
      fake.waitResults.push({ character: char(424242, 'Secretname', std) });
      const a = build({ fake });
      await a.svc.init();
      await a.svc.startAddRound(); await tick(); await tick();
      await a.svc.ensureScopes(); await a.svc.suggestions();
    } finally { Object.assign(console, orig); }
    check('VS-no-names-logged', !logged.some(l => l.includes('Secretname') || l.includes('424242')), `${logged.length} lines`);
  }

  // ---- character groups ----
  const gfile = () => path.join(path.dirname(fresh()), 'groups.json');
  const codeOf = (f: () => void): string => { try { f(); return 'none'; } catch (e) { return (e as { code?: string }).code ?? 'error'; } };
  {
    const f = gfile();
    const s = new GroupsStore(f);
    let fired = 0; s.onChange(() => fired++);
    const g = s.create('  Miners  ');
    s.setMembers(g.id, [3, 1, 3]);
    s.rename(g.id, 'Haulers');
    const again = new GroupsStore(f);
    check('G-crud', g.id === 'g1' && g.name === 'Miners' && JSON.stringify(again.list()) === JSON.stringify([{ id: 'g1', name: 'Haulers', characterIds: [3, 1] }]) && fired === 3);
    again.remove('g1');
    check('G-crud-remove', again.list().length === 0 && codeOf(() => again.remove('g1')) === 'not_found' && codeOf(() => again.rename('g9', 'x')) === 'not_found');
    check('G-name-bounds', codeOf(() => s.create('')) === 'bad_params' && codeOf(() => s.create('   ')) === 'bad_params' && codeOf(() => s.create('x'.repeat(41))) === 'bad_params' &&
      codeOf(() => s.create('x'.repeat(40))) === 'none' && codeOf(() => s.rename('g1', 'x'.repeat(41))) === 'bad_params' && codeOf(() => s.setMembers('g1', [1.5])) === 'bad_params');
    const e40 = '😀'.repeat(40);
    check('G-name-code-points', codeOf(() => s.create(e40)) === 'none' && codeOf(() => s.create(e40 + '😀')) === 'bad_params');
    check('G-name-display-text', codeOf(() => s.create('​​')) === 'bad_params' && codeOf(() => s.create('a\nb')) === 'bad_params' &&
      codeOf(() => s.create('a‮b')) === 'bad_params' && codeOf(() => s.create('Mining crew')) === 'none');
    const g1 = s.create('cap'); const many = Array.from({ length: 1025 }, (_, i) => i + 1);
    check('G-members-cap', codeOf(() => s.setMembers(g1.id, many)) === 'bad_params' && codeOf(() => s.setMembers(g1.id, many.slice(0, 1024))) === 'none');
    const f4 = gfile();
    fs.writeFileSync(f4, JSON.stringify({ version: 1, seq: 1.5, groups: [
      { id: 'g1', name: 'ok', characterIds: [1] }, { id: 'g12345678901', name: 'long id', characterIds: [] }, { id: 'g0', name: 'zero', characterIds: [] },
      { id: 'g2', name: 'bad\nname', characterIds: [] }] }));
    const loaded = new GroupsStore(f4);
    check('G-load-bounds', JSON.stringify(loaded.list().map(g => g.id)) === '["g1"]' && loaded.create('n').id === 'g2');
    // G-busy-read-only: a locked file is never overwritten; edits answer unavailable, list answers (empty)
    const f5 = gfile(); fs.writeFileSync(f5, JSON.stringify({ version: 1, seq: 1, groups: [{ id: 'g1', name: 'keep', characterIds: [1] }] }));
    const before = fs.readFileSync(f5, 'utf8');
    const locked = new GroupsStore(f5, { readFileSync: () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); }, win32: true, sleep: () => {} });
    locked.prune(new Set());
    check('G-busy-read-only', locked.list().length === 0 && codeOf(() => locked.create('x')) === 'unavailable' && codeOf(() => locked.rename('g1', 'x')) === 'unavailable' &&
      codeOf(() => locked.remove('g1')) === 'unavailable' && codeOf(() => locked.setMembers('g1', [1])) === 'unavailable' && fs.readFileSync(f5, 'utf8') === before);
    // G-newer-version: a file from a newer release is kept as it is (never written back as version 1); the store is read-only
    const f6 = gfile(); fs.writeFileSync(f6, JSON.stringify({ version: 2, seq: 3, groups: [{ id: 'g1', name: 'keep', characterIds: [1] }], extra: true }));
    const before6 = fs.readFileSync(f6, 'utf8');
    const newer = new GroupsStore(f6);
    newer.prune(new Set());
    check('G-newer-version-kept', newer.list().length === 0 && codeOf(() => newer.create('x')) === 'unavailable' && codeOf(() => newer.moveMember(1, null)) === 'unavailable' && fs.readFileSync(f6, 'utf8') === before6);
    const f2 = gfile();
    const a = new GroupsStore(f2); a.create('a'); a.create('b'); a.remove('g2');
    const b = new GroupsStore(f2);
    check('G-ids-not-reused', b.create('c').id === 'g3'); // (a is a stale second instance of the same file; it is not used again)
    const f3 = gfile(); fs.writeFileSync(f3, '{not json');
    check('G-corrupt-empty', new GroupsStore(f3).list().length === 0);
  }

  const gm = (id = 'dev.test.plug') => ({ id, version: '1.0.0' } as unknown as ManifestV1);
  const grant = (over: Partial<Granted>): Granted => ({ ...emptyGranted(), ...over });
  const grig = (vaultIds: number[], order: number[] = []) => {
    const fake = new FakeCynod(vaultIds.map(id => ({ id, name: `N${id}` })));
    const events = new EventEmitter();
    const store = new GroupsStore(gfile());
    const d = new Dispatcher({ testFixture: id => id.startsWith('dev.test.') });
    registerCoreMethods(d, { testBuild: true, onReport: () => {}, cynodEvents: events, userData: dir, contributions: new Contributions({ storage: () => { throw new Error('unused'); } }), services: noServices(), groups: store, characterOrder: () => order });
    const ctx = (g: Granted): CallCtx => ({ manifest: gm(), granted: g, cynod: fake, emit: () => {} } as unknown as CallCtx);
    let n = 0;
    const groups = (g: Granted) => { return d.dispatch(ctx(g), { id: ++n, method: 'characters.groups' }); };
    const list = (g: Granted) => d.dispatch(ctx(g), { id: ++n, method: 'characters.list' });
    return { fake, events, store, groups, list };
  };
  {
    const r = grig([1, 2, 3]);
    const a = r.store.create('A'); r.store.setMembers(a.id, [1, 2]);
    const b = r.store.create('B'); r.store.setMembers(b.id, [2]);
    const c = r.store.create('C'); r.store.setMembers(c.id, [3, 9]); // 9 is not in the vault
    const sel = await r.groups(grant({ characters: 'selected', selected: [1] }));
    check('G-filtered', JSON.stringify(sel.result) === JSON.stringify([{ id: 'g1', name: 'A', characterIds: [1] }]), JSON.stringify(sel.result ?? sel.error));
    const all = await r.groups(grant({ characters: 'all' }));
    check('G-all-vault-only', JSON.stringify(all.result) === JSON.stringify([{ id: 'g1', name: 'A', characterIds: [1, 2] }, { id: 'g2', name: 'B', characterIds: [2] }, { id: 'g3', name: 'C', characterIds: [3] }]), JSON.stringify(all.result ?? all.error));
    check('G-ids-only', !JSON.stringify(all.result).includes('N1'));
    const none = await r.groups(grant({ characters: 'none' }));
    check('G-none', none.result === undefined && none.error?.code === 'not_permitted');
    const empty = await r.groups(grant({ characters: 'selected', selected: [] }));
    check('G-selected-empty', JSON.stringify(empty.result) === '[]');
  }
  {
    // A plugin sees characters.list and characters.groups in the user's order (same ids, same shape); a character the order does not list keeps its vault place after the listed ones
    const ord = [3, 1];
    const r = grig([1, 2, 3], ord);
    const a = r.store.create('A'); r.store.setMembers(a.id, [1, 2, 3]);
    const all = await r.list(grant({ characters: 'all' }));
    check('G-list-user-order', JSON.stringify(all.result) === JSON.stringify([{ id: 3, name: 'N3' }, { id: 1, name: 'N1' }, { id: 2, name: 'N2' }]), JSON.stringify(all.result ?? all.error));
    const sel = await r.list(grant({ characters: 'selected', selected: [1, 2] }));
    check('G-list-user-order-selected', JSON.stringify(sel.result) === JSON.stringify([{ id: 1, name: 'N1' }, { id: 2, name: 'N2' }]), JSON.stringify(sel.result ?? sel.error));
    const gr = await r.groups(grant({ characters: 'all' }));
    check('G-groups-user-order', JSON.stringify(gr.result) === JSON.stringify([{ id: 'g1', name: 'A', characterIds: [3, 1, 2] }]), JSON.stringify(gr.result ?? gr.error));
    // Several characters the order does not list. list() puts them after the listed ones in the vault's order; a group's characterIds put them after the
    // listed ones in the group's stored order (as the plugin-api docs say), here unlike the vault's
    {
      const u = grig([1, 2, 3, 4, 5], [3, 1]);
      const g = u.store.create('U'); u.store.setMembers(g.id, [5, 2, 4, 1, 3]);
      const l = await u.list(grant({ characters: 'all' }));
      const gs = await u.groups(grant({ characters: 'all' }));
      check('G-list-user-order-unlisted: characters the order does not list follow the listed ones in the vault\'s order',
        JSON.stringify((l.result as { id: number }[]).map(c => c.id)) === '[3,1,2,4,5]', JSON.stringify(l.result ?? l.error));
      check('G-groups-user-order-unlisted: in a group, members the order does not list follow the listed ones in the group\'s stored order',
        JSON.stringify((gs.result as { characterIds: number[] }[]).map(x => x.characterIds)) === '[[3,1,5,2,4]]', JSON.stringify(gs.result ?? gs.error));
    }
    ord.splice(0, 2, 2, 3, 1); // the order changes: the next call sees it (nothing is cached)
    const again = await r.list(grant({ characters: 'all' }));
    check('G-list-follows-order-change', JSON.stringify((again.result as { id: number }[]).map(c => c.id)) === '[2,3,1]');
  }
  {
    // G-removed-character: vault.changed drops 2 and no group lists it; an unreadable vault never prunes
    const r = grig([1, 2]);
    const g = r.store.create('A'); r.store.setMembers(g.id, [1, 2]);
    let done: () => void = () => {};
    const settled = () => new Promise<void>(res => { done = res; });
    pruneOnVaultChange(r.events, (m) => r.fake.call(m), r.store, () => done());
    const step = async (mutate: () => void) => { mutate(); const w = settled(); r.events.emit('vault.changed'); await w; };
    await step(() => { r.fake.vaultStatus = { available: false, reason: 'probing' }; r.fake.vault = []; });
    check('G-probing-never-prunes', JSON.stringify(r.store.list()[0].characterIds) === '[1,2]');
    await step(() => { r.fake.vaultStatus = { available: false, reason: 'keychain_unavailable' }; });
    check('G-locked-never-prunes', JSON.stringify(r.store.list()[0].characterIds) === '[1,2]');
    await step(() => { r.fake.vaultStatus = { available: true }; r.fake.handlers['vault.list'] = () => { throw new Error('boom'); }; });
    check('G-failed-list-never-prunes', JSON.stringify(r.store.list()[0].characterIds) === '[1,2]');
    await step(() => { delete r.fake.handlers['vault.list']; r.fake.vault = [{ id: 1, name: 'N1' }]; });
    const after = await r.groups(grant({ characters: 'all' }));
    check('G-removed-character', JSON.stringify(r.store.list()[0].characterIds) === '[1]' && !JSON.stringify(after.result).includes('2'), JSON.stringify(r.store.list()));
    await step(() => { r.fake.vault = []; });
    check('G-empty-vault-prunes-when-available', r.store.list()[0].characterIds.length === 0);
  }
  {
    // G-no-ids-logged: the store logs nothing with an id or a name
    const logged: string[] = [];
    const orig = { warn: console.warn };
    console.warn = (...a: unknown[]) => { logged.push(a.map(String).join(' ')); };
    try {
      const f = gfile(); const s = new GroupsStore(f); const g = s.create('Secretgroup'); s.setMembers(g.id, [424242]);
      fs.rmSync(path.dirname(f), { recursive: true, force: true }); s.rename(g.id, 'Other'); // a failing disk
    } finally { Object.assign(console, orig); }
    check('G-no-names-logged', !logged.some(l => l.includes('Secretgroup') || l.includes('424242') || l.includes('Other')), `${logged.length} lines`);
  }
  {
    // VW: --test=add waits for the vault (fake clock: sleep advances time)
    const mk = (states: Array<{ available: boolean; reason?: string }>) => {
      let t = 0, i = 0; const calls: string[] = [];
      const call = async (m: string) => { calls.push(m); if (m === 'vault.retry') return true; const st = states[Math.min(i++, states.length - 1)]; return st; };
      return { calls, run: (ms = 20000) => waitVaultUsable(call, () => t, async d => { t += d; }, ms) };
    };
    const a = mk([{ available: true }]); const ra = await a.run();
    check('VW-available-at-once', ra.ok === true && a.calls.join() === 'vault.state');
    const b = mk([{ available: false, reason: 'probing' }, { available: false, reason: 'probing' }, { available: true }]); const rb = await b.run();
    check('VW-probing-then-available', rb.ok === true && !b.calls.includes('vault.retry'));
    const c = mk([{ available: false, reason: 'keychain_unavailable' }, { available: false, reason: 'keychain_unavailable' }, { available: true }]); const rc = await c.run();
    check('VW-keychain-one-retry', rc.ok === true && c.calls.filter(x => x === 'vault.retry').length === 1);
    const d = mk([{ available: false, reason: 'probing' }]); const rd = await d.run(1000);
    check('VW-never-available', rd.ok === false && rd.reason === 'probing');
    const e2 = mk([{ available: false, reason: 'vault_corrupt' }, { available: true }]); const re2 = await e2.run();
    check('VW-corrupt-immediate', re2.ok === false && re2.reason === 'vault_corrupt' && e2.calls.join() === 'vault.state', e2.calls.join());
    const e = mk([{ available: false, reason: 'keychain_unavailable' }]); const re = await e.run(1000);
    check('VW-keychain-stuck', re.ok === false && re.reason === 'keychain_unavailable' && e.calls.filter(x => x === 'vault.retry').length === 1);
    const f = mk([{ available: false, reason: 'sso_unavailable' }]); const rf = await f.run();
    check('VW-sso-unavailable-ok', rf.ok === true && !f.calls.includes('vault.retry'));
  }

  // VS-user-round-waits-probe: the keychain probe ends 600 ms in; the round starts after it, one beginAdd
  {
    const a = build(); a.fake.vaultStatus = { available: false, reason: 'probing' };
    a.clock.onSleep = t => { if (t >= 1600) a.fake.vaultStatus = { available: true }; };
    const r = await a.svc.startAddRound();
    check('VS-user-round-waits-probe', r.code === undefined && a.fake.calls.filter(c => c.method === 'vault.beginAdd').length === 1 && a.opened.length === 1 && a.clock.t >= 1600, String(r.code));
    a.fake.finishWait(r.roundId, { code: 'skipped' }); await tick();
  }
  // VS-user-round-probe-fails: still locked after 15 s (fake clock)
  {
    const a = build(); a.fake.vaultStatus = { available: false, reason: 'keychain_unavailable' };
    const r = await a.svc.startAddRound();
    check('VS-user-round-probe-fails', r.code === 'keychain_unavailable' && !a.fake.calls.some(c => c.method === 'vault.beginAdd') && a.clock.t >= 1000 + 15_000, `${r.code} ${a.clock.t}`);
    await tick();
    check('VS-user-round-probe-fails-announced', a.rounds.length === 1 && a.rounds[0].code === 'keychain_unavailable' && a.pend.join() === 'true,false');
    const b = build(); b.fake.vaultStatus = { available: false, reason: 'probing' };
    const rb = await b.svc.startAddRound();
    check('VS-user-round-probing-maps-keychain', rb.code === 'keychain_unavailable');
    await tick();
  }
  // VS-reauth-for: a character is started first, ahead of an earlier pending item; a second call while open is busy
  {
    const fake = new FakeCynod();
    fake.vaultFull = [char(11, 'Pilot One', std), char(12, 'Ąśka Test', std)];
    const a = build({ fake, grants: [{ pluginId: 'p1', characters: 'all', selected: [], esi: [JOBS] }] });
    await a.svc.init(); await a.svc.ensureScopes();
    check('VS-reauth-for-precondition', a.svc.queue().map(i => `${i.characterId}:${i.state}`).join() === '11:pending,12:pending');
    const r = await a.svc.startReauthFor(12);
    const q = a.svc.queue();
    const p = fake.calls.filter(c => c.method === 'vault.beginAdd')[0].params as { scopes: string[]; expect: number };
    check('VS-reauth-for', r.kind === 'reauth' && p.expect === 12 && sub(std, p.scopes) && q.length === 2 && q[0].characterId === 11 && q[0].state === 'pending' && q[1].state === 'running', JSON.stringify(q));
    let code = ''; try { await a.svc.startReauthFor(11); } catch (e) { code = (e as { code?: string }).code ?? ''; }
    check('VS-reauth-for-busy', code === 'busy' && a.svc.queue()[0].state === 'pending' && fake.calls.filter(c => c.method === 'vault.beginAdd').length === 1);
    fake.vaultFull = [char(11, 'Pilot One', std), char(12, 'Ąśka Test', [...std, JOBS])];
    fake.finishWait(r.roundId, { character: { id: 12 } }); await tick(); await tick(); await tick();
    check('VS-reauth-for-done', a.svc.queue()[1].state === 'done' && a.svc.queue()[0].state === 'pending');
    const n = await a.svc.startNextReauth();
    check('VS-reauth-for-then-next', n !== null && (fake.calls.filter(c => c.method === 'vault.beginAdd')[1].params as { expect: number }).expect === 11);
    fake.finishWait(n!.roundId, { code: 'skipped' }); await tick(); await tick();
  }
  // VS-reauth-for-skipped / absent: a skipped item is reused; a character not in the vault is not_found
  {
    const fake = new FakeCynod();
    fake.vaultFull = [char(11, 'Pilot One', std)];
    const a = build({ fake, grants: [{ pluginId: 'p1', characters: 'all', selected: [], esi: [JOBS] }] });
    await a.svc.init(); await a.svc.ensureScopes();
    const r0 = await a.svc.startNextReauth();
    await a.svc.skip(r0!.roundId); await tick(); await tick();
    check('VS-reauth-for-skipped-precondition', a.svc.queue().length === 1 && a.svc.queue()[0].state === 'skipped');
    const id0 = a.svc.queue()[0].id;
    const r = await a.svc.startReauthFor(11);
    check('VS-reauth-for-skipped', a.svc.queue().length === 1 && a.svc.queue()[0].id === id0 && a.svc.queue()[0].state === 'running' && r.itemId === id0);
    let code = ''; fake.finishWait(r.roundId, { code: 'skipped' }); await tick(); await tick();
    try { await a.svc.startReauthFor(999); } catch (e) { code = (e as { code?: string }).code ?? ''; }
    check('VS-reauth-for-not-found', code === 'not_found' && a.svc.queue().length === 1 && !a.pend.slice(-1).includes(true));
  }
  // VS-reauth-for-pinned: an explicit request for a healthy character stays queued after a failed round until it is done or skipped
  {
    const fake = new FakeCynod();
    fake.vaultFull = [char(11, 'Pilot One', std)];
    const a = build({ fake });
    await a.svc.init(); await a.svc.ensureScopes();
    check('VS-reauth-for-pinned-precondition', a.svc.queue().length === 0);
    fake.beginAdd = () => { throw Object.assign(new Error('busy'), { code: 'port_busy' }); };
    const r = await a.svc.startReauthFor(11);
    await tick(); await tick();
    await a.svc.ensureScopes();
    check('VS-reauth-for-pinned', r.code === 'port_busy' && a.svc.queue().length === 1 && a.svc.queue()[0].state === 'pending' && a.svc.queue()[0].reason === 'port_busy', JSON.stringify(a.svc.queue()));
  }
  // VS-reauth-for-plugin-unpinned: a re-authorisation a plugin asked for (characters.open) is not the user's request: after a failed round the
  // next ensureScopes drops it when the character needs nothing, so a plugin cannot leave a "needs re-authorisation" item behind
  {
    const fake = new FakeCynod();
    fake.vaultFull = [char(11, 'Pilot One', std)];
    const a = build({ fake });
    await a.svc.init(); await a.svc.ensureScopes();
    fake.beginAdd = () => { throw Object.assign(new Error('busy'), { code: 'port_busy' }); };
    const r = await (a.svc.startReauthFor as (id: number, pin?: boolean) => Promise<Round>)(11, false);
    await tick(); await tick();
    await a.svc.ensureScopes();
    check('VS-reauth-for-plugin-unpinned: a plugin\'s request for a healthy character is dropped by the next ensureScopes after a failed round',
      r.code === 'port_busy' && a.svc.queue().length === 0, JSON.stringify([r.code, a.svc.queue()]));
  }
  // VS-reopen: the same URL twice; after the round finishes not_found
  {
    const a = build();
    await a.svc.init();
    const r = await a.svc.startAddRound();
    a.svc.reopen(r.roundId);
    await tick();
    check('VS-reopen', a.opened.length === 2 && a.opened[0] === a.opened[1], String(a.opened.length));
    let code = ''; try { a.svc.reopen('nope'); } catch (e) { code = (e as { code?: string }).code ?? ''; }
    a.fake.finishWait(r.roundId, { code: 'skipped' }); await tick(); await tick();
    let code2 = ''; try { a.svc.reopen(r.roundId); } catch (e) { code2 = (e as { code?: string }).code ?? ''; }
    check('VS-reopen-not-found', code === 'not_found' && code2 === 'not_found');
  }
  // VS-reopen-finishing: a round cynod has ended is refused while the list refresh is still running
  {
    const fake = new FakeCynod();
    fake.vaultFull = [char(11, 'Pilot One', std)];
    const a = build({ fake });
    await a.svc.init();
    const r = await a.svc.startAddRound();
    fake.hang.add('vault.list');
    fake.finishWait(r.roundId, { character: { id: 11 } }); await tick(); await tick();
    let code = ''; try { a.svc.reopen(r.roundId); } catch (e) { code = (e as { code?: string }).code ?? ''; }
    fake.hang.delete('vault.list'); fake.release(); await tick(); await tick();
    check('VS-reopen-finishing', code === 'not_found' && a.opened.length === 1, `${code} ${a.opened.length}`);
  }
  // VS-reopen-open-fails: the failure is logged by code only, never the URL
  {
    let fail = false;
    const a = build({ open: async () => { if (fail) throw Object.assign(new Error('https://login.example/secret'), { code: 'EBOOM' }); } });
    await a.svc.init();
    const r = await a.svc.startAddRound();
    const logged: string[] = []; const ow = console.warn; console.warn = (...x: unknown[]) => { logged.push(x.join(' ')); };
    fail = true; a.svc.reopen(r.roundId); await tick(); await tick();
    console.warn = ow;
    check('VS-reopen-open-fails', logged.length === 1 && logged[0].includes('EBOOM') && !logged[0].includes('login') && !logged[0].includes('secret'), logged.join('|'));
    a.fake.finishWait(r.roundId, { code: 'skipped' }); await tick(); await tick();
  }
  // VS-suggestions-closed: an unavailable vault answers [] and never asks the logs
  {
    const fake = new FakeCynod();
    fake.vaultStatus = { available: false, reason: 'keychain_unavailable' };
    fake.handlers['logs.localCharacters'] = () => [{ characterId: 1, name: 'Pilot One', lastSeen: 'x', authorised: false }];
    const a = build({ fake });
    await a.svc.init();
    check('VS-suggestions-closed', (await a.svc.suggestions()).length === 0 && !fake.calls.some(c => c.method === 'logs.localCharacters'));
  }
  // VS-corrupt-reason + setAside
  {
    const fake = new FakeCynod();
    fake.vaultStatus = { available: false, reason: 'vault_corrupt' };
    const a = build({ fake });
    await a.svc.init();
    check('VS-corrupt-reason', a.svc.state().reason === 'vault_corrupt' && !a.svc.state().available);
    // cynod renames the file and probes again: the state flips later, with a vault.state event, not inside the call
    fake.handlers['vault.setAside'] = () => true;
    await a.svc.setAside();
    check('VS-set-aside', fake.calls.some(c => c.method === 'vault.setAside') && a.svc.state().reason === 'vault_corrupt');
    fake.vaultStatus = { available: true };
    a.svc.setState({ available: true });
    check('VS-set-aside-event', a.svc.state().available === true && a.svc.state().reason === undefined);
  }
  // VS-trusted-ids: the sweep's list is real only while the keychain is open or only the SSO is down
  for (const [reason, trusted] of [['probing', false], ['keychain_unavailable', false], ['vault_corrupt', false], ['sso_unavailable', true]] as const) {
    const fake = new FakeCynod();
    fake.vaultStatus = { available: false, reason };
    fake.vaultFull = [char(11, 'Pilot One', std)];
    const a = build({ fake });
    await a.svc.init();
    const ids = await a.svc.trustedIds();
    check(`VS-trusted-ids-${reason}`, trusted ? ids?.join() === '11' : ids === null, String(ids));
  }
  // VS-trusted-ids-not-a-list: an answer that is not an array is untrusted, never a trusted empty list
  for (const [label, answer] of [['null', null], ['object', { characters: [] }], ['string', 'ok']] as const) {
    const fake = new FakeCynod();
    fake.vaultStatus = { available: true };
    fake.vaultFull = [char(11, 'Pilot One', std)];
    const a = build({ fake });
    await a.svc.init();
    fake.handlers['vault.list'] = () => answer;
    const ids = await a.svc.trustedIds();
    check(`VS-trusted-ids-not-a-list-${label}`, ids === null && a.svc.characters().length === 1, String(ids));
  }
  // VS-trusted-ids-malformed-entry: one malformed entry (non-object, bad id) makes the whole list untrusted, never a shorter trusted one
  for (const [label, bad] of [['null', null], ['string', 'x'], ['no-id', { name: 'A' }], ['nan-id', { id: 'abc', name: 'A' }], ['zero-id', { id: 0, name: 'A' }], ['float-id', { id: 1.5, name: 'A' }]] as const) {
    const fake = new FakeCynod();
    fake.vaultStatus = { available: true };
    fake.vaultFull = [char(11, 'Pilot One', std)];
    const a = build({ fake });
    await a.svc.init();
    fake.handlers['vault.list'] = () => [{ id: 11, name: 'Pilot One', scopes: [] }, bad];
    const ids = await a.svc.trustedIds();
    check(`VS-trusted-ids-malformed-entry-${label}`, ids === null && a.svc.characters().length === 1, String(ids));
  }
  // VS-on-list: one call per refresh, none after unsubscribe
  {
    const fake = new FakeCynod();
    fake.vaultFull = [char(11, 'Pilot One', std)];
    const a = build({ fake });
    let n1 = 0;
    const off = a.svc.onList(() => { n1++; });
    await a.svc.init();
    check('VS-on-list-init', n1 === 1, String(n1));
    await a.svc.remove(11);
    check('VS-on-list-remove', n1 === 2, String(n1));
    off();
    await a.svc.init();
    check('VS-on-list-off', n1 === 2);
  }
  // VS-ensure-cause: a grant for 3 characters missing a scope; the cause is kept until the queue has no pending item
  {
    const fake = new FakeCynod();
    fake.vaultFull = [char(1, 'Pilot One', std), char(2, 'Ąśka Test', std), char(3, 'Pilot One', std)];
    const a = build({ fake, grants: [{ pluginId: 'p1', characters: 'all', selected: [], esi: [JOBS] }] });
    await a.svc.init();
    check('VS-ensure-cause-none-before', a.svc.lastCause() === null);
    const plain = await a.svc.ensureScopes();
    check('VS-ensure-no-cause-kept-null', plain.added === 3 && a.svc.lastCause() === null);
    const again = await a.svc.ensureScopes({ pluginId: 'p1' });
    check('VS-ensure-cause-counts-new-only', again.added === 0 && a.svc.lastCause() === null);
    a.grants.list = [];
    await a.svc.ensureScopes(); // the need is gone: the pending items go
    check('VS-ensure-pruned-when-need-gone', a.svc.queue().length === 0);
    const f2 = new FakeCynod(); f2.vaultFull = [char(1, 'Pilot One', std), char(2, 'Ąśka Test', std), char(3, 'Pilot One', std)];
    const b = build({ fake: f2 });
    await b.svc.init();
    await b.svc.ensureScopes();
    b.grants.list = [{ pluginId: 'p9', characters: 'all', selected: [], esi: [JOBS] }];
    const r = await b.svc.ensureScopes({ pluginId: 'p9' });
    check('VS-ensure-cause', r.added === 3 && b.svc.lastCause()?.pluginId === 'p9' && b.svc.lastCause()?.added === 3, JSON.stringify(b.svc.lastCause()));
    check('VS-ensure-cause-ids', b.svc.lastCause()?.characterIds.join() === '1,2,3', JSON.stringify(b.svc.lastCause()?.characterIds));
    check('VS-cause-needs-write-false-for-read', b.svc.causeNeedsWrite() === false);
    b.grants.list = [{ pluginId: 'p9', characters: 'all', selected: [], esi: ['esi-search.search_structures.v1'] }];
    check('VS-cause-needs-write-false-for-read-outside-allread', b.svc.causeNeedsWrite() === false, 'a registered read scope outside allRead is no write');
    check('VS-cause-needs-everything-for-read-outside-allread', b.svc.causeNeedsEverything() === true, 'only the widest bundle clears a scope allRead lacks');
    b.grants.list = [{ pluginId: 'p9', characters: 'all', selected: [], esi: [JOBS, 'esi-ui.open_window.v1'] }];
    check('VS-cause-needs-write-true-for-write', b.svc.causeNeedsWrite() === true);
    check('VS-cause-needs-everything-for-write', b.svc.causeNeedsEverything() === true);
    b.grants.list = [{ pluginId: 'p9', characters: 'all', selected: [], esi: [JOBS] }];
    check('VS-cause-needs-everything-false-for-allread-scope', b.svc.causeNeedsEverything() === false);
    b.grants.list = [{ pluginId: 'p9', characters: 'all', selected: [], esi: [JOBS] }];
    // The switch button shows how many characters the all-read bundle would queue
    {
      const allRead = esiScopes.allRead as string[];
      const f3 = new FakeCynod(); f3.vaultFull = [char(1, 'Pilot One', std), char(2, 'Ąśka Test', std), char(3, 'Pilot One', allRead), { ...char(4, 'Pilot One', allRead), needsReauth: true } as ReturnType<typeof char>,
        char(5, 'Pilot One', esiScopes.registered as string[])];
      const c = build({ fake: f3 });
      await c.svc.init();
      check('VS-switch-count: characters missing an all-read scope, and dead sign-ins', c.svc.switchQueueCount('allRead') === 3 && c.svc.switchQueueCount('standard') === 1, `${c.svc.switchQueueCount('allRead')} ${c.svc.switchQueueCount('standard')}`);
      // the third bundle also counts those that hold every read scope but no write scope; one holding every registered scope is not counted
      check('VS-switch-count-everything', c.svc.switchQueueCount('everything') === 4, String(c.svc.switchQueueCount('everything')));
      // the switch queues exactly that many, and the Settings note counts what is queued
      await c.svc.setBundle('everything');
      const pending = c.svc.queue().filter(i => i.state === 'pending');
      check('VS-switch-everything-queues', pending.length === 4 && pending.every(i => i.characterId !== 5)
        && c.svc.characters().filter(x => x.id !== 5 && x.id !== 4).every(x => WRITES.every(w => x.missing.includes(w))), JSON.stringify(pending.map(i => i.characterId)));
    }
    // the queue is finished by its rounds: the cause stays while one item is pending, goes with the last
    for (let k = 0; k < 3; k++) {
      const rr = await b.svc.startNextReauth();
      const id = b.svc.queue().find(i => i.id === rr!.itemId)!.characterId;
      f2.vaultFull = f2.vaultFull!.map(c => c.id === id ? { ...c, scopes: [...std, JOBS] } : c);
      f2.finishWait(rr!.roundId, { character: { id } }); await tick(); await tick(); await tick();
      if (k === 0) check('VS-ensure-cause-kept-while-pending', b.svc.lastCause()?.pluginId === 'p9');
    }
    check('VS-ensure-cause-cleared', b.svc.queue().every(i => i.state === 'done') && b.svc.lastCause() === null, JSON.stringify([b.svc.queue().map(i => i.state), b.svc.lastCause()]));
  }
  // VS-corrupt-round: the round fails at once with vault_corrupt and the item keeps that reason
  {
    const fake = new FakeCynod();
    fake.vaultFull = [{ ...char(11, 'Pilot One', std), needsReauth: true } as ReturnType<typeof char>];
    const a = build({ fake });
    await a.svc.init(); await a.svc.ensureScopes();
    fake.vaultStatus = { available: false, reason: 'vault_corrupt' };
    const t0 = a.clock.t;
    const r = await a.svc.startNextReauth();
    await tick();
    check('VS-corrupt-round-announced', a.rounds.length === 1 && a.rounds[0].code === 'vault_corrupt');
    check('VS-corrupt-round', r?.code === 'vault_corrupt' && a.clock.t === t0 && !fake.calls.some(c => c.method === 'vault.retry') && a.svc.queue()[0].state === 'pending' && a.svc.queue()[0].reason === 'vault_corrupt', JSON.stringify([r?.code, a.clock.t - t0, a.svc.queue()]));
  }
  // VS-cancel-start: a start in its probe wait ends as cancelled, no beginAdd, no browser
  {
    const a = build(); a.fake.vaultStatus = { available: false, reason: 'probing' };
    const p = a.svc.startAddRound();
    const settled = a.svc.cancelStart();
    const r = await p;
    await settled;
    await tick();
    check('VS-cancel-start', r.code === 'cancelled' && !a.fake.calls.some(c => c.method === 'vault.beginAdd') && a.opened.length === 0 && a.rounds.length === 1 && a.rounds[0].code === 'cancelled' && a.pend.join() === 'true,false' && a.clock.t < 1000 + 15_000, `${r.code} ${a.clock.t}`);
    // mid-wait, with a re-auth item: the item returns to pending without a reason, and the service is free again
    const fake = new FakeCynod();
    fake.vaultFull = [{ ...char(11, 'Pilot One', std), needsReauth: true } as ReturnType<typeof char>];
    const b = build({ fake });
    await b.svc.init(); await b.svc.ensureScopes();
    fake.vaultStatus = { available: false, reason: 'probing' };
    let settledB: Promise<void> = Promise.resolve();
    b.clock.onSleep = t => { if (t >= 1500) settledB = b.svc.cancelStart(); };
    const rb = await b.svc.startNextReauth();
    await settledB;
    await tick();
    const it = b.svc.queue()[0];
    check('VS-cancel-start-mid-wait', rb!.code === 'cancelled' && it.state === 'pending' && it.reason === undefined && !fake.calls.some(c => c.method === 'vault.beginAdd') && b.opened.length === 0);
    b.clock.onSleep = () => {};
    fake.vaultStatus = { available: true };
    const rc = await b.svc.startNextReauth();
    check('VS-cancel-start-not-sticky', rc !== null && rc.code === undefined && b.opened.length === 1);
    fake.finishWait(rc!.roundId, { code: 'skipped' }); await tick(); await tick();
  }
  // VS-cancel-start-begin (N1): a cancel while vault.beginAdd is in flight is not lost; no browser, the attempt is cancelled
  {
    const fake = new FakeCynod();
    fake.vaultFull = [{ ...char(11, 'Pilot One', std), needsReauth: true } as ReturnType<typeof char>];
    const a = build({ fake });
    await a.svc.init(); await a.svc.ensureScopes();
    fake.hang.add('vault.beginAdd');
    const p = a.svc.startNextReauth();
    await tick(); await tick();
    check('VS-cancel-start-begin-precondition', fake.calls.some(c => c.method === 'vault.beginAdd') && a.opened.length === 0);
    const settled = a.svc.cancelStart();
    fake.hang.delete('vault.beginAdd'); fake.release();
    const r = await p; await settled; await tick();
    const cancels = fake.calls.filter(c => c.method === 'vault.cancel');
    check('VS-cancel-start-begin', r!.code === 'cancelled' && a.opened.length === 0 && cancels.length === 1 && (cancels[0].params as { attemptId: string }).attemptId === r!.roundId &&
      a.pend.join() === 'true,false' && a.rounds.length === 1 && a.rounds[0].code === 'cancelled' && a.svc.queue()[0].state === 'pending' && a.svc.queue()[0].reason === undefined, JSON.stringify([r, a.pend, a.svc.queue()]));
    const next = await a.svc.startNextReauth();
    check('VS-cancel-start-begin-not-busy', next !== null && next.code === undefined && a.opened.length === 1);
    fake.finishWait(next!.roundId, { code: 'skipped' }); await tick(); await tick();
  }
  // VS-cancel-start-unaffected: a start that already has a round is left alone (that is skip's job)
  {
    const a = build();
    await a.svc.init();
    const r = await a.svc.startAddRound();
    await a.svc.cancelStart(); await a.svc.cancelStart();
    check('VS-cancel-start-unaffected', r.code === undefined && a.fake.waits().length === 1 && a.pend.join() === 'true');
    a.fake.finishWait(r.roundId, { character: { id: 11 } }); await tick(); await tick();
    check('VS-cancel-start-unaffected-done', a.rounds.length === 1 && a.rounds[0].code === undefined);
  }
  // VS-cause-deferred: a grant seen while the keychain is closed keeps its cause until ensureScopes can run
  {
    const fake = new FakeCynod();
    fake.vaultFull = [char(1, 'Pilot One', std), char(2, 'Ąśka Test', std), char(3, 'Pilot One', std)];
    fake.vaultStatus = { available: false, reason: 'probing' };
    const a = build({ fake, grants: [{ pluginId: 'p1', characters: 'all', selected: [], esi: [JOBS] }] });
    await a.svc.init();
    const early = await a.svc.ensureScopes({ pluginId: 'p1' });
    check('VS-cause-deferred-closed', early.added === 0 && a.svc.lastCause() === null);
    fake.vaultStatus = { available: true };
    const later = await a.svc.ensureScopes();
    check('VS-cause-deferred', later.added === 3 && a.svc.lastCause()?.pluginId === 'p1' && a.svc.lastCause()?.added === 3, JSON.stringify(a.svc.lastCause()));
  }
  // VS-cause-deferred-other (n2): a deferred cause is not credited to a run that queues characters for another reason
  {
    const fake = new FakeCynod();
    fake.vaultFull = [char(1, 'Pilot One', std), char(2, 'Ąśka Test', std), char(3, 'Pilot One', std)];
    fake.vaultStatus = { available: false, reason: 'probing' };
    const a = build({ fake, grants: [{ pluginId: 'p1', characters: 'all', selected: [], esi: [JOBS] }] });
    await a.svc.init();
    await a.svc.ensureScopes({ pluginId: 'p1' });
    a.grants.list = [{ pluginId: 'p2', characters: 'all', selected: [], esi: [JOBS] }]; // p1 revoked, p2 granted meanwhile
    fake.vaultStatus = { available: true };
    const r = await a.svc.ensureScopes();
    check('VS-cause-deferred-other', r.added === 3 && a.svc.lastCause() === null, JSON.stringify(a.svc.lastCause()));
  }
  // VS-on-list-settled: a listener sees the queue, the cause and the round state already updated
  {
    const fake = new FakeCynod();
    fake.vaultFull = [char(1, 'Pilot One', std), char(2, 'Ąśka Test', std), char(3, 'Pilot One', std)];
    const a = build({ fake, grants: [{ pluginId: 'p1', characters: 'all', selected: [], esi: [JOBS] }] });
    await a.svc.init();
    const seen: string[] = [];
    a.svc.onList(() => seen.push(`${a.svc.queue().length}:${a.svc.lastCause()?.pluginId ?? '-'}`));
    await a.svc.ensureScopes({ pluginId: 'p1' });
    check('VS-on-list-settled-queue', seen.join() === '3:p1', seen.join());
    const fake2 = new FakeCynod();
    fake2.vaultFull = [char(11, 'Pilot One', std)];
    const b = build({ fake: fake2 });
    await b.svc.init();
    const r = await b.svc.startAddRound();
    const pendAt: (boolean | undefined)[] = [];
    b.svc.onList(() => pendAt.push(b.pend[b.pend.length - 1]));
    fake2.finishWait(r.roundId, { character: { id: 11 } }); await tick(); await tick(); await tick();
    check('VS-on-list-settled-round', pendAt.length >= 1 && pendAt.every(x => x === false), JSON.stringify(pendAt));
  }
  // VS-reauth-fresh-rows: a re-auth round after a probe wait builds its scopes from the list read after the wait
  {
    const fake = new FakeCynod();
    fake.vaultFull = [char(11, 'Pilot One', [...std, EXTRA])];
    fake.vaultStatus = { available: false, reason: 'probing' };
    const file = fresh();
    fs.writeFileSync(file, JSON.stringify({ version: 1, items: [{ id: 'q1', characterId: 11, scopes: std, state: 'pending', updatedAt: 0 }] }));
    const a = build({ fake, file });
    await a.svc.init();
    a.clock.onSleep = t => { if (t >= 1600) fake.vaultStatus = { available: true }; };
    const r = await a.svc.startNextReauth();
    check('VS-reauth-fresh-rows', r !== null && r.code === undefined && scopesOfBegin(fake).includes(EXTRA), String(r?.code));
    fake.finishWait(r!.roundId, { code: 'skipped' }); await tick(); await tick();
  }
  // VS-suggestions-sso-down: only the SSO is down, the vault is readable
  {
    const fake = new FakeCynod();
    fake.vaultStatus = { available: false, reason: 'sso_unavailable' };
    fake.handlers['logs.localCharacters'] = () => [{ characterId: 1, name: 'Pilot One', lastSeen: 'x', authorised: false }];
    const a = build({ fake });
    await a.svc.init();
    check('VS-suggestions-sso-down', (await a.svc.suggestions()).join() === 'Pilot One');
  }
  // ---- the registry's per-character scopes (perCharacter) are asked only of the characters the user turns them on for -------
  {
    // The registry's group of each per-character scope: "corporation data" holds the six, "saving fittings" holds write_fittings.
    const GROUPS = esiScopes.perCharacterGroups as Record<string, string>;
    const CORP = (esiScopes.perCharacter as string[]).filter(s => GROUPS[s] === 'corporation data');
    const WF = 'esi-fittings.write_fittings.v1';
    const fitManifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'plugins', 'fitmanager', 'plugin.json'), 'utf8')) as { permissions: { esi: string[]; optional: { esi: string[] } } };
    // Fit's optional scopes the registry does not mark (write_fittings, once Fit lists it, is per character: the VA tests below cover it).
    const FIT_OPT = fitManifest.permissions.optional.esi.filter(s => !(esiScopes.perCharacter as string[]).includes(s));
    const stdLess = std.filter(s => !FIT_OPT.includes(s)); // a token that misses Fit's optional scopes
    // A grant as main.ts builds it: the record's granted esi (required plus the allowed optional items) and the manifest's optional esi.
    const grantOf = (pluginId: string, characters: Grant['characters'], esi: string[], optional: string[], selected: number[] = []) =>
      vaultGrants([{ pluginId, granted: { characters, selected, esi } }], () => true, () => ({ required: esi.filter(s => !optional.includes(s)), optional }))[0];
    const begins = (fake: FakeCynod) => fake.calls.filter(c => c.method === 'vault.beginAdd').map(c => c.params as { scopes: string[]; expect?: number });
    const three = () => [char(11, 'Pilot One', std), char(12, 'Ąśka Test', std), char(13, 'Pilot Three', std)];

    // "corporation data" gained corporation blueprints (seven scopes) and "blueprint details" holds the character's blueprints.
    const BP = 'esi-characters.read_blueprints.v1';
    const CBP = 'esi-corporations.read_blueprints.v1';
    const CORP6 = CORP.filter(s => s !== CBP); // the earlier group
    // "structure markets" holds structure_markets, a registered portal read scope outside allRead.
    const SM = 'esi-markets.structure_markets.v1';
    check('VS-opt-registry: perCharacter is the seven corporation scopes and the character\'s blueprints (outside the standard bundle, inside allRead), structure_markets and write_fittings (registered, outside allRead), each with its group',
      CORP.length === 7 && CORP.includes(CBP) && [...CORP, BP].every(s => !std.includes(s) && (esiScopes.allRead as string[]).includes(s))
        && same(esiScopes.perCharacter as string[], [...CORP, BP, SM, WF]) && GROUPS[BP] === 'blueprint details' && GROUPS[WF] === 'saving fittings' && !(esiScopes.allRead as string[]).includes(WF) && (esiScopes.registered as string[]).includes(WF)
        && GROUPS[SM] === 'structure markets' && !(esiScopes.allRead as string[]).includes(SM) && (esiScopes.registered as string[]).includes(SM) && !std.includes(SM),
      JSON.stringify([esiScopes.perCharacter, GROUPS]));

    // VS-opt-plugin-wide (Fit's rule): Fit's optional scopes and an unmarked optional scope outside the bundle are asked of every covered character, as today
    {
      const fake = new FakeCynod();
      fake.vaultFull = [char(11, 'Pilot One', stdLess), char(12, 'Ąśka Test', stdLess), char(13, 'Pilot Three', std)];
      const fit = grantOf('fitmanager', 'all', [...fitManifest.permissions.esi, ...FIT_OPT, EXTRA], [...FIT_OPT, EXTRA]);
      const a = build({ fake, grants: [fit] });
      await a.svc.init();
      const r = await a.svc.ensureScopes({ pluginId: 'fitmanager' });
      const chars = a.svc.characters();
      check('VS-opt-plugin-wide: every character missing an allowed unmarked optional scope is queued; nothing is per-character',
        r.added === 3 && (fit.perCharacter ?? []).length === 0 && chars.every(c => c.missing.includes(EXTRA) && c.optional.length === 0)
          && chars.filter(c => c.id !== 13).every(c => FIT_OPT.every(s => c.missing.includes(s))) && a.svc.lastCause()?.pluginId === 'fitmanager' && a.svc.addScopeIds().includes(EXTRA),
        JSON.stringify({ added: r.added, per: fit.perCharacter, missing: chars.map(c => c.missing.length), cause: a.svc.lastCause() }));
      const round = await a.svc.startReauthFor(12, true, FIT_OPT);
      const p = begins(fake)[0];
      check('VS-opt-plugin-wide: Fit\'s scopes never ride as per-character extra (asked as missing scopes, the round has no extra)',
        round.code === undefined && FIT_OPT.every(s => p.scopes.includes(s)) && (round.extra ?? []).length === 0, JSON.stringify(round.extra));
      fake.finishWait(round.roundId, { code: 'skipped' }); await tick(); await tick();
    }
    // VS-opt-corp-none: an Assets-shaped grant with the six allowed queues nobody, names no cause, asks nothing
    {
      const fake = new FakeCynod();
      fake.vaultFull = three();
      const assets = grantOf('assets', 'all', [ASSETS, ...CORP], CORP);
      const a = build({ fake, grants: [assets] });
      await a.svc.init();
      const r = await a.svc.ensureScopes({ pluginId: 'assets' });
      const chars = a.svc.characters();
      check('VS-opt-corp-none: the Allow queues no character and starts no round',
        r.added === 0 && a.svc.queue().length === 0 && chars.every(c => c.missing.length === 0) && a.svc.lastCause() === null && begins(fake).length === 0
          && same(assets.perCharacter ?? [], CORP) && same(assets.esi, [ASSETS, ...CORP]) && a.svc.switchQueueCount('standard') === 0,
        JSON.stringify({ added: r.added, q: a.svc.queue().length, cause: a.svc.lastCause(), begins: begins(fake).length }));
      check('VS-opt-corp-none: the add round leaves the six out; each character shows the line off',
        !CORP.some(s => a.svc.addScopeIds().includes(s)) && chars.every(c => c.optional.length === 1 && c.optional[0].pluginId === 'assets' && same(c.optional[0].scopes, CORP)
          && c.optional[0].group === 'corporation data' && c.optional[0].on === false && c.optional[0].asked === false),
        JSON.stringify(chars.map(c => c.optional)));
      check('VS-opt-corp-none: the R24 cause reads the cut list', !a.svc.causeNeedsEverything() && !a.svc.causeNeedsWrite());
    }
    // VS-opt-one: a turn-on for one of three characters asks held + needed + the six of that character only
    {
      const fake = new FakeCynod();
      fake.vaultFull = three();
      const a = build({ fake, grants: [grantOf('assets', 'all', [ASSETS, ...CORP], CORP)] });
      await a.svc.init();
      await a.svc.ensureScopes();
      check('VS-opt-one: optionalLacking names the six for a covered character', same(a.svc.optionalLacking(12, 'assets') ?? [], CORP) && a.svc.optionalLacking(12, 'nope') === null,
        JSON.stringify(a.svc.optionalLacking(12, 'assets')));
      const round = await a.svc.startReauthFor(12, true, CORP);
      const p = begins(fake)[0];
      const q = a.svc.queue();
      check('VS-opt-one: one item, held + needed + the six, expect that character',
        round.code === undefined && q.length === 1 && q[0].characterId === 12 && p.expect === 12 && sub([...std, ...CORP], p.scopes) && same(round.extra ?? [], CORP)
          && same(q[0].scopes, std),
        JSON.stringify({ q, p, extra: round.extra }));
      check('VS-opt-one: while the round runs the line is asked; the other two are untouched',
        a.svc.characters().find(c => c.id === 12)!.optional[0].asked === true && a.svc.characters().filter(c => c.id !== 12).every(c => c.optional[0].asked === false && c.optional[0].on === false));
      fake.vaultFull = [char(11, 'Pilot One', std), char(12, 'Ąśka Test', [...std, ...CORP]), char(13, 'Pilot Three', std)];
      fake.finishWait(round.roundId, { character: char(12, 'Ąśka Test', [...std, ...CORP]) }); await tick(); await tick(); await tick();
      const after = a.svc.characters();
      check('VS-opt-one: after the round the line is on for that character only; nothing else is queued',
        after.find(c => c.id === 12)!.optional[0].on === true && after.filter(c => c.id !== 12).every(c => c.optional[0].on === false) && begins(fake).length === 1
          && a.svc.queue().every(i => i.state === 'done'),
        JSON.stringify(after.map(c => c.optional)));
      check('VS-opt-one: nothing is left to turn on for that character', (a.svc.optionalLacking(12, 'assets') ?? ['x']).length === 0);
    }
    // VS-opt-kept: a pinned turn-on item survives ensureScopes with nothing missing, and a rewrite of its scopes keeps the extra
    {
      const fake = new FakeCynod();
      fake.vaultFull = three();
      const a = build({ fake, grants: [grantOf('assets', 'all', [ASSETS, ...CORP], CORP)] });
      await a.svc.init();
      const r1 = await a.svc.startReauthFor(12, true, CORP);
      fake.finishWait(r1.roundId, { code: 'timeout' }); await tick(); await tick(); await tick();
      await a.svc.ensureScopes();
      const q1 = a.svc.queue();
      check('VS-opt-kept: a timed-out turn-on stays pending (pinned) while its extra is wanted',
        q1.length === 1 && q1[0].state === 'pending' && q1[0].characterId === 12 && a.svc.characters().find(c => c.id === 12)!.optional[0].asked === true, JSON.stringify(q1));
      a.grants.list = [...a.grants.list, grantOf('jobs', 'all', [JOBS], [])];
      await a.svc.ensureScopes();
      const q2 = a.svc.queue().filter(i => i.characterId === 12);
      const r2 = await a.svc.startReauthFor(12);
      const p2 = begins(fake)[1];
      check('VS-opt-kept: ensureScopes rewrote the scopes (a new missing scope) and kept the extra',
        q2.length === 1 && same(q2[0].scopes, [JOBS]) && r2.code === undefined && p2.expect === 12 && CORP.every(s => p2.scopes.includes(s)) && p2.scopes.includes(JOBS),
        JSON.stringify({ q2, p2 }));
      fake.finishWait(r2.roundId, { code: 'skipped' }); await tick(); await tick();
    }
    // VS-opt-unpinned: a plugin-asked item with only extra is dropped by the next ensureScopes once its round fails
    {
      const fake = new FakeCynod();
      fake.vaultFull = three();
      const a = build({ fake, grants: [grantOf('assets', 'all', [ASSETS, ...CORP], CORP)] });
      await a.svc.init();
      const r = await a.svc.startReauthFor(12, false, CORP);
      check('VS-opt-unpinned: the plugin-asked round asks the six', r.code === undefined && CORP.every(s => begins(fake)[0].scopes.includes(s)));
      fake.finishWait(r.roundId, { code: 'timeout' }); await tick(); await tick(); await tick();
      await a.svc.ensureScopes();
      check('VS-opt-unpinned: dropped, nothing queued', a.svc.queue().length === 0 && a.svc.reauthCount() === 0, JSON.stringify(a.svc.queue()));
    }
    // VS-opt-owner: the extra is one plugin's. A turn-on for B over an item that holds A's unpinned extra (kept because the character
    // misses a required scope too) replaces it: B's round asks B's scopes only (the Adds note names B), A's are neither asked nor pinned. A plugin ask
    // for A over B's turn-on unpins the item. The same plugin's second ask merges.
    {
      const A = CORP.slice(0, 3), B = CORP.slice(3);
      const lacking = std.filter(s => s !== ASSETS);
      const fake = new FakeCynod();
      fake.vaultFull = [char(11, 'Pilot One', std), char(12, 'Ąśka Test', lacking), char(13, 'Pilot Three', std)];
      const a = build({ fake, grants: [grantOf('pa', 'all', [ASSETS, ...A], A), grantOf('pb', 'all', [ASSETS, ...B], B)] });
      await a.svc.init();
      const lines = () => JSON.stringify(a.svc.characters().find(c => c.id === 12)!.optional.map(l => [l.pluginId, l.asked]));
      const live12 = () => a.svc.queue().filter(i => i.characterId === 12 && i.state !== 'done').length;
      const r1 = await a.svc.startReauthFor(12, false, A, 'pa');
      fake.finishWait(r1.roundId, { code: 'timeout' }); await tick(); await tick(); await tick();
      await a.svc.ensureScopes();
      check('VS-opt-owner: A\'s unpinned extra stays on an item the character needs anyway', live12() === 1 && lines() === JSON.stringify([['pa', true], ['pb', false]]), lines());
      const r2 = await a.svc.startReauthFor(12, true, B, 'pb');
      const p2 = begins(fake)[1];
      check('VS-opt-owner: a turn-on for B over A\'s unpinned extra asks B\'s scopes only; A\'s line is no longer asked',
        r2.code === undefined && JSON.stringify(r2.extra) === JSON.stringify(B) && B.every(s => p2.scopes.includes(s)) && !A.some(s => p2.scopes.includes(s))
          && lines() === JSON.stringify([['pa', false], ['pb', true]]), JSON.stringify({ extra: r2.extra, lines: lines() }));
      fake.finishWait(r2.roundId, { code: 'timeout' }); await tick(); await tick(); await tick();
      const r3 = await a.svc.startReauthFor(12, false, A, 'pa');
      check('VS-opt-owner: a plugin ask for A over B\'s turn-on asks A\'s scopes only', JSON.stringify(r3.extra) === JSON.stringify(A) && !B.some(s => begins(fake)[2].scopes.includes(s)), JSON.stringify(r3.extra));
      fake.finishWait(r3.roundId, { code: 'timeout' }); await tick(); await tick(); await tick();
      fake.vaultFull = [char(11, 'Pilot One', std), char(12, 'Ąśka Test', std), char(13, 'Pilot Three', std)]; // the required scope arrives elsewhere
      await a.svc.ensureScopes();
      check('VS-opt-owner: no longer pinned for B: once nothing else is missing, L-1 drops it', live12() === 0, JSON.stringify(a.svc.queue()));
      const r4 = await a.svc.startReauthFor(13, true, A.slice(0, 1), 'pa');
      fake.finishWait(r4.roundId, { code: 'timeout' }); await tick(); await tick(); await tick();
      const r5 = await a.svc.startReauthFor(13, false, A, 'pa');
      check('VS-opt-owner: the same plugin merges its extra', JSON.stringify(r5.extra) === JSON.stringify(A), JSON.stringify({ r4: r4.extra, r5: r5.extra }));
      fake.finishWait(r5.roundId, { code: 'timeout' }); await tick(); await tick(); await tick();
      await a.svc.ensureScopes();
      check('VS-opt-owner: the merged item stays (pinned by its turn-on)', a.svc.queue().filter(i => i.characterId === 13 && i.state !== 'done').length === 1);
    }
    // VS-opt-cut: a decline, a Characters revoke, a narrowed selection, an uninstall, a token that gained the scopes: the extra is cut and the item goes
    {
      const cases: [string, (a: ReturnType<typeof build>) => void][] = [
        ['decline', a => { a.grants.list = [grantOf('assets', 'all', [ASSETS], CORP)]; }],
        ['characters revoke', a => { a.grants.list = [grantOf('assets', 'none', [ASSETS, ...CORP], CORP)]; }],
        ['selected narrowed', a => { a.grants.list = [grantOf('assets', 'selected', [ASSETS, ...CORP], CORP, [11])]; }],
        ['uninstall', a => { a.grants.list = []; }],
        ['token gained them', a => { a.fake.vaultFull = [char(11, 'Pilot One', std), char(12, 'Ąśka Test', [...std, ...CORP]), char(13, 'Pilot Three', std)]; }],
      ];
      for (const [name, change] of cases) {
        const fake = new FakeCynod();
        fake.vaultFull = three();
        const a = build({ fake, grants: [grantOf('assets', 'selected', [ASSETS, ...CORP], CORP, [12, 13])] });
        await a.svc.init();
        const r = await a.svc.startReauthFor(12, true, CORP);
        fake.finishWait(r.roundId, { code: 'timeout' }); await tick(); await tick(); await tick();
        const before = a.svc.queue().length;
        change(a);
        await a.svc.ensureScopes();
        check(`VS-opt-cut ${name}: the item goes`, before === 1 && a.svc.queue().length === 0 && a.svc.characters().every(c => c.optional.every(o => !o.asked)),
          JSON.stringify({ before, q: a.svc.queue() }));
      }
      // something else still wanted: the item stays, the next round no longer asks the six
      const fake = new FakeCynod();
      fake.vaultFull = three();
      const a = build({ fake, grants: [grantOf('assets', 'all', [ASSETS, ...CORP], CORP)] });
      await a.svc.init();
      const r = await a.svc.startReauthFor(12, true, CORP);
      fake.finishWait(r.roundId, { code: 'timeout' }); await tick(); await tick(); await tick();
      a.grants.list = [grantOf('assets', 'all', [ASSETS], CORP), grantOf('jobs', 'all', [JOBS], [])];
      await a.svc.ensureScopes();
      const r2 = await a.svc.startReauthFor(12);
      const p = begins(fake)[1];
      check('VS-opt-cut: with another need left the item stays and its round no longer asks the six',
        r2.code === undefined && p.scopes.includes(JOBS) && !CORP.some(s => p.scopes.includes(s)) && (r2.extra ?? []).length === 0, JSON.stringify(p.scopes.filter(s => !std.includes(s))));
      fake.finishWait(r2.roundId, { code: 'skipped' }); await tick(); await tick();
      // an extra no covering grant holds as per-character (a declined scope, a scope outside perCharacter) is never asked
      const r3 = await a.svc.startReauthFor(13, true, [...CORP, JOBS, EXTRA]);
      const p3 = begins(fake)[2];
      check('VS-opt-cut: startReauthFor asks only extra that a covering grant holds as per-character and the token lacks',
        r3.code === undefined && !CORP.some(s => p3.scopes.includes(s)) && !p3.scopes.includes(EXTRA) && (r3.extra ?? []).length === 0, JSON.stringify(p3.scopes.filter(s => !std.includes(s))));
      fake.finishWait(r3.roundId, { code: 'skipped' }); await tick(); await tick();
    }
    // VS-opt-bundle: on allRead the bundle asks the six; no optional line, no extra
    {
      const fake = new FakeCynod();
      const allRead = esiScopes.allRead as string[];
      fake.vaultFull = [char(11, 'Pilot One', allRead), char(12, 'Ąśka Test', std)];
      const a = build({ fake, grants: [grantOf('assets', 'all', [ASSETS, ...CORP], CORP)] });
      await a.svc.setBundle('allRead');
      await a.svc.init();
      const chars = a.svc.characters();
      check('VS-opt-bundle: no line on allRead; a token without the six misses them through the bundle',
        chars.every(c => c.optional.length === 0) && CORP.every(s => chars.find(c => c.id === 12)!.missing.includes(s)) && chars.find(c => c.id === 11)!.missing.length === 0
          && (a.svc.optionalLacking(11, 'assets') ?? ['x']).length === 0 && CORP.every(s => a.svc.addScopeIds().includes(s)),
        JSON.stringify(chars.map(c => [c.optional.length, c.missing.length])));
      const r = await a.svc.startReauthFor(11, true, CORP);
      check('VS-opt-bundle: a turn-on of a character that holds them asks nothing extra', r.code === undefined && (r.extra ?? []).length === 0, JSON.stringify(r.extra));
      fake.finishWait(r.roundId, { code: 'skipped' }); await tick(); await tick();
    }
    // VS-opt-required (decided 2026-11-11): a marked scope listed as REQUIRED is per character too: no fan-out (nothing queued, no
    // re-authorisation cause, the first sign-in plans none of it), a line per character, and Turn on asks it of that one character only
    {
      const fake = new FakeCynod();
      fake.vaultFull = three();
      const req = grantOf('corpreq', 'all', [...CORP], []);
      const a = build({ fake, grants: [req], planned: () => plannedScopes([{ characters: 'all', esi: [JOBS, ...CORP] }]) });
      await a.svc.init();
      const r = await a.svc.ensureScopes({ pluginId: 'corpreq' });
      check('VS-opt-required: required marked scopes queue no character, count no cause and are planned for no sign-in; every character has a line',
        r.added === 0 && JSON.stringify(req.perCharacter) === JSON.stringify(CORP) && a.svc.queue().length === 0 && a.svc.lastCause() === null && a.svc.switchQueueCount('standard') === 0
          && a.svc.characters().every(c => c.optional.length === 1 && c.optional[0].pluginId === 'corpreq' && !c.optional[0].on && !CORP.some(s => c.missing.includes(s)))
          && !CORP.some(s => a.svc.addScopeIds().includes(s)) && a.svc.addScopeIds().includes(JOBS) && JSON.stringify(a.svc.optionalLacking(12, 'corpreq')) === JSON.stringify(CORP),
        JSON.stringify({ added: r.added, per: req.perCharacter }));
      const t = await a.svc.startReauthFor(12, true, CORP, 'corpreq');
      const asked = begins(fake).at(-1)!;
      check('VS-opt-required: Turn on asks the six of that one character', t.code === undefined && asked.expect === 12 && CORP.every(s => asked.scopes.includes(s)) && JSON.stringify(t.extra) === JSON.stringify(CORP)
        && a.svc.queue().filter(i => i.state !== 'done').map(i => i.characterId).join() === '12', JSON.stringify(a.svc.queue().map(i => i.characterId)));
      fake.finishWait(t.roundId, { code: 'skipped' }); await tick(); await tick();
    }
    // VS-queue-010: a vault-queue.json as 0.1.0 writes it loads; a turn-on writes exactly the 0.1.0 item fields; a restart forgets the extra 
    {
      const fake = new FakeCynod();
      fake.vaultFull = three();
      const file = fresh();
      fs.writeFileSync(file, JSON.stringify({ version: 1, items: [{ id: 'q4', characterId: 11, scopes: [JOBS], state: 'skipped', updatedAt: 5 }] }));
      const grants = [grantOf('assets', 'all', [ASSETS, ...CORP], CORP), grantOf('jobs', 'all', [JOBS], [])];
      const a = build({ fake, file, grants });
      await a.svc.init();
      const loaded = a.svc.queue();
      const r = await a.svc.startReauthFor(12, true, CORP);
      const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { version: number; items: Record<string, unknown>[] };
      const fields = ['characterId', 'id', 'scopes', 'state', 'updatedAt'];
      check('VS-queue-010: the 0.1.0 file loads and the turn-on writes only the 0.1.0 item fields, never the six',
        loaded.length === 1 && loaded[0].id === 'q4' && loaded[0].state === 'skipped' && r.code === undefined && saved.version === 1 && Object.keys(saved).sort().join() === 'items,version'
          && saved.items.length === 2 && saved.items.every(i => Object.keys(i).sort().join() === fields.join()) && saved.items.every(i => !CORP.some(s => (i.scopes as string[]).includes(s))),
        JSON.stringify(saved));
      fake.finishWait(r.roundId, { code: 'timeout' }); await tick(); await tick(); await tick();
      const b = build({ fake, file, grants });
      await b.svc.init();
      await b.svc.ensureScopes();
      const r2 = await b.svc.startReauthFor(12);
      const p = begins(fake)[1];
      check('VS-queue-010: after a restart the failed turn-on is forgotten (no six asked); the line shows off again',
        r2.code === undefined && !CORP.some(s => p.scopes.includes(s)) && b.svc.characters().find(c => c.id === 12)!.optional[0].on === false
          && b.svc.characters().find(c => c.id === 12)!.optional[0].asked === false, JSON.stringify(p.scopes.filter(s => !std.includes(s))));
      fake.finishWait(r2.roundId, { code: 'skipped' }); await tick(); await tick();
    }
    // VS-opt-builder: main.ts's builder over a REGISTERED manifest (parsed, a marked scope in `optional.esi`) and the record an Allow writes:
    // the marked scopes are per character, so the Allow queues no character; the turn-on line is drawn
    {
      const MAN = parseManifest({ id: 'acme.demo.corp', name: 'Corp', version: '1.0.0', engines: { 'eve-cyno-api': '^1.17' }, main: 'index.html',
        permissions: { characters: 'all', esi: [JOBS], optional: { esi: CORP } } });
      const store = new GrantStore(path.join(path.dirname(fresh()), 'grants.json')); store.load();
      const g = await ensureGrant(store, { ask: async () => ({ decision: 'allow' }) }, MAN, {});
      const recs = store.all();
      const fake = new FakeCynod();
      fake.vaultFull = [char(11, 'Pilot One', [...std, JOBS]), char(12, 'Ąśka Test', [...std, JOBS])];
      const built = grantsForVault(recs, id => id === MAN.id, id => (id === MAN.id ? MAN : undefined));
      const a = build({ fake, grants: built });
      await a.svc.init();
      const r = await a.svc.ensureScopes();
      check('VS-opt-builder: a registered manifest with the six optional, allowed: per character, no character queued, a turn-on line per character',
        g !== null && CORP.every(s => g.esi.includes(s)) && JSON.stringify(built[0]?.perCharacter) === JSON.stringify(CORP) && r.added === 0 && a.svc.queue().length === 0
          && a.svc.characters().every(c => c.missing.length === 0 && c.optional.length === 1 && c.optional[0].pluginId === MAN.id && !c.optional[0].on) && a.svc.lastCause() === null,
        JSON.stringify({ per: built[0]?.perCharacter, added: r.added }));
      check('VS-opt-builder: an unregistered record adds nothing', grantsForVault(recs, () => false, () => MAN).length === 0);
    }
    // VS-opt-stale: per character is every marked scope the record holds, optional, required or no longer listed; a scope the manifest no
    // longer lists (the window before ensureGrant narrows the record, a disabled plugin) or an unknown manifest never makes it plugin-wide
    {
      const rec = [{ pluginId: 'p', granted: { characters: 'all' as const, selected: [], esi: [...CORP] } }];
      const none = vaultGrants(rec, () => true, () => ({ required: [], optional: [] }))[0];
      const unknown = vaultGrants(rec, () => true)[0];
      const req = vaultGrants(rec, () => true, () => ({ required: [CORP[0]], optional: CORP.slice(1) }))[0];
      const order = vaultGrants(rec, () => true, () => ({ required: [], optional: [...CORP].reverse() }))[0];
      const fake = new FakeCynod();
      fake.vaultFull = three();
      const a = build({ fake, grants: [none] });
      await a.svc.init();
      const r = await a.svc.ensureScopes();
      check('VS-opt-stale: a held marked scope the manifest no longer lists stays per character (nothing queued); an unknown manifest too; a required one too; manifest order kept',
        JSON.stringify(none.perCharacter) === JSON.stringify(CORP) && JSON.stringify(unknown.perCharacter) === JSON.stringify(CORP) && r.added === 0
          && JSON.stringify(req.perCharacter) === JSON.stringify([...CORP.slice(1), CORP[0]]) && JSON.stringify(order.perCharacter) === JSON.stringify([...CORP].reverse()),
        JSON.stringify({ none: none.perCharacter, unknown: unknown.perCharacter, req: req.perCharacter, added: r.added }));
    }

    // ---- write_fittings is the one write scope asked per character; its group is "saving fittings" -----------
    // A Fit-shaped manifest before and after the update (write_fittings added to optional.esi), registered, as main.ts's builder reads it.
    const fitMan = (optional: string[]) => parseManifest({ id: 'acme.demo.fit', name: 'Fit', version: '1.0.0', engines: { 'eve-cyno-api': '^1.17' }, main: 'index.html',
      permissions: { characters: 'all', esi: fitManifest.permissions.esi, optional: { esi: optional } } });
    const FIT_REQ = fitManifest.permissions.esi;
    const FIT_ID = 'acme.demo.fit';
    const fitBuilt = (optional: string[], esi: string[]) =>
      grantsForVault([{ pluginId: FIT_ID, granted: { characters: 'all', selected: [], esi } }], id => id === FIT_ID, id => (id === FIT_ID ? fitMan(optional) : undefined))[0];
    const nonStd = (scopes: string[]) => scopes.filter(s => !std.includes(s));
    // VA-percharacter-write-no-fanout: the update that adds write_fittings as an optional item, allowed, queues no character, names no cause, asks nothing
    {
      const fake = new FakeCynod();
      fake.vaultFull = three();
      const before = fitBuilt(FIT_OPT, [...FIT_REQ, ...FIT_OPT]);
      const a = build({ fake, grants: [before] });
      await a.svc.init();
      await a.svc.ensureScopes({ pluginId: FIT_ID });
      const after = fitBuilt([...FIT_OPT, WF], [...FIT_REQ, ...FIT_OPT, WF]);
      a.grants.list = [after];
      const r = await a.svc.ensureScopes({ pluginId: FIT_ID });
      const chars = a.svc.characters();
      check('VA-percharacter-write-no-fanout: the update\'s Allow of write_fittings queues no character and starts no round; it is per character, never missing',
        r.added === 0 && a.svc.queue().length === 0 && a.svc.lastCause() === null && begins(fake).length === 0 && same(after.perCharacter ?? [], [WF]) && after.esi.includes(WF)
          && chars.every(c => c.missing.length === 0) && !a.svc.addScopeIds().includes(WF) && a.svc.switchQueueCount('standard') === 0 && !a.svc.causeNeedsWrite()
          && !plannedScopes([{ characters: 'all', esi: after.esi }]).includes(WF),
        JSON.stringify({ added: r.added, q: a.svc.queue().length, cause: a.svc.lastCause(), per: after.perCharacter, missing: chars.map(c => c.missing) }));
      check('VA-percharacter-write-no-fanout: each character shows the "saving fittings" line, off',
        chars.every(c => c.optional.length === 1 && c.optional[0].pluginId === FIT_ID && c.optional[0].group === 'saving fittings' && same(c.optional[0].scopes, [WF])
          && c.optional[0].on === false && c.optional[0].asked === false), JSON.stringify(chars.map(c => c.optional)));
    }
    // VA-percharacter-write-one: Turn on for one of three characters asks only write_fittings (plus what it holds), of that one character
    {
      const fake = new FakeCynod();
      fake.vaultFull = three();
      const a = build({ fake, grants: [fitBuilt([...FIT_OPT, WF], [...FIT_REQ, ...FIT_OPT, WF])] });
      await a.svc.init();
      await a.svc.ensureScopes();
      const lack = a.svc.optionalLacking(12, FIT_ID);
      const round = await a.svc.startReauthFor(12, true, lack ?? [], FIT_ID);
      const p = begins(fake)[0];
      check('VA-percharacter-write-one: Turn on asks write_fittings of that character only, on top of its held scopes',
        same(lack ?? [], [WF]) && round.code === undefined && begins(fake).length === 1 && p.expect === 12 && same(nonStd(p.scopes), [WF]) && sub(std, p.scopes)
          && same(round.extra ?? [], [WF]) && a.svc.queue().filter(i => i.state !== 'done').map(i => i.characterId).join() === '12',
        JSON.stringify({ lack, p, extra: round.extra, q: a.svc.queue() }));
      check('VA-percharacter-write-one: while the round runs only that character\'s line is asked',
        a.svc.characters().every(c => c.optional[0].asked === (c.id === 12) && c.optional[0].on === false), JSON.stringify(a.svc.characters().map(c => c.optional)));
      fake.vaultFull = [char(11, 'Pilot One', std), char(12, 'Ąśka Test', [...std, WF]), char(13, 'Pilot Three', std)];
      fake.finishWait(round.roundId, { character: char(12, 'Ąśka Test', [...std, WF]) }); await tick(); await tick(); await tick();
      const done = a.svc.characters();
      check('VA-percharacter-write-one: after the round the line is on for that character only; no other character is queued or asked',
        done.every(c => c.optional[0].on === (c.id === 12)) && begins(fake).length === 1 && a.svc.queue().every(i => i.state === 'done') && (a.svc.optionalLacking(12, FIT_ID) ?? ['x']).length === 0
          && same(a.svc.optionalLacking(11, FIT_ID) ?? [], [WF]), JSON.stringify(done.map(c => c.optional)));
    }
    // VA-groups: Assets keeps "corporation data", Fit gets "saving fittings", a plugin holding both gets two lines, each on or asked by its own scopes
    {
      const fake = new FakeCynod();
      fake.vaultFull = [char(11, 'Pilot One', std), char(12, 'Ąśka Test', [...std, WF]), char(13, 'Pilot Three', [...std, ...CORP])];
      const both = grantOf('acme.both', 'all', [ASSETS, ...CORP, WF], [...CORP, WF]);
      const a = build({ fake, grants: [grantOf('assets', 'all', [ASSETS, ...CORP], CORP), grantOf('fitmanager', 'all', [...FIT_REQ, WF], [WF]), both] });
      await a.svc.init();
      await a.svc.ensureScopes();
      const lines = (id: number) => a.svc.characters().find(c => c.id === id)!.optional.map(o => ({ p: o.pluginId, g: o.group, s: o.scopes, on: o.on, asked: o.asked }));
      const shape = (id: number) => lines(id).map(l => `${l.p}:${l.g}:${l.s.length}`).join();
      const want = `assets:corporation data:7,fitmanager:saving fittings:1,acme.both:corporation data:7,acme.both:saving fittings:1`;
      check('VA-groups: Assets keeps "corporation data", Fit gets "saving fittings", a plugin with both gets two lines in its manifest order',
        [11, 12, 13].every(id => shape(id) === want) && lines(11).filter(l => l.g === 'corporation data').every(l => same(l.s, CORP)) && lines(11).filter(l => l.g === 'saving fittings').every(l => same(l.s, [WF])),
        JSON.stringify(lines(11)));
      check('VA-groups: each line is on by its own scopes (a token with write_fittings only, a token with the six only)',
        lines(12).map(l => l.on).join() === 'false,true,false,true' && lines(13).map(l => l.on).join() === 'true,false,true,false' && lines(11).every(l => !l.on),
        JSON.stringify([lines(12), lines(13)]));
      const r = await a.svc.startReauthFor(11, true, [WF], 'acme.both');
      check('VA-groups: a turn-on that asks write_fittings marks only that plugin\'s "saving fittings" line asked',
        r.code === undefined && same(r.extra ?? [], [WF]) && lines(11).map(l => l.asked).join() === 'false,false,false,true', JSON.stringify(lines(11)));
      fake.finishWait(r.roundId, { code: 'skipped' }); await tick(); await tick();
    }
    // VA-everything-no-line: on Everything the bundle holds write_fittings, so no "saving fittings" line; under another bundle a token that holds it (got under
    // Everything) shows the line on, and one that lacks it shows it off
    {
      const fake = new FakeCynod();
      const everything = esiScopes.registered as string[];
      fake.vaultFull = [char(11, 'Pilot One', everything), char(12, 'Ąśka Test', std)];
      const a = build({ fake, grants: [fitBuilt([...FIT_OPT, WF], [...FIT_REQ, ...FIT_OPT, WF])] });
      await a.svc.setBundle('everything');
      await a.svc.init();
      const onAll = a.svc.characters();
      check('VA-everything-no-line: on Everything no character has a "saving fittings" line; nothing is left to turn on; a token without it misses it through the bundle',
        onAll.every(c => c.optional.length === 0) && (a.svc.optionalLacking(11, FIT_ID) ?? ['x']).length === 0 && (a.svc.optionalLacking(12, FIT_ID) ?? ['x']).length === 0
          && onAll.find(c => c.id === 11)!.missing.length === 0 && onAll.find(c => c.id === 12)!.missing.includes(WF) && a.svc.addScopeIds().includes(WF),
        JSON.stringify(onAll.map(c => [c.optional, c.missing.length])));
      const r = await a.svc.startReauthFor(11, true, [WF], FIT_ID);
      check('VA-everything-no-line: a turn-on on Everything adds no per-character extra', r.code === undefined && (r.extra ?? []).length === 0, JSON.stringify(r.extra));
      fake.finishWait(r.roundId, { code: 'skipped' }); await tick(); await tick();
      await a.svc.setBundle('standard');
      const std2 = a.svc.characters();
      check('VA-everything-no-line: under Standard a token holding write_fittings shows the line on; one without it shows it off',
        std2.find(c => c.id === 11)!.optional.map(o => `${o.group}:${o.on}`).join() === 'saving fittings:true' && std2.find(c => c.id === 12)!.optional.map(o => `${o.group}:${o.on}`).join() === 'saving fittings:false'
          && !std2.find(c => c.id === 12)!.missing.includes(WF), JSON.stringify(std2.map(c => c.optional)));
    }
    // ---- A group that gains a scope, and the plugin's re-authorisation asks only the read groups it holds -----------------
    // VM4-gained: a character with the earlier group on (the six) meets the later grant (the update's Allow added corporation blueprints): the group is not on
    // (one scope missing) and not asked; Turn on of that group asks exactly the missing scope of that character; after the round the group is on.
    {
      const fake = new FakeCynod();
      fake.vaultFull = [char(11, 'Pilot One', std), char(12, 'Ąśka Test', [...std, ...CORP6]), char(13, 'Pilot Three', [...std, ...CORP6])];
      const a = build({ fake, grants: [grantOf('assets', 'all', [ASSETS, ...CORP6], CORP)] }); // earlier record: the six allowed, corporation blueprints not yet asked
      await a.svc.init();
      await a.svc.ensureScopes();
      const line = (id: number) => a.svc.characters().find(c => c.id === id)!.optional.map(o => ({ g: o.group, s: o.scopes, on: o.on, asked: o.asked }));
      check('VM4-gained-before: before the update is allowed the plugin holds the six; a character with them shows the group on with six scopes',
        same(line(12).map(l => l.s).flat(), CORP6) && line(12)[0].on === true && line(11)[0].on === false && (a.svc.optionalLacking(12, 'assets') ?? ['x']).length === 0, JSON.stringify(line(12)));
      a.grants.list = [grantOf('assets', 'all', [ASSETS, ...CORP], CORP)]; // the update prompt's Allow: corporation blueprints is granted
      const r0 = await a.svc.ensureScopes({ pluginId: 'assets' });
      check('VM4-gained: the Allow queues nobody; the character with the six shows the group not on, not asked, its seven scopes; one with none stays off',
        r0.added === 0 && a.svc.queue().length === 0 && begins(fake).length === 0 && line(12).length === 1 && line(12)[0].g === 'corporation data' && same(line(12)[0].s, CORP)
          && line(12)[0].on === false && line(12)[0].asked === false && line(11)[0].on === false && a.svc.characters().every(c => c.missing.length === 0),
        JSON.stringify({ added: r0.added, l12: line(12), l11: line(11) }));
      const lack = a.svc.optionalLacking(12, 'assets', { group: 'corporation data' });
      check('VM4-gained-lacking: Turn on of corporation data names the one missing scope; a character with none lacks all seven',
        same(lack ?? [], [CBP]) && same(a.svc.optionalLacking(11, 'assets', { group: 'corporation data' }) ?? [], CORP), JSON.stringify(lack));
      const round = await a.svc.startReauthFor(12, true, lack ?? [], 'assets');
      const p = begins(fake)[0];
      check('VM4-gained-turnon: one round for that character asks its held scopes plus corporation blueprints, nothing else; its extra is that one scope',
        round.code === undefined && begins(fake).length === 1 && p.expect === 12 && same(p.scopes.filter(x => !std.includes(x)), [...CORP6, CBP]) && same(round.extra ?? [], [CBP]) && line(12)[0].asked === true
          && line(13)[0].asked === false, JSON.stringify({ p, extra: round.extra }));
      fake.vaultFull = [char(11, 'Pilot One', std), char(12, 'Ąśka Test', [...std, ...CORP]), char(13, 'Pilot Three', [...std, ...CORP6])];
      fake.finishWait(round.roundId, { character: char(12, 'Ąśka Test', [...std, ...CORP]) }); await tick(); await tick(); await tick();
      check('VM4-gained-after: after the round the vault holds the seven for that character, its group is on and nothing is left; the other is untouched',
        line(12)[0].on === true && (a.svc.optionalLacking(12, 'assets') ?? ['x']).length === 0 && line(13)[0].on === false && same(a.svc.optionalLacking(13, 'assets') ?? [], [CBP])
          && a.svc.queue().every(i => i.state === 'done') && begins(fake).length === 1, JSON.stringify([line(12), line(13)]));
    }
    // VM4-not-now: Not now on the update leaves corporation blueprints declined: the grant keeps the six, and the character's group stays on with six
    {
      const fake = new FakeCynod();
      fake.vaultFull = [char(12, 'Ąśka Test', [...std, ...CORP6])];
      const a = build({ fake, grants: [grantOf('assets', 'all', [ASSETS, ...CORP6], [...CORP, BP])] }); // optional lists all eight; only the six granted
      await a.svc.init();
      await a.svc.ensureScopes({ pluginId: 'assets' });
      const o = a.svc.characters()[0].optional;
      check('VM4-not-now: with corporation blueprints and blueprint details declined the group stays on with its six scopes and no other line shows',
        o.length === 1 && o[0].group === 'corporation data' && same(o[0].scopes, CORP6) && o[0].on === true && (a.svc.optionalLacking(12, 'assets') ?? ['x']).length === 0, JSON.stringify(o));
    }
    // VM4-reads: a plugin holding corporation data (seven) and blueprint details: a plugin's re-authorisation (reads) asks the missing scopes of
    // both groups it holds and never write_fittings; Turn on of one group asks only that group's missing scopes; a declined group is never asked.
    {
      const fake = new FakeCynod();
      fake.vaultFull = [char(11, 'Pilot One', std), char(12, 'Ąśka Test', [...std, ...CORP6])];
      const all8 = grantOf('assets', 'all', [ASSETS, ...CORP, BP], [...CORP, BP]);
      const withWrite = grantOf('acme.both', 'all', [ASSETS, ...CORP, BP, WF], [...CORP, BP, WF]);
      const a = build({ fake, grants: [all8, withWrite] });
      await a.svc.init();
      await a.svc.ensureScopes();
      const lines12 = a.svc.characters().find(c => c.id === 12)!.optional.filter(o => o.pluginId === 'assets').map(o => `${o.group}:${o.scopes.length}:${o.on}`);
      check('VM4-reads-lines: the plugin has one line per group it holds, in its manifest order (corporation data, blueprint details)',
        lines12.join() === 'corporation data:7:false,blueprint details:1:false', lines12.join());
      check('VM4-reads: the plugin\'s re-authorisation asks the missing scopes of both groups it holds (corporation blueprints and blueprint details), no write scope',
        same(a.svc.optionalLacking(12, 'assets', { reads: true }) ?? [], [CBP, BP]) && same(a.svc.optionalLacking(11, 'assets', { reads: true }) ?? [], [...CORP, BP])
          && same(a.svc.optionalLacking(12, 'acme.both', { reads: true }) ?? [], [CBP, BP]) && (a.svc.optionalLacking(12, 'acme.both', { reads: true }) ?? []).every(s => (esiScopes.allRead as string[]).includes(s)),
        JSON.stringify([a.svc.optionalLacking(12, 'assets', { reads: true }), a.svc.optionalLacking(12, 'acme.both', { reads: true })]));
      check('VM4-turnon-group: Turn on of blueprint details asks only the character\'s blueprints; of corporation data only that group\'s missing scopes',
        same(a.svc.optionalLacking(12, 'assets', { group: 'blueprint details' }) ?? [], [BP]) && same(a.svc.optionalLacking(12, 'assets', { group: 'corporation data' }) ?? [], [CBP])
          && same(a.svc.optionalLacking(11, 'assets', { group: 'corporation data' }) ?? [], CORP) && same(a.svc.optionalLacking(12, 'acme.both', { group: 'saving fittings' }) ?? [], [WF]));
      a.grants.list = [grantOf('assets', 'all', [ASSETS, ...CORP], [...CORP, BP])]; // blueprint details declined (Not now on its row)
      await a.svc.ensureScopes();
      check('VM4-reads-declined: with blueprint details declined the re-authorisation asks only the corporation scope; blueprint details has no line and no Turn on',
        same(a.svc.optionalLacking(12, 'assets', { reads: true }) ?? [], [CBP]) && same(a.svc.optionalLacking(12, 'assets', { group: 'blueprint details' }) ?? ['x'], [])
          && a.svc.characters().find(c => c.id === 12)!.optional.every(o => o.group !== 'blueprint details'), JSON.stringify(a.svc.optionalLacking(12, 'assets', { reads: true })));
    }
    // ---- Structure markets, a per-character group outside allRead ----------------------------------------------------------------
    // VP5c-reads is the discriminating test: a plugin holding corporation data and structure markets. Its re-authorisation for
    // its reads (characters.open with reauth: true) asks only the corporation scopes: the reads filter drops scopes outside allRead, so structure_markets is
    // asked only by the user's Turn on of its group (or a plugin's characters.open({ characterId }) for that one character).
    {
      const fake = new FakeCynod();
      fake.vaultFull = [char(11, 'Pilot One', std), char(12, 'Pilot Two', [...std, ...CORP6])];
      const a = build({ fake, grants: [grantOf('assets', 'all', [ASSETS, ...CORP, SM], [...CORP, SM])] });
      await a.svc.init();
      const r0 = await a.svc.ensureScopes({ pluginId: 'assets' });
      const line = (id: number) => a.svc.characters().find(c => c.id === id)!.optional.filter(o => o.pluginId === 'assets').map(o => `${o.group}:${o.scopes.join('+')}:${o.on}`);
      check('VP5c-no-fan-out: holding structure markets queues nobody and asks no character; each character gets its own off line after corporation data',
        r0.added === 0 && a.svc.queue().length === 0 && begins(fake).length === 0 && a.svc.characters().every(c => !c.missing.includes(SM))
          && line(11).join() === `corporation data:${CORP.join('+')}:false,structure markets:${SM}:false` && line(12).join() === `corporation data:${CORP.join('+')}:false,structure markets:${SM}:false`,
        JSON.stringify([r0, line(11), line(12)]));
      const reads12 = a.svc.optionalLacking(12, 'assets', { reads: true }), reads11 = a.svc.optionalLacking(11, 'assets', { reads: true });
      check('VP5c-reads: the plugin\'s re-authorisation (reads) asks only the corporation scopes, never structure_markets, though both groups are held and lacking',
        perCharacterGroupOf(SM) === 'structure markets' && same(a.svc.optionalLacking(12, 'assets') ?? [], [CBP, SM])
          && same(reads12 ?? [], [CBP]) && same(reads11 ?? [], CORP) && ![...(reads12 ?? []), ...(reads11 ?? [])].includes(SM),
        JSON.stringify([a.svc.optionalLacking(12, 'assets'), reads12, reads11]));
      check('VP5c-turnon: Turn on for structure markets asks only structure_markets, of each character; Turn on for corporation data never asks it',
        same(a.svc.optionalLacking(12, 'assets', { group: 'structure markets' }) ?? [], [SM]) && same(a.svc.optionalLacking(11, 'assets', { group: 'structure markets' }) ?? [], [SM])
          && same(a.svc.optionalLacking(12, 'assets', { group: 'corporation data' }) ?? [], [CBP]));
      const round = await a.svc.startReauthFor(12, true, a.svc.optionalLacking(12, 'assets', { group: 'structure markets' }) ?? [], 'assets');
      const p = begins(fake)[0];
      check('VP5c-turnon-round: one round for that character asks its held scopes plus structure_markets, nothing else; the other character is not asked',
        round.code === undefined && begins(fake).length === 1 && p.expect === 12 && same(p.scopes.filter(x => !std.includes(x)), [...CORP6, SM]) && same(round.extra ?? [], [SM]),
        JSON.stringify({ p, extra: round.extra }));
      fake.vaultFull = [char(11, 'Pilot One', std), char(12, 'Pilot Two', [...std, ...CORP6, SM])];
      fake.finishWait(round.roundId, { character: char(12, 'Pilot Two', [...std, ...CORP6, SM]) }); await tick(); await tick(); await tick();
      check('VP5c-after: after the round structure markets is on for that character only; corporation data still lacks one scope; nothing else queued',
        line(12).join() === `corporation data:${CORP.join('+')}:false,structure markets:${SM}:true` && line(11).join() === `corporation data:${CORP.join('+')}:false,structure markets:${SM}:false`
          && same(a.svc.optionalLacking(12, 'assets', { reads: true }) ?? [], [CBP]) && begins(fake).length === 1, JSON.stringify([line(12), line(11)]));
      // m4-2b: All read-only scopes holds the corporation scopes but not structure_markets, so only the structure markets line stays; Everything holds all
      await a.svc.setBundle('allRead');
      const underAllRead = [line(11), line(12)];
      await a.svc.setBundle('everything');
      const underEverything = [line(11), line(12)];
      await a.svc.setBundle('standard');
      check('VP5c-bundles: under All read-only scopes only the structure markets line is drawn (on for the character that turned it on); under Everything no line',
        underAllRead[0].join() === `structure markets:${SM}:false` && underAllRead[1].join() === `structure markets:${SM}:true` && underEverything.every(l => l.length === 0),
        JSON.stringify([underAllRead, underEverything]));
    }
  }
  // VS-no-progress-codes
  check('VS-no-progress-codes', NO_PROGRESS_CODES.size === 5 && ['keychain_unavailable', 'port_busy', 'sso_unavailable', 'vault_corrupt', 'internal'].every(c => NO_PROGRESS_CODES.has(c)) && !NO_PROGRESS_CODES.has('timeout'));
  void (undefined as unknown as Round);
}

main().then(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  const leaks = nameLeaks();
  check('VS-no-names-in-output', leaks.length === 0, leaks.join('; '));
  suite.end();
  if (process.exitCode) process.exit();
});
