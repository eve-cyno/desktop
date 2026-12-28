// Thin adapter over IndustryClient. The engine files (client.js, worker.js, wasm_exec.js, industry.wasm) sit in engine/ next to this
// module in the installed folder (scripts/build.mjs copies them from packages/industry-wasm/dist/). The client is loaded at run time
// from that copy, so the plugin build does not compile the package sources.
import type { IndustryClient } from '../../../packages/industry-wasm/src/client.js';

type ClientModule = { IndustryClient: new (opts: { workerUrl: URL; maxResultBytes?: number }) => IndustryClient };
const importClient = (): Promise<ClientModule> => import(new URL('./engine/client.js', import.meta.url).href) as Promise<ClientModule>;

let load: () => Promise<ClientModule> = importClient;
let client: Promise<IndustryClient> | undefined;

/**
 * The engine client, created on first use with the Worker script inside the plugin. Callers during one load share it, so there is
 * never more than one client (the client starts its one Worker on its first call, not here, so a failed load leaves no Worker).
 * A failed load is not cached: the next call loads again.
 */
export function engine(): Promise<IndustryClient> {
  if (client) return client;
  const p = (async () => {
    const mod = await load();
    // 8 MiB answers: a split plan of up to MAX_PLAN_JOBS (5,000) jobs must fit, and the 4 MiB default is smaller than that.
    return new mod.IndustryClient({ workerUrl: new URL('./engine/worker.js', import.meta.url), maxResultBytes: 8 * 1024 * 1024 });
  })();
  client = p;
  p.catch(() => { if (client === p) client = undefined; });
  return p;
}

/** Test seam: replaces the client module loader (none restores the real one) and drops the cached client, disposing it. */
export function setEngineLoaderForTests(loader?: () => Promise<ClientModule>): void {
  const old = client;
  client = undefined;
  load = loader ?? importClient;
  old?.then((c) => c.dispose(), () => undefined);
}
