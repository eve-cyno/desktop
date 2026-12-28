// The AI chat host's shared types: what a provider client takes and gives back, and the one error it throws. AiErrorCode, AiMessage,
// AiTool and AiModelInfo (and AiToolCall, part of AiMessage) are the plugin API's own: re-exported, never copied.
import type { AiErrorCode, AiMessage, AiModelInfo, AiTool } from '@eve-cyno/plugin-api';
import { CLAUDE_CLI_TEXT } from './claudetext';

/** The most tools one `ai.chat` request may carry (hostapi/aimethods.ts refuses more with bad_params). The data API broker lists no more than this, so a plugin that offers every tool it was given never builds a request the host refuses. */
export const AI_MAX_TOOLS = 64;
export type { AiErrorCode, AiMessage, AiModelInfo, AiTool, AiToolCall } from '@eve-cyno/plugin-api';

export type ProviderKind = 'anthropic' | 'openai-compatible' | 'ollama' | 'claude-cli';

/** What a plugin sees for each code: one plain sentence, never a provider's own text (that goes to the log only). */
export const AI_MESSAGES: Record<AiErrorCode, string> = {
  no_provider: 'No AI provider is set up.',
  cap_reached: 'This plugin has reached its AI usage limit.',
  provider_unreachable: 'The AI provider could not be reached.',
  provider_rejected: 'The AI provider rejected the request.',
  model_unsupported: 'The AI provider does not support this model.',
};

/** Two more fixed sentences a plugin may see (the AI chat board draws them): the code stays provider_rejected / provider_unreachable, only the message differs, and each carries its own next step. Never a provider's text. */
export const AI_BUSY = 'The AI provider is busy or limiting requests. Try again in a moment.'; // a 429, or an overloaded / rate limit error inside a stream (provider_rejected)
export const AI_PROVIDER_SIDE = 'The AI provider is having a problem on its side. Try again in a moment.'; // an answer with a server status, 5xx or 529 (provider_unreachable)

// The two key sentences Settings > AI shows verbatim (Test connection) and a plugin gets as the message of no_provider (service.ts MSG): one text, two places.
export const KEY_LOCKED = 'The OS keychain is locked, so the AI provider key cannot be read. Unlock it and try again.';
export const KEY_INSECURE = 'This AI provider would send its key over plain http to a host outside this machine and network. Use an https address.';

/** Why Test connection failed, in the words of the Settings > AI board (every line it can end with; `ok` is the success line). */
export type AiTestReason =
  | 'ok' | 'key_rejected' | 'rate_limited' | 'server_error' | 'rejected' | 'unreachable' | 'not_local' | 'locked' | 'not_a_provider' | 'no_key' | 'unreadable' | 'insecure'
  | 'cli_missing' | 'cli_signed_out' | 'cli_bare' | 'cli_shim';
export const AI_TEST_TEXT: Record<Exclude<AiTestReason, 'ok'>, string> = {
  key_rejected: 'The provider rejected the key. Replace the key and test again.',
  rate_limited: 'The provider refused the request (rate limit or billing).',
  server_error: 'The provider answered with a server error. Try again later.',
  rejected: 'The provider rejected the request. Check the address and test again.',
  unreachable: 'Nothing answered at this address. Check that the provider is running and that the address is right.',
  not_local: 'This is not a local address, and the host is not trusted. Check the address, or choose “I trust this host”.',
  locked: KEY_LOCKED,
  not_a_provider: 'The address answered, but not like an AI provider. Check the address.',
  no_key: 'No key is stored for this provider. Add the key and test again.',
  unreadable: 'The key could not be read from the OS keychain. Replace the key and test again.',
  insecure: KEY_INSECURE,
  cli_missing: CLAUDE_CLI_TEXT.missing,
  cli_signed_out: CLAUDE_CLI_TEXT.signedOut,
  cli_bare: CLAUDE_CLI_TEXT.bareDefault,
  cli_shim: CLAUDE_CLI_TEXT.shim,
};
/** The success line: one model and none have their own words. */
export const aiTestOk = (n: number): string =>
  n === 0 ? 'Connected, but the provider lists no models. Add a model by hand.' : `Connected. ${n} ${n === 1 ? 'model' : 'models'} found.`;

/** What an HTTP step knew about a failure, for Test connection only (it never reaches a plugin): the status, the network error, a 200 that was no model list. */
export type AiErrorInfo = { status?: number; net?: string; badList?: true };

/**
 * `message` is the fixed sentence of the code. `logDetail` is for the host log only: the status and the redacted start of the provider's
 * answer. It never reaches a plugin, and a key never appears in it (providers/common.ts logDetail redacts before it cuts).
 */
export class AiError extends Error {
  constructor(readonly code: AiErrorCode, readonly logDetail?: string, readonly info?: AiErrorInfo, say?: string) { super(say ?? AI_MESSAGES[code]); this.name = 'AiError'; }
}

/** A model as the settings keep it: the plugin API's AiModelInfo plus `hand`, set for a model the user added by hand (a plugin never sees it: service.ts hands out the AiModelInfo fields only). */
export type StoredModel = AiModelInfo & { hand: boolean };
export type ProviderEntry = {
  id: string; kind: ProviderKind; name: string; baseUrl: string; models: StoredModel[];
  defaultModel: string | null; trusted: boolean; hasKey: boolean;
};
/**
 * `providerTools` (API 1.23.0): whether the provider may bring its own tools. Only claude-cli has any (built-in tools off, our MCP server on); there `true` is a
 * chat turn and anything else is an ask-mode turn: Claude Code with no tool and no MCP server at all (claudecli.ts). service.ts sets it false only for a turn
 * paid by a gesture grant. Required, so no request can leave it out by accident.
 */
export type UpstreamRequest = { model: string; system: string | null; messages: AiMessage[]; tools: AiTool[]; maxTokens: number; providerTools: boolean };
/** Plugin API 1.26.0: the name a `tool` event may carry (the tool's name after the MCP server's prefix): 1 to 80 of A-Z a-z 0-9 _ -. Anything else is never sent. */
export const TOOL_EVENT_NAME = /^[\w-]{1,80}$/;
export type UpstreamEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool_call'; callId: string; name: string; arguments: Record<string, unknown> | null } // null: the model's arguments were not valid JSON
  | { type: 'tool'; name: string } // plugin API 1.26.0: a tool the provider ran itself (claude-cli, our MCP server), its name only (TOOL_EVENT_NAME)
  | { type: 'usage'; inputTokens: number; outputTokens: number }
  | { type: 'end'; reason: 'stop' | 'tool_use' | 'max_tokens' };
