import type { Granted } from './grants';

// Chromium ignores a policy source with an IPv6 literal, so such an origin becomes any host on its scheme and port. This widens the policy: the
// request filter and the proxy hold the exact address for every request they see. WebTransport they never see; Chromium opens none while the session has a
// proxy, and that is the only guard on `https://*:<port>` for it (egress-test.ts: the `webtransport` and `quicRemote` probes under the `allow-only` layer, and
// testmode-egress-lan.ts).
const source = (origin: string): string => {
  if (!origin.includes('[')) return origin;
  const u = new URL(origin);
  return `${u.protocol}//*:${u.port || (u.protocol === 'https:' ? '443' : '80')}`;
};
const sources = (origins: string[]): string => origins.map(source).join(' ');

// Egress is built from what the user granted (networkreach.ts), never from what the manifest asks for (a denied or reduced `network` stays denied).
// img-src names the same granted origins as connect-src: an <img> reaches nothing a fetch could not (the webRequest allowlist and the proxy
// already cover both), so a network grant covers images too and no new API is needed. A plugin with no grant keeps img-src 'self' data:.
// `wasm` (API 1.30.0, the running manifest's `wasm: true`) adds 'wasm-unsafe-eval' to script-src and nothing else: WebAssembly may compile, JavaScript eval,
// new Function and string timers stay blocked, and blob:/data: Workers stay refused (worker-src falls back to script-src 'self'). Never 'unsafe-eval'. The
// option is required, so every call site decides it, and only a literal true turns it on.
export const csp = (g: Pick<Granted, 'network'>, o: { wasm: boolean }) => [
  "default-src 'self'", o.wasm === true ? "script-src 'self' 'wasm-unsafe-eval'" : "script-src 'self'", "style-src 'self' 'unsafe-inline'", `img-src 'self' data:${g.network.length ? ' ' + sources(g.network) : ''}`,
  `connect-src 'self' ${sources(g.network)}`,
  "frame-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'",
].join('; ');
