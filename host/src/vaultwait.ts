/** Result of waiting for the vault: usable, or the last reason it was not (never a name or an id). */
export type VaultWait = { ok: true } | { ok: false; reason: string };

/**
 * Waits until cynod's keychain probe has finished and the vault is usable (`vault.state` answers available). Polls every 250 ms up to
 * `timeoutMs`. A `keychain_unavailable` answer triggers one `vault.retry`; `sso_unavailable` does not block (beginAdd retries SSO lazily).
 */
export async function waitVaultUsable(
  call: (method: string) => Promise<unknown>,
  now: () => number,
  sleep: (ms: number) => Promise<void>,
  timeoutMs: number,
  /** Checked before every poll: true ends the wait at once with reason `cancelled`. */
  stop?: () => boolean,
): Promise<VaultWait> {
  const deadline = now() + timeoutMs;
  let retried = false;
  let reason = 'keychain_unavailable';
  for (;;) {
    if (stop?.()) return { ok: false, reason: 'cancelled' };
    try {
      const st = (await call('vault.state')) as { available?: unknown; reason?: unknown } | null;
      if (st?.available === true || st?.reason === 'sso_unavailable') return { ok: true };
      if (typeof st?.reason === 'string' && st.reason !== '') reason = st.reason;
      if (st?.reason === 'vault_corrupt') return { ok: false, reason }; // terminal: waiting does not fix an unreadable file
      if (st?.reason === 'keychain_unavailable' && !retried) {
        retried = true;
        await call('vault.retry').catch(() => {});
      }
    } catch { /* cynod not answering yet: keep polling */ }
    if (now() >= deadline) return { ok: false, reason };
    await sleep(250);
  }
}
