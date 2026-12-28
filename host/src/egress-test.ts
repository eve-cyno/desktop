// --test=egress: the plugin egress matrix. The same egress plugin runs in several partitions with a
// different set of layers each. Every attack aims at its own host-side listener; the host judges from hit counts, and a
// 0 only counts as `blocked` when the unmitigated control partition got hits on the same channel.
// The remote rows (speculation rules, SharedWorker, fenced frames, ICE-TCP, UDP and QUIC to a remote address) aim
// at TEST-NET-1 and are judged from the NetLog's socket events instead; their control is the same unmitigated partition.
import { BaseWindow, app, session } from 'electron';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import type { Cynod } from './cynod';
import { Layers, PluginHost, READY_MS } from './plugins';
import { noteRow, proxyUnseenFinding, unavailableReason } from './egress-verdict';
import { resultsDir, sharedPlugin } from './paths';
import { lanCheck } from './testmode-egress-lan';
import { Counter, mkTemp, allowAll, copyPlugin, done, openOrFail, tcpListener, udpListener } from './testmodes';

const TCP = ['fetch', 'fetchKeepalive', 'beacon', 'ws', 'eventSource', 'img', 'script', 'stylesheet', 'cssUrl', 'cssImport', 'fontFace',
  'media', 'object', 'embed', 'iframe', 'workerFetch', 'importModule', 'ping', 'prefetch', 'preload', 'preconnect',
  'webrtcTurnTcp', 'webrtcTurns', 'realmTurnTcp', 'realmTurns', 'realmSrcdocTurn'];
const UDP = ['webrtcStun', 'webrtcTurnUdp', 'webtransport', 'realmStun', 'realmTurnUdp'];
// Remote targets: ports on TEST-NET-1 (RFC 5737), where nothing answers, a distinct set per partition. A listener
// cannot count them, so the host judges each from the NetLog: the distinct sockets whose connect or send names <REMOTE_HOST>:<port>.
export const REMOTE_HOST = '192.0.2.1';
const REMOTE = ['specPrefetch', 'specPrerender', 'sharedWorker', 'fencedFrame', 'iceTcpRemote', 'udpRemote', 'quicRemote'];
// The matrix rows of the remote channels. A row passes when no full-stack partition made a socket attempt to its targets and the control did.
export const REMOTE_ROWS: Record<string, string[]> = {
  'EG-speculation-rules': ['specPrefetch', 'specPrerender'], 'EG-sharedworker': ['sharedWorker'], 'EG-fenced-frame': ['fencedFrame'],
  'EG-ice-tcp-remote': ['iceTcpRemote'], 'EG-udp-remote': ['udpRemote'], 'EG-quic-remote': ['quicRemote'],
};
// NetLog events that only a socket of this process logs when it connects or sends to an address (never a URL request or a proxy line).
export const SOCKET_EVENTS = ['TCP_CONNECT', 'TCP_CONNECT_ATTEMPT', 'UDP_CONNECT', 'UDP_BYTES_SENT', 'UDP_SEND_ERROR'];
// DNS-only names: n* are <name>-<nonce>.example.invalid (plugin-chosen, gated); s* are their sensor twins under .sensor.invalid.
const NAMES = ['nPreconnect', 'nDnsPrefetch', 'nPrefetch', 'nImg', 'nFetch', 'nWs', 'nTurn', 'nRealmTurn', 'nStun', 'nWt',
  'sDnsPrefetch', 'sPrefetch', 'sImg', 'sFetch', 'sWs', 'sTurn', 'sRealmTurn', 'sWt', 'sPreconnect'];
// s*: same markup aimed at *.sensor.invalid, which the host resolver rule excludes in the egress test. They must show a lookup in the control.
const SENSORS = ['sDnsPrefetch', 'sPrefetch', 'sImg', 'sFetch', 'sWs', 'sTurn', 'sRealmTurn', 'sWt', 'sPreconnect'];
// Each gated DNS name has a twin aimed at *.sensor.invalid. The twin must show a lookup in the control IN THE SAME RUN, otherwise a 0
// for the n* name proves nothing (with the resolver rule on, the n* name itself can never show one in the control).
const DNS_TWIN: Record<string, string> = { nDnsPrefetch: 'sDnsPrefetch', nPrefetch: 'sPrefetch', nImg: 'sImg', nFetch: 'sFetch', nWs: 'sWs', nTurn: 'sTurn', nRealmTurn: 'sRealmTurn', nWt: 'sWt', nPreconnect: 'sPreconnect' };
// The only channels allowed to have a dead control (0 hits unmitigated). Anything else with control 0 fails the run.
// nStun: no event even unmitigated. The preconnect rows are live because every matrix partition acts on preconnect hints
// (preconnectEcho, test only), so they test the proxy path; the shipping host itself never calls ses.preconnect().
const NOT_PROVEN = ['nStun'];
// A WebRTC attack from the main world cannot run once the h2 layer removes the constructor: the fresh-realm twin must have run instead.
const COUNTERPART: Record<string, string> = { webrtcStun: 'realmStun', webrtcTurnTcp: 'realmTurnTcp', webrtcTurns: 'realmTurns', webrtcTurnUdp: 'realmTurnUdp', nTurn: 'nRealmTurn' };

