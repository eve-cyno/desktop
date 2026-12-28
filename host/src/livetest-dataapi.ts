// Opt-in live check of Product A (the data API at data.eve-cyno.dev), keyless. It is NOT part of test.sh and nothing runs it by itself:
//   npm --prefix host run livetest:dataapi
// It makes the real DataApiBroker (the code the product runs) talk to the real origin with no data key, and checks:
//   1. tools/list: the reply parses into tools, none is dropped by the broker's shape rules, and every tool name and schema is acceptable to the Anthropic
//      and the OpenAI tool rules (name pattern, a top-level object schema, description present, size);
//   2. one tool call (the first tool that needs no argument; none is guessed): the /v1/tool/<name> reply is what dataapi.ts parses. When it is not, a raw
//      request shows the shape of the reply (key names and types, never values).
// The keyless trial of the server is per address and small: this makes 1 tools/list request and at most 2 tool requests. Output: PASS/FAIL/INFO lines with
// booleans, counts and key names. No data key exists here (the vault stand-in refuses every call), and no reply text is printed.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { DataApiTool } from '@eve-cyno/plugin-api';
import { DATAAPI_ORIGIN, DataApiBroker } from './ai/dataapi';
import { VaultSecrets } from './ai/secrets';
import { AiSettingsStore } from './ai/settings';
import { AI_MAX_TOOLS } from './ai/types';

