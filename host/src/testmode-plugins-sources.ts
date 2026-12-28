// The Plugin sources part of --test=ui-plugins: the slab in Settings > Plugins, the row menu, the Add,
// Change key and Remove dialogs, the source line and the two off states on the plugin rows, and the untrusted names and addresses. It runs on the same product as the
// rest of ui-plugins: the sources are made through the host's own SourcePlugins (no network is needed to keep one), the page is the real renderer, and a few plugin
// rows are scripted (the install records of a private source's plugins need a signed index; that part is 3.7's GUI scenario). Every refusal line a dialog shows
// is compared with the line the host answers to the same call: the page builds none. Screenshots of the frames land in tmp/ui-src-shots. Nothing here prints a name or an id.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { click, clickArmedG, clickG, page, until } from './testmode-ui';
import type { ProductHandle } from './testmode-tray';
import type { PluginRow, SourceCheckResult, SourcesView } from '../shared/hostui';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const J = JSON.stringify;

/** A throwaway minisign public key line made in the run. */
const keyLine = (): string => {
  const { publicKey } = crypto.generateKeyPairSync('ed25519');
  return Buffer.concat([Buffer.from('Ed', 'latin1'), crypto.randomBytes(8), Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url')]).toString('base64');
};

type SourceRowSeen = { name: string; nameTitle: string; host: string; hostTitle: string; clipped: boolean; ellipsis: string; key: string; state: string; more: boolean };

export async function sourcesChecks(c: { h: ProductHandle; check: (name: string, ok: boolean, extra?: string) => void }): Promise<void> {
  const { h, check } = c;
  const q = <T>(js: string) => page<T>(h, js);
  const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
  const text1 = (sel: string) => q<string>(`document.querySelector(${J(sel)})?.textContent.trim() ?? ''`);
  const texts = (sel: string) => q<string[]>(`[...document.querySelectorAll(${J(sel)})].map(e => e.textContent.trim())`);
  const wait = (f: () => Promise<boolean>, ms = 5_000) => until(ms, f);
  const call = <T>(m: string, p: unknown = {}) => q<T>(`window.evecyno.call(${J(m)}, ${J(p)})`);
  const out = path.join(__dirname, '..', '..', 'tmp', 'ui-src-shots');
  fs.mkdirSync(out, { recursive: true });
  const shot = async (name: string): Promise<void> => {
    await sleep(350); // the dialog's opening motion
    const img = await h.mainWindow.hostView()!.webContents.capturePage();
    const s = img.getSize();
    fs.writeFileSync(path.join(out, `${name}-${s.width}x${s.height}.png`), img.toPNG());
  };
  const setInput = (sel: string, nth: number, v: string) => q<boolean>(`(() => { const i = document.querySelectorAll(${J(sel)})[${nth}]; if (!i) return false; i.value = ${J(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const dlg = '.scrim .dlg';
  const tbl = '#plugin-sources .tbl';
  const seen = () => q<SourceRowSeen[]>(`(() => { const t = document.querySelector(${J(tbl)}); if (!t) return []; const cs = [...t.children].slice(10); const out = []; for (let i = 0; i < cs.length; i += 5) { const [n, hc, k, s, a] = cs.slice(i, i + 5); const hs = hc.querySelector('span'); out.push({ name: n.textContent.trim(), nameTitle: n.querySelector('span[title]')?.title ?? '', host: hs?.textContent ?? '', hostTitle: hs?.title ?? '', clipped: hs ? hs.scrollWidth - hs.clientWidth > 1 : false, ellipsis: hs ? getComputedStyle(hs).textOverflow : '', key: k.textContent.trim(), state: s.textContent.trim(), more: !!a.querySelector('.ib[title="More"]') }); } return out; })()`);
  const remount = async (): Promise<boolean> => {
    await q('document.querySelector(\'.snav .si[data-page="appearance"]\')?.click()');
    await sleep(150);
    return (await clickG(h, '.snav .si[data-page="plugins"]')) && await wait(() => exists('#plugin-sources .tbl'));
  };
  const onPage = async (): Promise<boolean> => (await exists('#plugin-sources .tbl')) || await remount();
  const addBtn = '#plugin-sources > div > .btn';
  const openAdd = async (): Promise<boolean> => (await clickG(h, addBtn)) && await wait(() => exists(`${dlg} input[data-repo-only]`));
  const closeDlg = async (): Promise<boolean> => (await clickG(h, `${dlg} .dlg-f .btn`)) && await wait(async () => !(await exists(dlg)));
  const menuOf = async (name: string): Promise<boolean> => (await q<boolean>(`(() => { const t = document.querySelector(${J(tbl)}); const cs = [...t.children].slice(10); for (let i = 0; i < cs.length; i += 5) if (cs[i].textContent.trim() === ${J(name)}) { cs[i + 4].querySelector('.ib[title="More"]').click(); return true; } return false; })()`)) && await wait(() => exists('.menu .mi'));
  const menuAct = async (label: string): Promise<boolean> => q<boolean>(`(() => { const m = [...document.querySelectorAll('.menu .mi')].find(x => x.textContent.trim() === ${J(label)}); if (!m) return false; m.click(); return true; })()`);

  const clearSources = (): void => { for (const x of h.sourceStore.list()) h.sourcePlugins.remove(x.id); }; // the profile is kept between runs: no source of an earlier one
  clearSources();
  check('UI-src-slab-on-page', await onPage() && (await text1('#plugin-sources h4')) === 'Plugin sources' && (await text1(`${tbl} .th2`)) === 'Source');
  const view0 = await call<SourcesView>('market.sources.list');
  const s0 = await seen();
  check('UI-src-slab-empty', s0.length === 0 && (await text1('#plugin-sources > div > .num')) === `0 of ${view0.limit} private sources`
    && (await text1('#plugin-sources > .note span')).startsWith('No private sources yet.') && (await text1(`${tbl} > div:nth-child(6)`)) === 'EVE-Cyno Marketplace'
    && (await exists(`${addBtn}.g`)) && !(await exists(`${addBtn}.dis`)), J([s0.length, view0.limit]));
  check('UI-src-slab-order', await q<boolean>(`(() => { const s = document.querySelector('#plugin-sources'); const t = document.querySelector('.spage .tbl > div[data-plugin]')?.closest('.slab'); const d = document.querySelector('[data-state^="pg-dev-slab"]'); return !!s && !!t && !!d && t.compareDocumentPosition(s) === Node.DOCUMENT_POSITION_FOLLOWING && s.compareDocumentPosition(d) === Node.DOCUMENT_POSITION_FOLLOWING && s.closest('.main') !== null && s.parentElement?.parentElement?.classList.contains('main') !== true; })()`));
  await shot('s1-empty');

  // ---- sources through the host's own SourcePlugins (no list is fetched to keep one) -----------------------------------------------------------------------
  const LONG = `https://plugins.long-address.example/${'archive-of-the-delve-group/'.repeat(8)}index.json`;
  const NAME40 = 'Northern Logistics and Industry Alliance';
  const QUOTED = 'Corvane "Group"';
  const mk = (name: string, indexUrl: string) => {
    try { return h.sourcePlugins.add({ name, indexUrl, keys: [keyLine()] }).source; } catch (e) { throw new Error(`source ${name}: ${J((e as { refusals?: unknown }).refusals ?? String(e))}`); }
  };
  const brask = mk('Brask Logistics', 'https://plugins.brask.example/eve-cyno/index.json');
  mk(NAME40, 'https://plugins.northern.example/delve/index.json');
  const quoted = mk(QUOTED, 'https://plugins.quoted.example/index.json');
  mk('Long Address Group', LONG);
  check('UI-src-slab-rows', await remount() && await wait(async () => (await seen()).length === 4) && (await text1('#plugin-sources > div > .num')) === `4 of ${view0.limit} private sources`, J((await seen()).map(r => r.name)));
  const rows = await seen();
  const b = rows.find(r => r.name === 'Brask Logistics');
  check('UI-src-row-fields', b !== undefined && b.host === 'plugins.brask.example/eve-cyno' && /^[0-9A-F]{16}$/.test(b.key) && b.more && b.state !== '', J(b));
  check('UI-src-privacy-note-hours', (await text1('#plugin-sources > .note span')) === `EVE-Cyno does not review plugins from private sources. A source sees your IP address, when the app checks it automatically (at start, then every ${view0.everyHours} hours) and when you check by hand, and which plugin archives you download.`, await text1('#plugin-sources > .note span'));
  const longRow = rows.find(r => r.name === 'Long Address Group');
  const braskRow = rows.find(r => r.name === 'Brask Logistics');
  // UI-src-address-ellipsis: an address longer than its cell is cut with an ellipsis and its title holds the full address; every address carries its full address in its title (the cell is about 190 px wide, so a mid-length one may be cut too)
  check('UI-src-address-ellipsis', longRow !== undefined && longRow.clipped && longRow.ellipsis === 'ellipsis' && longRow.hostTitle === LONG && longRow.host.length < LONG.length
    && braskRow !== undefined && braskRow.hostTitle === 'https://plugins.brask.example/eve-cyno/index.json', J([longRow?.clipped, longRow?.ellipsis, longRow?.hostTitle.length, braskRow?.clipped]));
  const long40 = rows.find(r => r.name === NAME40);
  const qd = rows.find(r => r.name === QUOTED);
  check('UI-src-names-as-typed', long40 !== undefined && long40.nameTitle === NAME40 && qd !== undefined && qd.nameTitle === QUOTED && qd.name === QUOTED && (await q<boolean>(`!document.querySelector(${J(tbl)}).querySelector('b, i, script')`)));
  await shot('s1-rows');

  // ---- the row menu ------------------------------------------------------------------------------------------------------------------------------------
  check('UI-src-menu', await menuOf('Brask Logistics') && JSON.stringify(await texts('.menu .mi')) === J(['Check now', 'Change key', 'Remove source']) && (await text1('.menu .mh')) === 'Brask Logistics'
    && (await exists('.menu .mi.dg')) && (await exists(`${tbl} .ib.on[title="More"]`)));
  await shot('s1-menu');
  await q('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
  await q('document.querySelector(".menu")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
  await sleep(100);
  if (await exists('.menu')) await clickG(h, '.snav .si.on'); // a click outside closes it

  // ---- Add source: every refusal is the host's line -----------------------------------------------------------------------------------------------------
  check('UI-src-add-open', await onPage() && await openAdd() && (await text1(`${dlg} .dlg-h`)).startsWith('Add a plugin source') && (await text1(`${dlg} .lead`)).startsWith('A source is a group')
    && (await exists(`${dlg} .dlg-f .btn.g.dis`)) && (await text1(`${dlg} .dlg-f .btn.g`)) === 'Check the source'
    && (await texts(`${dlg} .note span`)).some(t => t.includes(`every ${view0.everyHours} hours`) && t.includes('User-Agent'))
    && (await q<string>(`document.querySelector(${J(dlg)}).style.width`)) === '600px'); // the design draws the Add dialog 600 px wide
  await shot('s2-add-empty');
  check('UI-src-add-armed', await setInput(`${dlg} input`, 0, 'Test') && await setInput(`${dlg} input`, 1, 'https://plugins.test.example/index.json') && await setInput(`${dlg} input`, 2, keyLine()) && await wait(async () => !(await exists(`${dlg} .dlg-f .btn.g.dis`))));
  const bad = { name: 'EVE-Cyno Marketplace', indexUrl: 'http://192.168.1.20/plugins/index.json', keys: ['RWTW2t1dSxS60R6N3/e7/o7USYEBiSZTj7x9'] };
  const hostSays = await call<SourceCheckResult>('market.sources.check', bad);
  const wanted = 'refusals' in hostSays ? hostSays.refusals.map(r => r.text).sort() : [];
  check('UI-src-add-refusals', wanted.length === 3 && await setInput(`${dlg} input`, 0, bad.name) && await setInput(`${dlg} input`, 1, bad.indexUrl) && await setInput(`${dlg} input`, 2, bad.keys[0])
    && await clickG(h, `${dlg} .dlg-f .btn.g`) && await wait(async () => (await texts(`${dlg} .err`)).length === 3)
    && J((await texts(`${dlg} .err`)).sort()) === J(wanted) && (await texts(`${dlg} .fld.bad`)).length === 3 && (await exists(`${dlg} .dlg-f .btn.g.dis`)) && !(await exists(`${dlg} .lead`)), J(await texts(`${dlg} .err`)));
  check('UI-src-add-values-kept', (await q<string[]>(`[...document.querySelectorAll(${J(dlg + ' input')})].map(i => i.value)`)).join('|') === [bad.name, bad.indexUrl, bad.keys[0]].join('|'));
  await shot('s2-add-refused');
  check('UI-src-add-edit-clears', await setInput(`${dlg} input`, 0, 'Brask Logistics Two') && await wait(async () => (await texts(`${dlg} .err`)).length === 2) && (await texts(`${dlg} .fld.bad`)).length === 2);
  check('UI-src-add-cancel', await closeDlg() && (await seen()).length === 4 && h.sourceStore.list().length === 4);

  // ---- Change key ---------------------------------------------------------------------------------------------------------------------------------
  check('UI-src-key-open', await menuOf('Brask Logistics') && await menuAct('Change key') && await wait(() => exists(`${dlg} input[data-repo-only]`)) && (await text1(`${dlg} .dlg-h`)).startsWith('Change key')
    && J(await texts(`${dlg} .slab .hr .lbl`)) === J(['Source', 'Address', 'Current key']) && (await texts(`${dlg} .slab .hr span:last-child`))[0] === 'Brask Logistics' && (await texts(`${dlg} .slab .hr span:last-child`))[1] === 'plugins.brask.example/eve-cyno'
    && (await exists(`${dlg} .dlg-f .btn.g.dis`)) && (await text1(`${dlg} .dlg-f .btn.g`)) === 'Change key');
  await shot('s3-key-empty');
  const keyBad = await call<SourceCheckResult>('market.sources.check', { id: brask.id, keys: ['RWshort'] });
  check('UI-src-key-refused', await setInput(`${dlg} input`, 0, 'RWshort') && await wait(async () => !(await exists(`${dlg} .dlg-f .btn.g.dis`))) && await clickG(h, `${dlg} .dlg-f .btn.g`)
    && await wait(() => exists(`${dlg} .err`)) && 'refusals' in keyBad && (await text1(`${dlg} .err`)) === keyBad.refusals[0].text && (await exists(`${dlg} .dlg-f .btn.g.dis`)), J(await texts(`${dlg} .err`)));
  await shot('s3-key-refused');
  // The second key: its own labelled block after the first, "Add a second key" gone while it shows, the same-key refusal under it as the host's line.
  const k1 = keyLine();
  const dupSays = await call<SourceCheckResult>('market.sources.check', { id: brask.id, keys: [k1, k1] });
  const blockOfErr = `(() => { const b = [...document.querySelectorAll(${J(dlg + ' .dlg-b > div')})].find(d => d.querySelector(':scope > .err')); return b?.querySelector(':scope > .lbl')?.textContent ?? ''; })()`;
  check('UI-src-key-second-box', await setInput(`${dlg} input`, 0, 'RWshort2') && await wait(async () => !(await exists(`${dlg} .err`))) && await click(h, `${dlg} .btn.sm`)
    && await wait(async () => (await q<number>(`document.querySelectorAll(${J(dlg + ' input[data-repo-only]')}).length`)) === 2)
    && J(await texts(`${dlg} .dlg-b > div > .lbl`)) === J(['New public key', 'Second public key, the standby']) && !(await exists(`${dlg} .btn.sm`)) && (await q<number>(`document.querySelectorAll(${J(dlg + ' .err')}).length`)) === 0
    && (await q<string>(`document.querySelector(${J(dlg)}).style.width`)) === '560px', J(await texts(`${dlg} .dlg-b > div > .lbl`)));
  await shot('s3d-second-box');
  check('UI-src-key-duplicate', await setInput(`${dlg} input`, 0, k1) && await setInput(`${dlg} input`, 1, k1) && await wait(async () => !(await exists(`${dlg} .dlg-f .btn.g.dis`))) && await clickG(h, `${dlg} .dlg-f .btn.g`)
    && await wait(() => exists(`${dlg} .err`)) && 'refusals' in dupSays && J(await texts(`${dlg} .err`)) === J([dupSays.refusals[0].text])
    && dupSays.refusals[0].text === 'These two keys are the same. Paste a different standby key, or leave it empty.' && (await q<string>(blockOfErr)) === 'Second public key, the standby' && (await exists(`${dlg} .dlg-f .btn.g.dis`)), J(await texts(`${dlg} .err`)));
  await shot('s3d-duplicate');
  check('UI-src-key-cancel', await closeDlg());

  // ---- Remove source: no plugin from it; the name is quoted, its own quote marks turned into closing quotes ---------------------------------------------------
  const before = (await seen()).length;
  check('UI-src-remove-none', await menuOf(QUOTED) && await menuAct('Remove source') && await wait(() => exists(`${dlg} h2`)) && (await text1(`${dlg} h2`)) === 'Remove “Corvane ”Group””?'
    && (await text1(`${dlg} .lead`)) === 'No plugin from this source is installed. You can add it again at any time.' && (await text1(`${dlg} .pbox b`)) === QUOTED && (await text1(`${dlg} .dlg-f .btn.bad`)) === 'Remove source');
  await shot('s4-remove-none');
  check('UI-src-remove-cancel', await closeDlg() && h.sourceStore.list().some(s => s.id === quoted.id));
  check('UI-src-remove-armed', await menuOf(QUOTED) && await menuAct('Remove source') && await wait(() => exists(`${dlg} h2`)) && await click(h, `${dlg} .dlg-f .btn.bad`) && (await sleep(200), h.sourceStore.list().some(s => s.id === quoted.id)) && await exists(dlg));
  await closeDlg();
  check('UI-src-remove-run', await menuOf(QUOTED) && await menuAct('Remove source') && await wait(() => exists(`${dlg} h2`)) && await clickArmedG(h, `${dlg} .dlg-f .btn.bad`) && await wait(async () => !(await exists(dlg)))
    && await wait(async () => (await seen()).length === before - 1) && !h.sourceStore.list().some(s => s.id === quoted.id), J([before, (await seen()).length]));

  // ---- the plugin rows and Remove with plugins: scripted rows -----------------------------------------------------------------------------------------
  const server = h.server as unknown as { handlers: Map<string, (p: unknown) => unknown>; emit: (event: string, data: unknown, to?: unknown) => void };
  const real = server.handlers.get('plugins.list');
  const base = (await call<PluginRow[]>('plugins.list')).filter(r => r.removable && r.uninstall === undefined);
  check('UI-src-rows-to-script', base.length >= 3, String(base.length));
  const ids = { shown: base[0]?.id ?? '', off: base[1]?.id ?? '', unknown: base[2]?.id ?? '' };
  const mkRows = (): PluginRow[] => base.map(r => (r.id === ids.shown ? { ...r, source: { id: brask.id, name: 'Brask Logistics' } }
    : r.id === ids.off ? { ...r, on: false, source: { off: 'removed' as const, address: 'plugins.brask.example/eve-cyno' } }
    : r.id === ids.unknown ? { ...r, on: false, source: { off: 'unknown' as const, address: 'plugins.brask.example/eve-cyno' } } : r));
  let scripted = mkRows();
  server.handlers.set('plugins.list', () => scripted);
  server.emit('plugins.changed', scripted, 'main');
  const cell = (id: string, col: string) => `.spage .tbl > div[data-plugin="${id}"][data-col="${col}"]`;
  check('UI-src-row-source-line', await wait(async () => (await text1(`${cell(ids.shown, 'name')} .num`)) === 'Brask Logistics'), await text1(`${cell(ids.shown, 'name')}`));
  check('UI-src-row-off-removed', await wait(async () => (await text1(`${cell(ids.off, 'status')} .tag`)) === 'Source removed') && (await text1(`${cell(ids.off, 'name')} .num`)) === 'plugins.brask.example/eve-cyno'
    && (await q<boolean>(`!!document.querySelector(${J(cell(ids.off, 'name') + ' .num wbr')})`)) && J(await texts(`${cell(ids.off, 'act')} .btn`)) === J(['Add the source again', 'Uninstall'])
    && (await q<boolean>(`document.querySelector(${J(cell(ids.off, 'on') + ' .tog')}).getAttribute('aria-disabled') === 'true' && !document.querySelector(${J(cell(ids.off, 'on') + ' .tog')}).classList.contains('on')`)));
  check('UI-src-row-off-unknown', (await text1(`${cell(ids.unknown, 'status')} .tag`)) === 'Source not known' && J(await texts(`${cell(ids.unknown, 'act')} .btn`)) === J(['Add the source again', 'Uninstall'])
    && (await text1('.spage [data-src-after] .note span')) === 'Plugins from them are off. Add the sources again to turn them on.');
  check('UI-src-removed-banner', (await texts('.spage [data-src-top] .note span')).some(t => t.startsWith('The source at plugins.brask.example/eve-cyno was removed.') && t.includes('are turned off') === false && t.includes('is turned off')), J(await texts('.spage [data-src-top] .note span')));
  // the other lines of the design: the official index (it breaks after "EVE-Cyno", never inside it), a copy of the user's own file, the Developer folder's plugin
  const extra = (id: string, name: string, source: PluginRow['source']): PluginRow => ({ ...base[0], id, name, source, on: true, update: undefined, hasSettings: false });
  scripted = [...mkRows(), extra('x.official', 'Intel', { id: 'official', name: 'EVE-Cyno Marketplace' }), extra('x.file', 'Moon Planner', { id: 'file', name: 'Installed from a file' }), extra('x.folder', 'Old Tool', { id: 'folder', name: 'From folder' })];
  server.emit('plugins.changed', scripted, 'main');
  check('UI-src-row-lines-fixed', await wait(async () => (await text1(`${cell('x.official', 'name')} .num`)) === 'EVE-Cyno Marketplace') && (await text1(`${cell('x.file', 'name')} .num`)) === 'Installed from a file'
    && (await text1(`${cell('x.folder', 'name')} .num`)) === 'From folder' && await q<boolean>(`document.querySelector(${J(cell('x.official', 'name') + ' .num > span')})?.style.whiteSpace === 'nowrap'`)
    && await q<boolean>(`document.querySelector(${J(cell('x.official', 'name') + ' .num')}).childNodes.length === 2`), await text1(`${cell('x.official', 'name')}`));
  await shot('s7-rows');
  scripted = mkRows();
  server.emit('plugins.changed', scripted, 'main');
  check('UI-src-again-prefill', await clickG(h, `${cell(ids.off, 'act')} .btn.g`) && await wait(() => exists(`${dlg} input[data-repo-only]`))
    && (await q<string>(`document.querySelectorAll(${J(dlg + ' input')})[1].value`)) === 'https://plugins.brask.example/eve-cyno/index.json' && (await text1(`${dlg} .dlg-h`)).startsWith('Add a plugin source'));
  await closeDlg();
  check('UI-src-off-uninstall', await clickG(h, `${cell(ids.off, 'act')} .btn:not(.g)`) && await wait(() => exists(`${dlg} h2`)) && (await text1(`${dlg} h2`)).startsWith('Uninstall '));
  await closeDlg();
  check('UI-src-remove-lists-plugins', await menuOf('Brask Logistics') && await menuAct('Remove source') && await wait(() => exists(`${dlg} h2`)) && (await text1(`${dlg} h2`)) === 'Remove “Brask Logistics”?'
    && (await texts(`${dlg} .req b`)).filter(t => t.startsWith('Turned off: ')).length === 1 && (await texts(`${dlg} .req b`)).includes('Kept'), J(await texts(`${dlg} .req b`)));
  await shot('s4-remove-plugins');
  await closeDlg();

  // ---- the narrow window (narrow): three columns -------------------------------------------------------------------------------------------------------------
  server.handlers.set('plugins.list', real ?? (() => base));
  const main = h.main()!;
  const was = main.getBounds();
  main.setBounds({ x: 40, y: 40, width: 960, height: 700 });
  await sleep(700);
  const narrowOk = await onPage() && await wait(async () => (await q<string>(`document.querySelector(${J(tbl)})?.style.gridTemplateColumns ?? ''`)) === '1fr 120px 100px');
  check('UI-src-narrow', narrowOk && (await texts(`${tbl} .btn`)).every(t => t === 'Check') && !(await exists('#plugin-sources > .note')), J(await texts(`${tbl} .btn`)));
  await shot('s1-narrow');
  check('UI-src-add-narrow-width', await openAdd() && (await q<string>(`document.querySelector(${J(dlg)}).style.width`)) === '560px' && await closeDlg()); // the design draws the Add dialog 560 px wide at 960
  main.setBounds(was);
  await sleep(500);
  server.emit('plugins.changed', base, 'main');
  scripted = base;
  clearSources();
}
