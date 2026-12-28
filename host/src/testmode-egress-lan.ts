// The localNetwork part of --test=egress: a fake plugin and listeners on this computer, through the real page, policy, filter and proxy process.
// No device of a real network takes part: the egress process runs with --test-dns, where a name under .lan.invalid answers 192.168.77.1, one under .pub.invalid
// answers a public address, and a connection to 192.168.77.1 goes to 127.0.0.1.
import type { BaseWindow } from 'electron';
import { session } from 'electron';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { Cynod } from './cynod';
import { EgressHost } from './egresshost';
import type { Answer } from './grants';
import { PluginHost, spawnEgressProc } from './plugins';
import { sharedPlugin } from './paths';
import { copyPlugin, mkTemp } from './testmodes';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const until = async (cond: () => boolean | Promise<boolean>, ms: number) => { for (let t = 0; t <= ms; t += 50) { if (await cond()) return true; await sleep(50); } return false; };

// An HTTP listener: `/slow` sends a first part and never ends, `/cached` may be kept for an hour, everything else answers `hi`.
async function web(host: string, port = 0) {
  let hits = 0, open = 0;
  const s = http.createServer((q, r) => {
    hits++;
    if (q.url === '/cached') { r.setHeader('Cache-Control', 'max-age=3600'); r.end('kept'); return; }
    if (q.url !== '/slow') { r.end('hi'); return; }
    open++;
    r.on('close', () => { open--; });
    r.write('part');
  });
  await new Promise<void>((ok, no) => { s.once('error', no); s.listen(port, host, ok); });
  return { port: (s.address() as AddressInfo).port, hits: () => hits, open: () => open, close: () => { s.closeAllConnections(); s.close(); } };
}

