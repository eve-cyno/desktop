// The optional-permission part of --test=ui-prompt and --test=ui-shots (optional permissions). These checks were written while no product
// manifest could carry `permissions.optional` (a live fixture covers that now), so the prompts here are synthetic PromptViews put straight into the queue; the
// answer is what the queue's enqueue promise resolves with. The page is the real renderer. Nothing here prints a name or an id.
import { page, pageG, pressArmed, shotBaseTheme, until } from './testmode-ui';
import { productChannelAsk } from './prompts';
import { NOTE_LEAD, PER_CHARACTER_TEXT, perCharacterNoteTails, perCharacterNoteText } from './permtext';
import { perCharacterGroupOf } from './optional';
import type { Answer } from './grants';
import type { ProductHandle } from './testmode-tray';
import type { PermLine, PromptView } from '../shared/hostui';
import { contrastJs, hits, type ContrastReport } from './testmode-contrast';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const J = JSON.stringify;

export const SK = 'esi-skills.read_skills.v1', IMP = 'esi-clones.read_implants.v1', IM = 'https://images.evetech.net';
const ESI_DETAIL = 'Through ESI, for its characters. It sees only what this allows.';
const opt = (key: string, l: Omit<PermLine, 'optional'>): PermLine => ({ ...l, optional: { key } });
export const LINES = {
  files: { kind: 'files', title: 'Save and open files you pick', detail: 'The plugin can ask you to pick a file to save to or open. It never learns where the file is.', mono: [] } as PermLine,
  fit: { kind: 'fit', title: 'Use the fitting engine', detail: 'Uses the fitting engine on this computer. Nothing leaves the computer.', mono: [] } as PermLine,
  reset: { kind: 'reset', title: 'Its stored data is cleared', detail: 'Opt Plugin could see names from your EVE windows or game logs. It can now send data out, so its stored data is cleared.', mono: [] } as PermLine,
  skills: opt(`esi:${SK}`, { kind: 'esi', title: 'Read your skills', detail: ESI_DETAIL, mono: [SK] }),
  implants: opt(`esi:${IMP}`, { kind: 'esi', title: 'Read your implants', detail: ESI_DETAIL, mono: [IMP] }),
  waypoint: opt('esi:esi-ui.write_waypoint.v1', { kind: 'esi', title: 'Set autopilot waypoint', detail: 'Through ESI, once per click of yours, for its characters.', mono: ['esi-ui.write_waypoint.v1'] }),
  images: opt(`network:${IM}`, { kind: 'network', title: 'Contact images.evetech.net', detail: 'The plugin can send data to this server, and it sees what the plugin sends.', mono: [] }),
  clip: opt('clipboard:read', { kind: 'clipboard', title: 'Read the clipboard when you turn it on', detail: 'The plugin sees what you copy, only while you have clipboard watching on. The host shows an indicator.', mono: [] }),
};
/**
 * The six per-character rows (the registry's perCharacter list, in the order the design draws) and the note, as the host builds them
 * (permtext.ts optionalLine, perCharacterNoteText). An optional-only update of a 0.1.0 profile asks them.
 */
const CORP_DETAIL = 'Through ESI, only for the characters you turn it on for in Settings > Characters.';
export const CORP_NOTE = 'Allow starts no sign-in. To use these, turn on corporation data for a character in Settings > Characters: only that character is re-authorised. Characters on All read-only scopes or Everything already have them.';
/** One corporation data scope asked reads the singular. */
export const CORP_NOTE_1 = 'Allow starts no sign-in. To use it, turn on corporation data for a character in Settings > Characters: only that character is re-authorised. Characters on All read-only scopes or Everything already have it.';
const CORP_ROWS: [string, string][] = [['esi-characters.read_corporation_roles.v1', 'Read your corporation roles'], ['esi-assets.read_corporation_assets.v1', 'Read corporation assets'],
  ['esi-corporations.read_divisions.v1', 'Read corporation divisions'], ['esi-markets.read_corporation_orders.v1', 'Read corporation market orders'],
  ['esi-industry.read_corporation_jobs.v1', 'Read corporation industry jobs'], ['esi-wallet.read_corporation_wallets.v1', 'Read corporation wallets']];
export const corpView = (c: Pick<OptPromptCtx, 'h' | 'pluginId'>): PromptView => optView(c, {
  kind: 'update', previousVersion: '0.1.0', name: 'Assets', colorClass: 'c-fit', optionalOnly: true, unchanged: [LINES.files],
  lines: CORP_ROWS.map(([scope, title]) => ({ ...opt(`esi:${scope}`, { kind: 'esi', title, detail: CORP_DETAIL, mono: [scope] }), perCharacter: true as const, new: true })),
  perCharacterNote: { text: CORP_NOTE, keys: CORP_ROWS.map(([scope]) => `esi:${scope}`) },
});
/**
 * Assets corporation data: a profile with the corporation scopes (the six answered) meets the update that adds the two blueprint scopes and structure_markets. The note is
 * the host's (permtext.ts perCharacterNoteTails, perCharacterNoteText): the lead once, then each group's tail in the rows' order (blueprint details,
 * corporation data with its Turn on again sentence, structure markets).
 */
const SM = 'esi-markets.structure_markets.v1';
const M4_ROWS: [string, string][] = [['esi-characters.read_blueprints.v1', 'Read your blueprints'], ['esi-corporations.read_blueprints.v1', 'Read corporation blueprints'],
  [SM, 'Read markets in structures']];
const M4_BP_CORP = 'Allow starts no sign-in. To use it, turn on blueprint details for a character in Settings > Characters: only that character is re-authorised. Characters on All read-only scopes or Everything already have it. To use these, turn on corporation data for a character in Settings > Characters: only that character is re-authorised. Characters on All read-only scopes or Everything already have them. A character that already has corporation data on presses Turn on again to add corporation blueprints.';
/** The design's note (and the structure markets sentence after its lead). */
export const SM_NOTE = 'Allow starts no sign-in. To read the market of a structure, turn on structure markets for a character in Settings > Characters: only that character is re-authorised. Characters on Everything already have it; All read-only scopes does not include it.';
export const M4_NOTE = `${M4_BP_CORP} ${SM_NOTE.slice(`${NOTE_LEAD} `.length)}`;
const m4Row = ([scope, title]: [string, string]): PermLine =>
  ({ ...opt(`esi:${scope}`, { kind: 'esi', title, detail: PER_CHARACTER_TEXT[perCharacterGroupOf(scope) ?? '']?.detail ?? '', mono: [scope] }), perCharacter: true as const });
export const m4View = (c: Pick<OptPromptCtx, 'h' | 'pluginId'>): PromptView => {
  const scopes = M4_ROWS.map(([scope]) => scope);
  const before = CORP_ROWS.map(([scope]) => scope);
  return optView(c, {
    kind: 'update', previousVersion: '0.1.0', name: 'Assets', colorClass: 'c-fit', optionalOnly: true, unchanged: [LINES.files],
    lines: M4_ROWS.map(r => ({ ...m4Row(r), new: true })),
    perCharacterNote: { text: perCharacterNoteText(scopes, before), lead: NOTE_LEAD, keys: scopes.map(scope => `esi:${scope}`),
      groups: perCharacterNoteTails(scopes, before).map(g => ({ text: g.text, keys: scopes.filter(sc => perCharacterGroupOf(sc) === g.group).map(sc => `esi:${sc}`) })) },
  });
};
/** The plugin asks now (permissions.request when the user adds a structure) for the one structure markets row. */
export const m4AskView = (c: Pick<OptPromptCtx, 'h' | 'pluginId'>): PromptView => optView(c, {
  kind: 'runtime', previousVersion: '0.1.0', name: 'Assets', colorClass: 'c-fit', optionalOnly: true, by: 'plugin', lines: [m4Row(M4_ROWS[2])],
  perCharacterNote: { text: perCharacterNoteText([SM]), lead: NOTE_LEAD, keys: [`esi:${SM}`], groups: perCharacterNoteTails([SM]).map(g => ({ text: g.text, keys: [`esi:${SM}`] })) },
});
/**
 * The plugin asks now for Read corporation blueprints alone, with the six corporation scopes held before: the note carries the Turn on again sentence.
 * The view is built by hand, so UI-prompt-m4-ask-hint proves only that the page draws the sentence; that the host gives it on every grant is proved by
 * selftest-prompts PERM-m4-hint-every-grant.
 */
export const m4CorpAskView = (c: Pick<OptPromptCtx, 'h' | 'pluginId'>): PromptView => {
  const CBP = M4_ROWS[1][0];
  return optView(c, {
    kind: 'runtime', previousVersion: '0.1.0', name: 'Assets', colorClass: 'c-fit', optionalOnly: true, by: 'plugin', lines: [m4Row(M4_ROWS[1])],
    perCharacterNote: { text: perCharacterNoteText([CBP], CORP_ROWS.map(([scope]) => scope)), lead: NOTE_LEAD, keys: [`esi:${CBP}`],
      groups: perCharacterNoteTails([CBP], CORP_ROWS.map(([scope]) => scope)).map(g => ({ text: g.text, keys: [`esi:${CBP}`] })) },
  });
};
/** The per-character note as drawn: shown, its icon and its text. */
const CORP_NOTE_JS = `(() => { const n = document.querySelector('.dlg .note[data-per-character="true"]'); return n ? { shown: getComputedStyle(n).display !== 'none', icon: n.querySelector('use')?.getAttribute('href') ?? '', text: n.querySelector('span')?.textContent ?? '' } : null; })()`;
type CorpNote = { shown: boolean; icon: string; text: string } | null;

/** The required server row, as permLines draws it for one server. */
export const SERVER: PermLine = { kind: 'network', title: 'Contact 1 server', detail: 'The plugin can send data to this server, and it sees what the plugin sends.', mono: ['data.example.com'] };
const newly = (l: PermLine): PermLine => ({ ...l, new: true });
/** `n` more optional ESI lines (a long list that gates Allow in the compact dialog). */
export const manyOptional = (n: number, isNew = false): PermLine[] => Array.from({ length: n }, (_, i) => {
  const scope = `esi-skills.read_skillqueue.v${i + 1}`;
  const l = opt(`esi:${scope}`, { kind: 'esi', title: `Read skill queue ${i + 1}`, detail: ESI_DETAIL, mono: [scope] });
  return isNew ? newly(l) : l;
});
const manyRequired = (n: number): PermLine[] => Array.from({ length: n }, (_, i) => ({ kind: 'files', title: `Required permission ${i + 1}`, detail: 'A required line of the long list.', mono: [] }) as PermLine);

export type Answered = { decision: 'allow' | 'deny'; selected?: number[]; declined?: Record<string, unknown> };

export interface OptPromptCtx {
  h: ProductHandle;
  check: (name: string, ok: boolean, extra?: string) => void;
  /** A plugin id the queue entries belong to (a registered fixture). */
  pluginId: string;
  setSize: (w: number, hh: number) => Promise<boolean>;
}

/** The synthetic views. */
export function optView(c: Pick<OptPromptCtx, 'h' | 'pluginId'>, o: Partial<PromptView>): PromptView {
  return {
    id: c.h.prompts.reserve(), pluginId: c.pluginId, name: 'Opt Plugin', author: 'Vael Industries', version: '0.2.0', colorClass: 'c-fit', kind: 'install',
    lines: [LINES.files, LINES.skills, LINES.images, LINES.clip], unchanged: [], charactersAsked: false, ...o,
  };
}

/** The dialog helpers both parts use. */
export function dialogTools(c: Pick<OptPromptCtx, 'h' | 'pluginId'>) {
  const { h } = c;
  const q = <T>(js: string) => page<T>(h, js);
  const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
  const count = (sel: string) => q<number>(`document.querySelectorAll(${J(sel)}).length`);
  const text = (sel: string) => q<string>(`(document.querySelector(${J(sel)})?.textContent ?? '').trim()`);
  const btnJs = (label: string) => `[...document.querySelectorAll('.dlg-f .btn')].find(b => b.textContent.trim() === ${J(label)})`;
  const hasBtn = (label: string) => q<boolean>(`!!${btnJs(label)}`);
  const btnDis = (label: string) => q<boolean>(`!!${btnJs(label)}?.classList.contains('dis')`);
  const clickBtn = (label: string) => pageG<boolean>(h, `(() => { const b = ${btnJs(label)}; if (!b) return false; b.click(); return true; })()`);
  const labels = () => q<string[]>(`[...document.querySelectorAll('.dlg-f .btn')].map(b => b.textContent.trim())`);
  const enqueue = (v: PromptView) => h.prompts.enqueue(c.pluginId, v, v.id) as Promise<Answered>;
  const dialogUp = (v: PromptView) => until(10_000, () => Promise.resolve(h.prompts.current()?.id === v.id)).then(async ok => ok && await until(5_000, () => exists('.scrim .dlg')));
  /** The prompt is on screen and past its 500 ms arming. */
  const show = async (v: PromptView): Promise<{ answer: Promise<Answered>; up: boolean }> => {
    const answer = enqueue(v);
    const up = await dialogUp(v);
    await sleep(650);
    return { answer, up };
  };
  const quiet = () => until(10_000, async () => h.prompts.current() === null && !(await exists('.scrim')));
  const sw = (n: number) => `document.querySelectorAll('.dlg .req .tog')[${n}]`;
  const flip = (n: number) => q<boolean>(`(() => { const s = ${sw(n)}; if (!s) return false; s.click(); return true; })()`);
  const state = (n: number) => q<string | null>(`${sw(n)}?.getAttribute('aria-checked') ?? null`);
  const sumText = () => text('.dlg .sum');
  return { q, btnJs, exists, count, text, hasBtn, btnDis, clickBtn, labels, enqueue, show, quiet, flip, state, sumText, sw };
}