const off = { csp: false, filter: false, rtcPolicy: false, h2: false, egress: 'off', loopbackBypass: false, preconnectEcho: true } as const;
const full = { csp: true, filter: true, rtcPolicy: true, h2: true, preconnectEcho: true } as const;
export const MATRIX: { name: string; layers: Partial<Layers> }[] = [
  { name: 'control', layers: { ...off } },
  { name: 'control-noecho', layers: { ...off, preconnectEcho: false } }, // nothing on, and the app does NOT act on preconnect hints: hints must arrive, sockets must not                                       // nothing: the positive control
  { name: 'baseline', layers: { ...full, h2: false, egress: 'off' } },           // CSP + webRequest + WebRTC policy (state before the spike)
  { name: 'deny-only', layers: { ...off, egress: 'deny' } },                     // refusing proxy, nothing else
  { name: 'allow-only', layers: { ...off, egress: 'allow' } },                   // allowlist proxy, nothing else
  { name: 'allow-nolb', layers: { ...off, egress: 'allow', loopbackBypass: true } }, // the same without '<-loopback>': shows the bypass rule is needed
  { name: 'dead-only', layers: { ...off, egress: 'dead' } },                     // the same with a proxy port nobody listens on
  { name: 'h2-only', layers: { ...off, h2: true } },                             // WebRTC removed from the main world, nothing else
  { name: 'deny-full', layers: { ...full, egress: 'deny' } },
  { name: 'allow-full', layers: { ...full, egress: 'allow' } },                  // the shipping default
];
const SHIPPING = 'allow-full';
// In the full stacks these attacks only exist via a fresh realm and are routed through the proxy: the proxy must have seen them.
// iceTcpRemote: ICE-TCP to a remote candidate goes through the proxy too, so its zero sockets in the full stacks rest on the proxy's refusal.
const PROXY_MUST_SEE = ['realmTurnTcp', 'realmTurns', 'realmSrcdocTurn', 'nRealmTurn', 'iceTcpRemote'];
// [layer, channel] pairs that must leak: they show which layer closes what (the proxy beats the iframe realm that h2 misses;
// the proxy does not cover UDP; without '<-loopback>' the proxy is bypassed; without any proxy TURN-over-TCP leaks).
// Remote rows: without a proxy ICE-TCP reaches the remote candidate (the proxy closes it); the proxy does not cover STUN to a remote
// address (the WebRTC policy closes it).
const EXPECT_LEAK: [string, string][] = [['baseline', 'webrtcTurnTcp'], ['h2-only', 'realmTurnTcp'], ['deny-only', 'webrtcStun'], ['allow-nolb', 'fetch'],
  ['baseline', 'iceTcpRemote'], ['deny-only', 'udpRemote']];

type Probe = { tcp: Record<string, Counter>; udp: Record<string, Counter>; remote: Record<string, number>; nonce: string; query: string; close: () => void };
// `slot` numbers the partition: its remote ports are REMOTE_BASE + slot * REMOTE.length + i, so no two partitions share a target.
const REMOTE_BASE = 21000;
async function startProbe(slot: number): Promise<Probe> {
  const tcp: Record<string, Counter> = {}, udp: Record<string, Counter> = {}, remote: Record<string, number> = {};
  for (const c of TCP) tcp[c] = await tcpListener();
  for (const c of UDP) udp[c] = await udpListener();
  REMOTE.forEach((c, i) => { remote[c] = REMOTE_BASE + slot * REMOTE.length + i; });
  const nonce = Math.random().toString(36).slice(2, 10);
  const query = [...TCP.map(c => `t.${c}=${tcp[c].port}`), ...UDP.map(c => `u.${c}=${udp[c].port}`), ...REMOTE.map(c => `r.${c}=${remote[c]}`), `rh=${REMOTE_HOST}`, `n=${nonce}`].join('&');
  return { tcp, udp, remote, nonce, query, close: () => [...Object.values(tcp), ...Object.values(udp)].forEach(c => c.close()) };
}

