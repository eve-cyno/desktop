// Every visible string and accessible name the chat page writes, in one place; the board's "Copy" tables are the source, byte for byte.
// Texts that come from elsewhere (the host's AI_MESSAGES sentences, the HistoryError sentences) are shown as received; only their next-step lines are here.
import type { AiErrorCode, AiModelInfo } from '@eve-cyno/plugin-api';
import { HISTORY_LIMITS } from './history.js';
import type { Notice, StepReason } from './toolloop.js';

/** The Fenris Creations disclaimer (board-legal-footers-2026-11-10, L-AC): the text of footer.ac-legal, the same in every plugin and the host. */
export const LEGAL = 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.';

export const W = {
  conversations: 'Conversations',
  newConversation: 'New conversation',
  showConversations: 'Show conversations',
  backToChat: 'Back to chat',
  clearAll: 'Clear all',
  keep: 'Keep',
  deleteOne: 'Delete',
  deleteAll: 'Delete all',
  deleteThis: 'Delete this conversation?',
  deleteTitle: 'Delete',
  noConversations: 'No conversations yet. Send a message to start one.',
  limitNote: `Up to ${HISTORY_LIMITS.conversations} conversations are kept. The oldest are removed first.`,
  provider: 'Provider', model: 'Model',
  noModels: 'No models', noModelsBody: 'This provider lists no models. Add one in Settings > AI.',
  noDataTitle: 'No EVE data in this mode',
  noToolsModel: 'This model cannot use tools. Answers come from the model alone and may be wrong about EVE.',
  noDataApi: 'EVE data tools are not available now. Answers come from the model alone and may be wrong about EVE.',
  emptyTitle: 'Ask about EVE',
  emptyLine1: 'Answers come from EVE data tools and name their sources.',
  emptyLine1NoTools: 'This mode has no EVE data tools. Answers come from the model alone.',
  emptyLine2: 'Conversations are saved on this computer.',
  noProviderTitle: 'No AI provider yet',
  noProviderBody: 'AI Chat needs an AI provider. In EVE-Cyno, open Settings > AI, add a provider and allow AI Chat to use it. Then come back and choose Check again.',
  checkAgain: 'Check again',
  placeholder: 'Ask a question about EVE',
  placeholderNoProvider: 'Set up an AI provider in Settings > AI to start',
  message: 'Message', send: 'Send', sendLabel: 'Send message', stop: 'Stop', stopLabel: 'Stop the answer',
  enter: 'Enter', shiftEnter: 'Shift+Enter', hintMid: ' to send, ', hintEnd: ' for a new line',
  you: 'You', assistant: 'Assistant', conversation: 'Conversation',
  writing: 'Writing…', stopped: 'Stopped', noAnswer: 'No answer',
  copy: 'Copy', copied: 'Copied', pressCtrlC: 'Press Ctrl+C', copyLabel: 'Copy answer',
  stepsLabel: 'Data tools used', done: 'Done', noResult: 'No result', notRun: 'Not run', showFewer: 'Show fewer',
  code: 'Code',
  tryAgain: 'Try again', openList: 'Open the list',
  writingStatus: 'Writing the answer', finished: 'Answer finished', stoppedStatus: 'Answer stopped', copiedStatus: 'Copied', copyFailedStatus: 'Press Ctrl+C to copy',
  // export (board 2026-11-13, copy rows)
  exportBtn: 'Export', exportLabel: 'Export conversation', exportHead: 'Copy this conversation as Markdown', answersOnly: 'Answers only', answersSteps: 'Answers + steps',
  answersOnlyLabel: 'Copy answers only', answersStepsLabel: 'Copy answers with steps', closeExport: 'Close export', close: 'Close',
  exportNote: 'Steps list each data tool, its result state and its sources. No key, pilot or internal id is included.',
  copyWithSteps: 'Copy with steps', copyWithStepsLabel: 'Copy answer with steps', convCopiedStatus: 'Conversation copied', convCopyFailedStatus: 'Copy failed. Press Ctrl+C.',
} as const;

