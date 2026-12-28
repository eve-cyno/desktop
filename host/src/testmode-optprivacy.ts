// The optional-permission part of --test=ui-privacy and --test=ui-shots (optional permissions). These checks were written while no product
// manifest could carry `permissions.optional` (a live fixture covers that now), so the page is fed synthetic Privacy views: the product's `privacy.list` is answered from them and
// `privacy.changed` is sent with them; `privacy.setOptional` is a recorder. The page is the real renderer. Nothing here prints a name or an id.
import { click, page, until } from './testmode-ui';
import type { ProductHandle } from './testmode-tray';
import { ROW_LABEL } from './privacy';
import type { PrivacyPlugin, PrivacyRow } from '../shared/hostui';
import { contrastJs, hits, tokenPairsJs, pairHits, type ContrastReport, type PairReport } from './testmode-contrast';
/** The measured ratios of the two roles the dark round moved (the switch edge and the request bar's dim words), for a check's detail. */
const ctlRatios = (r: PairReport): string => JSON.stringify(r.all.filter(x => x.ink === '--c-line-ctl' || x.ink === '--c-dim-bar').map(x => `${x.ink.slice(4)} ${x.ground} ${x.ratio}`));

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const J = JSON.stringify;

const IM = 'https://images.evetech.net', IM2 = 'https://render.example', IMP = 'esi-clones.read_implants.v1', SK = 'esi-skills.read_skills.v1';
const row = (o: Pick<PrivacyRow, 'kind' | 'label' | 'values' | 'state'> & Partial<PrivacyRow>): PrivacyRow => ({ revocable: false, resets: false, ...o });
const optional = (key: string, o: Pick<PrivacyRow, 'kind' | 'label' | 'values' | 'state'> & Partial<PrivacyRow>): PrivacyRow => row({ ...o, optional: { key } });

export const FIT = 'opt.fit', EDIT = 'opt.edit', CLIP = 'opt.clip', CHARS = 'opt.chars', REV = 'opt.rev';
const plugin = (id: string, name: string, colorClass: string, rows: PrivacyRow[], canEdit = false): PrivacyPlugin => ({ id, name, colorClass, rows, canEdit });

