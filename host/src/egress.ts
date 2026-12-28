// Egress choke point for plugin partitions (no Electron import: node-testable).
// Every plugin session is pointed at a host-owned HTTP proxy on 127.0.0.1 (ephemeral port, one per plugin). The proxy
// tunnels CONNECT only to the exact host:port pairs of the granted https origins, forwards absolute-URI requests only to those of the
// granted http ones, and answers 403 to everything else. It never resolves a denied host and never decrypts TLS. 'deny' refuses everything
// (plugins then reach the network only via a host API). Addresses on this computer and the local network are reachable only with the
// plugin's localNetwork grant (`lan`), and the app's own listeners never (ReservedPorts).
// The proxies run in their own process, never in the main process: egress-proc.ts hosts them, main reaches them only
// through EgressHost (egresshost.ts), and nothing in main's require graph loads this file (PK-egress-not-in-main). Nothing a
// plugin sends may throw out of a proxy all the same (permanent error handlers, bounded tunnels, idle timeouts, bounded event
// log): that process is shared by every plugin, and its end stops the network of all of them.
import dns from 'node:dns';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import { pipeline } from 'node:stream';
import { CALLBACK_PORT } from './authurl';
import { EGRESS_THREADPOOL_SIZE } from './egresspool';
import { embedded4, ipv6Bytes, isGlobalUnicast, isTeredo } from './ipclass';

export { isGlobalUnicast }; // the address policy: without the localNetwork grant only global unicast is reachable

export type EgressMode = 'off' | 'deny' | 'allow' | 'dead';
/** The plugin's localNetwork state: granted, declared but not granted, or not declared. */
export type Lan = 'granted' | 'off' | 'none';
/**
 * Why a request got a 403: the origin is not granted (or with the other scheme); it is local and localNetwork is off, or not declared; it
 * is one of the app's own listeners; it is http and has a public address; no address; over a limit.
 */
export type Reason = 'not_declared' | 'not_granted' | 'blocked_private_address' | 'app_listener' | 'public_http' | 'unresolvable' | 'busy';
export type ProxyEvent = { kind: 'connect' | 'http'; target: string; allowed: boolean; reason?: Reason };

export const MAX_TUNNELS = 64;          // open tunnels and plain-http requests per plugin
export const MAX_PENDING = 32;          // requests waiting for DNS or the upstream handshake per plugin (see reach())
export const TUNNEL_IDLE_MS = 120_000;  // a tunnel with no traffic for this long is closed
export const CONNECT_ATTEMPT_MS = 3_000; // one address may take this long to connect when another one is left to try
export const MAX_EVENTS = 500;          // ring buffer of recorded events

// ---- DNS lookups --------------------------------------------------------------------------------------------------------------
// dns.lookup runs getaddrinfo on libuv's thread pool, shared by every plugin's proxy in this process (nothing else here uses the pool),
// and libuv runs at most (threads + 1) / 2 getaddrinfo calls at once (egresspool.ts). A lookup holds its slot until the system resolver
// answers, and nothing can cancel it. So in-flight lookups are capped, not just CONNECTs, and a lookup counts until it settles, whatever
// happened to the CONNECT that started it. A CONNECT whose new lookup is over a cap waits in a queue (LookupPool) until a slot frees.
export const MAX_LOOKUPS_TOTAL = Math.floor((EGRESS_THREADPOOL_SIZE + 1) / 2); // in flight in this process: what libuv runs at once, so
                                                                                // an admitted lookup never waits behind a hung one (8)
export const MAX_LOOKUPS = Math.floor(MAX_LOOKUPS_TOTAL / 2); // in flight per plugin id: half, so one plugin whose names hang never
                                                              // holds every slot (4)
export const LOOKUP_TIMEOUT_MS = 10_000; // a CONNECT still waiting for a slot or a lookup by then is answered 403 (see reach())
export type Lookup = (host: string) => Promise<dns.LookupAddress[]>;
export const systemLookup: Lookup = host => dns.promises.lookup(host, { all: true });