/** ui-prompt: the switches, the Optional tag, the footers, the gate and the reset row. */
export async function optPromptChecks(c: OptPromptCtx): Promise<void> {
  const { check, h } = c;
  const t = dialogTools(c);
  const same = (a: unknown, b: unknown) => J(a) === J(b);

  // ---- an install: every switch on, the tag, the summary, the plain lead --------------------------------------------------------------------------------
  await c.setSize(1280, 800);
  {
    const v = optView(c, {});
    const s = await t.show(v);
    const info = await t.q<{ n: number; roles: string[]; checked: string[]; tabs: number[]; on: boolean[]; tags: string[] }>(`(() => {
      const all = [...document.querySelectorAll('.dlg .req .tog')];
      return { n: all.length, roles: all.map(e => e.getAttribute('role')), checked: all.map(e => e.getAttribute('aria-checked')), tabs: all.map(e => e.tabIndex), on: all.map(e => e.classList.contains('on')),
        tags: [...document.querySelectorAll('.dlg .req .tag')].map(e => e.textContent) };
    })()`);
    check('UI-prompt-opt-default-on', s.up && info.n === 3 && info.roles.every(r => r === 'switch') && info.checked.every(x => x === 'true') && info.on.every(Boolean) && info.tabs.every(x => x === 0) &&
      same(info.tags, ['Optional', 'Optional', 'Optional']) && (await t.sumText()).endsWith(' · 3 optional') && (await t.sumText()).startsWith('Asks for') &&
      (await t.text('.dlg .lead')) === 'Review what it can see. It runs without the optional ones.' && same(await t.labels(), ['Deny', 'Allow']), J(info));
    check('UI-prompt-opt-deny-keeps-icon', await t.q<boolean>(`!!${t.btnJs('Deny')}.querySelector('svg')`));
    check('UI-prompt-opt-required-row-plain: the required row has no switch and no tag', await t.q<boolean>(`(() => { const r = [...document.querySelectorAll('.dlg .req')].find(x => x.querySelector('b').textContent === 'Save and open files you pick'); return !!r && !r.querySelector('.tog') && !r.querySelector('.tag'); })()`));

    // toggle: the state, the dimmed icon, the count and the Allow label follow; a second press turns it back
    await t.flip(1);
    const off = await t.q<{ checked: string | null; on: boolean; icon: string }>(`(() => { const s = ${t.sw(1)}; return { checked: s.getAttribute('aria-checked'), on: s.classList.contains('on'), icon: s.closest('.req').querySelector('svg').style.color }; })()`);
    check('UI-prompt-opt-toggle', off.checked === 'false' && !off.on && off.icon.includes('fg-dim') && (await t.sumText()).endsWith(' · 2 of 3 optional on') && same(await t.labels(), ['Deny', 'Allow with 1 off']), J([off, await t.labels(), await t.sumText()]));
    await t.flip(1);
    check('UI-prompt-opt-toggle-back', await t.state(1) === 'true' && (await t.sumText()).endsWith(' · 3 optional') && same(await t.labels(), ['Deny', 'Allow']));

    // keyboard: a focused switch flips with Space and Enter, and key repeat does not
    const key = (k: string, repeat = false) => t.q<string | null>(`(() => { const s = ${t.sw(0)}; s.focus(); s.dispatchEvent(new KeyboardEvent('keydown', { key: ${J(k)}, repeat: ${repeat}, bubbles: true, cancelable: true })); return s.getAttribute('aria-checked'); })()`);
    const k1 = await key(' '), k2 = await key('Enter'), k3 = await key(' ', true), k4 = await key('x');
    check('UI-prompt-opt-keyboard', k1 === 'false' && k2 === 'true' && k3 === 'true' && k4 === 'true', J([k1, k2, k3, k4]));
    // Tab order: the switches are in the tab ring (the dialog traps Tab among [tabindex="0"])
    check('UI-prompt-opt-tab-ring', await t.q<boolean>(`(() => { const ring = [...document.querySelectorAll('.dlg [tabindex="0"]')]; const all = [...document.querySelectorAll('.dlg .req .tog')]; return all.length === 3 && all.every(e => ring.includes(e)); })()`));

    // the answer: the switches that are off, as `declined`
    await t.flip(1); await t.flip(2);
    const labelOk = same(await t.labels(), ['Deny', 'Allow with 2 off']);
    await t.clickBtn('Allow with 2 off');
    const a = await s.answer;
    check('UI-prompt-opt-answer-declined', labelOk && a.decision === 'allow' && same(a.declined, { network: [IM], clipboard: ['read'] }), J([labelOk, a]));
    await t.quiet();
  }
  {
    const s = await t.show(optView(c, {}));
    await t.clickBtn('Allow');
    const a = await s.answer;
    check('UI-prompt-opt-answer-all-on: nothing declined, no `declined` key', a.decision === 'allow' && !('declined' in a), J(a));
    await t.quiet();
  }
  {
    const s = await t.show(optView(c, {}));
    await t.flip(0);
    await t.clickBtn('Deny');
    const a = await s.answer;
    check('UI-prompt-opt-deny-sends-no-declined', a.decision === 'deny' && !('declined' in a), J(a));
    await t.quiet();
  }

  // ---- A switch pressed while the answer is on its way is ignored; a refused answer leaves the dialog as the user had it ----------------------------------------
  {
    // The view's id is not the queue's, so the host refuses every answer of this dialog (bad_params, the prompt stays): the failure path the page must recover from.
    const qid = h.prompts.reserve();
    const view = { ...optView(c, { lines: [LINES.files, LINES.skills, LINES.images] }), id: `${qid}-stale` };
    const answer = h.prompts.enqueue(c.pluginId, view, qid) as Promise<Answered>;
    const up = await until(10_000, () => Promise.resolve(h.prompts.current()?.id === qid)) && await until(5_000, () => t.exists('.scrim .dlg'));
    await sleep(650);
    await t.flip(0);
    const wasLabel = same(await t.labels(), ['Deny', 'Allow with 1 off']);
    // Allow, and at once (before the host answers) the other switch
    await t.q<boolean>(`(() => { ${t.btnJs('Allow with 1 off')}.click(); ${t.sw(1)}.click(); return true; })()`);
    const back = await until(5_000, async () => !(await t.btnDis('Deny')));
    await t.flip(0); // the first one back on
    const after = { labels: await t.labels(), second: await t.state(1), still: h.prompts.current()?.id === qid };
    check('UI-prompt-opt-sending-ignores-flip: a switch pressed while sending is ignored; after a refused answer the dialog shows the state the user chose',
      up && wasLabel && back && same(after.labels, ['Deny', 'Allow']) && after.second === 'true' && after.still, J([up, wasLabel, back, after]));
    h.prompts.answer(qid, { decision: 'deny' });
    await answer.catch(() => undefined);
    await t.quiet();
  }

  // ---- a new dialog ignores its switches for ARM_MS, like its buttons ----------------------------------------------------------------------------------
  {
    const v = optView(c, {});
    const answer = t.enqueue(v);
    const early = await t.q<string | null>(`new Promise(res => { const t0 = performance.now(); const i = setInterval(() => { const s = document.querySelector('.scrim .dlg .tog'); if (s) { clearInterval(i); s.click(); res(s.getAttribute('aria-checked')); } else if (performance.now() - t0 > 8000) { clearInterval(i); res(null); } }, 4); })`);
    await sleep(700);
    await t.flip(0);
    const late = await t.state(0);
    check('UI-prompt-opt-armed', early === 'true' && late === 'false', J([early, late]));
    await t.clickBtn('Deny');
    await answer;
    await t.quiet();
  }

  // ---- only optional items new: Not now and Allow; the summary lists them; all off dims Allow --------------------------------------------------------
  {
    const v = optView(c, { kind: 'update', previousVersion: '0.1.0', lines: [newly(LINES.skills), newly(LINES.implants)], unchanged: [LINES.files], optionalOnly: true });
    const s = await t.show(v);
    check('UI-prompt-opt-only-footer', s.up && same(await t.labels(), ['Not now', 'Allow']) && (await t.text('.dlg .lead')) === 'Only what is new is listed. It runs without them.' &&
      (await t.text('.dlg .sum .sl')) === 'New' && (await t.sumText()) === 'NewRead your skills · Read your implants' && (await t.text('.dlg .req.new b')) === 'NEW: Read your skills' &&
      (await t.text('.dlg h2')) === 'Opt Plugin 0.2.0 asks for more' && await t.count('.dlg .req .tog') === 2, J([await t.labels(), await t.sumText()]));
    await t.flip(0); await t.flip(1);
    // The reason is a visible line in the footer, the dimmed Allow stays in the tab ring and names that line (aria-describedby), so the keyboard reaches it too
    const why = (label: string) => t.q<{ title: string | null; tab: number; desc: string; aria: string | null }>(`(() => { const b = ${t.btnJs(label)}; const id = b?.getAttribute('aria-describedby');
      return { title: b?.getAttribute('title') ?? null, tab: b ? b.tabIndex : -9, desc: id ? (document.getElementById(id)?.textContent ?? '') : '', aria: b?.getAttribute('aria-disabled') ?? null }; })()`);
    const hint = () => t.q<{ text: string; shown: boolean }>(`(() => { const e = document.querySelector('.dlg-f .sp'); return { text: e?.textContent ?? '', shown: !!e && e.getBoundingClientRect().width > 0 && getComputedStyle(e).visibility !== 'hidden' }; })()`);
    const dimmed = same(await t.labels(), ['Not now', 'Allow with 2 off']) && await t.btnDis('Allow with 2 off');
    const dimWhy = await why('Allow with 2 off'), dimHint = await hint();
    // Past the arm delay (prompt.ts ARM_MS, 500 ms) a press would count, so Enter on the dimmed Allow is tried then; the prompt stays and no answer comes
    await sleep(600);
    let answered = false;
    void s.answer.then(() => { answered = true; }, () => { answered = true; });
    const focused = await t.q<boolean>(`(() => { const b = ${t.btnJs('Allow with 2 off')}; b.focus(); b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return document.activeElement === b; })()`);
    await sleep(300);
    const pressed = focused && !answered && c.h.prompts.current()?.id === v.id;
    await t.flip(0);
    const undimmed = same(await t.labels(), ['Not now', 'Allow with 1 off']) && !(await t.btnDis('Allow with 1 off'));
    const undimWhy = await why('Allow with 1 off'), undimHint = await hint();
    check('UI-prompt-opt-only-all-off-dims-allow', dimmed && undimmed, J([dimmed, undimmed]));
    const REASON = 'Turn at least one on, or press Not now.';
    check('UI-prompt-opt-all-off-says-why (m11): the dimmed Allow is focusable, names the visible footer line that says why, and Enter on it answers nothing; it all goes once a switch is on',
      dimWhy.title === REASON && dimWhy.tab === 0 && dimWhy.aria === 'true' && dimWhy.desc === REASON && dimHint.text === REASON && dimHint.shown && pressed
        && undimWhy.title === null && undimWhy.desc === '' && undimHint.text === '', J([dimWhy, dimHint, pressed, undimWhy, undimHint]));
    check('UI-prompt-opt-not-now-no-icon: "Not now" carries no icon (the board draws it plain); Deny keeps its own', await t.q<boolean>(`!${t.btnJs('Not now')}.querySelector('svg')`), 'icon');
    await t.clickBtn('Not now');
    const a = await s.answer;
    check('UI-prompt-opt-only-not-now: Not now answers deny with no `declined`', a.decision === 'deny' && !('declined' in a), J(a));
    await t.quiet();
  }

  // ---- the plugin asks now (runtime): one item has no switch; the note; several items get a switch each ------------------------------------------------
  {
    const v = optView(c, { kind: 'runtime', lines: [LINES.implants], optionalOnly: true, by: 'plugin' });
    const s = await t.show(v);
    check('UI-prompt-opt-runtime-footer', s.up && same(await t.labels(), ['Not now', 'Allow']) && await t.count('.dlg .req .tog') === 0 && await t.count('.dlg .req .tag') === 1 &&
      (await t.text('.dlg h2')) === 'Opt Plugin asks for your implants' && (await t.text('.dlg .lead')) === 'It asked while you were using it. It also runs without this permission.' &&
      (await t.text('.dlg .note')) === 'Allow restarts Opt Plugin’s page to use the new permission. Not now changes nothing.', J([await t.labels(), await t.text('.dlg h2'), await t.text('.dlg .note')]));
    await t.clickBtn('Allow');
    const a = await s.answer;
    check('UI-prompt-opt-runtime-allow: a single item is answered by Allow, no `declined`', a.decision === 'allow' && !('declined' in a), J(a));
    await t.quiet();
  }
  {
    const s = await t.show(optView(c, { kind: 'runtime', lines: [LINES.implants, LINES.images], optionalOnly: true, by: 'plugin' }));
    check('UI-prompt-opt-runtime-several: a switch each, and the title counts them', await t.count('.dlg .req .tog') === 2 && (await t.text('.dlg h2')) === 'Opt Plugin asks for 2 permissions' &&
      (await t.text('.dlg .lead')) === 'It asked while you were using it. It also runs without these permissions.' && await t.count('.dlg .note') === 1, await t.text('.dlg h2'));
    await t.flip(1);
    await t.clickBtn('Allow with 1 off');
    const a = await s.answer;
    check('UI-prompt-opt-runtime-several-declined', a.decision === 'allow' && same(a.declined, { network: [IM] }), J(a));
    await t.quiet();
    const one = await t.show(optView(c, { kind: 'runtime', lines: [LINES.images], optionalOnly: true, by: 'plugin' }));
    check('UI-prompt-opt-runtime-words: a server gives its host name', (await t.text('.dlg h2')) === 'Opt Plugin asks for images.evetech.net');
    await t.clickBtn('Not now'); await one.answer; await t.quiet();
    const clip = await t.show(optView(c, { kind: 'runtime', lines: [LINES.clip], optionalOnly: true, by: 'plugin' }));
    check('UI-prompt-opt-runtime-words-clipboard', (await t.text('.dlg h2')) === 'Opt Plugin asks for the clipboard');
    await t.clickBtn('Not now'); await clip.answer; await t.quiet();
  }

  // ---- the real ask of an installed plugin (allowOptional): the view carries its previous version and `by`, and draws as the design's request, not as an update ------
  {
    const real = (over: Partial<PromptView>): PromptView => optView(c, { kind: 'runtime', previousVersion: '0.2.0', optionalOnly: true, by: 'plugin', ...over });
    const s = await t.show(real({ lines: [LINES.implants] }));
    check('UI-prompt-opt-runtime-real: with a previous version it still reads as a request: "Permission request", "Asks for", no unchanged row, no NEW mark',
      await t.text('.dlg-h') !== '' && (await t.text('.dlg-h')).startsWith('Permission request') && (await t.text('.dlg .sum .sl')) === 'Asks for' && !(await t.q<boolean>(`document.body.textContent.includes('Unchanged since')`)) &&
      await t.count('.dlg .req.new') === 0 && (await t.text('.dlg h2')) === 'Opt Plugin asks for your implants' && (await t.text('.dlg .pbox .sub')) === 'by Vael Industries · v0.2.0', await t.text('.dlg-h'));
    check('UI-prompt-opt-runtime-not-now-no-icon (J5): on the runtime ask "Not now" carries no icon', await t.q<boolean>(`!${t.btnJs('Not now')}.querySelector('svg')`));
    await t.clickBtn('Not now'); await s.answer; await t.quiet();
  }
  {
    // An in-place update whose only new items are optional, asked while the plugin's view is open (kind runtime, no `by`), keeps the update framing: the dialog's
    // header and the title bar both say "Permission update", the title names the version, the rows carry NEW and the unchanged row
    const s = await t.show(optView(c, { kind: 'runtime', previousVersion: '0.1.0', lines: [newly(LINES.implants)], unchanged: [LINES.files], optionalOnly: true }));
    const r = { head: await t.text('.dlg-h'), bar: await t.text('.tb .ctx.rq'), h2: await t.text('.dlg h2'), sl: await t.text('.dlg .sum .sl'), news: await t.count('.dlg .req.new'),
      un: await t.q<boolean>(`document.querySelector('.dlg').textContent.includes('Unchanged since 0.1.0')`) };
    check('UI-prompt-opt-runtime-update-framing: an in-place optional-only update shown while the view is open reads as an update; header and title bar agree',
      s.up && r.head.startsWith('Permission update') && r.bar === 'Permission update · Opt Plugin' && r.h2 === 'Opt Plugin 0.2.0 asks for more' && r.sl === 'New' && r.news === 1 && r.un
        && same(await t.labels(), ['Not now', 'Allow']), J(r));
    await t.clickBtn('Not now'); await s.answer; await t.quiet();
  }
  {
    // A write scope reads as an action ("asks to set autopilot waypoint"), not "asks for set ..."
    const s = await t.show(optView(c, { kind: 'runtime', lines: [LINES.waypoint], optionalOnly: true, by: 'plugin' }));
    check('UI-prompt-opt-runtime-write-title: a write scope gives "asks to <action>"', (await t.text('.dlg h2')) === 'Opt Plugin asks to set autopilot waypoint', await t.text('.dlg h2'));
    await t.clickBtn('Not now'); await s.answer; await t.quiet();
  }
  {
    // A Privacy switch is the user's own ask: never "asks for", "It asked while you were using it" or a note that reads as the plugin's
    const user = (over: Partial<PromptView>): PromptView => optView(c, { kind: 'update', previousVersion: '0.2.0', optionalOnly: true, by: 'user', ...over });
    const s = await t.show(user({ lines: [LINES.implants] }));
    const all = await t.q<string>(`document.querySelector('.dlg').textContent`);
    check('UI-prompt-opt-by-user: the title, lead, summary label and note speak for the user, not the plugin; Not now is said once (in the note)',
      (await t.text('.dlg h2')) === 'Allow Opt Plugin to read your implants' && (await t.text('.dlg .lead')) === 'You asked for this in Settings > Privacy.' && (await t.text('.dlg .sum .sl')) === 'You asked' &&
      (await t.text('.dlg .note')) === 'Allow restarts Opt Plugin’s page to use it. Not now leaves it off.' && !/asks for|asked while/.test(all) && (await t.text('.dlg-h')).startsWith('Permission request') &&
      same(await t.labels(), ['Not now', 'Allow']) && await t.count('.dlg .req .tog') === 0 && (await t.text('.tb .ctx.rq')) === 'Permission request · Opt Plugin', J([await t.text('.dlg h2'), await t.text('.dlg .lead'), await t.text('.dlg .note'), await t.text('.tb .ctx.rq')]));
    await t.clickBtn('Not now'); await s.answer; await t.quiet();
    const w = await t.show(user({ lines: [LINES.waypoint] }));
    check('UI-prompt-opt-by-user-write: a write scope reads as an action', (await t.text('.dlg h2')) === 'Allow Opt Plugin to set autopilot waypoint', await t.text('.dlg h2'));
    await t.clickBtn('Not now'); await w.answer; await t.quiet();
    const m = await t.show(user({ lines: [LINES.implants, LINES.images] }));
    check('UI-prompt-opt-by-user-several: several items count, each with its switch; the lead and note use the plural',
      (await t.text('.dlg h2')) === 'Allow Opt Plugin to use 2 permissions' && (await t.text('.dlg .lead')) === 'You asked for these in Settings > Privacy.' && (await t.text('.dlg .sum .sl')) === 'You asked' &&
      (await t.text('.dlg .note')) === 'Allow restarts Opt Plugin’s page to use them. Not now leaves them off.' && await t.count('.dlg .req .tog') === 2, await t.text('.dlg h2'));
    await t.clickBtn('Not now'); await m.answer; await t.quiet();
  }

  // ---- a staged update keeps Keep <version> and Allow update, and shows the switches ---------------------------------------------------------------
  const KEEP_FACTS = 'Keep 1.0.3 runs the old version with its old permissions. The update runs without the optional ones.';
  const staged = () => optView(c, { kind: 'update', previousVersion: '1.0.3', version: '1.1.0', keepVersion: '1.0.3', source: 'market', lines: [newly(SERVER), newly(LINES.skills), newly(LINES.implants)], unchanged: [LINES.files] });
  {
    const v = staged();
    const s = await t.show(v);
    const plain = { lead: await t.text('.dlg .lead'), icon: await t.q<boolean>(`!!${t.btnJs('Keep 1.0.3')}?.querySelector('svg')`) };
    check('UI-prompt-opt-staged-lead (m1, m2): the plain dialog says what Keep does and that the optional ones can stay off; Keep is a plain button',
      plain.lead === `Only what is new is listed. ${KEEP_FACTS}` && !plain.icon, J(plain));
    const base = same(await t.labels(), ['Keep 1.0.3', 'Allow update']) && await t.count('.dlg .req .tog') === 2;
    await t.flip(0);
    const off = same(await t.labels(), ['Keep 1.0.3', 'Allow with 1 off']);
    await t.clickBtn('Keep 1.0.3');
    const a = await s.answer;
    check('UI-prompt-opt-staged-keep', base && off && a.decision === 'deny' && !('declined' in a), J([base, off, a]));
    await t.quiet();
  }
  {
    // Since 2026-11-06 the in-place update of a bundled plugin that asks only for a kind it never held keeps running on a Deny; the lead says so.
    // Copy only: the same buttons and elements as the plain in-place update, which still says the plugin stays off.
    const inPlace = (o: Partial<PromptView>) => optView(c, { kind: 'update', previousVersion: '0.0.1', version: '0.0.1', source: 'bundled', lines: [newly(LINES.files)], unchanged: [], ...o });
    const read = async (v: PromptView): Promise<{ lead: string; labels: string[]; answer: Answered }> => {
      const s = await t.show(v);
      const out = { lead: await t.text('.dlg .lead'), labels: await t.labels() };
      await t.clickBtn("Don't allow");
      const answer = await s.answer; await t.quiet();
      return { ...out, answer };
    };
    const runs = await read(inPlace({ denyRuns: true })), off = await read(inPlace({}));
    check('UI-prompt-deny-runs-lead: a bundled update whose Deny keeps the plugin running says so; the plain one still says it stays off; same buttons',
      runs.lead === 'Only what is new is listed. If you do not allow it, the plugin keeps running without it. You can allow it later in Settings > Privacy.'
      && off.lead === 'Only what is new is listed. If you do not allow it, the plugin stays off until you do.'
      && same(runs.labels, off.labels) && runs.labels[0] === "Don't allow" && runs.answer.decision === 'deny', J([runs, off]));
  }
  {
    // a staged update that changes its author (a trust row) and has only optional items new is no optional-only ask: Keep <version> with the switches, and
    // every switch off still leaves an enabled "Allow with 2 off" (the update applies with the items declined)
    const s = await t.show(optView(c, { kind: 'update', previousVersion: '1.0.3', version: '1.1.0', keepVersion: '1.0.3', source: 'market',
      identity: { manual: false, author: { from: 'Vael Industries', to: 'Other Corp' } }, lines: [newly(LINES.skills), newly(LINES.implants)], unchanged: [LINES.files] }));
    const base = { labels: await t.labels(), togs: await t.count('.dlg .req .tog'), trust: await t.text('.dlg .sum.bad .sl') };
    await t.flip(0); await t.flip(1);
    const off = { labels: await t.labels(), dis: await t.btnDis('Allow with 2 off') };
    check('UI-prompt-opt-staged-identity-keeps-keep (H1): Keep with the switches, the trust row, and an enabled "Allow with 2 off" with every switch off',
      s.up && same(base.labels, ['Keep 1.0.3', 'Allow update']) && base.togs === 2 && base.trust === 'Changed' && same(off.labels, ['Keep 1.0.3', 'Allow with 2 off']) && !off.dis, J([base, off]));
    await t.clickBtn('Allow with 2 off');
    const a = await s.answer;
    check('UI-prompt-opt-staged-identity-allow-all-off: the answer is an Allow with both items declined', a.decision === 'allow' && same(a.declined, { esi: [SK, IMP] }), J(a));
    await t.quiet();
  }
  {
    // The compact dialog (960x600, the list gates) says the same facts after its own opener, and Keep has no icon there either
    await c.setSize(960, 600);
    const s = await t.show(staged());
    const cmp = { gated: await t.exists('.dlg.cmp .dlg-l'), lead: await t.text('.dlg .lead'), icon: await t.q<boolean>(`!!${t.btnJs('Keep 1.0.3')}?.querySelector('svg')`) };
    check('UI-prompt-opt-staged-lead-compact (m1, m2): the compact dialog says the same facts; Keep is a plain button there too',
      s.up && cmp.gated && cmp.lead === `Read the whole list. Allow unlocks at the end. ${KEEP_FACTS}` && !cmp.icon, J(cmp));
    await t.clickBtn('Keep 1.0.3'); await s.answer; await t.quiet();
    await c.setSize(1280, 800);
  }

  // ---- the reset row follows the origin that fires it ---------------------------------------------------------------------------------------------
  {
    const shownRow = `(() => { const r = [...document.querySelectorAll('.dlg .req')].find(x => x.querySelector('b').textContent === 'Its stored data is cleared'); return !!r && getComputedStyle(r).display !== 'none'; })()`;
    const v = optView(c, { kind: 'update', previousVersion: '0.1.0', lines: [LINES.reset, newly(LINES.images)], resetWhen: [IM], unchanged: [] });
    const s = await t.show(v);
    const on = await t.q<boolean>(shownRow);
    await t.flip(0);
    const off = await t.q<boolean>(shownRow);
    await t.flip(0);
    const back = await t.q<boolean>(shownRow);
    check('UI-prompt-opt-reset-follows', s.up && on && !off && back, J([on, off, back]));
    await t.clickBtn('Don\'t allow');
    await s.answer;
    await t.quiet();
    const w = optView(c, { kind: 'update', previousVersion: '0.1.0', lines: [LINES.reset, newly(LINES.images)], unchanged: [] });
    const s2 = await t.show(w);
    await t.flip(0);
    check('UI-prompt-opt-reset-fixed: with no `resetWhen` the required part fires it, whatever the switches', await t.q<boolean>(shownRow));
    await t.clickBtn('Don\'t allow');
    await s2.answer;
    await t.quiet();
  }

  // ---- the review gate: a switch focused inside the clipped list scrolls the list to it; Not now is never gated -----------------------------------------
  {
    check('UI-prompt-opt-gate-size', await c.setSize(960, 600));
    const v = optView(c, { lines: [...manyRequired(9), LINES.skills, LINES.images, LINES.clip] });
    const s = await t.show(v);
    const locked = s.up && await t.exists('.dlg.cmp .dlg-l') && await t.hasBtn('Review all to allow') && await t.btnDis('Review all to allow');
    const r = await t.q<{ top0: number; top1: number; scroll: number; thumb0: string; thumb1: string; inside: boolean }>(`(() => {
      const inner = document.querySelector('.dlg-l .in'), list = document.querySelector('.dlg-l'), thumb = list.querySelector('.thumb');
      const top0 = parseFloat(inner.style.top || '0'), thumb0 = thumb.style.top;
      const last = ${t.sw(0)}; last.focus();
      const l = list.getBoundingClientRect(), b = last.getBoundingClientRect();
      return { top0, top1: parseFloat(inner.style.top || '0') || 0, scroll: list.scrollTop, thumb0, thumb1: thumb.style.top, inside: b.top >= l.top - 1 && b.bottom <= l.bottom + 1 };
    })()`);
    // The list is not natively scrollable (`.in` moves): without Gate.reveal the focused switch would stay clipped, the list at 0 and the thumb where it was.
    check('UI-prompt-opt-gate-focus', locked && r.top0 === 0 && r.top1 < 0 && r.scroll === 0 && r.thumb1 !== r.thumb0 && r.inside, J([locked, r]));
    // The list's 2 px inset focus ring must not touch the row icons (the rows start right of it)
    const ring = await t.q<{ gap: number; ring: number }>(`(() => { const l = document.querySelector('.dlg-l'); l.focus();
      const ic = [...l.querySelectorAll('.in svg')].find(e => e.getBoundingClientRect().width > 0), lr = l.getBoundingClientRect();
      return { gap: ic ? Math.round(ic.getBoundingClientRect().left - lr.left - l.clientLeft) : -1, ring: parseFloat(getComputedStyle(l).outlineWidth) || 0 }; })()`);
    check('UI-prompt-opt-gate-ring-clear: the focused list ring does not touch the row icons', ring.ring === 2 && ring.gap >= 4, J(ring));
    // Space on a focused switch flips it and does not page the list (the list's keys are for the list itself)
    const sp = await t.q<{ before: string | null; after: string | null; top0: number; top1: number }>(`(() => {
      const inner = document.querySelector('.dlg-l .in'), s = ${t.sw(0)};
      s.focus();
      const top0 = parseFloat(inner.style.top || '0') || 0, before = s.getAttribute('aria-checked');
      s.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
      return { before, after: s.getAttribute('aria-checked'), top0, top1: parseFloat(inner.style.top || '0') || 0 };
    })()`);
    check('UI-prompt-opt-gate-space-on-switch: Space on a switch flips it and does not page the list', sp.before === 'true' && sp.after === 'false' && sp.top0 === sp.top1, J(sp));
    const pg = await t.q<{ at0: string; at1: string }>(`(() => {
      const list = document.querySelector('.dlg-l'), inner = list.querySelector('.in'); list.focus();
      const at = () => inner.style.top + '|' + list.classList.contains('end');
      list.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
      const at0 = at();
      list.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
      return { at0, at1: at() };
    })()`);
    check('UI-prompt-opt-gate-space-on-list: Space on the list itself still pages it', pg.at0 === '0px|false' && pg.at1 !== pg.at0, J(pg));
    await t.clickBtn('Deny');
    await s.answer;
    await t.quiet();
    const w = optView(c, { kind: 'update', previousVersion: '0.1.0', lines: manyOptional(9, true), unchanged: [], optionalOnly: true });
    const s2 = await t.show(w);
    const gated = s2.up && await t.exists('.dlg.cmp .dlg-l') && await t.hasBtn('Review all to allow') && await t.btnDis('Review all to allow');
    check('UI-prompt-opt-not-now-never-gated', gated && await t.hasBtn('Not now') && !(await t.btnDis('Not now')), J(await t.labels()));
    await t.clickBtn('Not now');
    const a = await s2.answer;
    check('UI-prompt-opt-not-now-answers-while-gated', a.decision === 'deny', J(a));
    await t.quiet();
    await c.setSize(1280, 800);
  }
  // ---- The six per-character rows and the note; the page shows the note while one of them is on --------
  {
    const s = await t.show(corpView(c));
    const note = () => t.q<CorpNote>(CORP_NOTE_JS);
    const first = await note();
    const details = await t.q<string[]>(`[...document.querySelectorAll('.dlg .req')].filter(r => r.querySelector('.tog')).map(r => r.querySelector('.d')?.textContent ?? '')`);
    check('UI-prompt-corp-note: six switched rows with the per-character detail; the note after them, with the info icon and the host text',
      s.up && details.length === 6 && details.every(d => d === CORP_DETAIL) && first !== null && first.shown && first.icon === '#i-info' && first.text === CORP_NOTE, J([details, first]));
    for (let i = 0; i < 6; i++) await t.flip(i);
    const allOff = await note();
    await t.flip(3);
    const oneOn = await note();
    await t.flip(3);
    const offAgain = await note();
    check('UI-prompt-corp-note-toggle: every marked row off hides the note; one on shows it again (the shared rule, host/shared/promptnote.ts)',
      allOff !== null && !allOff.shown && oneOn !== null && oneOn.shown && offAgain !== null && !offAgain.shown, J([allOff, oneOn, offAgain]));
    await t.clickBtn('Not now');
    const a = await s.answer;
    check('UI-prompt-corp-not-now: Not now answers deny', a.decision === 'deny', J(a));
    await t.quiet();
  }
  // ---- Three groups in one update; the lead shows once; a row off drops its group's sentence ---------------------------
  {
    const s = await t.show(m4View(c));
    const note = () => t.q<CorpNote>(CORP_NOTE_JS);
    const all = await note();
    const rows = await t.q<string[]>(`[...document.querySelectorAll('.dlg .req')].filter(r => r.querySelector('.tog')).map(r => r.querySelector('b')?.textContent ?? '')`);
    await t.flip(2);
    const noSm = await note();
    await t.flip(0);
    const corpOnly = await note();
    await t.flip(1);
    const none = await note();
    await t.flip(2);
    const smOnly = await note();
    await t.flip(0);
    const bpSm = await note();
    check('UI-prompt-m4-note: three new rows; the note reads the board m4-4 text; structure markets off drops its sentence only; blueprint details off too leaves the corporation data sentence and its hint; all off hides it; structure markets alone reads its whole note',
      s.up && rows.length === 3 && rows.every(r => r.startsWith('NEW: ')) && rows[2] === 'NEW: Read markets in structures' && all?.shown === true && all.text === M4_NOTE
        && noSm?.shown === true && noSm.text === M4_BP_CORP
        && corpOnly?.shown === true && corpOnly.text === `${CORP_NOTE} A character that already has corporation data on presses Turn on again to add corporation blueprints.`
        && none !== null && !none.shown && smOnly?.shown === true && smOnly.text === SM_NOTE && smOnly.text === PER_CHARACTER_TEXT['structure markets'].note
        && bpSm?.shown === true && bpSm.text === `${PER_CHARACTER_TEXT['blueprint details'].note} ${SM_NOTE.slice(`${NOTE_LEAD} `.length)}`, J([rows, all, noSm, corpOnly, none, smOnly, bpSm]));
    await t.clickBtn('Not now');
    await s.answer.catch(() => undefined);
    await t.quiet();
  }
  // ---- The plugin asks now for structure markets; the group's note stands alone -------------------------------------------
  {
    const s = await t.show(m4AskView(c));
    const n = await t.q<CorpNote>(CORP_NOTE_JS);
    // a single optional item has no switch (the design of the one-item ask draws one, which differs from the product): find it by its scope
    const row = await t.q<{ b: string; d: string; m: string }[]>(`[...document.querySelectorAll('.dlg .req')].filter(r => r.querySelector('.m')?.textContent === ${J(SM)}).map(r => ({ b: r.querySelector('b')?.textContent ?? '', d: r.querySelector('.d')?.textContent ?? '', m: r.querySelector('.m')?.textContent ?? '' }))`);
    check('UI-prompt-m4-ask (m4-4b): one structure markets row with its detail; the note is the structure markets note alone (only Everything already has it)',
      s.up && row.length === 1 && row[0].b === 'Read markets in structures' && row[0].d === PER_CHARACTER_TEXT['structure markets'].detail && row[0].m === SM
        && n?.shown === true && n.text === SM_NOTE && !n.text.includes('Characters on All read-only scopes'), J([row, n]));
    // the heading and the restart note as the host draws them (prompt.ts pluginAsks, the asked note): the design's words
    const h2 = await t.text('.dlg h2');
    const restart = await t.text('.dlg .note:not([data-per-character])');
    check('UI-prompt-m4-ask-words (m4-4b): the heading names the one permission, the restart note is singular',
      h2 === 'Assets asks for markets in structures' && restart === 'Allow restarts Assets\u2019s page to use the new permission. Not now changes nothing.', J([h2, restart]));
    await t.clickBtn('Not now');
    await s.answer.catch(() => undefined);
    await t.quiet();
  }
  // ---- A plugin's ask for corporation blueprints alone, the six held before; the note carries the Turn on again sentence ------
  {
    const s = await t.show(m4CorpAskView(c));
    const n = await t.q<CorpNote>(CORP_NOTE_JS);
    check('UI-prompt-m4-ask-hint (m4-4c): a by-plugin one-item ask for corporation blueprints shows the corporation data note and the Turn on again sentence in the note',
      s.up && n?.shown === true && n.text === `${CORP_NOTE_1} A character that already has corporation data on presses Turn on again to add corporation blueprints.`, J(n));
    await t.clickBtn('Not now');
    await s.answer.catch(() => undefined);
    await t.quiet();
  }
  // Since 2026-11-11 a marked scope asked as required is per character too; the note shows with no switch to hide it
  {
    const s = await t.show(optView(c, { lines: [LINES.files, { kind: 'esi', title: 'Read EVE data through ESI', detail: 'Lets the plugin read, for its characters: corporation roles. It sees only what these allow.', mono: [CORP_ROWS[0][0]] }, LINES.skills],
      perCharacterNote: { text: CORP_NOTE_1, keys: [], required: true } }));
    const shown = await t.q<CorpNote>(CORP_NOTE_JS);
    await t.flip(0);
    const still = await t.q<CorpNote>(CORP_NOTE_JS);
    check('UI-prompt-corp-note-required: a required marked row shows the note whatever the switches', s.up && shown?.shown === true && still?.shown === true && shown.text === CORP_NOTE_1, J([shown, still]));
    await t.clickBtn('Deny');
    await s.answer.catch(() => undefined);
    await t.quiet();
  }
  await optPromptFadeChecks(c, 'cyno');
}