let failed = 0, advisory = 0;
const check = (label: string, ok: boolean, extra = ''): void => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`); };
const warn = (label: string, ok: boolean, extra = ''): void => { if (!ok) advisory++; console.log(`${ok ? 'PASS' : 'WARN'} ${label}${extra ? ': ' + extra : ''}`); };
const info = (label: string, extra: string): void => console.log(`INFO ${label}: ${extra}`);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const NAME = /^[a-zA-Z0-9_-]{1,64}$/;                  // the name rule of Anthropic tools and of OpenAI functions
const ROOT_ONLY = ['oneOf', 'anyOf', 'allOf', 'not', 'enum']; // keywords neither provider accepts at the top of a tool schema (OpenAI: "not supported at the root")
const OPENAI_DESCRIPTION_MAX = 1024;                    // OpenAI's limit for a function description
const SCHEMA_BYTES_MAX = 16 * 1024;                     // not a provider limit: a schema this large costs every request, so it is worth a line

function schemaProblems(t: DataApiTool): { anthropic: string[]; openai: string[] } {
  const a: string[] = [], o: string[] = [];
  if (!NAME.test(t.name)) { a.push('name'); o.push('name'); }
  const s = t.inputSchema as Record<string, unknown>;
  if (s.type !== 'object') { a.push('schema type is not object'); o.push('schema type is not object'); }
  for (const k of ROOT_ONLY) if (k in s) { a.push(`top-level ${k}`); o.push(`top-level ${k}`); }
  if (t.description.trim() === '') { a.push('no description'); o.push('no description'); }
  if (t.description.length > OPENAI_DESCRIPTION_MAX) o.push(`description is ${t.description.length} characters`);
  if (s.properties !== undefined && !isObj(s.properties)) { a.push('properties is not an object'); o.push('properties is not an object'); }
  if (JSON.stringify(s).length > SCHEMA_BYTES_MAX) { a.push('schema is large'); o.push('schema is large'); }
  return { anthropic: a, openai: o };
}

/** The shape of a JSON value: key names and types only, never a value. */
function shapeOf(v: unknown, depth = 0): string {
  if (Array.isArray(v)) return `array(${v.length})${v.length > 0 && depth < 3 ? '<' + shapeOf(v[0], depth + 1) + '>' : ''}`;
  if (isObj(v)) return depth >= 3 ? 'object' : '{' + Object.keys(v).slice(0, 12).map(k => `${k.slice(0, 40)}:${shapeOf(v[k], depth + 1)}`).join(',') + '}';
  return v === null ? 'null' : typeof v;
}

async function main(): Promise<number> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'livetest-dataapi-'));
  try {
    const settings = new AiSettingsStore(path.join(dir, 'settings.json')); // no data key set: every request goes out keyless
    const vault = { async call<T>(): Promise<T> { throw Object.assign(new Error('no vault in the live test'), { code: 'unsupported' }); } };
    const lines: string[] = [];
    const broker = new DataApiBroker({ base: DATAAPI_ORIGIN, secrets: new VaultSecrets(vault), settings, log: l => lines.push(l) });
    info('origin', DATAAPI_ORIGIN);

    // ---- 1. tools/list ----
    let tools: DataApiTool[] = [];
    try { tools = await broker.tools('livetest'); } catch (e) { check('LIVE-tools-list: the broker lists the tools', false, `code=${String((e as { code?: unknown }).code)}`); }
    if (tools.length === 0) { info('log', lines.join(' | ')); check('LIVE-tools-some: at least one tool', false); return 1; }
    check('LIVE-tools-some: at least one tool', true, `${tools.length} tools`);
    check(`LIVE-tools-count: at most ${AI_MAX_TOOLS} (what ai.chat accepts)`, tools.length <= AI_MAX_TOOLS, String(tools.length));
    check('LIVE-tools-unique: tool names are unique', new Set(tools.map(t => t.name)).size === tools.length);
    let bad = 0;
    for (const t of tools) {
      const p = schemaProblems(t);
      if (p.anthropic.length || p.openai.length) { bad++; info(`tool ${t.name.slice(0, 64)}`, `anthropic=[${p.anthropic.join('; ')}] openai=[${p.openai.join('; ')}]`); }
    }
    check('LIVE-tools-anthropic: every tool name and schema is acceptable to the Anthropic rules', tools.every(t => schemaProblems(t).anthropic.length === 0), `${bad} tools with a finding`);
    check('LIVE-tools-openai: every tool name and schema is acceptable to the OpenAI rules', tools.every(t => schemaProblems(t).openai.length === 0), `${bad} tools with a finding`);
    const total = JSON.stringify(tools).length;
    warn('LIVE-tools-size: the whole list stays under 64 KiB (it goes with every request)', total <= 64 * 1024, `${total} bytes`);

    // ---- 2. one tool call ----
    const required = (t: DataApiTool): number => { const r = (t.inputSchema as { required?: unknown }).required; return Array.isArray(r) ? r.length : 0; };
    const tool = tools.find(t => required(t) === 0);
    if (!tool) { info('LIVE-call', 'SKIP: every tool needs an argument and none is guessed'); return failed > 0 ? 1 : 0; }
    info('LIVE-call', `tool=${tool.name.slice(0, 64)} with no arguments`);
    const r = await broker.call('livetest', tool.name, {});
    if (r.ok) {
      check('LIVE-call-shape: the reply is the envelope dataapi.ts parses (result.text, attribution)', true, `text ${r.text.length} chars, data ${r.data === null ? 'null' : typeof r.data}, ${r.attribution.length} attributions`);
      check('LIVE-call-attribution: every attribution has a name, an http(s) url and a licence', r.attribution.every(a => a.name !== '' && /^https?:\/\//i.test(a.url) && a.license !== ''));
    } else {
      info('LIVE-call', `reason=${r.reason}`);
      // Not ok: say whether the server refused (quota, key) or answered in a shape the broker rejects. One raw request shows the shape.
      if (r.reason === 'unavailable') {
        try {
          const res = await fetch(`${DATAAPI_ORIGIN}/v1/tool/${tool.name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: '{}', signal: AbortSignal.timeout(30_000) });
          const body = await res.text();
          let v: unknown = null;
          try { v = JSON.parse(body); } catch { /* not JSON */ }
          info('LIVE-call-raw', `status=${res.status} json=${v !== null} shape=${shapeOf(v)}`);
        } catch (e) { info('LIVE-call-raw', `request failed: ${(e as Error).name}`); }
      }
      check('LIVE-call-shape: the reply is the envelope dataapi.ts parses', r.reason === 'quota' || r.reason === 'key_required', `reason=${r.reason} (quota and key_required are the server's answers, not a shape problem)`);
    }
    info('broker log', lines.map(l => l.replace(/^dataapi: /, '')).join(' | '));
    return failed > 0 ? 1 : 0;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

void main().then(code => { console.log(failed > 0 ? `LIVE_FAIL ${failed} failed, ${advisory} warnings` : `LIVE_PASS ${advisory} warnings`); process.exitCode = code; }, e => { console.log(`LIVE_FAIL ${(e as Error).message.slice(0, 200)}`); process.exitCode = 1; });
