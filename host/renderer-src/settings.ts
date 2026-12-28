// The Settings shell: a section list (`.snav`) beside the page in the wide window, tabs (`.stabs`) above
// it in the narrow one. The sections are DATA: `SECTIONS` below is the whole list, so a later section (Appearance, for example) is one
// more entry with its `mount`, not a change to the shell. A section without a `mount` exists but is `hidden`. The order is fixed: Characters, AI, Hotkeys, Notifications, Privacy, Plugins,
// Appearance, Updates, About. The main page owns the route `settings:<page>`; this module draws into the container it is given and knows
// nothing of the window.
import { $, tpl } from './dom.js';
import { press } from './common.js';
import { mountCharactersPage } from './settings-characters.js';
import { mountAboutPage } from './settings-about.js';
import { mountNotificationsPage } from './settings-notifications.js';
import { mountHotkeysPage } from './settings-hotkeys.js';
import { mountPrivacyPage } from './settings-privacy.js';
import { mountPluginsPage } from './settings-plugins.js';
import { mountPluginFormPage } from './settings-plugin-form.js';
import { mountAppearancePage } from './settings-appearance.js';
import { mountUpdatesPage } from './settings-updates.js';
import { mountAi } from './settings-ai.js';

/** What a page may ask of the main window. */
export type PageContext = {
  /** True in the narrow window (one column). */
  narrow(): boolean;
  /** The re-authorisation dialog: for one character, or (no id) the queue. */
  reauth(characterId?: number): void;
  /** The add-characters wizard. */
  add(): void;
  /** The route's argument (a plugin id for the form or the scroll target), when it has one. */
  arg(): string | undefined;
  /** Replaces the sentence under the page title (wide window). */
  blurb(s: string): void;
  /** Goes to another page of the route `settings:<page>[/<arg>]` (Permissions: `privacy/<id>`, Settings: `plugins/<id>`). */
  navigate(page: string): void;
};

/** A mounted page. The other width never mounts it again: the shell changes around it, and `relayout` changes, on the nodes that are there, what the page
 *  itself draws differently (`PageContext.narrow` already answers for the new width; `head` is the shell's new head). A node that holds a value, the focus or
 *  an open confirm is never replaced for it. A page that looks the same in both widths has no `relayout`. */
export type PageHandle = { destroy(): void; relayout?(head: HTMLElement[]): void };

export type Section = {
  id: string; label: string; /** The narrow tab's label. */ tab: string; icon: string; title: string; blurb: string;
  /** Absent: the section is in the markup but `hidden` until the task that ships it passes its `mount`. */
  mount?: (page: HTMLElement, ctx: PageContext) => PageHandle;
  /** The page of the route `settings:<id>/<arg>` (the plugin's form); it draws its own header, so the title and sentence are not shown. */
  mountArg?: (page: HTMLElement, ctx: PageContext) => PageHandle;
};

export const SECTIONS: readonly Section[] = [
  { id: 'characters', label: 'Characters', tab: 'Characters', icon: 'users', title: 'Characters', blurb: 'ESI access, groups, re-authorise, remove.', mount: mountCharactersPage },
  { id: 'ai', label: 'AI', tab: 'AI', icon: 'spark', title: 'AI', blurb: 'Plugins can use AI only through a provider you add here, and only when you allow it. Keys stay in your system keychain.', mount: mountAi },
  { id: 'hotkeys', label: 'Hotkeys and thumbnails', tab: 'Hotkeys', icon: 'kbd', title: 'Hotkeys and thumbnails', blurb: 'Host-wide parts; plugins add their own rows.', mount: mountHotkeysPage },
  { id: 'notifications', label: 'Notifications', tab: 'Notifications', icon: 'bell', title: 'Notifications', blurb: 'Where EVE-Cyno shows its notifications. To mute a plugin, use Plugins.', mount: mountNotificationsPage },
  { id: 'privacy', label: 'Privacy', tab: 'Privacy', icon: 'eye', title: 'Privacy', blurb: 'What each plugin can see, at any time.', mount: mountPrivacyPage },
  { id: 'plugins', label: 'Plugins', tab: 'Plugins', icon: 'layers', title: 'Plugins', blurb: 'Enable, review permissions, uninstall, mute notifications.', mount: mountPluginsPage, mountArg: mountPluginFormPage },
  { id: 'appearance', label: 'Appearance', tab: 'Appearance', icon: 'theme', title: 'Appearance', blurb: 'Theme, accent and fonts. The layout stays the same in every theme.', mount: mountAppearancePage },
  { id: 'updates', label: 'Updates', tab: 'Updates', icon: 'down', title: 'Updates', blurb: 'App and plugin updates.', mount: mountUpdatesPage },
  { id: 'about', label: 'About', tab: 'About', icon: 'info', title: 'About', blurb: 'Version, legal and community.', mount: mountAboutPage },
];

