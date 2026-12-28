// The host opens the authorize URL cynod hands it in the user's browser; it opens nothing else. A URL that is not
// exactly the EVE SSO PKCE authorize request of this build, in canonical form, is refused. No Electron import: the
// vault service uses the same function.
import { coded } from './errors';

// Mirror cynod/internal/config/config.go (ClientID, CallbackPort); selftest-authurl.ts compares them with the Go file.
export const CLIENT_ID = 'f531400cac5549c199592f7852a0ffc1';
export const CALLBACK_PORT = 47811;

// Mirrors cynod's FromEnv: digits only, 1-65535, otherwise the constant.
export const parseCallbackPort = (raw: string | undefined): number => {
  if (raw === undefined || !/^[0-9]+$/.test(raw)) return CALLBACK_PORT;
  const p = Number(raw);
  return p > 0 && p < 65536 ? p : CALLBACK_PORT;
};

// Returns the canonical href; throws coded('internal') unless every rule holds.
const canonical = (url: string, clientId: string, port: number): string => {
  const bad = () => coded('internal', 'unexpected authorize URL');
  // WHATWG reads "\" as "/", other parsers (the browser launcher's) as userinfo: refuse it, and anything not canonical.
  if (url.includes('\\')) throw bad();
  let u: URL;
  try { u = new URL(url); } catch { throw bad(); }
  if (u.href !== url) throw bad();
  const one = (k: string): string | undefined => {
    const all = u.searchParams.getAll(k);
    return all.length === 1 ? all[0] : undefined;
  };
  const ok = u.protocol === 'https:' && u.hostname === 'login.eveonline.com' && u.port === '' && u.username === '' && u.password === '' &&
    u.pathname === '/v2/oauth/authorize' &&
    one('response_type') === 'code' && one('client_id') === clientId &&
    one('redirect_uri') === `http://localhost:${port}/callback` && one('code_challenge_method') === 'S256';
  if (!ok) throw bad();
  return u.href;
};

export const checkAuthorizeUrl = (url: string, clientId: string, opts: { testBuild?: boolean; callbackPort?: number } = {}): void => {
  canonical(url, clientId, opts.testBuild && opts.callbackPort ? opts.callbackPort : CALLBACK_PORT);
};

// Checks, then opens the canonical href (nothing opens on a refusal).
export const openAuthorizeUrl = async (url: string, o: { clientId: string; port: number; open: (u: string) => Promise<void> }): Promise<void> => {
  await o.open(canonical(url, o.clientId, o.port));
};
