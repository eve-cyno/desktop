// What every provider client shares: the limits of a stream, the client interface, and the one place where an HTTP result becomes an AiError
// (the status map is the same for every kind). Keys stay out of every message here: `logDetail` redacts first, then cuts.
import { requestStream, StreamFailure, type StreamError, type StreamResponse } from '../../fetchbounded';
import { redactSecrets } from '../../logfile';
import { AI_BUSY, AI_PROVIDER_SIDE, AiError, type AiErrorCode, type AiModelInfo, type ProviderEntry, type UpstreamEvent, type UpstreamRequest } from '../types';

export const STREAM_LIMITS = { firstByteMs: 60_000, idleMs: 120_000, totalMs: 600_000, maxBytes: 16 * 1024 * 1024 };
/** The model list is small and quick; "Test connection" waits on it. */
export const LIST_LIMITS = { firstByteMs: 15_000, idleMs: 15_000, totalMs: 30_000, maxBytes: 1024 * 1024 };

export interface ProviderClient {
  /** The reply as events. Throws AiError; an aborted `signal` ends the iterator quietly, with no throw and no later event. */
  stream(entry: ProviderEntry, key: string | null, req: UpstreamRequest, signal: AbortSignal, limits?: Partial<typeof STREAM_LIMITS>): AsyncIterable<UpstreamEvent>;
  /** The models the provider offers; throws AiError. Also what "Test connection" calls. */
  listModels(entry: ProviderEntry, key: string | null, signal: AbortSignal): Promise<AiModelInfo[]>;
  /** Optional, for a provider that is a program on this machine: what "Test connection" runs before it lists the models (is it there, does it start, is it signed in). Throws AiError whose `info.net` names the step. */
  probe?(entry: ProviderEntry, signal: AbortSignal): Promise<void>;
  /** Optional: the app is quitting. Kills what the client started, synchronously and without waiting (the process exits right after). */
  shutdown?(): void;
}

export const USER_AGENT = 'EVE-Cyno';
const LOG_DETAIL_MAX = 300;
const MIN_EXACT_KEY = 4; // redactSecrets replaces a key everywhere it occurs: a one- or two-character "key" would shred the line

/** The log line for a failure: `status` and the provider's own text with `key` and key shapes redacted FIRST, then cut. A key cut short would slip past the patterns. */
export function logDetail(head: string | number, text: string | undefined, key: string | null): string {
  const redacted = redactSecrets(text ?? '', key !== null && key.length >= MIN_EXACT_KEY ? [key] : []);
  return `${head}${redacted ? ' ' + redacted : ''}`.slice(0, LOG_DETAIL_MAX);
}

/** The status map: 404 is the model, a 5xx (529 included) is the provider being down, any other status is a refusal. */
export function codeForStatus(status: number): AiErrorCode {
  if (status === 404) return 'model_unsupported';
  if (status >= 500) return 'provider_unreachable';
  return 'provider_rejected';
}

/** The error of a request that did not start a stream. Null when the call was aborted: the caller ends quietly. */
export function requestError(r: Extract<StreamResponse, { ok: false }>, key: string | null, signal: AbortSignal): AiError | null {
  if (r.error === 'aborted' || signal.aborted) return null;
  if (r.error === 'http_status' && r.status !== undefined) {
    const say = r.status === 429 ? (isQuotaText(r.text) ? undefined : AI_BUSY) : r.status >= 500 ? AI_PROVIDER_SIDE : undefined; // the provider answered: busy (a 429 for no credit is a refusal, not load), or a problem on its side (it is running, so "check that it is running" would be wrong)
    return new AiError(codeForStatus(r.status), logDetail(r.status, r.text, key), { status: r.status }, say);
  }
  return new AiError('provider_unreachable', r.error, { net: r.error }); // network failure, timeout, not_local, bad_url: the code names it, no text of ours or the provider's
}

/** The error of a body that broke. Null when the call was aborted. */
export function bodyError(e: unknown, signal: AbortSignal): AiError | null {
  if (e instanceof AiError) return e;
  if (signal.aborted) return null;
  const code: StreamError | 'unknown' = e instanceof StreamFailure ? e.code : 'unknown';
  return new AiError('provider_unreachable', `body ${code}`);
}

/** Sends the request and gives the response, or throws; null when the call was aborted. */
export async function send(entry: ProviderEntry, key: string | null, pathAndQuery: string, method: 'GET' | 'POST', headers: Record<string, string>, body: string | undefined, limits: typeof STREAM_LIMITS, signal: AbortSignal): Promise<Extract<StreamResponse, { ok: true }> | null> {
  const [path, query] = pathAndQuery.split('?'); // the query is ours (a constant of a client), never part of the user's base URL
  const r = await requestStream({ url: entry.baseUrl.replace(/\/+$/, '') + path, ...(query ? { query: '?' + query } : {}), method, headers, body, userAgent: USER_AGENT, ...limits, signal, trusted: entry.trusted });
  if (r.ok) return r;
  const err = requestError(r, key, signal);
  if (err) throw err;
  return null;
}

/** An account with no credit: OpenAI answers it with a 429 and `insufficient_quota`. It is a refusal the user must fix, not load. */
export const isQuotaText = (text: unknown): boolean => typeof text === 'string' && /insufficient_quota/i.test(text);

/** Whether a provider's in-stream error names load, not a refusal: Anthropic overloaded_error / rate_limit_error, OpenAI rate_limit_exceeded and the like, or a numeric code 429 (OpenRouter-style). */
export const isBusyType = (type: unknown): boolean => (typeof type === 'string' && /overloaded|rate_?limit/i.test(type)) || type === 429;
