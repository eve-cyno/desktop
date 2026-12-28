// The note kept with a failed job (sync_state.error_note) when the host refused a call: the host's message, scrubbed and capped.
// Pure. The message can carry the ESI path with a character id (`invalid ESI path "/characters/90000101/wallet/"`), so URLs, paths
// (quoted or bare) and long digit runs never reach the database or the screen.
export const NOTE_MAX = 120;

export function scrubNote(message: string): string {
  return message
    .replace(/[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s'"`]*/g, '')
    .replace(/(["'`])[^"'`\n]*[\\/][^"'`\n]*\1/g, '')
    .replace(/(?:[A-Za-z]:)?[\\/][^\s'"`]*/g, '')
    .replace(/\d{5,}/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, NOTE_MAX)
    .replace(/(?:\s+(?:at|in|on|for|from|to|of|with|by|near|under|into))+$/i, '') // the scrub can leave one dangling: `invalid ESI path at`
    .trim();
}
