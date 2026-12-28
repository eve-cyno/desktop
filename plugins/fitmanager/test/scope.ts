// The scope scan: what the window must NOT draw. Test support only (node), never imported by src.
//   The AI hub is drawn in full: the share switch, Stop sharing, the dock and the Ask field; its vocabulary lives on in `scanNoAi`
//   (test/rig.ts) for every window without AI Chat.
//   Save to game is drawn: its dialog and Delete from game have their texts in strings.ts and on screen. What stays banned is its
//   machinery: the scope id `write_fittings` and the host call names `saveFitting` / `deleteFitting` are never drawn (no text, label, class, id or data attribute), and the
//   sources name them only in src/app/save.ts (the one file that calls the host) and the manifest (`permissions.optional.esi`) (test/gui/domscan.test.ts reads both).
//   The Demo flag and the "demo numbers" status text exist in a development build only.
// Two ways in: `scopeOffences(root, o)` reads a window (text, accessible names, placeholders, tooltips, classes, ids, data attributes), and fakedom.ts calls `scopeOfText` and
// `scopeOfAttr` on every node it draws, so a banned thing drawn in ANY test of the suite (the solver dialogs, the menus, the pickers) is an offence of that test file.

/** Texts (case-sensitive, whole phrases) that no screen draws. Empty: those texts are the Save to game dialog's. */
export const BANNED_TEXTS: readonly string[] = [];
/** Ids that name the Save to game machinery: the scope and the host calls. Never drawn; in the sources only in src/app/save.ts and the manifest. */
export const BANNED_IDS: readonly string[] = ['write_fittings', 'saveFitting', 'deleteFitting'];
/** Class names and attributes no board has: the save dialog is drawn with the board's own classes (fm-dlg, fm-field, fm-msg, fm-toast), never with a prefix of its own. */
export const BANNED_CLASSES = /^fm-(sg|savegame|save-game)(-|$)/;
export const BANNED_ATTR = /(^|[-_ ])(sg|savegame)([-_= ]|$)/i;
/** The development-build texts and flag: a release scan refuses them. */
export const DEV_TEXTS: readonly string[] = ['demo numbers', 'development build', 'Demo numbers from the development build'];

/** Offences in one text, or []. */
export function scopeOfText(text: string, release = false): string[] {
  const out: string[] = [];
  for (const b of BANNED_TEXTS) if (text.includes(b)) out.push(`text "${b}"`);
  for (const id of BANNED_IDS) if (text.includes(id)) out.push(`id "${id}"`);
  if (release) for (const d of DEV_TEXTS) if (text.includes(d)) out.push(`dev text "${d}"`);
  return out;
}
/** Offences in one attribute (class, id, data-*, aria-label ...). */
export function scopeOfAttr(name: string, value: string, release = false): string[] {
  const out = scopeOfText(value, release).map((o) => `${name}: ${o}`);
  if (name === 'class') for (const c of value.split(/\s+/)) if (BANNED_CLASSES.test(c)) out.push(`class ${c}`);
  if (name.startsWith('data-') && (BANNED_ATTR.test(`${name}=${value}`))) out.push(`${name}=${value}`);
  if (name === 'id' && BANNED_ATTR.test(value)) out.push(`id=${value}`);
  if (release && name === 'data-flag' && value === 'demo') out.push('data-flag=demo (MN-12)');
  return out;
}

interface NodeLike { nodeType: number; data: string; childNodes: NodeLike[]; attrs: Map<string, string> }
/** Everything a person or a screen reader can meet in a window, scanned for the banned set. `release` adds the development-only flag and texts. */
export function scopeOffences(root: object, o: { release?: boolean } = {}): string[] {
  const bad: string[] = [];
  const release = o.release ?? false;
  const walk = (n: NodeLike): void => {
    for (const c of n.childNodes) {
      if (c.nodeType === 3) { for (const x of scopeOfText(c.data, release)) bad.push(`text: ${x}`); continue; }
      for (const [k, v] of c.attrs) for (const x of scopeOfAttr(k, v, release)) bad.push(x);
      walk(c);
    }
  };
  walk(root as NodeLike);
  return bad;
}

/** Offences drawn by any test of this process through fakedom.ts; never reset by resetRecord. An exit hook fails the test file when it is not empty. */
export const SCOPE_OFFENCES: string[] = [];
let hooked = false;
export function hookScopeExit(): void {
  if (hooked) return; hooked = true;
  process.on('exit', () => {
    if (SCOPE_OFFENCES.length === 0) return;
    process.stderr.write(`scope scan: ${SCOPE_OFFENCES.length} L8 machinery or development-only offence(s) drawn:\n  ${[...new Set(SCOPE_OFFENCES)].slice(0, 20).join('\n  ')}\n`);
    process.exitCode = 1;
  });
}
/** Takes (and clears) what was drawn so far; for the scan's own self-test, which plants a banned element on purpose. */
export function takeScopeOffences(): string[] { return SCOPE_OFFENCES.splice(0); }