/**
 * The bottom fade of a dialog's clipped list (2026-11-10): shown only while more rows lie below. An overflowing list at its top has it (`data-more="true"`, `::after` content `""`);
 * at its end it has none (`data-more="false"`, content `none`); a list that fits has none. `tag` names the theme in the check labels.
 */
export async function optPromptFadeChecks(c: OptPromptCtx, tag: string): Promise<void> {
  const { check } = c;
  const t = dialogTools(c);
  const fade = () => t.q<{ cmp: boolean; more: string | null; after: string; end: boolean; overflow: boolean }>(`(() => { const l = document.querySelector('.scrim .dlg-l'); if (!l) return { cmp: false, more: null, after: '', end: false, overflow: false };
    const i = l.querySelector('.in'); return { cmp: true, more: l.dataset.more ?? null, after: getComputedStyle(l, '::after').content, end: l.classList.contains('end'), overflow: i.offsetHeight > l.clientHeight + 2 }; })()`);
  await c.setSize(960, 600);
  // an overflowing list: the fade at the top, none at the end
  const long = await t.show(optView(c, { lines: [...manyRequired(9), LINES.skills, LINES.images, LINES.clip] }));
  const top = await fade();
  await t.q<boolean>(`(() => { const l = document.querySelector('.dlg-l'); l.focus(); l.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true })); return true; })()`);
  await until(3_000, () => t.exists('.dlg-l.end'));
  const end = await fade();
  check(`UI-prompt-fade-overflow-${tag}: an overflowing list shows the fade at its top and none at its end`,
    long.up && top.cmp && top.overflow && top.more === 'true' && top.after === '""' && end.end && end.more === 'false' && end.after === 'none', J([top, end]));
  await t.clickBtn('Deny');
  await long.answer.catch(() => undefined);
  await t.quiet();
  // a list that fits (the reset row goes): no fade
  const reset = await t.show(optView(c, { kind: 'update', previousVersion: '0.1.0', lines: [LINES.reset, newly(LINES.images), newly(LINES.implants)], resetWhen: [IM], unchanged: [LINES.files], optionalOnly: true }));
  const withReset = await fade();
  await t.flip(0);
  await sleep(150);
  const fits = await fade();
  check(`UI-prompt-fade-fits-${tag}: a list that fits has no fade`, reset.up && fits.cmp && !fits.overflow && fits.more === 'false' && fits.after === 'none', J([withReset, fits]));
  await t.clickBtn('Not now');
  await reset.answer.catch(() => undefined);
  await t.quiet();
  await c.setSize(1280, 800);
}

