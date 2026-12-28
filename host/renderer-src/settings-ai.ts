// Settings > AI (board desktop-host-settings-ai): the providers, the plugins that use AI with their
// switch, provider, use and monthly cap in tokens, the prices for the cost estimates, and the EVE data key. The page clones the templates `ai-*` (verbatim
// fragments of the board) and binds the calls (`ai.get`, `ai.provider.*`, `ai.default.set`, `ai.plugin.set`, `ai.prices.set`, `ai.dataKey.set`) and
// the event `ai.changed`. It keeps no state of the host's own: every change is a host call and the page draws the view that comes back.
// A key (a provider's or the EVE data key) is write-only. It lives in the key input while the user types and goes to the host in one call; no variable, no
// attribute and no text node keeps it, the input is empty after a save, and nothing here logs or echoes it.
import { call, on } from './bridge.js';
import { $, tpl } from './dom.js';
import { press, pressArmed, setColor, setLabel } from './common.js';
import { place, supplant } from './inplace.js';
import { clamp, present } from './menus.js';
import { fmtDate, fmtDay, fmtTokens } from './aifmt.gen.js';
import { isTurnsValue, parseTurnsInput, TURNS_FIELD_DEFAULT, turnsField } from './turnsfield.gen.js';
import type { AiModelView, AiPrice, AiProviderKind, AiProviderView, AiSettingsView, AiTestReason, AiUsageRow, AskTurns, HostCalls, PluginAiRow } from '../shared/hostui';
import type { PageContext, PageHandle } from './settings.js';

const MAX_PROVIDERS = 16; // the host's MAX_PROVIDERS (it also answers bad_params past it)
const MAX_MODELS = 512;
const MODEL_FILTER_FROM = 30; // a provider with more models than this gets the filter box
const SHOWN_MODELS = 5;
const SHOWN_PRICES = 5;
const INPUT_STYLE = 'flex:1;min-width:0;background:none;border:0;outline:0;color:inherit;font:inherit;padding:0';
const NARROW_COLS = '180px minmax(0,1fr)';

const CLAUDE_NAME = 'Claude Code (your own install)';
const CLAUDE_ID = 'claude-cli';
const KIND_LABEL: Record<AiProviderKind, string> = { anthropic: 'Anthropic', 'openai-compatible': 'OpenAI-compatible', ollama: 'Ollama', 'claude-cli': CLAUDE_NAME };
const KIND_ICON: Record<AiProviderKind, string> = { anthropic: 'spark', 'openai-compatible': 'globe', ollama: 'server', 'claude-cli': 'cpu' }; // the section's own icon (board: Claude Code (your own install))
const KINDS: readonly AiProviderKind[] = ['anthropic', 'openai-compatible', 'ollama'];
/** What a new provider starts with (the board's own sample rows); the address of an OpenAI-compatible one is the user's to give. */
const START: Record<AiProviderKind, { name: string; url: string }> = {
  anthropic: { name: 'Anthropic', url: 'https://api.anthropic.com' },
  'openai-compatible': { name: '', url: '' },
  ollama: { name: 'Ollama', url: 'http://127.0.0.1:11434' },
  'claude-cli': { name: CLAUDE_NAME, url: '' }, // never started from a form: the section turns it on
};
const PRICE_KINDS: readonly { key: 'anthropic' | 'openai-compatible'; label: string }[] = [{ key: 'anthropic', label: 'Anthropic' }, { key: 'openai-compatible', label: 'OpenAI-compatible' }];

/** The result line of each way Test connection (and Fetch list) can end, one template per outcome (`ok` has its own: the host's count). */
const LINE: Record<Exclude<AiTestReason, 'ok'>, string> = {
  key_rejected: 'ai-test-key', rate_limited: 'ai-test-rate', server_error: 'ai-test-server', rejected: 'ai-test-rejected', unreachable: 'ai-test-down', not_local: 'ai-test-notlocal',
  locked: 'ai-test-locked', not_a_provider: 'ai-test-nomodels', no_key: 'ai-test-nokey', unreadable: 'ai-test-unreadable', insecure: 'ai-test-insecure',
  cli_missing: 'ai-test-cli-missing', cli_signed_out: 'ai-test-cli-signed-out', cli_bare: 'ai-test-cli-bare', cli_shim: 'ai-test-cli-shim',
};
type Fix = 'key' | 'address' | 'again' | 'path' | null;
/** The link at the end of a line: a fix of the key, of the address, of the program path (Claude Code), or Test again. */
const FIX: Record<Exclude<AiTestReason, 'ok'>, Fix> = {
  key_rejected: 'key', rate_limited: null, server_error: null, rejected: null, unreachable: 'address', not_local: 'address', locked: 'again', not_a_provider: null, no_key: 'key', unreadable: 'key', insecure: 'address',
  cli_missing: 'path', cli_signed_out: null, cli_bare: null, cli_shim: 'path',
};

/** The values of one field the player sent, per plugin. `asked`: the last one sent, until its save is answered and a view asked for after that is here (or none comes).
 *  `kept`: the last one the host saved, until a view that has it lands: a view that fails must not bring the old value back. A refused save is never kept. */
const sentValues = <T>() => {
  const asked = new Map<string, { v: T }>(), kept = new Map<string, { v: T }>();
  return {
    shown: (id: string, inView: T): T => { const x = asked.get(id) ?? kept.get(id); return x ? x.v : inView; },
    savedOr: (id: string, inView: T): T => { const x = kept.get(id); return x ? x.v : inView; },
    send: (id: string, v: T) => {
      const mine = { v };
      asked.set(id, mine);
      const last = (): boolean => asked.get(id) === mine;
      return { last, saved: (): void => { kept.set(id, mine); }, done: (): void => { if (last()) asked.delete(id); } };
    },
    /** Call it when a view is asked for (or arrives by itself), and the function it returns when that view lands: it drops what was saved by the first call. */
    viewed: (): (() => void) => { const had = [...kept]; return () => { for (const [id, x] of had) if (kept.get(id) === x) kept.delete(id); }; },
  };
};

/** "Turns per ask" (board desktop-host-settings-ai-turns, typed by the user): the default (typing it removes the stored field, the host does that), and the board's words. */
const TURNS_DEFAULT: AskTurns = TURNS_FIELD_DEFAULT;
const TURNS_OFF_HINT = 'Turn AI on for AI Chat to change this.';
const TURNS_REFUSED = 'Enter a whole number from 1 to 30.';
const turnsSaved = (n: AskTurns): string => `Saved. New AI Chat asks take at most ${n} turns${n === TURNS_DEFAULT ? ', the default' : ''}.`;
const turnsFailed = (n: AskTurns): string => `Could not save. Turns per ask stays at ${n}.`;
/** The stored number of a host row: any whole number from 1 to 30 (null for any other row or value: no control). */
export const turnsOf = (p: { askTurns?: unknown }): AskTurns | null => isTurnsValue(p.askTurns) ? p.askTurns : null;

type Result = { busy: true } | { busy?: false; reason: AiTestReason; text: string };
type SaveParams = HostCalls['ai.provider.save']['params'];
type FormErr = null | 'trust' | 'url' | 'params' | 'key' | 'keydel' | 'removekey' | 'keyreq' | 'keybad';

/** The provider form: a working copy of one provider. The key being typed is in its input only, never here. */
type Form = {
  id: string | null; kind: AiProviderKind; name: string; url: string; models: AiModelView[]; defaultModel: string | null; trusted: boolean;
  needsTrust: boolean; replace: boolean; showAll: boolean; filter: string; cut: boolean; adding: boolean; addErr: string | null; confirmKey: boolean; confirmRemove: number | null;
  err: FormErr; busy: boolean; writing: boolean; fetching: boolean; fetchRes: { reason: Exclude<AiTestReason, 'ok'>; text: string } | null;
};

/** The providers the list draws: Claude Code has its own section and is never a row (no default radio, no form). */
const normalOf = (v: AiSettingsView): AiProviderView[] => v.providers.filter(p => p.kind !== 'claude-cli');
const hostOf = (baseUrl: string): string => { try { return new URL(baseUrl).host; } catch { return baseUrl; } };
const usd = (n: number): string => `$${n.toFixed(2)}`;
const requests = (n: number): string => `${n} request${n === 1 ? '' : 's'}`;
const groups = (n: number): string => n.toLocaleString('en-US');

/** The cost of a period as the board says it: "-" when there was none, "no price", "free", "less than $0.01", else "about $x"; null: nothing to say. */
function costWord(u: AiUsageRow): string {
  if (u.requests === 0) return '-';
  if (u.costUsd === null) return 'no price';
  if (u.costUsd === 0) return 'free';
  return u.costUsd < 0.005 ? 'less than $0.01' : `about ${usd(u.costUsd)}`;
}
const partial = (u: AiUsageRow): boolean => u.unpriced > 0 && u.costUsd !== null;

/** The text of the line under a cap: "55 % · 1.10 M of 2 M tokens · about $7.40" (the percent or the Stopped tag is added by the caller). */
function capLine(p: PluginAiRow): string {
  const m = p.month;
  const used = `${m.estimated ? 'about ' : ''}${fmtTokens(m.inputTokens + m.outputTokens)}`;
  const cost = m.requests === 0 ? '' : ` · ${costWord(m)}${partial(m) ? ' (partial)' : ''}`;
  return `${used} of ${fmtTokens(p.policy.capTokens ?? 0)} tokens${cost}`;
}

/** Per input: which field it is (`key`: the same field in the next drawing has the same key), and the text it was drawn or last committed with. The text is the player's own, not saved yet, while it differs. A WeakMap and not an attribute: a key typed in a password field stays out of the DOM. */
const fieldInfo = new WeakMap<HTMLInputElement, { key: string; text: string; mark?: () => void }>();
/** The text of `input` was saved, refused with a reset, or given up: the next drawing shows the stored value again. */
const settled = (input: HTMLInputElement): void => { fieldInfo.get(input)!.text = input.value; };

/** An `.inp` that the board draws as text becomes a real input in it (the text goes, the label moves to the input). `key` names the field for the next drawing (see redraw). */
function realInput(host: HTMLElement, o: { key: string; label: string; type?: string; value?: string; placeholder?: string; mode?: string }): HTMLInputElement {
  const input = document.createElement('input');
  input.setAttribute('data-repo-only', 'true');
  input.style.cssText = INPUT_STYLE;
  input.setAttribute('aria-label', o.label);
  input.type = o.type ?? 'text';
  input.autocomplete = 'off';
  input.spellcheck = false;
  if (o.mode) input.inputMode = o.mode as HTMLInputElement['inputMode'];
  if (o.placeholder !== undefined) input.placeholder = o.placeholder;
  input.value = o.value ?? '';
  fieldInfo.set(input, { key: o.key, text: input.value });
  for (const n of [...host.childNodes]) if (n.nodeType === Node.TEXT_NODE) n.remove();
  host.removeAttribute('aria-label');
  host.style.color = '';
  host.prepend(input);
  input.addEventListener('focus', () => { host.classList.add('f'); });
  input.addEventListener('blur', () => { host.classList.remove('f'); });
  return input;
}

const setIconOf = (root: Element, name: string): void => { root.querySelector('use')?.setAttribute('href', `#i-${name}`); };
const textAfterIcon = (line: HTMLElement, s: string): void => { // the text node after the icon (a link span after it stays)
  const t = [...line.childNodes].find(n => n.nodeType === Node.TEXT_NODE);
  if (t) t.textContent = s; else line.append(document.createTextNode(s));
};

/** Where a menu opens: under its opener, as the other host menus do (the board draws its menus static, side by side, in a gallery). */
const below = (opener: HTMLElement) => (m: HTMLElement): void => {
  const b = opener.getBoundingClientRect();
  m.style.position = '';
  m.style.left = `${b.left}px`;
  m.style.top = `${b.bottom + 4}px`;
  clamp(m);
};

