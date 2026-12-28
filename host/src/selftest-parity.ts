// Node-only parity guard between the host pages and the Claude Design snapshots (docs/open_design_sync/): node dist/selftest-parity.js
// The repo copies of the design CSS are verbatim (minus the gallery); markup, classes, ids and sprite symbols must come from the snapshots.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { ICONS } from './appearance';
import { perCharacterNoteText } from './permtext';
import { FONT_NAMES } from './themes/roles';
import { parseTurnsInput, stepTurns, turnsField } from './turnsfield.gen';
import { GRABBING_SELECTOR, GRAB_SELECTOR, NOT_ALLOWED_SELECTOR, POINTER_SELECTOR, TEXT_SELECTOR } from './cursorsel';
import { selftest } from './selfcheck';

const suite = selftest('parity');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

const HOST = path.resolve(__dirname, '..');
const SNAP = path.resolve(HOST, '..', 'docs', 'open_design_sync');
const PAGES = path.join(HOST, 'renderer', 'host');
const read = (p: string) => fs.readFileSync(p, 'utf8');
const walk = (dir: string, ext: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap(d => d.isDirectory() ? walk(path.join(dir, d.name), ext) : d.name.endsWith(ext) ? [path.join(dir, d.name)] : []);

// The marketplace board was not part of the 2026-10-20 design sync; its snapshot stays at 2026-10-19.
const SNAP_HTML = [['desktop-host', '10-20'], ['desktop-host-settings', '10-20'], ['desktop-host-marketplace', '10-19'], ['desktop-host-characters', '10-20']].map(([n, d]) => read(path.join(SNAP, `${n}-html-2026-${d}.html`)));
// The nine settings and panel pages (2026-10-20 sync, saved 2026-10-21): [file, etag]; the plugin form board is the 2026-10-22 one (light mode: its stripes on
// role tokens). Board-only helpers (desktop-host-boards.css) are never ported.
const B4C_SNAPS: [string, string][] = [
  ['desktop-host-settings-hotkeys', '1792525801275067'], ['desktop-host-settings-notifications', '1792525358144860'],
  ['desktop-host-settings-privacy', '1792525964423137'], ['desktop-host-settings-plugins', '1792525645500894'],
  ['desktop-host-settings-plugin-form', '1792707005143768'], ['desktop-host-home-reorder', '1792526117241826'],
  ['desktop-host-home-scroll', '1792526304289447'], ['desktop-host-icons-cursor', '1792525247917315'], ['desktop-host-toasts', '1792525068447869'],
];
const readOr = (p: string) => (fs.existsSync(p) ? read(p) : '');
/**
 * Text roles (contrast, 2026-11-09, divergence.md): a template's inline `color:var(--c-warn-text)` is the boards' `color:var(--c-warn)` (the boards keep the role in every dark frame, which is
 * identical; the app reads the text role so Latte's warning words reach 4.5:1). A template is compared to its board with the role put back.
 */
const BOARD_WARN = (s: string): string => s.replaceAll('var(--c-warn-text)', 'var(--c-warn)');
const B4C_HTML = B4C_SNAPS.map(([n]) => readOr(path.join(SNAP, `${n}-html-2026-10-20.html`)));
SNAP_HTML.push(...B4C_HTML);
// The pages promoted 2026-10-23: the marketplace states and the install pages; their board-only helpers (.r4-*, .sbar) never reach an app page.
const R4_SNAPS: [string, string][] = [['desktop-host-marketplace-states', '1792752777103237'], ['desktop-host-marketplace-install', '1792752916657708'], ['desktop-host-settings-updates', '1792753094981473']];
const R4_HTML = R4_SNAPS.map(([n]) => readOr(path.join(SNAP, `${n}-html-2026-10-23.html`)));
SNAP_HTML.push(...R4_HTML);
// The pages promoted 2026-10-27: the marketplace list corners, updating off, revoked, identity changes and the Home tiles; the Plugins rows and the update prompts.
// The plugins block of Settings, Updates is ported too (PAR-updates). Board-only helpers (.r4-*) never reach an app page.
const R5_SNAPS: [string, string][] = [['desktop-host-marketplace-r5', '1793055853742589'], ['desktop-host-settings-updates-r5', '1793055962491771']];
const R5_HTML = R5_SNAPS.map(([n]) => readOr(path.join(SNAP, `${n}-html-2026-10-27.html`)));
SNAP_HTML.push(...R5_HTML);
// The 2026-10-28 snapshots (from the design system Artifact): the plugin page's installed boxes gain Uninstall; the list bar gains "Check now"; Settings, Updates
// gains "Download now". They follow the pages above; a template is a fragment of the older snapshot or of this one (the Updates templates: of this one, PAR-updates). Line 1 names the Artifact
// version and the file's sha256.
const UN_SNAPS = ['desktop-host-marketplace', 'desktop-host-marketplace-states', 'desktop-host-marketplace-install', 'desktop-host-marketplace-r5', 'desktop-host-settings-updates'];
const UN_HTML = UN_SNAPS.map(n => readOr(path.join(SNAP, `${n}-html-2026-10-28.html`)));
SNAP_HTML.push(...UN_HTML);
UN_SNAPS.forEach((n, i) => check(`PAR-snap-un: ${n} starts with its Artifact source comment`, new RegExp(`^<!-- source: claude-design-artifact design-system version \\d+-[0-9a-f]+ project/eve-cyno/project/${n}\\.html sha256 [0-9a-f]{64} -->`).test(UN_HTML[i])));
// 2026-10-28: Settings, Plugins, the developer folder slab. Only the board's `.slab` of each state is ported (never its `.r4-frame`).
// Settings, AI, Turns per ask (2026-11-13): the line in the AI Chat row, its menu, the note and the result lines; existing host classes only.
// [board, Artifact version (the `version` word of line 1), the date in the snapshot's file name]. Settings, AI (2026-10-30, Artifact version 34 = 1793345762-61dc, with the narrow, data key, menu and model-list states).
const DP2_SNAPS: [string, string, string][] = [['desktop-host-settings-plugins-dev', '1793193708-916a', '2026-10-28'], ['desktop-host-settings-ai', '1793347366-7ebf', '2026-10-30'], ['desktop-host-settings-plugin-form', '1793559217-7f96', '2026-11-01'], ['desktop-host-settings-ai-turns', '1794577838-3358', '2026-11-13'], ['desktop-host-settings-ai-turns', '1794651900-556b', '2026-11-14']];
const DP2_HTML = DP2_SNAPS.map(([n, , date]) => readOr(path.join(SNAP, `${n}-html-${date}.html`)));
SNAP_HTML.push(...DP2_HTML);
DP2_SNAPS.forEach(([n, ver], i) => check(`PAR-snap-dp2: ${n} starts with its source comment and version ${ver}`, DP2_HTML[i].startsWith(`<!-- source: claude-design-artifact design-system version ${ver} project/eve-cyno/project/${n}.html`)));
// 2026-11-07: the ESI access choice gets a third option, "Everything, including in-game actions". The three canonical pages that draw it
// (first run step 3; Settings, Characters, wide and narrow) were edited in the Artifact (version 1794053707-d55a) and saved whole; line 1's sha256 is of the bytes after it.
const N1_VERSION = '1794053707-d55a';
const N1_SNAPS = ['desktop-host-characters-r3-1', 'desktop-host-settings-characters-1', 'desktop-host-settings-characters-2'];
const N1_HTML = N1_SNAPS.map(n => readOr(path.join(SNAP, `${n}-html-2026-11-07.html`)));
SNAP_HTML.push(...N1_HTML);
N1_SNAPS.forEach((n, i) => {
  const m = new RegExp(`^<!-- source: claude-design-artifact design-system version ${N1_VERSION} project/eve-cyno/project/${n}\\.html sha256 ([0-9a-f]{64}) -->\\n`).exec(N1_HTML[i]);
  check(`PAR-snap-n1: ${n} starts with its Artifact source comment, and the sha256 is of the rest`, m !== null && createHash('sha256').update(N1_HTML[i].slice(m[0].length)).digest('hex') === m[1]);
});
// 2026-11-07: reordering the characters. The board (new) and the design desktop-host.css with the "Characters, reorder" block appended were
// published to the Artifact (version 1794057819-80b0) and saved whole; line 1's sha256 is of the bytes after it.
const N4_VERSION = '1794057819-80b0';
const N4_HTML = readOr(path.join(SNAP, 'desktop-host-characters-reorder-html-2026-11-07.html'));
const N4_CSS = readOr(path.join(SNAP, 'desktop-host-css-2026-11-07.css'));
SNAP_HTML.push(N4_HTML);
for (const [file, text, open, close] of [['desktop-host-characters-reorder.html', N4_HTML, '<!--', '-->'], ['desktop-host.css', N4_CSS, '/\\*', '\\*/']] as const) {
  const m = new RegExp(`^${open} source: claude-design-artifact design-system version ${N4_VERSION} project/eve-cyno/project/${file.replace('.', '\\.')} sha256 ([0-9a-f]{64}) ${close}\\n`).exec(text);
  check(`PAR-snap-n4: ${file} starts with its Artifact source comment, and the sha256 is of the rest`, m !== null && createHash('sha256').update(text.slice(m[0].length)).digest('hex') === m[1]);
}
// ESI read errors (2026-11-09): the top bar's ESI item turns warn while host reads fail, and the overview has frames for the error state.
// Two boards were edited in the Artifact (version 1794187937-349d) and saved whole; line 1's sha256 is of the bytes after it.
const E1_VERSION = '1794187937-349d';
const E1_SNAPS = ['desktop-host-topbar', 'desktop-host-characters-r3-1'];
const E1_HTML = E1_SNAPS.map(n => readOr(path.join(SNAP, `${n}-html-2026-11-09.html`)));
SNAP_HTML.push(...E1_HTML);
E1_SNAPS.forEach((n, i) => {
  const m = new RegExp(`^<!-- source: claude-design-artifact design-system version ${E1_VERSION} project/eve-cyno/project/${n}\\.html sha256 ([0-9a-f]{64}) -->\\n`).exec(E1_HTML[i]);
  check(`PAR-snap-e1: ${n} starts with its Artifact source comment, and the sha256 is of the rest`, m !== null && createHash('sha256').update(E1_HTML[i].slice(m[0].length)).digest('hex') === m[1]);
});
{ // PAR-esi-errors: the stand-in copy of 6f11b364 is the board's, word for word, and the host says it the same way
  const [bar, ov] = E1_HTML;
  const src = (f: string): string => readOr(path.join(HOST, f));
  const notices = src('src/hostnotices.ts'), overview = src('renderer-src/overview.ts'), hover = src('renderer-src/hovercard.ts'), fmt = src('src/presencefmt.ts');
  const REASON = 'Could not read from ESI: not found (404). Retrying.';
  check('PAR-esi-errors: the top bar board has the warn item, its tooltip and the narrow word', bar.includes('<span class="sd"></span>ESI: some reads failing</span>') && bar.includes('title="3 ESI reads failing for 3 characters: not found (404). Retrying."') && bar.includes('<span class="sd"></span>ESI</span>')
    && bar.includes('ESI paused &middot; 1') && notices.includes("'ESI: some reads failing'") && notices.includes('ESI ${f.reads === 1 ?') && notices.includes('Retrying.'));
  check('PAR-esi-errors: the overview board has the reason note with the warning icon, "Could not read" in warn, and the "ESI error" group tag', ov.includes(`<svg class="i "><use href="#i-warn"/></svg><span>${REASON}</span>`) && ov.includes('<span class="w">Could not read</span>') && ov.includes('<span class="tag">ESI error</span>')
    && overview.includes("const COULD_NOT = 'Could not read'") && overview.includes("'ESI error'") && fmt.includes('not found (${s})'));
  check('PAR-esi-errors: the cards board has "Could not read" in warn and the hover card puts the reason first, with the warning icon', ov.includes('<b style="color:var(--c-warn)">Could not read</b>') && ov.includes(`<div class="kv"><svg class="i "><use href="#i-warn"/></svg><b style="color:var(--c-warn)">${REASON}</b></div>`)
    && hover.includes("icon: 'warn'") && hover.includes('warn: true'));
}
// 2026-11-11: corporation data per character. The new board was
// published to the Artifact (version 1794423724-b296) and saved whole; line 1's sha256 is of the bytes after it. Version 1794426480-bd26: the port notes say the
// on and waiting lines are plain status text. Version 1794427660-1fdf (2026-11-11): the port notes say the line
// and Turn on cover marked scopes listed optional or required, and the prompt note shows for a required marked row.
const CO_VERSION = '1794427660-1fdf';
const CO_HTML = readOr(path.join(SNAP, 'desktop-host-characters-optional-html-2026-11-11.html'));
SNAP_HTML.push(CO_HTML);
{
  const m = new RegExp(`^<!-- source: claude-design-artifact design-system version ${CO_VERSION} project/eve-cyno/project/desktop-host-characters-optional\\.html sha256 ([0-9a-f]{64}) -->\\n`).exec(CO_HTML);
  check('PAR-snap-co: desktop-host-characters-optional starts with its Artifact source comment, and the sha256 is of the rest', m !== null && createHash('sha256').update(CO_HTML.slice(m[0].length)).digest('hex') === m[1]);
  const idx = readOr(path.join(PAGES, 'index.html'));
  const t = (id: string): string => new RegExp(`<template data-t="${id}">([\\s\\S]*?)</template>`).exec(idx)?.[1] ?? '';
  check('PAR-co-templates: set-opt-line, set-menu-opt and wz-reauth-adds are verbatim fragments of the board', ['set-opt-line', 'set-menu-opt', 'wz-reauth-adds'].every(id => t(id) !== '' && CO_HTML.includes(t(id))),
    ['set-opt-line', 'set-menu-opt', 'wz-reauth-adds'].filter(id => !(t(id) !== '' && CO_HTML.includes(t(id)))).join(' '));
  const host = (f: string): string => readOr(path.join(HOST, f));
  const model = host('src/characters/model.ts'), wiz = host('renderer-src/wizard.ts'), perm = host('src/permtext.ts'), page = host('renderer-src/settings-characters.ts');
  check('PAR-co-copy: the host words are the board\'s (line states, Turn on name, popup, Adds note, prompt row and note)',
    ["off: 'off', asked: 'waiting for the sign-in', on: 'on'", '`Turn on ${o.group} from ${plugin} for ${c.name}`', '`Only ${c.name} is re-authorised. Every permission it holds stays.`'].every(w => model.includes(w))
      && wiz.includes('`Adds for ${a.plugin}: ${a.scopes.join(\', \')}. Every permission it holds stays.`') && perm.includes("'Through ESI, only for the characters you turn it on for in Settings > Characters.'")
      && perm.includes("'Allow starts no sign-in. To use these, turn on corporation data for a character in Settings > Characters: only that character is re-authorised. Characters on All read-only scopes or Everything already have them.'")
      && ['&middot; waiting for the sign-in', '&middot; off', '&middot; on', 'aria-label="Turn on corporation data from Assets for ', 'Only Dren Halvor is re-authorised. Every permission it holds stays.',
        'Through ESI, only for the characters you turn it on for in Settings &gt; Characters.', 'Allow starts no sign-in. To use these, turn on corporation data for a character in Settings &gt; Characters: only that character is re-authorised. Characters on All read-only scopes or Everything already have them.']
        .every(w => CO_HTML.includes(w))
      && ["'stl', icon: '#i-key'", "'stl ice', icon: '#i-clock'", "'stl ok', icon: '#i-check'", 'optline:${r.id}:${o.pluginId}', 'opt:${r.id}:${o.pluginId}'].every(w => page.includes(w)));
  // A plugin holding both groups has two lines. Each id of a line (and so the focus a redraw gives back) holds its group, and each Turn on
  // names the group, which the dialog sends with turnOn; selftest-characters HU-turnon-groups proves the (plugin, group) pairs of a row unique.
  const optIds = [...page.matchAll(/`(optline|opt|optturn):\$\{r\.id\}:\$\{o\.pluginId\}([^`]*)`/g)];
  check('PAR-co-ids: every page id of a line holds the character, the plugin and the group; Turn on passes the group; the dialog sends it with turnOn',
    optIds.length === 3 && optIds.every(m => m[2] === ':${o.group}') && (page.match(/turnOnCharacter\(r\.id, o\.pluginId, o\.group\)/g) ?? []).length === 2
      && !/turnOnCharacter\(r\.id, o\.pluginId\)/.test(page) && wiz.includes('{ turnOn: how.turnOn.pluginId, group: how.turnOn.group }')
      && wiz.includes("reauthHook.turnOn = (id, pluginId, group) => openWizard('reauth', id, undefined, { pluginId, group });"),
    optIds.map(m => m[0]).join(' '));
  // 2026-11-11: the on and waiting lines are plain status text. The board's port notes say so, and the
  // page opens the popup from an off line only and strips the button attributes of the template from the other two.
  const opt = /function optLine\([\s\S]*?\n  \}\n/.exec(page)?.[0] ?? '';
  check('PAR-co-plain: on and waiting lines are plain status text (no popup, no role, no aria-haspopup or aria-expanded); the board\'s port notes say so',
    CO_HTML.includes('On and waiting for the sign-in, the line is plain status text') && opt.includes('if (turnable(o)) press(label, () => void openOptional(r, o, label));')
      && page.includes("const turnable = (o: OptionalScopesRow): boolean => o.state === 'off' || o.state === 'partial';")
      && ['role', 'tabindex', 'aria-haspopup', 'aria-expanded'].every(a => opt.includes(`'${a}'`)) && opt.includes('label.removeAttribute(a)'), opt.length > 0 ? '' : 'optLine not found');
  // 2026-11-11: a marked scope is asked per character whether the plugin lists it optional or required; the board's port notes and the code agree.
  const vs = host('src/vaultservice.ts'), note = host('shared/promptnote.ts');
  check('PAR-co-required: the line and Turn on cover marked scopes listed optional or required, and the prompt note shows for a required marked row; the board\'s port notes say so',
    CO_HTML.includes('whether the plugin lists it optional or required') && CO_HTML.includes('or at least one required marked row')
      && vs.includes('[...(m?.optional ?? []), ...(m?.required ?? [])]') && note.includes('v.perCharacterNote?.required === true'));
  // No board draws these two texts: the permission detail of write_fittings and the
  // Privacy note, verbatim, and the Settings > Characters group name "saving fittings" in the registry.
  const reg = host('src/schemas/esi-scopes.json');
  check('PAR-l8-texts: the write_fittings permission detail, the Privacy note and the group name are the CD-6 texts verbatim',
    perm.includes("'Through ESI. You confirm each save and delete in a host dialog. Only for characters with saving fittings on in Settings > Characters (every character on Everything).'")
      && perm.includes("'Allow starts no sign-in. To save fittings, turn on saving fittings for a character in Settings > Characters: only that character is re-authorised. Characters on Everything already have it.'")
      && reg.includes('"esi-fittings.write_fittings.v1": "saving fittings"'));
}
// 2026-11-14: blueprint details per character and corporation data with a seventh
// scope. The board (version 1795028640-7157, m4-4c singular, 2026-11-18; 1794694839-62ec was the m4-4c frame; 1794680457-c60e was the m4-4b correction of 2026-11-14, 1794665524-ff4c the first draft) reuses the older markup: no new class or rule, so the page's templates stay
// the older board's fragments (PAR-co-templates) and the new frames must draw the same skeleton (text, title and aria-label aside). Frames m4-2, m4-2b and m4-4b
// (structure markets) are checked by PAR-p5c-* below; frame m4-4c (the Turn on again note on an ask for corporation blueprints alone) is pinned by PAR-m4-4c.
const M4_VERSION = '1795028640-7157';
const M4_HTML = readOr(path.join(SNAP, 'desktop-host-characters-assets-m4-html-2026-11-18.html'));
SNAP_HTML.push(M4_HTML);
{
  const m = new RegExp(`^<!-- source: claude-design-artifact design-system version ${M4_VERSION} project/eve-cyno/project/desktop-host-characters-assets-m4\\.html sha256 ([0-9a-f]{64}) -->\\n`).exec(M4_HTML);
  check('PAR-snap-m4: desktop-host-characters-assets-m4 starts with its Artifact source comment, and the sha256 is of the rest', m !== null && createHash('sha256').update(M4_HTML.slice(m[0].length)).digest('hex') === m[1]);
  const idx = readOr(path.join(PAGES, 'index.html'));
  const t = (id: string): string => new RegExp(`<template data-t="${id}">([\\s\\S]*?)</template>`).exec(idx)?.[1] ?? '';
  // the skeleton: no text, no title or aria-label value, one scope row of a popup
  const bones = (h: string): string => h.replace(/(title|aria-label)="[^"]*"/g, '$1=""').replace(/>[^<]+</g, '><')
    .replace(/(<span style="font-family:var\(--f-mono\)[^"]*"><\/span><br>)+/g, '$1');
  const board = bones(M4_HTML);
  check('PAR-m4-templates: the M4 lines (off, 1 more permission needed) and the m4-3b popup have the skeleton of set-opt-line and set-menu-opt',
    ['set-opt-line', 'set-menu-opt'].every(id => t(id) !== '' && board.includes(bones(t(id)))), ['set-opt-line', 'set-menu-opt'].filter(id => !board.includes(bones(t(id)))).join(' '));
  const host = (f: string): string => readOr(path.join(HOST, f));
  const model = host('src/characters/model.ts'), perm = host('src/permtext.ts'), reg = host('src/schemas/esi-scopes.json'), page = host('renderer-src/settings-characters.ts');
  check('PAR-m4-copy: the board\'s line states, Turn on names, popup, row detail and the prompt note are the host words',
    ['Assets: corporation data &middot; 1 more permission needed</span><span class="lnk ice" role="button" tabindex="0" aria-label="Turn on corporation data from Assets for ',
      'Assets: blueprint details &middot; off</span><span class="lnk ice" role="button" tabindex="0" aria-label="Turn on blueprint details from Assets for ',
      'Assets: blueprint details &middot; on', 'Assets: blueprint details &middot; waiting for the sign-in', 'title="Read your blueprints"',
      '<span class="lbl">Adds</span><span>Read corporation blueprints <span style="font-family:var(--f-mono);font-size:11px;color:var(--c-fg-dim)">esi-corporations.read_blueprints.v1</span><br>',
      '<b>NEW: Read your blueprints</b>', '<div class=d>Through ESI, only for the characters you turn it on for in Settings &gt; Characters.</div><div class=m>esi-characters.read_blueprints.v1</div>',
      'Allow starts no sign-in. To use it, turn on blueprint details for a character in Settings &gt; Characters: only that character is re-authorised. Characters on All read-only scopes or Everything already have it. To use these, turn on corporation data',
      'Characters on All read-only scopes or Everything already have them. A character that already has corporation data on presses Turn on again to add corporation blueprints.',
      '<code>&lt;n&gt; more permission(s) needed</code>'].every(w => M4_HTML.includes(w))
      && model.includes("n === 1 ? '1 more permission needed' : `${n} more permissions needed`") && model.includes('`Turn on ${o.group} from ${plugin} for ${c.name}`')
      && perm.includes("'Allow starts no sign-in. To use it, turn on blueprint details for a character in Settings > Characters: only that character is re-authorised. Characters on All read-only scopes or Everything already have it.'")
      && perm.includes("'A character that already has corporation data on presses Turn on again to add corporation blueprints.'") && perm.includes("export const NOTE_LEAD = 'Allow starts no sign-in.';")
      && reg.includes('"esi-characters.read_blueprints.v1": "blueprint details"') && reg.includes('"esi-corporations.read_blueprints.v1": "corporation data"')
      && page.includes("partial: { cls: 'stl', icon: '#i-key' }"));
  check('PAR-m4-plain: the board\'s port notes say on and waiting lines are plain status text and off and partial lines open the popup; the page follows (PAR-co-plain)',
    M4_HTML.includes('The on and waiting lines in the M4 frames are plain status text, with no role, tabindex or popup attributes') && M4_HTML.includes('only off and partial lines that open the popup carry them')
      && !/<span title="Read your blueprints"[^>]*role=/.test(M4_HTML) && M4_HTML.includes('<span title="Read your blueprints">Assets: blueprint details &middot; on</span>'));
  // Frame m4-4c: the plugin asks now for Read corporation blueprints alone with the six corporation scopes held: the info note is the group's
  // whole corporation data note plus the Turn on again sentence, as the host's permtext words (note + ' ' + again.text) give it.
  // 2026-11-18: one scope asked reads the singular, as the m4-4c frame does; the plural note stays the group's own words (two or more scopes: m4-4, co-3).
  const NOTE_44C = 'Allow starts no sign-in. To use it, turn on corporation data for a character in Settings > Characters: only that character is re-authorised. Characters on All read-only scopes or Everything already have it.';
  const NOTE_PLURAL = 'Allow starts no sign-in. To use these, turn on corporation data for a character in Settings > Characters: only that character is re-authorised. Characters on All read-only scopes or Everything already have them.';
  const AGAIN_44C = 'A character that already has corporation data on presses Turn on again to add corporation blueprints.';
  const frame44c = /<section class="board" id="m4-4c">[\s\S]*?<\/section>/.exec(M4_HTML)?.[0] ?? '';
  check('PAR-m4-4c: the m4-4c frame\'s info note is the corporation data note plus the Turn on again sentence, the host words (permtext note + again.text)',
    frame44c !== '' && frame44c.includes(`<use href="#i-info"/></svg><span>${`${NOTE_44C} ${AGAIN_44C}`.replace(/>/g, '&gt;')}</span>`)
      && perm.includes(`note: '${NOTE_PLURAL}',`) && perm.includes(`text: '${AGAIN_44C}' }`) && perCharacterNoteText(['esi-corporations.read_blueprints.v1'], ['esi-assets.read_corporation_assets.v1']) === `${NOTE_44C} ${AGAIN_44C}`
      && perCharacterNoteText(['esi-corporations.read_blueprints.v1', 'esi-assets.read_corporation_assets.v1']) === NOTE_PLURAL, frame44c === '' ? 'frame m4-4c not found' : '');
  // Frames m4-2 (structure markets per character), m4-2b (under All read-only scopes), the structure markets row and sentence of
  // m4-4 and the m4-4b ask. Same skeleton as the other frames of that board (PAR-m4-templates covers the whole board); here the words, and the bundle rule of m4-2b.
  const SM_DETAIL = 'Through ESI, only for the characters you turn it on for in Settings > Characters. A structure\u2019s market is readable only by a character that can dock there.';
  const SM_NOTE = 'Allow starts no sign-in. To read the market of a structure, turn on structure markets for a character in Settings > Characters: only that character is re-authorised. Characters on Everything already have it; All read-only scopes does not include it.';
  const asBoard = (x: string): string => x.replace(/>/g, '&gt;').replace(/\u2019/g, '&rsquo;');
  const vs = host('src/vaultservice.ts');
  const SM_BOARD = [
    'Assets: structure markets &middot; off</span><span class="lnk ice" role="button" tabindex="0" aria-label="Turn on structure markets from Assets for ',
    '<span title="Read markets in structures">Assets: structure markets &middot; on</span>', '<span title="Read markets in structures">Assets: structure markets &middot; waiting for the sign-in</span>',
    '<b>NEW: Read markets in structures</b>', `<div class=d>${asBoard(SM_DETAIL)}</div><div class=m>esi-markets.structure_markets.v1</div>`,
    // m4-4: the structure markets tail after corporation data's hint; m4-4b: the group's whole note alone
    `A character that already has corporation data on presses Turn on again to add corporation blueprints. ${asBoard(SM_NOTE).slice('Allow starts no sign-in. '.length)}</span>`,
    `<div class="note" style="margin:8px 0 4px"><svg class="i "><use href="#i-info"/></svg><span>${asBoard(SM_NOTE)}</span></div>`,
    '<h2>Assets asks for markets in structures</h2>', 'to use the new permission. Not now changes nothing.', '<div class="sum"><span class="sl">Asks for</span><span>Read markets in structures</span></div>'];
  check('PAR-p5c-copy: the board\'s structure markets lines, Turn on names, row, detail and notes (m4-2, m4-2b, m4-4, m4-4b) are the host words',
    SM_BOARD.every(w => M4_HTML.includes(w)) && perm.includes(`'${SM_DETAIL}'`) && perm.includes(`'${SM_NOTE}'`) && perm.includes("'structure markets': {")
      && reg.includes('"esi-markets.structure_markets.v1": "structure markets"') && model.includes('`Turn on ${o.group} from ${plugin} for ${c.name}`'),
    SM_BOARD.filter(w => !M4_HTML.includes(w)).join(' | '));
  // m4-2b's caption is the bundle rule: All read-only scopes draws the structure markets line, Everything draws none. The host draws a line for a marked scope
  // the bundle lacks (vaultservice markedFor drops the bundle's scopes), and the read bundle is allRead, which lacks structure_markets (selftest-manifest).
  check('PAR-p5c-allread (m4-2b): the board draws the structure markets line under All read-only scopes; the host drops only the bundle\'s scopes; the re-authorisation for reads drops scopes outside allRead (C3.2)',
    M4_HTML.includes('but the structure markets line IS drawn, because the bundle does not hold esi-markets.structure_markets.v1; only Everything does, and under Everything no line is drawn at all')
      && /<div class="opt on"><span class="rad on" style="margin-top:3px"><\/span><div><b>All read-only scopes<\/b>[\s\S]*?59 permissions<\/div><div class="stl ok">/.test(M4_HTML)
      && vs.includes('PER_CHARACTER.has(s) && !bundle.has(s)') && vs.includes('!(only.reads && !ALL_READ.has(s))')
      && M4_HTML.includes('Allow starts no sign-in; the plugin then calls characters.open for that character, never a bulk re-authorisation (C3.2)'));
}
// 2026-11-09: two boards added to the prompt board page: "several in a row" (the header tag counts the plugin prompts) and the character
// picker with no characters yet (the Add characters button). The page was edited in the Artifact (version 1794187914-f7f7) and saved whole; line 1's sha256 is of the bytes after it.
const OC_VERSION = '1794187914-f7f7';
const OC_HTML = readOr(path.join(SNAP, 'desktop-host-settings-html-2026-11-09.html'));
{
  const m = new RegExp(`^<!-- source: claude-design-artifact design-system version ${OC_VERSION} project/eve-cyno/project/desktop-host-settings\\.html sha256 ([0-9a-f]{64}) -->\\n`).exec(OC_HTML);
  check('PAR-snap-oc: desktop-host-settings starts with its Artifact source comment, and the sha256 is of the rest', m !== null && createHash('sha256').update(OC_HTML.slice(m[0].length)).digest('hex') === m[1]);
  check('PAR-snap-oc-boards: the tag counts the prompts and the empty picker offers Add characters', OC_HTML.includes('<span class="r">Plugin 2 of 7 &middot; 5 more after this</span>') && OC_HTML.includes('<span class="btn lg g">Add characters</span>'));
  const src = fs.readFileSync(path.join(HOST, 'renderer-src', 'prompt.ts'), 'utf8');
  check('PAR-oc-copy: the page words match the boards', src.includes("`Plugin ${p.n} of ${p.of} \\u00b7 ") && src.includes("setLabel(addBtn, 'Add characters')") && !/coming soon/i.test(src));
}
// Plugin sources: the board desktop-host-sources, Artifact version 1795171231-d9af (2026-11-20; 1795045141-0672 of
// 2026-11-19 with the two Install-off buttons as `btn lg dis`). Every `src-*` template is a verbatim fragment of it. The board's `r4-lab`
// class is now a rule of the design's desktop-host.css (appended verbatim to the port), so the templates keep `class="lbl r4-lab"` and nothing is substituted.
const SRC_VERSION = '1795171231-d9af';
const SRC_HTML = readOr(path.join(SNAP, 'desktop-host-sources-html-2026-11-20.html'));
SNAP_HTML.push(SRC_HTML);
{
  const m = new RegExp(`^<!-- source: claude-design-artifact design-system version ${SRC_VERSION} project/eve-cyno/project/desktop-host-sources\\.html sha256 ([0-9a-f]{64}) -->\\n`).exec(SRC_HTML);
  check('PAR-snap-src: desktop-host-sources starts with its Artifact source comment, and the sha256 is of the rest', m !== null && createHash('sha256').update(SRC_HTML.slice(m[0].length)).digest('hex') === m[1]);
  const idx = read(path.join(PAGES, 'index.html'));
  const board = BOARD_WARN(SRC_HTML);
  const css19 = read(path.join(SNAP, 'desktop-host-css-2026-11-19.css'));
  const rule = '.r4-lab { width: 96px; flex: none; color: var(--c-ice); }';
  check('PAR-sources-r4-lab: the design rule is in the 2026-11-19 snapshot and in the host css word for word; no template writes it inline', css19.includes(`\n${rule}\n`) && read(path.join(PAGES, 'desktop-host.css')).includes(`\n${rule}\n`) && !idx.includes('width:96px;flex:none;color:var(--c-ice)') && idx.includes('class="lbl r4-lab"'));
  const templates = [...idx.matchAll(/<template data-t="(src-[\w-]+)">([\s\S]*?)<\/template>/g)].map(x => ({ id: x[1], body: BOARD_WARN(x[2]) }));
  const notBoard = templates.filter(t => !board.includes(t.body)).map(t => t.id);
  check('PAR-sources-board: every src-* template is a verbatim fragment of the sources board', templates.length >= 30 && notBoard.length === 0, `${templates.length} templates; not verbatim: ${notBoard.join(' ')}`);
  check('PAR-sources-board: a template that is not on the board is caught', !board.includes('<div class="slab" id="plugin-sources" data-x="1">'));
  // 2026-11-20: `.btn.dis` keeps `.btn.p`'s ice fill under dimmed text, so an Install-off button is `btn lg dis` (as on every earlier Install-off board), never `btn lg p dis`.
  const installOff = ['src-slab-taken', 'src-slab-removed'].map(id => templates.find(t => t.id === id)?.body ?? '');
  check('PAR-sources-install-off: the id-taken and removed-source Install buttons are btn lg dis on the board and the page, and nothing on either reads btn lg p dis', installOff.every(b => b.startsWith('<div class="slab" style="border-color:color-mix(in srgb,var(--c-ice) 40%,var(--c-line))"><span class="btn lg dis" ')) && !SRC_HTML.includes('btn lg p dis') && !idx.includes('btn lg p dis'));
}
// ---- PAR-ai-board helpers: the board as an element tree, so that a template is compared with the element that carries its hook (not with the board as a string).
type BoardNode = { name: string; start: number; end: number; parent: BoardNode | null; hook: string | null };
function boardNodes(html: string): BoardNode[] {
  // Comments, <style> and <script> are blanked (same length) so that a ">" in a rule or a script is not read as a tag.
  const text = html.replace(/<!--[\s\S]*?-->|<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/g, m => ' '.repeat(m.length));
  const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link']);
  const out: BoardNode[] = [];
  const open: BoardNode[] = [];
  for (const m of text.matchAll(/<(\/?)([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g)) {
    const [whole, close, name, attrs, selfClose] = m;
    if (close === '/') {
      let k = open.length - 1;
      while (k >= 0 && open[k].name !== name) k--; // an unclosed tag (the board has a few) is closed by its parent's end tag
      if (k < 0) continue;
      for (const n of open.splice(k)) n.end = m.index! + whole.length;
      continue;
    }
    const node: BoardNode = { name, start: m.index!, end: m.index! + whole.length, parent: open[open.length - 1] ?? null, hook: /\bdata-t="([^"]*)"/.exec(attrs)?.[1] ?? null };
    out.push(node);
    if (!VOID.has(name) && selfClose !== '/') open.push(node);
  }
  return out;
}
/** Where a template's fragment must be found: the board element carrying `hook` (default: the template's own id), or its `up`-th ancestor (a template of cells lives in the table that holds them; a template whose id is not a hook of the board names the hook of the element it is cut from). */
const AI_ANCHOR: Record<string, { hook: string; up?: number }> = {
  'ai-plugins-wait': { hook: 'ai-plugins' },
  'ai-datakey-none': { hook: 'ai-datakey' },
  'ai-datakey-set': { hook: 'ai-datakey-set', up: 1 },
  'ai-add-narrow': { hook: 'ai-add' },
  'ai-model-filter': { hook: 'ai-model-filter', up: 1 },
  'ai-datakey-error-bad': { hook: 'ai-datakey-error' },
  'ai-limit-line': { hook: 'ai-limit', up: 1 },
  'ai-test-btn-busy': { hook: 'ai-test' },
  'ai-plugins-table': { hook: 'ai-month', up: 1 },
  'ai-plugin-cells': { hook: 'ai-plugin-row', up: 1 },
  'ai-cap-cell': { hook: 'ai-cap-used', up: 2 },
  'ai-cap-none': { hook: 'ai-cap-set', up: 2 },
  'ai-state-off': { hook: 'ai-state-off', up: 1 },
  'ai-notes': { hook: 'ai-bell-note', up: 1 },
  'ai-prices-intro': { hook: 'ai-prices' },
  'ai-prices-table': { hook: 'ai-price-row', up: 1 },
  'ai-price-cells': { hook: 'ai-price-row', up: 1 },
  'ai-price-yours': { hook: 'ai-price-yours', up: 1 },
  'ai-price-edit-cells': { hook: 'ai-price-row', up: 1 },
  'ai-prices-foot': { hook: 'ai-prices' },
  'ai-price-help': { hook: 'ai-err-price', up: 1 },
  'ai-form-head': { hook: 'ai-form-back', up: 1 },
  'ai-form-slab': { hook: 'ai-cancel', up: 2 },
  'ai-fld-url': { hook: 'ai-url', up: 2 },
  'ai-fld-key-saved': { hook: 'ai-key-remove', up: 3 },
  'ai-fld-key-new': { hook: 'ai-key', up: 2 },
  'ai-fld-key-replace': { hook: 'ai-key', up: 3 },
  'ai-fld-key-required': { hook: 'ai-err-key-required', up: 2 },
  'ai-fld-key-bad': { hook: 'ai-err-key-bad', up: 2 },
  'ai-fld-key-replace-bad': { hook: 'ai-err-key-bad', up: 2 },
  'ai-fld-trust': { hook: 'ai-trust', up: 2 },
  'ai-trust-ticked': { hook: 'ai-trust' },
  'ai-trust-help': { hook: 'ai-trust', up: 1 },
  'ai-fld-models': { hook: 'ai-models', up: 2 },
  'ai-fld-models-new': { hook: 'ai-model-add', up: 3 },
  'ai-model-cells': { hook: 'ai-model-row', up: 1 },
  'ai-model-new-help': { hook: 'ai-err-model', up: 1 },
  'ai-fld-default-model': { hook: 'ai-default-model', up: 2 },
  'ai-ffoot': { hook: 'ai-cancel', up: 1 },
  'ai-ffoot-new': { hook: 'ai-cancel', up: 1 },
  'ai-claude-fld-program': { hook: 'ai-claude-path', up: 3 },
  'ai-claude-fld-connection': { hook: 'ai-test', up: 3 },
  'ai-claude-fld-models': { hook: 'ai-claude-models', up: 2 },
  'ai-claude-fld-plugins': { hook: 'ai-claude-plugins-note', up: 2 },
  'ai-claude-fld-privacy': { hook: 'ai-claude-privacy', up: 2 },
  'ai-turns-line-narrow': { hook: 'ai-turns-line' },
};
function aiTemplateFailures(templates: { id: string; body: string }[], board: string, verbatim: (t: { id: string; body: string }) => string): string[] {
  const nodes = boardNodes(board);
  const bad: string[] = [];
  for (const t of templates) {
    const a = AI_ANCHOR[t.id] ?? { hook: t.id };
    const frag = verbatim(t);
    if (t.body.trim() === '' || !/^<[a-z]/.test(t.body.trim())) { bad.push(`${t.id}(empty)`); continue; }
    const rootHook = /^<[a-zA-Z][\w-]*(?:[^>"']|"[^"]*"|'[^']*')*?\bdata-t="([^"]*)"/.exec(t.body)?.[1];
    if (rootHook !== undefined && rootHook !== a.hook) { bad.push(`${t.id}(root hook ${rootHook})`); continue; }
    const hosts = nodes.filter(n => n.hook === a.hook).map(n => { let h: BoardNode | null = n; for (let i = 0; i < (a.up ?? 0) && h; i++) h = h.parent; return h; });
    // The board's scroll bar helper (.sbar, board-only) is not ported: the page's scroller is `.scroll`.
    if (!hosts.some(h => h !== null && board.slice(h.start, h.end).replace(/<span class="sbar">.*?<\/span>/g, '').includes(frag))) bad.push(`${t.id}(not in ${a.hook})`);
  }
  return bad;
}
{ // PAR-ai-board: every ai-* template is a verbatim fragment of the Settings, AI board and uses only its classes and ids
  const idx = read(path.join(PAGES, 'index.html'));
  // The Settings, AI board (2026-10-30) plus the claude-cli boards (2026-10-31; the snapshot sits with the plugin's design files): a template is a fragment of either.
  const CLAUDE_BOARD = readOr(path.join(HOST, '..', 'plugins', 'aichat', 'design', 'settings-ai-claude-cli-2026-10-31.html'));
  const board = DP2_HTML[1] + '\n' + CLAUDE_BOARD + '\n' + DP2_HTML[4];
  // Copy-only divergences (CLAUDE.md "Copy-only exception", each one line in docs/open_design_sync/divergence.md): the page's wording -> the board's wording, compared as the board has it until a bulk backport.
  const COPY_ONLY: [string, string][] = [['Claude Code runs the EVE tools itself. AI Chat shows each tool call as a step, then the sources.', 'Chat only. Plugins show &ldquo;no EVE data in this mode&rdquo;.'], ['Your chat text and the EVE tool results go to Anthropic through your Claude Code. Your Claude Code asks data.eve-cyno.dev for the EVE data. EVE-Cyno logs only', 'Your chat text goes to Anthropic through your Claude Code. EVE-Cyno logs only'], ['2,000 requests a day per IP address (the day ends at 00:00 UTC) and 60 tool', '200 requests a day per IP address (the day ends at 00:00 UTC) and 10 tool'], ['(2,000 requests a day per IP address and 60 tool', '(200 requests a day per IP address and 10 tool']];
  const templates = [...idx.matchAll(/<template data-t="(ai-[\w-]+)">([\s\S]*?)<\/template>/g)].map(m => ({ id: m[1], body: BOARD_WARN(COPY_ONLY.reduce((b, [page, board]) => b.replace(page, board), m[2])) }));
  // A wrapper the board's fragment leaves open (a slab, a table, a field) ends with that many `</div>` the page adds after its children: the rest is verbatim.
  const OPEN: Record<string, number> = {
    'ai-plugins-wait': 1, 'ai-providers': 1, 'ai-providers-narrow': 1, 'ai-plugins': 1, 'ai-plugins-narrow': 1, 'ai-plugins-table': 1, 'ai-prices': 1, 'ai-prices-table': 1,
    'ai-models': 1, 'ai-form-slab': 1, 'ai-fld-models': 2,
  };
  const WANT = [
    'ai-empty', 'ai-plugins-wait', 'ai-plugin-waiting', 'ai-datakey-none', 'ai-datakey-set', 'ai-datakey-error', 'ai-datakey-error-bad',
    'ai-providers', 'ai-providers-narrow', 'ai-limit', 'ai-limit-line', 'ai-add-menu', 'ai-provider-row', 'ai-provider-row-narrow', 'ai-test-btn-busy',
    'ai-test-busy', 'ai-test-ok', 'ai-test-key', 'ai-test-rate', 'ai-test-server', 'ai-test-rejected', 'ai-test-down', 'ai-test-notlocal', 'ai-test-locked', 'ai-test-nomodels', 'ai-test-nokey', 'ai-test-unreadable', 'ai-test-insecure', 'ai-key-pending',
    'ai-plugins', 'ai-plugins-narrow', 'ai-plugins-table', 'ai-plugin-cells', 'ai-cap-cell', 'ai-cap-none', 'ai-state-off', 'ai-plugin-row-narrow', 'ai-cost-partial', 'ai-no-price', 'ai-state-warn', 'ai-state-stop', 'ai-raise-cap', 'ai-plugin-menu', 'ai-switch-note', 'ai-notes', 'ai-cap-note', 'ai-cap-error',
    'ai-prices', 'ai-prices-intro', 'ai-prices-table', 'ai-price-cells', 'ai-price-yours', 'ai-price-edit-cells', 'ai-prices-foot', 'ai-prices-reset-confirm', 'ai-price-new', 'ai-err-price', 'ai-price-help',
    'ai-form-head', 'ai-form-slab', 'ai-fld-url', 'ai-fld-key-saved', 'ai-fld-key-new', 'ai-fld-key-replace', 'ai-fld-key-required', 'ai-fld-key-bad', 'ai-fld-key-replace-bad', 'ai-fld-trust', 'ai-trust-warning', 'ai-trust-ticked', 'ai-trust-help', 'ai-fld-models', 'ai-fld-models-new', 'ai-models',
    'ai-model-cells', 'ai-model-notools', 'ai-model-hand', 'ai-model-remove', 'ai-model-new', 'ai-err-model', 'ai-model-new-help', 'ai-fld-default-model', 'ai-err-trust', 'ai-err-url', 'ai-err-params', 'ai-key-error', 'ai-key-delete-error',
    'ai-key-confirm-remove', 'ai-remove-confirm', 'ai-ffoot', 'ai-ffoot-new',
    'ai-datakey-replace-row', 'ai-datakey-remove-confirm', 'ai-add-narrow', 'ai-model-menu', 'ai-kind-menu', 'ai-model-filter', 'ai-models-cut',
    'ai-claude', 'ai-claude-state', 'ai-claude-consent', 'ai-claude-off-confirm', 'ai-claude-fld-program', 'ai-claude-path-error', 'ai-claude-fld-connection', 'ai-claude-fld-models', 'ai-claude-fld-plugins', 'ai-claude-fld-privacy',
    'ai-test-cli-missing', 'ai-test-cli-shim', 'ai-test-cli-signed-out', 'ai-test-cli-bare', 'ai-estimated',
    'ai-turns-line', 'ai-turns-line-narrow', 'ai-turns-note', 'ai-plugin-turns-saved', 'ai-plugin-turns-error',
  ];
  check('PAR-ai-board: the claude-cli snapshot is present and starts with its source comment', CLAUDE_BOARD.startsWith('<!-- source: claude-design-artifact design-system version 1793464971-dccb '));
  check('PAR-ai-board: the Settings, AI snapshot and the templates are present', board !== '' && WANT.every(id => templates.some(t => t.id === id)) && templates.length === WANT.length, `${templates.length} of ${WANT.length}`);
  const verbatim = (t: { id: string; body: string }): string => {
    const n = OPEN[t.id] ?? 0;
    const closers = '</div>'.repeat(n);
    return t.body.endsWith(closers) ? t.body.slice(0, t.body.length - closers.length) : '\0';
  };
  const failures = aiTemplateFailures(templates, board, verbatim);
  check('PAR-ai-board: every ai-* template is a verbatim fragment of the board element that carries its hook (but for the closing tags of an open wrapper)', failures.length === 0, failures.join(' '));
  // The strictness is itself tested on scratch copies: an empty body, a fragment swapped for another template's (it is somewhere in the board, but not in the element of its hook) and a root hook
  // that is not the template's must each fail.
  {
    const probe = (mutate: (ts: { id: string; body: string }[]) => void): string[] => {
      const copy = templates.map(t => ({ ...t }));
      mutate(copy);
      return aiTemplateFailures(copy, board, verbatim);
    };
    const swap = probe(ts => { const a = ts.find(t => t.id === 'ai-test-key')!, b = ts.find(t => t.id === 'ai-test-rate')!; a.body = b.body; });
    check('PAR-ai-board: a template whose fragment is another template\'s (found elsewhere in the board) is caught', swap.length === 1 && swap[0].startsWith('ai-test-key'), swap.join(' '));
    const swapPlain = probe(ts => { const a = ts.find(t => t.id === 'ai-prices-intro')!, b = ts.find(t => t.id === 'ai-price-help')!; [a.body, b.body] = [b.body, a.body]; });
    check('PAR-ai-board: two templates without a root hook that swap fragments (each is somewhere in the board, not in its own element) are caught', swapPlain.length === 2 && swapPlain.every(x => x.includes('(not in ')), swapPlain.join(' '));
    const empty = probe(ts => { ts.find(t => t.id === 'ai-test-key')!.body = ''; });
    check('PAR-ai-board: a template with an empty body is caught', empty.length === 1 && empty[0].startsWith('ai-test-key'), empty.join(' '));
    const root = probe(ts => { const t = ts.find(t => t.id === 'ai-test-key')!; t.body = t.body.replace('data-t="ai-test-key"', 'data-t="ai-test-rate"'); });
    check('PAR-ai-board: a template whose root hook is not its own is caught', root.length === 1 && root[0].startsWith('ai-test-key'), root.join(' '));
  }
  const boardNames = new Set([...board.matchAll(/class="([^"]*)"/g)].flatMap(m => m[1].split(/\s+/)).concat([...board.matchAll(/\bid="([^"]*)"/g)].map(m => m[1])));
  const foreign = templates.flatMap(t => [...t.body.matchAll(/class="([^"]*)"/g)].flatMap(m => m[1].split(/\s+/)).concat([...t.body.matchAll(/\bid="([^"]*)"/g)].map(m => m[1])).filter(c => c !== '' && !boardNames.has(c)).map(c => `${t.id}:${c}`));
  check('PAR-ai-board: the ai-* templates use only classes and ids of the board', foreign.length === 0, foreign.join(' '));
  // Every ai-* name the page's code mentions is a template or a hook of the board (no invented hook).
  const code = readOr(path.join(HOST, 'renderer-src', 'settings-ai.ts'));
  const hooks = new Set([...board.matchAll(/data-t="(ai-[\w-]+)"/g)].map(m => m[1]));
  const unknown = [...new Set([...code.matchAll(/'(ai-[\w-]+)'/g)].map(m => m[1]))].filter(n => !hooks.has(n) && !templates.some(t => t.id === n));
  check('PAR-ai-board: every ai-* name in settings-ai.ts is a template or a hook of the board', unknown.length === 0, unknown.join(' '));
  const missingTpl = [...new Set([...code.matchAll(/tpl\('(ai-[\w-]+)'\)/g)].map(m => m[1]))].filter(n => !templates.some(t => t.id === n));
  check('PAR-ai-board: every tpl(ai-*) the page clones exists', missingTpl.length === 0, missingTpl.join(' '));
  // "Turns per ask" (a typed field, Artifact version 1794651900-556b): the templates hold the control as the board draws it, and the page shows it only on the row of a plugin whose row carries a valid `askTurns`.
  {
    const tb = (id: string): string => templates.find(t => t.id === id)?.body ?? '';
    const attr = (html: string, a: string): string | undefined => new RegExp(`\\b${a}="([^"]*)"`).exec(html)?.[1];
    const wide = tb('ai-turns-line'), nar = tb('ai-turns-line-narrow');
    const field = (h: string): string => /<span class="inp" data-t="ai-plugin-turns"[^>]*>/.exec(h)?.[0] ?? '';
    check('PAR-turns-line: the line is label, typed field (class inp, spinbutton 1 to 30, described by its hint) and the rule hint; the wide one spans the table, the narrow one the row',
      wide.startsWith('<div data-t="ai-turns-line" style="grid-column:1/-1;') && nar.startsWith('<div data-t="ai-turns-line" style="width:100%;') && wide.includes('>Turns per ask</span>')
      && [[wide, 'turns-hint'], [nar, 'turns-hint-n']].every(([h, id]) => attr(field(h), 'role') === 'spinbutton' && attr(field(h), 'aria-valuemin') === '1' && attr(field(h), 'aria-valuemax') === '30' && attr(field(h), 'aria-valuenow') === '12'
        && attr(field(h), 'aria-describedby') === id && h.includes(`<span class="stl " id="${id}" data-t="ai-plugin-turns-hint"`) && h.includes('>Whole number from 1 to 30. Default 12.</span>') && !field(h).includes('aria-disabled')));
    check('PAR-turns-no-menu: the select and its two menu templates are gone (no combobox, no listbox, no option)',
      !/ai-plugin-turns-menu|ai-plugin-turns-option|role="combobox"/.test(wide + nar) && !templates.some(t => t.id.startsWith('ai-plugin-turns-menu')) && !/openTurnsMenu|TURNS_HINT/.test(readOr(path.join(HOST, 'renderer-src', 'settings-ai.ts'))));
    check('PAR-turns-note: the explanation under the table has the board\'s words; the saved line is role=status, the refusal and failed line role=alert (one template, red, "Enter a whole number from 1 to 30.")',
      tb('ai-turns-note').includes('<span>Turns per ask caps the model turns one AI Chat ask may take before it must answer. Each turn may call data tools. It applies to every provider; with Claude Code, one turn is one Claude Code turn. A change applies to asks started after it.</span>')
      && /^<span class="stl ok"[^>]*role="status"/.test(tb('ai-plugin-turns-saved')) && /^<span class="stl bad"[^>]*role="alert"/.test(tb('ai-plugin-turns-error')) && tb('ai-plugin-turns-error').includes('Enter a whole number from 1 to 30.</span>'));
    check('PAR-turns-table: the plugins table keeps its six columns (the line is an extra cell that spans them)', (tb('ai-plugins-table').match(/class="th2"/g) ?? []).length === 6 && tb('ai-plugins-table').includes('116px 44px 184px 100px 104px minmax(0,1fr)'));
    const code2 = readOr(path.join(HOST, 'renderer-src', 'settings-ai.ts'));
    const fn = (name: string): string => new RegExp(`\\n  (?:async )?function ${name}\\([\\s\\S]*?\\n  }\\n`).exec(code2)?.[0] ?? '';
    const line = fn('turnsLineOf'), setT = fn('setTurns');
    check('PAR-turns-page: the page finds its two functions', line !== '' && setT !== '');
    check('PAR-turns-page: the board\'s words (refusal, off hint, saved and failed lines); the default is 12',
      code2.includes('const TURNS_DEFAULT: AskTurns = TURNS_FIELD_DEFAULT;') && code2.includes("'Turn AI on for AI Chat to change this.'") && code2.includes("'Enter a whole number from 1 to 30.'")
      && code2.includes("`Saved. New AI Chat asks take at most ${n} turns${n === TURNS_DEFAULT ? ', the default' : ''}.`") && code2.includes('`Could not save. Turns per ask stays at ${n}.`'));
    check('PAR-turns-page: a row without a valid askTurns (another plugin, or a value that is not a whole number from 1 to 30) has no control, and the note is drawn only when some row has one',
      /const turnsOf = [^\n]*isTurnsValue\(p\.askTurns\)/.test(code2) && line.includes('const cur = turnsOf(p);') && line.includes('if (cur === null) return null;') && code2.includes("if (v.plugins.some(p => turnsOf(p) !== null)) slab.append($(tpl('ai-turns-note'), '.note'));")
      && (code2.match(/turnsLineOf\(p\)/g) ?? []).length === 2);
    check('PAR-turns-page: only AI off disables the field (aria-disabled, line dimmed, not editable, no events); the provider never does',
      line.includes("const off = p.state === 'revoked';") && line.includes("input.setAttribute('aria-disabled', 'true')") && line.includes('input.readOnly = true;') && line.includes("host.parentElement!.style.opacity = '.55'") && !line.includes('providers'));
    check('PAR-turns-page: the field is a real input in the board\'s span (spinbutton semantics on the input), Enter and blur go to the shared field logic, Escape restores; the refusal is red with aria-invalid',
      line.includes("realInput(host, { label: `Turns per ask for ${p.name}`") && line.includes("e.key === 'Enter'") && line.includes('field.enter(input.value)') && line.includes('field.escape()') && line.includes("addEventListener('blur'") && line.includes('field.blur(input.value)')
      && line.includes("input.setAttribute('aria-invalid', 'true')") && line.includes("'var(--c-bad)'") && line.includes('textAfterIcon(next, TURNS_REFUSED)'));
    check('PAR-turns-page: ArrowUp and ArrowDown edit the typed text by field.step (preventDefault, clamped; the view clears a refusal) and keep aria-valuenow current on input and on every redraw; they never commit',
      line.includes("e.key === 'ArrowUp' || e.key === 'ArrowDown'") && line.includes('field.step(input.value, e.key') && line.includes("addEventListener('input'") && (line.match(/aria-valuenow'?, String\(/g) ?? []).length >= 3 && !/ArrowUp[^\n]*field\.(enter|blur)/.test(line));
    check('PAR-turns-page: a valid change calls ai.plugin.set with askTurns alone (the row on the page may hold an old provider or cap); a refusal sends nothing (the field logic does not call send); a failure leaves the view alone (the field shows the old number) and draws the failed line',
      setT.includes("call('ai.plugin.set', { pluginId: p.pluginId, policy: { askTurns: n } })") && line.includes('send: n => { input.value = String(n); settled(input); setTurns(p, n); }')
      && setT.includes("{ kind: 'failed' }") && !setT.includes('view =') && line.includes("got?.kind === 'saved' && got.n === cur") && code2.includes("from './turnsfield.gen.js'"));
    check('PAR-ai-patch: each of the three ai.plugin.set calls sends only its own field, so the host keeps the saved value of the others', (code2.match(/call\('ai\.plugin\.set'/g) ?? []).length === 3 && (code2.match(/askTurns: n/g) ?? []).length === 1
      && (code2.match(/policy: \{ providers: act \} \}/g) ?? []).length === 1 && (code2.match(/policy: \{ capTokens: cap \} \}/g) ?? []).length === 1);
    check('PAR-ai-patch: a price save sends its own row only, never the list on the page', (code2.match(/call\('ai\.prices\.set'/g) ?? []).length === 2 && code2.includes("call('ai.prices.set', { prices: { [key]: price } })"));
    check('PAR-ai-patch: the wide and the narrow row both choose between "Set a cap" and the field by the cap that was last sent', (code2.match(/capShown\(p\) === null && !capEdit\.has\(p\.pluginId\)/g) ?? []).length === 2);
    // The field logic itself (host/shared/turnsfield.ts), run on every input case: what is sent, what is refused, what Escape and a repeated event do.
    {
      const run = (stored: number, steps: string[]): { sent: number[]; views: string[] } => {
        const sent: number[] = [], views: string[] = [];
        const f = turnsField(stored, { send: n => sent.push(n), view: v => views.push(`${v.value}${v.refused ? '!' : ''}`) });
        for (const st of steps) { const [ev, ...rest] = st.split(':'); if (ev === 'enter') f.enter(rest.join(':')); else if (ev === 'blur') f.blur(rest.join(':')); else f.escape(); }
        return { sent, views };
      };
      const ok = (raw: string, n: number): boolean => { const r = run(12, [`enter:${raw}`, `blur:${raw}`]); return r.sent.length === 1 && r.sent[0] === n && r.views.length === 0; };
      check('PAR-turns-field: a valid typed number is sent once, as that number (Enter, then the blur that follows, send one call); spaces around it are ignored; 1 and 30 pass; 12 typed over 20 is sent as 12 (the host removes the stored field)',
        ok('20', 20) && ok(' 7 ', 7) && ok('1', 1) && ok('30', 30) && ok('09', 9) && run(12, ['enter:012']).sent.length === 0 && run(20, ['enter:12']).sent.join() === '12' && run(12, ['blur:25']).sent.join() === '25');
      const refused = (raw: string): boolean => { const r = run(12, [`enter:${raw}`, `blur:${raw}`]); return r.sent.length === 0 && r.views.length === 2 && r.views.every(v => v === `${raw}!`); };
      check('PAR-turns-field: 1.5, 0, 31, 100, text, a minus sign, an exponent and an empty or blank field are refused (the refusal is drawn) and nothing is sent', ['1.5', '0', '31', '100', 'abc', '-5', '1e1', '', '   ', '2 million', '99999'].every(refused));
      check('PAR-turns-field: any comma (1,5 is the Polish 1.5; 1,0; 2,000; 0,9) and a space inside the number ("1 2") are refused, never read as another number',
        ['1,5', '1,0', '2,000', '0,9', ',5', '1,', '1 2', '1\u00a02'].every(refused) && parseTurnsInput('1,5') === null && parseTurnsInput('1 2') === null && parseTurnsInput(' 12 ') === 12);
      const same = run(12, ['enter:12', 'blur: 12 ']);
      // If later events did nothing after Escape or a same-as-stored text, the field would be left dead: only a send ends the field now.
      check('PAR-turns-field: the stored number typed again (also written as 012) sends nothing, clears a refusal and keeps the field live; Escape puts the stored number back (also after a refusal) and keeps it live',
        same.sent.length === 0 && same.views.join() === '12,12' && run(12, ['enter:0', 'blur:12']).views.join() === '0!,12' && run(12, ['enter:0', 'escape']).views.join() === '0!,12'
        && run(12, ['enter:012', 'enter:20']).sent.join() === '20' && run(12, ['enter:0', 'escape', 'enter:20']).sent.join() === '20' && run(12, ['escape', 'blur:25']).sent.join() === '25'
        && run(12, ['enter:0', 'escape', 'enter:5', 'blur:5']).sent.join() === '5' && run(12, ['escape', 'escape', 'enter:7']).sent.join() === '7');
      check('PAR-turns-field: after a send the sent number is the stored one: the blur after an Enter sends nothing more, another number is sent too (also the old one), Escape goes back to the sent one',
        run(12, ['enter:25', 'enter:26', 'blur:26']).sent.join() === '25,26' && run(12, ['enter:25', 'enter:12']).sent.join() === '25,12' && run(12, ['enter:25', 'enter:0', 'escape', 'blur:25']).views.join() === '0!,25,25' && run(12, ['enter:25', 'enter:0', 'escape', 'blur:25']).sent.join() === '25');
      check('PAR-turns-field: ArrowUp and ArrowDown step the typed value by 1, clamped to 1..30, from the stored number when the text is no number',
        stepTurns('12', 1, 5) === 13 && stepTurns('12', -1, 5) === 11 && stepTurns('30', 1, 5) === 30 && stepTurns('1', -1, 5) === 1 && stepTurns('abc', 1, 5) === 6 && stepTurns('', -1, 5) === 4 && stepTurns('0', 1, 5) === 6 && stepTurns('99', -1, 5) === 4 && stepTurns('30', -1, 5) === 29 && stepTurns('2', -1, 30) === 1);
      const stepRun = (stored: number, steps: string[]): string[] => {
        const views: string[] = [];
        const f = turnsField(stored, { send: () => { views.push('SENT'); }, view: v => views.push(`${v.value}${v.refused ? '!' : ''}`) });
        for (const st of steps) { const [ev, ...rest] = st.split(':'); if (ev === 'enter') f.enter(rest.join(':')); else if (ev === 'up') f.step(rest.join(':'), 1); else if (ev === 'down') f.step(rest.join(':'), -1); }
        return views;
      };
      check('PAR-turns-field: an arrow step after a refusal writes the valid number and clears the refusal view (red border, aria-invalid, refusal line) without sending; after a send it steps from the text in the field',
        stepRun(12, ['enter:0', 'up:0']).join() === '0!,13' && stepRun(12, ['enter:abc', 'down:abc']).join() === 'abc!,11' && stepRun(5, ['enter:99', 'down:99']).join() === '99!,4' && stepRun(12, ['up:30']).join() === '30'
        && stepRun(12, ['enter:25', 'up:25']).join() === 'SENT,26');
      check('PAR-turns-page: the view clears the border, aria-invalid and the refusal line whenever the view is not refused (an arrow step reaches it through field.step)',
        line.includes("host.style.borderColor = v.refused ? 'var(--c-bad)' : '';") && line.includes("else input.removeAttribute('aria-invalid')") && line.includes('let next = base;') && line.includes('if (next !== shown)') && !line.includes('stepTurns'));
      check('PAR-turns-field: after a refusal the field stays editable: a valid number typed next is sent', run(12, ['enter:0', 'enter:18']).sent.join() === '18');
    }
  }
  // The claude-cli Test connection lines: LINE names the board's template for each reason, and FIX is 'path' exactly where the board's line ends with the "Edit path" link.
  {
    const line = (r: string): string | undefined => new RegExp(`\\b${r}: '([\\w-]+)'`).exec(/const LINE[\s\S]*?\n};/.exec(code)?.[0] ?? '')?.[1];
    const fix = (r: string): string | undefined => new RegExp(`\\b${r}: (null|'\\w+')`).exec(/const FIX[\s\S]*?\n};/.exec(code)?.[0] ?? '')?.[1];
    const want: [string, string, boolean][] = [['cli_missing', 'ai-test-cli-missing', true], ['cli_shim', 'ai-test-cli-shim', true], ['cli_signed_out', 'ai-test-cli-signed-out', false], ['cli_bare', 'ai-test-cli-bare', false]];
    const bad = want.filter(([r, hook, link]) => {
      const node = boardNodes(board).find(n => n.hook === hook);
      const frag = node ? board.slice(node.start, node.end) : '';
      const hasLink = /<span class="lnk ice"[^>]*>Edit path<\/span>/.test(frag);
      return line(r) !== hook || hasLink !== link || fix(r) !== (link ? `'path'` : 'null') || !templates.some(t => t.id === hook);
    }).map(([r]) => r);
    check('PAR-ai-board: LINE and FIX of the claude-cli reasons match the board (template per reason, the Edit path link exactly where the board draws it)', bad.length === 0, bad.join(' '));
  }
}
{ // PAR-optional-prompt: the prompt's optional row and note are the optional-permissions board's markup, byte for byte
  const file = path.join(SNAP, 'desktop-host-optional-permissions-html-2026-11-09.html');
  const board = readOr(file);
  SNAP_HTML.push(board);
  const idx = read(path.join(PAGES, 'index.html')), pop = read(path.join(PAGES, 'popout.html'));
  const t = (html: string, id: string): string => new RegExp(`<template data-t="${id}">([\\s\\S]*?)</template>`).exec(html)?.[1] ?? '';
  const m = /^<!-- source: claude-design-artifact design-system version 1794211688-28f3 project\/eve-cyno\/project\/desktop-host-optional-permissions\.html sha256 ([0-9a-f]{64}) -->\n/.exec(board);
  check('PAR-optional-prompt: the snapshot starts with its Artifact source comment, and the sha256 is of the rest', m !== null && createHash('sha256').update(board.slice(m[0].length)).digest('hex') === m[1]);
  check('PAR-optional-prompt: prompt-opt-row and prompt-note are verbatim fragments of the board', ['prompt-opt-row', 'prompt-note'].every(id => t(idx, id) !== '' && board.includes(t(idx, id))));
  check('PAR-optional-prompt: the row has the Optional tag, a switch and the grid columns of the board', t(idx, 'prompt-opt-row').includes('<span class="tag" style="margin-left:8px;vertical-align:1px">Optional</span>') &&
    t(idx, 'prompt-opt-row').includes('<span class="tog on" style="margin-top:2px"></span>') && t(idx, 'prompt-opt-row').startsWith('<div class="req" style="grid-template-columns:28px 1fr auto">'));
  check('PAR-optional-prompt: the pop-out page has the same two templates as the main page', ['prompt-opt-row', 'prompt-note'].every(id => t(pop, id) !== '' && t(pop, id) === t(idx, id)));
  const page = readOr(path.join(__dirname, '..', 'renderer-src', 'prompt.ts'));
  check('PAR-optional-prompt: the page draws the templates and the board\'s words', ["tpl('prompt-opt-row')", "tpl('prompt-note')", "'switch'", 'Allow with ${', "'Not now'", 'It runs without them.', 'It runs without the optional ones.'].every(w => page.includes(w)) &&
    ['Allow with 1 off', 'Not now', 'It runs without them.', 'It runs without the optional ones.', '3 of 4 optional'].every(w => board.includes(w)));
}
{ // PAR-lan: the local-network board is the pulled Artifact file, and the pages carry its words
  const board = readOr(path.join(SNAP, 'desktop-host-local-network-html-2026-12-22.html'));
  const m = /^<!-- source: claude-design-artifact design-system version 1797944311-458f project\/eve-cyno\/project\/desktop-host-local-network\.html sha256 ([0-9a-f]{64}) -->\n/.exec(board);
  check('PAR-lan: the snapshot starts with its Artifact source comment, and the sha256 is of the rest', m !== null && createHash('sha256').update(board.slice(m[0].length)).digest('hex') === m[1]);
  const prompt = readOr(path.join(__dirname, '..', 'renderer-src', 'prompt.ts')), privacy = readOr(path.join(__dirname, '..', 'renderer-src', 'settings-privacy.ts'));
  const say = (page: string, words: string[]) => words.every(w => page.includes(w) && board.includes(w));
  check('PAR-lan-prompt-words', say(prompt, ['access to this computer and your local network']));
  check('PAR-lan-privacy-words', say(privacy, ['restarted its page to use it.', 'restarted its page without it.']));
}
{ // PAR-raillabels: the expandable left rail is the pinned board's CSS block and markup
  const board = readOr(path.join(SNAP, 'desktop-host-rail-labels-html-2026-12-24.html'));
  SNAP_HTML.push(board);
  const m = /^<!-- source: claude-design-artifact design-system version 1798073825-5b76 project\/eve-cyno\/project\/desktop-host-rail-labels\.html sha256 ([0-9a-f]{64}) -->\n/.exec(board);
  check('PAR-raillabels: the snapshot starts with its Artifact source comment, and the sha256 is of the rest', m !== null && createHash('sha256').update(board.slice(m[0].length)).digest('hex') === m[1]);
  const css = /<style>\n(\/\* rail-labels: the block to port[\s\S]*?)<\/style>/.exec(board)?.[1] ?? '';
  for (const [name, sheet] of [['desktop-host.css', read(path.join(PAGES, 'desktop-host.css'))], ['the derived snapshot', read(path.join(SNAP, 'desktop-host-css-2026-10-21.css'))]]) {
    check(`PAR-raillabels-css: ${name} holds the board's block once, verbatim`, css.includes('.rail.open') && sheet.split(css).length === 2);
  }
  // `on`, `hidden` and the board's trailing space are states, not skeleton.
  const norm = (h: string): string => h.replace(/class="([^"]*)"/g, (_a, c: string) => `class="${c.trim().split(/\s+/).filter(x => x !== 'on').join(' ')}"`).replace(/ hidden>/g, '>');
  const idx = read(path.join(PAGES, 'index.html'));
  const hosts = [...idx.replace(/<template[\s\S]*?<\/template>/g, '').matchAll(/<div class="ri host[^"]*"[^>]*><svg[^>]*><use href="[^"]*"\/><\/svg><span class="rname">[^<]*<\/span><\/div>/g)].map(x => x[0]);
  check('PAR-raillabels-markup: the five host items (Home, Characters, Marketplace, Settings, the toggle) are the board\'s', hosts.length === 5 && hosts.every(h => norm(board).includes(norm(h))), `${hosts.length}; ${hosts.filter(h => !norm(board).includes(norm(h))).join(' ')}`);
  const t = (id: string): string => new RegExp(`<template data-t="${id}">([\\s\\S]*?)</template>`).exec(idx)?.[1] ?? '';
  const inner = (h: string): string => h.replace(/^<div[^>]*>/, '').replace(/<\/div>$/, '');
  check('PAR-raillabels-markup: the rail-item template is the board\'s item (icon, name, pip)', inner(t('rail-item')).includes('<span class="rname">') && board.includes(inner(t('rail-item'))), inner(t('rail-item')));
  const moreInner = inner(t('rail-more'));
  check('PAR-raillabels-markup: the More template is the board\'s icon then name', /<\/svg><span class="rname">[^<]*<\/span>$/.test(moreInner) && board.includes(moreInner.replace(/[^>]*<\/span>$/, '')), moreInner);
  const page = read(path.join(__dirname, '..', 'renderer-src', 'page-main.ts'));
  check('PAR-raillabels-words: the toggle\'s titles and icons are the board\'s', ["'Expand sidebar'", "'Collapse sidebar'", "'i-chr'", "'i-chl'"].every(w => page.includes(w) && board.includes(w.slice(1, -1))));
}
{ // PAR-prompt-notice: the small pop-out's notice is the prompt-footer board's pf-s markup, byte for byte, on every host page
  const board = readOr(path.join(SNAP, 'desktop-host-prompt-footer-html-2026-11-10.html'));
  SNAP_HTML.push(board);
  const t = (html: string): string => /<template data-t="prompt-small">([\s\S]*?)<\/template>/.exec(html)?.[1] ?? '';
  const pages = ['index.html', 'popout.html', 'characters.html'].map(n => t(read(path.join(PAGES, n))));
  const m = /^<!-- source: claude-design-artifact design-system version 1794315708-463c project\/eve-cyno\/project\/desktop-host-prompt-footer\.html sha256 ([0-9a-f]{64}) -->\n/.exec(board);
  check('PAR-prompt-notice: the snapshot starts with its Artifact source comment, and the sha256 is of the rest', m !== null && createHash('sha256').update(board.slice(m[0].length)).digest('hex') === m[1]);
  check('PAR-prompt-notice: prompt-small is a verbatim fragment of the board, the same on the three host pages', pages[0] !== '' && board.includes(pages[0]) && pages.every(p => p === pages[0]));
  check('PAR-prompt-notice: the notice has the board\'s words, the trust mark and one button', ['Permission request', '<span class="r">Drawn by EVE-Cyno</span>',
    '<p class="lead">This window is too small to show the request. Answer it in the EVE-Cyno window.</p>', '<span class="btn lg g">Show request</span>'].every(w => pages[0].includes(w)) && (pages[0].match(/class="btn/g) ?? []).length === 1);
  const page = readOr(path.join(__dirname, '..', 'renderer-src', 'prompt.ts'));
  // The same notice code clones esiw-notice for an ESI write confirmation, prompt-small otherwise
  check('PAR-prompt-notice: the page clones the template and asks the host to show the request in the main window',
    /\btpl\((?:[^()]*\? 'esiw-notice' : )?'prompt-small'\)/.test(page) && page.includes("call('prompt.toMain'"));
}
{ // PAR-esiwrite: the ESI write dialog, delete warning and notice are the board's markup, byte for byte, on every host page; the page fills them with text only
  const B2_VERSION = '1794577838-3358';
  const board = readOr(path.join(SNAP, 'desktop-host-esi-write-html-2026-11-13.html'));
  SNAP_HTML.push(board);
  const m = new RegExp(`^<!-- source: claude-design-artifact design-system version ${B2_VERSION} project/eve-cyno/project/desktop-host-esi-write\\.html sha256 ([0-9a-f]{64}) -->\\n`).exec(board);
  check('PAR-snap-b2: desktop-host-esi-write starts with its Artifact source comment, and the sha256 is of the rest', m !== null && createHash('sha256').update(board.slice(m[0].length)).digest('hex') === m[1]);
  const t = (html: string, id: string): string => new RegExp(`<template data-t="${id}">([\\s\\S]*?)</template>`).exec(html)?.[1] ?? '';
  const pages = ['index.html', 'popout.html', 'characters.html'].map(n => read(path.join(PAGES, n)));
  const ids = ['esiw-dialog', 'esiw-undo', 'esiw-notice'];
  check('PAR-esiwrite-templates: esiw-dialog, esiw-undo and esiw-notice are verbatim fragments of the board, the same on the three host pages',
    ids.every(id => t(pages[0], id) !== '' && board.includes(t(pages[0], id)) && pages.every(p => t(p, id) === t(pages[0], id))), ids.filter(id => !(t(pages[0], id) !== '' && board.includes(t(pages[0], id)))).join(' '));
  const dlg = t(pages[0], 'esiw-dialog');
  check('PAR-esiwrite-templates: esiw-dialog is B2-2\'s whole dialog (the replace: every hook the board lists, the Then deletes line above the list)',
    board.includes(`<div class="scrim below">${dlg}</div></div></div></section>\n<section class="board" id="b2-2-l">`)
    && ['esiw-title', 'esiw-lead', 'esiw-sum', 'esiw-name', 'esiw-description', 'esiw-ship', 'esiw-lines', 'esiw-then', 'esiw-source', 'esiw-list', 'esiw-slot', 'esiw-desc-full', 'esiw-line', 'esiw-cancel', 'esiw-confirm'].every(h => dlg.includes(`data-t="${h}"`))
    && dlg.indexOf('data-t="esiw-then"') < dlg.indexOf('data-t="esiw-list"'));
  check('PAR-esiwrite-templates: a modal dialog named by its title and lead; Cancel first in the footer, the confirm button last with data-armed',
    dlg.startsWith('<div class="dlg cmp" role="dialog" aria-modal="true" aria-labelledby="esiw-title-2" aria-describedby="esiw-lead-2" data-t="esiw-dialog"')
    && /<div class="dlg-f"><span class="btn lg n" data-t="esiw-cancel"[^>]*>Cancel<\/span><span class="sp"><\/span><span class="btn lg g" data-t="esiw-confirm" data-armed="true">[^<]*<\/span><\/div><\/div>$/.test(dlg)
    && dlg.includes('aria-label="Every line of the fitting"'));
  check('PAR-esiwrite-templates: esiw-undo is B2-3\'s warning and esiw-notice B2-9\'s notice (the prompt footer board\'s words, one button)',
    t(pages[0], 'esiw-undo') === '<div class="stl warn" data-t="esiw-undo" style="margin:0 0 8px"><svg class="i "><use href="#i-info"/></svg>This cannot be undone here.</div>'
    && t(pages[0], 'esiw-notice').includes('<p class="lead">This window is too small to show the request. Answer it in the EVE-Cyno window.</p>') && (t(pages[0], 'esiw-notice').match(/class="btn/g) ?? []).length === 1
    && t(pages[0], 'esiw-notice').includes('<span class="r">Drawn by EVE-Cyno</span>'));
  check('PAR-esiwrite-css: the two host rules the board proposes (.ew-slot, .ew-line) are in desktop-host.css word for word',
    [9, 10].every(i => { const rule = board.split('\n')[i] ?? ''; return /^\.ew-(slot|line) \{/.test(rule) && read(path.join(PAGES, 'desktop-host.css')).includes(`\n${rule}\n`); }));
  const page = readOr(path.join(__dirname, '..', 'renderer-src', 'prompt.ts'));
  const fn = /\nfunction showEsiWrite\([\s\S]*?\n}\n/.exec(page)?.[0] ?? '';
  check('PAR-esiwrite-text-src: the page finds showEsiWrite, and prompt.ts never writes HTML (no innerHTML, outerHTML, insertAdjacentHTML, document.write)',
    fn !== '' && !/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(page));
  check('PAR-esiwrite-text-src: every string B2 draws goes in through text() or a text node; no template string becomes markup',
    (fn.match(/\btext\(/g) ?? []).length >= 12 && (fn.match(/document\.createTextNode\(w\.texts\.(source|undo)\)/g) ?? []).length === 2 && !/\.(html|innerText)\s*=/.test(fn));
  check('PAR-esiwrite-text-src: both buttons answer through press() (the ARM_MS gate) with the press event\'s isTrusted; Cancel takes the focus first (CD-6)',
    fn.includes("press(cancel, e => answer('deny', e));") && fn.includes("press(confirm, e => answer('allow', e));") && fn.includes("call('prompt.answer', { id: v.id, decision, trusted: e.isTrusted })")
    && fn.includes('cancel.focus({ preventScroll: true }); // the default focus is Cancel'));
  // PR-esiwrite-escape: the ESI write confirmation is a confirmation, so Escape is Cancel; a permission prompt is a consent and Escape does nothing there
  const escapes = fn.match(/'Escape'/g) ?? [];
  check('PR-esiwrite-escape: B2 answers Cancel (deny) on one trusted, non-repeated Escape keydown of the B2 on screen (its session), not during a host-driven title-bar drag, and never in the Saving state (B2-5)',
    escapes.length === 1 && fn.includes("if (e.key !== 'Escape' || e.repeat || !e.isTrusted || hostDragging() || mine !== session) return;")
    && fn.includes("if (!sending) answer('deny', e); // Saving") && fn.includes("const answer = (decision: 'allow' | 'deny', e: Event): void => {\n    if (sending || mine !== session) return;")
    && fn.includes('const busy = (): void => {\n    if (mine !== session) return;\n    sending = true;'));
  const body = (name: string): string => new RegExp(`\\nfunction ${name}\\([\\s\\S]*?\\n}\\n`).exec(page)?.[0] ?? '';
  // Found by PR-esiwrite-host-reload-escape: a press that takes the keyboard focus off the dialog (the page body) must not leave the confirmation without
  // Escape. Its Escape listener is on the document while it is on screen, and its teardown (offResize) removes it; every way it leaves the screen calls
  // that teardown: the prompt gone (sync), the next dialog of any kind (render: the notice, the confirmation, the channel picker, a permission prompt) and its own redraw.
  const rend = body('render');
  check('PR-esiwrite-escape-doc: B2 listens for Escape on the document (one keydown listener, none on the dialog) and its teardown removes that listener',
    fn.includes("document.addEventListener('keydown', onEscape);") && (fn.match(/addEventListener\('keydown'/g) ?? []).length === 1 && !fn.includes("dlg.addEventListener('keydown'")
    && /\n {2}offResize = \(\) => \{[^\n]*document\.removeEventListener\('keydown', onEscape\);[^\n]*offResize = undefined; \};\n/.test(fn));
  check('PR-esiwrite-escape-doc: a key whose target is inside another host dialog\'s scrim is that dialog\'s; the page body, the title bar and B2\'s own scrim are B2\'s',
    fn.includes("if (t instanceof Element && !scrim.contains(t) && t.closest('.scrim') !== null) return;"));
  check('PR-esiwrite-escape-doc: every way B2 leaves the screen runs its teardown first (prompt gone, notice, next B2, channel picker, permission prompt, B2 redrawn)',
    page.includes('if (ui) { const gone = ui.scrim; ui = undefined; leaveScrim(gone); releaseLayer(); offResize?.();') && /if \(v\.notice\) \{\s*offResize\?\.\(\);\s*showNotice\(/.test(rend)
    && /if \(v\.kind === 'esiWrite'\) \{\s*offResize\?\.\(\);\s*showEsiWrite\(/.test(rend) && /if \(v\.kind === 'channels'\) \{\s*offResize\?\.\(\);\s*showChannels\(/.test(rend)
    && rend.includes("offResize?.();\n  window.addEventListener('resize', onResize);") && /^\nfunction showEsiWrite\([^\n]*\n[^\n]*\n[^\n]*\n {2}offResize\?\.\(\);\n/.test(fn));
  check('PR-esiwrite-early-focus: a press on the disarmed confirm button (B2-12, `.btn.dis` takes no pointer) keeps the keyboard focus on Cancel: inside the button\'s box the mousedown is prevented and Cancel focused',
    fn.includes("dlg.addEventListener('mousedown', e => {") && fn.includes("if (sending || !confirm.classList.contains('dis')) return;")
    && fn.includes('const r = confirm.getBoundingClientRect();') && /e\.preventDefault\(\);\n {4}cancel\.focus\(\{ preventScroll: true \}\);\n {2}\}\);/.test(fn));
  const others = ['render', 'showNotice', 'showChannels'].map(body);
  check('PR-esiwrite-escape: Escape on a permission prompt (and the notice, the channel picker) still does nothing: only showEsiWrite reads the Escape key in prompt.ts',
    others.every(b => b !== '' && !b.includes('Escape')) && (page.match(/'Escape'/g) ?? []).length === 1
    && page.includes("import { hostDragging } from './chrome.js';") && /export const hostDragging = \(\): boolean => dragging;/.test(readOr(path.join(__dirname, '..', 'renderer-src', 'chrome.ts'))));
  check('PAR-esiwrite-width: B2 is drawn 680 px wide (B2-10), clamped by sizeTo only in a narrower window',
    /\nconst ESIW_WIDTH = 680;\n/.test(page) && fn.includes('dlg.style.width = `${ESIW_WIDTH}px`;\n  sizeTo(scrim, dlg);'));
  check('PAR-esiwrite-armed: the confirm button is disarmed (dis, aria-disabled, data-armed false) for ARM_MS when drawn, when the window gains the focus and after an answer the host did not count',
    fn.includes("confirm.classList.toggle('dis', !on)") && fn.includes("confirm.setAttribute('aria-disabled', 'true')") && fn.includes('confirm.dataset.armed = String(on)') && fn.includes('}, ARM_MS);')
    && fn.includes('rearm = disarm;') && page.includes("window.addEventListener('focus', () => { if (ui) { arm(); rearm?.(); } });") && /\.catch\(\(\) => \{[\s\S]*?arm\(\);\s*disarm\(\);\s*cancel\.focus/.test(fn));
  check('PAR-esiwrite-busy: B2-5 disables both buttons and the confirm button says the host\'s busy text with aria-busy; the host\'s busy view draws it too',
    fn.includes("confirm.setAttribute('aria-busy', 'true')") && fn.includes('text(confirm, w.texts.busy)') && fn.includes('esiBusy = busy;') && page.includes("latest.esiWrite?.busy === true && !latest.notice) esiBusy?.()"));
  check('PAR-esiwrite-notice: a small pop-out draws esiw-notice with the dialog\'s title, and its button asks for the main window',
    /tpl\(w !== undefined \? 'esiw-notice' : 'prompt-small'\)/.test(page) && page.includes('if (w !== undefined) headerText(dlg, w.texts.title);'));
  check('PAR-esiwrite-delete: a delete draws esiw-undo before the source line and the confirm button as the destructive one (bad), as B2-3',
    fn.includes("tpl('esiw-undo')") && fn.includes('source.before(undo);') && fn.includes("if (w.action === 'delete') confirm.classList.replace('g', 'bad');") && board.includes('<span class="btn lg bad" data-t="esiw-confirm" data-armed="true">Delete</span>'));
  const hooks = new Set([...board.matchAll(/data-t="(esiw-[\w-]+)"/g)].map(x => x[1]));
  const named = [...new Set([...page.matchAll(/'(esiw-[\w-]+)'/g), ...page.matchAll(/data-t="(esiw-[\w-]+)"/g)].map(x => x[1]))];
  check('PAR-esiwrite-hooks: every esiw-* name prompt.ts uses is a hook of the board', named.length >= 10 && named.every(n => hooks.has(n)), named.filter(n => !hooks.has(n)).join(' '));
  const esiw = readOr(path.join(HOST, 'src', 'hostapi', 'esiwrite.ts'));
  check('PAR-esiwrite-copy: the host texts B2 draws are the board\'s words (plus the old ship in the replace line: a repo delta, trust review L1, divergence.md)',
    ['Save to game', 'Delete from game', 'Save and delete old', '>Delete<', '>Cancel<', 'This cannot be undone here.', 'EVE-Cyno read this fitting from the game.', 'Saving&hellip;', 'Every line of the fitting'].every(x => board.includes(x))
    && ["'Delete from game' : 'Save to game'", "'Save and delete old'", "undo: 'This cannot be undone here.'", "'EVE-Cyno read this fitting from the game.'", "'Deleting…' : 'Saving…'",
      '`EVE-Cyno named the ship and every line. The name and description come from ${r.pluginName}.`', '`Then deletes ‘${r.old.name}’ from ${r.characterName}.`',
      '`Then deletes ‘${r.old.name}’ (${r.old.shipName}) from ${r.characterName}.`'].every(x => esiw.includes(x))
    && board.includes('EVE-Cyno named the ship and every line. The name and description come from Fit manager.') && board.includes('Then deletes &lsquo;Shield Gila v2&rsquo; from Character A.'));
}
{ // PAR-channels-board: the channel picker's templates are the board's markup, byte for byte; the page's rows come from them
  const file = path.join(SNAP, 'desktop-host-channels-html-2026-11-01.html');
  const board = readOr(file);
  SNAP_HTML.push(board);
  const idx = read(path.join(PAGES, 'index.html'));
  const t = (id: string): string => new RegExp(`<template data-t="${id}">([\\s\\S]*?)</template>`).exec(idx)?.[1] ?? '';
  check('PAR-channels-board: the snapshot starts with its source comment', board.startsWith('<!-- source: claude-design-artifact design-system version 1793516996-4bf4 project/eve-cyno/project/desktop-host-channels.html sha256 '));
  check('PAR-channels-board: both templates are verbatim fragments of the board', ['channels', 'channels-none'].every(id => t(id) !== '' && board.includes(t(id))));
  check('PAR-channels-board: the sentence and the count are the board\'s', t('channels').includes('The plugin reads only what you tick here.') && t('channels').includes('3 of 32') && t('channels').includes('ch-typed'));
  const page = readOr(path.join(__dirname, '..', 'renderer-src', 'prompt.ts'));
  check('PAR-channels-board: the page draws the board\'s hooks', ['.ch-list', '.ch-filter', '.ch-typed', '.ch-add', '.ch-count', '.ch-none'].every(h => page.includes(h) && board.includes(h.slice(1))));
}
// Copy-only divergences of the ESI access copy (2026-11-07; each one line in docs/open_design_sync/divergence.md): the page's wording -> the board's wording, compared as the board has it until a bulk backport.
const OPT1 = "Fewer permissions on each character's token. When a later plugin needs more, each character it uses signs in again: one browser round per character.";
const OPT2 = 'One sign-in per character, and later plugins that only read never ask again. The token can read more (wallet, assets, contacts, mail, ...); it stays in your keychain on this computer.';
const OPT3 = 'All read-only access, and it also lets EVE-Cyno act in the game: set a waypoint, open a window, save a fit (the fit permission can also delete saved fits). The fewest sign-ins later. Every plugin still needs your permission for it, and each waypoint needs your click.';
const ESI_COPY_STEP3: [string, string][] = [ // the first-run step 3 dialog
  ['The fewest sign-ins later. Every plugin still needs your permission for it, and each waypoint needs your click.', 'The fewest sign-ins later. Every plugin still needs your permission for it, and every action still needs your click.'],
  ['a plugin still needs your permission to use it, and each waypoint needs your click.', 'a plugin still needs your permission to use it, and every waypoint your click.'],
  ['contacts, mail, ...)', 'contacts, mail headers, ...)'],
  ['Change this later in Settings &gt; Characters.', 'Settings, Characters changes it later.'],
];
const ESI_COPY_SET: [string, string][] = [ // the Settings, Characters templates: the wizard's option names and descriptions, the board's own
  ['<b>Only what EVE-Cyno and your plugins need</b>', '<b>Standard</b>'],
  [OPT1, 'What the character overview and the built-in plugins need.'],
  ['<b>All read-only access now</b>', '<b>All read-only scopes</b>'],
  [OPT2, 'Every read scope, opt-in. Write scopes are never part of it; they are asked only when a plugin needs one.'],
  [OPT3, 'Every scope, in-game actions too: set a waypoint, open a window, save a fit (the fit scope can also delete saved fits). Every plugin still needs your permission for it, and every action your click.'],
  ['Back to the default.', 'Standard again.'],
  ['No character loses a permission:', 'No character loses a scope:'], // one word for one thing
  ['Changing this asks characters to sign in again.', 'Switching queues re-authorisation.'],
];
const asBoard = (body: string, copy: [string, string][] = ESI_COPY_STEP3): string => copy.reduce((b, [page, board]) => b.replace(page, board), body);
{ // PAR-esi-board: the first-run step 3 dialog and the Settings, Characters ESI access templates are their boards' markup, byte for byte
  const idx = read(path.join(PAGES, 'index.html'));
  const t = (id: string): string => new RegExp(`<template data-t="${id}">([\\s\\S]*?)</template>`).exec(idx)?.[1] ?? '';
  const [ob, sc1] = N1_HTML;
  check('PAR-esi-board: ob-step3 is the step 3 board\'s dialog (but for the copy divergences)', t('ob-step3') !== '' && ob.includes(`<div class="scrim below">${asBoard(t('ob-step3'))}</div></div></section>`));
  check('PAR-esi-board: set-esi, set-esi-note and set-esi-back are fragments of the Settings, Characters board (but for the copy divergences)', ['set-esi', 'set-esi-note', 'set-esi-back'].every(id => t(id) !== '' && sc1.includes(asBoard(t(id), ESI_COPY_SET))));
  check('PAR-esi-board: the copy divergences are all in use, and a template that differs by one more byte is caught', ESI_COPY_STEP3.every(([page]) => t('ob-step3').includes(page)) && ESI_COPY_SET.every(([page]) => ['set-esi', 'set-esi-back'].some(id => t(id).includes(page))) && !ob.includes(`<div class="scrim below">${asBoard(t('ob-step3')).replace('Fewer permissions', 'Few permissions')}</div></div></section>`));
  const opts = (s: string): number => s.split('<div class="opt').length - 1;
  const THIRD = '<b>Everything, including in-game actions</b>';
  check('PAR-esi-board: three options, the third last, in step 3 and in Settings', opts(t('ob-step3')) === 3 && opts(t('set-esi')) === 3 && t('ob-step3').lastIndexOf('<div class="opt') === t('ob-step3').indexOf(`<div class="opt"><span class="rad" style="margin-top:3px"></span><div>${THIRD}`)
    && t('set-esi').includes(`<div class="opt" style="grid-column:1 / -1"><span class="rad" style="margin-top:3px"></span><div>${THIRD}`));
  // every board of the three pages that draws the choice draws all three (the old two-option block is gone from them)
  const drawn = (s: string): [number, number] => [s.split('<b>All read-only scopes</b>').length - 1 + s.split('<b>All read-only access now</b>').length - 1, s.split(THIRD).length - 1];
  check('PAR-esi-board: every ESI access block on the N1 pages has the third option', N1_HTML.every(s => { const [two, three] = drawn(s); return two > 0 && two === three; }), j2(N1_HTML.map(drawn)));
  check('PAR-esi-board: the step 3 note says what step 2 adds to the sign-in', !ob.includes('is always asked separately') && t('ob-step3').includes('With Map or Intel on, the sign-in also asks to set waypoints'));
}
{ // PAR-dev-board: the four developer templates are the board's markup (each is a verbatim fragment), and use only its classes and ids
  const idx = read(path.join(PAGES, 'index.html'));
  ['pg-dev-slab-off', 'pg-dev-slab-on', 'pg-dev-slab-problem', 'pg-dev-tag'].forEach(id => {
    const b = new RegExp(`<template data-t="${id}">([\\s\\S]*?)</template>`).exec(idx)?.[1] ?? '';
    const names = [...b.matchAll(/class="([^"]*)"/g)].flatMap(m => m[1].split(/\s+/)).concat([...b.matchAll(/\bid="([^"]*)"/g)].map(m => m[1]));
    check(`PAR-dev-board: ${id} is a verbatim fragment of the board, with its classes and ids`, b !== '' && DP2_HTML[0].includes(b) && names.every(c => DP2_HTML[0].includes(c)));
  });
}
// The themes (Appearance) board, saved under its own file name; it joins the class, id and symbol sets below minus its board-only helpers.
const THEMES_HTML = read(path.join(SNAP, 'desktop-host-themes-html-2026-10-20.html'));
const THEMES_BOARD_CLASSES = new Set('at bd-pad ct gp rtbl scheme tc'.split(' '));
const THEMES_BOARD_IDS = new Set('th-status b-roles rt b-density-tokens dt b-contrast ct at g-samples g-accents g-density g-appearance'.split(' '));
const SNAP_DESKTOP_CSS = read(path.join(SNAP, 'desktop-host-css-2026-10-21.css'));
const SNAP_TOKENS_CSS = read(path.join(SNAP, 'tokens-css-2026-10-21.css'));
const APP_HTML = fs.readdirSync(PAGES).filter(f => f.endsWith('.html')).map(f => ({ name: f, text: read(path.join(PAGES, f)) }));
const TS_FILES = walk(path.join(HOST, 'renderer-src'), '.ts').map(f => ({ name: path.relative(HOST, f), text: read(f) }));

// ---- The settings and panel snapshots -----------------------------------------------------------------------------------
B4C_SNAPS.forEach(([n, etag], i) => check(`PAR-snap-b4c: ${n} starts with its source comment and etag ${etag}`,
  B4C_HTML[i].startsWith(`<!-- source: claude-design design-project eve-cyno/project/${n}.html etag ${etag}`)));
// No promotion round (2026-10-21): the stylesheets are derived from the drafts; line 1 of each snapshot names the derivation.
check('PAR-css-etag: the desktop-host.css snapshot names its derivation (etags 1792712057497015, 1792512565386504, 1792510501869518, 1792514661340567, 1792752509214990, 1793055473023300)',
  SNAP_DESKTOP_CSS.startsWith('/* source: derived 2026-10-21 (no promotion step): claude-design design-project desktop-host.css etag 1792712057497015 merged three-way with desktop-host.themes-draft.css etag 1792512565386504 (base desktop-host.css etag 1792510501869518, git merge-file, 0 conflicts), plus the Appearance classes of desktop-host-themes.html etag 1792514661340567; re-derived 2026-10-22 (light mode: the keyboard focus ring on --c-focus) and 2026-10-23 (the ring on every focusable control) and 2026-10-26 (the marketplace states, install and updates block of desktop-host.css etag 1792752509214990, appended verbatim at the end) and 2026-10-27 (the marketplace and update corners block of desktop-host.css etag 1793055473023300, appended verbatim after it) and 2026-10-28 (the .relnotes rule of desktop-host.css, artifact design-system version 1793204998-4947: max-height 208px, font-size 13px, the fade only without [data-fit]) and 2026-11-01 (the top bar portrait block of the map-follow board 3, appended verbatim at the end, plus one .pi img rule) and 2026-11-07 (the Characters, reorder block of desktop-host.css, artifact design-system version 1794057819-80b0, appended verbatim at the end) and 2026-11-09 (contrast, text roles: the colour: var(--c-ice|ok|bad|warn) declarations that draw text now read var(--c-X-text), the .tag and .sbox text through --tt and --st, .tog takes var(--c-line-ctl); the same edit as desktop-host-css-2026-11-09.css, artifact design-system version 1794298176-da68, applied to this derived file, .lk included) and 2026-11-10 (dark contrast and the dialog list fade: .tb.rqs .ctx:not(.rq) takes var(--c-dim-bar), .dlg-l[data-more="true"]::after draws the fade only while more rows lie below; the same edit as desktop-host-css-2026-11-10.css, artifact design-system version 1794303565-5208, applied to this derived file) and 2026-11-13 (the .ew-slot and .ew-line rules of desktop-host-esi-write.html, artifact design-system version 1794577838-3358, appended verbatim at the end) and 2026-11-16 (desktop motion: board lines 49-62, 64-69, 71-77, 91-96, 98-101, 103-105, 112-117 of desktop-motion.html, artifact design-system version 1794694839-62ec, appended verbatim at the end) and 2026-11-18 (desktop motion: the motion block is regenerated from board lines 49-62, 64-71, 73-79, 81-82, 84-93, 95-100, 102-105, 107-109, 111-115, 117-122 of desktop-motion.html, artifact design-system version 1795032757-8b6a, adding the Home reorder, loading, page and tab change, lift and portrait rules; the reorder rule `@media (prefers-reduced-motion: reduce) { .orow.lift, .card.lift { transition: none; } }` is dropped, the board lift line owns the transition at every level) and 2026-11-18 (loading states: the pf-sh sweep of .av.px.ld, its keyframes and its reduced-motion rule are removed from the own rules of the app; the opacity pulse is the only animation of the placeholder) 2026-11-19 (the .r4-lab rule of desktop-host.css, artifact design-system version 1795045141-0672, appended verbatim at the end) and 2026-11-20 (text size: the .seg2 span.dis rule of desktop-host.css, artifact design-system version 1795186963-1f6d, appended verbatim at the end; no cursor, so the not-allowed cursor policy applies) and 2026-12-15 (the Marketplace screenshots block of desktop-host.css, artifact design-system version 1797290496-5ce7, appended verbatim at the end) and 2026-12-24 (the expanded rail block, artifact design-system version 1798067028-e58f, verbatim after .rail .rsep) */\n'));
R5_SNAPS.forEach(([n, etag], i) => check(`PAR-snap-r5: ${n} starts with its source comment and etag ${etag}`, R5_HTML[i].startsWith(`<!-- source: claude-design design-project eve-cyno/project/${n}.html etag ${etag} -->`)));
check('PAR-css-etag: the tokens.css snapshot names its derivation (etag 1792711873477304)',
  SNAP_TOKENS_CSS.startsWith('/* source: derived 2026-10-21 (no promotion step): claude-design design-project tokens.themes-draft.css etag 1792711873477304 as tokens.css; updated 2026-10-22 (light mode: --c-scrim-soft, --c-focus) and 2026-10-23 (the fallback comment); and 2026-11-09 (contrast: the scope rule gains --c-ice-text, --c-ok-text, --c-warn-text, --c-bad-text and --c-line-ctl, taken verbatim from tokens.themes-draft.css, artifact design-system version 1794298176-da68, saved whole as tokens-themes-draft-css-2026-11-09.css; one clause of the package comment) and 2026-11-10 (dark contrast: --c-line-ctl in a dark scheme is --c-fg-dim 72% into --c-void, and the new --c-dim-bar; taken verbatim from tokens.themes-draft.css, artifact design-system version 1794301063-eda0, saved whole as tokens-themes-draft-css-2026-11-10.css) and 2026-11-16 (desktop motion: the motion tokens and levels of desktop-motion.html, artifact design-system version 1794694839-62ec, board lines 30-47, inserted verbatim after the first :root block) */\n'));
check('PAR-css-etag: the themes html snapshot names the Appearance board (etag 1792712575491306)',
  THEMES_HTML.startsWith('<!-- source: claude-design design-project eve-cyno/project/desktop-host-themes.html etag 1792712575491306'));

// ---- verbatim CSS --------------------------------------------------------------------------------------------------
function withoutHeaderAndGallery(css: string): string {
  const out: string[] = [];
  let skip = false;
  css.split('\n').forEach((line, i) => {
    if (i === 0) return; // the source comment
    if (line === '/* ---------- gallery ---------- */') { skip = true; return; }
    if (skip && line.startsWith('/* ----------')) skip = false;
    if (!skip) out.push(line);
  });
  return out.join('\n');
}
const sameButFinalNewline = (a: string, b: string) => a.replace(/\n$/, '') === b.replace(/\n$/, '');
check('PAR-css-verbatim: snapshot line 1 is the source comment', SNAP_DESKTOP_CSS.startsWith('/* source: '));
check('PAR-css-verbatim: desktop-host.css = snapshot minus line 1 and gallery',
  sameButFinalNewline(read(path.join(PAGES, 'desktop-host.css')), withoutHeaderAndGallery(SNAP_DESKTOP_CSS)));
check('PAR-css-verbatim: no gallery selector left', !/\.g-head|\.g-nav|\.board\b/.test(read(path.join(PAGES, 'desktop-host.css'))));
check('PAR-tokens-verbatim: tokens.css = snapshot minus line 1', sameButFinalNewline(read(path.join(PAGES, 'tokens.css')), withoutHeaderAndGallery(SNAP_TOKENS_CSS)));

// ---- desktop motion (board 8b6a): the snapshot, the host CSS port, the Motion slab template ------------------------------
const MOTION_SRC = '<!-- source: claude-design-artifact design-system version 1795032757-8b6a project/eve-cyno/project/desktop-motion.html sha256 87cafa421eb3d8f2274ea5bfb7cd84e41f3ebf45a4718842c442ef0076c61fa8 -->\n';
const MOTION_HEADER = '/* ---------- Desktop motion (desktop-motion.html, artifact design-system version 1795032757-8b6a; board lines 49-62, 64-71, 73-79, 81-82, 84-93, 95-100, 102-105, 107-109, 111-115, 117-122, appended verbatim) ---------- */';
const SNAP_MOTION = read(path.join(SNAP, 'desktop-motion-html-2026-11-18.html'));
const MOTION_BODY = SNAP_MOTION.slice(SNAP_MOTION.indexOf('\n') + 1); // board line N is MOTION_LINES[N - 1]
const MOTION_LINES = MOTION_BODY.split('\n');
check('PAR-snap-motion: the motion board snapshot starts with its source comment, the sha256 is of the rest',
  SNAP_MOTION.startsWith(MOTION_SRC) && createHash('sha256').update(MOTION_BODY).digest('hex') === '87cafa421eb3d8f2274ea5bfb7cd84e41f3ebf45a4718842c442ef0076c61fa8');
{
  const HOST_CSS = read(path.join(PAGES, 'desktop-host.css'));
  const TOK_CSS = read(path.join(PAGES, 'tokens.css'));
  const styleStart = MOTION_LINES.indexOf('<style id="mo-motion">');
  const styleEnd = MOTION_LINES.indexOf('</style>', styleStart);
  const styleLines = new Set(MOTION_LINES.slice(styleStart + 1, styleEnd));
  const rangeLines = (a: number, b: number): string[] => MOTION_LINES.slice(a - 1, b);
  const HOST_RANGES: [number, number][] = [[49, 62], [64, 71], [73, 79], [81, 82], [84, 93], [95, 100], [102, 105], [107, 109], [111, 115], [117, 122]];
  const hostLines = HOST_CSS.split('\n');
  const hi = hostLines.indexOf(MOTION_HEADER);
  const SRC_HEADER = '/* ---------- Plugin sources dialogs: label cell of a summary row, moved here from desktop-host-boards.css so the port ships it ---------- */';
  const si = hostLines.indexOf(SRC_HEADER); // the .r4-lab rule follows the motion block under its own header
  const block = hi < 0 ? [] : hostLines.slice(hi + 1, si > hi ? si : undefined);
  const blockBad = (lines: string[]): string[] => lines.filter(l => l.trim() !== '' && !styleLines.has(l));
  check('PAR-motion-css: desktop-host.css holds the motion block under its header, then the sources rule', hi > 0 && si > hi && hostLines.indexOf(MOTION_HEADER, hi + 1) < 0);
  check('PAR-motion-css: every line of the block is a line of the board style block', block.length > 0 && blockBad(block).length === 0, blockBad(block).slice(0, 3).join(' | '));
  // Equality, not membership: the block holds exactly the joined board ranges, in order, none missing, none extra (blank lines between the groups are layout only).
  const expectHost = HOST_RANGES.flatMap(([a, b]) => rangeLines(a, b)).filter(l => l.trim() !== '');
  const gotHost = block.filter(l => l.trim() !== '');
  const firstDiff = gotHost.findIndex((l, i) => l !== expectHost[i]);
  check('PAR-motion-css: the desktop-host.css block equals the board ranges 49-62, 64-71, 73-79, 81-82, 84-93, 95-100, 102-105, 107-109, 111-115, 117-122, line for line',
    gotHost.length === expectHost.length && firstDiff < 0, `${gotHost.length}/${expectHost.length} lines, first difference at ${firstDiff}`);
  check('PAR-motion-css: tokens.css holds the board range 30-47 as one contiguous run', TOK_CSS.includes(rangeLines(30, 47).join('\n')));
  // Ported motion rules: .mo-move; .mo-page, .spage[data-rev], .snav-mark; .wait, .skel, .empty. `.skel` and `.empty` also exist outside the block, so only the block is tested for them; tokens.css never holds a page rule.
  const PAGE_RULES = /\.mo-page\b|\.snav-mark\b/;
  const NOW_BLOCK = ['.tiles .tile.mo-move {', '.main > .mo-page { animation:', '.main > .mo-page { flex: 1;', '.main > .mo-page > * { position: relative; }', '.spage[data-rev] {', '.spage[data-rev="b"] {', '.snav:has(> .snav-mark) .si.on {', '.snav-mark {', '.wait {', '.skel {', '.av.px.ld {', '.empty {', '.orow.lift, .card.lift {'];
  check('PAR-motion-css: the M2, M3, M7 and O4 rules are in the block, and no page rule sits in tokens.css', NOW_BLOCK.every(s => block.some(l => l.startsWith(s))) && !PAGE_RULES.test(TOK_CSS), NOW_BLOCK.filter(s => !block.some(l => l.startsWith(s))).join(' | '));
  // The app's own portrait sweep (`pf-sh`, a `background-position` loop that paints every frame) and its reduced-motion rule are gone; the board's line 115 pulses `.av.px.ld` by opacity.
  // The one mention left is the board's comment on its own lift line (line 72, verbatim).
  const pfOutside = hostLines.filter((l, i) => (hi < 0 || i < hi) && /pf-sh|\.av\.px\.ld\s*\{\s*animation:\s*none/.test(l));
  check('PAR-motion-css: the app\'s pf-sh sweep and its reduced-motion rule are gone from the rules above the block', hi > 0 && pfOutside.length === 0, pfOutside.join(' | '));
  const at1 = block.findIndex(l => l.includes('var(--ease-out)'));
  const mutated = block.map((l, i) => (i === at1 ? l.replace('var(--ease-out)', 'var(--ease-oux)') : l));
  check('PAR-motion-css: a block line changed by one byte is caught', at1 >= 0 && blockBad(mutated).length === 1, String(blockBad(mutated).length));
  // The same for a line added later (`.wait`): one byte off and the membership and the equality checks both see it.
  const atNew = block.findIndex(l => l.startsWith('.wait {'));
  const mutatedNew = block.map((l, i) => (i === atNew ? l.replace('linear', 'linex') : l));
  check('PAR-motion-css: a one-byte change of a later-slice line (.wait) is caught', atNew >= 0 && blockBad(mutatedNew).length === 1 && mutatedNew.filter(l => l.trim() !== '').some((l, i) => l !== expectHost[i]), String(blockBad(mutatedNew).length));
  const mutHost = mutated.filter(l => l.trim() !== '');
  check('PAR-motion-css: the equality check catches a one-byte change and a dropped line', mutHost.some((l, i) => l !== expectHost[i]) && gotHost.slice(1).some((l, i) => l !== expectHost[i]));
}

// The Home first-start tile draws the motion board's `m7-wait` wrapper byte for byte with the Home board's line widths (70, 95, 80, 60), and the two copies of the loading panel are one template.
{
  const wrap = MOTION_BODY.match(/<template id="m7-wait">(<div class="wait"[^>]*>)/)?.[1] ?? '';
  const idxHtml = read(path.join(PAGES, 'index.html')), popHtml = read(path.join(PAGES, 'popout.html'));
  const tileFirst = idxHtml.match(/<template data-t="tile-first">([\s\S]*?)<\/template>/)?.[1] ?? '';
  const inner = tileFirst.match(/<div class="wait"[^>]*>([\s\S]*?)<\/div><div class="sbox">/)?.[1] ?? '';
  const widths = [...inner.matchAll(/<div class="skel" style="width:(\d+)%/g)].map(m => m[1]).join();
  check('PAR-m7-wait: tile-first holds the board\'s .wait wrapper byte for byte around four skeleton lines of 70, 95, 80 and 60 %',
    wrap !== '' && tileFirst.includes(wrap + '<div class="skel"') && widths === '70,95,80,60' && (inner.match(/<div class="skel"/g) ?? []).length === 4, JSON.stringify([wrap, widths]));
  const panel = (h: string): string => h.match(/<template data-t="panel-loading">[\s\S]*?<\/template>/)?.[0] ?? '';
  check('PAR-m7-wait: panel-loading is one template in index.html and popout.html, and it carries .wait', panel(idxHtml) !== '' && panel(idxHtml) === panel(popHtml) && /<div class="hp wait">/.test(panel(idxHtml)));
}

// ---- Text size boards (Artifact version 1795203991-42e9): the Settings slab board and the wizard's Text size step board ----------------------
// The 2026-11-20 snapshot of desktop-text-size.html (version 1795186963-1f6d) stays as it was; the -b snapshot is the board after the growth line
// went into frame 4 (110 % chosen, 150 % greyed). Line 1's sha256 is of the bytes after it. Both boards feed the class and id sets (PAR-ts-classes).
const TSB_VERSION = '1795203991-42e9';
const TSB_SNAPS: Array<[string, string, string]> = [
  ['desktop-text-size', 'desktop-text-size-html-2026-11-20-b.html', '27e7f37211f67b50864d46d142aa71bafe06895fc19af414e8584db8aefd3f11'],
  ['desktop-onboarding-text-size', 'desktop-onboarding-text-size-html-2026-11-20.html', '02b2a7606ea7284b9259e5a2ac848ab513c9ae099ccefedd7ef1b0b9b149753a'],
];
const TSB_HTML = TSB_SNAPS.map(([, f]) => readOr(path.join(SNAP, f)));
SNAP_HTML.push(...TSB_HTML);
TSB_SNAPS.forEach(([n, , sha], i) => {
  const text = TSB_HTML[i], nl = text.indexOf('\n');
  check(`PAR-snap-tsb: ${n} starts with its source comment and version ${TSB_VERSION}, and the sha256 is of the rest`,
    text.slice(0, nl) === `<!-- source: claude-design-artifact design-system version ${TSB_VERSION} project/eve-cyno/project/${n}.html sha256 ${sha} -->` && createHash('sha256').update(text.slice(nl + 1)).digest('hex') === sha);
});
// The permissions window board (Artifact version 1795986362-0a03, 2026-11-29): the one window for every permission ask. It feeds the class and id sets (PAR-ts-classes); its `.pa-*` rules are board-only
// styles inline in the board, appended to desktop-host.css (and its derived snapshot). Line 1's sha256 is of the bytes after it; the same file is in eve-cyno-web's docs/open_design_sync.
const PA_VERSION = '1795986362-0a03', PA_SHA = '6ab1308b74bdb5acf2aa0893b467cc71a1e84b3f10224008205ad8a918dd4fef';
const PA_HTML = readOr(path.join(SNAP, 'desktop-host-permissions-all-html-2026-11-29.html'));
SNAP_HTML.push(PA_HTML);
{
  const nl = PA_HTML.indexOf('\n');
  check(`PAR-snap-pa: desktop-host-permissions-all starts with its source comment and version ${PA_VERSION}, and the sha256 is of the rest`,
    PA_HTML.slice(0, nl) === `<!-- source: claude-design-artifact design-system version ${PA_VERSION} project/eve-cyno/project/desktop-host-permissions-all.html sha256 ${PA_SHA} -->` && createHash('sha256').update(PA_HTML.slice(nl + 1)).digest('hex') === PA_SHA);
}
// The Marketplace screenshots board (2026-12-15, Artifact version 1797290496-5ce7): the gallery templates (s-tpl), the design desktop-host.css whose last block is the gallery CSS, and the Updates board with the
// screenshots clause of the "Check for updates" subtitle. The CSS moved to 1797296751-e11d on 2026-12-15 for the failed-view height cap. Each line 1 carries the sha256 of the bytes after it (the same files are in eve-cyno-web's docs/open_design_sync).
const SHOTS_VERSION = '1797290496-5ce7';
const SHOTS_SHA = 'be2849d0263abd2800dbbbc15a4f87b015b011e3d67f08a538114bb60e938015';
const SHOTS_CSS_VERSION = '1797296751-e11d';
const SHOTS_CSS_SHA = '8753eda88732330b5faa9ede4d8dfea958d5f54e15cb3a9f9ced2746515a3f44';
const UPD_SHOTS_VERSION = '1797290496-5ce7';
const UPD_SHOTS_SHA = '5bf00430f1fcae06e26f04102270622fd0a8527ad671f77a0853a7d4509f4ea0';
const SHOTS_HTML = readOr(path.join(SNAP, 'desktop-host-marketplace-shots-html-2026-12-15.html'));
const SHOTS_CSS = readOr(path.join(SNAP, 'desktop-host-css-2026-12-15.css'));
const UPD_SHOTS_HTML = readOr(path.join(SNAP, 'desktop-host-settings-updates-html-2026-12-15.html'));
SNAP_HTML.push(SHOTS_HTML, UPD_SHOTS_HTML);
{
  const pin = (name: string, text: string, file: string, version: string, sha: string, open: string, close: string): void => {
    const nl = text.indexOf('\n');
    check(`PAR-snap-${name}: ${file} starts with its source comment and version ${version}, and the sha256 is of the rest`,
      text.slice(0, nl) === `${open} source: claude-design-artifact design-system version ${version} project/eve-cyno/project/${file} sha256 ${sha} ${close}` && createHash('sha256').update(text.slice(nl + 1)).digest('hex') === sha);
  };
  pin('shots', SHOTS_HTML, 'desktop-host-marketplace-shots.html', SHOTS_VERSION, SHOTS_SHA, '<!--', '-->');
  pin('shots-css', SHOTS_CSS, 'desktop-host.css', SHOTS_CSS_VERSION, SHOTS_CSS_SHA, '/*', '*/');
  pin('upd-shots', UPD_SHOTS_HTML, 'desktop-host-settings-updates.html', UPD_SHOTS_VERSION, UPD_SHOTS_SHA, '<!--', '-->');
}
{ // PAR-ob-ts skeleton: the board's frames are what the page's templates are compared with; until the page has `ob-textsize` the template side is pending
  const OB = TSB_HTML[1];
  const frames = [...OB.matchAll(/<section class="board" id="(b-[a-z0-9-]+)">/g)].map(m => m[1]);
  check('PAR-ob-ts: the wizard board draws its four frames (step 1 at 100 and 150 %, step 1 that does not fit, Welcome at 150 %)', j2(frames) === j2(['b-step1-100', 'b-step1-150', 'b-step1-nofit', 'b-step2-150']), frames.join(' '));
  const notes = [...OB.matchAll(/<p class="note2" style="margin:12px 0 0">([^<]*)</g)].map(m => m[1]);
  const GROWS = " The window's smallest size grows with the text.";
  check('PAR-ob-ts: the Text size note of frames 1-3 is the Settings slab note (without its first sentence) plus the growth line and the too-small reason, then the pointer to Settings',
    notes.length === 4 && notes[0].endsWith('Ctrl+0 resets it. Change it any time in Settings &gt; Appearance.') && notes[1] === notes[0].replace(' Change it any time', `${GROWS} Change it any time`)
    && notes[2] === notes[1].replace(' Change it any time', ' This display is too small for 150 %. Change it any time'), notes.join(' | ').slice(0, 120));
  const idxHtml = readOr(path.join(PAGES, 'index.html'));
  const tplOf = (n: string): string => new RegExp(`<template data-t="${n}">([\\s\\S]*?)</template>`).exec(idxHtml)?.[1] ?? '';
  const dlgOf = (sec: string): string => new RegExp(`<section class="board" id="${sec}">[\\s\\S]*?<div class="scrim below">(<div class="dlg">[\\s\\S]*?)</div></div></div></div></div></section>`).exec(OB)?.[1] ?? '';
  const HOOK = / data-ts-(?:set="\d+"|src|desc|note)(?=[ >])/g; // the repo-only hooks (wireTextSize / paintTextSize bind to them)
  const f1 = dlgOf('b-step1-100'), f4 = dlgOf('b-step2-150');
  const ts = tplOf('ob-textsize'), w = tplOf('ob-step1');
  check('PAR-ob-ts: ob-textsize is frame 1\'s dialog byte for byte but for the repo-only hooks (five data-ts-set, data-ts-src, data-ts-desc, data-ts-note)',
    f1 !== '' && ts !== '' && ts.replace(HOOK, '') === f1 && (ts.match(HOOK) ?? []).length === 8 && ['set="90"', 'set="100"', 'set="110"', 'set="125"', 'set="150"', 'src', 'desc', 'note'].every(h => ts.includes(` data-ts-${h}`)));
  check('PAR-ob-ts: ob-step1 (Welcome) is frame 4\'s dialog byte for byte: step 2 of 5, five bars, Skip setup, Back, Continue', f4 !== '' && w === f4 && w.includes('step 2 of 5') && w.includes('Back</span><span class="btn lg g">Continue'));
  check('PAR-ob-ts: a template that differs by one byte is caught, and a missing hook too', ts !== '' && ts.replace('Text size</h2>', 'Text size </h2>').replace(HOOK, '') !== f1 && ts.replace(' data-ts-note', '').match(HOOK)?.length === 7 && w.replace('Skip setup', 'Skip  setup') !== f4);
  { // the wizard's note is TS_KEEPS + the control's tail + TS_POINTER: composed from the module's own strings, it is each frame's whole note
    const ctl = readOr(path.join(HOST, 'renderer-src', 'textsize-control.ts')), ob = readOr(path.join(HOST, 'renderer-src', 'onboarding.ts'));
    const keeps = /const TS_KEEPS = '([^']*)';/.exec(ctl)?.[1], grows = /const TS_GROWS = "([^"]*)";/.exec(ctl)?.[1], pointer = /const TS_POINTER = '([^']*)';/.exec(ctl)?.[1];
    const dec = (x: string): string => x.replace(/&gt;/g, '>');
    const tooSmall = ' This display is too small for 150 %.';
    check('PAR-ob-ts: the page composes the note of frames 1-3 whole (TS_KEEPS, the growth line, the too-small reason, TS_POINTER) and the page builds it that way',
      keeps !== undefined && grows !== undefined && pointer !== undefined && dec(notes[0]) === keeps + pointer && dec(notes[1]) === keeps + grows + pointer && dec(notes[2]) === keeps + grows + tooSmall + pointer
      && ob.includes('TS_KEEPS + paintTextSize(dlg, v) + (v?.readOnly ? ` ${TS_LOCKED}` : TS_POINTER)') && f1.includes(`>${notes[0]}<`) && ts.includes(`>${notes[0]}<`), notes[0].slice(0, 60));
    check('PAR-ob-ts: a note that differs by one character is caught', keeps !== undefined && pointer !== undefined && dec(notes[0]) !== (keeps + pointer).replace('Ctrl+0', 'Ctrl+O'));
  }
}

// ---- classes -------------------------------------------------------------------------------------------------------
const classAttrs = (html: string): string[] =>
  [...html.matchAll(/\sclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`=<>]+))/g)].flatMap(m => (m[1] ?? m[2] ?? m[3]).split(/\s+/).filter(Boolean));
const cssClasses = (css: string): string[] => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/\.([A-Za-z_][\w-]*)/g)].map(m => m[1]);
const snapClasses = new Set<string>([...SNAP_HTML.flatMap(classAttrs), ...classAttrs(THEMES_HTML).filter(c => !THEMES_BOARD_CLASSES.has(c)), ...cssClasses(SNAP_DESKTOP_CSS), ...cssClasses(SNAP_TOKENS_CSS)]);

const appHtmlClasses = APP_HTML.flatMap(p => classAttrs(p.text).map(c => ({ file: p.name, c })));
const unknownHtml = appHtmlClasses.filter(x => !snapClasses.has(x.c));
check('PAR-classes: every class in the app pages is in a snapshot', unknownHtml.length === 0, unknownHtml.slice(0, 5).map(x => `${x.file}:${x.c}`).join(' '));

// Class names set from TypeScript: every string literal on the right-hand side of className =/+=, in setAttribute('class', ...),
// and in classList.add/remove/toggle/replace. A template literal with ${...} is dynamic: its static fragments are checked, and
// the line must say `// class-from-table` (the value comes from a literal lookup table); anything else is a violation.
// One statement per line (the right-hand side runs to `;` or the line end).
type TsClasses = { whole: string[]; fragments: string[]; dynamic: string[] };
function tsClassTokens(text: string): TsClasses {
  const out: TsClasses = { whole: [], fragments: [], dynamic: [] };
  const lit = /'([^'\\\n]*)'|"([^"\\\n]*)"|`([^`\\]*)`/g;
  const take = (region: string, line: string) => {
    for (const m of region.matchAll(lit)) {
      const tpl = m[3];
      if (tpl !== undefined && tpl.includes('${')) {
        if (!line.includes('// class-from-table')) out.dynamic.push(line.trim());
        const parts = tpl.split(/\$\{[^}]*\}/);
        parts.forEach((part, i) => {
          const toks = part.split(/\s+/).filter(Boolean);
          toks.forEach((t, j) => {
            const touchesNext = i < parts.length - 1 && j === toks.length - 1 && /\S$/.test(part);
            const touchesPrev = i > 0 && j === 0 && /^\S/.test(part);
            if (touchesNext || touchesPrev) { if (touchesNext && !touchesPrev) out.fragments.push(t); } else out.whole.push(t);
          });
        });
      } else out.whole.push(...(m[1] ?? m[2] ?? m[3]).split(/\s+/).filter(Boolean));
    }
  };
  // Whole-text matching (a statement may span lines); the marker is looked for on every source line the match spans.
  const spanned = (m: RegExpMatchArray): string => {
    const start = text.lastIndexOf('\n', m.index!) + 1;
    const nl = text.indexOf('\n', m.index! + m[0].length);
    return text.slice(start, nl < 0 ? text.length : nl);
  };
  for (const m of text.matchAll(/classList\.(?:add|remove|toggle|replace)\(([^)]*)\)/g)) take(m[1], spanned(m));
  for (const m of text.matchAll(/className\s*\+?=(?!=)\s*([^;]*)/g)) take(m[1], spanned(m));
  for (const m of text.matchAll(/setAttribute\(\s*['"]class['"]\s*,([^;]*)/g)) take(m[1], spanned(m));
  return out;
}
const tsAnalysis = TS_FILES.map(f => ({ file: f.name, ...tsClassTokens(f.text) }));
const tsClasses = tsAnalysis.flatMap(f => f.whole.map(c => ({ file: f.file, c })));
const snapList = [...snapClasses];
const unknownTs = [
  ...tsClasses.filter(x => !snapClasses.has(x.c)).map(x => `${x.file}:${x.c}`),
  ...tsAnalysis.flatMap(f => f.fragments.filter(t => !snapList.some(c => c.startsWith(t))).map(t => `${f.file}:${t}${'$'}{}`)),
];
check('PAR-ts-classes: every class set from TypeScript is in a snapshot', unknownTs.length === 0, unknownTs.slice(0, 5).join(' '));
const dynamicTs = tsAnalysis.flatMap(f => f.dynamic.map(l => `${f.file}: ${l}`));
check('PAR-ts-classes: dynamic class names come from a literal table (// class-from-table)', dynamicTs.length === 0, dynamicTs.slice(0, 3).join(' | '));
{
  const x = (src: string) => tsClassTokens(src);
  const j = JSON.stringify;
  check('PAR-ts-classes: extractor classList add/remove/toggle', j(x(`a.classList.add('x y'); c.classList.toggle('w', on); d.classList.remove("v")`).whole) === '["x","y","w","v"]');
  check('PAR-ts-classes: extractor classList.replace', j(x(`a.classList.replace('a', 'invented')`).whole) === '["a","invented"]');
  check('PAR-ts-classes: extractor className =', j(x(`b.className = "z";`).whole) === '["z"]');
  check('PAR-ts-classes: extractor className = ternary', j(x(`e.className = on ? 'tile invented' : 'tile';`).whole) === '["tile","invented","tile"]');
  check('PAR-ts-classes: extractor className +=', j(x(`e.className += ' invented';`).whole) === '["invented"]');
  check('PAR-ts-classes: extractor setAttribute class', j(x(`e.setAttribute('class', 'invented')`).whole) === '["invented"]');
  const t = x('e.className = `c-${k} tile`;');
  check('PAR-ts-classes: extractor template literal', j(t.whole) === '["tile"]' && j(t.fragments) === '["c-"]' && t.dynamic.length === 1);
  check('PAR-ts-classes: class-from-table comment allows a template', x('e.className = `c-${k}`; // class-from-table').dynamic.length === 0);
  check('PAR-ts-classes: extractor multi-line classList.add', j(x("el.classList.add(\n 'tile',\n 'invented',\n);").whole) === '["tile","invented"]');
  check('PAR-ts-classes: extractor className on the next line', j(x("el.className =\n 'invented';").whole) === '["invented"]');
  check('PAR-ts-classes: extractor multi-line ternary', j(x("el.className = on\n ? 'tile invented'\n : 'tile';").whole) === '["tile","invented","tile"]');
  check('PAR-ts-classes: marker on a later line of a multi-line statement', x("el.className =\n `c-${k}`; // class-from-table").dynamic.length === 0);
  check('PAR-ts-classes: === is not an assignment', x(`if (e.className === 'q') {}`).whole.length === 0);
}

// ---- ids -----------------------------------------------------------------------------------------------------------
const idsOf = (html: string): string[] => [...html.matchAll(/\sid\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`=<>]+))/g)].map(m => m[1] ?? m[2] ?? m[3]);
const snapIds = new Set([...SNAP_HTML.flatMap(idsOf), ...idsOf(THEMES_HTML).filter(id => !THEMES_BOARD_IDS.has(id))]);
const unknownIds = APP_HTML.flatMap(p => idsOf(p.text).filter(id => !snapIds.has(id)).map(id => `${p.name}:${id}`));
check('PAR-ids: every id in the app pages is in a snapshot', unknownIds.length === 0, unknownIds.slice(0, 5).join(' '));

// ---- sprite symbols ------------------------------------------------------------------------------------------------
const symbolsOf = (html: string): Map<string, string> => new Map([...html.matchAll(/<symbol id="([^"]+)"[\s\S]*?<\/symbol>/g)].map(m => [m[1], m[0]] as [string, string]));
const snapSymbols = new Map<string, Set<string>>();
for (const h of [...SNAP_HTML, THEMES_HTML]) for (const [id, s] of symbolsOf(h)) (snapSymbols.get(id) ?? snapSymbols.set(id, new Set()).get(id)!).add(s);
const appSymbols = APP_HTML.flatMap(p => [...symbolsOf(p.text)].map(([id, s]) => ({ file: p.name, id, s })));
const badSymbols = appSymbols.filter(x => !snapSymbols.get(x.id)?.has(x.s));
check('PAR-symbols: every symbol is byte-identical to a snapshot symbol', badSymbols.length === 0 && appSymbols.length > 0, badSymbols.slice(0, 5).map(x => `${x.file}:${x.id}`).join(' ') || `${appSymbols.length} symbols`);
// Each page resolves against its own sprite: a symbol another page carries does not exist here.
const unresolved = APP_HTML.flatMap(p => {
  const own = new Set(appSymbols.filter(x => x.file === p.name).map(x => x.id));
  return [...p.text.matchAll(/<use\b[^>]*?\b(?:xlink:)?href\s*=\s*["']#([^"']+)["']/g)].map(m => m[1]).filter(id => !own.has(id)).map(id => `${p.name}:${id}`);
});
check('PAR-symbols: every <use href="#..."> resolves', unresolved.length === 0, unresolved.slice(0, 5).join(' '));
// ---- prompt pages: every host page that runs the permission prompt can draw every dialog the host may send it -----------------------------------------
// PromptUi sends a channel picker of a popped-out plugin to its pop-out, and any prompt to an open pop-out or to the characters window while the main window
// is hidden. A template the page lacks makes the dialog throw before it is drawn (the request then waits in a window with nothing to answer); an icon it
// lacks draws an empty row icon.
{
  const promptTs = TS_FILES.find(f => f.name === path.join('renderer-src', 'prompt.ts'))?.text ?? '';
  const ids = [...new Set([...promptTs.matchAll(/\btpl\(([^)]*)\)/g)].flatMap(m => [...m[1].matchAll(/'([\w-]+)'/g)].map(x => x[1])))];
  const icons = [...new Set([...(/const ICONS\b[^=]*=\s*\{([\s\S]*?)\};/.exec(promptTs)?.[1] ?? '').matchAll(/:\s*'([\w-]+)'/g)].map(m => `i-${m[1]}`))];
  const body = (html: string, id: string): string | undefined => new RegExp(`<template data-t="${id}">([\\s\\S]*?)</template>`).exec(html)?.[1];
  const idx = APP_HTML.find(p => p.name === 'index.html')?.text ?? '';
  const pages = APP_HTML.filter(p => {
    const entry = /<script type="module" src="js\/(page-[\w-]+)\.js"><\/script>/.exec(p.text)?.[1];
    return entry !== undefined && /\binitPrompt\(/.test(TS_FILES.find(f => f.name === path.join('renderer-src', `${entry}.ts`))?.text ?? '');
  });
  const missing = pages.flatMap(p => ids.filter(id => body(p.text, id) === undefined || body(p.text, id) !== body(idx, id)).map(id => `${p.name}:${id}`));
  check('PAR-prompt-pages: index.html, popout.html and characters.html run the prompt, and each has every template prompt.ts draws, byte-identical to the main page\'s',
    j2(pages.map(p => p.name).sort()) === j2(['characters.html', 'index.html', 'popout.html']) && ids.length >= 11 && ['channels', 'channels-none', 'prompt-opt-row'].every(id => ids.includes(id)) && missing.length === 0,
    missing.join(' ') || j2(ids));
  // The icons prompt.ts names: the row icons (ICONS) and the ones it sets itself ('#i-check' on the unchanged row)
  const named = [...new Set([...icons, ...[...promptTs.matchAll(/'#(i-[\w-]+)'/g)].map(m => m[1])])];
  const idxSymbols = symbolsOf(idx);
  const noIcon = pages.flatMap(p => { const own = symbolsOf(p.text); return named.filter(i => !own.has(i) || own.get(i) !== idxSymbols.get(i)).map(i => `${p.name}:#${i}`); });
  check('PAR-prompt-pages: each of them has every icon prompt.ts names (ICONS and its own #i- references), its symbol byte-identical to the main page\'s',
    icons.length >= 15 && named.includes('i-cpu') && named.includes('i-check') && named.every(i => idxSymbols.has(i)) && noIcon.length === 0, noIcon.join(' ') || j2(named));
}

// ---- plugin icons: the 15 symbols of the icon board are in the main sprite byte for byte -----------------
{
  const ic = symbolsOf(B4C_HTML[B4C_SNAPS.findIndex(x => x[0] === 'desktop-host-icons-cursor')]);
  const main = symbolsOf(APP_HTML.find(p => p.name === 'index.html')!.text);
  const ids = 'plugin rocket wrench chart coin map crosshair book clock box satellite asteroid planet factory compass'.split(' ').map(n => `i-${n}`);
  const bad = ids.filter(id => !ic.has(id) || main.get(id) !== ic.get(id));
  check('PAR-sprite-icons: the 15 IC:10 symbols are in index.html byte for byte', ids.length === 15 && bad.length === 0, bad.join(' '));
}

// ---- gallery classes never reach an app page ---------------------------------------------------------------------
const GALLERY = new Set('g-head g-nav board cap art desk evebox pv-tag tcw'.split(' '));
const leaked = [...appHtmlClasses, ...tsClasses].filter(x => GALLERY.has(x.c)).map(x => `${x.file}:${x.c}`);
check('PAR-no-gallery: no gallery class in app pages', leaked.length === 0, leaked.slice(0, 5).join(' '));

// ---- board-only helpers never reach an app page (desktop-host-boards.css; the nine settings and panel snapshots carry them) -----
const BOARD_ONLY = /^(hov|kbf|hv|sbar|dr|dimh|dimv|r3b-[\w-]+|r4-(?!lab$)[\w-]+|at|bd-pad|ct|gp|rtbl|scheme|tc)$/;
const boardLeak = [...appHtmlClasses, ...tsClasses].filter(x => BOARD_ONLY.test(x.c)).map(x => `${x.file}:${x.c}`);
check('PAR-no-board-only: no board-only class in app pages or TypeScript', boardLeak.length === 0, boardLeak.slice(0, 5).join(' '));
check('PAR-no-board-only: the matcher catches .hov, .r3b-pad and .dimv, not .tile', ['hov', 'r3b-pad', 'dimv'].every(c => BOARD_ONLY.test(c)) && !BOARD_ONLY.test('tile'));
check('PAR-no-board-only: the round 4 helpers are caught (.r4-frame .r4-tip .r4-stage .r4-col); .r4-lab is a rule of the design\'s desktop-host.css since 2026-11-19 and is not; the page\'s .inst is not', ['r4-frame', 'r4-tip', 'r4-stage', 'r4-col'].every(c => BOARD_ONLY.test(c)) && !BOARD_ONLY.test('r4-lab') && !BOARD_ONLY.test('inst'));
check('PAR-no-board-only: the themes board\'s helpers are caught (.at .bd-pad .ct .gp .rtbl .scheme .tc), the app\'s .rt is not',
  [...THEMES_BOARD_CLASSES].every(c => BOARD_ONLY.test(c)) && !BOARD_ONLY.test('rt'));
check('PAR-ids: the themes board\'s board ids stay out of the id set, the template ids stay in',
  [...THEMES_BOARD_IDS].every(id => !idsOf(THEMES_HTML).filter(i => !THEMES_BOARD_IDS.has(i)).includes(id)) && ['tpl-appearance', 'tpl-lic', 'i-theme'].every(id => snapIds.has(id)) && !snapIds.has('g-appearance'));

// ---- colour literals in desktop-host.css: everything goes through a role token except these; two of the former three became role tokens; the shadow has no equal role (--c-shadow is .55) ----
const COLOUR_LITERAL = /#[0-9a-fA-F]{3,8}\b|\brgba?\([^()]*\)|\bhsla?\([^()]*\)/g;
// Desktop motion (2026-11-16): the two var() fallbacks of the tile glow (board line 76, `.tile::after`) are literals by design; the board draws them so.
const D5_LITERALS = ['rgba(0,0,0,.6)', 'rgba(255,91,106,.16)', 'rgba(255,91,106,.07)'];
const literalsOf = (css: string): string[] => stripComments(css).match(COLOUR_LITERAL) ?? [];
// ---- glue.css and fonts.css ----------------------------------------------------------------------------------------
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');
const GLUE_PROPS = new Set(['-webkit-app-region', 'app-region', 'user-select', '-webkit-user-select', 'pointer-events', 'cursor', 'touch-action', 'opacity']);
const glueBad: string[] = [];
for (const m of stripComments(read(path.join(PAGES, 'glue.css'))).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  const sel = m[1].trim();
  for (const d of m[2].split(';').map(x => x.trim()).filter(Boolean)) {
    const prop = d.slice(0, d.indexOf(':')).trim().toLowerCase();
    const val = d.slice(d.indexOf(':') + 1).trim().toLowerCase();
    const hiddenRule = sel === '[hidden]' && prop === 'display' && /^none(\s*!important)?$/.test(val);
    if (!GLUE_PROPS.has(prop) && !hiddenRule) glueBad.push(`${sel}{${prop}}`);
  }
}
check('PAR-glue-props: glue.css uses only the allowed properties', glueBad.length === 0, glueBad.join(' '));
const fontsCss = stripComments(read(path.join(PAGES, 'fonts.css')));
const faces = fontsCss.match(/@font-face\s*\{[^{}]*\}/g) ?? [];
const urls = [...fontsCss.matchAll(/url\(([^)]*)\)/g)].map(m => m[1].trim());
// The keyboard focus ring (light mode, 2026-10-22; every control since 2026-10-23): one universal :focus-visible rule draws the 2 px
// --c-focus ring 2 px outside every focusable control, tiles 3 px; rows, tabs, segments and lists move it 2 px inside; a field shows focus as its
// border in --c-focus (one in error keeps --c-bad). So a later sync cannot bring back the accent ring (under 3:1 for most Latte accents) or Chromium's.
{
  const css = stripComments(read(path.join(PAGES, 'desktop-host.css')));
  const rules = [...css.matchAll(/([^{}]*:focus-visible[^{}]*)\{([^{}]*)\}/g)].map(m => ({ sel: m[1].trim(), body: m[2].trim() }));
  const RING = /^outline: 2px solid var\(--c-focus\); outline-offset: [23]px;$/, INSET = /^outline-offset: -2px;$/;
  // R5: the Marketplace's search field is an input inside `.search`, which shows focus as its border (`.mp-bar .search:focus-within`, below): the input itself draws no ring
  const FIELD = (r: { sel: string; body: string }): boolean => r.sel === '.mp-in:focus-visible' && r.body === 'outline: 0;';
  const off = rules.filter(r => !RING.test(r.body) && !INSET.test(r.body) && !FIELD(r));
  const ringSels = rules.filter(r => RING.test(r.body)).flatMap(r => r.sel.split(',').map(x => x.trim())).sort();
  const insetSels = rules.filter(r => INSET.test(r.body)).flatMap(r => r.sel.split(',').map(x => x.trim())).sort();
  const INSETS = ['.snav .si', '.stabs span', '.seg2 span', '.hr', '.ni', '.orow', '.gh', '.dlg-l'].map(x => `${x}:focus-visible`).sort();
  check('PAR-focus-ring: every :focus-visible rule of desktop-host.css draws the 2 px --c-focus ring or moves it 2 px inside, nothing else', rules.length > 0 && off.length === 0,
    off.map(r => `${r.sel} { ${r.body} }`).join(' | '));
  check('PAR-focus-ring: the ring is universal (:focus-visible, 2 px off) and tiles take it 3 px off', j2(ringSels) === j2([':focus-visible', '.tile:focus-visible'].sort()) &&
    rules.some(r => r.sel === ':focus-visible' && / 2px;$/.test(r.body)) && rules.some(r => r.sel === '.tile:focus-visible' && / 3px;$/.test(r.body)), ringSels.join(' '));
  check('PAR-focus-ring: rows, tabs, segments and lists take it 2 px inside', j2(insetSels) === j2(INSETS), insetSels.join(' '));
  check('PAR-focus-ring: a field shows focus as its border in --c-focus; a field in error keeps --c-bad',
    css.includes('.inp.f, .inp:focus-within { border-color: var(--c-focus); }') && css.includes('.fld.bad .inp.f, .fld.bad .inp:focus-within { border-color: var(--c-bad); }')
    && css.includes('.mp-bar .search:focus-within, .search.f { border-color: var(--c-focus); }'));
  check('PAR-focus-ring: a ring that is not the role is caught', !RING.test('outline: 2px solid var(--c-ice); outline-offset: 2px;') && !INSET.test('outline: 0;'));
  // Only the inputs inside a field (.inp, which shows focus as its border) and the palette's (its caret is the focus) drop their outline, inline.
  const noRing = TS_FILES.filter(f => /outline:\s*(?:0|none)/.test(f.text)).map(f => f.name).sort();
  check('PAR-focus-ring: only the field inputs and the palette input drop their outline', j2(noRing) === j2(['settings-characters.ts', 'settings-hotkeys.ts', 'settings-plugin-form.ts', 'palette.ts', 'settings-ai.ts', 'settings-sources.ts']
    .map(n => path.join('renderer-src', n)).sort()) && !/outline:\s*(?:0|none)/.test(stripComments(read(path.join(PAGES, 'glue.css')))), noRing.join(' '));
}
check('PAR-d5-literals: the colour literals of desktop-host.css are exactly the D5 items', j2(literalsOf(read(path.join(PAGES, 'desktop-host.css')))) === j2(D5_LITERALS), literalsOf(read(path.join(PAGES, 'desktop-host.css'))).join(' '));
// Inline `style="..."` attributes of the host pages and their templates: colour literals there bypass the theme as well. Light mode (2026-10-22)
// moved the last two to role tokens: the undrawable-settings stripes (--c-frame, --c-stripe-a) and the palette scrim (--c-scrim-soft).
const INLINE_D5: string[] = [];
// HTML attribute values in every written form: "double", 'single', unquoted, spaces around `=`, any case of the name.
const attrValues = (html: string, names: string): { name: string; value: string }[] =>
  [...html.matchAll(new RegExp(`(?<=[\\s"'/])(${names})\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'gi'))].map(m => ({ name: m[1].toLowerCase(), value: (m[2] ?? m[3] ?? (m[4] ?? '').replace(/\/$/, '')).trim() }));
const NAMED_COLOURS = new Set(('aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen').split(' '));
const namedColours = (decls: string): string[] => [...decls.replace(/var\([^)]*\)/gi, '').matchAll(/(?<![\w-])([a-z]+)(?![\w(-])/gi)].map(m => m[1].toLowerCase()).filter(w => NAMED_COLOURS.has(w));
const inlineLiterals = (name: string, html: string): string[] => attrValues(html, 'style').flatMap(a => [...(a.value.match(COLOUR_LITERAL) ?? []), ...namedColours(a.value)].map(l => `${name}: ${l}`));
const inlineFound = fs.readdirSync(PAGES).filter(f => f.endsWith('.html')).sort().flatMap(f => inlineLiterals(f, read(path.join(PAGES, f))));
check('PAR-d5-literals: the host pages hold no inline style colour literal', j2(inlineFound) === j2(INLINE_D5), inlineFound.join(' | '));
// SVG colour attributes with a literal value (`stroke="#123456"`, `fill="red"`): presentation attributes do not resolve var(), so a theme token goes in `style` instead (a var() there is reported too); keywords and url() references are fine.
const SVG_PAINT = 'fill|stroke|stop-color|flood-color|lighting-color|color';
const svgLiterals = (name: string, html: string): string[] => attrValues(html, SVG_PAINT).map(a => a.value).filter(v => !/^(none|currentcolor|transparent|inherit|context-fill|context-stroke|url\(.*\))$/i.test(v)).map(v => `${name}: ${v}`);
const SVG_D5: string[] = [];
const svgFound = fs.readdirSync(PAGES).filter(f => f.endsWith('.html')).sort().flatMap(f => svgLiterals(f, read(path.join(PAGES, f))));
check('PAR-d5-literals: the SVG colour attributes of the host pages hold no literal', j2(svgFound) === j2(SVG_D5), svgFound.join(' | '));
check('PAR-d5-literals: a new SVG colour literal is caught', j2(svgLiterals('x.html', '<circle stroke="#123456"/><path fill="red" stroke="none" color="currentColor"/><stop stop-color="rgb(1,2,3)"/><g fill="url(#a)"/>')) === j2(['x.html: #123456', 'x.html: red', 'x.html: rgb(1,2,3)']));
check('PAR-d5-literals: a single-quoted SVG colour literal is caught', j2(svgLiterals('x.html', "<circle stroke='#123456'/>")) === j2(['x.html: #123456']));
check('PAR-d5-literals: an unquoted SVG colour literal is caught', j2(svgLiterals('x.html', '<circle stroke=#123456 fill=red/><path fill=none>')) === j2(['x.html: #123456', 'x.html: red']));
check('PAR-d5-literals: a spaced SVG colour literal is caught', j2(svgLiterals('x.html', '<circle stroke = "#123456"/><circle\n  fill\n=\n"blue"/>')) === j2(['x.html: #123456', 'x.html: blue']));
check('PAR-d5-literals: an upper-case SVG colour attribute is caught', j2(svgLiterals('x.html', '<circle STROKE="#ABCDEF"/><path Fill="Red"/>')) === j2(['x.html: #ABCDEF', 'x.html: Red']));
check('PAR-d5-literals: a var() in an SVG presentation attribute is reported', j2(svgLiterals('x.html', '<circle stroke="var(--c-line)"/><circle stroke=\'var(--c-ice)\'/>')) === j2(['x.html: var(--c-line)', 'x.html: var(--c-ice)']));
check('PAR-d5-literals: a new inline literal is caught', j2(inlineLiterals('x.html', '<div class="a" style="padding:0;color:#fff"></div><i style="background:rgba(1,2,3,.4)"></i><b style="color:var(--c-fg)"></b>')) === j2(['x.html: #fff', 'x.html: rgba(1,2,3,.4)']));
check('PAR-d5-literals: inline literals in every attribute form are caught', j2(inlineLiterals('x.html', "<i style='color:#fff'></i><i style=color:#eee></i><i style = \"color:#ddd\"></i><i STYLE=\"color:#ccc\"></i><i class=\"a\"style=\"color:#bbb\"></i>")) === j2(['x.html: #fff', 'x.html: #eee', 'x.html: #ddd', 'x.html: #ccc', 'x.html: #bbb']));
check('PAR-d5-literals: a named colour in an inline style is caught, keywords and tokens are not', j2(inlineLiterals('x.html', '<i style="color:Red;background:linear-gradient(90deg, navy, none)"></i><i style="color:none;fill:currentColor;stroke:transparent;border-color:inherit;color:var(--c-red);margin:0"></i>')) === j2(['x.html: red', 'x.html: navy']));
check('PAR-d5-literals: a new literal is caught', j2(literalsOf('.a { color: #fff; background: rgba(1,2,3,.4) } /* #000 */')) === j2(['#fff', 'rgba(1,2,3,.4)']));
check('PAR-glue-props: fonts.css holds only @font-face rules', faces.length > 0 && fontsCss.replace(/@font-face\s*\{[^{}]*\}/g, '').trim() === '');
check('PAR-glue-props: fonts.css urls are relative fonts/...', urls.length > 0 && urls.every(u => /^fonts\/[\w./-]+\.woff2$/.test(u) && !u.includes('..')), urls.filter(u => !/^fonts\//.test(u)).join(' '));

// ---- repo-only elements --------------------------------------------------------------------------------------------
const repoOnlyViolations = (html: string): string[] =>
  [...html.matchAll(/<[a-zA-Z][^>]*\sdata-repo-only\b[^>]*>/g)].filter(m => /\sclass\s*=/.test(m[0])).map(m => m[0].slice(0, 60));
const repoOnlyBad = APP_HTML.flatMap(p => repoOnlyViolations(p.text).map(v => `${p.name}:${v}`));
check('PAR-repo-only: data-repo-only elements carry no class', repoOnlyBad.length === 0, repoOnlyBad.join(' '));

// ---- the extractors above must not pass vacuously -----------------------------------------------------------------
{
  const j = JSON.stringify;
  check('PAR-selfcheck: classAttrs reads quoted, single-quoted and unquoted', j(classAttrs(`<a class="x y"><b class='z'><i class=foo id=a>`)) === '["x","y","z","foo"]');
  check('PAR-selfcheck: classAttrs ignores data-class and subclass', j(classAttrs(`<a data-class="n" subclass="m">`)) === '[]');
  check('PAR-selfcheck: idsOf reads all three quote forms', j(idsOf(`<a id="a"><b id='b'><i id=c class=d>`)) === '["a","b","c"]');
  check('PAR-selfcheck: classes outside the snapshot are caught', classAttrs(`<a class="tile invented">`).filter(c => !snapClasses.has(c)).join() === 'invented');
  check('PAR-selfcheck: ids outside the snapshot are caught', idsOf(`<a id="zz-invented">`).filter(i => !snapIds.has(i)).join() === 'zz-invented');
  check('PAR-selfcheck: repo-only with a class is caught, without one passes',
    repoOnlyViolations(`<img data-repo-only="true" class="x"><img data-repo-only="true"><div class="y">`).length === 1);
  check('PAR-selfcheck: repo-only with an unquoted class is caught', repoOnlyViolations(`<img data-repo-only class=x>`).length === 1);
}

// ---- Settings templates -------------------------------------------------------------------------------------
{
  const indexHtml = APP_HTML.find(p => p.name === 'index.html')?.text ?? '';
  const templates = [...indexHtml.matchAll(/<template data-t="(set-[\w-]+)">([\s\S]*?)<\/template>/g)].map(m => ({ id: m[1], body: m[2] }));
  const settingsSnap = SNAP_HTML[1] + '\n' + N1_HTML[1] + '\n' + CO_HTML; // the ESI access block (set-esi, set-esi-back) is the ESI access board's since 2026-11-07; the corporation data line and popup (set-opt-line, set-menu-opt) the corporation data board's
  const EMPTIED = new Set(['set-shell', 'set-shell-narrow']); // the boards' wrappers, with their children left to the page
  check('PAR-settings: the Settings templates are present', templates.length >= 20 && ['set-shell', 'set-si', 'set-tab', 'set-row', 'set-esi', 'set-about', 'set-dlg-remove', 'set-dlg-group', 'set-menu-row'].every(id => templates.some(t => t.id === id)), String(templates.length));
  const SLAB_HEADS = new Set(['set-slab', 'set-slab-nogroup']); // a board's slab with its rows left out: the head is verbatim, the closing tag is the page's
  const notBoard = templates.filter(t => !EMPTIED.has(t.id) && !(SLAB_HEADS.has(t.id) ? t.body.endsWith('</div>') && settingsSnap.includes(t.body.slice(0, -'</div>'.length)) : settingsSnap.includes(asBoard(BOARD_WARN(t.body), ESI_COPY_SET)))).map(t => t.id);
  check('PAR-settings: every Settings template is a verbatim fragment of the settings snapshot (but for the emptied wrappers)', notBoard.length === 0, notBoard.join(' '));
  check('PAR-settings: the emptied wrappers keep the boards\' inline styles', settingsSnap.includes('<div style="display:flex;flex:1;min-height:0"><div class="snav">') && settingsSnap.includes('<div style="display:flex;flex-direction:column;flex:1;min-height:0"><div class="stabs">')
    && templates.find(t => t.id === 'set-shell')?.body.startsWith('<div style="display:flex;flex:1;min-height:0"><div class="snav"></div>') === true && templates.find(t => t.id === 'set-shell-narrow')?.body.startsWith('<div style="display:flex;flex-direction:column;flex:1;min-height:0"><div class="stabs"></div>') === true);
}

// ---- Notifications templates: each nt-* template is a verbatim fragment of the notifications snapshot -------
{
  const indexHtml = APP_HTML.find(p => p.name === 'index.html')?.text ?? '';
  const templates = [...indexHtml.matchAll(/<template data-t="(nt-[\w-]+)">([\s\S]*?)<\/template>/g)].map(m => ({ id: m[1], body: m[2] }));
  const nt = B4C_HTML[1];
  const EMPTIED = new Set(['nt-page', 'nt-page-narrow']); // the board's two-column wrapper, left empty for the page's slabs
  check('PAR-notifications: the Notifications templates are present', ['nt-page', 'nt-page-narrow', 'nt-screen', 'nt-corner', 'nt-opt-monitor', 'nt-monitors', 'nt-missing', 'nt-one', 'nt-idline', 'nt-sent'].every(id => templates.some(t => t.id === id)), String(templates.length));
  const notBoard = templates.filter(t => !(EMPTIED.has(t.id) ? t.body.endsWith('<div class="g2c"></div>') && nt.includes(t.body.slice(0, -'</div>'.length)) : nt.includes(t.body))).map(t => t.id);
  check('PAR-notifications: every nt-* template is a verbatim fragment of the notifications snapshot (but for the emptied wrappers)', notBoard.length === 0, notBoard.join(' '));
}

// ---- Hotkeys and thumbnails templates: each hk-* template is a verbatim fragment of the hotkeys snapshot ----
{
  const indexHtml = APP_HTML.find(p => p.name === 'index.html')?.text ?? '';
  const templates = [...indexHtml.matchAll(/<template data-t="(hk-[\w-]+)">([\s\S]*?)<\/template>/g)].map(m => ({ id: m[1], body: m[2] }));
  const hk = B4C_HTML[0], form = B4C_HTML[4];
  const WANT = ['hk-page-top', 'hk-page-mid', 'hk-behaviour', 'hk-no-tray', 'hk-path', 'hk-host', 'hk-defaults', 'hk-plugin', 'hk-row', 'hk-row-warn', 'hk-row-bad', 'hk-row-portal', 'hk-classes', 'hk-class', 'hk-classes-none', 'hk-thumbs', 'hk-thumb-plugin', 'hk-ov', 'hk-cfm', 'hk-done', 'hk-err'];
  check('PAR-hotkeys: the Hotkeys templates are present', WANT.every(id => templates.some(t => t.id === id)), String(templates.length));
  // The page's wrappers and the slabs whose rows the page draws: the head is verbatim, the closing tag is the page's.
  const HEADS = new Set(['hk-page-top', 'hk-page-mid', 'hk-host', 'hk-plugin', 'hk-classes', 'hk-thumbs']);
  const notBoard = templates.filter(t => !(HEADS.has(t.id) ? t.body.endsWith('</div>') && hk.includes(t.body.slice(0, -'</div>'.length)) : (t.id === 'hk-err' ? form : hk).includes(t.body))).map(t => t.id);
  check('PAR-hotkeys: every hk-* template is a verbatim fragment of the hotkeys snapshot (hk-err: of the plugin form snapshot)', notBoard.length === 0, notBoard.join(' '));
}

// ---- Privacy templates: each pv-* template is a verbatim fragment of the privacy snapshot ----------------
{
  const indexHtml = APP_HTML.find(p => p.name === 'index.html')?.text ?? '';
  const templates = [...indexHtml.matchAll(/<template data-t="(pv-[\w-]+)">([\s\S]*?)<\/template>/g)].map(m => ({ id: m[1], body: m[2] }));
  // The boards mark the hovered row `hv` (a board-only helper, never ported); the stylesheet's own hover and focus rule shows Revoke.
  // The plugin database board (Artifact version 1793832280-8657, board 5): the Database row and the Characters revoke confirm with the data-delete checkbox.
  const pvDb = read(path.join(SNAP, 'desktop-host-settings-privacy-html-2026-11-04.html'));
  check('PAR-privacy-db: the board 5 snapshot starts with its Artifact source comment', pvDb.startsWith('<!-- source: claude-design-artifact design-system version 1793832280-8657 project/eve-cyno/project/desktop-host-settings-privacy.html'));
  // The optional-permissions board (2026-11-09): the optional rows, the revoked row that keeps its item named, and the slab line (PAR-optional-prompt reads its source comment).
  const pvOpt = read(path.join(SNAP, 'desktop-host-optional-permissions-html-2026-11-09.html'));
  // The Services board (Artifact version 1794435753-3196, board 6): the services revoke confirm (`pv-cfm-svc`); its rows draw with pv-row-hv and pv-row-rev.
  const pvSvc = read(path.join(SNAP, 'desktop-host-settings-privacy-html-2026-11-11.html'));
  check('PAR-privacy-services: the board 6 snapshot starts with its Artifact source comment', pvSvc.startsWith('<!-- source: claude-design-artifact design-system version 1794435753-3196 project/eve-cyno/project/desktop-host-settings-privacy.html'));
  // The Item images board (board 7): the global switch's row (`pv-images`), on by default.
  const pvImg = read(path.join(SNAP, 'desktop-host-settings-privacy-html-2026-12-08.html'));
  const pv = (B4C_HTML[2] + pvDb + pvOpt + pvSvc + pvImg).replaceAll('<div class="pr2 ctl hv">', '<div class="pr2 ctl">');
  const WANT = ['pv-page', 'pv-page-narrow', 'pv-images', 'pv-slab', 'pv-row', 'pv-row-hv', 'pv-row-hv-chips', 'pv-row-log', 'pv-row-off', 'pv-row-rev', 'pv-clip', 'pv-clip-on', 'pv-clip-off', 'pv-watch-paused', 'pv-line', 'pv-cfm-reset', 'pv-cfm', 'pv-cfm-db', 'pv-cfm-svc', 'pv-chk-on', 'pv-row-db', 'pv-row-db-near', 'pv-row-opt', 'pv-row-rev-named', 'pv-opt-note'];
  // The board's Services rows are the templates the page draws them with, but for their texts, the board-only `hv` and the `data-kind` the page sets at run time.
  const bare = (s: string): string => BOARD_WARN(s).replace(/>[^<]+</g, '><').replace(' hv"', '"').replace(' data-kind="services"', '');
  const svcRows = [...pvSvc.matchAll(/<div class="pr2 ctl[^"]*" data-kind="services">.*?<\/div>/g)].map(x => bare(x[0]));
  const tplOf = (id: string): string => bare(templates.find(t => t.id === id)?.body ?? '');
  check('PAR-privacy-services-rows: the board\'s allowed Services row is pv-row-hv and its revoked row pv-row-rev, class for class',
    svcRows.length === 3 && svcRows.filter(r => r === tplOf('pv-row-hv')).length === 2 && svcRows.filter(r => r === tplOf('pv-row-rev')).length === 1, JSON.stringify(svcRows));
  check('PAR-privacy: the Privacy templates are present', WANT.every(id => templates.some(t => t.id === id)) && templates.length === WANT.length, String(templates.length));
  // The page's two grids and the slab head (name, Edit permissions): the head is verbatim, the closing tag is the page's.
  const HEADS = new Set(['pv-page', 'pv-page-narrow', 'pv-slab']);
  const notBoard = templates.filter(t => !(HEADS.has(t.id) ? t.body.endsWith('</div>') && pv.includes(BOARD_WARN(t.body).slice(0, -'</div>'.length)) : pv.includes(BOARD_WARN(t.body)))).map(t => t.id);
  check('PAR-privacy: every pv-* template is a verbatim fragment of the privacy snapshot (but for the closing tag of the wrappers)', notBoard.length === 0, notBoard.join(' '));
}

// ---- Item images row: the global switch's board ----------------------------------------------------
{
  const file = path.join(SNAP, 'desktop-host-settings-privacy-html-2026-12-08.html');
  const board = fs.existsSync(file) ? read(file) : '';
  check('PAR-item-images: the board 7 snapshot starts with its Artifact source comment', /^<!-- source: claude-design-artifact design-system version [0-9a-f-]+ project\/eve-cyno\/project\/desktop-host-settings-privacy\.html board 7 only /.test(board));
  const row = (tog: string): string => `<div class="slab" style="margin-bottom:14px"><div class="hr"><div class="gr"><b style="font-weight:500">Item images</b><div class="sub">Load item pictures from images.evetech.net (Fenris Creations' image server). Off: no request is made; pictures already saved on this computer are still shown, others show a placeholder.</div></div><span class="${tog}"></span></div></div>`;
  check('PAR-item-images: the board draws the row on (the default) and off', board.includes(row('tog on')) && board.includes(row('tog')));
}

// ---- Plugins templates: each pg-* template is a verbatim fragment of the plugins snapshot or of the
// older Updates snapshot (the Status column of 130 px, the Update, Review and Revoked rows) ----------------------------------------------
{
  const indexHtml = APP_HTML.find(p => p.name === 'index.html')?.text ?? '';
  const templates = [...indexHtml.matchAll(/<template data-t="(pg-(?!dev-)[\w-]+)">([\s\S]*?)<\/template>/g)].map(m => ({ id: m[1], body: m[2] })); // the pg-dev-* templates are the developer slab: PAR-dev-board
  const pg = B4C_HTML[3];
  const SU = R4_HTML[2] + R5_HTML[1]; // the older Updates snapshot, and the 2026-10-27 one (the revoked row with both switches off, the Status tags of the review forms)
  const WANT = ['pg-page', 'pg-page-narrow', 'pg-row', 'pg-menu', 'pg-note', 'pg-dlg', 'pg-dlg-popped', 'pg-dlg-pending', 'pg-dlg-failed', 'pg-row-revoked', 'pg-upd-tag', 'pg-upd-tag-review', 'pg-upd-tag-alike', 'pg-upd-btn'];
  check('PAR-plugins: the Plugins templates are present', WANT.every(id => templates.some(t => t.id === id)) && templates.length === WANT.length, String(templates.length));
  // The table's head (slab, grid, column heads): verbatim, the closing tag is the page's.
  const HEADS = new Set(['pg-page', 'pg-page-narrow']);
  const inSnap = (s: string): boolean => pg.includes(s) || SU.includes(s);
  const notBoard = templates.filter(t => !(HEADS.has(t.id) ? t.body.endsWith('</div>') && inSnap(t.body.slice(0, -'</div>'.length)) : inSnap(t.body))).map(t => t.id);
  check('PAR-plugins: every pg-* template is a verbatim fragment of the plugins or the Updates snapshot (but for the closing tag of the table head)', notBoard.length === 0, notBoard.join(' '));
  check('PAR-plugins: a template that differs by one byte is caught', !inSnap((templates.find(t => t.id === 'pg-note')?.body ?? '').replace('Uninstall removes both', 'Uninstall removes all'))
    && !inSnap((templates.find(t => t.id === 'pg-row-revoked')?.body ?? '').replace('Remove', 'Remove it')));
  // The Status column is 130 px wide (the plugins board's 104 and 90 px let a long status overflow)
  const head = (id: string) => templates.find(t => t.id === id)?.body ?? '';
  check('PAR-plugins: the Status column is the Updates board\'s 130 px, wide and narrow',
    head('pg-page').includes('grid-template-columns:170px 64px 50px 112px 130px 1fr') && head('pg-page-narrow').includes('grid-template-columns:130px 56px 44px 100px 130px 1fr'));
  const row = head('pg-row-revoked');
  check('PAR-plugins: the revoked row has the Update to, Remove and More actions and no Permissions, Settings or trash, its switch half-drawn off',
    row.includes('>Update to 1.2.1</span>') && row.includes('>Remove</span>') && row.includes('title="More"') && !row.includes('Permissions') && !row.includes('title="Uninstall"') && row.includes('<span class="tog" style="opacity:.5"></span>'));
  // The revoked row's Notifications switch is drawn off and half dim, with no "On" label; the review tags say why ("needs review", "looks alike")
  check('PAR-plugins: the revoked row\'s Notifications cell is a half-dim switch without a label', row.split('<span class="tog" style="opacity:.5"></span>').length === 3 && !row.includes('<span class="lbl">'));
  check('PAR-plugins: the review tags are R5-SU1\'s ("needs review", "looks alike")', head('pg-upd-tag-review') === '<span class="tag warn tagw">Update 1.0.0 &middot; needs review</span>' && head('pg-upd-tag-alike') === '<span class="tag bad tagw">Update 0.8.1 &middot; looks alike</span>');
}

// ---- Settings > Updates templates: each up-* template is a verbatim fragment of the Updates snapshot or of the plugins block of 2026-10-27 --------
// Since Download now the Updates snapshot is the 2026-10-28 one (it draws Download now); it replaces the older one here, so the old What's new row with Discord no longer passes.
// Since 2026-12-15 (screenshots, Artifact version 1797290496-5ce7) it is the 2026-12-15 one, which replaces the 2026-10-28 one here: only the "Check for updates" subtitle differs (screenshots load only when you ask).
{
  const indexHtml = APP_HTML.find(p => p.name === 'index.html')?.text ?? '';
  const templates = [...indexHtml.matchAll(/<template data-t="(up-[\w-]+)">([\s\S]*?)<\/template>/g)].map(m => ({ id: m[1], body: m[2] }));
  const UPD = UPD_SHOTS_HTML;
  const UP = UPD + R5_HTML[1];
  const WANT = ['up-page', 'up-page-narrow', 'up-app', 'up-plugins', 'up-sub', 'up-stl', 'up-prog', 'up-links', 'up-notes', 'up-restart', 'up-discord', 'up-prow', 'up-prow-dl', 'up-prow-ap', 'up-prow-fail', 'up-off', 'up-index', 'up-auto', 'up-note'];
  check('PAR-updates: the Updates templates are present, exactly the listed ones', j2(templates.map(t => t.id).sort()) === j2([...WANT].sort()), String(templates.length));
  // The three wrappers are emptied (the page fills them): everything but the closing tag is the board's.
  const HEADS = new Set(['up-page', 'up-page-narrow', 'up-plugins']);
  const inSnap = (s: string): boolean => UP.includes(s);
  const notBoard = templates.filter(t => !(HEADS.has(t.id) ? t.body.endsWith('</div>') && inSnap(t.body.slice(0, -'</div>'.length)) : inSnap(t.body))).map(t => t.id);
  check('PAR-updates: every up-* template is a verbatim fragment of the Updates snapshots (but for the closing tag of the three emptied wrappers)', notBoard.length === 0, notBoard.join(' '));
  const body = (id: string) => templates.find(t => t.id === id)?.body ?? '';
  check('PAR-updates: a template that differs by one byte is caught', !inSnap(body('up-auto').replace('wait for you to review them', 'wait for you to review it')) && !inSnap(body('up-prow-fail').replace('Retry', 'Try again')) && !inSnap(body('up-restart').replace('Restart now', 'Restart'))
    && !inSnap(body('up-links').replace('Download now', 'Download')) && !inSnap(body('up-links').replace('btn sm p', 'btn sm g')));
  // Artifact version 1793189575-7fc6: the What's new row holds Download now, the primary small button with the down icon; the Discord
  // button is left for the manual states (up-discord), and the older row with Discord in it is no longer a fragment of the Updates snapshot.
  const su3 = ((): string => { const a = UPD.indexOf('<section class="board" id="su3">'); return a < 0 ? '' : UPD.slice(a, UPD.indexOf('</section>', a)); })();
  check('PAR-updates: SU3\'s What\'s new row is the 2026-10-28 board\'s, with Download now and no Discord button',
    body('up-links') === '<div style="margin-top:6px;display:flex;gap:10px;align-items:center"><span class="lnk ice">What\'s new</span><span class="btn sm p"><svg class="i s"><use href="#i-down"/></svg>Download now</span></div>'
    && su3.includes(body('up-links')) && su3.includes('<div class="sub">Update automatically is off. Download it now; it installs when you quit EVE-Cyno.</div>') && !su3.includes('Discord</span>')
    && !inSnap(body('up-links').replace('<span class="btn sm p"><svg class="i s"><use href="#i-down"/></svg>Download now</span>', '<span class="btn sm g"><svg class="i s"><use href="#i-link"/></svg>Download it from Discord</span>')),
    body('up-links'));
  check('PAR-updates: the Discord button stays the manual states\' (SU5) small button with the link icon', body('up-discord') === '<span class="btn sm g"><svg class="i s"><use href="#i-link"/></svg>Download it from Discord</span>' && UPD.includes(body('up-discord')));
  check('PAR-updates: the automatic-update note is R5-SU3\'s (identity changes also wait for review), not SU6\'s',
    body('up-auto').includes('Updates that ask for new permissions, change who made the plugin or replace a copy installed by hand wait for you to review them') && !R4_HTML[2].includes('change who made the plugin'));
  check('PAR-updates: the reason line is R5-SU3\'s (a .stl.bad with the shield icon, no trailing full stop)', body('up-off').startsWith('<div class="stl bad" style="margin:0 0 6px"><svg class="i "><use href="#i-shieldx"/></svg><span>Updating is off: ') && !/\.<\/span><\/div>$/.test(body('up-off')));
  check('PAR-updates: the app slab holds the version row, the two switches and the read-only channel line', ['Version 0.9.0', 'Check now', '>Check for updates<', '>Update automatically<', '<span class="num">stable</span>'].every(x => body('up-app').includes(x)) && (body('up-app').match(/<span class="tog on"><\/span>/g) ?? []).length === 2);
  check('PAR-updates: Restart now is the primary small button with the power icon', body('up-restart') === '<span class="btn sm p"><svg class="i s"><use href="#i-power"/></svg>Restart now</span>');
  check('PAR-updates: the release notes are the board\'s .relnotes block', body('up-notes').startsWith('<div class="relnotes">') && body('up-links').includes('<span class="lnk ice">What\'s new</span>'));
  check('PAR-updates: the narrow page is SU8\'s one column', body('up-page-narrow') === '<div class="g2c" style="grid-template-columns:1fr"></div>');
  const src = TS_FILES.find(f => f.name === path.join('renderer-src', 'settings-updates.ts'));
  check('PAR-updates: the page builds no HTML from release notes, names or reasons (no innerHTML, outerHTML, insertAdjacentHTML, createContextualFragment, document.write)', !!src && !/innerHTML|outerHTML|insertAdjacentHTML|createContextualFragment|document\.write/.test(src.text));
  check('PAR-updates: the page reads its pieces from the templates (no markup literal in settings-updates.ts)', !!src && !/['"`]<[a-z]/i.test(src.text));
  check('PAR-updates: the release notes go in as text', !!src && /notes\.textContent = n\.text/.test(src.text));
  check('PAR-updates: the SU3 line under the release is the board\'s, word for word', !!src && src.text.includes("'Update automatically is off. Download it now; it installs when you quit EVE-Cyno.'") && !src.text.includes('download it from Discord'));
  const settings = TS_FILES.find(f => f.name === path.join('renderer-src', 'settings.ts'))?.text ?? '';
  check('PAR-updates: the Updates section is mounted with the blurb "App and plugin updates."', /id: 'updates'[^\n]*blurb: 'App and plugin updates\.', mount: mountUpdatesPage/.test(settings));
}

// ---- Marketplace pages: the mp-*, ms-* and mi-* templates are verbatim fragments of the marketplace snapshots ------------
{
  const indexHtml = APP_HTML.find(p => p.name === 'index.html')?.text ?? '';
  const templates = [...indexHtml.matchAll(/<template data-t="((?:mp|ms|mi)-[\w-]+)">([\s\S]*?)<\/template>/g)].map(m => ({ id: m[1], body: m[2] }));
  const OLD_MARKET = SNAP_HTML[2]; // desktop-host-marketplace-html-2026-10-19.html: the list page and its card
  const [MS_HTML, MI_HTML] = R4_HTML;
  const R5 = R5_HTML[0]; // desktop-host-marketplace-r5 (the list corners, updating off, revoked, identity changes)
  const WANT = ['mp-page', 'mp-list', 'mp-banner', 'mp-banner-many', 'mp-card', 'mi-req-none', 'mi-stl-off', 'mi-stl-run', 'mi-box-revoked-fix', 'mi-ft-update-changed', 'mi-ft-update-alike', 'mp-ft-install', 'ms-dim', 'ms-ft-dis', 'ms-ft-builtin', 'ms-ft-rev', 'mi-ft-installed', 'mi-ft-update', 'mi-perms-theme',
    'ms-over', 'ms-banner-unverified', 'ms-note-stale', 'ms-note-off', 'ms-note-disk', 'ms-nomatch', 'ms-tag-checking', 'ms-tag-offline', 'ms-tag-unverified', 'ms-tag-stale',
    'ms-tag-disk', 'ms-tag-off', 'ms-install-dis', 'mp-plugin', 'mi-box-downloading', 'mi-box-checking', 'mi-box-failed', 'mi-box-installed', 'mi-box-update', 'mi-box-review',
    'mi-box-skipped', 'mp-ck-note', 'mi-revp', 'mi-box-revoked', 'mi-box-revoked-off', 'mi-note-theme', 'mi-box-theme', 'mi-box-theme-done', 'mi-box-builtin',
    'mp-shots', 'mp-shot', 'mp-shot-ld', 'mp-shot-off', 'mp-shot-failed', 'mp-shots-load', 'mp-shot-view'];
  check('PAR-market: the marketplace templates are present, exactly the listed ones', j2(templates.map(x => x.id).sort()) === j2([...WANT].sort()), `${templates.length}`);
  // Two emptied wrappers: the list container (the port gives the tscroll the `scroll` class) and the dimmed wrapper of an inert list.
  const EMPTIED: Record<string, [string, string]> = {
    'mp-list': ['<div class="tscroll scroll"><div class="tiles g3" style="padding-top:16px"></div></div>', '<div class="tscroll"><div class="tiles g3" style="padding-top:16px">'],
    'ms-dim': ['<div class="mp-dim"></div>', '<div class="mp-dim">'],
  };
  const inSnaps = (s: string) => OLD_MARKET.includes(s) || MS_HTML.includes(s) || MI_HTML.includes(s) || R5.includes(s) || UN_HTML.some(h => h.includes(s)) || SHOTS_HTML.includes(s);
  // One copy change (divergence.md, 2026-11-10): the search field's placeholder is "Search" (the board's "Search plugins" is cut at 960 px); the rest of the template is the board's
  const mpBoard = (x: { id: string; body: string }): string => (x.id === 'mp-page' ? x.body.replace('placeholder="Search"', 'placeholder="Search plugins"') : x.body);
  const notBoard = templates.filter(x => (EMPTIED[x.id] ? !(x.body === EMPTIED[x.id][0] && inSnaps(EMPTIED[x.id][1])) : !inSnaps(mpBoard(x)))).map(x => x.id);
  check('PAR-market: every marketplace template is a verbatim fragment of the marketplace snapshots (but for the two emptied wrappers)', notBoard.length === 0, notBoard.join(' '));
  check('PAR-market: a template that differs by one byte is caught', !inSnaps((templates.find(x => x.id === 'mi-box-failed')?.body ?? '').replace('Report on Discord', 'Report on Discord now')) && !inSnaps((templates.find(x => x.id === 'ms-over')?.body ?? '').replace('Retry', 'Retry now')));
  // R5: the search field is the board's own input, the card tag reads "AI" (the repo's word, closing the "AI optional" gap), the banner for several revoked has no button
  const tp = (id: string) => templates.find(x => x.id === id)?.body ?? '';
  check('PAR-market: the search field is the R5 board\'s input (class mp-in, type=search, aria-label), not a repo-only one', tp('mp-page').includes('<input class="mp-in" type="search" aria-label="Search plugins" placeholder="Search">') && !tp('mp-page').includes('data-repo-only'));
  check('PAR-market: the card draws "AI", not "AI optional"', tp('mp-card').includes('>AI</span>') && !tp('mp-card').includes('AI optional'));
  check('PAR-market: the banner for several revoked plugins has the count and no button', tp('mp-banner-many').includes('<b>3 listed plugins were revoked.</b>') && !tp('mp-banner-many').includes('btn'));
  check('PAR-market: the two new sprite symbols are in index.html byte for byte', ['i-shieldx', 'i-wifioff'].every(id => symbolsOf(MS_HTML).get(id) !== undefined && symbolsOf(indexHtml).get(id) === symbolsOf(MS_HTML).get(id)));
  // The seven gallery templates are the board's s-tpl bytes, each one whole (the board's section holds exactly these seven, in this order)
  const SHOT_IDS = ['mp-shots', 'mp-shot', 'mp-shot-ld', 'mp-shot-off', 'mp-shot-failed', 'mp-shots-load', 'mp-shot-view'];
  const sTpl = ((): string => { const a = SHOTS_HTML.indexOf('<section class="board" id="s-tpl">'); return a < 0 ? '' : SHOTS_HTML.slice(a, SHOTS_HTML.indexOf('</section>', a)); })();
  const boardTpl = (id: string): string => new RegExp(`<template data-t="${id}">[\\s\\S]*?</template>`).exec(sTpl)?.[0] ?? '';
  check('PAR-market-shots: each gallery template is the board\'s s-tpl template, byte for byte',
    SHOT_IDS.every(id => boardTpl(id) !== '' && indexHtml.includes(boardTpl(id)) && templates.some(x => x.id === id && `<template data-t="${id}">${x.body}</template>` === boardTpl(id))), SHOT_IDS.filter(id => !indexHtml.includes(boardTpl(id))).join(' '));
  check('PAR-market-shots: a gallery template that differs by one byte is caught', !indexHtml.includes(boardTpl('mp-shot-view').replace('Previous', 'Back')) && !indexHtml.includes(boardTpl('mp-shots-load').replace('Load screenshots', 'Load')));
  check('PAR-market-shots: the board\'s s-tpl holds exactly the seven templates', j2([...sTpl.matchAll(/<template data-t="([\w-]+)">/g)].map(m => m[1]).sort()) === j2([...SHOT_IDS].sort()));
  // The gallery CSS: the design's last block (screenshots, header comment to the end of the file) is the end of desktop-host.css and of the derived snapshot, byte for byte
  {
    const HEAD = '/* ---------- Marketplace screenshots (desktop-host-marketplace-shots.html)';
    const at = SHOTS_CSS.indexOf(`\n${HEAD}`);
    const block = at < 0 ? '' : SHOTS_CSS.slice(at + 1);
    check('PAR-css-shots: the design snapshot ends with the gallery block, which holds the .mp-shotv-im max-height as drawn', block.length > 1500 && SHOTS_CSS.indexOf(HEAD, at + 2) < 0 && block.includes('max-height: min(560px, calc(100vh - 220px))') && block.includes('.mp-shotv-b .mp-shot.failed { aspect-ratio: 16 / 10; max-height: min(560px, calc(100vh - 220px)); }'));
    for (const [name, css] of [['desktop-host.css', read(path.join(PAGES, 'desktop-host.css'))], ['the derived snapshot', SNAP_DESKTOP_CSS]] as const) {
      check(`PAR-css-shots: ${name} ends with the gallery block, byte for byte`, block !== '' && css.endsWith(block));
    }
  }
  const src = TS_FILES.find(f => f.name.endsWith('market.ts') && f.name.includes('renderer-src'));
  check('PAR-market: the page builds no HTML from a listing string (no innerHTML, outerHTML, insertAdjacentHTML, document.write)', !!src && !/innerHTML|outerHTML|insertAdjacentHTML|createContextualFragment|document\.write/.test(src.text));
  check('PAR-market: the page reads its pieces from the templates (no markup literal in market.ts)', !!src && !/['"`]<[a-z]/i.test(src.text));
}
// ---- Entry points, the update and revoked tiles, the prompt's trust row ------------------------------------------------------------
{
  const indexHtml = APP_HTML.find(p => p.name === 'index.html')?.text ?? '';
  const body = (id: string): string => new RegExp(`<template data-t="${id}">([\\s\\S]*?)</template>`).exec(indexHtml)?.[1] ?? '';
  const ro = B4C_HTML[B4C_SNAPS.findIndex(([n]) => n === 'desktop-host-home-reorder')];
  const grip = /<span class="tgrip" title="Drag to reorder">.*?<\/span>/.exec(ro)?.[0] ?? '';
  const HOME = SNAP_HTML[0], OLD_MARKET = SNAP_HTML[2], MI = R4_HTML[1];
  // The tiles are the boards' tiles with the reorder grip as the first child (the same rule as the other tile templates).
  const noGrip = (t: string): string => (grip === '' ? t : t.replace(grip, ''));
  const upd = noGrip(body('tile-update')), rev = noGrip(body('tile-revoked'));
  check('PAR-entry: tile-update is H:11\'s "Update available" tile (verbatim, the grip aside)', upd !== '' && HOME.includes(upd) && upd.includes('<div class="sbox ice">') && upd.includes('>Update 1.2.0<span class="btn sm g">Update</span>'));
  check('PAR-entry: tile-revoked is M:9 board 3\'s revoked tile (verbatim, the grip aside): no badge, a dimmed summary, "Revoked by the marketplace" and Remove',
    rev !== '' && OLD_MARKET.includes(rev) && rev.includes('class="tile c-jf stale"') && !rev.includes('bdg') && rev.includes('Revoked by the marketplace<span class="btn sm">Remove</span>'));
  // The staged tile ("Update now") and the revoked tile with a fix (the label "Revoked", Update to and Remove; .consent) are the board's, the grip aside
  const R5M = R5_HTML[0];
  const stg = noGrip(body('tile-staged')), rfx = noGrip(body('tile-revoked-fix'));
  check('PAR-entry: tile-staged is R5-MI5\'s staged tile (verbatim, the grip aside)', stg !== '' && R5M.includes(stg) && stg.includes('1.3.0 ready<span class="btn sm g">Update now</span>'));
  check('PAR-entry: tile-revoked-fix is R5-MI5\'s revoked tile with a fix (verbatim, the grip aside): .consent, "Revoked", Update to and Remove',
    rfx !== '' && R5M.includes(rfx) && rfx.includes('class="tile c-jf stale consent"') && rfx.includes('Revoked<span class="btn sm g">Update to 1.2.1</span><span class="btn sm">Remove</span>'));
  check('PAR-entry: prompt-unsigned is MI6\'s "Not signed" row (verbatim)', body('prompt-unsigned') !== '' && MI.includes(body('prompt-unsigned')) && body('prompt-unsigned').startsWith('<div class="sum bad"><span class="sl">Not signed</span>'));
  // Every string a plugin, a listing or the user typed reaches these pages as text (textContent, value), never as markup.
  const noMarkup = ['home.ts', 'palette.ts', 'rail.ts', 'menus.ts', 'prompt.ts', 'settings-plugins.ts', 'marketgate.ts', 'identity.ts', 'page-main.ts'].map(n => TS_FILES.find(f => f.name.endsWith(`renderer-src${path.sep}${n}`)));
  check('PAR-entry: the entry points, the tiles, the palette and the prompt build no HTML (no innerHTML, outerHTML, insertAdjacentHTML, document.write)',
    noMarkup.every(f => !!f) && noMarkup.every(f => !/innerHTML|outerHTML|insertAdjacentHTML|createContextualFragment|document\.write/.test(f!.text)), noMarkup.map((f, i) => (f ? '' : `missing ${i}`)).filter(Boolean).join(' '));
  // Failing closed: the static entry points start `hidden` in the markup, so a page whose script never ran shows no way into the Marketplace.
  const entryTags = (html: string): string[] => html.replace(/<template[\s\S]*?<\/template>/g, '').match(/<[^>]*title="Marketplace"[^>]*>/g) ?? [];
  check('PAR-entry: the top bar\'s Marketplace button and the rail\'s Marketplace item carry `hidden` in the markup (outside the templates)',
    j2(entryTags(indexHtml)) === j2(['<span class="ib" title="Marketplace" hidden>', '<div class="ri host" title="Marketplace" hidden>']), j2(entryTags(indexHtml)));
  check('PAR-entry: a Marketplace entry without `hidden` is caught', j2(entryTags(indexHtml.replace('<span class="ib" title="Marketplace" hidden>', '<span class="ib" title="Marketplace">'))) !== j2(entryTags(indexHtml)));
  const popHtml = APP_HTML.find(p => p.name === 'popout.html')?.text ?? '';
  const popBody = (id: string): string => new RegExp(`<template data-t="${id}">([\\s\\S]*?)</template>`).exec(popHtml)?.[1] ?? '';
  check('PAR-entry: the pop-out page has the same prompt-unsigned template as the main page (a pop-out shows the same prompts)', popBody('prompt-unsigned') !== '' && popBody('prompt-unsigned') === body('prompt-unsigned'));
  // The renderer draws the host's rows as they come: a `staged` row exists only when the host's two switches are on, so no page makes one up.
  check('PAR-entry: no renderer file sets a `staged` phase (the host alone says a copy is staged)', TS_FILES.filter(f => f.name.includes(`renderer-src${path.sep}`)).length > 5
    && TS_FILES.filter(f => f.name.includes(`renderer-src${path.sep}`)).every(f => !/phase\s*[:=]\s*'staged'/.test(f.text)));
}
// ---- the first CSS block of 2026-10-23 (PAR-css-r4): appended to desktop-host.css verbatim, under a comment that names the etag ---------------------------------------
{
  const design = read(path.join(SNAP, 'desktop-host-css-2026-10-23.css')); // the design file itself, saved as is (line 1 names the etag)
  const at = design.indexOf('/* ---------- Marketplace states, install, updates');
  const block = at < 0 ? '' : design.slice(at);
  const ETAG = '1792752509214990';
  const NOTE = `/* Marketplace states, install and updates block: claude-design design-project desktop-host.css etag ${ETAG}, appended verbatim */\n`;
  check('PAR-css-r4: the design snapshot names its etag and holds the round 4 block', design.startsWith(`/* source: claude-design design-project eve-cyno/project/desktop-host.css etag ${ETAG} */`) && block.startsWith('/* ---------- Marketplace states, install, updates ---------- */') && block.length > 1000);
  for (const [name, css] of [['desktop-host.css', read(path.join(PAGES, 'desktop-host.css'))], ['the derived snapshot', SNAP_DESKTOP_CSS]] as const) {
    const i = css.indexOf(NOTE);
    const r5 = css.indexOf('\n/* Marketplace and update corners block: '); // the next block follows it (PAR-css-r5)
    check(`PAR-css-r4: ${name} holds the derivation comment and the block, byte for byte, up to the round 5 block`, i > 0 && block !== '' && sameButFinalNewline(css.slice(i + NOTE.length, r5 > i ? r5 : css.length).replace(/\n+$/, ''), block.replace(/\n+$/, '')) && css.indexOf(NOTE, i + 1) < 0);
  }
  check('PAR-css-r4: the block holds no colour literal and only var() names the repo defines', block !== '' && literalsOf(block).length === 0 && [...block.matchAll(/var\((--[\w-]+)/g)].every(m => read(path.join(PAGES, 'tokens.css')).includes(`${m[1]}:`) || read(path.join(PAGES, 'desktop-host.css')).includes(`${m[1]}:`)));
}

// ---- the second CSS block (PAR-css-r5): appended after the PAR-css-r4 block, verbatim, under a comment that names the etag ---------------------------------
{
  const design = read(path.join(SNAP, 'desktop-host-css-2026-10-27.css')); // the design file itself, saved as is (line 1 names the etag)
  const at = design.indexOf('/* ---------- Marketplace and update corners');
  const block = at < 0 ? '' : design.slice(at);
  const ETAG = '1793055473023300';
  const NOTE = `/* Marketplace and update corners block: claude-design design-project desktop-host.css etag ${ETAG}, appended verbatim */\n`;
  check('PAR-css-r5: the design snapshot names its etag and holds the round 5 block', design.startsWith(`/* source: claude-design design-project eve-cyno/project/desktop-host.css etag ${ETAG} */`) && block.startsWith('/* ---------- Marketplace and update corners ---------- */') && block.length > 500
    && ['.mp-in', '.mp-bar .search:focus-within', '.btn.dis[title]', '.tile.consent .sbox .btn.dis'].every(s => block.includes(s)));
  for (const [name, css] of [['desktop-host.css', read(path.join(PAGES, 'desktop-host.css'))], ['the derived snapshot', SNAP_DESKTOP_CSS]] as const) {
    const i = css.indexOf(NOTE), pf = css.indexOf('\n/* ===== top bar portrait (board 3'); // the map-follow board 3 block follows it (PAR-css-portrait)
    check(`PAR-css-r5: ${name} holds the derivation comment and the block, byte for byte, up to the portrait block`, i > 0 && block !== '' && sameButFinalNewline(css.slice(i + NOTE.length, pf > i ? pf : css.length), block) && css.indexOf(NOTE, i + 1) < 0);
  }
  check('PAR-css-r5: the block holds no colour literal and only var() names the repo defines', block !== '' && literalsOf(block).length === 0 && [...block.matchAll(/var\((--[\w-]+)/g)].every(m => read(path.join(PAGES, 'tokens.css')).includes(`${m[1]}:`) || read(path.join(PAGES, 'desktop-host.css')).includes(`${m[1]}:`)));
}

// ---- the top bar portrait block (PAR-css-portrait): board 3 of the map-follow boards, appended after the PAR-css-r5 block, verbatim from the board file ----
{
  const board = read(path.join(HOST, '..', 'plugins', 'map', 'design', 'board-follow-2026-10-31.css')).split('\n');
  const a = board.findIndex(l => l.startsWith('.chip .nm{max-width:96px')), b = board.findIndex(l => l.startsWith('.hcard .nmx'));
  const whole = a < 0 || b < a ? '' : board.slice(a, b + 1).join('\n');
  // Desktop motion: the motion board's `.av.px.ld` rule pulses the placeholder by opacity and replaces the board-3 sweep, so the sweep (`pf-sh`, its keyframes and
  // its reduced-motion rule) is the one part of this block the app no longer carries. The board file must still hold those lines, or this removal has nothing to remove.
  const SWEEP = ';animation:pf-sh 1.4s linear infinite}\n@keyframes pf-sh{to{background-position:-220% 0}}\n@media (prefers-reduced-motion:reduce){.av.px.ld{animation:none}}\n';
  const block = whole.includes(SWEEP) ? whole.replace(SWEEP, '}\n') : '';
  for (const [name, css] of [['desktop-host.css', read(path.join(PAGES, 'desktop-host.css'))], ['the derived snapshot', SNAP_DESKTOP_CSS]] as const) {
    const i = css.indexOf('\n/* ===== top bar portrait (board 3');
    const tail = i < 0 ? '' : css.slice(i);
    check(`PAR-css-portrait: ${name} holds the board's host rules byte for byte`, block.length > 500 && tail.includes('\n' + block + '\n') && css.indexOf('\n/* ===== top bar portrait (board 3', i + 1) < 0);
  }
}

// ---- the Characters, reorder block (PAR-css-n4): the end of the design desktop-host.css (Artifact 1794057819-80b0), appended verbatim at the end ----
{
  const HEAD = '/* ---------- Characters, reorder (2026-11-07; desktop-host-characters-reorder.html) ---------- */';
  // the newest design copy (2026-11-09, Artifact 1794298176-da68): the block is the reorder one with the text role on `.fh .hint`
  const DESIGN_CSS = readOr(path.join(SNAP, 'desktop-host-css-2026-11-09.css'));
  const at = DESIGN_CSS.indexOf(`\n${HEAD}\n`);
  const block = at < 0 ? '' : DESIGN_CSS.slice(at + 1);
  check('PAR-css-n4: the design snapshot ends with the block, and the block holds the reorder rules', block.length > 1500 && DESIGN_CSS.indexOf(HEAD, at + 2) < 0
    && ['.ogrip {', '.orow.slot {', '.card.slot {', '.orow.lifted, .card.lifted {', '.orow.lift, .card.lift {', '.rmark {', '.rmark.b {', '.fh .hint {', '@media (prefers-reduced-motion: reduce) { .orow.lift, .card.lift { transition: none; } }'].every(s => block.includes(s)));
  // 2026-11-13: the ESI write board's two host rules (.ew-slot, .ew-line; lines 10 and 11 of its snapshot, PAR-esiwrite-css) are appended verbatim after the block
  // The motion board's lift line (the whole transition shorthand, desktop-host.css motion block) replaces the reorder block's reduced-motion `transition: none` rule, which the repo copies drop.
  const DEAD_REDUCED_LIFT = '@media (prefers-reduced-motion: reduce) { .orow.lift, .card.lift { transition: none; } }\n';
  const b2Rules = readOr(path.join(SNAP, 'desktop-host-esi-write-html-2026-11-13.html')).split('\n').slice(9, 11).join('\n');
  for (const [name, css] of [['desktop-host.css', read(path.join(PAGES, 'desktop-host.css'))], ['the derived snapshot', SNAP_DESKTOP_CSS]] as const) {
    const k = css.indexOf(`\n\n${MOTION_HEADER}`); // the desktop motion block (2026-11-16) is appended after the ESI write rules
    const i = css.indexOf(`\n${HEAD}\n`);
    check(`PAR-css-n4: ${name} ends with the block, then board B2's .ew-slot and .ew-line rules, byte for byte`, i > 0 && block !== '' && /^\.ew-slot \{[^\n]*\n\.ew-line \{/.test(b2Rules)
      && sameButFinalNewline(css.slice(i + 1, k < 0 ? undefined : k + 1), `${block.replace(DEAD_REDUCED_LIFT, '').replace(/\n$/, '')}\n${b2Rules}`) && css.indexOf(HEAD, i + 2) < 0);
  }
  check('PAR-css-n4: the block holds no colour literal and only var() names the repo defines', block !== '' && literalsOf(block).length === 0 && [...block.matchAll(/var\((--[\w-]+)/g)].every(m => read(path.join(PAGES, 'tokens.css')).includes(`${m[1]}:`) || read(path.join(PAGES, 'desktop-host.css')).includes(`${m[1]}:`)));
}
// ---- the Characters, reorder templates (PAR-n4-templates): the grip, the header hint and the live line are the board's markup; both overview pages carry the same copies ----
{
  const GRIP = '<span class="ogrip" title="Drag to reorder"><svg class="i"><use href="#i-grip"/></svg></span>';
  const ICON = '<svg class="i"><use href="#i-chr"/></svg>';
  const WANT: [string, string][] = [['ov-grip', GRIP], ['ov-hint', '<span class="hint"></span>'], ['ov-live', '<div class="stl ice" style="padding:0 24px 8px"></div>'], ['ov-live-icon', ICON]];
  check('PAR-n4-templates: the board has the grip, the hint and the live line (empty, and with its icon)', N4_HTML.includes(GRIP) && N4_HTML.includes('<span class="hint">Drop to place ') && N4_HTML.includes('<div class="stl ice" style="padding:0 24px 8px"></div>')
    && N4_HTML.includes(`<div class="stl ice" style="padding:0 24px 8px">${ICON}Moved `));
  for (const page of ['index.html', 'characters.html']) {
    const html = APP_HTML.find(p => p.name === page)?.text ?? '';
    for (const [id, body] of WANT) check(`PAR-n4-templates: ${page} has ${id} as the board's markup (the hint and the live line without their text)`, html.includes(`<template data-t="${id}">${body}</template>`));
    check(`PAR-n4-templates: ${page} carries the grip symbol of the Home reorder board`, /<symbol id="i-grip" viewBox="0 0 24 24">/.test(html));
  }
}

// ---- Plugin settings form templates: each pf-* template is a verbatim fragment of the plugin form snapshot (the 2026-11-01 board adds Play beside a select) ----
{
  const indexHtml = APP_HTML.find(p => p.name === 'index.html')?.text ?? '';
  const templates = [...indexHtml.matchAll(/<template data-t="(pf-[\w-]+)">([\s\S]*?)<\/template>/g)].map(m => ({ id: m[1], body: m[2] }));
  const form = DP2_HTML[2];
  const WANT = ['pf-page', 'pf-page-narrow', 'pf-fld-text', 'pf-fld-number', 'pf-fld-toggle', 'pf-fld-select', 'pf-play', 'pf-fld-radios', 'pf-foot', 'pf-sum-bad', 'pf-err', 'pf-saved', 'pf-none', 'pf-undrawable'];
  check('PAR-pluginform: the form templates are present', WANT.every(id => templates.some(t => t.id === id)) && templates.length === WANT.length, String(templates.length));
  // The header and the empty slab under it: the head is verbatim, the closing tag is the page's.
  const HEADS = new Set(['pf-page', 'pf-page-narrow']);
  const notBoard = templates.filter(t => !(HEADS.has(t.id) ? t.body.endsWith('</div>') && form.includes(t.body.slice(0, -'</div>'.length)) : form.includes(t.body))).map(t => t.id);
  check('PAR-pluginform: every pf-* template is a verbatim fragment of the plugin form snapshot (but for the closing tag of the header)', notBoard.length === 0, notBoard.join(' '));
  check('PAR-pluginform: a template that differs by one byte is caught', !form.includes((templates.find(t => t.id === 'pf-none')?.body ?? '').replace('This plugin has no settings.', 'This plugin has no setting.')));
  // The page's text rules are the host's: one shared module in both trees, and the page imports its copy.
  const page = TS_FILES.find(f => f.name === path.join('renderer-src', 'settings-plugin-form.ts'))?.text ?? '';
  check('PAR-pluginform: the page runs the shared rules and builds no HTML from a plugin string', /from '\.\/formrules\.gen\.js'/.test(page) && !/innerHTML|insertAdjacentHTML|outerHTML/.test(page));
}

// ---- Appearance templates: board fragments of the themes snapshot; the composed ones are listed and pinned by class -------
{
  const indexHtml = APP_HTML.find(p => p.name === 'index.html')?.text ?? '';
  const templates = [...indexHtml.matchAll(/<template data-t="((?:app|thm|acc|pkg|font|density|dlg-remove-pkg)[\w-]*)">([\s\S]*?)<\/template>/g)].map(m => ({ id: m[1], body: m[2] }));
  const WANT = ['app-page', 'thm-gh', 'thm-gh-pkg', 'thm-card', 'thm-pv', 'pkg-row', 'pkg-note', 'app-lower', 'acc-slab', 'acc', 'acc-lc', 'acc-foot', 'font-slab', 'font-row',
    'font-foot', 'density-slab', 'pkg-details', 'pkg-lic', 'app-note', 'pkg-offer', 'app-error', 'pkg-refusal', 'font-menu', 'font-item', 'dlg-remove-pkg'];
  check('PAR-appearance: the Appearance templates are present', WANT.every(id => templates.some(t => t.id === id)) && templates.length === WANT.length, String(templates.length));
  // A head is a verbatim prefix of a board element; the closing tags are the page's. Composed: built from drawn pieces where the board has the state only in script
  // or not at all (divergence.md); they may use only snapshot classes (PAR-classes) and are listed here so a new one cannot slip in.
  const HEADS = new Set(['app-page', 'app-lower', 'acc-slab', 'font-slab', 'pkg-lic', 'app-note']);
  const COMPOSED = new Set(['pkg-offer', 'app-error', 'pkg-refusal', 'font-menu', 'font-item', 'dlg-remove-pkg']);
  const headOk = (body: string): boolean => {
    let rest = body;
    for (let i = 0; i < 3 && !THEMES_HTML.includes(rest); i++) { const m = /<\/(?:div|span|pre)>$/.exec(rest); if (!m) return false; rest = rest.slice(0, m.index); }
    return THEMES_HTML.includes(rest) && rest.length > 20;
  };
  const DLG_WRAP = '<div class="dlg cmp" style="width:600px;height:540px">'; // the board's dlg element (script), around its innerHTML string
  const notBoard = templates.filter(t => !(COMPOSED.has(t.id) || (HEADS.has(t.id) ? headOk(t.body)
    : t.id === 'pkg-details' ? t.body.startsWith(DLG_WRAP) && t.body.endsWith('</div>') && THEMES_HTML.includes(t.body.slice(DLG_WRAP.length, -'</div>'.length))
      : THEMES_HTML.includes(t.body)))).map(t => t.id);
  check('PAR-appearance: every non-composed template is a verbatim fragment of the themes snapshot (heads: but for the closing tags)', notBoard.length === 0, notBoard.join(' '));
  check('PAR-appearance: the composed templates are exactly the listed ones', j2(templates.filter(t => !THEMES_HTML.includes(t.body) && !HEADS.has(t.id) && t.id !== 'pkg-details').map(t => t.id).sort()) === j2([...COMPOSED].sort()));
  check('PAR-appearance: a template that differs by one byte is caught', !THEMES_HTML.includes((templates.find(t => t.id === 'acc-lc')?.body ?? '').replace('Dashed: under 3:1', 'Dashed: under 3.1')) && !headOk('<div class="slab tight" data-acc-slab=""><h4>Accents</h4>'));
  const src = TS_FILES.find(f => f.name === path.join('renderer-src', 'settings-appearance.ts'))?.text ?? '';
  // The page's font choices (its renderer cannot import host/src) are the host's FONT_NAMES: same names and keys, same order.
  const pageFonts = [...src.matchAll(/\{ key: '([a-z-]+)', name: '([^']+)', family: '--font-[a-z-]+' \}/g)].map(m => [m[2], m[1]]);
  check('PAR-appearance: the page\'s FONTS are the host\'s FONT_NAMES', pageFonts.length === 4 && j2(pageFonts) === j2(Object.entries(FONT_NAMES)), j2(pageFonts));
  check('PAR-appearance: a different font list is caught', j2([['Figtree', 'figtree']]) !== j2(Object.entries(FONT_NAMES)));
  check('PAR-appearance: the page builds no HTML from a package string', src.length > 0 && !/innerHTML|insertAdjacentHTML|outerHTML|createContextualFragment/.test(src));
}

// ---- the Motion slab template (desktop motion, board lines 748-751) ---------------------------------------------------
{
  const indexHtml = APP_HTML.find(p => p.name === 'index.html')?.text ?? '';
  const m = /<template data-t="mo-slab">([\s\S]*?)<\/template>/.exec(indexHtml);
  const body = m?.[1] ?? '';
  check('PAR-mo-slab: the template body is board lines 748-751 of the motion snapshot, verbatim', body !== '' && MOTION_BODY.includes(body) && body === MOTION_LINES.slice(747, 751).join('\n'));
  check('PAR-mo-slab: the template keeps its data-mo-set, data-mo-src and data-mo-desc hooks', ['full', 'reduced', 'off', 'system'].every(v => body.includes(`data-mo-set="${v}"`)) && body.includes('data-mo-src') && body.includes('data-mo-desc'));
  check('PAR-mo-slab: a template that differs by one byte is caught', !MOTION_BODY.includes(body.replace('Follow the system', 'Follow the systen')));
  // The texts the page sets at draw time are the board's: DESC (line 875) and the note line (750). No divergence is left (2026-11-19).
  const pageSrc = TS_FILES.find(f => f.name === path.join('renderer-src', 'settings-appearance.ts'))?.text ?? '';
  const boardDesc = /var DESC = \{ full: '([^']*)', reduced: '([^']*)', off: '([^']*)' \};/.exec(MOTION_BODY);
  const pageDesc = /const MO_DESC: Record<[^>]*> = \{ full: '([^']*)', reduced: '([^']*)', off: '([^']*)' \};/.exec(pageSrc);
  check('PAR-mo-slab: the page\'s level descriptions are the board\'s DESC, byte for byte', !!boardDesc && !!pageDesc && boardDesc.slice(1).join('|') === pageDesc.slice(1).join('|') && boardDesc[1].endsWith('The Map eases to a system.'), pageDesc?.[1]);
  const pageNote = /const MO_NOTE = '([^']*)';/.exec(pageSrc)?.[1];
  const boardNote = />(Reduced shows every change[^<]*)</.exec(MOTION_LINES[749] ?? '')?.[1];
  check('PAR-mo-slab: the page sets the note line to board line 750, byte for byte', !!pageNote && !!boardNote && boardNote.endsWith(' The Map has its own switch in Settings, Plugins, Map.') && pageNote === boardNote, pageNote);
}

// ---- the Text size slab (desktop text size board 8581): the snapshot, the one host CSS rule, the template, the page's texts -----------------
{
  const TS_SRC = '<!-- source: claude-design-artifact design-system version 1795203991-42e9 project/eve-cyno/project/desktop-text-size.html sha256 27e7f37211f67b50864d46d142aa71bafe06895fc19af414e8584db8aefd3f11 -->\n';
  const SNAP_TS = read(path.join(SNAP, 'desktop-text-size-html-2026-11-20-b.html'));
  const TS_BODY = SNAP_TS.slice(SNAP_TS.indexOf('\n') + 1);
  check('PAR-snap-text-size: the text size board snapshot starts with its source comment, the sha256 is of the rest',
    SNAP_TS.startsWith(TS_SRC) && createHash('sha256').update(TS_BODY).digest('hex') === '27e7f37211f67b50864d46d142aa71bafe06895fc19af414e8584db8aefd3f11');
  // The one new rule moved from the board to the design's desktop-host.css (artifact 1795186963-1f6d): the board has no style block for it, the host CSS has it without a cursor.
  const rule = '.seg2 span.dis { opacity: .4; }';
  check('PAR-ts-slab: the board carries no ts-host style and no .seg2 span.dis rule of its own', !TS_BODY.includes('id="ts-host"') && !TS_BODY.split('\n').some(l => l.startsWith('.seg2 span.dis {')));
  check('PAR-ts-slab: the rule .seg2 span.dis is in desktop-host.css word for word, and sets no cursor (the not-allowed policy applies)', read(path.join(PAGES, 'desktop-host.css')).includes(`\n${rule}\n`), rule);
  // The template is the board's slab (frame 1) byte for byte, but for the data-ts-* hooks the page binds to and the line breaks between rows.
  const OPEN = '<div class="slab tight" style="margin-top:14px"><div class="hr" style="border-bottom:0;padding:0 0 6px"><h4 style="margin:0;flex:1">Text size</h4>';
  const MO_OPEN = '<div class="slab tight" style="margin-top:14px"><div class="hr" style="border-bottom:0;padding:0 0 6px"><h4 style="margin:0;flex:1">Motion</h4>';
  const a = TS_BODY.indexOf(OPEN);
  const boardSlab = a < 0 ? '' : TS_BODY.slice(a, TS_BODY.indexOf(MO_OPEN, a));
  const indexHtml = APP_HTML.find(p => p.name === 'index.html')?.text ?? '';
  const body = /<template data-t="ts-slab">([\s\S]*?)<\/template>/.exec(indexHtml)?.[1] ?? '';
  const HOOKS = / data-ts-[a-z]+(?:="[^"]*")?/g;
  check('PAR-ts-slab: the template is the board slab of frame 1 but for the data-ts hooks', boardSlab !== '' && body !== '' && body.replace(/\n/g, '').replace(HOOKS, '') === boardSlab, body.slice(0, 80));
  check('PAR-ts-slab: the template keeps its hooks (five data-ts-set, data-ts-src, data-ts-desc, data-ts-note, data-ts-reset)',
    [90, 100, 110, 125, 150].every(v => body.includes(`data-ts-set="${v}"`)) && ['data-ts-src', 'data-ts-desc', 'data-ts-note', 'data-ts-reset'].every(h => body.includes(h)));
  check('PAR-ts-slab: a template that differs by one byte is caught', body.replace(/\n/g, '').replace(HOOKS, '').replace('Reset to 100 %', 'Reset to 100 %%') !== boardSlab);
  // The texts the page sets at draw time: the board's (frames 1, 2, 4) and our wording for the steps the board does not draw.
  // The control is renderer-src/textsize-control.ts since the wizard step shares it; Settings only composes the note from its texts.
  const pageSrc = TS_FILES.find(f => f.name === path.join('renderer-src', 'textsize-control.ts'))?.text ?? '';
  const settingsSrc = TS_FILES.find(f => f.name === path.join('renderer-src', 'settings-appearance.ts'))?.text ?? '';
  const pageDesc = /const TS_DESC: Record<[^>]*> = \{ 90: '([^']*)', 100: '([^']*)', 110: '([^']*)', 125: '([^']*)', 150: '([^']*)' \};/.exec(pageSrc);
  const WANT_DESC = ['10 % smaller than the default.', 'The default size.', '10 % larger than the default.', '25 % larger than the default.', '50 % larger than the default.'];
  check('PAR-ts-slab: the page\'s row descriptions are the board\'s and the owner\'s, in order', !!pageDesc && j2(pageDesc.slice(1)) === j2(WANT_DESC), pageDesc?.slice(1).join('|'));
  check('PAR-ts-slab: the board draws the descriptions of 100, 110 and 125 %', ['The default size.', '25 % larger than the default.', '10 % larger than the default.'].every(s => boardSlab === '' ? false : TS_BODY.includes(`<div class="gr sub">${s}</div>`)));
  const what = /const TS_WHAT = '([^']*)';/.exec(pageSrc)?.[1], keeps = /const TS_KEEPS = '([^']*)';/.exec(pageSrc)?.[1];
  const note = what !== undefined && keeps !== undefined ? `${what} ${keeps}` : undefined;
  const grow = /const TS_GROWS = "([^"]*)";/.exec(pageSrc)?.[1];
  const boardNote = />(Makes text and controls[^<]*?Ctrl\+0 resets it\.)</.exec(TS_BODY);
  const boardGrown = />(Makes text and controls[^<]*?Ctrl\+0 resets it\.)( The window's smallest size grows with the text\.)</.exec(TS_BODY);
  check('PAR-ts-slab: the page sets the note to the board\'s, and the growth line at every step above 100 %', !!note && !!grow && !!boardNote && note === boardNote[1] && boardGrown?.[1] === note && grow === " The window's smallest size grows with the text." && boardGrown[2] === grow, note);
  // Frame 4 (110 % chosen, 150 % greyed): the whole note is the page's note, the growth line and the reason, in that order (the growth line is on the board too).
  check('PAR-ts-slab: the whole note of the board\'s "step the display cannot hold" frame is the page\'s texts joined', !!note && !!grow && TS_BODY.includes(`>${note}${grow} This display is too small for 150 %.<`) && /\(capped \? TS_CAPPED\(cur\) : cur > 100 \? TS_GROWS : ''\) \+ TS_TOO_SMALL\(tooSmall, capped\)/.test(pageSrc) && settingsSrc.includes('`${TS_WHAT} ${TS_KEEPS}${tail}`'));
  check('PAR-ts-slab: the disabled segment\'s title is the board\'s reason', TS_BODY.includes('title="This display is too small for 150 %." aria-disabled="true">150 %</span>') && /`This display is too small for \$\{[a-z.]+\} %\.`/.test(pageSrc));
  // Copy only (divergence.md): a selected step that does not fit (a size kept from a larger display) gets its own line in place of the growth
  // line, so the note never says the window grows to a size the display cannot hold; the other steps keep the board's reason.
  check('PAR-ts-slab: the selected step that does not fit says the window is capped, in place of the growth line',
    /const TS_CAPPED = \(pct: number\): string => ` This display is too small for \$\{pct\} %, so the window is capped at the screen size\.`;/.test(pageSrc)
    && /\(capped \? TS_CAPPED\(cur\) : cur > 100 \? TS_GROWS : ''\)/.test(pageSrc));
  // Each reason once: the other steps that do not fit share one sentence, and a step the capped line already names is not repeated.
  check('PAR-ts-slab: the note names every step that does not fit once, in one sentence',
    /const tooSmall: number\[\] = \[\];/.test(pageSrc) && /TS_TOO_SMALL\(tooSmall, capped\)/.test(pageSrc) && pageSrc.includes("' It is also' : ' This display is'") && !/tooSmall\.map\(s => ` \$\{s\}`\)/.test(pageSrc));
}

// ---- the stylesheet set is pinned ----------------------------------------------------------------------------------
const SHEETS = ['tokens.css', 'fonts.css', 'desktop-host.css', 'glue.css'];
const onDisk = fs.readdirSync(PAGES).filter(f => f.endsWith('.css')).sort();
check('PAR-sheets: host/renderer/host holds exactly the four stylesheets', j2(onDisk) === j2([...SHEETS].sort()), onDisk.join(' '));
for (const p of APP_HTML) {
  const hrefs = [...p.text.matchAll(/<link\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)].map(m => m[1] ?? m[2] ?? m[3]);
  check(`PAR-pages-link-themes: ${p.name} links the stylesheets in order, themes.css right after tokens.css`, j2(hrefs) === j2([SHEETS[0], 'themes.css', ...SHEETS.slice(1)]), hrefs.join(' '));
}
// PAR-icon-list: the renderer's copy of the icon names (common.ts, R5) equals appearance.ts's list, in order (the renderer cannot import host/src).
function iconsOf(src: string): string[] | null {
  const m = /const ICONS = \[([^\]]*)\];/.exec(src);
  return m ? [...m[1].matchAll(/'([a-z]+)'/g)].map(x => x[1]) : null;
}
{
  const common = TS_FILES.find(f => f.name === path.join('renderer-src', 'common.ts'));
  check('PAR-icon-list: common.ts lists the icons of appearance.ts, in order', !!common && JSON.stringify(iconsOf(common.text)) === JSON.stringify([...ICONS]), String(iconsOf(common?.text ?? '')?.length));
  check('PAR-icon-list: a list that differs is caught', JSON.stringify(iconsOf("const ICONS = ['radar', 'flag'];")) !== JSON.stringify([...ICONS]) && iconsOf('nothing') === null);
}
// PAR-scroll-class: every host scroller takes `.scroll` and no page sets an inline `overflow-y: auto` any more (as a property, through setProperty or in
// an Object.assign). The one exception is in prompt.ts, once: it sets it beside the class on the same element, in one statement pair
// (`el.classList.add('scroll'); el.style.overflowY = 'auto';`), because the board's `.dlg.cmp .dlg-b { overflow: hidden }` outranks the class on the compact dialog's
// body, which scrolls under the prompt's pinned footer (divergence.md).
{
  const text = (n: string) => TS_FILES.find(f => f.name === path.join('renderer-src', n))?.text ?? '';
  const PAIR = /(?<![\w.$])(\w+)\.classList\.add\('scroll'\);\s*\1\.style\.overflowY = 'auto';/g;
  const BANNED = /overflowY\s*[:=]\s*['"`]auto['"`]|overflow-y\s*:\s*auto|['"`]overflow-y['"`]\s*,\s*['"`]auto['"`]/;
  // Whether `t` sets an inline overflow-y: auto outside the one allowed pairing (`pairs`: how many pairings the file may have)
  const lone = (t: string, pairs = 0): boolean => (t.match(PAIR) ?? []).length > pairs || BANNED.test(t.replace(PAIR, ''));
  const inline = TS_FILES.filter(f => lone(f.text, f.name === path.join('renderer-src', 'prompt.ts') ? 1 : 0)).map(f => f.name);
  check('PAR-scroll-class: no renderer file sets an inline overflow-y: auto (prompt.ts once, beside .scroll on the same element)', inline.length === 0, inline.join(' '));
  check('PAR-scroll-class: the prompt\'s pinned body is the one pairing', (text('prompt.ts').match(PAIR) ?? []).length === 1);
  const pair = "body.classList.add('scroll'); body.style.overflowY = 'auto';";
  check('PAR-scroll-class: what is caught and what is not', lone("b.style.overflowY = 'auto';", 1) && lone(`a.classList.add('scroll'); b.style.overflowY = 'auto';`, 1)
    && lone(`x.body.classList.add('scroll'); body.style.overflowY = 'auto';`, 1) && lone(`body.classList.add('scroll'); x.body.style.overflowY = 'auto';`, 1)
    && lone("b.style.setProperty('overflow-y', 'auto');", 1) && lone("Object.assign(b.style, { overflowY: 'auto' });", 1) && lone('<div style="overflow-y: auto">', 1)
    && lone(pair, 0) && lone(`${pair}\n${pair}`, 1) && !lone(pair, 1));
  for (const n of ['overview.ts', 'wizard.ts', 'prompt.ts', 'notify.ts', 'onboarding.ts', 'settings.ts', 'palette.ts', 'menus.ts']) {
    check(`PAR-scroll-class: ${n} gives its scroller .scroll`, /classList\.add\('scroll'\)/.test(text(n)));
  }
  check('PAR-scroll-class: the home-scroll template is the board\'s .tscroll with .scroll', /<template data-t="home-scroll"><div class="tscroll scroll"><div class="tiles g3"><\/div><\/div><\/template>/.test(read(path.join(PAGES, 'index.html'))));
  check('PAR-scroll-class: the home grid sits in a .tscroll, not in an inline-styled grid', /tscroll/.test(text('home.ts')) && !/min-height:0;overflow/.test(text('home.ts')));
}
// PAR-reorder-markup: the grip (first child of every tile template but "Add plugin") and the live line are the board's bytes.
{
  const ro = B4C_HTML[B4C_SNAPS.findIndex(([n]) => n === 'desktop-host-home-reorder')];
  const grip = /<span class="tgrip" title="Drag to reorder">.*?<\/span>/.exec(ro)?.[0] ?? '';
  const html = read(path.join(PAGES, 'index.html'));
  const tiles = ['tile', 'tile-normal', 'tile-attention', 'tile-disabled', 'tile-crashed', 'tile-consent', 'tile-own', 'tile-suspended', 'tile-first', 'tile-update', 'tile-revoked'];
  check('PAR-reorder-markup: the board has the grip', grip.includes('#i-grip'), grip);
  for (const t of tiles) {
    const m = new RegExp(`<template data-t="${t}"><div class="tile [^"]*">(.*?)<div class="th">`).exec(html);
    check(`PAR-reorder-markup: template ${t} starts with the board's grip`, !!grip && m?.[1] === grip, m?.[1] ?? 'no template');
  }
  check('PAR-reorder-markup: tile-add has no grip', !/<template data-t="tile-add">.*?tgrip.*?<\/template>/.test(html));
  const live = /<div class="stl ice" style="padding:0 24px"><svg class="i"><use href="#i-chr"\/><\/svg>/.exec(ro)?.[0] ?? '';
  check('PAR-reorder-markup: home-live is the board\'s live line without its text', live !== '' && html.includes(`<template data-t="home-live">${live}</div></template>`), live);
}
function j2(v: unknown): string { return JSON.stringify(v); }
// Every glue rule is pinned with its exact declaration: the selector sets come from cursorsel.ts (shared with the GUI checks).
const GLUE_RULES = new Map<string, string[]>([
  ['.tb .drag', ['-webkit-app-region: drag']],
  ['.tb .tb-b', ['-webkit-app-region: no-drag']],
  ['[data-host-drag="1"] .tb .drag', ['-webkit-app-region: no-drag']],
  ['[hidden]', ['display: none !important']],
  ['.cards .ogrip', ['opacity: .55']], // a card's grip is as dim-visible as a row's, not hidden until hover (divergence.md)
  ['.ogrip', ['touch-action: none']], // a touch drag on a character's grip is ours, not a scroll (divergence.md)
  [':root', ['cursor: default']],
  [POINTER_SELECTOR, ['cursor: pointer']],
  [GRAB_SELECTOR, ['cursor: grab']],
  [GRABBING_SELECTOR, ['cursor: grabbing !important']],
  [NOT_ALLOWED_SELECTOR, ['cursor: not-allowed']],
  [TEXT_SELECTOR, ['cursor: text']],
]);
function glueOutside(css: string): string[] {
  const c = stripComments(css);
  const bad: string[] = [];
  for (const m of c.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    const sel = m[1].trim().replace(/\s+/g, ' ');
    const decl = m[2].trim().replace(/;$/, '').trim().replace(/\s+/g, ' ');
    if (!GLUE_RULES.get(sel)?.includes(decl)) bad.push(`${sel.slice(0, 40)}{${decl.slice(0, 40)}}`);
  }
  const rest = c.replace(/[^{}]*\{[^{}]*\}/g, '').trim();
  if (rest) bad.push(rest.slice(0, 40));
  return bad;
}
const glueBadSel = glueOutside(read(path.join(PAGES, 'glue.css')));
check('PAR-glue-props: glue.css has only the allowed rules with their exact values (no @import, no other selector)', glueBadSel.length === 0, glueBadSel.join(' | '));
{ // PAR-glue-cursor: glue.css holds the six cursor rules in order (default on :root, pointer, grab, grabbing, not-allowed, text); a later rule of equal specificity wins
  const rules = [...stripComments(read(path.join(PAGES, 'glue.css'))).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => [m[1].trim().replace(/\s+/g, ' '), m[2].trim().replace(/;$/, '').trim()]).filter(r => r[1].startsWith('cursor'));
  const want = [[':root', 'cursor: default'], [POINTER_SELECTOR, 'cursor: pointer'], [GRAB_SELECTOR, 'cursor: grab'], [GRABBING_SELECTOR, 'cursor: grabbing !important'], [NOT_ALLOWED_SELECTOR, 'cursor: not-allowed'], [TEXT_SELECTOR, 'cursor: text']];
  check('PAR-glue-cursor: glue.css holds exactly R7\'s six cursor rules in order', j2(rules) === j2(want), rules.map(r => r[1]).join(' | '));
}
check('PAR-glue-props: a foreign cursor value is caught', glueOutside(':root { cursor: url(x.png) }').length === 1);
check('PAR-glue-props: color-scheme light is caught', glueOutside(':root { color-scheme: light }').length === 1);
check('PAR-glue-no-color-scheme: glue.css leaves color-scheme to tokens.css (the theme\'s --scheme)', glueOutside(':root { color-scheme: dark }').length === 1 && !/color-scheme/.test(stripComments(read(path.join(PAGES, 'glue.css')))));
check('PAR-glue-props: a cursor on the drag area is caught', glueOutside('.tb .drag { cursor: pointer }').length === 1);
check('PAR-glue-props: a pinned :root cursor passes, another one is caught', glueOutside(':root { cursor: default }').length === 0 && glueOutside(':root { cursor: pointer }').length === 1);
check('PAR-glue-props: a color declaration is caught', glueOutside('[hidden] { color: red }').length === 1);
check('PAR-glue-props: the pointer rule is the shared selector', glueOutside(`${POINTER_SELECTOR} { cursor: pointer }`).length === 0);
check('PAR-glue-props: @import before a valid rule is caught', glueOutside('@import url("x.css");\n.tb .drag { -webkit-app-region: drag }').length === 1);
check('PAR-glue-props: a trailing @import is caught', glueOutside('.tb .drag { -webkit-app-region: drag }\n@import "x.css";').length === 1);

{ // PAR-scrolldrag-shared: the scrollbar-thumb drag of a list that is not natively scrollable lives in scrolldrag.ts only; the gate list and the licence list call it
  const RS = path.join(HOST, 'renderer-src');
  const src = (f: string) => stripComments(read(path.join(RS, f)));
  const helper = fs.existsSync(path.join(RS, 'scrolldrag.ts')) ? src('scrolldrag.ts') : '';
  check('PAR-scrolldrag-shared: scrolldrag.ts owns the pointerdown thumb drag (window pointer listeners, pointercancel)', /addEventListener\('pointerdown'/.test(helper) && /pointercancel/.test(helper) && /export function dragThumb/.test(helper));
  for (const f of ['prompt.ts', 'settings-appearance.ts']) {
    const t = src(f);
    check(`PAR-scrolldrag-shared: ${f} imports dragThumb and has no pointerdown thumb drag of its own`, /import \{ dragThumb \} from '\.\/scrolldrag\.js'/.test(t) && /dragThumb\(/.test(t) && !/addEventListener\('pointerdown'/.test(t) && !/addEventListener\('pointercancel'/.test(t));
  }
}
// ---- text roles (contrast, 2026-11-09): the Artifact copies, and the app's stylesheets carrying their edits --------------------------------------------------
// Artifact version 1794298176-da68: tokens.themes-draft.css (the scope rule derives --c-ice-text, --c-ok-text, --c-warn-text, --c-bad-text and --c-line-ctl), desktop-host.css (the
// colour declarations that draw text read them) and catppuccin-themes.package-draft.css (Latte's muted and dim text) were saved whole; line 1's sha256 is of the bytes after it.
{
  // 2026-11-10 (dark contrast, the dialog list fade): tokens.themes-draft.css is Artifact version 1794301063-eda0 and desktop-host.css 1794303565-5208 (the fade state; 2026-11-19: 1795045141-0672, which adds the motion block and .r4-lab, so this check reads that snapshot); the Latte package file is unchanged (da68)
  const O7: [string, string, string, string][] = [['tokens.themes-draft.css', 'tokens-themes-draft-css', '2026-11-10', '1794301063-eda0'], ['desktop-host.css', 'desktop-host-css', '2026-11-19', '1795045141-0672'],
    ['catppuccin-themes.package-draft.css', 'catppuccin-themes-package-draft-css', '2026-11-09', '1794298176-da68']];
  const raw: Record<string, string> = {};
  for (const [file, snap, date, O7_VERSION] of O7) {
    const text = readOr(path.join(SNAP, `${snap}-${date}.css`));
    const m = new RegExp(`^/\\* source: claude-design-artifact design-system version ${O7_VERSION} project/eve-cyno/project/${file.replace(/\./g, '\\.')} sha256 ([0-9a-f]{64}) \\*/\n`).exec(text);
    check(`PAR-snap-o7: ${file} starts with its Artifact source comment, and the sha256 is of the rest`, m !== null && createHash('sha256').update(text.slice(m[0].length)).digest('hex') === m[1]);
    raw[file] = m ? text.slice(m[0].length) : '';
  }
  // tokens.css carries the Artifact's text-role block word for word
  const tokensRaw = raw['tokens.themes-draft.css'], tokensApp = read(path.join(PAGES, 'tokens.css'));
  const a = tokensRaw.indexOf('  /* text roles (contrast, 2026-11-09)'), b = tokensRaw.indexOf("  /* fonts: the user's choice wins");
  check('PAR-o7-tokens: tokens.css holds the Artifact\'s text-role block word for word (six derived roles)', a > 0 && b > a && tokensApp.includes(tokensRaw.slice(a, b))
    && ['--c-ice-text', '--c-ok-text', '--c-warn-text', '--c-bad-text', '--c-line-ctl', '--c-dim-bar'].every(k => tokensRaw.slice(a, b).includes(`${k}: `)));
  // desktop-host.css: every text-role declaration of the Artifact's rules is in the rule of the same selector in the app's stylesheet, and the colour roles the app still draws as plain
  // `color: var(--c-ice|ok|bad|warn)` are among the Artifact's (icons of controls, the plugin colour)
  const RULE = /([^{}]+)\{([^{}]*)\}/g;
  const rulesOf = (css: string): Map<string, string> => {
    const out = new Map<string, string>();
    for (const m of css.matchAll(RULE)) { const sel = m[1].replace(/\/\*[\s\S]*?\*\//g, '').trim(); out.set(sel, (out.get(sel) ?? '') + m[2]); }
    return out;
  };
  const appCss = read(path.join(PAGES, 'desktop-host.css')), rawRules = rulesOf(raw['desktop-host.css']), appRules = rulesOf(appCss);
  const DECL = /(?:^|[;\s])((?:color|--tt|--st): var\([^;]*(?:-text|--tt|--st)\)[^;]*|border: 1px solid var\(--c-line-ctl\))/g;
  const missing: string[] = [], seen: string[] = [];
  for (const [sel, body] of rawRules) {
    if (/^\.(g-|cap\b)/.test(sel)) continue; // the design's gallery chrome, cut from the app's copy
    for (const m of body.matchAll(DECL)) { seen.push(sel); if (!(appRules.get(sel) ?? '').includes(m[1])) missing.push(`${sel}: ${m[1]}`); }
  }
  check('PAR-o7-css: every text-role declaration of the Artifact\'s desktop-host.css is in the app\'s rule of the same selector', seen.length >= 40 && missing.length === 0, `${seen.length} declarations; ${missing.slice(0, 4).join(' | ')}`);
  const PLAIN = /(?<![-\w])color: var\(--c-(?:ice|ok|bad|warn)\)/;
  const plainApp = [...appRules].filter(([, body]) => PLAIN.test(body)).map(([sel]) => sel), plainRaw = new Set([...rawRules, ...rulesOf(SHOTS_CSS)].filter(([, body]) => PLAIN.test(body)).map(([sel]) => sel));
  check('PAR-o7-css: a rule that still draws a status or accent role as plain colour is one of the Artifact\'s (icons of controls)', plainApp.every(sel => plainRaw.has(sel)) && plainApp.length > 5, plainApp.filter(sel => !plainRaw.has(sel)).join(' | '));
  check('PAR-o7-css: no template, stylesheet or script draws warning words in plain --c-warn (it is the fill and border role)',
    // the Artifact's own icon rule of the failed screenshot tile colours an icon, not words
    !/(?<![-\w])color:\s*var\(--c-warn\)/.test(appCss.replace('.mp-shot.failed .i { color: var(--c-warn); }', '')) && APP_HTML.every(p => !/<template[\s\S]*?(?<![-\w])color:\s*var\(--c-warn\)[\s\S]*?<\/template>/.test(p.text)) && TS_FILES.every(f => !/\.color = [^;]*'var\(--c-warn\)'/.test(f.text)));
  // Latte: theme.json holds the Artifact's muted and dim text (hexes outside the palette)
  const pkgDraft = raw['catppuccin-themes.package-draft.css'];
  const latteBlock = pkgDraft.slice(pkgDraft.indexOf('[data-theme="pkg:catppuccin-themes/latte"]'), pkgDraft.indexOf('[data-theme="pkg:catppuccin-themes/frappe"]'));
  const themeJson = JSON.parse(read(path.join(HOST, 'themes', 'dev.evecyno.theme.catppuccin', 'theme.json'))) as { themes: { id: string; roles: Record<string, string> }[] };
  const latteRoles = themeJson.themes.find(t => t.id === 'latte')?.roles ?? {};
  const muted = /--c-fg-muted:\s+(#[0-9a-f]{6});/.exec(latteBlock)?.[1], dim = /--c-fg-dim:\s+(#[0-9a-f]{6});/.exec(latteBlock)?.[1];
  check('PAR-o7-latte: the bundled Latte\'s muted and dim text are the Artifact\'s hexes (outside the palette: subtext1 darkened a step)', muted !== undefined && dim !== undefined
    && latteRoles['--c-fg-muted'] === muted && latteRoles['--c-fg-dim'] === dim, `${muted} ${dim} ${latteRoles['--c-fg-muted']} ${latteRoles['--c-fg-dim']}`);
}

// ---- dark contrast, the dialog list fade, last event wins (2026-11-10; Artifact version 1794301063-eda0) ----------------------------------------------------
{
  const rsrc = (n: string): string => read(path.join(HOST, 'renderer-src', n));
  const appCss = read(path.join(PAGES, 'desktop-host.css')), snapCss = readOr(path.join(SNAP, 'desktop-host-css-2026-11-10.css')), tokensApp = read(path.join(PAGES, 'tokens.css'));
  const users = (css: string): string[] => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m => /var\(--c-dim-bar\)/.test(m[2])).map(m => m[1].replace(/\/\*[\s\S]*?\*\//g, '').trim());
  check('PAR-o8-dim-bar: --c-dim-bar is drawn by the request bar\'s dim words only (.tb.rqs .ctx:not(.rq)), in the app and in the Artifact copy',
    users(appCss).join('|') === '.tb.rqs .ctx:not(.rq)' && users(snapCss).join('|') === '.tb.rqs .ctx:not(.rq)' && /--c-dim-bar:\s+var\(--c-fg-muted\);/.test(tokensApp));
  check('PAR-o8-line-ctl: the switch edge in a dark scheme is --c-fg-dim 72% into --c-void (3:1), in tokens.css', /--c-line-ctl:\s+light-dark\(color-mix\(in srgb, var\(--c-fg-dim\) 85%, var\(--c-void\)\), color-mix\(in srgb, var\(--c-fg-dim\) 72%, var\(--c-void\)\)\);/.test(tokensApp));
  const FADE = '.dlg-l:not([data-more]):not(.end)::after, .dlg-l[data-more="true"]::after { content: ""; position: absolute;';
  check('PAR-o8-fade: the dialog list fade is drawn on data-more="true" (a board without the attribute: until .end), in the app and in the Artifact copy; the host sets the attribute in the review gate and the licence list',
    appCss.includes(FADE) && snapCss.includes(FADE) && rsrc('dom.ts').includes('export function setMore') && (rsrc('prompt.ts').match(/setMore\(/g) ?? []).length >= 3 && (rsrc('settings-appearance.ts').match(/setMore\(/g) ?? []).length >= 2);
  const pm = rsrc('page-main.ts');
  check('PAR-afterboot: page-main keeps what arrives before the boot in the AfterBoot class (last wins), with no variable of its own', /new AfterBoot\(\)/.test(pm) && !/(?<!const )afterBoot\s*=[^=]/.test(pm) && (pm.match(/afterBoot\.set\(/g) ?? []).length === 3 && /afterBoot\.take\(\)/.test(pm));
  const mainTs = read(path.join(HOST, 'src', 'main.ts')), wiz = rsrc('wizard.ts');
  check('PAR-asked-by: the re-authorisation dialog gets the capped name from the host, and the wizard draws it as text, capped', /by: capName\(nameOf\(by\)\)/.test(mainTs) && /askedByNote\(st\.asker\)/.test(wiz) && !/askedBy\(st\.asker\)/.test(wiz) && /text\(\$\(n, 'span'\), s\)/.test(wiz));
}

{ // PAR-legal-foot (FC disclaimer footers, board-legal-footers-2026-11-10, L-HOME/L-CHARS/L-FULL/L-WELCOME): a local board, pinned by its rule text and the page markup
  const board = readOr(path.join(SNAP, 'board-legal-footers-2026-11-10.html')), appCss = read(path.join(PAGES, 'desktop-host.css'));
  const TEXT = 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.';
  const rules = (css: string): string[] => css.split('\n').filter(l => l.startsWith('.legal-foot'));
  check('PAR-legal-foot: the board holds the .legal-foot rule and its [hidden] rule', rules(board).length === 2);
  check('PAR-legal-foot: desktop-host.css carries the board\'s .legal-foot rules, byte for byte, once', rules(board).length === 2 && rules(appCss).join('\n') === rules(board).join('\n'));
  const FOOT = `<footer class="legal-foot" role="contentinfo">${TEXT}</footer>`;
  const idx = read(path.join(PAGES, 'index.html')), chars = read(path.join(PAGES, 'characters.html'));
  const lastInWin = (html: string): boolean => { const w = html.indexOf('<div class="win">'), e = html.indexOf('\n<template', w); return w > 0 && e > w && html.slice(w, e).endsWith(FOOT + '</div>'); };
  check('PAR-legal-foot: index.html and characters.html carry the footer once, with the exact text, as the last child of .win', [idx, chars].every(h => h.split('class="legal-foot"').length === 2 && h.includes(FOOT) && lastInWin(h)));
  check('PAR-legal-foot: the board draws the same footer text and the footer is hidden in its L-FULL frame', board.includes(FOOT) && board.includes(`<footer class="legal-foot" role="contentinfo" hidden>${TEXT}</footer>`));
  check('PAR-legal-foot: the exempt pages (pop-out, toast, thumbnail) carry no footer', [path.join(PAGES, 'popout.html'), path.join(PAGES, 'toast.html'), path.join(HOST, 'renderer', 'thumb.html')].every(f => readOr(f) !== '' && !readOr(f).includes('legal-foot')));
  const step1 = idx.match(/<template data-t="ob-step1">[\s\S]*?<\/template>/)?.[0] ?? '';
  const about = idx.match(/<template data-t="set-about">[\s\S]*?<\/template>/)?.[0] ?? '';
  check('PAR-legal-foot: the Welcome card has the paragraph once, with the exact text, as the last block of its body; Settings > About keeps its own', step1.split(`<p class="legal">${TEXT}</p>`).length === 2 && step1.includes(`<p class="legal">${TEXT}</p></div><div class="dlg-f">`) && about.includes(`>${TEXT}</p>`));
  const pm = read(path.join(HOST, 'renderer-src', 'page-main.ts'));
  check('PAR-legal-foot: page-main hides the footer only while a running plugin view is open, and before the rail is sized', /legalFoot\.hidden = current !== null && !!it && bodyOf\(it\) === 'live';\s*renderRail\(/.test(pm) && (pm.match(/legalFoot\.hidden =/g) ?? []).length === 1);
}

suite.end();
process.exit();
