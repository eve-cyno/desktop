// The AI provider keys and the data API key live in the OS keychain, behind cynod's vault gate (vault.secretGet/Set/Delete). One RPC per call and
// nothing kept here: a key is read when a request needs it and dropped after. When the keychain is locked the calls reject with the coded
// `keychain_unavailable` (as every vault call does). A value never appears in a log line or an error from this file.
export type SecretNs = 'ai' | 'producta';

export class VaultSecrets {
  constructor(private readonly cynod: { call<T>(method: string, params?: unknown): Promise<T> }) {}

  /** The stored value, or null when there is none. */
  async get(ns: SecretNs, id: string): Promise<string | null> {
    const r = await this.cynod.call<{ value?: unknown } | null>('vault.secretGet', { ns, id });
    return typeof r?.value === 'string' ? r.value : null;
  }

  async set(ns: SecretNs, id: string, value: string): Promise<void> {
    await this.cynod.call('vault.secretSet', { ns, id, value });
  }

  /** Deleting a missing entry is not an error. */
  async delete(ns: SecretNs, id: string): Promise<void> {
    await this.cynod.call('vault.secretDelete', { ns, id });
  }
}
