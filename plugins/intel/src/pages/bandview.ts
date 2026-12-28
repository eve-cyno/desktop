// What the status band says about the channels and the references: the board's states, from what the host and the tracker answer. No DOM.
import type { ChatChannelState } from '@eve-cyno/plugin-api';
import type { LocationProblem, ProblemReason, Reference } from '../logic/location.js';
import type { BandItem } from './feedview.js';

const LISTENING_MS = 5 * 60_000;   // a line this recent: the channels are live; older is just quiet
const MINUTE_MS = 60_000;

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

/** An alarm tool must not look healthy while deaf: one picked channel with no live log file is enough to say so. */
export function channelsBand(picks: string[], states: ChatChannelState[], now: number): BandItem {
  if (picks.length === 0) return { state: 'none', value: 'No channels', sub: 'Pick the intel channels to read.' };
  const byName = new Map(states.map(s => [s.channel, s]));
  const live = picks.flatMap(p => { const s = byName.get(p); return s?.following === true ? [s] : []; });
  const deaf = picks.filter(p => byName.get(p)?.following !== true);
  if (live.length === 0) return { state: 'deaf', value: 'Not listening', sub: 'Turn on Log Chat to File, or join the channel.' };
  if (deaf.length > 0) return { state: 'deaf', value: `${live.length} of ${picks.length} listening`, sub: `Not listening: ${deaf.join(', ')}` };
  const last = Math.max(...live.map(s => s.lastLineAt ?? -Infinity));
  if (now - last < LISTENING_MS) return { state: 'listening', value: `${picks.length} listening`, sub: picks.join(', ') };
  return { state: 'quiet', value: `${picks.length} quiet`, sub: last === -Infinity ? 'No line since the start.' : `Last line ${Math.floor((now - last) / MINUTE_MS)} min ago` };
}

const WHY: Record<ProblemReason, string> = { reauth: 'sign in again', stale: 'location is old', 'unknown-system': 'unknown system', offline: 'offline' };

/** An offline character is no problem, it is not playing. `unknown`: home names that are no system. */
export function referencesBand(refs: Reference[], problems: LocationProblem[], unknown: string[]): BandItem {
  const chars = refs.filter(r => r.kind === 'character'), homes = refs.filter(r => r.kind === 'home');
  const parts = [...(chars.length > 0 ? [plural(chars.length, 'character')] : []), ...(homes.length > 0 ? [plural(homes.length, 'home')] : [])];
  const bad = [...problems.filter(p => p.reason !== 'offline').map(p => `${p.label}: ${WHY[p.reason]}`), ...unknown.map(n => `${n}: ${WHY['unknown-system']}`)];
  if (bad.length > 0) return { state: 'problem', value: parts.join(', ') || 'No references', sub: bad.join(', ') };
  if (refs.length === 0) return { state: 'none', value: 'No references', sub: problems.length > 0 ? 'No character is online.' : 'Select characters or add home systems.' };
  return { state: 'ok', value: parts.join(', '), sub: [...chars.map(r => r.label), ...homes.map(r => `home: ${r.label}`)].join(', ') };
}