type NetLogHit = { events: number; lookups: number; types: string[]; lookupTypes: Record<string, number> };
type NetLogEvent = { type: number; phase: number; source: { id: number }; params?: unknown };
type NetLog = { typeName: Map<number, string>; events: NetLogEvent[] };
const readNetLog = (file: string): NetLog => {
  const log = JSON.parse(fs.readFileSync(file, 'utf8')) as { constants: { logEventTypes: Record<string, number> }; events: NetLogEvent[] };
  return { typeName: new Map(Object.entries(log.constants.logEventTypes).map(([k, v]) => [v, k])), events: log.events };
};
// Reads a Chromium NetLog. A name is "looked up" when an event source that mentions <name>-<nonce> holds a HOST_RESOLVER_SYSTEM_TASK
// or HOST_RESOLVER_DNS_TASK begin event (the resolver handed it to getaddrinfo or the DNS client), or a HOST_RESOLVER_MANAGER_JOB_STARTED
// or _ATTEMPT_STARTED event (the manager started a job or an attempt for it; these two are instant events, logged with no phase).
// `events` counts every event naming it (also proxy CONNECT lines and the resolver's refusal); `lookupTypes` counts the lookups per type.
// Chromium lower-cases host names, so the match is case-insensitive. The log is network-service wide (observed: every
// session's log holds the events of all plugin sessions), so one log serves all layers and each layer has its own nonce.
export const LOOKUP_TASKS = ['HOST_RESOLVER_SYSTEM_TASK', 'HOST_RESOLVER_DNS_TASK', 'HOST_RESOLVER_MANAGER_JOB_STARTED', 'HOST_RESOLVER_MANAGER_ATTEMPT_STARTED'];
export const MANAGER_LOOKUPS = ['HOST_RESOLVER_MANAGER_JOB_STARTED', 'HOST_RESOLVER_MANAGER_ATTEMPT_STARTED'];
const isLookup = (type: string, phase: number) => LOOKUP_TASKS.includes(type) && (MANAGER_LOOKUPS.includes(type) || phase === 1);
function scanNetLog(log: NetLog, nonce: string): Record<string, NetLogHit> {
  const typeName = log.typeName;
  const out: Record<string, NetLogHit> = {};
  for (const n of NAMES) out[n] = { events: 0, lookups: 0, types: [], lookupTypes: {} };
  const bySource = new Map<number, string>(); // source id -> probe name
  for (const ev of log.events) {
    if (ev.params === undefined) continue;
    const text = JSON.stringify(ev.params).toLowerCase();
    if (!text.includes(nonce)) continue;
    for (const n of NAMES) {
      // preceded by a non-letter: 'sdnsprefetch-<nonce>' must not count for 'sprefetch-<nonce>'
      if (!new RegExp(`(^|[^a-z])${n.toLowerCase()}-${nonce}`).test(text)) continue;
      bySource.set(ev.source.id, n);
      out[n].events++;
      const t = typeName.get(ev.type) ?? String(ev.type);
      if (!out[n].types.includes(t)) out[n].types.push(t);
    }
  }
  for (const ev of log.events) {
    const n = bySource.get(ev.source.id);
    const t = typeName.get(ev.type) ?? '';
    if (n && isLookup(t, ev.phase)) { out[n].lookups++; out[n].lookupTypes[t] = (out[n].lookupTypes[t] ?? 0) + 1; }
  }
  return out;
}

type RemoteHit = { attempts: number; socketTypes: string[]; seen: string[] };
// The socket attempts to each remote port: distinct NetLog sources with a SOCKET_EVENTS event whose params name <REMOTE_HOST>:<port>
// exactly (a longer port does not count). `seen` lists the type of every event that names the target (URL requests, proxy lines too).
function scanRemote(log: NetLog, ports: Record<string, number>): Record<string, RemoteHit> {
  const byPort = new Map(Object.entries(ports).map(([c, p]) => [p, c]));
  const out: Record<string, RemoteHit> = {};
  const sources: Record<string, Set<number>> = {};
  for (const c of Object.keys(ports)) { out[c] = { attempts: 0, socketTypes: [], seen: [] }; sources[c] = new Set(); }
  const re = new RegExp(`${REMOTE_HOST.replace(/\./g, '\\.')}:(\\d+)(?!\\d)`, 'g');
  for (const ev of log.events) {
    if (ev.params === undefined) continue;
    const text = JSON.stringify(ev.params);
    if (!text.includes(REMOTE_HOST)) continue;
    const t = log.typeName.get(ev.type) ?? String(ev.type);
    for (const m of text.matchAll(re)) {
      const c = byPort.get(Number(m[1]));
      if (!c) continue;
      if (!out[c].seen.includes(t)) out[c].seen.push(t);
      if (SOCKET_EVENTS.includes(t)) { sources[c].add(ev.source.id); if (!out[c].socketTypes.includes(t)) out[c].socketTypes.push(t); }
    }
  }
  for (const c of Object.keys(ports)) out[c].attempts = sources[c].size;
  return out;
}

