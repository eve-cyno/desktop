// Session refs of evecyno.industry: every project or step that crosses the service is named by a random token of this page, never by a
// project id or a node key. `p_` names a project, `n_` a step (one node of one revision of one project); each is the prefix and 16 hex digits, drawn,
// kept in page memory and mapped back here. A new page draws new tokens. An unknown token, or one of the other kind, maps to null.

/** Fills the array with random bytes; `crypto.getRandomValues` by default (injectable for tests). */
export type RandomBytes = (bytes: Uint8Array<ArrayBuffer>) => void;

/** What a step ref names: the node `key` of revision `rev` of project `projectId`. */
export interface StepTarget { readonly projectId: string; readonly rev: number; readonly key: string }

export interface IndustryRefs {
  projectRef(id: string): string;
  projectId(ref: string): string | null;
  stepRef(step: StepTarget): string;
  step(ref: string): StepTarget | null;
}

/** A ref as the tools accept it: the prefix, an underscore and 16 lowercase hex digits. */
export const REF_PATTERN = /^[pn]_[0-9a-f]{16}$/;

const defaultRandom: RandomBytes = (b) => { globalThis.crypto.getRandomValues(b); };

interface Table<T> { to: Map<string, string>; from: Map<string, T> }

export function createIndustryRefs(random: RandomBytes = defaultRandom): IndustryRefs {
  const used = new Set<string>();
  const draw = (prefix: string): string => {
    for (;;) {
      const b = new Uint8Array(8);
      random(b);
      let hex = '';
      for (const x of b) hex += x.toString(16).padStart(2, '0');
      const token = `${prefix}_${hex}`;
      if (!used.has(token)) { used.add(token); return token; }
    }
  };
  const ref = <T>(t: Table<T>, prefix: string, key: string, value: T): string => {
    let r = t.to.get(key);
    if (r === undefined) { r = draw(prefix); t.to.set(key, r); t.from.set(r, value); }
    return r;
  };
  const projects: Table<string> = { to: new Map(), from: new Map() };
  const steps: Table<StepTarget> = { to: new Map(), from: new Map() };
  return {
    projectRef: (id) => ref(projects, 'p', id, id),
    projectId: (r) => projects.from.get(r) ?? null,
    stepRef: (s) => ref(steps, 'n', JSON.stringify([s.projectId, s.rev, s.key]), Object.freeze({ projectId: s.projectId, rev: s.rev, key: s.key })),
    step: (r) => steps.from.get(r) ?? null,
  };
}
