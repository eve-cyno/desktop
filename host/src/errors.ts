// Shared error codes and the Coded error helper. API codes are what a plugin sees; the manifest codes are host-only
// (a refused manifest never reaches a plugin), and so is `bad_index` (a refused marketplace index, market/indexformat.ts).
// The API codes have one source: the plugin API package (type-only import, nothing of it is packaged).
import type { ErrorCode as ApiErrorCode } from '@eve-cyno/plugin-api';
export type { ApiErrorCode };
export type ManifestErrorCode = 'bad_manifest' | 'incompatible_api' | 'shared_host' | 'bad_index';
export type ErrorCode = ApiErrorCode | ManifestErrorCode;

export type Coded = Error & { code: ErrorCode };
// Errors thrown by host code: the marker tells the dispatcher that code and message are safe to show a plugin as they are.
// (Errors that come from the sidecar or from a bug carry no marker and get fixed messages.)
const hostErrors = new WeakSet<object>();
export const isHostError = (e: unknown): boolean => typeof e === 'object' && e !== null && hostErrors.has(e);
export const coded = (code: ErrorCode, message: string): Coded => {
  const e = Object.assign(new Error(message), { code });
  hostErrors.add(e);
  return e;
};
