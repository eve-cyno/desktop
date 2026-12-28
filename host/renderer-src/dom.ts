// Small DOM helpers for the host pages. Templates are inert <template data-t="id"> elements copied from the design boards.

/** Clones the content of `<template data-t="<id>">`. */
export function tpl(id: string): DocumentFragment {
  const t = document.querySelector<HTMLTemplateElement>(`template[data-t="${CSS.escape(id)}"]`);
  if (!t) throw new Error(`template not found: ${id}`);
  return t.content.cloneNode(true) as DocumentFragment;
}

/** The first match of `sel` below `root`; throws when missing. */
export function $(root: ParentNode, sel: string): HTMLElement {
  const el = root.querySelector<HTMLElement>(sel);
  if (!el) throw new Error(`element not found: ${sel}`);
  return el;
}

/** A dialog scrim stays this long past `--dur-1` after `.mo-leave` starts (the 120 ms fade, then gone). */
export const LEAVE_PAD_MS = 30;

/**
 * Takes a dialog scrim off the page. At Off (`--dur-1` is 0) it goes at once. Otherwise `.mo-leave` plays the 120 ms fade; the scrim
 * stays in the DOM for `--dur-1` + 30 ms with `inert` set and its pointer off (the board's CSS), so nothing in it can be pressed, then goes. No wait
 * is tied to an `animationend`, and no trust delay (the prompt's ARM_MS, CONFIRM_ARM_MS) reads this.
 */
export function leaveScrim(scrim: HTMLElement): void {
  const ms = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dur-1'));
  if (!(ms > 0) || !scrim.isConnected) { scrim.remove(); return; }
  scrim.inert = true;
  scrim.classList.add('mo-leave');
  setTimeout(() => scrim.remove(), ms + LEAVE_PAD_MS);
}

/** Sets text. Always textContent, never innerHTML: plugin-supplied strings pass through here. */
export function text(el: Element, s: string): void {
  el.textContent = s;
}

/**
 * The fade at the bottom of a clipped dialog list (`.dlg-l::after`) shows only while more rows lie below: `data-more` is "true" then, "false" at the end of the list and
 * when the rows fit (2026-11-10; the board's `.dlg-l[data-more="false"]::after` hides it, a list without the attribute draws it as the board does).
 */
export function setMore(list: HTMLElement, more: boolean): void {
  list.dataset.more = more ? 'true' : 'false';
}