/** The synthetic views, by what they show. */
export const OPT_VIEWS = {
  /** A required Hosts row, then two optional origins (one on, one declined), then an optional scope that is declined. */
  rows: (): PrivacyPlugin[] => [plugin(FIT, 'Opt Fit', 'c-fit', [
    optional(`esi:${IMP}`, { kind: 'esi', label: 'Permissions', values: ['Read your implants'], state: 'declined' }),
    row({ kind: 'network', label: 'Hosts', values: ['req.example'], state: 'granted', revocable: true }),
    optional(`network:${IM}`, { kind: 'network', label: 'Hosts', values: ['images.evetech.net'], state: 'granted' }),
    optional(`network:${IM2}`, { kind: 'network', label: 'Hosts', values: ['render.example'], state: 'declined' }),
  ])],
  /** Every optional row off: the slab line. */
  declined: (): PrivacyPlugin[] => [plugin(EDIT, 'Opt Edit', 'c-intel', [
    row({ kind: 'network', label: 'Hosts', values: ['req.example'], state: 'granted', revocable: true }),
    optional(`network:${IM}`, { kind: 'network', label: 'Hosts', values: ['images.evetech.net'], state: 'declined' }),
    optional('notifications', { kind: 'notifications', label: ROW_LABEL.notifications, values: ['Show notifications'], state: 'declined' }),
  ])],
  /** A card with the Notifications row (a widened label column) with a Database row and a watching clipboard row, beside a card without it. */
  wide: (): PrivacyPlugin[] => [
    { ...plugin(EDIT, 'Opt Edit', 'c-intel', [
      row({ kind: 'network', label: 'Hosts', values: ['req.example'], state: 'granted', revocable: true }),
      optional('notifications', { kind: 'notifications', label: ROW_LABEL.notifications, values: ['Show notifications'], state: 'declined' }),
      row({ kind: 'clipboard', label: 'Clipboard', values: [], state: 'granted', watch: 'on' }),
    ]), database: { usedMB: 12, quotaMB: 256, near: false } },
    plugin(FIT, 'Opt Fit', 'c-fit', [row({ kind: 'network', label: 'Hosts', values: ['req.example'], state: 'granted', revocable: true })]),
  ],
  /** A required row revoked by the user keeps its host named; an optional row sits beside it. */
  revoked: (): PrivacyPlugin[] => [plugin(REV, 'Opt Rev', 'c-fit', [
    row({ kind: 'network', label: 'Hosts', values: ['req.example'], state: 'revoked' }),
    optional(`network:${IM}`, { kind: 'network', label: 'Hosts', values: ['images.evetech.net'], state: 'granted' }),
  ], true)],
  /** An optional clipboard: declined (one row); and granted (the permission row, then the watch row). */
  clipboard: (): PrivacyPlugin[] => [
    plugin(CLIP, 'Opt Clip', 'c-fit', [optional('clipboard:read', { kind: 'clipboard', label: 'Clipboard', values: ['Read the clipboard'], state: 'declined' })]),
    plugin('opt.clip2', 'Opt Clip Two', 'c-intel', [
      optional('clipboard:read', { kind: 'clipboard', label: 'Clipboard', values: ['Read the clipboard'], state: 'granted' }),
      row({ kind: 'clipboard', label: 'Clipboard', values: [], state: 'granted', watch: 'off' }),
    ]),
  ],
  /** Characters revoked: an optional scope that is granted is not in use, and one that is off cannot be turned on. */
  characters: (): PrivacyPlugin[] => [plugin(CHARS, 'Opt Chars', 'c-fit', [
    row({ kind: 'characters', label: 'Characters', values: [], state: 'revoked' }),
    optional(`esi:${SK}`, { kind: 'esi', label: 'Permissions', values: ['Read your skills'], state: 'granted', needsCharacters: true }),
    optional(`esi:${IMP}`, { kind: 'esi', label: 'Permissions', values: ['Read your implants'], state: 'declined', needsCharacters: true }),
  ], true)],
  /**
   * Host names too wide for a card of the three-column grid (the Notifications row of the first card widens the label column of every card): required, optional and revoked;
   * and two short names on one row, where a break after any dot would put "eve.test, cdn." over "zkb.test" (the second name fits a line of its own).
   */
  longHosts: (): PrivacyPlugin[] => [
    plugin(EDIT, 'Opt Edit', 'c-intel', [
      row({ kind: 'network', label: 'Hosts', values: ['eve.test', 'cdn.zkb.test'], state: 'granted', revocable: true }),
      optional('notifications', { kind: 'notifications', label: ROW_LABEL.notifications, values: ['Show notifications'], state: 'declined' }),
    ]),
    plugin(FIT, 'Opt Fit', 'c-fit', [
      row({ kind: 'network', label: 'Hosts', values: ['required-server.example.test'], state: 'granted', revocable: true }),
      optional('network:https://optional.example.test', { kind: 'network', label: 'Hosts', values: ['optional.example.test'], state: 'granted' }),
      optional('network:https://second.example.test', { kind: 'network', label: 'Hosts', values: ['second.example.test'], state: 'declined' }),
    ]),
    plugin(REV, 'Opt Rev', 'c-fit', [row({ kind: 'network', label: 'Hosts', values: ['revoked-server.example.test'], state: 'revoked' })], true),
  ],
};

/** Whether the "Revoked by you" line of the first row of a slab is drawn in the role `role` exactly (a probe in the same place reads the role). */
const REVOKED_IS_JS = (slabSel: string, role = '--c-warn'): string => `(() => { const w = document.querySelector(${J(`${slabSel} .pr2`)})?.children[1]?.lastElementChild; if (!w) return false;
  const p = document.createElement('span'); p.style.color = 'var(${role})'; w.append(p); const same = getComputedStyle(p).color === getComputedStyle(w).color; p.remove(); return same && w.textContent === 'Revoked by you'; })()`;

/**
 * Where the host names of the Hosts rows break, as drawn: `lines` the rows whose names take more than one line, `multi` the rows with more than one name, `bad` each
 * break that is not after a dot, a hyphen, a comma or a space (a break inside a label, "optional.example.tes" over "t"), as "<names>@<index>", and each name split
 * over two lines although it fits the column on one ("cdn." over "zkb.test"), as "<name>@split"; `drawn` each row's names with " | " where a line ends.
 * Reads the value's first child (the names, or the span that holds them; names are joined with ", ").
 */