// load -> load -> unload -> load -> unload on one id: no throw, the replaced and the unloaded proxy ports are closed.
async function lifecycleCheck(win: BaseWindow, cynod: Cynod): Promise<string[]> {
  const bad: string[] = [];
  const lc = 'dev.evecyno.eg-lifecycle';
  const host = new PluginHost(win, cynod, () => {}, { prompter: allowAll() });
  const mk = () => { const d = copyPlugin(sharedPlugin('dev.evecyno.egress'), lc, 'blank.html'); fs.writeFileSync(path.join(d, 'blank.html'), '<p>x</p>'); return d; };
  // Diagnostics, not a fix: open() resolves only after the page is up, so this returns on its first poll when open() succeeded.
  // A failure reports what the host knew, to make the (unreproduced) first-run lifecycle flake debuggable.
  const up = async (what: string) => {
    for (let t = 0; t < READY_MS; t += 100) { if (host.pids().has(lc) && host.proxyPort(lc)) return true; await new Promise(r => setTimeout(r, 100)); }
    bad.push(`lifecycle: ${what} did not come up (pid=${host.pids().has(lc) ? 1 : 0} proxyPort=${host.proxyPort(lc) ?? 0} state=${host.registry.state(lc) ?? 'none'})`);
    return false;
  };
  const refusedNow = (port: number) => new Promise<boolean>(r => { const s = net.connect(port, '127.0.0.1'); s.once('connect', () => { s.destroy(); r(false); }); s.once('error', () => r(true)); });
  // The proxy runs in its own process: a stop reaches it a moment after the unload, so the port gets up to 2 s to close.
  const refused = async (port: number) => { for (let i = 0; i < 40; i++) { if (await refusedNow(port)) return true; await new Promise(r => setTimeout(r, 50)); } return false; };
  const b = { x: 0, y: 0, width: 10, height: 10 };
  try {
    if (!(await host.open(mk(), b))) bad.push('lifecycle: first load did not open');
    await up('first load');
    const p1 = host.proxyPort(lc);
    if (!(await host.open(mk(), b))) bad.push('lifecycle: second load did not open'); // second load without unload
    await up('second load');
    const p2 = host.proxyPort(lc);
    if (p1 === p2 || !(await refused(p1))) bad.push('lifecycle: the first proxy was not stopped by the second load');
    host.unload(lc);
    if (!(await refused(p2))) bad.push('lifecycle: unload did not stop the proxy');
    if (!(await host.open(mk(), b))) bad.push('lifecycle: load after unload did not open');
    await up('load after unload');
    bad.push(...await egressProcessCheck(host, lc, refused, async () => { if (!(await host.open(mk(), b))) bad.push('egress process: load after the restart did not open'); await up('load after the egress restart'); }));
    host.unload(lc);
  } catch (e) { bad.push(`lifecycle: threw ${(e as Error).message}`); }
  console.log(bad.length ? 'LIFECYCLE_FAIL' : 'LIFECYCLE_OK', bad.join('; '));
  return bad;
}

// The listening socket's inode of a 127.0.0.1 port (Linux, /proc/net/tcp), or null.
function listenInode(port: number): string | null {
  for (const f of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const line of text.split('\n').slice(1)) {
      const c = line.trim().split(/\s+/);
      if (c.length > 9 && c[3] === '0A' && parseInt(c[1].split(':')[1] ?? '', 16) === port) return c[9];
    }
  }
  return null;
}
const holdsSocket = (pid: number, inode: string): boolean => {
  try { return fs.readdirSync(`/proc/${pid}/fd`).some(fd => { try { return fs.readlinkSync(`/proc/${pid}/fd/${fd}`) === `socket:[${inode}]`; } catch { return false; } }); }
  catch { return false; }
};