/** One plugin's view of the process's LookupPool (`LookupPool.forPlugin`). */
export type PluginLookups = {
  /**
   * Calls `go` with the lookup of `host`: at once when this plugin has one in flight for that name (it is shared) or a slot is free,
   * else when a slot frees, in arrival order. Returns `leave`, which takes a request that still waits out of the queue (a no-op once
   * `go` ran).
   */
  enter(host: string, go: (lookup: Promise<dns.LookupAddress[]>) => void): () => void;
};
type Waiter = { id: string; host: string; go: (lookup: Promise<dns.LookupAddress[]>) => void };

// The lookups of one process (egress-proc.ts holds one for every proxy it runs). Counted per plugin id, not per proxy: a plugin that is
// stopped and started again gets a new proxy, but its hung lookups still hold their slots, so it gets no fresh MAX_LOOKUPS until they
// settle. One lookup per name and plugin at a time: that plugin's CONNECTs to a name whose lookup is in flight share it.
export class LookupPool {
  private total = 0;
  private inFlight = new Map<string, Map<string, Promise<dns.LookupAddress[]>>>(); // plugin id -> name -> its lookup
  // Requests over a cap, oldest first. After every drain none of them can start (a slot frees only when a lookup settles, and that
  // drains), so a new request that can start does not pass anyone it should wait behind.
  private queue: Waiter[] = [];
  constructor(private lookup: Lookup = systemLookup) {}

  forPlugin(id: string): PluginLookups {
    return {
      enter: (host, go) => {
        const w: Waiter = { id, host, go };
        if (!this.admit(w)) this.queue.push(w);
        return () => { const i = this.queue.indexOf(w); if (i >= 0) this.queue.splice(i, 1); };
      },
    };
  }
  /** Lookups in flight: in the process, or of one plugin id. */
  inFlightCount(id?: string): number { return id === undefined ? this.total : this.inFlight.get(id)?.size ?? 0; }
  /** Requests waiting for a slot. */
  queued(): number { return this.queue.length; }

  private admit(w: Waiter): boolean {
    let lookup = this.inFlight.get(w.id)?.get(w.host);
    if (!lookup) {
      if (this.inFlightCount(w.id) >= MAX_LOOKUPS || this.total >= MAX_LOOKUPS_TOTAL) return false;
      lookup = this.start(w.id, w.host);
    }
    w.go(lookup);
    return true;
  }

  // The slots (the plugin's and the process's) are freed when the system resolver answers, whatever became of the CONNECTs, and also
  // after their proxy stopped: the thread is held until then. Then the queue is drained in order.
  private start(id: string, host: string): Promise<dns.LookupAddress[]> {
    const mine = this.inFlight.get(id) ?? new Map<string, Promise<dns.LookupAddress[]>>();
    this.inFlight.set(id, mine);
    this.total++;
    let p: Promise<dns.LookupAddress[]>;
    try { p = Promise.resolve(this.lookup(host)); } catch (e) { p = Promise.reject(e); }
    const tracked = p.finally(() => {
      this.total--;
      mine.delete(host);
      if (!mine.size && this.inFlight.get(id) === mine) this.inFlight.delete(id);
      this.queue = this.queue.filter(w => !this.admit(w));
    });
    mine.set(host, tracked);
    return tracked;
  }
}

// host:port of an http or https origin, with the scheme's default port.
export function hostPortOf(origin: string): string {
  const u = new URL(origin);
  return `${u.hostname}:${u.port || (u.protocol === 'https:' ? '443' : '80')}`.toLowerCase();
}

// A watch matches the exact target or the same target followed by ' (reason)', ':port' or '.suffix' - never a longer
// number ("127.0.0.1:123" must not match "127.0.0.1:1234").
export function matchesTarget(target: string, watch: string): boolean {
  const t = target.toLowerCase(), w = watch.toLowerCase();
  return t === w || (t.startsWith(w) && [' ', ':', '.'].includes(t[w.length]));
}

