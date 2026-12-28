// Node-only self-test of the egress proxy (no Electron): node dist/selftest-egress.js
// The EGP-* checks run the proxy in its own process as the app does: EgressHost with dist/egress-proc.js, forked here
// with child_process.fork as the stand-in for Electron's utilityProcess.
import { EventEmitter } from 'node:events';
import { fork, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import http from 'node:http';
import os from 'node:os';
import type { LookupAddress } from 'node:dns';
import { CALLBACK_PORT } from './authurl';
import { CONNECT_ATTEMPT_MS, EgressProxy, ReservedPorts, TUNNEL_IDLE_MS, LOOKUP_TIMEOUT_MS, LookupPool, MAX_EVENTS, MAX_LOOKUPS, MAX_LOOKUPS_TOTAL, MAX_PENDING, MAX_TUNNELS, hostPortOf, isGlobalUnicast, matchesTarget } from './egress';
import { EGRESS_THREADPOOL_SIZE, egressProcEnv } from './egresspool';
import type { EgressProxyOptions, Lan, ProxyEvent, Reason } from './egress';
import fs from 'node:fs';
import { CONFIRM_PROXY_MS, CONFIRM_PROXY_POLL_MS, EgressHost, MIRROR_EVENTS, RESTART_MS, START_MS, confirmProxy, wireEgressProc } from './egresshost';
import type { ChildLike, Timers } from './egresshost';
import { noteRow, proxyUnseenFinding, unavailableReason } from './egress-verdict';
import { WORKER_OPTIONS } from './validator';
import { selftest } from './selfcheck';

const suite = selftest('egress');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

// Sends one request line through the proxy and returns the response head plus anything received for 300 ms.
function viaProxy(port: number, request: string, afterConnect?: string): Promise<string> {
  return new Promise(resolve => {
    let got = '';
    const s = net.connect(port, '127.0.0.1', () => s.write(request));
    s.on('data', d => { got += d.toString(); if (afterConnect && got.includes('200 Connection Established') && !got.includes('ECHO:')) s.write(afterConnect); });
    s.on('error', () => resolve(got));
    s.on('close', () => resolve(got));
    setTimeout(() => { s.destroy(); resolve(got); }, 300);
  });
}

// A proxy for this test's loopback upstreams: https entries, local addresses granted, nothing reserved, unless `o` says otherwise.
const proxyOf = (mode: 'deny' | 'allow', https: string[], o: Partial<EgressProxyOptions> = {}) =>
  new EgressProxy({ mode, https: new Set(https), http: new Set(), lan: 'granted', reserved: new ReservedPorts(), ...o });

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
// Polls `cond` every 20 ms for up to `ms`.
async function until(cond: () => boolean | Promise<boolean>, ms = 2000): Promise<boolean> {
  for (const end = Date.now() + ms; ; await sleep(20)) { if (await cond()) return true; if (Date.now() > end) return false; }
}
const refused = (port: number) => new Promise<boolean>(r => {
  const s = net.connect(port, '127.0.0.1');
  s.once('connect', () => { s.destroy(); r(false); });
  s.once('error', () => r(true));
});
// True when `p` rejects within 3 s (a promise that never settles is a failure, not a hang).
const rejects = (p: Promise<unknown>) => Promise.race([p.then(() => false, () => true), sleep(3000).then(() => false)]);

// The utilityProcess stand-in: dist/egress-proc.js under child_process.fork. --test-loopback (honoured in test builds only) lets the
// child tunnel to this test's loopback upstream, which the product's non-global address guard refuses. `tap` records what every
// forked child sent.
const kids: ChildProcess[] = [];
const tap: Record<string, unknown>[] = [];
const forkSpawn = (args: string[] = ['--test-loopback'], env: NodeJS.ProcessEnv = {}) => (): ChildLike => {
  const c = fork(path.join(__dirname, 'egress-proc.js'), args, { stdio: ['ignore', 'inherit', 'inherit', 'ipc'], env: { ...egressProcEnv(), ...env } }); // the app's env
  c.on('error', () => {}); // a send after the child died
  c.on('message', m => tap.push(m as Record<string, unknown>));
  kids.push(c);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { postMessage: m => { c.send(m as object); }, on: (ev: string, fn: (...a: any[]) => void) => c.on(ev, fn), kill: () => c.kill() } as ChildLike;
};
// Timers the test fires by hand: the restart backoff and the start timeout are read, not waited for.
type Pending = { fn: () => void; ms: number; done: boolean };
function fakeTimers() {
  const list: Pending[] = [];
  const t: Timers = { setTimeout: (fn, ms) => { const p = { fn, ms, done: false }; list.push(p); return p; }, clearTimeout: h => { if (h) (h as Pending).done = true; } };
  return { t, pending: () => list.filter(p => !p.done), fire: (p: Pending | undefined) => { if (p && !p.done) { p.done = true; p.fn(); } } };
}
class FakeChild extends EventEmitter implements ChildLike {
  sent: Record<string, unknown>[] = [];
  killed = false;
  postMessage(m: unknown) { this.sent.push(m as Record<string, unknown>); }
  kill() { this.killed = true; return true; }
}
// Opens a tunnel through the proxy and resolves with the socket once the proxy said 200 (null otherwise).
const openTunnel = (port: number, target: number) => new Promise<net.Socket | null>(resolve => {
  const s = net.connect(port, '127.0.0.1', () => s.write(`CONNECT 127.0.0.1:${target} HTTP/1.1\r\nHost: x\r\n\r\n`));
  s.on('error', () => resolve(null));
  s.once('data', d => resolve(d.toString().includes(' 200 ') ? s : null));
  setTimeout(() => resolve(null), 2000);
});
// Sends a CONNECT and resolves at its first reply, its close or after `ms`, with the reply and how long it took. The socket stays
// open: the caller destroys it (an abort) or keeps it.
// halfOpen: the client keeps its side open after the proxy's FIN (a client that never lets go).
function ask(port: number, target: string, ms = 1000, halfOpen = false): Promise<{ got: string; ms: number; s: net.Socket }> {
  return new Promise(resolve => {
    const t0 = Date.now();
    let got = '', done = false;
    const s = net.connect({ port, host: '127.0.0.1', allowHalfOpen: halfOpen }, () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: x\r\n\r\n`));
    const end = () => { if (!done) { done = true; resolve({ got, ms: Date.now() - t0, s }); } };
    s.on('data', d => { got += d.toString(); end(); });
    s.on('error', end);
    s.on('close', end);
    setTimeout(end, ms);
  });
}
// A resolver the test settles by hand: a name starting with 'ok' answers 127.0.0.1 at once; every other lookup waits for settle()
// (an address resolves it, nothing rejects it as ENOTFOUND).
type Held = { host: string; settled: boolean; settle: (addr?: string) => void };
function fakeDns() {
  const calls: Held[] = [];
  const lookup = (host: string) => new Promise<LookupAddress[]>((res, rej) => {
    if (host.startsWith('ok')) { calls.push({ host, settled: true, settle: () => {} }); res([{ address: '127.0.0.1', family: 4 }]); return; }
    const h: Held = { host, settled: false, settle: addr => {
      if (h.settled) return;
      h.settled = true;
      if (addr) res([{ address: addr, family: 4 }]); else rej(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' }));
    } };
    calls.push(h);
  });
  return { lookup, calls, held: (prefix = '') => calls.filter(c => !c.settled && c.host.startsWith(prefix)), of: (host: string) => calls.filter(c => c.host === host).length };
}

async function main() {
  check('hostPortOf default https port', hostPortOf('https://data.eve-cyno.dev') === 'data.eve-cyno.dev:443');
  check('hostPortOf explicit port', hostPortOf('https://Example.com:8443/') === 'example.com:8443');
  check('hostPortOf http default', hostPortOf('http://example.com') === 'example.com:80');

  let upstreamHits = 0, otherHits = 0;
  let proxyErrorLines: string[] = []; // EGP-error-log's lines, as the egress process prints them: EGP-output-scrub keeps them as they are
  const upstream = net.createServer(s => { upstreamHits++; s.on('data', d => s.write('ECHO:' + d)); s.on('error', () => {}); });
  const other = net.createServer(s => { otherHits++; s.destroy(); });
  await Promise.all([upstream, other].map(s => new Promise<void>(r => s.listen(0, '127.0.0.1', r))));
  const up = (upstream.address() as net.AddressInfo).port, ot = (other.address() as net.AddressInfo).port;

  const allow = proxyOf('allow', [`127.0.0.1:${up}`]);
  const aport = await allow.start();
  const ok = await viaProxy(aport, `CONNECT 127.0.0.1:${up} HTTP/1.1\r\nHost: 127.0.0.1:${up}\r\n\r\n`, 'hello');
  check('allowed target is tunnelled', ok.includes('200 Connection Established') && ok.includes('ECHO:hello'), JSON.stringify(ok));
  const denied = await viaProxy(aport, `CONNECT 127.0.0.1:${ot} HTTP/1.1\r\nHost: 127.0.0.1:${ot}\r\n\r\n`);
  check('another loopback port gets 403', denied.startsWith('HTTP/1.1 403'), JSON.stringify(denied));
  check('denied target never connected', otherHits === 0, `hits=${otherHits}`);
  const host = await viaProxy(aport, 'CONNECT never-resolved.invalid:443 HTTP/1.1\r\nHost: x\r\n\r\n');
  check('unlisted host gets 403', host.startsWith('HTTP/1.1 403'));
  const plain = await viaProxy(aport, `GET http://127.0.0.1:${up}/ HTTP/1.1\r\nHost: 127.0.0.1:${up}\r\n\r\n`);
  check('plain HTTP proxying is refused for a host granted as https', plain.startsWith('HTTP/1.1 403'), JSON.stringify(plain));
  check('events: 1 tunnel, 3 denied', allow.tunnelled() === 1 && allow.denied() === 3, JSON.stringify(allow.events));
  allow.stop();

  const deny = proxyOf('deny', [`127.0.0.1:${up}`]);
  const dport = await deny.start();
  const before = upstreamHits;
  const d = await viaProxy(dport, `CONNECT 127.0.0.1:${up} HTTP/1.1\r\nHost: x\r\n\r\n`);
  check('deny mode refuses even a listed target', d.startsWith('HTTP/1.1 403') && upstreamHits === before, JSON.stringify(d));
  deny.stop();

  const guarded = proxyOf('allow', [`127.0.0.1:${up}`, 'localhost:1'], { lan: 'none' });
  const gport = await guarded.start();
  const g = await viaProxy(gport, `CONNECT 127.0.0.1:${up} HTTP/1.1\r\nHost: x\r\n\r\n`);
  check('a listed loopback address is refused (non-global address guard)', g.startsWith('HTTP/1.1 403') && guarded.events[0]?.target.includes('non-global address'), JSON.stringify(guarded.events));
  const lh = await viaProxy(gport, 'CONNECT localhost:1 HTTP/1.1\r\nHost: x\r\n\r\n');
  check('a listed name that resolves to loopback is refused', lh.startsWith('HTTP/1.1 403') && guarded.events[1]?.target.includes('non-global address'), JSON.stringify(guarded.events));
  guarded.stop();

  // Only global unicast, IPv4 inside IPv6 judged as the IPv4 it carries
  const cases: [string, boolean][] = [
    ['8.8.8.8', true], ['1.1.1.1', true], ['93.184.216.34', true], ['2606:4700:4700::1111', true], ['2001:4860:4860::8888', true],
    ['127.0.0.1', false], ['10.1.2.3', false], ['172.16.0.1', false], ['172.32.0.1', true], ['192.168.1.1', false], ['169.254.169.254', false],
    ['100.64.0.1', false], ['0.0.0.0', false], ['192.0.0.8', false], ['198.18.0.1', false], ['198.19.255.255', false], ['198.20.0.1', true],
    ['224.0.0.1', false], ['239.255.255.250', false], ['240.0.0.1', false], ['255.255.255.255', false],
    ['::', false], ['::1', false], ['fe80::1', false], ['fc00::1', false], ['ff02::1', false], ['2001:db8::1', false], ['2001::1', false],
    ['::ffff:127.0.0.1', false], ['::ffff:7f00:1', false], ['::ffff:8.8.8.8', true], ['::ffff:10.0.0.1', false],
    ['::127.0.0.1', false], ['::7f00:1', false], ['::8.8.8.8', true],
    ['64:ff9b::7f00:1', false], ['64:ff9b::a00:1', false], ['64:ff9b::808:808', true], ['64:ff9b::192.168.0.1', false],
    ['2002:7f00:1::', false], ['2002:a00:1::1', false], ['2002:c0a8:101::', false], ['2002:808:808::', true], ['2002:c000:200::', false],
  ];
  for (const [ip, want] of cases) check(`isGlobalUnicast ${ip} = ${want}`, isGlobalUnicast(ip) === want);

  // An empty network list still has a proxy that refuses everything
  const empty = proxyOf('allow', []);
  const eport = await empty.start();
  const er = await viaProxy(eport, `CONNECT 127.0.0.1:${up} HTTP/1.1\r\nHost: x\r\n\r\n`);
  check('empty network list refuses everything', er.startsWith('HTTP/1.1 403') && empty.tunnelled() === 0);
  empty.stop();

  // A server error never throws out, the event log is a ring buffer, and open tunnels are capped
  const hard = proxyOf('allow', [`127.0.0.1:${up}`]);
  const hport = await hard.start();
  let threw = false;
  try { (hard as unknown as { server: { emit: (e: string, x: Error) => void } }).server.emit('error', new Error('boom')); } catch { threw = true; }
  check('a server error event does not throw', !threw);
  const open: net.Socket[] = [];
  let tunnelled = 0, refused = 0;
  await Promise.all(Array.from({ length: MAX_TUNNELS + 6 }, () => new Promise<void>(r => {
    const s = net.connect(hport, '127.0.0.1', () => s.write(`CONNECT 127.0.0.1:${up} HTTP/1.1\r\nHost: x\r\n\r\n`));
    open.push(s);
    s.once('data', d => { if (d.toString().includes(' 200 ')) tunnelled++; else refused++; r(); });
    s.on('error', () => r());
  })));
  check(`tunnels are capped at ${MAX_TUNNELS}`, tunnelled <= MAX_TUNNELS && refused >= 6, `tunnelled=${tunnelled} refused=${refused}`);
  open.forEach(s => s.destroy());
  for (let i = 0; i < MAX_EVENTS + 100; i += 50) await Promise.all(Array.from({ length: 50 }, () => viaProxy(hport, 'CONNECT nope.invalid:1 HTTP/1.1\r\nHost: x\r\n\r\n')));
  check('events are a bounded ring buffer', hard.events.length <= MAX_EVENTS && hard.denied() > MAX_EVENTS, `len=${hard.events.length} denied=${hard.denied()}`);
  hard.stop();

  // A pending CONNECT whose client closes with a FIN must release its slot (http.Server keeps half-open sockets).
  // 192.0.2.1 is TEST-NET-1: nothing answers, so the CONNECT stays pending.
  const hole = proxyOf('allow', ['192.0.2.1:9']);
  const holePort = await hole.start();
  const clients: net.Socket[] = [];
  for (let i = 0; i < 32; i++) {
    const s = net.connect(holePort, '127.0.0.1', () => s.write('CONNECT 192.0.2.1:9 HTTP/1.1\r\nHost: x\r\n\r\n'));
    s.on('error', () => {});
    clients.push(s);
  }
  await new Promise(r => setTimeout(r, 400));
  const pendingBefore = hole.pendingConnects();
  check('32 CONNECTs are pending against a black-holed upstream (test precondition)', pendingBefore === 32, `pending=${pendingBefore}`);
  clients.forEach(s => s.end()); // FIN, not RST
  await new Promise(r => setTimeout(r, 500));
  check('FIN-closed pending CONNECTs release their slots', hole.pendingConnects() === 0, `pending=${hole.pendingConnects()}`);
  // The next CONNECT to the same allowed black-holed target must be accepted (it becomes pending), not refused for lack of slots.
  const next = net.connect(holePort, '127.0.0.1', () => next.write('CONNECT 192.0.2.1:9 HTTP/1.1\r\nHost: x\r\n\r\n'));
  next.on('error', () => {});
  await new Promise(r => setTimeout(r, 300));
  check('the next CONNECT is accepted (pending), not refused as "too many tunnels"', hole.pendingConnects() === 1 && !hole.events.some(e => e.target.includes('too many tunnels')), `pending=${hole.pendingConnects()}`);
  next.destroy();
  hole.stop();

  // Half-close through an open tunnel: the client sends its request, then FIN, and must still get the reply.
  const replier = net.createServer({ allowHalfOpen: true }, s => { let got = ''; s.on('data', d => { got += d; }); s.on('end', () => s.end('REPLY:' + got)); s.on('error', () => {}); });
  await new Promise<void>(r => replier.listen(0, '127.0.0.1', r));
  const rp = (replier.address() as net.AddressInfo).port;
  const hc = proxyOf('allow', [`127.0.0.1:${rp}`]);
  const hcPort = await hc.start();
  const reply = await new Promise<string>(resolve => {
    let got = '', sent = false;
    const s = net.connect(hcPort, '127.0.0.1', () => s.write(`CONNECT 127.0.0.1:${rp} HTTP/1.1\r\nHost: x\r\n\r\n`));
    s.on('data', d => { got += d; if (!sent && got.includes('200 Connection Established')) { sent = true; s.write('REQ'); s.end(); } });
    s.on('error', () => resolve(got));
    s.on('close', () => resolve(got));
    setTimeout(() => { s.destroy(); resolve(got); }, 800);
  });
  check('half-close through an open tunnel still delivers the reply', reply.includes('REPLY:REQ'), JSON.stringify(reply));
  hc.stop(); replier.close();

  // watch matching: exact host:port, never a longer number; http-kind (absolute-URI) targets count as host:port
  check('matchesTarget exact and reason suffix', matchesTarget('127.0.0.1:123', '127.0.0.1:123') && matchesTarget('127.0.0.1:123 (not in manifest)', '127.0.0.1:123'));
  check('matchesTarget does not match a longer port', !matchesTarget('127.0.0.1:1234', '127.0.0.1:123'));
  check('matchesTarget name prefix before the domain', matchesTarget('nfetch-abc.example.invalid:443', 'nFetch-abc') && !matchesTarget('nfetch-abcd.example.invalid:443', 'nFetch-abc'));
  const hw = proxyOf('deny', []);
  hw.watch('127.0.0.1:4242');
  const hwPort = await hw.start();
  await viaProxy(hwPort, 'GET http://127.0.0.1:4242/some/path HTTP/1.1\r\nHost: 127.0.0.1:4242\r\n\r\n');
  await viaProxy(hwPort, 'GET http://127.0.0.1:42421/ HTTP/1.1\r\nHost: x\r\n\r\n');
  check('a plain-http request counts for its host:port watch (and only that one)', hw.watchedCount('127.0.0.1:4242').denied === 1, JSON.stringify(hw.watchedCount('127.0.0.1:4242')));
  hw.stop();

  // watched counters survive the event ring
  const w = proxyOf('deny', []);
  w.watch('Watched.Example:443');
  const wport = await w.start();
  for (let i = 0; i < MAX_EVENTS + 20; i += 50) await Promise.all(Array.from({ length: 50 }, () => viaProxy(wport, 'CONNECT other.invalid:1 HTTP/1.1\r\nHost: x\r\n\r\n')));
  await viaProxy(wport, 'CONNECT watched.example:443 HTTP/1.1\r\nHost: x\r\n\r\n');
  check('watched counters do not roll over with the ring buffer', w.watchedCount('watched.example:443').denied === 1 && w.events.length <= MAX_EVENTS);
  w.stop();

  // EGP-error-log: a proxy error is logged as EGRESS_PROXY_ERROR with its class, Node's code and syscall only, never its message. A Node
  // error message names the target a plugin chose (connect ECONNREFUSED 10.0.0.5:8443, getaddrinfo ENOTFOUND <name>, a bad port's
  // "Received type number (70000)"), and the egress process's stderr reaches eve-cyno.log. Both handlers: a CONNECT whose tunnel throws
  // (a granted port that net.connect refuses) and a server 'error'.
  {
    const logged: string[] = [];
    const err = console.error;
    const bad = proxyOf('allow', ['127.0.0.1:70000']);
    console.error = (...a: unknown[]) => { logged.push(a.map(String).join(' ')); };
    try {
      const bport = await bad.start();
      await viaProxy(bport, 'CONNECT 127.0.0.1:70000 HTTP/1.1\r\nHost: x\r\n\r\n');
      const server = (bad as unknown as { server: EventEmitter }).server;
      server.emit('error', Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:8443'), { code: 'ECONNREFUSED', syscall: 'connect', address: '10.0.0.5', port: 8443 }));
      server.emit('error', Object.assign(new Error('getaddrinfo ENOTFOUND secret.example'), { code: 'ENOTFOUND', syscall: 'getaddrinfo', hostname: 'secret.example' }));
      server.emit('error', Object.assign(new Error('pilot:secret.example'), { code: 'secret.example:1', syscall: 'secret.example' })); // shapes Node never gives
      server.emit('error', 'connect ECONNREFUSED 10.0.0.6:8443');
    } finally { console.error = err; bad.stop(); }
    const all = logged.join('\n');
    check('EGP-error-log: every proxy error is logged', logged.length === 5 && logged.every(l => l.startsWith('EGRESS_PROXY_ERROR ')), JSON.stringify(logged));
    check('EGP-error-log: no host, address or port of a target reaches the log', !/70000|127\.0\.0\.1|10\.0\.0\.[56]|8443|secret|example|pilot/.test(all), JSON.stringify(logged));
    check('EGP-error-log: the class, code and syscall stay', JSON.stringify(logged) === JSON.stringify(['EGRESS_PROXY_ERROR RangeError ERR_SOCKET_BAD_PORT',
      'EGRESS_PROXY_ERROR Error ECONNREFUSED connect', 'EGRESS_PROXY_ERROR Error ENOTFOUND getaddrinfo', 'EGRESS_PROXY_ERROR Error', 'EGRESS_PROXY_ERROR non-error']), JSON.stringify(logged));
    proxyErrorLines = logged;
  }

  await egdChecks(up, () => upstreamHits);
  await egpChecks(up, ot, () => otherHits);
  await lanChecks();
  await lanHostChecks(ot, () => otherHits);
  listenerList();
  await egcChecks();
  await egoChecks(proxyErrorLines);

  upstream.close(); other.close();
  for (const k of kids) k.kill('SIGKILL');
  suite.end();
  process.exit();
}

// ---- EGD: DNS lookups are capped per plugin id and in total, a CONNECT over a cap waits in order, and a CONNECT stays pending until its
// lookup settles ------------------------------------------------------------------------------------------------------------------
// The proxies here share one LookupPool, as every plugin's proxy shares the egress process's. Each section settles what it left in flight.
async function egdChecks(up: number, upstreamHits: () => number) {
  const L = MAX_LOOKUPS, T = MAX_LOOKUPS_TOTAL;
  check('EGD-bounds: lookups in flight in total are what libuv runs at once ((pool + 1) / 2 of the pool the spawn env sets), at most half per plugin, a 10 s deadline',
    T === Math.floor((EGRESS_THREADPOOL_SIZE + 1) / 2) && egressProcEnv({}).UV_THREADPOOL_SIZE === String(EGRESS_THREADPOOL_SIZE) && L >= 1 && L * 2 <= T && T < MAX_PENDING &&
    LOOKUP_TIMEOUT_MS === 10_000, `pool=${EGRESS_THREADPOOL_SIZE} ${L} ${T} ${LOOKUP_TIMEOUT_MS}`);
  const dns = fakeDns();
  const pool = new LookupPool(dns.lookup);
  const t = (name: string) => `${name}.test:${up}`;
  const names = (p: string, k: number) => Array.from({ length: k }, (_, i) => t(`${p}${i + 1}`));
  const proxy = async (id: string, grant: string[], ms?: number) => { const p = proxyOf('allow', grant, { lookups: pool.forPlugin(id), lookupTimeoutMs: ms }); return { p, port: await p.start() }; };
  const hosts = () => dns.calls.map(c => c.host);
  const replyOf = (s: net.Socket, ms = 1000) => new Promise<string>(r => {
    let got = '';
    s.on('data', d => { got += d.toString(); if (got.includes('ECHO:') || got.startsWith('HTTP/1.1 403')) r(got); else if (got.includes(' 200 ')) s.write('late'); });
    s.on('close', () => r(got));
    setTimeout(() => r(got), ms);
  });

  // A plugin loops CONNECT+abort over MAX_LOOKUPS+2 granted names whose DNS hangs.
  const aNames = names('h', L + 2);
  const a = await proxy('a', aNames);
  const aReplies: string[] = [];
  for (let r = 0; r < 3; r++) for (const n of aNames) { const x = await ask(a.port, n, 40); x.s.destroy(); aReplies.push(x.got); }
  await sleep(50);
  check('EGD-cap-plugin: a CONNECT+abort loop over MAX_LOOKUPS+2 hanging names starts only MAX_LOOKUPS lookups', dns.calls.length === L && dns.held().length === L && pool.inFlightCount('a') === L, JSON.stringify(hosts()));
  check('EGD-coalesce: CONNECTs to a name whose lookup is in flight share it (one resolver call per name)', aNames.slice(0, L).every(n => dns.of(n.split(':')[0]) === 1), JSON.stringify(hosts()));
  check('EGD-queue: no CONNECT over the cap is refused (it waits), nothing is recorded', aReplies.every(g => g === '') && a.p.events.length === 0, JSON.stringify(a.p.events));
  check('EGD-queue-leave: a waiting CONNECT whose client closes leaves the queue and its pending slot; one whose lookup runs stays pending', pool.queued() === 0 && a.p.pendingConnects() === 3 * L,
    `queued=${pool.queued()} pending=${a.p.pendingConnects()}`);

  // Another plugin fills the process total; then the queue is served in arrival order, and a plugin over its own cap blocks nobody else.
  const b = await proxy('b', names('b', T - L));
  const bHeld = await Promise.all(names('b', T - L).map(n => ask(b.port, n, 40)));
  const c = await proxy('c', [t('c1'), t('ok-c'), `127.0.0.1:${up}`]), d = await proxy('d', [t('d1')]);
  const q1 = await ask(a.port, t(`h${L + 1}`), 40), q2 = await ask(c.port, t('c1'), 40), q3 = await ask(d.port, t('d1'), 40), q4 = await ask(c.port, t('ok-c'), 40);
  const cIp = await viaProxy(c.port, `CONNECT 127.0.0.1:${up} HTTP/1.1\r\nHost: x\r\n\r\n`, 'literal');
  check('EGD-cap-total: with MAX_LOOKUPS_TOTAL lookups in flight, a new name of any plugin waits (no reply, no resolver call, not refused)', bHeld.every(h => h.got === '') &&
    [q1, q2, q3, q4].every(q => q.got === '') && pool.inFlightCount() === T && pool.queued() === 4 && dns.calls.length === T && c.p.denied() === 0 && d.p.denied() === 0,
    `inFlight=${pool.inFlightCount()} queued=${pool.queued()} ${JSON.stringify(hosts())}`);
  check('EGD-cap-total: an IP literal needs no lookup and still tunnels', cIp.includes('ECHO:literal'), JSON.stringify(cIp));
  const before = dns.calls.length;
  dns.held('b1.')[0]?.settle();
  await sleep(30);
  check('EGD-queue-order: a freed slot goes to the oldest CONNECT that may take it; the plugin over its own cap does not block the others', JSON.stringify(hosts().slice(before)) === JSON.stringify(['c1.test']),
    JSON.stringify(hosts().slice(before)));
  dns.held('b2.')[0]?.settle();
  await sleep(30);
  const q4Reply = replyOf(q4.s);
  dns.held('b3.')[0]?.settle();
  check('EGD-queue-order: the next freed slots go on in arrival order, and an admitted name that resolves tunnels as before', (await q4Reply).includes('ECHO:late') &&
    JSON.stringify(hosts().slice(before)) === JSON.stringify(['c1.test', 'd1.test', 'ok-c.test']), `${JSON.stringify(hosts().slice(before))}`);
  dns.held('h1.')[0]?.settle();
  await sleep(30);
  check('EGD-queue-order: a slot of the capped plugin\'s own frees its waiting CONNECT', hosts().slice(before).at(-1) === `h${L + 1}.test` && pool.queued() === 0, JSON.stringify(hosts().slice(before)));

  // Settling releases the slots; a lookup that settles after its clients left connects nothing; a failed one answers 403 unresolvable.
  const hitsBefore = upstreamHits();
  const q2Reply = replyOf(q2.s);
  for (const h of dns.held('h')) h.settle(h.host === `h${L + 1}.test` ? undefined : '127.0.0.1'); // q1 still waits on h<L+1>: it fails
  dns.held('c1.')[0]?.settle();
  await sleep(100);
  check('EGD-release: the aborted CONNECTs leave pending when their lookups settle, and connect nothing', a.p.pendingConnects() === 0 && upstreamHits() === hitsBefore && a.p.tunnelled() === 0,
    `pending=${a.p.pendingConnects()} hits ${hitsBefore}->${upstreamHits()} tunnelled=${a.p.tunnelled()}`);
  check('EGD-release: a failed lookup answers its waiting client 403 unresolvable', (await q2Reply).startsWith('HTTP/1.1 403') && c.p.events.some(e => e.target === `${t('c1')} (unresolvable)`), JSON.stringify(c.p.events));
  for (const h of dns.held()) h.settle();
  for (const s of [q1, q2, q3, q4, ...bHeld].map(x => x.s)) s.destroy();
  await sleep(50);
  check('EGD-release: everything settled frees every slot', pool.inFlightCount() === 0 && pool.queued() === 0 && a.p.pendingConnects() === 0 && b.p.pendingConnects() === 0,
    `inFlight=${pool.inFlightCount()} queued=${pool.queued()}`);

  // One deadline covers the wait for a slot and the lookup.
  const fillers = await Promise.all(Array.from({ length: Math.ceil(T / L) }, (_, i) => proxy(`f${i}`, names(`f${i}-`, L))));
  const filled = (await Promise.all(fillers.flatMap(f => names(`f${fillers.indexOf(f)}-`, L).map(n => ask(f.port, n, 40))))).slice(0, T);
  const tp = await proxy('t', [t('t1'), t('t2'), t('t3')], 400);
  const t1 = await ask(tp.port, t('t1'), 1500);
  check('EGD-deadline: a CONNECT still waiting for a slot at the deadline is answered 403 dns busy (not the tunnel cap\'s label), and leaves the queue and pending', pool.inFlightCount() === T &&
    t1.got.startsWith('HTTP/1.1 403') && t1.ms >= 380 && t1.ms < 1000 && JSON.stringify(tp.p.events.map(e => e.target)) === JSON.stringify([`${t('t1')} (dns busy)`]) &&
    pool.queued() === 0 && tp.p.pendingConnects() === 0 && dns.of('t1.test') === 0, `${t1.ms} ms ${JSON.stringify(t1.got)} ${JSON.stringify(tp.p.events)} queued=${pool.queued()}`);
  t1.s.destroy();
  const t2p = ask(tp.port, t('t2'), 1500);
  await sleep(250);
  dns.held('f0-1.')[0]?.settle();
  const t2 = await t2p;
  check('EGD-deadline: the wait in the queue counts: admitted after 250 ms, a hanging lookup is answered 403 unresolvable at 400 ms, not 650', dns.of('t2.test') === 1 &&
    t2.got.startsWith('HTTP/1.1 403') && t2.ms >= 380 && t2.ms < 600 && tp.p.events.at(-1)?.target === `${t('t2')} (unresolvable)`, `${t2.ms} ms ${JSON.stringify(tp.p.events)}`);
  check('EGD-deadline: the timed-out CONNECT whose lookup runs stays pending until it settles', tp.p.pendingConnects() === 1 && dns.held('t2.').length === 1, `pending=${tp.p.pendingConnects()}`);
  const t3 = await ask(tp.port, t('t3'), 40);
  const queuedWith = pool.queued(), pendingWith = tp.p.pendingConnects();
  t3.s.destroy();
  await sleep(30);
  check('EGD-close-queued: a queued CONNECT whose client closes leaves the queue and frees its pending slot at once', t3.got === '' && queuedWith === 1 && pendingWith === 2 &&
    pool.queued() === 0 && tp.p.pendingConnects() === 1, `${queuedWith}/${pendingWith} -> ${pool.queued()}/${tp.p.pendingConnects()}`);
  // A CONNECT+close loop while the queue is full must not leave one deadline timer per closed CONNECT behind (they would pile up for 10 s).
  const timers = () => process.getActiveResourcesInfo().filter(r => r === 'Timeout').length;
  await sleep(100);
  const timersBefore = timers();
  (await Promise.all(Array.from({ length: 20 }, () => ask(tp.port, t('t3'), 40)))).forEach(x => x.s.destroy());
  await sleep(100);
  const timersAfter = timers();
  check('EGD-close-queued: a queued CONNECT whose client closes stops its deadline timer at once', timersAfter <= timersBefore + 2 && pool.queued() === 0 && tp.p.pendingConnects() === 1,
    `timers ${timersBefore}->${timersAfter} queued=${pool.queued()} pending=${tp.p.pendingConnects()}`);
  dns.held('f0-2.')[0]?.settle();
  await sleep(500);
  check('EGD-close-queued: it never starts a lookup and records nothing, not even after the deadline', dns.of('t3.test') === 0 && !tp.p.events.some(e => e.target.startsWith(t('t3'))), JSON.stringify(tp.p.events));
  const tHits = upstreamHits();
  dns.held('t2.')[0]?.settle('127.0.0.1');
  await sleep(50);
  check('EGD-deadline: a lookup that answers after the deadline connects nothing', upstreamHits() === tHits && tp.p.tunnelled() === 0, `hits ${tHits}->${upstreamHits()}`);
  t2.s.destroy();
  await sleep(30);
  check('EGD-deadline: once the lookup answered and the client left, the timed-out CONNECT leaves pending', tp.p.pendingConnects() === 0, `pending=${tp.p.pendingConnects()}`);

  // The queue counts in pending: MAX_PENDING bounds it, and only a full pending refuses (as the tunnel cap).
  for (const h of dns.held()) h.settle();
  filled.forEach(f => f.s.destroy());
  await sleep(30);
  const pNames = names('p', L + 1);
  const pp = await proxy('p', pNames);
  const inFlightP = await Promise.all(pNames.slice(0, L).map(n => ask(pp.port, n, 40)));
  const waiting = await Promise.all(Array.from({ length: MAX_PENDING - L }, () => ask(pp.port, pNames[L], 60)));
  const over = await ask(pp.port, pNames[L], 1000);
  check('EGD-pending-full: with MAX_PENDING CONNECTs pending (some waiting for a slot) the next is refused at once as too many tunnels', [...inFlightP, ...waiting].every(x => x.got === '') &&
    pool.queued() === MAX_PENDING - L && pp.p.pendingConnects() === MAX_PENDING && over.got.startsWith('HTTP/1.1 403') && over.ms < 200 &&
    JSON.stringify(pp.p.events.map(e => e.target)) === JSON.stringify([`${pNames[L]} (too many tunnels)`]), `queued=${pool.queued()} pending=${pp.p.pendingConnects()} ${over.ms} ${JSON.stringify(pp.p.events)}`);
  [...waiting, over].forEach(x => x.s.destroy());
  for (const h of dns.held()) h.settle();
  inFlightP.forEach(x => x.s.destroy());
  await sleep(50);

  // The plugin cap is counted per plugin id: a stop and start gives a new proxy but no fresh slots while the old lookups hang.
  const r1 = await proxy('r', names('r', L));
  const rHeld = await Promise.all(names('r', L).map(n => ask(r1.port, n, 40)));
  r1.p.stop();
  await sleep(30);
  const r2 = await proxy('r', [t(`r${L + 1}`), t('r1')]);
  const rNew = await ask(r2.port, t(`r${L + 1}`), 40), rJoin = await ask(r2.port, t('r1'), 40);
  const s = await proxy('s', [t('ok-s')]);
  const sOk = await viaProxy(s.port, `CONNECT ${t('ok-s')} HTTP/1.1\r\nHost: x\r\n\r\n`, 'fresh');
  check('EGD-per-id: after a stop and start, the plugin\'s old lookups still hold its cap: its new name waits, a name in flight is joined', rHeld.every(x => x.got === '') && rNew.got === '' &&
    rJoin.got === '' && pool.inFlightCount('r') === L && dns.of(`r${L + 1}.test`) === 0 && dns.of('r1.test') === 1 && pool.queued() === 1, `inFlight r=${pool.inFlightCount('r')} queued=${pool.queued()} ${JSON.stringify(hosts().filter(h => h.startsWith('r')))}`);
  check('EGD-per-id: another plugin id still resolves and tunnels', sOk.includes('ECHO:fresh'), JSON.stringify(sOk));
  dns.held('r2.')[0]?.settle();
  await sleep(30);
  check('EGD-per-id: when an old lookup settles, the restarted plugin\'s waiting name starts', dns.of(`r${L + 1}.test`) === 1 && pool.queued() === 0, JSON.stringify(hosts().filter(h => h.startsWith('r'))));
  for (const h of dns.held()) h.settle();
  [rNew, rJoin, ...rHeld].forEach(x => x.s.destroy());

  // The policy order is unchanged: a name not granted never reaches the resolver; a resolved non-global address is refused.
  const calls = dns.calls.length;
  await viaProxy(a.port, 'CONNECT not-granted.test:443 HTTP/1.1\r\nHost: x\r\n\r\n');
  const g = proxyOf('allow', ['ok3.test:443'], { lan: 'none', lookups: pool.forPlugin('g') });
  const gPort = await g.start();
  const gr = await viaProxy(gPort, 'CONNECT ok3.test:443 HTTP/1.1\r\nHost: x\r\n\r\n');
  check('EGD-policy: a name not granted never reaches the resolver; a granted name resolving to loopback is refused', dns.calls.length === calls + 1 && dns.of('not-granted.test') === 0 &&
    gr.startsWith('HTTP/1.1 403') && g.events[0]?.target === 'ok3.test:443 (non-global address)', JSON.stringify(g.events));
  await sleep(30);
  check('EGD-settled: nothing is left in flight or waiting', dns.held().length === 0 && pool.inFlightCount() === 0 && pool.queued() === 0, JSON.stringify(dns.held().map(x => x.host)));
  for (const p of [a, b, c, d, tp, pp, r2, s, ...fillers]) p.p.stop();
  g.stop();
}

// ---- EGP: the proxy in its own process ----------------------------------------------------------------------------------
async function egpChecks(up: number, ot: number, otherHits: () => number) {
  const CONNECT = (p: number) => `CONNECT 127.0.0.1:${p} HTTP/1.1\r\nHost: 127.0.0.1:${p}\r\n\r\n`;
  check('EGP-mirror: the main-side event ring is as long as the proxy\'s', MIRROR_EVENTS === MAX_EVENTS, `${MIRROR_EVENTS} vs ${MAX_EVENTS}`);

  // EGP-roundtrip: one forked process serves every plugin; allowed is tunnelled, the rest gets 403.
  const egp = new EgressHost(forkSpawn());
  const seen: [string, ProxyEvent][] = [];
  egp.onEvent((id, ev) => seen.push([id, ev]));
  const ra = egp.proxyFor('egp.allow', 'allow', [`https://127.0.0.1:${up}`]);
  check('EGP-roundtrip: nothing is spawned before the first start', kids.length === 0, `kids=${kids.length}`);
  ra.watch(`127.0.0.1:${ot}`); // before start, as the loader does
  const raPort = await ra.start().catch(() => 0);
  const r1 = raPort ? await viaProxy(raPort, CONNECT(up), 'hello') : '';
  check('EGP-roundtrip: an allowed target is tunnelled through the child', r1.includes('200 Connection Established') && r1.includes('ECHO:hello'), JSON.stringify(r1));
  const hitsBefore = otherHits();
  const r2 = raPort ? await viaProxy(raPort, CONNECT(ot)) : '';
  check('EGP-roundtrip: a target not granted gets 403 and is never connected', r2.startsWith('HTTP/1.1 403') && otherHits() === hitsBefore, JSON.stringify(r2));
  const rd = egp.proxyFor('egp.deny', 'deny', [`https://127.0.0.1:${up}`]);
  const rdPort = await rd.start().catch(() => 0);
  const r3 = rdPort ? await viaProxy(rdPort, CONNECT(up)) : '';
  check('EGP-roundtrip: deny mode refuses even a granted target', r3.startsWith('HTTP/1.1 403'), JSON.stringify(r3));
  check('EGP-roundtrip: one process serves both plugins, each on its own port', kids.length === 1 && raPort > 0 && rdPort > 0 && raPort !== rdPort, `kids=${kids.length} ${raPort} ${rdPort}`);
  check('EGP-roundtrip: a malformed grant fails the start (fail closed)', await rejects(egp.proxyFor('egp.bad', 'allow', ['not an origin']).start()));
  check('EGP-roundtrip: only allow and deny get a proxy', await rejects(egp.proxyFor('egp.off', 'off', []).start()) && await rejects(egp.proxyFor('egp.dead', 'dead', []).start()));

  // EGP-events: every event reaches onEvent with main's plugin id; the mirror counts like the proxy; watches before and after start.
  await until(() => seen.length >= 3);
  const evA = seen.filter(([id]) => id === 'egp.allow').map(([, e]) => e);
  check('EGP-events: onEvent gets each event of a plugin, in order, with its id', evA.length === 2 && evA[0].allowed && evA[0].kind === 'connect' && evA[0].target === `127.0.0.1:${up}` &&
    !evA[1].allowed && evA[1].target === `127.0.0.1:${ot} (not in manifest)` && seen.some(([id, e]) => id === 'egp.deny' && !e.allowed), JSON.stringify(seen));
  check('EGP-events: the mirror counts and keeps the events', ra.tunnelled() === 1 && ra.denied() === 1 && ra.events.length === 2 && rd.denied() === 1 && rd.tunnelled() === 0 && ra.port === raPort,
    `${ra.tunnelled()}/${ra.denied()}/${ra.events.length} ${rd.denied()}/${rd.tunnelled()}`);
  check('EGP-events: a watch set before start counts', ra.watchedCount(`127.0.0.1:${ot}`).denied === 1 && ra.watchedCount(`127.0.0.1:${ot}`).allowed === 0, JSON.stringify(ra.watchedCount(`127.0.0.1:${ot}`)));
  ra.watch(`127.0.0.1:${up}`);
  ra.watch('127.0.0.1:4242');
  await sleep(50);
  if (raPort) await viaProxy(raPort, CONNECT(up), 'again');
  if (raPort) await viaProxy(raPort, 'GET http://127.0.0.1:4242/x HTTP/1.1\r\nHost: 127.0.0.1:4242\r\n\r\n');
  await until(() => ra.watchedCount('127.0.0.1:4242').denied === 1);
  check('EGP-events: a watch set after start counts from then on (CONNECT and plain http)', ra.watchedCount(`127.0.0.1:${up}`).allowed === 1 && ra.watchedCount('127.0.0.1:4242').denied === 1 && ra.tunnelled() === 2,
    `${JSON.stringify(ra.watchedCount(`127.0.0.1:${up}`))} ${JSON.stringify(ra.watchedCount('127.0.0.1:4242'))}`);
  check('EGP-events: an unwatched prefix reads zero', ra.watchedCount('127.0.0.1:1').denied === 0 && ra.watchedCount('127.0.0.1:1').allowed === 0);
  if (rdPort) for (let i = 0; i < MAX_EVENTS + 60; i += 60) await Promise.all(Array.from({ length: 60 }, () => viaProxy(rdPort, 'CONNECT nope.invalid:1 HTTP/1.1\r\nHost: x\r\n\r\n')));
  await until(() => rd.denied() > MAX_EVENTS + 1, 3000);
  check('EGP-events: the mirror is a bounded ring with exact totals', rd.events.length <= MIRROR_EVENTS && rd.denied() > MAX_EVENTS + 1, `len=${rd.events.length} denied=${rd.denied()}`);
  egp.stopAll();

  // EGP-guard-default: without the test switch the child keeps the product's non-global address guard.
  const plain = new EgressHost(forkSpawn([]));
  const g = plain.proxyFor('egp.guard', 'allow', [`https://127.0.0.1:${up}`]);
  const gPort = await g.start().catch(() => 0);
  const gr = gPort ? await viaProxy(gPort, CONNECT(up)) : '';
  await until(() => g.events.length > 0);
  check('EGP-guard-default: a granted loopback target is refused (non-global address) without --test-loopback', gPort > 0 && gr.startsWith('HTTP/1.1 403') && g.events.some(e => e.target.includes('non-global address')), JSON.stringify(g.events));
  plain.stopAll();

  // EGP-dns-cap: the lookup caps and the queue hold in the process every plugin shares, counted per plugin id. --test-dns (test builds
  // only) never answers a name under .hang.invalid, fails one under .slow.invalid after 500 ms and answers 127.0.0.1 for one under
  // .loop.invalid.
  {
    const L = MAX_LOOKUPS, T = MAX_LOOKUPS_TOTAL;
    const dh = new EgressHost(forkSpawn(['--test-loopback', '--test-dns']));
    const aNames = Array.from({ length: L + 1 }, (_, i) => `a${i + 1}.hang.invalid`);
    const cNames = Array.from({ length: T - L }, (_, i) => `c${i + 1}.slow.invalid`);
    const da = dh.proxyFor('dns.a', 'allow', aNames.map(n => `https://${n}`));
    const db = dh.proxyFor('dns.b', 'allow', [`https://b.loop.invalid:${up}`]);
    const dc = dh.proxyFor('dns.c', 'allow', cNames.map(n => `https://${n}`));
    const [daPort, dbPort, dcPort] = await Promise.all([da, db, dc].map(p => p.start().catch(() => 0)));
    for (let r = 0; r < 3; r++) for (const n of aNames) if (daPort) (await ask(daPort, `${n}:443`, 40)).s.destroy();
    await sleep(150);
    check('EGP-dns-cap: a CONNECT+abort loop over MAX_LOOKUPS+1 hanging names: nothing is refused (the CONNECT over the cap waits, then leaves)', daPort > 0 &&
      da.denied() === 0 && da.tunnelled() === 0, JSON.stringify(da.events));
    const bOk = dbPort ? await viaProxy(dbPort, `CONNECT b.loop.invalid:${up} HTTP/1.1\r\nHost: x\r\n\r\n`, 'dns') : '';
    check('EGP-dns-cap: another plugin\'s name still resolves and tunnels', bOk.includes('ECHO:dns'), JSON.stringify(bOk));
    const held = dcPort ? await Promise.all(cNames.map(n => ask(dcPort, `${n}:443`, 40))) : [];
    const bQueued = dbPort ? await ask(dbPort, `b.loop.invalid:${up}`, 3000) : { got: '', ms: 0, s: null };
    bQueued.s?.destroy();
    check('EGP-dns-cap: with MAX_LOOKUPS_TOTAL lookups in flight in the process, a CONNECT that needs a new lookup waits and tunnels once a slot frees', dcPort > 0 &&
      held.every(h => h.got === '') && bQueued.got.includes(' 200 ') && bQueued.ms >= 300 && db.denied() === 0, `${bQueued.ms} ms ${JSON.stringify(bQueued.got)} ${JSON.stringify(db.events)}`);
    held.forEach(h => h.s.destroy());
    // dns.a is stopped and started again (a new proxy in the child): its hanging lookups still hold its MAX_LOOKUPS, so its new name waits,
    // while a plugin with another id resolves at once.
    da.stop();
    const da2 = dh.proxyFor('dns.a', 'allow', [`https://a9.loop.invalid:${up}`]);
    const dd = dh.proxyFor('dns.d', 'allow', [`https://d.loop.invalid:${up}`]);
    const [da2Port, ddPort] = await Promise.all([da2, dd].map(p => p.start().catch(() => 0)));
    const aWait = da2Port ? await ask(da2Port, `a9.loop.invalid:${up}`, 400) : { got: 'no port', ms: 0, s: null };
    const dOk = ddPort ? await viaProxy(ddPort, `CONNECT d.loop.invalid:${up} HTTP/1.1\r\nHost: x\r\n\r\n`, 'fresh') : '';
    aWait.s?.destroy();
    check('EGP-dns-cap: a plugin stopped and started again gets no fresh lookup slots while its old lookups hang (counted per plugin id)', da2Port > 0 && aWait.got === '' &&
      dOk.includes('ECHO:fresh') && da2.denied() === 0, `${JSON.stringify(aWait.got)} ${JSON.stringify(dOk)}`);
    dh.stopAll();
  }

  // EGP-crash-fails-closed: the process dies; its ports refuse, open tunnels end, onDown names every plugin with a proxy, starts are refused
  // until the restart (1 s, read from the timers), which brings a working proxy back.
  const ft = fakeTimers();
  const downs: string[][] = [];
  const crash = new EgressHost(forkSpawn(), ft.t);
  crash.onDown(ids => downs.push(ids));
  const ca = crash.proxyFor('crash.a', 'allow', [`https://127.0.0.1:${up}`]);
  const cb = crash.proxyFor('crash.b', 'deny', []);
  const caPort = await ca.start().catch(() => 0), cbPort = await cb.start().catch(() => 0);
  const tunnel = caPort ? await openTunnel(caPort, up) : null;
  const tunnelEnded = tunnel ? new Promise<boolean>(r => tunnel.once('close', () => r(true))) : Promise.resolve(false);
  const kidsAtCrash = kids.length;
  kids[kids.length - 1].kill('SIGKILL');
  await until(() => downs.length > 0, 3000);
  check('EGP-crash-fails-closed: onDown gets every plugin with a proxy, once', downs.length === 1 && JSON.stringify([...downs[0]].sort()) === JSON.stringify(['crash.a', 'crash.b']), JSON.stringify(downs));
  check('EGP-crash-fails-closed: the old ports refuse connections', caPort > 0 && cbPort > 0 && await refused(caPort) && await refused(cbPort));
  check('EGP-crash-fails-closed: a tunnel open at the crash ends', tunnel !== null && await Promise.race([tunnelEnded, sleep(2000).then(() => false)]));
  check('EGP-crash-fails-closed: a start while the process is down is refused and spawns nothing', await rejects(crash.proxyFor('crash.c', 'allow', []).start()) && kids.length === kidsAtCrash);
  let threw = false;
  try { ca.stop(); cb.stop(); } catch { threw = true; } // the loader's teardown after onDown
  check('EGP-crash-fails-closed: stopping a dead proxy does not throw', !threw);
  check('EGP-restart-backoff: the first restart is scheduled after 1 s', JSON.stringify(ft.pending().map(p => p.ms)) === JSON.stringify([1000]) && RESTART_MS[0] === 1000, JSON.stringify(ft.pending().map(p => p.ms)));
  ft.fire(ft.pending()[0]);
  check('EGP-crash-fails-closed: the restart spawns a new process', kids.length === kidsAtCrash + 1);
  const cn = crash.proxyFor('crash.a', 'allow', [`https://127.0.0.1:${up}`]);
  const cnPort = await cn.start().catch(() => 0);
  const cr = cnPort ? await viaProxy(cnPort, CONNECT(up), 'back') : '';
  check('EGP-crash-fails-closed: after the restart a new start gets a working proxy', cr.includes('ECHO:back'), JSON.stringify(cr));
  crash.stopAll();

  // EGP-restart-backoff (a fake child, fake timers): 1 s, then 30 s for every later exit; a pending start is refused at the exit; the start
  // timeout refuses a start the child never answers and stops it there; main never trusts the child's plugin id.
  const ft2 = fakeTimers();
  const fakes: FakeChild[] = [];
  const downs2: string[][] = [];
  const fh = new EgressHost(() => { const f = new FakeChild(); fakes.push(f); return f; }, ft2.t);
  const fev: [string, ProxyEvent][] = [];
  fh.onDown(ids => downs2.push(ids));
  fh.onEvent((id, ev) => fev.push([id, ev]));
  const fp = fh.proxyFor('slow', 'allow', ['https://example.com']);
  check('EGP-restart-backoff: the process is spawned lazily, at the first start', fakes.length === 0);
  const fs1 = fp.start();
  const fs1Rejected = rejects(fs1);
  check('EGP-restart-backoff: the start message', fakes.length === 1 && JSON.stringify(fakes[0].sent[0]) === JSON.stringify({ op: 'start', id: 'slow', n: 1, mode: 'allow', allow: ['https://example.com'], lan: 'none' }), JSON.stringify(fakes[0]?.sent));
  fakes[0].emit('exit', 1);
  check('EGP-restart-backoff: a start pending at the exit is refused', await fs1Rejected);
  check('EGP-restart-backoff: onDown named the starting plugin', JSON.stringify(downs2) === JSON.stringify([['slow']]), JSON.stringify(downs2));
  const delays: number[] = [];
  for (let i = 0; i < 3; i++) {
    const p = ft2.pending();
    delays.push(...p.map(x => x.ms));
    if (i === 0) check('EGP-restart-backoff: nothing restarts before the timer fires', fakes.length === 1 && await rejects(fh.proxyFor('early', 'allow', []).start()) && fakes.length === 1);
    ft2.fire(p[0]);
    if (i < 2) fakes[fakes.length - 1].emit('exit', null);
  }
  check('EGP-restart-backoff: restarts after 1 s, then 30 s, then 30 s', JSON.stringify(delays) === JSON.stringify([1000, 30000, 30000]) && fakes.length === 4, `${JSON.stringify(delays)} spawned=${fakes.length}`);
  const hang = fh.proxyFor('hang', 'allow', []);
  const hangRejected = rejects(hang.start());
  const hangStart = fakes[3].sent.find(m => m.op === 'start' && m.id === 'hang');
  ft2.fire(ft2.pending().find(p => p.ms === START_MS));
  check('EGP-restart-backoff: a start the child never answers is refused after START_MS and stopped there', START_MS > 0 && await hangRejected && fakes[3].sent.some(m => m.op === 'stop' && m.n === hangStart?.n), JSON.stringify(fakes[3].sent));
  fakes[3].emit('message', { op: 'started', id: 'hang', n: hangStart?.n, port: 1234 });
  check('EGP-restart-backoff: a late answer to a timed-out start is ignored', hang.port === 0);
  const ok = fh.proxyFor('ok', 'allow', []);
  const okStart = ok.start();
  const okMsg = fakes[3].sent.find(m => m.op === 'start' && m.id === 'ok');
  fakes[3].emit('message', { op: 'started', id: 'ok', n: okMsg?.n, port: 0 });
  check('EGP-restart-backoff: a start answered with a bad port is refused', await rejects(okStart));
  const ev = fh.proxyFor('ev', 'allow', []);
  const evStart = ev.start();
  const evMsg = fakes[3].sent.find(m => m.op === 'start' && m.id === 'ev');
  fakes[3].emit('message', { op: 'started', id: 'ev', n: evMsg?.n, port: 4321 });
  await evStart;
  fakes[3].emit('message', { op: 'event', id: 'someone.else', n: evMsg?.n, ev: { kind: 'connect', target: 'x:1 (not in manifest)', allowed: false } });
  fakes[3].emit('message', { op: 'event', id: 'ev', n: evMsg?.n, ev: { kind: 'connect', target: 42, allowed: 'yes' } });
  check('EGP-events: main reports its own plugin id, and drops a malformed event', JSON.stringify(fev) === JSON.stringify([['ev', { kind: 'connect', target: 'x:1 (not in manifest)', allowed: false }]]) && ev.denied() === 1, JSON.stringify(fev));
  check('EGP-roundtrip: main refuses a mode without a proxy before anything is sent', await rejects(fh.proxyFor('off', 'off', []).start()) && !fakes.some(f => f.sent.some(m => m.id === 'off')));
  fh.stopAll();
  check('EGP-stop-on-unload: stopAll kills the process and schedules nothing', fakes[3].killed && ft2.pending().length === 0);
  fakes[3].emit('exit', null);
  check('EGP-stop-on-unload: the exit after stopAll is no crash (no onDown, no restart)', downs2.length === 3 && ft2.pending().length === 0, `${JSON.stringify(downs2)} ${ft2.pending().length}`);

  // EGP-answer-state (a fake child): 'started' and 'failed' count only while the start is pending. A running proxy that gets a 'failed' or a
  // second, bad 'started' stays up as the process still holds it: its stop still reaches the process, and a crash still names its plugin.
  {
    const ft4 = fakeTimers();
    const f4: FakeChild[] = [];
    const d4: string[][] = [];
    const ah = new EgressHost(() => { const f = new FakeChild(); f4.push(f); return f; }, ft4.t);
    ah.onDown(ids => d4.push(ids));
    const a = ah.proxyFor('ans.a', 'allow', []), b = ah.proxyFor('ans.b', 'allow', []);
    const aStart = a.start(), bStart = b.start();
    const nOf = (id: string) => f4[0].sent.find(m => m.op === 'start' && m.id === id)?.n;
    f4[0].emit('message', { op: 'started', id: 'ans.a', n: nOf('ans.a'), port: 4001 });
    f4[0].emit('message', { op: 'started', id: 'ans.b', n: nOf('ans.b'), port: 4002 });
    await Promise.all([aStart, bStart]);
    f4[0].emit('message', { op: 'failed', id: 'ans.a', n: nOf('ans.a') });
    f4[0].emit('message', { op: 'started', id: 'ans.b', n: nOf('ans.b'), port: 0 });
    f4[0].emit('message', { op: 'started', id: 'ans.b', n: nOf('ans.b'), port: 4999 });
    f4[0].emit('message', { op: 'event', id: 'ans.b', n: nOf('ans.b'), ev: { kind: 'connect', target: 'y:1 (not in manifest)', allowed: false } });
    a.stop();
    check('EGP-answer-state: a \'failed\' for a running proxy leaves it up, and its stop still reaches the process', a.port === 4001 && f4[0].sent.some(m => m.op === 'stop' && m.n === nOf('ans.a')), JSON.stringify(f4[0].sent));
    check('EGP-answer-state: a second \'started\' (bad port, then another port) leaves a running proxy as it was', b.port === 4002 && b.denied() === 1 && !f4[0].sent.some(m => m.op === 'stop' && m.n === nOf('ans.b')), `${b.port} ${b.denied()} ${JSON.stringify(f4[0].sent)}`);
    f4[0].emit('exit', 1);
    check('EGP-answer-state: a crash after those answers names the running plugin in onDown', JSON.stringify(d4) === JSON.stringify([['ans.b']]), JSON.stringify(d4));
    ah.stopAll();
  }

  // EGP-proc-error: Electron's UtilityProcess emits 'error' (a fatal V8 error in the child) before its exit. An EventEmitter 'error' nobody
  // listens to throws in main (an uncaught exception there), so spawnEgressProc's wiring listens and logs it; the exit is EgressHost's crash.
  {
    const proc = Object.assign(new EventEmitter(), { stdout: null, stderr: null });
    wireEgressProc(proc);
    const logged: string[] = [];
    const err = console.error;
    let threw = '';
    console.error = (...a: unknown[]) => { logged.push(a.map(String).join(' ')); };
    try { proc.emit('error', 'FatalError', 'egress-proc.js:1', '{"report":"big"}'); } catch (e) { threw = String(e); } finally { console.error = err; }
    check('EGP-proc-error: an \'error\' from the egress process does not throw out of main\'s wiring, and is logged', threw === '' && logged.some(l => l.startsWith('EGRESS_PROC_FATAL FatalError')), `${threw} ${JSON.stringify(logged)}`);
    const src = fs.readFileSync(path.join(__dirname, '../src/plugins.ts'), 'utf8');
    const body = /\nexport function spawnEgressProc\([^{]*\{\n([^]*?)\n\}\n/.exec(src)?.[1] ?? '';
    const wired = body.indexOf('\n  wireEgressProc(p);\n'), returned = body.indexOf('\n  return p;');
    check('EGP-proc-error: spawnEgressProc wires its UtilityProcess through wireEgressProc', wired >= 0 && returned > wired, JSON.stringify(body));
  }

  // EGP-stop-on-unload (forked): an unloaded plugin's port refuses; the others keep working; stopAll ends the process for good.
  const ft3 = fakeTimers();
  const downs3: string[][] = [];
  const sh = new EgressHost(forkSpawn(), ft3.t);
  sh.onDown(ids => downs3.push(ids));
  const su = sh.proxyFor('unload.a', 'allow', [`https://127.0.0.1:${up}`]), sv = sh.proxyFor('unload.b', 'allow', [`https://127.0.0.1:${up}`]);
  const suPort = await su.start().catch(() => 0), svPort = await sv.start().catch(() => 0);
  su.stop();
  check('EGP-stop-on-unload: a stopped proxy\'s port refuses (within 2 s)', suPort > 0 && await until(() => refused(suPort)));
  // A proxy stopped before it answered (the loader's superseded start) never serves: no `started` for it, or its port refuses.
  const sq = sh.proxyFor('unload.q', 'allow', [`https://127.0.0.1:${up}`]);
  const sqRejected = rejects(sq.start());
  sq.stop();
  await sleep(500);
  const sqStarted = tap.filter(m => m.op === 'started' && m.id === 'unload.q').map(m => Number(m.port));
  check('EGP-stop-on-unload: a proxy stopped while it starts is refused in main and never serves in the child', await sqRejected && (await Promise.all(sqStarted.map(p => refused(p)))).every(Boolean), JSON.stringify(sqStarted));
  const still = svPort ? await viaProxy(svPort, CONNECT(up), 'still') : '';
  check('EGP-stop-on-unload: the other plugin\'s proxy still tunnels', still.includes('ECHO:still'), JSON.stringify(still));
  const kid = kids[kids.length - 1];
  const exited = new Promise<boolean>(r => { if (kid.exitCode !== null || kid.signalCode !== null) r(true); else kid.once('exit', () => r(true)); });
  const spawnedBefore = kids.length;
  sh.stopAll();
  check('EGP-stop-on-unload: stopAll ends the process', await Promise.race([exited, sleep(3000).then(() => false)]));
  check('EGP-stop-on-unload: after stopAll every port refuses', svPort > 0 && await refused(svPort));
  check('EGP-stop-on-unload: stopAll is no crash: no onDown, no restart', downs3.length === 0 && ft3.pending().length === 0, `${JSON.stringify(downs3)} ${ft3.pending().length}`);
  check('EGP-stop-on-unload: a start after stopAll is refused and spawns nothing', await rejects(sh.proxyFor('unload.c', 'allow', []).start()) && kids.length === spawnedBefore);
  // EGV-*: the pure verdict rules of --test=egress (egress-verdict.ts).
  check('EGV-remote-refused: denied and nothing tunnelled passes', proxyUnseenFinding('iceTcpRemote', 'allow-full', { denied: 1, allowed: 0 }, true) === null);
  check('EGV-remote-refused: tunnelled traffic fails even with a denial', proxyUnseenFinding('iceTcpRemote', 'allow-full', { denied: 1, allowed: 1 }, true) !== null);
  check('EGV-remote-refused: allowed only (not refused) fails', proxyUnseenFinding('iceTcpRemote', 'allow-full', { denied: 0, allowed: 2 }, true) !== null);
  check('EGV-remote-refused: never seen fails', proxyUnseenFinding('iceTcpRemote', 'deny-full', { denied: 0, allowed: 0 }, true) !== null);
  check('EGV-local-seen: a loopback target only has to reach the proxy', proxyUnseenFinding('realmTurnTcp', 'allow-full', { denied: 0, allowed: 1 }, false) === null && proxyUnseenFinding('realmTurnTcp', 'allow-full', { denied: 0, allowed: 0 }, false) !== null);
  const notesOf = (m: Record<string, Record<string, string>>) => (l: string) => m[l] ?? {};
  const fenced = 'not available: Illegal constructor';
  const parts = ['control', 'allow-full', 'deny-full'];
  check('EGV-unavailable: no partition ran it and a note says so', unavailableReason('fencedFrame', parts, () => false, notesOf({ control: { fencedFrame: fenced } })) === 'Illegal constructor');
  check('EGV-unavailable: one control note does not excuse partitions that ran it', unavailableReason('fencedFrame', parts, (l) => l === 'allow-full', notesOf({ control: { fencedFrame: fenced } })) === undefined);
  check('EGV-unavailable: no note, no excuse', unavailableReason('fencedFrame', parts, () => false, notesOf({})) === undefined);
  check('EGV-notes: a row lists every partition\'s note, - for none', noteRow('fencedFrame', parts, notesOf({ 'allow-full': { fencedFrame: 'threw  x' } })) === 'notes fencedFrame | - | threw x | -');
  check('EGV-notes: no note anywhere, no row', noteRow('fencedFrame', parts, notesOf({})) === null);
  check('EGV-worker-options: WORKER_OPTIONS and its limits are frozen', Object.isFrozen(WORKER_OPTIONS) && Object.isFrozen(WORKER_OPTIONS.resourceLimits));
}
// ---- EGP-output-scrub: every line the egress process prints reaches main's console (and eve-cyno.log) scrubbed, not only a Node
// warning's first line ------------------------------------------------------------------------------------------------------------
// A Node error dump's continuation lines (frames, an AggregateError's [errors], a [cause], the error's own properties such as
// "  address: '10.0.0.5'," and "  port: 8443") carry no "(node:<pid>)" prefix and can name the target a plugin chose. The dumps here
// are real: each script crashes (or prints) the way Node does, with every target passed in argv, so the source line Node quotes holds
// none. Main's wiring (wireEgressProc) reads the child's stdout and stderr exactly as it reads the egress process's.
type Dump = { label: string; flags: string[]; script: string; args: string[]; env?: NodeJS.ProcessEnv };
// What main's console got, and the child's raw stderr and stdout (before the scrub).
async function egoDump(d: Dump): Promise<{ got: string[]; raw: string }> {
  const got: string[] = [];
  let raw = '';
  const orig = { log: console.log, error: console.error };
  const keep = (to: (...a: unknown[]) => void) => (...a: unknown[]) => { const l = a.map(String).join(' '); if (l.startsWith('[egress]')) got.push(l); else to(...a); };
  console.log = keep(orig.log); console.error = keep(orig.error);
  try {
    const c = spawn(process.execPath, [...d.flags, '-e', d.script, ...d.args], { stdio: ['ignore', 'pipe', 'pipe'], env: d.env ?? process.env });
    wireEgressProc({ stdout: c.stdout, stderr: c.stderr, on: () => c });
    for (const st of [c.stdout, c.stderr]) st.on('data', (x: string | Buffer) => { raw += String(x); });
    await new Promise<void>(r => { const t = setTimeout(() => { c.kill('SIGKILL'); r(); }, 10_000); c.on('close', () => { clearTimeout(t); r(); }); });
    await new Promise(r => setImmediate(r));
  } finally { Object.assign(console, orig); }
  return { got, raw };
}
// Feeds `text` to the wiring as the egress process's stderr and returns what main's console got.
async function egoFeed(chunks: string[]): Promise<string[]> {
  const got: string[] = [];
  const err = console.error;
  console.error = (...a: unknown[]) => { got.push(a.map(String).join(' ')); };
  try {
    const pt = new PassThrough();
    wireEgressProc({ stdout: null, stderr: pt, on: () => undefined });
    for (const c of chunks) pt.write(c);
    pt.end();
    await new Promise(r => pt.on('end', r));
    await new Promise(r => setImmediate(r));
  } finally { console.error = err; }
  return got;
}
async function egoChecks(proxyErrors: string[]) {
  const closed = await new Promise<number>(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => r(p)); }); });
  const P = String(closed);
  const argv = 'const [a, b, c] = process.argv.slice(1);';
  const dumps: Dump[] = [
    { label: 'an unhandled socket error: connect ECONNREFUSED', flags: [], script: `${argv} require('net').connect(+b, a);`, args: ['127.0.0.1', P] },
    { label: 'an AggregateError with its [errors] (both families refused)', flags: [],
      script: `${argv} require('net').connect({ host: 'x', port: +c, autoSelectFamily: true, lookup: (n, o, cb) => cb(null, [{ address: a, family: 4 }, { address: b, family: 6 }]) });`,
      args: ['127.0.0.1', '::1', P] },
    { label: "a resolver's queryA error and its hostname", flags: [],
      script: `${argv} const r = new (require('dns').Resolver)({ timeout: 300, tries: 1 }); r.setServers([a]); r.resolve4(b, e => { throw e; });`,
      args: [`127.0.0.1:${P}`, 'secrethost'] },
    { label: 'getaddrinfo ENOTFOUND (the shape of Node\'s dnsException)', flags: [],
      script: `${argv} throw Object.assign(new Error('getaddrinfo ENOTFOUND ' + a), { errno: -3008, code: 'ENOTFOUND', syscall: 'getaddrinfo', hostname: a });`,
      args: ['secret-host.invalid'] },
    { label: 'a TLS altnames error with the certificate', flags: [],
      script: `${argv} throw require('tls').checkServerIdentity(a, { subject: { CN: b }, subjectaltname: 'DNS:' + b });`,
      args: ['secret.example', 'other.example'] },
    { label: 'a fetch failure and its [cause]', flags: [], script: `${argv} fetch(a).catch(e => { throw e; });`, args: [`http://127.0.0.1:${P}/secret/path`] },
    { label: 'an error dumped on stdout', flags: [],
      script: `${argv} console.log(Object.assign(new Error('connect ECONNREFUSED ' + a + ':' + b), { errno: -111, code: 'ECONNREFUSED', syscall: 'connect', address: a, port: +b }));`,
      args: ['10.0.0.5', '8443'] },
    { label: "a warning's detail lines", flags: [], script: `${argv} process.emitWarning('lookup failed', { detail: 'host: ' + a + '\\nport: ' + b });`, args: ['secrethost', '8443'] },
    { label: 'an unhandled rejection printed as a warning, with its stack', flags: ['--unhandled-rejections=warn'],
      script: `${argv} Promise.reject(new Error('connect ECONNREFUSED ' + a + ':' + b));`, args: ['10.0.0.5', '8443'] },
  ];
  // The same dumps from a child with FORCE_COLOR=1, which makes Node colour them even on a pipe (main's environment can hold it; egressProcEnv
  // drops it, the scrub holds anyway): "  hostname: \x1b[32m'secrethost'\x1b[39m," left the value after <redacted>[32m.
  const COLOUR = { ...process.env, FORCE_COLOR: '1' };
  const argv4 = 'const [a, b, c, d] = process.argv.slice(1);';
  const coloured: Dump[] = [
    { label: 'coloured (FORCE_COLOR=1): an unhandled socket error: connect ECONNREFUSED', flags: [], script: `${argv} require('net').connect(+b, a);`, args: ['127.0.0.1', P], env: COLOUR },
    { label: 'coloured: getaddrinfo ENOTFOUND', flags: [],
      script: `${argv} throw Object.assign(new Error('getaddrinfo ENOTFOUND ' + a), { errno: -3008, code: 'ENOTFOUND', syscall: 'getaddrinfo', hostname: a });`,
      args: ['secret-host.invalid'], env: COLOUR },
    { label: 'coloured: a fetch failure and its [cause]', flags: [], script: `${argv} fetch(a).catch(e => { throw e; });`, args: [`http://127.0.0.1:${P}/secret/path`], env: COLOUR },
    { label: 'coloured: an unhandled rejection with its properties', flags: [],
      script: `${argv4} Promise.reject(Object.assign(new Error('connect ECONNREFUSED ' + a + ':' + b), { code: 'ECONNREFUSED', address: a, port: +b, hostname: c, path: d }));`,
      args: ['10.0.0.5', '8443', 'secrethost', '/secret/path'], env: COLOUR },
    { label: 'coloured: an unhandled rejection printed as a warning', flags: ['--unhandled-rejections=warn'],
      script: `${argv4} Promise.reject(Object.assign(new Error('connect ECONNREFUSED ' + a + ':' + b), { hostname: c, path: d }));`,
      args: ['10.0.0.5', '8443', 'secrethost', '/secret/path'], env: COLOUR },
  ];
  const SECRETS = ['127.0.0.1', '::1', '10.0.0.5', '8443', 'secrethost', 'secret-host', 'secret.example', 'other.example', '/secret/path'];
  // A child's pid, in "(node:<pid>)", may hold 8443 or the closed port.
  const left = (all: string[]) => {
    const lines = all.map(l => l.replace(/\(node:\d+\)/g, '(node:N)'));
    return [...SECRETS.filter(v => lines.some(l => l.includes(v))), ...(lines.some(l => new RegExp(`(?<!\\d)${P}(?!\\d)`).test(l)) ? [P] : [])];
  };
  const all: string[] = [];
  let colouredRaw = '';
  for (const d of [...dumps, ...coloured]) {
    const { got, raw } = await egoDump(d);
    all.push(...got);
    if (d.env === COLOUR) colouredRaw += raw;
    check(`EGP-output-scrub: ${d.label}: no host, address, port or path reaches main's console`, got.length > 1 && left(got).length === 0, `${left(got).join()} ${JSON.stringify(got)}`);
    check(`EGP-output-scrub: ${d.label}: no terminal sequence reaches main's console`, got.every(l => !/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(l)), JSON.stringify(got.filter(l => /[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(l))));
  }
  check('EGP-output-scrub: the FORCE_COLOR=1 children did colour their dumps (so the runs above read colour codes)', /\x1b\[3\dm/.test(colouredRaw), String(colouredRaw.length));
  // The egress process itself starts without colour: FORCE_COLOR goes (any case on Windows) and NO_COLOR=1 is set; nothing else changes.
  const envOf = egressProcEnv({ PATH: '/p', FORCE_COLOR: '1' }), winEnv = egressProcEnv({ Path: 'C:\\w', Force_Color: '1', no_color: '' }, 'win32');
  check('EGP-output-scrub: egressProcEnv drops FORCE_COLOR and sets NO_COLOR=1', JSON.stringify(envOf) === JSON.stringify({ PATH: '/p', NO_COLOR: '1', UV_THREADPOOL_SIZE: String(EGRESS_THREADPOOL_SIZE) }) &&
    JSON.stringify(winEnv) === JSON.stringify({ Path: 'C:\\w', NO_COLOR: '1', UV_THREADPOOL_SIZE: String(EGRESS_THREADPOOL_SIZE) }), `${JSON.stringify(envOf)} ${JSON.stringify(winEnv)}`);
  const plainRun = await egoDump({ ...coloured[0], env: egressProcEnv(COLOUR) });
  check('EGP-output-scrub: a child started with egressProcEnv prints no colour code, also when main has FORCE_COLOR=1', plainRun.got.length > 1 && !/\x1b/.test(plainRun.raw), JSON.stringify(plainRun.raw.slice(0, 200)));
  // Node writes " {" after the last frame of an error with properties of its own; that frame keeps its location.
  check('EGP-output-scrub: the last frame before a dump\'s properties keeps its location and its " {"',
    all.filter(l => /^\[egress\]     at process\.processTicksAndRejections \(node:internal\/process\/task_queues:\d+:\d+\) \{$/.test(l)).length >= 2,
    JSON.stringify(all.filter(l => / \{$/.test(l))));
  const txt = all.join('\n');
  check('EGP-output-scrub: every forwarded line keeps its [egress] tag', all.every(l => l.startsWith('[egress] ')), JSON.stringify(all.filter(l => !l.startsWith('[egress] '))));
  check('EGP-output-scrub: the class, codes, syscalls, [errors], [cause] and Node frames stay readable',
    ['AggregateError [ECONNREFUSED]', "code: 'ECONNREFUSED'", "syscall: 'connect'", "syscall: 'queryA'", '[errors]: [', '[cause]: Error: connect ECONNREFUSED <redacted>',
      'ERR_TLS_CERT_ALTNAME_INVALID', 'at TCPConnectWrap.afterConnect [as oncomplete] (node:net:', 'connect ECONNREFUSED <redacted>', 'getaddrinfo ENOTFOUND <redacted>',
      'UnhandledPromiseRejectionWarning: Error: connect ECONNREFUSED <redacted>'].every(k => txt.includes(k)),
    JSON.stringify(['AggregateError [ECONNREFUSED]', "code: 'ECONNREFUSED'", "syscall: 'connect'", "syscall: 'queryA'", '[errors]: [', '[cause]: Error: connect ECONNREFUSED <redacted>',
      'ERR_TLS_CERT_ALTNAME_INVALID', 'at TCPConnectWrap.afterConnect [as oncomplete] (node:net:', 'connect ECONNREFUSED <redacted>', 'getaddrinfo ENOTFOUND <redacted>',
      'UnhandledPromiseRejectionWarning: Error: connect ECONNREFUSED <redacted>'].filter(k => !txt.includes(k))));
  check('EGP-output-scrub: the property lines keep their keys (and a string value its quotes)',
    ["  address: '<redacted>',", '  port: <redacted>', "  hostname: '<redacted>'", "  host: '<redacted>',", "subject: { CN: '<redacted>' }", "subjectaltname: '<redacted>'"].every(k => all.some(l => l.includes(k))),
    JSON.stringify(all.filter(l => /address|port|host|CN|subjectaltname/.test(l))));
  // Our own line (egress.ts errorTag: class, code, syscall) stays as it is: the errno rule must not take "connect" for a target.
  const own = await egoFeed(proxyErrors.map(l => l + '\n'));
  check('EGP-output-scrub: EGRESS_PROXY_ERROR lines stay intact', proxyErrors.length === 5 && JSON.stringify(own) === JSON.stringify(proxyErrors.map(l => '[egress] ' + l)), JSON.stringify(own));
  const forged = await egoFeed(['EGRESS_PROXY_ERROR Error connect ECONNREFUSED 10.0.0.5:8443\n', 'EGRESS_PROXY_ERROR Error ENOTFOUND secret.example\n']);
  check('EGP-output-scrub: a line that only starts like ours is scrubbed', forged.length === 2 && !/10\.0\.0\.5|8443|secret/.test(forged.join('\n')), JSON.stringify(forged));
  // A line over 4 KiB is cut at a space, never inside a token: a scrub reads whole tokens only. The rest of the cut line goes.
  const long = await egoFeed(['x'.repeat(4090) + ' secret.example:8443 ' + 'y'.repeat(6000), ' tail secret.example:8443\nnext line\n', 'z'.repeat(4090) + ' 10.0.0.5:8443 w\n']);
  check('EGP-output-scrub: a line over 4 KiB is cut at a space and marked, its rest is dropped, the next line stays',
    long.length === 3 && long[0] === '[egress] ' + 'x'.repeat(4090) + ' <truncated>' && long[1] === '[egress] next line' && long[2] === '[egress] ' + 'z'.repeat(4090) + ' <truncated>',
    JSON.stringify(long.map(l => l.length > 100 ? `${l.slice(0, 12)}...${l.slice(-40)} (${l.length})` : l)));
  check('EGP-output-scrub: no part of a cut target reaches main\'s console', !/secre|10\.0|8443|tail/.test(long.join('\n')), '');
  // A quoted URL with spaces that the 4 KiB cut leaves without its closing quote goes up to the cut; the line keeps its mark.
  const quotedCut = await egoFeed(['x'.repeat(4040) + " loading 'eve-cyno-plugin://a/Pilot One/secret page.html' end\n"]);
  check('EGP-output-scrub: a quoted URL with spaces cut at 4 KiB goes up to the cut, and the line keeps its <truncated>',
    quotedCut.length === 1 && quotedCut[0] === '[egress] ' + 'x'.repeat(4040) + " loading '<redacted> <truncated>", JSON.stringify(quotedCut.map(l => l.slice(-60))));
}

void main();

// ---- LAN: local addresses with the localNetwork grant, plain-http forwarding, the app's own listeners, deny reasons -------
// Addresses that are not this machine are never dialled: an injected `connect` records the literal it was given and reaches the test's
// own loopback server instead.
type Seen = { method: string; url: string; headers: string[]; body: string };
async function lanChecks() {
  const seen: Seen[] = [];
  const lastSeen = (): Seen => seen[seen.length - 1] ?? { method: '', url: '', headers: [], body: '' };
  let upstreamClosed = 0;
  const web = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.rawHeaders, body });
      if (req.url === '/slow') { res.write('FIRST'); res.on('close', () => { upstreamClosed++; }); return; }
      if (req.url === '/moved') { res.writeHead(302, { Location: 'http://elsewhere.test/' }).end(); return; }
      res.writeHead(200, [['X-Up', 'yes'], ['Set-Cookie', 'a=1'], ['Set-Cookie', 'b=2'], ['Connection', 'close, X-Hop'], ['X-Hop', '1'], ['Proxy-Authenticate', 'Basic'], ['Content-Length', '4']].flat());
      res.end('BODY');
    });
  });
  await new Promise<void>(r => web.listen(0, '127.0.0.1', r));
  const webPort = (web.address() as net.AddressInfo).port;
  const dialled: string[] = [];
  const dial = (_port: number, addr: string) => { dialled.push(addr); return net.connect(webPort, '127.0.0.1'); };
  const never = (_port: number, addr: string) => { dialled.push(addr); return new net.Socket(); }; // never connects
  const urlHost = (h: string) => (net.isIPv6(h) ? `[${h}]` : h);
  const names = (table: Record<string, string[]>) => {
    const calls: string[] = [];
    const lookup = async (h: string): Promise<LookupAddress[]> => {
      calls.push(h);
      if (!table[h]) throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
      return table[h].map(address => ({ address, family: net.isIPv6(address) ? 6 : 4 }));
    };
    return { calls, lookups: new LookupPool(lookup).forPlugin('lan') };
  };
  const connectTo = (p: number, origin: string) => viaProxy(p, `CONNECT ${hostPortOf(origin)} HTTP/1.1\r\nHost: x\r\n\r\n`);
  const get = (p: number, url: string, headers = '') => viaProxy(p, `GET ${url} HTTP/1.1\r\nHost: client-says.test\r\n${headers}\r\n`);
  const last = (p: EgressProxy) => p.events[p.events.length - 1];
  const is403 = (s: string) => s.startsWith('HTTP/1.1 403');

  // Grant off: refused before any connection, with the reason the manifest state gives.
  const LOCAL = ['192.168.1.50', '10.1.2.3', '127.0.0.1', '169.254.169.254', '::1', 'fd00::5', 'fe80::1'];
  const dnsNames = { 'nas.test': ['192.168.1.50'], 'mixed.test': ['93.184.216.34', '192.168.1.50'], 'pub.test': ['93.184.216.34'], 'empty.test': [] as string[] };
  for (const [lan, want] of [['off', 'not_granted'], ['none', 'blocked_private_address']] as [Lan, Reason][]) {
    const hosts = [...LOCAL.map(urlHost), 'nas.test', 'mixed.test'];
    const p = proxyOf('allow', hosts.map(h => hostPortOf(`https://${h}`)), { http: new Set(hosts.map(h => hostPortOf(`http://${h}`))), lan, connect: dial, lookups: names(dnsNames).lookups });
    const port = await p.start();
    dialled.length = 0;
    const bad: string[] = [];
    for (const h of hosts) {
      if (!is403(await connectTo(port, `https://${h}`)) || last(p)?.reason !== want || !last(p).target.includes('non-global address')) bad.push(`https ${h} ${last(p)?.reason}`);
      if (!is403(await get(port, `http://${h}/`)) || last(p)?.reason !== want) bad.push(`http ${h} ${last(p)?.reason}`);
      if (p.denial(`https://${h}`) !== want || p.denial(`http://${h}`) !== want) bad.push(`denial ${h}`);
    }
    check(`LAN-off: with lan=${lan} every local and every mixed answer is refused as ${want}, nothing is dialled`, bad.length === 0 && dialled.length === 0, JSON.stringify({ bad, dialled }));
    p.stop();
  }

  // Grant on: the checked literal is what gets dialled, for both schemes.
  {
    const hosts = [...LOCAL.map(urlHost), 'nas.test'];
    const p = proxyOf('allow', hosts.map(h => hostPortOf(`https://${h}`)), { http: new Set(hosts.map(h => hostPortOf(`http://${h}`))), connect: dial, lookups: names(dnsNames).lookups });
    const port = await p.start();
    const bad: string[] = [];
    for (const [i, h] of hosts.entries()) {
      const literal = LOCAL[i] ?? '192.168.1.50';
      dialled.length = 0;
      const c = await connectTo(port, `https://${h}`);
      if (!c.startsWith('HTTP/1.1 200') || dialled.join() !== literal || !last(p).allowed) bad.push(`https ${h} ${dialled} ${c.slice(0, 20)}`);
      dialled.length = 0;
      const g = await get(port, `http://${h}/`);
      if (!g.startsWith('HTTP/1.1 200') || !g.endsWith('BODY') || dialled.join() !== literal || !last(p).allowed) bad.push(`http ${h} ${dialled} ${g.slice(0, 20)}`);
    }
    check('LAN-on: every local address is reached at the literal the check saw, over CONNECT and http', bad.length === 0, JSON.stringify(bad));
    p.stop();
  }

  // Real connections: http://localhost, also when ::1 comes first and nothing listens there.
  {
    const p = proxyOf('allow', [], { http: new Set([`localhost:${webPort}`]) });
    const r = await get(await p.start(), `http://localhost:${webPort}/real`);
    check('LAN-localhost: http://localhost:<port> is reached with the grant', r.startsWith('HTTP/1.1 200') && r.endsWith('BODY'), JSON.stringify(r));
    p.stop();
    const tried: string[] = [];
    const real = (pt: number, addr: string) => { tried.push(addr); return net.connect(pt, addr); };
    const q = proxyOf('allow', [`localhost:${webPort}`], { http: new Set([`localhost:${webPort}`]), connect: real, lookups: names({ localhost: ['::1', '127.0.0.1'] }).lookups });
    const qp = await q.start();
    const h = await get(qp, `http://localhost:${webPort}/`), c = await connectTo(qp, `https://localhost:${webPort}`);
    check('LAN-order: ::1 refuses, 127.0.0.1 is tried next and answers', h.startsWith('HTTP/1.1 200') && c.startsWith('HTTP/1.1 200') && tried.join() === '::1,127.0.0.1,::1,127.0.0.1', `${tried} ${h.slice(0, 20)}`);
    q.stop();
  }

  // One lookup per request; a resolver that would answer differently the second time is never asked again.
  for (const scheme of ['https', 'http'] as const) {
    let calls = 0;
    const lookups = new LookupPool(async () => [{ address: ++calls === 1 ? '192.168.1.5' : '127.0.0.1', family: 4 }]).forPlugin('x');
    const p = proxyOf('allow', ['flip.test:443'], { http: new Set(['flip.test:80']), connect: dial, lookups });
    const port = await p.start();
    dialled.length = 0;
    if (scheme === 'https') await connectTo(port, 'https://flip.test'); else await get(port, 'http://flip.test/');
    check(`LAN-one-lookup: ${scheme} asks the resolver once and dials that answer`, calls === 1 && dialled.join() === '192.168.1.5', `calls=${calls} ${dialled}`);
    p.stop();
  }

  // The app's own listeners stay blocked with the grant on.
  {
    const reserved = new ReservedPorts();
    reserved.setFixed([CALLBACK_PORT]);
    const table = { localhost: ['::1', '127.0.0.1'], 'points-here.test': ['127.0.0.1'], 'half-here.test': ['192.168.1.5', '127.0.0.1'], 'my-lan-name.test': ['192.168.1.9'] };
    const interfaces = () => ['127.0.0.1', '::1', '192.168.1.9', 'fe80::9%eth0', '2a00:1450::9'];
    const httpSet = new Set<string>(), httpsSet = new Set<string>();
    const mk = (o: Partial<EgressProxyOptions> = {}) => new EgressProxy({ mode: 'allow', https: httpsSet, http: httpSet, lan: 'granted', reserved, connect: dial, interfaces, lookups: names(table).lookups, ...o });
    const a = mk(), b = mk();
    const ap = await a.start(), bp = await b.start();
    const real = Object.values(os.networkInterfaces()).flat().find(i => i && !i.internal && i.family === 'IPv4')?.address;
    const here = ['127.0.0.1', '127.0.0.2', '0.0.0.0', '::1', '::', '::ffff:127.0.0.1', '::127.0.0.1', '64:ff9b::127.0.0.1', '2002:7f00:1::', '::ffff:192.168.1.9', '192.168.1.9', 'fe80::9', '2a00:1450::9', ...Object.keys(table)];
    const bad: string[] = [];
    dialled.length = 0;
    for (const pt of [ap, bp, CALLBACK_PORT]) for (const h of here) {
      const hs = `https://${urlHost(h)}:${pt}`, ht = `http://${urlHost(h)}:${pt}`;
      httpsSet.add(hostPortOf(hs)); httpSet.add(hostPortOf(ht));
      if (!is403(await connectTo(ap, hs)) || last(a).reason !== 'app_listener') bad.push(`${hs} ${last(a).reason}`);
      if (!is403(await get(ap, ht + '/')) || last(a).reason !== 'app_listener') bad.push(`${ht} ${last(a).reason}`);
    }
    check('LAN-own: this proxy, another plugin\'s proxy and the sign-in callback are refused through every spelling of this computer', bad.length === 0 && dialled.length === 0, JSON.stringify({ bad, dialled }));
    if (real) {
      const c = mk({ interfaces: undefined }), cp = await c.start();
      httpsSet.add(`${real}:${CALLBACK_PORT}`);
      const r = await connectTo(cp, `https://${real}:${CALLBACK_PORT}`);
      check('LAN-own: an address of a real interface of this machine is recognised', is403(r) && last(c).reason === 'app_listener' && dialled.length === 0, String(last(c).reason));
      c.stop();
    } else console.log('SKIP LAN-own: an address of a real interface of this machine is recognised: this machine has no external IPv4 interface');
    httpsSet.add(`192.168.77.77:${CALLBACK_PORT}`); httpSet.add(`192.168.77.77:${bp}`);
    const other1 = await connectTo(ap, `https://192.168.77.77:${CALLBACK_PORT}`), other2 = await get(ap, `http://192.168.77.77:${bp}/`);
    check('LAN-own: the same port on another machine is allowed', other1.startsWith('HTTP/1.1 200') && other2.startsWith('HTTP/1.1 200') && dialled.join() === '192.168.77.77,192.168.77.77', `${dialled}`);
    b.stop();
    const closing = reserved.has(bp);
    check('LAN-own: a stopped proxy\'s port is given back once its server closed, the others stay', closing && await until(() => !reserved.has(bp)) && reserved.has(ap) && reserved.has(CALLBACK_PORT));
    a.stop();
    // The port becomes one of ours between two attempts: the second address is checked again.
    const late = new ReservedPorts();
    const l = new EgressProxy({ mode: 'allow', https: new Set(['localhost:4100']), http: new Set(), lan: 'granted', reserved: late, lookups: names(table).lookups, interfaces,
      connect: (_p, addr) => { dialled.push(addr); late.setFixed([4100]); const s = new net.Socket(); setImmediate(() => s.destroy()); return s; } });
    dialled.length = 0;
    const lr = await connectTo(await l.start(), 'https://localhost:4100');
    check('LAN-own: the check runs again before each attempt', is403(lr) && last(l).reason === 'app_listener' && dialled.join() === '::1', `${dialled} ${last(l)?.reason}`);
    l.stop();
    // Two owners of one port number (a new proxy got the port the old one is still closing): the first release does not free it.
    const two = new ReservedPorts(), o1 = {}, o2 = {};
    two.hold(o1, 5000); two.hold(o2, 5000); two.release(o1);
    const still = two.has(5000); two.release(o2);
    check('LAN-own: a port two proxies held stays reserved until both released it', still && !two.has(5000));
  }

  // Scheme and public addresses.
  {
    const n = names(dnsNames);
    const p = proxyOf('allow', ['mixed.test:443', 'onlys.test:443', 'pub.test:443', 'empty.test:443', 'gone.test:443'],
      { http: new Set(['mixed.test:80', 'pub.test:80', 'onlyh.test:443', 'nas.test:80', '93.184.216.34:80']), connect: dial, lookups: n.lookups });
    const port = await p.start();
    dialled.length = 0;
    for (const h of ['pub.test', 'mixed.test', '93.184.216.34']) {
      const r = await get(port, `http://${h}/`);
      check(`LAN-http: ${h} (a public answer) is refused as public_http`, is403(r) && last(p).reason === 'public_http' && dialled.length === 0, `${last(p).reason} ${dialled}`);
    }
    const m = await connectTo(port, 'https://mixed.test');
    check('LAN-mixed: a mixed answer is allowed for https with the grant', m.startsWith('HTTP/1.1 200') && dialled.join() === '93.184.216.34', `${dialled}`);
    const before = n.calls.length;
    const c = await connectTo(port, 'https://onlyh.test'), cr = last(p).reason;
    const f = await get(port, 'http://onlys.test:443/'), fr = last(p).reason;
    const o = await get(port, '/relative'), or = last(p).reason;
    const w = await get(port, 'https://onlys.test/'), wr = last(p).reason;
    check('LAN-scheme: CONNECT to an http entry, http to an https entry, a relative and an https absolute URI are not_declared, unresolved',
      [c, f, o, w].every(is403) && [cr, fr, or, wr].every(r => r === 'not_declared') && n.calls.length === before, JSON.stringify([cr, fr, or, wr]));
    const g = await get(port, 'http://nas.test/x?y=1');
    check('LAN-http: http://host matches the entry for port 80', g.startsWith('HTTP/1.1 200') && lastSeen().url === '/x?y=1', JSON.stringify(g));
    for (const h of ['empty.test', 'gone.test']) {
      const r = await connectTo(port, `https://${h}`);
      check(`LAN-reason: ${h} without an address is unresolvable`, is403(r) && last(p).reason === 'unresolvable' && p.denial(`https://${h}`) === 'unresolvable', String(last(p).reason));
    }
    // Two requests on one client socket: the second is judged by itself.
    dialled.length = 0;
    const two = await viaProxy(port, 'GET http://nas.test/1 HTTP/1.1\r\nHost: nas.test\r\n\r\nGET http://pub.test/2 HTTP/1.1\r\nHost: nas.test\r\n\r\n');
    check('LAN-reuse: the second request on a reused socket is judged by itself', two.startsWith('HTTP/1.1 200') && two.includes('HTTP/1.1 403') && dialled.join() === '192.168.1.50'
      && p.events.find(e => e.target === 'http://pub.test/2')?.reason === 'public_http', JSON.stringify([two, dialled, p.events.slice(-2)])); // judged side by side: either event can come first
    p.stop();
  }

  // What the forward path passes on.
  {
    const p = proxyOf('allow', [], { http: new Set(['nas.test:80', 'down.test:80']), lookups: names({ 'nas.test': ['192.168.1.50'], 'down.test': ['192.168.1.51', '192.168.1.52'] }).lookups,
      connect: (pt, addr) => { if (addr === '192.168.1.50') return dial(pt, addr); dialled.push(addr); const s = new net.Socket(); setImmediate(() => s.destroy()); return s; } });
    const port = await p.start();
    const r = await get(port, 'http://nas.test/h', 'X-Keep: 1\r\nProxy-Authorization: Basic x\r\nProxy-Connection: keep-alive\r\nConnection: keep-alive, X-Drop, Upgrade\r\nX-Drop: 1\r\nUpgrade: websocket\r\nTE: trailers\r\n');
    const hs = lastSeen().headers, keys = hs.filter((_, i) => i % 2 === 0).map(k => k.toLowerCase()).sort();
    check('LAN-headers: Host comes from the URL; hop-by-hop, Proxy-* and Upgrade are not sent upstream',
      JSON.stringify(keys) === JSON.stringify(['connection', 'host', 'x-keep']) && hs[hs.findIndex(k => k.toLowerCase() === 'host') + 1] === 'nas.test' && hs[hs.findIndex(k => k.toLowerCase() === 'connection') + 1] === 'close', JSON.stringify(hs));
    check('LAN-headers: the answer keeps its headers (both cookies) without hop-by-hop and Proxy-* ones',
      /x-up: yes/i.test(r) && /set-cookie: a=1/i.test(r) && /set-cookie: b=2/i.test(r) && !/x-hop|proxy-authenticate|connection: close/i.test(r) && r.endsWith('BODY'), JSON.stringify(r));
    await get(port, 'http://nas.test/u', 'Upgrade: h2c\r\nKeep-Alive: 5\r\n');
    check('LAN-headers: hop-by-hop headers that Connection does not name are dropped too', lastSeen().url === '/u' && !lastSeen().headers.some(k => /^(upgrade|keep-alive)$/i.test(k)), JSON.stringify(lastSeen().headers));
    await viaProxy(port, 'POST http://nas.test/p HTTP/1.1\r\nHost: x\r\nContent-Length: 5\r\n\r\nhello');
    const s1 = lastSeen();
    await viaProxy(port, 'POST http://nas.test/p HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nworld\r\n0\r\n\r\n');
    const s2 = lastSeen();
    check('LAN-body: a request body arrives, sized or chunked', s1.method === 'POST' && s1.body === 'hello' && s2.body === 'world', JSON.stringify([s1, s2]));
    await viaProxy(port, 'GET http://nas.test/framed HTTP/1.1\r\nHost: x\r\nConnection: Content-Length\r\nContent-Length: 28\r\n\r\nGET /inner HTTP/1.1\r\nHost: y');
    const s3 = lastSeen();
    check('LAN-body: Connection cannot name the length away and turn the body into a second request', s3.url === '/framed' && s3.body === 'GET /inner HTTP/1.1\r\nHost: y', JSON.stringify(s3));
    const mv = await get(port, 'http://nas.test/moved');
    check('LAN-redirect: a redirect goes back to the page, the proxy does not follow it', mv.startsWith('HTTP/1.1 302') && /location: http:\/\/elsewhere\.test\//i.test(mv) && lastSeen().url === '/moved', JSON.stringify(mv));
    dialled.length = 0;
    const dn = await get(port, 'http://down.test/');
    check('LAN-502: no address connects, each was tried once', dn.startsWith('HTTP/1.1 502') && dialled.join() === '192.168.1.51,192.168.1.52' && p.pendingConnects() === 0, `${dn.slice(0, 20)} ${dialled}`);
    p.stop();
  }

  // stop() ends what is running and what is still resolving; an aborting client ends its upstream.
  {
    const p = proxyOf('allow', [], { http: new Set(['nas.test:80']), connect: dial, lookups: names(dnsNames).lookups });
    const port = await p.start();
    const open = () => new Promise<{ s: net.Socket; closed: () => boolean; got: () => string }>(r => {
      let got = '', closed = false;
      const s = net.connect(port, '127.0.0.1', () => s.write('GET http://nas.test/slow HTTP/1.1\r\nHost: x\r\n\r\n'));
      s.on('data', d => { got += d; if (got.includes('FIRST')) r({ s, closed: () => closed, got: () => got }); });
      s.on('error', () => {}); s.on('close', () => { closed = true; });
      setTimeout(() => r({ s, closed: () => closed, got: () => got }), 1500);
    });
    const c1 = await open();
    c1.s.destroy();
    check('LAN-abort: a client that goes away ends its upstream request', await until(() => upstreamClosed === 1), `closed=${upstreamClosed}`);
    const c2 = await open();
    p.stop();
    check('LAN-stop: stop() ends a forward response in progress, on both sides', c2.got().includes('FIRST') && await until(() => c2.closed() && upstreamClosed === 2), `client=${c2.closed()} upstream=${upstreamClosed}`);
    const dns = fakeDns(), pool = new LookupPool(dns.lookup);
    const q = proxyOf('allow', ['late.test:443'], { http: new Set(['late.test:80']), connect: dial, lookups: pool.forPlugin('q') });
    const qp = await q.start();
    dialled.length = 0;
    const waits = [connectTo(qp, 'https://late.test'), get(qp, 'http://late.test/')];
    const held = await until(() => q.pendingConnects() === 2 && dns.held('late').length === 1);
    q.stop();
    dns.held('late')[0]?.settle('192.168.1.50');
    await Promise.all(waits);
    check('LAN-stop: a lookup that ends after stop() connects nowhere', held && dialled.length === 0 && q.pendingConnects() === 0, `held=${held} ${dialled} pending=${q.pendingConnects()}`);
  }

  // A client that leaves while the upstream still connects takes that connection with it; without the grant only the first address is tried.
  {
    const ups: net.Socket[] = [];
    const p = proxyOf('allow', ['192.168.1.50:443'], { connect: () => { const s = new net.Socket(); ups.push(s); return s; } });
    const s = net.connect(await p.start(), '127.0.0.1', () => s.write('CONNECT 192.168.1.50:443 HTTP/1.1\r\nHost: x\r\n\r\n'));
    s.on('error', () => {});
    const began = await until(() => ups.length === 1);
    s.destroy();
    check('LAN-abort: a client that goes away during the handshake ends the upstream attempt', began && await until(() => ups[0].destroyed), `began=${began}`);
    p.stop();
    const q = proxyOf('allow', ['two.test:443'], { lan: 'none', lookups: names({ 'two.test': ['93.184.216.34', '93.184.216.35'] }).lookups,
      connect: (_p, addr) => { dialled.push(addr); const u = new net.Socket(); setImmediate(() => u.destroy()); return u; } });
    dialled.length = 0;
    await connectTo(await q.start(), 'https://two.test');
    check('LAN-order: without the grant only the first address is tried, as before', dialled.join() === '93.184.216.34', dialled.join());
    q.stop();
  }

  // An address that never answers does not hold the request for the idle time when another one is left to try.
  {
    const table = { 'two.test': ['192.168.1.66', '192.168.1.50'], 'dead.test': ['192.168.1.66', '192.168.1.67'], 'one.test': ['192.168.1.66'] };
    const hosts = Object.keys(table);
    const mk = (o: Partial<EgressProxyOptions> = {}) => {
      const ups: net.Socket[] = [];
      const p = proxyOf('allow', hosts.map(h => `${h}:443`), { http: new Set(hosts.map(h => `${h}:80`)), lookups: names(table).lookups,
        connect: (pt, addr) => { const u = addr === '192.168.1.50' ? dial(pt, addr) : never(pt, addr); ups.push(u); return u; }, ...o });
      return { p, ups };
    };
    const { p, ups } = mk({ connectAttemptMs: 100 });
    const port = await p.start();
    for (const scheme of ['https', 'http'] as const) {
      dialled.length = 0; ups.length = 0;
      const r = scheme === 'https' ? await connectTo(port, 'https://two.test') : await get(port, 'http://two.test/');
      check(`LAN-attempt: ${scheme}: the first address never connects, the second answers within the limit`, r.startsWith('HTTP/1.1 200') && dialled.join() === '192.168.1.66,192.168.1.50' && ups[0].destroyed, `${dialled} ${r.slice(0, 20)}`);
    }
    // Once connected the attempt limit is gone: an idle tunnel outlives it, also one opened at an address that was not the last.
    const idleTable = { 'idle.test': ['192.168.1.50', '192.168.1.66'] };
    const idleUps: net.Socket[] = [];
    const q = proxyOf('allow', ['idle.test:443'], { connectAttemptMs: 100, lookups: names(idleTable).lookups, connect: (pt, addr) => { const u = dial(pt, addr); idleUps.push(u); return u; } });
    const t = await ask(await q.start(), 'idle.test:443');
    await sleep(300);
    check('LAN-attempt: an open tunnel gets the idle time, not the attempt limit', t.got.startsWith('HTTP/1.1 200') && idleUps.length === 1 && !idleUps[0].destroyed && idleUps[0].timeout === TUNNEL_IDLE_MS && idleUps[0].listenerCount('timeout') === 1,
      `ups=${idleUps.length} destroyed=${idleUps[0]?.destroyed} timeout=${idleUps[0]?.timeout}`);
    t.s.destroy(); q.stop(); p.stop();
    // The limits themselves, as the product sets them.
    const d = mk(), dp = await d.p.start();
    const socks = ['one.test', 'dead.test'].map(h => { const s = net.connect(dp, '127.0.0.1', () => s.write(`CONNECT ${h}:443 HTTP/1.1\r\nHost: x\r\n\r\n`)); s.on('error', () => {}); return s; });
    await until(() => d.ups.length === 2);
    const limits = d.ups.map(u => u.timeout).sort((x, y) => (x ?? 0) - (y ?? 0));
    check('LAN-attempt: 3 s for an address with another one after it, a single address keeps the 120 s idle time', CONNECT_ATTEMPT_MS === 3000 && TUNNEL_IDLE_MS === 120_000 && limits.join() === '3000,120000', limits.join());
    d.ups.find(u => u.timeout === 3000)?.destroy();
    check('LAN-attempt: the last address keeps the 120 s idle time', await until(() => d.ups.length === 3) && d.ups[2].timeout === 120_000, String(d.ups[2]?.timeout));
    socks.forEach(s => s.destroy()); d.p.stop();
    const { p: ng, ups: ngUps } = mk({ lan: 'none', lookups: names({ 'two.test': ['93.184.216.34', '93.184.216.35'] }).lookups });
    const ns = net.connect(await ng.start(), '127.0.0.1', () => ns.write('CONNECT two.test:443 HTTP/1.1\r\nHost: x\r\n\r\n')); ns.on('error', () => {});
    check('LAN-attempt: without the grant the one address that is tried keeps the 120 s idle time', await until(() => ngUps.length === 1) && ngUps[0].timeout === 120_000, String(ngUps[0]?.timeout));
    ns.destroy(); ng.stop();
  }

  // Answers that are no address, and Teredo.
  {
    const table = { 'junk.test': ['not-an-address'], 'half.test': ['192.168.1.50', 'not-an-address'], 'teredo.test': ['2001::1'], 'teredo2.test': ['2001:0:4136:e378:8000:63bf:3fff:fdd2'], 'near.test': ['192.168.1.50', '2001::1'] };
    for (const lan of ['granted', 'off', 'none'] as Lan[]) {
      const p = proxyOf('allow', ['junk.test:443', 'half.test:443'], { http: new Set(['junk.test:80', 'half.test:80']), lan, connect: dial, lookups: names(table).lookups });
      const port = await p.start(), bad: string[] = [];
      dialled.length = 0;
      for (const h of ['junk.test', 'half.test']) {
        if (!is403(await connectTo(port, `https://${h}`)) || last(p).reason !== 'unresolvable') bad.push(`https ${h} ${last(p).reason}`);
        if (!is403(await get(port, `http://${h}/`)) || last(p).reason !== 'unresolvable') bad.push(`http ${h} ${last(p).reason}`);
      }
      check(`LAN-reason: lan=${lan}: an answer with anything that is no address is unresolvable`, bad.length === 0 && dialled.length === 0, JSON.stringify({ bad, dialled }));
      p.stop();
    }
    const hosts = ['teredo.test', 'teredo2.test', 'near.test', '[2001::1]'];
    const p = proxyOf('allow', ['teredo.test:443'], { http: new Set(hosts.map(h => `${h}:80`)), connect: dial, lookups: names(table).lookups });
    const port = await p.start(), bad: string[] = [];
    dialled.length = 0;
    for (const h of hosts) if (!is403(await get(port, `http://${h}/`)) || last(p).reason !== 'public_http') bad.push(`${h} ${last(p).reason}`);
    check('LAN-http: a Teredo address (it ends at a public one) is refused as public_http', bad.length === 0 && dialled.length === 0, JSON.stringify({ bad, dialled }));
    p.stop();
  }

  // Both kinds share one set of limits.
  {
    const p = proxyOf('allow', ['192.168.1.50:443'], { http: new Set(['192.168.1.50:80']), connect: never });
    const port = await p.start();
    const socks = Array.from({ length: MAX_PENDING }, (_, i) => { const s = net.connect(port, '127.0.0.1', () => s.write(i % 2 ? 'GET http://192.168.1.50/ HTTP/1.1\r\nHost: x\r\n\r\n' : 'CONNECT 192.168.1.50:443 HTTP/1.1\r\nHost: x\r\n\r\n')); s.on('error', () => {}); return s; });
    const full = await until(() => p.pendingConnects() === MAX_PENDING);
    const over = await get(port, 'http://192.168.1.50/');
    check('LAN-busy: http and CONNECT share the pending limit; the next one is refused as busy', full && is403(over) && last(p).reason === 'busy' && p.denial('http://192.168.1.50') === 'busy', String(last(p)?.reason));
    socks.forEach(s => s.destroy());
    check('LAN-busy: closed clients give their slots back', await until(() => p.pendingConnects() === 0), String(p.pendingConnects()));
    p.stop();
  }

  // The last reason per granted origin.
  {
    let addr: string[] = ['93.184.216.34'];
    const p = proxyOf('allow', ['nas.test:443'], { http: new Set(['nas.test:80']), connect: dial, lookups: new LookupPool(async () => addr.map(address => ({ address, family: 4 }))).forPlugin('d') });
    const port = await p.start();
    const none = p.denial('http://nas.test');
    await get(port, 'http://nas.test/');
    const denied = p.denial('http://nas.test'), sibling = p.denial('https://nas.test');
    addr = ['192.168.1.50'];
    await get(port, 'http://nas.test/');
    const cleared = p.denial('http://nas.test');
    check('LAN-denial: null before, the reason after a refusal, null again after an allowed request; per scheme', none === null && denied === 'public_http' && sibling === null && cleared === null, JSON.stringify([none, denied, sibling, cleared]));
    for (let i = 0; i < 5; i++) await connectTo(port, `https://made-up-${i}.test`);
    const kept = (p as unknown as { denials?: Map<string, Reason> }).denials?.size;
    check('LAN-denial: an origin that was not granted answers not_declared and is not stored', p.denial('https://made-up-1.test') === 'not_declared' && kept === 0, `kept=${kept}`);
    p.stop();
  }
  web.close();
}

// LAN through EgressHost: the start message, reserved ports, networkDenial, and the real egress process without its loopback switch.
async function lanHostChecks(ot: number, otherHits: () => number) {
  const fakes: FakeChild[] = [];
  const ft = fakeTimers();
  const eh = new EgressHost(() => { const f = new FakeChild(); fakes.push(f); return f; }, ft.t);
  eh.reserve([4711, 9222]);
  const up1 = async (id: string, lan?: Lan) => {
    const p = eh.proxyFor(id, 'allow', ['http://nas.test'], lan), s = p.start(), f = fakes[fakes.length - 1];
    const m = [...f.sent].reverse().find(x => x.op === 'start');
    f.emit('message', { op: 'started', id, n: m?.n, port: 1000 });
    await s;
    return { p, f, n: m?.n as number, m };
  };
  const a = await up1('a', 'off');
  check('LAN-host: the reserved ports go out before the first start, the start carries lan', JSON.stringify(a.f.sent.slice(0, 1)) === JSON.stringify([{ op: 'reserve', ports: [4711, 9222] }]) && a.f.sent[1]?.op === 'start' && a.m?.lan === 'off', JSON.stringify(a.f.sent));
  eh.reserve([4712]);
  check('LAN-host: a later reserve goes to the running process', JSON.stringify(a.f.sent[a.f.sent.length - 1]) === JSON.stringify({ op: 'reserve', ports: [4712] }));
  const asks = () => a.f.sent.filter(m => m.op === 'ask');
  const q1 = eh.networkDenial('a', 'http://nas.test');
  const m1 = asks()[0];
  a.f.emit('message', { op: 'reply', id: 'a', n: a.n, q: m1?.q, reason: 'app_listener' });
  check('LAN-ask: networkDenial returns the process\'s reason', await q1 === 'app_listener' && m1?.origin === 'http://nas.test' && m1.n === a.n, JSON.stringify(m1));
  const q2 = eh.networkDenial('a', 'http://nas.test');
  a.f.emit('message', { op: 'reply', id: 'a', n: a.n, q: asks()[1]?.q, reason: 'http://secret.test' });
  check('LAN-ask: a reason that is not on the list is null', await q2 === null);
  const q3 = eh.networkDenial('a', 'http://nas.test');
  const t3 = ft.pending().find(p => p.ms === 1000);
  ft.fire(t3);
  check('LAN-ask: no reply within 1 s is null', t3 !== undefined && await q3 === null);
  const sentBefore = asks().length;
  check('LAN-ask: a plugin without a running proxy is null, nothing is sent', await eh.networkDenial('nobody', 'http://nas.test') === null && asks().length === sentBefore);
  const flood = Array.from({ length: 200 }, () => eh.networkDenial('a', 'http://nas.test'));
  check('LAN-ask: open questions are bounded', asks().length - sentBefore <= 32, String(asks().length - sentBefore));
  const lines: string[] = [], log = console.log;
  a.f.emit('message', { op: 'event', id: 'a', n: a.n, ev: { kind: 'http', target: 'http://secret.test/', allowed: false, reason: 'not_granted' } });
  a.f.emit('message', { op: 'event', id: 'a', n: a.n, ev: { kind: 'http', target: 'http://secret.test/', allowed: false, reason: 'not_granted' } });
  a.f.emit('message', { op: 'event', id: 'a', n: a.n, ev: { kind: 'http', target: 'http://secret.test/', allowed: false, reason: 'http://secret.test' } });
  a.f.emit('message', { op: 'event', id: 'a', n: a.n, ev: { kind: 'connect', target: 'x', allowed: false, reason: 'busy' } });
  check('LAN-events: main keeps a listed reason and drops any other', JSON.stringify(a.p.events.map(e => e.reason)) === JSON.stringify(['not_granted', 'not_granted', undefined, 'busy']), JSON.stringify(a.p.events));
  console.log = (...x: unknown[]) => { lines.push(x.map(String).join(' ')); };
  try { a.p.stop(); a.p.stop(); } finally { console.log = log; }
  check('LAN-log: one line with the counts per reason when the proxy stops, no host', JSON.stringify(lines) === JSON.stringify(['EGRESS_DENIED a not_granted=2 busy=1']), JSON.stringify(lines));
  check('LAN-ask: open questions end as null when the proxy stops', (await Promise.race([Promise.all(flood), sleep(1000).then(() => ['hung'])])).every(r => r === null));
  const b = await up1('b');
  const q4 = eh.networkDenial('b', 'http://nas.test');
  b.f.emit('exit', 1);
  check('LAN-ask: an exit of the process ends open questions as null', await Promise.race([q4, sleep(1000).then(() => 'hung')]) === null);
  ft.fire(ft.pending().find(p => p.ms === RESTART_MS[0]));
  check('LAN-host: the restarted process gets the reserved ports first', fakes.length === 2 && JSON.stringify(fakes[1].sent) === JSON.stringify([{ op: 'reserve', ports: [4712] }]), JSON.stringify(fakes[1]?.sent));
  eh.stopAll();

  // The real process, without --test-loopback: the product's rules. HTTP_PROXY names a server that must see nothing.
  const web = http.createServer((_q, r) => r.end('BODY'));
  await new Promise<void>(r => web.listen(0, '127.0.0.1', r));
  const wp = (web.address() as net.AddressInfo).port;
  const via = `http://127.0.0.1:${ot}`, hitsBefore = otherHits();
  const lh = new EgressHost(forkSpawn(['--test-dns'], { HTTP_PROXY: via, http_proxy: via, HTTPS_PROXY: via, NO_PROXY: '', no_proxy: '', NODE_USE_ENV_PROXY: '1' }));
  lh.reserve([4713]);
  const url = `http://web.loop.invalid:${wp}`;
  const run = async (id: string, allow: string[], lan?: Lan) => { const p = lh.proxyFor(id, 'allow', allow, lan); return { p, port: await p.start().catch(() => 0) }; };
  const get = (port: number, u: string) => viaProxy(port, `GET ${u}/ HTTP/1.1\r\nHost: x\r\n\r\n`);
  const on = await run('on', [url, 'http://127.0.0.1:4713', `http://127.0.0.1:${CALLBACK_PORT}`], 'granted');
  const r1 = await get(on.port, url);
  check('LAN-proc: with the grant the egress process reaches a loopback web server directly, never through HTTP_PROXY', r1.startsWith('HTTP/1.1 200') && r1.endsWith('BODY') && otherHits() === hitsBefore, `${JSON.stringify(r1)} hits=${otherHits() - hitsBefore}`);
  check('LAN-proc: networkDenial is null after an allowed request', await lh.networkDenial('on', url) === null);
  await get(on.port, 'http://127.0.0.1:4713'); await get(on.port, `http://127.0.0.1:${CALLBACK_PORT}`);
  check('LAN-proc: a port main reserved and the sign-in callback are app_listener', await lh.networkDenial('on', 'http://127.0.0.1:4713') === 'app_listener' && await lh.networkDenial('on', `http://127.0.0.1:${CALLBACK_PORT}`) === 'app_listener');
  const spy = await run('spy', [`http://127.0.0.1:${on.port}`, `https://127.0.0.1:${on.port}`], 'granted');
  await get(spy.port, `http://127.0.0.1:${on.port}`);
  const sc = await viaProxy(spy.port, `CONNECT 127.0.0.1:${on.port} HTTP/1.1\r\nHost: x\r\n\r\n`);
  check('LAN-proc: one plugin cannot reach another plugin\'s proxy', sc.startsWith('HTTP/1.1 403') && await lh.networkDenial('spy', `http://127.0.0.1:${on.port}`) === 'app_listener' && await lh.networkDenial('spy', `https://127.0.0.1:${on.port}`) === 'app_listener');
  for (const [lan, want] of [['off', 'not_granted'], ['none', 'blocked_private_address'], [undefined, 'blocked_private_address']] as [Lan | undefined, Reason][]) {
    const p = await run(`p-${lan}`, [url], lan);
    const r = await get(p.port, url);
    check(`LAN-proc: lan=${lan} is refused as ${want}`, r.startsWith('HTTP/1.1 403') && await lh.networkDenial(`p-${lan}`, url) === want, JSON.stringify(r));
  }
  check('LAN-proc: a start with any other lan value fails', await rejects(lh.proxyFor('bad', 'allow', [url], 'yes' as Lan).start()));
  check('LAN-proc: a start with an origin that is neither http nor https fails', await rejects(lh.proxyFor('bad2', 'allow', ['ftp://nas.test']).start()));
  lh.stopAll();

  // An upstream's reason phrase never ends the process every plugin shares.
  const phrases: Record<string, string> = { '/x01': 'O\x01K', '/x7f': 'O\x7fK', '/own': 'Fine by me' };
  const raw = net.createServer(s => { s.on('error', () => {}); s.once('data', d => { s.end(`HTTP/1.1 200 ${phrases[d.toString().split(' ')[1]]}\r\nContent-Length: 2\r\nConnection: close\r\n\r\nhi`, 'latin1'); }); });
  await new Promise<void>(r => raw.listen(0, '127.0.0.1', r));
  const ph = new EgressHost(forkSpawn()), rawUrl = `http://127.0.0.1:${(raw.address() as net.AddressInfo).port}`;
  const evil = ph.proxyFor('evil', 'allow', [rawUrl], 'granted'), calm = ph.proxyFor('calm', 'allow', [rawUrl], 'granted');
  const ep = await evil.start(), cp = await calm.start(), kid = kids[kids.length - 1];
  const ask1 = (port: number, u: string) => viaProxy(port, `GET ${rawUrl}${u} HTTP/1.1\r\nHost: x\r\n\r\n`);
  for (const u of ['/x01', '/x7f']) {
    const r = await ask1(ep, u), after = await ask1(cp, '/own');
    check(`LAN-phrase: a control character in the reason phrase (${u}) gives 502, the process and another plugin's proxy go on`,
      r.startsWith('HTTP/1.1 502 Bad Gateway\r\n') && after.startsWith('HTTP/1.1 200 ') && kid.exitCode === null && kid.signalCode === null, JSON.stringify([r, after, kid.exitCode]));
  }
  const own = await ask1(cp, '/own');
  check('LAN-phrase: the client gets the standard phrase, not the upstream\'s', own.startsWith('HTTP/1.1 200 OK\r\n') && own.endsWith('hi'), JSON.stringify(own));
  ph.stopAll(); raw.close();
  const br = new EgressHost(forkSpawn([]));
  br.reserve([70000]);
  check('LAN-proc: a reserved port list the process cannot read stops every start (fail closed)', await rejects(br.proxyFor('x', 'allow', []).start()));
  br.stopAll();
  web.close();
}

// Every file that opens a listener. A new one must be judged (is it one of the app's own services a plugin could reach?) and, if it runs in
// the product, its port reserved in the egress process (ReservedPorts) before it is added here.
const LISTENS = /\.listen\(|createServer\(|net\.Listen|ListenAndServe|ListenConfig|\.Listen\(|inspector\.open\(|new WebSocketServer\(\{[^}]*\bport\b/;
function listenerList() {
  const root = path.join(__dirname, '..', '..');
  const known = [
    'cynod/internal/vault/callback.go', // reserved: CALLBACK_PORT
    'host/src/egress.ts',               // reserved: every proxy's own port
    // Test builds and node self-tests only: not in the product, not reserved.
    'host/src/fakeai.ts', 'host/src/testmode-aichat.ts', 'host/src/testmode-egress-lan.ts', 'host/src/testmode-type-icons.ts', 'host/src/testmode-ui.ts', 'host/src/testmode-wasmcsp.ts', 'host/src/testmodes.ts',
  ];
  const missed = ['srv.listen(0)', 'http.createServer(', 'net.Listen("tcp", a)', 'http.ListenAndServe(a, nil)', 'lc.Listen(ctx, "tcp", a)', 'var lc ListenConfig', 'inspector.open(9229)', 'new WebSocketServer({ port: 1 })', 'new WebSocketServer({ host: "x", port })', 'new WebSocketServer({\n  port: 1,\n})']
    .filter(t => !LISTENS.test(t));
  check('LAN-listeners: the search knows every way to open a listener', missed.length === 0, JSON.stringify(missed));
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const f = `${dir}/${e.name}`;
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(f); continue; }
      const code = /\.[cm]?[jt]s$/.test(e.name) && !/^selftest-/.test(e.name), go = e.name.endsWith('.go') && !e.name.endsWith('_test.go');
      if ((code || go) && LISTENS.test(fs.readFileSync(path.join(root, f), 'utf8'))) found.push(f);
    }
  };
  walk('host/src'); walk('cynod');
  const unknown = found.filter(f => !known.includes(f)), gone = known.filter(f => !found.includes(f));
  check('LAN-listeners: every file that opens a listener is on the known list', unknown.length === 0 && gone.length === 0, JSON.stringify({ unknown, gone }));
}

// ---- EGC: the session proxy check of plugins.ts configureEgress (confirmProxy) -----------------------------------------------------
// session.setProxy resolves before the network service's resolver has the new config: under load the first resolveProxy still answers
// the old one (appimage-egress flaked 5/18). The check asks again while the answer is stale and never accepts anything but `want`.
async function egcChecks() {
  const WANT = 'PROXY 127.0.0.1:5';
  // A scripted resolveProxy (the last answer repeats) on a fake clock that only the injected sleep advances.
  const fake = (answers: (string | Error)[], previous?: string) => {
    let t = 0, calls = 0;
    const sleeps: number[] = [];
    const run = confirmProxy(async () => {
      if (calls >= 200) throw new Error('runaway: asked 200 times'); // a loop that never sleeps would spin here forever
      const a = answers[Math.min(calls++, answers.length - 1)];
      if (a instanceof Error) throw a;
      return a;
    }, WANT, async ms => { sleeps.push(ms); t += ms; }, { what: 'session', previous, now: () => t });
    const outcome = run.then(() => 'ok', (e: unknown) => `err:${e instanceof Error ? e.message : String(e)}`);
    return outcome.then(o => ({ o, calls, sleeps, t }));
  };
  const msg = (got: string) => `err:session proxy is "${got}", expected "${WANT}"`;
  check('EGC-bounds: poll every 25 ms for up to 2 s', CONFIRM_PROXY_POLL_MS === 25 && CONFIRM_PROXY_MS === 2_000, `${CONFIRM_PROXY_POLL_MS} ${CONFIRM_PROXY_MS}`);
  const a = await fake(['DIRECT', 'DIRECT', 'DIRECT', WANT]);
  check('EGC-late-config: DIRECT three times, then the proxy: accepted after 3 polls of 25 ms', a.o === 'ok' && a.calls === 4 && a.sleeps.join() === '25,25,25', JSON.stringify(a));
  const a0 = await fake([WANT]);
  check('EGC-at-once: the proxy at the first ask is accepted with no sleep', a0.o === 'ok' && a0.calls === 1 && a0.sleeps.length === 0, JSON.stringify(a0));
  const b = await fake(['DIRECT']);
  check('EGC-direct-forever: rejects at the bound with today\'s message', b.o === msg('DIRECT') && b.t === CONFIRM_PROXY_MS && b.calls === CONFIRM_PROXY_MS / CONFIRM_PROXY_POLL_MS + 1, JSON.stringify({ ...b, sleeps: b.sleeps.length }));
  const c = await fake(['PROXY 127.0.0.1:9', WANT]);
  check('EGC-wrong-proxy: another proxy rejects at once: one ask, no sleep, never waits for the right one', c.o === msg('PROXY 127.0.0.1:9') && c.calls === 1 && c.sleeps.length === 0, JSON.stringify(c));
  const c2 = await fake(['DIRECT', 'PROXY 127.0.0.1:9', WANT]);
  check('EGC-wrong-proxy: after DIRECT, another proxy still rejects at once', c2.o === msg('PROXY 127.0.0.1:9') && c2.calls === 2, JSON.stringify(c2));
  for (const near of [`${WANT};DIRECT`, `${WANT}0`, 'HTTPS 127.0.0.1:5', 'proxy 127.0.0.1:5', ` ${WANT}`, '']) {
    const n = await fake([near, WANT]);
    check(`EGC-exact: ${JSON.stringify(near)} is not the proxy: rejected at once`, n.o === msg(near) && n.calls === 1, JSON.stringify(n));
  }
  const d = await fake([new Error('resolver gone'), WANT]);
  check('EGC-throws: a throwing resolveProxy rejects with its error, no retry', d.o === 'err:resolver gone' && d.calls === 1, JSON.stringify(d));
  const d2 = await fake(['DIRECT', new Error('resolver gone'), WANT]);
  check('EGC-throws: a throw while polling rejects too', d2.o === 'err:resolver gone' && d2.calls === 2, JSON.stringify(d2));
  // A restarted plugin: its persistent partition still answers the previous start's proxy until the new config lands.
  const OLD = 'PROXY 127.0.0.1:7';
  const e = await fake([OLD, OLD, WANT], OLD);
  check('EGC-previous: the answer from before setProxy is stale, asked again until the new proxy', e.o === 'ok' && e.calls === 3, JSON.stringify(e));
  const e2 = await fake([OLD], OLD);
  check('EGC-previous: the previous proxy forever rejects at the bound', e2.o === msg(OLD) && e2.t === CONFIRM_PROXY_MS, JSON.stringify({ ...e2, sleeps: e2.sleeps.length }));
  const e3 = await fake(['PROXY 127.0.0.1:9', WANT], OLD);
  check('EGC-previous: a third proxy still rejects at once', e3.o === msg('PROXY 127.0.0.1:9') && e3.calls === 1, JSON.stringify(e3));
  const e4 = await fake([OLD, WANT]);
  check('EGC-previous: with no previous answer given, a proxy that is not the one wanted rejects at once', e4.o === msg(OLD) && e4.calls === 1, JSON.stringify(e4));
  // The loopback check of a layer that keeps Chromium's loopback bypass wants DIRECT.
  let lc = 0;
  const lo = await confirmProxy(async () => { lc++; return 'DIRECT'; }, 'DIRECT', async () => { throw new Error('no sleep expected'); }, { what: 'loopback' }).then(() => 'ok', (x: Error) => x.message);
  check('EGC-loopback: DIRECT is accepted at once when DIRECT is wanted', lo === 'ok' && lc === 1, `${lo} ${lc}`);
  const lo2 = await confirmProxy(async () => 'PROXY 127.0.0.1:9', 'DIRECT', async () => {}, { what: 'loopback' }).then(() => 'ok', (x: Error) => x.message);
  check('EGC-loopback: the message names the check', lo2 === 'loopback proxy is "PROXY 127.0.0.1:9", expected "DIRECT"', lo2);
  // Real timers and clock (the defaults): DIRECT forever settles within the bound, never hangs.
  const t0 = Date.now();
  let rc = 0;
  const r = await Promise.race([
    confirmProxy(async () => { rc++; return 'DIRECT'; }, WANT, ms => sleep(ms), { what: 'session' }).then(() => 'ok', (x: Error) => x.message),
    sleep(4_000).then(() => 'hung'),
  ]);
  const took = Date.now() - t0;
  check('EGC-real-clock: DIRECT forever rejects after about 2 s with today\'s message', r === msg('DIRECT').slice(4) && took >= CONFIRM_PROXY_MS - 50 && took < CONFIRM_PROXY_MS + 1_500 && rc > 1 && rc <= CONFIRM_PROXY_MS / CONFIRM_PROXY_POLL_MS + 1, `${r} ${took} ms ${rc} asks`);
}
