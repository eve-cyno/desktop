// The re-authorisations plugins asked for through characters.open (API 1.17.0), kept host-side. Each ask gets a number that the
// main window's dialog carries (`wizard.open` `ask`) and sends back with its `round.reauth { byPlugin: true, ask }`: the round adds the per-character
// scopes of the plugin of THAT ask. The page only picks one of the host's own records, for the same character; it never names a plugin. A second
// ask for the same character while the dialog shows the first (the dialog keeps the first, wizard.ts openWizard) cannot take over the first one's
// round. In memory only; cleared when the dialog closes or the page goes.
const MAX = 32; // asks the dialog has not ended yet; one per user gesture, so a full list holds only stale ones

export class ReauthAsks {
  private n = 0;
  private readonly asks = new Map<number, { characterId: number; pluginId: string }>();

  /** Records that `pluginId` asked to re-authorise `characterId`; the number the dialog sends back. */
  record(characterId: number, pluginId: string): number {
    const ask = ++this.n;
    this.asks.set(ask, { characterId, pluginId });
    for (const k of this.asks.keys()) { if (this.asks.size <= MAX) break; this.asks.delete(k); }
    return ask;
  }

  /** The plugin of ask `ask` when it was made for `characterId`; undefined for anything else (an unknown, dropped or foreign ask). */
  asker(characterId: number, ask: number | undefined): string | undefined {
    if (ask === undefined) return undefined;
    const a = this.asks.get(ask);
    return a !== undefined && a.characterId === characterId ? a.pluginId : undefined;
  }

  clear(): void { this.asks.clear(); }
}
