// The provider clients, by kind. A new kind adds one entry here (and its file next to anthropic.ts).
import type { ProviderKind } from '../types';
import { anthropicClient } from './anthropic';
import { openaiClient } from './openai';
import { ollamaClient } from './ollama';
import { claudeCliClient } from './claudecli';
import { CLAUDE_CLI_PROVIDER } from '../claudeflag';
import type { ProviderClient } from './common';

export { STREAM_LIMITS, type ProviderClient } from './common';

const CLIENTS: Partial<Record<ProviderKind, ProviderClient>> = { anthropic: anthropicClient, 'openai-compatible': openaiClient, ollama: ollamaClient, 'claude-cli': claudeCliClient };

/** The client of a provider kind. A kind with no client yet throws: the settings only offer kinds that have one. `claude-cli` has one only while the build flag is on (`claudeCliOn` is a parameter for the selftests). */
export function clientFor(kind: ProviderKind, claudeCliOn: boolean = CLAUDE_CLI_PROVIDER): ProviderClient {
  if (kind === 'claude-cli' && !claudeCliOn) throw new Error('the claude-cli provider is not in this build');
  const c = CLIENTS[kind];
  if (!c) throw new Error(`no AI client for provider kind ${kind}`);
  return c;
}
