// The fixed sentences of the claude-cli provider, in one object (types.ts draws AI_TEST_TEXT from it; providers/claudecli.ts re-exports it).
// A module of its own so types.ts and the client can both import it without a cycle.

/** The fixed sentences of this provider (a plugin and Settings > AI show them as they are; never Claude Code's own text, that stays out of every log). Wording fixed by the Settings > AI board (2026-10-31). */
export const CLAUDE_CLI_TEXT = {
  missing: 'Claude Code was not found. Install Claude Code, run the command claude once in a terminal to sign in, then try again.',
  signedOut: 'Claude Code is not signed in. Run the command claude once in a terminal to sign in, then try again.',
  bareDefault: 'Claude Code is signed in but would not use that login for this request. Update Claude Code, run the command claude once in a terminal, then try again.',
  shim: 'This is a script, not the Claude Code program. Choose the claude.exe file.',
  dataDown: 'Claude Code could not use the EVE data service. Try again in a moment.',
  contextAbove: 'A CLAUDE.md file sits above the folder Claude Code runs in, so Claude Code would read it. Move or rename that file, then try again.',
  failed: 'Claude Code did not finish the reply. Check that it starts and is signed in, then try again.',
};

/** The model aliases Claude Code takes for `--model`; the provider entry lists exactly these. */
export const CLAUDE_CLI_ALIASES = ['sonnet', 'opus', 'haiku'];
