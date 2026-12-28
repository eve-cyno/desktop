import { contextBridge, ipcRenderer } from 'electron';

type Msg = { id?: number; result?: unknown; error?: { code: string; message: string; retryAt?: unknown }; event?: string; data?: unknown };
let port: MessagePort | null = null;
let markReady: () => void = () => {};
const ready = new Promise<void>(r => (markReady = r));
let nextId = 1;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>();
const listeners = new Map<string, Set<(d: unknown) => void>>();
// A `command` or a `notifications.opened` that arrives before the page has registered its listener (the plugin was started for that very
// command or click) is held for a short while and handed to the first listener; after that it is dropped.
const HOLD_EVENTS = new Set(['command', 'notifications.opened']);
const HELD_EVENT_MS = 2000, MAX_HELD_EVENTS = 16;
const heldEvents = new Map<string, { data: unknown; timer: ReturnType<typeof setTimeout> }[]>();

ipcRenderer.on('eve-cyno:port', e => {
  port = e.ports[0];
  port.onmessage = (m: MessageEvent<Msg>) => {
    const d = m.data;
    if (d.event) {
      const fns = listeners.get(d.event);
      if (fns && fns.size > 0) { fns.forEach(fn => fn(d.data)); return; }
      if (HOLD_EVENTS.has(d.event)) {
        const list = heldEvents.get(d.event) ?? [];
        if (list.length >= MAX_HELD_EVENTS) return;
        const entry = { data: d.data, timer: setTimeout(() => {
          const l = heldEvents.get(d.event!);
          if (l) { const i = l.indexOf(entry); if (i >= 0) l.splice(i, 1); if (l.length === 0) heldEvents.delete(d.event!); }
        }, HELD_EVENT_MS) };
        list.push(entry);
        heldEvents.set(d.event, list);
      }
      return;
    }
    const w = d.id !== undefined ? pending.get(d.id) : undefined;
    if (!w) return;
    pending.delete(d.id!);
    if (d.error) {
      // plain object: survives contextBridge. `retryAt` (API 1.27.0, the market.hubs back-off) only on an `unavailable` rejection and only as a whole number of at least 0
      // (the dispatcher's rule again: defence in depth).
      const at = d.error.retryAt;
      w.reject(d.error.code === 'unavailable' && typeof at === 'number' && Number.isSafeInteger(at) && at >= 0 ? { code: d.error.code, message: d.error.message, retryAt: at } : { code: d.error.code, message: d.error.message });
    }
    else w.resolve(d.result);
  };
  markReady();
  // The host's activation waits for this: the port is connected and the preload is listening. Nothing else is in the message.
  port.postMessage({ ready: true });
});

// The store process answers `db.*` calls straight to this preload over a reply port (main never copies the rows). A MessagePort cannot cross
// contextBridge (it arrives in the page as `{}`), so the port lives only here, in the isolated world. It carries `{ id, result }` and nothing else:
// any other shape, or an id nobody waits for, is dropped, and the first answer for an id wins (a result racing main's `timeout` reply is taken or dropped, never both).
let storePort: MessagePort | null = null;
ipcRenderer.on('eve-cyno:store-port', e => {
  const next = e.ports[0];
  if (!next) return;
  try { storePort?.close(); } catch { /* already closed */ }
  storePort = next;
  next.onmessage = (m: MessageEvent<unknown>) => {
    const d = m.data as { id?: unknown; result?: unknown } | null;
    if (typeof d !== 'object' || d === null || typeof d.id !== 'number' || !Object.hasOwn(d, 'result') || Object.keys(d).length !== 2) return;
    const w = pending.get(d.id);
    if (!w) return;
    pending.delete(d.id);
    w.resolve(d.result);
  };
  next.start();
});

// Defence in depth only (a plugin can in principle recover a pristine constructor from a fresh realm): the WebRTC
// constructors are removed from the main world before any plugin script runs. The egress proxy is the actual control.
if (process.argv.includes('--evecyno-h2')) {
  contextBridge.executeInMainWorld({
    func: () => {
      for (const k of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCSessionDescription', 'RTCIceCandidate',
        'RTCRtpSender', 'RTCRtpReceiver', 'RTCRtpTransceiver', 'RTCDtlsTransport', 'RTCIceTransport', 'RTCSctpTransport']) {
        try { delete (window as unknown as Record<string, unknown>)[k]; } catch { /* non-configurable: reported by the host check */ }
      }
    },
  });
}

