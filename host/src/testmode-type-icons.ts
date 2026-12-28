// --test=type-icons: the egress proof of `images.typeIcon` (API 1.34.0) in the real host. A plugin
// with no `network` grant and no permission gets an item picture through the host, and its own session never leaves `eve-plugin://<id>/`.
// DEV ONLY: FIXTURES resolves from __dirname into the source tree, so a packaged test build cannot run it; the gate wires it as a dev step.
// The fixture dev.evecyno.typeicons lives in host/test/fixtures/type-icons/, not in the scanned fixtures root, so no other --test= mode
// registers it; this mode reads it by path. No real network: the picture base is a loopback image fake of this mode (the TEST_BUILD-only
// allowLoopbackHttp of typeicons.ts), which serves one PNG and counts the requests per type id. The type ids come from the bundled
// `sde.types` pack (34 and 35 are published types), the "Item images" switch from the run's throwaway profile.
// The plugin session's webRequest log: the host owns onBeforeRequest and onHeadersReceived (one listener per event in Electron), so the
// mode listens on onSendHeaders, onBeforeRedirect, onResponseStarted, onCompleted and onErrorOccurred, which together see every request
// that started: still open, redirected, served or refused (a refusal by the host's filter ends in onErrorOccurred). The log keeps every
// URL a request id carried, so a redirect target is checked too. A request the page's CSP refuses never starts, so it is not in the
// log; TI-decode and TI-no-egress read the page's CSP violations separately.
// Every check runs, and the run fails when any of them failed: `PASS <check> <counts>` or `FAIL <check>: <why>`, then TEST_PASS or
// TEST_FAIL. Output carries states, origins and counts only.
//   TI-icon       images.typeIcon(34) answers a data:image/png URL, and the fake saw exactly one request, for id 34
//   TI-decode     an <img> with that URL decodes in the plugin page under the plugin CSP (naturalWidth > 0), with no CSP violation
//   TI-cache      a second call answers the same URL and the fake saw no new request
//   TI-off        with the "Item images" switch off, a new id (35) answers null and the fake saw no request for it
//   TI-no-egress  after a settle: the session log holds requests of the plugin's own origin (the control: the log sees the page load),
//                 every logged URL is of `eve-plugin://<id>/`, the host's filter refused none, the fake still saw 1 request in all (no
//                 late or background fetch), the page reports no CSP violation, the session got no preconnect hint, and the plugin has an
//                 egress proxy which denied and tunnelled nothing
import http from 'node:http';
import type net from 'node:net';
import path from 'node:path';
import { BaseWindow, session } from 'electron';
import type { Cynod } from './cynod';
import { fetchBounded } from './fetchbounded';
import { PluginHost } from './plugins';
import { allowAll, copyPlugin, done, mkTemp } from './testmodes';

const ID = 'dev.evecyno.typeicons';
const FIXTURES = path.resolve(__dirname, '..', 'test', 'fixtures', 'type-icons'); // not fixturesDir(): no other mode may register it
const OWN = `eve-plugin://${ID}/`;
// A valid 1x1 PNG: the fake's only answer (typeicons.ts accepts PNG or JPEG magic bytes only).
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
async function waitFor(what: string, ms: number, ok: () => boolean | Promise<boolean>): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    if (await ok()) return;
    if (Date.now() >= end) break;
    await sleep(25);
  }
  throw new Error(`${what} did not happen within ${ms} ms`);
}
const within = <T>(ms: number, what: string, p: Promise<T>): Promise<T> =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`${what}: no answer within ${ms} ms`)), ms))]);
/** A URL as scheme and host only (a request's path and query stay out of the output). */
const originOf = (u: string): string => { try { const x = new URL(u); return `${x.protocol}//${x.host}`; } catch { return 'unparsable'; } };

