// Node-only self-test of the ESI fitting write core (no Electron): node dist/selftest-esiwrite.js
// The real Dispatcher and registerEsiWrite over a FakeCynod, a fake confirmation and a fake clock. Fake characters and ids only.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { emptyGranted } from './grants';
import type { Granted } from './grants';
import type { ManifestV1 } from './manifest';
import { Dispatcher } from './hostapi/registry';
import type { CallCtx, PageRef, Reply } from './hostapi/registry';
import { GestureCredits } from './gesture';
import { FakeCynod } from './hostapi/fakecynod';
import { installNameGuard } from './nameguard';
import { callTimeout } from './cynod';
import {
  ARM_MS, ConfirmPress, ESI_WRITE_METHODS, ITEM_INFO_MAX, ITEM_NAMES_CALLER, ITEM_NAMES_MS, MAX_MARKS, ONLY_INVISIBLE, PRESS_MS, READ_SCOPE, SENT_NO_ANSWER, WRITE_SCOPE, checkFitting, cleanShown,
  RECENT_MS, clipInvisible, engineItemNames, esiWriteTexts, esiWriteView, registerEsiWrite, shownName, writeFailure,
} from './hostapi/esiwrite';
import type { DeleteOutcome, EsiConfirmHandle, EsiWriteConfirm, EsiWriteDeps, SaveOutcome } from './hostapi/esiwrite';
import type { EsiFittingDeleteResult, EsiFittingSaveResult } from '@eve-cyno/plugin-api';
import { PromptQueue } from './prompts';
import { EsiConfirms, esiWritePrompt } from './hostui/esiconfirm';
import { PromptUi } from './hostui/prompt';
import { HostUiServer } from './hostui/server';
import type { PromptView } from '../shared/hostui';
import { selftest } from './selfcheck';

