import type { SettingsPort } from '../../src/ports.js';

export class FakeSettings implements SettingsPort {
  private values: Record<string, unknown>;
  private handlers: ((c: { key: string }) => void)[] = [];

  constructor(initial: Record<string, unknown> = {}) { this.values = { ...initial }; }

  async get(): Promise<Record<string, unknown>> { return { ...this.values }; }

  onChanged(h: (c: { key: string }) => void): void { this.handlers.push(h); }

  // Test hook: change one setting and notify every handler.
  set(key: string, value: unknown): void {
    this.values[key] = value;
    for (const h of this.handlers) h({ key });
  }
}
