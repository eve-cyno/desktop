// Node-only self-test of the consent queue, the prompt view, the permission reset rules and the issued-keys store (no Electron):
// node dist/selftest-prompts.js
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { GrantStore, allowOptional, emptyGranted, ensureGrant } from './grants';
import type { GrantAsk, Granted } from './grants';
import type { ManifestV1, PermissionsV1 } from './manifest';
import { IssuedKeys } from './issuedkeys';
import { PromptQueue, UiPrompter, buildPromptView, groupCharacters, perCharacterNoteShown, perCharacterNoteWords, productChannelAsk, productPromptView, productPrompter } from './prompts';
import esiScopes from './schemas/esi-scopes.json';
import { paletteClass } from './appearance';
import type { AskRequest } from './prompts';
import { NOTE_LEAD, PER_CHARACTER_TEXT, perCharacterNoteText, permLines, permTags, scopeLabel, wasmLine } from './permtext';
import type { PermCtx } from './permtext';
import { pageOf as marketPageOf } from './hostui/market';
import { REMOVED_SOURCE_TEXT, UNKNOWN_SOURCE_TEXT, sourceIndexOf } from './hostui/sourceview';
import type { Listing, ListingVersion } from './market/indexformat';
import { thousands } from './numfmt.gen';
import type { PermLine, PromptView } from '../shared/hostui';
import { couldSeeNames, filterStorage, needsReset } from './reset';
import { canSendOut } from './windowsview';
import { HostUiServer } from './hostui/server';
import type { IpcEvt } from './hostui/server';
import { PromptUi, mainOpenResult } from './hostui/prompt';
import { EsiConfirms, esiWritePrompt } from './hostui/esiconfirm';
import { ARM_MS, ONLY_INVISIBLE } from './hostapi/esiwrite';
import type { EsiConfirmHandle, EsiWriteConfirm } from './hostapi/esiwrite';
import { applyAppMenu } from './appmenu';
import { CrashGate } from './crashgate';
import type { WindowId } from '../shared/hostui';
import { selftest } from './selfcheck';

const suite = selftest('prompts');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
process.on('uncaughtException', e => { console.log(`FAIL uncaught: ${(e as Error).message}`); process.exit(1); });
process.on('unhandledRejection', e => { console.log(`FAIL unhandled: ${String(e)}`); process.exit(1); });
const j = (v: unknown) => JSON.stringify(v);
const tick = () => new Promise<void>(r => setImmediate(r));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prompts-'));
const g = (over: Partial<Granted> = {}): Granted => ({ ...emptyGranted(), ...over });
const flags = (f: Partial<Granted['flags']>): Granted['flags'] => ({ ...emptyGranted().flags, ...f });
const mf = (id: string, permissions: PermissionsV1, version = '1.0.0'): ManifestV1 => ({
  id, name: id, version, engines: { 'eve-cyno-api': '^1.0.0' }, main: 'index.html', activationEvents: ['onStartup'],
  permissions: { storage: { quotaMB: 5 }, ...permissions }, contributes: {},
});
const lines = (x: Granted, whole?: Granted) => permLines(x, { background: false, providers: {}, provides: false, providerNames: id => id, characterCount: () => 0, wasm: false, ...(whole ? { whole } : {}) });
const req = (over: Partial<AskRequest> = {}): AskRequest => ({
  plugin: { id: 'acme.demo', name: 'Demo', version: '1.0.0' }, delta: g({ flags: flags({ hotkeys: true }) }), providers: {},
  requested: g({ flags: flags({ overlays: true, hotkeys: true }) }), background: false, reset: false, ...over,
});
const ctx = (id = 'p1', viewShown = false) => ({ id, colorClass: 'c-fit', viewShown, lines });