export async function lanCheck(win: BaseWindow, cynod: Cynod): Promise<string[]> {
  const bad: string[] = [];
  let checks = 0;
  const expect = (label: string, got: unknown, want: unknown) => { checks++; if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(`lan: ${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); };
  const lines: string[] = [];
  const log = console.log;
  const undo: (() => void)[] = [];
  try {
    const v4 = await web('127.0.0.1'), v6 = await web('::1'), callback = await web('127.0.0.1');
    undo.push(v4.close, v6.close, callback.close);
    // Listeners of an undeclared host on the port of a declared IPv6 origin: the page policy names the port with any host (plugincsp.ts), so it does not stop these.
    const other = await web('127.0.0.1', v6.port);
    undo.push(other.close);
    const udp = dgram.createSocket('udp4');
    let datagrams = 0;
    udp.on('message', () => { datagrams++; });
    await new Promise<void>((ok, no) => { udp.once('error', no); udp.bind(0, '127.0.0.1', ok); });
    undo.push(() => udp.close());
    const egress = new EgressHost(() => spawnEgressProc(['--test-dns']));
    undo.push(() => egress.stopAll());
    egress.reserve([callback.port]);
    const b = { x: 0, y: 0, width: 10, height: 10 };
    const A = 'dev.evecyno.eg-lan-a', B = 'dev.evecyno.eg-lan-b', C = 'dev.evecyno.eg-lan-c';
    const plugin = (id: string, permissions: object) => {
      const dir = copyPlugin(sharedPlugin('dev.evecyno.lan'), id), f = path.join(dir, 'plugin.json');
      fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), permissions }));
      return dir;
    };
    let answer: Answer = { decision: 'allow' };
    const store = mkTemp('evecyno-lan-');
    const host = new PluginHost(win, cynod, () => {}, { egress, grantsFile: path.join(store, 'grants.json'), prompter: { ask: async () => answer } });
    const page = (h: PluginHost, id: string) => ({
      get: (o: string, p = '/', cache = 'no-store') => h.evalIn(id, `__lan.get(${JSON.stringify(o + p)}, ${JSON.stringify(cache)})`),
      img: (url: string) => h.evalIn(id, `__lan.img(${JSON.stringify(url)})`),
      wt: (url: string) => h.evalIn(id, `__lan.wt(${JSON.stringify(url)})`),
      denial: (o: string) => h.evalIn(id, `__lan.denial(${JSON.stringify(o)})`),
      read: (k: string) => h.evalIn(id, `__lan.${k}`) as Promise<string>,
      slow: (o: string) => h.evalIn(id, `__lan.slow(${JSON.stringify(o + '/slow')})`),
    });

    // The second plugin first: its proxy port goes into the first one's manifest.
    if (!(await host.open(plugin(B, { network: ['https://b.pub.invalid'] }), b))) throw new Error('the second plugin did not open');
    const LOCAL = [`http://localhost:${v4.port}`, `http://nas.lan.invalid:${v4.port}`, `http://192.168.77.1:${v4.port}`, `http://[::1]:${v6.port}`];
    const TLS = `https://nas.lan.invalid:${v4.port}`, PUB = `http://www.pub.invalid:${v4.port}`;
    const OWN = [`http://localhost:${callback.port}`, `http://127.0.0.1:${callback.port}`, `http://localhost:${host.proxyPort(B)}`];
    console.log = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); log(...a); };
    undo.push(() => { console.log = log; });
    const QUIC6 = `https://[::1]:${udp.address().port}`, dirA = plugin(A, { network: [...LOCAL, TLS, PUB, ...OWN, QUIC6], localNetwork: true });
    if (!(await host.open(dirA, b))) throw new Error('the plugin did not open');
    const p = page(host, A);

    const allOff = async (when: string) => {
      const before = v4.hits() + v6.hits() + callback.hits();
      for (const o of LOCAL) { expect(`${when}: ${o} is refused`, await p.get(o), '403'); expect(`${when}: ${o} reason`, await p.denial(o), 'not_granted'); }
      expect(`${when}: https to a private address is refused`, await p.get(TLS), 'failed'); expect(`${when}: https to a private address, reason`, await p.denial(TLS), 'not_granted');
      expect(`${when}: http to a public name is refused`, await p.get(PUB), '403'); expect(`${when}: http to a public name, reason`, await p.denial(PUB), 'public_http');
      for (const o of OWN) { expect(`${when}: ${o} (a listener of the app) is refused`, await p.get(o), '403'); expect(`${when}: ${o} reason`, await p.denial(o), 'app_listener'); }
      expect(`${when}: no request reached a listener`, v4.hits() + v6.hits() + callback.hits() - before, 0);
    };
    await allOff('switch off');

    // On: a new page and a new proxy, and every local form answers.
    const boot0 = await p.read('boot'), port0 = host.proxyPort(A);
    answer = { decision: 'allow', turnedOn: { localNetwork: true } };
    expect('turning the switch on', await host.registry.allowOptional(A, { localNetwork: true }, 'user'), 'granted');
    const boot1 = await p.read('boot'), port1 = host.proxyPort(A);
    expect('the switch on starts a new page and a new proxy', [boot1 !== boot0, port1 !== port0 && port1 > 0], [true, true]);
    for (const o of LOCAL) { expect(`switch on: ${o} answers`, await p.get(o), '200 hi'); expect(`switch on: ${o} has no denial`, await p.denial(o), null); }
    for (const o of OWN) { expect(`switch on: ${o} (a listener of the app) stays refused`, await p.get(o), '403'); expect(`switch on: ${o} reason`, await p.denial(o), 'app_listener'); }
    expect('switch on: nothing reached the sign-in callback', callback.hits(), 0);
    expect('switch on: http to a public name stays refused', await p.get(PUB), '403'); expect('switch on: http to a public name, reason', await p.denial(PUB), 'public_http');
    expect('switch on: an address on the same port that is not in the manifest is refused', await p.get(`http://[::2]:${v6.port}`), 'failed');

    // The policy source of an IPv6 origin holds any host on its port. An undeclared host there is stopped by the filter (<img>) and by Chromium, which opens no
    // WebTransport while a proxy is set.
    const refused = host.blockedCount(A);
    expect('switch on: an <img> from an undeclared host on the port of an IPv6 origin fails', await p.img(`http://127.0.0.1:${v6.port}/x.png`), 'failed');
    expect('switch on: the filter refused the <img>', host.blockedCount(A) - refused, 1);
    expect('switch on: a WebTransport to an undeclared host on the port of an IPv6 origin fails', await p.wt(`https://127.0.0.1:${udp.address().port}/`), 'failed');
    await sleep(500); // a datagram would be on its way
    expect('switch on: the page policy refused neither, and nothing reached the undeclared host', [await p.read('violations'), other.hits(), datagrams], [0, 0, 0]);

    // A reply that the HTTP cache may keep: the second fetch does not reach the listener.
    const kept = v4.hits();
    expect('switch on: a reply with max-age', [await p.get(LOCAL[0], '/cached', 'default'), await p.get(LOCAL[0], '/cached', 'default'), v4.hits() - kept], ['200 kept', '200 kept', 1]);

    // Off during a response that does not end: the connection to the listener ends, and the new page is refused again.
    await p.slow(LOCAL[0]);
    expect('the slow response began', await until(async () => (await p.read('first')) === 'part' && v4.open() === 1, 3000), true);
    await host.registry.declineOptional(A, { localNetwork: true });
    expect('the switch off ends the open response', await until(() => v4.open() === 0, 3000), true);
    expect('the switch off starts a new page', (await p.read('boot')) !== boot1, true);
    const hits1 = v4.hits();
    expect('switch off again: the kept reply is gone', [await p.get(LOCAL[0], '/cached', 'default'), await p.denial(LOCAL[0]), v4.hits() - hits1], ['403', 'not_granted', 0]);
    await allOff('switch off again');
    host.unload(A);
    const mine = () => lines.filter(l => l.includes(A));
    const stops = () => mine().filter(l => l.startsWith(`EGRESS_DENIED ${A} `));
    await until(() => stops().length === 3, 3000);
    // `not_declared` is left out: Chromium itself asks for redirector.gvt1.com in a new session, at a time of its own. Each request of the page is named in the manifest.
    expect('each stop logs the refusals as reasons with counts', stops().map(l => l.slice(`EGRESS_DENIED ${A} `.length).split(' ').filter(x => !x.startsWith('not_declared=')).sort()),
      [['app_listener=3', 'not_granted=5', 'public_http=1'], ['app_listener=3', 'public_http=1'], ['app_listener=3', 'not_granted=6', 'public_http=1']]);
    expect('no log line names a host the proxy judged', lines.filter(l => /invalid|localhost|192\.168\.77|::1/.test(l)), []);

    // A cache that cannot be cleared: the plugin does not start with the switch off.
    const ses = session.fromPartition(`persist:plugin-${A}`), clear = ses.clearCache;
    let asked = 0;
    ses.clearCache = async () => { asked++; throw new Error('test: the cache is not cleared'); };
    try { expect('a failed cache clear stops the start', [await host.open(dirA, b).then(Boolean, () => false), asked > 0, host.proxyPort(A) > 0], [false, true, false]); }
    finally { ses.clearCache = clear; }
    host.unload(A);
    host.unload(B);

    // A permissions file edited by hand: the flag and a local origin for a plugin whose manifest has no localNetwork. It gets neither.
    const file = path.join(mkTemp('evecyno-lan-'), 'grants.json');
    const rec = JSON.parse(fs.readFileSync(path.join(store, 'grants.json'), 'utf8')) as { version: number; plugins: Record<string, { pluginId: string; granted: { network: string[]; flags: Record<string, boolean> } }> };
    const c = rec.plugins[C] = structuredClone(rec.plugins[B]);
    c.pluginId = C; c.granted.network.push(LOCAL[0]); c.granted.flags.localNetwork = true;
    fs.writeFileSync(file, JSON.stringify(rec));
    const edited = new PluginHost(win, cynod, () => {}, { egress, grantsFile: file, prompter: { ask: async () => ({ decision: 'deny' }) } });
    const held = edited.grants.get(C)?.granted;
    expect('the edited file is read as written', [held?.flags.localNetwork, held?.network.includes(LOCAL[0])], [true, true]);
    if (!(await edited.open(plugin(C, { network: ['https://b.pub.invalid'] }), b))) throw new Error('the plugin of the edited file did not open');
    const q = page(edited, C), hits = v4.hits();
    expect('edited file: the local origin is refused in the page', await q.get(LOCAL[0]), 'failed');
    expect('edited file: the origin is not one of the manifest', await q.denial(LOCAL[0]), 'error:bad_params');
    expect('edited file: nothing reached the listener', v4.hits() - hits, 0);
    edited.unload(C);
  } catch (e) { bad.push(`lan: threw ${(e as Error).message}`); }
  finally { for (const u of undo.reverse()) u(); }
  console.log(bad.length ? 'LAN_FAIL' : `LAN_OK ${checks} checks`, bad.join('; '));
  return bad;
}
