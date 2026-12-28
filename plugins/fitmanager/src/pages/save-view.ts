// Save to game and Delete from game: the port of board-save-2026-11-03. The board's own classes only
// (fm-dlg, fm-field, fm-msg, fm-toast, fm-lines, fm-opts); no class or id of its own. Every text is strings.ts; every name and message of the game, the host or the user is untrusted
// text (cleanLine, textContent, dir="auto").
// What this view may do, and nothing more:
//   - open the Save to game dialog or the Delete from game confirmation only on the user's own act (the event's isTrusted): a synthetic click, a proposal, a service call or a
//     model opens nothing;
//   - pass a trusted press of Save to game, Delete from game or Delete old to app/save.ts, which makes the one host call; the host then shows ITS confirmation (as the board has it);
//   - claim nothing before the host's answer: while it is out the dialog says only "Saving to {name}…"; an unclear answer is never a success, and leaves no
//     button that sends again. Keep both and Cancel make no call.
import type { WriteAnswer, SaveGame, Prepared, Press } from '../app/save.js';
import type { EngineFit } from '../engine/types.js';
import { descriptionCount, isBlank, nameCount, DESCRIPTION_MAX, NAME_MAX, type SaveMode, type SgCode } from '../logic/save.js';
import { t } from '../logic/strings.js';
import { openDialog, type Dialog } from './dialog.js';
import { el, replace, setAttrs } from './dom.js';
import { cleanLine } from './sanitize.js';

export const CLASSES: readonly string[] = [
  'fm-scrim', 'fm-dlg', 'fm-dlg-h', 'fm-dlg-b', 'fm-dlg-f', 'fm-ib', 'fm-btn', 'is-pri', 'is-sm', 'fm-field', 'fm-lbl', 'fm-count', 'fm-hint', 'fm-err', 'is-bad',
  'fm-msg', 'fm-toast', 'fm-acts', 'fm-spin', 'fm-lines', 'fm-opts', 'fm-opt',
];
export const ATTRS: Readonly<Record<string, readonly string[]>> = {
  'role': ['dialog', 'alertdialog', 'alert', 'status'], 'aria-label': [], 'aria-hidden': [], 'type': ['button', 'radio', 'text'], 'name': [], 'checked': [], 'value': [], 'disabled': [],
  'dir': ['auto'], 'spellcheck': [], 'data-tone': ['ok', 'warn', 'bad', 'own'],
};

/** The fit the dialog saves, read when the dialog opens. `replace`: the in-game fitting this fit came from, offered as "Replace '{old}'" for its own character. */
export interface SaveSource {
  fit: EngineFit; name: string; description: string;
  replace: { characterId: number; fittingId: number; name: string } | null;
}
export interface SaveViewDeps {
  game: SaveGame;
  /** The characters of the picker (the plugin's granted characters). */
  characters(): ReadonlyArray<{ id: number; name: string }>;
  /** "{name} has {count} saved fittings.": the count of that character's in-game rows, or null (not read). */
  count(characterId: number): number | null;
  /** Whether the character can fly the fit; null when it cannot be told (no note). */
  canFly(fit: EngineFit, characterId: number): Promise<boolean | null>;
  /** The character to pick first when the fit has no in-game source (the shown character), or null. */
  preferred(): number | null;
  /** Open Characters: opens the host's Characters page for that character (no re-sign-in: saving fittings is turned on there by the user). Without it the note about saving being off has no button. */
  openCharacters?(characterId: number): void;
}
export interface SaveView {
  /** The dialog, from the user's press of Save to game. False (and nothing opens) for an untrusted event or while a write is out. */
  openSave(ev: Press, source: () => Promise<SaveSource | null>): boolean;
  /** The confirmation, from the user's act on Delete from game. False (and nothing opens) for an untrusted event or while a write is out. */
  openDelete(ev: Press, target: { characterId: number; fittingId: number; name: string }): boolean;
  /** Whether a Save to game or Delete from game dialog is open. */
  isOpen(): boolean;
  destroy(): void;
}

type Tone = 'ok' | 'warn' | 'bad' | 'own';
const TONE: Readonly<Record<SgCode, Tone>> = {
  'SG-1': 'own', 'SG-2': 'bad', 'SG-3': 'bad', 'SG-4': 'warn', 'SG-5': 'warn', 'SG-6': 'warn', 'SG-7': 'warn', 'SG-8': 'warn', 'SG-9': 'own',
  'SG-10': 'ok', 'SG-11': 'ok', 'SG-12': 'warn', 'SG-13': 'bad', 'SG-14': 'bad', 'SG-15': 'warn', 'SG-16': 'warn',
};