// A call whose params serialise to more than 2 MiB never leaves the page (`too_large`); the host checks again on receipt.
// This is a copy of sizecap.ts: a sandboxed preload cannot require a module. selftest-preload runs both against one table.
const MAX_INBOUND_BYTES = 2 * 1024 * 1024;
function exceedsBytes(root: unknown, cap: number): boolean {
  let n = 0;
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const v = stack.pop();
    switch (typeof v) {
      case 'string': n += v.length + 2; break;
      case 'number': n += Number.isFinite(v) ? String(v).length : 4; break;
      case 'boolean': n += 5; break;
      case 'bigint': if (v < -9223372036854775808n || v > 18446744073709551615n) return true; n += 8; break; // cloned in full: only a 64-bit value is 8 bytes (no API method takes a larger one)
      case 'undefined': case 'function': case 'symbol': n += 1; break;
      case 'object': {
        if (v === null) { n += 4; break; }
        if (ArrayBuffer.isView(v)) { n += v.buffer.byteLength + 1; break; }
        const tag = Object.prototype.toString.call(v);
        if (tag === '[object ArrayBuffer]' || tag === '[object SharedArrayBuffer]') { n += (v as ArrayBuffer).byteLength + 1; break; }
        if (Array.isArray(v)) {
          n += v.length + 2;
          if (n > cap) return true;
          for (let i = 0; i < v.length; i++) stack.push(v[i]);
        } else if (tag === '[object Map]') {
          const m = v as Map<unknown, unknown>;
          n += m.size * 2 + 2;
          if (n > cap) return true;
          for (const [k, x] of m) { stack.push(k); stack.push(x); }
        } else if (tag === '[object Set]') {
          const s = v as Set<unknown>;
          n += s.size + 2;
          if (n > cap) return true;
          for (const x of s) stack.push(x);
        } else if (tag === '[object Error]' || tag === '[object RegExp]' || tag === '[object Date]' || tag === '[object Object]' || tag === '[object String]' || tag === '[object Number]' || tag === '[object Boolean]') {
          // An Error (name, message, stack and cause) and a RegExp (source) are cloned in full but have no enumerable keys: count what the clone sends, then the keys.
          if (tag === '[object Error]') {
            const e = v as { name?: unknown; message?: unknown; stack?: unknown; cause?: unknown };
            for (const f of [e.name, e.message, e.stack]) if (typeof f === 'string') n += f.length;
            if (Object.prototype.hasOwnProperty.call(v, 'cause')) stack.push(e.cause);
          } else if (tag === '[object RegExp]') n += (v as RegExp).source.length + 8;
          else if (tag === '[object String]') { n += String.prototype.valueOf.call(v).length; if (n > cap) return true; } // before Object.keys, which throws from 64M characters up
          const keys = Object.keys(v);
          n += keys.length * 4 + 2;
          if (n > cap) return true;
          for (const k of keys) { n += k.length; stack.push((v as Record<string, unknown>)[k]); }
        } else return true; // an allow-list: no API method takes a Blob, a File, a Promise or another host object, and their size is not countable
        break;
      }
    }
    if (n > cap) return true;
  }
  return false;
}

const call = async (method: string, params?: unknown) => {
  await ready;
  let tooLarge = false;
  try { tooLarge = exceedsBytes(params, MAX_INBOUND_BYTES); } catch { tooLarge = true; } // a walk that throws cannot prove the size: refuse
  if (tooLarge) throw { code: 'too_large', message: 'params larger than 2 MiB' };
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    try { port!.postMessage({ id, method, params }); } catch {
      // params the structured clone refuses (a function, a symbol, a host object): no request left the page
      pending.delete(id);
      reject({ code: 'bad_params', message: 'params cannot be sent' });
    }
  });
};
const on = (event: string, fn: (d: unknown) => void) => {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event)!.add(fn);
  const held = heldEvents.get(event);
  if (held) {
    heldEvents.delete(event);
    for (const h of held) { clearTimeout(h.timer); try { fn(h.data); } catch { /* the plugin's listener failed: not the host's problem */ } }
  }
};