export const HOST_BREAKS_JS = `(() => {
  const out = { rows: 0, lines: 0, multi: 0, bad: [], drawn: [] };
  for (const row of document.querySelectorAll('.spage .slab[data-plugin] .pr2')) {
    if (row.querySelector('.lbl')?.textContent !== 'Hosts') continue;
    const value = row.children[1], first = value?.firstChild;
    if (!first) continue;
    out.rows++;
    const nodes = [];
    if (first.nodeType === 3) nodes.push(first); else { const w = document.createTreeWalker(first, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) nodes.push(n); }
    const name = nodes.map(n => n.textContent).join('');
    const tops = [];
    let prevTop = null, prevChar = '', i = 0, broke = false, drawn = '';
    for (const n of nodes) for (let j = 0; j < n.textContent.length; j++, i++) {
      const r = document.createRange(); r.setStart(n, j); r.setEnd(n, j + 1);
      const box = [...r.getClientRects()].find(b => b.width > 0);
      if (!box) { prevChar = n.textContent[j]; drawn += prevChar; continue; }
      tops[i] = box.top;
      if (prevTop !== null && box.top > prevTop + 2) { broke = true; drawn += ' | '; if (!'.-, '.includes(prevChar)) out.bad.push(name + '@' + i); }
      prevTop = box.top; prevChar = n.textContent[j]; drawn += prevChar;
    }
    if (broke) out.lines++;
    out.drawn.push(drawn);
    const hosts = name.split(', ');
    if (hosts.length > 1) out.multi++;
    const column = value.getBoundingClientRect().width;
    let at = 0;
    for (const host of hosts) {
      const ts = tops.slice(at, at + host.length).filter(t => t !== undefined);
      if (ts.length > 1 && Math.max(...ts) > Math.min(...ts) + 2) {
        const m = document.createElement('span'); m.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap'; m.textContent = host; value.append(m);
        const wide = m.getBoundingClientRect().width; m.remove();
        if (wide <= column) out.bad.push(host + '@split');
      }
      at += host.length + 2;
    }
  }
  return out;
})()`;

type Handler = (p: unknown, w: number, s: number, meta: { gesture: boolean }) => unknown;
export interface OptPrivacyCtx {
  h: ProductHandle;
  check: (name: string, ok: boolean, extra?: string) => void;
  setSize: (w: number, hh: number) => Promise<boolean>;
}

/** Feeds the page: `privacy.list` answers `current()`, `privacy.setOptional` is recorded; `send` pushes a view through `privacy.changed`. */
export function scriptedPrivacy(h: ProductHandle) {
  const server = h.server as unknown as { handlers: Map<string, Handler>; emit: (event: string, data: unknown, to?: unknown) => void };
  const saved = new Map<string, Handler | undefined>();
  const calls: { pluginId: string; key: string; on: boolean }[] = [];
  let current: PrivacyPlugin[] = [];
  const answer = (m: string, fn: Handler): void => { if (!saved.has(m)) saved.set(m, server.handlers.get(m)); server.handlers.set(m, fn); };
  answer('privacy.list', () => current);
  answer('privacy.setOptional', p => { calls.push(p as { pluginId: string; key: string; on: boolean }); });
  const realEmit = server.emit.bind(server);
  // the product's own pushes of the real rows would replace the scripted ones
  server.emit = (event, data, to) => { if (event !== 'privacy.changed') realEmit(event, data, to); };
  return {
    calls,
    send(v: PrivacyPlugin[]): void { current = v; realEmit('privacy.changed', v, 'main'); },
    done(): void { server.emit = realEmit as typeof server.emit; for (const [m, fn] of saved) { if (fn) server.handlers.set(m, fn); else server.handlers.delete(m); } },
  };
}

/** Opens Settings > Privacy. */
export async function openPrivacy(h: ProductHandle): Promise<boolean> {
  const exists = (sel: string) => page<boolean>(h, `!!document.querySelector(${J(sel)})`);
  return (await click(h, '.rail .ri.host[title="Settings"]')) && (await until(5_000, () => exists('.snav .si[data-page="privacy"]')))
    && (await click(h, '.snav .si[data-page="privacy"]')) && (await until(5_000, () => exists('.spage .slab[data-plugin]')));
}

const slab = (id: string) => `.spage .slab[data-plugin="${id}"]`;