/** Splits the route `settings:<page>[/<arg>]`: `plugins/<pluginId>` is the plugin's form, `privacy/<pluginId>` the Privacy page scrolled to it. */
export function splitPage(page: string | undefined): { id: string; arg?: string } {
  const p = page ?? '';
  const at = p.indexOf('/');
  if (at < 0) return { id: p };
  const arg = p.slice(at + 1);
  return arg ? { id: p.slice(0, at), arg } : { id: p.slice(0, at) };
}

/** The section of the route `settings:<page>[/<arg>]` that exists and is shown; the first shown one otherwise (then the argument is dropped). */
export function sectionOf(page: string | undefined): Section {
  const shown = SECTIONS.filter(s => s.mount);
  return shown.find(s => s.id === splitPage(page).id) ?? shown[0];
}

/** The route's argument, only when its section exists and is shown. */
function argOf(page: string | undefined): string | undefined {
  const { id, arg } = splitPage(page);
  return SECTIONS.some(s => s.mount && s.id === id) ? arg : undefined;
}

export type Settings = {
  /** Shows the page (no-op when it is the one shown). */
  show(page: string): void;
  page(): string;
  /** The window or the rail may have changed the width mode: fit the shell and the page to it, in place. */
  refresh(): void;
  destroy(): void;
};

export type SettingsActions = Omit<PageContext, 'blurb' | 'arg' | 'navigate'> & {
  /** A section was chosen (the main page keeps the route `settings:<page>`). */
  navigate(page: string): void;
};

