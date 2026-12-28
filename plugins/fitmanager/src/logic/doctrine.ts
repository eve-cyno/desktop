// Doctrine file convention: `//` lines around an EFT header carry doctrine, role, source and author. Pure text scanning; the engine parser
// skips `//` lines, so the text stays valid EFT. A block starts at the line the real engine starts a fit at (`eftHeader`), so blocks and the engine's
// ParsedFit list see the same headers; the importer pairs them by header line (`DoctrineBlock.line` = `ParsedFit.line`), never by index, so a block with no
// fit (or a fit with no block) gets no meta instead of a shifted one.
import { classifyEftLine, eftHeader } from './eftlines.js';

export interface DoctrineMeta { doctrine?: string; role?: string; source?: string; author?: string; license?: string; attribution?: string[] }
export interface DoctrineBlock {
  index: number;            // 0-based position among the blocks (not a key into the engine's list: pair by `line`)
  header: string;           // the header line without its `[` and a closing `]`
  line: number;             // 1-based line of the header, equal to the engine's ParsedFit.line of the same fit
  meta: DoctrineMeta;
  comments: string[];       // every other `//` line of this block, trimmed, with the leading `//`
}

const META = /^\/\/\s*(doctrine|role|source|author|license|attribution)\s*:(.*)$/i;

export function scanDoctrine(text: string): DoctrineBlock[] {
  const blocks: DoctrineBlock[] = [];
  let current: DoctrineBlock | null = null;
  let doctrine: string | undefined;
  let pending: string[] = [];                        // `//` lines seen since the last header or item line

  const flushInto = (b: DoctrineBlock): void => { b.comments.push(...pending); pending = []; };

  const lines = text.split('\n');                   // the engine's line numbering (a CR stays on the line and is trimmed away)
  lines.forEach((raw, i) => {
    const l = classifyEftLine(raw);
    if (l.kind === 'blank' || l.kind === 'fence') return;
    if (l.kind === 'comment') { pending.push(l.text); return; }
    const h = eftHeader(raw);
    if (h) {
      const meta: DoctrineMeta = {};
      const comments: string[] = [];
      let own: Omit<DoctrineMeta, 'doctrine' | 'attribution'> = {};
      const attribution: string[] = [];
      for (const p of pending) {
        const k = META.exec(p);
        const value = k?.[2]!.trim();
        if (!k || !value) { comments.push(p); continue; }
        const key = k[1]!.toLowerCase() as keyof DoctrineMeta;
        if (key === 'doctrine') doctrine = value;
        else if (key === 'attribution') attribution.push(value);
        else own = { ...own, [key]: value };
      }
      pending = [];
      if (doctrine !== undefined) meta.doctrine = doctrine;
      Object.assign(meta, own);
      if (attribution.length > 0) meta.attribution = attribution;
      current = { index: blocks.length, header: h.text.slice(1).replace(/\]$/, ''), line: i + 1, meta, comments };
      blocks.push(current);
      return;
    }
    if (current) flushInto(current);                 // an item line: the `//` lines before it belong to the fit being read
  });
  if (current) flushInto(current);                   // trailing `//` lines belong to the last fit
  return blocks;
}

const URL_PART = /^https?:\/\//i;

/** `// source:` as the export writes it, `{name} · {url}`: split on the last ' · ' followed by a URL. A bare URL is both name and url; anything else is a name. */
export function parseSource(value: string): { name: string; url?: string } {
  const v = value.trim();
  if (URL_PART.test(v)) return { name: v, url: v };
  const at = v.lastIndexOf(' · ');
  if (at > 0 && URL_PART.test(v.slice(at + 3).trim())) return { name: v.slice(0, at).trim(), url: v.slice(at + 3).trim() };
  return { name: v };
}

/** `// attribution:` as the export writes it, `{name} · {url} · {license}` (empty parts left out): the last URL part splits name before and licence after. */
export function parseAttribution(value: string): { name: string; url: string; license: string } {
  const parts = value.split(' · ').map((x) => x.trim());
  let at = -1;
  parts.forEach((x, i) => { if (URL_PART.test(x)) at = i; });
  if (at < 0) return { name: value.trim(), url: '', license: '' };
  return { name: parts.slice(0, at).join(' · '), url: parts[at]!, license: parts.slice(at + 1).join(' · ') };
}