// Namespace -> request/response methods and event hooks. The preload is sandboxed and cannot require local modules, so this
// table is its own; a namespace is exposed only when the host listed it in --evecyno-ns (granted and implemented).
// Plugin input is passed on as-is: the host picks and checks every field.
const NAMESPACES: Record<string, { methods: string[]; events?: Record<string, string> }> = {
  host: { methods: ['capabilities', 'openLink', 'networkDenial'] }, // networkDenial: API 1.36.0
  characters: { methods: ['list', 'groups', 'portrait', 'open'] }, // open: API 1.17.0, the main page's, one gesture per call
  esi: { methods: ['get', 'lookup', 'setWaypoint', 'setWaypoints', 'saveFitting', 'deleteFitting'] }, // saveFitting, deleteFitting: API 1.24.0, the main page's, one gesture per call, written only after the host's confirmation
  logs: { methods: ['subscribe'], events: { onLine: 'logs.line' } },
  storage: { methods: ['get', 'set', 'delete', 'keys'] },
  commands: { methods: ['execute'], events: { onCommand: 'command' } },
  settings: { methods: ['get'], events: { onChanged: 'settings.changed', onPreview: 'settings.preview' } },
  status: { methods: ['set'] },
  tile: { methods: ['setSummary', 'setContext'] },
  theme: { methods: ['get'], events: { onChanged: 'theme.changed' } },
  services: { methods: ['call'] }, // plus `handle` (provider side), added below
  notifications: { methods: ['show'], events: { onOpened: 'notifications.opened' } },
  clipboard: { methods: ['subscribe'], events: { onChanged: 'clipboard.changed' } },
  windows: { methods: ['list', 'displays', 'subscribe', 'focus', 'minimize', 'focusLastOther', 'extraClasses', 'moveSupport', 'setBounds'], // the last three: API 1.29.0
    events: { onChanged: 'windows.changed', onActiveChanged: 'windows.activeChanged', onDisplaysChanged: 'windows.displaysChanged' } },
  overlays: { methods: ['create', 'setBounds', 'update', 'raise', 'close', 'list', 'self'], events: { onClosed: 'overlays.closed', onMoved: 'overlays.moved' } },
  thumbnails: { methods: ['attach', 'update', 'detach'], events: { onPointer: 'thumbnail.pointer', onState: 'thumbnail.state' } },
  hotkeys: { methods: ['register', 'list', 'clear'], events: { onPressed: 'hotkeys.pressed' } },
  files: { methods: ['saveText', 'openText', 'beginSave', 'writeChunk', 'endSave', 'abortSave'], events: {} }, // API 1.1.0: the host draws the dialog; main page only, a gesture each (1.13.0: the stream save, one gesture at beginSave)
  fit: { methods: ['info', 'parse', 'render', 'hash', 'searchItems', 'itemInfo', 'evaluate', 'validate', 'fromEsi', 'toEsi', 'requiredSkills', 'canUse', 'solve', 'jobStart', 'jobStatus', 'jobPage', 'jobCancel', 'implantSets', 'implantBonuses'], events: {} }, // API 1.14.0 (the seven before `implantSets`: 1.16.0; `implantSets`: 1.20.0; `implantBonuses`: 1.21.0): needs the `fit` grant; keep equal to FIT_METHODS (fitengine.ts)
  gamelog: { methods: ['subscribe', 'characters'], events: { onEvents: 'gamelog.events' } }, // API 1.2.0: needs the `gameEvents` grant
  data: { methods: ['getPack', 'packVersion', 'refreshPack'], events: { onPackChanged: 'data.packChanged' } }, // API 1.3.0 (`refreshPack`: 1.27.0): allowlisted, and built-in or the first-party exempt install (firstpartyallow.ts) only; bundled pack, the event never fires in 1.3.0
  ai: { methods: ['providers', 'chat', 'abort', 'limits'], events: { onEvent: 'ai.event' } }, // API 1.4.0 (`limits`: 1.24.0; a whole-number `turnsPerAsk` and the `tool` event: 1.26.0, by the plugin's engines range): needs the `ai` grant; events go to the calling page only
  dataapi: { methods: ['tools', 'call', 'status', 'dataset'], events: {} }, // API 1.4.0 (`dataset`: 1.25.0, no extra gate, keyless, the host's DatasetBroker): needs the data API origin in the granted `network`; the host adds the user's data key to `tools` and `call`
  chat: { methods: ['channels', 'pickChannels', 'state', 'subscribe'], events: { onLines: 'chat.lines', onChannelsChanged: 'chat.channelsChanged' } }, // API 1.5.0: needs `chatlogs` and no way out, or a built-in plugin, or the first-party exempt install (firstpartyallow.ts)
  db: { methods: ['migrate', 'query', 'write', 'usage', 'backup', 'restore'] }, // API 1.12.0 (backup and restore: 1.13.0, a gesture and a host dialog each): needs the `database` grant and a built-in plugin; results come over the store reply port above
  permissions: { methods: ['get', 'request'] }, // API 1.17.0: present when the manifest lists optional items; `request` is the main page's, one gesture per call
  window: { methods: [], events: { onClosed: 'window.closed' } }, // API 1.22.0: every plugin; the user closed its own window (main page only, never held)
  images: { methods: ['typeIcon'] }, // API 1.34.0: every plugin; an item picture by type id, fetched by the host while the user's "Item images" switch is on
  test: { methods: ['report'] }, // fixtures of test builds only: the host lists it in --evecyno-ns for them alone
};
const nsArg = process.argv.find(a => a.startsWith('--evecyno-ns='));
const api: Record<string, Record<string, unknown>> = {};
for (const ns of nsArg ? nsArg.slice('--evecyno-ns='.length).split(',') : ['host']) {
  if (!Object.hasOwn(NAMESPACES, ns)) continue;
  const def = NAMESPACES[ns];
  const obj: Record<string, unknown> = {};
  for (const m of def.methods) obj[m] = (p?: unknown) => call(`${ns}.${m}`, p);
  for (const [hook, event] of Object.entries(def.events ?? {})) obj[hook] = (fn: (d: unknown) => void) => on(event, fn);
  if (ns === 'services') {
    // Provider side. The host sends `service.invoke` {callId, iface, method, params, consumer}; the handler's outcome goes
    // back through `services.result`. `consumer` is the host's attestation. Handlers are keyed by interface and method.
    type Ctx = Readonly<{ characterIds: number[]; builtIn: boolean; firstParty: boolean; canSendOut: boolean; egress: readonly string[]; gesture?: string }>;
    type Handler = (params: unknown, consumer: string, ctx: Ctx) => unknown;
    type Invoke = { callId: string; iface: string; method: string; params: unknown; consumer: unknown; characterIds?: unknown; builtIn?: unknown; firstParty?: unknown; canSendOut?: unknown; egress?: unknown; gesture?: unknown };
    // 1.33.0: the egress paths, sorted (host/src/egress-attest.ts EGRESS_ALL; this preload imports nothing of the host). A well-formed attestation is a sorted list of
    // known paths without duplicates and `canSendOut` true exactly when it is not empty. Anything else (a missing field, a host older than 1.33, a contradiction)
    // fails closed: canSendOut true and every path, never "cannot send out".
    const EGRESS = ['account', 'ai', 'network', 'provides', 'services'];
    const egressOk = (can: unknown, e: unknown): e is string[] => typeof can === 'boolean' && Array.isArray(e) && e.length <= EGRESS.length && can === (e.length > 0)
      && e.every((x, i) => typeof x === 'string' && EGRESS.includes(x) && (i === 0 || EGRESS.indexOf(e[i - 1] as string) < EGRESS.indexOf(x)));
    // The host's attestation (the characters the consumer may see, whether it is built in, 1.32.0 whether it is the first-party exempt install, 1.33.0 its egress).
    // Absent or malformed: nobody, not built in, not first-party, and every egress path. The context and its lists are frozen.
    const ctxOf = (inv: Invoke): Ctx => {
      const ok = egressOk(inv.canSendOut, inv.egress);
      return Object.freeze({
        characterIds: Array.isArray(inv.characterIds) ? inv.characterIds.filter((x): x is number => Number.isSafeInteger(x)) : [], builtIn: inv.builtIn === true, firstParty: inv.firstParty === true,
        canSendOut: ok ? inv.canSendOut as boolean : true, egress: Object.freeze(ok ? [...inv.egress as string[]] : [...EGRESS]),
        ...(typeof inv.gesture === 'string' && /^ug_[0-9a-f]{32}$/.test(inv.gesture) ? { gesture: inv.gesture } : {}),
      });
    };
    const handlers = new Map<string, Handler>();
    const held = new Map<string, { inv: Invoke; timer: ReturnType<typeof setTimeout> }[]>(); // invokes that arrived before their handle()
    const HOLD_MS = 2000, MAX_HELD = 16;
    const PASS_THROUGH = new Set(['bad_params', 'not_found', 'unavailable', 'internal']); // the codes a provider may return; the host checks again
    const keyOf = (iface: string, method: string) => `${iface}\0${method}`;
    const send = (callId: string, body: Record<string, unknown>) => {
      void call('services.result', { callId, ...body }).catch(() => {
        // The answer could not be sent (a value the structured clone refuses, or a host error): say so instead of staying silent.
        if (!('error' in body)) send(callId, { error: { code: 'internal', message: 'result could not be sent' } });
      });
    };
    const run = (h: Handler, inv: Invoke) => {
      const fail = (e: unknown) => {
        const c = (e as { code?: unknown } | null)?.code, m = (e as { message?: unknown } | null)?.message;
        send(inv.callId, { error: { code: typeof c === 'string' && c.length <= 64 && PASS_THROUGH.has(c) ? c : 'internal', message: typeof m === 'string' ? m.slice(0, 200) : 'handler failed' } });
      };
      try { Promise.resolve(h(inv.params, String(inv.consumer), ctxOf(inv))).then(result => send(inv.callId, { result }), fail); } catch (e) { fail(e); }
    };
    obj.handle = (iface: unknown, method: unknown, fn: unknown) => {
      if (typeof iface !== 'string' || typeof method !== 'string' || typeof fn !== 'function') throw { code: 'bad_params', message: 'handle(interface, method, handler) needs two names and a function' };
      const k = keyOf(iface, method);
      handlers.set(k, fn as Handler);
      for (const h of held.get(k) ?? []) { clearTimeout(h.timer); run(fn as Handler, h.inv); }
      held.delete(k);
    };
    on('service.invoke', raw => {
      const d = raw as Partial<Invoke> | null;
      if (typeof d?.callId !== 'string' || typeof d.iface !== 'string' || typeof d.method !== 'string') return;
      const inv: Invoke = { callId: d.callId, iface: d.iface, method: d.method, params: d.params, consumer: d.consumer, characterIds: d.characterIds, builtIn: d.builtIn, firstParty: d.firstParty, canSendOut: d.canSendOut, egress: d.egress, gesture: d.gesture };
      const k = keyOf(inv.iface, inv.method);
      const h = handlers.get(k);
      if (h) { run(h, inv); return; }
      // No handler yet (a provider started on demand registers them as its script runs): hold the call for a short while.
      const list = held.get(k) ?? [];
      if (list.length >= MAX_HELD) { send(inv.callId, { error: { code: 'not_found', message: 'no handler' } }); return; }
      const entry = { inv, timer: setTimeout(() => {
        const l = held.get(k);
        if (l) { const i = l.indexOf(entry); if (i >= 0) l.splice(i, 1); if (l.length === 0) held.delete(k); }
        send(inv.callId, { error: { code: 'not_found', message: 'no handler' } });
      }, HOLD_MS) };
      list.push(entry);
      held.set(k, list);
    });
  }
  api[ns] = obj;
}

// No raw `call`/`on`: a plugin reaches only the namespaces above. (A raw port message is refused by the host the same way.)
contextBridge.exposeInMainWorld('eveCyno', api);