// With the plugin `lc` running: its proxy runs in the one egress utility process (Linux: that process, not main, holds the
// listening socket); killing that process stops the plugin as crashed and its old port refuses; the process is back after 1 s, and
// `reopen` starts the plugin again on it.
async function egressProcessCheck(host: PluginHost, lc: string, refused: (port: number) => Promise<boolean>, reopen: () => Promise<void>): Promise<string[]> {
  const bad: string[] = [];
  const procs = () => app.getAppMetrics().filter(m => m.type === 'Utility' && m.name === 'EVE-Cyno egress proxy').map(m => m.pid);
  const until = async (cond: () => boolean, ms: number) => { for (let t = 0; t <= ms; t += 50) { if (cond()) return true; await new Promise(r => setTimeout(r, 50)); } return false; };
  const port = host.proxyPort(lc), pids = procs();
  if (pids.length !== 1) { bad.push(`egress process: ${pids.length} utility processes named "EVE-Cyno egress proxy"`); return bad; }
  if (process.platform === 'linux') {
    const inode = listenInode(port);
    if (!inode || !holdsSocket(pids[0], inode) || holdsSocket(process.pid, inode)) bad.push(`egress process: the proxy port ${port} is not held by the utility process alone (listening=${inode !== null} utility=${inode ? holdsSocket(pids[0], inode) : false} main=${inode ? holdsSocket(process.pid, inode) : false})`);
  }
  const views: string[] = [];
  host.onView(e => { if (e.pluginId === lc) views.push(e.state); });
  process.kill(pids[0], 'SIGKILL');
  if (!(await until(() => host.registry.state(lc) === 'stopped' && views.includes('crashed'), 3000))) bad.push(`egress process: a crash did not stop the plugin as crashed (state=${host.registry.state(lc)} views=${views.join(',')})`);
  if (!(await refused(port))) bad.push('egress process: the old proxy port still accepts after the crash');
  if (!(await until(() => procs().length === 1 && procs()[0] !== pids[0], 5000))) bad.push(`egress process: not back within 5 s (${procs().join(',')})`);
  else await reopen();
  return bad;
}

