// The ring slot marker: a short text that stands for a fitted module (up to three characters, four only when two different modules of one fit would
// otherwise look alike). Pure and free of platform types, so the design board script reads it too.
const ROMAN: Readonly<Record<string, number>> = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10 };
/** Meta, tech and faction words: they never name the kind of module, so they are not part of its marker. */
const NOISE: ReadonlySet<string> = new Set([
  'compact', 'enduring', 'scoped', 'restrained', 'upgraded', 'experimental', 'prototype', 'limited', 'navy', 'fleet', 'federation', 'republic', 'imperial',
  'caldari', 'gallente', 'amarr', 'minmatar', 'domination', 'dread', 'guristas', 'shadow', 'serpentis', 'true', 'sansha', 'blood', 'raider', 'angel', 'cartel',
  'coreli', 'centus', 'modified', 'abyssal', 'x-type', 'c-type', 'b-type', 'a-type', 'm-type', 'corpus', 'centum', 'centii', 'corelum', 'gist', 'pith', 'dark', 'corpum', 'corpii', 'pithum', 'pithi', 'gistum', 'gisti', 'ammatar', 'khanid', 'thukker', 'syndicate', 'tash-murkon', 'ore', 'civilian',
]);

interface Parts { tier: string; tokens: string[]; noise: string[] }

function parts(name: string): Parts {
  const raw = name.split(/\s+/).filter((w) => w !== '');
  const last = raw.at(-1);
  const tier = last !== undefined && ROMAN[last] !== undefined ? String(ROMAN[last]) : '';
  const isNoise = (w: string): boolean => NOISE.has(w.toLowerCase()) || /^[A-Za-z]+'s$/.test(w);
  const noise = raw.filter(isNoise);
  const tokens = raw.filter((w) => ROMAN[w] === undefined && !isNoise(w) && !(/\d/.test(w) && !/^\d/.test(w)));
  return { tier, tokens, noise };
}
const letter = (w: string): string => /[A-Za-z]/.exec(w)?.[0]?.toUpperCase() ?? '';
/** The leading digits of the first kept word (a size: 1MN, 200mm), at most two, and the initials of the other words. */
function sizeAndInitials(p: Parts): { size: string; rest: string; single: boolean } {
  const first = p.tokens[0] ?? '';
  const d = /^\d+/.exec(first)?.[0];
  if (d !== undefined) return { size: d.slice(0, 2), rest: p.tokens.slice(1).map(letter).join(''), single: false };
  if (p.tokens.length === 1) return { size: '', rest: first.replace(/[^A-Za-z]/g, '').toUpperCase(), single: true };
  return { size: '', rest: p.tokens.map(letter).join(''), single: false };
}
/** The marker by initials: size digits, then letters, at most `cap` characters (a single-word name gives its first letters, at most three). */
function initialsOf(p: Parts, cap: number): string {
  const { size, rest, single } = sizeAndInitials(p);
  return (size + rest).slice(0, single ? Math.min(cap, 3) : cap);
}

/** The candidates of one name, best first. */
function candidates(name: string): string[] {
  const p = parts(name);
  const l0 = initialsOf(p, 3);
  const out = [l0];
  if (p.tier !== '') {
    // The tier tells I from II: keep the size, shorten the letters (LS1, 20A2: four characters only when the size needs them).
    const { size, rest } = sizeAndInitials(p);
    out.push(size + (size.length + p.tier.length >= 3 ? rest.slice(0, 1) : rest.slice(0, 3 - size.length - p.tier.length)) + p.tier);
  }
  // A meta or faction word only as a last letter, after the real initials: three characters first (Caldari Navy Large Shield Extender: LSC), four when that is taken (LSEC).
  const lead = p.noise[0] !== undefined ? letter(p.noise[0]) : '';
  if (lead !== '') { out.push(initialsOf(p, 2) + lead); out.push(initialsOf(p, 3) + lead); }
  const lastWord = p.tokens.at(-1) ?? '';
  const second = lastWord.length > 1 ? lastWord[1]!.toUpperCase() : '';
  if (second !== '') out.push((l0 + second).slice(0, 4));
  if (p.tier !== '') out.push((l0 + p.tier).slice(0, 4));
  return out.map((c) => (c === '' ? name.slice(0, 1).toUpperCase() : c));
}

/** The marker of the first three initials of one name (no other module in view). */
export function initials(name: string): string {
  return candidates(name)[0]!;
}

/** One marker per distinct name, so that two different modules of one fit never share a marker. */
export function markersOf(names: readonly string[]): Map<string, string> {
  const distinct = [...new Set(names)];
  const cand = new Map(distinct.map((n) => [n, candidates(n)]));
  const out = new Map<string, string>();
  const taken = new Set<string>();
  let open = distinct;
  for (let level = 0; open.length > 0 && level < 8; level++) {
    const byCand = new Map<string, string[]>();
    for (const n of open) {
      const c = cand.get(n)![Math.min(level, cand.get(n)!.length - 1)]!;
      byCand.set(c, [...(byCand.get(c) ?? []), n]);
    }
    const next: string[] = [];
    for (const [c, ns] of byCand) {
      if (ns.length === 1 && !taken.has(c)) { out.set(ns[0]!, c); taken.add(c); } else next.push(...ns);
    }
    open = next;
  }
  let n = 2;
  for (const name of open) { let m = `${initials(name).slice(0, 3)}${n}`; while (taken.has(m)) m = `${initials(name).slice(0, 3)}${++n}`; out.set(name, m); taken.add(m); n++; }
  return out;
}