export const countText = (n: number): string => (n === 1 ? '1 conversation' : `${n} conversations`);
export const clearQuestion = (n: number): string => (n === 1 ? 'Delete the only conversation?' : `Delete all ${n} conversations?`);
export const clearOk = (n: number): string => (n === 1 ? W.deleteOne : W.deleteAll);
export const openLabel = (title: string, time: string): string => `Open ${title}, ${time}`;
export const deleteLabel = (title: string): string => `Delete conversation ${title}`;
export const citeLabel = (name: string, license: string): string => `Source: ${name}, licence ${license}`;
export const moreSteps = (k: number): string => (k === 1 ? 'Show 1 more step' : `Show ${k} more steps`);

// ---- errors -----------------------------------------------------------------------------------------------------------------------------------------------
/** The host's fixed sentences (AI_MESSAGES): the next-step line shows only with exactly the sentence of its code; any other sentence (no key stored, the provider busy or having a problem) names its own next step. */
export const NO_PROVIDER_MESSAGE = 'No AI provider is set up.';
const STANDARD: Partial<Record<AiErrorCode, string>> = {
  no_provider: NO_PROVIDER_MESSAGE,
  provider_unreachable: 'The AI provider could not be reached.',
  provider_rejected: 'The AI provider rejected the request.',
};
const NEXT: Record<AiErrorCode, string> = {
  no_provider: 'Open Settings > AI.',
  cap_reached: 'Raise the cap in Settings > AI, or wait until it resets at the start of next month.',
  provider_unreachable: 'Check that the provider is running and that you are online, then try again.',
  provider_rejected: 'Check the key in Settings > AI, or start a new conversation if this one is long.',
  model_unsupported: 'Choose another model in the picker.',
};
/** The next-step line of an error item; none for not_started (its message holds its own next step) and none for another no_provider sentence. */
export function nextStep(code: AiErrorCode | 'not_started', message: string): string | null {
  if (code === 'not_started') return null;
  const standard = STANDARD[code];
  if (standard !== undefined && message !== standard) return null;
  return NEXT[code] ?? null;
}

// ---- notices ----------------------------------------------------------------------------------------------------------------------------------------------
/** "Product A" is the wording of MSG.quota in the host; the board reuses it byte for byte. */
const QUOTA = 'Product A quota reached.';
export type NoticeText = { head?: string; body: string; severity: 'info' | 'warn' };
/** Shown when the conversation used character data and Claude Code is picked (the conversation refuses it). Board 2026-11-11, copy row `claude_cli_refused`. */
export const CLI_REFUSED_TEXT = 'This conversation used character data. Claude Code cannot receive it. Start a new conversation to use Claude Code.';
export function noticeText(code: Notice, keyed: boolean | null, maxRounds: number): NoticeText {
  switch (code) {
    case 'trimmed': return { body: 'Earlier messages were left out to fit the model’s context. The answer may not take them into account.', severity: 'info' };
    case 'no_tools': return { head: 'No EVE data in this mode.', body: 'This answer comes from the model alone and may be wrong about EVE.', severity: 'warn' };
    // no key set: adding one is the advice; a key is set (or unknown): adding a key is no advice
    case 'quota': return { head: QUOTA, body: keyed === false ? 'Add a free data key in Settings > AI.' : 'Try again later.', severity: 'warn' };
    case 'step_limit': return { body: `Reached the limit of ${maxRounds} rounds of data lookups for one answer. Send another message to continue.`, severity: 'info' };
    case 'max_tokens': return { body: 'The answer was cut off at the length limit. Ask it to continue.', severity: 'info' };
    // The Fit manager was there and its tools cannot be used now; the answer goes on with the data tools
    case 'fit_unavailable': return { body: 'Fit manager tools are not available now.', severity: 'warn' };
    // The same for Industry's tools
    case 'industry_unavailable': return { body: 'Industry tools are not available now.', severity: 'warn' };
    case 'claude_cli_refused': return { body: CLI_REFUSED_TEXT, severity: 'warn' };
  }
}
export const NOTICES_ABOVE: readonly Notice[] = ['trimmed', 'no_tools', 'fit_unavailable', 'industry_unavailable', 'claude_cli_refused'];