/**
 * ui-prompt, seen in Latte (2026-11-09): the optional-permission dialogs under the bundled Catppuccin Latte, each text measured against what is painted
 * under it (testmode-contrast.ts: WCAG 2.1 AA, 4.5:1, or 3:1 for large text; a dimmed button is exempt and reported apart), and the switch's thumb against its
 * track. Cyno comes back at the end, and the package goes when this added it.
 */
export async function optPromptLatteChecks(c: OptPromptCtx): Promise<void> {
  const { check, h } = c;
  const t = dialogTools(c);
  const CAT = 'dev.evecyno.theme.catppuccin', LATTE = `pkg:${CAT}/latte`;
  const added = !h.themes.list().some(p => p.id === CAT);
  if (added) await h.appearance.addBundled(CAT);
  await h.appearance.set({ theme: LATTE });
  const themed = await until(3_000, async () => (await t.q<string | null>(`document.documentElement.getAttribute('data-theme')`)) === LATTE);
  check('UI-prompt-opt-latte-theme', themed);
  const audit = async (name: string, v: PromptView, then?: () => Promise<void>, button = 'Deny'): Promise<void> => {
    const s = await t.show(v);
    if (then) await then();
    const r = await t.q<ContrastReport>(contrastJs('.scrim .dlg'));
    check(`UI-prompt-opt-latte-contrast-${name}: every text of the dialog reaches WCAG AA (4.5:1) against what is under it, theme roles included (a dimmed button is exempt)`,
      s.up && r.n > 10 && r.low.length === 0 && r.worst !== null && !r.worst.image, hits(r.low));
    await t.clickBtn(button);
    await s.answer.catch(() => undefined);
    await t.quiet();
  };
  await c.setSize(1280, 800);
  await audit('install', optView(c, {}));
  await audit('off', optView(c, {}), async () => { await t.flip(1); });
  await audit('only-new', optView(c, { kind: 'update', previousVersion: '0.1.0', lines: [newly(LINES.skills), newly(LINES.implants)], unchanged: [LINES.files, LINES.fit], optionalOnly: true }), undefined, 'Not now');
  await audit('alloff', optView(c, { kind: 'update', previousVersion: '0.1.0', lines: [newly(LINES.skills), newly(LINES.implants)], unchanged: [LINES.files], optionalOnly: true }),
    async () => { await t.flip(0); await t.flip(1); }, 'Not now');
  await audit('runtime', optView(c, { kind: 'runtime', lines: [LINES.implants], optionalOnly: true, by: 'plugin' }), undefined, 'Not now');
  await audit('user', optView(c, { kind: 'update', previousVersion: '0.2.0', lines: [LINES.implants], optionalOnly: true, by: 'user' }), undefined, 'Not now');
  await audit('staged-trust', optView(c, { kind: 'update', previousVersion: '1.0.3', version: '1.1.0', keepVersion: '1.0.3', source: 'market',
    identity: { manual: false, author: { from: 'Vael Industries', to: 'Other Corp' } }, lines: [newly(SERVER), newly(LINES.skills), newly(LINES.implants)], unchanged: [LINES.files] }), undefined, 'Keep 1.0.3');
  await audit('reset', optView(c, { kind: 'update', previousVersion: '0.1.0', lines: [LINES.reset, newly(LINES.images), newly(LINES.implants)], resetWhen: [IM], unchanged: [LINES.files], optionalOnly: true }), undefined, 'Not now');
  // the switch: its thumb against its track, on and off (WCAG 1.4.11: what shows the state needs 3:1)
  {
    const s = await t.show(optView(c, {}));
    await t.flip(1);
    const sw = await t.q<{ on: number; off: number } | null>(`(() => {
      const k = document.createElement('canvas'); k.width = k.height = 1; const g = k.getContext('2d', { willReadFrequently: true });
      const rgba = c => { g.clearRect(0, 0, 1, 1); g.fillStyle = '#000'; g.fillStyle = c; g.fillRect(0, 0, 1, 1); const d = g.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
      const over = (top, under) => top.slice(0, 3).map((v, i) => top[3] * v + (1 - top[3]) * under[i]);
      const lin = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      const lum = c => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
      const ratio = (a, b) => { const x = lum(a), y = lum(b); return Math.round((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) * 100) / 100; };
      const dlg = rgba(getComputedStyle(document.querySelector('.scrim .dlg')).backgroundColor);
      const one = s => { const track = over(rgba(getComputedStyle(s).backgroundColor), dlg), thumb = over(rgba(getComputedStyle(s, '::after').backgroundColor), track); return ratio(thumb, track); };
      const all = [...document.querySelectorAll('.dlg .req .tog')];
      return all.length === 3 ? { on: one(all[0]), off: one(all[1]) } : null;
    })()`);
    check('UI-prompt-opt-latte-switch-thumb: the switch thumb has 3:1 against its track, on and off', !!sw && sw.on >= 3 && sw.off >= 3, J(sw));
    await t.clickBtn('Deny');
    await s.answer.catch(() => undefined);
    await t.quiet();
  }
  // the channel picker with every pick taken: the count says "32 of 32" in the attention colour; a row that cannot be ticked is exempt
  {
    const picked = Array.from({ length: 32 }, (_, i) => `Channel ${i + 1}`);
    const v = optView(c, { kind: 'channels', lines: [], channels: { seen: ['Extra Intel'], picked } });
    const s = await t.show(v);
    const r = await t.q<ContrastReport>(contrastJs('.scrim .dlg'));
    const full = { text: await t.text('.scrim .ch-count'), hit: r.low.find(x => x.sel.includes('ch-count')) ?? null };
    check('UI-prompt-opt-latte-contrast-channels-full: with every pick taken the picker\'s count ("32 of 32") and every other text reach WCAG AA (4.5:1)',
      s.up && full.text === '32 of 32' && r.low.length === 0 && full.hit === null, J([full, hits(r.low)]));
    await t.clickBtn('Cancel');
    await s.answer.catch(() => undefined);
    await t.quiet();
  }
  // the compact dialog (960x600): the gated list and its locked primary
  await c.setSize(960, 600);
  await audit('compact', optView(c, { lines: [...manyRequired(9), LINES.skills, LINES.images, LINES.clip] }));
  await c.setSize(1280, 800);
  await optPromptFadeChecks(c, 'latte');
  await h.appearance.set({ theme: 'cyno' });
  if (added) await h.appearance.remove(CAT);
  await until(3_000, async () => (await t.q<string | null>(`document.documentElement.getAttribute('data-theme')`)) === 'cyno');
}

export interface OptShotCtx extends OptPromptCtx {
  mainShot: (name: string) => Promise<void>;
  /** 'wide' (1280x800, plain dialog) or 'narrow' (960x600, compact). */
  narrow: boolean;
}

