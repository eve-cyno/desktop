// A visible one-line error on the page when the plugin cannot start; textContent only, never markup.

/** Shows `message` on the page (inside `root` when there is one, else on the body) and returns whether it could. */
export function showFatal(doc: unknown, root: unknown, message: string): boolean {
  const d = doc as { createElement?: (t: string) => { textContent: string; setAttribute(k: string, v: string): void }; body?: { append(e: unknown): void } | null } | null;
  const target = (root ?? d?.body) as { append(e: unknown): void } | null | undefined;
  if (!d?.createElement || !target) return false;
  const p = d.createElement('p');
  p.setAttribute('data-t', 'fatal'); p.setAttribute('role', 'alert');
  p.textContent = message;
  target.append(p);
  return true;
}