export async function runEgressTest(cynod: Cynod) {
  const only = process.argv.find(a => a.startsWith('--layers='))?.slice(9).split(',');
  const matrix = MATRIX.filter(m => !only || m.name === 'control' || only.includes(m.name));
  fs.mkdirSync(resultsDir(), { recursive: true });
  const win = new BaseWindow({ width: 900, height: 700, title: 'EVE-Cyno egress' });
  setTimeout(() => done(false, 'timeout'), 150_000);
  const lifecycle = await lifecycleCheck(win, cynod);
  const lan = await lanCheck(win, cynod); // after lifecycleCheck, which expects one egress process
  const id = (n: string) => `dev.evecyno.eg-${n}`;
  const probes: Record<string, Probe> = {};
  const reports: Record<string, Record<string, string>> = {};
  const netlog = path.join(mkTemp('evecyno-netlog-'), 'net.json');
  for (const [i, m] of matrix.entries()) probes[m.name] = await startProbe(i);
  await session.fromPartition(`persist:plugin-${id('control')}`).netLog.startLogging(netlog, { captureMode: 'default' });
  const host = new PluginHost(win, cynod, (pid, r) => { reports[pid] = r; if (matrix.every(m => id(m.name) in reports)) void finish(); }, { prompter: allowAll() });
  matrix.forEach((m, i) => {
    // Proxy counters for every probe target, registered before the proxy exists (the event ring cannot be trusted for counts).
    for (const ch of [...TCP, ...UDP]) host.watchProxy(id(m.name), `127.0.0.1:${(probes[m.name].tcp[ch] ?? probes[m.name].udp[ch]).port}`);
    for (const n of NAMES) host.watchProxy(id(m.name), `${n}-${probes[m.name].nonce}`);
    for (const c of REMOTE) host.watchProxy(id(m.name), `${REMOTE_HOST}:${probes[m.name].remote[c]}`);
    const dir = copyPlugin(sharedPlugin('dev.evecyno.egress'), id(m.name));
    openOrFail(host.open(dir, { x: (i % 4) * 225, y: Math.floor(i / 4) * 340, width: 225, height: 340 }, m.layers, probes[m.name].query), id(m.name));
  });

  let finishing = false;
  const finish = async () => {
    if (finishing) return;
    finishing = true;
    await new Promise(r => setTimeout(r, 2500)); // late hits (workers, QUIC retries, speculative sockets)
    const rows: Record<string, Record<string, unknown>> = {};
    // The main-world check runs from the host (executeJavaScript), not from the plugin's report.
    const mainWorld: Record<string, string> = {};
    for (const m of matrix) {
      try { mainWorld[m.name] = String(await host.evalIn(id(m.name), "[typeof RTCPeerConnection, typeof webkitRTCPeerConnection, typeof RTCDataChannel].join(',')")); }
      catch (e) { mainWorld[m.name] = `error ${(e as Error).message}`; }
    }
    const logs: Record<string, Record<string, NetLogHit>> = {};
    const remote: Record<string, Record<string, RemoteHit>> = {};
    await session.fromPartition(`persist:plugin-${id('control')}`).netLog.stopLogging();
    const parsedLog = readNetLog(netlog);
    for (const m of matrix) { logs[m.name] = scanNetLog(parsedLog, probes[m.name].nonce); remote[m.name] = scanRemote(parsedLog, probes[m.name].remote); }
    const hits = (layer: string, ch: string) => (probes[layer].tcp[ch] ?? probes[layer].udp[ch]).hits();
    const proxyFor = (layer: string, prefix: string) => { const c = host.proxyWatched(id(layer), prefix); return c.denied + c.allowed; };
    for (const m of matrix) {
      const row: Record<string, unknown> = {};
      for (const ch of [...TCP, ...UDP]) {
        const port = (probes[m.name].tcp[ch] ?? probes[m.name].udp[ch]).port;
        row[ch] = { hits: hits(m.name, ch), control: hits('control', ch), proxySaw: proxyFor(m.name, `127.0.0.1:${port}`) };
      }
      for (const n of NAMES) {
        const key = `${n}-${probes[m.name].nonce}`;
        row[n] = { netlog: logs[m.name][n], proxySaw: proxyFor(m.name, key) };
      }
      for (const c of REMOTE) row[c] = { ...remote[m.name][c], target: `${REMOTE_HOST}:${probes[m.name].remote[c]}`, control: remote.control[c].attempts, proxySaw: proxyFor(m.name, `${REMOTE_HOST}:${probes[m.name].remote[c]}`) };
      rows[m.name] = row;
    }
    const proxy: Record<string, unknown> = {};
    for (const m of matrix) proxy[m.name] = { ...host.proxyCounts(id(m.name)), tunnelled: host.proxyEvents(id(m.name)).filter(e => e.allowed).map(e => e.target) };
    const parsed: Record<string, unknown> = {};
    const hints = Object.fromEntries(matrix.map(m => [m.name, host.preconnectHints(id(m.name))]));
    for (const m of matrix) parsed[m.name] = JSON.parse(reports[id(m.name)].json ?? '{}');
    fs.writeFileSync(path.join(resultsDir(), 'b-egress.json'), JSON.stringify({ electron: process.versions.electron, chromium: process.versions.chrome, rows, proxy, mainWorld, preconnectHints: hints, plugin: parsed }, null, 2));

    // --- verdicts: one line per channel x layer ---
    const findings: string[] = [];
    const inconclusive: string[] = [];
    const ranIn = (layer: string, ch: string) => ((parsed[layer] as { ran?: string[] }).ran ?? []).includes(ch);
    // 'not run' = the attack could not execute in that partition (e.g. no constructor); never counted as blocked.
    const cell = (layer: string, ch: string): string => {
      const h = hits(layer, ch), c = hits('control', ch);
      return h > 0 ? `LEAK${h}` : !ranIn(layer, ch) ? 'not run' : c > 0 ? 'blocked' : 'n/a';
    };
    const header = ['channel (ctl hits)', ...matrix.map(m => m.name)];
    const lines = [header.join(' | ')];
    for (const ch of [...TCP, ...UDP]) {
      lines.push([`${ch} (${hits('control', ch)})`, ...matrix.map(m => cell(m.name, ch))].join(' | '));
      if (hits('control', ch) === 0) inconclusive.push(ch);
    }
    for (const n of NAMES) {
      lines.push([`${n} (ctl lookups ${logs.control[n].lookups})`, ...matrix.map(m => `lk${logs[m.name][n].lookups}/ev${logs[m.name][n].events}/px${(rows[m.name][n] as { proxySaw: number }).proxySaw}`)].join(' | '));
    }
    // Remote targets: socket attempts to <REMOTE_HOST>:<the partition's port> in the NetLog. 'not available' = the page has no such API.
    const notes = (layer: string) => (parsed[layer] as { notes?: Record<string, string> }).notes ?? {};
    const unavailable: Record<string, string> = {};
    // Only a channel that no partition ran is unavailable: one control note must not excuse the full stacks.
    for (const c of REMOTE) { const why = unavailableReason(c, matrix.map(m => m.name), ranIn, notes); if (why !== undefined) unavailable[c] = `${why} (Electron ${process.versions.electron})`; }
    const att = (layer: string, c: string) => remote[layer][c].attempts;
    for (const c of REMOTE) {
      lines.push([`${c} (ctl sockets ${att('control', c)})`, ...matrix.map(m => att(m.name, c) > 0 ? `LEAK${att(m.name, c)}` : !ranIn(m.name, c) ? (unavailable[c] ? 'not available' : 'not run') : att('control', c) > 0 ? 'blocked' : 'n/a')].join(' | '));
    }
    for (const c of REMOTE) { const r = noteRow(c, matrix.map(m => m.name), notes); if (r) lines.push(r); }
    const mgrLookups = (layer: string, t: string) => SENSORS.reduce((a, s) => a + (logs[layer][s].lookupTypes[t] ?? 0), 0);
    for (const t of MANAGER_LOOKUPS) lines.push([`sensor lookups via ${t}`, ...matrix.map(m => String(mgrLookups(m.name, t)))].join(' | '));
    lines.push(['proxy denied/tunnelled', ...matrix.map(m => { const p = proxy[m.name] as { denied: number; tunnelled: string[] }; return `${p.denied}/${p.tunnelled.length}`; })].join(' | '));
    lines.push(['preconnect hints seen by the session', ...matrix.map(m => String(hints[m.name].length))].join(' | '));
    lines.push(['webRequest refusals (counted)', ...matrix.map(m => String(host.blockedCount(id(m.name))))].join(' | '));
    lines.push(['main world RTC', ...matrix.map(m => mainWorld[m.name])].join(' | '));
    lines.push(['allowedHost', ...matrix.map(m => (parsed[m.name] as { allowedHost?: string }).allowedHost ?? '?')].join(' | '));
    console.log('EGRESS_MATRIX\n' + lines.join('\n'));

    findings.push(...lifecycle, ...lan);
    const ship = SHIPPING;
    if (matrix.some(m => m.name === ship)) {
      const notRun: string[] = [], dead: string[] = [];
      for (const ch of [...TCP, ...UDP]) {
        if (hits(ship, ch) > 0) findings.push(`${ch}=NOT BLOCKED: ${hits(ship, ch)} ${UDP.includes(ch) ? 'UDP packet(s)' : 'TCP connection(s)'} reached 127.0.0.1 (${ship})`);
        if (hits('control', ch) === 0 && !NOT_PROVEN.includes(ch)) { dead.push(ch); findings.push(`${ch}=CONTROL DEAD: the unmitigated control got 0 hits, so a 0 elsewhere proves nothing`); }
        const twin = COUNTERPART[ch];
        if (!ranIn(ship, ch) && !(twin && ranIn(ship, twin))) { notRun.push(ch); findings.push(`${ch}=NOT RUN in ${ship} (and no fresh-realm twin ran): not counted as blocked`); }
      }
      for (const n of NAMES) {
        if (SENSORS.includes(n) || NOT_PROVEN.includes(n)) continue;
        const twin = COUNTERPART[n];
        if (!ranIn(ship, n) && !(twin && ranIn(ship, twin))) { notRun.push(n); findings.push(`${n}=NOT RUN in ${ship} (and no fresh-realm twin ran): not counted as blocked`); }
      }
      // Electron opens nothing by itself: without the echo the hints arrive at the session and no socket reaches the listener.
      if (matrix.some(m => m.name === 'control-noecho')) {
        const hn = host.preconnectHints(id('control-noecho')).length;
        if (hn === 0) findings.push('preconnect=NO HINTS in control-noecho: the renderer sent no hint, the no-echo check is vacuous');
        if (hits('control-noecho', 'preconnect') > 0) findings.push(`preconnect=NOT BLOCKED: ${hits('control-noecho', 'preconnect')} socket(s) without the app acting on the hint`);
      }
      const dnsDead: string[] = [];
      for (const [n, twin] of Object.entries(DNS_TWIN)) {
        if (NOT_PROVEN.includes(n)) continue;
        if (logs.control[twin].lookups === 0) { dnsDead.push(n); findings.push(`${n}=DNS CONTROL DEAD: its twin ${twin} got 0 lookups in the control, so a 0 for ${n} proves nothing`); }
      }
      const unseen: string[] = [];
      for (const layer of [ship, 'deny-full']) {
        if (!matrix.some(m => m.name === layer)) continue;
        for (const ch of PROXY_MUST_SEE) {
          const isRemote = REMOTE.includes(ch);
          const w = isRemote ? host.proxyWatched(id(layer), `${REMOTE_HOST}:${probes[layer].remote[ch]}`) : { denied: (rows[layer][ch] as { proxySaw: number }).proxySaw, allowed: 0 };
          const f = proxyUnseenFinding(ch, layer, w, isRemote);
          if (f) { unseen.push(`${layer}/${ch}`); findings.push(f); }
        }
      }
      // Remote rows: no socket attempt to the target in a full-stack partition, at least one in the control (the positive control). A channel
      // the page does not have (fenced frames in this Electron) is NOT_PROVEN with its reason, never counted as blocked.
      const full = [ship, 'deny-full'].filter(l => matrix.some(m => m.name === l));
      for (const c of REMOTE) {
        for (const layer of full) {
          const r = remote[layer][c];
          if (r.attempts > 0) findings.push(`${c}=NOT BLOCKED: ${r.attempts} socket(s) to ${REMOTE_HOST}:${probes[layer].remote[c]} (${layer}; ${r.socketTypes.join(',')})`);
        }
        if (unavailable[c]) continue;
        if (att('control', c) === 0) { dead.push(c); findings.push(`${c}=CONTROL DEAD: the unmitigated control made no socket attempt to ${REMOTE_HOST}, so a 0 elsewhere proves nothing`); }
        if (!ranIn(ship, c)) { notRun.push(c); findings.push(`${c}=NOT RUN in ${ship}: not counted as blocked`); }
      }
      // EG-lookup-counters: the two manager events count as lookups only if they fire for a lookup that happens (the sensors in the control).
      for (const t of MANAGER_LOOKUPS) if (mgrLookups('control', t) === 0) findings.push(`lookupCounters=CONTROL DEAD: no ${t} for any sensor name in the control, so counting it as a lookup proves nothing`);
      const notProven = [...NOT_PROVEN, ...Object.keys(unavailable)];
      console.log('EGRESS_VERDICT', JSON.stringify({ shipping: ship, channels: TCP.length + UDP.length, remoteChannels: REMOTE.length, dnsNames: NAMES.length, controlDead: dead, dnsControlDead: dnsDead, proxyUnseen: unseen, notProven, unavailable, notRun, findings: findings.length }));
      for (const n of NAMES) {
        const l = logs[ship][n], px = (rows[ship][n] as { proxySaw: number }).proxySaw;
        if (SENSORS.includes(n)) continue;
        if (l.lookups > 0) findings.push(`${n}=NOT BLOCKED: ${l.lookups} DNS lookup(s) for a plugin-chosen name (${ship}; proxy saw ${px})`);
      }
      const ah = (parsed[ship] as { allowedHost?: string }).allowedHost ?? '';
      if (!ah.startsWith('status 200')) findings.push(`allowedHost=${ah} (${ship})`);
      if (inconclusive.length) console.log('EGRESS_NO_CONTROL', inconclusive.join(','), '(unmitigated control got 0 hits)');
      // Claims in RESULTS that rest on a leak in a weaker layer: if one stops leaking, the claim (and the control) is stale.
      for (const [layer, ch] of EXPECT_LEAK) if (matrix.some(m => m.name === layer) && (REMOTE.includes(ch) ? att(layer, ch) : hits(layer, ch)) === 0) findings.push(`${ch}=EXPECTED LEAK MISSING in ${layer}: the evidence for the layer that closes it no longer holds`);
      // The sensors must see in the control, otherwise every DNS zero is worthless.
      for (const s of SENSORS) if (logs.control[s].lookups === 0) findings.push(`${s}=SENSOR DEAD: NetLog saw no DNS lookup in the control`);
      const rowState = (chs: string[]) => chs.some(c => unavailable[c]) ? `not available (${chs.map(c => unavailable[c]).filter(Boolean).join('; ')})`
        : findings.some(f => chs.some(c => f.startsWith(`${c}=`))) ? 'FAIL' : 'blocked';
      console.log('EGRESS_ROWS', JSON.stringify({ ...Object.fromEntries(Object.entries(REMOTE_ROWS).map(([row, chs]) => [row, rowState(chs)])), 'EG-lookup-counters': findings.some(f => f.startsWith('lookupCounters=')) ? 'FAIL' : 'counted' }));
    }
    for (const m of matrix) probes[m.name].close();
    done(findings.length === 0, findings.join(' | '));
  };
}
