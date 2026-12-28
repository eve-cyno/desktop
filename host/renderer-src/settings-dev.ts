// Settings > Plugins, the developer slab (board desktop-host-settings-plugins-dev): one slab under the plugin list with
// the switch "Load a plugin from a folder" (off by default), the folder line with Choose folder and Reload, the plugin loaded from it or the one
// problem line. The host says everything (`dev.state`, `dev.changed`); this draws it. The folder path and the plugin's name go in as text.
// Before the host's first scan every `dev.*` call answers `unavailable`: the slab stays as it is (off at the start), with no message.
import { call, on } from './bridge.js';
import { $, tpl } from './dom.js';
import { press } from './common.js';
import type { DevFolderView } from '../shared/hostui';

/** The board's problem lines, one per host problem. */
const PROBLEM = { id_taken: 'Another plugin already uses this id', not_loadable: 'plugin.json cannot be loaded', not_a_folder: 'This is not a folder' } as const;

/** The "From folder" tag of a plugin row (the board's status cell). */
export const folderTag = (): HTMLElement => $(tpl('pg-dev-tag'), '.tag');

/**
 * Mounts the slab as the last child of `page`; `placeDevSlab` moves it under the plugin list after each redraw of the table. Returns the
 * function that removes it and its listeners.
 */
export function mountDevSlab(page: HTMLElement): () => void {
  const hostEl = document.createElement('div');
  hostEl.dataset.devSlab = '';
  page.append(hostEl);
  let gone = false;
  let view: DevFolderView = { on: false, folder: null, plugin: null, problem: null };
  let tail: Promise<unknown> = Promise.resolve(); // the host calls of the presses, one after the other (the host queues them too); none is dropped

  const apply = (v: DevFolderView): void => { if (!gone) { view = v; draw(); } };
  /** A host call, started when the earlier ones have answered: its answer is the new view. `unavailable` (before the first scan) and any other refusal change nothing; the view is read again. */
  const run = (start: () => Promise<DevFolderView>): void => {
    tail = tail.then(() => (gone ? undefined : start().then(apply, () => (gone ? undefined : call('dev.state', {}).then(apply, () => {})))));
  };

  function draw(): void {
    const held = document.activeElement instanceof HTMLElement && hostEl.contains(document.activeElement) ? document.activeElement.dataset.focus ?? null : null;
    const slab = $(tpl(!view.on ? 'pg-dev-slab-off' : view.problem !== null ? 'pg-dev-slab-problem' : 'pg-dev-slab-on'), '.slab');
    const rows = [...slab.children] as HTMLElement[];
    const tog = $(rows[0], '.tog');
    tog.setAttribute('aria-label', 'Load a plugin from a folder');
    tog.dataset.focus = 'dev-switch';
    press(tog, () => { run(() => call('dev.setOn', { on: !view.on })); });
    tog.setAttribute('role', 'checkbox'); // `press` sets role=button
    tog.setAttribute('aria-checked', String(view.on));
    if (view.on) {
      $(rows[1], '.inp').textContent = view.folder ?? '';
      const [pick, reload] = [...rows[1].querySelectorAll<HTMLElement>('.btn')];
      pick.dataset.focus = 'dev-pick';
      reload.dataset.focus = 'dev-reload';
      press(pick, () => { run(() => call('dev.pickFolder', {})); });
      press(reload, () => { run(() => call('dev.reload', {})); });
      if (view.problem !== null) $(rows[2], 'span:last-child').textContent = PROBLEM[view.problem];
      else if (view.plugin !== null) $(rows[2], '.mono').textContent = `${view.plugin.name} ${view.plugin.version}`;
      else rows[2].remove(); // no folder yet, or nothing loaded: the folder line only
    }
    hostEl.replaceChildren(slab);
    if (held !== null) hostEl.querySelector<HTMLElement>(`[data-focus="${CSS.escape(held)}"]`)?.focus({ preventScroll: true });
  }

  draw();
  const off = on('dev.changed', apply);
  void call('dev.state', {}).then(apply, () => {}); // `unavailable` before the first scan: stay as drawn; `dev.changed` follows the scan
  return () => { gone = true; off(); hostEl.remove(); };
}

/** Puts the mounted slab right after the plugin list (`first`), without moving it when it is there already (a move would drop the focus). */
export function placeDevSlab(page: HTMLElement, first: Element | undefined): void {
  const el = page.querySelector(':scope > [data-dev-slab]');
  if (el && first && first.nextElementSibling !== el) first.after(el);
}