export function mount(doc: Document, host: HTMLElement, deps: SaveViewDeps): SaveView {
  const { game } = deps;
  let dialog: Dialog | null = null;

  const nameOf = (id: number): string => cleanLine(deps.characters().find((c) => c.id === id)?.name ?? '');
  /** A board button whose handler gets the click event (the gate reads isTrusted). */
  const press = (label: string, o: { pri?: boolean; bad?: boolean; sm?: boolean; disabled?: boolean }, on: (ev: Press) => void): HTMLButtonElement => {
    const b = el(doc, 'button', { cls: ['fm-btn', o.pri === true && 'is-pri', o.bad === true && 'is-bad', o.sm === true && 'is-sm'], attrs: { type: 'button', disabled: o.disabled === true ? true : undefined }, text: label });
    b.addEventListener('click', (ev) => { on(ev); });
    return b;
  };
  const toast = (code: SgCode, text: string, ...kids: HTMLElement[]): HTMLElement =>
    el(doc, 'div', { cls: 'fm-toast', attrs: { 'data-tone': TONE[code], role: 'status' } }, ...(code === 'SG-9' ? [el(doc, 'span', { cls: 'fm-spin', attrs: { 'aria-hidden': true } })] : []),
      el(doc, 'p', { attrs: { dir: 'auto' }, text }), ...kids);
  /** Open Characters: the action row of the note, or nothing when the host cannot open Characters. Pressing it changes no hold and enables nothing. */
  const charactersActs = (characterId: number | null): HTMLElement[] =>
    deps.openCharacters === undefined || characterId === null ? [] : [el(doc, 'div', { cls: 'fm-acts' }, press(t('fm.sg.6.act'), { sm: true }, () => { deps.openCharacters?.(characterId); }))];
  /** The text of a result code for this character (saving off is drawn by the form, the old-fitting result with its buttons). */
  const resultText = (code: SgCode, who: string, fitName: string, message: string, button: 'save' | 'delete' | 'old' = 'save'): string => {
    switch (code) {
      case 'SG-8': return t(button === 'delete' ? 'fm.sg.8.delete' : button === 'old' ? 'fm.sg.8.deleteOld' : 'fm.sg.8');
      case 'SG-10': return t('fm.sg.10', { name: who, fit: fitName });
      case 'SG-11': return t('fm.sg.11', { name: who });
      case 'SG-12': return t('fm.sg.12');
      case 'SG-13': return t('fm.sg.13', { message: cleanLine(message) });
      case 'SG-14': return t('fm.sg.14', { name: who });
      case 'SG-6': return t('fm.sg.6', { name: who });
      case 'SG-16': return t('fm.sg.16');
      default: return t('fm.sg.15');
    }
  };
  function closeDialog(): void { const d = dialog; dialog = null; d?.close(); }

  // ---- the Save to game dialog ------------------------------------------------------------------------------------------------------------------
  function openSave(ev: Press, source: () => Promise<SaveSource | null>): boolean {
    if (ev.isTrusted !== true || game.busy()) return false;
    closeDialog();
    let src: SaveSource | null = null;
    let prepared: Prepared | null = null;
    let picked: number | null = null;
    let mode: 'add' | 'replace' = 'add';
    let phase: 'form' | 'saving' | 'done' = 'form';
    let shownNotes = '';
    let loaded = false;                                           // the source is read and prepare answered: the notes under Save say nothing before
    const fly = new Map<number, boolean | null>();

    const title = t('fm.sg.1.title');
    const d: Dialog = openDialog(doc, host, { title, label: title, onClose: () => { if (phase !== 'saving' && dialog === d) closeDialog(); } });
    dialog = d;
    game.open();                                                  // a saving-off hold ends when the dialog opens

    const select = el(doc, 'select');
    const hint = el(doc, 'span', { cls: 'fm-hint', attrs: { dir: 'auto' } });
    const nameIn = el(doc, 'input', { attrs: { type: 'text', spellcheck: false, dir: 'auto' } });
    const nameCnt = el(doc, 'span', { cls: 'fm-count' });
    const nameErr = el(doc, 'span', { cls: 'fm-err', attrs: { role: 'alert' }, text: t('fm.sg.2') });
    const nameField = el(doc, 'label', { cls: 'fm-field' }, el(doc, 'span', { cls: 'fm-lbl' }, el(doc, 'span', { text: t('fm.sg.1.name') }), nameCnt), nameIn);
    const descIn = el(doc, 'textarea', { attrs: { spellcheck: false, dir: 'auto' } });
    const descCnt = el(doc, 'span', { cls: 'fm-count' });
    const descErr = el(doc, 'span', { cls: 'fm-err', attrs: { role: 'alert' }, text: t('fm.sg.3') });
    const descField = el(doc, 'label', { cls: 'fm-field' }, el(doc, 'span', { cls: 'fm-lbl' }, el(doc, 'span', { text: t('fm.sg.1.description') }), descCnt), descIn);
    const notes = el(doc, 'div');
    const why = el(doc, 'p', { cls: 'fm-hint', attrs: { role: 'status' } });   // why Save is off when no SG text says it: a blank name, a fit the game cannot take
    const lines = el(doc, 'ul', { cls: 'fm-lines', attrs: { 'aria-label': t('fm.sg.1.lines') } });
    const addIn = el(doc, 'input', { attrs: { type: 'radio', name: 'how', checked: true } });
    const repIn = el(doc, 'input', { attrs: { type: 'radio', name: 'how' } });
    const repText = el(doc, 'span', { attrs: { dir: 'auto' } });
    const how = el(doc, 'fieldset', { cls: 'fm-opts' }, el(doc, 'legend', { text: t('fm.sg.1.how') }),
      el(doc, 'label', { cls: 'fm-opt' }, addIn, el(doc, 'span', { text: t('fm.sg.1.add') })), el(doc, 'label', { cls: 'fm-opt' }, repIn, repText));
    const result = el(doc, 'div');
    const form = el(doc, 'div', {},
      el(doc, 'label', { cls: 'fm-field' }, el(doc, 'span', { cls: 'fm-lbl' }, el(doc, 'span', { text: t('fm.sg.1.character') })), select, hint),
      nameField, descField, notes, lines, how);
    const cancel = press(t('fm.sg.1.act.cancel'), {}, () => { if (phase !== 'saving' && dialog === d) closeDialog(); });
    const save = press(t('fm.sg.1.act.save'), { pri: true, disabled: true }, (e) => { onSave(e); });
    d.body.append(result, form);          // `why` joins the end of the body while it has a text
    d.foot.append(cancel, save);

    const replaceTarget = (): SaveSource['replace'] => (src?.replace != null && src.replace.characterId === picked && !game.gone(picked).has(src.replace.fittingId) ? src.replace : null);
    const modeNow = (): SaveMode => { const r = replaceTarget(); return mode === 'replace' && r !== null ? { replace: { fittingId: r.fittingId, name: r.name } } : 'add'; };
    const request = (): Parameters<SaveGame['form']>[0] => ({
      characterId: picked ?? 0, prepared, name: nameIn.value, description: descIn.value, mode: modeNow(), fitsCharacter: picked === null || fly.get(picked) !== false,
    });

    /** Draws the parts of the form that follow the input; the fields themselves stay (the caret and the focus are kept). */
    function sync(): void {
      if (phase === 'done') return;
      const who = picked === null ? '' : nameOf(picked);
      const n = picked === null ? null : deps.count(picked);
      hint.textContent = n === null || picked === null ? '' : t('fm.sg.1.count', { name: who, count: n });
      const nn = nameCount(nameIn.value); const dn = descriptionCount(descIn.value);
      nameCnt.textContent = t('fm.sg.1.nameCount', { n: nn });
      descCnt.textContent = t('fm.sg.1.descriptionCount', { n: dn });
      nameField.classList.toggle('is-bad', nn > NAME_MAX);
      if (nn > NAME_MAX) { if (nameErr.parentNode === null) nameField.appendChild(nameErr); } else nameErr.remove();
      descField.classList.toggle('is-bad', dn > DESCRIPTION_MAX);
      if (dn > DESCRIPTION_MAX) { if (descErr.parentNode === null) descField.appendChild(descErr); } else descErr.remove();
      const f = game.form(request());
      const msg = (code: SgCode, text: string, ...more: HTMLElement[]): HTMLElement => el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': TONE[code], role: 'status' } }, el(doc, 'p', { attrs: { dir: 'auto' }, text }), ...more);
      const notesKey = JSON.stringify([f.notes, who, picked, deps.openCharacters !== undefined, prepared?.droppedNames ?? []]);
      if (notesKey !== shownNotes) {                              // a rebuild that changes nothing would drop the focus of the Open Characters button
      shownNotes = notesKey;
      const focused = doc.activeElement !== null && notes.contains(doc.activeElement);
      replace(notes, f.notes.flatMap((c) => {
        switch (c) {
          case 'SG-4': return [msg(c, t('fm.sg.4', { list: (prepared?.droppedNames ?? []).map(cleanLine).join(', ') }))];
          case 'SG-5': return [msg(c, t('fm.sg.5', { name: who }))];
          case 'SG-6': return [msg(c, t('fm.sg.6', { name: who }), ...charactersActs(picked))];
          case 'SG-7': return [msg(c, t('fm.sg.7'))];
          default: return [];                                   // the name and character errors stand in their fields
        }
      }));
      if (focused) (notes.querySelector('button') as HTMLElement | null)?.focus();   // the notes did change: the focus goes to the new button
      }
      const r = replaceTarget();
      if (r === null) { how.remove(); mode = 'add'; addIn.checked = true; repIn.checked = false; } else {
        repText.textContent = t('fm.sg.1.replace', { old: cleanLine(r.name) });
        if (how.parentNode === null) form.appendChild(how);
      }
      const whyText = !loaded ? '' : isBlank(nameIn.value) ? t('fm.sg.1.noteName') : prepared === null ? t('fm.sg.1.notePrepare') : '';
      if (whyText === '') why.remove(); else { why.textContent = whyText; if (why.parentNode === null) d.body.appendChild(why); }
      setAttrs(save, { disabled: phase === 'saving' || !f.canSave });
      setAttrs(cancel, { disabled: phase === 'saving' ? true : undefined });
      for (const f0 of [select, nameIn, descIn, addIn, repIn]) setAttrs(f0, { disabled: phase === 'saving' ? true : undefined });
    }
    function pickCharacter(id: number): void {
      picked = id;
      game.pick(id);
      select.value = String(id);
      if (src !== null && !fly.has(id)) {
        fly.set(id, null);
        void deps.canFly(src.fit, id).then((ok) => { fly.set(id, ok); sync(); }, () => undefined);
      }
      sync();
    }

    function onSave(e: Press): void {
      if (phase !== 'form' || picked === null || prepared === null) return;
      const who = nameOf(picked);
      const fitName = nameIn.value;
      const r = request();
      const call = game.save(e, { ...r, prepared });              // the host call is made in here, inside the press, or not at all
      if (call === null) return;
      phase = 'saving';
      replace(result, [toast('SG-9', t('fm.sg.9', { name: who }))]);
      sync();
      const replaced = replaceTarget();
      const characterId = picked;
      void call.then((a) => { if (dialog === d) answered(a, who, fitName, characterId, replaced); });
    }
    /** The host's answer to a save. Nothing before it claimed a result. */
    function answered(a: WriteAnswer, who: string, fitName: string, characterId: number, replaced: SaveSource['replace']): void {
      phase = 'form';
      const code = a.code;
      if (code === null || code === 'SG-6') { replace(result, []); sync(); d.settle(); return; }    // cancelled: the dialog stays as it was; saving off: the form shows it and holds Save
      if (code === 'SG-10' || code === 'SG-11' || code === 'SG-16') { done([toast(code, resultText(code, who, cleanLine(fitName), a.message))]); return; }
      if (code === 'SG-12' && replaced !== null) { done([halfDone(who, characterId, replaced)]); return; }
      replace(result, [toast(code, resultText(code, who, cleanLine(fitName), a.message))]);   // nothing was written; the draft is unchanged and Save stays
      sync(); d.settle();
    }
    /** A final answer: only the result stays; no button sends again (an unclear one especially: the game's list is read again, in the background). */
    function done(kids: HTMLElement[]): void {
      phase = 'done';
      replace(d.body, kids);
      replace(d.foot, []);
      d.settle();
    }
    /** The new fitting is saved, the old one is not deleted. Delete old (a trusted press, one host delete call) or Keep both (no call). */
    function halfDone(who: string, characterId: number, old: NonNullable<SaveSource['replace']>): HTMLElement {
      const line = el(doc, 'p', { attrs: { dir: 'auto' }, text: t('fm.sg.12') });
      const box = el(doc, 'div', { cls: 'fm-toast', attrs: { 'data-tone': TONE['SG-12'], role: 'status' } });
      let charactersRow: HTMLElement | null = null;
      const delOld = press(t('fm.sg.12.act.delete'), { sm: true }, (e) => {
        const call = game.remove(e, { characterId, fittingId: old.fittingId });
        if (call === null) return;
        setAttrs(delOld, { disabled: true }); setAttrs(keep, { disabled: true });
        void call.then((a) => {
          if (dialog !== d) return;
          if (a.outcome && 'status' in a.outcome && a.outcome.status === 'deleted') { done([toast('SG-11', t('fm.sg.11', { name: who }))]); return; }
          if (a.code === 'SG-16') { done([toast('SG-16', t('fm.sg.16'))]); return; }
          setAttrs(delOld, { disabled: undefined }); setAttrs(keep, { disabled: undefined });
          line.textContent = a.code === null ? t('fm.sg.12') : `${t('fm.sg.12')} ${resultText(a.code, who, '', a.message, 'old')}`;
          if (a.code === 'SG-6' && charactersRow === null) { charactersRow = charactersActs(characterId)[0] ?? null; if (charactersRow !== null) box.appendChild(charactersRow); }   // saving off after the replace save: the same button
        });
      });
      const keep = press(t('fm.sg.12.act.keep'), { sm: true }, () => { if (!game.busy()) closeDialog(); });
      replace(box, [line, el(doc, 'div', { cls: 'fm-acts' }, delOld, keep)]);
      return box;
    }

    select.addEventListener('change', () => { const id = Number(select.value); if (Number.isSafeInteger(id) && id > 0 && phase === 'form') { replace(result, []); pickCharacter(id); } });
    nameIn.addEventListener('input', () => { sync(); });
    descIn.addEventListener('input', () => { sync(); });
    addIn.addEventListener('change', () => { mode = 'add'; sync(); });
    repIn.addEventListener('change', () => { mode = 'replace'; sync(); });

    const chars = deps.characters();
    replace(select, chars.map((c) => el(doc, 'option', { attrs: { value: String(c.id) }, text: cleanLine(c.name) })));
    sync(); d.settle();
    void (async () => {
      const [s] = await Promise.all([source().catch(() => null), game.refreshAllowed()]);
      if (dialog !== d) return;
      src = s;
      if (s !== null) {
        nameIn.value = s.name; descIn.value = s.description;
        prepared = await game.prepare(s.fit, s.name, s.description);
        if (dialog !== d) return;
        replace(lines, (prepared?.lines ?? []).map((l) => el(doc, 'li', { attrs: { dir: 'auto' }, text: cleanLine(l) })));
      }
      loaded = true;
      const first = s?.replace?.characterId ?? deps.preferred();
      const start = chars.find((c) => c.id === first) ?? chars[0];
      if (start !== undefined) pickCharacter(start.id); else sync();
    })();
    return true;
  }

  // ---- Delete from game ------------------------------------------------------------------------------------------------------------------------
  function openDelete(ev: Press, target: { characterId: number; fittingId: number; name: string }): boolean {
    if (ev.isTrusted !== true || game.busy()) return false;
    closeDialog();
    let out = false;
    const title = t('fm.lb.24.title');
    const d: Dialog = openDialog(doc, host, { title, label: title, role: 'alertdialog', onClose: () => { if (!out && dialog === d) closeDialog(); } });
    dialog = d;
    const who = nameOf(target.characterId);
    const result = el(doc, 'div');
    const go = press(t('fm.lb.24.act.delete'), { bad: true, disabled: true }, (e) => {
      const call = game.remove(e, { characterId: target.characterId, fittingId: target.fittingId });   // the host call is made in here, inside the press, or not at all
      if (call === null) return;
      out = true;
      setAttrs(go, { disabled: true }); setAttrs(cancel, { disabled: true });
      void call.then((a) => {
        out = false;
        if (dialog !== d) return;
        if ('status' in a.outcome && a.outcome.status === 'deleted') { closeDialog(); return; }      // the row goes with the re-read
        setAttrs(cancel, { disabled: undefined });
        if (a.code === null) { setAttrs(go, { disabled: undefined }); return; }                  // cancelled in the host's confirmation: nothing was deleted
        replace(result, [toast(a.code, resultText(a.code, who, '', a.message, 'delete'), ...(a.code === 'SG-6' ? charactersActs(target.characterId) : []))]);
        if (a.code === 'SG-16' || a.code === 'SG-6') { replace(d.foot, [cancel]); d.settle(); return; }   // unclear, or the character must sign in again: no second delete from here
        setAttrs(go, { disabled: undefined });
        d.settle();
      });
    });
    const cancel = press(t('fm.lb.24.act.cancel'), {}, () => { if (!out && dialog === d) closeDialog(); });
    d.body.append(el(doc, 'p', { attrs: { dir: 'auto' }, text: t('fm.lb.24', { name: cleanLine(target.name), character: who }) }), result);
    d.foot.append(cancel, go);
    d.settle();
    void game.refreshAllowed().then((ok) => {
      if (dialog !== d) return;
      if (ok) { setAttrs(go, { disabled: undefined }); return; }
      replace(result, [el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': TONE['SG-7'], role: 'status' } }, el(doc, 'p', { text: t('fm.sg.7') }))]);
    });
    return true;
  }

  return {
    openSave, openDelete,
    isOpen: () => dialog !== null,
    destroy() { closeDialog(); },
  };
}