// What EGRESS_PROXY_ERROR logs for an error: its class name, Node's code and its syscall, each only in the shape Node gives it
// (RangeError ERR_SOCKET_BAD_PORT, Error ECONNREFUSED connect). Never the message: a Node error message names the target it failed on
// (connect ECONNREFUSED 10.0.0.5:8443, getaddrinfo ENOTFOUND <name>, a bad port), a plugin chose that target, and this process's stderr
// reaches eve-cyno.log. Never throws.
export function errorTag(e: unknown): string {
  try {
    if (!(e instanceof Error)) return 'non-error';
    const { code, syscall } = e as NodeJS.ErrnoException;
    return [/^[A-Za-z][A-Za-z0-9]{0,39}$/.test(e.name) ? e.name : 'Error',
      typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,59}$/.test(code) ? code : '',
      typeof syscall === 'string' && /^[a-z][A-Za-z0-9]{0,29}$/.test(syscall) ? syscall : ''].filter(Boolean).join(' ');
  } catch { return 'non-error'; } // a throwing getter
}

// ---- the app's own listeners ---------------------------------------------------------------------------------------------------------
// With the localNetwork grant a plugin may reach this computer, but never the app's own services on it: every plugin's proxy (one plugin
// would get another one's hosts), cynod's sign-in callback, and the debug ports main names. They are known by port; see EgressProxy.own.
// The list of files that open a listener is held by selftest-egress (LAN-listeners).
export class ReservedPorts {
  private held = new Map<object, number>(); // by owner: a proxy that closes late never frees the port a newer proxy already got
  private fixed = new Set<number>([CALLBACK_PORT]);
  hold(owner: object, port: number): void { this.held.set(owner, port); }
  release(owner: object): void { this.held.delete(owner); }
  /** The ports main named (replaces the ones it named before). The default sign-in callback port stays in any case. */
  setFixed(ports: readonly number[]): void { this.fixed = new Set([CALLBACK_PORT, ...ports]); }
  has(port: number): boolean { return this.fixed.has(port) || [...this.held.values()].includes(port); }
}

const interfaceAddresses = (): string[] => Object.values(os.networkInterfaces()).flatMap(l => (l ?? []).map(i => i.address));

// One address in every form it can be compared by: its canonical bytes, and the IPv4 address an IPv6 one carries. Empty: not an address.
function formsOf(ip: string): string[] {
  if (net.isIPv4(ip)) return [ip];
  const b = ipv6Bytes(ip);
  if (!b) return [];
  const v4 = embedded4(b);
  return v4 ? [b.join(), v4] : [b.join()];
}
const thisHost4 = new net.BlockList();
thisHost4.addSubnet('127.0.0.0', 8, 'ipv4');
thisHost4.addSubnet('0.0.0.0', 8, 'ipv4'); // 0.0.0.0 connects to this computer; ::1 and :: carry 0.0.0.1 and 0.0.0.0
// True if a connection to `ip` ends on this computer. Text that is not an address counts as this computer (fail closed).
function isThisComputer(ip: string, interfaces: string[]): boolean {
  const forms = formsOf(ip);
  return !forms.length || forms.some(f => net.isIPv4(f) && thisHost4.check(f, 'ipv4')) || interfaces.some(a => formsOf(a).some(f => forms.includes(f)));
}

// ---- plain-http forwarding ---------------------------------------------------------------------------------------------------------
// Headers of one connection, not of the message (RFC 9110 7.6.1), and every Proxy-* one. The ones Connection names go too. `Upgrade` is one
// of them: no protocol switch ever passes this proxy.
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
function endToEnd(raw: string[], alsoDrop: string[] = []): [string, string][] {
  const pairs: [string, string][] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) pairs.push([raw[i], raw[i + 1]]);
  const named = pairs.filter(([k]) => k.toLowerCase() === 'connection').flatMap(([, v]) => v.toLowerCase().split(',').map(t => t.trim()));
  const drop = new Set([...HOP_BY_HOP, ...named, ...alsoDrop]);
  drop.delete('content-length'); // naming the body's length must not turn the body into a second request
  return pairs.filter(([k]) => { const l = k.toLowerCase(); return !drop.has(l) && !l.startsWith('proxy-'); });
}

