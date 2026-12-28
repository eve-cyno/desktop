// The Ask field (board-l7-ask-dock): the bar between the panes of main and the status lines. One section, one text box, one button:
// Ask, and Cancel while an ask runs. Under them the context line ("2 fits · as Orsa Kell") and one message at a time (the share choice, running, a question, a batch,
// failed, done, cancelled, too many fits, stopped). The controller is the ask client (src/app/askclient.ts); this view holds no ask, only what it draws.
// QUIET: ONE read of the services listing at page start (a cheap host lookup: it starts nothing); AI Chat listed draws the bar. askInfo is called on the first focus of the text box and
// never before (the client keeps it to once a minute); a window focus asks again only after that first askInfo. Without AI Chat: one listing read, nothing drawn, no service call.
// BOARD DEVIATIONS: the share choice puts the default focus on Cancel, not on Share (focus safety); Ask is disabled while the text is
// empty (the boards draw it enabled); when askInfo is not ready it removes the bar and the focus goes back to the element that had it before the text box, and a window focus (once a minute)
// brings the bar back when a provider appears and finds the stopped state while the focus is elsewhere.
// TRUST: an ask, a reply, a share and "Ask without them" go only on a person's click or Enter (`isTrusted`); a script's click or key sends nothing. Shift+Enter is a new line.
// PRIVACY: the text lives in the text box and goes to askStart; this view stores it nowhere (not in storage, not in the store, not in a log). The reply is capped at 2,000 characters and
// lives in page memory. Model text (a step, a question, a failure reason) is untrusted: textContent only, cleaned, dir="auto".
// FOCUS: no button that commits (Ask, Share, Accept) is ever the default focus. The share choice puts the focus on its Cancel; a question puts it on the reply box.
import type { App } from '../app/app.js';
import type { AskClient } from '../app/askclient.js';
import {
  ASK_TEXT_MAX, askBlock, askContext, isActive, joinNames, ownerOfRowId, pilotOf, reasonLine, unsharedCharacters,
  type AskBlock, type AskContext, type AskFitRef, type AskSelection, type AskView as AskState,
} from '../logic/ask.js';
import { formatNumber } from '../logic/format.js';
import { t } from '../logic/strings.js';
import { el, replace, setAttrs, setStyle } from './dom.js';
import { setUntrusted } from './sanitize.js';

export const CLASSES: readonly string[] = ['fm-ask', 'fm-ask-r', 'fm-ask-l', 'fm-ask-in', 'fm-ask-n', 'fm-ask-c', 'fm-msg', 'fm-acts', 'fm-btn', 'is-pri', 'is-sm', 'is-over', 'fm-quote', 'fm-spin', 'fm-meter', 'fm-sr-only'];
export const ATTRS: Readonly<Record<string, readonly string[]>> = {
  'id': ['fm-ask-in', 'fm-ask-ctx', 'fm-ask-n', 'fm-ask-q'], 'for': ['fm-ask-in'], 'type': ['button'], 'rows': [], 'placeholder': [], 'readonly': [], 'disabled': [], 'dir': ['auto'], 'role': ['status'],
  'aria-label': [], 'aria-describedby': ['fm-ask-ctx', 'fm-ask-n', 'fm-ask-q'], 'aria-hidden': [], 'data-tone': ['own', 'bad', 'warn', 'ok'],
};

export interface AskHooks {
  /** The bar is there (a section) or gone (null): the shell puts it between main and the status lines. */
  place(section: HTMLElement | null): void;
  /** Show in dock: the shell opens the dock and moves the focus into it (never onto a button that commits). */
  showDock(): void;
}
export interface AskFieldView {
  /** The bar while it is drawn, else null. */
  section(): HTMLElement | null;
  destroy(): void;
}

type Tone = 'own' | 'bad' | 'warn' | 'ok';
const same = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
const ownerOfKey = (key: string): number | null => { const m = /^char:(\d+)$/.exec(key); return m === null ? null : Number(m[1]); };