type MenuItem = { label: string; act: string; on: boolean; hook?: string };
/** Rebuilds the items of a board menu (`box` holds its `.mi` rows) from the board's own plain row and tick: one row per entry, the chosen one with the check; a gap after each listed index. */
function fillMenu(box: HTMLElement, items: MenuItem[], gapAfter: number[] = []): void {
  const plain = $(box, '.mi:not(.on)').cloneNode(true) as HTMLElement;
  const tick = $(box, '.mi.on svg').cloneNode(true) as SVGElement;
  const gap = box.querySelector('.ms')?.cloneNode(true) as HTMLElement | undefined;
  for (const n of [...box.querySelectorAll('.mi, .ms')]) n.remove();
  items.forEach((it, i) => {
    const mi = plain.cloneNode(true) as HTMLElement;
    const text = mi.querySelector('span');
    if (text) { text.textContent = it.label; mi.title = it.label; } else setLabel(mi, it.label);
    mi.dataset.act = it.act;
    if (it.hook) mi.dataset.t = it.hook;
    if (it.on) mi.querySelector('i')?.replaceWith(tick.cloneNode(true));
    box.append(mi);
    if (gap && gapAfter.includes(i)) box.append(gap.cloneNode(true));
  });
}

export function mountAi(page: HTMLElement, ctx: PageContext): PageHandle {
  let narrow = ctx.narrow();
  let gone = false;
  let view: AiSettingsView | null = null;
  let drawn: AiSettingsView | null = null; // what the list on screen shows: `view`, except while a change from the host waits for a field being typed in
  let form: Form | null = null;
  let nodes: Node[] = [];
  const heads = [...page.children] as HTMLElement[]; // the shell's own head (Settings, AI, the sentence): hidden while the form is open
  page.dataset.t = 'ai-page';

  // The list's own state (what the host does not know): a result line per provider, the keys being written, the entry rows that are open.
  const results = new Map<string, Result>();
  const pendingKey = new Set<string>();
  const capEdit = new Set<string>();
  const capErr = new Set<string>();
  const busyPlugins = new Set<string>();
  const capVals = sentValues<number | null>(); // null: the cap was cleared
  const turnVals = sentValues<AskTurns>();
  const turnsResult = new Map<string, { kind: 'saved'; n: AskTurns } | { kind: 'failed' }>(); // the line that replaces the hint after a save (the host's answer; the page keeps no value of its own)
  let turnsSeq = 0; // hint ids stay unique when more than one plugin provides AI Chat's interface
  let priceEdit: string | null = null;
  let priceNew = false;
  let priceErr: { in: boolean; out: boolean; prefix: boolean } | null = null;
  let priceKind: 'anthropic' | 'openai-compatible' = 'openai-compatible';
  let resetAsk: number | null = null;
  let dkReplace = false;
  let dkRemoveAsk: number | null = null;
  let dkErr: 'keychain' | 'bad' | 'delete' | null = null;
  let claudeConsent = false; // the consent text is open (the switch moves only after Turn on)
  let claudeConsentErr = false; // Turn on was refused: the line under the consent text
  let claudeAskAt = 0; // when the consent or the turn-off question showed: Turn on and Turn off are armed from then (pressArmed)
  let claudeOffAsk = false; // the turn-off question is open
  let claudePathBad: string | null = null; // the path the host refused (kept in the field, with the error line)
  let pendingRender = false;
  let focusNext: string | null = null;
  let drawing = false; // this page takes its own nodes out: a field that loses the focus with them was not left by the user (Chromium fires blur for it)

  let gets = 0, getShown = 0; // ai.get can wait for a lookup: an answer older than the one on the page is not drawn
  /** `landed` runs once the new view is here, before it is drawn (or when there is none): until then the page still holds the old values. */
  const refresh = (landed?: () => void): Promise<void> => {
    const n = ++gets, viewed = [capVals.viewed(), turnVals.viewed()]; // only what was saved before this request is in its answer
    return call('ai.get', {}).catch(() => null).then(v => {
      if (gone) return;
      if (v && n > getShown) { getShown = n; view = v; for (const f of viewed) f(); }
      landed?.();
      if (v || landed) render();
    }).catch(() => {});
  };
  const quiet = (p: Promise<unknown>): void => { void p.catch(() => {}).then(() => { if (!gone) void refresh(); }); };
  const providerOf = (id: string | null): AiProviderView | undefined => (id === null ? undefined : view?.providers.find(p => p.id === id));

  // ---- the list ---------------------------------------------------------------------------------------------------------------------------------

  function inputBusy(): boolean {
    const a = document.activeElement;
    return !form && a instanceof HTMLInputElement && page.contains(a);
  }

  /** Every change of this page's nodes runs in here: the blur of a field that goes with them commits nothing. */
  function swap(change: () => void): void {
    drawing = true;
    try { change(); } finally { drawing = false; }
  }
  const takeOut = (list: Node[]): void => { swap(() => { for (const n of list) (n as ChildNode).remove(); }); };

  const fieldsNow = (): Map<string, HTMLInputElement> => new Map([...page.querySelectorAll('input')].flatMap(i => { const at = fieldInfo.get(i); return at ? [[at.key, i] as const] : []; }));

  /**
   * Draws fields anew under the player: a text typed and not saved yet goes into the same field of the new drawing. Only the drawing before this one counts, so a field that
   * was closed comes back empty. Returns the field the player was in (null when it is gone) and what puts its caret back.
   */
  function redraw(change: () => void): { field: HTMLInputElement | null; caret: () => void } {
    const a = document.activeElement;
    const was = fieldsNow();
    const [text, from, to] = a instanceof HTMLInputElement ? [a.value, a.selectionStart, a.selectionEnd] : ['', null, null];
    swap(change);
    let field: HTMLInputElement | null = null;
    for (const [key, now] of fieldsNow()) {
      const old = was.get(key);
      if (!old) continue;
      if (old === a) field = now;
      if (old === now || now.readOnly || old.value === fieldInfo.get(old)!.text) continue;
      if (now.value !== old.value) { now.value = old.value; now.dispatchEvent(new Event('input', { bubbles: true })); }
      if (old.getAttribute('aria-invalid') === 'true') fieldInfo.get(now)!.mark?.();
    }
    return { field, caret: () => { if (field && field.value === text) field.setSelectionRange(from, to); } }; // another number: the old caret says nothing about it
  }

  /** Draws the list. `fromHost`: the host changed something (not this page's own action): a field being typed in is not redrawn under the user. */
  function render(fromHost = false): void {
    if (gone || !view) return;
    if (form) { syncForm(); return; }
    if (fromHost && inputBusy()) { pendingRender = true; return; }
    pendingRender = false;
    const a = document.activeElement;
    const held = a instanceof HTMLElement && page.contains(a) ? a.dataset.focus ?? null : null;
    const next = listNodes(view);
    drawn = view;
    const kept = redraw(() => { for (const n of nodes) (n as ChildNode).remove(); page.append(...next); });
    nodes = next;
    const want = focusNext ?? held;
    const find = (k: string | null): HTMLElement | null => (k === null ? null : page.querySelector<HTMLElement>(`[data-focus="${CSS.escape(k)}"]`));
    const el = find(want) ?? find(held);
    if (el) { el.focus({ preventScroll: true }); if (el instanceof HTMLInputElement && focusNext === want) el.select(); if (focusNext === want && el === find(want)) focusNext = null; }
    if (el !== null && el === kept.field) kept.caret();
  }

  function listNodes(v: AiSettingsView): Node[] {
    const out: Node[] = [];
    const normal = normalOf(v);
    out.push(normal.length === 0 ? emptySlab() : providersSlab(v, normal));
    if (v.claudeCli.available) out.push(claudeSlab(v));
    if (v.plugins.length > 0) out.push(v.providers.length === 0 ? waitingSlab(v) : pluginsSlab(v));
    if (normal.length > 0) out.push(pricesSlab(v));
    out.push(dataKeySlab(v));
    return out;
  }

  // ---- providers

  function emptySlab(): HTMLElement {
    const slab = $(tpl('ai-empty'), '.slab');
    for (const [hook, kind] of [['ai-add-anthropic', 'anthropic'], ['ai-add-openai', 'openai-compatible'], ['ai-add-ollama', 'ollama']] as const) {
      const btn = $(slab, `[data-t="${hook}"] .btn`);
      btn.dataset.focus = `new-${kind}`;
      press(btn, () => { openForm({ kind }); });
    }
    return slab;
  }

  function providersSlab(v: AiSettingsView, normal: AiProviderView[]): HTMLElement {
    const slab = $(tpl(narrow ? 'ai-providers-narrow' : 'ai-providers'), '.slab');
    const n = normal.length;
    $(slab, 'h4').textContent = `Providers · ${n} of ${MAX_PROVIDERS}${narrow ? '' : ' · the dot marks the default'}`;
    // Wide: Add provider in the heading's line, the rows under it. Narrow: the rows, then Add provider under the last one (the board's ai-add-narrow, 10 px below it).
    const add = narrow ? $(tpl('ai-add-narrow'), '.btn') : $(slab, '[data-t="ai-add"]');
    const rows = normal.map(p => providerRow(p, v));
    if (n >= MAX_PROVIDERS) {
      const limit = $(tpl('ai-limit'), '.btn');
      limit.setAttribute('aria-disabled', 'true');
      if (!narrow) add.replaceWith(limit);
      slab.append(...rows);
      if (narrow) slab.append(limit);
      slab.append($(tpl('ai-limit-line'), '.stl'));
    } else {
      add.dataset.focus = 'add';
      add.setAttribute('aria-haspopup', 'menu');
      press(add, () => { void openAddMenu(add); });
      slab.append(...rows);
      if (narrow) slab.append(add);
    }
    return slab;
  }

  function providerRow(p: AiProviderView, v: AiSettingsView): HTMLElement {
    const row = $(tpl(narrow ? 'ai-provider-row-narrow' : 'ai-provider-row'), '.hr');
    row.dataset.id = p.id;
    const isDefault = v.defaultProvider === p.id;
    const rad = $(row, '[data-t="ai-default"]');
    rad.classList.toggle('on', isDefault);
    rad.title = isDefault ? 'Default provider' : 'Make default';
    press(rad, () => { if (!isDefault) quiet(call('ai.default.set', { id: p.id })); });
    rad.setAttribute('role', 'radio');
    rad.setAttribute('aria-checked', String(isDefault));
    rad.setAttribute('aria-label', `Use ${p.name} as default`);
    rad.dataset.focus = `def-${p.id}`;
    setIconOf($(row, ':scope > span[style*="width:16px"]'), KIND_ICON[p.kind]);
    const gr = $(row, '.gr');
    $(gr, 'b').textContent = p.name;
    if (!isDefault) $(gr, '.tag.ice').remove();
    $(gr, '.sub').textContent = `${KIND_LABEL[p.kind]} · ${hostOf(p.baseUrl)}`;
    const key = $(row, '[data-t="ai-key-state"]');
    key.classList.toggle('ok', p.hasKey);
    key.textContent = p.hasKey ? 'Key saved' : 'No key';
    // The line under the name: Saving key, Testing, or the last result.
    const slot = narrow ? $(row, ':scope > div[style*="padding-left:38px"]') : gr;
    const old = slot.querySelector('.stl');
    const line = resultLine(p);
    if (old) old.remove();
    if (line) { if (narrow) slot.append(line); else gr.append(line); } else if (narrow) slot.remove();
    // Test connection and Edit.
    let test = $(row, '[data-t="ai-test"]');
    const r = results.get(p.id);
    const pending = pendingKey.has(p.id);
    if (r?.busy) { const busy = $(tpl('ai-test-btn-busy'), '.btn'); test.replaceWith(busy); test = busy; }
    else if (pending) { test.classList.add('off'); test.setAttribute('aria-disabled', 'true'); }
    if (!r?.busy && !pending) { test.dataset.focus = `test-${p.id}`; press(test, () => { void runTest(p.id); }); }
    const edit = $(row, '[data-t="ai-edit"]');
    edit.dataset.focus = `edit-${p.id}`;
    edit.setAttribute('aria-label', `Edit ${p.name}`);
    press(edit, () => { openForm({ id: p.id }); });
    return row;
  }

  /** The line under a provider row: a key being written, a test running, or the last test's answer with the link that fixes it. */
  function resultLine(p: AiProviderView): HTMLElement | null {
    if (pendingKey.has(p.id)) return $(tpl('ai-key-pending'), '.stl');
    const r = results.get(p.id);
    if (!r) return null;
    if (r.busy) return $(tpl('ai-test-busy'), '.stl');
    const line = lineFor(r.reason, r.text, fix => {
      if (fix === 'again') void runTest(p.id);
      else if (fix !== 'path') openForm({ id: p.id, replace: fix === 'key', focus: fix === 'address' ? 'url' : undefined });
    });
    const link = line.querySelector<HTMLElement>('.lnk');
    if (link) link.dataset.focus = `fix-${p.id}`;
    return line;
  }

  /** The board's line for a reason. The words are the template's; only "Connected. n models found." comes from the host (the count). */
  function lineFor(reason: AiTestReason, text: string, act: (fix: Exclude<Fix, null>) => void): HTMLElement {
    if (reason === 'ok') { const l = $(tpl('ai-test-ok'), '.stl'); textAfterIcon(l, text); return l; }
    const l = $(tpl(LINE[reason]), '.stl');
    const fix = FIX[reason];
    const link = l.querySelector<HTMLElement>('.lnk');
    if (link && fix) press(link, () => { act(fix); }); else link?.remove();
    return l;
  }

  async function runTest(id: string): Promise<void> {
    const cur = results.get(id);
    if (cur?.busy) return;
    results.set(id, { busy: true });
    render();
    let next: Result | null = null;
    try { const r = await call('ai.provider.test', { id }); next = { reason: r.reason, text: r.text }; } catch { next = null; }
    if (gone) return;
    if (next) results.set(id, next); else results.delete(id);
    render();
  }

  async function openAddMenu(opener: HTMLElement): Promise<void> {
    const menu = $(tpl('ai-add-menu'), '.menu');
    [...menu.querySelectorAll<HTMLElement>('.mi')].forEach((mi, i) => { mi.dataset.act = KINDS[i]; });
    await present(menu, opener, below(opener), act => { openForm({ kind: act as AiProviderKind }); }).catch(() => {});
  }

  // ---- Claude Code (your own install): the block between the providers and the plugins; present only while the build carries it ----

  function claudeSlab(v: AiSettingsView): HTMLElement {
    const slab = $(tpl('ai-claude'), '.slab');
    const on_ = v.claudeCli.enabled;
    const ask = on_ && claudeOffAsk;
    const open = !on_ && claudeConsent;
    slab.dataset.state = ask ? 'off-confirm' : open ? 'consent' : on_ ? 'on' : 'off';
    const head = slab.firstElementChild as HTMLElement;
    const tog = $(head, '[data-t="ai-claude-toggle"]');
    tog.classList.toggle('on', on_);
    press(tog, () => { if (on_) { if (!claudeOffAsk) claudeAskAt = performance.now(); claudeOffAsk = true; focusNext = 'claude-keep'; } else { if (!claudeConsent) { claudeAskAt = performance.now(); claudeConsentErr = false; } claudeConsent = true; focusNext = 'claude-cancel'; } render(); }); // the answer that does something is never the focused one
    tog.setAttribute('role', 'switch'); // `press` sets role=button
    tog.setAttribute('aria-checked', String(on_));
    tog.dataset.focus = 'claude-toggle';
    if (on_) $(head, '.sp').before($(tpl('ai-claude-state'), '.tag'));
    if (ask) { // the board's turn-off question has no introduction line
      $(slab, '[data-t="ai-claude-intro"]').remove();
      const q = $(tpl('ai-claude-off-confirm'), '.cfm-in');
      slab.append(q);
      const yes = $(q, '[data-t="ai-claude-off-yes"]');
      const keep = $(q, '[data-t="ai-claude-off-keep"]');
      yes.dataset.focus = 'claude-off-yes';
      keep.dataset.focus = 'claude-keep';
      pressArmed(yes, () => { claudeOffAsk = false; focusNext = 'claude-toggle'; results.delete(CLAUDE_ID); claudePathBad = null; quiet(call('ai.claudeCli.disable', {})); }, claudeAskAt);
      press(keep, () => { claudeOffAsk = false; focusNext = 'claude-toggle'; render(); });
      return slab;
    }
    if (open) {
      const c = $(tpl('ai-claude-consent'), '.cfm-in');
      slab.append(c);
      const accept = $(c, '[data-t="ai-claude-accept"]');
      const cancel = $(c, '[data-t="ai-claude-cancel"]');
      accept.dataset.focus = 'claude-accept';
      cancel.dataset.focus = 'claude-cancel';
      pressArmed(accept, () => { void turnOn('', false); }, claudeAskAt);
      press(cancel, () => { claudeConsent = false; claudeConsentErr = false; focusNext = 'claude-toggle'; render(); });
      if (claudeConsentErr) c.after($(tpl('ai-claude-path-error'), '.err')); // the board ties this sentence to a refused ai.claudeCli.enable
    }
    if (!on_) return slab;
    const plugins = $(tpl('ai-claude-fld-plugins'), '.fld');
    // The note quotes the label the Provider menu shows: while Claude Code is on that is "All providers except Claude Code".
    textAfterIcon($(plugins, '[data-t="ai-claude-plugins-note"]'), `A plugin uses it only when you choose “${CLAUDE_NAME}” for that plugin. “Default” and “${allLabel(v)}” never include it.`);
    slab.append(claudeProgram(v), claudeConnection(), $(tpl('ai-claude-fld-models'), '.fld'), plugins, $(tpl('ai-claude-fld-privacy'), '.fld'));
    return slab;
  }

  /** The host has taken `sent` from the field `key`: it is no unsaved text any more. A text typed on since then stays. */
  function sentOut(key: string, sent: string): void {
    const input = fieldsNow().get(key);
    if (input?.value.trim() === sent) settled(input);
  }

  /** Turn on, or change the path (the host keeps the first consent time): the switch and the field follow the view the host sends back. */
  async function turnOn(path: string, changePath: boolean): Promise<boolean> {
    if (changePath && !view?.claudeCli.enabled) { render(); return false; } // turned off meanwhile: a path save must not turn it on again without the consent
    let r: HostCalls['ai.claudeCli.enable']['result'];
    try { r = await call('ai.claudeCli.enable', { path }); } catch { r = { ok: false, reason: 'bad_params' }; }
    if (gone) return false;
    if (r.ok) { claudeConsent = false; claudeConsentErr = false; claudePathBad = null; focusNext = null; results.delete(CLAUDE_ID); if (changePath) sentOut('claude-path', path); await refresh(); return true; }
    if (changePath) claudePathBad = path; // the switch and the saved path stay as they were
    else claudeConsentErr = true; // the consent box stays open with the refusal under it
    render();
    return false;
  }

  function claudeProgram(v: AiSettingsView): HTMLElement {
    const fld = $(tpl('ai-claude-fld-program'), '.fld');
    const inp = $(fld, '[data-t="ai-claude-path"]');
    const saved = v.providers.find(p => p.id === CLAUDE_ID)?.baseUrl ?? '';
    const input = realInput(inp, { key: 'claude-path', label: 'Path to Claude Code', value: claudePathBad ?? saved, placeholder: 'Found on PATH' });
    input.dataset.focus = 'claude-path';
    const save = $(fld, '[data-t="ai-claude-path-save"]');
    save.dataset.focus = 'claude-path-save';
    const go = (): void => { void turnOn(input.value.trim(), true); };
    press(save, go);
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
    if (claudePathBad !== null) {
      inp.classList.add('f'); // the board marks the refused path's field (the focus ring class stays on after the blur)
      input.addEventListener('blur', () => { inp.classList.add('f'); });
      $(fld, '.row').after($(tpl('ai-claude-path-error'), '.err'));
    }
    return fld;
  }

  function claudeConnection(): HTMLElement {
    const fld = $(tpl('ai-claude-fld-connection'), '.fld');
    const row = $(fld, '.row');
    let test = $(row, '[data-t="ai-test"]');
    const r = results.get(CLAUDE_ID);
    if (r?.busy) { const busy = $(tpl('ai-test-btn-busy'), '.btn'); test.replaceWith(busy); test = busy; }
    else { test.dataset.focus = 'claude-test'; press(test, () => { void runTest(CLAUDE_ID); }); }
    if (r) {
      const line = r.busy ? $(tpl('ai-test-busy'), '.stl') : lineFor(r.reason, r.text, fix => { if (fix === 'path') { focusNext = 'claude-path'; render(); } });
      if (!r.busy && (r.reason === 'ok' || FIX[r.reason] !== 'path')) line.querySelector('.lnk')?.remove(); // only "Edit path" can do something here: a key or address link would be dead
      row.after(line);
    }
    return fld;
  }

  // ---- plugins

  function waitingSlab(v: AiSettingsView): HTMLElement {
    const slab = $(tpl('ai-plugins-wait'), '.slab');
    const proto = $(tpl('ai-plugin-waiting'), '.hr');
    slab.append(...v.plugins.map(p => {
      const row = proto.cloneNode(true) as HTMLElement;
      setColor($(row, '.pn2'), p.colorClass);
      setLabel($(row, '.pn2'), p.name);
      return row;
    }));
    return slab;
  }

  function pluginsSlab(v: AiSettingsView): HTMLElement {
    const slab = $(tpl(narrow ? 'ai-plugins-narrow' : 'ai-plugins'), '.slab');
    turnsSeq = 0;
    if (narrow) slab.append(...v.plugins.map(p => narrowPluginRow(p, v)));
    else {
      const table = $(tpl('ai-plugins-table'), '.tbl');
      for (const p of v.plugins) table.append(...pluginCells(p, v));
      slab.append(table);
    }
    if (v.plugins.some(p => turnsOf(p) !== null)) slab.append($(tpl('ai-turns-note'), '.note')); // under the table, as the board has it
    slab.append($(tpl('ai-switch-note'), '.stl'));
    slab.append(notes(v));
    slab.append($(tpl('ai-cap-note'), '.note'));
    return slab;
  }

  /** "All providers" never includes Claude Code (by name only), so the label says so while it is on. The board has no wording for it: logged in docs/open_design_sync/divergence.md. */
  const allLabel = (v: AiSettingsView): string => (v.claudeCli.enabled ? 'All providers except Claude Code' : 'All providers');

  /** The label of a plugin's provider choice: Default (name), All providers, or the provider's name. */
  function policyLabel(p: PluginAiRow, v: AiSettingsView): string {
    if (p.policy.providers === 'all') return allLabel(v);
    const named = p.policy.providers === 'default' ? undefined : v.providers.find(x => x.id === p.policy.providers);
    if (named) return p.policy.providers === CLAUDE_ID && p.claudeCodeUnavailable ? `${named.name}, not available for this plugin` : named.name;
    return `Default (${v.providers.find(x => x.id === v.defaultProvider)?.name ?? 'none'})`;
  }

  function wireToggle(tog: HTMLElement, p: PluginAiRow): void {
    const on_ = p.state === 'allowed';
    tog.classList.toggle('on', on_);
    tog.setAttribute('aria-label', `AI for ${p.name}`);
    tog.dataset.focus = `tog-${p.pluginId}`;
    press(tog, () => {
      if (busyPlugins.has(p.pluginId)) return;
      busyPlugins.add(p.pluginId);
      // Off revokes at once (no confirm here). On asks the host, which opens its permission prompt: the switch stays off until the host says it changed.
      const done = on_ ? call('privacy.revoke', { pluginId: p.pluginId, kind: 'ai' }) : call('privacy.allow', { pluginId: p.pluginId, kinds: ['ai'] });
      quiet(done.finally(() => { busyPlugins.delete(p.pluginId); }));
    });
    tog.setAttribute('role', 'switch'); // `press` sets role=button
    tog.setAttribute('aria-checked', String(on_));
  }

  function wireProvider(sel: HTMLElement, p: PluginAiRow, v: AiSettingsView): void {
    const label = policyLabel(p, v);
    sel.setAttribute('aria-label', `Provider for ${p.name}`);
    sel.setAttribute('aria-haspopup', 'menu');
    sel.title = label;
    (sel.firstElementChild as HTMLElement).textContent = label;
    sel.dataset.focus = `sel-${p.pluginId}`;
    press(sel, () => { void openProviderMenu(sel, p, v); });
  }

  async function openProviderMenu(from: HTMLElement, p: PluginAiRow, v: AiSettingsView): Promise<void> {
    const menu = $(tpl('ai-plugin-menu'), '.menu');
    setLabel($(menu, '.mh'), `Provider for ${p.name}`);
    fillMenu(menu, [
      { label: `Default (${v.providers.find(x => x.id === v.defaultProvider)?.name ?? 'none'})`, act: 'default', on: p.policy.providers === 'default' },
      { label: allLabel(v), act: 'all', on: p.policy.providers === 'all' },
      ...normalOf(v).map(x => ({ label: x.name, act: x.id, on: p.policy.providers === x.id })),
      ...(v.claudeCli.enabled && !p.claudeCodeUnavailable ? [{ label: CLAUDE_NAME, act: CLAUDE_ID, on: p.policy.providers === CLAUDE_ID, hook: 'ai-plugin-menu-claude' }] : []), // under its own line: it is chosen by name only
    ], normalOf(v).length > 0 && v.claudeCli.enabled && !p.claudeCodeUnavailable ? [1, 1 + normalOf(v).length] : [1]);
    await present(menu, from, below(from), act => { quiet(call('ai.plugin.set', { pluginId: p.pluginId, policy: { providers: act } })); }).catch(() => {});
  }

  /** A plugin's six cells of the table (wide window). The first carries the row's hook and `data-state`; every cell names its plugin. */
  function pluginCells(p: PluginAiRow, v: AiSettingsView): HTMLElement[] {
    const c = [...tpl('ai-plugin-cells').children] as HTMLElement[];
    const name = $(c[0], '.pn2');
    setColor(name, p.colorClass);
    setLabel(name, p.name);
    c[0].dataset.state = p.state;
    wireToggle($(c[1], '.tog'), p);
    wireProvider($(c[2], '.sel'), p, v);
    if (p.state === 'revoked') c[2].style.opacity = '.55'; // only the provider choice is dimmed: the switch and the numbers keep full contrast
    fillUsage(c[3], p.week);
    fillUsage(c[4], p.month);
    const cap = p.state === 'revoked' ? $(tpl('ai-state-off'), 'div') : capCell(p, v);
    c.push(cap);
    const turns = turnsLineOf(p);
    if (turns) c.push(turns); // the line spans the table: the table keeps its six columns
    for (const cell of c) cell.dataset.plugin = p.pluginId;
    return c;
  }

  /** "41 requests", a line break, then the cost (and the Partial tag under it). */
  function fillUsage(cell: HTMLElement, u: AiUsageRow): void {
    cell.replaceChildren(document.createTextNode(requests(u.requests)), document.createElement('br'));
    if (u.requests > 0 && u.costUsd === null) cell.append($(tpl('ai-no-price'), '[data-t="ai-no-price"]'));
    else cell.append(document.createTextNode(costWord(u)));
    if (u.requests > 0 && partial(u)) cell.append(document.createElement('br'), $(tpl('ai-cost-partial'), '.tag'));
    if (u.requests > 0 && u.cli) cell.append(document.createElement('br'), $(tpl('ai-estimated'), '.tag')); // Claude Code reports no exact token counts (`estimated` alone also covers a provider that reported none: no tag, the tooltip names Claude Code)
  }

  /** The cap the player set last while its save or its view is on the way, else the one in the view. */
  const capShown = (p: PluginAiRow): number | null => capVals.shown(p.pluginId, p.policy.capTokens);

  /** Sends the new cap alone: the row on the page may hold an old provider. */
  function setCap(p: PluginAiRow, cap: number | null): void {
    const sent = capVals.send(p.pluginId, cap);
    const answered = (): void => { if (sent.last() && !gone) void refresh(sent.done); }; // the host stores in the order of the calls: only the last answer counts
    call('ai.plugin.set', { pluginId: p.pluginId, policy: { capTokens: cap } }).then(() => { sent.saved(); answered(); }, answered);
  }

  /** The cap cell: the field with its meter and line, or "No cap" with Set a cap while no cap is set. */
  function capCell(p: PluginAiRow, v: AiSettingsView): HTMLElement {
    if (capShown(p) === null && !capEdit.has(p.pluginId)) {
      const cell = $(tpl('ai-cap-none'), 'div');
      const set = $(cell, '[data-t="ai-cap-set"]');
      set.dataset.focus = `capset-${p.pluginId}`;
      press(set, () => { capEdit.add(p.pluginId); focusNext = `cap-${p.pluginId}`; render(); });
      return cell;
    }
    const cell = $(tpl('ai-cap-cell'), 'div');
    capBody(cell, p, v);
    return cell;
  }

  /** Fills a cap block (the cell's, or the narrow row's): the field, its meter, the line under it and the error line. */
  function capBody(box: HTMLElement, p: PluginAiRow, v: AiSettingsView): void {
    const inp = $(box, '[data-t="ai-cap"]');
    let last = capShown(p); // the cap the player set last: another one typed while its answer is on the way is saved too
    const input = realInput(inp, { key: `cap-${p.pluginId}`, label: `Monthly cap in tokens for ${p.name}`, value: last === null ? '' : groups(last), mode: 'numeric' });
    input.dataset.focus = `cap-${p.pluginId}`;
    let done = false;
    const commit = (): void => {
      if (done) return;
      done = true;
      settled(input);
      const raw = input.value.replace(/[\s,]/g, '');
      const cap = raw === '' ? null : /^\d{1,15}$/.test(raw) && Number(raw) > 0 && Number.isSafeInteger(Number(raw)) ? Number(raw) : undefined;
      capEdit.delete(p.pluginId);
      if (cap === undefined) { capErr.add(p.pluginId); capEdit.add(p.pluginId); input.blur(); render(); return; }
      capErr.delete(p.pluginId);
      if (cap === last) { input.blur(); render(); return; }
      last = cap;
      input.blur();
      setCap(p, cap);
    };
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
      else if (e.key === 'Escape') { e.preventDefault(); done = true; settled(input); capEdit.delete(p.pluginId); capErr.delete(p.pluginId); input.blur(); render(); }
    });
    input.addEventListener('input', () => { done = false; });
    input.addEventListener('blur', () => {
      if (done || drawing) return;
      if (input.value.replace(/[\s,]/g, '') !== (last === null ? '' : String(last))) { commit(); return; }
      settled(input);
      // Nothing to save. Only an empty field that Set a cap opened, or an error line, goes away; else the field stays as it is, and nothing is redrawn.
      const open = capEdit.delete(p.pluginId), wrong = capErr.delete(p.pluginId);
      if (open || wrong) { done = true; queueMicrotask(render); }
    });
    const used = $(box, '[data-t="ai-cap-used"]');
    const meter = $(box, '[data-t="ai-cap-meter"]');
    const cap = p.policy.capTokens;
    if (cap === null || last === null) { // a field just opened by Set a cap: nothing used against it yet
      meter.remove();
      used.remove();
    } else {
      const pct = p.pct ?? 0;
      const warn = pct >= 80 && !p.stopped;
      $(meter, 'i').style.width = `${pct}%`;
      meter.style.setProperty('--mc', p.stopped ? 'var(--c-bad)' : warn ? 'var(--c-warn)' : 'var(--c-ice)');
      used.replaceChildren();
      const line = capLine(p);
      if (p.stopped) {
        used.append($(tpl('ai-state-stop'), '.tag'), document.createTextNode(` ${line}`), document.createElement('br'), document.createTextNode(`Stopped at cap, resets ${fmtDay(v.resetsOn)} · `));
        const raise = $(tpl('ai-raise-cap'), '.lnk');
        raise.dataset.focus = `raise-${p.pluginId}`;
        press(raise, () => { focusCap(p.pluginId); });
        used.append(raise);
      } else if (warn) {
        const w = $(tpl('ai-state-warn'), 'span');
        w.textContent = `${pct} %`;
        used.append(w, document.createTextNode(` · ${line}`));
      } else used.append(document.createTextNode(`${pct} % · ${line}`));
    }
    if (capErr.has(p.pluginId)) {
      inp.style.borderColor = 'var(--c-bad)';
      input.setAttribute('aria-invalid', 'true');
      inp.parentElement!.after($(tpl('ai-cap-error'), '.err')); // under the field's line
    }
  }

  const focusCap = (id: string): void => {
    const input = page.querySelector<HTMLInputElement>(`[data-plugin="${CSS.escape(id)}"] [data-t="ai-cap"] input, [data-t="ai-plugin-row-narrow"][data-plugin="${CSS.escape(id)}"] [data-t="ai-cap"] input`);
    if (input) { input.focus(); input.select(); }
  };

  /** The "Turns per ask" line of the row of a plugin that provides AI Chat's interface (null for any other row): label, the typed field, hint. Only AI off disables it, never the provider. */
  function turnsLineOf(row: PluginAiRow): HTMLElement | null {
    const inView = turnsOf(row);
    const p = inView === null ? row : { ...row, askTurns: turnVals.savedOr(row.pluginId, inView) }; // the row with the number the host saved last, also when the view does not have it yet
    const cur = turnsOf(p);
    if (cur === null) return null;
    const line = $(tpl(narrow ? 'ai-turns-line-narrow' : 'ai-turns-line'), '[data-t="ai-turns-line"]');
    line.dataset.plugin = p.pluginId;
    const host = $(line, '[data-t="ai-plugin-turns"]');
    let hint = $(line, '[data-t="ai-plugin-turns-hint"]');
    const id = turnsSeq++ === 0 ? hint.id : `${hint.id}-${turnsSeq - 1}`;
    hint.id = id;
    // The board draws the field as a span; the page puts a real input in it and moves the spinbutton semantics (and the label, the description, the title) onto the input.
    const set = turnVals.shown(p.pluginId, cur);
    const input = realInput(host, { label: `Turns per ask for ${p.name}`, key: `turns-${p.pluginId}`, value: String(set), mode: 'numeric' });
    for (const a of ['role', 'aria-valuemin', 'aria-valuemax', 'aria-valuenow', 'title']) { input.setAttribute(a, host.getAttribute(a) ?? ''); host.removeAttribute(a); }
    host.removeAttribute('aria-describedby');
    input.setAttribute('aria-describedby', id);
    input.setAttribute('aria-valuenow', String(set));
    input.title = `Turns per ask: ${set}, a whole number from 1 to 30`;
    input.dataset.focus = `turns-${p.pluginId}`;
    const off = p.state === 'revoked';
    const got = turnsResult.get(p.pluginId);
    if (off) {
      hint.textContent = TURNS_OFF_HINT;
      host.parentElement!.style.opacity = '.55';
      host.setAttribute('aria-disabled', 'true');
      input.setAttribute('aria-disabled', 'true');
      input.readOnly = true;
      return line;
    }
    if (got?.kind === 'failed') {
      const bad = $(tpl('ai-plugin-turns-error'), '[data-t="ai-plugin-turns-error"]');
      bad.id = id;
      textAfterIcon(bad, turnsFailed(cur));
      hint.replaceWith(bad);
      hint = bad;
    } else if (got?.kind === 'saved' && got.n === cur) {
      const ok = $(tpl('ai-plugin-turns-saved'), '[data-t="ai-plugin-turns-saved"]');
      ok.id = id;
      textAfterIcon(ok, turnsSaved(cur));
      hint.replaceWith(ok);
      hint = ok;
    }
    let shown: HTMLElement = hint; // what stands in the hint's place: the rule, a result line, or the refusal
    const base = hint;
    const field = turnsField(set, {
      send: n => { input.value = String(n); settled(input); setTurns(p, n); }, // sent: the next drawing shows the host's answer
      view: v => {
        input.value = v.value;
        if (!v.refused) input.setAttribute('aria-valuenow', String(parseTurnsInput(v.value) ?? cur));
        host.style.borderColor = v.refused ? 'var(--c-bad)' : '';
        if (v.refused) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
        let next = base;
        if (v.refused) {
          next = $(tpl('ai-plugin-turns-error'), '[data-t="ai-plugin-turns-error"]');
          next.id = id;
          textAfterIcon(next, TURNS_REFUSED);
        }
        if (next !== shown) { shown.replaceWith(next); shown = next; }
      },
    });
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); field.enter(input.value); }
      else if (e.key === 'Escape') { e.preventDefault(); field.escape(); }
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); field.step(input.value, e.key === 'ArrowUp' ? 1 : -1); } // edits the text only (the view writes the number and clears a refusal: border, aria-invalid, the refusal line); Enter or blur commits
    });
    input.addEventListener('input', () => { input.setAttribute('aria-valuenow', String(parseTurnsInput(input.value) ?? cur)); });
    input.addEventListener('blur', () => { if (!drawing) field.blur(input.value); });
    fieldInfo.get(input)!.mark = () => { if (parseTurnsInput(input.value) === null) field.enter(input.value); }; // refused again, nothing sent; a good number typed over the refused one waits for the player
    return line;
  }

  /** Sends the new value; the line that replaces the hint is the host's answer (saved, or failed with the field back on the old number). */
  function setTurns(p: PluginAiRow, n: AskTurns): void {
    const sent = turnVals.send(p.pluginId, n);
    turnsResult.delete(p.pluginId);
    const answered = (got: { kind: 'saved'; n: AskTurns } | { kind: 'failed' }): void => {
      if (sent.last() && !gone) void refresh(() => { if (sent.last()) { sent.done(); turnsResult.set(p.pluginId, got); } }); // the host stores in the order of the calls: only the last answer counts
    };
    call('ai.plugin.set', { pluginId: p.pluginId, policy: { askTurns: n } }).then(() => { sent.saved(); answered({ kind: 'saved', n }); }, () => answered({ kind: 'failed' }));
  }

  /** One plugin as a row (narrow window): switch, provider, use in one line, then the cap block. */
  function narrowPluginRow(p: PluginAiRow, v: AiSettingsView): HTMLElement {
    const row = $(tpl('ai-plugin-row-narrow'), '.hr');
    row.dataset.state = p.state;
    row.dataset.plugin = p.pluginId;
    const name = $(row, '.pn2');
    setColor(name, p.colorClass);
    setLabel(name, p.name);
    wireToggle($(row, '.tog'), p);
    const sel = $(row, '.sel');
    wireProvider(sel, p, v);
    const word = (u: AiUsageRow): string => `${requests(u.requests)}, ${costWord(u)}${u.requests > 0 && partial(u) ? ' (partial)' : ''}`;
    $(row, ':scope > .num').textContent = `Week ${word(p.week)} · month ${word(p.month)}`;
    const box = $(row, ':scope > div[style="width:100%"]');
    if (p.state === 'revoked') box.replaceChildren($(tpl('ai-state-off'), '[data-t="ai-state-off"]'));
    else if (capShown(p) === null && !capEdit.has(p.pluginId)) {
      const none = $(tpl('ai-cap-none'), 'div > div');
      const set = $(none, '[data-t="ai-cap-set"]');
      set.dataset.focus = `capset-${p.pluginId}`;
      press(set, () => { capEdit.add(p.pluginId); focusNext = `cap-${p.pluginId}`; render(); });
      box.replaceChildren(none);
    } else capBody(box, p, v);
    const turns = turnsLineOf(p);
    if (turns) row.append(turns);
    return row;
  }

  /** The notes under the table: the bell note (with the plugins at 80 % or more), and a note per plugin stopped at its cap. */
  function notes(v: AiSettingsView): HTMLElement {
    const box = $(tpl('ai-notes'), '.g2c');
    const warn = v.plugins.filter(p => p.state === 'allowed' && !p.stopped && p.pct !== null && p.pct >= 80);
    const bell = $(box, '[data-t="ai-bell-note"] span');
    bell.textContent = `At 80 % of a cap you get one notice that month. At 100 % the plugin’s AI calls stop until the cap resets on ${fmtDay(v.resetsOn)} or you raise it.${warn.length > 0 ? ` ${warn.map(p => `${p.name} is at ${p.pct} %`).join(', ')}.` : ''}`;
    const proto = $(box, '[data-t="ai-stop-note"]');
    const stopped = v.plugins.filter(p => p.state === 'allowed' && p.stopped);
    proto.remove();
    for (const p of stopped) {
      const note = proto.cloneNode(true) as HTMLElement;
      const span = $(note, ':scope > span');
      $(span, 'b').textContent = `${p.name} stopped at its cap`;
      const text = [...span.childNodes].find(n => n.nodeType === Node.TEXT_NODE);
      if (text) text.textContent = `, resets ${fmtDay(v.resetsOn)}. `;
      const raise = $(span, '[data-t="ai-raise-cap"]');
      raise.dataset.focus = `raise-note-${p.pluginId}`;
      press(raise, () => { focusCap(p.pluginId); });
      box.append(note);
    }
    return box;
  }

  // ---- prices

  const keyParts = (key: string): { kind: 'anthropic' | 'openai-compatible'; prefix: string } => {
    const at = key.indexOf(':');
    return { kind: key.slice(0, at) === 'anthropic' ? 'anthropic' : 'openai-compatible', prefix: key.slice(at + 1) };
  };
  const kindName = (k: 'anthropic' | 'openai-compatible'): string => PRICE_KINDS.find(x => x.key === k)!.label;

  function pricesSlab(v: AiSettingsView): HTMLElement {
    const slab = $(tpl('ai-prices'), '.slab');
    const entries = v.prices.entries, own = v.prices.overrides;
    const bundled = Object.keys(entries);
    const shownBundled = bundled.filter((k, i) => i < SHOWN_PRICES || k in own);
    const keys = [...shownBundled, ...Object.keys(own).filter(k => !(k in entries))];
    setLabel($(slab, '[data-t="ai-prices-asof"]'), `As of ${fmtDate(v.prices.asOf)}`);
    const add = $(slab, '[data-t="ai-price-add"]');
    add.dataset.focus = 'price-add';
    press(add, () => { priceNew = true; priceEdit = null; priceErr = null; resetAsk = null; focusNext = 'price-prefix'; render(); });
    const reset = $(slab, '[data-t="ai-prices-reset"]');
    if (!v.prices.overridden) { reset.classList.add('off'); reset.setAttribute('aria-disabled', 'true'); }
    else { reset.dataset.focus = 'price-reset'; press(reset, () => { resetAsk = performance.now(); priceNew = false; priceEdit = null; render(); }); }
    if (resetAsk !== null && v.prices.overridden) slab.append(resetConfirm(Object.keys(own).length, resetAsk));
    if (priceNew) slab.append(...newPriceRow());
    const intro = $(tpl('ai-prices-intro'), 'div');
    intro.textContent = `List prices in US dollars per million tokens, copied into the app on ${fmtDate(v.prices.asOf)}. They can be out of date, so costs are estimates. Caps count tokens, not dollars. A price applies to every model whose id starts with it, and the longest match wins.`;
    slab.append(intro);
    const table = $(tpl('ai-prices-table'), '.tbl');
    for (const key of keys) table.append(...priceCells(key, v));
    slab.append(table);
    const foot = $(tpl('ai-prices-foot'), '.stl');
    const hidden = bundled.filter(k => !shownBundled.includes(k)).length;
    textAfterIcon(foot, `Models run with Ollama are free. A model with no price here adds no cost, and its plugin’s cost carries a Partial tag.${hidden > 0 ? ` ${hidden} more bundled price${hidden === 1 ? ' is' : 's are'} hidden.` : ''}`);
    slab.append(foot);
    return slab;
  }

  function priceCells(key: string, v: AiSettingsView): HTMLElement[] {
    const { kind, prefix } = keyParts(key);
    const mine = v.prices.overrides[key] as AiPrice | undefined;
    const bundled = v.prices.entries[key] as AiPrice | undefined;
    const price = mine ?? bundled!;
    const editing = priceEdit === key;
    const c = [...tpl(editing ? 'ai-price-edit-cells' : 'ai-price-cells').children] as HTMLElement[];
    const id = $(c[0], '.mono');
    id.textContent = prefix;
    id.title = prefix;
    const sub = $(c[0], '.sub');
    const tail = editing ? ' · editing' : mine && bundled ? ` · bundled ${usd(bundled.inUsdPerMTok)} in, ${usd(bundled.outUsdPerMTok)} out` : '';
    sub.textContent = `${kindName(kind)}${tail}`;
    if (mine) c[3] = $(tpl('ai-price-yours'), 'div'); // the Yours tag of an own price in place of Bundled
    if (editing) {
      const inIn = realInput($(c[1], '.inp'), { key: `price-in:${key}`, label: `Input price in US dollars per million tokens for ${prefix}`, value: price.inUsdPerMTok.toFixed(2), mode: 'decimal' });
      const inOut = realInput($(c[2], '.inp'), { key: `price-out:${key}`, label: `Output price in US dollars per million tokens for ${prefix}`, value: price.outUsdPerMTok.toFixed(2), mode: 'decimal' });
      inIn.dataset.focus = 'price-in'; inOut.dataset.focus = 'price-out';
      const save = (): void => { void savePrice(key, inIn, inOut); };
      for (const i of [inIn, inOut]) i.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); save(); } else if (e.key === 'Escape') { e.preventDefault(); priceEdit = null; priceErr = null; render(); } });
      const [s, x] = [...c[4].querySelectorAll<HTMLElement>('.btn')];
      press(s, save);
      press(x, () => { priceEdit = null; priceErr = null; render(); });
      if (priceErr?.in) $(c[1], '.inp').style.borderColor = 'var(--c-bad)';
      if (priceErr?.out) $(c[2], '.inp').style.borderColor = 'var(--c-bad)';
    } else {
      c[1].textContent = usd(price.inUsdPerMTok);
      c[2].textContent = usd(price.outUsdPerMTok);
      const pen = $(c[4], '[data-t="ai-price-edit"]');
      pen.setAttribute('aria-label', `Edit price for ${prefix}`);
      pen.dataset.focus = `price-edit-${key}`;
      press(pen, () => { priceEdit = key; priceNew = false; priceErr = null; resetAsk = null; focusNext = 'price-in'; render(); });
    }
    return c;
  }

  const parsePrice = (raw: string): number | null => {
    const t = raw.trim();
    if (!/^(\d+\.?\d*|\.\d+)$/.test(t)) return null;
    const n = Number(t);
    return Number.isFinite(n) && n >= 0 && n <= 1_000_000 ? n : null;
  };

  async function savePrice(key: string, inIn: HTMLInputElement, inOut: HTMLInputElement): Promise<void> {
    const a = parsePrice(inIn.value), b = parsePrice(inOut.value);
    if (a === null || b === null) { priceErr = { in: a === null, out: b === null, prefix: false }; render(); return; }
    await putPrice(key, { inUsdPerMTok: a, outUsdPerMTok: b });
  }

  async function putPrice(key: string, price: AiPrice): Promise<void> {
    if (!view) return;
    const added = priceNew;
    const open = (): boolean => (added ? priceNew : priceEdit === key); // the player may have gone on to another row meanwhile: that one stays as it is
    try { await call('ai.prices.set', { prices: { [key]: price } }); } catch { if (open()) { priceErr = { in: false, out: false, prefix: true }; render(); } return; }
    if (open()) { priceEdit = null; priceNew = false; priceErr = null; }
    await refresh();
  }

  /** The Add a price entry row (above the table) with its error line and help. */
  function newPriceRow(): HTMLElement[] {
    const row = $(tpl('ai-price-new'), '.cfm-in');
    const sel = $(row, '[data-t="ai-price-kind"]');
    const setKind = (): void => { const l = kindName(priceKind); sel.title = l; (sel.firstElementChild as HTMLElement).textContent = l; };
    setKind();
    sel.setAttribute('aria-haspopup', 'menu');
    press(sel, () => { void openKindMenu(sel, k => { priceKind = k; setKind(); }); });
    const prefix = realInput($(row, '[data-t="ai-price-prefix"]'), { key: 'price-prefix', label: 'Model id or the start of one', value: '' });
    prefix.dataset.focus = 'price-prefix';
    const inIn = realInput($(row, '[data-t="ai-price-in"]'), { key: 'price-new-in', label: 'Input price in US dollars per million tokens', value: '', mode: 'decimal' });
    const inOut = realInput($(row, '[data-t="ai-price-out"]'), { key: 'price-new-out', label: 'Output price in US dollars per million tokens', value: '', mode: 'decimal' });
    inIn.dataset.focus = 'price-new-in'; inOut.dataset.focus = 'price-new-out';
    const save = (): void => {
      const p = prefix.value.trim(), a = parsePrice(inIn.value), b = parsePrice(inOut.value);
      const badPrefix = p === '' || p.length > 200 || /[\u0000-\u001f\u007f]/.test(p);
      if (badPrefix || a === null || b === null) {
        priceErr = { prefix: badPrefix, in: a === null, out: b === null };
        render();
        return;
      }
      void putPrice(`${priceKind}:${p}`, { inUsdPerMTok: a, outUsdPerMTok: b });
    };
    for (const i of [prefix, inIn, inOut]) i.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); save(); } else if (e.key === 'Escape') { e.preventDefault(); priceNew = false; priceErr = null; render(); } });
    const [s, x] = [...row.querySelectorAll<HTMLElement>(':scope > div:last-child .btn')];
    press(s, save);
    press(x, () => { priceNew = false; priceErr = null; render(); });
    const out: HTMLElement[] = [row];
    if (priceErr) {
      if (priceErr.prefix) prefix.parentElement!.style.borderColor = 'var(--c-bad)';
      if (priceErr.in) inIn.parentElement!.style.borderColor = 'var(--c-bad)';
      if (priceErr.out) inOut.parentElement!.style.borderColor = 'var(--c-bad)';
      out.push($(tpl('ai-err-price'), '.err'));
    }
    out.push($(tpl('ai-price-help'), '.hlp'));
    return out;
  }

  async function openKindMenu(from: HTMLElement, pick: (k: 'anthropic' | 'openai-compatible') => void): Promise<void> {
    const menu = $(tpl('ai-kind-menu'), '.menu');
    fillMenu(menu, PRICE_KINDS.map(k => ({ label: k.label, act: k.key, on: k.key === priceKind })));
    await present(menu, from, below(from), act => { pick(act === 'anthropic' ? 'anthropic' : 'openai-compatible'); }).catch(() => {});
  }

  function resetConfirm(n: number, shownAt: number): HTMLElement {
    const box = $(tpl('ai-prices-reset-confirm'), '.cfm-in');
    $(box, '.gr').textContent = `Reset to the bundled prices? Your ${n} price${n === 1 ? ' is' : 's are'} removed.`;
    const [go, keep] = [...box.querySelectorAll<HTMLElement>('.btn')];
    go.dataset.focus = 'price-reset-go';
    pressArmed(go, () => { resetAsk = null; quiet(call('ai.prices.set', { prices: null })); }, shownAt);
    press(keep, () => { resetAsk = null; render(); });
    return box;
  }

  // ---- the EVE data key

  function dataKeySlab(v: AiSettingsView): HTMLElement {
    const slab = $(tpl(v.dataKeySet ? 'ai-datakey-set' : 'ai-datakey-none'), '.slab');
    if (!v.dataKeySet) wireDataKeyEntry($(slab, '[data-t="ai-datakey-none"]'));
    else {
      const row = $(slab, '[data-t="ai-datakey-set"]');
      const replace = $(row, '[data-t="ai-datakey-replace"]'), remove = $(row, '[data-t="ai-datakey-remove"]');
      replace.dataset.focus = 'dk-replace';
      remove.dataset.focus = 'dk-remove';
      press(remove, () => { dkRemoveAsk = performance.now(); dkReplace = false; dkErr = null; focusNext = 'dk-remove-go'; render(); });
      if (dkRemoveAsk !== null) {
        // Remove key asks first; the confirmation takes the row's place and stays open when the delete fails.
        const ask = $(tpl('ai-datakey-remove-confirm'), '.cfm-in');
        const [go, keep] = [...ask.querySelectorAll<HTMLElement>('.btn')];
        go.dataset.focus = 'dk-remove-go';
        pressArmed(go, () => { void saveDataKey(null); }, dkRemoveAsk);
        press(keep, () => { dkRemoveAsk = null; dkErr = null; focusNext = 'dk-remove'; render(); });
        row.replaceWith(ask);
        if (dkErr === 'delete') ask.after($(tpl('ai-key-delete-error'), '.err'));
      } else if (dkReplace) {
        // The key stays listed with Replace key off and Remove key at hand; the entry row opens under it.
        replace.classList.add('off');
        replace.setAttribute('aria-disabled', 'true');
        const entry = $(tpl('ai-datakey-replace-row'), '.cfm-in');
        row.after(entry);
        wireDataKeyEntry(entry, () => { dkReplace = false; dkErr = null; focusNext = 'dk-replace'; render(); });
      } else press(replace, () => { dkReplace = true; dkErr = null; focusNext = 'dk-input'; render(); });
    }
    if (dkErr === 'keychain' || dkErr === 'bad') slab.append($(tpl(dkErr === 'bad' ? 'ai-datakey-error-bad' : 'ai-datakey-error'), '.err'));
    return slab;
  }

  /** The entry for a data key: the field (write-only, a password input), Save key, and Cancel when the entry replaces a key. */
  function wireDataKeyEntry(entry: HTMLElement, cancel?: () => void): void {
    const input = realInput($(entry, '[data-t="ai-datakey-input"]'), { key: 'dk-input', label: 'EVE data key', type: 'password', placeholder: 'Paste your data key' });
    input.dataset.focus = 'dk-input';
    const save = $(entry, '[data-t="ai-datakey-save"]');
    const go = (): void => { const k = input.value.trim(); if (k !== '') void saveDataKey(k); };
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } else if (e.key === 'Escape' && cancel) { e.preventDefault(); cancel(); } });
    save.dataset.focus = 'dk-save';
    press(save, go);
    const no = entry.querySelector<HTMLElement>('[data-t="ai-datakey-cancel"]');
    if (no && cancel) { no.dataset.focus = 'dk-cancel'; press(no, cancel); }
  }

  async function saveDataKey(key: string | null): Promise<void> {
    let r: HostCalls['ai.dataKey.set']['result'];
    try { r = await call('ai.dataKey.set', { key }); } catch { r = { ok: false, reason: 'bad_params' }; }
    if (gone) return;
    const input = key === null ? undefined : fieldsNow().get('dk-input'); // the field may have been redrawn since the press
    if (input && input.value.trim() === key && (r.ok || r.reason !== 'keychain_unavailable')) input.value = ''; // saved, or refused for what it is; a locked keychain does not cost the typed key
    if (r.ok) { dkErr = null; dkReplace = false; dkRemoveAsk = null; }
    else dkErr = key === null ? 'delete' : r.reason === 'keychain_unavailable' ? 'keychain' : 'bad'; // a failed remove keeps its confirmation open
    pendingRender = false;
    input?.blur();
    await refresh();
    render();
  }

  // ---- the provider form -------------------------------------------------------------------------------------------------------------------------

  let formNodes: Node[] = [];
  let keyInput: HTMLInputElement | null = null;
  let formEls: { slab: HTMLElement; name: HTMLElement; url: HTMLElement; key: HTMLElement; trust: HTMLElement | null; models: HTMLElement; def: HTMLElement; foot: HTMLElement; urlInput: HTMLInputElement } | null = null;
  let keySig = '';

  function openForm(o: { id?: string; kind?: AiProviderKind; replace?: boolean; focus?: 'url' }): void {
    if (gone) return;
    const p = providerOf(o.id ?? null);
    const kind = p?.kind ?? o.kind ?? 'openai-compatible';
    const f: Form = {
      id: p?.id ?? null, kind, name: p?.name ?? START[kind].name, url: p?.baseUrl ?? START[kind].url, models: structuredClone(p?.models ?? []), defaultModel: p?.defaultModel ?? null,
      trusted: p?.trusted ?? false, needsTrust: false, replace: o.replace === true && p?.hasKey === true, showAll: false, filter: '', cut: false, adding: false, addErr: null, confirmKey: false, confirmRemove: null,
      err: null, busy: false, writing: false, fetching: false, fetchRes: null,
    };
    form = f;
    takeOut(nodes);
    nodes = [];
    for (const h of heads) h.hidden = true;
    page.dataset.t = 'ai-form';
    drawForm(o.replace === true && !f.replace ? 'key' : o.focus);
  }

  function closeForm(): void {
    if (!form) return;
    form = null;
    keyInput = null;
    formEls = null;
    takeOut(formNodes);
    formNodes = [];
    for (const h of heads) h.hidden = false;
    page.dataset.t = 'ai-page';
    render();
  }

  const saved = (): AiProviderView | undefined => providerOf(form?.id ?? null);

  /** The trust a key-only save sends: the provider's own, as saved. The unsaved box of the form is read only after the host asked for it (needs_trust). */
  const keyTrust = (p: AiProviderView): boolean => (form?.needsTrust === true ? form.trusted || p.trusted : p.trusted);
  /** The entry the host stores for a provider as it is saved now (a key change leaves the other edits for the form's own Save). */
  const storedEntry = (p: AiProviderView, trusted: boolean): SaveParams['entry'] =>
    ({ id: p.id, kind: p.kind, name: p.name, baseUrl: p.baseUrl, models: p.models, defaultModel: p.defaultModel, trusted });

  function drawForm(focus?: 'url' | 'key'): void {
    const f = form!;
    const head = $(tpl('ai-form-head'), '.sph');
    $(head, '[data-t="ai-form-back"]').dataset.focus = 'form-back';
    press($(head, '[data-t="ai-form-back"]'), closeForm);
    setIconOf(head.querySelector(':scope > svg.l')!, KIND_ICON[f.kind]);
    $(head, '.pname').textContent = f.id === null ? `New ${KIND_LABEL[f.kind]} provider` : f.name;
    $(head, '.psub').textContent = f.id === null ? 'not saved yet' : `${KIND_LABEL[f.kind]} · saved`;
    const slab = $(tpl('ai-form-slab'), '.slab');
    const nameFld = $(slab, '.fld');
    const nameInput = realInput($(nameFld, '[data-t="ai-name"]'), { key: 'name', label: 'Name', value: f.name });
    nameInput.dataset.focus = 'name';
    nameInput.addEventListener('input', () => { f.name = nameInput.value; });
    const urlFld = $(tpl('ai-fld-url'), '.fld');
    const urlInput = realInput($(urlFld, '[data-t="ai-url"]'), { key: 'url', label: 'Address', value: f.url });
    urlInput.dataset.focus = 'url';
    urlInput.addEventListener('input', () => { f.url = urlInput.value; if (f.needsTrust || f.trusted) refreshTrust(); });
    for (const i of [nameInput, urlInput]) i.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); void saveForm(); } });
    formEls = { slab, name: nameFld, url: urlFld, key: document.createElement('div'), trust: null, models: document.createElement('div'), def: document.createElement('div'), foot: document.createElement('div'), urlInput };
    formNodes = [head, slab];
    page.append(...formNodes);
    keySig = '';
    refreshKey(true);
    refreshTrust();
    refreshModels();
    refreshDefault();
    refreshFoot();
    paintErrors();
    if (focus === 'url') urlInput.focus();
    else if (focus === 'key') keyInput?.focus();
    else (f.id === null ? nameInput : head.querySelector<HTMLElement>('[data-t="ai-form-back"]'))!.focus({ preventScroll: true });
  }

  /** Puts the form's parts in the slab in the board's order. The name and address fields (and the key field while it is not redrawn) keep their inputs. */
  function assemble(): void {
    const e = formEls!, f = form!;
    const tail: HTMLElement[] = [];
    if (f.err === 'params') tail.push($(tpl('ai-err-params'), '.err'));
    if (f.confirmRemove !== null) tail.push(...removeConfirm(f.confirmRemove));
    const kept = redraw(() => { e.slab.replaceChildren(e.name, e.url, e.key, ...(e.trust ? [e.trust] : []), e.models, e.def, ...tail, e.foot); });
    if (kept.field) { kept.field.focus({ preventScroll: true }); kept.caret(); }
    fitFields();
  }

  /** The narrow board: a 180 px label column and one value column. */
  function fitFields(): void {
    for (const fld of formEls!.slab.querySelectorAll<HTMLElement>('.fld')) fld.style.gridTemplateColumns = narrow ? NARROW_COLS : '';
  }

  /** The address field's mark and message: `bad` with the trust or the address line in place of the help. */
  function paintErrors(): void {
    const f = form!, e = formEls!;
    const fc = $(e.url, '.fc');
    for (const old of fc.querySelectorAll('.err')) old.remove();
    const bad = f.err === 'trust' || f.err === 'url';
    e.url.classList.toggle('bad', bad);
    const hlp = fc.querySelector('.hlp');
    if (bad) { hlp?.remove(); fc.append($(tpl(f.err === 'trust' ? 'ai-err-trust' : 'ai-err-url'), '.err')); }
    else if (!hlp) fc.append($(tpl('ai-fld-url'), '.hlp'));
    assemble();
  }

  function syncForm(): void {
    const f = form!;
    if (f.id !== null && !saved()) { closeForm(); return; }
    const p = saved();
    const sig = `${p?.hasKey}|${f.id !== null && pendingKey.has(f.id)}`;
    if (sig !== keySig) refreshKey(false);
  }

  // ---- key

  function refreshKey(first: boolean): void {
    const f = form!, e = formEls!, p = saved();
    const pending = f.writing || (f.id !== null && pendingKey.has(f.id));
    keySig = `${p?.hasKey}|${f.id !== null && pendingKey.has(f.id)}`;
    let fld: HTMLElement;
    keyInput = null;
    if (pending) {
      fld = $(tpl('ai-fld-key-new'), '.fld');
      $(fld, '.fc').replaceChildren($(tpl('ai-key-pending'), '.stl'));
    } else if (f.err === 'keyreq' && p?.hasKey) {
      // The address origin changed and no key was typed: the saved key is never sent to the new host. The key is asked for again; Save stays enabled.
      fld = $(tpl('ai-fld-key-required'), '.fld');
      keyInput = realInput($(fld, '[data-t="ai-key"]'), { key: 'key', label: `Key for ${f.name}`, type: 'password', placeholder: 'Paste the key' });
      keyInput.dataset.focus = 'key';
      keyInput.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); void saveForm(); } });
    } else if (f.err === 'keybad' && !f.replace) {
      // The host refused the typed key (not the keychain): the field is back with the reason, whether the provider had a key or not.
      fld = $(tpl('ai-fld-key-bad'), '.fld');
      keyInput = realInput($(fld, '[data-t="ai-key"]'), { key: 'key', label: f.id === null ? 'Key' : `Key for ${f.name}`, type: 'password', placeholder: 'Paste the key' });
      keyInput.dataset.focus = 'key';
      keyInput.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); void saveForm(); } });
    } else if (p?.hasKey && !f.replace) {
      fld = $(tpl('ai-fld-key-saved'), '.fld');
      const rep = $(fld, '[data-t="ai-key-replace"]'), rem = $(fld, '[data-t="ai-key-remove"]');
      rep.dataset.focus = 'key-replace';
      rem.dataset.focus = 'key-remove';
      press(rep, () => { f.replace = true; f.err = null; f.confirmKey = false; refreshKey(false); paintErrors(); keyInput?.focus(); });
      press(rem, () => { f.confirmKey = true; f.err = null; refreshKey(false); });
      if (f.confirmKey) $(fld, '.row').after(...keyConfirm(p));
    } else if (f.replace) {
      fld = $(tpl(f.err === 'keybad' ? 'ai-fld-key-replace-bad' : 'ai-fld-key-replace'), '.fld');
      keyInput = realInput($(fld, '[data-t="ai-key"]'), { key: 'key', label: `Key for ${f.name}`, type: 'password' });
      keyInput.dataset.focus = 'key';
      keyInput.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); void saveKeyOnly(); } });
      const [save, cancel] = [...fld.querySelectorAll<HTMLElement>('.btn')];
      save.dataset.focus = 'key-save';
      press(save, () => { void saveKeyOnly(); });
      press(cancel, () => { f.replace = false; f.err = null; refreshKey(false); paintErrors(); });
    } else {
      fld = $(tpl('ai-fld-key-new'), '.fld');
      keyInput = realInput($(fld, '[data-t="ai-key"]'), { key: 'key', label: f.id === null ? 'Key' : `Key for ${f.name}`, type: 'password', placeholder: 'Paste the key, or leave this empty if the provider needs none' });
      keyInput.dataset.focus = 'key';
      keyInput.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); void saveForm(); } });
    }
    if (f.err === 'key') $(fld, '.fc').append($(tpl('ai-key-error'), '.err'));
    e.key = fld;
    if (!first) assemble();
  }

  function keyConfirm(p: AiProviderView): HTMLElement[] {
    const f = form!;
    const box = $(tpl('ai-key-confirm-remove'), '.cfm-in');
    $(box, '.gr').textContent = `Remove the saved key for ${p.name}? Plugins that use it stop working until you add a key again.`;
    const [go, keep] = [...box.querySelectorAll<HTMLElement>('.btn')];
    go.dataset.focus = 'key-remove-go';
    pressArmed(go, () => { void removeKey(); });
    press(keep, () => { f.confirmKey = false; f.err = null; refreshKey(false); });
    return f.err === 'removekey' ? [box, $(tpl('ai-key-delete-error'), '.err')] : [box];
  }

  /** The key alone (the Save key button of Replace key): the provider as saved, with the typed key. The form's other edits wait for its own Save. */
  async function saveKeyOnly(): Promise<void> {
    const f = form!, p = saved();
    if (!p || f.busy || !keyInput) return;
    const typed = keyInput.value.trim();
    if (typed === '') return;
    f.busy = true; f.writing = true; f.err = null;
    pendingKey.add(p.id);
    refreshKey(false);
    let r: HostCalls['ai.provider.save']['result'];
    try { r = await call('ai.provider.save', { entry: storedEntry(p, keyTrust(p)), key: typed }); } catch { r = { ok: false, reason: 'bad_params' }; }
    pendingKey.delete(p.id);
    if (gone) return;
    f.busy = false; f.writing = false;
    if (!form) { void refresh(); return; }
    if (r.ok) { f.replace = false; results.delete(p.id); } else { f.err = r.reason === 'keychain_unavailable' ? 'key' : r.reason === 'bad_key' ? 'keybad' : r.reason === 'needs_trust' ? 'trust' : r.reason === 'bad_url' ? 'url' : 'params'; f.needsTrust = f.needsTrust || r.reason === 'needs_trust'; }
    await refresh();
    if (form) { refreshKey(false); refreshTrust(); paintErrors(); }
  }

  async function removeKey(): Promise<void> {
    const f = form!, p = saved();
    if (!p || f.busy) return;
    f.busy = true; f.err = null;
    let r: HostCalls['ai.provider.save']['result'];
    try { r = await call('ai.provider.save', { entry: storedEntry(p, keyTrust(p)), key: null }); } catch { r = { ok: false, reason: 'bad_params' }; }
    if (gone) return;
    f.busy = false;
    if (!form) return;
    if (r.ok) { f.confirmKey = false; results.delete(p.id); } else { f.err = r.reason === 'keychain_unavailable' ? 'removekey' : r.reason === 'needs_trust' ? 'trust' : 'params'; f.needsTrust = f.needsTrust || r.reason === 'needs_trust'; if (f.err === 'trust') f.confirmKey = false; }
    await refresh();
    if (form) { refreshKey(false); refreshTrust(); paintErrors(); }
  }

  // ---- trust

  function refreshTrust(): void {
    const f = form!, e = formEls!;
    const show = f.needsTrust || f.trusted || saved()?.trusted === true; // a saved trust stays on the form after it is unticked, so it can be ticked again
    if (!show) { e.trust = null; assemble(); return; }
    const fld = $(tpl('ai-fld-trust'), '.fld');
    const warn = $(fld, '[data-t="ai-trust-warning"]');
    if (!f.needsTrust) warn.remove();
    else if (!/^http:/i.test(f.url.trim())) warn.replaceWith($(tpl('ai-trust-warning'), '.rnote'));
    const row = $(fld, '[data-t="ai-trust"]');
    let chk = $(row, '.chk');
    if (f.trusted) { const on_ = $(tpl('ai-trust-ticked'), '.chk'); chk.replaceWith(on_); chk = on_; if (f.id !== null) $(fld, '.fc').append($(tpl('ai-trust-help'), '.hlp')); }
    chk.dataset.focus = 'trust';
    press(chk, () => { f.trusted = !f.trusted; if (f.trusted && f.err === 'trust') f.err = null; refreshTrust(); paintErrors(); formEls?.trust?.querySelector<HTMLElement>('.chk')?.focus(); });
    chk.setAttribute('role', 'checkbox'); // `press` sets role=button
    e.trust = fld;
    assemble();
  }

  // ---- models

  /** The models the filter lets through (all of them, not only the five shown): any part of an id, case aside. */
  const matching = (f: Form): AiModelView[] => {
    const q = f.filter.trim().toLowerCase();
    return q === '' ? f.models : f.models.filter(m => m.id.toLowerCase().includes(q));
  };
  const found = (f: Form): string => (f.models.length === 0 ? 'none yet' : f.filter.trim() !== '' ? `${f.models.length} found · filter typed`
    : f.models.length > SHOWN_MODELS && !f.showAll ? `${f.models.length} found · showing ${SHOWN_MODELS}` : `${f.models.length} found`);

  function ensureDefault(): void {
    const f = form!;
    if (f.defaultModel === null || !f.models.some(m => m.id === f.defaultModel)) f.defaultModel = f.models[0]?.id ?? null;
  }

  function refreshModels(): void {
    const f = form!, e = formEls!;
    const fld = $(tpl(f.id === null && f.models.length === 0 ? 'ai-fld-models-new' : 'ai-fld-models'), '.fld');
    const fc = $(fld, '.fc');
    if (f.models.length <= MODEL_FILTER_FROM) f.filter = ''; // no box, no filter: a text typed before the list shrank must not keep hiding models
    const list = matching(f);
    const filtered = f.models.length > MODEL_FILTER_FROM;
    $(fld, '.dflt').textContent = found(f);
    const fetch = $(fld, '[data-t="ai-models-fetch"]');
    const all = fld.querySelector<HTMLElement>('[data-t="ai-models-all"]');
    if (f.id === null) {
      fetch.classList.add('off');
      fetch.setAttribute('aria-disabled', 'true');
      fetch.title = 'Save the provider first, then fetch its model list';
    } else if (f.fetching) { fetch.classList.add('off'); fetch.setAttribute('aria-disabled', 'true'); }
    else { fetch.dataset.focus = 'fetch'; press(fetch, () => { void fetchModels(); }); }
    const add = $(fld, '[data-t="ai-model-add"]');
    add.dataset.focus = 'model-add';
    press(add, () => { f.adding = true; f.addErr = null; refreshModels(); formEls?.models.querySelector<HTMLInputElement>('[data-t="ai-model-new-id"] input')?.focus(); });
    if (all) {
      if (list.length > SHOWN_MODELS && !f.showAll) { all.textContent = `Show all ${list.length}`; all.dataset.focus = 'show-all'; press(all, () => { f.showAll = true; refreshModels(); }); } else all.remove();
    }
    // "A filter box appears above the list when a provider has more than 30 models": said while there is more than a screenful and no box yet.
    if (!(f.id === null && f.models.length === 0) && (filtered || f.models.length <= SHOWN_MODELS)) fc.querySelector(':scope > .hlp')?.remove();
    if (f.cut) fc.append($(tpl('ai-models-cut'), '.stl'));
    if (f.fetchRes) fc.append(lineFor(f.fetchRes.reason, f.fetchRes.text, fix => {
      if (fix === 'again') void fetchModels();
      else if (fix === 'key') { const p = saved(); if (p?.hasKey) { f.replace = true; refreshKey(false); keyInput?.focus(); } else keyInput?.focus(); }
      else formEls?.urlInput.focus();
    }));
    if (filtered) fc.append(filterRow(f, list.length));
    if (list.length > 0) {
      const table = $(tpl('ai-models'), '.tbl');
      for (const m of list.slice(0, f.showAll ? undefined : SHOWN_MODELS)) table.append(...modelCells(m));
      fc.append(table);
    }
    if (f.adding) {
      const row = $(tpl('ai-model-new'), '.cfm-in');
      const input = realInput($(row, '[data-t="ai-model-new-id"]'), { key: 'model-new', label: 'Model id', placeholder: 'Model id' });
      input.dataset.focus = 'model-new';
      const save = (): void => {
        const id = input.value.trim();
        if (f.models.length >= MAX_MODELS) { f.addErr = 'The list holds 512 models at most.'; refreshModels(); return; }
        if (id === '' || id.length > 256 || f.models.some(m => m.id === id)) { f.addErr = 'Enter a model id of up to 256 characters that is not in the list yet.'; refreshModels(); return; }
        f.models.push({ id, tools: true, maxContext: null, hand: true });
        f.adding = false; f.addErr = null;
        ensureDefault();
        refreshModels(); refreshDefault();
      };
      input.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); save(); } else if (ev.key === 'Escape') { ev.preventDefault(); f.adding = false; f.addErr = null; refreshModels(); } });
      const [s, x] = [...row.querySelectorAll<HTMLElement>('.btn')];
      press(s, save);
      press(x, () => { f.adding = false; f.addErr = null; refreshModels(); });
      fc.append(row);
      if (f.addErr !== null) { const err = $(tpl('ai-err-model'), '.err'); textAfterIcon(err, f.addErr); fc.append(err); }
      fc.append($(tpl('ai-model-new-help'), '.hlp'));
    }
    e.models = fld;
    assemble();
  }

  /** The filter box above the model table with its count line (the count only while something is typed). The list is redrawn at each key; the box keeps focus and caret. */
  function filterRow(f: Form, shown: number): HTMLElement {
    const row = $(tpl('ai-model-filter'), '.row');
    const box = $(row, '[data-t="ai-model-filter"]');
    const input = realInput(box, { key: 'model-filter', label: 'Filter models', placeholder: 'Filter models', value: f.filter });
    box.classList.remove('f'); // the board draws it focused while typing; the page sets that with the focus
    input.dataset.focus = 'model-filter';
    input.addEventListener('input', () => {
      f.filter = input.value;
      f.showAll = false;
      refreshModels();
    });
    const count = $(row, '[data-t="ai-model-filter-count"]');
    if (f.filter.trim() === '') count.remove(); else count.textContent = `Showing ${shown} of ${f.models.length} models`;
    return row;
  }

  function modelCells(m: AiModelView): HTMLElement[] {
    const f = form!;
    const c = [...tpl('ai-model-cells').children] as HTMLElement[];
    const id = $(c[0], '.mono');
    id.textContent = m.id;
    id.title = m.id;
    if (!m.tools) c[0].append($(tpl('ai-model-notools'), '.stl'));
    if (m.hand) c[0].append($(tpl('ai-model-hand'), '.sub')); // from the host's view: the flag is stored
    const tog = $(c[1], '.tog');
    tog.classList.toggle('on', m.tools);
    tog.setAttribute('aria-label', `Tools for ${m.id}`);
    tog.dataset.focus = `tools-${m.id}`;
    press(tog, () => { m.tools = !m.tools; refreshModels(); formEls?.models.querySelector<HTMLElement>(`[data-focus="${CSS.escape(`tools-${m.id}`)}"]`)?.focus(); });
    tog.setAttribute('role', 'switch');
    tog.setAttribute('aria-checked', String(m.tools));
    const ctx_ = realInput($(c[2], '.inp'), { key: `ctx-${m.id}`, label: `Max context in tokens for ${m.id}`, value: m.maxContext === null ? '' : groups(m.maxContext), placeholder: 'unknown', mode: 'numeric' });
    ctx_.dataset.focus = `ctx-${m.id}`;
    const commit = (): void => {
      if (drawing) return;
      const raw = ctx_.value.replace(/[\s,]/g, '');
      if (raw === '') m.maxContext = null;
      else if (/^\d{1,15}$/.test(raw) && Number(raw) > 0) m.maxContext = Number(raw);
      ctx_.value = m.maxContext === null ? '' : groups(m.maxContext);
      settled(ctx_);
    };
    ctx_.addEventListener('change', commit);
    ctx_.addEventListener('blur', commit); // a text carried over from the drawing before fires no change event
    if (m.hand) {
      const rem = $(tpl('ai-model-remove'), '.ib');
      rem.setAttribute('aria-label', `Remove ${m.id}`);
      press(rem, () => { f.models = f.models.filter(x => x !== m); ensureDefault(); refreshModels(); refreshDefault(); });
      c[3].append(rem);
    }
    return c;
  }

  async function fetchModels(): Promise<void> {
    const f = form!;
    if (f.id === null || f.fetching) return;
    f.fetching = true; f.fetchRes = null; f.cut = false;
    refreshModels();
    let r: HostCalls['ai.provider.models']['result'] | null = null;
    try { r = await call('ai.provider.models', { id: f.id }); } catch { r = null; }
    if (gone || form !== f) return;
    f.fetching = false;
    if (r?.ok) {
      // The list replaces the fetched models (what the user changed in one stays); the models added by hand stay as they are, and a fetched id they share is theirs.
      const hand = f.models.filter(m => m.hand);
      const mine = new Set(hand.map(m => m.id));
      const old = new Map(f.models.filter(m => !m.hand).map(m => [m.id, m]));
      f.models = [...r.models.filter(m => !mine.has(m.id)).map(m => old.get(m.id) ?? m), ...hand];
      f.cut = r.truncated;
      ensureDefault();
    } else f.fetchRes = r ? { reason: r.reason, text: r.text } : { reason: 'unreachable', text: '' };
    refreshModels();
    refreshDefault();
  }

  function refreshDefault(): void {
    const f = form!, e = formEls!;
    const fld = $(tpl('ai-fld-default-model'), '.fld');
    const sel = $(fld, '[data-t="ai-default-model"]');
    const label = f.defaultModel ?? 'No models yet';
    (sel.firstElementChild as HTMLElement).textContent = label;
    sel.title = label;
    if (f.defaultModel === null) { sel.style.color = 'var(--c-fg-dim)'; }
    else {
      sel.setAttribute('aria-label', 'Default model');
      sel.setAttribute('aria-haspopup', 'menu');
      sel.dataset.focus = 'default-model';
      press(sel, () => { void openModelMenu(sel); });
    }
    e.def = fld;
    assemble();
  }

  async function openModelMenu(from: HTMLElement): Promise<void> {
    const f = form!;
    const menu = $(tpl('ai-model-menu'), '.menu');
    const list = $(menu, ':scope > div:not(.mh)'); // the board's 208 px box the models scroll in
    list.style.overflow = '';
    list.classList.add('scroll'); // port: the board draws its bar (.sbar); the page scrolls with .scroll
    fillMenu(list, f.models.map((m, i) => ({ label: m.id, act: String(i), on: m.id === f.defaultModel })));
    await present(menu, from, below(from), act => { const m = f.models[Number(act)]; if (m) { f.defaultModel = m.id; refreshDefault(); } }).catch(() => {});
  }

  // ---- footer, save, remove

  function refreshFoot(): void {
    const f = form!, e = formEls!;
    const foot = $(tpl(f.id === null ? 'ai-ffoot-new' : 'ai-ffoot'), '.ffoot');
    const save = $(foot, '[data-t="ai-save"]');
    save.dataset.focus = 'save';
    press(save, () => { void saveForm(); });
    const cancel = $(foot, '[data-t="ai-cancel"]');
    cancel.dataset.focus = 'cancel';
    press(cancel, closeForm);
    const rem = foot.querySelector<HTMLElement>('[data-t="ai-remove"]');
    if (rem) { rem.dataset.focus = 'remove'; press(rem, () => { f.confirmRemove = performance.now(); f.err = null; refreshFoot(); }); }
    e.foot = foot;
    assemble();
  }

  function removeConfirm(shownAt: number): HTMLElement[] {
    const f = form!;
    const p = saved();
    const box = $(tpl('ai-remove-confirm'), '.cfm-in');
    const isDefault = view?.defaultProvider === f.id;
    $(box, '.gr').textContent = `${p?.hasKey ? `Remove ${f.name} and delete its saved key?` : `Remove ${f.name}?`} Plugins set to use it go back to the default provider.${isDefault ? ' You will have no default provider until you pick one.' : ''}`;
    const [go, keep] = [...box.querySelectorAll<HTMLElement>('.btn')];
    go.dataset.focus = 'remove-go';
    pressArmed(go, () => { void removeProvider(); }, shownAt);
    press(keep, () => { f.confirmRemove = null; f.err = null; assemble(); });
    return f.err === 'keydel' ? [box, $(tpl('ai-key-delete-error'), '.err')] : [box];
  }

  async function removeProvider(): Promise<void> {
    const f = form!;
    if (f.id === null || f.busy) return;
    f.busy = true;
    let r: HostCalls['ai.provider.remove']['result'];
    try { r = await call('ai.provider.remove', { id: f.id }); } catch { r = { ok: false, reason: 'keychain_unavailable' }; }
    if (gone) return;
    f.busy = false;
    if (r === true) { results.delete(f.id); pendingKey.delete(f.id); closeForm(); await refresh(); return; }
    f.err = 'keydel'; // the key could not be deleted: the confirmation stays open and the provider stays
    assemble();
    focusFirst('remove-go');
  }

  const focusFirst = (key: string): void => { page.querySelector<HTMLElement>(`[data-focus="${CSS.escape(key)}"]`)?.focus({ preventScroll: true }); };

  async function saveForm(): Promise<void> {
    const f = form!;
    if (f.busy) return;
    const typed = keyInput?.value.trim() ?? '';
    f.busy = true; f.err = null;
    const first = view !== null && normalOf(view).length === 0 && view.defaultProvider === null; // Claude Code is never the default, so it does not count
    ensureDefault();
    const entry: SaveParams['entry'] = { ...(f.id === null ? {} : { id: f.id }), kind: f.kind, name: f.name, baseUrl: f.url, models: f.models, defaultModel: f.defaultModel, trusted: f.trusted };
    const params: SaveParams = { entry };
    if (typed !== '') { params.key = typed; f.writing = true; if (f.id !== null) pendingKey.add(f.id); refreshKey(false); } // the key is on its way; the field is gone
    let r: HostCalls['ai.provider.save']['result'];
    try { r = await call('ai.provider.save', params); } catch { r = { ok: false, reason: 'bad_params' }; }
    if (f.id !== null) pendingKey.delete(f.id);
    if (gone || form !== f) return;
    f.busy = false;
    f.writing = false;
    if (r.ok) {
      if (first) await call('ai.default.set', { id: r.id }).catch(() => {}); // the first provider is the default (the host does not do it)
      results.delete(r.id);
      closeForm();
      await refresh();
      return;
    }
    if (r.reason === 'needs_trust') { f.needsTrust = true; f.err = 'trust'; }
    else if (r.reason === 'bad_url') f.err = 'url';
    else if (r.reason === 'keychain_unavailable') f.err = 'key';
    else if (r.reason === 'key_required') f.err = 'keyreq';
    else if (r.reason === 'bad_key') f.err = 'keybad';
    else f.err = 'params';
    await refresh();
    if (!form) return;
    refreshKey(false);
    // A refusal that is not about the key's content (address, trust, entry, a locked keychain) must not cost the typed key; a key the host called bad or missing (keybad, keyreq) is cleared: it goes back into the new field, within this call, for the retry.
    if (typed !== '' && keyInput && keyInput.value === '' && (f.err === 'url' || f.err === 'trust' || f.err === 'params' || f.err === 'key')) keyInput.value = typed;
    refreshTrust();
    paintErrors();
    if (f.err === 'trust') formEls?.trust?.querySelector<HTMLElement>('.chk')?.focus();
  }

  // ---- go ---------------------------------------------------------------------------------------------------------------------------------------

  const onFocusOut = (): void => { queueMicrotask(() => { if (pendingRender && !inputBusy()) render(); }); };
  page.addEventListener('focusout', onFocusOut); // the page node outlives this view (settings.ts swap keeps .spage), so destroy() takes the listener off
  const off = on('ai.changed', v => { if (!gone) { view = v; capVals.viewed()(); turnVals.viewed()(); render(true); } }); // built after every save the host has answered
  void refresh();

  /** The other width. The open form only changes its label column; in the list the providers and the plugins have a board of their own per width, which takes over the live controls. */
  function relayout(head: HTMLElement[]): void {
    narrow = ctx.narrow();
    heads.splice(0, heads.length, ...head);
    if (form) { fitFields(); return; }
    if (!drawn) return; // the first answer draws the page
    const normal = normalOf(drawn);
    if (normal.length > 0) refit('ai-providers', providersSlab(drawn, normal));
    if (drawn.plugins.length > 0 && drawn.providers.length > 0) refit('ai-plugins', pluginsSlab(drawn));
  }

  /** Puts the slab drawn for the width in use in the place of the one on screen (`name` is its hook, plus `-narrow` in the narrow window). */
  function refit(name: string, fresh: HTMLElement): void {
    const live = nodes.find((n): n is HTMLElement => n instanceof HTMLElement && (n.dataset.t === name || n.dataset.t === `${name}-narrow`))!;
    live.after(fresh);
    for (const to of fresh.querySelectorAll<HTMLElement>('[data-t="ai-turns-line"], [data-t="ai-cap"]')) { // the same in both boards, and the field draws on them (its hint, its focus ring): they move whole
      const field = $(live, `input[data-focus="${CSS.escape($(to, 'input').dataset.focus!)}"]`);
      const box = field.closest<HTMLElement>(`[data-t="${to.dataset.t}"]`)!;
      box.style.cssText = to.style.cssText;
      place(to.parentElement!, box, to);
      to.remove();
    }
    supplant(live, fresh);
    nodes[nodes.indexOf(live)] = fresh;
  }

  return {
    relayout,
    destroy(): void {
      gone = true;
      off();
      page.removeEventListener('focusout', onFocusOut);
      takeOut([...nodes, ...formNodes]);
      for (const h of heads) h.hidden = false;
      delete page.dataset.t;
      keyInput = null;
    },
  };
}
