// The paste box. What is read is not kept here: the box empties, and text that is not intel is gone. A Local list writes nothing until it has a system.
import type { App, IntakeResult } from '../app/app.js';
import type { Universe } from '../data/universe.js';
import { suggestSystems } from '../logic/resolve.js';
import { button, el, icon } from './dom.js';

export const HOOKS = ['paste', 'paste-text', 'paste-go', 'paste-result', 'paste-system', 'paste-suggest', 'paste-add', 'paste-cancel'];
export const CLASSES = ['in-paste', 'in-paste-row', 'in-input', 'in-btn', 'in-note', 'in-ask', 'in-ask-row', 'in-chip'];
export const STATES = ['idle', 'need-system', 'done'];

export interface PasteView { show(r: IntakeResult): void }

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

export function mountPaste(root: HTMLElement, app: App, u: Universe, now: () => number): PasteView {
  const form = el('form', { cls: 'in-paste', t: 'paste', state: 'idle' });
  const row = el('div', { cls: 'in-paste-row' });
  const text = el('textarea', { cls: 'in-input', t: 'paste-text' });
  text.rows = 1;
  text.setAttribute('aria-label', 'Paste intel');
  text.placeholder = 'Paste an intel line or a Local list';
  const go = el('button', { cls: 'in-btn', t: 'paste-go' });
  go.type = 'submit';
  go.append(icon('read', 'in-ico'), document.createTextNode('Read'));
  row.append(text, go);
  form.append(row);
  root.append(form);

  let ask: HTMLElement | null = null;
  let result: HTMLElement | null = null;

  function clear(state: 'idle' | 'need-system' | 'done'): void {
    ask?.remove(); ask = null;
    result?.remove(); result = null;
    form.setAttribute('data-state', state);
  }
  function say(message: string): void {
    clear('done');
    result = el('p', { cls: 'in-note', t: 'paste-result', text: message });
    result.setAttribute('role', 'status');
    form.append(result);
  }

  function askSystem(count: number): void {
    clear('need-system');
    const box = el('div', { cls: 'in-ask' });
    const note = el('span', { cls: 'in-note', text: `${plural(count, 'name')}: a Local list. Which system is it from?` });
    const line = el('div', { cls: 'in-ask-row' });
    const system = el('input', { cls: 'in-input', t: 'paste-system' });
    system.setAttribute('aria-label', 'System');
    const add = button({ cls: 'in-btn', t: 'paste-add', text: 'Add' });
    const cancel = button({ cls: 'in-btn', t: 'paste-cancel', text: 'Cancel' });
    line.append(system, add, cancel);
    const hints = el('div', { cls: 'in-ask-row' });
    box.append(note, line, hints);
    const take = (index: number): void => { app.addLocal(index, count, now()); say(`${plural(count, 'name')} added to ${u.names[index]}.`); };
    const typed = (): void => {
      hints.replaceChildren(...suggestSystems(u, system.value).map(i => {
        const chip = button({ cls: 'in-chip', t: 'paste-suggest', text: u.names[i] });
        chip.addEventListener('click', () => take(i));
        return chip;
      }));
    };
    const confirm = (): void => {
      const index = u.byName.get(system.value.trim().toLowerCase());
      if (index === undefined) note.textContent = 'No system has that name. Pick one of the suggestions.'; else take(index);
    };
    system.addEventListener('input', typed);
    system.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); confirm(); } });
    add.addEventListener('click', confirm);
    cancel.addEventListener('click', () => clear('idle'));
    ask = box;
    form.append(box);
    system.focus();
  }

  function show(r: IntakeResult): void {
    if (r.kind === 'other') say('Nothing read: this is not intel.');
    else if (r.kind === 'read') say(`Read ${plural(r.lines, 'line')}: ${plural(r.reports, 'report')}, ${r.lines - r.reports} not intel.`);
    else if (r.system < 0) askSystem(r.count);
    else say(`${plural(r.count, 'name')} added to ${u.names[r.system]}.`);
  }

  form.addEventListener('submit', e => {
    e.preventDefault();
    const value = text.value;
    text.value = '';
    if (value.trim() === '') { clear('idle'); return; }
    show(app.intake(value, { channel: null, speaker: '', at: now() }));
  });
  text.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } });
  return { show };
}
