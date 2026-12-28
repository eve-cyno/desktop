// cynod over its stdio: one JSON object per line (host/src/cynod.ts). Used by real-broker.test.ts.
import type { ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';

export type RpcError = { code: string; message: string };

/** Resolves when the child has exited (at once when it already has), after the kill signal or the closed stdin. */
export function exited(proc: ChildProcess, ms = 5_000): Promise<void> {
  if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve();
  return new Promise<void>(res => {
    const t = setTimeout(() => { proc.kill('SIGKILL'); res(); }, ms);
    proc.once('exit', () => { clearTimeout(t); res(); });
  });
}

export class Sidecar {
  private next = 1;
  private gone: RpcError | null = null;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: RpcError) => void }>();
  constructor(readonly proc: ChildProcess) {
    createInterface({ input: proc.stdout! }).on('line', line => {
      let m: { id?: number; result?: unknown; error?: RpcError };
      try { m = JSON.parse(line) as typeof m; } catch { return; }
      const p = typeof m.id === 'number' ? this.pending.get(m.id) : undefined;
      if (!p) return;
      this.pending.delete(m.id!);
      if (m.error) p.reject(m.error); else p.resolve(m.result);
    });
    proc.stderr!.resume();
    // A crashed child answers nothing: fail every call at once, with a message, instead of a test timeout.
    proc.once('exit', (code, signal) => {
      this.gone = { code: 'sidecar_exited', message: `the cynod test sidecar exited (${signal ?? `code ${code}`}) before it answered` };
      for (const p of this.pending.values()) p.reject(this.gone);
      this.pending.clear();
    });
  }
  call<T>(method: string, params?: unknown): Promise<T> {
    if (this.gone) return Promise.reject(this.gone);
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: v => resolve(v as T), reject });
      this.proc.stdin!.write(JSON.stringify({ id, method, params }) + '\n');
    });
  }
}