async function main() {
  // ---- the queue ---------------------------------------------------------------------------------------------------
  {
    const q = new PromptQueue<string>();
    const seen: (string | null)[] = [];
    q.onCurrent(c => seen.push(c ? c.item : null));
    const a = q.enqueue('pa', 'a'), b = q.enqueue('pb', 'b'), c = q.enqueue('pc', 'c');
    check('PQ-fifo-first', q.current()?.item === 'a', j(seen));
    const aId = q.current()!.id;
    q.answer(aId, { decision: 'allow' });
    check('PQ-fifo-second-after-first', q.current()?.item === 'b' && (await a).decision === 'allow');
    q.answer(q.current()!.id, { decision: 'deny' });
    q.answer(q.current()!.id, { decision: 'allow' });
    check('PQ-fifo', j(seen.filter(x => x !== null)) === '["a","b","c"]' && (await b).decision === 'deny' && (await c).decision === 'allow' && q.current() === null, j(seen));
    check('PQ-announces-each-change-once', j(seen) === '["a","b","c",null]', j(seen)); // an answer with nobody waiting is announced as null
    q.answer('nope', { decision: 'allow' });
    check('PQ-wrong-id-ignored', q.current() === null);
  }
  {
    // the place of the current prompt in its run: answered + 1 of answered + current + waiting; a run ends when the line is empty
    const q = new PromptQueue<string>();
    check('PQ-place-none', q.place() === null);
    void q.enqueue('pa', 'a').catch(() => {});
    check('PQ-place-single', j(q.place()) === '{"n":1,"of":1}', j(q.place()));
    void q.enqueue('pb', 'b').catch(() => {}); void q.enqueue('pc', 'c').catch(() => {});
    check('PQ-place-first-of-three', j(q.place()) === '{"n":1,"of":3}', j(q.place()));
    q.answer(q.current()!.id, { decision: 'allow' });
    check('PQ-place-second-of-three', j(q.place()) === '{"n":2,"of":3}', j(q.place()));
    q.enqueue('pd', 'd').catch(() => {}); // the line grows (cancelled below)
    check('PQ-place-grows', j(q.place()) === '{"n":2,"of":4}', j(q.place()));
    q.cancel('pd'); // a plugin that goes away takes its prompt out of the count
    check('PQ-place-cancel-waiting', j(q.place()) === '{"n":2,"of":3}', j(q.place()));
    q.hold('wizard'); // a hold puts the current prompt back: it keeps its place
    check('PQ-place-hold-none', q.place() === null);
    q.release('wizard');
    check('PQ-place-hold-kept', q.current()?.item === 'b' && j(q.place()) === '{"n":2,"of":3}', j(q.place()));
    q.answer(q.current()!.id, { decision: 'deny' });
    q.answer(q.current()!.id, { decision: 'deny' });
    check('PQ-place-run-ends', q.place() === null);
    void q.enqueue('pe', 'e').catch(() => {});
    check('PQ-place-new-run', j(q.place()) === '{"n":1,"of":1}', j(q.place()));
  }
  {
    const q = new PromptQueue<string>();
    q.setVisible(false);
    void q.enqueue('pa', 'a').catch(() => {});
    check('PQ-waits-for-window-hidden', q.current() === null);
    q.setVisible(true);
    check('PQ-waits-for-window', q.current()?.item === 'a');
    q.setVisible(false);
    check('PQ-waits-for-window-hides-again', q.current() === null);
  }
  {
    const q = new PromptQueue<string>();
    void q.enqueue('pa', 'a').catch(() => {}); void q.enqueue('pb', 'b').catch(() => {}); void q.enqueue('pc', 'c').catch(() => {});
    q.front('pc');
    check('PQ-review-front-current-stays', q.current()?.item === 'a');
    q.answer(q.current()!.id, { decision: 'allow' });
    check('PQ-review-front', q.current()?.item === 'c');
    q.front('pa');
    q.front('nobody');
    check('PQ-review-front-unknown-ignored', q.current()?.item === 'c' && q.has('pb') && !q.has('nobody'));
  }
  {
    const q = new PromptQueue<string>();
    const codes: string[] = [];
    const wa = q.enqueue('pa', 'a').catch(e => { codes.push((e as { code?: string }).code ?? '?'); });
    const wb = q.enqueue('pb', 'b');
    q.cancel('pa');
    await wa;
    check('PQ-cancel-current-rejects', codes.join() === 'unavailable' && q.current()?.item === 'b' && !q.has('pa'), codes.join());
    q.cancel('pb');
    await wb.catch(() => {});
    check('PQ-cancel-last', q.current() === null);
    q.cancel('pa'); // nothing queued: no effect
  }
  {
    // PQ-cancel: a cancelled prompt is not a decision: no deniedVersion, asked again on the next start
    const store = new GrantStore(path.join(dir, 'cancel.json'));
    store.load();
    const q = new PromptQueue<PromptView>();
    const ui = new UiPrompter({ queue: q, view: r => buildPromptView(r, ctx(q.reserve())) });
    const m = mf('acme.cancel', { hotkeys: true });
    const first = ensureGrant(store, ui, m, {});
    await tick();
    check('PQ-cancel-shown', q.current()?.pluginId === 'acme.cancel');
    q.cancel('acme.cancel');
    const r1 = await first;
    check('PQ-cancel-not-a-decision', r1 === null && store.get('acme.cancel')?.deniedVersion === undefined);
    const second = ensureGrant(store, ui, m, {});
    await tick();
    const shown = q.current();
    check('PQ-cancel-asked-again', shown !== null && shown.pluginId === 'acme.cancel');
    q.answer(shown!.id, { decision: 'allow' });
    const r2 = await second;
    check('PQ-answer-allows', r2 !== null && r2.flags.hotkeys === true && store.get('acme.cancel')?.granted.flags.hotkeys === true);
  }

  // ---- the prompt view ---------------------------------------------------------------------------------------------
  {
    const inst = buildPromptView(req({ delta: g({ flags: flags({ hotkeys: true }) }), requested: g({ flags: flags({ hotkeys: true }) }) }), ctx());
    check('PV-install', inst.kind === 'install' && inst.previousVersion === undefined && inst.lines.length === 1 && inst.lines[0].new !== true && inst.unchanged.length === 0, j([inst.kind, inst.lines.length]));
    const upd = buildPromptView(req({ previous: { version: '0.0.1', granted: g({ flags: flags({ overlays: true }) }) } }), ctx());
    check('PV-update', upd.kind === 'update' && upd.previousVersion === '0.0.1' && upd.lines.length === 1 && upd.lines[0].kind === 'hotkeys' && upd.lines[0].new === true &&
      upd.unchanged.length === 1 && upd.unchanged[0].kind === 'overlays', j([upd.kind, upd.lines.map(l => l.kind), upd.unchanged.map(l => l.kind)]));
    // PV-background-pressure: the Background line says the host may stop the plugin when memory runs low only for a manifest that sets suspendUnderPressure
    const bgPlain = buildPromptView(req({ background: true }), ctx()).lines.find(l => l.kind === 'background');
    const bgPressure = buildPromptView(req({ background: true }), { ...ctx(), suspendUnderPressure: true }).lines.find(l => l.kind === 'background');
    check('PV-background-pressure', bgPlain !== undefined && !/memory/.test(bgPlain.detail) && bgPressure !== undefined && /runs low on memory/.test(bgPressure.detail), j([bgPlain?.detail, bgPressure?.detail]));
    const run = buildPromptView(req(), ctx('p9', true));
    check('PV-runtime', run.kind === 'runtime' && run.id === 'p9');
    const rs = buildPromptView(req({ reset: true, previous: { version: '0.0.1', granted: g({ flags: flags({ overlays: true }) }) } }), ctx());
    check('PV-reset-first', rs.lines[0].kind === 'reset' && rs.lines[0].detail.includes('Demo could see names from your EVE windows or game logs. It can now send data out, so its stored data is cleared. Its thumbnail layout is kept where it used EVE-Cyno\'s character keys.') &&
      rs.lines[1].kind === 'hotkeys', j(rs.lines.map(l => l.kind)));
    check('PV-reset-not-new', rs.lines[0].new !== true && rs.lines[1].new === true);
    const bgU = buildPromptView(req({ background: true, previous: { version: '0.0.1', granted: g() } }), ctx());
    check('PV-background-new-on-update', bgU.lines.at(-1)?.kind === 'background' && bgU.lines.at(-1)?.new === true);
    const bgOld = buildPromptView(req({ background: true, previous: { version: '0.0.1', granted: g(), background: true } }), ctx());
    check('PV-background-not-new-when-already-on', bgOld.lines.at(-1)?.kind === 'background' && bgOld.lines.at(-1)?.new !== true);
    const bg = buildPromptView(req({ background: true }), ctx());
    check('PV-background-row', bg.lines.at(-1)?.kind === 'background' && bg.unchanged.every(l => l.kind !== 'background'));
    const chars = buildPromptView(req({ delta: g({ characters: 'all' }) }), ctx());
    check('PV-characters-asked', chars.charactersAsked === true && inst.charactersAsked === false);
    // API 1.2.0 `gameEvents`: one line after the log line; it says whether other players' names are seen from the whole grant (input, not data-out).
    {
      const ge = g({ gameEvents: ['combat', 'mining'] });
      const line = lines(ge).find(l => l.kind === 'gameEvents');
      check('P-gameevents-line', line !== undefined && line.title === 'Read game events from your logs' && line.detail.includes('(damage, misses and repairs; mining)') &&
        line.detail.includes('for every character you play on this computer, whichever characters you allow it for. It never sees chat or the raw log files.') && j(line.mono) === j(['combat', 'mining']), j(line));
      const noOut = lines(ge).find(l => l.kind === 'gameEvents')!;
      const withNetwork = lines(g({ gameEvents: ['combat', 'mining'], network: ['https://a.example'] })).find(l => l.kind === 'gameEvents')!;
      check('P-gameevents-names-fact', noOut.detail.endsWith('names of other players in these events.') && withNetwork.detail.endsWith('never their name.'), j([noOut.detail, withNetwork.detail]));
      // the write scopes are one sentence, only the first label keeps its capital
      const wr = lines(g({ esi: ['esi-ui.write_waypoint.v1', 'esi-fittings.write_fittings.v1'] })).find(l => l.title === 'Act in your EVE client through ESI')!;
      const lab = (sc: string) => scopeLabel(sc), lc = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);
      check('P-esi-writes-lowercase', wr !== undefined && wr.detail.includes(`for its characters: ${lab('esi-ui.write_waypoint.v1')}, ${lc(lab('esi-fittings.write_fittings.v1'))}.`), j(wr?.detail));
      // The server line agrees in number with its title ("Contact 1 server" / "Contact 2 servers")
      const net1 = lines(g({ network: ['https://a.example'] })).find(l => l.kind === 'network')!, net2 = lines(g({ network: ['https://a.example', 'https://b.example'] })).find(l => l.kind === 'network')!;
      check('P-network-number', net1.title === 'Contact 1 server' && net1.detail === 'The plugin can send data to this server, and it sees what the plugin sends.' &&
        net2.title === 'Contact 2 servers' && net2.detail === 'The plugin can send data to these servers, and they see what it sends.', j([net1.detail, net2.detail]));
      const all = lines(g({ gameEvents: ['combat', 'ewar', 'mining', 'notice'] })).find(l => l.kind === 'gameEvents')!;
      check('P-gameevents-words', all.detail.includes('(damage, misses and repairs; warp disruption, jamming and energy drain; mining; jumps and docking)') &&
        lines(g({ gameEvents: ['notice'] })).find(l => l.kind === 'gameEvents')!.detail.includes('(jumps and docking)') && !lines(g()).some(l => l.kind === 'gameEvents'));
      // the delta line reads the way out from the whole grant (a plugin that holds a network host and newly asks for events)
      const whole = g({ gameEvents: ['mining'], network: ['https://a.example'] });
      const inDelta = lines(g({ gameEvents: ['mining'] }), whole).find(l => l.kind === 'gameEvents')!;
      check('P-gameevents-names-from-whole', inDelta.detail.endsWith('never their name.'), inDelta.detail);
      const order = lines(g({ gameEvents: ['mining'], logs: ['gamelogs'], clipboard: ['read'], flags: flags({ files: true }) })).map(l => l.kind);
      check('P-gameevents-line-order', j(order) === j(['logs', 'gameEvents', 'clipboard', 'files']), j(order));
      check('P-gameevents-tag', permTags(g({ gameEvents: ['mining'], logs: ['gamelogs'] })).join() === 'logs,game events' && !permTags(g()).includes('game events'));
      const inst = buildPromptView(req({ delta: ge, requested: ge }), ctx());
      check('PV-gameevents-row', inst.lines.length === 1 && inst.lines[0].kind === 'gameEvents', j(inst.lines.map(l => l.kind)));
    }
    // API 1.1.0 `files`: one line; it names character names only when the plugin sees them (`files` does not count as sending out).
    const FILES_BASE = 'The plugin can ask you to pick a file to save to or open. It never learns where the file is.';
    const line = lines(g({ flags: flags({ files: true, overlays: true }) })).find(l => l.kind === 'files');
    check('P-files-line', line !== undefined && line.title === 'Save and open files you pick' && line.detail.endsWith('can include your character names.') &&
      line.detail === `${FILES_BASE} What it saves can include your character names.` && line.mono.length === 0, j(line));
    const lineWithNetwork = lines(g({ flags: flags({ files: true, overlays: true }), network: ['https://a.example'] })).find(l => l.kind === 'files');
    const lineAlone = lines(g({ flags: flags({ files: true }) })).find(l => l.kind === 'files');
    check('P-files-line-no-names', lineWithNetwork !== undefined && !lineWithNetwork.detail.includes('character names') && lineAlone?.detail === FILES_BASE &&
      !lines(g()).some(l => l.kind === 'files'), j([lineWithNetwork, lineAlone]));
    // Decided 2026-11-06: the clause is composed from the name sources; any way out drops it.
    {
      const files = (over: Partial<Granted>) => lines(g({ flags: flags({ files: true }), ...over })).find(l => l.kind === 'files')?.detail;
      check('P-files-names-windows-unchanged', files({ flags: flags({ files: true, windows: true }) }) === `${FILES_BASE} What it saves can include your character names.`);
      check('P-files-names-gameevents', files({ gameEvents: ['combat'] }) === `${FILES_BASE} What it saves can include the names of other players.`, files({ gameEvents: ['combat'] }));
      check('P-files-names-chat', files({ logs: ['chatlogs'] }) === `${FILES_BASE} What it saves can include the chat lines it reads.`, files({ logs: ['chatlogs'] }));
      check('P-files-names-two', files({ gameEvents: ['combat'], logs: ['chatlogs'] }) === `${FILES_BASE} What it saves can include the names of other players and the chat lines it reads.`);
      check('P-files-names-all', files({ flags: flags({ files: true, hotkeys: true }), gameEvents: ['combat'], logs: ['chatlogs'] }) ===
        `${FILES_BASE} What it saves can include your character names, the names of other players and the chat lines it reads.`, files({ flags: flags({ files: true, hotkeys: true }), gameEvents: ['combat'], logs: ['chatlogs'] }));
      check('P-files-names-network-none', files({ flags: flags({ files: true, windows: true }), gameEvents: ['combat'], logs: ['chatlogs'], network: ['https://a.example'] }) === FILES_BASE);
    }
    const order = lines(g({ flags: flags({ files: true, account: true, overlays: true }), storageMB: 9 })).map(l => l.kind);
    check('P-files-line-order', j(order) === j(['overlays', 'account', 'files', 'storage']), j(order));
    check('P-files-tag', permTags(g({ flags: flags({ files: true, account: true }) })).join() === 'account,files' && !permTags(g()).includes('files'));
    check('P-lan-tag', permTags(g({ network: ['http://nas:5000'], flags: flags({ localNetwork: true }) })).join() === '1 host,local network'
      && !permTags(g({ network: ['http://nas:5000'] })).includes('local network'), permTags(g({ network: ['http://nas:5000'], flags: flags({ localNetwork: true }) })).join());
    const filesInst = buildPromptView(req({ delta: g({ flags: flags({ files: true }) }), requested: g({ flags: flags({ files: true }) }) }), ctx());
    check('PV-files-row', filesInst.lines.length === 1 && filesInst.lines[0].kind === 'files', j(filesInst.lines.map(l => l.kind)));
    // API 1.14.0 `fit`: one line right after `files`; the copy is fixed; nothing leaves the computer, so it is no way out.
    // (`fit` is set through a cast: the `fit` key of `Flags` and the `'fit'` kind of `PermLine` are what this check waits for.)
    {
      const fitFlags = (extra: object = {}) => flags({ fit: true, ...extra } as unknown as Partial<Granted['flags']>);
      const fl = lines(g({ flags: fitFlags({ overlays: true }) })).find(l => (l.kind as string) === 'fit');
      check('P-fit-line', fl !== undefined && fl.title === 'Use the fitting engine' && fl.detail === 'Uses the fitting engine on this computer. Nothing leaves the computer.' && fl.mono.length === 0, j(fl));
      const withNet = lines(g({ flags: fitFlags(), network: ['https://a.example'] })).find(l => (l.kind as string) === 'fit');
      check('P-fit-line-same-with-network', withNet?.detail === 'Uses the fitting engine on this computer. Nothing leaves the computer.' && !lines(g()).some(l => (l.kind as string) === 'fit'), j(withNet));
      const order = lines(g({ flags: fitFlags({ files: true, account: true, overlays: true }), storageMB: 9 })).map(l => l.kind as string);
      check('P-fit-line-order', j(order) === j(['overlays', 'account', 'files', 'fit', 'storage']), j(order));
      check('P-fit-tag', permTags(g({ flags: fitFlags({ files: true }) })).join() === 'files,fitting engine' && permTags(g({ flags: fitFlags() })).join() === 'fitting engine' && !permTags(g()).includes('fitting engine'));
      const fitInst = buildPromptView(req({ delta: g({ flags: fitFlags() }), requested: g({ flags: fitFlags() }) }), ctx());
      check('PV-fit-row', fitInst.lines.length === 1 && (fitInst.lines[0].kind as string) === 'fit', j(fitInst.lines.map(l => l.kind)));
      check('RS-fit-not-out', !canSendOut(g({ flags: fitFlags() }), false) && !couldSeeNames(g({ flags: fitFlags() }), false));
    }
    // An update draws the delta, but the names facts read the whole requested grant.
    // (a) 1.0 holds overlays with no way out (sees names); 1.1 adds files: the new files row warns about names.
    const heldOverlays = g({ flags: flags({ overlays: true }) }), addFiles = g({ flags: flags({ overlays: true, files: true }) });
    const updA = buildPromptView(req({ previous: { version: '1.0.0', granted: heldOverlays }, delta: g({ flags: flags({ files: true }) }), requested: addFiles }), ctx());
    const rowA = updA.lines.find(l => l.kind === 'files');
    check('PV-files-update-names-from-whole', rowA?.new === true && rowA.detail === `${FILES_BASE} What it saves can include your character names.` &&
      updA.unchanged.find(l => l.kind === 'overlays')?.detail.includes('character names') === true, j([updA.lines, updA.unchanged]));
    // (b) 1.0 holds network (sends out, sees no names); 1.1 adds overlays + files: neither new row claims names.
    const heldNet = g({ network: ['https://a.example'] }), addBoth = g({ network: ['https://a.example'], flags: flags({ overlays: true, files: true }) });
    const updB = buildPromptView(req({ previous: { version: '1.0.0', granted: heldNet }, delta: g({ flags: flags({ overlays: true, files: true }) }), requested: addBoth }), ctx());
    check('PV-files-update-no-false-names', updB.lines.some(l => l.kind === 'files') && updB.lines.some(l => l.kind === 'overlays') &&
      updB.lines.every(l => !l.detail.includes('character names')) && updB.unchanged.some(l => l.kind === 'network'), j([updB.lines, updB.unchanged]));
  }
  {
    const groups = groupCharacters([{ id: 1, name: 'A' }, { id: 2, name: 'B' }, { id: 3, name: 'C' }], [{ id: 'g1', name: 'Main', characterIds: [2, 9] }, { id: 'g2', name: 'Empty', characterIds: [] }]);
    check('PV-picker-groups', j(groups.map(x => [x.name, x.characters.map(c => c.id)])) === '[["Main",[2]],["Characters",[1,3]]]', j(groups));
  }

  // ---- permission reset rules ----------------------------------------------------------------------------------------------
  {
    check('RS-predicate', canSendOut(g({ network: ['https://a.example'] }), false) && canSendOut(g({ services: { 'x.y': { range: '^1', provider: null } } }), false) &&
      canSendOut(g(), true) && canSendOut(g({ flags: flags({ ai: true }) }), false) && canSendOut(g({ flags: flags({ account: true }) }), false) &&
      !canSendOut(g({ flags: flags({ overlays: true }) }), false));
    // Saving to a file the user picks is not "sending data out"; the line says what a saved file can hold instead.
    check('RS-files-not-out', !canSendOut(g({ flags: flags({ files: true }) }), false) && !canSendOut(g({ flags: flags({ files: true, overlays: true }) }), false) &&
      couldSeeNames(g({ flags: flags({ files: true, overlays: true }) }), false));
    const overlays = g({ flags: flags({ overlays: true }) });
    check('RS-could-see-names', couldSeeNames(overlays, false) && !couldSeeNames(overlays, true) && !couldSeeNames(g(), false) &&
      couldSeeNames(g({ flags: flags({ hotkeys: true }) }), false) && couldSeeNames(g({ flags: flags({ windowThumbnails: true }) }), false) &&
      !couldSeeNames(g({ flags: flags({ overlays: true }), network: ['https://a.example'] }), false));
    check('RS-needs-reset-escalation', needsReset({ g: overlays, provides: false }, { g: g({ flags: flags({ overlays: true }), network: ['https://a.example'] }), provides: false }));
    const one = g({ flags: flags({ overlays: true }), network: ['https://a.example'] });
    const two = g({ flags: flags({ overlays: true }), network: ['https://a.example', 'https://b.example'] });
    check('RS-needs-reset-already-out', !needsReset({ g: one, provides: false }, { g: two, provides: false }));
    check('RS-needs-reset-no-previous', !needsReset(undefined, { g: two, provides: false }));
    check('RS-needs-reset-provides-only', needsReset({ g: overlays, provides: false }, { g: overlays, provides: true }));
    check('RS-needs-reset-still-sealed', !needsReset({ g: overlays, provides: false }, { g: g({ flags: flags({ overlays: true, hotkeys: true }) }), provides: false }));
    check('RS-needs-reset-no-name-access-before', !needsReset({ g: g({ flags: flags({ notifications: true }) }), provides: false }, { g: two, provides: false }));
    // API 1.2.0: game events show other players' names to a plugin with no way out, so it counts as one that could see names.
    const ge = g({ gameEvents: ['mining'] }), geNet = g({ gameEvents: ['mining'], network: ['https://a.example'] });
    const chat = g({ logs: ['chatlogs'] });
    check('RS-could-see-names-chatlogs', couldSeeNames(chat, false) && couldSeeNames(g(), false, ['chatlogs']) && !couldSeeNames(g({ logs: ['chatlogs'], network: ['https://a.example'] }), false) &&
      !couldSeeNames(chat, true) && !couldSeeNames(g({ logs: ['gamelogs'] }), false));
    check('RS-needs-reset-chatlogs', needsReset({ g: chat, provides: false }, { g: g({ logs: ['chatlogs'], network: ['https://a.example'] }), provides: false }) &&
      needsReset({ g: g(), provides: false, revoked: ['chatlogs'] }, { g: g({ network: ['https://a.example'] }), provides: false }));
    check('RS-could-see-names-gameevents', couldSeeNames(ge, false) && !couldSeeNames(geNet, false) && !couldSeeNames(ge, true) && !couldSeeNames(g(), false));
    check('RS-needs-reset-gameevents', needsReset({ g: ge, provides: false }, { g: geNet, provides: false }) && !needsReset({ g: geNet, provides: false }, { g: geNet, provides: false }) &&
      !needsReset({ g: ge, provides: false }, { g: g({ gameEvents: ['mining', 'combat'] }), provides: false }));
    // a revoked gameEvents grant still counts: the plugin saw names while it held it, and what it stored may hold them
    check('RS-needs-reset-gameevents-revoked', needsReset({ g: g(), provides: false, revoked: ['gameEvents'] }, { g: g({ network: ['https://a.example'] }), provides: false }) &&
      !needsReset({ g: g(), provides: false, revoked: ['esi'] }, { g: g({ network: ['https://a.example'] }), provides: false }) &&
      !needsReset({ g: g({ network: ['https://a.example'] }), provides: false, revoked: ['gameEvents'] }, { g: g({ network: ['https://a.example', 'https://b.example'] }), provides: false }));
    const r = ['r', 1];
    const data = { a: 1, __settings: { x: 1 }, __overlays: [['k1', r], ['bob', r], 'junk'], __other: 2 };
    check('RS-filter', j(filterStorage(data, new Set(['k1']))) === j({ __settings: { x: 1 }, __overlays: [['k1', r]] }), j(filterStorage(data, new Set(['k1']))));
    check('RS-filter-no-overlays', j(filterStorage({ a: 1, __settings: 5 }, new Set())) === j({ __settings: 5 }));
    check('RS-filter-all-dropped', j(filterStorage({ __overlays: [['x', 1]] }, new Set(['k1']))) === j({}));
  }

  // ---- issued keys -------------------------------------------------------------------------------------------------
  {
    const file = path.join(dir, 'issued-keys.json');
    const timers: (() => void)[] = [];
    const writes: string[] = [];
    const ik = new IssuedKeys(file, { setTimer: fn => { timers.push(fn); return timers.length; }, clearTimer: () => {}, write: (f, d) => { writes.push(d); fs.writeFileSync(f, d); } });
    for (let i = 0; i < 1030; i++) ik.record('p', `k${i}`);
    const set = ik.of('p');
    check('IK-cap', set.size === 1024 && !set.has('k0') && !set.has('k5') && set.has('k6') && set.has('k1029'), String(set.size));
    check('IK-throttle', writes.length === 0 && timers.length === 1, `${writes.length} writes, ${timers.length} timers`);
    timers[0]();
    check('IK-throttle-writes-once', writes.length === 1);
    ik.record('p', 'k1029'); // a key already known changes nothing
    check('IK-known-key-no-write', timers.length === 1);
    ik.record('q', 'x');
    ik.flush();
    const again = new IssuedKeys(file);
    check('IK-persist', again.of('p').size === 1024 && again.of('p').has('k6') && again.of('q').has('x') && again.of('nobody').size === 0);
    again.forget('q');
    again.flush();
    check('IK-forget', !new IssuedKeys(file).of('q').has('x') && new IssuedKeys(file).of('p').size === 1024);
    // A locked file is not "no file": it is not overwritten with this session's keys alone; once readable the old keys and the new ones are written.
    fs.writeFileSync(file, JSON.stringify({ version: 1, plugins: { p: ['a'], q: ['b'] } }));
    const bytes = fs.readFileSync(file);
    let on = true;
    const read = { win32: true, sleep: () => {}, readFileSync: (f: string, enc: 'utf8') => { if (on) throw Object.assign(new Error('locked'), { code: 'EBUSY' }); return fs.readFileSync(f, enc); } };
    const lk = new IssuedKeys(file, { read, setTimer: () => 1, clearTimer: () => {} });
    lk.record('p', 'c'); lk.forget('q');
    check('IK-busy-forever-file-untouched', lk.flush() === false && fs.readFileSync(file).equals(bytes) && lk.of('p').has('c'));
    on = false;
    check('IK-busy-then-free-old-plus-new', lk.flush() === true && JSON.stringify([...new IssuedKeys(file).of('p')]) === '["a","c"]' && new IssuedKeys(file).of('q').size === 0);
    fs.writeFileSync(file, '{not json');
    check('IK-corrupt-is-empty', new IssuedKeys(file).of('p').size === 0);
  }

  // ---- the prompt on screen: which window, the shields, the title bar, the answers -------------------------------------------------------
  {
    let call!: (e: IpcEvt, m: unknown, p: unknown, gesture?: unknown) => Promise<{ ok: boolean; error?: { code: string } }>;
    const server = new HostUiServer({ handle: (_c, fn) => { call = fn as typeof call; } });
    const events: string[] = [];
    const wcs: Record<WindowId, number> = { main: 1, 'popout:a': 2, 'popout:b': 3, 'popout:c': 4, toast: 9 } as never;
    for (const [win, id] of Object.entries(wcs)) server.attach({ id, send: (_ch, ev, data) => { events.push(`${win}:${ev}:${data === null ? 'null' : typeof data === 'boolean' ? String(data) : (data as PromptView).id}`); } }, win as WindowId);
    const from = (win: WindowId): IpcEvt => ({ sender: { id: wcs[win] }, senderFrame: { url: 'eve-host://app/index.html', parent: null } });
    let windows: WindowId[] = ['main', 'popout:a', 'popout:b'];
    const minimised = new Set<WindowId>();
    const focused = new Set<WindowId>(['main']);
    const pinned = new Set<WindowId>();
    // main 0..1000 x 0..700; a is on a second monitor; b overlaps the main window's lower right
    const bounds: Record<string, { x: number; y: number; width: number; height: number }> = {
      main: { x: 0, y: 0, width: 1000, height: 700 }, 'popout:a': { x: 1100, y: 0, width: 400, height: 300 }, 'popout:b': { x: 900, y: 500, width: 400, height: 300 },
      'popout:c': { x: 3000, y: 0, width: 400, height: 300 },
    };
    const log: string[] = [];
    let avoid: { x: number; y: number; width: number; height: number } | null = null;
    const q = new PromptQueue<PromptView>();
    const ui = new PromptUi({
      server, queue: q, windows: () => windows, isFocused: w => focused.has(w), flash: w => log.push(`flash:${w}`), unflash: w => log.push(`unflash:${w}`),
      minimized: w => minimised.has(w), mainPlugin: () => 'm',
      bounds: w => (minimised.has(w) ? undefined : bounds[w]), pinned: w => pinned.has(w), setShieldPin: (w, on) => log.push(`pin:${w}:${on}`),
      setRequest: (w, t) => log.push(`request:${w}:${t ?? '-'}`), hideView: (id, r) => log.push(`hide:${id}:${r}`), unhideView: (id, r) => log.push(`unhide:${id}:${r}`),
      overlays: { hideAll: r => log.push(`hideAll:${r}`), restoreAll: r => log.push(`restoreAll:${r}`), setAvoid: r => { avoid = r; } },
      characters: () => ({ groups: [], locked: false }), known: ids => ids.every(i => i === 7001), addCharacters: () => log.push('addChars'),
      size: () => ({ width: 1280, height: 800 }), // every window large enough for the prompt (the small-window notice is PN-*)
    });
    const view = (id: string, pluginId: string, over: Partial<PromptView> = {}): PromptView => ({
      id, pluginId, name: pluginId.toUpperCase(), version: '1', colorClass: 'c-fit', kind: 'install', lines: [], unchanged: [], charactersAsked: false, ...over,
    });
    ui.refresh();
    void q.enqueue('c', view('pc1', 'c', { charactersAsked: true, charactersLevel: 'all' }), 'pc1').catch(() => {});
    // Only the pop-out that overlaps the prompt's window is shielded (its pin dropped); the one on the second monitor keeps its live view
    check('PC-main-and-shields', log.join() === 'hide:b:shield:pc1,pin:popout:b:true,hideAll:prompt,request:main:Permission request · C' &&
      events.join() === 'popout:b:prompt.shield:true,main:prompt.show:pc1', `${log.join()} | ${events.join()}`);
    check('PC-nonintersecting-popout-keeps-live-view', !log.some(x => x.startsWith('hide:a')) && !events.some(x => x.startsWith('popout:a:prompt.shield')) &&
      (await call(from('popout:a'), 'prompt.shielded', {}) as { result?: unknown }).result === false);
    // a pinned pop-out is shielded wherever it is, and unshielded when it is unpinned
    log.length = 0; events.length = 0;
    pinned.add('popout:a');
    ui.refresh();
    check('PC-pinned-popout-shielded', log.join() === 'hide:a:shield:pc1,pin:popout:a:true' && events.join() === 'popout:a:prompt.shield:true', `${log.join()} | ${events.join()}`);
    log.length = 0; events.length = 0;
    pinned.delete('popout:a');
    ui.refresh();
    check('PC-unpinned-popout-unshielded', log.join() === 'unhide:a:shield:pc1,pin:popout:a:false' && events.join() === 'popout:a:prompt.shield:false', `${log.join()} | ${events.join()}`);
    // moving a pop-out off the main window lifts its shield; moving it back shields it again
    log.length = 0; events.length = 0;
    bounds['popout:b'] = { x: 2000, y: 500, width: 400, height: 300 };
    ui.refresh();
    const away = log.join() === 'unhide:b:shield:pc1,pin:popout:b:false' && events.join() === 'popout:b:prompt.shield:false';
    log.length = 0; events.length = 0;
    bounds['popout:b'] = { x: 900, y: 500, width: 400, height: 300 };
    ui.refresh();
    check('PC-move-follows-intersection', away && log.join() === 'hide:b:shield:pc1,pin:popout:b:true' && events.join() === 'popout:b:prompt.shield:true', `${away} ${log.join()} | ${events.join()}`);
    // the overlays hide only while the prompt's window is in front: unfocused, they stay; focused, they hide
    log.length = 0;
    focused.delete('main');
    ui.refresh();
    const stay = log.join() === 'restoreAll:prompt';
    log.length = 0;
    focused.add('main');
    ui.refresh();
    check('PC-overlays-only-when-prompt-in-front', stay && log.join() === 'hideAll:prompt' && ui.inFront(), log.join());
    // An unfocused but visible prompt window still keeps the overlays off its bounds; minimised, nothing to avoid
    focused.delete('main');
    ui.refresh();
    const avoidUnfocused = JSON.stringify(avoid) === JSON.stringify(bounds.main);
    minimised.add('main');
    ui.refresh();
    const avoidMin = avoid === null;
    minimised.delete('main');
    focused.add('main');
    ui.refresh();
    check('PC-overlays-avoid-visible-unfocused-prompt-window', avoidUnfocused && avoidMin && JSON.stringify(avoid) === JSON.stringify(bounds.main));
    log.length = 0;
    log.length = 0; events.length = 0;
    check('PC-no-flash-when-focused', !log.some(x => x.startsWith('flash')) && ui.flashes === 0);
    check('PC-current-only-for-its-window', (await call(from('main'), 'prompt.current', {})).ok && (await call(from('popout:a'), 'prompt.current', {}) as { result?: unknown }).result === null);
    const err = async (win: WindowId, params: unknown) => { const r = await call(from(win), 'prompt.answer', params); return r.ok ? 'ok' : r.error?.code; };
    check('PC-answer-validation', await err('main', { id: 'zz', decision: 'allow' }) === 'bad_params' && await err('main', { id: 'pc1', decision: 'maybe' }) === 'bad_params' &&
      await err('main', { id: 'pc1', decision: 'allow', selected: [] }) === 'bad_params' && await err('main', { id: 'pc1', decision: 'allow', selected: [1.5] }) === 'bad_params' &&
      await err('main', { id: 'pc1', decision: 'allow', selected: [9999] }) === 'bad_params' && await err('main', { id: 'pc1', decision: 'deny', selected: [7001] }) === 'bad_params' &&
      await err('main', null) === 'bad_params' && q.current()?.id === 'pc1');
    check('PC-answer-other-window', await err('popout:a', { id: 'pc1', decision: 'deny' }) === 'not_permitted' && q.current()?.id === 'pc1');
    check('PC-characters-only-for-its-window', (await call(from('popout:b'), 'prompt.characters', {})).error?.code === 'not_permitted' && (await call(from('main'), 'prompt.characters', {})).ok);
    log.length = 0; events.length = 0;
    // Permission answer gate: an Allow of an install or update of a plugin that is not bundled (no `source` reads as not bundled) needs a
    // user gesture and the tick, as prompt.answerBatch rules 7 and 9 do; `ticked` is exactly true, and only an Allow of an install or update carries it.
    const errG = async (params: unknown, gesture: unknown) => { const r = await call(from('main'), 'prompt.answer', params, gesture); return r.ok ? 'ok' : r.error?.code; };
    const sel = { id: 'pc1', decision: 'allow', selected: [7001] };
    check('PG-allow-needs-gesture', await errG({ ...sel, ticked: true }, false) === 'not_permitted' && q.current()?.id === 'pc1');
    check('PG-allow-needs-tick', await errG(sel, true) === 'not_permitted' && q.current()?.id === 'pc1');
    check('PG-neither', await err('main', sel) === 'not_permitted' && q.current()?.id === 'pc1');
    check('PG-ticked-exactly-true', await errG({ ...sel, ticked: false }, true) === 'bad_params' && await errG({ ...sel, ticked: 'yes' }, true) === 'bad_params' && q.current()?.id === 'pc1');
    check('PG-deny-takes-no-tick', await errG({ id: 'pc1', decision: 'deny', ticked: true }, true) === 'bad_params' && q.current()?.id === 'pc1');
    const answered = q.current() && new Promise<unknown>(r => { void (async () => r(await errG({ ...sel, ticked: true }, true)))(); });
    check('PC-answer-ok', await answered === 'ok');
    check('PC-teardown', log.join() === 'unhide:b:shield:pc1,pin:popout:b:false,request:main:-,unflash:main,restoreAll:prompt', log.join());
    check('PC-teardown-events', events.includes('main:prompt.show:null') && events.includes('popout:b:prompt.shield:false'), events.join());
    // a prompt of a popped-out plugin shows in its own window; the others (the main window is not a pop-out) are not shielded
    log.length = 0; events.length = 0;
    // an install or update question of a popped-out plugin is the host's: the main window asks it (only a request from the plugin's view shows there)
    void q.enqueue('a', view('pa0', 'a', { previousVersion: '0.9', kind: 'update' }), 'pa0').catch(() => {});
    check('PC-update-stays-in-main', events.includes('main:prompt.show:pa0') && !events.includes('popout:a:prompt.show:pa0') && ui.showing(), `${log.join()} | ${events.join()}`);
    check('PG-update-needs-gesture-and-tick', await err('main', { id: 'pa0', decision: 'allow' }) === 'not_permitted' && q.current()?.id === 'pa0');
    q.cancel('a');
    // a bundled install, and a runtime ask of a plugin that is not bundled, answer as before: no gesture, no tick
    void q.enqueue('a', view('pb0', 'a', { source: 'bundled' }), 'pb0').catch(() => {});
    check('PG-bundled-as-before', await err('main', { id: 'pb0', decision: 'allow' }) === 'ok' && q.current() === null);
    void q.enqueue('a', view('pb1', 'a', { previousVersion: '0.9', kind: 'runtime', source: 'market' }), 'pb1').catch(() => {});
    check('PG-runtime-as-before', await err('popout:a', { id: 'pb1', decision: 'allow' }) === 'ok' && q.current() === null);
    check('PC-showing-false-when-idle', !ui.showing());
    log.length = 0; events.length = 0; ui.flashes = 0; // the PG asks above flashed the unfocused pop-out; the counts below start here
    bounds['popout:a'] = { x: 800, y: 0, width: 400, height: 300 }; // now over the main window's upper right, clear of b
    void q.enqueue('a', view('pa1', 'a', { previousVersion: '0.9', kind: 'runtime' }), 'pa1').catch(() => {});
    check('PC-own-popout', events.includes('popout:a:prompt.show:pa1') && log.includes('request:popout:a:Permission update · A') && !log.includes('hide:b:shield:pa1') && !log.includes('hide:a:shield:pa1') && log.includes('flash:popout:a'), `${log.join()} | ${events.join()}`);
    check('PC-main-shielded-when-prompt-in-popout', log.includes('hide:m:shield:pa1') && events.includes('main:prompt.shield:true') && (await call(from('main'), 'prompt.shielded', {}) as { result?: unknown }).result === true &&
      (await call(from('popout:a'), 'prompt.shielded', {}) as { result?: unknown }).result === false);
    check('PC-flash-unfocused', ui.flashes === 1);
    // its pop-out closes while the prompt shows: it moves to the main window
    log.length = 0; events.length = 0;
    windows = ['main', 'popout:b'];
    ui.refresh();
    check('PC-moves-when-window-closes', events.includes('popout:a:prompt.show:null') && events.includes('main:prompt.show:pa1') && log.includes('request:main:Permission update · A') && log.includes('request:popout:a:-'), `${log.join()} | ${events.join()}`);
    // minimised: the overlays come back, and hide again when the window is restored
    log.length = 0;
    minimised.add('main');
    ui.refresh();
    const back1 = log.includes('restoreAll:prompt');
    minimised.delete('main');
    ui.refresh();
    check('PC-overlays-follow-minimise', back1 && log.includes('hideAll:prompt'), log.join());
    // a pop-out that opens while the prompt shows is shielded at once
    log.length = 0; events.length = 0;
    windows = ['main', 'popout:b', 'popout:c'];
    bounds['popout:c'] = { x: 500, y: 100, width: 400, height: 300 }; // over the main window
    ui.refresh();
    check('PC-new-popout-shielded', log.includes('hide:c:shield:pa1') && events.includes('popout:c:prompt.shield:true'), `${log.join()} | ${events.join()}`);
    windows = ['main', 'popout:b'];
    ui.refresh();
    // no window at all: the prompt waits, everything is undone; a window comes back: it shows again
    log.length = 0;
    windows = [];
    ui.refresh();
    check('PC-waits-without-window', q.current() === null && q.has('a') && log.includes('restoreAll:prompt'), log.join());
    windows = ['popout:b'];
    ui.refresh();
    check('PC-shows-in-any-window', q.current()?.id === 'pa1' && ui.flashes >= 2);
    log.length = 0;
    q.cancel('a');
    check('PC-cancel-tears-down', q.current() === null && !q.has('a') && log.at(-1) === 'unflash:popout:b' && !log.includes('restoreAll:prompt'), log.join());
    // the count of the plugin prompts in the line: the page gets "place" with the view, and again when the line grows or shrinks under the same prompt
    log.length = 0; events.length = 0;
    void q.enqueue('d1', view('pd1', 'd1'), 'pd1').catch(() => {}); void q.enqueue('d2', view('pd2', 'd2'), 'pd2').catch(() => {});
    const placeOf = async (): Promise<string> => j(((await call(from('popout:b'), 'prompt.current', {}) as { result?: PromptView | null }).result ?? null)?.place);
    check('PC-place-in-view', await placeOf() === '{"n":1,"of":2}' && events.filter(x => x === 'popout:b:prompt.show:pd1').length === 2, `${await placeOf()} | ${events.join()}`); // shown with 1 of 1 (no place), then again as the second joins
    q.enqueue('d3', view('pd3', 'd3'), 'pd3').catch(() => {});
    check('PC-place-grows', await placeOf() === '{"n":1,"of":3}' && events.filter(x => x === 'popout:b:prompt.show:pd1').length === 3, events.join());
    q.answer('pd1', { decision: 'deny' });
    check('PC-place-next', q.current()?.id === 'pd2' && await placeOf() === '{"n":2,"of":3}', await placeOf());
    q.cancel('d3');
    check('PC-place-shrinks', await placeOf() === '{"n":2,"of":2}', await placeOf());
    q.answer('pd2', { decision: 'deny' });
    check('PC-place-ends', q.current() === null && !ui.showing());
    // "Add characters" in the picker: only the window that shows the prompt may ask, and only while one is current
    const addCall = async (win: WindowId) => { const r = await call(from(win), 'prompt.addCharacters', {}); return r.ok ? 'ok' : r.error?.code; };
    check('PC-add-characters-needs-prompt', await addCall('popout:b') === 'not_permitted' && !log.includes('addChars'));
    q.enqueue('d4', view('pd4', 'd4', { charactersAsked: true, charactersLevel: 'selected' }), 'pd4').catch(() => {});
    check('PC-add-characters-other-window', await addCall('popout:a') === 'not_permitted' && !log.includes('addChars'));
    check('PC-add-characters-ok', await addCall('popout:b') === 'ok' && log.includes('addChars'), log.join());
    q.cancel('d4');
  }

  // The application menu and the page reload gate.
  {
    const calls: (null)[] = [];
    const menu = { setApplicationMenu: (m: null) => { calls.push(m); } };
    check('AM-product-clears-menu', applyAppMenu(false, menu) === true && calls.length === 1 && calls[0] === null);
    check('AM-test-build-keeps-menu', applyAppMenu(true, menu) === false && calls.length === 1);
    const g = new CrashGate();
    check('CG-clean-exit-no-reload', g.allow('clean-exit', 0) === false);
    check('CG-crash-reloads', g.allow('crashed', 0) && g.allow('killed', 1_000) && g.allow('oom', 2_000));
    check('CG-loop-stops', g.allow('crashed', 3_000) === false);
    check('CG-allowed-again-later', g.allow('crashed', 70_000) === true);
  }

  // The channel picker names the plugin's source like any prompt: a chat consent with no trust marker would read as the app's own.
  {
    const q = new PromptQueue<PromptView>();
    const host = { registry: { manifestOf: (id: string) => (id === 'acme.a' ? mf('acme.a', {}, '1.0.0') : undefined), sourceOf: () => 'manual' as PromptView['source'] } };
    const ask = productChannelAsk(q, () => host);
    void ask('acme.a', ['Home Intel'], []);
    const shown = q.current()?.item;
    check('PV-channels-source', shown?.kind === 'channels' && shown.source === 'manual' && shown.channels?.seen.join() === 'Home Intel', JSON.stringify(shown));
    let code = '';
    try { void ask('acme.b', [], []); } catch (e) { code = (e as { code?: string }).code ?? ''; }
    check('PV-channels-unknown-plugin', code === 'unavailable', code);
  }

  // The product's prompt view (main.ts) for a plugin the registry does not hold yet, from the staged manifest in the request.
  {
    const registered = new Map<string, ManifestV1>([['acme.old', { ...mf('acme.old', { overlays: true }, '1.0.0'), name: 'Old Name', color: '#00ff00' }]]);
    let seq = 0;
    const view = productPromptView({
      reserve: () => `p${++seq}`, manifestOf: id => registered.get(id), isViewShown: () => true,
      colorClass: m => `c-${m.color ?? 'none'}`,
    });
    const staged: ManifestV1 = { ...mf('acme.new', { network: ['https://api.example.com'], characters: 'all' }, '2.0.0'), name: 'Staged', color: '#ff8000' };
    const store = new GrantStore(path.join(dir, 'pv-grants.json'));
    store.load();
    const asks: AskRequest[] = [];
    const queued: PromptView[] = [];
    const q2 = new PromptQueue<PromptView>();
    q2.onCurrent(c => { if (c) { queued.push(c.item); q2.answer(c.id, { decision: 'deny' }); } });
    const p2 = new UiPrompter({ queue: q2, view: r => { asks.push(r); return view(r); } });
    const r = await ensureGrant(store, p2, staged, {}, undefined, { recordDeny: false, source: 'market' });
    const v = queued[0];
    check('PV-staged-unregistered: an install ask carries the staged manifest; the view is built from it (name, colour, the network and characters lines), kind install',
      r === null && asks[0]?.staged === staged && v !== undefined && v.pluginId === 'acme.new' && v.name === 'Staged' && v.version === '2.0.0' && v.colorClass === 'c-#ff8000'
      && v.kind === 'install' && v.source === 'market' && v.lines.some(l => l.kind === 'network') && v.charactersAsked === true, j(v));
    let threw = '';
    try { view(req({ plugin: { id: 'acme.ghost', name: 'Ghost', version: '1.0.0' } })); } catch (e) { threw = String((e as { code?: string }).code); }
    check('PV-unregistered-no-manifest: a plain ask of a plugin the registry does not hold still fails (unavailable)', threw === 'unavailable', threw);
    const upd = view(req({ plugin: { id: 'acme.old', name: 'Old Name', version: '1.1.0' }, staged: { ...registered.get('acme.old')!, version: '1.1.0', name: 'New Name', color: '#0000ff' }, previous: { version: '1.0.0', granted: g() } }));
    check('PV-staged-registered: a staged update of a registered plugin takes the staged manifest (its colour), never runtime',
      upd.colorClass === 'c-#0000ff' && upd.kind === 'update', j({ c: upd.colorClass, k: upd.kind }));
    const plain = view(req({ plugin: { id: 'acme.old', name: 'Old Name', version: '1.0.0' } }));
    check('PV-registered-plain: a plain ask of a registered plugin uses the registry manifest and its shown view', plain.colorClass === 'c-#00ff00' && plain.kind === 'runtime', j({ c: plain.colorClass, k: plain.kind }));
    let mixed = '';
    try { view(req({ plugin: { id: 'acme.new', name: 'Staged', version: '2.0.0' }, staged: { ...staged, id: 'acme.other' } })); } catch (e) { mixed = String((e as { code?: string }).code); }
    check('PV-staged-other-id: a staged manifest of another id is not used', mixed === 'unavailable', mixed);
  }

  // One factory makes the product's prompter (main.ts) and the market test mode's (testmode-market.ts).
  {
    const q3 = new PromptQueue<PromptView>();
    const host: { registry: { manifestOf(id: string): ManifestV1 | undefined }; isViewShown(id: string): boolean } = {
      registry: { manifestOf: id => (id === 'acme.reg' ? { ...mf('acme.reg', { overlays: true }, '1.0.0'), name: 'Reg' } : undefined) }, isViewShown: () => true,
    };
    let hostNow: typeof host | undefined;
    const p3 = productPrompter(q3, () => hostNow); // the host is made after the prompter: it is read at each ask
    const got: PromptView[] = [];
    q3.onCurrent(c => { if (c) { got.push(c.item); q3.answer(c.id, { decision: 'deny' }); } });
    q3.setVisible(true);
    const staged: ManifestV1 = { ...mf('acme.fresh', { network: ['https://api.example.com'] }, '1.0.0'), name: 'Fresh', color: '#ff8000' };
    const a1 = await p3.ask(req({ plugin: { id: 'acme.fresh', name: 'Fresh', version: '1.0.0' }, staged }));
    hostNow = host;
    const a2 = await p3.ask(req({ plugin: { id: 'acme.reg', name: 'Reg', version: '1.0.0' } }));
    check('PF-factory: productPrompter queues the view productPromptView builds (a staged manifest before the host exists; the registry\'s, runtime, after)',
      p3 instanceof UiPrompter && a1.decision === 'deny' && a2.decision === 'deny' && got.length === 2 && got[0].pluginId === 'acme.fresh' && got[0].kind === 'install'
      && got[0].colorClass === paletteClass(staged) && got[1].pluginId === 'acme.reg' && got[1].kind === 'runtime', j(got.map(v => [v.pluginId, v.kind, v.colorClass])));
    const src = (f: string) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
    const sites = ['main.ts', 'testmode-market.ts'].map(f => ({ f, s: src(f) }));
    check('PF-one-factory: main.ts and testmode-market.ts both make their prompter with productPrompter, and neither builds a UiPrompter or a productPromptView itself',
      sites.every(x => (x.s.match(/\bproductPrompter\(/g) ?? []).length === 1 && !/new UiPrompter\(|productPromptView\(/.test(x.s)),
      j(sites.map(x => [x.f, (x.s.match(/\bproductPrompter\(/g) ?? []).length, /new UiPrompter\(/.test(x.s), /productPromptView\(/.test(x.s)])));
  }

  // ---- A pop-out under 480x400 draws a short notice instead of the prompt -----------------
  {
    let call!: (e: IpcEvt, m: unknown, p: unknown) => Promise<{ ok: boolean; result?: unknown; error?: { code: string } }>;
    const server = new HostUiServer({ handle: (_c, fn) => { call = fn as typeof call; } });
    const events: string[] = [];
    const wcs: Record<string, number> = { main: 11, 'popout:a': 12, 'popout:b': 13, 'view:characters': 14 };
    for (const [win, id] of Object.entries(wcs)) {
      server.attach({ id, send: (_ch, ev, data) => {
        if (ev !== 'prompt.show') { events.push(`${win}:${ev}:${String(data)}`); return; }
        const v = data as PromptView | null;
        events.push(`${win}:${v === null ? 'null' : `${v.id}${v.notice ? ':notice' : ''}`}`);
      } }, win as WindowId);
    }
    const from = (win: WindowId): IpcEvt => ({ sender: { id: wcs[win] }, senderFrame: { url: 'eve-host://app/index.html', parent: null } });
    let windows: WindowId[] = ['main', 'popout:a'];
    const focused = new Set<WindowId>(['popout:a']);
    const sizes: Record<string, { width: number; height: number }> = { main: { width: 1280, height: 800 }, 'popout:a': { width: 360, height: 271 }, 'popout:b': { width: 640, height: 480 }, 'view:characters': { width: 400, height: 320 } };
    const far = (x: number) => ({ x, y: 0, width: 400, height: 300 });
    const log: string[] = [];
    let mains = 0;
    const q = new PromptQueue<PromptView>();
    const ui = new PromptUi({
      server, queue: q, windows: () => windows, isFocused: w => focused.has(w), flash: w => log.push(`flash:${w}`), unflash: w => log.push(`unflash:${w}`),
      minimized: () => false, mainPlugin: () => null, bounds: w => (w === 'main' ? far(0) : w === 'popout:a' ? far(2000) : w === 'popout:b' ? far(3000) : far(4000)), pinned: () => false,
      setRequest: (w, t) => log.push(`request:${w}:${t ?? '-'}`), hideView: () => {}, unhideView: () => {},
      overlays: { hideAll: () => {}, restoreAll: () => {} }, characters: () => ({ groups: [], locked: false }), known: () => true,
      size: w => sizes[w], showMain: () => { mains++; log.push('showMain'); },
    });
    const view = (id: string, pluginId: string, over: Partial<PromptView> = {}): PromptView => ({
      id, pluginId, name: pluginId.toUpperCase(), version: '1', colorClass: 'c-fit', kind: 'runtime', lines: [], unchanged: [], charactersAsked: false, ...over,
    });
    const answerFrom = async (win: WindowId, id: string) => { const r = await call(from(win), 'prompt.answer', { id, decision: 'deny' }); return r.ok ? 'ok' : r.error?.code; };
    const toMain = async (win: WindowId, p: unknown) => { const r = await call(from(win), 'prompt.toMain', p); return r.ok ? 'ok' : r.error?.code; };
    const current = async (win: WindowId) => { const r = await call(from(win), 'prompt.current', {}); const v = r.result as PromptView | null; return v === null || v === undefined ? 'null' : `${v.id}${v.notice ? ':notice' : ''}`; };
    ui.refresh();

    // 360x271: the pop-out draws the notice, no window draws the prompt, the title bar keeps the request state, the unfocused main is not used
    let a1: Promise<unknown> = q.enqueue('a', view('pn1', 'a'), 'pn1');
    check('PN-small-popout-notice: a runtime prompt of a 360x271 pop-out shows the notice there and the prompt nowhere',
      events.join() === 'popout:a:pn1:notice' && log.join() === 'request:popout:a:Permission request · A' && ui.showing(), `${events.join()} | ${log.join()}`);
    check('PN-current: the notice window gets the notice view, the main window none',
      await current('popout:a') === 'pn1:notice' && await current('main') === 'null');
    check('PN-notice-cannot-answer: the notice window and the main window (no prompt yet) cannot answer',
      await answerFrom('popout:a', 'pn1') === 'not_permitted' && await answerFrom('main', 'pn1') === 'not_permitted' && q.current()?.id === 'pn1');
    check('PN-notice-no-characters: the picker\'s characters never go to the notice window',
      (await call(from('popout:a'), 'prompt.characters', {})).error?.code === 'not_permitted');
    // the main window is visible (not focused): the prompt does not move
    events.length = 0; log.length = 0;
    ui.refresh();
    check('PN-no-move-on-main-visible: a visible, unfocused main window does not take the prompt', events.length === 0 && log.length === 0 && mains === 0, `${events.join()} | ${log.join()}`);
    check('PN-toMain-validation: only the notice window, only the current id',
      await toMain('main', { id: 'pn1' }) === 'not_permitted' && await toMain('popout:b', { id: 'pn1' }) === 'not_permitted' &&
      await toMain('popout:a', { id: 'zz' }) === 'bad_params' && await toMain('popout:a', {}) === 'bad_params' && await toMain('popout:a', null) === 'bad_params' &&
      await toMain('popout:a', { id: 'x'.repeat(65) }) === 'bad_params' && mains === 0 && events.length === 0, events.join());
    // "Show request": the main window is shown and focused, and draws the full prompt; the notice stays until the answer
    focused.delete('popout:a');
    const shown = await toMain('popout:a', { id: 'pn1' });
    check('PN-toMain-moves-prompt: Show request opens the main window and draws the full prompt there; the notice stays',
      shown === 'ok' && mains === 1 && events.join() === 'main:pn1' && log.join() === 'showMain,request:main:Permission request · A,flash:main' &&
      await current('main') === 'pn1' && await current('popout:a') === 'pn1:notice', `${shown} ${events.join()} | ${log.join()}`);
    check('PN-notice-still-cannot-answer', await answerFrom('popout:a', 'pn1') === 'not_permitted' && q.current()?.id === 'pn1');
    focused.add('main');
    events.length = 0; log.length = 0;
    ui.refresh();
    check('PN-main-focus-no-redraw: focusing the main window that already draws the prompt changes nothing', events.length === 0, events.join());
    check('PN-answer-from-main: one answer resolves the request and closes the notice',
      await answerFrom('main', 'pn1') === 'ok' && (await a1 as { decision?: string }).decision === 'deny' &&
      events.includes('main:null') && events.includes('popout:a:null') && log.includes('request:main:-') && log.includes('request:popout:a:-') && !ui.showing(), `${events.join()} | ${log.join()}`);

    // focusing the main window (a transition while the notice is up) draws the prompt there, without the click
    focused.clear(); focused.add('popout:a');
    events.length = 0; log.length = 0; mains = 0;
    a1 = q.enqueue('a', view('pn2', 'a'), 'pn2');
    const noticeFirst = events.join() === 'popout:a:pn2:notice';
    focused.clear(); focused.add('main');
    events.length = 0;
    ui.refresh();
    check('PN-main-focus-moves-prompt: the user focusing the main window draws the prompt there; Show request was not needed',
      noticeFirst && events.join() === 'main:pn2' && mains === 0 && await current('popout:a') === 'pn2:notice', events.join());
    await answerFrom('main', 'pn2'); await a1;

    // the main window already focused when the notice comes: no transition, so the prompt stays a notice until a click or a new focus
    focused.clear(); focused.add('main');
    events.length = 0;
    a1 = q.enqueue('a', view('pn3', 'a'), 'pn3');
    ui.refresh();
    check('PN-main-already-focused: a main window that had the focus before the notice does not take the prompt by itself',
      events.join() === 'popout:a:pn3:notice', events.join());
    // the pop-out grows to 640x480: the prompt is drawn there, full size; it shrinks again: the notice comes back
    events.length = 0; log.length = 0;
    sizes['popout:a'] = { width: 640, height: 480 };
    ui.refresh();
    const grown = events.join() === 'popout:a:pn3';
    sizes['popout:a'] = { width: 360, height: 271 };
    ui.refresh();
    check('PN-resize-swap: a pop-out that grows to 640x480 draws the prompt; shrunk again it draws the notice', grown && events.join() === 'popout:a:pn3,popout:a:pn3:notice' && !log.includes('request:popout:a:-'), `${events.join()} | ${log.join()}`);
    // the edges: under 480 wide or under 400 tall
    const at = (width: number, height: number): string => { sizes['popout:a'] = { width, height }; events.length = 0; ui.refresh(); return events.join(); };
    const e1 = at(480, 400), e2 = at(479, 400), e3 = at(480, 399), e4 = at(480, 400);
    check('PN-edges: 480x400 draws the prompt, 479x400 and 480x399 the notice', e1 === 'popout:a:pn3' && e2 === 'popout:a:pn3:notice' && e3 === '' && e4 === 'popout:a:pn3', [e1, e2, e3, e4].join(' / '));
    check('PN-wide-answers-in-popout: at or above the threshold the pop-out answers as today', await answerFrom('popout:a', 'pn3') === 'ok' && !ui.showing());
    await a1;

    // 640x480: nothing changes (the prompt in the pop-out)
    events.length = 0;
    sizes['popout:a'] = { width: 640, height: 480 };
    a1 = q.enqueue('a', view('pn4', 'a'), 'pn4');
    check('PN-wide-unchanged: a 640x480 pop-out draws the prompt as today', events.join() === 'popout:a:pn4' && await current('popout:a') === 'pn4', events.join());
    await answerFrom('popout:a', 'pn4'); await a1;

    // The channel picker follows the same rule. A 360x320 pop-out draws the notice; Show request draws the full picker in the main window
    focused.clear(); focused.add('popout:a');
    events.length = 0; log.length = 0; mains = 0;
    sizes['popout:a'] = { width: 360, height: 320 };
    a1 = q.enqueue('a', view('pn5', 'a', { kind: 'channels', channels: { seen: [], picked: [] } }), 'pn5');
    const chNotice = events.join() === 'popout:a:pn5:notice' && log.join() === 'request:popout:a:Chat channels · A' && await answerFrom('popout:a', 'pn5') === 'not_permitted';
    events.length = 0;
    focused.clear();
    const r5 = await toMain('popout:a', { id: 'pn5' });
    check('PN-channels-notice: the channel picker of a 360x320 pop-out draws the notice there; Show request draws the full picker in the main window',
      chNotice && r5 === 'ok' && mains === 1 && events.join() === 'main:pn5' && await current('main') === 'pn5' && await current('popout:a') === 'pn5:notice', `${chNotice} ${r5} ${events.join()}`);
    const chAns = await call(from('main'), 'prompt.answer', { id: 'pn5', decision: 'allow', channels: ['Intel'] });
    check('PN-channels-answer-in-main: the picker answers in the main window with its picks', chAns.ok && j(await a1) === j({ decision: 'allow', channels: ['Intel'] }) && !ui.showing(), j(chAns));

    // a window of unknown size is small
    {
      const keep = sizes['popout:b'];
      delete sizes['popout:b'];
      windows = ['main', 'popout:b'];
      events.length = 0;
      a1 = q.enqueue('b', view('pnu', 'b'), 'pnu');
      check('PN-unknown-size-notice: a pop-out whose size is unknown draws the notice', events.join() === 'popout:b:pnu:notice' && await answerFrom('popout:b', 'pnu') === 'not_permitted', events.join());
      q.answer('pnu', { decision: 'deny' }); await a1;
      sizes['popout:b'] = keep;
      windows = ['main', 'popout:a'];
    }

    // once a prompt of a run has moved to the main window and the main window stays in front, the rest of the run stays there
    windows = ['main', 'popout:a', 'popout:b'];
    sizes['popout:a'] = { width: 360, height: 271 };
    sizes['popout:b'] = { width: 360, height: 271 };
    focused.clear(); focused.add('popout:a');
    events.length = 0; mains = 0;
    {
      const ra = q.enqueue('a', view('pr1', 'a'), 'pr1'), rb = q.enqueue('b', view('pr2', 'b'), 'pr2');
      const first = events.length > 0 && !events.some(e => e !== 'popout:a:pr1:notice'); // drawn, then drawn again with its place in the run (1 of 2)
      await toMain('popout:a', { id: 'pr1' });
      focused.clear(); focused.add('main');
      ui.refresh();
      events.length = 0;
      const a = await answerFrom('main', 'pr1');
      await ra;
      check('PN-run-stays-in-main: two plugins in two small pop-outs; the first answered in the main window, the second draws in the main window',
        first && a === 'ok' && events.includes('main:pr2') && await current('main') === 'pr2' && await answerFrom('main', 'pr2') === 'ok', events.join());
      await rb;
    }
    // the main window leaves the front before the next prompt of the run: that prompt is a notice again
    focused.clear(); focused.add('popout:a');
    events.length = 0;
    {
      const ra = q.enqueue('a', view('pr3', 'a'), 'pr3'), rb = q.enqueue('b', view('pr4', 'b'), 'pr4');
      await toMain('popout:a', { id: 'pr3' });
      focused.clear(); focused.add('main');
      ui.refresh();
      focused.clear(); // the user clicks the game
      ui.refresh();
      events.length = 0;
      const a = await answerFrom('main', 'pr3');
      await ra;
      check('PN-run-unsticks: the main window left the front, so the next prompt of the run is a notice in its pop-out',
        a === 'ok' && events.join() === 'main:null,popout:a:null,popout:b:pr4:notice' && await current('main') === 'null', events.join());
      q.answer('pr4', { decision: 'deny' }); await rb;
    }
    windows = ['main', 'popout:a'];
    sizes['popout:b'] = { width: 640, height: 480 };

    // an update with the main window hidden goes to an open pop-out: a small one draws the notice; Show request opens the main window, which draws it once it is open
    windows = ['popout:a'];
    focused.clear(); focused.add('popout:a');
    events.length = 0; log.length = 0; mains = 0;
    a1 = q.enqueue('a', view('pn6', 'a', { kind: 'update', previousVersion: '0.9' }), 'pn6');
    const upd = events.join() === 'popout:a:pn6:notice' && log.join() === 'request:popout:a:Permission update · A';
    events.length = 0;
    const r6 = await toMain('popout:a', { id: 'pn6' });
    const waits = events.length === 0 && mains === 1;
    windows = ['main', 'popout:a'];
    focused.clear(); focused.add('main');
    ui.refresh();
    check('PN-update-main-hidden: the notice, then Show request opens the main window and the prompt is drawn there once it opens (an update belongs to the open main window, so the notice goes)',
      upd && r6 === 'ok' && waits && events.join() === 'popout:a:null,main:pn6', `${upd} ${r6} ${waits} ${events.join()}`);
    await answerFrom('main', 'pn6'); await a1;

    // every window but the main one follows the rule. The overview window at its 560x320 minimum with the main window closed draws the notice; Show request
    // opens the main window, which draws the prompt
    windows = ['view:characters'];
    sizes['view:characters'] = { width: 560, height: 320 };
    focused.clear(); focused.add('view:characters');
    events.length = 0; mains = 0;
    a1 = q.enqueue('a', view('pn7', 'a', { kind: 'install' }), 'pn7');
    const ovNotice = events.join() === 'view:characters:pn7:notice' && await current('view:characters') === 'pn7:notice' && await answerFrom('view:characters', 'pn7') === 'not_permitted';
    events.length = 0;
    const r7 = await toMain('view:characters', { id: 'pn7' });
    const waits7 = events.length === 0 && mains === 1;
    windows = ['main', 'view:characters'];
    focused.clear(); focused.add('main');
    ui.refresh();
    check('PN-overview-small-notice: a 560x320 overview window with the main window closed draws the notice; Show request opens the main window, which draws the prompt',
      ovNotice && r7 === 'ok' && waits7 && events.join() === 'view:characters:null,main:pn7', `${ovNotice} ${r7} ${waits7} ${events.join()}`);
    await answerFrom('main', 'pn7'); await a1;
    // at 860x800 (its default) the overview window draws the prompt as before
    windows = ['view:characters'];
    sizes['view:characters'] = { width: 860, height: 800 };
    events.length = 0;
    a1 = q.enqueue('a', view('pn7b', 'a', { kind: 'install' }), 'pn7b');
    check('PN-overview-large: an 860x800 overview window draws the prompt', events.join() === 'view:characters:pn7b', events.join());
    await answerFrom('view:characters', 'pn7b'); await a1;

    // the pop-out closes while it shows the notice: the main window draws the prompt (as when a pop-out with the prompt closes today)
    windows = ['main', 'popout:a'];
    focused.clear(); focused.add('popout:a');
    sizes['popout:a'] = { width: 360, height: 271 };
    events.length = 0;
    a1 = q.enqueue('a', view('pn8', 'a'), 'pn8');
    windows = ['main'];
    ui.refresh();
    check('PN-notice-window-closes: the prompt goes to the main window', events.join() === 'popout:a:pn8:notice,popout:a:null,main:pn8', events.join());
    await answerFrom('main', 'pn8'); await a1;

    // a cancelled request closes the notice
    windows = ['main', 'popout:a'];
    events.length = 0; log.length = 0;
    void q.enqueue('a', view('pn9', 'a'), 'pn9').catch(() => {});
    q.cancel('a');
    check('PN-cancel-closes-notice', events.join() === 'popout:a:pn9:notice,popout:a:null' && log.includes('request:popout:a:-') && !ui.showing(), `${events.join()} | ${log.join()}`);
    check('PN-toMain-after-cancel', await toMain('popout:a', { id: 'pn9' }) === 'bad_params');

    // X11 may not report a window's final size in 'resize'; the content view's 'bounds-changed' re-runs the sync too (it is idempotent)
    const frame = fs.readFileSync(path.join(__dirname, '..', 'src', 'hostframe.ts'), 'utf8');
    const bc = /win\.contentView\.on\('bounds-changed', \(\) => \{([^\n]*)\}\);/.exec(frame)?.[1] ?? '';
    check('PN-bounds-changed-syncs: the content view\'s bounds-changed calls onVisibility', bc.includes('this.d.onVisibility?.()'), bc);
  }

  { // The consent line for `database` (copy only: the existing row template and the `server` icon)
    const gdb = { ...emptyGranted(), databaseMB: 8 } as Granted;
    const ls = lines(gdb);
    const line = ls.find(l => (l.kind as string) === 'database');
    check('P4-database-consent-line', !!line && line.title === 'Keep a database of up to 8 MB' && /8 MB of data in its own database on this computer/.test(line.detail), JSON.stringify(ls.map(l => l.kind)));
    check('P4-database-tag', permTags(gdb).includes('8 MB database'), permTags(gdb).join());
    // A quota is written with the thousands separator, as the Privacy page does ('1,024 MB'); the same pure function serves both trees
    check('PF-thousands', [0, 8, 999, 1000, 1024, 1234567].map(thousands).join('|') === '0|8|999|1,000|1,024|1,234,567', [0, 8, 999, 1000, 1024, 1234567].map(thousands).join('|'));
    const big = { ...emptyGranted(), databaseMB: 1024, storageMB: 2048 } as Granted;
    const bigLines = lines(big);
    check('PF-quota-thousands', bigLines.some(l => l.title === 'Keep a database of up to 1,024 MB') && bigLines.some(l => l.title === 'Store up to 2,048 MB') && permTags(big).includes('1,024 MB database') && permTags(big).includes('2,048 MB'),
      JSON.stringify(bigLines.map(l => l.title)) + permTags(big).join());
    const icons = fs.readFileSync(path.join(__dirname, '..', 'renderer-src', 'prompt.ts'), 'utf8');
    check('P4-database-icon-is-server', /database: 'server'/.test(icons));
    const div = fs.readFileSync(path.join(__dirname, '..', '..', 'docs', 'open_design_sync', 'divergence.md'), 'utf8');
    check('P4-divergence-line', /database/i.test(div) && /consent/i.test(div));
  }

  // ---- optional items in the prompt view and the answer (optional permissions) -------------------------------
  {
    const SK = 'esi-skills.read_skills.v1', IM = 'https://images.evetech.net', RQ = 'https://req.example';
    const optSet = { esi: [SK], network: [IM], clipboard: ['read' as const] };
    const delta = g({ esi: [SK], network: [RQ, IM], clipboard: ['read'] });
    const whole = g({ esi: [SK], network: [RQ, IM], clipboard: ['read'], flags: flags({ hotkeys: true }) });
    const o = (over: Partial<AskRequest> = {}) => req({ delta, requested: whole, optional: optSet, ...over });
    const ctxN = { ...ctx(), lines: (x: Granted, w: Granted) => permLines(x, { background: false, providers: {}, provides: false, providerNames: id => id, characterCount: () => 0, wasm: false, whole: w }) };

    // PV-opt-lines: one line per optional item, after the required lines and before the background line; `new` on an update; the required lines do not hold them
    const v = buildPromptView(o({ background: true }), ctxN);
    const optLines = v.lines.filter(l => l.optional !== undefined);
    check('PV-opt-lines: one line per optional item (esi, network, clipboard), after the required ones and before background',
      j(optLines.map(l => l.optional?.key)) === j([`esi:${SK}`, `network:${IM}`, 'clipboard:read']) && v.lines.at(-1)?.kind === 'background' &&
      v.lines.findIndex(l => l.optional !== undefined) > v.lines.findIndex(l => l.kind === 'network' && l.optional === undefined) &&
      v.lines.findIndex(l => l.kind === 'background') > v.lines.map(l => l.optional !== undefined).lastIndexOf(true), j(v.lines.map(l => [l.kind, l.optional?.key])));
    const req1 = v.lines.find(l => l.kind === 'network' && l.optional === undefined);
    check('PV-opt-lines-required-without-optional: the required network line names the required origin only (R-K) and no required ESI line is left',
      req1 !== undefined && j(req1.mono) === j([new URL(RQ).host]) && req1.title === 'Contact 1 server' && v.lines.every(l => l.optional !== undefined || (l.kind !== 'esi' && l.kind !== 'clipboard')), j(v.lines.map(l => [l.title, l.mono])));
    const [lEsi, lNet, lClip] = optLines;
    check('PV-opt-lines-wording: host wording only (board): scope label with the scope in mono, "Contact <host>", the clipboard line as the required one',
      lEsi?.title === 'Read your skills' && j(lEsi.mono) === j([SK]) && lEsi.detail === 'Through ESI, for its characters. It sees only what this allows.' &&
      lNet?.title === 'Contact images.evetech.net' && lNet.mono.length === 0 && lNet.detail === 'The plugin can send data to this server, and it sees what the plugin sends.' &&
      lClip?.title === 'Read the clipboard when you turn it on' && lClip.new !== true, j(optLines));
    const vu = buildPromptView(o({ previous: { version: '0.9.0', granted: g() } }), ctxN);
    check('PV-opt-lines-new-on-update', vu.lines.filter(l => l.optional !== undefined).length === 3 && vu.lines.every(l => l.new === true));
    const vn = buildPromptView(o({ optional: { notifications: true }, delta: g({ flags: flags({ notifications: true }) }), requested: g({ flags: flags({ notifications: true }) }) }), ctxN);
    check('PV-opt-lines-notifications', vn.lines.length === 1 && vn.lines[0].kind === 'notifications' && vn.lines[0].optional?.key === 'notifications', j(vn.lines));
    const vp = buildPromptView(req(), ctx());
    check('PV-opt-lines-none-without-optional: a request without `optional` has no optional line and no new field', vp.lines.every(l => l.optional === undefined) && !('optionalOnly' in vp) && !('resetWhen' in vp));

    // The localNetwork line: host wording, starts off, and the hosts in the mono line only when it is the sole question
    const HTTP = 'http://192.168.1.20:8080', TLS = 'https://api.example';
    const lanG = g({ network: [HTTP, TLS], flags: { ...emptyGranted().flags, localNetwork: true } });
    const lan = (over: Partial<AskRequest> = {}) => buildPromptView(req({ delta: lanG, requested: lanG, optional: { localNetwork: true }, ...over }), ctxN);
    const first = lan();
    const ll = first.lines.find(l => l.kind === 'localNetwork');
    check('PV-lan-line: the optional localNetwork line has the board\'s words, its key and startsOff, and no mono line in a list',
      ll?.title === 'Allow access to this computer and your local network' && ll.detail === 'The plugin can reach the servers it names when they are on this computer or your local network, such as a router, a network drive or another program. EVE-Cyno\u2019s own services stay blocked.' &&
      ll.optional?.key === 'localNetwork' && ll.startsOff === true && ll.mono.length === 0, j(ll));
    check('PV-lan-others-start-on: no other line starts off', first.lines.every(l => l.kind === 'localNetwork' || l.startsOff === undefined), j(first.lines));
    check('PV-lan-http-shown: an http origin reads with its scheme, an https one as its host', j(first.lines.find(l => l.kind === 'network')?.mono) === j([HTTP, 'api.example']), j(first.lines.map(l => l.mono)));
    const sole = lan({ delta: g({ flags: lanG.flags }), previous: { version: '0.9.0', granted: g({ network: [HTTP, TLS] }) }, optionalOnly: true, by: 'plugin' });
    check('PV-lan-sole-ask-hosts: asked alone, the line names the plugin\'s hosts', j(sole.lines.find(l => l.kind === 'localNetwork')?.mono) === j([HTTP, 'api.example']), j(sole.lines));

    // PV-opt-only / PV-opt-resetwhen: carried to the view only when they apply
    const vo = buildPromptView(o({ optionalOnly: true }), ctxN);
    check('PV-opt-only: optionalOnly rides on the view', vo.optionalOnly === true && !('optionalOnly' in v), j([vo.optionalOnly, 'optionalOnly' in v]));
    const vr = buildPromptView(o({ reset: true, resetWhen: [IM] }), ctxN);
    check('PV-opt-resetwhen: resetWhen is a copy of the origins; the reset row stays first', j(vr.resetWhen) === j([IM]) && vr.lines[0].kind === 'reset' && !('resetWhen' in v), j(vr.resetWhen));
    const rw = [IM];
    const vr2 = buildPromptView(o({ reset: true, resetWhen: rw }), ctxN);
    rw.push('x');
    check('PV-opt-resetwhen-copy: the view holds its own list', j(vr2.resetWhen) === j([IM]));
    // An in-place optional-only update whose required part fires the reset (no `resetWhen`) clears the data on Not now too (grants.ts deny settles on a grant
    // that still fires it), so the reset row says so; with `resetWhen`, Keep or Don't allow (not optional-only), or an ask about optional items (`by`) it does not
    const EITHER = ' It is cleared whatever you answer.';
    const prev = { version: '0.9.0', granted: g() };
    const ve = buildPromptView(o({ previous: prev, optionalOnly: true, reset: true }), ctxN);
    const others = [o({ previous: prev, optionalOnly: true, reset: true, resetWhen: [IM] }), o({ previous: prev, reset: true }), o({ previous: prev, optionalOnly: true, reset: true, by: 'plugin' })]
      .map(r => buildPromptView(r, ctxN).lines.find(l => l.kind === 'reset')?.detail ?? '');
    check('PV-opt-reset-either: the reset row of an optional-only update whose required part fires it says the data is cleared whatever the answer; no other reset row does',
      ve.lines[0].kind === 'reset' && ve.lines[0].detail.endsWith(EITHER) && others.length === 3 && others.every(d => d !== '' && !d.includes(EITHER)), j([ve.lines[0].detail, others]));

    // ---- A registry-marked optional ESI row says it is asked per character; one note says Allow starts no sign-in -----
    {
      // the "corporation data" group (write_fittings, the "saving fittings" group, has its own texts: PERM-opt-write-fittings below)
      const CORP = (esiScopes.perCharacter as string[]).filter(s => (esiScopes.perCharacterGroups as Record<string, string>)[s] === 'corporation data');
      const CA = 'esi-assets.read_corporation_assets.v1', IMPL = 'esi-clones.read_implants.v1';
      const DETAIL = 'Through ESI, only for the characters you turn it on for in Settings > Characters.';
      const NOTE = 'Allow starts no sign-in. To use these, turn on corporation data for a character in Settings > Characters: only that character is re-authorised. Characters on All read-only scopes or Everything already have them.';
      const corp = g({ esi: CORP });
      const ask = (over: Partial<AskRequest>) => buildPromptView(req({ delta: corp, requested: corp, optional: { esi: CORP }, ...over }), ctxN);
      const inst = ask({});
      const marked = inst.lines.filter(l => l.optional !== undefined);
      check('PERM-opt-percharacter: a marked scope\'s row reads the B1.3 detail exactly, label and scope as any ESI row',
        marked.length === 7 && CORP.length === 7 && marked.every(l => l.detail === DETAIL && l.kind === 'esi' && l.perCharacter === true && l.title === scopeLabel(l.mono[0])) && j(marked.map(l => l.mono[0])) === j(CORP), j(marked));
      const prev = { version: '0.2.0', granted: g({ esi: ['esi-assets.read_assets.v1'] }) };
      const views: [string, PromptView][] = [['install', inst], ['update', ask({ previous: prev, optionalOnly: true })], ['later request', ask({ previous: prev, optionalOnly: true, by: 'plugin' })],
        ['privacy switch', buildPromptView(req({ delta: g({ esi: [CA] }), requested: g({ esi: [CA] }), optional: { esi: [CA] }, previous: prev, optionalOnly: true, by: 'user' }), ctxN)]];
      for (const [name, vv] of views) {
        const k = vv.lines.flatMap(l => (l.optional && l.perCharacter ? [l.optional.key] : []));
        check(`PERM-opt-note-all ${name}: the note shows while a marked row is on, not when every marked row is off`,
          vv.perCharacterNote?.text === (name === 'privacy switch' ? NOTE.replace('To use these,', 'To use it,').replace('already have them.', 'already have it.') : NOTE) && j(vv.perCharacterNote.keys) === j(k) && k.length > 0 && perCharacterNoteShown(vv, () => true) && !perCharacterNoteShown(vv, () => false)
            && perCharacterNoteShown(vv, key => key === k[k.length - 1]), j(vv.perCharacterNote));
      }
      check('PERM-opt-note-all update: every marked row is new and has the B1.3 detail', views[1][1].lines.filter(l => l.optional).every(l => l.new === true && l.detail === DETAIL));
      const fit = buildPromptView(req({ delta: g({ esi: [SK] }), requested: g({ esi: [SK] }), optional: { esi: [SK] } }), ctxN);
      const req6 = buildPromptView(req({ delta: corp, requested: corp }), ctxN);
      check('PERM-opt-note-all absent: no marked row (Fit\'s skills) draws no note and today\'s text',
        !('perCharacterNote' in fit) && !perCharacterNoteShown(fit, () => true) && fit.lines[0].detail === 'Through ESI, for its characters. It sees only what this allows.' && fit.lines[0].perCharacter === undefined, j(fit.lines));
      // Decided 2026-11-11: a marked scope asked as REQUIRED is per character too, so Allow starts no sign-in for it either: the note shows, with
      // no switch to hide it; the required ESI row keeps its text. Asked again as unchanged (not new), no note.
      const kept = buildPromptView(req({ delta: g({ esi: ['esi-assets.read_assets.v1'] }), requested: g({ esi: ['esi-assets.read_assets.v1', ...CORP] }), previous: { version: '0.2.0', granted: corp } }), ctxN);
      check('PERM-opt-note-required: the six asked as required show the note whatever the switches; the required row keeps its text; no note when they are not new',
        req6.perCharacterNote?.text === NOTE && req6.perCharacterNote.required === true && j(req6.perCharacterNote.keys) === j([]) && perCharacterNoteShown(req6, () => false)
          && req6.lines.every(l => l.optional === undefined && l.perCharacter === undefined && l.detail !== DETAIL) && !('perCharacterNote' in kept), j([req6.perCharacterNote, req6.lines.map(l => l.detail), kept.perCharacterNote]));
      const both = buildPromptView(req({ delta: g({ esi: [CORP[1], CA] }), requested: g({ esi: [CORP[1], CA] }), optional: { esi: [CA] } }), ctxN);
      check('PERM-opt-note-required: a required marked scope beside an optional one: one note, shown with the optional switch off',
        both.perCharacterNote?.required === true && j(both.perCharacterNote.keys) === j([`esi:${CA}`]) && perCharacterNoteShown(both, () => false), j(both.perCharacterNote));
      const mixed = buildPromptView(req({ delta: g({ esi: [CA, IMPL] }), requested: g({ esi: [CA, IMPL] }), optional: { esi: [CA, IMPL] }, previous: prev, optionalOnly: true, by: 'plugin' }), ctxN);
      const mCA = mixed.lines.find(l => l.optional?.key === `esi:${CA}`), mIM = mixed.lines.find(l => l.optional?.key === `esi:${IMPL}`);
      check('PERM-opt-note-request-mixed: one marked row beside an unmarked row: one note for the marked key; the unmarked row keeps today\'s detail',
        mCA?.detail === DETAIL && mIM?.detail === 'Through ESI, for its characters. It sees only what this allows.' && mIM.perCharacter === undefined
          && j(mixed.perCharacterNote?.keys) === j([`esi:${CA}`]) && perCharacterNoteShown(mixed, key => key === `esi:${CA}`) && !perCharacterNoteShown(mixed, key => key === `esi:${IMPL}`), j(mixed));
      // One rule for the host and the page. It lives in host/shared/promptnote.ts (copied by sync-shared.mjs); the page imports it for the
      // first draw and for every switch, and keeps no copy of it
      const src = fs.readFileSync(path.resolve(__dirname, '..', 'renderer-src', 'prompt.ts'), 'utf8');
      const shared = fs.readFileSync(path.resolve(__dirname, '..', 'shared', 'promptnote.ts'), 'utf8');
      // The note's words follow the same way (perCharacterNoteWords), at the first draw and at every switch
      check('PERM-opt-note-one-rule: the page draws and toggles the note, and sets its words, through the shared perCharacterNoteShown and perCharacterNoteWords; no inline copy of the rules',
        /import \{[^}]*\bperCharacterNoteShown\b[^}]*\} from '\.\/promptnote\.gen\.js';/.test(src) && (src.match(/perCharacterNoteShown\(/g) ?? []).length === 2
          && /import \{[^}]*\bperCharacterNoteWords\b[^}]*\} from '\.\/promptnote\.gen\.js';/.test(src) && (src.match(/perCharacterNoteWords\(/g) ?? []).length === 2
          && !/perCharacterNote\??\.(keys|text|groups)/.test(src) && /export const perCharacterNoteShown\b/.test(shared) && /export const perCharacterNoteWords\b/.test(shared));
    }

    // ---- write_fittings asked as an optional item is a per-character row with its detail line, and the prompt's
    // note is the "saving fittings" Privacy note; write_waypoint and open_window stay unmarked -----------------------------------------------------------
    {
      const WF = 'esi-fittings.write_fittings.v1', RF = 'esi-fittings.read_fittings.v1', CA = 'esi-assets.read_corporation_assets.v1', WP = 'esi-ui.write_waypoint.v1';
      const DETAIL = 'Through ESI. You confirm each save and delete in a host dialog. Only for characters with saving fittings on in Settings > Characters (every character on Everything).';
      const NOTE = 'Allow starts no sign-in. To save fittings, turn on saving fittings for a character in Settings > Characters: only that character is re-authorised. Characters on Everything already have it.';
      const CORP_DETAIL = 'Through ESI, only for the characters you turn it on for in Settings > Characters.';
      const CORP_NOTE = 'Allow starts no sign-in. To use these, turn on corporation data for a character in Settings > Characters: only that character is re-authorised. Characters on All read-only scopes or Everything already have them.';
      // With two groups the lead shows once, then each group's tail in the rows' order
      const BOTH_NOTE = 'Allow starts no sign-in. To use these, turn on corporation data for a character in Settings > Characters: only that character is re-authorised. Characters on All read-only scopes or Everything already have them. To save fittings, turn on saving fittings for a character in Settings > Characters: only that character is re-authorised. Characters on Everything already have it.';
      const WF_CORP_NOTE = 'Allow starts no sign-in. To save fittings, turn on saving fittings for a character in Settings > Characters: only that character is re-authorised. Characters on Everything already have it. To use these, turn on corporation data for a character in Settings > Characters: only that character is re-authorised. Characters on All read-only scopes or Everything already have them.';
      const prev = { version: '0.0.1', granted: g({ esi: [RF] }) };
      const upd = buildPromptView(req({ delta: g({ esi: [WF] }), requested: g({ esi: [RF, WF] }), optional: { esi: [WF] }, previous: prev, optionalOnly: true }), ctxN);
      const row = upd.lines.find(l => l.optional?.key === `esi:${WF}`);
      check('PERM-opt-write-fittings: the update\'s optional-only question has one row, per character, with its label and the CD-6 detail verbatim',
        upd.optionalOnly === true && upd.lines.length === 1 && row !== undefined && row.kind === 'esi' && row.title === 'Save and delete your saved fittings' && j(row.mono) === j([WF])
          && row.perCharacter === true && row.detail === DETAIL && row.new === true, j(upd.lines));
      check('PERM-opt-write-fittings: the note is the CD-6 Privacy note verbatim, shown only while the row is on',
        upd.perCharacterNote?.text === NOTE && j(upd.perCharacterNote.keys) === j([`esi:${WF}`]) && upd.perCharacterNote.required === undefined
          && perCharacterNoteShown(upd, () => true) && !perCharacterNoteShown(upd, () => false), j(upd.perCharacterNote));
      const sw = buildPromptView(req({ delta: g({ esi: [WF] }), requested: g({ esi: [RF, WF] }), optional: { esi: [WF] }, previous: prev, optionalOnly: true, by: 'user' }), ctxN);
      check('PERM-opt-write-fittings: a Privacy switch asks it with the same row and note',
        sw.lines.length === 1 && sw.lines[0].detail === DETAIL && sw.lines[0].perCharacter === true && sw.perCharacterNote?.text === NOTE, j([sw.lines, sw.perCharacterNote]));
      // both groups in one prompt: each row has its group's detail; the note holds each group's text once, in the rows' order
      const both = buildPromptView(req({ delta: g({ esi: [CA, WF] }), requested: g({ esi: [CA, WF] }), optional: { esi: [CA, WF] } }), ctxN);
      check('PERM-opt-write-fittings both groups: each row keeps its group\'s detail; one note with both texts, in the rows\' order',
        both.lines.find(l => l.optional?.key === `esi:${CA}`)?.detail === CORP_DETAIL && both.lines.find(l => l.optional?.key === `esi:${WF}`)?.detail === DETAIL
          && both.perCharacterNote?.text === BOTH_NOTE && j(both.perCharacterNote.keys) === j([`esi:${CA}`, `esi:${WF}`]), j([both.lines, both.perCharacterNote]));
      // The note's words follow the rows that are on: one group's rows on, that group's text alone; both on, the joined text as before
      const words = (v: PromptView, on: string[]) => perCharacterNoteWords(v, k => on.includes(k));
      check('PERM-opt-note-follows: with both groups asked the note holds only the texts of the groups whose rows are on; both on, the joined text as before',
        words(both, [`esi:${CA}`]) === CORP_NOTE && words(both, [`esi:${WF}`]) === NOTE && words(both, [`esi:${CA}`, `esi:${WF}`]) === BOTH_NOTE
          && words(both, [`esi:${WF}`, `esi:${CA}`]) === BOTH_NOTE && words(upd, [`esi:${WF}`]) === NOTE && words(sw, [`esi:${WF}`]) === NOTE, j(both.perCharacterNote));
      const reqCorp = buildPromptView(req({ delta: g({ esi: [CA, WF] }), requested: g({ esi: [CA, WF] }), optional: { esi: [WF] } }), ctxN);
      check('PERM-opt-note-follows required: a required group\'s text stays whatever the switches; an optional group\'s text joins while its row is on',
        perCharacterNoteShown(reqCorp, () => false) && words(reqCorp, []) === CORP_NOTE && words(reqCorp, [`esi:${WF}`]) === BOTH_NOTE, j(reqCorp.perCharacterNote));
      check('PERM-opt-note-follows: a view without groups keeps its text', perCharacterNoteWords({ perCharacterNote: { text: NOTE } }, () => true) === NOTE
        && perCharacterNoteWords({}, () => true) === '');
      // a required write_fittings (no plugin asks it so today) is per character too: the note shows with no switch, with the saving fittings text
      const reqd = buildPromptView(req({ delta: g({ esi: [WF] }), requested: g({ esi: [WF] }) }), ctxN);
      check('PERM-opt-write-fittings required: the note shows with the saving fittings text whatever the switches',
        reqd.perCharacterNote?.text === NOTE && reqd.perCharacterNote.required === true && perCharacterNoteShown(reqd, () => false), j(reqd.perCharacterNote));
      const wp = buildPromptView(req({ delta: g({ esi: [WP] }), requested: g({ esi: [WP] }), optional: { esi: [WP] } }), ctxN);
      check('PERM-opt-write-fittings unmarked writes: write_waypoint keeps today\'s write detail, no per-character mark, no note',
        wp.lines.length === 1 && wp.lines[0].detail === 'Through ESI, once per click of yours, for its characters.' && wp.lines[0].perCharacter === undefined && !('perCharacterNote' in wp), j(wp.lines));
      // every group the registry names has its own texts (no group falls back to a generic one)
      const groups = [...new Set(Object.values(esiScopes.perCharacterGroups as Record<string, string>))].sort();
      check('PERM-opt-groups-have-texts: each registry group has its own detail and note', j(Object.keys(PER_CHARACTER_TEXT).sort()) === j(groups)
        && j(perCharacterNoteText([CA])) === j(CORP_NOTE.replace('To use these,', 'To use it,').replace('already have them.', 'already have it.')) && perCharacterNoteText([CA, 'esi-industry.read_corporation_jobs.v1']) === CORP_NOTE && perCharacterNoteText([WF]) === NOTE && perCharacterNoteText([WF, CA, WF]) === WF_CORP_NOTE
        && Object.values(PER_CHARACTER_TEXT).every(t => t.note.startsWith(`${NOTE_LEAD} `)) && NOTE_LEAD === 'Allow starts no sign-in.', j([Object.keys(PER_CHARACTER_TEXT), groups]));
    }

    // ---- Blueprint details, corporation data's seventh scope, the lead shown once -----------------------
    {
      const BP = 'esi-characters.read_blueprints.v1', CBP = 'esi-corporations.read_blueprints.v1', CA = 'esi-assets.read_corporation_assets.v1', WF = 'esi-fittings.write_fittings.v1';
      const GROUPS = esiScopes.perCharacterGroups as Record<string, string>;
      const CORP6 = (esiScopes.perCharacter as string[]).filter(s => GROUPS[s] === 'corporation data' && s !== CBP);
      const REQ = ['esi-assets.read_assets.v1'];
      const DETAIL = 'Through ESI, only for the characters you turn it on for in Settings > Characters.';
      // the approved strings (2026-11-14), verbatim
      const BP_NOTE = 'Allow starts no sign-in. To use it, turn on blueprint details for a character in Settings > Characters: only that character is re-authorised. Characters on All read-only scopes or Everything already have it.';
      const CORP_NOTE = 'Allow starts no sign-in. To use these, turn on corporation data for a character in Settings > Characters: only that character is re-authorised. Characters on All read-only scopes or Everything already have them.';
      const HINT = 'A character that already has corporation data on presses Turn on again to add corporation blueprints.';
      // one scope asked (decided 2026-11-18): the corporation data tail is singular; two or more scopes keep the plural
      const CORP_NOTE_1 = 'Allow starts no sign-in. To use it, turn on corporation data for a character in Settings > Characters: only that character is re-authorised. Characters on All read-only scopes or Everything already have it.';
      // without the structure markets sentence (that group comes later): the lead once, then each group's tail in the rows' order, the hint after corporation data
      const M4_4 = 'Allow starts no sign-in. To use it, turn on blueprint details for a character in Settings > Characters: only that character is re-authorised. Characters on All read-only scopes or Everything already have it. To use these, turn on corporation data for a character in Settings > Characters: only that character is re-authorised. Characters on All read-only scopes or Everything already have them. A character that already has corporation data on presses Turn on again to add corporation blueprints.';
      check('PERM-m4-texts: blueprint details has the approved detail and note; corporation data keeps its own',
        PER_CHARACTER_TEXT['blueprint details']?.detail === DETAIL && PER_CHARACTER_TEXT['blueprint details']?.note === BP_NOTE && PER_CHARACTER_TEXT['corporation data']?.note === CORP_NOTE
          && GROUPS[BP] === 'blueprint details' && GROUPS[CBP] === 'corporation data', j(PER_CHARACTER_TEXT['blueprint details']));
      // the wording check: blueprint details is held by both wider bundles; it names the group and the page
      check('PERM-m4-wording: the blueprint details note says All read-only scopes and Everything already have it, and names Settings > Characters',
        BP_NOTE.includes('Characters on All read-only scopes or Everything already have it.') && BP_NOTE.includes('turn on blueprint details for a character in Settings > Characters')
          && (esiScopes.allRead as string[]).includes(BP) && (esiScopes.allRead as string[]).includes(CBP));
      // the earlier profile meets the later manifest: an optional-only update with the two new rows, in the manifest's order
      const prevM3 = { version: '0.0.1', granted: g({ esi: [...REQ, ...CORP6] }) };
      const upd = buildPromptView(req({ delta: g({ esi: [BP, CBP] }), requested: g({ esi: [...REQ, ...CORP6, BP, CBP] }), optional: { esi: [...CORP6, BP, CBP] }, previous: prevM3, optionalOnly: true }), ctxN);
      const rows = upd.lines.filter(l => l.optional !== undefined);
      check('PERM-m4-update rows: two new optional rows, per character, the shared detail, in the manifest order (blueprints, corporation blueprints)',
        upd.optionalOnly === true && upd.kind === 'update' && j(rows.map(l => l.mono[0])) === j([BP, CBP]) && rows.every(l => l.perCharacter === true && l.detail === DETAIL && l.new === true)
          && j(rows.map(l => l.title)) === j(['Read your blueprints', 'Read corporation blueprints']), j(rows));
      check('PERM-m4-update note: the lead once, then each group\'s tail in the rows\' order; corporation data carries the Turn on again hint (board m4-4)',
        upd.perCharacterNote?.text === M4_4 && upd.perCharacterNote.lead === NOTE_LEAD && j(upd.perCharacterNote.keys) === j([`esi:${BP}`, `esi:${CBP}`]), j(upd.perCharacterNote));
      const words = (v: PromptView, on: string[]) => perCharacterNoteWords(v, k => on.includes(k));
      check('PERM-m4-update switches: a row off drops its group\'s sentence; one group on reads that group\'s whole note; none on hides the note',
        words(upd, [`esi:${BP}`, `esi:${CBP}`]) === M4_4 && words(upd, [`esi:${BP}`]) === BP_NOTE && words(upd, [`esi:${CBP}`]) === `${CORP_NOTE} ${HINT}`
          && !perCharacterNoteShown(upd, () => false) && perCharacterNoteShown(upd, k => k === `esi:${CBP}`), j([words(upd, [`esi:${BP}`]), words(upd, [`esi:${CBP}`])]));
      // one group alone stays byte-identical to its whole note (m4-4b, co-3): an install, a fresh profile's update, a later request
      const one = (esi: string[], over: Partial<AskRequest> = {}) => buildPromptView(req({ delta: g({ esi }), requested: g({ esi }), optional: { esi }, ...over }), ctxN);
      const prev010 = { version: '0.1.0', granted: g({ esi: REQ }) };
      check('PERM-m4-one-group: one group in a prompt reads its whole note byte for byte; no hint without a corporation data scope held before',
        one([BP]).perCharacterNote?.text === BP_NOTE && one([CBP]).perCharacterNote?.text === CORP_NOTE_1 && one([...CORP6, CBP]).perCharacterNote?.text === CORP_NOTE
          && one([CBP], { previous: prev010, optionalOnly: true }).perCharacterNote?.text === CORP_NOTE_1 && one([CA]).perCharacterNote?.text === CORP_NOTE_1
          && words(one([BP]), [`esi:${BP}`]) === BP_NOTE,
        j([one([BP]).perCharacterNote?.text, one([CBP], { previous: prev010, optionalOnly: true }).perCharacterNote?.text]));
      check('PERM-m4-singular: one corporation data scope asked reads To use it and already have it; two scopes keep To use these and already have them',
        perCharacterNoteText([CBP]).includes('To use it, turn on corporation data') && perCharacterNoteText([CBP]).includes('already have it.') && !perCharacterNoteText([CBP]).includes('To use these')
          && perCharacterNoteText([CBP]) === CORP_NOTE_1 && perCharacterNoteText([CA, CBP]) === CORP_NOTE && perCharacterNoteText([CA, CBP]).includes('To use these') && perCharacterNoteText([CA, CBP]).includes('already have them.'),
        j([perCharacterNoteText([CBP]), perCharacterNoteText([CA, CBP])]));
      // a 0.1.0 profile meets the current manifest: the eight corporation and blueprint rows, two groups, the lead once, no hint (no character can have the group on)
      const all = [...CORP6, BP, CBP];
      const fresh = buildPromptView(req({ delta: g({ esi: all }), requested: g({ esi: [...REQ, ...all] }), optional: { esi: all }, previous: prev010, optionalOnly: true }), ctxN);
      check('PERM-m4-010: a 0.1.0 profile\'s update lists eight rows and one note: the lead once, corporation data then blueprint details in the rows\' order, no hint',
        fresh.lines.filter(l => l.optional).length === 8 && fresh.perCharacterNote?.text === `${CORP_NOTE} To use it, turn on blueprint details for a character in Settings > Characters: only that character is re-authorised. Characters on All read-only scopes or Everything already have it.`,
        j(fresh.perCharacterNote?.text));
      // the hint shows in every grant that asks Read corporation blueprints of a plugin holding another corporation data scope (boards m4-4, m4-4c): an update, a
      // later request (by plugin) and a Privacy switch (by user); never on an install (no previous) and never without one of the six held before
      const ask = (over: Partial<AskRequest>) => buildPromptView(req({ delta: g({ esi: [CBP] }), requested: g({ esi: [...REQ, ...CORP6, CBP] }), optional: { esi: [...CORP6, CBP] }, optionalOnly: true, ...over }), ctxN);
      const prevNone = { version: '0.0.1', granted: g({ esi: REQ }) };
      const hintCases: [string, AskRequest['by']][] = [['update', undefined], ['request', 'plugin'], ['privacy', 'user']];
      for (const [label, by] of hintCases) {
        const held = ask({ previous: prevM3, ...(by !== undefined ? { by } : {}) }), none = ask({ previous: prevNone, ...(by !== undefined ? { by } : {}) });
        check(`PERM-m4-hint-every-grant: ${label} with the six held before reads the note and the hint; with none held, the note only`,
          held.perCharacterNote?.text === `${CORP_NOTE_1} ${HINT}` && none.perCharacterNote?.text === CORP_NOTE_1
            && (by === undefined || (perCharacterNoteWords(held, () => true) === `${CORP_NOTE_1} ${HINT}` && perCharacterNoteWords(none, () => true) === CORP_NOTE_1)),
          j([held.perCharacterNote?.text, none.perCharacterNote?.text]));
      }
      const inst = buildPromptView(req({ delta: g({ esi: [...CORP6, CBP] }), requested: g({ esi: [...REQ, ...CORP6, CBP] }), optional: { esi: [...CORP6, CBP] } }), ctxN);
      check('PERM-m4-hint-never-install: an install (no previous) has no hint', inst.perCharacterNote?.text === CORP_NOTE, j(inst.perCharacterNote?.text));
      // three groups: the lead once, three tails
      const three = one([BP, CA, WF]);
      check('PERM-m4-three-groups: three groups in one prompt: the lead once, then the three tails in the rows\' order',
        three.perCharacterNote?.text === `${BP_NOTE} To use these, turn on corporation data for a character in Settings > Characters: only that character is re-authorised. Characters on All read-only scopes or Everything already have them. To save fittings, turn on saving fittings for a character in Settings > Characters: only that character is re-authorised. Characters on Everything already have it.`
          && (three.perCharacterNote.text.match(/Allow starts no sign-in\./g) ?? []).length === 1 && words(three, [`esi:${CA}`]) === CORP_NOTE, j(three.perCharacterNote?.text));
    }

    // ---- Structure markets, the one group no read bundle holds ------------------------------------
    {
      const BP = 'esi-characters.read_blueprints.v1', CBP = 'esi-corporations.read_blueprints.v1', SM = 'esi-markets.structure_markets.v1';
      const GROUPS = esiScopes.perCharacterGroups as Record<string, string>;
      const CORP6 = (esiScopes.perCharacter as string[]).filter(s => GROUPS[s] === 'corporation data' && s !== CBP);
      const REQ = ['esi-assets.read_assets.v1'];
      // the approved design strings, verbatim; their &rsquo; is U+2019
      const SM_DETAIL = 'Through ESI, only for the characters you turn it on for in Settings > Characters. A structure\u2019s market is readable only by a character that can dock there.';
      const SM_NOTE = 'Allow starts no sign-in. To read the market of a structure, turn on structure markets for a character in Settings > Characters: only that character is re-authorised. Characters on Everything already have it; All read-only scopes does not include it.';
      const BP_NOTE = 'Allow starts no sign-in. To use it, turn on blueprint details for a character in Settings > Characters: only that character is re-authorised. Characters on All read-only scopes or Everything already have it.';
      // the lead once, then blueprint details, corporation data with its Turn on again hint, structure markets
      const M4_4 = `${BP_NOTE} To use these, turn on corporation data for a character in Settings > Characters: only that character is re-authorised. Characters on All read-only scopes or Everything already have them. A character that already has corporation data on presses Turn on again to add corporation blueprints. To read the market of a structure, turn on structure markets for a character in Settings > Characters: only that character is re-authorised. Characters on Everything already have it; All read-only scopes does not include it.`;
      check('PERM-p5c-texts: structure markets has the board\'s detail and note',
        GROUPS[SM] === 'structure markets' && PER_CHARACTER_TEXT['structure markets']?.detail === SM_DETAIL && PER_CHARACTER_TEXT['structure markets']?.note === SM_NOTE
          && PER_CHARACTER_TEXT['structure markets']?.again === undefined, j(PER_CHARACTER_TEXT['structure markets']));
      // the wording check: only Everything already holds the scope; the note never says All read-only scopes already has it, and says that bundle lacks it
      const sm = PER_CHARACTER_TEXT['structure markets']?.note ?? '';
      check('PERM-p5c-wording: the structure markets note says only Everything already has it, not All read-only scopes; the registry agrees',
        sm.includes('Characters on Everything already have it;') && !sm.includes('Characters on All read-only scopes') && !sm.includes('All read-only scopes or Everything')
          && sm.includes('All read-only scopes does not include it.') && sm.includes('turn on structure markets for a character in Settings > Characters')
          && !(esiScopes.allRead as string[]).includes(SM) && (esiScopes.registered as string[]).includes(SM), sm);
      // a later request of the plugin (permissions.request) with the one marked row: the group's whole note, byte for byte
      const prev = { version: '0.4.0', granted: g({ esi: [...REQ, ...CORP6, BP, CBP] }) };
      const ask = buildPromptView(req({ delta: g({ esi: [SM] }), requested: g({ esi: [...REQ, ...CORP6, BP, CBP, SM] }), optional: { esi: [...CORP6, BP, CBP, SM] }, previous: prev, optionalOnly: true, by: 'plugin' }), ctxN);
      const row = ask.lines.filter(l => l.optional !== undefined);
      check('PERM-p5c-ask (m4-4b): one marked row, Read markets in structures, the structure detail; the note is the structure markets note alone',
        row.length === 1 && row[0].mono[0] === SM && row[0].title === 'Read markets in structures' && row[0].perCharacter === true && row[0].detail === SM_DETAIL
          && ask.perCharacterNote?.text === SM_NOTE && (ask.perCharacterNote.text.match(/Allow starts no sign-in\./g) ?? []).length === 1, j([row, ask.perCharacterNote]));
      // an earlier profile (the six answered) meets the update with three optional rows; the note reads the design's text; a row off drops its group's sentence
      const prevM3 = { version: '0.3.0', granted: g({ esi: [...REQ, ...CORP6] }) };
      const upd = buildPromptView(req({ delta: g({ esi: [BP, CBP, SM] }), requested: g({ esi: [...REQ, ...CORP6, BP, CBP, SM] }), optional: { esi: [...CORP6, BP, CBP, SM] }, previous: prevM3, optionalOnly: true }), ctxN);
      const rows = upd.lines.filter(l => l.optional !== undefined);
      const words = (v: PromptView, on: string[]) => perCharacterNoteWords(v, k => on.includes(k));
      check('PERM-p5c-update (m4-4): three new per-character rows in the manifest order; the note reads the board\'s m4-4 text; structure markets off drops its sentence only',
        upd.optionalOnly === true && j(rows.map(l => l.mono[0])) === j([BP, CBP, SM]) && rows.every(l => l.perCharacter === true && l.new === true) && rows[2].detail === SM_DETAIL
          && j(rows.map(l => l.title)) === j(['Read your blueprints', 'Read corporation blueprints', 'Read markets in structures'])
          && upd.perCharacterNote?.text === M4_4 && words(upd, [`esi:${SM}`]) === SM_NOTE && words(upd, [`esi:${BP}`, `esi:${CBP}`]) === M4_4.slice(0, M4_4.indexOf(' To read the market of a structure')),
        j([rows.map(l => l.mono[0]), upd.perCharacterNote?.text]));
    }

    // PV-opt-unchanged: an optional item the plugin holds already is in `unchanged`, with no switch
    const vk = buildPromptView(o({ previous: { version: '0.9.0', granted: g({ esi: [SK] }) }, delta: g({ network: [IM] }), requested: g({ esi: [SK], network: [IM] }), optional: { esi: [SK], network: [IM] } }), ctxN);
    check('PV-opt-unchanged: a granted optional item is in unchanged and has no optional line; the new one has',
      j(vk.lines.map(l => l.optional?.key)) === j([`network:${IM}`]) && vk.unchanged.some(l => l.kind === 'esi') && vk.unchanged.every(l => l.optional === undefined), j([vk.lines, vk.unchanged]));

    // PV-opt-names-worst-case: the names facts read the request WITHOUT the new optional items (every switch off), so the text may overstate but never understates
    const winOnly = g({ flags: flags({ windowThumbnails: true }), network: [IM] });
    const vw = buildPromptView(o({ delta: winOnly, requested: winOnly, optional: { network: [IM] } }), ctxN);
    const vwLine = vw.lines.find(l => l.kind === 'windowThumbnails');
    check('PV-opt-names-worst-case: windows required + an optional origin that is the only way out: the row still says it sees character names',
      vwLine !== undefined && vwLine.detail.includes('It also sees character names from window titles.'), j(vw.lines.map(l => [l.kind, l.detail])));
    const winReq = g({ flags: flags({ windowThumbnails: true }), network: [RQ, IM] });
    const vw2 = buildPromptView(o({ delta: winReq, requested: winReq, optional: { network: [IM] } }), ctxN);
    check('PV-opt-names-worst-case-required-out: a required way out keeps the names fact off, as before',
      !vw2.lines.find(l => l.kind === 'windowThumbnails')!.detail.includes('character names'), j(vw2.lines.map(l => l.detail)));
    const winPrev = g({ flags: flags({ windowThumbnails: true }) });
    const vw3 = buildPromptView(o({ previous: { version: '0.9.0', granted: winPrev }, delta: g({ network: [IM] }), requested: winOnly, optional: { network: [IM] } }), ctxN);
    check('PV-opt-names-worst-case-unchanged: the unchanged part reads the same worst case',
      vw3.unchanged.find(l => l.kind === 'windowThumbnails')?.detail.includes('It also sees character names from window titles.') === true, j(vw3.unchanged.map(l => l.detail)));

    // PV-opt-ways-out: who the data could reach is named from the whole WITH the new optional items (every switch on), so that text never understates either;
    // the names facts keep the whole without them (above)
    const PROV = { 'assets.owned': { pluginId: 'dev.evecyno.assets', hosts: [] } };
    const ctxR = { ...ctx(), lines: (x: Granted, w: Granted, r: Granted) => permLines(x, {
      background: false, providers: PROV, provides: false, providerNames: id => (id === 'dev.evecyno.assets' ? 'Assets' : id), characterCount: () => 0, wasm: false, whole: w, reach: r,
    }) };
    const CHATL = 'Read chat channels';
    const chatReq = g({ logs: ['chatlogs'], network: [RQ, IM] }), chatOpt = g({ logs: ['chatlogs'], network: [IM] });
    const vc = buildPromptView(o({ delta: chatReq, requested: chatReq, optional: { network: [IM] } }), ctxR);
    const vc2 = buildPromptView(o({ delta: chatOpt, requested: chatOpt, optional: { network: [IM] } }), ctxR);
    check('PV-opt-ways-out-chat: the chat row names the new optional origin among the ways out, also when it is the only one',
      vc.lines.find(l => l.title === CHATL)?.detail.endsWith(' This plugin can also send data to req.example and images.evetech.net.') === true
        && vc2.lines.find(l => l.title === CHATL)?.detail.endsWith(' This plugin can also send data to images.evetech.net.') === true,
      j([vc.lines.find(l => l.title === CHATL)?.detail, vc2.lines.find(l => l.title === CHATL)?.detail]));
    const svcReq = g({ services: { 'assets.owned': { range: '^1', provider: 'dev.evecyno.assets' } }, network: [IM] });
    const vs = buildPromptView(o({ delta: svcReq, requested: svcReq, optional: { network: [IM] } }), ctxR);
    check('PV-opt-ways-out-service: what a service consumer learns could reach the new optional origin',
      vs.lines.find(l => l.kind === 'services')?.detail.endsWith(' What it learns could reach images.evetech.net.') === true, vs.lines.find(l => l.kind === 'services')?.detail);
    const vwR = buildPromptView(o({ delta: winOnly, requested: winOnly, optional: { network: [IM] } }), ctxR);
    check('PV-opt-ways-out-names-kept: with the reach passed, the names facts still read the whole without the new optional items',
      vwR.lines.find(l => l.kind === 'windowThumbnails')?.detail.includes('It also sees character names from window titles.') === true, j(vwR.lines.map(l => l.detail)));

    // PV-opt-by: who started the ask rides on the view (absent for an install or an update)
    const vb = buildPromptView(o({ optionalOnly: true, by: 'user' }), ctxN), vb2 = buildPromptView(o({ optionalOnly: true, by: 'plugin' }), ctxN);
    const vbu = buildPromptView(o({ optionalOnly: true, by: 'user', previous: { version: '0.9.0', granted: g() } }), ctxN);
    check('PV-opt-by-not-new: an ask about optional items of an installed plugin (`by`) is a request: no line is marked new', vbu.lines.filter(l => l.optional !== undefined).length === 3 && vbu.lines.every(l => l.new !== true), j(vbu.lines.map(l => l.new)));
    check('PV-opt-by: `by` rides on the view only when the ask names it', vb.by === 'user' && vb2.by === 'plugin' && !('by' in v), j([vb.by, vb2.by, 'by' in v]));

    // the answer: the keys the page may send
    let call!: (e: IpcEvt, m: unknown, p: unknown, gesture?: unknown) => Promise<{ ok: boolean; error?: { code: string } }>;
    const server = new HostUiServer({ handle: (_c, fn) => { call = fn as typeof call; } });
    server.attach({ id: 1, send: () => {} }, 'main');
    const from: IpcEvt = { sender: { id: 1 }, senderFrame: { url: 'eve-host://app/index.html', parent: null } };
    const q = new PromptQueue<PromptView>();
    new PromptUi({
      server, queue: q, windows: () => ['main'], isFocused: () => true, flash: () => {}, unflash: () => {}, minimized: () => false, mainPlugin: () => null,
      bounds: () => ({ x: 0, y: 0, width: 1000, height: 700 }), pinned: () => false, setRequest: () => {}, hideView: () => {}, unhideView: () => {},
      overlays: { hideAll: () => {}, restoreAll: () => {}, setAvoid: () => {} }, characters: () => ({ groups: [], locked: false }), known: () => true, addCharacters: () => {},
      size: () => ({ width: 1280, height: 800 }),
    }).refresh();
    const ask = (id: string) => q.enqueue('acme.demo', buildPromptView(o(), { ...ctxN, id }), id);
    // the plugin is not bundled: its Allow carries the tick and a user gesture
    const err = async (params: Record<string, unknown>) => { const r = await call(from, 'prompt.answer', { ...params, ...(params.decision === 'allow' ? { ticked: true } : {}) }, true); return r.ok ? 'ok' : r.error?.code; };
    const k = { esi: `esi:${SK}`, net: `network:${IM}`, clip: 'clipboard:read' };

    let p1 = ask('po1');
    const r1 = await err({ id: 'po1', decision: 'allow', declined: [k.net, k.clip] });
    const a1 = await p1;
    check('PA-opt-declined-valid: keys of the shown optional lines become the `declined` set of an Allow', r1 === 'ok' && a1.decision === 'allow' && j(a1.declined) === j({ network: [IM], clipboard: ['read'] }), j([r1, a1]));
    p1 = ask('po2');
    const empty = await err({ id: 'po2', decision: 'allow', declined: [] });
    const a2 = await p1;
    check('PA-opt-declined-valid-empty: an empty list declines nothing and sends no `declined`', empty === 'ok' && !('declined' in a2), j(a2));
    p1 = ask('po3');
    await err({ id: 'po3', decision: 'allow', declined: [k.net, k.net, k.esi] });
    const a3 = await p1;
    check('PA-opt-declined-valid-dedupe', j(a3.declined) === j({ esi: [SK], network: [IM] }), j(a3));

    // PA-opt-declined-unknown: a key the prompt did not offer is bad_params and the prompt stays
    p1 = ask('po4');
    const unk = [
      await err({ id: 'po4', decision: 'allow', declined: ['network:https://evil.example'] }), await err({ id: 'po4', decision: 'allow', declined: [`network:${RQ}`] }),
      await err({ id: 'po4', decision: 'allow', declined: ['notifications'] }), await err({ id: 'po4', decision: 'allow', declined: [k.net, 'esi:esi-skills.read_skills.v9'] }),
      await err({ id: 'po4', decision: 'allow', declined: ['hotkeys'] }), await err({ id: 'po4', decision: 'allow', declined: [`network:${IM}/`] }),
    ];
    check('PA-opt-declined-unknown: an unoffered, a required (it has no switch), a foreign or a non-canonical key is bad_params; the prompt stays', unk.every(x => x === 'bad_params') && q.current()?.id === 'po4', j(unk));
    // PA-opt-declined-shape
    const shape = [
      await err({ id: 'po4', decision: 'allow', declined: k.net }), await err({ id: 'po4', decision: 'allow', declined: { 0: k.net } }), await err({ id: 'po4', decision: 'allow', declined: [1] }),
      await err({ id: 'po4', decision: 'allow', declined: [null] }), await err({ id: 'po4', decision: 'allow', declined: null }),
      await err({ id: 'po4', decision: 'allow', declined: Array.from({ length: 129 }, () => k.net) }),
    ];
    check('PA-opt-declined-shape: not an array, over 128 keys or a non-string is bad_params; the prompt stays', shape.every(x => x === 'bad_params') && q.current()?.id === 'po4', j(shape));
    // PA-opt-deny: Deny passes no `declined` (grants treat it as every optional item refused); a Deny that names `declined` is bad_params
    const denyWith = await err({ id: 'po4', decision: 'deny', declined: [k.net] });
    const denyOk = await err({ id: 'po4', decision: 'deny' });
    const a4 = await p1;
    check('PA-opt-deny: Deny sends no `declined`; a Deny that names `declined` is bad_params', denyWith === 'bad_params' && denyOk === 'ok' && a4.decision === 'deny' && !('declined' in a4), j([denyWith, denyOk, a4]));
    // a prompt with no optional lines: any declined key is refused
    const plain = q.enqueue('acme.demo', buildPromptView(req(), ctx('po5')), 'po5');
    const none = await err({ id: 'po5', decision: 'allow', declined: [k.net] });
    await err({ id: 'po5', decision: 'allow' });
    await plain;
    check('PA-opt-declined-none-offered: a prompt without optional lines refuses every declined key', none === 'bad_params', none);
  }

  // ---- `localNetwork` starts off. The request goes grants.ts -> buildPromptView -> queue -> prompt.answer(Batch) -> grants.ts, in every form a prompt has.
  {
    const ID = 'acme.lan', LNK = 'localNetwork';
    const HOST = 'http://localhost:5000';
    const lanMf = (id: string, version: string, extra: PermissionsV1 = {}): ManifestV1 => mf(id, { network: [HOST], localNetwork: true, ...extra }, version);
    const base = (id: string): ManifestV1 => mf(id, { network: [HOST] }, '1.0.0');
    type Form = { tag: string; bundled: boolean; batch?: true; seed?: ManifestV1; start: (st: GrantStore, ui: UiPrompter, id: string) => Promise<unknown> };
    const asks = (m: (id: string) => ManifestV1, o: GrantAsk) => (st: GrantStore, ui: UiPrompter, id: string): Promise<unknown> => ensureGrant(st, ui, m(id), {}, undefined, o);
    const v1 = (id: string) => lanMf(id, '1.0.0'), v2 = (id: string) => lanMf(id, '1.1.0'), v2more = (id: string) => lanMf(id, '1.1.0', { hotkeys: true });
    const FORMS: Form[] = [
      { tag: 'install', bundled: false, start: asks(v1, { recordDeny: false, fresh: true, source: 'market' }) },
      { tag: 'first start', bundled: false, start: asks(v1, { source: 'market' }) },
      { tag: 'first start, bundled', bundled: true, start: asks(v1, { source: 'bundled' }) },
      { tag: 'update, the only question', bundled: false, seed: base(ID), start: asks(v2, { recordDeny: false, keep: '1.0.0', source: 'market' }) },
      { tag: 'update, beside a required item', bundled: false, seed: base(ID), start: asks(v2more, { recordDeny: false, keep: '1.0.0', source: 'market' }) },
      { tag: 'update at start, bundled', bundled: true, seed: base(ID), start: asks(v2more, { source: 'bundled' }) },
      { tag: 'one optional item asked', bundled: false, seed: base(ID), start: (st, ui, id) => allowOptional(st, ui, lanMf(id, '1.0.0'), {}, { localNetwork: true }) },
      { tag: 'permissions window', bundled: true, batch: true, start: asks(v1, { source: 'bundled', batch: true }) },
      { tag: 'permissions window, update', bundled: true, batch: true, seed: base(ID), start: asks(v2more, { source: 'bundled', batch: true }) },
    ];
    // `row`: 'product' the view as buildPromptView makes it, 'none' without a line for the item, 'shown' with one.
    const row = (v: PromptView, how: 'product' | 'none' | 'shown'): PromptView => {
      if (how === 'product') return v;
      const rest = v.lines.filter(l => l.optional?.key !== LNK);
      return { ...v, lines: how === 'none' ? rest : [...rest, { kind: 'network', title: 'x', detail: '', mono: [], optional: { key: LNK } }] };
    };
    const run = async (f: Form, how: 'product' | 'none' | 'shown', answers: Record<string, unknown>[]): Promise<{ codes: string[]; lan: unknown; declined: unknown; host: boolean }> => {
      const st = new GrantStore(path.join(fs.mkdtempSync(path.join(dir, 'lan-')), 'grants.json'));
      st.load();
      if (f.seed) await ensureGrant(st, { ask: async () => ({ decision: 'allow' }) }, f.seed, {});
      let call!: (e: IpcEvt, m: unknown, p: unknown, g: unknown) => Promise<{ ok: boolean; error?: { code: string } }>;
      const server = new HostUiServer({ handle: (_c, fn) => { call = fn as typeof call; } });
      server.attach({ id: 1, send: () => {} }, 'main');
      const from: IpcEvt = { sender: { id: 1 }, senderFrame: { url: 'eve-host://app/index.html', parent: null } };
      const q = new PromptQueue<PromptView>();
      new PromptUi({
        server, queue: q, windows: () => ['main'], isFocused: () => true, flash: () => {}, unflash: () => {}, minimized: () => false, mainPlugin: () => null,
        bounds: () => ({ x: 0, y: 0, width: 1000, height: 700 }), pinned: () => false, setRequest: () => {}, hideView: () => {}, unhideView: () => {},
        overlays: { hideAll: () => {}, restoreAll: () => {}, setAvoid: () => {} }, characters: () => ({ groups: [], locked: false }), known: () => true, addCharacters: () => {},
        size: () => ({ width: 1280, height: 800 }),
      }).refresh();
      const ui = new UiPrompter({ queue: q, view: r => row(buildPromptView(r, ctx(q.reserve())), how) });
      const done = f.start(st, ui, ID);
      // the permissions window needs a second member
      const other = f.batch ? f.start(new GrantStore(path.join(fs.mkdtempSync(path.join(dir, 'lan-')), 'grants.json')), ui, 'acme.other') : undefined;
      for (let i = 0; i < 50 && (f.batch ? q.currentBatch() : q.current()) === null; i++) await tick();
      const codes: string[] = [];
      for (const a of answers) {
        const b = q.currentBatch();
        const tickIt = f.bundled || a.decision !== 'allow' ? {} : { ticked: true };
        const kind = q.current()?.item.kind;
        const consent = kind === 'install' || kind === 'update';
        const r = f.batch
          ? await call(from, 'prompt.answerBatch', { id: b?.id, entries: (b?.items ?? []).map(e => ({ id: e.id, decision: 'allow', ...(e.pluginId === ID ? a : {}) })) }, true)
          : await call(from, 'prompt.answer', { id: q.current()?.id, ...(consent ? tickIt : {}), ...a }, true);
        codes.push(r.ok ? 'ok' : String(r.error?.code));
      }
      if (codes.at(-1) === 'ok') { await done; await other; }
      const rec = st.get(ID);
      return { codes, lan: rec?.granted.flags.localNetwork, declined: rec?.declined, host: rec?.granted.network.includes(HOST) === true };
    };
    const allow = { decision: 'allow' };
    for (const f of FORMS) {
      const plain = await run(f, 'product', [allow]);
      const shown = await run(f, 'shown', [allow]);
      check(`PA-lan-plain-allow (${f.tag}): an Allow that does not turn localNetwork on leaves it off and declined, with or without its line; the rest is granted`,
        [plain, shown].every(r => j(r.codes) === '["ok"]' && r.lan === false && j(r.declined) === '{"localNetwork":true}' && r.host), j([plain, shown]));
      const hidden = await run(f, 'none', [{ ...allow, turnedOn: [LNK] }, allow]);
      check(`PA-lan-unshown (${f.tag}): turning it on in a prompt that shows no line for it is bad_params and the prompt stays`, j(hidden.codes) === '["bad_params","ok"]' && hidden.lan === false, j(hidden));
      const on = await run(f, 'shown', [{ ...allow, turnedOn: [LNK] }]);
      check(`PA-lan-opt-in (${f.tag}): \`turnedOn\` with its line shown grants it and nothing is declined`, j(on.codes) === '["ok"]' && on.lan === true && on.declined === undefined && on.host, j(on));
    }
    // the shape of `turnedOn`, in the one prompt and in the permissions window
    const wn = (id: string) => mf(id, { network: [HOST], optional: { localNetwork: true, notifications: true } }, '1.0.0');
    for (const f of [{ tag: 'prompt', bundled: true, start: asks(wn, { source: 'bundled' }) }, { tag: 'permissions window', bundled: true, batch: true, start: asks(wn, { source: 'bundled', batch: true }) }] as Form[]) {
      const bad: Record<string, unknown>[] = [
        { ...allow, turnedOn: LNK }, { ...allow, turnedOn: true }, { ...allow, turnedOn: null }, { ...allow, turnedOn: { localNetwork: true } }, { ...allow, turnedOn: [1] },
        { ...allow, turnedOn: Array.from({ length: 129 }, () => LNK) }, { ...allow, turnedOn: ['notifications'] }, { ...allow, turnedOn: [LNK, 'notifications'] }, { ...allow, turnedOn: ['network:http://localhost:5000'] },
        { ...allow, turnedOn: ['__proto__'] }, { ...allow, turnedOn: [LNK], declined: [LNK] }, { decision: 'deny', turnedOn: [LNK] }, { decision: 'deny', turnedOn: [] },
      ];
      const r = await run(f, 'shown', [...bad, { ...allow, turnedOn: [] }]);
      check(`PA-lan-shape (${f.tag}): not a list, over 128 keys, a key that does not start off, a key also declined, or a Deny with it is bad_params; an empty list turns nothing on`,
        j(r.codes) === j([...bad.map(() => 'bad_params'), 'ok']) && r.lan === false && j(r.declined) === '{"localNetwork":true}', j(r));
      const both = await run(f, 'shown', [{ ...allow, turnedOn: [LNK], declined: ['notifications'] }]);
      check(`PA-lan-with-declined (${f.tag}): \`turnedOn\` and \`declined\` name different items of one answer`, j(both.codes) === '["ok"]' && both.lan === true && j(both.declined) === '{"notifications":true}', j(both));
    }
  }

  // ---- the queue's withdraw, replace and has(which) (an ESI write confirmation leaves the line on its result) --------------------------
  {
    const q = new PromptQueue<string>();
    let changes = 0;
    q.onChange(() => { changes++; });
    const a = q.enqueue('pa', 'a', 'qa'), b = q.enqueue('pb', 'b', 'qb');
    q.withdraw('qb', { decision: 'deny' });
    check('PQ-withdraw-waiting: a waiting prompt leaves the line with the given answer; the one on screen stays', (await b).decision === 'deny' && q.current()?.id === 'qa' && !q.has('pb'));
    q.withdraw('nope', { decision: 'allow' });
    check('PQ-withdraw-unknown: an id not in the line changes nothing', q.current()?.id === 'qa');
    const before = changes;
    q.replace('qa', 'a2');
    check('PQ-replace: the item of the prompt on screen changes in place and the change listeners hear it', q.current()?.item === 'a2' && q.current()?.id === 'qa' && changes > before);
    check('PQ-has-which: has() with a test counts only the prompts whose item it accepts', q.has('pa') && q.has('pa', x => x === 'a2') && !q.has('pa', x => x === 'a'));
    q.withdraw('qa', { decision: 'deny' });
    check('PQ-withdraw-current: the prompt on screen leaves as an answered one does', (await a).decision === 'deny' && q.current() === null);
    // front(which): "Review" brings the plugin's first prompt the test accepts, not a confirmation queued before it (main.ts: permission questions only)
    const q2 = new PromptQueue<string>();
    void q2.enqueue('px', 'x', 'r0').catch(() => {});
    void q2.enqueue('pe', 'confirm', 'r1').catch(() => {}); void q2.enqueue('po', 'o', 'r2').catch(() => {}); void q2.enqueue('pe', 'question', 'r3').catch(() => {});
    q2.front('pe', x => x !== 'confirm');
    q2.answer('r0', { decision: 'deny' });
    check('PQ-front-which: front with a test moves the first accepted prompt of the plugin to the head of the line', q2.current()?.id === 'r3', q2.current()?.id ?? 'none');
    q2.cancel('pe'); q2.cancel('po');
  }

  // ---- the ESI write confirmation: the queue, the window, the press rule, the answers -------------------------------------
  {
    let call!: (e: IpcEvt, m: unknown, p: unknown) => Promise<{ ok: boolean; result?: unknown; error?: { code: string } }>;
    const server = new HostUiServer({ handle: (_c, fn) => { call = fn as typeof call; } });
    const shown: { win: string; v: PromptView | null }[] = [];
    const wcs: Record<string, number> = { main: 21, 'popout:acme.fit': 22, 'popout:acme.other': 23, 'view:characters': 24 };
    for (const [win, id] of Object.entries(wcs)) server.attach({ id, send: (_ch, ev, data) => { if (ev === 'prompt.show') shown.push({ win, v: data as PromptView | null }); } }, win as WindowId);
    const from = (win: WindowId): IpcEvt => ({ sender: { id: wcs[win] }, senderFrame: { url: 'eve-host://app/index.html', parent: null } });
    let windows: WindowId[] = ['main'];
    const focused = new Set<WindowId>(['main']);
    const sizes: Record<string, { width: number; height: number }> = { main: { width: 1280, height: 800 }, 'popout:acme.fit': { width: 360, height: 271 }, 'popout:acme.other': { width: 800, height: 600 }, 'view:characters': { width: 800, height: 600 } };
    let mainOk = true; // PromptUiDeps.mainAvailable: false while the app quits
    let openWith: () => Promise<boolean> | undefined = () => undefined; // what showMain returns (main.ts: the open's result, mainOpenResult)
    const log: string[] = [];
    const watching: Partial<Record<string, (e: { type?: unknown; modifiers?: unknown }) => void>> = {};
    let clock = 1_000;
    const q = new PromptQueue<PromptView>();
    const esi = new EsiConfirms({ queue: q, view: (r, id) => esiWritePrompt(id, r, { version: '1.0.0', colorClass: 'c-fit' }), now: () => clock });
    const ui = new PromptUi({
      server, queue: q, windows: () => windows, isFocused: w => focused.has(w), flash: w => log.push(`flash:${w}`), unflash: w => log.push(`unflash:${w}`),
      minimized: () => false, mainPlugin: () => null, bounds: () => ({ x: 0, y: 0, width: 400, height: 300 }), pinned: () => false,
      setRequest: (w, t) => log.push(`request:${w}:${t ?? '-'}`), hideView: () => {}, unhideView: () => {},
      overlays: { hideAll: () => {}, restoreAll: () => {} }, characters: () => ({ groups: [], locked: false }), known: () => true,
      size: w => sizes[w], showMain: () => { log.push('showMain'); return openWith(); }, mainAvailable: () => mainOk, esi,
      watchInput: (w, fn) => { watching[w] = fn; log.push(`watch:${w}`); return () => { if (watching[w] === fn) delete watching[w]; log.push(`unwatch:${w}`); }; },
    });
    ui.refresh();
    const confirmReq = (over: Partial<EsiWriteConfirm> = {}): EsiWriteConfirm => ({
      pluginId: 'acme.fit', pluginName: 'Fit​ Tool', characterId: 90000001, characterName: 'Character A', action: 'save',
      fitting: { name: 'Test fit', description: '', shipName: 'Test hull', lines: [{ slot: 'high', quantity: 1, name: 'Module A' }] }, ...over,
    });
    const answer = async (win: WindowId, p: unknown) => { const r = await call(from(win), 'prompt.answer', p); return r.ok ? 'ok' : r.error?.code; };
    const pressAt = (win: string, t: number) => { clock = t; watching[win]?.({ type: 'mouseDown' }); };
    const last = (win: string) => shown.filter(x => x.win === win).at(-1)?.v ?? null;
    const outcome = (h: EsiConfirmHandle) => { let got: string | null = null; void h.answer.then(a => { got = a; }); return async () => { await tick(); return got; }; };

    // PR-esiwrite-queue: the confirmation waits behind a permission prompt of another plugin; has() without the test sees it, main.ts's test (not esiWrite) does not
    const permit = q.enqueue('acme.other', { id: 'pp1', pluginId: 'acme.other', name: 'Other', version: '1', colorClass: 'c-fit', kind: 'runtime', lines: [], unchanged: [], charactersAsked: false }, 'pp1');
    const h1 = esi.confirm(confirmReq());
    const id1 = 'p1'; // the queue's first reserved id (pp1 came with its own)
    check('PR-esiwrite-queue: a confirmation joins the one prompt queue behind the open permission prompt and is not drawn yet',
      q.current()?.id === 'pp1' && id1 === 'p1' && esi.has('p1') && q.has('acme.fit') && !q.has('acme.fit', v => v.kind !== 'esiWrite') && !shown.some(x => x.v?.kind === 'esiWrite'), j(shown.map(x => x.v?.id)));
    log.length = 0;
    q.answer('pp1', { decision: 'deny' });
    await permit;
    const v1 = last('main');
    check('PR-esiwrite-main: answered, the next prompt is the confirmation, drawn in the main window with the title bar "Confirmation · <plugin>" and its input watched',
      v1?.id === 'p1' && v1.kind === 'esiWrite' && v1.esiWrite?.action === 'save' && log.includes('request:main:Confirmation · Fit Tool') && log.includes('watch:main') && typeof watching.main === 'function', `${log.join()} | ${j(v1)}`);
    check('PR-esiwrite-view-clean: the view is the host\'s: the plugin name without its zero-width space, the vault\'s character name, no permission lines',
      v1?.name === 'Fit Tool' && v1.esiWrite?.characterName === 'Character A' && v1.esiWrite.texts.lead === 'Fit Tool wants to save this fitting to Character A:' && v1.lines.length === 0 && v1.charactersAsked === false);

    // PR-esiwrite-armed: a press counts only from ARM_MS after the drawing, with a real input event of that window, a trusted DOM event, within PRESS_MS of the press
    pressAt('main', 1_000 + ARM_MS - 100); // drawn at 1000: this press is before the arming and never counts
    const early = await answer('main', { id: 'p1', decision: 'allow', trusted: true });
    clock = 1_000 + ARM_MS + 20;
    const noInput = await answer('main', { id: 'p1', decision: 'allow', trusted: true }); // armed, but no input event since the arming
    pressAt('main', 1_000 + ARM_MS + 30);
    const untrusted = await answer('main', { id: 'p1', decision: 'allow', trusted: false });
    const noTrusted = await answer('main', { id: 'p1', decision: 'allow' });
    const got1 = outcome(h1);
    check('PR-esiwrite-armed: too early, a press with no input event since the arming, or an untrusted or missing `trusted` does not count, and the dialog stays',
      early === 'not_permitted' && noInput === 'not_permitted' && untrusted === 'not_permitted' && noTrusted === 'not_permitted' && q.current()?.id === 'p1' && await got1() === null, j([early, noInput, untrusted, noTrusted]));
    // the window loses the focus: nothing counts; it gains it again: ARM_MS again from then (the activating click never answers)
    focused.delete('main');
    ui.refresh();
    pressAt('main', 5_000);
    const blurred = await answer('main', { id: 'p1', decision: 'allow', trusted: true });
    focused.add('main');
    clock = 6_000;
    ui.refresh();
    pressAt('main', 6_010);
    const refocusEarly = await answer('main', { id: 'p1', decision: 'allow', trusted: true });
    pressAt('main', 6_000 + ARM_MS + 50);
    clock += 20;
    const other = await answer('popout:acme.fit', { id: 'p1', decision: 'allow', trusted: true });
    const ok = await answer('main', { id: 'p1', decision: 'allow', trusted: true });
    check('PR-esiwrite-armed: unfocused, nothing counts; refocused, a press within ARM_MS does not count; a real press after ARM_MS of the window that draws B2 does, once',
      blurred === 'not_permitted' && refocusEarly === 'not_permitted' && other === 'not_permitted' && ok === 'ok' && await got1() === 'go', j([blurred, refocusEarly, other, ok]));
    const again = await answer('main', { id: 'p1', decision: 'deny' });
    check('PR-esiwrite-once: after the answer counted, no other answer counts (Cancel included)', again === 'not_permitted' && await got1() === 'go', String(again));
    // saving() redraws the same prompt with busy; close() takes it out of the line and the window clears
    const before = shown.length;
    h1.saving();
    const busy = shown.slice(before).find(x => x.win === 'main')?.v;
    check('PR-esiwrite-saving: saving() sends the same prompt again with busy (the page draws B2-5)', busy?.id === 'p1' && busy.esiWrite?.busy === true && q.current()?.id === 'p1', j(busy));
    log.length = 0;
    h1.close();
    check('PR-esiwrite-close: close() takes the confirmation out of the line; the window clears and its input is no longer watched',
      q.current() === null && !esi.has('p1') && last('main') === null && log.includes('unwatch:main') && log.includes('request:main:-'), log.join());

    // PR-esiwrite-cancel: Cancel counts at once, trusted or not; the asker gets 'cancel'
    clock = 10_000;
    const h2 = esi.confirm(confirmReq({ action: 'delete' }));
    const id2 = q.current()?.id ?? '';
    const got2 = outcome(h2);
    const cancelled = await answer('main', { id: id2, decision: 'deny', trusted: false });
    check('PR-esiwrite-cancel: Cancel counts at once (no ARM_MS, no input event needed) and answers cancel', cancelled === 'ok' && await got2() === 'cancel', String(cancelled));
    h2.close();
    // answer validation: an ESI confirmation takes only id, decision and trusted; any other prompt takes no trusted
    const h3 = esi.confirm(confirmReq());
    const id3 = q.current()?.id ?? '';
    const got3 = outcome(h3);
    const bad = [
      await answer('main', { id: id3, decision: 'allow', trusted: 'yes' }), await answer('main', { id: id3, decision: 'allow', trusted: 1 }),
      await answer('main', { id: id3, decision: 'allow', selected: [7001], trusted: true }), await answer('main', { id: id3, decision: 'allow', channels: ['Local'], trusted: true }),
      await answer('main', { id: id3, decision: 'allow', declined: [], trusted: true }), await answer('main', { id: id3, decision: 'allow', turnedOn: [], trusted: true }), await answer('main', { id: id3, decision: 'maybe', trusted: true }),
    ];
    check('PR-esiwrite-answer-shape: a non-boolean trusted, a choice (selected, channels, declined, turnedOn) or another decision is bad_params; the confirmation stays',
      bad.every(x => x === 'bad_params') && q.current()?.id === id3 && await got3() === null, j(bad));
    // PR-esiwrite-page-stop: the plugin's page stopped or reloaded: the confirmation without an answer answers cancel; a press after it never counts
    esi.cancelPlugin('acme.fit');
    clock += 10_000; watching.main?.({ type: 'mouseDown' }); clock += 10;
    const afterStop = await answer('main', { id: id3, decision: 'allow', trusted: true });
    check('PR-esiwrite-page-stop: cancelPlugin answers cancel; a later press does not count', await got3() === 'cancel' && afterStop === 'not_permitted', String(afterStop));
    h3.close();
    check('PR-esiwrite-page-stop: close() after the cancel clears the window', q.current() === null);
    // PR-esiwrite-revoke: the plugin's prompts cancelled (disabled, removed, its grant gone): the confirmation answers cancel and is no longer open
    const h4 = esi.confirm(confirmReq());
    const id4 = q.current()?.id ?? '';
    const got4 = outcome(h4);
    q.cancel('acme.fit');
    check('PR-esiwrite-revoke: the queue\'s cancel of the plugin answers its confirmation cancel', await got4() === 'cancel' && !esi.has(id4) && q.current() === null);
    h4.close();
    // The plugin's own pop-out under 480x400 draws the notice, which cannot answer; Show request moves the confirmation to the main window, which arms it again
    windows = ['main', 'popout:acme.fit'];
    focused.clear(); focused.add('popout:acme.fit');
    ui.refresh();
    log.length = 0;
    clock = 50_000;
    const h5 = esi.confirm(confirmReq());
    const id5 = q.current()?.id ?? '';
    const got5 = outcome(h5);
    const n5 = last('popout:acme.fit');
    const fromNotice = await answer('popout:acme.fit', { id: id5, decision: 'allow', trusted: true });
    check('PR-esiwrite-notice: in a small pop-out of the plugin the notice shows (B2-9), the main window draws nothing, and the notice cannot answer',
      n5?.id === id5 && n5.notice === true && n5.kind === 'esiWrite' && !shown.some(x => x.win === 'main' && x.v?.id === id5) && fromNotice === 'not_permitted' && !log.includes('watch:popout:acme.fit'), `${log.join()} | ${String(fromNotice)}`);
    const toMain = await call(from('popout:acme.fit'), 'prompt.toMain', { id: id5 });
    focused.clear(); focused.add('main');
    clock = 51_000;
    ui.refresh();
    check('PR-esiwrite-notice: Show request draws B2 in the main window and watches its input', toMain.ok && last('main')?.id === id5 && log.includes('watch:main') && log.includes('showMain'), log.join());
    clock = 51_000 + ARM_MS + 5; watching.main?.({ type: 'mouseDown' }); clock += 5;
    const ok5 = await answer('main', { id: id5, decision: 'allow', trusted: true });
    check('PR-esiwrite-notice: a real press after ARM_MS in the main window counts', ok5 === 'ok' && await got5() === 'go', String(ok5));
    h5.close();
    // PR-esiwrite-popout (decided 2026-11-13): the plugin's own pop-out of 600x500 draws the confirmation itself and only its host page's input counts; the main
    // window draws nothing and cannot answer, and a press in the main window's page does not count
    sizes['popout:acme.fit'] = { width: 600, height: 500 };
    focused.clear(); focused.add('popout:acme.fit');
    ui.refresh();
    log.length = 0;
    delete watching.main;
    clock = 60_000;
    const before6 = shown.length;
    const h6 = esi.confirm(confirmReq());
    const id6 = q.current()?.id ?? '';
    const got6 = outcome(h6);
    const p6 = last('popout:acme.fit');
    const fromMain = await answer('main', { id: id6, decision: 'allow', trusted: true });
    check('PR-esiwrite-popout: a 600x500 pop-out of the plugin draws B2 (not the notice) and its input is watched; the main window draws nothing and its answer is not_permitted',
      p6?.id === id6 && p6.notice === undefined && p6.kind === 'esiWrite' && log.includes('watch:popout:acme.fit') && !log.includes('watch:main') && log.includes('request:popout:acme.fit:Confirmation · Fit Tool')
      && !shown.slice(before6).some(x => x.win === 'main' && x.v?.id === id6) && fromMain === 'not_permitted' && await got6() === null, `${log.join()} | ${String(fromMain)}`);
    clock = 60_000 + ARM_MS + 5; const press = (win: string): void => { watching[win]?.({ type: 'mouseDown' }); }; press('main'); clock += 5;
    const mainPress = await answer('popout:acme.fit', { id: id6, decision: 'allow', trusted: true });
    clock += 10; watching['popout:acme.fit']?.({ type: 'mouseDown' }); clock += 5;
    const ok6 = await answer('popout:acme.fit', { id: id6, decision: 'allow', trusted: true });
    check('PR-esiwrite-popout: without an input event of the pop-out\'s own page no press counts; a real press there after ARM_MS does',
      mainPress === 'not_permitted' && ok6 === 'ok' && await got6() === 'go', `${String(mainPress)} ${String(ok6)}`);
    h6.close();
    sizes['popout:acme.fit'] = { width: 360, height: 271 };
    // PR-esiwrite-main-closed (decided 2026-11-13): no host window open: the queue waits, the host opens the main window for the
    // confirmation, which is drawn there once it shows and answerable only from there
    windows = [];
    focused.clear();
    ui.refresh();
    log.length = 0;
    const before7 = shown.length;
    const h7 = esi.confirm(confirmReq());
    const id7 = q.next()?.id ?? '';
    const got7 = outcome(h7);
    check('PR-esiwrite-main-closed: with no window open the confirmation waits, nothing is drawn, and the host opens the main window once',
      id7 !== '' && q.current() === null && log.filter(x => x === 'showMain').length === 1 && !shown.slice(before7).some(x => x.v?.id === id7) && await got7() === null, log.join());
    windows = ['main'];
    focused.add('main');
    clock = 70_000;
    ui.refresh();
    const fromOther7 = await answer('popout:acme.other', { id: id7, decision: 'allow', trusted: true });
    clock = 70_000 + ARM_MS + 5; pressAt('main', clock); clock += 5;
    const ok7 = await answer('main', { id: id7, decision: 'allow', trusted: true });
    check('PR-esiwrite-main-closed: once open the main window draws B2 and watches its input; another window\'s answer is not_permitted; an armed real press in main counts',
      last('main')?.id === id7 && last('main')?.notice === undefined && log.includes('watch:main') && log.filter(x => x === 'showMain').length === 1 && fromOther7 === 'not_permitted' && ok7 === 'ok' && await got7() === 'go',
      `${log.join()} | ${String(fromOther7)} ${String(ok7)}`);
    h7.close();
    // PR-esiwrite-no-foreign-window: main closed, another plugin's pop-out and the overview window open (both large): the confirmation is never drawn in either, the main window
    // is opened for it; closed again by the user, the confirmation answers cancel (nothing is written)
    windows = ['popout:acme.other', 'view:characters'];
    focused.clear(); focused.add('popout:acme.other');
    ui.refresh();
    log.length = 0;
    const before8 = shown.length;
    const h8 = esi.confirm(confirmReq());
    const id8 = q.current()?.id ?? '';
    const got8 = outcome(h8);
    const fromOther8 = await answer('popout:acme.other', { id: id8, decision: 'allow', trusted: true });
    const fromOverview8 = await answer('view:characters', { id: id8, decision: 'deny' });
    check('PR-esiwrite-no-foreign-window: with the main window closed, another plugin\'s pop-out and the overview window draw nothing, cannot answer, and the host opens the main window',
      id8 !== '' && !shown.slice(before8).some(x => x.v?.id === id8) && !log.some(x => x.startsWith('watch:')) && log.includes('showMain') && fromOther8 === 'not_permitted' && fromOverview8 === 'not_permitted' && await got8() === null,
      `${log.join()} | ${String(fromOther8)} ${String(fromOverview8)}`);
    windows = ['main', 'popout:acme.other', 'view:characters'];
    focused.clear(); focused.add('main');
    ui.refresh();
    const drawn8 = last('main')?.id === id8 && log.includes('watch:main') && !shown.slice(before8).some(x => x.win !== 'main' && x.v?.id === id8);
    windows = ['popout:acme.other', 'view:characters'];
    ui.refresh();
    check('PR-esiwrite-no-foreign-window: the main window draws it once open; the user closing it again cancels the confirmation, and no other window ever drew it',
      drawn8 && await got8() === 'cancel' && log.filter(x => x === 'showMain').length === 1 && !shown.slice(before8).some(x => x.win !== 'main' && x.v?.id === id8), log.join());
    h8.close();
    // PR-esiwrite-quitting: the main window cannot be opened (the app quits): the confirmation answers cancel at once, nothing is drawn, the main window is not opened
    windows = [];
    focused.clear();
    mainOk = false;
    ui.refresh();
    log.length = 0;
    const before9 = shown.length;
    const h9 = esi.confirm(confirmReq());
    const got9 = outcome(h9);
    check('PR-esiwrite-quitting: no own pop-out, no main window and the app quitting: cancel at once, nothing drawn, no showMain',
      await got9() === 'cancel' && !log.includes('showMain') && shown.length === before9, log.join());
    h9.close();
    mainOk = true;
    // PR-esiwrite-open-fails: no own pop-out, no main window, and the host's open of the main window for the confirmation
    // fails. Each way it fails (showMain throws; its promise rejects; it answers false: main.ts mainOpenResult, the window it made is gone, its first load aborted)
    // ends the confirmation at once with 'unshown' (esiwrite.ts then answers unavailable, nothing written) instead of leaving it to wait until the plugin's page
    // stops. Nothing is drawn, and a later sync (a window event) does not open the main window again.
    const rejected = (): Promise<boolean> => { const p = Promise.reject(new Error('open failed')); p.catch(() => {}); return p; }; // also handled here: a host that drops it must not end the run
    const openFails = async (open: () => Promise<boolean> | undefined) => {
      windows = [];
      focused.clear();
      ui.refresh();
      log.length = 0;
      openWith = open;
      const before = shown.length;
      const h = esi.confirm(confirmReq());
      const id = q.next()?.id ?? '';
      const got = outcome(h);
      const a = await got();
      ui.refresh();
      await tick();
      const r = { a, opens: log.filter(x => x === 'showMain').length, drawn: shown.slice(before).some(x => x.v?.id === id) };
      h.close();
      openWith = () => undefined;
      return r;
    };
    const threw = await openFails(() => { throw new Error('open failed'); });
    check('PR-esiwrite-open-throws: an open of the main window that throws ends the confirmation at once (unshown); nothing drawn, no second open',
      threw.a === 'unshown' && threw.opens === 1 && !threw.drawn, j(threw));
    const rejects = await openFails(rejected);
    check('PR-esiwrite-open-rejects: an open whose promise rejects ends the confirmation at once (unshown); nothing drawn, no second open',
      rejects.a === 'unshown' && rejects.opens === 1 && !rejects.drawn, j(rejects));
    const falsy = await openFails(() => Promise.resolve(false));
    check('PR-esiwrite-open-false: an open that answers false (the window it made is gone) ends the confirmation at once (unshown); nothing drawn, no second open',
      falsy.a === 'unshown' && falsy.opens === 1 && !falsy.drawn, j(falsy));
    // An open that answers true leaves the confirmation waiting for its window, which draws it once it shows; an open that answers false after the main window
    // showed (opened meanwhile from the tray) does not end it either.
    let finish: (ok: boolean) => void = () => {};
    const pending = (): Promise<boolean> => new Promise<boolean>(r => { finish = r; });
    windows = []; focused.clear(); ui.refresh(); log.length = 0;
    openWith = pending;
    const h10 = esi.confirm(confirmReq());
    const id10 = q.next()?.id ?? '';
    const got10 = outcome(h10);
    finish(true);
    const waiting10 = await got10();
    windows = ['main']; focused.add('main'); clock = 80_000; ui.refresh();
    check('PR-esiwrite-open-ok: an open that answers true leaves the confirmation waiting; the main window draws it once it shows',
      id10 !== '' && waiting10 === null && last('main')?.id === id10 && await got10() === null, `${String(waiting10)} ${log.join()}`);
    h10.close();
    windows = []; focused.clear(); ui.refresh(); log.length = 0;
    const h11 = esi.confirm(confirmReq());
    const id11 = q.next()?.id ?? '';
    const got11 = outcome(h11);
    windows = ['main']; focused.add('main'); clock = 90_000; ui.refresh();
    finish(false);
    check('PR-esiwrite-open-late-false: an open that answers false after the main window showed does not end the confirmation; the main window draws it',
      id11 !== '' && await got11() === null && last('main')?.id === id11 && esi.has(id11), log.join());
    h11.close();
    // An open that answers false only later, with no window shown meanwhile (main.ts: an open made while the main window's first load runs joins that load and
    // answers false when it aborts; selftest-popouts MW-esiwrite-join-abort drives the real MainWindow): the confirmation waits until then, then ends 'unshown', once.
    windows = []; focused.clear(); ui.refresh(); log.length = 0;
    openWith = pending;
    const h12 = esi.confirm(confirmReq());
    const id12 = q.next()?.id ?? '';
    const got12 = outcome(h12);
    const waiting12 = await got12();
    ui.refresh();
    finish(false);
    const a12 = await got12();
    ui.refresh();
    await tick();
    h12.close();
    check('PR-esiwrite-open-joined-false: an open that answers false later, no window shown meanwhile, ends the confirmation then (unshown) once; no second open',
      id12 !== '' && waiting12 === null && a12 === 'unshown' && await got12() === 'unshown' && log.filter(x => x === 'showMain').length === 1 && last('main')?.id !== id12,
      `${String(waiting12)} ${String(a12)} ${log.join()}`);
    openWith = () => undefined;
    // main.ts makes showMain's result from MainWindow.open with mainOpenResult: an open that rejects (the window could not be made) or that resolves with a window
    // destroyed already (its first load aborted, MainWindow dropped it) is false; a live window is true. It never rejects.
    const results = [
      await mainOpenResult(Promise.reject(new Error('create failed'))),
      await mainOpenResult(Promise.resolve({ isDestroyed: () => true })),
      await mainOpenResult(Promise.resolve({ isDestroyed: () => false })),
    ];
    check('PR-esiwrite-open-result: an open that rejects or resolves with a destroyed window is false, a live window true', j(results) === j([false, false, true]), j(results));
    windows = ['main'];
    focused.clear(); focused.add('main');
    ui.refresh();
    // Without the confirmations object (a host that has none) a confirmation prompt can only be refused
    {
      let call2!: typeof call;
      const server2 = new HostUiServer({ handle: (_c, fn) => { call2 = fn as typeof call; } });
      server2.attach({ id: 31, send: () => {} }, 'main');
      const q2 = new PromptQueue<PromptView>();
      new PromptUi({
        server: server2, queue: q2, windows: () => ['main'], isFocused: () => true, flash: () => {}, unflash: () => {}, minimized: () => false, mainPlugin: () => null,
        bounds: () => undefined, pinned: () => false, setRequest: () => {}, hideView: () => {}, unhideView: () => {}, overlays: { hideAll: () => {}, restoreAll: () => {} },
        characters: () => ({ groups: [], locked: false }), known: () => true, size: () => ({ width: 1280, height: 800 }),
      }).refresh();
      void q2.enqueue('acme.fit', esiWritePrompt('e1', confirmReq(), { version: '1.0.0', colorClass: 'c-fit' }), 'e1').catch(() => {});
      const r = await call2({ sender: { id: 31 }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, 'prompt.answer', { id: 'e1', decision: 'allow', trusted: true });
      check('PR-esiwrite-no-esi: without the confirmations object no answer of a confirmation counts', !r.ok && r.error?.code === 'not_permitted' && q2.current()?.id === 'e1');
      q2.cancel('acme.fit');
    }
    // a normal prompt takes no `trusted`
    void q.enqueue('acme.other', { id: 'pp2', pluginId: 'acme.other', name: 'Other', version: '1', colorClass: 'c-fit', kind: 'install', lines: [], unchanged: [], charactersAsked: false }, 'pp2').catch(() => {});
    check('PR-esiwrite-trusted-only-esi: a permission prompt\'s answer with `trusted` is bad_params', await answer('main', { id: 'pp2', decision: 'allow', trusted: true }) === 'bad_params' && q.current()?.id === 'pp2');
    q.cancel('acme.other');
    // the view of a request whose plugin name is only invisible characters reads ONLY_INVISIBLE (never an empty title bar)
    const ghost = esiWritePrompt('e2', confirmReq({ pluginName: '​⁠' }), { version: '1.0.0', colorClass: 'c-fit' });
    check('PR-esiwrite-view-clean: an invisible-only plugin name is shown as ONLY_INVISIBLE', ghost.name === ONLY_INVISIBLE && ghost.esiWrite?.texts.lead.startsWith(ONLY_INVISIBLE) === true, ghost.name);
  }

  // ---- API 1.30.0 (2026-11-23): the WebAssembly line ----------------------------------------------------
  {
    const T = 'Run compiled code (WebAssembly)';
    const BASE = 'The plugin can run WebAssembly inside its sandbox. It gets no access beyond its other permissions.';
    const REACH = ' Because it can also exchange data with servers or other plugins, it could run code it did not ship with.';
    const FROM = (s: string): string => ` It comes from ${s}, which EVE-Cyno does not review.`;
    const wl = wasmLine({ reach: false, source: null });
    check('PERM-wasm-line: kind wasm, the title and the detail as the board writes them, no mono ids, no switch, never new by itself',
      wl.kind === 'wasm' && wl.title === T && wl.detail === BASE && j(wl.mono) === '[]' && wl.optional === undefined && wl.new === undefined && wl.perCharacter === undefined, j(wl));
    const sentences = [
      wasmLine({ reach: true, source: null }).detail === BASE + REACH,
      wasmLine({ reach: true, source: 'Vael Industries' }).detail === BASE + REACH + FROM('Vael Industries'),
      wasmLine({ reach: false, source: 'a file you installed' }).detail === BASE + FROM('a file you installed'),
      wasmLine({ reach: true, source: 'your Developer folder' }).detail === BASE + REACH + FROM('your Developer folder'),
    ];
    check('PERM-wasm-line-sentences: the reach sentence, then the source sentence, each only when it applies', sentences.every(Boolean), j(sentences));
    // The accepted design (snapshot in docs/open_design_sync) draws each of these details verbatim on the row.
    const board = fs.readFileSync(path.join(__dirname, '..', '..', 'docs', 'open_design_sync', 'desktop-host-wasm-html-2026-11-23.html'), 'utf8');
    const drawn = [BASE, BASE + REACH, BASE + REACH + FROM('Vael Industries'), BASE + REACH + FROM('your Developer folder'), BASE + FROM('a file you installed')]
      .map(d => board.includes(`${T}</b><div class=d>${d}</div>`));
    check('PERM-wasm-board: every detail the line builds is drawn verbatim on the board snapshot', drawn.every(Boolean), j(drawn));

    // permLines (the badge list and Home): the line once, before the background line, when the manifest sets `wasm`; the sentence keys on `reach`.
    const P = (x: Granted, o: Partial<PermCtx> = {}): PermLine[] => permLines(x, { background: false, providers: {}, provides: false, providerNames: id => id, characterCount: () => 0, wasm: true, ...o });
    const wd = (ls: PermLine[]): string[] => ls.filter(l => l.kind === 'wasm').map(l => l.detail);
    const outs: [string, Granted, boolean][] = [
      ['none', g({ flags: flags({ overlays: true }) }), false], ['network', g({ network: ['https://api.example.com'] }), true],
      ['services', g({ services: { 'dev.example.feed': { range: '^1.0.0', provider: null } } }), true], ['ai', g({ flags: flags({ ai: true }) }), true],
      ['account', g({ flags: flags({ account: true }) }), true], ['files', g({ flags: flags({ files: true }) }), false], ['fit', g({ flags: flags({ fit: true }) }), false],
    ];
    const reachRows: [string, boolean][] = outs.map(([n, x, want]) => [n, canSendOut(x, false) === want && j(wd(P(x))) === j([want ? BASE + REACH : BASE])]);
    reachRows.push(['provides', j(wd(P(g(), { provides: true }))) === j([BASE + REACH])]);
    check('PERM-wasm-reach: the sentence exactly when the plugin has a way out (a server, a service, ai, account, or it provides a service); files and the engine are none',
      reachRows.every(r => r[1]), j(reachRows));
    const keyed = [
      j(wd(P(g(), { whole: g(), reach: g({ network: ['https://images.evetech.net'] }) }))) === j([BASE + REACH]),
      j(wd(P(g(), { whole: g({ network: ['https://api.example.com'] }), reach: g() }))) === j([BASE]),
      j(wd(P(g(), { whole: g({ network: ['https://api.example.com'] }) }))) === j([BASE + REACH]),
    ];
    check('PERM-wasm-optional-network: permLines reads the sentence from `reach` (every optional item on), not from `whole`; without `reach`, from `whole`', keyed.every(Boolean), j(keyed));
    const bgOrder = P(g({ network: ['https://api.example.com'] }), { background: true }).map(l => l.kind);
    check('PERM-wasm-once-badge: one line, right before the background line (the last row)', j(bgOrder.slice(-2)) === j(['wasm', 'background']) && bgOrder.filter(k => k === 'wasm').length === 1, j(bgOrder));
    check('PERM-wasm-absent: no line without `wasm` in the context, or with it false',
      wd(P(g({ network: ['https://api.example.com'] }), { wasm: false })).length === 0 && wd(lines(g({ network: ['https://api.example.com'] }))).length === 0);

    // The prompt (productPromptView): the line from the manifest the prompt is about, never from the lines builder.
    const reg = new Map<string, ManifestV1>();
    let folder = '', shown = false;
    const view = productPromptView({
      reserve: () => 'w1', manifestOf: id => reg.get(id), isViewShown: () => shown, colorClass: () => 'c-fit', fromFolder: id => id === folder,
    });
    const wm = (id: string, p: PermissionsV1, v = '1.0.0', wasm = true): ManifestV1 => ({ ...mf(id, p, v), engines: { 'eve-cyno-api': '^1.30' }, ...(wasm ? { wasm: true as const } : {}) });
    const wls = (v: PromptView): PermLine[] => v.lines.filter(l => l.kind === 'wasm');
    let n = 0;
    // A real ask through ensureGrant (the confirming ask of an install or a reviewed update, or a start), answered Deny; the view the prompter got.
    const viewOf = async (m: ManifestV1, o: Parameters<typeof ensureGrant>[5], rec?: Parameters<GrantStore['set']>[0]): Promise<PromptView | undefined> => {
      const s = new GrantStore(path.join(dir, `wasm-${++n}.json`));
      s.load();
      if (rec) s.set(rec);
      let got: PromptView | undefined;
      await ensureGrant(s, { ask: async r => { got = view(r); return { decision: 'deny' }; } }, m, {}, undefined, o);
      return got;
    };
    const recOf = (id: string, granted: Granted, version = '1.0.0'): Parameters<GrantStore['set']>[0] => ({ pluginId: id, version, granted, decidedAt: '2026-11-01T00:00:00.000Z', provides: false });
    const OPT = { network: ['https://images.evetech.net'] };
    // Install: a required server and an optional one.
    const inst = await viewOf(wm('acme.wi', { network: ['https://api.example.com'], optional: OPT }), { recordDeny: false, source: 'market', fresh: true, sourceIndex: { kind: 'official' } });
    // A reviewed update that gains it (the registry holds the old version without it), with a new server and an unchanged overlay.
    reg.set('acme.wu', wm('acme.wu', { overlays: true }, '1.0.0', false));
    const upd = await viewOf(wm('acme.wu', { overlays: true, network: ['https://api.example.com'] }, '1.1.0'), { recordDeny: false, source: 'market', keep: '1.0.0', sourceIndex: { kind: 'official' } },
      recOf('acme.wu', g({ flags: flags({ overlays: true }) })));
    // An optional-only update of a plugin that had it already, with a way out (a server) before and after.
    reg.set('acme.wo', wm('acme.wo', { notifications: true, network: ['https://api.example.com'] }));
    const optOnly = await viewOf(wm('acme.wo', { notifications: true, network: ['https://api.example.com'], optional: OPT }, '1.1.0'), { recordDeny: false, source: 'market', keep: '1.0.0', sourceIndex: { kind: 'official' } },
      recOf('acme.wo', g({ network: ['https://api.example.com'], flags: flags({ notifications: true }) })));
    // The registered version has it with no way out, the staged one adds only an optional server. The review passes wasmGain (as
    // market/updates.ts review() does), so the ask is no optional-only one, and the line is new: what is new is that the code it runs may now come from elsewhere.
    reg.set('acme.wg', wm('acme.wg', { notifications: true }));
    const reachGain = await viewOf(wm('acme.wg', { notifications: true, optional: OPT }, '1.1.0'), { recordDeny: false, source: 'market', keep: '1.0.0', sourceIndex: { kind: 'official' }, wasmGain: true },
      recOf('acme.wg', g({ flags: flags({ notifications: true }) })));
    // A runtime ask (the plugin's view is shown) of a registered plugin with it.
    reg.set('acme.wr', wm('acme.wr', { overlays: true, hotkeys: true }));
    shown = true;
    const runtime = view(req({ plugin: { id: 'acme.wr', name: 'WR', version: '1.0.0' } }));
    shown = false;
    // A gain with no way out reviews nothing by itself, but when the prompt opens for another reason (a new overlay here) the line is new.
    reg.set('acme.wq', wm('acme.wq', { overlays: true }, '1.0.0', false));
    const quietGain = await viewOf(wm('acme.wq', { overlays: true, hotkeys: true }, '1.1.0'), { recordDeny: false, source: 'market', keep: '1.0.0', sourceIndex: { kind: 'official' } },
      recOf('acme.wq', g({ flags: flags({ overlays: true }) })));
    const once = [inst, upd, optOnly, runtime, reachGain].map(v => v === undefined ? 'no view' : `${v.kind}:${wls(v).length}:${v.unchanged.filter(l => l.kind === 'wasm').length}:${v.lines.filter(l => l.optional && l.kind === 'wasm').length}`);
    check('PERM-wasm-once: exactly one line in an install, an update, an optional-only update and a runtime ask; none in Unchanged since; none among the optional rows',
      j(once) === j(['install:1:0:0', 'update:1:0:0', 'update:1:0:0', 'runtime:1:0:0', 'update:1:0:0']) && optOnly?.optionalOnly === true && (upd?.unchanged.length ?? 0) > 0, j(once));
    // A lines builder that emits the line itself (as permLines does with `wasm` on) is filtered: the view adds it once, from its own field, or not at all.
    const noisy = (x: Granted, whole: Granted, reach: Granted): PermLine[] => permLines(x, { background: false, providers: {}, provides: false, providerNames: id => id, characterCount: () => 0, wasm: true, whole, reach });
    const rq = req({ previous: { version: '0.9.0', granted: g({ flags: flags({ overlays: true }) }) }, optional: OPT, delta: g({ network: OPT.network, flags: flags({ hotkeys: true }) }),
      requested: g({ network: OPT.network, flags: flags({ overlays: true, hotkeys: true }) }) });
    const filtered = [
      buildPromptView(rq, { ...ctx(), lines: noisy, wasm: { reach: true, gained: false, source: null } }),
      buildPromptView(rq, { ...ctx(), lines: noisy }),
    ].map(v => [v.lines.filter(l => l.kind === 'wasm').length, v.unchanged.filter(l => l.kind === 'wasm').length]);
    check('PERM-wasm-once-filter: the delta, the optional rows and Unchanged since never carry a line the builder made; the view field adds exactly one',
      j(filtered) === j([[1, 0], [0, 0]]), j(filtered));
    const nw = [inst, upd, optOnly, runtime, reachGain, quietGain].map(v => (v ? wls(v)[0]?.new === true : null));
    const byAsk = buildPromptView(req({ previous: { version: '1.0.0', granted: g() }, by: 'plugin' }), { ...ctx(), wasm: { reach: false, gained: true, source: null } });
    const freshGain = buildPromptView(req(), { ...ctx(), wasm: { reach: false, gained: true, source: null } });
    check('PERM-wasm-new: new on a staged update whose registered version lacks it, or had it with no way out while the staged one has one; not on an install, not when the registry had it with a way out, not at runtime, not on an ask by the plugin',
      j(nw) === j([false, true, false, false, true, true]) && quietGain !== undefined && wls(quietGain)[0]?.detail === BASE && wls(byAsk)[0]?.new === undefined && wls(freshGain)[0]?.new === undefined && upd !== undefined && wls(upd)[0]?.title === T,
      j({ nw, by: wls(byAsk)[0]?.new, fresh: wls(freshGain)[0]?.new }));
    const sentence = [inst, upd, optOnly, runtime, reachGain].map(v => (v ? wls(v)[0]?.detail : null));
    check('PERM-wasm-optional-network: the prompt reads the way out from the manifest with every optional item on: an optional server alone gives the sentence',
      j(sentence) === j([BASE + REACH, BASE + REACH, BASE + REACH, BASE, BASE + REACH]), j(sentence));
    check('PERM-wasm-reach-gain: a reviewed reach gain whose only other news is an optional server keeps Keep 1.0.0 (no optional-only ask)',
      reachGain !== undefined && reachGain.optionalOnly === undefined && reachGain.keepVersion === '1.0.0', j(reachGain && { opt: reachGain.optionalOnly, keep: reachGain.keepVersion }));
    // Order: reset first, the required rows, the line, the optional rows, the background row last.
    const ord = buildPromptView(req({ reset: true, background: true, previous: { version: '0.9.0', granted: g() }, optional: OPT,
      delta: g({ network: ['https://api.example.com', ...OPT.network], flags: flags({ hotkeys: true }) }), requested: g({ network: ['https://api.example.com', ...OPT.network], flags: flags({ hotkeys: true }) }) }),
    { ...ctx(), wasm: { reach: true, gained: true, source: null } }).lines.map(l => `${l.kind}${l.optional ? '?' : ''}`);
    check('PERM-wasm-order: reset, the required rows, the WebAssembly row, the optional rows, then background', j(ord) === j(['reset', 'network', 'hotkeys', 'wasm', 'network?', 'background']), j(ord));
    // Source: a private source by the Source row's name, a file copy and the Developer folder by fixed words; none for the official index,
    // a bundled plugin, a market copy whose index is not named, or an ask that names no source.
    reg.set('acme.ws', wm('acme.ws', {}));
    const src = (o: Partial<AskRequest>, inFolder = false): string | null => {
      folder = inFolder ? 'acme.ws' : '';
      const d = wls(view(req({ plugin: { id: 'acme.ws', name: 'WS', version: '1.0.0' }, ...o })))[0]?.detail ?? '?';
      folder = '';
      return d === BASE ? null : d.startsWith(`${BASE} It comes from `) ? d.slice(`${BASE} It comes from `.length, -', which EVE-Cyno does not review.'.length) : d;
    };
    const routes = [
      src({ source: 'market', sourceIndex: { kind: 'private', name: 'Vael Industries' } }), src({ source: 'market', sourceIndex: { kind: 'official' } }),
      src({ source: 'manual' }), src({ source: 'manual' }, true), src({ source: 'bundled' }), src({}), src({}, true), src({ source: 'market' }),
    ];
    check('PERM-wasm-private-source: Vael Industries (private), none (official), a file you installed, your Developer folder; none for bundled, no source, or a market copy with no index',
      j(routes) === j(['Vael Industries', null, 'a file you installed', 'your Developer folder', null, null, null, null]), j(routes));
    // A private source the user removed, and one the host cannot name (no install record here), as the registry's prompts get them (sourceview.ts sourceIndexOf).
    const recs = { get: (id: string) => (id === 'acme.ws' ? { source: 'src-1' } : undefined) } as never;
    const removed = sourceIndexOf('acme.ws', { records: recs, store: { get: () => undefined, bindingOf: () => 'removed' } as never });
    const unknown = sourceIndexOf('acme.gone', { records: recs });
    const gone = [src({ source: 'market', sourceIndex: removed }), src({ source: 'market', sourceIndex: unknown })];
    check('PERM-wasm-gone-source: a removed source reads a removed source, a source with no record an unknown source, both as not reviewed',
      j(gone) === j([REMOVED_SOURCE_TEXT, UNKNOWN_SOURCE_TEXT]) && j(gone) === j(['a removed source', 'an unknown source']), j([removed, unknown, gone]));
    reg.set('acme.wn', wm('acme.wn', { network: ['https://api.example.com'] }, '1.0.0', false));
    const none = [view(req({ plugin: { id: 'acme.wn', name: 'WN', version: '1.0.0' }, source: 'manual' })), view(req({ plugin: { id: 'acme.wn', name: 'WN', version: '1.0.0' }, staged: { ...reg.get('acme.wn')!, version: '1.1.0' }, previous: { version: '1.0.0', granted: g() } }))];
    check('PERM-wasm-absent: a manifest without `wasm` gives no line in a runtime ask or an update', none.every(v => wls(v).length === 0), j(none.map(v => v.lines.map(l => l.kind))));
    // The Marketplace page (hostui/market.ts linesOf): a listing carries no `wasm` field, so its lines never hold the line, whatever a listing object holds.
    const lv = { version: '1.0.0', released: '2026-11-01T00:00:00Z', changes: '', archive: { url: 'https://plugins.eve-cyno.dev/v1/archives/x.zip', sha256: 'a'.repeat(64), size: 1 },
      engines: '^1.30', permissions: { network: ['https://api.example.com'] }, wasm: true } as ListingVersion;
    const page = marketPageOf({ id: 'acme.ml', type: 'plugin', name: 'ML', author: 'A', firstParty: false, summary: '', description: '', categories: ['tools'], source: null, versions: [lv] } as Listing,
      { client: { checksOn: () => true } as never, installedVersion: () => null, builtIn: () => false });
    check('PERM-wasm-market-none: the Marketplace page lines of a listing hold no WebAssembly line', page.lines.some(l => l.kind === 'network') && !page.lines.some(l => l.kind === 'wasm'), j(page.lines.map(l => l.kind)));
    // The sites: every product permLines call names `wasm` (Home and the badge list from the manifest, the Marketplace and the prompt's builder false), and the
    // renderer draws the row with the sprite's layers icon and the design's hook.
    const srcOf = (...f: string[]): string => fs.readFileSync(path.join(__dirname, '..', ...f), 'utf8');
    const sites = [
      /background: m\.background === true, wasm: m\.wasm === true, providers: host\.services\.providersFor\(m\)/.test(srcOf('src', 'main.ts')),
      /background: m\.background === true, wasm: m\.wasm === true, providers: this\.d\.host\.services\.providersFor\(m\)/.test(srcOf('src', 'hostui', 'home.ts')),
      /background: false, wasm: false, providers, provides: false/.test(srcOf('src', 'hostui', 'market.ts')),
      /background: false, wasm: false, providers: req\.providers/.test(srcOf('src', 'prompts.ts')),
      /\bwasm: 'layers'/.test(srcOf('renderer-src', 'prompt.ts')) && /if \(l\.kind === 'wasm'\) r\.dataset\.kind = 'wasm';/.test(srcOf('renderer-src', 'prompt.ts')),
      /productPrompter\(prompts, \(\) => hostRef, id => devFolderRef\?\.isFolderPlugin\(id\) === true\)/.test(srcOf('src', 'main.ts')) && /\n  devFolderRef = devFolder;\n/.test(srcOf('src', 'main.ts')),
    ];
    check('PERM-wasm-sites: main.ts and home.ts pass the manifest\'s wasm, market.ts and the prompt builder false; the page has the layers icon and data-kind; main.ts gives the prompter the Developer folder',
      sites.every(Boolean), j(sites));
    // The product factory passes the Developer folder's verdict on to the view (main.ts makes its prompter only through it: PF-one-factory).
    const qf = new PromptQueue<PromptView>();
    const gotF: PromptView[] = [];
    qf.onCurrent(c => { if (c) { gotF.push(c.item); qf.answer(c.id, { decision: 'deny' }); } });
    qf.setVisible(true);
    const hostF = { registry: { manifestOf: (id: string) => (id === 'acme.wf' ? wm('acme.wf', {}) : undefined) }, isViewShown: () => false };
    await productPrompter(qf, () => hostF, id => id === 'acme.wf').ask(req({ plugin: { id: 'acme.wf', name: 'WF', version: '1.0.0' }, source: 'manual' }));
    await productPrompter(qf, () => hostF).ask(req({ plugin: { id: 'acme.wf', name: 'WF', version: '1.0.0' }, source: 'manual' }));
    const fd = gotF.map(v => wls(v)[0]?.detail ?? '');
    check('PERM-wasm-folder-factory: productPrompter passes fromFolder on (your Developer folder); without it the same manual copy reads a file you installed',
      j(fd) === j([BASE + FROM('your Developer folder'), BASE + FROM('a file you installed')]), j(fd));
  }

  // ---- the permissions window: one window for the batchable asks of a start-up ----------------
  // The batching API is not in prompts.ts yet: the queue is reached through local casts, so these cases FAIL at run time (a TypeError or a wrong value)
  // and never break the build; each case catches its own throw so one missing method does not hide the others.
  {
    type Ans = Awaited<ReturnType<PromptQueue<string>['enqueue']>>;
    type Bt = { id: string; items: string[]; ids: string[] };
    type BQ = Omit<PromptQueue<string>, 'enqueue'> & {
      enqueue(pluginId: string, item: string, id?: string, o?: { batchable?: boolean }): Promise<Ans>;
      setFormable(fn: () => boolean): void; currentBatch(): Bt | null; answerBatch(batchId: string, answers: ReadonlyMap<string, Ans>): boolean;
      onBatch(fn: (b: unknown) => void): void; recheck(): void;
    };
    // The gather `defer` is injected by the constructor's first argument (an option bag), run by hand: one `flush` is the end of the macrotask.
    const mk = () => {
      const pending: (() => void)[] = [];
      const q = new (PromptQueue as unknown as new (o: { defer: (fn: () => void) => void }) => BQ)({ defer: fn => { pending.push(fn); } });
      const flush = () => { for (const fn of pending.splice(0)) fn(); };
      const log = { cur: 0, change: 0, batch: [] as unknown[] };
      q.onCurrent(() => { log.cur++; }); q.onChange(() => { log.change++; });
      try { q.onBatch(b => { log.batch.push(b); }); } catch { /* the method is missing: the case that needs it fails */ }
      return { q, flush, log };
    };
    // item 'a' of plugin 'pa' has the prompt id 'ia'
    const put = (q: BQ, item: string, batchable = true): Promise<Ans> => {
      const pr = q.enqueue('p' + item, item, 'i' + item, batchable ? { batchable: true } : undefined);
      pr.catch(() => {});
      return pr;
    };
    const bcase = async (label: string, fn: () => Promise<boolean | string> | boolean | string): Promise<void> => {
      try { const r = await fn(); check(label, r === true, r === true ? '' : String(r)); } catch (e) { check(label, false, `threw ${(e as Error).message}`); }
    };
    const idsOf = (q: BQ): string => j(q.currentBatch()?.ids ?? null);

    await bcase('PB-forms-one-batch: two batchable entries become one window with a fresh b-id; nothing is current as a single', () => {
      const { q, flush, log } = mk();
      void put(q, 'a'); void put(q, 'b');
      const before = q.current() === null && q.currentBatch() === null; // the gather: nothing is taken while the macrotask runs
      flush();
      const b = q.currentBatch();
      return before && b !== null && /^b-/.test(b.id) && j(b.ids) === '["ia","ib"]' && j(b.items) === '["a","b"]' && q.current() === null
        && log.batch.filter(x => x !== null).length === 1 || j([before, b, q.current(), log.batch]);
    });
    await bcase('PB-single-stays-single: one batchable entry alone shows as today\'s single prompt', () => {
      const { q, flush } = mk();
      void put(q, 'a');
      flush();
      return (q.current()?.id === 'ia' && q.currentBatch() === null) || j([q.current(), q.currentBatch()]);
    });
    await bcase('PB-gather-one-macrotask: entries enqueued before the defer runs all join the same batch', () => {
      const { q, flush } = mk();
      void put(q, 'a'); void put(q, 'b'); void put(q, 'c');
      const none = q.current() === null && q.currentBatch() === null;
      flush();
      return (none && idsOf(q) === '["ia","ib","ic"]') || j([none, idsOf(q)]);
    });
    await bcase('PB-no-option-is-not-batchable: plain enqueues show one by one, before and after the defer', () => {
      const { q, flush } = mk();
      void put(q, 'a', false); void put(q, 'b', false);
      flush();
      const first = q.current()?.id;
      q.answer('ia', { decision: 'allow' });
      return (first === 'ia' && q.current()?.id === 'ib' && q.currentBatch() === null) || j([first, q.current(), q.currentBatch()]);
    });
    await bcase('PB-nonbatchable-head-first: a non-batchable head shows alone at once (even while gathering), then the batch forms', () => {
      const { q, flush } = mk();
      void put(q, 'n', false); void put(q, 'a'); void put(q, 'b');
      const head = q.current()?.id === 'in' && q.currentBatch() === null;
      flush();
      const still = q.current()?.id === 'in' && q.currentBatch() === null;
      q.answer('in', { decision: 'allow' });
      return (head && still && idsOf(q) === '["ia","ib"]' && q.current() === null) || j([head, still, idsOf(q), q.current()]);
    });
    await bcase('PB-nonbatchable-waits-behind-window: a non-batchable ask arriving under an open window waits, then shows alone', async () => {
      const { q, flush } = mk();
      void put(q, 'a'); void put(q, 'b'); flush();
      void put(q, 'n', false);
      const waits = q.current() === null && idsOf(q) === '["ia","ib"]';
      q.answerBatch(q.currentBatch()!.id, new Map([['ia', { decision: 'allow' }], ['ib', { decision: 'allow' }]]));
      return (waits && q.current()?.id === 'in' && q.currentBatch() === null) || j([waits, q.current(), q.currentBatch()]);
    });
    await bcase('PB-ask-while-open-waits: a batchable ask arriving under an open window does not join it', () => {
      const { q, flush } = mk();
      void put(q, 'a'); void put(q, 'b'); flush();
      const id0 = q.currentBatch()!.id;
      void put(q, 'c'); flush();
      const kept = q.currentBatch()!.id === id0 && idsOf(q) === '["ia","ib"]';
      q.answerBatch(id0, new Map([['ia', { decision: 'allow' }], ['ib', { decision: 'allow' }]]));
      return (kept && q.current()?.id === 'ic' && q.currentBatch() === null) || j([kept, q.current(), q.currentBatch()]);
    });
    await bcase('PB-removal-rearms: cancel of a member rejects it, gives the window a new id and keeps the rest in order', async () => {
      const { q, flush } = mk();
      void put(q, 'a'); const b = put(q, 'b'); void put(q, 'c'); flush();
      const id0 = q.currentBatch()!.id;
      q.cancel('pb');
      const rejected = await b.then(() => false, () => true);
      const nb = q.currentBatch();
      return (rejected && nb !== null && nb.id !== id0 && j(nb.ids) === '["ia","ic"]') || j([rejected, id0, nb]);
    });
    await bcase('PB-withdraw-rearms: withdraw of a member resolves it, gives the window a new id and keeps the rest', async () => {
      const { q, flush } = mk();
      const a = put(q, 'a'); void put(q, 'b'); void put(q, 'c'); flush();
      const id0 = q.currentBatch()!.id;
      q.withdraw('ia', { decision: 'deny' });
      const nb = q.currentBatch();
      return ((await a).decision === 'deny' && nb !== null && nb.id !== id0 && j(nb.ids) === '["ib","ic"]') || j([id0, nb]);
    });
    await bcase('PB-two-minus-one-single: a window left with one member shows that member as a single prompt', () => {
      const { q, flush } = mk();
      void put(q, 'a'); void put(q, 'b'); flush();
      q.cancel('pa');
      return (q.currentBatch() === null && q.current()?.id === 'ib') || j([q.currentBatch(), q.current()]);
    });
    await bcase('PB-dissolve-at-one: a window of two that loses one member closes and shows the other as a single prompt (onBatch hears null)', () => {
      const { q, flush, log } = mk();
      void put(q, 'a'); void put(q, 'b'); flush();
      q.cancel('pa');
      return (q.currentBatch() === null && q.current()?.id === 'ib' && log.batch[log.batch.length - 1] === null) || j([q.currentBatch(), q.current(), log.batch.length]);
    });
    await bcase('PB-dissolve-to-none: every member of a window removed in turn leaves nothing current or waiting', () => {
      const { q, flush, log } = mk();
      void put(q, 'a'); void put(q, 'b'); void put(q, 'c'); flush();
      q.cancel('pa'); q.cancel('pb'); q.cancel('pc');
      return (q.currentBatch() === null && q.current() === null && q.next() === null && log.batch[log.batch.length - 1] === null) || j([q.currentBatch(), q.current(), q.next()]);
    });
    await bcase('PB-replace-member-new-id: replace of a member swaps its item and gives the window a new id', () => {
      const { q, flush } = mk();
      void put(q, 'a'); void put(q, 'b'); flush();
      const id0 = q.currentBatch()!.id;
      q.replace('ib', 'b2');
      const nb = q.currentBatch();
      return (nb !== null && nb.id !== id0 && j(nb.items) === '["a","b2"]') || j([id0, nb]);
    });
    await bcase('PB-hidden-returns-members: a hidden window puts the members back in order; reopening forms a new id', () => {
      const { q, flush } = mk();
      void put(q, 'a'); void put(q, 'b'); flush(); void put(q, 'n', false);
      const id0 = q.currentBatch()!.id;
      q.setVisible(false);
      const back = q.currentBatch() === null && q.current() === null && q.next()?.id === 'ia';
      q.setVisible(true);
      const nb = q.currentBatch();
      return (back && nb !== null && nb.id !== id0 && /^b-/.test(nb.id) && j(nb.ids) === '["ia","ib"]' && q.current() === null) || j([back, id0, nb]);
    });
    await bcase('PB-held-returns-members: a hold (add-characters) does the same, release forms the window again', () => {
      const { q, flush } = mk();
      void put(q, 'a'); void put(q, 'b'); flush();
      q.hold('add-characters');
      const back = q.currentBatch() === null && q.next()?.id === 'ia';
      q.release('add-characters');
      return (back && idsOf(q) === '["ia","ib"]') || j([back, idsOf(q)]);
    });
    await bcase('PB-front-member-noop: front of a member neither moves nor re-ids the open window', () => {
      const { q, flush } = mk();
      void put(q, 'a'); void put(q, 'b'); flush();
      const id0 = q.currentBatch()!.id;
      // "a plugin already in the open batch is a no-op that answers true". Pinned: front() stays void; the true answer is has(),
      // which counts window members, so Settings > Privacy (`asked`) and plugin.review see the plugin as asked
      const r = (q.front as unknown as (p: string) => unknown).call(q, 'pb');
      return (r === undefined && q.has('pb') && q.currentBatch()?.id === id0 && idsOf(q) === '["ia","ib"]') || j([r, id0, q.currentBatch()]);
    });
    await bcase('PB-front-other-after-window: front of an entry outside the window makes it next after the window', () => {
      const { q, flush } = mk();
      void put(q, 'a'); void put(q, 'b'); flush();
      void put(q, 'n', false); void put(q, 'm', false);
      q.front('pm');
      const same = idsOf(q) === '["ia","ib"]' && q.current() === null;
      q.answerBatch(q.currentBatch()!.id, new Map([['ia', { decision: 'allow' }], ['ib', { decision: 'allow' }]]));
      return (same && q.current()?.id === 'im') || j([same, q.current()]);
    });
    await bcase('PB-place-window-once: the window is one place; answerBatch adds one to the served count', () => {
      const { q, flush } = mk();
      void put(q, 'a'); void put(q, 'b'); flush(); void put(q, 'n', false);
      const p1 = j(q.place());
      q.answerBatch(q.currentBatch()!.id, new Map([['ia', { decision: 'allow' }], ['ib', { decision: 'allow' }]]));
      const p2 = j(q.place());
      return (p1 === '{"n":1,"of":2}' && p2 === '{"n":2,"of":2}') || j([p1, p2]);
    });
    await bcase('PB-answerBatch-stale-id: an unknown id and the old id of a re-armed window are refused, resolve nothing and keep the live window', () => {
      const { q, flush } = mk();
      void put(q, 'a'); void put(q, 'b'); void put(q, 'c'); flush();
      const id0 = q.currentBatch()!.id;
      const all = new Map<string, Ans>([['ia', { decision: 'allow' }], ['ib', { decision: 'allow' }], ['ic', { decision: 'allow' }]]);
      const unknown = q.answerBatch('b-nope', all) === false;
      q.cancel('pa'); // two members stay, so a live window with a new id remains
      const live = q.currentBatch();
      const stale = q.answerBatch(id0, new Map([['ib', { decision: 'allow' }], ['ic', { decision: 'allow' }]])) === false;
      return (unknown && live !== null && live.id !== id0 && stale && q.currentBatch()?.id === live.id && idsOf(q) === '["ib","ic"]') || j([unknown, id0, live, stale]);
    });
    await bcase('PB-answerBatch-resolves-each: every member gets its own answer, the window closes, onBatch hears null', async () => {
      const { q, flush, log } = mk();
      const a = put(q, 'a'), b = put(q, 'b'); flush();
      const ok = q.answerBatch(q.currentBatch()!.id, new Map<string, Ans>([['ia', { decision: 'allow' }], ['ib', { decision: 'deny' }]]));
      const [ra, rb] = [await a, await b];
      return (ok && ra.decision === 'allow' && rb.decision === 'deny' && q.currentBatch() === null && q.current() === null && log.batch[log.batch.length - 1] === null)
        || j([ok, ra, rb, log.batch.length]);
    });
    // gather is a flag, never a hold on the prompt on screen
    await bcase('PB-gather-keeps-current (Q1): a batchable entry enqueued while a single prompt is current leaves it current, with no onCurrent call', () => {
      const { q, flush, log } = mk();
      void put(q, 'n', false);
      const calls = log.cur;
      void put(q, 'a');
      const kept = q.current()?.id === 'in' && log.cur === calls;
      flush();
      const kept2 = q.current()?.id === 'in' && log.cur === calls;
      q.answer('in', { decision: 'allow' });
      return (kept && kept2 && q.current()?.id === 'ia' && q.currentBatch() === null) || j([kept, kept2, q.current(), q.currentBatch()]);
    });
    // next() and has() under a batch
    await bcase('PB-next-has-under-batch (Q2): next() is the first member; has() counts members, applies `which`, and follows waiting for others', () => {
      const { q, flush } = mk();
      void put(q, 'a'); void put(q, 'b'); flush(); void put(q, 'n', false);
      const no = () => false;
      const r = [q.next()?.id, q.has('pa'), q.has('pa', no), q.has('pb'), q.has('pn'), q.has('pn', no), q.has('pz'), q.currentBatch()?.ids.length, q.current()];
      return j(r) === '["ia",true,false,true,true,false,false,2,null]' || j(r);
    });
    // forming in release()
    await bcase('PB-forms-in-release (Q3): under the onboarding hold nothing is current, release forms one window of three', () => {
      const { q, flush } = mk();
      q.hold('onboarding');
      void put(q, 'a'); void put(q, 'b'); void put(q, 'c'); flush();
      const none = q.current() === null && q.currentBatch() === null;
      q.release('onboarding');
      return (none && idsOf(q) === '["ia","ib","ic"]') || j([none, idsOf(q)]);
    });
    // formable() and recheck()
    await bcase('PB-formable-false-shows-singles (Q4): with formable() false two batchable entries show one by one', () => {
      const { q, flush } = mk();
      q.setFormable(() => false);
      void put(q, 'a'); void put(q, 'b'); flush();
      const first = q.current()?.id === 'ia' && q.currentBatch() === null;
      q.answer('ia', { decision: 'allow' });
      return (first && q.current()?.id === 'ib' && q.currentBatch() === null) || j([first, q.current(), q.currentBatch()]);
    });
    await bcase('PB-recheck-forms-nothing-under-single (Q4): formable() turning true forms nothing while a single prompt is current', () => {
      const f = { v: false };
      const { q, flush, log } = mk();
      q.setFormable(() => f.v);
      void put(q, 'a'); void put(q, 'b'); void put(q, 'c'); flush();
      const cur0 = log.cur;
      f.v = true;
      q.recheck();
      const single = q.current()?.id === 'ia' && q.currentBatch() === null && log.cur === cur0;
      q.answer('ia', { decision: 'allow' }); // the single is answered: the two left form the window now
      return (single && idsOf(q) === '["ib","ic"]' && q.current() === null) || j([single, q.current(), idsOf(q)]);
    });
    await bcase('PB-recheck-returns-members (Q4): formable() turning false under an open window returns the members in order', () => {
      const f = { v: true };
      const { q, flush } = mk();
      q.setFormable(() => f.v);
      void put(q, 'a'); void put(q, 'b'); void put(q, 'c'); flush();
      const formed = idsOf(q) === '["ia","ib","ic"]';
      f.v = false;
      q.recheck();
      const single = q.currentBatch() === null && q.current()?.id === 'ia';
      q.answer('ia', { decision: 'allow' });
      return (formed && single && q.current()?.id === 'ib') || j([formed, single, q.current()]);
    });
    await bcase('PB-recheck-unchanged-no-settle (Q4): recheck() with formable() unchanged since the last settle calls no listener and keeps the window id', () => {
      const { q, flush, log } = mk();
      q.setFormable(() => true);
      void put(q, 'a'); void put(q, 'b'); flush();
      const id0 = q.currentBatch()!.id;
      const [c0, ch0, b0] = [log.cur, log.change, log.batch.length];
      q.recheck(); q.recheck();
      return (q.currentBatch()?.id === id0 && log.cur === c0 && log.change === ch0 && log.batch.length === b0) || j([id0, q.currentBatch()?.id, log.cur - c0, log.change - ch0, log.batch.length - b0]);
    });
    await bcase('PB-formable-throws-is-false (review nit): a formable() that throws counts as false; the asks still show one by one, recheck() does not throw', () => {
      const f = { boom: false };
      const { q, flush } = mk();
      q.setFormable(() => { if (f.boom) throw new Error('boom'); return true; });
      void put(q, 'a'); void put(q, 'b'); flush();
      const formed = idsOf(q) === '["ia","ib"]';
      f.boom = true;
      let threw = false;
      try { q.recheck(); } catch { threw = true; }
      const single = !threw && q.currentBatch() === null && q.current()?.id === 'ia';
      const { q: q2, flush: flush2 } = mk();
      q2.setFormable(() => { throw new Error('boom'); });
      let threw2 = false;
      try { void put(q2, 'c'); void put(q2, 'd'); flush2(); } catch { threw2 = true; }
      const alone = !threw2 && q2.currentBatch() === null && q2.current()?.id === 'ic';
      return (formed && single && alone) || j([formed, threw, single, threw2, q2.current(), q2.currentBatch()]);
    });
    await bcase('PB-formable-default-true: without setFormable the window forms', () => {
      const { q, flush } = mk();
      void put(q, 'a'); void put(q, 'b'); flush();
      return idsOf(q) === '["ia","ib"]' || idsOf(q);
    });

    // The predicate, seen through UiPrompter: an ask carries `batch: true` (set by startAll only); a variant is batchable when the window forms with a plain
    // install next to it, and not batchable when that install stays a single prompt (the variant is then taken alone first or after).
    const formsWith = async (over: Partial<AskRequest> & Record<string, unknown>, viewShown = false, batch = true): Promise<boolean | string> => { // viewShown: the variant plugin's view is shown (a runtime ask), the baseline's is not
      const { q, flush } = mk();
      const ui = new UiPrompter({ queue: q as unknown as PromptQueue<PromptView>, view: r => buildPromptView(r, ctx((q as unknown as PromptQueue<PromptView>).reserve(), viewShown && r.plugin.id === 'acme.var')) });
      const ask = (id: string, o: Record<string, unknown>) => { void ui.ask({ ...req({ plugin: { id, name: id, version: '1.0.0' } }), ...(batch ? { batch: true } : {}), ...o } as AskRequest).catch(() => {}); };
      ask('acme.base', {}); ask('acme.var', over);
      flush();
      return q.currentBatch()?.ids.length === 2;
    };
    const upd = { previous: { version: '0.9.0', granted: g() } };
    await bcase('PB-batchable-install: an install ask with batch is batchable', async () => (await formsWith({})) === true);
    await bcase('PB-batchable-update: an update ask with batch is batchable', async () => (await formsWith(upd)) === true);
    await bcase('PB-batchable-update-denyRuns: a bundled update whose Deny keeps the plugin running (option e) stays batchable', async () =>
      (await formsWith({ ...upd, denyRevokes: ['network'] })) === true);
    await bcase('PB-not-batchable-without-hint: an ask without `batch` (reconsider, setEnabled, activate, lift) is never batched', async () =>
      (await formsWith({}, false, false)) === false);
    await bcase('PB-not-batchable-runtime: a runtime ask is never batched', async () => (await formsWith({}, true)) === false);
    await bcase('PB-not-batchable-reset-row: an ask with a reset row is never batched', async () => (await formsWith({ reset: true })) === false);
    await bcase('PB-not-batchable-resetWhen: an ask with resetWhen is never batched', async () => (await formsWith({ resetWhen: ['x'] })) === false);
    await bcase('PB-not-batchable-identity: an update that changes the plugin\'s identity is never batched', async () =>
      (await formsWith({ ...upd, identity: { manual: true } })) === false);
    await bcase('PB-not-batchable-by: an ask about optional items (`by`) is never batched', async () => (await formsWith({ by: 'user' })) === false);
    await bcase('PB-not-batchable-optionalOnly: an optional-only ask is never batched', async () => (await formsWith({ optionalOnly: true })) === false);
    await bcase('PB-not-batchable-channels: the channel picker (productChannelAsk, kind channels, no batchable option) is taken alone and never joins a window', async () => {
      const { q, flush } = mk();
      const qv = q as unknown as PromptQueue<PromptView>;
      const host = { registry: { manifestOf: (id: string) => mf(id, {}), sourceOf: () => undefined } };
      const ui = new UiPrompter({ queue: qv, view: r => buildPromptView(r, ctx(qv.reserve())) });
      void productChannelAsk(qv, () => host)('acme.ch', [], []).catch(() => {});
      for (const id of ['acme.b1', 'acme.b2']) void ui.ask({ ...req({ plugin: { id, name: id, version: '1.0.0' } }), batch: true } as AskRequest).catch(() => {});
      flush();
      const alone = (q.current()?.item as unknown as PromptView | undefined)?.kind === 'channels' && q.currentBatch() === null;
      q.answer(q.current()!.id, { decision: 'deny' });
      return (alone && q.currentBatch()?.ids.length === 2) || j([alone, q.currentBatch()]);
    });
    await bcase('PB-onBatch-once-per-change: onBatch hears the window once when it forms, once per re-arm, once when it closes, and nothing else', () => {
      const { q, flush, log } = mk();
      void put(q, 'a'); void put(q, 'b'); void put(q, 'c');
      const none = log.batch.length === 0; // gathering: nothing announced yet
      flush();
      const formed = log.batch.length === 1 && log.batch[0] !== null;
      q.recheck(); void put(q, 'n', false); q.front('pn'); // no change of the window
      const quiet = log.batch.length === 1;
      q.cancel('pa'); // re-armed: one more call, with the new window
      const rearmed = log.batch.length === 2 && log.batch[1] !== null && (log.batch[1] as Bt).id !== (log.batch[0] as Bt).id;
      q.answerBatch(q.currentBatch()!.id, new Map([['ib', { decision: 'allow' }], ['ic', { decision: 'allow' }]]));
      const closed = log.batch.length === 3 && log.batch[2] === null;
      return (none && formed && quiet && rearmed && closed) || j([none, formed, quiet, rearmed, closed, log.batch.length]);
    });
    await bcase('PB-not-batchable-staged: a staged install confirm is never batched', async () => (await formsWith({ staged: mf('acme.var', { hotkeys: true }) })) === false);
  }

  suite.end();
  process.exit();
}
void main();
