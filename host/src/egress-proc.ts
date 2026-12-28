// The plugin egress proxies' own process. The app starts this file with utilityProcess.fork (the node self-test with
// child_process.fork) and talks to it only through EgressHost (egresshost.ts); no Electron import. Each plugin start gets one unchanged
// egress.ts proxy here. The process holds nothing else: if it dies, every port it listened on closes (fail closed) and main stops the
// plugins that used one.
// Messages (n: main's number for one proxy start; id: the plugin, echoed only for reading the traffic, main never trusts it):
//   main -> here: {op:'start', id, n, mode, allow, lan} (allow: the granted `network` origins; lan: the localNetwork state), {op:'stop', id, n},
//                 {op:'watch', id, n, prefix}, {op:'ask', id, n, q, origin} (why the last request to `origin` was refused),
//                 {op:'reserve', ports} (the app's own listeners outside this process; replaces the list sent before)
//   here -> main: {op:'started', id, n, port}, {op:'failed', id, n}, {op:'event', id, n, ev, watched?} (watched: the watch counters this
//                 event changed, as the proxy counts them), {op:'reply', id, n, q, reason} (reason: null if there is none)
import net from 'node:net';
import { TEST_BUILD } from './buildinfo';
import { EgressProxy, LookupPool, ReservedPorts, hostPortOf, systemLookup } from './egress';
import type { Lan, Lookup, ProxyEvent, Reason } from './egress';

type Counts = { denied: number; allowed: number };
type Out =
  | { op: 'started'; id: string; n: number; port: number }
  | { op: 'failed'; id: string; n: number }
  | { op: 'event'; id: string; n: number; ev: ProxyEvent; watched?: Record<string, Counts> }
  | { op: 'reply'; id: string; n: number; q: number; reason: Reason | null };
type ParentPort = { on(ev: 'message', fn: (e: { data: unknown }) => void): unknown; postMessage(m: unknown): void };

const MAX_ALLOW = 256;    // origins per plugin: a manifest lists a handful
const MAX_RESERVED = 64;  // ports main names: a handful
const MAX_WATCHES = 1024; // watch prefixes per proxy (test hooks only)
const MAX_TEXT = 512;     // characters of an id, an origin or a prefix

// Test builds only: the node self-test's upstreams are loopback listeners, which need the localNetwork grant.
const loopback = TEST_BUILD && process.argv.includes('--test-loopback');
// Test builds only: --test-dns never answers a name under .hang.invalid (a resolver that hangs), fails one under .slow.invalid after
// 500 ms and answers 127.0.0.1 for one under .loop.invalid, so the node self-test can drive the lookup caps and queue through this
// process. For --test=egress a name under .lan.invalid answers TEST_LAN, a private address that stands for a device, and testConnect takes a
// connection to it to 127.0.0.1; one under .pub.invalid answers a public address. Every other name goes to the system resolver. testLookup is
// used only in `lookups` and testConnect only in `start` below (PK-egress-loopback-test-only).
const testDns = TEST_BUILD && process.argv.includes('--test-dns');
const TEST_LAN = '192.168.77.1';
const testConnect = (port: number, address: string): net.Socket => net.connect({ port, host: address === TEST_LAN ? '127.0.0.1' : address });
const testLookup: Lookup = host => host.endsWith('.hang.invalid') ? new Promise(() => {})
  : host.endsWith('.slow.invalid') ? new Promise((_, rej) => setTimeout(() => rej(new Error('ENOTFOUND')), 500))
  : host.endsWith('.lan.invalid') ? Promise.resolve([{ address: TEST_LAN, family: 4 }])
  : host.endsWith('.pub.invalid') ? Promise.resolve([{ address: '93.184.216.34', family: 4 }])
  : host.endsWith('.loop.invalid') ? Promise.resolve([{ address: '127.0.0.1', family: 4 }]) : systemLookup(host);
// Every proxy's lookups, counted per plugin id: a stop and start of a plugin gives it a new proxy but not new lookup slots.
const lookups = new LookupPool(testDns ? testLookup : systemLookup);