export function mountSettings(root: HTMLElement, acts: SettingsActions, initial: string): Settings {
  let current = sectionOf(initial);
  let currentArg = argOf(initial);
  let narrow = acts.narrow();
  let handle: PageHandle | undefined;
  let host: HTMLElement | undefined; // the `.spage`
  let head: HTMLElement | undefined; // the sentence under the title
  let headNodes: ChildNode[] = []; // the shell's head in front of the page's own nodes
  let said = ''; // the sentence as it reads now (a page may replace it): the narrow head has no line for it
  let gone = false;

  // A section chosen while a route argument is set (the plugin form, Privacy at a plugin) goes back to the plain page.
  const choose = (id: string): void => { if (id !== current.id || currentArg !== undefined) acts.navigate(id); };

  let shell: HTMLElement | undefined; // the shell on screen
  let nav: HTMLElement | undefined; // its `.snav` (wide) or `.stabs` (narrow): kept across a section pick
  let mark: HTMLElement | undefined; // the `.snav-mark` (wide only)
  let rev: 'a' | 'b' | undefined; // `data-rev` of the page: flipped on every pick so the page's rise plays again
  const shown = (s: Section): boolean => !!s.mount;
  // The picked item's place among the items that take room (a hidden section takes none): the mark's pitch is 36 px (the board's 34 px item and 2 px gap).
  const markAt = (): number => SECTIONS.filter(shown).findIndex(s => s.id === current.id);
  // Moves the highlight to the current section without rebuilding the shell (the mark slides, the tab changes at once).
  function pick(): void {
    if (!nav) return;
    for (const el of nav.querySelectorAll<HTMLElement>('[data-page]')) el.classList.toggle('on', el.dataset.page === current.id);
    mark?.style.setProperty('--at', String(Math.max(0, markAt())));
  }

  /** The shell of the width in use, with its section list (`nav`); nothing is attached yet. */
  function newShell(): HTMLElement {
    const el = tpl(narrow ? 'set-shell-narrow' : 'set-shell').firstElementChild as HTMLElement;
    mark = undefined;
    if (narrow) {
      nav = $(el, '.stabs');
      const proto = tpl('set-tab').firstElementChild as HTMLElement;
      nav.replaceChildren(...SECTIONS.map(s => {
        const tab = proto.cloneNode(true) as HTMLElement;
        tab.textContent = s.tab;
        tab.dataset.page = s.id;
        tab.hidden = !s.mount;
        if (s.mount) press(tab, () => choose(s.id));
        return tab;
      }));
    } else {
      nav = $(el, '.snav');
      const proto = $(tpl('set-si'), '.si');
      mark = document.createElement('span');
      mark.className = 'snav-mark'; // the one new element of this motion: it draws the highlight the picked item draws without it
      nav.replaceChildren(mark, ...SECTIONS.map(s => {
        const si = proto.cloneNode(true) as HTMLElement;
        si.querySelector('use')?.setAttribute('href', `#i-${s.icon}`);
        si.lastChild!.textContent = s.label; // the text node after the icon
        si.dataset.page = s.id;
        si.hidden = !s.mount;
        if (s.mount) press(si, () => choose(s.id));
        return si;
      }));
    }
    pick(); // before the shell is attached: the mark starts at its place, it does not slide there
    return el;
  }

  function build(): void {
    handle?.destroy();
    handle = undefined;
    shell = newShell();
    host = $(shell, '.spage');
    host.classList.add('scroll'); // the host scrollbar; the board's page clips, and more rows than fit must stay reachable
    rev = undefined;
    root.replaceChildren(shell);
    mountPage();
  }

  /** The other width: the shell and the page's element stay and take the other board's classes and styles; only the section list and the head are new nodes. */
  function refit(): void {
    if (!shell || !host || !nav) return;
    const top = host.scrollTop;
    const list = nav;
    const held = list.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.page : undefined;
    const fresh = newShell();
    shell.style.cssText = fresh.style.cssText;
    list.replaceWith(nav);
    if (held !== undefined) nav.querySelector<HTMLElement>(`[data-page="${held}"]`)?.focus({ preventScroll: true }); // the same section in the other list
    const slot = $(fresh, '.spage');
    host.className = slot.className;
    host.classList.add('scroll');
    host.style.cssText = slot.style.cssText;
    delete host.dataset.rev; // no rise: the page did not change
    rev = undefined;
    const els = (nodes: ChildNode[]): HTMLElement[] => nodes.filter((n): n is HTMLElement => n instanceof HTMLElement);
    const hidden = els(headNodes).some(n => n.hidden); // the page hides the head while it shows a form of its own
    for (const n of headNodes) n.remove();
    headNodes = headOf();
    for (const el of els(headNodes)) el.hidden = hidden;
    host.prepend(...headNodes);
    handle?.relayout?.(els(headNodes));
    host.scrollTop = top;
  }

  /** True on a page of its own below the section (the plugin's form): it draws its own header. */
  const isSub = (): boolean => currentArg !== undefined && current.mountArg !== undefined;

  /** The head of the section shown, for the width in use. */
  function headOf(): ChildNode[] {
    const t = tpl(narrow ? 'set-head-narrow' : 'set-head');
    $(t, 'h1').textContent = current.title;
    head = t.querySelector<HTMLElement>('p') ?? undefined;
    if (head) head.textContent = said;
    return [...t.childNodes].filter(n => !(isSub() && n instanceof HTMLElement && n.matches('h1, p')));
  }

  // A section pick keeps the shell and its list: only the page swaps, with its rise (the board's `data-rev` a/b flip).
  function swap(): void {
    if (!host) { build(); return; }
    handle?.destroy();
    handle = undefined;
    pick();
    rev = rev === 'a' ? 'b' : 'a';
    host.dataset.rev = rev;
    host.scrollTop = 0;
    mountPage();
  }

  function mountPage(): void {
    if (!host) return;
    const sec = current;
    said = sec.blurb;
    headNodes = headOf();
    host.replaceChildren(...headNodes);
    root.dataset.page = sec.id;
    handle = (isSub() ? sec.mountArg! : sec.mount!)(host, {
      narrow: () => narrow, reauth: acts.reauth, add: acts.add, arg: () => currentArg,
      blurb: s => { said = s; if (head) head.textContent = s; }, navigate: acts.navigate,
    });
  }

  build();

  return {
    show(page: string): void {
      if (gone) return;
      const next = sectionOf(page), arg = argOf(page);
      if (next.id === current.id && arg === currentArg) return;
      current = next;
      currentArg = arg;
      swap();
    },
    page: () => (currentArg ? `${current.id}/${currentArg}` : current.id),
    refresh(): void {
      if (gone) return;
      const now = acts.narrow();
      if (now === narrow) return;
      narrow = now;
      refit();
    },
    destroy(): void {
      gone = true;
      handle?.destroy();
      handle = undefined;
      root.replaceChildren();
    },
  };
}