// ---- failed steps -----------------------------------------------------------------------------------------------------------------------------------------
export const REASON_LINE: Record<StepReason, string> = {
  quota: QUOTA,
  key_required: 'This tool needs a data key. Add a free data key in Settings > AI.',
  key_rejected: 'The data key was rejected. Check it in Settings > AI.',
  not_found: 'The data API has no such tool.',
  bad_arguments: 'The data API refused the arguments.',
  unavailable: 'The data API is not available right now.',
  // The status of a fit tool. not_shared names no character (an unshared result carries none)
  not_shared: 'Share the character in Fit manager first: Skills, then the switch.',
  busy: 'Fit manager is busy with another calculation.',
  timeout: 'Fit manager took too long to answer.',
  industry_timeout: 'Industry took too long to answer.',
  fit_other: 'Fit manager could not answer this call.',
  // Industry's own statuses and failures (the model reads the status itself; these are the step lines)
  industry_not_found: 'Industry does not know that reference.',
  industry_stale: 'Industry: that reference is out of date. Ask for the plan again.',
  industry_assist_off: 'Turn on Assist in Industry to let AI Chat read the plan.',
  industry_busy: 'Industry is busy with another calculation.',
  industry_limit: 'Industry: this plan already holds the most AI proposals at once (20). Accept or dismiss some first.',
  industry_no_project: 'Industry has no project open.',
  industry_no_engine: 'The Industry engine is not available right now.',
  industry_other: 'Industry could not answer this call.',
};

// ---- history failures -------------------------------------------------------------------------------------------------------------------------------------
export type HistOp = 'save' | 'read' | 'change';
export function histNext(state: 'quota' | 'failed', op: HistOp): string {
  if (op === 'save') {
    return state === 'quota'
      ? 'This conversation is kept only while AI Chat stays open. Open the list and delete old conversations to make room. It is saved again as soon as a delete succeeds.'
      : 'This conversation is kept only while AI Chat stays open. Your next message tries to save it again.';
  }
  if (op === 'read') return 'Try again. If it keeps failing, close AI Chat and open it again.';
  return state === 'quota' ? 'Try again after you free some space.' : 'Try again.';
}

// ---- numbers and dates ------------------------------------------------------------------------------------------------------------------------------------
/** A context size as Settings > AI writes it: thousands as k (rounded down), millions as M with two decimals, none for whole millions. */
export function tokensText(n: number): string {
  if (n >= 1_000_000) return Number.isInteger(n / 1_000_000) ? `${n / 1_000_000} M` : `${(n / 1_000_000).toFixed(2)} M`;
  if (n >= 1000) return `${Math.floor(n / 1000)} k`;
  return String(n);
}

/** The option text of a model: "{id}", "(default)" after the provider's default, "(chat only)" after a model without tools. */
export function modelOption(m: AiModelInfo, isDefault: boolean): string {
  const tags = [...(isDefault ? ['default'] : []), ...(m.tools ? [] : ['chat only'])];
  return tags.length === 0 ? m.id : `${m.id} (${tags.join(', ')})`;
}
export const modelTitle = (option: string, m: AiModelInfo | null): string => (m !== null && m.maxContext !== null ? `${option}, context ${tokensText(m.maxContext)} tokens` : option);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n: number): string => String(n).padStart(2, '0');
const hhmm = (d: Date): string => `${two(d.getHours())}:${two(d.getMinutes())}`;
const sameDay = (a: Date, b: Date): boolean => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** The time of a list row: today 14:32, yesterday Yesterday, this year 28 Oct, other years 28 Oct 2025 (local time). */
export function listTime(ts: number, now: number): string {
  const d = new Date(ts), n = new Date(now);
  if (sameDay(d, n)) return hhmm(d);
  if (sameDay(d, new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1, 12))) return 'Yesterday';
  const dm = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return d.getFullYear() === n.getFullYear() ? dm : `${dm} ${d.getFullYear()}`;
}
/** The title of the time element: the full local date and time, 28 Oct 2026, 14:32. */
export const fullTime = (ts: number): string => { const d = new Date(ts); return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${hhmm(d)}`; };
/** The datetime attribute: local, 2026-10-30T14:32. */
export const isoTime = (ts: number): string => { const d = new Date(ts); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${hhmm(d)}`; };