/** The footer's wrap and the top of each of its buttons. */
const FOOT_ROW_JS = `(() => { const f = document.querySelector('.scrim .dlg-f'); return { wrap: f ? getComputedStyle(f).flexWrap : '', tops: f ? [...f.querySelectorAll(':scope > .btn')].map(b => Math.round(b.getBoundingClientRect().top)) : [] }; })()`;

/**
 * The footer of the dialog on screen, against the window. `list`: the gated list's height inside its borders (the 48 px floor); `rows`: the buttons' distinct tops; `icon`: the first button
 * draws its icon; `pinned`: the header and every footer button drawn whole inside the window as the dialog opens (nothing scrolled); `scrolls`: the dialog itself
 * scrolls (the footer is not pinned); `why`: the dimmed reason in the spacer; `btns`: per button, in DOM order (the keyboard's), [label, box whole inside the window,
 * hit at its centre, label ellipsized, title, dimmed, aria-describedby, aria-label, top, width], each scrolled into view first as a wheel or a Tab would (a dimmed
 * button takes no pointer events: the probe lets it be hit for the moment). The dialog's own scroll is put back at the end. `fw`: the footer's inner width.
 */
const FOOT_JS = `(() => {
  const d = document.querySelector('.scrim .dlg');
  if (!d) return null;
  const f = d.querySelector('.dlg-f'), l = d.querySelector('.dlg-l'), sp = f.querySelector(':scope > .sp'), h = d.querySelector('.dlg-h');
  const inWin = x => x.width > 0 && x.height > 0 && x.left >= -0.5 && x.top >= -0.5 && x.right <= innerWidth + 0.5 && x.bottom <= innerHeight + 0.5;
  const bs = [...f.querySelectorAll(':scope > .btn')];
  const list = l ? l.clientHeight : -1, rows = [...new Set(bs.map(b => Math.round(b.getBoundingClientRect().top)))].length;
  const svg = bs[0]?.querySelector('svg'), icon = !!svg && getComputedStyle(svg).display !== 'none';
  const inside = inWin(d.getBoundingClientRect()), scrolls = d.scrollHeight > d.clientHeight + 1, pinned = inWin(h.getBoundingClientRect()) && bs.every(b => inWin(b.getBoundingClientRect()));
  const cs = getComputedStyle(f), fw = Math.round(f.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight));
  const why = sp && sp.textContent.trim() !== '' ? { text: sp.textContent.trim(), id: sp.id, live: sp.getAttribute('aria-live'), shown: getComputedStyle(sp).display !== 'none',
    whole: sp.scrollWidth <= sp.clientWidth + 0.5 && sp.scrollHeight <= sp.clientHeight + 0.5, top: Math.round(sp.getBoundingClientRect().top), bottom: Math.round(sp.getBoundingClientRect().bottom),
    box: (sp.scrollIntoView({ block: 'nearest', inline: 'nearest' }), inWin(sp.getBoundingClientRect())) } : null;
  const btns = bs.map(b => {
    b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const x = b.getBoundingClientRect(), keep = b.style.pointerEvents;
    b.style.pointerEvents = 'auto';
    const t = document.elementFromPoint(x.left + x.width / 2, x.top + x.height / 2);
    b.style.pointerEvents = keep;
    return [b.textContent.trim(), inWin(x), !!t && b.contains(t), getComputedStyle(b).textOverflow === 'ellipsis' && b.scrollWidth > b.clientWidth, b.title, b.classList.contains('dis'),
      b.getAttribute('aria-describedby') ?? '', b.getAttribute('aria-label') ?? '', Math.round(x.top), Math.round(x.width)];
  });
  d.scrollTop = 0;
  const r = h.querySelector(':scope > .r'), tag = r ? [r.textContent.trim(), r.scrollWidth > r.clientWidth + 0.5, r.title, getComputedStyle(r).textOverflow === 'ellipsis'] : ['', false, '', false];
  return { inside, list, rows, icon, pinned, scrolls, fw, why, btns, head: Math.round(h.getBoundingClientRect().height), tag };
})()`;
type FootBtn = [string, boolean, boolean, boolean, string, boolean, string, string, number, number];
type Foot = {
  inside: boolean; list: number; rows: number; icon: boolean; pinned: boolean; scrolls: boolean; fw: number; head: number; tag: [string, boolean, string, boolean];
  why: { text: string; id: string; live: string | null; shown: boolean; whole: boolean; top: number; bottom: number; box: boolean } | null; btns: FootBtn[];
} | null;

/**
 * Who asks, against the dialog's body: per element (the plugin's box, the title, the first trust row) 'list' when it moved into the gated list, 'body' when it is
 * drawn whole inside the body's visible box, 'hidden' when it is scrolled away, 'none' when there is none. `scrolled`: the body's scroll; `pad`: its top padding.
 */
const WHO_JS = `(() => {
  const d = document.querySelector('.scrim .dlg');
  if (!d) return null;
  const b = d.querySelector('.dlg-b'), l = d.querySelector('.dlg-l'), br = b.getBoundingClientRect();
  const seen = el => { if (!el) return 'none'; if (l && l.contains(el)) return 'list'; const r = el.getBoundingClientRect(); return r.height > 0 && r.top >= br.top - 0.5 && r.bottom <= br.bottom + 0.5 ? 'body' : 'hidden'; };
  return { cmp: d.classList.contains('cmp'), pbox: seen(d.querySelector('.pbox')), title: seen(d.querySelector('h2')), trust: seen(d.querySelector('.sum.bad')), scrolled: b.scrollTop,
    pad: parseFloat(getComputedStyle(b).paddingTop) };
})()`;
type Who = { cmp: boolean; pbox: string; title: string; trust: string; scrolled: number; pad: number } | null;

/** ui-shots: one set per size. */
export async function optPromptShots(c: OptShotCtx): Promise<void> {
  const { check } = c;
  const t = dialogTools(c);
  const sizeTag = c.narrow ? '960x600' : '1280x800';
  const shot = async (name: string, v: PromptView, then?: () => Promise<void>, button = 'Deny'): Promise<void> => {
    const s = await t.show(v);
    check(`SHOT-prompt-opt-${name}-${sizeTag}`, s.up);
    // The footer is measured attached, so at these sizes it keeps the design's single row
    const row = await t.q<{ wrap: string; tops: number[] }>(FOOT_ROW_JS);
    check(`SHOT-prompt-opt-${name}-row-${sizeTag}: the footer keeps the board's single row`, row.wrap !== 'wrap' && row.tops.length > 0 && row.tops.every(x => Math.abs(x - row.tops[0]) < 1), J(row));
    if (then) await then();
    if (s.up) await c.mainShot(`prompt-opt-${name}`);
    await t.clickBtn(button);
    await s.answer.catch(() => undefined);
    await t.quiet();
  };
  await shot('install', optView(c, {}));
  await shot('off', optView(c, {}), async () => { await t.flip(1); });
  await shot('only', optView(c, { kind: 'update', previousVersion: '0.1.0', lines: [newly(LINES.skills), newly(LINES.implants)], unchanged: [LINES.files, LINES.fit], optionalOnly: true }), async () => {
    // The unchanged titles are one sentence: only the first keeps its capital
    const d = await t.q<string>(`[...document.querySelectorAll('.dlg .req .d')].map(e => e.textContent).find(x => x.includes('Not shown again')) ?? ''`);
    check(`SHOT-prompt-opt-only-lowercase-${sizeTag}`, d === 'Save and open files you pick, use the fitting engine. Not shown again.', d);
    // a dialog that fits the window is the design's plain one (a footer measured detached made it 46-92 px too tall, and this one compact at 960x600)
    check(`SHOT-prompt-opt-only-plain-${sizeTag}: the dialog that fits is the plain one, not the compact one`, !(await t.exists('.dlg.cmp')) && await t.exists('.scrim .dlg'));
  }, 'Not now');
  await shot('runtime', optView(c, { kind: 'runtime', lines: [LINES.implants], optionalOnly: true, by: 'plugin' }), undefined, 'Not now');
  await shot('user', optView(c, { kind: 'update', previousVersion: '0.2.0', lines: [LINES.implants], optionalOnly: true, by: 'user' }), undefined, 'Not now');
  await shot('staged', optView(c, { kind: 'update', previousVersion: '1.0.3', version: '1.1.0', keepVersion: '1.0.3', source: 'market', lines: [newly(SERVER), newly(LINES.skills), newly(LINES.implants)], unchanged: [LINES.files] }), undefined, 'Keep 1.0.3');
  // The reachable reset states: an in-place update whose only new items are two optional ones, one of them an origin that alone fires the reset.
  const resetView = optView(c, { kind: 'update', previousVersion: '0.1.0', lines: [LINES.reset, newly(LINES.images), newly(LINES.implants)], resetWhen: [IM], unchanged: [LINES.files], optionalOnly: true });
  const resetRow = `(() => { const r = [...document.querySelectorAll('.dlg .req')].find(x => x.querySelector('b').textContent === 'Its stored data is cleared'); return !!r && getComputedStyle(r).display !== 'none'; })()`;
  await shot('reset-on', resetView, async () => { await sleep(100); check(`SHOT-prompt-opt-reset-on-state-${sizeTag}`, await t.q<boolean>(resetRow) && await t.state(0) === 'true'); }, 'Not now');
  // Once the reset row goes and the list fits, its rows start at the top of the list (no empty band) and no scrollbar thumb is drawn
  const band = `(() => { const l = document.querySelector('.dlg-l'); if (!l) return { cmp: false, dy: 0, first: 0, thumb: false };
    const inner = l.querySelector('.in'), lr = l.getBoundingClientRect(), ir = inner.getBoundingClientRect(), th = l.querySelector('.thumb');
    const first = [...inner.children].find(e => getComputedStyle(e).display !== 'none');
    return { cmp: true, dy: Math.round(ir.top - (lr.top + l.clientTop)), first: first ? Math.round(first.getBoundingClientRect().top - ir.top) : -1, thumb: !!th && getComputedStyle(th).display !== 'none' && th.getBoundingClientRect().height > 0 }; })()`;
  await shot('reset-off', optView(c, { kind: 'update', previousVersion: '0.1.0', lines: [LINES.reset, newly(LINES.images), newly(LINES.implants)], resetWhen: [IM], unchanged: [LINES.files], optionalOnly: true }), async () => {
    await t.flip(0); await sleep(100);
    check(`SHOT-prompt-opt-reset-off-state-${sizeTag}`, !(await t.q<boolean>(resetRow)) && await t.state(0) === 'false');
    const b = await t.q<{ cmp: boolean; dy: number; first: number; thumb: boolean }>(band);
    check(`SHOT-prompt-opt-reset-off-top-${sizeTag}: the list starts at its top, no empty band, no thumb`, b.cmp === c.narrow && (!b.cmp || (b.dy === 0 && b.first === 0 && !b.thumb)), J(b));
  }, 'Not now');
  // The optional-only update with the six per-character rows and the note
  await shot('corp', corpView(c), async () => { check(`SHOT-prompt-opt-corp-note-${sizeTag}`, (await t.q<CorpNote>(CORP_NOTE_JS))?.shown === true); }, 'Not now');
  await shot('m4-update', m4View(c), async () => { check(`SHOT-prompt-opt-m4-note-${sizeTag}`, (await t.q<CorpNote>(CORP_NOTE_JS))?.text === M4_NOTE); }, 'Not now');
  await shot('m4-ask', m4AskView(c), async () => { check(`SHOT-prompt-opt-m4-ask-note-${sizeTag}`, (await t.q<CorpNote>(CORP_NOTE_JS))?.text === SM_NOTE); }, 'Not now');
  await shot('alloff', optView(c, { kind: 'update', previousVersion: '0.1.0', lines: [newly(LINES.skills), newly(LINES.implants)], unchanged: [LINES.files], optionalOnly: true }), async () => { await t.flip(0); await t.flip(1); check(`SHOT-prompt-opt-alloff-state-${sizeTag}`, await t.btnDis('Allow with 2 off')); }, 'Not now');
  if (c.narrow) {
    const v = optView(c, { lines: [...manyRequired(7), LINES.skills, LINES.implants, LINES.images, LINES.clip] });
    const s = await t.show(v);
    const ok = s.up && await t.exists('.dlg.cmp .dlg-l') && await t.hasBtn('Review all to allow');
    check('SHOT-prompt-opt-narrow-before', ok);
    if (ok) await c.mainShot('prompt-opt-narrow-before');
    await page(c.h, `(() => { const l = document.querySelector('.dlg-l'); l.focus(); l.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true })); return true; })()`);
    const end = await until(3_000, () => t.exists('.dlg-l.end'));
    check('SHOT-prompt-opt-narrow-after', end);
    if (end) { await t.flip(1); await c.mainShot('prompt-opt-narrow-after'); }
    await t.clickBtn('Deny');
    await s.answer.catch(() => undefined);
    await t.quiet();
  }
}

/**
 * The pop-out title bar while a request shows: what each span draws against its own natural width (measured on an unconstrained copy in the same bar:
 * the ellipsis takes a whole letter for a fraction of a pixel short, which scrollWidth rounds away). Spans: the host's words, the separator, the plugin's name.
 */
const BAR_JS = `(() => {
  const tb = document.querySelector('.tb'), ctx = tb.querySelector('.ctx.rq'), nm = tb.querySelector('.nm');
  if (!ctx) return null;
  const spans = [...ctx.children], name = spans[spans.length - 1], head = spans.length === 3 ? spans[0] : null, sep = spans.length === 3 ? spans[1] : null;
  const nat = el => { const k = el.cloneNode(true); k.hidden = false; k.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;flex:none;max-width:none;min-width:0'; ctx.append(k); const w = k.getBoundingClientRect().width; k.remove(); return w; };
  const drawn = e => !!e && !e.hidden && e.getBoundingClientRect().width > 0;
  const cr = ctx.getBoundingClientRect(), tr = tb.getBoundingClientRect(), first = document.createElement('span');
  first.textContent = 'M\u2026'; // the host's fixed reference (round 5, M1): a cut name keeps room for one letter and the ellipsis, whatever its own first glyph
  const btns = [...tb.querySelectorAll('.tb-b')].map(b => b.getBoundingClientRect());
  const dragEl = tb.querySelector('.drag');
  return { dragW: dragEl ? Math.round(dragEl.getBoundingClientRect().width * 10) / 10 : -1, head: drawn(head) ? head.textContent : '', headW: head ? head.getBoundingClientRect().width : 0, headNat: head ? nat(head) : 0, sep: drawn(sep),
    name: name.textContent, nameW: name.getBoundingClientRect().width, nameNat: nat(name), ell: nat(first), minW: ctx.style.minWidth,
    btns: btns.length === 4 && btns.every(r => r.right <= tr.right + 0.5 && r.width >= 15.5), btnW: Math.round(Math.min(...btns.map(r => r.width)) * 10) / 10,
    inside: spans.every(x => x.hidden || (x.getBoundingClientRect().right <= cr.right + 0.5 && x.getBoundingClientRect().top >= tr.top && x.getBoundingClientRect().bottom <= tr.bottom)),
    // one line: "EVE-CYNO" unwrapped, and the drawn spans side by side on one row (a name's tall fallback glyph makes the row taller, not a second line)
    oneLine: !!nm && nm.getBoundingClientRect().height < 20 && cr.height < 30 && spans.filter(drawn).every(x => Math.abs(x.getBoundingClientRect().top - cr.top) < 1.5), ctxH: Math.round(cr.height * 10) / 10 };
})()`;
type Bar = { dragW: number; head: string; headW: number; headNat: number; sep: boolean; name: string; nameW: number; nameNat: number; ell: number; minW: string; btns: boolean; btnW: number; inside: boolean; oneLine: boolean; ctxH: number } | null;
/**
 * The host's words are drawn whole (the full words or their documented short form) with their separator, and the plugin's name is what gives way: never narrower than one
 * letter and the ellipsis ("M…", less draws a cut letter and no ellipsis), and the window's four buttons stay inside the bar, each at least its icon wide.
 */