/** ui-privacy: the rows, the switches, the copy. */
export async function optPrivacyChecks(c: OptPrivacyCtx): Promise<void> {
  const { h, check } = c;
  const q = <T>(js: string) => page<T>(h, js);
  const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
  const count = (sel: string) => q<number>(`document.querySelectorAll(${J(sel)}).length`);
  const script = scriptedPrivacy(h);
  try {
    script.send(OPT_VIEWS.rows()); // `privacy.list` answers it when the page opens
    check('UI-pv-opt-open', await openPrivacy(h));
    // rows: required first, then the optional rows in the host's order; the tag, the switch (role, state), the state word; no Revoke on an optional row
    script.send(OPT_VIEWS.rows());
    const sel = slab(FIT);
    const up = await until(5_000, async () => (await count(`${sel} .pr2`)) === 4);
    const info = await q<{ rows: { lbl: string; text: string; tag: string | null; role: string | null; checked: string | null; on: boolean; lnk: boolean }[] }>(`(() => ({ rows: [...document.querySelectorAll(${J(`${sel} .pr2`)})].map(r => ({
      lbl: r.querySelector('.lbl').textContent, text: r.children[1].firstChild.textContent, tag: r.querySelector('.tag')?.textContent ?? null, role: r.querySelector('.tog')?.getAttribute('role') ?? null,
      checked: r.querySelector('.tog')?.getAttribute('aria-checked') ?? null, on: !!r.querySelector('.tog.on'), lnk: !!r.querySelector('.lnk') })) }))()`);
    const r = info.rows;
    check('UI-pv-opt-render: the optional rows follow the host order, each with the Optional tag and a switch (role, state); the required row keeps Revoke and has neither',
      up && r.length === 4 && r[0].text === 'Read your implants' && r[1].text === 'req.example' && r[2].text === 'images.evetech.net' && r[3].text === 'render.example' &&
      r[1].tag === null && r[1].role === null && r[1].lnk &&
      [0, 2, 3].every(i => r[i].tag === 'Optional' && r[i].role === 'switch' && !r[i].lnk) &&
      r[2].checked === 'true' && r[2].on && r[0].checked === 'false' && !r[0].on && r[3].checked === 'false' && !r[3].on, J(info));
    const words = await q<string[]>(`[...document.querySelectorAll(${J(`${sel} .pr2`)})].map(r => r.querySelector('.tag') ? r.querySelector('.tag').nextElementSibling.textContent : '')`);
    check('UI-pv-opt-render-words: Allowed or Off beside the tag', J(words) === J(['Off', '', 'Allowed', 'Off']), J(words));
    // n3: the text colour of a granted optional row in use, the reference for the idle rows below
    const normalColor = await q<string>(`getComputedStyle(document.querySelectorAll(${J(`${sel} .pr2`)})[2].children[1]).color`);
    check('UI-pv-opt-declined-copy: the slab says it runs without what is off', (await q<string>(`document.querySelector(${J(`${sel} .stl:not(.ok)`)})?.textContent ?? ''`)) === 'Opt Fit runs without the permissions that are off.');
    check('UI-pv-opt-switch-labels: a switch is named for its item', (await q<string[]>(`[...document.querySelectorAll(${J(`${sel} .tog`)})].map(t => t.getAttribute('aria-label'))`)).join() === 'Read your implants,images.evetech.net,render.example');

    // the switch calls the host: on for an item that is off, off for one that is on; keyboard too
    await sleep(100);
    const sw = (n: number) => `document.querySelectorAll(${J(`${sel} .tog`)})[${n}]`;
    await q(`${sw(0)}.click(); true`);
    await until(2_000, () => Promise.resolve(script.calls.length === 1));
    await q(`${sw(1)}.click(); true`);
    await until(2_000, () => Promise.resolve(script.calls.length === 2));
    await q(`(() => { const s = ${sw(2)}; s.focus(); s.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })); return true; })()`);
    await until(2_000, () => Promise.resolve(script.calls.length === 3));
    check('UI-pv-opt-switch-calls: off to on and on to off, with the item key; Space works', J(script.calls) === J([
      { pluginId: FIT, key: `esi:${IMP}`, on: true }, { pluginId: FIT, key: `network:${IM}`, on: false }, { pluginId: FIT, key: `network:${IM2}`, on: true }]), J(script.calls));
    check('UI-pv-opt-no-revoke-call: no revoke call from an optional row', !script.calls.some(x => (x as unknown as { kind?: string }).kind !== undefined));
    script.calls.length = 0;

    // the slab line is absent while every optional row is on
    script.send([{ ...OPT_VIEWS.rows()[0], rows: OPT_VIEWS.rows()[0].rows.map(x => (x.optional ? { ...x, state: 'granted' as const } : x)) }]);
    check('UI-pv-opt-no-line-when-all-on: no "runs without" line while every optional item is on', await until(3_000, async () => (await count(`${sel} .tog.on`)) === 3) && !(await exists(`${sel} .stl`)));

    // revoked required row: the host stays named, "Revoked by you" on a second line, Allow beside it
    script.send(OPT_VIEWS.revoked());
    const rv = slab(REV);
    await until(3_000, () => exists(`${rv} .lnk.ice`));
    const rvInfo = await q<{ text: string; second: string; allow: string }>(`(() => { const r = document.querySelector(${J(`${rv} .pr2`)}); return { text: r.children[1].firstChild.textContent, second: r.children[1].lastElementChild?.textContent ?? '', allow: r.querySelector('.lnk')?.textContent ?? '' }; })()`);
    check('UI-pv-opt-revoked-keeps-item: a revoked required row names its host and says "Revoked by you" under it', rvInfo.text === 'req.example' && rvInfo.second === 'Revoked by you' && rvInfo.allow === 'Allow', J(rvInfo));
    // Seen in Latte (2026-11-09): under a dark theme "Revoked by you" is drawn in the attention colour itself, as the design draws it (--c-warn-text is --c-warn under a dark scheme)
    check('UI-pv-opt-revoked-warn-dark: under Cyno "Revoked by you" is drawn in --c-warn-text, which is --c-warn', await q<boolean>(REVOKED_IS_JS(rv, '--c-warn-text')) && await q<boolean>(REVOKED_IS_JS(rv)), await q<string>(`getComputedStyle(document.querySelector(${J(`${rv} .pr2`)}).children[1].lastElementChild).color`));
    const dp = await q<PairReport>(tokenPairsJs());
    check('UI-pairs-cyno: every token pair used for text, and the switch border, holds its floor under Cyno (dark)', dp.n > 20 && dp.low.length === 0, `low ${pairHits(dp.low)} measured ${ctlRatios(dp)}`);

    // the clipboard: declined is one row; granted is the permission row and the watch row, each with its own switch
    script.send(OPT_VIEWS.clipboard());
    await until(3_000, async () => (await count(`${slab('opt.clip2')} .pr2`)) === 2);
    const clip1 = await count(`${slab(CLIP)} .pr2`);
    const clip2 = await q<{ tags: number; togs: number; roles: (string | null)[]; hint: boolean }>(`(() => { const s = document.querySelector(${J(slab('opt.clip2'))}); return { tags: s.querySelectorAll('.tag').length, togs: s.querySelectorAll('.tog').length, roles: [...s.querySelectorAll('.tog')].map(t => t.getAttribute('role')), hint: s.textContent.includes('Text only, at most 16 KiB') }; })()`);
    check('UI-pv-opt-clipboard: declined is one row; granted has the permission switch and the watch switch on its own row', clip1 === 1 && clip2.tags === 1 && clip2.togs === 2 && clip2.roles[0] === 'switch' && clip2.hint, J([clip1, clip2]));
    await q(`document.querySelectorAll(${J(`${slab('opt.clip2')} .tog`)})[0].click(); true`);
    await until(2_000, () => Promise.resolve(script.calls.length === 1));
    check('UI-pv-opt-clipboard-permission-switch: the permission switch calls setOptional off', J(script.calls) === J([{ pluginId: 'opt.clip2', key: 'clipboard:read', on: false }]), J(script.calls));
    script.calls.length = 0;

    // Characters revoked: an optional scope that is granted is dim, its switch disabled, the line says why; a click does nothing
    script.send(OPT_VIEWS.characters());
    const ch = slab(CHARS);
    await until(3_000, () => exists(`${ch} .tog`));
    // n3: the words agree with the switch (a granted item stays allowed, it is only unused), inside the row; an item that is off says off
    const IDLE_ON = 'Allowed, unused while Characters is revoked.', IDLE = 'Off while Characters is revoked.';
    const dis = await q<{ aria: string | null; word: string; inRow: boolean; lines: string[]; tag: string }>(`(() => { const s = document.querySelector(${J(ch)}); const t = s.querySelector('.tog'), r = t.closest('.pr2');
      return { aria: t.getAttribute('aria-disabled'), word: r.querySelector('.tag').nextElementSibling.textContent, inRow: r.textContent.includes(${J(IDLE_ON)}), lines: [...s.querySelectorAll('.stl')].map(x => x.textContent), tag: s.querySelector('.tag')?.textContent ?? '' }; })()`);
    await q(`document.querySelector(${J(`${ch} .tog`)}).click(); true`);
    await sleep(150);
    // One state inside the row, and no line under the divider that would read as the next row's
    check('UI-pv-opt-needs-characters: dim, switch disabled; the row itself says "Allowed, unused while Characters is revoked." (no line under it); a click calls nothing',
      dis.aria === 'true' && dis.word === IDLE_ON && dis.inRow && !dis.lines.some(l => l === IDLE || l === IDLE_ON) && dis.tag === 'Optional' && script.calls.length === 0, J([dis, script.calls]));
    // n3: an idle row is visibly dimmer: its item and its state word lose at least 15 % of the contrast a row in use has (against the window's background)
    const dim = await q<{ normal: number; item: number[]; word: number[] }>(`(() => {
      const rgb = c => { let m = /rgba?\\(([^)]+)\\)/.exec(c); if (m) return m[1].split(/[ ,\\/]+/).filter(Boolean).slice(0, 3).map(x => Number(x) / 255);
        m = /color\\(srgb ([^)]+)\\)/.exec(c); return m ? m[1].split(/[ \\/]+/).filter(Boolean).slice(0, 3).map(Number) : [0, 0, 0]; };
      const lum = c => { const [r, g, b] = rgb(c).map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const probe = document.createElement('span'); probe.style.color = 'var(--c-void-2)'; document.body.append(probe); const bg = lum(getComputedStyle(probe).color); probe.remove();
      const con = c => { const l = lum(c); return (Math.max(l, bg) + 0.05) / (Math.min(l, bg) + 0.05); };
      const rows = [...document.querySelectorAll(${J(`${ch} .pr2`)})].filter(r => r.querySelector('.tog'));
      return { normal: con(${J(normalColor)}), item: rows.map(r => con(getComputedStyle(r.children[1]).color)), word: rows.map(r => con(getComputedStyle(r.querySelector('.tag').nextElementSibling).color)) };
    })()`);
    check('UI-pv-opt-idle-dimmer (n3): the idle rows\' item and state word have at most 85 % of the contrast of a row in use',
      dim.item.length === 2 && [...dim.item, ...dim.word].every(x => x <= dim.normal * 0.85), J(dim));
    // An item that is off is idle too while Characters is revoked: dim, its switch disabled, and a click calls nothing
    const off = await q<{ n: number; aria: string | null; opacity: string; word: string }>(`(() => { const rows = [...document.querySelectorAll(${J(`${ch} .pr2`)})].filter(r => r.querySelector('.tog')); const r = rows[1]; const t = r.querySelector('.tog'); return { n: rows.length, aria: t.getAttribute('aria-disabled'), opacity: t.style.opacity, word: r.querySelector('.tag').nextElementSibling.textContent }; })()`);
    await q(`document.querySelectorAll(${J(`${ch} .tog`)})[1].click(); true`);
    await sleep(150);
    check('UI-pv-opt-needs-characters-off: an item that is off is dim with its switch disabled while Characters is revoked, and a click calls nothing', off.n === 2 && off.aria === 'true' && off.opacity === '0.5' && off.word === IDLE && script.calls.length === 0, J([off, script.calls]));

    // Every label fits its column (the "Notifications" label overflowed it); the gap to the value is the one a "Permissions" row has
    script.send(OPT_VIEWS.declined());
    await until(3_000, () => exists(`${slab(EDIT)} .stl`));
    const fit = await q<{ over: string[]; gaps: number[]; vals: number[] }>(`(() => { const rows = [...document.querySelectorAll(${J(`${slab(EDIT)} .pr2`)})]; return {
      over: rows.map(r => r.querySelector('.lbl')).filter(l => l.scrollWidth > l.clientWidth + 1).map(l => l.textContent),
      gaps: rows.map(r => Math.round(r.children[1].getBoundingClientRect().left - r.querySelector('.lbl').getBoundingClientRect().right)),
      vals: rows.map(r => Math.round(r.children[1].getBoundingClientRect().left)) }; })()`);
    check('UI-pv-opt-label-fits: no label is wider than its column, and every row has the same gap between label and value', fit.over.length === 0 && fit.gaps.length === 3 && fit.gaps.every(g => g === fit.gaps[0]) && fit.gaps[0] >= 8 && fit.vals.every(x => x === fit.vals[0]), J(fit));

    // The widened label column holds for every row of the card (the Database row after the others, the watching clipboard row and its lines) and for the card beside it
    script.send(OPT_VIEWS.wide());
    await until(3_000, async () => await exists(`${slab(FIT)} .pr2`) && await exists(`${slab(EDIT)} .pr2[data-kind="database"]`));
    const wide = await q<{ cols: number[]; stl: number[]; over: string[]; db: number }>(`(() => { const out = { cols: [], stl: [], over: [], db: 0 };
      for (const id of [${J(EDIT)}, ${J(FIT)}]) { const s = document.querySelector('.slab[data-plugin=' + JSON.stringify(id) + ']'), sl = s.getBoundingClientRect().left;
        for (const r of s.querySelectorAll('.pr2')) { const l = r.querySelector('.lbl'); out.cols.push(Math.round(r.children[1].getBoundingClientRect().left - sl)); if (l.scrollWidth > l.clientWidth + 1) out.over.push(l.textContent); if (r.dataset.kind === 'database') out.db++; }
        for (const t of s.querySelectorAll('.stl')) if (t.querySelector('.watch')) out.stl.push(Math.round(t.getBoundingClientRect().left - sl)); }
      return out; })()`);
    check('UI-pv-opt-label-fits-wide: every row of every card (the Database row, the watching row and its lines too) has its value in one column, no label overflows', wide.db === 1 && wide.over.length === 0 && wide.cols.length >= 5 && wide.cols.every(x => x === wide.cols[0]) && wide.stl.length === 1 && wide.stl[0] === wide.cols[0], J(wide));

    // Seen in Latte (2026-11-09): a host name too wide for a card of the three-column grid breaks after a dot (or a hyphen), never inside a label ("optional.example.tes" over "t")
    script.send(OPT_VIEWS.longHosts());
    await until(3_000, async () => await exists(`${slab(FIT)} .tog`) && await exists(`${slab(REV)} .lnk.ice`));
    await sleep(100);
    const brk = await q<{ rows: number; lines: number; multi: number; bad: string[] }>(HOST_BREAKS_JS);
    check('UI-pv-opt-host-breaks: a host name too wide for its column breaks after a dot or a hyphen, never inside a label; a name that fits the column is never split', brk.rows === 5 && brk.multi === 1 && brk.lines >= 2 && brk.bad.length === 0, J(brk));

    // A double click on a switch asks the host once
    script.send(OPT_VIEWS.rows());
    await until(3_000, async () => (await count(`${sel} .tog`)) === 3);
    script.calls.length = 0;
    await q(`(() => { const t = document.querySelectorAll(${J(`${sel} .tog`)})[0]; t.click(); t.click(); return true; })()`);
    await sleep(300);
    check('UI-pv-opt-double-click: two quick clicks on a switch make one host call', script.calls.length === 1, J(script.calls));
  } finally {
    script.done();
  }
}

