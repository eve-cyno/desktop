// The page start without the document globals, so a test can run it: registers the evecyno.fit handlers first (synchronously: a host call waits only 2 s for a handler),
// waits for the optional permissions (gate.ready) before the first picture is drawn, builds the app on the same gate, mounts the shell with the image gate, then starts the app.
// A call that arrives before the app is ready waits for it, at most 1.5 s, and is then answered `unavailable`. main.ts only supplies the real document and host.
import type { ServiceCallContext } from '@eve-cyno/plugin-api';
import type { App } from '../app/app.js';
import { FIT_INTERFACE, FIT_METHODS, type Assist } from '../app/assist.js';
import type { PermissionGate, ServicesPort } from '../host.js';
import { mount, type ShellEnv, type ShellView } from './shell-view.js';

/** How long a service call waits for the app to be ready. The host holds a call 2 s only until a handler is registered (done at once, below); after that the broker's 30 s deadline counts, and the 25 s tool budget starts when the call arrives. */
export const READY_WAIT_MS = 10_000;
const NOT_READY = 'Fit manager is not ready.';

export interface ServiceClock { setTimeout(fn: () => void, ms: number): number; clearTimeout(handle: number | undefined): void }

/**
 * Registers the seven evecyno.fit methods with the host, all at once. `ready` settles with the assist controller once the app can answer (assist.markReady), or null when the start failed.
 * Every handler waits for it (READY_WAIT_MS at most) and then runs the service; the only errors that leave are the service's own and `unavailable`.
 * Registering is not a call: a page without AI Chat registers and is never invoked.
 */
export function registerFitService(o: { port: Pick<ServicesPort, 'handle'>; ready: Promise<Assist | null>; clock: ServiceClock }): void {
  const unavailable = (): Error => Object.assign(new Error(NOT_READY), { code: 'unavailable' });
  async function service(): Promise<NonNullable<ReturnType<Assist['service']>>> {
    let timer: number | undefined;
    const late = new Promise<'late'>((resolve) => { timer = o.clock.setTimeout(() => { resolve('late'); }, READY_WAIT_MS); });
    let assist: Assist | null | 'late';
    try { assist = await Promise.race([o.ready, late]); } finally { o.clock.clearTimeout(timer); }
    const svc = assist === 'late' || assist === null ? null : assist.service();
    if (svc === null) throw unavailable();
    return svc;
  }
  for (const method of FIT_METHODS) {
    o.port.handle(FIT_INTERFACE, method, async (params: unknown, consumer: string, ctx: ServiceCallContext) => (await service())[method](params, consumer, ctx));
  }
}

export interface BootPage {
  doc: Document; root: HTMLElement; gate: PermissionGate;
  /** Builds the app; it is handed the gate so the skills seam reads the same grants. */
  makeApp(gate: PermissionGate): Promise<App>;
  env: Omit<ShellEnv, 'images'>;
  mountShell?: typeof mount;
  /** The host services port: the evecyno.fit handlers are registered on it before anything else happens. Absent or inert: nothing is registered. */
  services?: Pick<ServicesPort, 'handle'>;
}
export async function bootPage(o: BootPage): Promise<{ app: App; shell: ShellView }> {
  let open: (a: Assist | null) => void = () => undefined;
  const ready = new Promise<Assist | null>((resolve) => { open = resolve; });
  if (o.services) registerFitService({ port: o.services, ready, clock: o.env.clock });          // before the first await: the host waits only 2 s for a handler
  try {
    const [app] = await Promise.all([o.makeApp(o.gate), o.gate.ready]);   // the image gate is known before the first picture is drawn
    const assist = app.assist();
    void assist.whenReady().then(() => { open(assist); });                   // the app opens the service after the store, the inbox and the owners, before the reload and the restore
    const shell = (o.mountShell ?? mount)(o.doc, o.root, app, { ...o.env, images: { has: o.gate.hasImages, request: o.gate.requestImages } });
    await app.start();
    assist.markReady(); open(assist);                                       // a start that ended early (the store did not open): the handlers then answer unavailable
    return { app, shell };
  } catch (e) {
    open(null);
    throw e;
  }
}