export async function runTypeIconsTest(cynod: Cynod) {
  setTimeout(() => done(false, 'timeout'), 90_000); // armed first: nothing below may hang the run
  // The loopback image fake: one PNG for any /types/<id>/... path, requests counted per id.
  const hits = new Map<string, number>();
  let total = 0;
  const server = http.createServer((req, res) => {
    total++;
    const m = /^\/types\/(\d+)\//.exec(req.url ?? '');
    const key = m ? m[1] : 'other';
    hits.set(key, (hits.get(key) ?? 0) + 1);
    if (!m) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(PNG.length) });
    res.end(PNG);
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve()); });
  const base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
  const hitsOf = (id: number) => hits.get(String(id)) ?? 0;

  // The plugin session's request log, set before the page loads (the host sets none of these events).
  // Five events, every URL per request id: onSendHeaders and onResponseStarted see a request that went out while it is still open (a
  // fetch that resolves on its headers and never reads the body may not have completed when the log is read), onBeforeRedirect adds the
  // redirect target, onCompleted sees one served by the eve-plugin protocol handler, onErrorOccurred one the host's filter refused.
  const seen = new Map<number, Set<string>>();
  const add = (id: number, u: string) => { const s = seen.get(id) ?? new Set<string>(); s.add(u); seen.set(id, s); };
  const log = (d: { id: number; url: string }) => add(d.id, d.url);
  const ses = session.fromPartition(`persist:plugin-${ID}`);
  ses.webRequest.onSendHeaders(log);
  ses.webRequest.onBeforeRedirect(d => { add(d.id, d.url); add(d.id, d.redirectURL); });
  ses.webRequest.onResponseStarted(log);
  ses.webRequest.onCompleted(log);
  ses.webRequest.onErrorOccurred(log);

  const win = new BaseWindow({ width: 600, height: 400, title: 'EVE-Cyno type icons' });
  const host = new PluginHost(win, cynod, () => undefined, {
    prompter: allowAll(), devReload: false,
    typeIcons: { fetch: fetchBounded, dir: mkTemp('evecyno-typeicons-'), now: Date.now, userAgent: 'EVE-Cyno/test', base, allowLoopbackHttp: true },
  });
  const finish = (ok: boolean, why = ''): void => {
    ses.webRequest.onSendHeaders(null); ses.webRequest.onBeforeRedirect(null); ses.webRequest.onResponseStarted(null); ses.webRequest.onCompleted(null); ses.webRequest.onErrorOccurred(null);
    server.close();
    done(ok, why);
  };
  const js = <T>(code: string, ms = 30_000): Promise<T> => within(ms, 'page', host.evalIn(ID, code) as Promise<T>);
  let url = '';

  const checks: [string, () => Promise<string>][] = [
    ['TI-icon', async () => {
      url = await js<string>('window.__ti.icon(34)');
      if (!url.startsWith('data:image/png;base64,')) throw new Error(`answer is not a data:image/png URL: ${url.slice(0, 30)}`);
      if (hitsOf(34) !== 1 || total !== 1) throw new Error(`fake saw ${hitsOf(34)} request(s) for 34, ${total} in all (want 1 and 1)`);
      return 'data:image/png, 1 request for 34';
    }],
    ['TI-decode', async () => {
      if (!url) throw new Error('no URL from TI-icon');
      const w = await js<number>(`window.__ti.decode(${JSON.stringify(url)})`);
      if (!(w > 0)) throw new Error(`naturalWidth ${w}`);
      const v = await js<string>('window.__ti.violations()');
      if (v !== '') throw new Error(`CSP violations: ${v}`);
      return `naturalWidth ${w}, 0 violations`;
    }],
    ['TI-cache', async () => {
      const again = await js<string>('window.__ti.icon(34)');
      if (again !== url) throw new Error('second answer differs from the first');
      if (hitsOf(34) !== 1 || total !== 1) throw new Error(`fake saw ${hitsOf(34)} request(s) for 34, ${total} in all after the second call (want 1 and 1)`);
      return 'same URL, 0 new requests';
    }],
    ['TI-off', async () => {
      host.os.settings.set({ itemImages: false });
      if (host.os.settings.get().itemImages !== false) throw new Error('the switch did not turn off');
      const off = await js<string>('window.__ti.icon(35)');
      if (off !== 'null') throw new Error(`id 35 answered ${off.slice(0, 30)} with the switch off`);
      if (hitsOf(35) !== 0 || total !== 1) throw new Error(`fake saw ${hitsOf(35)} request(s) for 35, ${total} in all (want 0 and 1)`);
      return 'null, 0 requests';
    }],
    ['TI-no-egress', async () => {
      await sleep(250); // webRequest events reach the main process asynchronously; a late fetch of the earlier checks lands by now
      const urls = [...seen.values()].flatMap(s => [...s]);
      const own = urls.filter(u => u.startsWith(OWN)).length;
      if (own === 0) throw new Error(`the log holds no request of ${OWN} (the control): ${urls.length} logged`);
      const other = [...new Set(urls.filter(u => !u.startsWith(OWN)).map(originOf))];
      if (other.length) throw new Error(`${urls.length - own} URL(s) outside the plugin's origin: ${other.join(', ')}`);
      const blocked = host.blockedCount(ID);
      if (blocked !== 0) throw new Error(`the host's filter refused ${blocked} request(s)`);
      if (total !== 1 || hitsOf(34) !== 1) throw new Error(`fake saw ${total} request(s) in all, ${hitsOf(34)} for 34, after the settle (want 1 and 1)`);
      const v = await js<string>('window.__ti.violations()');
      if (v !== '') throw new Error(`CSP violations: ${v}`);
      const hints = host.preconnectHints(ID).length;
      if (hints !== 0) throw new Error(`the session got ${hints} preconnect hint(s)`);
      if (!host.hasProxy(ID)) throw new Error('the plugin has no egress proxy, so its 0/0 counts would prove nothing');
      const proxy = host.proxyCounts(ID);
      if (proxy.denied !== 0 || proxy.tunnelled !== 0) throw new Error(`the egress proxy denied ${proxy.denied}, tunnelled ${proxy.tunnelled}`);
      return `${urls.length} URLs, all of ${OWN}, 0 refused, fake total 1, 0 violations, 0 hints, proxy 0/0`;
    }],
  ];

  try {
    host.os.settings.set({ itemImages: true }); // the default; set so a profile left over can not change the run
    const dir = copyPlugin(path.join(FIXTURES, ID), ID);
    if (await host.open(dir, { x: 0, y: 0, width: 600, height: 400 }) === null) return finish(false, 'the fixture did not load');
    await waitFor('the page ready', 20_000, () => host.isReady(ID));
    await waitFor('the fixture script', 10_000, async () => (await host.evalIn(ID, 'typeof window.__ti').catch(() => '')) === 'object');
  } catch (e) { return finish(false, `setup: ${String((e as Error)?.message ?? e)}`); }

  const failed: string[] = [];
  for (const [name, run] of checks) {
    try { console.log(`PASS ${name} ${await within(60_000, name, run())}`); }
    catch (e) { failed.push(name); console.log(`FAIL ${name}: ${String((e as Error)?.message ?? e)}`); }
  }
  finish(failed.length === 0, `${failed.length} of ${checks.length} checks failed: ${failed.join(', ')}`);
}
