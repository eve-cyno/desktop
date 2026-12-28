// Node-only self-test of the provider side of the plugin preload (hold queue, error codes, failed sends): the compiled preload
// runs in a `vm` context with a stubbed `electron`, a fake port and a fake clock: node dist/selftest-preload.js
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { exceedsBytes } from './sizecap';
import { HOST_API } from './manifest';
import { selftest } from './selfcheck';

const suite = selftest('preload');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const tick = () => new Promise<void>(r => setImmediate(r));
const ticks = async () => { for (let i = 0; i < 5; i++) await tick(); };

type Posted = { id?: number; ready?: boolean; method?: string; params?: { callId?: string; result?: unknown; error?: { code: string; message: string } } };
type Handle = (iface: string, method: string, fn: (p: unknown, consumer: string) => unknown) => void;

// Loads the preload fresh. `failSend` decides what a `services.result` post does: 'ok', 'throw' (the clone refused it) or
// 'error' (the host answers with an error).
function load(failSend: (n: number) => 'ok' | 'throw' | 'error' = () => 'ok', ns = 'services', hold: (method: string) => boolean = () => false) {
  const posted: Posted[] = [];
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  let onPort: (e: { ports: unknown[] }) => void = () => {};
  let onStorePort: (e: { ports: unknown[] }) => void = () => {};
  let api: { services: { handle: Handle }; commands?: { onCommand(fn: (d: unknown) => void): void }; storage?: { set(p: unknown): Promise<unknown> }; db?: { query(p: unknown): Promise<unknown> } } | undefined;
  let resultPosts = 0;
  const port: { onmessage?: (m: { data: unknown }) => void; postMessage(m: Posted): void; } = {
    postMessage(m) {
      if (m.method !== undefined && hold(m.method)) { posted.push(m); return; }   // the answer comes later, from the test
      if (m.method === 'services.result') {
        const how = failSend(++resultPosts);
        if (how === 'throw') throw new Error('clone');
        posted.push(m);
        queueMicrotask(() => port.onmessage?.({ data: how === 'error' ? { id: m.id, error: { code: 'rate_limited', message: 'x' } } : { id: m.id, result: true } }));
        return;
      }
      posted.push(m);
      queueMicrotask(() => port.onmessage?.({ data: { id: m.id, result: true } }));
    },
  };
  const electron = {
    ipcRenderer: { on: (ch: string, fn: typeof onPort) => { if (ch === 'eve-cyno:port') onPort = fn; else if (ch === 'eve-cyno:store-port') onStorePort = fn; } },
    contextBridge: { exposeInMainWorld: (_n: string, a: typeof api) => { api = a; }, executeInMainWorld: () => {} },
  };
  const file = path.join(__dirname, 'preload-plugin.js');
  const code = `(function (require, exports, process, setTimeout, clearTimeout) {${fs.readFileSync(file, 'utf8')}\n})`;
  const fn = vm.runInNewContext(code) as (...a: unknown[]) => void;
  fn((m: string) => { if (m === 'electron') return electron; throw new Error(`unexpected require ${m}`); }, {},
    { argv: ['x', `--evecyno-ns=${ns}`] },
    (f: () => void, ms: number) => { timers.push({ fn: f, ms, live: true }); return timers.length - 1; },
    (h: number) => { if (timers[h]) timers[h].live = false; });
  onPort({ ports: [port] });
  const invoke = (callId: string, iface = 'i.a', method = 'm', attest: Record<string, unknown> = {}) =>
    port.onmessage?.({ data: { event: 'service.invoke', data: { callId, iface, method, params: { p: callId }, consumer: 'dev.x', ...attest } } });
  const results = () => posted.filter(m => m.method === 'services.result').map(m => m.params!);
  const expire = () => { for (const t of timers) if (t.live) { t.live = false; t.fn(); } };
  const emit = (event: string, data: unknown) => port.onmessage?.({ data: { event, data } });
  const storePort = (): { onmessage?: (m: { data: unknown }) => void; closed: boolean } => {
    const sp = { onmessage: undefined as ((m: { data: unknown }) => void) | undefined, closed: false, start() {}, close() { sp.closed = true; } };
    onStorePort({ ports: [sp] });
    return sp;
  };
  const answerMain = (data: unknown) => port.onmessage?.({ data });
  return { api: () => api!, invoke, results, expire, timers, emit, posted, storePort, answerMain };
}

