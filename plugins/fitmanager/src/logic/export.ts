// Export. Copy EFT is plain EFT; the page copies inside the click through the injected page.copy.
// A file keeps the doctrine convention (// doctrine, role, author, source above the header; a description only as // lines), holds whole fits, at most 1 MiB UTF-8.
import type { EngineFit } from '../engine/types.js';
import type { Provenance } from './model.js';
import { hasAttribution } from './badges.js';
import { t } from './strings.js';
import { renderName } from './format.js';
import { sourceLabel } from './sources.js';

const MIB = 1024 * 1024;
const utf8 = (s: string): number => new TextEncoder().encode(s).length;

export interface ExportItem { name: string; fit: EngineFit; description?: string; provenance: Provenance }
interface Renderer { render(fit: EngineFit, name: string): Promise<string> }
interface PageCopy { copy(text: string): boolean }

const isCommunity = (p: Provenance): boolean => p.source === 'dataapi' || hasAttribution(p);

/** The optional undefined members let a caller read id/message/text/action without narrowing first. */
type Failed = { kind: 'failed'; copied: false; id?: undefined; message?: undefined; text?: undefined; action?: undefined };
export type CopyOutcome =
  | { kind: 'copied'; copied: true; text: string; id: 'fm.ex.1' | 'fm.ex.7'; message: string; action?: 'fm.ex.7.act.copyAttribution' }
  | (Failed);

/** Several fits to the clipboard as one text: each as EFT, one blank line between them. */
export async function copyEfts(deps: { engine: Renderer; page: PageCopy }, items: readonly ExportItem[]): Promise<CopyOutcome> {
  const parts: string[] = [];
  for (const it of items) parts.push(await deps.engine.render(it.fit, renderName(it.name)));
  const text = parts.join('\n\n');
  if (!deps.page.copy(text)) return { kind: 'failed', copied: false };
  return { kind: 'copied', copied: true, text, id: 'fm.ex.1', message: t('fm.ex.1', { name: items.map((i) => i.name).join(', ') }) };
}

export async function copyEft(deps: { engine: Renderer; page: PageCopy }, item: ExportItem): Promise<CopyOutcome> {
  const text = await deps.engine.render(item.fit, renderName(item.name));
  if (!deps.page.copy(text)) return { kind: 'failed', copied: false };
  if (isCommunity(item.provenance)) return { kind: 'copied', copied: true, text, id: 'fm.ex.7', message: t('fm.ex.7', { name: item.name }), action: 'fm.ex.7.act.copyAttribution' };
  return { kind: 'copied', copied: true, text, id: 'fm.ex.1', message: t('fm.ex.1', { name: item.name }) };
}

/** "{fit} · {source} · by {author} · {url} · {license}"; a part the source left out is left out. */
export function attributionLine(item: ExportItem): string {
  const p = item.provenance;
  const parts = [item.name, sourceLabel(p.sourceName), p.author ? `by ${p.author}` : undefined, p.sourceUrl, p.license];
  return parts.filter((x): x is string => typeof x === 'string' && x !== '').join(' · ').replace(/\s*\n\s*/g, ' ');
}

export async function copyAttribution(deps: { page: PageCopy }, item: ExportItem):
  Promise<{ kind: 'copied'; copied: true; text: string; id: 'fm.ex.7.done'; message: string } | Failed> {
  const text = attributionLine(item);
  if (!deps.page.copy(text)) return { kind: 'failed', copied: false };
  return { kind: 'copied', copied: true, text, id: 'fm.ex.7.done', message: t('fm.ex.7.done') };
}

// ---- file export ------------------------------------------------------------------------------------------------------------------------------

const oneLine = (s: string): string => s.replace(/\s*[\r\n]+\s*/g, ' ').trim();

/** The // lines and the EFT of one fit. `prev` is the doctrine of the fit before it in the same file. */
function block(item: ExportItem, eft: string, prev: string | undefined): string {
  const p = item.provenance; const lines: string[] = [];
  if (p.doctrine && p.doctrine !== prev) lines.push(`// doctrine: ${oneLine(p.doctrine)}`);
  if (p.role) lines.push(`// role: ${oneLine(p.role)}`);
  if (p.author) lines.push(`// author: ${oneLine(p.author)}`);
  if (p.sourceUrl || p.sourceName) lines.push(`// source: ${[...new Set([p.sourceName, p.sourceUrl].filter((x): x is string => !!x).map(oneLine))].join(' · ')}`);
  if (p.license) lines.push(`// license: ${oneLine(p.license)}`);
  for (const a of p.attribution ?? []) lines.push(`// attribution: ${[a.name, a.url, a.license].filter(Boolean).map(oneLine).join(' · ')}`);
  if (item.description) for (const l of item.description.split(/\r?\n/)) if (l.trim() !== '') lines.push(`// description: ${l.trim()}`);
  return lines.map((l) => `${l}\n`).join('') + (eft.endsWith('\n') ? eft : `${eft}\n`);
}

export interface SaveStep { status: 'saved' | 'cancelled'; done: boolean; message?: string; label?: string }
export interface ExportSession {
  total: number; notice: string | null; label: string | null;
  next(): Promise<SaveStep>;
}

export async function exportFits(
  deps: { engine: Renderer; files: { saveText(p: { suggestedName: string; text: string; extensions?: string[] }): Promise<boolean> } },
  items: ExportItem[], opts: { suggestedName: string },
): Promise<ExportSession> {
  const eft: string[] = [];
  for (const it of items) eft.push(await deps.engine.render(it.fit, renderName(it.name)));
  const files: string[] = [];
  let cur: string[] = []; let size = 0; let prev: string | undefined;
  items.forEach((it, i) => {
    let b = block(it, eft[i]!, prev); let n = utf8(b) + (cur.length ? 1 : 0);
    if (cur.length && size + n > MIB) { files.push(cur.join('\n')); cur = []; size = 0; prev = undefined; b = block(it, eft[i]!, prev); n = utf8(b); }
    if (n > MIB) throw Object.assign(new Error(`"${it.name}" is over 1 MiB`), { code: 'too_large' });
    cur.push(b); size += n; prev = it.provenance.doctrine;
  });
  if (cur.length) files.push(cur.join('\n'));
  const total = files.length;
  const name = (i: number): string => `${opts.suggestedName}${total > 1 ? `-${i + 1}-of-${total}` : ''}.txt`;
  const label = (i: number): string => t('fm.ex.3.act.save', { i: i + 1, k: total });
  let at = 0;
  return {
    total,
    notice: total > 1 ? t('fm.ex.3', { k: total }) : null,
    label: total > 1 ? label(0) : null,
    async next() {
      if (at >= total) return { status: 'saved', done: true, message: t('fm.ex.2', { n: items.length }) };
      const ok = await deps.files.saveText({ suggestedName: name(at), text: files[at]!, extensions: ['txt'] });
      if (!ok) return { status: 'cancelled', done: false, ...(total > 1 ? { label: label(at) } : {}) };
      at++;
      return at >= total ? { status: 'saved', done: true, message: t('fm.ex.2', { n: items.length }) } : { status: 'saved', done: false, label: label(at) };
    },
  };
}