export function mount(doc: Document, app: App, hooks: AskHooks): AskFieldView {
  const client: AskClient = app.ask();
  const assist = app.assist();
  const dockCtl = typeof app.dock === 'function' ? app.dock() : null;

  // ---- the bar: built once, on the first render that shows it ------------------------------------------------------------------------------------------------
  let section: HTMLElement | null = null;
  let field!: HTMLTextAreaElement; let button!: HTMLButtonElement; let ctxLine!: HTMLElement; let row!: HTMLElement;
  let counter: HTMLElement | null = null;
  let attached = false;
  let returnTo: HTMLElement | null = null;                                         // what had the focus before the text box: given back when the bar goes

  function build(): HTMLElement {
    const label = el(doc, 'label', { cls: 'fm-ask-l', attrs: { for: 'fm-ask-in' }, text: t('fm.aq.label') });
    field = el(doc, 'textarea', { cls: 'fm-ask-in', attrs: { id: 'fm-ask-in', rows: 1, placeholder: t('fm.aq.placeholder'), 'aria-describedby': 'fm-ask-ctx' } });
    button = el(doc, 'button', { cls: ['fm-btn', 'is-pri'], attrs: { type: 'button' }, text: t('fm.aq.ask') });
    row = el(doc, 'div', { cls: 'fm-ask-r' }, label, field, button);
    ctxLine = el(doc, 'p', { cls: 'fm-ask-c', attrs: { id: 'fm-ask-ctx' } });
    const s = el(doc, 'section', { cls: 'fm-ask', attrs: { 'aria-label': t('fm.aq.label') } }, row, ctxLine);
    field.addEventListener('focus', (e: FocusEvent) => { returnTo = (e.relatedTarget as HTMLElement | null) ?? returnTo; void client.focus(); });
    field.addEventListener('input', () => {
      const st = client.state().ask;
      if (st !== null && !isActive(st.state)) client.dismiss();                  // a finished message goes when the person starts on the next request
      pending = null;
      render();
    });
    field.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.shiftKey === true || e.isComposing === true) return;
      if (e.isTrusted !== true) return;                                            // a script's key sends nothing
      e.preventDefault();
      if (field.hasAttribute('readonly') || button.hasAttribute('disabled')) return;
      void onMain(true);
    });
    button.addEventListener('click', (e: Event) => { if (button.hasAttribute('disabled')) return; void onMain(e.isTrusted === true); });   // a disabled Ask sends nothing (an unknown answer would await before the call)
    return s;
  }

  // ---- what the window selects ---------------------------------------------------------------------------------------------------------------------------
  function ownerOf(id: string): number | null {
    const k = app.tree()?.node(`fit:${id}`)?.row?.ownerKey;
    return (k === undefined ? null : ownerOfKey(k)) ?? ownerOfRowId(id);
  }
  function context(): AskContext {
    const s = app.state();
    const ref = (id: string): AskFitRef => ({ id, owner: ownerOf(id) });
    const row = app.editor()?.state() === 'open' ? app.editorRow() : null;
    const sel: AskSelection = { checked: s.picks.map(ref), open: row === null ? null : { id: row.id, owner: ownerOfKey(row.ownerKey) } };
    const sk = app.skills();
    return askContext(sel, sk.shown(), sk.choice());
  }
  const nameOf = (id: number): string => app.state().characters.list.find((c) => c.id === id)?.name ?? t('fm.dk.char.unknown');
  function pilotName(c: AskContext): string {
    return c.pilot.kind === 'character' ? nameOf(c.pilot.characterId) : c.pilot.kind === 'allZero' ? t('fm.ed.9.allZero') : t('fm.ed.9.allV');
  }
  function contextText(c: AskContext): string {
    if (c.count === 0) return t('fm.aq.2');
    const pilot = pilotName(c);
    return c.count === 1 ? t('fm.aq.ctx.one', { pilot }) : t('fm.aq.ctx.other', { n: formatNumber(c.count), pilot });
  }

  // ---- the message under the context line -----------------------------------------------------------------------------------------------------------------
  /** The share choice: the characters the ask needs and the person has not shared; null when no choice is open. */
  let pending: { ids: number[] } | null = null;
  /** The context line of the running ask (it stays while the selection changes). */
  let runLine: string | null = null;
  /** The message node on screen and the key it was made for; the same key is brought up to date in place (a new step is not a new message). */
  let msgNode: HTMLElement | null = null; let msgKey = '';
  let clearedFor = '';                                                              // the ask whose done cleared the text box

  function message(tone: Tone, ...kids: Array<HTMLElement | string | null>): HTMLElement {
    return el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': tone, role: 'status' } }, ...kids);
  }
  function actions(...bs: HTMLButtonElement[]): HTMLElement { return el(doc, 'div', { cls: 'fm-acts' }, ...bs); }
  /** A button of a message; its handler gets the trust of the click. */
  function act(text: string, o: { pri?: boolean; on(trusted: boolean): void }): HTMLButtonElement {
    const b = el(doc, 'button', { cls: ['fm-btn', 'is-sm', o.pri === true && 'is-pri'], attrs: { type: 'button' }, text });
    b.addEventListener('click', (e: Event) => { o.on(e.isTrusted === true); });
    return b;
  }

  interface Wanted { key: string; tone: Tone; make(): HTMLElement; update?(node: HTMLElement): void; focus?(node: HTMLElement): void }

  function wanted(ask: AskState | null, block: AskBlock | null): Wanted | null {
    if (ask !== null && isActive(ask.state)) {
      if (ask.state === 'question') return questionMessage(ask);
      if (ask.state === 'job') return jobMessage();
      return runningMessage(ask);
    }
    if (pending !== null) return choiceMessage(pending.ids);
    if (ask !== null) return finishedMessage(ask);
    if (block === 'too_many') return { key: 'many', tone: 'warn', make: () => message('warn', el(doc, 'p', { text: t('fm.aq.12') })) };
    return null;
  }

  // Running: "Asking AI Chat…" and then AI Chat's step. The screen reader hears "Asking AI Chat." once (the sr-only span); the visible line is hidden from it, so a new step is not announced.
  function runningMessage(ask: AskState): Wanted {
    let line!: HTMLElement;
    const text = (): string => ask.step ?? '';
    return {
      key: 'running', tone: 'own',
      make: () => {
        line = el(doc, 'p', {}, el(doc, 'span', { cls: 'fm-spin', attrs: { 'aria-hidden': true } }), ' ');
        const m = message('own', el(doc, 'span', { cls: 'fm-sr-only', text: t('fm.aq.5.sr') }), line);
        stepInto(line, text());
        return m;
      },
      update: (node) => { const p = node.children[1] as HTMLElement; stepInto(p, text()); },
    };
  }
  function stepInto(line: HTMLElement, step: string): void {
    const spin = line.children[0] as HTMLElement;
    const body = step === '' ? el(doc, 'span', { text: t('fm.aq.5') }) : el(doc, 'span', {});
    if (step !== '') setUntrusted(body, step);
    replace(line, [spin, ' ', body]);
    setAttrs(line, { 'aria-hidden': step === '' ? true : undefined });                  // the sr-only span says "Asking AI Chat." once; each step is read once, politely, when it changes
  }

  // The batch the ask started: the job's own counts and a meter.
  function jobMessage(): Wanted {
    const j = (): { done: number; total: number; ok: number; nc: number } => { const c = client.state().job; return { done: c?.done ?? 0, total: c?.total ?? 0, ok: c?.withFit ?? 0, nc: c?.noFit ?? 0 }; };
    const text = (): string => { const c = j(); return t('fm.aq.7', { done: c.done, p: c.total, ok: c.ok, nc: c.nc }); };
    const pct = (): string => { const c = j(); return String((c.total <= 0 ? 0 : Math.max(0, Math.min(100, Math.floor((c.done * 100) / c.total)))) / 100); };       // the amount of the meter, 0 to 1 (--v-x)
    return {
      key: 'job', tone: 'own',
      make: () => message('own', el(doc, 'p', { text: text() }), el(doc, 'span', { cls: 'fm-meter', attrs: { 'aria-hidden': true } }, el(doc, 'i', { style: { '--v-x': pct() } }))),
      update: (node) => {
        const p = node.children[0] as HTMLElement; if (p.textContent !== text()) p.textContent = text();
        const meter = node.children[1] as HTMLElement;
        const bar = meter.children[0] as HTMLElement | undefined;
        if (bar === undefined) replace(meter, [el(doc, 'i', { style: { '--v-x': pct() } })]);
        else if (bar.style.getPropertyValue('--v-x') !== pct()) setStyle(bar, { '--v-x': pct() });          // the same <i>: the bar grows (a rebuilt one would jump)
      },
    };
  }

  // One clarifying question. The reply box has the focus and is described by the question.
  function questionMessage(ask: AskState): Wanted {
    const question = ask.question ?? '';
    return {
      key: `question:${question}`, tone: 'own',
      make: () => {
        const q = el(doc, 'blockquote', { cls: 'fm-quote', attrs: { id: 'fm-ask-q' } }); setUntrusted(q, question, { multiline: true });
        const box = el(doc, 'textarea', { cls: 'fm-ask-in', attrs: { rows: 2, 'aria-label': t('fm.aq.6.name'), 'aria-describedby': 'fm-ask-q' } });
        // Reply, Go on without an answer and Enter are locked while a trusted reply is on its way (the buttons disabled, the box read-only): a
        // double press would send a second askReply, whose grant ends the first one's. The lock lifts when the call settles (a failed reply can be sent again).
        let sending = false;
        const lock = (on: boolean): void => { setAttrs(box, { readonly: on }); for (const b of [replyBtn, skipBtn]) setAttrs(b, { disabled: on }); };
        const send = (trusted: boolean, empty: boolean): void => {
          if (sending) return;
          const text = empty ? '' : Array.from(box.value).slice(0, ASK_TEXT_MAX).join('');
          if (!trusted) { void client.reply(text, false).then(() => { render(); }); return; }   // refused by the client: nothing to lock
          box.value = '';
          sending = true; lock(true);
          const done = (): void => { sending = false; lock(false); render(); };
          void client.reply(text, true).then(done, done);
        };
        box.addEventListener('keydown', (e: KeyboardEvent) => {
          if (e.key !== 'Enter' || e.shiftKey === true || e.isComposing === true || e.isTrusted !== true) return;
          e.preventDefault(); send(true, false);
        });
        const replyBtn = act(t('fm.aq.6.reply'), { pri: true, on: (tr) => { send(tr, false); } });
        const skipBtn = act(t('fm.aq.6.skip'), { on: (tr) => { send(tr, true); } });
        return message('own', el(doc, 'p', { text: t('fm.aq.6.q') }), q, box, el(doc, 'p', { cls: 'fm-ask-c', text: t('fm.aq.6.hint') }),
          actions(replyBtn, skipBtn));
      },
      focus: (node) => { (node.querySelector('textarea') as HTMLElement | null)?.focus(); },
    };
  }

  // The share choice: nothing is sent, and nobody is shared, before this choice. The buttons carry the ids the text names; a set that grew since asks again (the client holds the same line).
  function choiceMessage(ids: number[]): Wanted {
    const names = ids.map(nameOf);
    const textOf = (): string => (ids.length === 1 ? t('fm.aq.4.one', { name: names[0]! }) : t('fm.aq.4.many', { names: joinNames(names) }));
    return {
      key: `choice:${ids.join(',')}`, tone: 'warn',
      make: () => {
        const cancel = act(t('fm.aq.cancel'), { on: () => { pending = null; render(); field.focus(); } });
        const m = message('warn', el(doc, 'p', { text: textOf() }),
          actions(act(t('fm.dk.9.share'), { pri: true, on: (tr) => { void submit(tr, 'share', ids); } }), act(t('fm.aq.4.without'), { on: (tr) => { void submit(tr, 'without'); } }), cancel));
        m.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); pending = null; render(); field.focus(); } });   // not the narrow drawer's Escape too
        return m;
      },
      focus: (node) => { (Array.from(node.querySelectorAll('button')).find((b) => b.textContent === t('fm.aq.cancel')) as HTMLElement | undefined)?.focus(); },
    };
  }

  // Failed, done, cancelled or stopped: the ask is over.
  function finishedMessage(ask: AskState): Wanted {
    const again = act(t('fm.aq.8.retry'), { on: (tr) => { void submit(tr); } });
    switch (ask.state) {
      case 'done': {
        const k = client.proposals().length;
        const line = k === 0 ? t('fm.aq.10.none') : k === 1 ? t('fm.aq.10.one') : t('fm.aq.10.other', { k: formatNumber(k) });
        return { key: `done:${k}`, tone: 'ok', make: () => message('ok', el(doc, 'p', { text: line }), actions(act(t('fm.aq.10.show'), { on: () => { hooks.showDock(); } }))) };
      }
      case 'cancelled': return { key: 'cancelled', tone: 'own', make: () => message('own', el(doc, 'p', { text: t('fm.aq.11') })) };
      case 'stopped': return { key: 'stopped', tone: 'bad', make: () => message('bad', el(doc, 'p', { text: t('fm.aq.14') }), actions(again)) };
      default: {
        if (ask.failKind === 'cap_reached') return { key: 'failed:cap', tone: 'bad', make: () => message('bad', el(doc, 'p', { text: t('fm.aq.8.cap') }), actions(again)) };
        if (ask.failKind === 'busy') return { key: 'failed:busy', tone: 'warn', make: () => message('warn', el(doc, 'p', { text: t('fm.aq.8.busy') }), actions(again)) };
        const reason = reasonLine(ask.reason);
        return {
          key: `failed:${reason}`, tone: 'bad',
          make: () => {
            const q = el(doc, 'q', {}); setUntrusted(q, reason);
            const [before, after] = t('fm.aq.8', { reason: '\u0001' }).split('\u0001');
            return message('bad', el(doc, 'p', {}, before ?? '', q, after ?? ''), actions(again));
          },
        };
      }
    }
  }

  // ---- the ask itself ---------------------------------------------------------------------------------------------------------------------------------------
  async function submit(trusted: boolean, unshared?: 'share' | 'without', confirmed?: readonly number[]): Promise<void> {
    // The host takes the press credit when services.call arrives, so with a known answer the call goes out in this very tick; askInfo is read after it, never before.
    const known = client.availability() !== 'unknown';
    if (!known) await client.focus();                                               // never asked yet (a fast hand): there is no cached answer to start on
    const text = field.value;
    const ctx = context();
    const starting = client.start({ text, context: ctx, trusted, ...(unshared === undefined ? {} : { unshared }), ...(confirmed === undefined ? {} : { confirmed }) });
    if (known) void client.focus().then(() => { render(); });                       // a stale answer is renewed after the call is on its way
    const out = await starting;
    if (out.status === 'started') {
      pending = null; runLine = contextText(ctx);
      dockCtl?.noteAsk(out.askId, text);
      if (doc.activeElement !== field) field.focus();                              // the button that was pressed is Cancel now; the focus stays on the (read-only) text box
    } else if (out.status === 'needs_choice') {
      pending = { ids: out.characterIds };
    } else {
      pending = null;
    }
    render();
  }
  async function onMain(trusted: boolean): Promise<void> {
    const st = client.state().ask;
    if (st !== null && isActive(st.state)) { await client.cancel(); render(); return; }
    await submit(trusted);
  }

  // ---- render -------------------------------------------------------------------------------------------------------------------------------------------------
  function render(): void {
    const cs = client.state();
    const show = client.listed() && cs.availability !== 'hidden';
    if (!show) {
      if (attached) {
        const had = section?.contains(doc.activeElement) === true;
        attached = false; section?.remove(); hooks.place(null);
        if (had && returnTo !== null && doc.body.contains(returnTo)) returnTo.focus();       // not dropped to the body
      }
      return;
    }
    if (section === null) section = build();
    const ctx = context();
    const ask = cs.ask;
    const active = ask !== null && isActive(ask.state);
    if (ask !== null && ask.state === 'done' && clearedFor !== ask.askId) { field.value = ''; clearedFor = ask.askId; }        // a finished ask clears the field
    if (!active) runLine = null;

    // the share choice's set must still be the set the character state asks for
    const need = unsharedCharacters(ctx, (id) => assist.share.isShared(id));
    if (pending !== null && !same(pending.ids, need)) pending = null;

    const text = field.value;
    const block = askBlock(ctx, text);
    setAttrs(field, { readonly: active });
    const ready = cs.availability === 'ready';                    // a press needs a known answer, so its grant call goes out in the press tick
    button.textContent = active ? t('fm.aq.cancel') : t('fm.aq.ask');
    button.classList.toggle('is-pri', !active);
    setAttrs(button, { disabled: active ? false : (!ready || block !== null || pending !== null) });
    ctxLine.textContent = active && runLine !== null ? runLine : contextText(ctx);
    // The counter only while the text is over the cap
    if (!active && block === 'too_long') {
      if (counter === null) { counter = el(doc, 'span', { cls: ['fm-ask-n', 'is-over'], attrs: { id: 'fm-ask-n' } }); row.insertBefore(counter, button); }
      counter.textContent = t('fm.aq.13', { n: formatNumber(Array.from(text).length) });
      setAttrs(field, { 'aria-describedby': 'fm-ask-ctx fm-ask-n' });
    } else {
      if (counter !== null) { counter.remove(); counter = null; }
      setAttrs(field, { 'aria-describedby': 'fm-ask-ctx' });
    }

    if (!attached) { attached = true; hooks.place(section); }
    const want = wanted(ask, block);
    if (want === null) {
      if (msgNode !== null) { msgNode.remove(); msgNode = null; msgKey = ''; }
    } else if (msgNode === null || msgKey !== want.key) {
      const node = want.make();
      msgNode?.remove();
      section.appendChild(node);
      msgNode = node; msgKey = want.key;
      // After the bar stands: a node that is not in the document cannot take the focus. The question never takes the focus from another control: typing there would
      // go into the reply and Enter would send it with the grant; it takes it from the page (nothing focused) or from the ask bar itself.
      const at = doc.activeElement as HTMLElement | null;
      if (at === null || at === doc.body || section.contains(at)) want.focus?.(node);
    } else {
      want.update?.(msgNode);
    }
  }

  // ---- wiring ---------------------------------------------------------------------------------------------------------------------------------------------------
  const offs: Array<() => void> = [];
  offs.push(client.subscribe(render));
  offs.push(assist.subscribe(render));
  offs.push(app.subscribe(render));
  offs.push(app.skills().onChange(render));
  // Page start: one read of the listing. A window focus asks askInfo again (once a minute, the client keeps it), but only after the first askInfo and only when AI Chat is listed.
  void client.detect().then(() => { render(); });
  const win: EventTarget = doc.defaultView ?? doc;                                  // the window; a document without one (the fake) gets it there
  const onWindowFocus = (): void => { if (client.listed() && client.availability() !== 'unknown') void client.focus().then(() => { render(); }); };
  win.addEventListener('focus', onWindowFocus);
  render();

  return {
    section: () => (attached ? section : null),
    destroy() {
      for (const o of offs.splice(0)) o();
      win.removeEventListener('focus', onWindowFocus);
      section?.remove(); attached = false;
    },
  };
}