const sharedLookups = new LookupPool().forPlugin('');

export type EgressProxyOptions = {
  mode: 'deny' | 'allow';
  /** host:port (hostPortOf) of the granted https origins: reached with CONNECT only. */
  https: Set<string>;
  /** host:port of the granted http origins: reached with absolute-URI requests only, and only at non-global addresses. */
  http: Set<string>;
  lan: Lan;
  reserved: ReservedPorts;
  /** egress-proc.ts passes its process's pool for this plugin's id; a proxy built without one shares this module's pool under one id. */
  lookups?: PluginLookups;
  // Seams of the node self-test: the lookup deadline and the limit of one connection attempt, the connection to a checked address, this computer's addresses.
  lookupTimeoutMs?: number;
  connectAttemptMs?: number;
  connect?: (port: number, address: string) => net.Socket;
  interfaces?: () => string[];
};
// One request to reach a granted host, a CONNECT or a plain-http one.
type Ask = {
  kind: 'connect' | 'http';
  key: string;   // host:port, compared with the granted ones
  label: string; // the event's target
  client: net.Socket;
  refuse(): void;             // answers 403
  unreachable(): void;        // no address of the host took the connection
  open(up: net.Socket): void; // connected
};

export class EgressProxy {
  readonly events: ProxyEvent[] = []; // bounded to MAX_EVENTS (oldest dropped); use denied()/tunnelled() for totals
  private nDenied = 0;
  private nTunnelled = 0;
  private server = http.createServer();
  private sockets = new Set<net.Socket>();
  private stopped = false;
  private tunnels = 0; // open CONNECT tunnels and plain-http requests
  private pending = 0;
  // Counters for targets the test registered up front (e.g. "127.0.0.1:<probe port>"); unlike `events` they cannot roll over.
  private watched = new Map<string, { denied: number; allowed: number }>();
  // Why the last request to a granted origin was refused ("http 192.168.1.5:80"). Granted origins only, so the grant bounds it.
  private denials = new Map<string, Reason>();
  private readonly o: Required<EgressProxyOptions>;
  port = 0;
  /** Told of every recorded event, after the counters (egress-proc.ts forwards it to main). A throw in it is ignored. */
  onEvent: ((e: ProxyEvent) => void) | undefined;

  constructor(o: EgressProxyOptions) {
    this.o = {
      ...o, lookups: o.lookups ?? sharedLookups, lookupTimeoutMs: o.lookupTimeoutMs ?? LOOKUP_TIMEOUT_MS,
      connectAttemptMs: o.connectAttemptMs ?? CONNECT_ATTEMPT_MS,
      connect: o.connect ?? ((port, host) => net.connect({ port, host })), interfaces: o.interfaces ?? interfaceAddresses,
    };
    this.server.on('error', e => console.error('EGRESS_PROXY_ERROR', errorTag(e))); // permanent: a listener error must not crash main
    this.server.on('connection', s => {
      this.sockets.add(s);
      s.setMaxListeners(0); // a kept-alive socket carries many requests, each with its own 'close' listener while it runs
      s.on('close', () => this.sockets.delete(s));
      s.on('error', () => {});
    });
    this.server.on('clientError', (_e, s) => s.destroy());
    this.server.on('request', (req, res) => {
      req.on('error', () => {});
      res.on('error', () => {});
      void this.forward(req, res).catch(e => { console.error('EGRESS_PROXY_ERROR', errorTag(e)); req.socket.destroy(); });
    });
    this.server.on('connect', (req, client: net.Socket, head) => {
      // Listeners first, so a socket that errors or closes during the DNS await can never leak an upstream.
      client.on('error', () => {});
      void this.connect(req.url ?? '', client, head).catch(e => { console.error('EGRESS_PROXY_ERROR', errorTag(e)); client.destroy(); });
    });
  }

