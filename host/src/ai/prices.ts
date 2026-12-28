// List prices in US dollars per million tokens, to turn the token counts of a request into a cost. Keys are `<kind>:<model id prefix>`; the
// longest matching prefix wins (so `claude-opus-5-5-2026...` is priced as `claude-opus-5-5`, never as `claude-opus-5`). The user's own
// prices (Settings > AI) are overrides with the same keys and are looked at first. Pure, no Electron.
import type { ProviderKind } from './types';

export type Price = { inUsdPerMTok: number; outUsdPerMTok: number };
export type PriceOverrides = Record<string, Price>; // same keys as BUNDLED_PRICES.entries

/**
 * Anthropic's first-party API list prices, copied from the model table of the claude-api skill (cached 2026-10-06). Not verified against a
 * live pricing page; `asOf` is the date the table was written into the code. The user can override any entry in Settings > AI. A model
 * without an entry costs `null` (unknown), never a guess. Models with tiered pricing (for example claude-haiku-5-5, dearer above 100K
 * prompt tokens, which one pair of numbers cannot express) are left out on purpose and price as unknown, as is the access-restricted Mythos.
 * OpenAI-compatible endpoints have no bundled prices (they are the user's to enter); Ollama is free.
 */
export const BUNDLED_PRICES: { asOf: string; entries: Record<string, Price> } = {
  asOf: '2026-10-30',
  entries: {
    'anthropic:claude-fable-5-1': { inUsdPerMTok: 10, outUsdPerMTok: 50 },
    'anthropic:claude-fable-5': { inUsdPerMTok: 10, outUsdPerMTok: 50 },
    'anthropic:claude-opus-5-5': { inUsdPerMTok: 4, outUsdPerMTok: 20 },
    'anthropic:claude-opus-5': { inUsdPerMTok: 5, outUsdPerMTok: 25 },
    'anthropic:claude-opus-4-8': { inUsdPerMTok: 5, outUsdPerMTok: 25 },
    'anthropic:claude-opus-4-7': { inUsdPerMTok: 5, outUsdPerMTok: 25 },
    'anthropic:claude-opus-4-6': { inUsdPerMTok: 5, outUsdPerMTok: 25 },
    'anthropic:claude-sonnet-5-5': { inUsdPerMTok: 2, outUsdPerMTok: 10 },
    'anthropic:claude-sonnet-5': { inUsdPerMTok: 2, outUsdPerMTok: 10 },
    'anthropic:claude-sonnet-4-6': { inUsdPerMTok: 3, outUsdPerMTok: 15 },
    'anthropic:claude-haiku-4-5': { inUsdPerMTok: 1, outUsdPerMTok: 5 },
  },
};

const FREE: Price = { inUsdPerMTok: 0, outUsdPerMTok: 0 };

/** The price whose key is the longest `<kind>:` prefix of `model`, or null. */
function longest(table: Record<string, Price>, kind: ProviderKind, model: string): Price | null {
  let best: Price | null = null, bestLen = -1;
  for (const [key, price] of Object.entries(table)) {
    if (!key.startsWith(kind + ':')) continue;
    const prefix = key.slice(kind.length + 1);
    if (prefix.length > bestLen && model.startsWith(prefix)) { best = price; bestLen = prefix.length; }
  }
  return best;
}

/** A model run locally (ollama) costs nothing. A claude-cli turn runs on the user's own plan: no price at all (unknown, never a guess), whatever an override says. Else an override that matches wins over the bundled list; no match is null (unknown). */
export function priceFor(kind: ProviderKind, model: string, overrides: PriceOverrides): Price | null {
  if (kind === 'ollama') return FREE;
  if (kind === 'claude-cli') return null;
  return longest(overrides, kind, model) ?? longest(BUNDLED_PRICES.entries, kind, model);
}

export function costUsd(price: Price | null, input: number, output: number): number | null {
  if (!price) return null;
  return input * price.inUsdPerMTok / 1e6 + output * price.outUsdPerMTok / 1e6;
}
