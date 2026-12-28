// Node-only self-test of the host layer's logic, the palette search and rows, and the host chord rule.
// node dist/selftest-palette.js. The plugin host, registry and contributions are fakes; the windows are driven by `--test=ui-views`.
import { searchPalette } from './palettesearch';
import type { PaletteRow } from './palettesearch';
import { HostLayer } from './hostlayer';
import { isHostChord, isHostChordKey } from './hostchord';
import { HideReasons } from './hidereasons';
import { paletteRows, registerPalette } from './hostui/palette';
import type { PluginRegistry } from './loader';
import type { Contributions } from './contributions';
import { selftest } from './selfcheck';

const suite = selftest('palette');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const titles = (rs: PaletteRow[]) => rs.map(r => r.title).join('|');
const row = (group: PaletteRow['group'], title: string, pluginName?: string): PaletteRow =>
  ({ key: `${group}:${title}`, group, title, ...(pluginName ? { pluginName } : {}) });

async function main(): Promise<void> {
  // ---- search ----------------------------------------------------------------------------------------------------
  const rank = [row('Plugin commands', 'Open pings', 'Fixture'), row('Plugin commands', 'Ping', 'Fixture')];
  check('PS-rank: a prefix of the title ranks above a substring', titles(searchPalette('pi', rank)) === 'Ping|Open pings', titles(searchPalette('pi', rank)));
  check('PS-rank: case-insensitive', titles(searchPalette('PING', rank)) === 'Ping|Open pings');
  check('PS-rank: a prefix of the plugin name ranks above a substring', titles(searchPalette('fix', [row('Plugin commands', 'Refix it', 'Zed'), row('Plugin commands', 'Run', 'Fixture')])) === 'Run|Refix it');
  check('PS-rank: equal ranks keep the input order', titles(searchPalette('a', [row('Host', 'Aa'), row('Host', 'Ab'), row('Host', 'Ac')])) === 'Aa|Ab|Ac');
  check('PS-rank: no match is no row', searchPalette('zzz', rank).length === 0);
  const mixed = [row('Host', 'Home'), row('Plugin commands', 'Ho command', 'P'), row('Characters', 'Hob')];
  check('PS-group-order: Characters, Plugin commands, Host, whatever the input order', searchPalette('ho', mixed).map(r => r.group).join() === 'Characters,Plugin commands,Host');
  const many = Array.from({ length: 20 }, (_, i) => row('Plugin commands', `Cmd ${i}`, 'P'));
  check('PS-cap: 20 matches in a group give 8', searchPalette('cmd', many).length === 8);
  check('PS-cap: each group is capped on its own', searchPalette('cmd', [...many, ...many.map(r => ({ ...r, key: r.key + 'h', group: 'Host' as const }))]).length === 16);
  const hosty = [row('Plugin commands', 'Ping', 'F'), ...Array.from({ length: 10 }, (_, i) => row('Host', `Open ${i}`))];
  const empty = searchPalette('', hosty);
  check('PS-empty: an empty query returns the first Host rows only', empty.length === 8 && empty.every(r => r.group === 'Host') && empty[0].title === 'Open 0', titles(empty));
  check('PS-empty: spaces only is empty too', searchPalette('   ', hosty).length === 8);

  // ---- rows ------------------------------------------------------------------------------------------------------
  const plugins: Record<string, { state: string; name: string }> = { 'a.on': { state: 'running', name: 'Alpha' }, 'b.off': { state: 'disabled', name: 'Beta' } };
  const registry = {
    list: () => Object.entries(plugins).map(([id, p]) => ({ id, state: p.state })),
    manifestOf: (id: string) => (plugins[id] ? { id, name: plugins[id].name, contributes: {} } : undefined),
  } as unknown as PluginRegistry;
  const schemas: Record<string, object> = {
    'a.on': { type: 'object', properties: { snap: { type: 'boolean', title: 'Snap tiles together' }, gap: { type: 'integer' }, odd: { type: 'string', title: 'Snap odd' } } },
    'b.off': { type: 'object', properties: { snapb: { type: 'boolean', title: 'Snap of a disabled plugin' } } },
  };
  const contributions = {
    commands: () => [{ pluginId: 'a.on', id: 'x.go', title: 'Go' }, { pluginId: 'b.off', id: 'y.no', title: 'No' }],
    settingsSchema: (id: string) => schemas[id],
  } as unknown as Contributions;
  const { rows, targets } = paletteRows({ registry, contributions });
  check('PR-rows: commands of enabled plugins only', rows.filter(r => r.group === 'Plugin commands').map(r => r.title).join() === 'Go' && targets.size === 1);
  check('PR-rows: Home, Settings, Updates, Open <plugin> and Open <plugin> in its own window for each enabled plugin', rows.filter(r => r.group === 'Host').map(r => r.title).join() === 'Home,Settings, Updates,Open Alpha,Open Alpha in its own window');
  check('PR-rows: a plugin row names its plugin and colour', rows.find(r => r.title === 'Go')?.pluginName === 'Alpha' && /^c-/.test(rows.find(r => r.title === 'Go')?.colorClass ?? ''));
  check('PR-rows: without a characters source the Characters group is empty', rows.every(r => r.group !== 'Characters'));

  // ---- PAL-market-row: the Marketplace row exists only while a verified list is held, and only for the main window ------------
  const hostTitles = (d: Partial<Parameters<typeof paletteRows>[0]>, from = 'main') => paletteRows({ registry, contributions, ...d }, from).rows.filter(r => r.group === 'Host').map(r => `${r.key}=${r.title}`).join();
  check('PAL-market-row: no source, no row', !hostTitles({}).includes('host:market'));
  check('PAL-market-row: no verified list, no row', !hostTitles({ marketVisible: () => false }).includes('host:market'));
  check('PAL-market-row: a verified list gives one Host row "Marketplace" right after Home', hostTitles({ marketVisible: () => true }).startsWith('host:home=Home,host:market=Marketplace,'), hostTitles({ marketVisible: () => true }));
  check('PAL-market-row: a source that throws gives no row', !hostTitles({ marketVisible: () => { throw new Error('x'); } }).includes('host:market'));
  check('PAL-market-row: a pop-out sees no Marketplace row (the Marketplace is the main window\'s)', !hostTitles({ marketVisible: () => true }, 'popout:a.on').includes('host:market'));
  check('PAL-market-row: typing "market" finds it, "marketplace" ranks it first among the Host rows', searchPalette('market', paletteRows({ registry, contributions, marketVisible: () => true }).rows).map(r => r.title).join() === 'Marketplace');

  // ---- PAL-settings-row: the Host row "Settings, Updates" is the main window's, a constant title that holds no typed text --------------------
  check('PAL-settings-row: the main window has one Host row "Settings, Updates" (host:settings:updates), after the Home, Marketplace and Characters rows and before the plugins\' rows', hostTitles({}).startsWith('host:home=Home,host:settings:updates=Settings, Updates,'), hostTitles({}));
  check('PAL-settings-row: with a Marketplace row it follows it', hostTitles({ marketVisible: () => true }).startsWith('host:home=Home,host:market=Marketplace,host:settings:updates=Settings, Updates,'), hostTitles({ marketVisible: () => true }));
  check('PAL-settings-row: a pop-out and the overview have none (Settings is the main window\'s)', !hostTitles({}, 'popout:a.on').includes('host:settings:updates') && !hostTitles({}, 'view:characters').includes('host:settings:updates'));
  check('PAL-settings-row: "updat" and "settings" find it and no other Host row', ['updat', 'settings', 'Settings, Upd'].every(q => searchPalette(q, paletteRows({ registry, contributions }).rows).map(r => r.title).join() === 'Settings, Updates'));
  check('PAL-settings-row: the row carries no typed text (the title is the same whatever was searched)', searchPalette('<img src=x>', paletteRows({ registry, contributions }).rows).length === 0);

  // ---- PAL-characters-rows ---------------------------------------------------------------------------------
  const fakeNames = ['Pilot One', 'Pilot Two', 'Pilot Three', 'Pilot Four', 'Pilot Five', 'Pilot Six', 'Pilot Seven', 'Pilot Eight', 'Pilot Nine', 'Pilot Ten', 'Pilot Eleven', 'Pilot Twelve'];
  const chars = (k: number) => fakeNames.slice(0, k).map((name, i) => ({ id: 100 + i, name, hint: i === 0 ? 'Jita, The Forge' : 'Offline' }));
  let pending = 0;
  const opened: number[] = [];
  const withChars = (k: number) => paletteRows({ registry, contributions, characters: { list: () => chars(k), pending: () => pending, open: id => { opened.push(id); } } });
  const three = withChars(3).rows;
  check('PAL-characters-rows: 3 characters give 3 rows in the Characters group, name as title and location or Offline as hint',
    three.filter(r => r.group === 'Characters').map(r => `${r.title}|${r.hint}`).join() === 'Pilot One|Jita, The Forge,Pilot Two|Offline,Pilot Three|Offline');
  check('PAL-characters-rows: plus the host rows "Add characters" and "Characters"', ['Add characters', 'Characters'].every(t => three.some(r => r.group === 'Host' && r.title === t)) && !three.some(r => r.title.startsWith('Re-authorise')),
    three.filter(r => r.group === 'Host').map(r => r.title).join());
  pending = 2;
  check('PAL-characters-rows: a pending queue adds "Re-authorise 2"', withChars(3).rows.some(r => r.group === 'Host' && r.title === 'Re-authorise 2' && r.key === 'host:reauth'));
  check('PAL-characters-rows: the host rows come right after Home, before the plugins\' rows', withChars(3).rows.filter(r => r.group === 'Host').map(r => r.title).join() === 'Home,Add characters,Characters,Re-authorise 2,Settings, Updates,Open Alpha,Open Alpha in its own window');
  check('PAL-characters-rows: 12 characters show 8 rows', searchPalette('pilot', withChars(12).rows).filter(r => r.group === 'Characters').length === 8);
  check('PAL-characters-rows: a name is searchable', searchPalette('two', withChars(3).rows).map(r => r.title).join() === 'Pilot Two');
  const regs = new Map<string, (p: unknown, from: string) => unknown>();
  registerPalette({ register: (m: string, fn: (p: unknown, from: string) => unknown) => { regs.set(m, fn); } } as never, { registry, contributions, characters: { list: () => chars(3), pending: () => 0, open: id => { opened.push(id); } } });
  regs.get('palette.run')!({ key: 'char:101' }, 'main');
  regs.get('palette.run')!({ key: 'char:100' }, 'view:characters');
  const codeOf = (f: () => unknown): string => { try { f(); return 'ok'; } catch (e) { return (e as { code?: string }).code ?? ''; } };
  check('PAL-characters-rows: running a character row opens the overview at it; unknown or malformed keys are not_found',
    opened.join() === '101,100' && codeOf(() => regs.get('palette.run')!({ key: 'char:999' }, 'main')) === 'not_found' && ['char:abc', 'char: 5', 'char:1e2', 'char:0x64', 'char:'].every(k => codeOf(() => regs.get('palette.run')!({ key: k }, 'main')) === 'not_found'));
  check('PAL-characters-rows: only the main and overview windows see or run character rows (M2)',
    (regs.get('palette.query')!({ q: 'pilot' }, 'main') as { group: string }[]).some(r => r.group === 'Characters') && (regs.get('palette.query')!({ q: 'pilot' }, 'view:characters') as { group: string }[]).some(r => r.group === 'Characters') &&
    !(regs.get('palette.query')!({ q: 'pilot' }, 'popout:x') as { group: string }[]).some(r => r.group === 'Characters') &&
    !(regs.get('palette.query')!({ q: '' }, 'popout:x') as { title: string }[]).some(r => r.title === 'Add characters') &&
    codeOf(() => regs.get('palette.run')!({ key: 'char:100' }, 'popout:x')) === 'not_permitted' && opened.length === 2);
  check('PAL-characters-rows: keys are opaque and unique', new Set(withChars(12).rows.map(r => r.key)).size === withChars(12).rows.length);

  // ---- PAL-plugin-settings: the titles of an enabled plugin's contributes.settings, in their own group between Plugin commands and Host, the main window's only ------
  const setRows = (from = 'main', c: Contributions = contributions) => paletteRows({ registry, contributions: c }, from).rows.filter(r => r.group === 'Plugin settings');
  check('PAL-plugin-settings: enabled plugins only; a title, or the key when there is none; plugin chip fields and the hint',
    setRows().map(r => `${r.key}|${r.title}|${r.pluginName}|${r.hint}`).join() === 'set:a.on:snap|Snap tiles together|Alpha|Enter, open,set:a.on:gap|gap|Alpha|Enter, open,set:a.on:odd|Snap odd|Alpha|Enter, open'
      && /^c-/.test(setRows()[0].colorClass ?? '') && setRows()[0].pluginId === 'a.on', setRows().map(r => r.key).join());
  check('PAL-plugin-settings: none for a pop-out, an overlay view or the overview', ['popout:a.on', 'view:characters', 'view:a.on:overlay'].every(f => setRows(f).length === 0));
  check('PAL-plugin-settings: a plugin without a schema gives none', setRows('main', { commands: () => [], settingsSchema: () => undefined } as unknown as Contributions).length === 0);
  check('PAL-plugin-settings: "snap" finds the enabled plugin\'s titles, never a disabled plugin\'s', titles(searchPalette('snap', paletteRows({ registry, contributions }).rows)) === 'Snap tiles together|Snap odd', titles(searchPalette('snap', paletteRows({ registry, contributions }).rows)));
  // A plugin's setting title is clamped to 60 characters and loses its control characters.
  const longSchema = { 'a.on': { type: 'object', properties: { big: { type: 'string', title: 'x'.repeat(200) }, ctl: { type: 'string', title: 'A\u0000B\u001bC\nD\u007fE' } } } };
  const clamped = paletteRows({ registry, contributions: { commands: () => [], settingsSchema: (id: string) => (longSchema as Record<string, object>)[id] } as unknown as Contributions }).rows.filter(r => r.group === 'Plugin settings');
  check('PAL-plugin-setting-title-clamped: 200 characters give 60; control characters are stripped', clamped.map(r => r.title).join('|') === `${'x'.repeat(60)}|ABCDE`, clamped.map(r => r.title.length).join());
  // a title whose 60th character is an astral one (two UTF-16 units): kept whole, never cut to a lone surrogate
  const astral = { 'a.on': { type: 'object', properties: { em: { type: 'string', title: `${'x'.repeat(59)}\u{1F600}tail` } } } };
  const astralRows = paletteRows({ registry, contributions: { commands: () => [], settingsSchema: (id: string) => (astral as Record<string, object>)[id] } as unknown as Contributions }).rows.filter(r => r.group === 'Plugin settings');
  check('PAL-plugin-setting-title-astral: the clamp counts characters, not UTF-16 units', astralRows.map(r => r.title).join() === `${'x'.repeat(59)}\u{1F600}`, astralRows.map(r => r.title.length).join());
  const mixedRows = [row('Host', 'Snap host'), row('Plugin settings', 'Snap setting', 'P'), row('Plugin commands', 'Snap command', 'P')];
  check('PAL-plugin-settings: group order Characters, Plugin commands, Plugin settings, Host', searchPalette('snap', mixedRows).map(r => r.group).join() === 'Plugin commands,Plugin settings,Host');
  check('PAL-plugin-settings: a prefix ranks above a substring', titles(searchPalette('opt', [row('Plugin settings', 'My opt', 'P'), row('Plugin settings', 'Opt zero', 'P')])) === 'Opt zero|My opt');
  const tenSet = Array.from({ length: 10 }, (_, i) => row('Plugin settings', `Opt ${i}`, 'P'));
  check('PAL-plugin-settings: capped at 8 rows', searchPalette('opt', tenSet).length === 8);
  check('PAL-plugin-settings: an empty query shows Host rows only, as before', searchPalette('', [...tenSet, row('Host', 'Home')]).map(r => r.title).join() === 'Home');
  check('PAL-plugin-settings: palette.query gives the rows to the main window only', (regs.get('palette.query')!({ q: 'snap' }, 'main') as { group: string }[]).some(r => r.group === 'Plugin settings') && !(regs.get('palette.query')!({ q: 'snap' }, 'popout:x') as { group: string }[]).some(r => r.group === 'Plugin settings'));
  check('PAL-plugin-settings: a settings row is not a command to run (palette.run: not_found)', codeOf(() => regs.get('palette.run')!({ key: 'set:a.on:snap' }, 'main')) === 'not_found');

  // ---- host chord ------------------------------------------------------------------------------------------------
  const k = (o: Partial<Parameters<typeof isHostChord>[0]>) => ({ key: 'k', code: 'KeyK', control: true, shift: false, alt: false, meta: false, isAutoRepeat: false, ...o });
  check('HC-latin: Ctrl+K and Ctrl+Shift-less upper-case K (caps lock)', isHostChord(k({})) && isHostChord(k({ key: 'K' })));
  check('HC-modifiers: Shift, Alt, Meta or no Ctrl is not the chord', !isHostChord(k({ shift: true })) && !isHostChord(k({ alt: true })) && !isHostChord(k({ meta: true })) && !isHostChord(k({ control: false })));
  check('HC-repeat: a held key is not the chord, but is still swallowed', !isHostChord(k({ isAutoRepeat: true })) && isHostChordKey(k({ isAutoRepeat: true })));
  check('HC-non-latin: the physical K key of a Cyrillic or Greek layout is the chord', isHostChord(k({ key: 'л' })) && isHostChord(k({ key: 'κ' })));
  check('HC-colemak: another Latin letter on the physical K key keeps its own shortcut (Ctrl+E)', !isHostChord(k({ key: 'e', code: 'KeyK' })));
  check('HC-other-key: Ctrl+J is not the chord', !isHostChord(k({ key: 'j', code: 'KeyJ' })));
  check('HC-colemak: the Latin k on another physical key is the chord', isHostChord(k({ key: 'k', code: 'KeyN' })));
  check('HC-no-key: a missing key falls back to the physical K', isHostChord(k({ key: '' })));

  // ---- hide reasons ----------------------------------------------------------------------------------------------
  const hr = new HideReasons();
  hr.add('p', 'layer:main'); hr.add('p', 'layer:popout:x');
  check('HR-two-reasons: hidden by two layers', hr.hidden('p') && hr.onlyLayers('p'));
  hr.remove('p', 'layer:main');
  check('HR-one-removed: removing one keeps it hidden', hr.hidden('p') && hr.onlyLayers('p'));
  hr.add('p', 'manual');
  check('HR-manual: a manual hide is not a layer', hr.hidden('p') && !hr.onlyLayers('p'));
  hr.remove('p', 'layer:popout:x'); hr.remove('p', 'manual');
  check('HR-last-removed: no reason left means visible', !hr.hidden('p') && !hr.onlyLayers('p'));
  hr.remove('p', 'never-added');
  check('HR-remove-unknown: removing a reason never added changes nothing', !hr.hidden('p'));

  // ---- layer -----------------------------------------------------------------------------------------------------
  const log: string[] = [];
  const hiddenBy = new Map<string, Set<string>>();
  const visible = (id: string) => (hiddenBy.get(id)?.size ?? 0) === 0;
  let shown = true; // the view of "p" as the host reports it
  let captures = 0;
  let release: (s: string) => void = () => {};
  const slow = (): Promise<string | null> => new Promise(r => { release = r; });
  let capture: () => Promise<string | null> = async () => 'data:snap';
  const host = {
    isViewShown: (id: string) => visible(id) && (id !== 'p' || shown),
    capture: () => { captures++; return capture(); },
    hideView: (id: string, r: string) => { log.push(`hide ${id} ${r}`); const set = hiddenBy.get(id) ?? new Set<string>(); set.add(r); hiddenBy.set(id, set); },
    unhideView: (id: string, r: string) => { log.push(`unhide ${id} ${r}`); hiddenBy.get(id)?.delete(r); },
  };
  let current: string | null = 'p';
  const layer = new HostLayer({ host: host as never, shownIn: () => current });

  const r1 = await layer.raise('main');
  check('LAY-first-raise-captures: the first raise answers a snapshot and does not hide yet', r1.snapshot === 'data:snap' && captures === 1 && log.length === 0 && visible('p'));
  layer.hide('main');
  check('LAY-hide: hide hides the live view under the window\'s layer reason', log.join() === 'hide p layer:main' && !visible('p'), log.join());
  log.length = 0;
  const r2 = await layer.raise('main');
  layer.hide('main');
  check('LAY-nested-raise: a second raise does not capture again and shares the snapshot', r2.snapshot === 'data:snap' && captures === 1);
  layer.lower('main');
  check('LAY-refcount: the first of two lowers keeps the view hidden', !visible('p') && layer.isRaised('main') && !log.some(l => l.startsWith('unhide')), log.join());
  layer.lower('main');
  check('LAY-refcount: the last lower shows the view', visible('p') && !layer.isRaised('main') && log[log.length - 1] === 'unhide p layer:main', log.join());
  layer.lower('main');
  check('LAY-lower-extra: an extra lower changes nothing', visible('p') && !layer.isRaised('main'));

  // A view reported into the slot while the layer is raised comes up hidden, and the last lower reveals the window's current plugin 
  log.length = 0;
  await layer.raise('main');
  layer.hide('main');
  current = 'q';
  layer.onSlot('main', 'q');
  check('LAY-slot-hidden: a view newly reported under a raised layer is hidden', !visible('q') && !visible('p'), log.join());
  layer.lower('main');
  check('LAY-slot-revealed: the last lower reveals both the old and the current plugin', visible('q') && visible('p'), log.join());
  layer.onSlot('main', 'q');
  check('LAY-slot-no-layer: without a popup a reported view is left alone', visible('q'));
  current = 'p';

  // Reasons of two windows count apart
  await layer.raise('main'); layer.hide('main');
  host.hideView('p', 'layer:popout:x');
  layer.reset('main');
  check('LAY-reasons-apart: resetting one window removes only its own reason', !visible('p') && hiddenBy.get('p')?.has('layer:popout:x') === true);
  host.unhideView('p', 'layer:popout:x');
  check('LAY-reasons-apart: the other reason removed shows it', visible('p'));

  // Two raises racing the capture share one capture
  log.length = 0; captures = 0;
  capture = slow;
  const a = layer.raise('main'), b = layer.raise('main');
  release('data:late');
  const [ra, rb] = await Promise.all([a, b]);
  check('LAY-race: two raises while the capture runs share it', captures === 1 && ra.snapshot === 'data:late' && rb.snapshot === 'data:late');
  layer.hide('main');
  layer.reset('main');
  check('LAY-reset: a window that closes drops its popups and shows the view again', visible('p') && !layer.isRaised('main'), log.join());
  capture = async () => 'data:late';
  const again = await layer.raise('main'); // the first raise after the reset is a first raise again
  check('LAY-reset: the next raise captures again', captures === 2 && again.snapshot === 'data:late');
  layer.reset('main');

  // Nothing shown: no snapshot, nothing hidden
  capture = async () => 'x';
  log.length = 0; shown = false;
  const none = await layer.raise('main');
  layer.hide('main');
  layer.lower('main');
  check('LAY-none: no shown view means no snapshot and nothing hidden', none.snapshot === null && !log.some(l => l.startsWith('hide')), log.join());
  current = null; shown = true;
  log.length = 0;
  const home = await layer.raise('main');
  layer.hide('main');
  layer.lower('main');
  check('LAY-home: a window without a plugin has nothing to hide', home.snapshot === null && log.length === 0);
  check('LAY-windows: windows count apart', await (async () => { current = 'p'; await layer.raise('popout:x'); const w = layer.isRaised('popout:x') && !layer.isRaised('main'); layer.reset('popout:x'); return w; })());
}

void main().then(() => {
  suite.end();
  process.exit();
});