/**
 * ui-privacy, seen in Latte (2026-11-09): the optional rows under the bundled Catppuccin Latte, every text of the plugin cards measured against what is
 * painted under it (testmode-contrast.ts: WCAG 2.1 AA). The idle rows of a plugin whose Characters are revoked are left out of the AA check: their switch is
 * disabled and the rows are drawn dimmer on purpose (n3); they are held to the 3:1 the theme checks give dim text instead. Cyno comes back at the end.
 */
export async function optPrivacyLatteChecks(c: OptPrivacyCtx): Promise<void> {
  const { h, check } = c;
  const q = <T>(js: string) => page<T>(h, js);
  const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
  const CAT = 'dev.evecyno.theme.catppuccin', LATTE = `pkg:${CAT}/latte`;
  const added = !h.themes.list().some(p => p.id === CAT);
  if (added) await h.appearance.addBundled(CAT);
  await h.appearance.set({ theme: LATTE });
  check('UI-pv-opt-latte-theme', await until(3_000, async () => (await q<string | null>(`document.documentElement.getAttribute('data-theme')`)) === LATTE));
  const script = scriptedPrivacy(h);
  const IDLE = '.pr2:has(.tog[aria-disabled="true"])';
  try {
    const audit = async (name: string, views: PrivacyPlugin[], ready: string): Promise<void> => {
      script.send(views);
      const ok = await until(5_000, () => exists(ready));
      await sleep(250);
      const r = await q<ContrastReport>(contrastJs('.spage .slab[data-plugin]'));
      check(`UI-pv-opt-latte-contrast-${name}: every text of the plugin cards, idle rows included, reaches WCAG AA (4.5:1) against what is under it, theme roles included`,
        ok && r.n > 5 && r.low.length === 0 && r.worst !== null && !r.worst.image, hits(r.low));
    };
    check('UI-pv-opt-latte-size', await c.setSize(1280, 800));
    script.send([...OPT_VIEWS.rows(), ...OPT_VIEWS.revoked()]);
    check('UI-pv-opt-latte-open', await openPrivacy(h));
    await audit('rows', [...OPT_VIEWS.rows(), ...OPT_VIEWS.revoked()], `${slab(REV)} .lnk.ice`);
    // "Revoked by you" stays in the attention hue under Latte (not --c-warn itself, which is 2.2:1 there, and not the row's own colour): red well above blue
    const rvc = await q<{ warn: boolean; rgb: number[] }>(`(() => { const w = document.querySelector(${J(`${slab(REV)} .pr2`)}).children[1].lastElementChild;
      const k = document.createElement('canvas').getContext('2d'); k.fillStyle = getComputedStyle(w).color; k.fillRect(0, 0, 1, 1);
      return { warn: ${REVOKED_IS_JS(slab(REV))}, rgb: [...k.getImageData(0, 0, 1, 1).data].slice(0, 3) }; })()`);
    check('UI-pv-opt-latte-revoked-hue: under Latte "Revoked by you" is a darker attention colour, not --c-warn itself', !rvc.warn && rvc.rgb[0] - rvc.rgb[2] >= 60, J(rvc));
    // the Revoke of a row, shown by focus as by hover, on the row's hover ground
    await q(`(() => { const l = document.querySelector(${J(`${slab(FIT)} .pr2.ctl .lnk.bad`)}); l?.focus(); return !!l; })()`);
    const rk = await q<ContrastReport>(contrastJs(`${slab(FIT)} .pr2.ctl:focus-within`));
    check('UI-pv-opt-latte-contrast-revoke-focus: the Revoke a focused row shows reaches WCAG AA, (4.5:1)', rk.n >= 2 && rk.low.length === 0, hits(rk.low));
    await q(`(document.activeElement?.blur?.(), true)`);
    await audit('declined', OPT_VIEWS.declined(), `${slab(EDIT)} .stl`);
    await audit('clipboard', OPT_VIEWS.clipboard(), `${slab('opt.clip2')} .tog`);
    await audit('wide', OPT_VIEWS.wide(), `${slab(EDIT)} .pr2[data-kind="database"]`);
    await audit('characters', OPT_VIEWS.characters(), `${slab(CHARS)} .tog`);
    // the idle rows: dimmer on purpose, but text at 4.5:1 or more
    const idle = await q<ContrastReport>(contrastJs(`${slab(CHARS)} ${IDLE}`));
    const idleAll = [...idle.low, ...idle.exempt];
    check('UI-pv-opt-latte-idle-floor: the idle rows (Characters revoked) stay at 4.5:1 or more', idle.n >= 2 && idle.low.length === 0 && (idle.worst?.ratio ?? 0) >= 4.5, hits(idleAll));
    const lp = await q<PairReport>(tokenPairsJs());
    check('UI-pairs-latte: every token pair used for text, and the switch border, holds its floor under Latte', lp.n > 20 && lp.low.length === 0, `low ${pairHits(lp.low)} measured ${ctlRatios(lp)}`);
    console.log(`INFO UI-pv-opt-latte-idle: ${hits(idleAll)}`);
    check('UI-pv-opt-latte-narrow-size', await c.setSize(960, 600));
    await audit('narrow', [...OPT_VIEWS.rows(), ...OPT_VIEWS.revoked(), ...OPT_VIEWS.declined(), ...OPT_VIEWS.clipboard()], `${slab(EDIT)} .stl`);
    await c.setSize(1280, 800);
  } finally {
    script.done();
    await h.appearance.set({ theme: 'cyno' });
    if (added) await h.appearance.remove(CAT);
    await until(3_000, async () => (await q<string | null>(`document.documentElement.getAttribute('data-theme')`)) === 'cyno');
  }
}

