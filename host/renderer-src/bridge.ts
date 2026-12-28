// Typed access to the host over window.evecyno (exposed by preload-host). The protocol is shared/hostui.d.ts.
import type { EvecynoApi, HostCalls, HostEvents } from '../shared/hostui';

declare global {
  interface Window { evecyno: EvecynoApi }
}

export function call<M extends keyof HostCalls>(method: M, params: HostCalls[M]['params']): Promise<HostCalls[M]['result']> {
  return window.evecyno.call(method as string, params) as Promise<HostCalls[M]['result']>;
}

const live = new Map<string, number>();
/** How many subscriptions to each host event are alive: a test reads it (a dynamic import of this module) to prove that a page's `destroy` unsubscribes. */
export const subscriptions = (): Record<string, number> => Object.fromEntries(live);

/** Subscribes to a host event; returns the unsubscribe function. */
export function on<E extends keyof HostEvents>(event: E, fn: (data: HostEvents[E]) => void): () => void {
  const un = window.evecyno.on(event as string, d => fn(d as HostEvents[E]));
  live.set(event, (live.get(event) ?? 0) + 1);
  let open = true;
  return () => { if (open) { open = false; live.set(event, (live.get(event) ?? 1) - 1); } un(); };
}
