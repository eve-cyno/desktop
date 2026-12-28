// The ESI job ids a project's facts link: what another project sends as `linkedElsewhere`.
//
// The fold follows the engine's foldFacts (eve-cyno-data industry/track_facts.go, engine 2.2.0) for links only:
//   rule 1: facts fold in (at, id) order;
//   rule 2: a correction voids the strictly earlier fact its ref names; walking from the last fact, a correction acts only when no
//           later correction voided it, so a correction of a correction restores the original; any other correction is ignored;
//   rule 8: a job key outside the basis list is ignored, but only when the caller passes that list (`keys`). Without it every link
//           counts: the conservative side, a row is then never offered to this project;
//   rule 3: a link needs a job key and an ESI id; a later link of a key replaces it, a link of an ESI id held by another key moves it;
//   rule 4: an unlink removes the key's link;
//   rule 7: `delivered_seen` with a job key marks the job delivered; `step_skipped` with a job key and no step marks it cancelled (a later
//           mark replaces an earlier one). `step_done_manual` marks only a manual job, never a facility job or a `basis.carried` key, so
//           it marks nothing here: the marks serve the carried jobs, which the engine leaves out of TrackResult.jobs (track.go:504-508).
import type { Fact } from '../store/schema.js';

export type JobMark = 'delivered' | 'cancelled';
export interface LinkFold {
  /** Job key to the ESI job id it is linked to. */
  readonly links: Map<string, number>;
  /** Job key to its last delivered or cancelled mark. */
  readonly marks: Map<string, JobMark>;
}

export function linkedEsiJobs(facts: readonly Fact[], keys?: ReadonlySet<string>): Set<number> {
  return new Set(foldLinks(facts, keys).links.values());
}

export function foldLinks(facts: readonly Fact[], keys?: ReadonlySet<string>): LinkFold {
  const fs = facts.map((f) => ({ f, at: Date.parse(f.at) }));
  fs.sort((a, b) => a.at - b.at || (a.f.id < b.f.id ? -1 : a.f.id > b.f.id ? 1 : 0));

  const pos = new Map<string, number>();
  fs.forEach((x, i) => pos.set(x.f.id, i));
  const target = fs.map((x, i) => {
    if (x.f.kind !== 'correction') return -1;
    const k = x.f.ref === undefined ? undefined : pos.get(x.f.ref);
    return k !== undefined && k < i ? k : -1;
  });
  const voided = fs.map(() => false);
  for (let i = fs.length - 1; i >= 0; i--) if (!voided[i] && target[i]! >= 0) voided[target[i]!] = true;

  const links = new Map<string, number>();
  const marks = new Map<string, JobMark>();
  const byEsi = new Map<number, string>();
  fs.forEach(({ f }, i) => {
    if (voided[i] || f.kind === 'correction') return;
    if (f.jobKey !== undefined && f.jobKey !== '' && keys !== undefined && !keys.has(f.jobKey)) return;
    if (f.kind === 'job_linked') {
      if (f.jobKey === undefined || f.jobKey === '' || f.esiJobId === undefined || f.esiJobId === 0) return;
      const old = links.get(f.jobKey);
      if (old !== undefined) byEsi.delete(old);
      const other = byEsi.get(f.esiJobId);
      if (other !== undefined) links.delete(other);
      links.set(f.jobKey, f.esiJobId);
      byEsi.set(f.esiJobId, f.jobKey);
    } else if (f.kind === 'job_unlinked' && f.jobKey !== undefined && f.jobKey !== '') {
      const old = links.get(f.jobKey);
      if (old !== undefined) { byEsi.delete(old); links.delete(f.jobKey); }
    } else if (f.kind === 'delivered_seen' && f.jobKey !== undefined && f.jobKey !== '') {
      marks.set(f.jobKey, 'delivered');
    } else if (f.kind === 'step_skipped' && f.jobKey !== undefined && f.jobKey !== '' && (f.step === undefined || f.step === '')) {
      marks.set(f.jobKey, 'cancelled');
    }
  });
  return { links, marks };
}