/** ui-shots: the optional rows, the declined state, the clipboard, Characters revoked, and the narrow card. */
export async function optPrivacyShots(c: OptPrivacyCtx & { mainShot: (name: string) => Promise<void> }): Promise<void> {
  const { h, check } = c;
  const exists = (sel: string) => page<boolean>(h, `!!document.querySelector(${J(sel)})`);
  const script = scriptedPrivacy(h);
  try {
    check('SHOT-pv-opt-size', await c.setSize(1280, 800));
    script.send([...OPT_VIEWS.rows(), ...OPT_VIEWS.revoked()]);
    check('SHOT-pv-opt-open', await openPrivacy(h));
    const shot = async (name: string, views: PrivacyPlugin[], ready: string): Promise<void> => {
      script.send(views);
      const ok = await until(5_000, () => exists(ready));
      await sleep(250);
      check(`SHOT-pv-opt-${name}`, ok);
      if (ok) await c.mainShot(`pv-opt-${name}`);
    };
    await shot('rows', [...OPT_VIEWS.rows(), ...OPT_VIEWS.revoked()], `${slab(REV)} .lnk.ice`);
    await shot('declined', OPT_VIEWS.declined(), `${slab(EDIT)} .stl`);
    await shot('clipboard', OPT_VIEWS.clipboard(), `${slab('opt.clip2')} .tog`);
    await shot('characters-revoked', OPT_VIEWS.characters(), `${slab(CHARS)} .tog`);
    check('SHOT-pv-opt-narrow-size', await c.setSize(960, 600));
    await shot('narrow', [...OPT_VIEWS.rows(), ...OPT_VIEWS.revoked(), ...OPT_VIEWS.declined(), ...OPT_VIEWS.clipboard()], `${slab(EDIT)} .stl`);
    await c.setSize(1280, 800);
  } finally {
    script.done();
  }
}