// Every listener of the app a plugin must not reach: each proxy here adds its own port, main names the others.
const reserved = new ReservedPorts();
let reservedOk = true; // false: main's last list could not be read, and no proxy starts without it (fail closed)

const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort; // set in a utilityProcess, absent under fork
const send = (m: Out): void => {
  try { if (parentPort) parentPort.postMessage(m); else process.send?.(m); }
  catch { /* main is gone: this process ends with it */ }
};

type Live = { id: string; proxy: EgressProxy; last: Map<string, string> }; // last: each watch's counters as last sent
const live = new Map<number, Live>();

const isLan = (v: unknown): v is Lan => v === 'granted' || v === 'off' || v === 'none';
const isPort = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 65536;
const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_TEXT;

function start(id: string, n: number, mode: unknown, allow: unknown, lan: unknown): void {
  if (live.has(n)) return;
  const https = new Set<string>(), http = new Set<string>();
  try {
    if (!reservedOk || !isLan(lan)) throw new Error('bad start');
    if ((mode !== 'allow' && mode !== 'deny') || !Array.isArray(allow) || allow.length > MAX_ALLOW || !allow.every(text)) throw new Error('bad start');
    for (const origin of allow) { // anything that is not an http or https origin throws: the start fails, nothing listens
      const { protocol } = new URL(origin);
      if (protocol !== 'https:' && protocol !== 'http:') throw new Error('bad start');
      (protocol === 'https:' ? https : http).add(hostPortOf(origin));
    }
  } catch { send({ op: 'failed', id, n }); return; }
  const proxy = new EgressProxy({ mode, https, http, lan: loopback ? 'granted' : lan, reserved, lookups: lookups.forPlugin(id), ...(testDns ? { connect: testConnect } : {}) });
  const rec: Live = { id, proxy, last: new Map() };
  proxy.onEvent = ev => {
    let watched: Record<string, Counts> | undefined;
    for (const [prefix, was] of rec.last) {
      const c = proxy.watchedCount(prefix), now = `${c.denied}/${c.allowed}`;
      if (now === was) continue;
      rec.last.set(prefix, now);
      (watched ??= {})[prefix] = { denied: c.denied, allowed: c.allowed };
    }
    send({ op: 'event', id, n, ev, ...(watched ? { watched } : {}) });
  };
  live.set(n, rec);
  proxy.start().then(
    port => { if (live.get(n) === rec) send({ op: 'started', id, n, port }); else proxy.stop(); }, // stopped while it started: never served
    () => { if (live.get(n) === rec) { live.delete(n); send({ op: 'failed', id, n }); } },
  );
}

function receive(m: unknown): void {
  if (!m || typeof m !== 'object') return;
  const { op, id, n } = m as Record<string, unknown>;
  if (op === 'reserve') {
    const { ports } = m as Record<string, unknown>;
    reservedOk = Array.isArray(ports) && ports.length <= MAX_RESERVED && ports.every(isPort);
    if (reservedOk) reserved.setFixed(ports as number[]);
    return;
  }
  if (!text(id) || typeof n !== 'number' || !Number.isSafeInteger(n) || n <= 0) return;
  const msg = m as Record<string, unknown>;
  switch (op) {
    case 'start': start(id, n, msg.mode, msg.allow, msg.lan); break;
    case 'stop': { const rec = live.get(n); live.delete(n); rec?.proxy.stop(); break; }
    case 'ask': {
      const { q, origin } = msg;
      if (typeof q !== 'number' || !Number.isSafeInteger(q) || !text(origin)) break;
      send({ op: 'reply', id, n, q, reason: live.get(n)?.proxy.denial(origin) ?? null });
      break;
    }
    case 'watch': {
      const rec = live.get(n), prefix = msg.prefix;
      if (!rec || !text(prefix) || rec.last.size >= MAX_WATCHES) break;
      const key = prefix.toLowerCase();
      rec.proxy.watch(key);
      if (!rec.last.has(key)) rec.last.set(key, '0/0');
      break;
    }
  }
}

if (parentPort) parentPort.on('message', e => receive(e.data));
else {
  process.on('message', receive);
  process.on('disconnect', () => process.exit(0)); // forked: main went away
}
