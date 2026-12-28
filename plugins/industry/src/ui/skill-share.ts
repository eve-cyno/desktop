// The skill reads of one visit to the wizard, shared by its steps. An answered read is asked again by each caller, as fresh as the broker's cache; a
// failed one is not: with 22 pilots two rounds of failures pass the broker's 30 errors in 60 s, which pause the whole plugin
// (cynod/internal/broker/budget.go). A failure is kept for every step until a retry clears it, so Build or buy, Who, Review and Create plan with the
// same skills, and none of them waits for a retry. A pilot whose skills were read earlier in the visit keeps them while a later read fails.
// A read that hangs is waited for SKILLS_WAIT_MS and then counts as failed; its answer counts when it lands.
// A retry asks one pilot first and the others, a few at a time, only while the reads succeed, so with ESI down it costs one error. It runs once a
// minute by itself, and when the player asks (again), RETRY_GAP_MS after the last one at the soonest. What it reads counts at once for all pilots.
import type { EsiSkills } from '../plan/skills.js';
import { skillsFailure } from '../plan/esi-skills.js';
import type { Timer } from '../prices/gateway.js';

/** The wait before the failed reads are tried again: the broker's error window (ErrorWindow). */
export const SKILLS_RETRY_MS = 60_000;
/** The shortest time between two retries, however often the player asks. */
export const RETRY_GAP_MS = 15_000;
/** The longest a step waits for a skill read; without it every four pilots whose reads hang would add a call timeout of the gateway. */
export const SKILLS_WAIT_MS = 20_000;
/** The pilots a retry asks at once, after the first one answered. */
const BATCH = 4;

interface SkillPort { skills(characterId: number): Promise<EsiSkills | null> }
/** `due`: the player has started this pilot's sign-in, so the next caller asks ESI again. */
interface Held { readonly error: unknown; due: boolean }
type Answer = { readonly id: number; readonly skills: EsiSkills | null } | { readonly id: number; readonly error: unknown };

const isReauth = (h: Held): boolean => skillsFailure(h.error).state === 'reauth';
const unrefTimer: Timer = { set: (fn, ms) => { const h = setTimeout(fn, ms); (h as { unref?(): void }).unref?.(); return h; }, clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

export class SkillShare implements SkillPort {
  private readonly out = new Map<number, Promise<EsiSkills | null>>();
  /** The last skills read in this visit, per pilot. */
  private readonly known = new Map<number, EsiSkills>();
  /** The failed reads that are kept, the one asked longest ago first. */
  private readonly failed = new Map<number, Held>();
  private readonly listeners = new Set<() => void>();
  private timer: unknown = null;
  private running: Promise<void> | null = null;
  private lastRetry = -Infinity;
  private gone = false;

  /** `hold`: true while what a retry read must not be used (a project is being created from the skills of the plan on screen). */
  constructor(private readonly port: SkillPort, private readonly clock: { now(): number }, private readonly timers: Timer = unrefTimer, private readonly hold: () => boolean = () => false) {}

  skills(id: number): Promise<EsiSkills | null> {
    const held = this.failed.get(id);
    if (held !== undefined && !held.due) return this.kept(id, held);
    const now = this.out.get(id);
    if (now !== undefined) return now;
    const asked = this.read(id);
    const p = this.bounded(id, asked).then((a) => {
      this.out.delete(id);
      if (!('error' in a)) { if (this.take([a])) this.tell(); return a.skills; }
      this.keep(id, a.error);
      this.schedule();
      return this.kept(id, this.failed.get(id)!);
    });
    this.out.set(id, p);
    return p;
  }
  /** Calls `fn` when skills that had failed were read, or read anew after a failure with another result. */
  onNew(fn: () => void): () => void { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  /** The player asks for a retry; settles when it is over. */
  again(): Promise<void> {
    if (this.running !== null) return this.running;
    const wait = this.lastRetry + RETRY_GAP_MS - this.clock.now();
    this.stop();
    return this.running = (wait > 0 ? new Promise<void>((res) => { this.timer = this.timers.set(res, wait); }) : Promise.resolve())
      .then(() => this.retry()).finally(() => { this.running = null; this.lastRetry = this.clock.now(); this.schedule(); });
  }
  /** The player has started the sign-in of this pilot. */
  signIn(id: number): void { const held = this.failed.get(id); if (held !== undefined) held.due = true; }
  dispose(): void { this.gone = true; this.stop(); this.listeners.clear(); }

  private read(id: number): Promise<Answer> { return this.port.skills(id).then((skills) => ({ id, skills }), (error: unknown) => ({ id, error })); }
  /** `asked`, or a failure after SKILLS_WAIT_MS; an answer that lands later is taken then. */
  private bounded(id: number, asked: Promise<Answer>): Promise<Answer> {
    return new Promise((resolve) => {
      let over = false;
      const wait = this.timers.set(() => { over = true; resolve({ id, error: Object.assign(new Error('the skill read took too long'), { code: 'esi_timeout' }) }); }, SKILLS_WAIT_MS);
      void asked.then((a) => {
        this.timers.clear(wait);
        if (!over) resolve(a);
        else if (!('error' in a) && !this.gone && !this.hold() && this.failed.has(id) && this.take([a])) this.tell();
      });
    });
  }
  private kept(id: number, held: Held): Promise<EsiSkills | null> {
    const last = isReauth(held) ? undefined : this.known.get(id);
    return last === undefined ? Promise.reject(held.error) : Promise.resolve(last);
  }
  private keep(id: number, error: unknown): void { this.failed.delete(id); this.failed.set(id, { error, due: false }); }
  /** Takes what was read; true when a pilot that had failed has other skills now than the steps were given. */
  private take(got: ReadonlyArray<{ readonly id: number; readonly skills: EsiSkills | null }>): boolean {
    let changed = false;
    for (const { id, skills } of got) {
      const held = this.failed.get(id);
      const given = held === undefined || isReauth(held) ? undefined : this.known.get(id);
      if (held !== undefined && (given === undefined || JSON.stringify(given) !== JSON.stringify(skills))) changed = true;
      this.failed.delete(id);
      if (skills === null) this.known.delete(id); else this.known.set(id, skills);
    }
    return changed;
  }
  private tell(): void { for (const fn of [...this.listeners]) fn(); }
  private stop(): void { if (this.timer !== null) { this.timers.clear(this.timer); this.timer = null; } }
  private schedule(): void {
    if (this.gone || this.timer !== null || this.running !== null || this.failed.size === 0) return;
    this.timer = this.timers.set(() => { this.timer = null; void this.again(); }, SKILLS_RETRY_MS);
  }
  private async retry(): Promise<void> {
    // A pilot being signed in goes first, one that must sign in again last: its failure says nothing about ESI.
    const rank = (h: Held): number => (h.due ? 0 : isReauth(h) ? 2 : 1);
    const ids = [...this.failed].sort(([, a], [, b]) => rank(a) - rank(b)).map(([id]) => id);
    const got: Array<{ id: number; skills: EsiSkills | null }> = [];
    for (let from = 0, n = 1; from < ids.length && !this.gone; from += n, n = BATCH) {
      const answers = await Promise.all(ids.slice(from, from + n).map((id) => this.read(id)));
      for (const a of answers) if ('error' in a) this.keep(a.id, a.error); else got.push(a);
      if (answers.some((a) => 'error' in a)) break;
    }
    if (!this.gone && !this.hold() && this.take(got)) this.tell();
  }
}
