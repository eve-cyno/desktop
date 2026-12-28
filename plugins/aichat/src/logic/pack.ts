// The tool pack of a provider (the Fit manager's `evecyno.fit` packGet; Industry's `evecyno.industry`, the same wire), checked before any of it reaches a model. It comes from another plugin: nothing in it is trusted.
// A pack is refused whole when its shape is wrong (not version 1, over 16 KiB serialised, no interface, an over-long note, no usable tool). A single tool that breaks a rule is
// dropped alone: a bad name, a description over 400 characters, an unknown class, a schema that is not an object schema (type 'object') or nests deeper than the host takes, a name equal to a data tool
// or a hub tool (reserved), a name already seen. At most 64 tools stay. Pure: no host, no storage, no logging.
import type { AiTool } from '@eve-cyno/plugin-api';
import { BAD_NAME, CALL_LIMITS } from './toolloop.js';

export const PACK_LIMITS = { bytes: 16 * 1024, description: 400, note: 1500, tools: 64 };
const NAME = /^[a-z][a-z0-9_]{0,63}$/;
const CLASSES = new Set(['public', 'library', 'character']);

export type Pack = { domainNote: string; tools: AiTool[] };
export type FitPack = Pack;
export type PackCheck = { ok: true; pack: Pack } | { ok: false };
/** What a pack must say it is: the interface and provider ids, and (optionally) the prefix every tool name must start with (a tool without it is dropped). */
export type PackExpect = { interface: string; provider: string; prefix?: string };
export const FIT_EXPECT: PackExpect = { interface: 'evecyno.fit', provider: 'dev.evecyno.fitmanager' };
export const INDUSTRY_EXPECT: PackExpect = { interface: 'evecyno.industry', provider: 'dev.evecyno.industry', prefix: 'industry_' };

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const withinDepth = (v: unknown, depth = 0): boolean => {
  if (depth > CALL_LIMITS.jsonDepth) return false;
  if (v === null || typeof v !== 'object') return true;
  for (const x of Array.isArray(v) ? v : Object.values(v)) if (!withinDepth(x, depth + 1)) return false;
  return true;
};

/** `reserved`: the names the pack's tools may not take (the data API tools, the hub's own tools, another pack's tools). `expect`: which pack this is (Fit's by default). */
export function validatePack(raw: unknown, reserved: ReadonlySet<string>, expect: PackExpect = FIT_EXPECT): PackCheck {
  const refuse: PackCheck = { ok: false };
  if (!isObject(raw)) return refuse;
  if (raw.packVersion !== 1 || raw.interface !== expect.interface || raw.provider !== expect.provider) return refuse;
  if (typeof raw.domainNote !== 'string' || raw.domainNote.length > PACK_LIMITS.note || !Array.isArray(raw.tools)) return refuse;
  try {
    if (new TextEncoder().encode(JSON.stringify(raw)).length > PACK_LIMITS.bytes) return refuse;
  } catch { return refuse; }
  const seen = new Set<string>();
  const tools: AiTool[] = [];
  for (const t of raw.tools) {
    if (tools.length >= PACK_LIMITS.tools) break;
    if (!isObject(t) || typeof t.name !== 'string' || !NAME.test(t.name) || (expect.prefix !== undefined && !t.name.startsWith(expect.prefix)) || t.name === BAD_NAME || reserved.has(t.name) || seen.has(t.name)) continue;
    if (typeof t.description !== 'string' || t.description.length > PACK_LIMITS.description) continue;
    if (typeof t.privacy !== 'string' || !CLASSES.has(t.privacy)) continue;
    if (!isObject(t.inputSchema) || t.inputSchema.type !== 'object' || !withinDepth(t.inputSchema)) continue;
    seen.add(t.name);
    tools.push({ name: t.name, description: t.description, inputSchema: t.inputSchema });
  }
  if (tools.length === 0) return refuse;
  return { ok: true, pack: { domainNote: raw.domainNote, tools } };
}
