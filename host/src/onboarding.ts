// The first-run wizard's memory: `<userData>/onboarding.json` is `{version: 1, done: true}` once the wizard was finished or skipped.
// Pure (no Electron). The wizard shows once, on the first start: no character in the vault and no file. A profile that has characters never sees it.
// Never nag: a file that is locked (Windows), damaged or from a newer version keeps the wizard away for the session. A busy file is left alone; a damaged
// one or one from a newer version is set aside by the reader, so a later start finds none and the wizard can show again.
import { readJsonDetailed, writeFileAtomic } from './atomicfile';
import type { ReadIO } from './atomicfile';

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const accept = (v: unknown): boolean => isObj(v) && v.version === 1 && typeof v.done === 'boolean';

export class OnboardingStore {
  private done = false;
  /** The file could not be read as it is (busy, damaged, from a newer version): the wizard stays away for this session. */
  private locked = false;

  constructor(private readonly file: string, io?: ReadIO) {
    const r = readJsonDetailed(file, accept, io);
    if (r.status === 'busy' || r.status === 'quarantined') this.locked = true;
    else if (r.status === 'ok') this.done = (r.value as { done: boolean }).done;
  }

  /** Whether the wizard opens now: nothing done before, the file readable, and no character in the vault. */
  shouldShow(vaultHasCharacters: boolean): boolean { return !this.locked && !this.done && !vaultHasCharacters; }

  /** The wizard was finished or skipped (or the profile already had characters): it never shows again. A write that fails keeps the answer for this session only. */
  markDone(): void {
    this.done = true;
    if (this.locked) return;
    try { writeFileAtomic(this.file, JSON.stringify({ version: 1, done: true }, null, 2) + '\n'); }
    catch (e) { console.warn(`onboarding: saving failed (${(e as { code?: string })?.code ?? 'error'})`); }
  }
}

export type FirstRunDecision = 'show' | 'done' | 'later';

/**
 * The first start's decision, taken on a settled vault state: cynod answers `probing` while it probes the keychain (up to 5 s), so one read
 * right after `vault.init()` is not enough. Each round re-reads the state and the list through `refresh`. `available` and `sso_unavailable` are known
 * (the list is real under both): characters mean `done`, none mean `show`. A locked keychain, a damaged vault or a probe that outlasts `timeoutMs`
 * answer `later` (so does a list that stays unreadable): nothing is shown and nothing is marked, so a later start decides again.
 */
export async function decideFirstRun(d: {
  /** Re-reads the state and the list; true when the list was read. */
  refresh: () => Promise<boolean>;
  state: () => { available: boolean; reason?: string };
  characterCount: () => number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  timeoutMs: number;
}): Promise<FirstRunDecision> {
  const deadline = d.now() + d.timeoutMs;
  for (;;) {
    let listRead = false;
    try { listRead = await d.refresh(); } catch { /* keep the last known state */ }
    const st = d.state();
    if (st.available || st.reason === 'sso_unavailable') {
      if (!listRead) { if (d.now() >= deadline) return 'later'; await d.sleep(250); continue; } // a failed list read may hide characters: read again, never show on a guess
      return d.characterCount() > 0 ? 'done' : 'show';
    }
    if (st.reason !== 'probing') return 'later';
    if (d.now() >= deadline) return 'later';
    await d.sleep(250);
  }
}

/** Whether the first-run wizard may open: always in a product build (the env switch is ignored there); in a test build only for a mode that asks for it or EVECYNO_TEST_ONBOARDING=1. */
export function onboardingEnabled(testBuild: boolean, optOnboarding: boolean | undefined, env: Record<string, string | undefined>): boolean {
  return !testBuild || optOnboarding === true || env.EVECYNO_TEST_ONBOARDING === '1';
}
