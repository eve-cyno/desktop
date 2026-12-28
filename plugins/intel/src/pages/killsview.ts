// The action strip of an open row and the kills block under it. Everything here starts from a click: a report arriving asks nothing of the network.
import { ageText } from '../logic/rowview.js';
import { NO_CHARACTER, attackersText, iskText, killsHead, type KillsView } from '../logic/kills.js';
import { button, el } from './dom.js';

export const HOOKS = ['feed-actions', 'feed-kills', 'feed-route', 'feed-waypoint', 'feed-note', 'kills', 'kills-row', 'kills-attribution'];
export const CLASSES = ['in-acts', 'in-kills', 'in-kills-head', 'in-kills-list', 'in-kill', 'in-kill-ship', 'in-kill-isk', 'in-kill-n', 'in-kill-url', 'in-attr'];
export const STATES = ['loading', 'ready', 'empty', 'hourly', 'quota', 'refused'];
const FAILED = 'That did not work. Try again.';

export interface DemandHooks {
  characters(): { id: number; label: string }[];
  kills(system: number): Promise<KillsView>;
  route(system: number): Promise<string>;
  waypoint(system: number, characterId: number): Promise<string>;
  openLink(url: string): Promise<unknown>;
}
export interface DemandPanel { refresh(): void; remove(): void }

function killLink(url: string, open: (url: string) => void): HTMLButtonElement {
  const b = button({ cls: 'in-kill-url', text: 'zKillboard' });
  b.title = url;
  b.addEventListener('click', () => { open(url); });
  return b;
}

function killRow(k: Extract<KillsView, { state: 'ready' }>['kills'][number], now: number, open: (url: string) => void): HTMLLIElement {
  const li = el('li', { cls: 'in-kill', t: 'kills-row' });
  li.append(
    el('span', { cls: 'in-age', text: k.time === null ? '' : ageText(now - k.time) }),
    el('span', { cls: 'in-kill-ship', text: k.ship }),
    el('span', { cls: 'in-kill-isk', text: iskText(k.value) }),
    el('span', { cls: 'in-kill-n', text: attackersText(k.attackers) }),
  );
  if (k.url !== '') li.append(killLink(k.url, open));
  return li;
}

export function mountDemand(li: HTMLElement, system: number, hooks: DemandHooks, now: () => number): DemandPanel {
  const strip = el('div', { cls: 'in-acts', t: 'feed-actions' });
  const kills = button({ cls: 'in-chip', t: 'feed-kills', text: 'Kills' });
  const route = button({ cls: 'in-chip', t: 'feed-route', text: 'Route' });
  const note = el('p', { cls: 'in-note', t: 'feed-note' });
  note.setAttribute('role', 'status');
  let block: HTMLElement | null = null;
  const chips = new Map<number, HTMLButtonElement>();
  let said = '';

  const drawNote = (none: boolean): void => {
    const text = said !== '' ? said : none ? NO_CHARACTER : '';
    if (note.textContent !== text) note.textContent = text;   // a status line read out once, not once a second
    if (text === '') note.remove(); else if (note.parentNode === null) strip.append(note);
  };
  const say = (text: string): void => { said = text; drawNote(false); };

  function show(v: KillsView): void {
    const box = el('div', { cls: 'in-kills', t: 'kills', state: v.state });
    const head = el('p', { cls: 'in-kills-head', text: killsHead(v) });
    head.setAttribute('role', 'status');
    box.append(head);
    if (v.state === 'ready') {
      const list = el('ul', { cls: 'in-kills-list' });
      list.append(...v.kills.map(k => killRow(k, now(), url => { void hooks.openLink(url).then(() => { say(''); }, () => { say(FAILED); }); })));
      box.append(list);
    }
    if ((v.state === 'ready' || v.state === 'empty' || v.state === 'hourly') && v.attribution !== '') {
      const p = el('p', { cls: 'in-attr', t: 'kills-attribution', text: v.attribution });
      p.title = v.sources;
      box.append(p);
    }
    block?.remove();
    block = box;
    strip.after(box);
  }

  function waiting(b: HTMLButtonElement, work: () => Promise<string>): void {
    b.disabled = true;
    void work().then(say, () => { say(FAILED); }).finally(() => { b.disabled = false; });
  }

  /** Chips are kept by character: one that jumps must not lose a press, the focus or its call in flight to a rebuild. */
  function refresh(): void {
    const list = hooks.characters();
    const want = new Set(list.map(c => c.id));
    for (const [id, b] of chips) if (!want.has(id)) { b.remove(); chips.delete(id); }
    let after: Element = route;
    for (const c of list) {
      let b = chips.get(c.id);
      if (b === undefined) {
        const chip = button({ cls: 'in-chip', t: 'feed-waypoint', text: `Waypoint: ${c.label}` });
        chip.addEventListener('click', () => waiting(chip, () => hooks.waypoint(system, c.id)));
        chips.set(c.id, chip);
        b = chip;
      }
      if (after.nextElementSibling !== b) after.after(b);
      after = b;
    }
    if (list.length > 0 && said === NO_CHARACTER) said = '';
    drawNote(list.length === 0);
  }

  kills.addEventListener('click', () => {
    kills.disabled = true;
    show({ state: 'loading' });
    void hooks.kills(system).then(show, () => show({ state: 'refused', message: 'The data API is not available right now.' })).finally(() => { kills.disabled = false; });
  });
  route.addEventListener('click', () => waiting(route, () => hooks.route(system)));

  strip.append(kills, route);
  li.append(strip);
  refresh();
  return { refresh, remove: () => { strip.remove(); block?.remove(); } };
}