  start(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        this.port = (this.server.address() as net.AddressInfo).port;
        this.o.reserved.hold(this, this.port); // before anyone is told the port
        resolve(this.port);
      });
    });
  }

  /** Ends every connection, on both sides; a lookup that ends later connects nowhere. Safe to call twice. */
  stop() {
    this.stopped = true;
    this.server.close(() => this.o.reserved.release(this));
    for (const s of this.sockets) s.destroy();
  }

  denied(): number { return this.nDenied; }
  tunnelled(): number { return this.nTunnelled; }
  pendingConnects(): number { return this.pending; }
  watch(prefix: string) { if (!this.watched.has(prefix.toLowerCase())) this.watched.set(prefix.toLowerCase(), { denied: 0, allowed: 0 }); }
  watchedCount(prefix: string) { return this.watched.get(prefix.toLowerCase()) ?? { denied: 0, allowed: 0 }; }

  /** Why the last request to `origin` was refused; null if it was not (or none was made, or this is no origin). */
  denial(origin: string): Reason | null {
    let u: URL, key: string;
    try { u = new URL(origin); key = hostPortOf(origin); } catch { return null; }
    const kind = u.protocol === 'https:' ? 'connect' : u.protocol === 'http:' ? 'http' : undefined;
    if (!kind || !this.granted(kind, key)) return 'not_declared';
    return this.denials.get(`${kind} ${key}`) ?? null;
  }

  private granted(kind: ProxyEvent['kind'], key: string): boolean {
    return this.o.mode === 'allow' && (kind === 'connect' ? this.o.https : this.o.http).has(key);
  }

  private record(e: ProxyEvent) {
    if (e.allowed) this.nTunnelled++; else this.nDenied++;
    // Plain-http requests arrive as absolute URIs; compare them as host:port like CONNECT targets.
    let t = e.target;
    if (e.kind === 'http') { try { const u = new URL(t); t = `${u.hostname}:${u.port || '80'}`.toLowerCase(); } catch { /* keep as is */ } }
    for (const [prefix, c] of this.watched) if (matchesTarget(t, prefix)) { if (e.allowed) c.allowed++; else c.denied++; }
    this.events.push(e);
    if (this.events.length > MAX_EVENTS) this.events.shift();
    try { this.onEvent?.(e); } catch { /* a listener never changes what the proxy does */ }
  }

  // The app's own listener: a reserved port at an address of this computer. The same port on another machine is not ours. This computer's
  // addresses change (a VPN, a dock), so they are read now, and only for a reserved port.
  private own(addrs: string[], port: number): boolean {
    if (!this.o.reserved.has(port)) return false;
    const mine = this.o.interfaces();
    return addrs.some(a => isThisComputer(a, mine));
  }

  // What the addresses of one lookup (or the literal) forbid, or null. One forbidden answer refuses the request: a name that also answers
  // with an address the plugin may not reach is not a name to trust.
  private judge(addrs: string[], port: number, kind: ProxyEvent['kind']): [Reason, string] | null {
    if (!addrs.length || !addrs.every(a => net.isIP(a))) return ['unresolvable', 'unresolvable'];
    if (this.own(addrs, port)) return ['app_listener', 'app listener'];
    if (this.o.lan !== 'granted' && !addrs.every(isGlobalUnicast)) return [this.o.lan === 'off' ? 'not_granted' : 'blocked_private_address', 'non-global address'];
    if (kind === 'http' && addrs.some(a => isGlobalUnicast(a) || isTeredo(a))) return ['public_http', 'public address over http']; // plain text never leaves the local network
    return null;
  }

  private connect(target: string, client: net.Socket, head: Buffer): Promise<void> {
    const key = target.toLowerCase().slice(0, 300); // plugin-chosen; never resolved unless it is an exact manifest entry
    return this.reach({
      kind: 'connect', key, label: key, client,
      refuse: () => { client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'); },
      unreachable: () => { client.destroy(); },
      open: up => {
        up.once('close', () => client.destroy());
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) up.write(head);
        client.setTimeout(TUNNEL_IDLE_MS, () => client.destroy());
        up.pipe(client); client.pipe(up);
      },
    });
  }

  // One absolute-URI request. Every request is judged by itself, also the later ones on a kept-alive client socket, and gets its own
  // upstream connection.
  private forward(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const label = (req.url ?? '').slice(0, 200);
    // The phrase is always passed: without it writeHead reuses the one an earlier, failed writeHead stored on `res`, and throws again.
    const answer = (status: number) => { res.writeHead(status, http.STATUS_CODES[status] ?? '', { Connection: 'close', 'Content-Length': '0' }).end(); };
    let u: URL | undefined;
    try { u = new URL(req.url ?? ''); } catch { /* relative: not a proxy request */ }
    const url = u?.protocol === 'http:' ? u : undefined;
    return this.reach({
      kind: 'http', key: url ? hostPortOf(url.href) : '', label, client: req.socket,
      refuse: () => answer(403),
      unreachable: () => answer(502),
      open: up => {
        const fail = () => { // runs in event handlers, where a throw would end this process
          up.destroy();
          if (res.writableEnded) return; // answered; the rest of the request body goes nowhere (below)
          try { if (res.headersSent) res.destroy(); else answer(502); } catch { res.destroy(); }
        };
        // On `up`, which is connected to the checked address: no agent, so no second lookup, no reuse and no HTTP_PROXY.
        const out = http.request({ method: req.method, path: url!.pathname + url!.search, setHost: false, createConnection: () => up });
        out.on('error', fail);
        out.on('close', () => { if (!res.headersSent) fail(); });
        out.on('response', back => {
          if (/[\x00-\x08\x0a-\x1f\x7f]/.test(back.statusMessage ?? '')) { fail(); return; } // not an HTTP answer
          const status = back.statusCode ?? 502;
          try {
            res.writeHead(status, http.STATUS_CODES[status] ?? '', endToEnd(back.rawHeaders).flat()); // never the upstream's own phrase
          } catch { fail(); return; } // a status or header Node does not send on
          pipeline(back, res, () => up.destroy()); // a redirect goes back like any answer: the page asks again, and is judged again
        });
        for (const [k, v] of endToEnd(req.rawHeaders, ['host', 'expect'])) out.appendHeader(k, v);
        out.setHeader('Host', url!.host); // what was checked, not what the client's header says
        out.setHeader('Connection', 'close');
        if (req.headers['transfer-encoding'] !== undefined) out.setHeader('Transfer-Encoding', 'chunked');
        res.once('finish', () => { req.unpipe(out); req.resume(); });
        req.pipe(out);
      },
    });
  }

  // Checks one request and connects it: grant, limits, one lookup, the addresses, then the checked literal(s). Nothing looks the name up
  // again, so a resolver that changes its answer cannot move the connection.
  private async reach(q: Ask): Promise<void> {
    const { client, key } = q;
    const deny = (reason: Reason, why: string) => {
      if (this.granted(q.kind, key)) this.denials.set(`${q.kind} ${key}`, reason); // before the 403, so a page that asks why finds it
      this.record({ kind: q.kind, target: q.kind === 'connect' ? `${q.label} (${why})` : q.label, allowed: false, reason });
      q.refuse();
    };
    if (!this.granted(q.kind, key)) return deny('not_declared', 'not in manifest');
    const i = key.lastIndexOf(':');
    const host = key.slice(0, i).replace(/^\[|\]$/g, '');
    const port = Number(key.slice(i + 1));
    const named = !net.isIP(host);
    // A request waiting for a lookup slot (LookupPool) counts here too, so MAX_PENDING bounds this plugin's queue as well.
    if (this.tunnels + this.pending >= MAX_TUNNELS || this.pending >= MAX_PENDING) return deny('busy', 'too many tunnels');
    this.pending++;
    // http.Server keeps a CONNECT's socket half-open: while it is pending a client FIN would not emit 'close' and the slot
    // would leak. Once the tunnel is open the listener is removed again, so a client may half-close after its request.
    const onEnd = () => client.destroy();
    if (q.kind === 'connect') client.once('end', onEnd);
    let up: net.Socket | undefined;
    // The request leaves `pending` when it is done (connected, refused, client or upstream gone) AND its lookup, if one started for
    // it, has settled: a client that aborts during the lookup does not free its slot while the lookup still holds a pool thread.
    // A request still waiting for a lookup slot holds no thread: its client's close takes it out of the queue and frees its slot.
    let finished = false, started = false, resolving = false, released = false, connected = false;
    const release = () => { if (finished && !resolving && !released) { released = true; this.pending--; } };
    const done = () => { finished = true; if (!connected) client.off('close', onClose); release(); };
    let leave = () => {}, wake = () => {};
    const onClose = () => { leave(); if (!started) wake(); done(); up?.destroy(); };
    client.once('close', onClose);
    try {
      let addrs = [host];
      if (named) {
        // One deadline covers the wait for a slot and the lookup. getaddrinfo cannot be cancelled, so at the deadline a request still
        // queued leaves the queue (403 `dns busy`), and one whose lookup runs gets the same 403 as a failed lookup (`unresolvable`):
        // the late answer is dropped (never connected to, never recorded), and the request's pending slot and the lookup's slots stay
        // held until the lookup really settles. Freeing them at the deadline would let a plugin whose names hang start new lookups
        // while the old ones still hold their threads: the pool starvation the caps prevent.
        let timer: NodeJS.Timeout | undefined;
        const timedOut = new Promise<null>(r => { wake = () => r(null); timer = setTimeout(() => { leave(); r(null); }, this.o.lookupTimeoutMs); });
        const admitted = new Promise<{ lookup: Promise<dns.LookupAddress[]> }>(r => {
          leave = this.o.lookups.enter(host, lookup => {
            started = resolving = true;
            const settle = () => { resolving = false; release(); };
            void lookup.then(settle, settle); // registered before the race below, so it runs first when the lookup settles
            r({ lookup });
          });
        });
        let found: dns.LookupAddress[] | null;
        try {
          const a = await Promise.race([admitted, timedOut]);
          found = a && await Promise.race([a.lookup, timedOut]);
        } catch { done(); return deny('unresolvable', 'unresolvable'); } finally { clearTimeout(timer); }
        if (!found) { done(); return started ? deny('unresolvable', 'unresolvable') : client.destroyed ? undefined : deny('busy', 'dns busy'); }
        addrs = found.map(f => f.address);
      }
      const no = this.judge(addrs, port, q.kind);
      if (no) { done(); return deny(...no); }
      this.denials.delete(`${q.kind} ${key}`);
      // With the grant the addresses are tried in order (localhost is often ::1 first, with a server on 127.0.0.1 only); without it, as
      // always, the first one. Only the last one may take the idle time to connect: one that never answers must not hold up the next.
      const tries = this.o.lan === 'granted' ? addrs : addrs.slice(0, 1);
      for (const [n, addr] of tries.entries()) {
        if (this.stopped || client.destroyed || client.readableEnded) { done(); return; }
        if (this.own(addrs, port)) { done(); return deny('app_listener', 'app listener'); } // again: one of our listeners may have started since
        const opened = await new Promise<boolean>(settled => {
          const u = this.o.connect(port, addr);
          up = u;
          u.on('error', () => {}); // 'close' follows
          u.setTimeout(n < tries.length - 1 ? this.o.connectAttemptMs : TUNNEL_IDLE_MS, () => u.destroy());
          u.once('close', () => { if (connected) { this.tunnels--; client.off('close', onClose); } else settled(false); });
          u.once('connect', () => {
            connected = true;
            u.setTimeout(TUNNEL_IDLE_MS); // keeps the callback above
            client.off('end', onEnd);
            done();
            this.tunnels++;
            this.record({ kind: q.kind, target: q.label, allowed: true });
            try { q.open(u); } catch (e) { console.error('EGRESS_PROXY_ERROR', errorTag(e)); u.destroy(); client.destroy(); }
            settled(true);
          });
        });
        if (opened) return;
      }
      done();
      if (!client.destroyed) q.unreachable();
    } catch (e) {
      leave(); done(); up?.destroy(); client.destroy();
      throw e;
    }
  }
}
