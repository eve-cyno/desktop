// GENERATED from host/shared/promptnote.ts by scripts/sync-shared.mjs: do not edit.
// The prompt's per-character note: one rule for the host (prompts.ts, the view) and the page (renderer-src/prompt.ts,
// the first draw and every switch). Pure; copied into both trees by scripts/sync-shared.mjs.

/** Whether the note shows: a required row asks a marked scope (it is per character too), or one of its marked optional rows is switched on. */
export const perCharacterNoteShown = (v: { perCharacterNote?: { keys: readonly string[]; required?: true } }, isOn: (key: string) => boolean): boolean =>
  v.perCharacterNote?.required === true || (v.perCharacterNote?.keys ?? []).some(isOn);

/**
 * The note's words now: the text of each group whose marked rows are on (or asked as required), each once, in the rows' order. With
 * every group on it is `text`, the whole note. A hidden note (no group shows) and a view without `groups` keep `text`. With
 * `lead`, each group's text is its tail and the lead comes once before them, so one group on reads that group's whole note.
 */
export const perCharacterNoteWords = (v: { perCharacterNote?: { text: string; lead?: string; groups?: readonly { text: string; keys: readonly string[]; required?: true }[] } },
  isOn: (key: string) => boolean): string => {
  const n = v.perCharacterNote;
  if (n === undefined) return '';
  const on = (n.groups ?? []).filter(g => g.required === true || g.keys.some(isOn));
  if (on.length === 0) return n.text;
  return [...(n.lead !== undefined ? [n.lead] : []), ...on.map(g => g.text)].join(' ');
};