/** Compile-time: A and B are the same type. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

const nameLeaks = installNameGuard();
const suite = selftest('esiwrite');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const j = (v: unknown) => JSON.stringify(v);

// A call that never settles (a confirmation left open in 'hold' mode, for example) leaves no timer, so Node would end the run early with exit 0
// and the checks after it would never run. Two guards: every call races a real timer (SETTLE_MS) and settles as `never_settled`, which fails its
// check; and a run that ends before main finished prints FAIL and exits 1.
const SETTLE_MS = 2_000;
const settles = (p: Promise<Reply>, method: string): Promise<Reply> => {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<Reply>(res => { timer = setTimeout(() => res({ id: 0, error: { code: 'never_settled', message: `${method} did not settle within ${SETTLE_MS} ms` } } as unknown as Reply), SETTLE_MS); });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
};
let finished = false;
process.on('beforeExit', () => {
  if (finished) return;
  console.log('FAIL selftest-esiwrite ended before main finished: a call never settled');
  process.exitCode = 1;
});

const PLUGIN = 'dev.test.fit';
const SHIP = 9001, MOD = 9002, DRONE = 9003, RIG = 9004, NONAME = 9099;
const NAMES = new Map<number, string>([[SHIP, 'Hull A'], [MOD, 'Module B'], [DRONE, 'Drone C'], [RIG, 'Rig ‮D']]);
const OLD_ID = 700_001;
const manifest = (over: Partial<{ name: string; esi: string[]; optional: string[]; id: string }> = {}): ManifestV1 => ({
  id: over.id ?? PLUGIN, name: over.name ?? 'Fit manager', version: '1.0.0', esiCompatibilityDate: '2020-01-01',
  permissions: { characters: 'all', esi: over.esi ?? [READ_SCOPE], optional: { esi: over.optional ?? [WRITE_SCOPE] } }, contributes: {},
} as unknown as ManifestV1);
const grant = (over: Partial<Granted> = {}): Granted => ({ ...emptyGranted(), characters: 'all', esi: [READ_SCOPE, WRITE_SCOPE], ...over });
const fitting = (over: Record<string, unknown> = {}) => ({
  name: 'Draft one', description: 'A test fit', ship_type_id: SHIP,
  items: [{ type_id: DRONE, flag: 'DroneBay', quantity: 5 }, { type_id: MOD, flag: 'HiSlot1', quantity: 1 }, { type_id: MOD, flag: 'HiSlot0', quantity: 1 }, { type_id: RIG, flag: 'RigSlot0', quantity: 1 }],
  ...over,
});
const READ = [{ fitting_id: OLD_ID, name: 'Old ⁦one', description: 'kept', ship_type_id: SHIP, items: [{ type_id: MOD, flag: 'MedSlot0', quantity: 1 }, { type_id: NONAME, flag: 'Cargo', quantity: 3 }] }];

type Mode = 'go' | 'cancel' | 'reject' | 'hold' | 'press';
type Rig = {
  d: Dispatcher; cynod: FakeCynod; credits: GestureCredits; clock: { t: number }; reqs: EsiWriteConfirm[]; log: string[]; mode: Mode; held: ((a: 'go' | 'cancel') => void)[];
  press: ConfirmPress[]; marked: boolean; stale: boolean; names: number[][];
  call(method: string, params: unknown, o?: { g?: Granted; m?: ManifestV1; page?: PageRef }): Promise<Reply>;
  writes(): string[]; give(): void; giveNow(): void;
};
function rig(): Rig {
  const clock = { t: 1_000_000 };
  const d = new Dispatcher({ now: () => clock.t });
  const cynod = new FakeCynod();
  const at = '2026-01-01T00:00:00Z';
  cynod.vaultFull = [
    { id: 1, name: 'One', scopes: [READ_SCOPE, WRITE_SCOPE], addedAt: at, refreshedAt: at },
    { id: 2, name: 'Two', scopes: [READ_SCOPE], addedAt: at, refreshedAt: at }, // no write scope on the token
    { id: 3, name: 'Three', scopes: [WRITE_SCOPE], addedAt: at, refreshedAt: at }, // write, no read
    { id: 4, name: 'Four', scopes: [READ_SCOPE, WRITE_SCOPE], addedAt: at, refreshedAt: at, needsReauth: true },
  ];
  cynod.handlers['esi.get'] = p => ({ status: 200, body: (p as { characterId: number }).characterId === 1 ? READ : [], pages: null, fromCache: false });
  const credits = new GestureCredits(() => clock.t);
  const r: Rig = {
    d, cynod, credits, clock, reqs: [], log: [], mode: 'go', held: [], press: [], marked: true, stale: false, names: [],
    call: (method, params, o = {}) => {
      clock.t += 5;
      const ctx: CallCtx = { manifest: o.m ?? manifest(), granted: o.g ?? grant(), cynod, emit: () => {}, ...(o.page ? { page: o.page } : {}) };
      return settles(d.dispatch(ctx, { id: ++n, method, params }), method);
    },
    writes: () => cynod.calls.filter(c => c.method === 'esi.saveFitting' || c.method === 'esi.deleteFitting').map(c => c.method),
    // give(): the time since the last write is long (the host's memory of written and deleted fittings, RECENT_MS, has lapsed); giveNow(): no time passes.
    give: () => { clock.t += RECENT_MS + 1000; credits.grant(PLUGIN); },
    giveNow: () => { credits.grant(PLUGIN); },
  };
  let n = 0;
  const deps: EsiWriteDeps = {
    mainCredits: () => credits,
    perCharacter: s => r.marked && s === WRITE_SCOPE,
    itemNames: async ids => { r.names.push([...ids]); return NAMES; },
    confirm: (req): EsiConfirmHandle => {
      r.reqs.push(req);
      r.log.push('open');
      const answer = new Promise<'go' | 'cancel'>((resolve, reject) => {
        if (r.mode === 'go' || r.mode === 'cancel') resolve(r.mode);
        else if (r.mode === 'reject') reject(Object.assign(new Error('prompt cancelled'), { code: 'unavailable' }));
        else if (r.mode === 'hold') r.held.push(resolve);
        else {
          // 'press': the confirmation as the engine wires it: answers count only through a ConfirmPress on the fake clock.
          const p = new ConfirmPress(() => clock.t);
          p.arm();
          r.press.push(p);
          r.held.push(a => { if (p.answer(a, true)) resolve(a); });
          (r as unknown as { untrusted: (a: 'go') => void }).untrusted = a => { if (p.answer(a, false)) resolve(a); };
        }
      });
      return { answer, saving: () => r.log.push('saving'), close: () => r.log.push('close') };
    },
    begin: () => { const was = r.stale; return { stale: () => r.stale !== was }; },
  };
  registerEsiWrite(d, { ...deps, now: () => clock.t });
  return r;
}
const code = (x: Reply) => x.error?.code ?? 'ok';
const err = (x: Reply) => (x.error ? `${x.error.code}|${x.error.message}` : `ok ${j(x.result)}`);
const tick = () => new Promise(res => setImmediate(res));

async function main() {
  // ---- params -------------------------------------------------------------------------------------------------------------------------------
  {
    const t = rig();
    t.give();
    const cases: [string, unknown][] = [
      ['not an object', 'x'], ['no fitting', { characterId: 1 }], ['string id', { characterId: '1', fitting: fitting() }], ['id 0', { characterId: 0, fitting: fitting() }],
      ['name 51', { characterId: 1, fitting: fitting({ name: 'n'.repeat(51) }) }], ['name empty', { characterId: 1, fitting: fitting({ name: '' }) }],
      ['name only controls', { characterId: 1, fitting: fitting({ name: '‮\u0007' }) }], ['description 501', { characterId: 1, fitting: fitting({ description: 'd'.repeat(501) }) }],
      ['ship 0', { characterId: 1, fitting: fitting({ ship_type_id: 0 }) }], ['ship 1.5', { characterId: 1, fitting: fitting({ ship_type_id: 1.5 }) }],
      ['no items', { characterId: 1, fitting: fitting({ items: [] }) }], ['513 items', { characterId: 1, fitting: fitting({ items: Array.from({ length: 513 }, () => ({ type_id: MOD, flag: 'Cargo', quantity: 1 })) }) }],
      ['flag Invalid', { characterId: 1, fitting: fitting({ items: [{ type_id: MOD, flag: 'Invalid', quantity: 1 }] }) }], ['flag HiSlot8', { characterId: 1, fitting: fitting({ items: [{ type_id: MOD, flag: 'HiSlot8', quantity: 1 }] }) }],
      ['quantity 0', { characterId: 1, fitting: fitting({ items: [{ type_id: MOD, flag: 'Cargo', quantity: 0 }] }) }],
      ['a plugin name on an item', { characterId: 1, fitting: fitting({ items: [{ type_id: MOD, flag: 'Cargo', quantity: 1, name: 'Fake name' }] }) }],
      ['an extra fitting key', { characterId: 1, fitting: { ...fitting(), shipName: 'Fake hull' } }], ['no description key', { characterId: 1, fitting: { name: 'a', ship_type_id: SHIP, items: [{ type_id: MOD, flag: 'Cargo', quantity: 1 }] } }],
      ['path', { characterId: 1, fitting: fitting(), path: '/characters/1/fittings' }], ['method', { characterId: 1, fitting: fitting(), method: 'PUT' }], ['url', { characterId: 1, fitting: fitting(), url: 'https://x' }],
      ['replaces 0', { characterId: 1, fitting: fitting(), replaces: 0 }],
    ];
    const bad = await Promise.all(cases.map(([, p]) => t.call('esi.saveFitting', p)));
    const delBad = await Promise.all([{ characterId: 1 }, { characterId: 1, fittingId: -1 }, { characterId: 1, fittingId: 5, path: '/x' }, { characterId: 1, fittingId: 5, method: 'POST' }].map(p => t.call('esi.deleteFitting', p)));
    check('D-fitsave-bad-params-keeps-credit: every bad param is bad_params, before any sidecar call or engine start (no item names asked), and the press is kept',
      bad.every(x => code(x) === 'bad_params') && delBad.every(x => code(x) === 'bad_params') && t.cynod.calls.length === 0 && t.credits.has(PLUGIN) && t.names.length === 0,
      cases.filter((_, i) => code(bad[i]) !== 'bad_params').map(([l]) => l).join(', ') || j(delBad.map(code)));
    const emoji = '\u{1F680}'.repeat(50);
    check('D-fitsave-counts-code-points: 50 emoji (100 UTF-16 units) is a valid name, 50 + 1 is not',
      checkFitting(fitting({ name: emoji }))?.name === emoji && checkFitting(fitting({ name: emoji + 'x' })) === null && checkFitting(fitting({ description: '\u{1F680}'.repeat(500) })) !== null);

    // cynod's checkFitting (fittings.go) refuses a name that strings.TrimSpace leaves empty and any id or quantity above math.MaxInt32; the host
    // refuses the same before the press is spent, so cynod's bad_params (which the host would pass on as unavailable) never comes back.
    const BIG = 2 ** 31;
    const item = (over: Record<string, unknown>) => [{ type_id: MOD, flag: 'Cargo', quantity: 1, ...over }];
    const mirror: [string, unknown][] = [
      ['name a space', fitting({ name: ' ' })], ['name NBSP', fitting({ name: '\u00a0' })], ['name U+3000', fitting({ name: '\u3000' })],
      ['name RLO and a space', fitting({ name: '\u202e ' })], ['name tab and U+2028', fitting({ name: '\t\u2028' })],
      ['ship 2^31', fitting({ ship_type_id: BIG })], ['type_id 2^31', fitting({ items: item({ type_id: BIG }) })], ['quantity 2^31', fitting({ items: item({ quantity: BIG }) })],
    ];
    const mirrored = await Promise.all(mirror.map(([, f]) => { t.give(); return t.call('esi.saveFitting', { characterId: 1, fitting: f }); }));
    const edge = checkFitting(fitting({ ship_type_id: BIG - 1, items: item({ type_id: BIG - 1, quantity: BIG - 1 }) }));
    check('D-fitsave-mirrors-cynod: a name blank after cleaning (space, NBSP, U+3000, RLO and a space) and an id or quantity above 2^31 - 1 are bad_params, credit kept; 2^31 - 1 and a padded name pass; U+FEFF alone (not white space to Go) is clipped as invisible, so blank',
      mirrored.every(x => code(x) === 'bad_params') && t.cynod.calls.length === 0 && t.credits.has(PLUGIN) && t.names.length === 0 && edge !== null && edge.ship_type_id === BIG - 1 &&
      checkFitting(fitting({ name: ' a ' }))?.name === ' a ' && checkFitting(fitting({ name: '\ufeff' })) === null,
      mirror.filter((_, i) => code(mirrored[i]) !== 'bad_params').map(([l]) => l).join(', '));
  }

  // ---- 1 main page, 3 credit, one call one credit ---------------------------------------------------------------------------------------------
  {
    const t = rig();
    t.give();
    const overlay = await t.call('esi.saveFitting', { characterId: 1, fitting: fitting() }, { page: { key: 'overlay:1', overlayId: 1 } });
    check('D-fitsave-main-only: an overlay page is refused before the credit is touched', code(overlay) === 'not_permitted' && t.credits.has(PLUGIN) && t.cynod.calls.length === 0 && t.names.length === 0, err(overlay));
    const t2 = rig();
    const none = await t2.call('esi.saveFitting', { characterId: 1, fitting: fitting() });
    const noneDel = await t2.call('esi.deleteFitting', { characterId: 1, fittingId: OLD_ID });
    check('D-fitsave-no-gesture: no main-page credit is not_permitted "no user gesture", before the vault is read (save and delete)',
      err(none) === 'not_permitted|no user gesture' && err(noneDel) === 'not_permitted|no user gesture' && t2.cynod.calls.length === 0 && t2.reqs.length === 0 && t2.names.length === 0);
    const saved = await t.call('esi.saveFitting', { characterId: 1, fitting: fitting() });
    const again = await t.call('esi.saveFitting', { characterId: 1, fitting: fitting() });
    check('D-fitsave-one-call-one-credit: a save spends the credit, the next call without a new press is refused, one write in all',
      (saved.result as { status?: string })?.status === 'saved' && err(again) === 'not_permitted|no user gesture' && j(t.writes()) === j(['esi.saveFitting']) && t.names.length === 1, `${err(saved)} ${err(again)}`);
    t.give();
    t.clock.t += 1_100; // the 1 s credit ran out
    check('D-fitsave-old-gesture: a credit older than 1 s does not open the confirmation', err(await t.call('esi.saveFitting', { characterId: 1, fitting: fitting() })) === 'not_permitted|no user gesture' && t.reqs.length === 1 && t.names.length === 1);
  }

  // ---- 4 manifest, grant and the per-character mark --------------------------------------------------------------------------------------------
  {
    const t = rig();
    t.give();
    const p = { characterId: 1, fitting: fitting() };
    const declined = await t.call('esi.saveFitting', p, { g: grant({ esi: [READ_SCOPE] }) });
    const undeclared = await t.call('esi.saveFitting', p, { m: manifest({ optional: [] }) });
    const required = await t.call('esi.saveFitting', p, { m: manifest({ esi: [READ_SCOPE, WRITE_SCOPE], optional: [] }) });
    const both = await t.call('esi.saveFitting', p, { m: manifest({ esi: [READ_SCOPE, WRITE_SCOPE], optional: [WRITE_SCOPE] }) });
    check('D-fitsave-manifest-scope: write_fittings optional but declined, not declared, or in the plain esi list: not_permitted, credit kept, no vault read',
      [declined, undeclared, required, both].every(x => err(x) === 'not_permitted|the plugin may not save fittings') && t.credits.has(PLUGIN) && t.cynod.calls.length === 0 && t.names.length === 0,
      [declined, undeclared, required, both].map(err).join(' / '));
    t.marked = false;
    const unmarked = await t.call('esi.saveFitting', p);
    check('D-fitsave-per-character-mark: a registry that does not mark write_fittings per character (L8-14 missing) refuses: unavailable, credit kept',
      err(unmarked) === 'unavailable|saving fittings is not set up on this host' && t.credits.has(PLUGIN) && t.cynod.calls.length === 0 && t.names.length === 0, err(unmarked));
    t.marked = true;
    const noRead = await t.call('esi.saveFitting', { ...p, replaces: OLD_ID }, { g: grant({ esi: [WRITE_SCOPE] }) });
    const readOptional = await t.call('esi.saveFitting', { ...p, replaces: OLD_ID }, { m: manifest({ esi: [], optional: [WRITE_SCOPE, READ_SCOPE] }) });
    const delNoRead = await t.call('esi.deleteFitting', { characterId: 1, fittingId: OLD_ID }, { g: grant({ esi: [WRITE_SCOPE] }) });
    const want = `not_permitted|replacing or deleting a fitting needs ${READ_SCOPE}`;
    check('D-fitsave-read-scope-for-replace: a replace or a delete without read_fittings in permissions.esi and granted is not_permitted, credit kept',
      err(noRead) === want && err(readOptional) === want && err(delNoRead) === want && t.credits.has(PLUGIN) && t.cynod.calls.length === 0 && t.names.length === 0, [noRead, readOptional, delNoRead].map(err).join(' / '));
    const plain = await t.call('esi.saveFitting', p, { g: grant({ esi: [WRITE_SCOPE] }), m: manifest({ esi: [] }) });
    check('D-fitsave-plain-save-no-read: a plain save needs no read_fittings', (plain.result as { status?: string })?.status === 'saved', err(plain));
  }

  // ---- 5 character, 6 token --------------------------------------------------------------------------------------------------------------
  {
    const t = rig();
    t.give();
    const p = (characterId: number, extra: Record<string, unknown> = {}) => ({ characterId, fitting: fitting(), ...extra });
    const unknown = await t.call('esi.saveFitting', p(99));
    const unselected = await t.call('esi.saveFitting', p(2), { g: grant({ characters: 'selected', selected: [1] }) });
    const delUnknown = await t.call('esi.deleteFitting', { characterId: 99, fittingId: OLD_ID });
    check('D-fitsave-unknown-character: a character the vault does not hold, or one outside the grant, is not_found "character", credit kept',
      [unknown, unselected, delUnknown].every(x => err(x) === 'not_found|character') && t.credits.has(PLUGIN) && t.writes().length === 0 && t.reqs.length === 0 && t.names.length === 0);
    const noWrite = await t.call('esi.saveFitting', p(2));
    const dead = await t.call('esi.saveFitting', p(4));
    const noReadToken = await t.call('esi.saveFitting', p(3, { replaces: OLD_ID }));
    const delNoReadToken = await t.call('esi.deleteFitting', { characterId: 3, fittingId: OLD_ID });
    check('D-fitsave-token-scope: the token lacks write_fittings, needs a sign-in, or lacks read_fittings for a replace or delete: needs_reauth, credit kept, nothing opened',
      [noWrite, dead, noReadToken, delNoReadToken].every(x => j(x.result) === j({ status: 'needs_reauth' })) && t.credits.has(PLUGIN) && t.writes().length === 0 && t.reqs.length === 0 && t.names.length === 0,
      [noWrite, dead, noReadToken, delNoReadToken].map(err).join(' / '));
    const plain3 = await t.call('esi.saveFitting', p(3));
    check('D-fitsave-token-write-only: a plain save for a token with write_fittings alone goes ahead', (plain3.result as { status?: string })?.status === 'saved', err(plain3));
  }

  // ---- 8 one open, 9 consume, 7 the host's read ---------------------------------------------------------------------------------------------
  {
    const t = rig();
    t.mode = 'hold';
    t.give();
    const first = t.call('esi.saveFitting', { characterId: 1, fitting: fitting() });
    for (let i = 0; i < 5 && t.reqs.length === 0; i++) await tick();
    t.give();
    const second = await t.call('esi.saveFitting', { characterId: 1, fitting: fitting() });
    const delSecond = await t.call('esi.deleteFitting', { characterId: 1, fittingId: OLD_ID });
    check('D-fitsave-one-open: a second call while the confirmation is open is rate_limited and keeps its credit; no second confirmation',
      err(second) === 'rate_limited|a fitting write of this plugin is open' && code(delSecond) === 'rate_limited' && t.credits.has(PLUGIN) && t.reqs.length === 1 && t.names.length === 1, `${err(second)} ${err(delSecond)}`);
    t.held.shift()?.('go');
    const r1 = await first;
    const third = t.call('esi.saveFitting', { characterId: 1, fitting: fitting() });
    for (let i = 0; i < 5 && t.reqs.length < 2; i++) await tick();
    t.held.shift()?.('cancel');
    const r3 = await third;
    check('D-fitsave-one-open-ends: once the first is answered, the next call (the press kept) opens its own confirmation',
      (r1.result as { status?: string })?.status === 'saved' && t.reqs.length === 2 && j(r3.result) === j({ status: 'cancelled' }) && j(t.writes()) === j(['esi.saveFitting']), `${err(r1)} ${err(r3)}`);

    const u = rig();
    u.give();
    const missing = await u.call('esi.saveFitting', { characterId: 1, fitting: fitting(), replaces: 123 });
    const delMissing = (u.give(), await u.call('esi.deleteFitting', { characterId: 1, fittingId: 123 }));
    check('D-fitsave-replace-not-found: an id that is not among the host\'s read of the fittings is not_found, nothing opened or written; the read is the plugin\'s esi.get of the character\'s fittings',
      err(missing) === 'not_found|fitting' && err(delMissing) === 'not_found|fitting' && u.reqs.length === 0 && u.writes().length === 0 && u.names.length === 0 &&
      j(u.cynod.calls.find(c => c.method === 'esi.get')?.params) === j({ characterId: 1, path: '/characters/1/fittings', granted: [READ_SCOPE, WRITE_SCOPE], pluginId: PLUGIN, pluginVersion: '1.0.0', compatDate: '2020-01-01' }),
      `${err(missing)} ${err(delMissing)}`);
    const v = rig();
    v.give();
    v.cynod.handlers['esi.get'] = () => { throw { code: 'scope_missing', message: 'x' }; };
    const reauthRead = await v.call('esi.deleteFitting', { characterId: 1, fittingId: OLD_ID });
    v.give();
    v.cynod.handlers['esi.get'] = () => ({ status: 200, body: [{ fitting_id: 'x' }] });
    const garbled = await v.call('esi.deleteFitting', { characterId: 1, fittingId: OLD_ID });
    check('D-fitsave-read-failures: ESI refusing the read gives needs_reauth; a read the host cannot understand is unavailable; nothing opened',
      j(reauthRead.result) === j({ status: 'needs_reauth' }) && err(garbled) === 'unavailable|the fittings could not be read' && v.reqs.length === 0 && v.writes().length === 0 && v.names.length === 0, `${err(reauthRead)} ${err(garbled)}`);

    // The accepted deviation (esiwrite.ts header): the host's read of the fittings runs after the credit is consumed. A read that takes 1.1 s,
    // longer than the 1 s credit lives, still opens the confirmation when it is back, and the press in it writes; the credit is spent either way, so the plugin
    // needs a new press for its next call. Were the read run before the consume (the order the other way round), this slow read would end in
    // 'no user gesture' and nothing would open.
    const w = rig();
    w.cynod.handlers['esi.get'] = p => { w.clock.t += 1_100; return { status: 200, body: (p as { characterId: number }).characterId === 1 ? READ : [], pages: null, fromCache: false }; };
    w.give();
    const slowReplace = await w.call('esi.saveFitting', { characterId: 1, fitting: fitting(), replaces: OLD_ID });
    const spent = !w.credits.has(PLUGIN);
    w.give();
    const slowDelete = await w.call('esi.deleteFitting', { characterId: 1, fittingId: OLD_ID });
    check('D-fitsave-slow-read: a fittings read that outlasts the 1 s credit still opens B2 and the press writes (the credit was consumed before the read)',
      j(slowReplace.result) === j({ status: 'saved', fittingId: 500_001, old: 'deleted' }) && j(slowDelete.result) === j({ status: 'deleted' }) && spent && !w.credits.has(PLUGIN) &&
      w.reqs.length === 2 && j(w.writes()) === j(['esi.saveFitting', 'esi.deleteFitting', 'esi.deleteFitting']), `${err(slowReplace)} ${err(slowDelete)} ${j(w.writes())}`);
  }

  // ---- 10 the confirmation request --------------------------------------------------------------------------------------------------------
  {
    const t = rig();
    t.give();
    await t.call('esi.saveFitting', { characterId: 1, fitting: fitting({ name: 'A‮b⁦c\u0007<b>', description: 'x‏y\u0085z<i>' }) }, { m: manifest({ name: 'Fit ‮manager' }) });
    const r = t.reqs[0];
    check('D-fitsave-character-name-from-vault: the request names the vault\'s character, and only host fields are in it',
      r?.characterName === 'One' && r.characterId === 1 && r.pluginId === PLUGIN && j(Object.keys(r).sort()) === j(['action', 'characterId', 'characterName', 'fitting', 'pluginId', 'pluginName']), j(r));
    check('D-fitsave-clean-text: plugin name, fitting name and description lose U+202E, U+2066, U+200F, U+0007 and U+0085; <b> stays plain characters',
      r?.pluginName === 'Fit manager' && r.fitting.name === 'Abc<b>' && r.fitting.description === 'xyz<i>', j(r));
    const sent = t.cynod.calls.find(c => c.method === 'esi.saveFitting')?.params as { name?: string; description?: string } | undefined;
    check('D-fitsave-written-as-shown: what is written is the cleaned name and description B2 showed', sent?.name === 'Abc<b>' && sent.description === 'xyz<i>', j(sent));
    check('D-fitsave-lines-every-item: one line per item, named by the host, in B2\'s slot order (high by slot number, rig, drones), ship named by the host',
      j(r?.fitting.lines) === j([{ slot: 'high', quantity: 1, name: 'Module B' }, { slot: 'high', quantity: 1, name: 'Module B' }, { slot: 'rig', quantity: 1, name: 'Rig D' }, { slot: 'drones', quantity: 5, name: 'Drone C' }]) &&
      r.fitting.shipName === 'Hull A' && j(t.names[0]?.slice().sort()) === j([SHIP, MOD, DRONE, RIG].sort()) && r.action === 'save' && r.old === undefined, j(r?.fitting));
    t.give();
    await t.call('esi.saveFitting', { characterId: 1, fitting: fitting(), replaces: OLD_ID });
    t.give();
    await t.call('esi.deleteFitting', { characterId: 1, fittingId: OLD_ID });
    const [, rep, del] = t.reqs;
    check('D-fitsave-replace-request: a replace names the old fitting as the host read it, cleaned, with its ship as the host names it (review L1); the old ship is among the names asked',
      rep?.action === 'replace' && j(rep.old) === j({ name: 'Old one', shipName: 'Hull A' }) && t.names[1]?.includes(SHIP) === true, j(rep));
    // The engine does not know the old fitting's ship: the old fitting is named alone (nothing invented, no "Unknown item" in the replace line).
    t.cynod.handlers['esi.get'] = () => ({ status: 200, body: [{ ...READ[0], ship_type_id: NONAME }], pages: null, fromCache: false });
    t.give();
    await t.call('esi.saveFitting', { characterId: 1, fitting: fitting(), replaces: OLD_ID });
    t.cynod.handlers['esi.get'] = p => ({ status: 200, body: (p as { characterId: number }).characterId === 1 ? READ : [], pages: null, fromCache: false });
    const repNoShip = t.reqs[3];
    check('D-fitsave-replace-request: an old ship the engine does not know leaves shipName out; the replace line names the old fitting alone',
      j(repNoShip?.old) === j({ name: 'Old one' }) && repNoShip !== undefined && esiWriteTexts(repNoShip).thenDeletes === 'Then deletes ‘Old one’ from One.' && t.names[3]?.includes(NONAME) === true,
      j(repNoShip?.old));
    check('D-fitdelete-request: a delete shows the fitting as the host read it: its name, ship and lines, an unknown type as the host\'s placeholder',
      del?.action === 'delete' && del.fitting.name === 'Old one' && del.fitting.description === 'kept' && del.fitting.shipName === 'Hull A' && del.old === undefined &&
      j(del.fitting.lines) === j([{ slot: 'mid', quantity: 1, name: 'Module B' }, { slot: 'cargo', quantity: 3, name: `Unknown item (type ${NONAME})` }]), j(del));
    const tx = [esiWriteTexts(t.reqs[0]), esiWriteTexts(rep), esiWriteTexts(del)];
    check('D-esiwrite-texts: B2\'s host texts for save, replace and delete',
      j(tx[0]) === j({ title: 'Save to game', lead: 'Fit manager wants to save this fitting to One:', source: 'EVE-Cyno named the ship and every line. The name and description come from Fit manager.', confirm: 'Save to game', cancel: 'Cancel', busy: 'Saving…' }) &&
      tx[1].thenDeletes === 'Then deletes ‘Old one’ (Hull A) from One.' && tx[1].confirm === 'Save and delete old' && tx[1].busy === 'Saving…' &&
      j(tx[2]) === j({ title: 'Delete from game', lead: 'Fit manager wants to delete this fitting from One:', undo: 'This cannot be undone here.', source: 'EVE-Cyno read this fitting from the game.', confirm: 'Delete', cancel: 'Cancel', busy: 'Deleting…' })
      && tx[0].undo === undefined && tx[1].undo === undefined, j(tx));
    check('D-esiwrite-clean-shown: exactly the ruled set goes', cleanShown('a؜b‎c‏d‪e‫f‬g‭h‮i⁦j⁧k⁨l⁩m\u0000n\u001Fo\u007Fp\u009Fq') === 'abcdefghijklmnopq' &&
      cleanShown(' ‍é\u{1F680}') === ' ‍é\u{1F680}');
  }

  // ---- Confirmation overflow: what the confirmation draws clips the invisible marks the same way cleanShown drops bidi and control characters -----------------------
  {
    const ZW = '\u200b\u200c\u2060\ufeff\u00ad\u180e\u2061'; // zero-width space and non-joiner, word joiner, BOM, soft hyphen, Mongolian vowel separator, function application
    const TAG = '\u{E0041}\u{E0042}\u{E007F}'; // tag characters (an invisible "AB" and the cancel tag)
    check('D-esiwrite-clip-invisible: zero-width, format and tag characters and the Hangul fillers go; bidi and control characters go as cleanShown drops them',
      clipInvisible(`A${ZW}B${TAG}C\u202eD\u0007E\u3164F\u115fG`) === 'ABCDEFG', j(clipInvisible(`A${ZW}B${TAG}C\u202eD\u0007E\u3164F\u115fG`)));
    check('D-esiwrite-clip-invisible: an emoji keeps its presentation selector and the joiner between two pictographs; a lone selector or joiner goes',
      clipInvisible('\u2764\ufe0f fit') === '\u2764\ufe0f fit' && clipInvisible('\u{1F468}\u200d\u{1F680}') === '\u{1F468}\u200d\u{1F680}' && clipInvisible('\ufe0fA\u200dB') === 'AB'
      && clipInvisible('\u2764\ufe0f\u200d\u{1F525}') === '\u2764\ufe0f\u200d\u{1F525}' && clipInvisible('A\u200d\u{1F680}') === 'A\u{1F680}');
    check('D-esiwrite-clip-invisible: combining marks stay, at most MAX_MARKS in a row (no stacked text that grows out of its line)',
      MAX_MARKS === 2 && clipInvisible('e\u0301') === 'e\u0301' && clipInvisible('e\u0301\u0302') === 'e\u0301\u0302' && clipInvisible(`e${'\u0301'.repeat(40)}x`) === 'e\u0301\u0301x');
    check('D-esiwrite-clip-invisible: plain text, accents and CJK are unchanged', ['Shield fit v3', 'Ab\u00e9\u00e7d', '\u76fe\u88c5', ''].every(x => clipInvisible(x) === x));
    const req: EsiWriteConfirm = {
      pluginId: 'acme.fit', pluginName: `Fit${ZW} manager`, characterId: 90000001, characterName: `One${TAG}`, action: 'replace',
      fitting: { name: `\u200b${TAG}`, description: `${ZW}`, shipName: 'Hull\u200b', lines: [{ slot: 'high', quantity: 2, name: `Module${ZW} A` }] }, old: { name: 'Old\u2060 one', shipName: `Hull${ZW} B\u202e` },
    };
    const v = esiWriteView(req);
    check('D-esiwrite-view: B2\'s view clips every string (plugin, character, fitting, ship, lines, old name, old ship) and builds the texts from the clipped ones',
      v.characterName === 'One' && v.fitting.shipName === 'Hull' && v.fitting.lines[0].name === 'Module A' && v.fitting.lines[0].quantity === 2 && v.old?.name === 'Old one' && v.old.shipName === 'Hull B'
      && v.texts.lead === 'Fit manager wants to save this fitting to One:' && v.texts.thenDeletes === 'Then deletes \u2018Old one\u2019 (Hull B) from One.'
      && v.texts.source === 'EVE-Cyno named the ship and every line. The name and description come from Fit manager.' && v.action === 'replace' && v.busy === undefined, j(v));
    check('D-esiwrite-view: a name of invisible marks only reads ONLY_INVISIBLE (never an empty line); a description of them only is empty (B2 draws none)',
      v.fitting.name === ONLY_INVISIBLE && v.fitting.description === '' && shownName('\u200b') === ONLY_INVISIBLE && shownName('') === '', j([v.fitting.name, v.fitting.description]));
    const body = (name: string, description = '') => ({ name, description, ship_type_id: 1, items: [{ type_id: 2, flag: 'HiSlot0', quantity: 1 }] });
    check('D-esiwrite-view: checkFitting writes what B2 shows: the invisible marks clipped from the name and description; a name of them only is blank (null)',
      checkFitting(body('A\u200bB', `x${ZW}y`))?.name === 'AB' && checkFitting(body('A\u200bB', `x${ZW}y`))?.description === 'xy' && checkFitting(body(`\u200b${TAG}`)) === null
      && checkFitting(body(` ${ZW} `)) === null);
  }

  // ---- The name cynod writes is the name the confirmation shows, character for character ------------------------------------
  {
    const t = rig();
    t.give();
    // ZWSP, a tag character, U+FEFF, four combining marks on one letter and an emoji ZWJ sequence (man, joiner, rocket)
    const raw = 'F\u200bi\u{E0041}t\ufeff e\u0301\u0302\u0303\u0304 \u{1F468}\u200d\u{1F680}';
    const shown = 'Fit e\u0301\u0302 \u{1F468}\u200d\u{1F680}';
    const res = await t.call('esi.saveFitting', { characterId: 1, fitting: fitting({ name: raw, description: `Desc\u200b\u{E0041}\ufeff` }) });
    const sent = t.cynod.calls.find(c => c.method === 'esi.saveFitting')?.params as { name?: string; description?: string } | undefined;
    const view = t.reqs[0] !== undefined ? esiWriteView(t.reqs[0]) : undefined;
    check('D-esiwrite-written-equals-shown: the name cynod receives equals esiWriteView(...).fitting.name (ZWSP, U+E0041, U+FEFF, 4 combining marks, an emoji ZWJ sequence), the description too',
      (res.result as { status?: string })?.status === 'saved' && sent?.name === shown && view?.fitting.name === sent.name && sent.description === 'Desc' && view?.fitting.description === sent.description,
      j([sent?.name, view?.fitting.name, sent?.description, view?.fitting.description]));
    t.give();
    const blank = await t.call('esi.saveFitting', { characterId: 1, fitting: fitting({ name: '\u200b\u{E0041}\ufeff\u2060' }) });
    check('D-esiwrite-written-equals-shown: a name of invisible marks only is bad_params, the credit kept, no engine start and nothing opened',
      code(blank) === 'bad_params' && t.credits.has(PLUGIN) && t.reqs.length === 1 && t.names.length === 1 && j(t.writes()) === j(['esi.saveFitting']), err(blank));
  }

  // ---- 10 cancel, page gone, every result closes the confirmation -------------------------------------------------------------------------------------
  {
    const t = rig();
    t.mode = 'cancel';
    t.give();
    const c1 = await t.call('esi.saveFitting', { characterId: 1, fitting: fitting() });
    t.mode = 'reject';
    t.give();
    const c2 = await t.call('esi.deleteFitting', { characterId: 1, fittingId: OLD_ID });
    check('D-fitsave-cancel-no-write: Cancel, or a confirmation that went away (plugin stopped), is cancelled; nothing written; B2 opened and closed once each, no Saving',
      j(c1.result) === j({ status: 'cancelled' }) && j(c2.result) === j({ status: 'cancelled' }) && t.writes().length === 0 && j(t.log) === j(['open', 'close', 'open', 'close']), j(t.log));
    const s = rig();
    s.mode = 'hold';
    s.give();
    const pending = s.call('esi.saveFitting', { characterId: 1, fitting: fitting() });
    for (let i = 0; i < 5 && s.reqs.length === 0; i++) await tick();
    s.stale = true; // the page reloaded while the confirmation was open
    s.held.shift()?.('go');
    const r = await pending;
    s.stale = false;
    s.give();
    s.cynod.handlers['vault.list'] = () => { s.stale = true; return s.cynod.vaultFull!.map(c => ({ ...c })); }; // the page goes during the vault read
    const r2 = await s.call('esi.saveFitting', { characterId: 1, fitting: fitting() });
    check('D-fitsave-page-gone: a page that reloaded while B2 was open, or before it opened, gets cancelled and nothing is written',
      j(r.result) === j({ status: 'cancelled' }) && j(r2.result) === j({ status: 'cancelled' }) && s.writes().length === 0 && s.reqs.length === 1 && j(s.log) === j(['open', 'close']), `${err(r)} ${err(r2)} ${j(s.log)}`);

    const e = rig();
    const results: string[] = [];
    const run = async (script: (() => unknown) | null) => {
      if (script) e.cynod.handlers['esi.saveFitting'] = script; else delete e.cynod.handlers['esi.saveFitting'];
      e.give();
      e.log.length = 0;
      results.push(code(await e.call('esi.saveFitting', { characterId: 1, fitting: fitting() })));
      return j(e.log) === j(['open', 'saving', 'close']);
    };
    const all = [await run(null), await run(() => { throw { code: 'refused', message: 'refused: bad' }; }), await run(() => { throw { code: SENT_NO_ANSWER, message: 'x' }; }),
      await run(() => { throw { code: 'rate_limited', message: 'x' }; }), await run(() => { throw { code: 'internal', message: 'x' }; })];
    check('D-fitsave-closes-every-result: B2 shows Saving after the press and closes once on saved, refused, unknown, rate_limited and unavailable',
      all.every(Boolean) && j(results) === j(['ok', 'ok', 'ok', 'rate_limited', 'unavailable']), `${j(all)} ${j(results)}`);
  }

  // ---- 11 the write: exact params, order, results -------------------------------------------------------------------------------------------
  {
    const t = rig();
    t.give();
    const r = await t.call('esi.saveFitting', { characterId: 1, fitting: fitting() });
    const sent = t.cynod.calls.filter(c => c.method === 'esi.saveFitting');
    check('D-fitsave-save-once: one esi.saveFitting with exactly the checked fitting, the manifest\'s identity and the grant',
      j(r.result) === j({ status: 'saved', fittingId: 500_001 }) && sent.length === 1 &&
      j(sent[0].params) === j({ pluginId: PLUGIN, pluginVersion: '1.0.0', compatDate: '2020-01-01', granted: [READ_SCOPE, WRITE_SCOPE], characterId: 1, name: 'Draft one', description: 'A test fit', shipTypeId: SHIP, items: fitting().items }),
      `${err(r)} ${j(sent)}`);
    t.give();
    t.cynod.calls.length = 0;
    const rep = await t.call('esi.saveFitting', { characterId: 1, fitting: fitting(), replaces: OLD_ID });
    check('D-fitsave-replace-order: the read, then the save, then the delete of the old id, each once',
      j(rep.result) === j({ status: 'saved', fittingId: 500_002, old: 'deleted' }) && j(t.cynod.calls.map(c => c.method)) === j(['vault.list', 'esi.get', 'esi.saveFitting', 'esi.deleteFitting']) &&
      j(t.cynod.calls[3].params) === j({ pluginId: PLUGIN, pluginVersion: '1.0.0', compatDate: '2020-01-01', granted: [READ_SCOPE, WRITE_SCOPE], characterId: 1, fittingId: OLD_ID }), `${err(rep)} ${j(t.cynod.calls.map(c => c.method))}`);
    const partial = async (thrown: unknown) => {
      t.cynod.handlers['esi.deleteFitting'] = () => { throw thrown; };
      t.give();
      t.cynod.calls.length = 0;
      const x = await t.call('esi.saveFitting', { characterId: 1, fitting: fitting(), replaces: OLD_ID });
      return `${(x.result as { old?: string })?.old}:${t.writes().join('+')}`;
    };
    const one = 'esi.saveFitting+esi.deleteFitting';
    const got = [await partial({ code: 'refused', message: 'refused: no' }), await partial({ code: 'rate_limited', message: 'x' }), await partial({ code: 'internal', message: 'x' }),
      await partial({ code: SENT_NO_ANSWER, message: 'x' }), await partial(callTimeout('esi.deleteFitting')), await partial({ code: 'not_found', message: 'x' })];
    check('D-fitsave-replace-partial: a failed delete after a good save is old not_deleted, an open one unknown, a 404 deleted (gone already); never an error, never sent again',
      j(got) === j([`not_deleted:${one}`, `not_deleted:${one}`, `not_deleted:${one}`, `unknown:${one}`, `unknown:${one}`, `deleted:${one}`]), j(got));
    delete t.cynod.handlers['esi.deleteFitting'];
    t.give();
    t.cynod.calls.length = 0;
    const del = await t.call('esi.deleteFitting', { characterId: 1, fittingId: OLD_ID });
    check('D-fitdelete-once: a delete reads, then deletes once with the checked ids', j(del.result) === j({ status: 'deleted' }) && j(t.cynod.calls.map(c => c.method)) === j(['vault.list', 'esi.get', 'esi.deleteFitting']), err(del));
  }

  // ---- The memory of written and deleted fittings while ESI's list is cached ---------------------------------
  {
    const t = rig();
    t.give();
    const first = await t.call('esi.saveFitting', { characterId: 1, fitting: fitting({ name: 'Second' }), replaces: OLD_ID });
    check('D-fit-memory-replace: the first replace deletes the old fitting', j((first.result as { old?: string })?.old) === j('deleted'), err(first));
    // ESI still lists the old fitting (its 300 s cache) and not the new one: a second replace of the old id must not confirm "Then deletes" it.
    t.giveNow();
    t.cynod.calls.length = 0;
    const again = await t.call('esi.saveFitting', { characterId: 1, fitting: fitting({ name: 'Third' }), replaces: OLD_ID });
    check('D-fit-memory-gone: a fitting this host deleted lately is not found for a second replace or delete; nothing is written and B2 does not open',
      code(again) === 'not_found' && t.writes().length === 0 && t.reqs.length === 1, `${err(again)} ${j(t.writes())} ${t.reqs.length}`);
    t.giveNow();
    const delGone = await t.call('esi.deleteFitting', { characterId: 1, fittingId: OLD_ID });
    check('D-fit-memory-gone-delete: the same for a delete', code(delGone) === 'not_found' && t.writes().length === 0, err(delGone));
    // The saved fitting is not in ESI's cached list yet, but the host knows it: it can be replaced.
    const newId = (first.result as { fittingId: number }).fittingId;
    t.giveNow();
    t.cynod.calls.length = 0;
    const second = await t.call('esi.saveFitting', { characterId: 1, fitting: fitting({ name: 'Fourth' }), replaces: newId });
    check('D-fit-memory-made: a fitting this host saved lately can be replaced before ESI lists it, and the request names it',
      second.error === undefined && t.reqs[t.reqs.length - 1]?.old?.name === 'Second' && t.writes().includes('esi.deleteFitting'), `${err(second)} ${j(t.reqs[t.reqs.length - 1]?.old)}`);
    // 300 s later (the cache is over) the memory is gone: the list is ESI's again, which still holds OLD_ID in this fake.
    t.give();
    const later = await t.call('esi.saveFitting', { characterId: 1, fitting: fitting({ name: 'Fifth' }), replaces: OLD_ID });
    check('D-fit-memory-expires: after 300 s the host trusts ESI\'s list again', later.error === undefined, err(later));
    // `gone` ends by time only: a read that no longer lists the id (an older cached snapshot may list it again) does not drop it.
    t.cynod.handlers['esi.get'] = () => ({ status: 200, body: [], pages: null, fromCache: false });
    t.giveNow();
    const [freshDelete] = [await t.call('esi.saveFitting', { characterId: 1, fitting: fitting({ name: 'Sixth' }) })];
    t.cynod.handlers['esi.get'] = () => ({ status: 200, body: READ, pages: null, fromCache: false });
    t.giveNow();
    const cachedBack = await t.call('esi.deleteFitting', { characterId: 1, fittingId: OLD_ID });
    check('D-fit-memory-time-only: a cached older list that names the deleted id again does not bring it back before 300 s', freshDelete.error === undefined && code(cachedBack) === 'not_found', `${err(freshDelete)} ${err(cachedBack)}`);
    // The memory of a deletion belongs to the character, not to one plugin: another plugin does not see the fitting either.
    t.cynod.handlers['esi.get'] = p => ({ status: 200, body: (p as { characterId: number }).characterId === 1 ? READ : [], pages: null, fromCache: false });
    t.credits.grant('dev.test.other');
    const other = await t.call('esi.deleteFitting', { characterId: 1, fittingId: OLD_ID }, { m: manifest({ id: 'dev.test.other' }) });
    check('D-fit-memory-per-character: a deleted fitting is gone for every plugin of that character', code(other) === 'not_found', err(other));
  }

  // ---- A line break in the description becomes a space ------------------------------------------------------------------------------
  {
    const t = rig();
    t.give();
    await t.call('esi.saveFitting', { characterId: 1, fitting: fitting({ description: 'first line\r\nsecond\nthird\tfourth' }) });
    const sent = t.cynod.calls.find(c => c.method === 'esi.saveFitting')?.params as { description?: string } | undefined;
    check('D-fitsave-description-breaks: line breaks in the description are written (and shown in B2) as one space each, not deleted', sent?.description === 'first line second third fourth' && t.reqs[0]?.fitting.description === 'first line second third fourth', j(sent));
  }

  // ---- 11 cynod's answers: unknown, refused, before the send, never a retry -----------------------------------------------------------------
  {
    const t = rig();
    const once = async (method: 'esi.saveFitting' | 'esi.deleteFitting', thrown: unknown, replace = false) => {
      t.cynod.handlers[method] = () => { throw thrown; };
      t.give();
      t.cynod.calls.length = 0;
      const x = method === 'esi.saveFitting'
        ? await t.call(method, { characterId: 1, fitting: fitting(), ...(replace ? { replaces: OLD_ID } : {}) })
        : await t.call(method, { characterId: 1, fittingId: OLD_ID });
      delete t.cynod.handlers[method];
      return { reply: err(x), writes: t.writes() };
    };
    const sna = await once('esi.saveFitting', { code: SENT_NO_ANSWER, message: 'ESI answered 503; the fitting may have been saved' }, true);
    check('D-fitsave-sent-no-answer: cynod sent_no_answer is { status: unknown }, one save, and the replace\'s delete is not run',
      sna.reply === 'ok {"status":"unknown"}' && j(sna.writes) === j(['esi.saveFitting']), j(sna));
    const del = await once('esi.deleteFitting', { code: SENT_NO_ANSWER, message: 'x' });
    check('D-fitdelete-sent-no-answer: a delete whose answer is open is unknown, one delete', del.reply === 'ok {"status":"unknown"}' && j(del.writes) === j(['esi.deleteFitting']), j(del));
    const exited = await once('esi.saveFitting', { code: 'sidecar_down', message: 'cynod exited (1)', unanswered: true }, true);
    check('D-fitsave-sidecar-exit-after-send: cynod exiting with the write open is unknown (unanswered), no delete', exited.reply === 'ok {"status":"unknown"}' && j(exited.writes) === j(['esi.saveFitting']), j(exited));

    t.cynod.noAnswer.add('esi.saveFitting');
    t.give();
    t.cynod.calls.length = 0;
    const hung = await t.call('esi.saveFitting', { characterId: 1, fitting: fitting(), replaces: OLD_ID });
    t.cynod.noAnswer.clear();
    check('D-fitsave-host-timeout-after-send: a sidecar that never answers ends as the host limit runs out: unknown, one save, no delete, no second save',
      j(hung.result) === j({ status: 'unknown' }) && j(t.writes()) === j(['esi.saveFitting']), err(hung));

    t.cynod.handlers['esi.saveFitting'] = () => ({ ok: true });
    t.give();
    const noId = await t.call('esi.saveFitting', { characterId: 1, fitting: fitting(), replaces: OLD_ID });
    delete t.cynod.handlers['esi.saveFitting'];
    check('D-fitsave-answer-without-id: a yes with no fitting id is unknown, and the delete is not run', j(noId.result) === j({ status: 'unknown' }) && !t.cynod.calls.some(c => c.method === 'esi.deleteFitting'), err(noId));

    // As on the wire: cynod's rpc sends err.Error(), which is apperr's `refused: <ESI's text>`.
    const long = 'refused: ‮' + 'e'.repeat(300);
    const refused = await once('esi.saveFitting', { code: 'refused', message: long });
    check('D-fitsave-refused-message-cut: refused keeps ESI\'s text without cynod\'s "refused: " prefix, cleaned and cut to 200 code points', refused.reply === `ok ${j({ status: 'refused', message: 'e'.repeat(200) })}`, refused.reply.slice(0, 80));
    const reauth = await once('esi.saveFitting', { code: 'scope_missing', message: 'x' });
    check('D-fitsave-scope-missing: ESI refusing the token is needs_reauth', reauth.reply === 'ok {"status":"needs_reauth"}', reauth.reply);
    // The vault's token step answers invalid_grant or invalid_token when the sign-in is dead (cynod fittings.go writeFitting), not a refused write.
    const dead = [await once('esi.saveFitting', { code: 'invalid_grant', message: 'invalid_grant: the character must sign in again; re-authorise it' }),
      await once('esi.deleteFitting', { code: 'invalid_token', message: 'invalid_token: the character must sign in again; re-authorise it' })];
    t.cynod.handlers['esi.get'] = () => { throw { code: 'invalid_grant', message: 'x' }; };
    t.give();
    const deadRead = await t.call('esi.deleteFitting', { characterId: 1, fittingId: OLD_ID });
    t.cynod.handlers['esi.get'] = p => ({ status: 200, body: (p as { characterId: number }).characterId === 1 ? READ : [], pages: null, fromCache: false });
    check('D-fitsave-dead-sign-in: invalid_grant or invalid_token from the write or the host\'s read is needs_reauth, one write each, none after the read',
      dead.every(x => x.reply === 'ok {"status":"needs_reauth"}' && x.writes.length === 1) && j(deadRead.result) === j({ status: 'needs_reauth' }), `${j(dead)} ${err(deadRead)}`);

    const before: [string, unknown, string][] = [
      ['rate_limited', { code: 'rate_limited', message: 'ESI asked to slow down' }, 'rate_limited|ESI asked to slow down; nothing was sent'],
      ['internal before the send', { code: 'internal', message: 'x' }, 'unavailable|service unavailable'],
      ['cynod timeout before the send', { code: 'timeout', message: 'deadline' }, 'timeout|timed out before the request was sent'],
      ['vault', { code: 'keychain_unavailable', message: 'x' }, 'unavailable|service unavailable'],
      ['sidecar not running', { code: 'sidecar_down', message: 'cynod is not running' }, 'unavailable|service unavailable'],
      ['unknown character', { code: 'unknown_character', message: 'x' }, 'not_found|character'],
    ];
    const got: string[] = [];
    for (const [, thrown] of before) { const x = await once('esi.saveFitting', thrown, true); got.push(`${x.reply}#${x.writes.length}`); }
    check('D-fitsave-before-send: rate_limited, and internal, timeout or the vault before the send, are errors (Fit: SG-15), one save each, no delete, no retry',
      j(got) === j(before.map(([, , w]) => `${w}#1`)), j(got));
    const delNf = await once('esi.deleteFitting', { code: 'not_found', message: 'x' });
    const delUc = await once('esi.deleteFitting', { code: 'unknown_character', message: 'x' });
    check('D-fitdelete-not-found: a confirmed delete ESI answers 404 is deleted (gone already, as the replace\'s old delete), sent once; unknown_character stays not_found "character"',
      delNf.reply === 'ok {"status":"deleted"}' && delNf.writes.length === 1 && delUc.reply === 'not_found|character' && delUc.writes.length === 1, j([delNf, delUc]));

    const table: [unknown, string][] = [
      [{ code: SENT_NO_ANSWER }, 'unknown'], [callTimeout('esi.saveFitting'), 'unknown'], [{ code: 'sidecar_down', unanswered: true }, 'unknown'], [{ code: 'internal', unanswered: true }, 'unknown'],
      [{ code: 'refused', message: '' }, 'refused:ESI refused it'], [{ code: 'refused', message: 'refused: ' }, 'refused:ESI refused it'],
      [{ code: 'refused', message: 'refused: ESI answered 400' }, 'refused:ESI answered 400'], [{ code: 'refused', message: 'Name too long' }, 'refused:Name too long'],
      [{ code: 'scope_missing' }, 'reauth'], [{ code: 'invalid_grant' }, 'reauth'], [{ code: 'invalid_token' }, 'reauth'], [{ code: 'rate_limited' }, 'error:rate_limited'], [{ code: 'not_found' }, 'error:not_found'],
      [{ code: 'timeout' }, 'error:timeout'], [{ code: 'internal' }, 'error:unavailable'], [{ code: 'bad_params' }, 'error:unavailable'], [null, 'error:unavailable'], [new Error('x'), 'error:unavailable'],
    ];
    const mapped = table.map(([e]) => { const f = writeFailure(e); return f.kind === 'error' ? `error:${f.code}` : f.kind === 'refused' ? `refused:${f.message}` : f.kind; });
    check('D-esiwrite-map: cynod\'s codes as the write core reads them (sent_no_answer and unanswered are unknown; internal and timeout without unanswered are before the send)',
      j(mapped) === j(table.map(([, w]) => w)), j(mapped));
  }

  // ---- the press rule (ConfirmPress) ---------------------------------------------------------------------------------------------------------
  {
    const clock = { t: 10_000 };
    const mk = () => { const p = new ConfirmPress(() => clock.t); p.arm(); return p; };
    const mouse = { type: 'mouseDown' };
    let p = mk();
    clock.t += ARM_MS - 1; p.input(mouse);
    clock.t += 2;
    check('EW-press-early: a press inside ARM_MS of the drawing does not confirm, even when the answer comes after it', !p.answer('go', true));
    p = mk(); clock.t += 100; p.input(mouse); clock.t += 50;
    check('EW-press-double-click: the second click of the press that opened B2 does not confirm', !p.answer('go', true));
    p = mk(); clock.t += ARM_MS; p.input(mouse); clock.t += 30;
    check('EW-press-untrusted: an armed real press with an untrusted DOM event does not confirm', !p.answer('go', false));
    check('EW-press-armed: an armed real press with a trusted event confirms, once', p.answer('go', true) && !p.answer('go', true) && !p.answer('cancel', true));
    p = mk(); clock.t += ARM_MS + 10; clock.t += 5;
    check('EW-press-no-input: a trusted answer with no real input event of B2\'s window does not confirm', !p.answer('go', true));
    p = mk(); clock.t += ARM_MS + 10; p.input(mouse); clock.t += PRESS_MS + 1;
    check('EW-press-stale-input: a real press older than PRESS_MS does not confirm', !p.answer('go', true));
    p = mk(); clock.t += ARM_MS + 10; p.input({ type: 'rawKeyDown', modifiers: ['isautorepeat'] }); clock.t += 5;
    check('EW-press-held-key: an auto-repeat key does not confirm', !p.answer('go', true));
    p = mk(); clock.t += ARM_MS + 10; p.input({ type: 'rawKeyDown' }); clock.t += 5;
    check('EW-press-key: an armed Enter (a non-repeat key press) confirms', p.answer('go', true));
    p = mk(); clock.t += ARM_MS + 10; p.focused(); clock.t += ARM_MS - 1; p.input(mouse); clock.t += 2;
    const refocusEarly = p.answer('go', true);
    clock.t += ARM_MS; p.input(mouse); clock.t += 1;
    check('EW-press-refocus: gaining the focus re-arms: a press within ARM_MS after it does not confirm, a later one does', !refocusEarly && p.answer('go', true));
    p = mk(); clock.t += ARM_MS + 10; p.input(mouse); p.blurred(); clock.t += 1;
    check('EW-press-blur: losing the focus disarms, the press before it no longer counts', !p.answer('go', true));
    p = mk(); clock.t += ARM_MS + 10; p.input(mouse); p.arm(); clock.t += ARM_MS + 1;
    check('EW-press-redraw: B2 drawn again re-arms, the press before it no longer counts', !p.answer('go', true));
    p = new ConfirmPress(() => clock.t); clock.t += 10_000; p.input(mouse); clock.t += 1;
    check('EW-press-not-drawn: before it is drawn, nothing confirms', !p.answer('go', true));
    p = mk(); clock.t += 1;
    check('EW-press-cancel: Cancel counts at once and ends the confirmation', p.answer('cancel', false) && !p.answer('go', true));

    // Through the core: the press that opened the confirmation lands on it, then an untrusted one, then a real one.
    const t = rig();
    t.mode = 'press';
    t.give();
    const pending = t.call('esi.saveFitting', { characterId: 1, fitting: fitting() });
    for (let i = 0; i < 5 && t.press.length === 0; i++) await tick();
    const cp = t.press[0];
    t.clock.t += 80; cp?.input(mouse); t.held[0]?.('go'); // the second click of a double click
    await tick();
    const afterDouble = t.writes().length;
    t.clock.t += ARM_MS; cp?.input(mouse); (t as unknown as { untrusted: (a: 'go') => void }).untrusted('go');
    await tick();
    const afterUntrusted = t.writes().length;
    t.clock.t += 50; cp?.input(mouse); t.held[0]?.('go');
    const r = await pending;
    check('EW-press-core: through the core, the double click and an untrusted press write nothing; the armed trusted press writes once',
      afterDouble === 0 && afterUntrusted === 0 && j(r.result) === j({ status: 'saved', fittingId: 500_001 }) && j(t.writes()) === j(['esi.saveFitting']), `${afterDouble} ${afterUntrusted} ${err(r)}`);
  }

  // ---- no general write --------------------------------------------------------------------------------------------------------------------
  {
    const names: string[] = [];
    const spy = { register: (def: { name: string }) => { names.push(def.name); } } as unknown as Dispatcher;
    registerEsiWrite(spy, { mainCredits: () => new GestureCredits(), perCharacter: () => true, itemNames: async () => new Map(), confirm: () => { throw new Error('no'); }, begin: () => ({ stale: () => false }) });
    const src = fs.readFileSync(path.resolve(__dirname, '../src/hostapi/esiwrite.ts'), 'utf8');
    const called = [...src.matchAll(/cynod\.call(?:<[^>]*>)?\(\s*'([^']+)'/g)].map(m => m[1]).sort();
    check('D-esiwrite-no-general-post: the registered methods are exactly esi.saveFitting and esi.deleteFitting; the core calls only vault.list, esi.get and the two writes; it reads no path, method or url param',
      j(names) === j([...ESI_WRITE_METHODS]) && j([...new Set(called)]) === j(['esi.deleteFitting', 'esi.get', 'esi.saveFitting', 'vault.list']) && !/\b[pr]\.(?:path|method|url)\b/.test(src) &&
      !/\.\.\.\s*(?:raw|r|p)\b/.test(src), `${j(names)} ${j(called)}`);
  }

  // ---- The item names the host wires (engineItemNames over a fake engine) -------------------------------------------------------------------
  {
    const calls: { ids: number[]; pluginId: string; timeoutMs: number }[] = [];
    const engine = {
      call: async (_method: 'itemInfo', params: unknown, opts: { pluginId: string; timeoutMs: number }): Promise<unknown> => {
        const ids = (params as { typeIds: number[] }).typeIds;
        calls.push({ ids, pluginId: opts.pluginId, timeoutMs: opts.timeoutMs });
        return { items: ids.filter(i => i % 7 !== 0).map(i => ({ typeId: i, name: i === 10 ? '' : i === 11 ? 5 : `Item ${i}` })), unknown: ids.filter(i => i % 7 === 0) };
      },
    };
    const ids = Array.from({ length: 600 }, (_, i) => i + 1);
    const names = await engineItemNames(engine, ids);
    check('D-esiwrite-item-names: 600 ids are two itemInfo calls (512 and 88) as the host caller with the engine\'s limit; unknown, empty and non-string names are left out',
      calls.length === 2 && calls[0].ids.length === ITEM_INFO_MAX && calls[1].ids.length === 88 && calls.every(c => c.pluginId === ITEM_NAMES_CALLER && c.timeoutMs === ITEM_NAMES_MS)
      && names.get(1) === 'Item 1' && !names.has(7) && !names.has(10) && !names.has(11) && names.get(600) === 'Item 600', j(calls.map(c => c.ids.length)));
    const none = await engineItemNames(undefined, [1]).then(() => 'resolved', (e: { code?: string }) => e.code);
    const failing = await engineItemNames({ call: () => Promise.reject(Object.assign(new Error('engine stopped'), { code: 'unavailable' })) }, [1]).then(() => 'resolved', () => 'rejected');
    check('D-esiwrite-item-names: no engine is unavailable, and a failing engine call rejects (the write then fails before B2 opens)', none === 'unavailable' && failing === 'rejected', `${String(none)} ${failing}`);
    const sameSave: Same<SaveOutcome, EsiFittingSaveResult> = true, sameDelete: Same<DeleteOutcome, EsiFittingDeleteResult> = true;
    check('D-esiwrite-api-types: the host\'s outcomes are the API\'s EsiFittingSaveResult and EsiFittingDeleteResult (compile-time)', sameSave && sameDelete);
  }

  // ---- The core over the real confirmation (EsiConfirms on the prompt queue), as plugins.ts and main.ts wire it ------------------------------
  {
    const wired = () => {
      const clock = { t: 2_000_000 };
      const d = new Dispatcher({ now: () => clock.t });
      const cynod = new FakeCynod();
      const at = '2026-01-01T00:00:00Z';
      cynod.vaultFull = [{ id: 1, name: 'One', scopes: [READ_SCOPE, WRITE_SCOPE], addedAt: at, refreshedAt: at }];
      cynod.handlers['esi.get'] = () => ({ status: 200, body: READ, pages: null, fromCache: false });
      const credits = new GestureCredits(() => clock.t);
      const queue = new PromptQueue<PromptView>();
      const shown: PromptView[] = [];
      queue.onCurrent(c => { if (c) shown.push(c.item); });
      queue.onChange(() => { const c = queue.current(); if (c && shown.at(-1) !== c.item) shown.push(c.item); });
      let registered = true;
      const esi = new EsiConfirms({
        queue, now: () => clock.t,
        view: (req, id) => { if (!registered) throw Object.assign(new Error('plugin is not registered'), { code: 'unavailable' }); return esiWritePrompt(id, req, { version: '1.0.0', colorClass: 'c-fit' }); },
      });
      let epoch = 0;
      registerEsiWrite(d, {
        mainCredits: () => credits, perCharacter: s => s === WRITE_SCOPE, itemNames: async () => NAMES, confirm: req => esi.confirm(req),
        begin: () => { const at0 = epoch; return { stale: () => epoch !== at0 }; },
      });
      let n = 0;
      const call = (method: string, params: unknown): Promise<Reply> => {
        clock.t += 5;
        credits.grant(PLUGIN);
        const ctx: CallCtx = { manifest: manifest(), granted: grant(), cynod, emit: () => {} };
        return settles(d.dispatch(ctx, { id: ++n, method, params }), method);
      };
      const open = async (): Promise<string> => { for (let i = 0; i < 10 && queue.current() === null; i++) await tick(); return queue.current()?.id ?? ''; };
      const writes = () => cynod.calls.filter(c => c.method === 'esi.saveFitting' || c.method === 'esi.deleteFitting').map(c => c.method);
      return { clock, esi, queue, shown, call, open, writes, reset: () => { epoch++; esi.cancelPlugin(PLUGIN); }, unregister: () => { registered = false; } };
    };
    // the page stops or reloads while the confirmation is open (OsServices.onReset -> cancelPlugin, and the call's begin goes stale): cancelled, no write, the entry gone
    {
      const w = wired();
      const p = w.call('esi.saveFitting', { characterId: 1, fitting: fitting() });
      const id = await w.open();
      w.reset();
      const r = await p;
      check('D-esiwrite-wired-page-stop: a page that stops while B2 is open gets cancelled, nothing is written, and the confirmation leaves the queue',
        id !== '' && j(r.result) === j({ status: 'cancelled' }) && w.writes().length === 0 && w.queue.current() === null && !w.esi.has(id), err(r));
    }
    // the plugin's prompts are cancelled (disabled, revoked, removed: the queue's cancel)
    {
      const w = wired();
      const p = w.call('esi.deleteFitting', { characterId: 1, fittingId: OLD_ID });
      const id = await w.open();
      w.queue.cancel(PLUGIN);
      const r = await p;
      check('D-esiwrite-wired-revoke: the queue\'s cancel of the plugin answers its open delete cancelled; nothing is written',
        id !== '' && j(r.result) === j({ status: 'cancelled' }) && w.writes().length === 0 && w.queue.current() === null, err(r));
    }
    // Cancel in the confirmation
    {
      const w = wired();
      const p = w.call('esi.saveFitting', { characterId: 1, fitting: fitting() });
      const id = await w.open();
      const counted = w.esi.answer(id, 'cancel', false);
      const r = await p;
      check('D-esiwrite-wired-cancel: Cancel gives cancelled and writes nothing', counted && j(r.result) === j({ status: 'cancelled' }) && w.writes().length === 0 && w.queue.current() === null, err(r));
    }
    // a confirmed save: the press counts only through the ConfirmPress; the confirmation shows the Saving state, then closes
    {
      const w = wired();
      const p = w.call('esi.saveFitting', { characterId: 1, fitting: fitting() });
      const id = await w.open();
      w.esi.drawn(id);
      const early = w.esi.answer(id, 'go', true); // no input event yet, and within ARM_MS
      w.clock.t += ARM_MS + 10;
      w.esi.input(id, { type: 'mouseDown' });
      w.clock.t += 10;
      const ok = w.esi.answer(id, 'go', true);
      const r = await p;
      const busy = w.shown.some(v => v.id === id && v.esiWrite?.busy === true);
      check('D-esiwrite-wired-go: a press before the arming does not count; the armed real press saves once; B2 went through Saving and left the queue',
        !early && ok && j(r.result) === j({ status: 'saved', fittingId: 500_001 }) && j(w.writes()) === j(['esi.saveFitting']) && busy && w.queue.current() === null, `${early} ${ok} ${err(r)}`);
    }
    // the view cannot be made (the plugin is not registered): unavailable, nothing written, nothing queued
    {
      const w = wired();
      w.unregister();
      const r = await w.call('esi.saveFitting', { characterId: 1, fitting: fitting() });
      check('D-esiwrite-wired-no-view: a confirmation that cannot be shown is unavailable; nothing is written or queued', code(r) === 'unavailable' && w.writes().length === 0 && w.queue.current() === null, err(r));
    }
    // No own pop-out and no main window, so PromptUi opens the main window for the confirmation, and that open fails (its
    // promise rejects). The call ends at once with the error of a confirmation that cannot be shown, instead of waiting until the page stops (the call would
    // then not settle within SETTLE_MS). Nothing is written, the main window is opened once, and the confirmation leaves the queue.
    {
      const w = wired();
      let opens = 0;
      new PromptUi({
        server: new HostUiServer({ handle: () => {} }), queue: w.queue, windows: () => [], isFocused: () => false, flash: () => {}, unflash: () => {},
        minimized: () => false, mainPlugin: () => null, bounds: () => undefined, pinned: () => false, setRequest: () => {}, hideView: () => {}, unhideView: () => {},
        overlays: { hideAll: () => {}, restoreAll: () => {} }, characters: () => ({ groups: [], locked: false }), known: () => true, size: () => undefined, esi: w.esi,
        showMain: () => { opens++; const p = Promise.reject(new Error('open failed')); p.catch(() => {}); return p; }, // handled here too: a host that drops it must not end the run
      }).refresh();
      const r = await w.call('esi.saveFitting', { characterId: 1, fitting: fitting() });
      check('D-esiwrite-wired-main-fails: the main window opened for B2 fails to open: unavailable "the host cannot show its confirmation now" at once, nothing written, nothing left in the queue',
        err(r) === 'unavailable|the host cannot show its confirmation now' && w.writes().length === 0 && opens === 1 && w.queue.current() === null && w.queue.next() === null,
        `${err(r)} opens=${opens}`);
      if (err(r).startsWith('never_settled|')) { w.reset(); await tick(); } // the confirmation still waits: end it, so nothing is left open
    }
  }

  check('NO-NAMES-IN-OUTPUT', nameLeaks().length === 0, nameLeaks().join(' | '));
  suite.end();
  finished = true;
  process.exit();
}

main().catch(e => { console.log(`FAIL selftest-esiwrite main threw: ${e instanceof Error ? e.message : String(e)}`); process.exit(1); });
