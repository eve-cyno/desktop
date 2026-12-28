// Copy through the page, inside the user's gesture. The plugin session refuses every permission (host/src/plugins.ts), so `navigator.clipboard.writeText` is
// refused; `document.execCommand('copy')` on a selected hidden textarea needs no permission, only a user gesture.

/** The part of a document the copy uses; the real `document` and the fake DOM both fit. */
export interface CopyDocLike {
  createElement(tag: string): any;
  body?: any;
  activeElement?: any;
  execCommand?(cmd: string): boolean;
}

/** True when the page put `text` on the clipboard. The textarea is removed and the focus goes back to the element that had it. */
export function copyInGesture(doc: CopyDocLike, text: string): boolean {
  const host = doc.body;
  if (!host || typeof doc.execCommand !== 'function') return false;
  const opener = doc.activeElement;
  const ta = doc.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.setAttribute('aria-hidden', 'true');
  ta.setAttribute('tabindex', '-1');
  ta.setAttribute('style', 'position:fixed;left:-9999px;top:0;opacity:0;pointer-events:none');
  host.appendChild(ta);
  let ok = false;
  try {
    ta.focus?.();
    ta.select();
    ok = doc.execCommand('copy') === true;
  } catch { ok = false; } finally {
    try { if (typeof ta.remove === 'function') ta.remove(); else host.removeChild(ta); } catch { /* already gone */ }
    try { if (opener && typeof opener.focus === 'function') opener.focus({ preventScroll: true }); } catch { /* the opener went away */ }
  }
  return ok;
}
