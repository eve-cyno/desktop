// Wire types of the evecyno.fit service. Types only: no code, nothing imports the host.
import type { ArgSchema } from './args.js';

/** Every answer the hub must act on is a status; handler errors stay in the host's four codes (plus busy and timeout). */
export type ToolStatus = 'ok' | 'not_shared' | 'invalid_args' | 'no_engine' | 'not_found' | 'too_large' | 'busy' | 'timeout';
/** What a tool result may carry: `public` needs nothing of the user, `library` reads the fit library, `character` uses a shared character. */
export type PrivacyClass = 'public' | 'library' | 'character';

export interface ToolResult {
  status: ToolStatus;
  /** The effective class of this result (fit_evaluate is public or character by its args). */
  class: PrivacyClass;
  data?: unknown;
  notes?: string;
  truncated?: boolean;
}

export interface ToolDef {
  name: string;
  description: string;
  privacy: PrivacyClass;
  inputSchema: ArgSchema;
}

export interface PromptTemplate {
  id: string;
  title: string;
  slots: string[];
  text: string;
}

export interface ToolPack {
  packVersion: 1;
  interface: 'evecyno.fit';
  provider: 'dev.evecyno.fitmanager';
  domainNote: string;
  tools: ToolDef[];
  templates: PromptTemplate[];
}

export interface SharedCharacter { ref: string; label: string }

/** The state an ask reports through askUpdate. */
export type AskState = 'running' | 'question' | 'done' | 'failed';
/** What the controller receives from askUpdate: model text already sanitised and cut (question and answer at most 2,000 characters). */
export interface AskUpdate { askId: string; state: AskState; step?: string; question?: string; answer?: string; reason?: string; jobId?: string }
/** The answer of proposalSubmit: carries no numbers; `reason` is a fixed Fit manager text. */
export type ProposalAnswer = { status: 'queued'; proposalId: string } | { status: 'invalid'; reason: string };