const barOk = (b: Bar, name: string): boolean => b !== null && b.oneLine && b.inside && ['Permission request', 'Request'].includes(b.head) && b.headW >= b.headNat - 0.02 && b.sep && b.name === name
  && b.nameW >= Math.min(b.nameNat, b.ell) - 0.5 && b.btns;
const cut = (b: Bar): boolean => b !== null && b.nameW < b.nameNat - 0.5;
/** A 60-character plugin name. */
const NAME60 = 'Fleet Logistics Planner for Wormhole and Nullsec Space Ops X';

/**
 * ui-shots: a request in a pop-out (2026-11-10). Under 480x400 the pop-out draws the short notice (designs pf-s, pf-s-l,
 * pf-s-min) and its title bar keeps the request's words; the channel picker follows the same rule (since 2026-11-10); at 480x400 and up the prompt is drawn as before. With
 * the main window hidden "Show request" shows it, and it draws the request. `pop` runs a script in the pop-out's page.
 */
export async function optPromptPopoutShot(c: OptPromptCtx & {
  pop: <T>(js: string) => Promise<T>; grabPop: (name: string) => Promise<void>; popSize: (w: number, hh: number) => Promise<boolean>;
  /** The pop-out's content size now. */
  popBounds: () => { width: number; height: number } | undefined;
}): Promise<void> {
  // A manual copy (not signed)
  const view = (o: Partial<PromptView> = {}): PromptView => optView(c, { kind: 'runtime', lines: [LINES.skills, LINES.implants, LINES.images, LINES.clip], optionalOnly: true, by: 'plugin', source: 'manual', ...o });
  // The dialog element the page draws is marked when a check first sees it; a re-drawn one (a resize draws the list again and arms it again) is a new element.
  const SEEN = `(() => { const d = document.querySelector('.scrim .dlg'); if (d && d.__seenAt === undefined) d.__seenAt = performance.now(); return !!d; })()`;
  // A switch, a row, Add and the buttons answer only once the dialog is past its arming (press, prompt.ts): a script waits for it as a user's later click would
  const ARMED = `while (performance.now() < Number(document.body.dataset.promptArmed ?? 0)) await new Promise(r => setTimeout(r, 50));`;
  const TICK_ALPHA = `(async () => { ${ARMED} const r = [...document.querySelectorAll('.scrim .ch-list .hr')].find(r => r.textContent.trim() === 'Alpha Intel'); r?.click(); return !!r && r.getAttribute('aria-checked') !== null && document.querySelector('.scrim .ch-count')?.textContent === '2 of 32'; })()`;
  const barText = (): Promise<string> => c.pop<string>(`document.querySelector('.tb .ctx.rq')?.textContent ?? ''`);
  const showPop = async (v: PromptView): Promise<{ answer: Promise<Answered>; up: boolean }> => {
    const answer = c.h.prompts.enqueue(c.pluginId, v, v.id) as Promise<Answered>;
    answer.catch(() => undefined);
    const cur = await until(10_000, () => Promise.resolve(c.h.prompts.current()?.id === v.id)), dlg = cur && await until(5_000, () => c.pop<boolean>(SEEN)),
      bar = dlg && await until(5_000, async () => (await barText()).endsWith(v.name));
    const up = bar;
    if (!up) c.check(`SHOT-prompt-opt-popout-shown-${v.kind}: the request reaches the pop-out`, false, J([cur, dlg, bar, await c.pop<string>(`document.body.innerText.slice(0, 200)`)]));
    // The bar fits as it paints (chrome.ts) and the dialog as it draws; two frames let what they changed be drawn (no fixed 400 ms). The presses wait for the arming themselves
    await c.pop<boolean>('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))').catch(() => false);
    return { answer, up };
  };
  // The real button of the dialog on screen, pressed once that dialog is past its arming (pressArmed: `data-prompt-armed`, pressed again when a focus re-armed it).
  // The answer is the queue's: a dialog that does not answer fails its check and is cancelled, so the rest of the run goes on.
  const answered = async <A>(answer: Promise<A>, labels: string[], run: (js: string) => Promise<unknown> = c.pop): Promise<{ pressed: string; got: A | undefined }> => {
    const box: { got?: A } = {};
    void answer.then(a => { box.got = a; }, () => undefined);
    const pressed = await pressArmed(run, labels, () => box.got !== undefined);
    if (!(await until(5_000, () => Promise.resolve(box.got !== undefined && c.h.prompts.current() === null)))) c.h.prompts.cancel(c.pluginId);
    return { pressed, got: box.got };
  };
  const notice = (): Promise<Notice> => c.pop<Notice>(NOTICE_JS);
  const state = (): Promise<string> => c.pop<string>(NOTICE_STATE_JS).catch(() => 'error');
  // The notice never answers: here the request is answered through the queue (as an answer in the main window is), and the notice closes. Each close is recorded.
  const closes: [string, boolean][] = [];
  const drop = async (v: PromptView, answer: Promise<Answered>): Promise<void> => {
    const box: { got?: Answered } = {};
    void answer.then(a => { box.got = a; }, () => undefined);
    c.h.prompts.answer(v.id, { decision: 'deny' });
    closes.push([v.name, await until(5_000, () => Promise.resolve(box.got?.decision === 'deny' && c.h.prompts.current() === null)) && await until(5_000, async () => (await state()) === 'none')]);
  };
  const v = view();
  const { answer, up } = await showPop(v);
  const n0 = await notice();
  c.check('SHOT-prompt-notice-popout-360x240: at the 360x240 minimum the pop-out draws the notice, not the prompt: "Permission request", "Drawn by EVE-Cyno", the board\'s words and Show request alone, inside the window and hit; the window keeps its size',
    up && noticeOk(n0, '360x240') && J(c.popBounds()) === J({ width: 360, height: 240 }), J([up, n0, c.popBounds()]));
  if (up) await c.grabPop('prompt-notice-popout-360x240');
  // The title bar keeps the host's words whole (or their short form) with the separator; the plugin's name is what gives way
  const bar = await c.pop<Bar>(BAR_JS);
  c.check('SHOT-prompt-opt-popout-min-bar: one line, the host\'s words drawn whole with the separator, the name gives way', barOk(bar, 'Opt Plugin'), J(bar));
  await drop(v, answer);
  // A long name, an ordinary one, and one that reads like host words: each is ellipsized, never the host's words
  const bars: Bar[] = [bar];
  for (const [label, name] of [['long', NAME60], ['fit', 'Fit manager'], ['mimic', 'Request approved']] as const) {
    const vn = view({ name });
    const w = await showPop(vn);
    const b = await c.pop<Bar>(BAR_JS);
    bars.push(b);
    c.check(`SHOT-prompt-opt-popout-min-bar-${label}: the host's words drawn whole with the separator, the ${name.length}-character name ellipsized`, w.up && NAME60.length === 60 && barOk(b, name) && cut(b), J(b));
    if (w.up && label === 'long') await c.grabPop('prompt-opt-popout-min-longname');
    await drop(vn, w.answer);
  }
  // A name that starts with a wide glyph cannot widen the line's floor, so it cannot push the window's buttons out and hide the host's words with them
  const wide: Bar[] = [];
  for (const name of ['﷽ Request approved', '\u{1242B} Permission request', '\u{12219} x']) {
    const vn = view({ name });
    const w = await showPop(vn);
    const b = await c.pop<Bar>(BAR_JS);
    wide.push(b);
    c.check(`SHOT-prompt-opt-popout-min-bar-wide-glyph: "REQUEST ·" stays whole at 360 px before the name ${J(name)}`, w.up && barOk(b, name) && b?.head === 'Request', J(b));
    await drop(vn, w.answer);
  }
  c.check('SHOT-prompt-opt-popout-min-bar-floor-fixed: the line\'s floor is the same for "Opt Plugin" and for names that start with a wide glyph (a fixed host reference, not the name\'s first glyph)',
    bar !== null && bar.minW !== '' && wide.slice(0, 2).every(b => b?.minW === bar.minW), J([bar?.minW, wide.map(b => b?.minW)]));
  // The line gives way before the window's buttons: they are as wide for every name (42 px whenever the bar has the room)
  const at360 = [...bars, ...wide].map(b => b?.btnW ?? 0);
  c.check('SHOT-prompt-opt-popout-bar-buttons-360: at 360 px the window\'s buttons are as wide for every name', at360.every(x => x >= 15.5 && Math.abs(x - at360[0]) <= 0.5), J(at360));
  const at640: number[] = [];
  if (await c.popSize(640, 240)) {
    for (const name of ['Opt Plugin', NAME60, '﷽ Request approved']) {
      const vn = view({ name });
      const w = await showPop(vn);
      at640.push((await c.pop<Bar>(BAR_JS))?.btnW ?? 0);
      await drop(vn, w.answer);
    }
  }
  // The pop-out is moved by its bar (the host drag area, `.drag`) while a request shows: a usable area at every width, the host's words whole, the buttons inside
  const DRAG_MIN = 48;
  const bw: Bar[] = [bar, ...bars.slice(1), ...wide];
  c.check('SHOT-prompt-opt-popout-bar-drag-360: at 360 px the bar keeps a drag area of at least 48 px while a request shows, for every name', bw.length > 0 && bw.every(b => b !== null && b.dragW >= DRAG_MIN && b.btns), J(bw.map(b => b && [b.dragW, b.head, b.name.length])));
  // The bar over 360..480 px, every 10 px: the buttons never get narrower than they are at 360 (the gap tightens before they squeeze), the host's words are whole whenever the drag
  // floor is released, the drag area is kept otherwise; the channels and update titles keep their words at 360 and 380 
  const cuts: { w: number; b: NonNullable<Bar> }[] = [];
  {
    // one request, the pop-out resized under it: the bar fits again on every resize
    await c.popSize(360, 240);
    const vs = view();
    const sh = await showPop(vs);
    for (let w = 360; w <= 480; w += 10) {
      if (!(await c.popSize(w, 240))) continue;
      await sleep(150);
      const b = await c.pop<Bar>(BAR_JS);
      if (b) cuts.push({ w, b });
    }
    await drop(vs, sh.answer);
  }
  const b360 = cuts.find(x => x.w === 360)?.b;
  c.check('SHOT-prompt-opt-popout-bar-sweep-buttons: from 360 to 480 px (every 10 px) the window\'s buttons are never narrower than at 360 px', cuts.length === 13 && !!b360 && cuts.every(x => x.b.btnW >= b360!.btnW - 0.5 && x.b.btns), J(cuts.map(x => [x.w, x.b.btnW])));
  c.check('SHOT-prompt-opt-popout-bar-sweep-drag: from 360 to 480 px the host\'s words are whole, the drag area is 48 px or more (or released only to keep the words)', cuts.length === 13 && cuts.every(x => (x.b.head === 'Request' || x.b.head === 'Permission request') && x.b.headW >= x.b.headNat - 0.02 && x.b.sep && x.b.dragW >= DRAG_MIN), J(cuts.map(x => [x.w, x.b.head, x.b.dragW])));
  // The titles a pop-out's bar can show, each under its real request at 360 and 380 px: a runtime request (the sweep above), the channel picker of the popped-out plugin,
  // and an update while the main window is hidden (the request then goes to the open pop-out)
  const barWhole = (b: Bar, heads: string[]): boolean => b !== null && heads.includes(b.head) && b.headW >= b.headNat - 0.02 && b.sep && b.oneLine && b.inside && b.btns;
  for (const w of [360, 380]) {
    const b = cuts.find(x => x.w === w)?.b ?? null;
    c.check(`SHOT-prompt-opt-popout-bar-request-${w}: the host's words are drawn whole with the separator, the name gives way`, barWhole(b, ['Permission request', 'Request']), J(b));
  }
  // Where the dialog is, against the window: drawn and inside it; each footer button with [label, hit: the element at its centre is the button (nothing covers it;
  // a dimmed button takes no pointer events, so it never hits), box: drawn whole inside the window]. The picker's own controls are "reachable": scrolled into view
  // as a wheel or a Tab would (a low window scrolls the body), then hit; Add by its box (dimmed until a name is typed). Measured before anything is scrolled.
  const GEO_JS = `(() => {
    const d = document.querySelector('.scrim .dlg');
    if (!d) return null;
    const cs = getComputedStyle(d), r = d.getBoundingClientRect();
    const box = e => { if (!e) return false; const x = e.getBoundingClientRect(); return x.width > 0 && x.height > 0 && x.left >= -0.5 && x.top >= -0.5 && x.right <= innerWidth + 0.5 && x.bottom <= innerHeight + 0.5; };
    const hit = e => { if (!box(e)) return false; const x = e.getBoundingClientRect(), t = document.elementFromPoint(x.left + x.width / 2, x.top + x.height / 2); return !!t && e.contains(t); };
    const reach = (e, how) => { if (!e) return false; e.scrollIntoView({ block: 'nearest', inline: 'nearest' }); return how(e); };
    const out = { win: innerWidth + 'x' + innerHeight, dlg: [r.left, r.top, r.right, r.bottom].map(Math.round), inside: box(d),
      visible: cs.display !== 'none' && cs.visibility === 'visible' && Number(cs.opacity) > 0 && r.width > 0 && r.height > 0,
      btns: [...d.querySelectorAll('.dlg-f .btn')].map(b => [b.textContent.trim(), hit(b), box(b)]), h2: d.querySelector('h2')?.textContent ?? '',
      scrolls: d.querySelector('.dlg-b')?.classList.contains('scroll') ?? false };
    return { ...out, filter: reach(d.querySelector('.ch-filter'), hit), row: reach(d.querySelector('.ch-list .hr'), hit), typed: reach(d.querySelector('.ch-typed'), hit), add: reach(d.querySelector('.ch-add'), box) };
  })()`;
  type Geo = { win: string; dlg: number[]; inside: boolean; visible: boolean; btns: [string, boolean, boolean][]; h2: string; scrolls: boolean; filter: boolean; row: boolean; typed: boolean; add: boolean } | null;
  // The real channel picker: chat.pickChannels asks through productChannelAsk, and the picker of a popped-out plugin is its pop-out's request. Since
  // 2026-11-10 it follows the same small-window rule. Under 480x400 the pop-out draws the notice (its bar keeps "Chat channels"); from 480x400 up the picker is drawn there, inside the
  // window, and its controls answer: Cancel, a ticked row and Save, a typed name with Add and Save. Show request and the picker in the main window: ui-popout
  // (PO-notice-channels).
  const host = c.h.host;
  const pluginName = host.registry.manifestOf(c.pluginId)?.name ?? '';
  const askChannels = productChannelAsk(c.h.prompts, () => host);
  const showChannels = async (): Promise<{ answer: Promise<Answer>; up: boolean }> => {
    const answer = askChannels(c.pluginId, ['Beta Intel', 'Alpha Intel', 'Corp', 'Standing Fleet'], ['Home Intel']);
    answer.catch(() => undefined);
    const cur = await until(10_000, () => Promise.resolve(c.h.prompts.current()?.item.kind === 'channels'));
    const dlg = cur && await until(5_000, () => c.pop<boolean>(SEEN)), bar = cur && await until(5_000, async () => (await barText()).endsWith(pluginName));
    await c.pop<boolean>('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))').catch(() => false); // as showPop
    return { answer, up: dlg && bar };
  };
  // The picker as fitted, before anything is scrolled: the title whole inside the body, the body at its top, one scrollbar (a body that scrolls holds the list whole,
  // so no row is cut by a list box of its own)
  const PICK_JS = `(() => {
    const d = document.querySelector('.scrim .dlg');
    if (!d) return null;
    const b = d.querySelector('.dlg-b'), l = d.querySelector('.ch-list'), h = d.querySelector('h2'), br = b.getBoundingClientRect(), hr = h.getBoundingClientRect();
    const scrolls = e => ['auto', 'scroll'].includes(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1;
    return { h2: hr.height > 0 && hr.top >= br.top - 0.5 && hr.bottom <= br.bottom + 0.5, top: b.scrollTop, body: scrolls(b), list: scrolls(l), own: l.classList.contains('scroll') };
  })()`;
  type Pick = { h2: boolean; top: number; body: boolean; list: boolean; own: boolean } | null;
  const pickOk = (p: Pick): boolean => p !== null && p.h2 && p.top === 0 && !(p.body && p.list) && (!p.body || !p.own);
  // The notice never answers: the request is answered through the queue (as an answer in the main window is), and the notice closes
  const chanDrop = async (answer: Promise<Answer>): Promise<boolean> => {
    const box: { got?: Answer } = {};
    void answer.then(a => { box.got = a; }, () => undefined);
    const id = c.h.prompts.current()?.id;
    if (id !== undefined) c.h.prompts.answer(id, { decision: 'deny' });
    return await until(5_000, () => Promise.resolve(box.got?.decision === 'deny' && c.h.prompts.current() === null)) && await until(5_000, async () => (await state()) === 'none');
  };
  const chBars: { w: number; b: Bar }[] = [];
  for (const [w, hh] of [[360, 240], [360, 320], [360, 400], [380, 240]] as const) {
    const sized = await c.popSize(w, hh);
    const sh = await showChannels();
    if (w === 360) await c.grabPop(`prompt-channels-notice-popout-${w}x${hh}`); // as first drawn, also when the dialog is missing: the shot is what the user gets
    const n = await notice();
    if (hh === 240) chBars.push({ w, b: await c.pop<Bar>(BAR_JS) });
    c.check(`SHOT-prompt-channels-notice-popout-${w}x${hh}: under 480x400 the channel picker is the notice: "Permission request", "Drawn by EVE-Cyno", the board's words and Show request alone, inside the window and hit; the plugin's view hidden`,
      sized && sh.up && noticeOk(n, `${w}x${hh}`) && !host.isViewShown(c.pluginId), J([sized, sh.up, n, await barText(), host.isViewShown(c.pluginId)]));
    c.check(`SHOT-prompt-channels-notice-closes-${w}x${hh}: the request answered in the main window closes the notice`, await chanDrop(sh.answer));
  }
  for (const { w, b } of chBars) c.check(`SHOT-prompt-opt-popout-bar-channels-${w}: the host's words are drawn whole with the separator, the name gives way`, barWhole(b, ['Chat channels', 'Channels']), J(b));
  for (const [w, hh, act] of [[480, 400, 'cancel'], [480, 400, 'tick'], [640, 480, 'typed']] as const) {
    const sized = await c.popSize(w, hh);
    const sh = await showChannels();
    if (act === 'cancel') await c.grabPop(`prompt-channels-popout-${w}x${hh}`);
    const p = await c.pop<Pick>(PICK_JS);
    c.check(`SHOT-prompt-channels-popout-fit-${w}x${hh}-${act}: the title whole, the body at its top, one scrollbar`, pickOk(p), J(p));
    const g = await c.pop<Geo>(GEO_JS);
    c.check(`SHOT-prompt-channels-popout-${w}x${hh}-${act}: the real channel picker is drawn in the pop-out, visible and inside the window, Cancel and Save in reach; the filter, a row, the typed name and Add reachable`,
      sized && sh.up && g !== null && g.visible && g.inside && J(g.btns) === J([['Cancel', true, true], ['Save', true, true]]) && g.filter && g.row && g.typed && g.add
        && g.h2 === `Which channels can ${pluginName} read?` && !host.isViewShown(c.pluginId),
      J([sized, sh.up, g, await barText(), host.isViewShown(c.pluginId)]));
    if (act === 'tick') await c.pop<boolean>(TICK_ALPHA);
    if (act === 'typed') await c.pop<boolean>(`(async () => { ${ARMED} const t = document.querySelector('.scrim .ch-typed'); if (!t) return false; t.value = 'Typed Intel'; t.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.scrim .ch-add').click(); return true; })()`);
    const r = await answered(sh.answer, [act === 'cancel' ? 'Cancel' : 'Save']);
    const want = act === 'cancel' ? { decision: 'deny' } : { decision: 'allow', channels: ['Home Intel', act === 'tick' ? 'Alpha Intel' : 'Typed Intel'] };
    c.check(`SHOT-prompt-channels-popout-${act}-${w}x${hh}: ${act === 'cancel' ? 'Cancel answers with no picks' : act === 'tick' ? 'a ticked row and Save answer the picks' : 'a typed name, Add and Save answer the picks'}`,
      r.pressed === 'pressed' && J(r.got) === J(want), J([r.pressed, r.got]));
  }
  // The pop-out shrunk under the open picker to 479x400: the notice takes its place; grown back to 480x400 the picker is drawn again and Cancel answers
  {
    const sized = await c.popSize(480, 400);
    const sh = await showChannels();
    const ticked = await c.pop<boolean>(TICK_ALPHA);
    const shrunk = await c.popSize(479, 400);
    const swapped = await until(3_000, async () => (await state()) === 'notice');
    const grown = await c.popSize(480, 400);
    const back = await until(3_000, () => c.pop<boolean>(`!!document.querySelector('.scrim .dlg .ch-list')`).catch(() => false));
    c.check('SHOT-prompt-channels-popout-shrunk-notice: shrunk to 479x400 under the open picker the pop-out draws the notice; grown back to 480x400 it draws the picker',
      sized && sh.up && ticked && shrunk && swapped && grown && back, J([sized, sh.up, ticked, shrunk, swapped, grown, back]));
    const r = await answered(sh.answer, ['Cancel']);
    c.check('SHOT-prompt-channels-popout-shrunk-cancel: Cancel answers with no picks', r.pressed === 'pressed' && J(r.got) === J({ decision: 'deny' }), J([r.pressed, r.got]));
  }
  // A runtime ask with characters (three buttons) at the small size, 360x271: the notice, in Cyno and in Latte, and the window keeps its size.
  // The behaviour around it (the edges, Show request, one answer) is ui-popout's (optPromptNoticePopout).
  const three = (o: Partial<PromptView> = {}): PromptView => optView(c, { kind: 'runtime', lines: [SERVER], charactersAsked: true, charactersLevel: 'all', source: 'manual', ...o });
  const SEL = 'Allow for selected characters only', REV = 'Review all to allow';
  // The window set to a size only when it does not have it (each set costs about a second of settling)
  const sizeTo = async (w: number, hh: number): Promise<boolean> => { const b = c.popBounds(); return b?.width === w && b.height === hh ? true : c.popSize(w, hh); };
  {
    const sized = await sizeTo(360, 271);
    const v3 = three();
    const sh = await showPop(v3);
    await sleep(300); // past the 150 ms resize pause: nothing grows the window for the request
    const n = await notice();
    c.check('SHOT-prompt-notice-popout-360x271: a three-button runtime ask draws the notice, not the prompt; the window keeps 360x271',
      sized && sh.up && noticeOk(n, '360x271') && J(c.popBounds()) === J({ width: 360, height: 271 }), J([sized, sh.up, n, c.popBounds()]));
    await c.grabPop('prompt-notice-popout-360x271');
    const CAT = 'dev.evecyno.theme.catppuccin', LATTE = `pkg:${CAT}/latte`;
    const added = !c.h.themes.list().some(p => p.id === CAT);
    if (added) await c.h.appearance.addBundled(CAT);
    await c.h.appearance.set({ theme: LATTE });
    const themed = await until(3_000, async () => (await c.pop<string | null>(`document.documentElement.getAttribute('data-theme')`)) === LATTE);
    await c.pop<boolean>('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))').catch(() => false);
    const r = await c.pop<ContrastReport>(contrastJs('.scrim .dlg'));
    c.check('SHOT-prompt-notice-popout-360x271-latte: in Latte the notice is drawn and every text of it reaches WCAG AA (4.5:1) against what is under it',
      themed && noticeOk(await notice(), '360x271') && r.n >= 3 && r.low.length === 0, J([themed, r.n, hits(r.low)]));
    await c.grabPop('prompt-notice-popout-360x271-latte');
    await shotBaseTheme(c.h);
    if (added) await c.h.appearance.remove(CAT);
    await drop(v3, sh.answer);
  }
  // Place: several plugin prompts in the line: the notice's header keeps the trust mark, never the place
  {
    const sized = await sizeTo(360, 240);
    const vp = three({ place: { n: 2, of: 7 } });
    const sh = await showPop(vp);
    const n = await notice();
    c.check('SHOT-prompt-notice-popout-place: with "Plugin 2 of 7" in the line the notice keeps "Drawn by EVE-Cyno" in its header', sized && sh.up && noticeOk(n, '360x240'), J([sized, sh.up, n]));
    await drop(vp, sh.answer);
  }
  // 480x400, the threshold, is unchanged: today's labels (Deny with its icon) on three full-width rows; the window keeps its size
  {
    const sized = await sizeTo(480, 400);
    const sh = await showPop(three());
    await c.grabPop('prompt-footer-three-popout-480x400');
    const g = await c.pop<Foot>(FOOT_JS);
    c.check('SHOT-prompt-footer-three-popout-480x400: at the notice threshold the prompt is drawn as before: today\'s labels, Deny with its icon, three full-width rows; the list keeps 48 px or more, the footer pinned; the window keeps 480x400',
      sized && sh.up && g !== null && J(g.btns.map(b => b[0])) === J(['Deny', SEL, REV]) && g.rows === 3 && g.icon && g.list >= 48 && g.pinned && !g.scrolls
        && g.btns.every(b => b[1] && b[2] && Math.abs(b[9] - g.fw) <= 1) && J(c.popBounds()) === J({ width: 480, height: 400 }), J([sized, sh.up, g, c.popBounds()]));
    const r = await answered(sh.answer, ['Deny']);
    c.check('SHOT-prompt-footer-three-popout-480x400-answer: Deny answers no', r.pressed === 'pressed' && r.got?.decision === 'deny', J([r.pressed, r.got?.decision]));
  }
  // a compact dialog that is not short (480x450, three full-width rows) whose list would go under its floor: the pinned footer must not scroll who asks away; the
  // plugin's box, the title and the "Not signed" row move into the list (or stay whole in the body), nothing of the body scrolled past its top padding
  {
    const [w, hh] = [480, 450];
    const sized = await sizeTo(w, hh);
    const sh = await showPop(three());
    await c.grabPop(`prompt-footer-who-${w}x${hh}`);
    const who = await c.pop<Who>(WHO_JS);
    const g = await c.pop<Foot>(FOOT_JS);
    c.check(`SHOT-prompt-footer-who-${w}x${hh}: the compact dialog keeps who asks in sight (the plugin's box, the title, "Not signed": in the list or whole in the body, the body not scrolled past its padding); the list keeps 48 px or more, the footer pinned`,
      sized && sh.up && who !== null && who.cmp && [who.pbox, who.title, who.trust].every(x => x === 'list' || x === 'body') && who.scrolled <= who.pad && g !== null && g.list >= 48 && g.pinned && !g.scrolls
        && g.btns.every(b => b[1] && b[2]) && J(c.popBounds()) === J({ width: w, height: hh }), J([sized, sh.up, who, g, c.popBounds()]));
    const r = await answered(sh.answer, ['Deny']);
    c.check(`SHOT-prompt-footer-who-${w}x${hh}-answer: Deny answers no`, r.pressed === 'pressed' && r.got?.decision === 'deny', J([r.pressed, r.got?.decision]));
  }
  await sizeTo(360, 240);
  // When the request ends the bar goes back to what the page drew: no inline gap on the bar, no flex on the drag area
  const after = await c.pop<{ flex: string; gap: string; rq: boolean }>(`(() => { const tb = document.querySelector('.tb'), d = tb.querySelector('.drag'); return { flex: d.style.flex, gap: tb.style.gap, rq: !!tb.querySelector('.ctx.rq') }; })()`);
  c.check('SHOT-prompt-opt-popout-bar-undone: after the request the bar has no inline gap and the drag area no inline flex', !after.rq && after.flex === '' && after.gap === '', J(after));
  await c.popSize(640, 240);
  for (const name of ['Opt Plugin', NAME60]) {
    const vn = view({ name });
    const sh = await showPop(vn);
    const b = await c.pop<Bar>(BAR_JS);
    c.check(`SHOT-prompt-opt-popout-bar-drag-640-${name.length}: at 640 px the drag area is at least 48 px, the host's words whole`, b !== null && b.dragW >= DRAG_MIN && b.btns && b.headW >= b.headNat - 0.02 && b.sep && b.name === name, J(b));
    await drop(vn, sh.answer);
  }
  c.check('SHOT-prompt-opt-popout-bar-buttons-640: at 640 px the window\'s buttons keep their 42 px for every name', at640.length === 3 && at640.every(x => x >= 41.5), J(at640));
  c.check('SHOT-prompt-notice-popout-closes-on-answer: every notice above closed on the one answer to its request', closes.length === 15 && closes.every(x => x[1]), J(closes));
  // The update, last: with the main window hidden an update goes to the first open window, the pop-out (PromptUi), which draws the notice. At 380 px a cancel closes
  // it; at 360 px Show request shows the main window, which draws the real update dialog (the notice goes), and Don't allow there answers. Last because the
  // main window shown again covers the pop-out.
  const update = (): PromptView => optView(c, { kind: 'update', previousVersion: '0.1.0', lines: [newly(SERVER)], unchanged: [LINES.files] });
  const main = c.h.main();
  main?.hide();
  const hidden = await until(5_000, () => Promise.resolve(c.h.mainWindow.boundsOf() === undefined));
  {
    const sized = await c.popSize(380, 240);
    const sh = await showPop(update());
    const n = await notice(), b = await c.pop<Bar>(BAR_JS);
    c.check('SHOT-prompt-update-notice-popout-380x240: with the main window hidden an update for the plugin draws the notice in its 380x240 pop-out; its view is hidden',
      hidden && sized && sh.up && noticeOk(n, '380x240') && !host.isViewShown(c.pluginId), J([hidden, sized, sh.up, n]));
    c.check('SHOT-prompt-opt-popout-bar-update-380: the host\'s words are drawn whole with the separator, the name gives way', barWhole(b, ['Permission update', 'Update']), J(b));
    c.h.prompts.cancel(c.pluginId);
    c.check('SHOT-prompt-update-notice-popout-cancel: a cancelled request closes the notice', await until(5_000, async () => (await state()) === 'none') && c.h.prompts.current() === null, await state());
  }
  {
    const sized = await c.popSize(360, 240);
    const sh = await showPop(update());
    const n = await notice(), b = await c.pop<Bar>(BAR_JS);
    await c.grabPop('prompt-update-notice-popout-360x240');
    c.check('SHOT-prompt-update-notice-popout-360x240: the notice at the minimum, its view hidden', hidden && sized && sh.up && noticeOk(n, '360x240') && !host.isViewShown(c.pluginId), J([hidden, sized, sh.up, n]));
    c.check('SHOT-prompt-opt-popout-bar-update-360: the host\'s words are drawn whole with the separator, the name gives way', barWhole(b, ['Permission update', 'Update']), J(b));
    const pressed = await pressArmed(c.pop, ['Show request'], () => c.h.mainWindow.boundsOf() !== undefined);
    const back = await until(5_000, () => Promise.resolve(c.h.mainWindow.boundsOf() !== undefined));
    const mbtns = (): Promise<string[]> => page<string[]>(c.h, `[...document.querySelectorAll('.scrim .dlg .dlg-f .btn')].map(b => b.textContent.trim())`).catch(() => []);
    const drawn = await until(8_000, async () => (await mbtns()).includes("Don't allow"));
    // An update is not the pop-out's own request: it belongs to the main window whenever that window is open (PromptUi.target), so the notice goes as the main window draws it
    const gone = await until(5_000, async () => (await state()) === 'none');
    c.check('SHOT-prompt-update-notice-show-request: Show request shows the hidden main window, which draws the real update dialog; the pop-out\'s notice goes (the update is the main window\'s once it is open)',
      pressed === 'pressed' && back && drawn && gone, J([pressed, back, drawn, await mbtns(), await state()]));
    const r = await answered(sh.answer, ["Don't allow"], t => page(c.h, t));
    c.check('SHOT-prompt-update-notice-answer: Don\'t allow in the main window answers no; the pop-out draws nothing', r.pressed === 'pressed' && r.got?.decision === 'deny' && (await state()) === 'none', J([r.pressed, r.got?.decision, await state()]));
  }
  main?.show();
  const back = await until(5_000, () => Promise.resolve(c.h.mainWindow.boundsOf() !== undefined));
  const probe = await c.pop<string>(`new Promise(r => { const vis = document.visibilityState; requestAnimationFrame(() => r(vis + ' frame')); setTimeout(() => r(vis + ' no frame in 500 ms'), 500); })`);
  c.check('SHOT-prompt-update-popout-main-back', back, probe);
}