async function main() {
  {
    // The handler's third argument is the host's attestation; absent or malformed fields mean nobody, not built in and (API 1.32.0) not first-party
    const t = load();
    const seen: unknown[] = [];
    (t.api().services.handle as (i: string, m: string, h: (p: unknown, c: string, x: unknown) => unknown) => void)('i.a', 'm', (_p, _c, x) => { seen.push(x); return 1; });
    t.invoke('a1', 'i.a', 'm', { characterIds: [3, 4], builtIn: true, firstParty: true });
    t.invoke('a2', 'i.a', 'm', { firstParty: false });
    t.invoke('a3', 'i.a', 'm', { characterIds: 'x', builtIn: 'yes' });
    t.invoke('a4', 'i.a', 'm', { characterIds: [1, 'two', 1.5, 5], firstParty: 'yes' });
    await ticks();
    // 1.33.0: none of these carries an egress attestation, so each context fails closed (canSendOut true, every path)
    const all = ',"canSendOut":true,"egress":["account","ai","network","provides","services"]';
    check('P-H14-handler-context', JSON.stringify(seen) === `[{"characterIds":[3,4],"builtIn":true,"firstParty":true${all}},{"characterIds":[],"builtIn":false,"firstParty":false${all}},{"characterIds":[],"builtIn":false,"firstParty":false${all}},{"characterIds":[1,5],"builtIn":false,"firstParty":false${all}}]`, JSON.stringify(seen));
  }
  {
    // 1.23.0: the gesture grant reaches the handler's context only when it has the host's shape (ug_ and 32 hex)
    const t = load();
    const seen: unknown[] = [];
    (t.api().services.handle as (i: string, m: string, h: (p: unknown, c: string, x: unknown) => unknown) => void)('i.a', 'm', (_p, _c, x) => { seen.push(x); return 1; });
    const g = 'ug_' + '0123456789abcdef'.repeat(2);
    t.invoke('g1', 'i.a', 'm', { gesture: g });
    t.invoke('g2', 'i.a', 'm', { gesture: 'ug_xyz' });
    t.invoke('g3', 'i.a', 'm', { gesture: 5 });
    await ticks();
    const base = { characterIds: [], builtIn: false, firstParty: false, canSendOut: true, egress: ['account', 'ai', 'network', 'provides', 'services'] };
    check('P-gesture-context', JSON.stringify(seen) === JSON.stringify([{ ...base, gesture: g }, base, base]), JSON.stringify(seen));
  }
  {
    // 1.33.0 (2026-12-07): exactly five paths. All five arrive as sent; in-game chat, fitting writes, the clipboard and files are no path,
    // so a list naming one of them is malformed and fails closed to the five
    const t = load();
    const seen: { canSendOut?: unknown; egress?: unknown }[] = [];
    (t.api().services.handle as (i: string, m: string, h: (p: unknown, c: string, x: unknown) => unknown) => void)('i.a', 'm', (_p, _c, x) => { seen.push(x as { canSendOut?: unknown; egress?: unknown }); return 1; });
    const five = ['account', 'ai', 'network', 'provides', 'services'];
    t.invoke('c1', 'i.a', 'm', { canSendOut: true, egress: five });
    t.invoke('c2', 'i.a', 'm', { canSendOut: true, egress: ['chat'] });
    t.invoke('c3', 'i.a', 'm', { canSendOut: true, egress: ['account', 'ai', 'chat', 'network', 'provides', 'services'] });
    t.invoke('c4', 'i.a', 'm', { canSendOut: true, egress: ['clipboard'] });
    t.invoke('c5', 'i.a', 'm', { canSendOut: true, egress: ['fitting'] });
    await ticks();
    check('P-egress-five: the five paths arrive as sent; chat, clipboard or fitting in the list fails closed to the five',
      seen.length === 5 && seen.every(x => JSON.stringify(x.egress) === JSON.stringify(five) && x.canSendOut === true), JSON.stringify(seen));
  }
  {
    // 1.33.0: the host's egress attestation reaches the handler's context as sent when it is well formed (canSendOut true exactly when egress
    // is not empty, each path one of the five); the context and its egress list are frozen. A missing, malformed or self-contradicting attestation must never read
    // as "cannot send out": canSendOut is not false and egress is not an empty list (a host older than 1.33 counts as unknown, never as safe).
    const t = load();
    const seen: { canSendOut?: unknown; egress?: unknown }[] = [];
    (t.api().services.handle as (i: string, m: string, h: (p: unknown, c: string, x: unknown) => unknown) => void)('i.a', 'm', (_p, _c, x) => { seen.push(x as { canSendOut?: unknown; egress?: unknown }); return 1; });
    t.invoke('e1', 'i.a', 'm', { canSendOut: true, egress: ['provides'] });
    t.invoke('e2', 'i.a', 'm', { canSendOut: false, egress: [] });
    t.invoke('e3', 'i.a', 'm', { canSendOut: true, egress: ['account', 'ai', 'network', 'provides', 'services'] });
    t.invoke('e4', 'i.a', 'm', {});
    t.invoke('e5', 'i.a', 'm', { canSendOut: false, egress: ['network'] });
    t.invoke('e6', 'i.a', 'm', { canSendOut: false, egress: 'none' });
    t.invoke('e7', 'i.a', 'm', { canSendOut: false, egress: ['disk'] });
    t.invoke('e8', 'i.a', 'm', { canSendOut: false });
    await ticks();
    const [e1, e2, e3, ...bad] = seen;
    check('P-egress-context: a well-formed attestation arrives as sent',
      seen.length === 8 && e1?.canSendOut === true && JSON.stringify(e1.egress) === '["provides"]' && e2?.canSendOut === false && JSON.stringify(e2.egress) === '[]' &&
      e3?.canSendOut === true && JSON.stringify(e3.egress) === '["account","ai","network","provides","services"]', JSON.stringify(seen.slice(0, 3)));
    check('P-egress-fail-closed: a missing, malformed or contradicting attestation never reads as "cannot send out"',
      bad.length === 5 && bad.every(x => x.canSendOut !== false && !(Array.isArray(x.egress) && x.egress.length === 0)), JSON.stringify(bad));
    check('P-egress-frozen: the handler context and its egress list are frozen',
      seen.length === 8 && seen.every(x => Object.isFrozen(x)) && Array.isArray(e1?.egress) && Object.isFrozen(e1.egress) && Object.isFrozen(e2?.egress),
      JSON.stringify(seen.map(x => [Object.isFrozen(x), Array.isArray(x.egress) && Object.isFrozen(x.egress)])));
  }
  {
    const t = load();
    t.invoke('c1');
    await ticks();
    check('P-held-until-handle', t.results().length === 0);
    const seen: unknown[] = [];
    t.api().services.handle('i.a', 'm', (p, consumer) => { seen.push([p, consumer]); return { ok: 1 }; });
    await ticks();
    check('P-late-handle-runs-held', JSON.stringify(seen) === '[[{"p":"c1"},"dev.x"]]' && JSON.stringify(t.results()) === '[{"callId":"c1","result":{"ok":1}}]', JSON.stringify(t.results()));
    t.invoke('c2', 'i.a', 'other'); // another key: held on its own
    t.expire();
    await ticks();
    check('P-expiry-not-found', JSON.stringify(t.results().at(-1)) === '{"callId":"c2","error":{"code":"not_found","message":"no handler"}}', JSON.stringify(t.results().at(-1)));
  }
  {
    const t = load();
    for (let i = 1; i <= 17; i++) t.invoke(`h${i}`);
    await ticks();
    const early = t.results();
    check('P-17th-held-call-not-found', early.length === 1 && early[0].callId === 'h17' && early[0].error?.code === 'not_found', JSON.stringify(early));
    t.api().services.handle('i.a', 'm', () => 1);
    await ticks();
    check('P-16-held-run', t.results().filter(r => r.result === 1).length === 16);
  }
  {
    // Held calls that expire: all answered not_found, and a handle() after that does not run them.
    const t = load();
    t.invoke('e1'); t.invoke('e2');
    t.expire();
    await ticks();
    let ran = 0;
    t.api().services.handle('i.a', 'm', () => { ran++; return 1; });
    await ticks();
    check('P-expired-not-run', ran === 0 && t.results().length === 2 && t.results().every(r => r.error?.code === 'not_found'));
  }
  {
    // A result that cannot be sent (the clone refuses it, or the host answers with an error) is answered with `internal`.
    for (const how of ['throw', 'error'] as const) {
      const t = load(n => (n === 1 ? how : 'ok'));
      t.api().services.handle('i.a', 'm', () => ({ any: 1 }));
      t.invoke('f1');
      await ticks();
      const last = t.results().at(-1);
      check(`P-failed-send-${how}`, last?.callId === 'f1' && last.error?.code === 'internal' && last.error.message === 'result could not be sent', JSON.stringify(t.results()));
    }
    // If the error answer fails too, it stops there (no loop).
    const t = load(() => 'error');
    t.api().services.handle('i.a', 'm', () => 1);
    t.invoke('g1');
    await ticks();
    check('P-failed-send-no-loop', t.results().length === 2, String(t.results().length));
  }
  {
    // Error codes a handler may return: the four pass-through codes; anything else, or a code over 64 characters, is `internal`.
    const t = load();
    const codes = ['bad_params', 'not_found', 'unavailable', 'internal', 'not_permitted', 'timeout', 'x'.repeat(65), 'bad_params'.padEnd(70, 'x')];
    t.api().services.handle('i.a', 'm', p => { const i = Number((p as { p: string }).p.slice(1)); throw { code: codes[i], message: 'm'.repeat(300) }; });
    codes.forEach((_c, i) => t.invoke(`k${i}`));
    await ticks();
    const got = t.results().sort((a, b) => Number(a.callId!.slice(1)) - Number(b.callId!.slice(1))).map(r => r.error?.code);
    check('P-error-codes', JSON.stringify(got) === JSON.stringify(['bad_params', 'not_found', 'unavailable', 'internal', 'internal', 'internal', 'internal', 'internal']) &&
      t.results().every(r => (r.error?.message.length ?? 0) === 200), JSON.stringify(got));
    const plain = load();
    plain.api().services.handle('i.a', 'm', () => { throw new Error('boom'); });
    plain.invoke('z1');
    await ticks();
    check('P-plain-error-internal', plain.results()[0]?.error?.code === 'internal');
  }
  {
    // The host's activation waits for the preload: once the port is connected it posts exactly {ready:true}, once.
    const t = load();
    await ticks();
    const ready = t.posted.filter(m => m.ready !== undefined);
    check('P-ready-posted', ready.length === 1 && JSON.stringify(ready[0]) === '{"ready":true}' && t.posted[0] === ready[0], JSON.stringify(t.posted));
  }
  {
    // A command that arrives before the page registers onCommand is held for the first listener, once, and expires.
    const t = load(() => 'ok', 'commands');
    t.emit('command', { id: 'a' });
    t.emit('command', { id: 'b' });
    const seen: unknown[] = [];
    t.api().commands!.onCommand(d => seen.push(d));
    t.emit('command', { id: 'c' });
    check('P-command-held', JSON.stringify(seen) === '[{"id":"a"},{"id":"b"},{"id":"c"}]', JSON.stringify(seen));
    const late = load(() => 'ok', 'commands');
    late.emit('command', { id: 'x' });
    late.expire();
    const got: unknown[] = [];
    late.api().commands!.onCommand(d => got.push(d));
    check('P-command-held-expires', got.length === 0);
    const many = load(() => 'ok', 'commands');
    for (let i = 0; i < 20; i++) many.emit('command', { id: `m${i}` });
    const n: unknown[] = [];
    many.api().commands!.onCommand(d => n.push(d));
    check('P-command-held-cap', n.length === 16, String(n.length));
  }
  {
    // The inbound size cap: params that serialise to more than 2 MiB never leave the page (`too_large`); the cap is the host's
    // (sizecap.ts), and the preload's copy of the walk must agree with it on every input of this table.
    const t = load(() => 'ok', 'storage');
    const MiB = 1024 * 1024;
    const mk = (): [string, unknown, boolean][] => {
      const cyc: Record<string, unknown> = {}; cyc.self = cyc;
      return [
        ['string-over', 'x'.repeat(2 * MiB + 1), true], ['string-under', 'x'.repeat(MiB), false],
        ['typed-array', new Uint8Array(3 * MiB), true], ['array-buffer', new ArrayBuffer(3 * MiB), true],
        ['sparse-array', new Array(5_000_000), true], ['many-objects', Array.from({ length: 300_000 }, (_, i) => ({ i })), true],
        // Structured clone sends the view's whole buffer, so a 1-byte view over 3 MiB is over the cap
        ['view-over-big-buffer', new Uint8Array(new ArrayBuffer(3 * MiB), 0, 1), true], ['dataview-over-big-buffer', new DataView(new ArrayBuffer(3 * MiB), 0, 1), true],
        ['view-over-small-buffer', new Uint8Array(new ArrayBuffer(MiB), 0, 1), false],
        ['map', new Map([['k', 'x'.repeat(3 * MiB)]]), true], ['set', new Set(['x'.repeat(3 * MiB)]), true],
        // An Error (message, stack, cause) and a RegExp (source) are cloned in full but have no enumerable keys; a type outside the allow-list is refused
        ['error-message', new Error('x'.repeat(3 * MiB)), true], ['error-cause', new Error('e', { cause: 'x'.repeat(3 * MiB) }), true], ['regexp-source', new RegExp('x'.repeat(3 * MiB)), true],
        ['error-small', new Error('small'), false], ['regexp-small', /abc/g, false], ['date', new Date(0), false], ['blob', new Blob(['x']), true],
        ['error-in-array', [new Error('x'.repeat(3 * MiB))], true], ['error-in-object', { statements: [{ sql: 's', params: [new Error('x'.repeat(3 * MiB))] }] }, true],
        // A BigInt is sent in full (it is not 8 bytes), a boxed String is counted by its length, and a walk that throws refuses
        ['bigint-huge', 1n << 30_000_000n, true], ['bigint-huge-x8', Array.from({ length: 8 }, () => 1n << 30_000_000n), true], ['bigint-64-bit', [(1n << 64n) - 1n, -(1n << 63n)], false], ['bigint-65-bit', 1n << 64n, true],
        ['boxed-string-over', new String('x'.repeat(3 * MiB)), true], ['boxed-string-huge', new String('x'.repeat(64 * MiB)), true], ['boxed-string-small', new String('abc'), false],
        ['walk-throws', Object.defineProperty({}, 'k', { enumerable: true, get() { throw new Error('boom'); } }), true],
        ['nested', { a: { b: { c: ['x'.repeat(3 * MiB)] } } }, true], ['cycle', cyc, true], ['small', { key: 'k', value: { a: [1, 2, 3] } }, false],
      ];
    };
    const agree: string[] = [];
    for (const [name, value, over] of mk()) {
      const before = t.posted.length;
      let rejected: unknown;
      await t.api().storage!.set({ key: 'k', value }).then(() => undefined, (e: unknown) => { rejected = e; });
      const refused = (rejected as { code?: string } | undefined)?.code === 'too_large';
      const sent = t.posted.length > before;
      let hostSays: boolean;
      try { hostSays = exceedsBytes({ key: 'k', value }); } catch { hostSays = true; }   // main wraps the walk: a throw refuses
      if (refused !== over || sent === over || hostSays !== over) agree.push(name);
    }
    check('P-inbound-too-large', agree.length === 0, agree.join());
    const err = await t.api().storage!.set({ key: 'k', value: 'x'.repeat(3 * MiB) }).then(() => null, (e: unknown) => e);
    check('P-inbound-error-shape', JSON.stringify(err) === '{"code":"too_large","message":"params larger than 2 MiB"}', JSON.stringify(err));
  }
  { // P-exceeds-copy-identical: the preload's copy of exceedsBytes is textually the host's (comments and whitespace aside)
    const body = (file: string): string => {
      const src = fs.readFileSync(path.join(__dirname, file), 'utf8');
      const at = src.indexOf('function exceedsBytes(');
      if (at < 0) return `missing in ${file}`;
      let i = src.indexOf('{', src.indexOf(')', at)), depth = 0;
      const start = i;
      for (; i < src.length; i++) { if (src[i] === '{') depth++; else if (src[i] === '}' && --depth === 0) break; }
      return src.slice(start, i + 1).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').replace(/\s+/g, ' ').trim();
    };
    const a = body('preload-plugin.js'), b = body('sizecap.js');
    check('P-exceeds-copy-identical', a.length > 200 && a === b, a === b ? '' : 'bodies differ');
  }
  { // what the preload accepts on the store port, and which answer wins
    const t = load(() => 'ok', 'db', m => m.startsWith('db.'));
    const sp = t.storePort();
    const call = async (): Promise<{ id: number; p: Promise<unknown>; state: () => string }> => {
      let state = 'pending';
      const p = t.api().db!.query({ sql: 'select 1' }).then(v => { state = `result ${JSON.stringify(v)}`; return v; }, e => { state = `error ${(e as { code?: string }).code}`; });
      await ticks();   // the call waits for the port handshake
      return { id: t.posted.filter(m => m.method === 'db.query').at(-1)!.id!, p, state: () => state };
    };
    const c1 = await call();
    for (const foreign of [{ id: c1.id, result: 1, extra: 2 }, { id: c1.id }, { result: 1 }, 'text', null, 7, { id: String(c1.id), result: 1 }, { id: c1.id + 100, result: 1 }, [c1.id, 1]]) sp.onmessage?.({ data: foreign });
    await ticks();
    check('C11-store-port-takes-only-id-and-result-for-a-waiting-id', c1.state() === 'pending', c1.state());
    sp.onmessage?.({ data: { id: c1.id, result: 'A' } });
    sp.onmessage?.({ data: { id: c1.id, result: 'B' } });
    await ticks();
    check('C11-the-first-answer-for-an-id-wins-and-a-second-is-dropped', c1.state() === 'result "A"', c1.state());
    const c2 = await call();   // a result racing main's timeout reply: result first
    sp.onmessage?.({ data: { id: c2.id, result: 'R' } });
    t.answerMain({ id: c2.id, error: { code: 'timeout', message: 'x' } });
    await ticks();
    check('C11-result-then-timeout-takes-the-result', c2.state() === 'result "R"', c2.state());
    const c3 = await call();   // and the timeout first
    t.answerMain({ id: c3.id, error: { code: 'timeout', message: 'x' } });
    sp.onmessage?.({ data: { id: c3.id, result: 'late' } });
    await ticks();
    check('C11-timeout-then-result-takes-the-timeout', c3.state() === 'error timeout', c3.state());
    const sp2 = t.storePort();
    check('C11-a-new-store-port-closes-the-old-one', sp.closed && !sp2.closed);
  }
  { // The preload's `db` row and the store-port listener
    const pre = fs.readFileSync(path.join(__dirname, 'preload-plugin.js'), 'utf8');
    check('P5-preload-db-methods-exactly', /db: \{ methods: \['migrate', 'query', 'write', 'usage', 'backup', 'restore'\] \}/.test(pre));
    check('P5-preload-store-port-listener', pre.includes("'eve-cyno:store-port'"));
  }
  { // Optional permissions (API 1.17.0): the `permissions` row posts `get` and `request` with the items as the plugin gave them; no row without the namespace
    type Perms = { get(): Promise<unknown>; request(p: unknown): Promise<unknown> };
    const t = load(() => 'ok', 'permissions');
    const perms = (t.api() as unknown as { permissions?: Perms }).permissions;
    const items = { network: ['https://images.evetech.net'] };
    const got = perms ? [await perms.get(), await perms.request(items)] : [];
    const sent = t.posted.filter(m => m.method?.startsWith('permissions.')).map(m => `${m.method}:${JSON.stringify(m.params ?? null)}`);
    const none = (load(() => 'ok', 'services').api() as unknown as { permissions?: Perms }).permissions;
    check('PRE-permissions-table: get and request, posted as permissions.get and permissions.request; absent when the host does not list the namespace',
      perms !== undefined && Object.keys(perms).sort().join() === 'get,request' && sent.join() === `permissions.get:null,permissions.request:${JSON.stringify(items)}` && got.join() === 'true,true' && none === undefined,
      `${perms === undefined ? 'no row' : Object.keys(perms).join('+')} ${sent.join()}`);
  }
  { // images.typeIcon (API 1.34.0): the `images` row has typeIcon only and posts the params as the plugin gave them (the host checks them);
    // no row when the host does not list the namespace (an older host, or a list without it); an unknown name in the list adds nothing.
    type Imgs = Record<string, (p?: unknown) => Promise<unknown>>;
    const t = load(() => 'ok', 'images');
    const im = (t.api() as unknown as { images?: Imgs }).images;
    const got = im?.typeIcon ? [await im.typeIcon({ typeId: 34, size: 32 })] : [];
    const sent = t.posted.filter(m => m.method?.startsWith('images.')).map(m => `${m.method}:${JSON.stringify(m.params ?? null)}`);
    const absentApi = load(() => 'ok', 'services').api() as unknown as Record<string, unknown>;
    const unknown = load(() => 'ok', 'services,imagez').api() as unknown as Record<string, unknown>;
    check('PRE-images-typeIcon: the images row has typeIcon only, posted as images.typeIcon with the params as given',
      im !== undefined && Object.keys(im).join() === 'typeIcon' && sent.join('|') === 'images.typeIcon:{"typeId":34,"size":32}' && got.join() === 'true',
      `${im === undefined ? 'no row' : Object.keys(im).join('+')} ${sent.join('|')}`);
    check('PRE-images-absent: no images row when the host does not list the namespace; an unknown name adds no row',
      ('images' in absentApi) === false && ('images' in unknown) === false && ('imagez' in unknown) === false);
  }
  { // characters.open (API 1.17.0): the `characters` row posts `open` with the params as the plugin gave them (the host picks and checks them)
    type Chars = Record<string, (p?: unknown) => Promise<unknown>>;
    const t = load(() => 'ok', 'characters');
    const ch = (t.api() as unknown as { characters?: Chars }).characters;
    const got = ch?.open ? [await ch.open(), await ch.open({ characterId: 1, reauth: true })] : [];
    const sent = t.posted.filter(m => m.method === 'characters.open').map(m => JSON.stringify(m.params ?? null));
    check('PRE-characters-open: the characters row has list, groups, portrait and open; open posts characters.open with the params as given',
      ch !== undefined && Object.keys(ch).sort().join() === 'groups,list,open,portrait' && sent.join('|') === 'null|{"characterId":1,"reauth":true}' && got.join() === 'true,true',
      `${ch === undefined ? 'no row' : Object.keys(ch).join('+')} ${sent.join('|')}`);
  }
  { // API 1.27.0: the rejection keeps `retryAt` when the host's error carries a whole number of at least 0, and has only code and message otherwise.
    const t = load(() => 'ok', 'data', m => m.startsWith('data.'));
    const data = (t.api() as unknown as { data: { getPack(p: unknown): Promise<unknown>; packVersion(p: unknown): Promise<unknown> } }).data;
    const errs: unknown[] = [];
    const calls = [data.getPack({ id: 'market.hubs' }), data.packVersion({ id: 'market.hubs' }), data.getPack({ id: 'market.hubs' }), data.getPack({ id: 'market.hubs' }), data.getPack({ id: 'market.hubs' })]
      .map(p => p.then(() => errs.push('resolved'), e => errs.push(e)));
    await ticks();
    const ids = t.posted.filter(m => m.method?.startsWith('data.')).map(m => m.id!);
    const sent = [{ retryAt: 1_763_250_000_000 }, { retryAt: 7 }, { retryAt: 1.5 }, { retryAt: '9' }, {}];
    ids.forEach((id, i) => t.answerMain({ id, error: { code: 'unavailable', message: 'm', ...sent[i] } }));
    await Promise.all(calls);
    check('PRE-retry-at-kept-on-the-rejection', ids.length === 5 && JSON.stringify(errs) ===
      '[{"code":"unavailable","message":"m","retryAt":1763250000000},{"code":"unavailable","message":"m","retryAt":7},{"code":"unavailable","message":"m"},{"code":"unavailable","message":"m"},{"code":"unavailable","message":"m"}]',
      `${ids.length} ${JSON.stringify(errs)}`);
  }
  { // Defence in depth: the preload keeps `retryAt` only on an `unavailable` rejection, and only as a whole number of at least 0.
    const t = load(() => 'ok', 'data', m => m.startsWith('data.'));
    const data = (t.api() as unknown as { data: { getPack(p: unknown): Promise<unknown> } }).data;
    const errs: unknown[] = [];
    const calls = [data.getPack({ id: 'market.hubs' }), data.getPack({ id: 'market.hubs' })].map(p => p.then(() => errs.push('resolved'), e => errs.push(e)));
    await ticks();
    const ids = t.posted.filter(m => m.method?.startsWith('data.')).map(m => m.id!);
    const sent = [{ code: 'bad_params', message: 'm', retryAt: 5 }, { code: 'unavailable', message: 'm', retryAt: -1 }];
    ids.forEach((id, i) => t.answerMain({ id, error: sent[i] }));
    await Promise.all(calls);
    check('PRE-retry-at-only-on-unavailable', ids.length === 2 && JSON.stringify(errs) === '[{"code":"bad_params","message":"m"},{"code":"unavailable","message":"m"}]', `${ids.length} ${JSON.stringify(errs)}`);
  }
  { // The frozen API of this host (packages/plugin-api/api/<HOST_API>.d.ts): every method and event hook its namespaces declare is in the preload's table, so no
    // declared call is a TypeError in a page (characters.open was once declared and missing). Read from the snapshot text (tsc output, 4-space members).
    const dts = fs.readFileSync(path.join(__dirname, '..', '..', 'packages', 'plugin-api', 'api', `${HOST_API.version}.d.ts`), 'utf8');
    const body = (iface: string): string => { const i = dts.indexOf(`export interface ${iface} {`); return i < 0 ? '' : dts.slice(i, dts.indexOf('\n}', i)); };
    const declared = [...body('EveCyno').matchAll(/^ {4}(\w+)\??: (\w+Namespace);$/gm)].map(m => ({ ns: m[1], members: [...body(m[2]).matchAll(/^ {4}(\w+)\??(?:<[^>]*>)?\(/gm)].map(x => x[1]) }));
    const t = load(() => 'ok', declared.map(d => d.ns).join(','));
    const api = t.api() as unknown as Record<string, Record<string, unknown> | undefined>;
    const missing = declared.flatMap(d => d.members.filter(m => typeof api[d.ns]?.[m] !== 'function').map(m => `${d.ns}.${m}`));
    check('PRE-frozen-surface: every method and event hook of the frozen namespaces is a function in the preload',
      declared.length >= 25 && declared.some(d => d.ns === 'characters' && d.members.includes('portrait')) && missing.length === 0, `${declared.length} namespaces; missing ${missing.join(',')}`);
  }
  suite.end();
  process.exit();
}

void main();
