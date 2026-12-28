// The private-source part of --test=ui-market: the source line on each card, the Source
// filter, the verified label of the bar, the banner of a source that does not verify, Install off with the source's own reason, "Not reviewed", the id_taken card and page, the
// plugin page of a private source (the source tag, the facts slab with Code and Feedback, no Report on Discord), and the untrusted names. It runs on the same product as the rest of
// ui-market: the page is the real renderer; the host's `market.view`, `market.entry` and `market.install` answers are scripted (a private source's listings need a signed index
// of their own: that part is 3.7's GUI scenario). Screenshots of the frames land in tmp/ui-src-shots. Nothing here prints a name or an id of the user's.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { clickG, page, until } from './testmode-ui';
import type { ProductHandle } from './testmode-tray';
import type { MarketCard, MarketPage, MarketView, SourceStateView } from '../shared/hostui';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const J = JSON.stringify;

export async function marketSourcesChecks(c: { h: ProductHandle; check: (name: string, ok: boolean, extra?: string) => void; backToList: () => Promise<boolean> }): Promise<void> {
  const { h, check } = c;
  const q = <T>(js: string) => page<T>(h, js);
  const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
  const text1 = (sel: string) => q<string>(`document.querySelector(${J(sel)})?.textContent.trim() ?? ''`);
  const texts = (sel: string) => q<string[]>(`[...document.querySelectorAll(${J(sel)})].map(e => e.textContent.trim())`);
  const wait = (f: () => Promise<boolean>, ms = 5_000) => until(ms, f);
  const out = path.join(__dirname, '..', '..', 'tmp', 'ui-src-shots');
  fs.mkdirSync(out, { recursive: true });
  const shot = async (name: string): Promise<void> => {
    await sleep(350);
    const img = await h.mainWindow.hostView()!.webContents.capturePage();
    const s = img.getSize();
    fs.writeFileSync(path.join(out, `${name}-${s.width}x${s.height}.png`), img.toPNG());
  };
  const server = h.server as unknown as { handlers: Map<string, (p: unknown, ...rest: unknown[]) => unknown>; emit: (event: string, data: unknown, to?: unknown) => void };
  const realView = server.handlers.get('market.view')!;
  const realEntry = server.handlers.get('market.entry')!;
  const realInstall = server.handlers.get('market.install')!;
  const win = h.main()!;
  const was = win.getBounds();
  win.setBounds({ x: 40, y: 40, width: 1280, height: 900 });
  await sleep(500);

  // ---- the scripted view: two sources that verify, one that does not, one with a 40-character name and one with quote marks ----------------------------------
  const real = await Promise.resolve(realView({}, 'main', 0, { gesture: false })) as MarketView;
  const A = 'a1a1a1a1a1a1a1a1', B = 'b2b2b2b2b2b2b2b2', C = 'c3c3c3c3c3c3c3c3', D = 'd4d4d4d4d4d4d4d4', E = 'e5e5e5e5e5e5e5e5';
  const NAME40 = 'Northern Logistics and Industry Alliance';
  const QUOTED = 'Brask "Logistics"';
  const held = real.state.held ?? { generated: '2026-11-01T00:00:00Z', expires: '2027-01-01T00:00:00Z', verifiedAt: Date.now() - 3_600_000 };
  const ok = (id: string, name: string): SourceStateView => ({ id, name, state: { phase: 'ok', held, checkedAt: Date.now() - 60_000 }, gate: 'open' });
  const sources: SourceStateView[] = [ok(A, 'Vael Industries'), ok(B, 'Brask Logistics'), { id: C, name: 'Corvane Group', state: { phase: 'error', reason: 'verify_failed', held: null, checkedAt: Date.now() }, gate: 'verify_failed' }, ok(D, NAME40), ok(E, QUOTED)];
  const card = (id: string, name: string, author: string, src: SourceStateView, o: Partial<MarketCard> = {}): MarketCard => ({
    id, type: 'plugin', name, author, firstParty: false, summary: `${name} from ${src.name}.`, categories: ['tools'], version: '1.0.2', permSummary: '', builtIn: false, installed: null, update: null,
    revoked: false, permTags: ['1 character', '2 hosts'], sourceId: src.id, sourceName: src.name, ...o,
  });
  const watch = card('com.vael.watch', 'Market Watch', 'Vael Industries', sources[0]);
  const jf = card('com.brask.jf', 'JF Transport', 'Brask Logistics', sources[1], { installed: '0.8.1', permTags: ['3 characters', '4 scopes', '2 hosts'] });
  const moon = card('com.vael.moon', 'Moon Planner', 'Rennick Ward', sources[0], { idTaken: { by: 'Brask Logistics', origin: 'source' } });
  const bund = card('com.vael.bundled', 'Bundled Twin', 'Rennick Ward', sources[0], { idTaken: { by: null, origin: 'bundled' } });
  const hand = card('com.vael.hand', 'Hand Twin', 'Rennick Ward', sources[0], { idTaken: { by: null, origin: 'manual' } });
  const corp = card('com.corvane.wallet', 'Corp Wallet Digest', 'Ostrel Works', sources[2], { permTags: ['2 characters', '2 scopes'] });
  const long = card('com.north.delve', 'Delve Atlas', 'Northern Logistics', sources[3]);
  const quoted = card('com.brask.quoted', 'Quoted Tool', 'Brask', sources[4]);
  const revoked = card('com.brask.hauler', 'Fast Hauler', 'Brask Logistics', sources[1], { revoked: true });
  const scripted = (withSources: boolean): MarketView => ({
    ...real, ...(withSources ? { cards: [...real.cards, watch, jf, moon, bund, hand, corp, long, quoted, revoked], sources } : { sources: [] }),
  });
  const entryOf = (cd: MarketCard): MarketPage => ({
    ...cd, description: `${cd.name}. Price alerts and margin tracking for the group.`, source: 'https://github.com/vael-industries/market-watch', released: '2026-10-08', changes: '', shots: [], shotsOff: false,
    lines: [{ kind: 'characters', title: 'See your characters', detail: 'Names and which ones are online. You choose which.', mono: [] }] as MarketPage['lines'],
    ...(cd.revoked ? { revokedReason: 'It asked for scopes it did not use.', revokedDate: '2026-10-12' } : {}),
  });
  let view: MarketView = scripted(true);
  let installAnswer: unknown = undefined;
  let haulerPage: Partial<MarketPage> = {}; // page fields the installed-and-revoked checks add to Fast Hauler
  server.handlers.set('market.view', () => view);
  server.handlers.set('market.entry', (p: unknown, ...rest: unknown[]) => {
    const o = (p ?? {}) as { id?: string; sourceId?: string };
    const cd = view.cards.find(x => x.id === o.id && x.sourceId === o.sourceId);
    return cd ? { ...entryOf(cd), ...(cd.id === 'com.brask.hauler' ? haulerPage : {}) } : realEntry(p, ...rest);
  });
  server.handlers.set('market.install', (p: unknown, ...rest: unknown[]) => (installAnswer !== undefined ? installAnswer : realInstall(p, ...rest)));
  const push = (v: MarketView): void => { view = v; server.emit('market.changed', v, 'main'); };

  const listReady = (): Promise<boolean> => c.backToList().then(() => true, () => false);
  if (await exists('.pg')) await listReady();
  push(scripted(true));
  const cardJs = (name: string) => `[...document.querySelectorAll('.main .tscroll .pc')].find(c => c.querySelector('.pn').textContent.trim() === ${J(name)})`;
  const cardTxt = (name: string, sel: string) => q<string>(`${cardJs(name)}?.querySelector(${J(sel)})?.textContent.trim() ?? ''`);
  const cardTxts = (name: string, sel: string) => q<string[]>(`[...(${cardJs(name)}?.querySelectorAll(${J(sel)}) ?? [])].map(e => e.textContent.trim())`);
  const names = () => texts('.main .tscroll .pc .pn');
  const pick = (label: string) => q<boolean>(`(() => { const e = [...document.querySelectorAll('.cats:has(> .lbl) .cat')].find(x => x.textContent.trim() === ${J(label)}); if (!e) return false; e.click(); return true; })()`);

  check('UI-src-card-source-line', await wait(async () => (await cardTxts('Market Watch', '.by'))[1] === 'Source: Vael Industries')
    && (await cardTxts('Market Alpha', '.by'))[1] === 'Source: EVE-Cyno Marketplace' && (await q<boolean>(`(() => { const c = ${cardJs('Market Watch')}; return c.querySelectorAll('.by')[1].querySelector('span').title === 'Vael Industries'; })()`)),
  J(await cardTxts('Market Watch', '.by')));
  check('UI-src-card-notreviewed', (await cardTxts('Market Watch', '.ft .tag')).includes('Not reviewed') && (await cardTxt('Market Watch', '.ft .asof')) === 'signed by source'
    && (await cardTxt('Market Alpha', '.ft .asof')) === 'signed' && !(await cardTxts('Market Alpha', '.ft .tag')).includes('Not reviewed'), J(await cardTxts('Market Watch', '.ft *')));
  check('UI-src-bar-label', (await text1('.mp-bar .lbl')) === 'EVE-Cyno Marketplace' && !(await exists('.mp-bar > .note2')), await text1('.mp-bar'));
  check('UI-src-filter-row', J(await texts('.cats:has(> .lbl) .cat')).length > 0 && (await q<boolean>(`(() => { const r = document.querySelector('.cats:has(> .lbl)'); return r.style.alignItems === 'center' && r.querySelector('.lbl').textContent === 'Source' && r.nextElementSibling.classList.contains('cats'); })()`))
    && J(await texts('.cats:has(> .lbl) .cat')) === J(['All sources', 'EVE-Cyno Marketplace', 'Vael Industries', 'Brask Logistics', 'Corvane Group', NAME40, QUOTED]), J(await texts('.cats .cat')));
  check('UI-src-filter-long-name', await q<boolean>(`(() => { const s = [...document.querySelectorAll('.cats .cat')].find(x => x.textContent === ${J(NAME40)}).querySelector('span'); const cs = getComputedStyle(s); return s.title === ${J(NAME40)} && cs.textOverflow === 'ellipsis' && s.scrollWidth > s.clientWidth; })()`));
  await shot('s5-list');
  // the filter: one source's cards only; the official chip; All sources
  // Vael lists four: Bundled Twin and Hand Twin (the id-taken-origin fixtures) are Vael listings too
  check('UI-src-filter-pick', await pick('Vael Industries') && await wait(async () => J(await names()) === J(['Market Watch', 'Moon Planner', 'Bundled Twin', 'Hand Twin'])) && (await text1('.cats:has(> .lbl) .cat.on')) === 'Vael Industries', J(await names()));
  check('UI-src-filter-official', await pick('EVE-Cyno Marketplace') && await wait(async () => !(await names()).includes('Market Watch') && (await names()).includes('Market Alpha')), J(await names()));
  check('UI-src-filter-all', await pick('All sources') && await wait(async () => (await names()).includes('Market Watch') && (await names()).includes('Market Alpha')));
  // On the list: one revoked private listing is a banner that names the source, never "disabled where it was installed"
  push({ ...scripted(true), cards: scripted(true).cards.filter(x => !x.revoked || x.id === revoked.id) }); // the other revoked listing of the index would make it the counted banner
  check('UI-src-banner-revoked-by', await wait(async () => J(await texts('.main .banner b')).includes(J('Fast Hauler was revoked by “Brask Logistics”.')))
    && J(await texts('.main .banner div > span')).includes(J('It cannot be installed and is turned off. Reason: It asked for scopes it did not use.')), J(await texts('.main .banner')));
  push(scripted(true));
  // Corvane's list does not verify: its own plain red banner, Install off with the reason as the title, "not verified"
  check('UI-src-banner-unverified', J(await texts('.main > .mo-page > .banner b')).includes(J('“Corvane Group”: plugin list not verified.')) && (await exists('.main > .mo-page > .banner .btn')), J(await texts('.main > .mo-page > .banner')));
  check('UI-src-install-off', await q<boolean>(`(() => { const b = ${cardJs('Corp Wallet Digest')}.querySelector('.ft .btn'); return b.classList.contains('dis') && b.getAttribute('aria-disabled') === 'true'; })()`)
    && (await q<string>(`${cardJs('Corp Wallet Digest')}.querySelector('.ft .btn').title`)) === 'Plugin list not verified. Installing is off until “Corvane Group” verifies again.'
    && (await cardTxt('Corp Wallet Digest', '.ft .asof')) === 'not verified' && !(await q<boolean>(`${cardJs('Market Watch')}.querySelector('.ft .btn').classList.contains('dis')`)));
  // id_taken: the card says whose copy is installed and offers nothing
  check('UI-src-id-taken-card', (await cardTxts('Moon Planner', '.ft .tag'))[0] === 'Installed from Brask Logistics' && (await cardTxt('Moon Planner', '.ft .asof')) === 'cannot install' && !(await q<boolean>(`!!${cardJs('Moon Planner')}.querySelector('.ft .btn')`)));
  check('UI-src-id-taken-origin-card', (await cardTxts('Bundled Twin', '.ft .tag'))[0] === 'Built in the app' && (await cardTxts('Hand Twin', '.ft .tag'))[0] === 'Installed by hand', J([await cardTxts('Bundled Twin', '.ft .tag'), await cardTxts('Hand Twin', '.ft .tag')]));
  check('UI-src-revoked-by', (await cardTxt('Fast Hauler', '.ft .tag')) === 'Revoked by Brask Logistics' && (await q<boolean>(`${cardJs('Fast Hauler')}.classList.contains('rev')`)), await cardTxt('Fast Hauler', '.ft .tag'));
  // untrusted names: the quote marks inside a sentence become closing quotes, as typed in a chip; text only
  check('UI-src-names-as-typed', (await cardTxts('Quoted Tool', '.by'))[1] === `Source: ${QUOTED}` && !(await q<boolean>(`!!document.querySelector('.main .tscroll b, .main .tscroll i, .main .tscroll script')`)));
  await shot('s5-list-names');

  // ---- the plugin page of a private source -----------------------------------------------------------------------------------------------------------------
  const open = async (name: string): Promise<boolean> => { await q<boolean>(`(() => { ${cardJs(name)}.click(); return true; })()`); return wait(async () => (await exists('.pg h1')) && (await text1('.pg h1')) === name); };
  check('UI-src-page-open', await open('Market Watch') && (await q<string>(`document.querySelector('.main').dataset.route`)) === `market:${A}/com.vael.watch`, await q<string>(`document.querySelector('.main').dataset.route ?? ''`));
  check('UI-src-page-tags', J(await texts('.pg > div:first-child > div > .tag')) === J(['Source: Vael Industries', 'Not reviewed']) && (await q<boolean>(`document.querySelector('.pg .tag.warn')?.textContent === 'Not reviewed'`)), J(await texts('.pg .tag')));
  check('UI-src-page-notreviewed-line', (await text1('.pg > div:last-child .sum.bad')) === 'Not reviewedEVE-Cyno does not review plugins from this source. Ask its operators, not EVE-Cyno, about this plugin.'
    && (await q<boolean>(`(() => { const s = document.querySelector('.pg > div:last-child .slab:first-child'); return !!s.querySelector('.btn.lg.p') && s.lastElementChild.classList.contains('sum'); })()`)));
  const facts = '.pg > div:last-child .slab:last-child .hr';
  check('UI-src-page-facts', J(await texts(`${facts} .lbl`)) === J(['Source', 'Code', 'Signed', 'Feedback']) && J(await texts(`${facts} .num`)) === J(['Vael Industries', 'github.com/vael-industries/market-watch', 'by the key pinned for this source', 'Ask the operators of this source']), J(await texts(`${facts} .num`)));
  check('UI-src-page-no-discord', !(await texts('.pg .btn')).some(t => t.includes('Report on Discord')) && !(await text1('.pg')).includes('Discord'), (await texts('.pg .btn')).join('|'));
  await shot('s5-page-private');
  // Install on the page names the source; the host answers a failure: Retry and the line for the source's operators, no Discord button
  installAnswer = { id: 'com.vael.watch', phase: 'failed', error: 'hash_mismatch' };
  check('UI-src-page-install-failed', await clickG(h, '.pg > div:last-child .slab:first-child .btn.lg.p') && await wait(async () => (await exists('.pg .inst .err'))), await text1('.pg > div:last-child'));
  check('UI-src-page-failure-box', (await text1('.pg .inst .err span')) === 'Install failed: the download does not match the signed list.' && J(await texts('.pg .inst-b .btn')) === J(['Retry'])
    && (await text1('.pg .inst .note2')) === 'Ask the operators of “Vael Industries” about this plugin. EVE-Cyno\'s Discord does not moderate private sources.', await text1('.pg .inst'));
  await shot('s5-page-failure');
  installAnswer = undefined;
  // the long name on a page: cut with an ellipsis, in full as the title
  check('UI-src-page-back', await listReady());
  check('UI-src-page-long-name', await open('Delve Atlas') && await q<boolean>(`(() => { const t = document.querySelector('.pg .tag > span'); return t.title === ${J(NAME40)} && t.textContent === ${J(NAME40)} && getComputedStyle(t).textOverflow === 'ellipsis'; })()`));
  check('UI-src-page-back-2', await listReady());
  // a private source's revocation on the page is the design's banner, naming the source (never the official line "was revoked on <date>")
  check('UI-src-page-revoked-by', await open('Fast Hauler') && (await text1('.pg .banner b')) === 'Fast Hauler was revoked by “Brask Logistics”.'
    && (await text1('.pg .banner b + span')) === 'It cannot be installed and is turned off. Reason: It asked for scopes it did not use. Only plugins from that source can be revoked by it.' && !(await exists('.pg .revp')), await text1('.pg .banner'));
  await shot('s5d-page-revoked');
  check('UI-src-page-revoked-back', await listReady());
  // an installed revoked private plugin: the side box names the source, not the marketplace (with and without a listed fix)
  const haulerOn = { ...revoked, installed: '0.9.0' };
  push({ ...scripted(true), cards: scripted(true).cards.map(x => (x.id === revoked.id ? haulerOn : x)) });
  check('UI-src-page-revoked-box', await open('Fast Hauler') && (await text1('.pg .inst .inst-r')) === 'Revoked by Brask Logistics', await text1('.pg .inst'));
  check('UI-src-page-revoked-box-back', await listReady());
  haulerPage = { update: '1.0.2' };
  push({ ...scripted(true), cards: scripted(true).cards.map(x => (x.id === revoked.id ? { ...haulerOn, update: '1.0.2' } : x)) });
  check('UI-src-page-revoked-fix-box', await open('Fast Hauler') && (await text1('.pg .inst .inst-r')) === 'Installed 0.9.0 \u00b7 revoked by Brask Logistics', await text1('.pg .inst'));
  check('UI-src-page-revoked-fix-back', await listReady());
  haulerPage = {};
  push(scripted(true));
  // id_taken page: Install is off and the note says whose copy it is. Install off is `btn lg dis`, never `btn lg p dis`
  // (seen 2026-11-20: `.btn.dis` keeps `.btn.p`'s ice fill under dimmed text, so the label was unreadable)
  check('UI-src-page-id-taken', await open('Moon Planner') && (await exists('.pg .btn.lg.dis')) && !(await exists('.pg .btn.lg.p'))
    && (await text1('.pg .note2')) === 'Installed from “Brask Logistics”. Uninstall that copy first, or update it from its own source.' && (await exists('.pg .sum.bad')), await text1('.pg .note2'));
  await shot('s5-page-id-taken');
  check('UI-src-page-back-3', await listReady());
  check('UI-src-page-id-taken-origin', await open('Bundled Twin') && (await text1('.pg .note2')) === 'This plugin comes with the app, so this listing is not offered.', await text1('.pg .note2'));
  check('UI-src-page-back-3b', await listReady());
  check('UI-src-page-id-taken-manual', await open('Hand Twin') && (await text1('.pg .note2')) === 'A copy you added by hand is installed. Remove it first to install this one.', await text1('.pg .note2'));
  check('UI-src-page-back-3c', await listReady());
  // the official page keeps Source, Code, Signed and Feedback on Discord once a source is added
  check('UI-src-page-official', await open('Market Alpha') && J(await texts(`${facts} .lbl`)) === J(['Source', 'Code', 'Signed', 'Feedback']) && (await texts(`${facts} .num`))[0] === 'EVE-Cyno Marketplace'
    && (await texts(`${facts} .num`))[3] === 'Discord #plugins' && !(await exists('.pg .sum.bad')) && !(await exists('.pg > div:first-child > div > .tag.warn')), J(await texts(`${facts} .num`)));
  check('UI-src-page-back-4', await listReady());

  // ---- narrow: two columns, the filter row wraps ---------------------------------------------------------------------------------------------------------------
  win.setBounds({ x: 40, y: 40, width: 960, height: 1100 });
  check('UI-src-narrow', await wait(async () => (await exists('.main .tscroll .tiles.g2'))) && (await cardTxts('Market Watch', '.by'))[1] === 'Source: Vael Industries', await q<string>(`document.querySelector('.win').dataset.mode ?? ''`));
  await shot('s5-list-narrow');

  // ---- without private sources the page is the one the earlier design draws -----------------------------------------------------------------------------------------------
  win.setBounds({ x: 40, y: 40, width: 1280, height: 900 });
  push(scripted(false));
  const none = async () => ({ lbl: await exists('.mp-bar .lbl'), note: await exists('.mp-bar > .note2'), by: (await cardTxts('Market Alpha', '.by')).length, all: J(await texts('.main > .cats .cat')).indexOf('All sources') < 0, banner: await q<boolean>(`[...document.querySelectorAll('.main > .mo-page > .banner')].some(b => /plugin list not verified/.test(b.textContent))`) });
  check('UI-src-none-unchanged', await wait(async () => { const x = await none(); return !x.lbl && x.note && x.by === 1 && x.all && !x.banner; }), J(await none()));

  // ---- back to the product's own answers ---------------------------------------------------------------------------------------------------------------------------------------------
  server.handlers.set('market.view', realView);
  server.handlers.set('market.entry', realEntry);
  server.handlers.set('market.install', realInstall);
  const back = await Promise.resolve(realView({}, 'main', 0, { gesture: false })) as MarketView;
  server.emit('market.changed', back, 'main');
  win.setBounds(was);
  await sleep(400);
}