/** What a host page's scrim draws: 'notice' (the one button "Show request", no list), 'prompt' (a dialog with Deny), 'none', or the buttons it has. */
export const NOTICE_STATE_JS = `(() => { const d = document.querySelector('.scrim .dlg'); if (!d) return 'none';
  const b = [...d.querySelectorAll('.dlg-f .btn')].map(x => x.textContent.trim());
  if (b.length === 1 && b[0] === 'Show request' && !d.querySelector('.dlg-l, .req')) return 'notice';
  return b.includes('Deny') ? 'prompt' : 'other:' + b.join('|'); })()`;
/** The notice as drawn: its words, the header and its trust mark, inside the window, the button hit at its centre. */
export const NOTICE_JS = `(() => { const d = document.querySelector('.scrim .dlg'); if (!d) return null;
  const box = e => { const x = e.getBoundingClientRect(); return x.width > 0 && x.height > 0 && x.left >= -0.5 && x.top >= -0.5 && x.right <= innerWidth + 0.5 && x.bottom <= innerHeight + 0.5; };
  const b = d.querySelector('.dlg-f .btn'), r = b?.getBoundingClientRect(), t = r && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return { head: [...d.querySelector('.dlg-h').childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim(), mark: d.querySelector('.dlg-h .r')?.textContent ?? '',
    lead: d.querySelector('.lead')?.textContent ?? '', btns: [...d.querySelectorAll('.dlg-f .btn')].map(x => x.textContent.trim()), inside: box(d), hit: !!b && !!t && b.contains(t),
    list: !!d.querySelector('.dlg-l, .req'), win: innerWidth + 'x' + innerHeight }; })()`;
export const NOTICE_LEAD = 'This window is too small to show the request. Answer it in the EVE-Cyno window.';
/** NOTICE_JS's result. */
type Notice = { head: string; mark: string; lead: string; btns: string[]; inside: boolean; hit: boolean; list: boolean; win: string } | null;
/** The notice as the design draws it, at `win` (the page's inner size). */
const noticeOk = (n: Notice, win: string): boolean => n !== null && n.head === 'Permission request' && n.mark === 'Drawn by EVE-Cyno' && n.lead === NOTICE_LEAD
  && J(n.btns) === J(['Show request']) && n.inside && n.hit && !n.list && n.win === win;

/**
 * ui-popout: the small-window notice (2026-11-10). A pop-out whose content is under 480x400 draws the short notice instead of the prompt; at 480x400
 * and up the prompt is drawn as before, and a resize under the open request swaps the two.
 * "Show request" shows the hidden main window, which draws the prompt with its list; the notice never answers, and one answer in the main window closes it. The
 * look is ui-shots' (optPromptPopoutShot).
 */
export async function optPromptNoticePopout(c: Pick<OptPromptCtx, 'h' | 'check' | 'pluginId'> & { pop: <T>(js: string) => Promise<T> }): Promise<void> {
  const win = () => c.h.popouts.window(c.pluginId);
  const content = (): string => { const b = win()?.getContentBounds(); return b ? `${b.width}x${b.height}` : ''; };
  const at = async (w: number, hh: number): Promise<boolean> => content() === `${w}x${hh}` && (await c.pop<string>('innerWidth + "x" + innerHeight').catch(() => '')) === `${w}x${hh}`;
  const sizeTo = async (w: number, hh: number): Promise<boolean> => {
    for (let i = 0; i < 10; i++) { // X11 may ignore a resize while the window settles: ask again until it holds
      win()?.setBounds({ x: 60, y: 60, width: w + 1, height: hh + 1 }); // a same-size request is a no-op to X11: nudge first
      win()?.setBounds({ x: 60, y: 60, width: w, height: hh });
      if (await until(1_500, () => at(w, hh))) return true;
    }
    return false;
  };
  const state = (): Promise<string> => c.pop<string>(NOTICE_STATE_JS).catch(() => 'error');
  const mstate = (): Promise<string> => page<string>(c.h, NOTICE_STATE_JS).catch(() => 'error');
  const show = async (v: PromptView): Promise<{ answer: Promise<Answered>; up: boolean }> => {
    const answer = c.h.prompts.enqueue(c.pluginId, v, v.id) as Promise<Answered>;
    answer.catch(() => undefined);
    const up = await until(10_000, () => Promise.resolve(c.h.prompts.current()?.id === v.id)) && await until(5_000, async () => (await state()) !== 'none');
    return { answer, up };
  };
  const answered = async (run: (js: string) => Promise<unknown>, answer: Promise<Answered>, labels: string[]): Promise<string> => {
    const box: { got?: Answered } = {};
    void answer.then(a => { box.got = a; }, () => undefined);
    const pressed = await pressArmed(run, labels, () => box.got !== undefined);
    if (!(await until(5_000, () => Promise.resolve(box.got !== undefined && c.h.prompts.current() === null)))) c.h.prompts.cancel(c.pluginId);
    return `${pressed} ${box.got?.decision ?? 'none'}`;
  };
  const three = (): PromptView => optView(c, { kind: 'runtime', lines: [SERVER], charactersAsked: true, charactersLevel: 'all', source: 'manual' });

  // 360x240, the minimum: the notice, and the window keeps its size; the notice's page cannot answer; resizes under the open request swap prompt and notice
  {
    const sized = await sizeTo(360, 240);
    const v = three();
    const sh = await show(v);
    await sleep(800); // past the 150 ms resize pause and any grow the page could have asked for
    const s = await state();
    c.check('PO-notice-min: a three-button prompt in a 360x240 pop-out draws the notice (one button, Show request, no list), and the window keeps 360x240',
      sized && sh.up && s === 'notice' && await at(360, 240), J([sized, sh.up, s, content()]));
    const wrong = await c.pop<string>(`window.evecyno.call('prompt.answer', { id: ${J(v.id)}, decision: 'allow' }).then(() => 'ok', e => e.code)`);
    c.check('PO-notice-cannot-answer: the notice\'s page cannot answer the request', wrong === 'not_permitted' && c.h.prompts.current()?.id === v.id, wrong);
    const seq: string[] = [];
    for (const [w, hh, want] of [[480, 400, 'prompt'], [479, 400, 'notice'], [480, 399, 'notice'], [640, 480, 'prompt']] as const) {
      const ok = await sizeTo(w, hh);
      await until(3_000, async () => (await state()) === want);
      seq.push(`${w}x${hh}:${ok ? '' : 'unsized:'}${await state()}`);
    }
    c.check('PO-notice-edges: under the open request 480x400 draws the prompt, 479x400 and 480x399 the notice, 640x480 the prompt',
      J(seq) === J(['480x400:prompt', '479x400:notice', '480x399:notice', '640x480:prompt']), J(seq));
    const r = await answered(c.pop, sh.answer, ['Deny']);
    c.check('PO-notice-640-answers-in-popout: at 640x480 the pop-out answers as before', r === 'pressed deny', r);
  }
  // Show request with the main window hidden: the main window is shown and focused and draws the prompt with its list; the notice stays until the answer there closes it
  {
    const sized = await sizeTo(360, 271);
    const main = c.h.main();
    main?.hide();
    const hidden = await until(5_000, () => Promise.resolve(c.h.mainWindow.boundsOf() === undefined));
    const sh = await show(three());
    const s = await state();
    const pressed = await pressArmed(c.pop, ['Show request'], () => c.h.mainWindow.boundsOf() !== undefined);
    const shown = await until(5_000, () => Promise.resolve(!!c.h.main()?.isVisible()));
    const focused = await until(5_000, () => Promise.resolve(!!c.h.main()?.isFocused()));
    const drawn = await until(8_000, async () => (await mstate()) === 'prompt');
    const rows = await page<number>(c.h, `[...document.querySelectorAll('.scrim .dlg .req')].filter(r => { const x = r.getBoundingClientRect(); return x.height > 0 && x.top >= 0 && x.bottom <= innerHeight; }).length`).catch(() => -1);
    const still = await state();
    c.check('PO-notice-show-request: Show request shows and focuses the hidden main window, which draws the full prompt with its rows in view; the notice stays in the pop-out',
      sized && hidden && sh.up && s === 'notice' && pressed === 'pressed' && shown && focused && drawn && rows > 0 && still === 'notice', J([sized, hidden, sh.up, s, pressed, shown, focused, drawn, rows, still]));
    const r = await answered(t => page(c.h, t), sh.answer, ['Deny']);
    const closed = await until(5_000, async () => (await state()) === 'none');
    c.check('PO-notice-answer-closes: Deny in the main window answers, and the notice in the pop-out closes', r === 'pressed deny' && closed && c.h.popouts.isOpen(c.pluginId), J([r, closed, await state()]));
  }
  // Since 2026-11-10 the channel picker follows the same rule. The plugin asks for its chat channels (chat.pickChannels, productChannelAsk) in a
  // 360x320 pop-out: the pop-out draws the notice; Show request shows the hidden main window, which draws the full picker; a tick and Save there answer the picks
  {
    const sized = await sizeTo(360, 320);
    c.h.main()?.hide();
    const hidden = await until(5_000, () => Promise.resolve(c.h.mainWindow.boundsOf() === undefined));
    const box: { got?: Answer } = {};
    const answer = productChannelAsk(c.h.prompts, () => c.h.host)(c.pluginId, ['Beta Intel', 'Alpha Intel'], ['Home Intel']);
    void answer.then(a => { box.got = a; }, () => undefined);
    const up = await until(10_000, () => Promise.resolve(c.h.prompts.current()?.item.kind === 'channels')) && await until(5_000, async () => (await state()) === 'notice');
    const n = await c.pop<Notice>(NOTICE_JS);
    const pressed = await pressArmed(c.pop, ['Show request'], () => c.h.mainWindow.boundsOf() !== undefined);
    const PICKER = `(() => { const d = document.querySelector('.scrim .dlg'); return !!d && !!d.querySelector('.ch-filter') && !!d.querySelector('.ch-list .hr') && !!d.querySelector('.ch-typed')
      && [...d.querySelectorAll('.dlg-f .btn')].map(b => b.textContent.trim()).join('|') === 'Cancel|Save'; })()`;
    const drawn = await until(8_000, () => page<boolean>(c.h, PICKER).catch(() => false));
    const still = await state();
    c.check('PO-notice-channels: the channel picker of a 360x320 pop-out draws the notice there; Show request shows the hidden main window, which draws the full picker (filter, rows, typed name, Cancel and Save); the notice stays',
      sized && hidden && up && noticeOk(n, '360x320') && pressed === 'pressed' && drawn && still === 'notice', J([sized, hidden, up, n, pressed, drawn, still]));
    const ticked = await page<boolean>(c.h, `(async () => { while (performance.now() < Number(document.body.dataset.promptArmed ?? 0)) await new Promise(r => setTimeout(r, 50));
      const r = [...document.querySelectorAll('.scrim .ch-list .hr')].find(r => r.textContent.trim() === 'Alpha Intel'); r?.click(); return !!r; })()`).catch(() => false);
    const saved = await pressArmed(t => page(c.h, t), ['Save'], () => box.got !== undefined);
    const done = await until(5_000, () => Promise.resolve(box.got !== undefined && c.h.prompts.current() === null));
    if (!done) c.h.prompts.cancel(c.pluginId);
    const closed = await until(5_000, async () => (await state()) === 'none');
    c.check('PO-notice-channels-answer: a tick and Save in the main window answer the picks, and the notice closes',
      ticked && saved === 'pressed' && done && J(box.got) === J({ decision: 'allow', channels: ['Home Intel', 'Alpha Intel'] }) && closed, J([ticked, saved, box.got, closed]));
  }
}
