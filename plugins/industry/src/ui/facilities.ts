// The Facilities screen, built from the board plugin-industry-facilities.html: a profile list and the editor of the selected profile,
// the engine's resulting bonuses per product group, the sov-upgrade dialog, the delete dialog, and the empty, loading and error states.
// Refresh from ESI also reads the profile's structure by id when the optional scope esi-universe.read_structures.v1 is granted, and
// asks for the scope (the board's prefill prompt) when it is not. This read draws the structure name live and does not store it (a corporation import and Add structures you used do, as the label).
// The system, the NPC station and the structure type are picked by name: the bundled solar-systems list, public ESI and the engine catalog.
// Export and Import take the editor's place (the open draft stays as it is): export reads the saved profiles only, import writes only the
// code that was previewed. The code and everything read from it go to the DOM as text.
// Import from corporation takes the same place. It asks for the missing optional scopes, reads the structure list and the assets of each
// corporation of the host's characters, and writes what corpmerge.ts gives. Only that is kept: nothing else of an ESI answer is stored or logged.
// Add structures you used takes the same place. It lists the structures the user's industry jobs ran in (facilities/used.ts) and Add makes
// one profile per press from what ESI gave; the owner and the state of a structure are neither stored nor logged.
// Every hook, class and state the screen writes is declared below; test/design.test.ts holds them against the board. No HTML strings: text goes through textContent.
import { aging, setText } from './ages.js';
import type { Catalog, FacilityEngine, FacilityField, FacilityProfile, FieldSource, Security, TermsResult, TermsRow } from '../facilities/model.js';
import { NPC_TAX_E4 } from '../facilities/model.js';
import type { Store } from '../store/store.js';
import type { ActivityId } from '../store/schema.js';
import { upwellHull } from '../facilities/hulls.js';
import { bonusCells, costCell, e4ToPercent, percentToE4, rowNotes, structureBonuses, storeMessageText, warningNote } from '../facilities/format.js';
import { forProfile } from '../facilities/terms.js';
import type { TermsActivity } from '../facilities/terms.js';
import { applyPrefill, applyStructure, blankProfile, isDirty, npcStation, pickSystem, setActivityField, setField } from '../facilities/editor.js';
import type { EditableValue } from '../facilities/editor.js';
import { LOCATION_SCOPE, readDocked } from '../facilities/docked.js';
import { prefillStructure, readSystem, stationsStatus, STRUCTURE_SCOPE } from '../facilities/prefill.js';
import type { EsiLane, StationInfo, StructureEsi, SystemInfo } from '../facilities/prefill.js';
import { SERVICES } from '../facilities/services.js';
import { SYSTEMS } from '../facilities/systems.data.js';
import { systemHits } from '../facilities/system-search.js';
import { decodeCode, exportCode, hidesLabel, importCode, shareProblem, shareSystemName, shareTypeName, standInLabel, SHARE_PROFILES_MAX, STRUCTURE_ID_MIN } from '../facilities/share.js';
import { labelProblem, labelReason } from '../facilities/label.js';
import { readCorpFittings, readCorpName, readCorpStructures } from '../facilities/corp.js';
import type { CorpStructures, StopReason } from '../facilities/corp.js';
import { mergeStructures } from '../facilities/corpmerge.js';
import type { CorpMergeBatch, MergeReport } from '../facilities/corpmerge.js';
import type { SharedProfile, ShareStore } from '../facilities/share.js';
import { usedStructures, USED_SOURCE_FAILED } from '../facilities/used.js';
import type { UsedAssets, UsedRead, UsedRow, UsedState } from '../facilities/used.js';
import type { PermissionsNamespace } from '@eve-cyno/plugin-api';
import { slottedEsi } from '../facilities/budget.js';
import { uuid7 } from '../store/uuid7.js';
import { el, icon } from './dom.js';
import { IconLoader, bootIconPort, copyNameButton, focusField, itemCell, itemThumb } from './item.js';
import { legalFooter } from './legal.js';
import { note as m7note } from './m7.js';
import { counted } from '../plural.js';

export const HOOKS = ['bar', 'editor', 'profile-list', 'refresh', 'unsaved-chip', 'profile-row', 'new-profile', 'field', 'field-source', 'rig-slot', 'service-toggle', 'result-row', 'result-me',
  'result-te', 'result-cost', 'result-can', 'result-unverified', 'result-warn', 'rule-supercap', 'rule-rig-overlap', 'sov-confirm', 'sov-dialog', 'sov-cancel', 'sov-accept', 'save', 'discard',
  'delete-profile', 'rig-picker', 'rig-option', 'rig-pick', 'rig-remove', 'rig-removed', 'rig-remove-confirm', 'rig-remove-yes', 'rig-remove-keep', 'tax-field', 'index-field', 'prefill-prompt', 'prefill-allow', 'prefill-manual', 'prefill-note', 'age-esi', 'delete-dialog', 'delete-confirm', 'delete-cancel', 'msg-empty', 'msg-loading', 'msg-error',
  'kind-option', 'system-search', 'system-results', 'system-option', 'system-pick', 'system-none', 'system-help', 'station-select', 'station-reading', 'station-error', 'station-retry',
  'docked-block', 'structure-docked', 'station-docked', 'structure-docked-note', 'station-docked-note', 'docked-character', 'docked-allow', 'docked-cancel',
  'station-none', 'station-partial', 'structure-type-select', 'structure-type-other', 'structure-id', 'structure-id-help', 'refresh-why',
  'export-profile', 'export-all', 'export-all-why', 'export-panel', 'export-saved', 'export-code', 'export-select', 'export-id', 'export-note', 'export-done',
  'import-open', 'import-panel', 'import-code', 'import-preview', 'import-row', 'import-error', 'import-confirm', 'import-cancel',
  'import-why',
  'corp-import', 'corp-panel', 'corp-prompt', 'corp-allow', 'corp-decline', 'corp-refused', 'corp-ask-failed', 'corp-reauth', 'corp-signed-out', 'corp-npc', 'corp-no-role', 'corp-failed', 'corp-retry',
  'corp-none', 'corp-reading', 'corp-result', 'corp-row', 'corp-skipped', 'corp-npc-skipped', 'corp-no-director', 'corp-assets-declined', 'corp-data-off', 'corp-rigs-not-read', 'corp-partial',
  'corp-stopped', 'corp-done', 'rigs-not-given', 'tax-assumed',
  'used-open', 'used-panel', 'used-prompt', 'used-allow', 'used-decline', 'used-refused', 'used-ask-failed', 'used-reading', 'used-unavailable', 'used-no-access', 'used-unreadable', 'used-npc',
  'used-none', 'used-list', 'used-row', 'used-add', 'used-more', 'used-done',
  'profile-select', 'profile-delete', 'delete-tools', 'delete-selected', 'delete-corp', 'delete-help', 'delete-count', 'delete-names', 'delete-name', 'delete-notice', 'delete-undo', 'npc-facts'];
export const CLASSES = ['in-fsplit', 'in-flist', 'in-prof', 'in-name', 'in-dim', 'in-mono', 'in-wchips', 'in-chip', 'in-btn', 'in-fed', 'in-fgrid', 'in-field', 'in-lab', 'in-input', 'in-fsec',
  'in-svc', 'in-check', 'in-rigs', 'in-rig', 'in-pgs', 'in-pg', 'in-pgv', 'in-pgc', 'in-pgn', 'in-note', 'in-ask2', 'in-fsave', 'in-grow', 'in-msg', 'in-sk', 'in-skel', 'in-dlg', 'in-stack',
  'in-nact', 'in-under', 'in-age', 'in-bar', 'in-title', 'in-sub', 'in-tools', 'in-ico', 'in-seg', 'in-picks', 'in-rwhy', 'in-flact', 'in-share', 'in-copyf', 'in-cands', 'in-cand', 'in-ms', 'in-prog', 'in-box', 'in-bact', 'in-ovl', 'in-ovl-under', 'in-facts', 'in-notice', 'in-docked'];
/** The element ids the board writes (a label's `for`, `aria-describedby`). */
export const IDS = ['in-f-system', 'in-f-system-help', 'in-f-station', 'in-f-type', 'in-f-sid', 'in-f-sid-help', 'in-refresh-why', 'in-f-export', 'in-f-import', 'in-export-all-why', 'in-import-why'] as const;
const [ID_SYSTEM, ID_SYSTEM_HELP, ID_STATION, ID_TYPE, ID_SID, ID_SID_HELP, ID_REFRESH_WHY, ID_EXPORT, ID_IMPORT, ID_EXPORT_ALL_WHY, ID_IMPORT_WHY] = IDS;
export const STATES = ['esi', 'manual', 'ok', 'bad', 'warn'];

export interface FacilitiesDeps {
  store: Pick<Store, 'listFacilities' | 'putFacility' | 'deleteFacility'>;
  engine: FacilityEngine;
  gateway: EsiLane;
  characterId: number;
  /** ISO time stamped on a prefill. */
  now: () => string;
  /** Hosted by the shell: no bar and no footer of its own (the shell draws both); the refresh button sits in a tools row above the body. */
  embedded?: boolean;
  /** The host's optional-permissions namespace; absent when the host has none (the structure read then stays off and Allow leaves manual entry). */
  permissions?: Pick<PermissionsNamespace, 'get' | 'request'>;
  /** The characters the host lets Industry see, in the host's order: the corporation import reads their corporations. Absent: none. */
  characters?: ReadonlyArray<{ id: number; name: string }>;
  /** The Assets consumer: "Add structures you used" reads the facilities of your jobs from it. Absent: Assets is not available. */
  assets?: UsedAssets;
}

// The board's six product groups, each asked of one engine filter (the Catalog's filter ids) and activity; `pick` chooses the engine row that stands for the group.
const SUPER_GROUPS = [30, 659];
type Group = { id: string; label: string; filter: number; activity: TermsActivity; pick: (r: TermsRow) => boolean };
const GROUPS: Group[] = [
  { id: 'ships', label: 'Ships', filter: 3, activity: 1, pick: (r) => !SUPER_GROUPS.includes(r.groupId) },
  { id: 'medium', label: 'Medium ships', filter: 7, activity: 1, pick: () => true },
  { id: 'capital', label: 'Capital ships', filter: 11, activity: 1, pick: () => true },
  { id: 'super', label: 'Supercapitals', filter: 3, activity: 1, pick: (r) => SUPER_GROUPS.includes(r.groupId) },
  { id: 'components', label: 'Components', filter: 14, activity: 1, pick: () => true },
  { id: 'reactions', label: 'Reactions', filter: 16, activity: 11, pick: () => true },
];
const SOTIYO = 35827;
const SOV_UPGRADE = 81623;
const SOV_UPGRADE_NAME = 'Supercapital Construction Facilities';
const SEC_LABEL: Record<Security, string> = { high: 'High-sec', low: 'Low-sec', null: 'Null-sec' };
/** Reads what the user typed for the security class: the label or the stored word, in any case. */
function parseSecurity(s: string): Security | 'invalid' {
  const w = s.trim().toLowerCase().replace(/-sec$/, '');
  return w === 'high' || w === 'low' || w === 'null' ? w : 'invalid';
}

const SYSTEM_SECURITY = new Map(SYSTEMS.map(([id, , security]) => [id, security]));
/** The system's name from the bundled list; a system the list does not hold shows its id (a wormhole says so); nothing when none is set. */
const systemName = (id: number): string => (id < 1 ? '' : shareSystemName(id));

// The board's sentence per refused-code reason; share.ts gives the reason code with each failure.
const IMPORT_ERRORS = {
  'not-facilities': 'This is not a facilities code, so nothing was changed.',
  'other-version': 'This code was made by another version of Industry, so nothing was changed.',
  'too-long': 'This code is longer than 64 KiB, so nothing was changed.',
  'too-many': 'This code holds more than 50 profiles, so nothing was changed.',
  damaged: 'This code cannot be read because it is damaged, so nothing was changed.',
  'bad-value': 'A profile in this code has a value that is not allowed, so nothing was changed.',
  'unknown-system': 'A profile in this code names an unknown system, so nothing was changed.',
  'unknown-structure': 'A profile in this code names an unknown structure type, so nothing was changed.',
  'unknown-rig': 'A profile in this code has an unknown rig, or a rig that does not fit its structure, so nothing was changed.',
  'storage-full': 'Storage is full, so nothing was changed.',
};
type ImportReason = keyof typeof IMPORT_ERRORS;
/** The board's reason for a refused code; a reason the board has no sentence for reads as damaged. */
const boardReason = (r: string): ImportReason => (Object.hasOwn(IMPORT_ERRORS, r) ? r as ImportReason : 'damaged');
type ImportError = { id?: ImportReason; text: string };
const importError = (id: ImportReason): ImportError => ({ id, text: IMPORT_ERRORS[id] });
/** What is open in the editor's place: the export of one saved profile (its id) or of all of them, or the import. */
type ExportView = { kind: 'export'; target: string; withId: boolean };
/** `preview` is always what `text` decodes to: both change together, so Import writes what was shown. */
type ImportView = { kind: 'import'; text: string; preview: SharedProfile[] | null; error: ImportError | null; busy: boolean };

// ---- the corporation import: its view and its sentences ----------------------------------------------------------------------------------
const CORP_STRUCTURES_SCOPE = 'esi-corporations.read_structures.v1';
const CORP_ASSETS_SCOPE = 'esi-assets.read_corporation_assets.v1';
type CorpScope = typeof CORP_STRUCTURES_SCOPE | typeof CORP_ASSETS_SCOPE;
/** What a permission allows, for the player: EVE's own names of the permissions are never shown. */
const ALLOWS: Record<CorpScope, string> = { [CORP_STRUCTURES_SCOPE]: 'to read the structure list of your corporation', [CORP_ASSETS_SCOPE]: 'to read the assets of your corporation' };
const ALLOWS_STRUCTURE = 'to read the name, type and system of structures you can dock at';
type CorpLine = { t: string; text: string; k?: 'warn' | 'bad'; alert?: true };
type CorpRow = { id: number; name: string; sub: string; status: 'Added' | 'Updated' | 'Unchanged' | 'Skipped' };
/** `busy`: the permissions or ESI are being read, or profiles written; nothing else opens then. */
type CorpView = { kind: 'corp'; state: string; busy: boolean; need: CorpScope[]; asked: boolean; page: { k: number; n: number } | null; report: MergeReport | null; lines: CorpLine[]; retry: boolean; rows: CorpRow[] };
const newCorpView = (): CorpView => ({ kind: 'corp', state: 'reading', busy: true, need: [], asked: false, page: null, report: null, lines: [], retry: false, rows: [] });

const warn = (t: string, text: string): CorpLine => ({ t, text, k: 'warn' });
const bad = (t: string, text: string): CorpLine => ({ t, text, k: 'bad', alert: true });
const KEPT_SERVICES = ' The profiles were made; services come from the structure list.';
const NO_CORP_ROWS: Record<Exclude<CorpStructures['state'], 'ok'>, CorpLine> = {
  none: { t: 'corp-none', text: 'Your corporation owns no structures, so nothing was imported.' },
  'no-role': bad('corp-no-role', 'ESI refused the structure list: reading it needs the Station Manager role in your corporation. Nothing was imported.'),
  reauth: warn('corp-reauth', `This character's login does not yet allow Industry ${ALLOWS[CORP_STRUCTURES_SCOPE]}: sign the character in again in Settings > Characters, then press Import from corporation again. Nothing was imported.`),
  'no-grant': warn('corp-reauth', `Industry does not have the permission ${ALLOWS[CORP_STRUCTURES_SCOPE]}. Nothing was imported. Press Import from corporation again.`),
  failed: bad('corp-failed', 'ESI did not give the structure list. Nothing was imported.'),
};
const NO_RIGS = {
  'no-director': warn('corp-no-director', `Rigs were not read: reading corporation assets needs the Director role.${KEPT_SERVICES}`),
  'per-character': warn('corp-data-off', `Rigs were not read: turn on corporation data for a character in Settings > Characters, then import again.${KEPT_SERVICES}`),
  reauth: warn('corp-rigs-not-read', `Rigs were not read: sign the character in again in Settings > Characters, then import again.${KEPT_SERVICES}`),
  'no-grant': warn('corp-rigs-not-read', `Rigs were not read: Industry does not have the permission ${ALLOWS[CORP_ASSETS_SCOPE]}.${KEPT_SERVICES}`),
  declined: warn('corp-assets-declined', `You declined the assets permission, so rigs were not read.${KEPT_SERVICES} The assets permission is not asked for again until Industry restarts.`),
  'no-rigs': warn('corp-rigs-not-read', `Rigs were not read: game data lists no rigs.${KEPT_SERVICES}`),
  wait: warn('corp-rigs-not-read', `Rigs were not read: the import paused before it read them.${KEPT_SERVICES}`),
};
/** Why a partial asset read was dropped. `at` is the last page that was read, null when none was. */
function partialWhy(reason: string, at: { k: number; n: number } | null): string {
  const why: Record<string, string> = {
    'pages-bad': 'ESI gave no usable page count',
    'pages-changed': 'the page count changed while reading',
    'snapshot-mixed': 'the pages may have been read at different times',
    'count-unproven': 'the last page could not be proven; import again to check',
    'too-many-pages': 'the assets have more than 500 pages, more than Industry reads',
    'no-character': 'no character can read the assets',
  };
  return why[reason] ?? (at === null ? 'ESI did not give the corporation assets' : `ESI stopped at page ${at.k + 1} of ${at.n}`);
}
const STOP_WHY: Record<StopReason, string> = {
  rate_limited: 'ESI rate limit or pause',
  esi_paused: 'ESI rate limit or pause',
  gateway_disposed: 'Industry closed its ESI connection',
  // waitMs is an upper bound: no timer runs, the line says roughly how long (stopLine adds it)
  wait: 'Industry pauses ESI reads after too many failed answers',
};
const IMPORT_FAILED: CorpLine = { t: 'corp-failed', text: 'The import failed. What was imported before the failure is kept.', k: 'bad', alert: true };
const isStop = (s: string): s is StopReason => Object.hasOwn(STOP_WHY, s);
/** `kept`: something was written before the stop; without that, nothing is claimed kept. */
const stopLine = (why: StopReason, kept: boolean, waitMs = 0): CorpLine => {
  const wait = why === 'wait' ? `; wait about ${counted(Math.max(1, Math.ceil(waitMs / 1000)), 'second')} or less, then press Import from corporation again` : '';
  return warn('corp-stopped', `The import stopped: ${STOP_WHY[why]}${wait}. ${kept ? 'What was imported before the stop is kept.' : 'Nothing was imported.'}`);
};
/** The panel's data-id: the line that says most about the outcome. */
function corpState(v: CorpView, multi: boolean): string {
  const has = (t: string): boolean => v.lines.some((l) => l.t === t);
  const order: [string, string][] = v.report === null
    ? [['corp-refused', 'refused'], ['corp-ask-failed', 'askfail'], ['corp-signed-out', 'signedout'], ['corp-npc', 'npc'], ['corp-reauth', 'reauth'], ['corp-no-role', 'norole'], ['corp-failed', 'failed'], ['corp-none', 'none']]
    : [['corp-rigs-not-read', 'pagefail'], ['corp-data-off', 'dataoff'], ['corp-no-director', 'nodirector'], ['corp-assets-declined', 'noassets'], ['corp-partial', 'partial'], ['corp-skipped', 'skipped']];
  if (has('corp-stopped')) return 'stopped';
  if (v.report !== null && multi) return 'multi';
  return order.find(([t]) => has(t))?.[1] ?? 'done';
}
// ---- the used structures: their view and their sentences ---------------------------------------------------------------------------------
type UsedFresh = Extract<UsedRow, { already: false }>;
/** One listed structure. `add` holds what Add writes; null for a structure the reader found in a profile. */
type UsedShown = { id: number; name: string; system: string; type: string; add: UsedFresh | null };
/** The reader's rows add up over the calls; so do `unreadable`, `notIndustry` and `failed`. The other counts are totals of each call. */
type UsedView = { kind: 'used'; state: 'ask' | 'refused' | 'askfail' | 'reading' | 'done'; busy: boolean; asked: boolean; rows: UsedShown[]; unreadable: number; notIndustry: number; failed: number;
  npc: number; other: number; badRows: number; more: number | null; stop?: UsedState; waitMs: number; message: string; adding: Set<number>; addFailed: string | null };
const newUsedView = (): UsedView => ({ kind: 'used', state: 'reading', busy: true, asked: false, rows: [], unreadable: 0, notIndustry: 0, failed: 0, npc: 0, other: 0, badRows: 0, more: null,
  waitMs: 0, message: '', adding: new Set(), addFailed: null });
/** The states in which Assets gave no jobs, so the call says nothing about them. */
const NO_JOBS: readonly UsedState[] = ['sharing-off', 'not-official', 'no-data', 'failed'];
/** The stops after which the next read can go on from where this one ended. */
const READ_ON: readonly (UsedState | undefined)[] = [undefined, 'wait', 'rate_limited', 'esi_paused', ...NO_JOBS];
const USED_STOPS: Record<Exclude<UsedState, 'failed' | 'wait'>, string> = {
  'sharing-off': 'Turn on sharing in Assets.',
  'not-official': 'Needs the official install: Assets does not answer this copy of EVE-Cyno, so your industry jobs cannot be read.',
  'no-data': 'Assets has not read your jobs yet; open Assets and refresh.',
  'no-scope': 'Industry does not have the structure permission now, so no more structures were read. Press Add structures you used again.',
  'no-token-scope': `This character's login does not yet allow Industry ${ALLOWS_STRUCTURE}: sign the character in again in Settings > Characters, then press Add structures you used.`,
  'no-grant': `This copy of Industry cannot ask for the permission ${ALLOWS_STRUCTURE}. Update Industry.`,
  reauth: "This character's login has expired: sign the character in again in Settings > Characters, then press Add structures you used.",
  rate_limited: 'ESI is rate limiting Industry, so the read stopped. Wait a minute, then press Read 15 more.',
  esi_paused: 'ESI requests are paused, so the read stopped. Press Read 15 more later.',
  gateway_disposed: 'The ESI connection of Industry closed, so the read stopped. Open Industry again.',
};
/** The reason shown when the read itself threw (not an Assets or ESI answer, which the reader turns into states). */
const USED_READ_BROKE = 'the read failed';
function usedStopText(stop: UsedState, v: UsedView): string {
  if (stop === 'failed') return `Your industry jobs could not be read: ${(v.message || USED_SOURCE_FAILED).replace(/\.+$/, '')}.`;
  // waitMs is an upper bound: no timer runs, the line says roughly how long
  if (stop === 'wait') return `Industry pauses structure reads after too many failures. Wait about ${counted(Math.max(1, Math.ceil(v.waitMs / 1000)), 'second')} or less, then press Read 15 more.`;
  return USED_STOPS[stop];
}
/** The panel's data-id. */
function usedState(v: UsedView): string {
  if (v.state !== 'done') return v.state;
  const listed = v.rows.length > 0;
  if (v.stop !== undefined && !listed) return NO_JOBS.includes(v.stop) ? v.stop : 'failed';
  if (v.stop !== undefined) return 'some';
  if (v.more !== null) return 'more';
  if (v.unreadable + v.failed + v.notIndustry > 0) return 'some';
  return listed ? 'list' : 'none';
}

/**
 * The open or parked draft of a profile the import has just rewritten: the stored record plus what the user changed against the old one, so a
 * later Save does not write the old values back. The system goes with its security class, the structure type with its rigs.
 */
function carryDraft(old: FacilityProfile, mine: FacilityProfile, next: FacilityProfile): FacilityProfile {
  if (!isDirty(old, mine)) return structuredClone(next);
  if (mine.kind !== old.kind) return mine;
  type Bag = Record<string, unknown>;
  const [o, m, out] = [old as unknown as Bag, mine as unknown as Bag, structuredClone(next) as unknown as Bag];
  const sources = (p: Bag): Bag => p['source'] as Bag;
  const changed = new Set([...Object.keys(o), ...Object.keys(m)].filter((k) => k !== 'id' && k !== 'source'
    && (JSON.stringify(o[k]) !== JSON.stringify(m[k]) || sources(o)[k] !== sources(m)[k])));
  for (const pair of [['systemId', 'security'], ['structureTypeId', 'rigTypeIds']]) if (pair.some((k) => changed.has(k))) for (const k of pair) changed.add(k);
  for (const k of changed) {
    if (m[k] === undefined) delete out[k]; else out[k] = structuredClone(m[k]);
    if (sources(m)[k] === undefined) delete sources(out)[k]; else sources(out)[k] = sources(m)[k];
  }
  return out as unknown as FacilityProfile;
}

type Status = 'loading' | 'ready' | 'error';
/** What is known of one system's NPC stations. */
type Stations = { status: 'reading' | 'ok' | 'partial' | 'error' | 'none'; list: StationInfo[] };
const stationsOf = (i: SystemInfo): Stations => ({ status: stationsStatus(i), list: i.stations });
type Results = Map<string, TermsRow | null> | 'none' | 'failed' | 'pending';

const RIG_SIZES: Record<number, string> = { 1: 'S', 2: 'M', 3: 'L', 4: 'XL' };
const REACTOR_GROUP = 1406;

/** How long ago a prefill was read: "just now", "6 min ago", "3 h ago", "2 d ago"; empty when either time does not parse. */
function ageText(now: string, at: string): string {
  const ms = Date.parse(now) - Date.parse(at);
  if (!Number.isFinite(ms)) return '';
  const min = Math.floor(Math.max(0, ms) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 1440) return `${Math.floor(min / 60)} h ago`;
  return `${Math.floor(min / 1440)} d ago`;
}

/**
 * A structure id: up to 16 digits, a safe integer from STRUCTURE_ID_MIN up (structure ids have 13 digits, more than the 10 that `num` takes),
 * the bound the share code checks, so every id Save takes can be shared.
 */
const bigNum = (s: string): EditableValue | 'invalid' => {
  if (s === '') return undefined;
  if (!/^\d{1,16}$/.test(s)) return 'invalid';
  const n = Number(s);
  return Number.isSafeInteger(n) && n >= STRUCTURE_ID_MIN ? n : 'invalid';
};

export function mountFacilities(root: HTMLElement, d: FacilitiesDeps): { ready: Promise<void>; refresh(): Promise<void> } {
  const legal = d.embedded === true ? null : legalFooter(root);
  let status: Status = 'loading';
  let profiles: FacilityProfile[] = [];
  let catalog: Catalog = { structures: [], filters: [] };
  let draft: FacilityProfile | null = null;
  let saved: FacilityProfile | null = null;
  let dialog: 'sov' | 'delete' | 'leave' | 'bulk' | null = null;
  /** What the open "leave a never-saved profile" question does on Discard. */
  let pendingNav: (() => void) | null = null;
  /** The slot whose rig picker is open (1-3), or null. */
  let pickSlot: number | null = null;
  /** The slot whose "Remove this rig?" question is open (1-3), or null. */
  let askSlot: number | null = null;
  /** The last rig removed from the open profile (an unsaved change until Save), for the rig-removed note; cleared with the profile or the next rig change. */
  let removedRig: { slot: number; typeId: number; name: string } | null = null;
  /** Where focus was when a dialog opened (data-t, data-id), and where to put it once the dialog is gone. */
  let openerKey: [string, string | null] | null = null;
  let restoreKey: [string, string | null] | null = null;
  /** The structure prefill state: the scope prompt, the done note or the warning note; cleared whenever another profile opens. */
  let prefillKind: 'prompt' | 'done' | 'denied' | 'reauth' | null = null;
  /** The host's scope request was declined in this session: neither Refresh nor Add structures you used asks again. In memory only, never stored. */
  let scopeRefused = false;
  /** Fill by hand was chosen in this session: Refresh does not prompt again. It is not a decline, so Add structures you used still asks. */
  let filledByHand = false;
  /** The name of the structure last read, for the screen only: never put in the draft, the store, a log or an error. */
  let named: { structureId: number; name: string } | null = null;
  /** The docked button: the line under it, the open "Allow reloads Industry" question, the read in progress and the character read. Screen only. */
  type DockedFor = 'structure' | 'station';
  let dockedNote: { which: DockedFor; k: 'ok' | 'warn'; title: string; text: string } | null = null;
  let dockedAsk: DockedFor | null = null;
  let dockedBusy: DockedFor | null = null;
  let dockedSeq = 0;
  let dockedChar: number | undefined;
  /** The profiles ticked for Delete selected, by id. */
  const picked = new Set<string>();
  /** The profiles the open bulk confirm will delete, by id. */
  let bulkIds: string[] = [];
  /** The last delete: each profile exactly as it was stored (JSON text, so a restore is byte-equal) and its label. Cleared by the next delete, a save, an edit or a new profile. */
  let undo: { json: string[]; labels: string[] } | null = null;
  /** The first button of the open dialog: focus goes there after the draw. */
  const dlgFocus: { el: HTMLElement | null } = { el: null };
  /** The parts of the editor a keystroke patches in place (the footer, the unsaved chip, Save, Discard). */
  let live: { head: HTMLElement; foot: HTMLElement; save: HTMLElement; discard: HTMLElement } | null = null;
  const icons = new IconLoader(bootIconPort()); // one per mount: the shell keeps the panel, so each redraw releases the last one's slots
  let results: Results = 'none';
  /** The error the editor shows; `label` marks one about the label, so its field shows as invalid too. */
  let notice: { title: string; text: string; label?: true } | null = null;
  let seq = 0;
  /** Unsaved drafts of the profiles the user switched away from, by profile id; dropped on save, discard and delete. */
  const drafts = new Map<string, FacilityProfile>();
  /** The export, import, corporation or used-structures view that takes the editor's place; opening it does not touch the draft behind it. */
  let share: ExportView | ImportView | CorpView | UsedView | null = null;
  /** The corporation scopes the user declined in this session: not asked for again. In memory only. */
  const corpRefused = new Set<CorpScope>();
  /** The text in the system search; null shows the chosen system's name. */
  let sysQuery: string | null = null;
  /** Refresh was asked for a profile with no system: the alert under the title, until a system is set. */
  let noSystem = false;
  /** The profiles a Refresh is reading now, by profile id. */
  const reading = new Set<string>();
  /** The NPC stations of the systems asked for in this session, by system id. */
  const stationCache = new Map<number, Stations>();
  /** Station reads are numbered as they start; per system, the number of the read that last wrote the cache. */
  let stationReads = 0;
  const stationWriter = new Map<number, number>();
  /** Caches one read's answer unless a read that started later has already written that system. */
  const cacheStations = (systemId: number, read: number, s: Stations): void => {
    if (read < (stationWriter.get(systemId) ?? 0)) return;
    stationWriter.set(systemId, read); stationCache.set(systemId, s);
  };

  const chip = (t: string, s: string, text: string): HTMLElement => { const c = el('span', { cls: 'in-chip', t, text }); c.setAttribute('data-s', s); return c; };
  const btn = (t: string, label: string, o: { pri?: boolean; bad?: boolean; off?: boolean; id?: string; ico?: string; on: () => void }): HTMLButtonElement => {
    const b = el('button', { cls: 'in-btn', t });
    b.type = 'button';
    if (o.pri) b.setAttribute('data-pri', '1');
    if (o.bad) b.setAttribute('data-bad', '1');
    if (o.off) b.setAttribute('disabled', '');
    if (o.id !== undefined) b.setAttribute('data-id', o.id);
    if (o.ico !== undefined) b.append(icon(o.ico, 'in-ico'));
    b.append(document.createTextNode(label));
    b.addEventListener('click', () => { if (!b.hasAttribute('disabled')) o.on(); });
    return b;
  };
  const msg = (kind: string, t: string, title: string, text: string, extra?: HTMLElement): HTMLElement => {
    const m = el('div', { cls: 'in-msg', t });
    m.setAttribute('data-k', kind);
    m.append(el('b', { text: title }), el('span', { text }));
    if (extra) m.append(extra);
    return m;
  };

  /** The board's loading state (msg-loading, aria-busy): the whole view while the engine data loads, the results area while it answers. */
  const skeleton = (): HTMLElement => {
    const sk = el('div', { cls: 'in-sk', t: 'msg-loading' });
    sk.setAttribute('aria-busy', 'true');
    for (let i = 0; i < 4; i++) sk.append(el('div', { cls: 'in-skel' }));
    return sk;
  };

  // ---- data ------------------------------------------------------------------------------------------------------------------------------
  const load = (): void => { profiles = d.store.listFacilities(); };
  async function recompute(): Promise<void> {
    const mine = ++seq;
    const p = draft;
    if (p === null || p.kind !== 'structure' || p.structureTypeId === undefined || !catalog.structures.some((s) => s.typeId === p.structureTypeId)) { results = 'none'; return; }
    try {
      const rows = new Map<string, TermsResult>();
      for (const g of GROUPS) {
        const key = `${g.filter}/${g.activity}`;
        if (!rows.has(key)) rows.set(key, (await d.engine.facilityTerms(forProfile(p, g.activity, [g.filter])[0])) as TermsResult);
      }
      if (mine !== seq) return;
      results = new Map(GROUPS.map((g) => [g.id, rows.get(`${g.filter}/${g.activity}`)!.rows.find(g.pick) ?? null]));
    } catch { if (mine === seq) results = 'failed'; }
  }
  /** Changes the draft, draws it, asks the engine again and draws the answer. */
  async function edit(next: FacilityProfile): Promise<void> {
    draft = next; notice = null; undo = null; results = 'pending';
    render();
    await recompute();
    render();
  }
  const change = (f: FacilityField, v: EditableValue): Promise<void> => edit(setField(draft!, f, v));

  async function init(): Promise<void> {
    status = 'loading'; render();
    try {
      catalog = (await d.engine.catalog()) as Catalog;
      load();
      status = 'ready';
      show(profiles[0]);
      await recompute();
    } catch { status = 'error'; }
    render();
  }
  /** The structure read's port: the scope as the host reports it now, and ESI on lane 1 (the user is waiting). */
  const structureEsi: StructureEsi = {
    async granted() {
      if (d.permissions === undefined) return false;
      try { return ((await d.permissions.get()).granted.esi ?? []).includes(STRUCTURE_SCOPE); } catch { return false; }
    },
    get: (path) => d.gateway.get(1, { characterId: d.characterId, path }),
  };
  /** Reads the open profile's structure; false when the refresh stops here (the read failed, the scope prompt is up, or the user left the profile or changed its id). */
  async function readStructure(): Promise<boolean> {
    const base = draft!;
    const slotted = slottedEsi(structureEsi);
    const r = await prefillStructure(base.structureId!, slotted.esi);
    // the answer belongs to the profile and the structure it was asked for; after a switch or an id change it is dropped
    if (draft === null || draft.id !== base.id || draft.structureId !== base.structureId) return false;
    const slotWait = slotted.waitMs();
    if (slotWait > 0) {
      notice = { title: 'Too many failed ESI reads just now', text: `Nothing was sent. Try again in ${Math.ceil(slotWait / 1000)} s; your profile stays as it is.` };
      render();
      return false;
    }
    if ('state' in r) {
      if (r.state === 'failed') { notice = { title: 'Could not read the structure from ESI', text: 'Your profile stays as it is; edit it by hand.' }; render(); return false; }
      // the prompt stops the refresh until the user answers (Allow reloads the page; Fill by hand finishes the refresh without the structure)
      if (r.state === 'no-scope' && !scopeRefused && !filledByHand) { prefillKind = 'prompt'; render(); return false; }
      // forbidden (403) and declined are the same note: a state, not an error; a refused scope is not asked for again in this session
      prefillKind = r.state === 'no-token-scope' ? 'reauth' : 'denied';
      render();
      return true;
    }
    named = { structureId: base.structureId!, name: r.name };
    prefillKind = 'done';
    await edit(applyStructure(draft, { structureTypeId: r.structureTypeId, systemId: r.systemId }, d.now()));
    return true;
  }
  /**
   * Allow on the scope prompt: asks the host in the same click (a user gesture). The host reloads the plugin on Allow, so `request` does not
   * settle then and nothing here runs: the prompt warns about unsaved edits instead. 'granted' comes back only for a scope already granted.
   */
  function allow(): void {
    const id = draft?.id;
    if (d.permissions === undefined) { byHand(); return; }
    let asked: Promise<'granted' | 'declined'>;
    try { asked = d.permissions.request({ esi: [STRUCTURE_SCOPE] }); } catch { asked = Promise.reject(new Error('request failed')); }
    asked.then((a) => {
      if (draft?.id !== id) return;
      if (a === 'granted') { prefillKind = null; void refresh(); } else refuse();
    }, () => {
      if (draft?.id !== id) return;
      notice = { title: 'Could not ask for the permission', text: 'Try again later, or fill the profile by hand.' }; render();
    });
  }

  // ---- the docked button ----
  const dockedReset = (): void => { dockedSeq++; dockedNote = null; dockedAsk = null; dockedBusy = null; };
  const dockedChars = (): { id: number; name: string }[] => (d.characters ?? []).filter((c) => c.id > 0);
  const dockedCharacter = (): number => (dockedChar !== undefined && dockedChars().some((c) => c.id === dockedChar) ? dockedChar : d.characterId);
  const dockedScopes = (which: DockedFor): string[] => (which === 'structure' ? [LOCATION_SCOPE, STRUCTURE_SCOPE] : [LOCATION_SCOPE]);
  const heldPort = (scope: string, characterId: number): StructureEsi => ({
    async granted() { try { return ((await d.permissions!.get()).granted.esi ?? []).includes(scope); } catch { return false; } },
    get: (path) => d.gateway.get(1, { characterId, path }),
  });
  /** A station's name for the screen; '' when ESI does not give it. */
  async function stationNameOf(stationId: number, characterId: number): Promise<string> {
    try {
      const r = await d.gateway.get(1, { characterId, path: `/universe/stations/${stationId}` });
      const b = r.body as { name?: unknown } | null;
      return r.status === 200 && b !== null && typeof b === 'object' && typeof b.name === 'string' ? b.name : '';
    } catch { return ''; }
  }
  /** The press on a docked button. A held grant needs no question; with an unsaved draft and a missing scope the host would reload Industry, so the user is asked first. */
  function pressDocked(which: DockedFor): void {
    if (draft === null || dockedBusy !== null) return;
    dockedNote = null; dockedAsk = null;
    if (d.permissions === undefined) { dockedNote = { which, k: 'warn', title: 'Cannot ask for the permission', text: 'This host gives Industry no way to ask for the location permission.' }; render(); return; }
    if (!isDirty(saved, draft)) { void runDocked(which); return; }
    const mine = ++dockedSeq, id = draft.id;
    dockedBusy = which; render();
    d.permissions.get().then((g) => g.granted.esi ?? [], () => [] as string[]).then((have) => {
      if (dockedSeq !== mine || draft?.id !== id) return;
      if (dockedScopes(which).every((x) => have.includes(x))) { void runDocked(which); return; }
      dockedBusy = null; dockedAsk = which; render();
    });
  }
  /** One combined request for the missing scopes is the first thing done (the host takes a question only just after the press); then the location read, then the type and system. */
  async function runDocked(which: DockedFor): Promise<void> {
    const mine = ++dockedSeq, id = draft!.id, characterId = dockedCharacter();
    const alive = (): boolean => dockedSeq === mine && draft?.id === id;
    const finish = (title: string, text: string, k: 'ok' | 'warn' = 'warn'): void => { dockedNote = { which, k, title, text }; dockedBusy = null; dockedAsk = null; render(); };
    dockedBusy = which; dockedNote = null; dockedAsk = null; render();
    let answer: string;
    try { answer = await d.permissions!.request({ esi: dockedScopes(which) }); } catch {
      if (alive()) finish('Could not ask for the permission', 'Try again later, or fill the profile by hand.');
      return;
    }
    if (!alive()) return;
    if (answer === 'declined') { finish('Permission not given', 'Reading where you are docked was not allowed. Your profile stays as it is.'); return; }
    const slotted = slottedEsi(heldPort(LOCATION_SCOPE, characterId));
    const where = await readDocked(characterId, slotted.esi);
    if (!alive()) return;
    const wait = slotted.waitMs();
    if (wait > 0 && where.state === 'failed') { finish('Too many failed ESI reads just now', `Nothing was sent. Try again in ${Math.ceil(wait / 1000)} s; your profile stays as it is.`); return; }
    switch (where.state) {
      case 'in-space': finish('Not docked', which === 'structure' ? 'You are not docked. Dock at the structure, then press the button again.' : 'You are not docked. Dock at the station, then press the button again.'); return;
      case 'no-token-scope': finish('Permission missing', "This character's login does not carry the location permission yet: sign the character in again in Settings > Characters."); return;
      case 'no-scope': case 'failed': finish('Could not read where you are docked', 'ESI did not answer, or the location permission is missing. Your profile stays as it is.'); return;
      case 'structure': await dockedStructure(which, where.structureId, characterId, alive, finish); return;
      case 'station': await dockedStation(which, where.stationId, where.solarSystemId, characterId, alive, finish); return;
    }
  }
  type Finish = (title: string, text: string, k?: 'ok' | 'warn') => void;
  async function dockedStructure(which: DockedFor, structureId: number, characterId: number, alive: () => boolean, finish: Finish): Promise<void> {
    const named = slottedEsi(heldPort(STRUCTURE_SCOPE, characterId));
    if (which === 'station') {
      const r = await prefillStructure(structureId, named.esi);
      if (!alive()) return;
      finish('You are docked in a structure', `This profile is an NPC station. Add a structure profile to use ${'name' in r && r.name !== '' ? r.name : 'that structure'}.`);
      return;
    }
    await edit(setField(draft!, 'structureId', structureId));
    if (!alive()) return;
    const r = await prefillStructure(structureId, named.esi);
    if (!alive()) return;
    if (draft!.structureId !== structureId) { dockedBusy = null; render(); return; } // the user typed another ID meanwhile: the read is not theirs
    if ('state' in r) { finish('The structure ID is kept when you press Save', 'Its name could not be read: you may not have docking access. Choose the structure type and system yourself.'); return; }
    const kept = [draft!.source.structureTypeId === 'user' ? 'structure type' : '', draft!.source.systemId === 'user' ? 'system' : ''].filter((x) => x !== '');
    await edit(applyStructure(draft!, { structureTypeId: r.structureTypeId, systemId: r.systemId }, d.now()));
    if (!alive()) return;
    finish('Filled from where you are docked', `Docked in ${r.name === '' ? 'this structure' : r.name}. The structure ID, type and system are now in this profile. Nothing is saved until you press Save.${kept.length === 0 ? '' : kept.length === 1 ? ` Your own ${kept[0]} choice stays.` : ` Your own ${kept.join(' and ')} choices stay.`}`, 'ok');
  }
  async function dockedStation(which: DockedFor, stationId: number, systemId: number, characterId: number, alive: () => boolean, finish: Finish): Promise<void> {
    if (which === 'structure') {
      const name = await stationNameOf(stationId, characterId);
      if (!alive()) return;
      finish('You are docked in an NPC station', `This profile is a structure. To use ${name === '' ? 'that station' : name}, add a profile of kind NPC station.`);
      return;
    }
    let info: SystemInfo;
    try { info = await readSystem(d.gateway, characterId, systemId, { stations: true }); } catch {
      if (alive()) finish('Could not read where you are docked', 'ESI did not answer for the system of the station. Your profile stays as it is.');
      return;
    }
    const name = info.stations.find((x) => x.stationId === stationId)?.name ?? await stationNameOf(stationId, characterId);
    if (!alive()) return;
    cacheStations(systemId, ++stationReads, stationsOf(info));
    const base = draft!.systemId === systemId ? draft! : pickSystem(draft!, systemId, info.security);
    await edit(setField(base, 'stationId', stationId));
    if (!alive()) return;
    finish('Filled from where you are docked', `Docked in ${name === '' ? 'this station' : name}. The station is now chosen. Nothing is saved until you press Save.`, 'ok');
  }
  /** The board's docked block under the Structure ID or the Station field: the character (more than one), the button, and the line or the question. */
  function dockedBlock(which: DockedFor): HTMLElement {
    const blk = el('div', { cls: 'in-docked', t: 'docked-block' });
    const row = el('div', { cls: 'in-wchips' });
    const chars = dockedChars();
    if (chars.length > 1) {
      const sel = el('select', { cls: 'in-input', t: 'docked-character' });
      sel.setAttribute('aria-label', 'Character');
      for (const c of chars) {
        const o = el('option', { text: c.name });
        o.setAttribute('value', String(c.id));
        if (c.id === dockedCharacter()) o.setAttribute('selected', '');
        sel.append(o);
      }
      sel.value = String(dockedCharacter());
      sel.addEventListener('change', () => { dockedChar = Number(sel.value); });
      row.append(sel);
    }
    const busy = dockedBusy === which;
    row.append(btn(`${which}-docked`, busy ? 'Reading…' : which === 'structure' ? "Use the structure I'm docked in" : "Use the station I'm docked in", { off: dockedBusy !== null, on: () => pressDocked(which) }));
    blk.append(row);
    if (dockedAsk === which) {
      const b = el('div', { cls: 'in-ask2', t: `${which}-docked-note` });
      b.setAttribute('data-k', 'warn');
      const acts = el('div', { cls: 'in-wchips' });
      acts.append(btn('docked-allow', 'Allow', { pri: true, on: () => { void runDocked(which); } }), btn('docked-cancel', 'Not now', { on: () => { dockedAsk = null; render(); } }));
      b.append(el('b', { text: 'Allow reloads Industry' }), el('span', { text: 'Reading where you are docked needs the location permission, and the host reloads Industry when you allow it. Your unsaved edits are lost; save them first.' }), acts);
      blk.append(b);
    } else if (dockedNote?.which === which) {
      const b = el('div', { cls: 'in-ask2', t: `${which}-docked-note` });
      b.setAttribute('data-k', dockedNote.k);
      b.append(el('b', { text: dockedNote.title }), el('span', { text: dockedNote.text }));
      blk.append(b);
    }
    return blk;
  }
  /** Reads one system's NPC stations for the station list; the answer is kept by system, so it fits whatever profile asks for that system. */
  async function readStations(systemId: number): Promise<void> {
    const read = ++stationReads;
    cacheStations(systemId, read, { status: 'reading', list: [] });
    try { cacheStations(systemId, read, stationsOf(await readSystem(d.gateway, d.characterId, systemId, { stations: true }))); }
    catch { cacheStations(systemId, read, { status: 'error', list: [] }); }
    render();
  }
  /** Finishes the refresh without the structure read (the warning note); the prompt does not come back in this session. */
  function byHand(): void { filledByHand = true; prefillKind = 'denied'; render(); void refresh(); }
  /** The host declined the scope: remembered for the session, for the used list too. */
  function refuse(): void { scopeRefused = true; byHand(); }
  async function refresh(): Promise<void> {
    if (status === 'error') return init();
    if (share !== null || draft === null || reading.has(draft.id)) return;
    const id = draft.id;
    const byId = draft.kind === 'structure' && draft.structureId !== undefined;
    noSystem = !byId && draft.systemId < 1;
    if (noSystem) { render(); return; }
    reading.add(id);
    try { render(); await readEsi(id, byId); } finally { reading.delete(id); render(); }
  }
  /** One refresh of the profile `id`: its structure first (it can name the system), then its system. */
  async function readEsi(id: string, byId: boolean): Promise<void> {
    if (byId && !(await readStructure())) return;
    if (draft === null || draft.id !== id) return;
    if (draft.systemId < 1) { noSystem = true; return; }
    const base = draft;
    const read = ++stationReads;
    try {
      const info = await readSystem(d.gateway, d.characterId, base.systemId, { stations: base.kind === 'npc' });
      // the answer belongs to the profile and the system it was asked for; after a switch or a system change it is dropped
      if (draft === null || draft.id !== base.id || draft.systemId !== info.systemId) return;
      if (base.kind === 'npc') cacheStations(info.systemId, read, stationsOf(info));
      await edit(applyPrefill(draft, info, d.now()));
    } catch {
      if (draft === null || draft.id !== base.id || draft.systemId !== base.systemId) return;
      notice = { title: 'Could not read the system from ESI', text: 'Your profile stays as it is; edit it by hand. EVE\'s server did not answer.' }; render();
    }
  }
  async function save(): Promise<void> {
    if (draft!.kind === 'structure' && draft!.structureTypeId === undefined) { notice = { title: 'Could not save the profile', text: 'A structure profile needs a structure type. Choose the structure type, or switch the kind to NPC station.' }; render(); return; }
    if (saved === null && draft!.source.security === undefined) { notice = { title: 'Could not save the profile', text: 'A new profile needs a security class. Pick High-sec, Low-sec or Null-sec, or refresh the system from ESI.' }; render(); return; }
    // the share rule, so the editor never saves a label that export then refuses (a profile stored before the rule still loads)
    const bad = labelProblem(draft!.label);
    if (bad !== null) {
      // an invisible character cannot be seen to delete, so the notice asks for the label typed again
      const text = bad === 'invisible' ? 'The label holds an invisible or control character. Retype the label.' : `The ${labelReason(bad)}.`;
      notice = { title: 'Could not save the profile', text, label: true }; render(); return;
    }
    if (draft!.kind === 'npc') draft = npcStation(draft!); // a profile stored with rigs or tax by an older build saves without them
    undo = null;
    const p = draft!; // the profile as it was when Save was pressed; the user may switch or edit while the store works
    try { await d.store.putFacility(p); } catch (e) { notice = { title: 'Could not save the profile', text: storeMessageText(e) }; render(); return; }
    load();
    if (draft?.id === p.id) { drafts.delete(p.id); saved = structuredClone(p); notice = null; removedRig = null; } // later edits stay unsaved: draft is compared with p
    else { const parked = drafts.get(p.id); if (parked && !isDirty(p, parked)) drafts.delete(p.id); }
    render();
  }
  /** Deletes the given stored profiles, keeps them for Undo, and moves the open profile on when it was one of them. */
  let removing = false;
  async function removeProfiles(ids: string[]): Promise<void> {
    if (removing) return; // a second click on Delete while the first is still writing
    removing = true;
    try { await removeProfilesNow(ids); } finally { removing = false; }
  }
  async function removeProfilesNow(ids: string[]): Promise<void> {
    const gone = profiles.filter((p) => ids.includes(p.id));
    const json: string[] = [], labels: string[] = [];
    let failed: unknown = null;
    for (const p of gone) {
      try { await d.store.deleteFacility(p.id); } catch (e) { failed = e; break; }
      json.push(JSON.stringify(p)); labels.push(p.label); drafts.delete(p.id); picked.delete(p.id);
    }
    const openId = draft?.id;
    load(); dialog = null; bulkIds = []; notice = null;
    undo = json.length > 0 ? { json, labels } : null;
    restoreKey = undo !== null ? ['delete-undo', null] : openerKey; openerKey = null; // the dialog is gone: focus goes to Undo, or back to the opener
    const failure = failed !== null ? { title: 'Could not delete the profile', text: storeMessageText(failed) } : null;
    notice = failure;
    if (openId === undefined || profiles.some((p) => p.id === openId) || (saved === null && draft !== null)) { render(); return; } // the open profile is still there (or never saved): its edits stay
    show(profiles[0]);
    notice = failure; // show() clears the notice: the failure of a partial delete must outlive the profile switch
    render();
    await recompute(); render();
  }
  const remove = (): Promise<void> => removeProfiles([draft!.id]);
  /** Puts the last deleted profiles back exactly as they were stored. */
  async function restore(): Promise<void> {
    const u = undo;
    if (u === null) return;
    undo = null;
    try { for (const j of u.json) await d.store.putFacility(JSON.parse(j) as FacilityProfile); } catch (e) { notice = { title: 'Could not put the profiles back', text: storeMessageText(e) }; }
    load();
    if (draft === null && profiles.length > 0 && share === null) { show(profiles[0]); render(); await recompute(); }
    render();
  }
  const esiIds = (): string[] => profiles.filter((p) => p.source.structureId === 'esi').map((p) => p.id);
  const openBulk = (ids: string[]): void => { if (ids.length === 0) return; bulkIds = ids; open('bulk'); };
  /** Makes a stored profile (or none) the open one: its parked draft when there is one. */
  function show(p: FacilityProfile | undefined, fresh = false): void {
    saved = p ? structuredClone(p) : null;
    draft = p ? (!fresh && drafts.get(p.id) ? structuredClone(drafts.get(p.id)!) : structuredClone(p)) : null;
    if (p && fresh) drafts.delete(p.id);
    dialog = null; pendingNav = null; pickSlot = null; askSlot = null; removedRig = null; prefillKind = null; named = null; notice = null; dockedReset(); results = p ? 'pending' : 'none';
    sysQuery = null; noSystem = false;
  }
  /** Parks the open profile's unsaved edits before another profile takes its place. */
  const park = (): void => { if (draft !== null && saved !== null) { if (isDirty(saved, draft)) drafts.set(draft.id, structuredClone(draft)); else drafts.delete(draft.id); } };
  /** A profile that was never saved and has been typed into: leaving it loses it, so the user is asked first. */
  const unsavedNew = (): boolean => draft !== null && saved === null && isDirty(blankProfile(draft.id), draft);
  const keyOf = (n: Element | null): [string, string | null] | null => { const t = n?.getAttribute('data-t'); return n && t ? [t, n.getAttribute('data-id')] : null; };
  const hookSel = (t: string): string => '[data-t="' + t + '"]';
  const tagOf = (n: Node): string => ((n as Element).tagName ?? (n as unknown as { tag?: string }).tag ?? '').toLowerCase();
  const descend = (n: Node): Element[] => Array.from(n.childNodes).flatMap((c) => [c as Element, ...descend(c)]);
  const findHook = (t: string, id: string | null): Element | undefined => Array.from(root.querySelectorAll(hookSel(t))).find((n) => n.getAttribute('data-id') === id);
  /** Where focus sits before a redraw: the nearest hooked element and, when focus is on an unhooked child (a field's input), that child's tag. */
  const focusKey = (n: Element | null): [string, string | null, string] | null => {
    if (n === null || !root.contains(n)) return null;
    for (let x: Node | null = n; x !== null && x !== root; x = x.parentNode) { const k = keyOf(x as Element); if (k) return [k[0], k[1], x === n ? '' : tagOf(n)]; }
    return null;
  };
  /** The copy buttons carry no data-id: one is known by the name it copies and by its place among those of that name. */
  const copiesOf = (label: string | null): Element[] => Array.from(root.querySelectorAll(hookSel('copy-name'))).filter((n) => n.getAttribute('aria-label') === label);
  const copyKeyOf = (n: Element | null): [string | null, number] | null => {
    if (n === null || n.getAttribute('data-t') !== 'copy-name' || !root.contains(n)) return null;
    const label = n.getAttribute('aria-label');
    return [label, copiesOf(label).indexOf(n)];
  };
  /** The selection of a text input; null for an element that has none. */
  const caretOf = (n: Element | null): [number, number] | null => {
    const i = n as Partial<HTMLInputElement> | null;
    return typeof i?.selectionStart === 'number' && typeof i.selectionEnd === 'number' ? [i.selectionStart, i.selectionEnd] : null;
  };
  /** The open dialog keeps Tab and Shift+Tab inside it: they wrap between its first and last buttons, and focus that got out goes back in. */
  const trapTab = (e: KeyboardEvent): void => {
    const d = dialog === null ? null : root.querySelector(hookSel(dialog === 'sov' ? 'sov-dialog' : 'delete-dialog'));
    if (d === null) return;
    const bs = descend(d).filter((b) => tagOf(b) === 'button' && !b.hasAttribute('disabled')) as HTMLElement[];
    if (bs.length === 0) return;
    const at = document.activeElement, first = bs[0]!, last = bs[bs.length - 1]!;
    const to = !d.contains(at) ? first : e.shiftKey && at === first ? last : !e.shiftKey && at === last ? first : null;
    if (to !== null) { e.preventDefault(); to.focus(); }
  };
  const open = (k: 'sov' | 'delete' | 'leave' | 'bulk'): void => { openerKey = keyOf(document.activeElement); dialog = k; render(); };
  /** Closes the open dialog; the next draw gives focus back to the element that opened it. */
  const shut = (): void => { dialog = null; pendingNav = null; restoreKey = openerKey; openerKey = null; };
  const leaveThen = (go: () => void): void => { if (unsavedNew()) { pendingNav = go; open('leave'); } else go(); };
  /** A running import keeps its view: nothing else opens until the writes are done. */
  const importing = (): boolean => (share?.kind === 'import' || share?.kind === 'corp') && share.busy;
  /** Takes a share view away before another profile opens; false while an import is writing. */
  const leaveShare = (): boolean => {
    if (importing()) return false;
    if (share !== null) { share = null; render(); }
    return true;
  };
  /** The view that is already open stays as it is: its pasted code, preview or choice is not replaced by a fresh one. */
  const openShare = (v: ExportView | ImportView): void => {
    if (importing()) return;
    const same = share?.kind === v.kind && (share.kind === 'import' || share.target === (v as ExportView).target);
    if (!same) share = v;
    dialog = null;
    pendingNav = null;
    restoreKey = [v.kind === 'export' ? 'export-select' : 'import-code', null];
    render();
  };
  const closeShare = (): void => {
    if (share === null || importing()) return;
    restoreKey = [share.kind === 'used' ? 'used-open' : share.kind === 'corp' ? 'corp-import' : share.kind === 'import' ? 'import-open' : share.target === 'all' ? 'export-all' : 'export-profile', null];
    const imported = (share.kind === 'corp' || share.kind === 'used') && draft === null && profiles.length > 0; // the editor opens on the first profile, as at start
    share = null;
    if (imported) show(profiles[0]);
    render();
    if (imported) void recompute().then(render);
  };
  const openImport = (): void => openShare({ kind: 'import', text: '', preview: null, error: null, busy: false });
  /** Writes the previewed code. The view's own flag, not the button, stops a second press: the old button element can still be clicked. */
  async function runImport(v: ImportView): Promise<void> {
    if (share !== v || v.busy || v.preview === null) return;
    v.busy = true; v.error = null; render();
    let full = false;
    const store: ShareStore = {
      listFacilities: () => d.store.listFacilities(),
      deleteFacility: (id) => d.store.deleteFacility(id),
      putFacility: async (f) => {
        try { await d.store.putFacility(f); } catch (e) { if ((e as { code?: unknown }).code === 'store_full') full = true; throw e; }
      },
    };
    const r = await importCode(v.text, { store, catalog, newId: uuid7 });
    v.busy = false;
    load(); // after a failure too: a rollback that could not finish leaves profiles behind
    if (!r.ok) {
      // write-left is share.ts saying that some written profiles stayed: then "nothing was changed" would be false
      v.error = full && r.reason !== 'write-left' ? importError('storage-full') : { text: r.error };
      restoreKey = ['import-code', null]; // the busy redraw's disabled buttons cannot hold focus
      render(); return;
    }
    share = null;
    restoreKey = ['import-open', null];
    if (draft !== null) { render(); return; }
    show(profiles[0]); render();
    await recompute(); render();
  }
  // ---- the used structures ---------------------------------------------------------------------------------------------------------------
  /** Reading is not writing: the user may leave the view mid-read, and the late answer is then dropped. */
  function openUsed(): void {
    if (importing() || (share?.kind === 'used' && (share.busy || share.state === 'ask'))) return;
    const v = newUsedView();
    share = v; dialog = null; pendingNav = null; pickSlot = null; askSlot = null; removedRig = null;
    render();
    void startUsed(v);
  }
  async function startUsed(v: UsedView): Promise<void> {
    const granted = await structureEsi.granted();
    if (share !== v) return;
    if (granted) { await readUsed(v); return; }
    endUsed(v, scopeRefused ? 'refused' : 'ask');
  }
  function endUsed(v: UsedView, state: UsedView['state']): void {
    v.busy = false; v.state = state;
    if (share === v) { restoreKey = [state === 'ask' ? 'used-allow' : 'used-done', null]; render(); }
  }
  /** Allow: one request, in the click. The host may reload Industry instead of answering; the answer is checked against permissions.get(). */
  function allowUsed(v: UsedView): void {
    if (share !== v || v.asked) return;
    v.asked = true;
    const failed = (): void => { if (share === v) endUsed(v, 'askfail'); };
    if (d.permissions === undefined) { failed(); return; }
    let asked: Promise<'granted' | 'declined'>;
    try { asked = d.permissions.request({ esi: [STRUCTURE_SCOPE] }); } catch { asked = Promise.reject(new Error('request failed')); }
    asked.then(async (a) => {
      if (a === 'declined') scopeRefused = true;
      if (share !== v) return;
      try {
        v.busy = true; v.state = 'reading'; render();
        const granted = await structureEsi.granted();
        if (!granted) scopeRefused = true;
        if (share !== v) return;
        if (granted) await readUsed(v); else endUsed(v, 'refused');
      } catch { brokeUsed(v); endUsed(v, 'done'); }
    }, failed);
  }
  /** An unexpected throw ends the read as a failed one, so the panel keeps its buttons; the thrown text is never shown. */
  function brokeUsed(v: UsedView): void { v.stop = 'failed'; v.message = USED_READ_BROKE; v.waitMs = 0; }
  function shownUsed(row: UsedRow): UsedShown {
    if (row.already) {
      const p = profiles.find((x) => x.id === row.profileId);
      return { id: row.structureId, name: p?.label ?? String(row.structureId), system: systemName(p?.systemId ?? 0), type: p ? shareTypeName(p, catalog) : '', add: null };
    }
    const named = { ...blankProfile(''), kind: 'structure' as const, structureTypeId: row.structureTypeId, systemId: row.systemId };
    const name = row.name !== null && labelProblem(row.name) === null ? row.name : standInLabel(named, catalog);
    return { id: row.structureId, name, system: systemName(row.systemId), type: shareTypeName(named, catalog), add: row };
  }
  /** One call of the reader, from where the last one ended. */
  async function readUsed(v: UsedView): Promise<void> {
    try {
      const assets: UsedAssets = d.assets ?? { jobs: async () => ({ ok: false, state: 'not-official', message: '' }) };
      const r: UsedRead = await usedStructures(assets, structureEsi, d.store.listFacilities(), v.more ?? 0, { catalog });
      if (share !== v) return;
      v.rows.push(...r.rows.map(shownUsed));
      v.unreadable += r.unreadable; v.notIndustry += r.notIndustry; v.failed += r.failed;
      // an answer without jobs carries zeros: the totals and the cursor of the call before stay
      if (r.state === undefined || !NO_JOBS.includes(r.state)) { v.npc = r.npcStations; v.other = r.other; v.badRows = r.badRows; v.more = r.more; }
      v.stop = r.state; v.waitMs = r.waitMs ?? 0; v.message = r.message ?? '';
    } catch { brokeUsed(v); } finally { if (share === v) endUsed(v, 'done'); }
  }
  function moreUsed(v: UsedView): void {
    if (share !== v || v.busy || v.more === null) return;
    v.busy = true;
    render();
    void readUsed(v);
  }
  /** One press, one profile: the id, type, system, security class and name of this row, and nothing else of the answer. */
  async function addUsed(v: UsedView, row: UsedShown): Promise<void> {
    const f = row.add;
    const before = d.store.listFacilities();
    if (share !== v || f === null || v.adding.has(row.id) || before.some((p) => p.structureId === row.id)) return;
    v.adding.add(row.id); v.addFailed = null;
    try {
      const rows = [{ structureId: f.structureId, structureTypeId: f.structureTypeId, systemId: f.systemId, security: f.security, name: f.name, services: [], unknownServices: 0, listedServices: 0 }];
      const p = mergeStructures(before, [{ rows, fittings: 'denied' }], d.now(), { catalog, newId: uuid7 }).puts[0]!;
      await d.store.putFacility(p);
      restoreKey = ['used-done', null];
    } catch { v.addFailed = row.name; }
    v.adding.delete(row.id);
    load();
    render();
  }
  // ---- the corporation import ------------------------------------------------------------------------------------------------------------
  const corpCharacters = (): number[] => (d.characters ?? [{ id: d.characterId }]).map((c) => c.id).filter((id) => id > 0);
  const corpGranted = async (): Promise<readonly string[]> => { try { return (await d.permissions?.get())?.granted.esi ?? []; } catch { return []; } };
  /** Ends the run or the question with its lines; the view stays until Done. */
  function endCorp(v: CorpView, multi = false): void {
    v.busy = false; v.page = null; v.state = corpState(v, multi);
    if (share === v) { restoreKey = ['corp-done', null]; render(); }
  }
  const stopCorp = (v: CorpView, line: CorpLine): void => { v.lines.push(line); endCorp(v); };
  function openCorp(): void {
    if (importing() || (share?.kind === 'corp' && share.state === 'ask')) return;
    const v = newCorpView();
    share = v; dialog = null; pendingNav = null; pickSlot = null; askSlot = null; removedRig = null;
    if (corpCharacters().length === 0) { stopCorp(v, warn('corp-signed-out', 'No character is signed in. Add one in Settings > Characters, then press Import from corporation. Nothing was imported.')); return; }
    render();
    void startCorp(v);
  }
  async function startCorp(v: CorpView): Promise<void> {
    const granted = await corpGranted();
    // without the structures scope nothing is read, so a refused one leaves nothing worth asking for
    if (!granted.includes(CORP_STRUCTURES_SCOPE) && corpRefused.has(CORP_STRUCTURES_SCOPE)) { await proceedCorp(v, granted); return; }
    const missing = ([CORP_STRUCTURES_SCOPE, CORP_ASSETS_SCOPE] as const).filter((s) => !granted.includes(s) && !corpRefused.has(s));
    if (missing.length === 0) { await proceedCorp(v, granted); return; }
    v.busy = false; v.state = 'ask'; v.need = missing; restoreKey = ['corp-allow', null]; render();
  }
  /** Imports with what is granted now: without the structure list scope there is nothing to read. */
  async function proceedCorp(v: CorpView, granted: readonly string[]): Promise<void> {
    if (!granted.includes(CORP_STRUCTURES_SCOPE)) { stopCorp(v, warn('corp-refused', 'You declined the extra permissions, so nothing was imported. Your profiles stay as they are. The permissions are not asked for again until Industry restarts.')); return; }
    await runCorp(v, granted.includes(CORP_ASSETS_SCOPE));
  }
  /** Allow: one request, in the click. The host may reload Industry instead of answering; the answer is checked against permissions.get(). */
  function allowCorp(v: CorpView): void {
    if (share !== v || v.asked) return;
    v.asked = true;
    const failed = (): void => { if (share === v) stopCorp(v, bad('corp-ask-failed', 'Could not ask for the permission. Try again later; nothing was imported.')); };
    if (d.permissions === undefined) { failed(); return; }
    let asked: Promise<'granted' | 'declined'>;
    try { asked = d.permissions.request({ esi: v.need }); } catch { asked = Promise.reject(new Error('request failed')); }
    asked.then(async (a) => {
      if (a === 'declined') { corpRefused.add(CORP_STRUCTURES_SCOPE); corpRefused.add(CORP_ASSETS_SCOPE); }
      if (share !== v) return;
      v.busy = true; v.state = 'reading'; render();
      const granted = await corpGranted();
      for (const s of v.need) if (!granted.includes(s)) corpRefused.add(s); // a mixed answer: the lines say it is not asked again
      await proceedCorp(v, granted);
    }, failed);
  }
  /** Reads, merges and writes corporation by corporation, so a stop keeps what was merged. */
  async function runCorp(v: CorpView, assets: boolean): Promise<void> {
    let multi = false;
    const fail = (): void => {
      if (!v.lines.some((l) => l.text === IMPORT_FAILED.text)) v.lines.push(IMPORT_FAILED);
      v.report = null;
    };
    try {
      const read = await readCorpStructures(d.gateway, corpCharacters(), { catalog });
      multi = read.perCorp.length > 1;
      const report: MergeReport = { added: 0, updated: 0, unchanged: 0, skipped: 0 };
      let merged = false;
      let stopped = read.stopped;
      let waitMs = read.waitMs ?? 0;
      let badRows = read.skipped.badRow, rigsOut = 0, servicesOut = 0;
      // A full window of failed answers (budget.ts) stops the requests, not the merge: what was read is merged, nothing more is asked.
      const paused = (): boolean => stopped === 'wait';
      for (const c of stopped === null || paused() ? read.perCorp : []) {
        // with several corporations every line and row names its own; the name is shown only, never stored
        const corpName = multi ? (paused() ? null : await readCorpName(d.gateway, c.characterId, c.corporationId)) ?? `Corporation ${c.corporationId}` : null;
        const say = (line: CorpLine): void => { v.lines.push(corpName !== null ? { ...line, text: `${corpName}: ${line.text.replace(/othing was imported\./, 'othing was imported from it.')}` } : line); };
        if (c.state !== 'ok') { say(NO_CORP_ROWS[c.state]); v.retry ||= c.state === 'failed'; continue; }
        if (c.morePages) say(warn('corp-partial', `Showing the first ${counted(c.rows.length, 'structure')}; ESI has more pages and Industry reads only the first.`));
        let fittings: CorpMergeBatch['fittings'] = 'denied';
        if (c.rows.length > 0 && !assets) say(NO_RIGS.declined);
        else if (c.rows.length > 0 && catalog.rigs === undefined) say(NO_RIGS['no-rigs']); // without the rig list a fitting would read as "no rigs"
        else if (c.rows.length > 0 && paused()) say(NO_RIGS.wait);
        else if (c.rows.length > 0) {
          const seen: { at: CorpView['page'] } = { at: null };
          const f = await readCorpFittings(d.gateway, c.corporationId, c.characters, (k, n) => { seen.at = v.page = { k, n }; render(); },
            { catalog, structureIds: new Set(c.rows.map((r) => r.structureId)) });
          v.page = null;
          if ('byStructure' in f) { fittings = f.byStructure; rigsOut += f.counts.rigsNotUsed; servicesOut += f.counts.otherServices; badRows += f.counts.badRow; }
          else if (f.state === 'wait') { stopped = 'wait'; waitMs = f.waitMs; say(NO_RIGS.wait); }
          else if (isStop(f.state)) { stopped = f.state; break; }
          else if (f.state === 'partial') { fittings = 'partial'; say(warn('corp-rigs-not-read', `Rigs and services were not read: ${partialWhy(f.reason, seen.at)}, so no rigs or services were changed.`)); }
          else say(NO_RIGS[f.state]);
        }
        if (fittings === 'denied') servicesOut += c.rows.reduce((n, r) => n + r.unknownServices, 0);
        await writeCorp(v, c, fittings, report, corpName);
        merged = true;
      }
      if (stopped !== null) v.lines.push(stopLine(stopped, report.added + report.updated > 0, waitMs));
      if (merged) v.report = report;
      const { npcCorp, notIndustry, unreadCharacters } = read.skipped;
      const rowParts = [
        ...(notIndustry > 0 ? [`${counted(notIndustry, 'structure')} of types Industry does not use (gates, beacons, jammers, Metenox)`] : []),
        ...(badRows > 0 ? [`${counted(badRows, 'row')} with a value that is not valid`] : []),
      ];
      if (rowParts.length > 0) v.lines.push(warn('corp-skipped', `Skipped ${rowParts.join(' and ')}.`));
      const outParts = [
        ...(rigsOut > 0 ? [`${counted(rigsOut, 'rig')} Industry does not use`] : []),
        ...(servicesOut > 0 ? [`${counted(servicesOut, 'service')} Industry does not use`] : []),
      ];
      if (outParts.length > 0) v.lines.push({ t: 'corp-skipped', text: `Left out ${outParts.join(' and ')}.` });
      if (read.stopped === null) {
        const none = read.perCorp.length === 0;
        if (npcCorp > 0) v.lines.push(none ? { t: 'corp-npc', text: 'Your character is in an NPC corporation, which owns no structures. Nothing was imported.' }
          : { t: 'corp-npc-skipped', text: `${counted(npcCorp, 'NPC corporation')} skipped: ${npcCorp === 1 ? 'it owns' : 'they own'} no structures.` });
        if (none && npcCorp === 0) { v.lines.push(bad('corp-failed', "ESI did not give your character's corporation. Nothing was imported.")); v.retry = true; }
        else if (unreadCharacters > 0) v.lines.push(warn('corp-skipped', `${counted(unreadCharacters, 'character')} could not be read, so their corporation was not imported.`));
      }
    } catch { fail(); }
    try {
      load();
      if (draft !== null) await recompute();
    } catch { fail(); } finally { endCorp(v, multi); } // the panel never stays on "reading"
  }
  /** Writes one corporation's profiles; a put the store refuses counts as skipped and the others still go in. */
  async function writeCorp(v: CorpView, c: CorpStructures, fittings: CorpMergeBatch['fittings'], report: MergeReport, corpName: string | null): Promise<void> {
    const before = d.store.listFacilities();
    const m = mergeStructures(before, [{ rows: c.rows, fittings }], d.now(), { catalog, newId: uuid7 });
    for (const k of ['added', 'updated', 'unchanged', 'skipped'] as const) report[k] += m.report[k];
    const refused = new Set<FacilityProfile>();
    for (const p of m.puts) {
      const old = before.find((x) => x.id === p.id);
      try { await d.store.putFacility(p); } catch { report[old ? 'updated' : 'added']--; report.skipped++; refused.add(p); continue; }
      if (old === undefined) continue;
      if (draft?.id === p.id && saved !== null) { draft = carryDraft(saved, draft, p); saved = structuredClone(p); }
      const parked = drafts.get(p.id);
      if (parked !== undefined) drafts.set(p.id, carryDraft(old, parked, p));
    }
    load();
    for (const r of c.rows) {
      const puts = m.puts.filter((p) => p.structureId === r.structureId);
      const written = puts.find((p) => !refused.has(p));
      const old = before.find((p) => p.structureId === r.structureId);
      const outcome = m.outcomes.get(r.structureId);
      // a put the store refused is a skip the merge cannot know of
      const status = written ? (outcome === 'added' ? 'Added' : 'Updated') : puts.length === 0 && outcome === 'unchanged' ? 'Unchanged' : 'Skipped';
      const where = `${systemName(r.systemId)} · ${shareTypeName({ kind: 'structure', structureTypeId: r.structureTypeId }, catalog)}`;
      v.rows.push({ id: r.structureId, name: (written ?? old ?? puts[0])?.label ?? r.name ?? `Structure ${r.structureId}`, sub: corpName !== null ? `${corpName} · ${where}` : where, status });
    }
  }
  const select = (p: FacilityProfile): void => { if (leaveShare()) leaveThen(() => { park(); show(p); render(); void recompute().then(render); }); };
  const create = (): void => { if (leaveShare()) leaveThen(() => { undo = null; park(); draft = blankProfile(uuid7()); saved = null; dialog = null; pendingNav = null; pickSlot = null; prefillKind = null; named = null; notice = null; dockedReset(); results = 'none'; sysQuery = null; noSystem = false; render(); }); };
  /** Patches the footer, the unsaved chip and the Save and Discard buttons after a keystroke, without a redraw (a redraw would drop the focus). */
  function patchDirty(): void {
    if (live === null || draft === null) return;
    const dirty = isDirty(saved, draft);
    live.foot.textContent = dirty ? '1 unsaved change' : 'No unsaved changes';
    const chipNow = live.head.querySelectorAll('[data-t="unsaved-chip"]');
    if (dirty && chipNow.length === 0) live.head.append(chip('unsaved-chip', 'warn', 'Unsaved change'));
    if (!dirty) for (const c of chipNow) c.remove();
    for (const b of [live.save, live.discard]) { if (dirty) b.removeAttribute('disabled'); else b.setAttribute('disabled', ''); }
  }
  root.addEventListener('keydown', (e) => {
    const ke = e as KeyboardEvent;
    if (ke.key === 'Tab') { trapTab(ke); return; }
    if (ke.key !== 'Escape') return;
    if (dialog !== null) { shut(); render(); } else if (askSlot !== null) { const n = askSlot; askSlot = null; restoreKey = ['rig-remove', String(n)]; render(); } else if (pickSlot !== null) { const n = pickSlot; pickSlot = null; restoreKey = ['rig-slot', String(n)]; render(); }
  });

  // ---- view ------------------------------------------------------------------------------------------------------------------------------
  function field(id: string, label: string, value: string, f: FacilityField, parse: (s: string) => EditableValue | 'invalid', o: { t?: string; apply?: (v: EditableValue) => FacilityProfile; id?: string; help?: { id: string; t: string; text: string }; invalid?: boolean } = {}): HTMLElement {
    const p = draft!;
    const base = p;
    const next = (v: EditableValue): FacilityProfile => (o.apply ? o.apply(v) : setField(draft!, f, v));
    const wrap = el('div', { cls: 'in-field', t: 'field' });
    wrap.setAttribute('data-id', id);
    const lab = el('label', { cls: 'in-lab', text: label });
    lab.append(chip('field-source', p.source[f] === 'esi' ? 'esi' : 'manual', p.source[f] === 'esi' ? 'ESI' : 'Manual'));
    const inp = el('input', { cls: 'in-input', t: o.t });
    inp.value = value;
    if (o.invalid) inp.setAttribute('aria-invalid', 'true');
    if (o.id === undefined) inp.setAttribute('aria-label', label);
    else { lab.setAttribute('for', o.id); inp.setAttribute('id', o.id); inp.type = 'text'; inp.setAttribute('inputmode', 'numeric'); }
    inp.addEventListener('change', () => {
      const v = parse(inp.value.trim());
      if (v === 'invalid') { inp.setAttribute('aria-invalid', 'true'); draft = base; patchDirty(); return; } // keystrokes may have put a valid prefix in the draft: take it back
      void edit(next(v));
    });
    inp.addEventListener('input', () => {
      const v = parse(inp.value.trim());
      if (v === 'invalid') return;
      inp.removeAttribute('aria-invalid');
      draft = next(v); patchDirty();
    });
    wrap.append(lab, inp);
    if (o.help) {
      inp.setAttribute('aria-describedby', o.help.id);
      const help = el('p', { cls: 'in-note', t: o.help.t, text: o.help.text });
      help.setAttribute('id', o.help.id);
      wrap.append(help);
    }
    return wrap;
  }
  const text = (s: string): EditableValue => s;

  function check(t: string, id: string, label: string, on: boolean, click: () => void): HTMLElement {
    const c = el('span', { cls: 'in-check', t });
    c.setAttribute('data-id', id); c.setAttribute('role', 'checkbox'); c.setAttribute('aria-checked', String(on));
    const box = el('i', { text: on ? '✓' : '' });
    c.append(box, document.createTextNode(label));
    c.addEventListener('click', click);
    return c;
  }
  /** A checkbox that names an item: the icon inside it before the label, the copy button beside it (never a button in a checkbox). */
  function checkItem(box: HTMLElement, typeId: number, name: string): HTMLElement {
    box.insertBefore(itemThumb(icons, typeId), box.firstChild!.nextSibling);
    const wrap = el('span', { cls: 'in-item', t: 'item' });
    wrap.append(box, copyNameButton(name));
    return wrap;
  }
  /** The item cell of a rig; one the catalog does not have shows its id, and has no name to copy. */
  function rigItem(typeId: number): HTMLElement {
    const name = catalog.rigs?.find((r) => r.typeId === typeId)?.name;
    if (name !== undefined) return itemCell(icons, { typeId, name });
    const cell = el('span', { cls: 'in-item', t: 'item' });
    cell.append(itemThumb(icons, typeId), el('span', { cls: 'in-name', text: 'Unknown rig' }));
    return cell;
  }

  const sourceChip = (s: FieldSource | undefined): HTMLElement => chip('field-source', s === 'esi' ? 'esi' : 'manual', s === 'esi' ? 'ESI' : 'Manual');
  /** The field box and label of a control that is not a plain text input. */
  function pickerField(name: string, label: string, source: FieldSource | undefined, forId?: string): HTMLElement {
    const wrap = el('div', { cls: 'in-field', t: 'field' });
    wrap.setAttribute('data-id', name);
    const lab = el(forId === undefined ? 'span' : 'label', { cls: 'in-lab', text: label });
    if (forId !== undefined) lab.setAttribute('for', forId);
    lab.append(sourceChip(source));
    wrap.append(lab);
    return wrap;
  }
  function kindField(p: FacilityProfile): HTMLElement {
    const wrap = pickerField('kind', 'Kind', p.source.kind);
    const seg = el('div', { cls: 'in-seg' });
    seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Kind');
    for (const [kind, label] of [['structure', 'Structure'], ['npc', 'NPC station']] as const) {
      const b = el('button', { t: 'kind-option', text: label });
      b.type = 'button'; b.setAttribute('data-id', kind); b.setAttribute('aria-pressed', String(p.kind === kind));
      b.addEventListener('click', () => { if (draft!.kind !== kind) { dockedReset(); void change('kind', kind); } });
      seg.append(b);
    }
    wrap.append(seg);
    return wrap;
  }
  /** The system search: the hits are patched in place on each keystroke (a redraw would move the caret); only "Choose" sets the system. */
  function systemField(p: FacilityProfile): HTMLElement {
    const wrap = pickerField('system', 'System', p.source.systemId, ID_SYSTEM);
    const box = el('input', { cls: 'in-input', t: 'system-search' });
    box.type = 'search'; box.placeholder = 'Search by name';
    box.setAttribute('id', ID_SYSTEM); box.setAttribute('autocomplete', 'off');
    box.value = sysQuery ?? systemName(p.systemId);
    const help = el('p', { cls: 'in-note', t: 'system-help', text: 'A wormhole system is not in the name list yet. For now, type its system ID (31000000 to 31999999).' });
    help.setAttribute('id', ID_SYSTEM_HELP);
    wrap.append(box);
    let shown: HTMLElement | null = null;
    const draw = (): void => {
      shown?.remove();
      help.remove();
      box.removeAttribute('aria-describedby');
      const q = sysQuery?.trim() ?? '';
      shown = q === '' ? null : systemResults(q);
      if (shown === null) return;
      wrap.append(shown);
      // The note is for a wormhole system only: a search the name list cannot answer, or a typed id (bare or J-code).
      if (shown.getAttribute('data-t') === 'system-none' || /^J?\d+$/.test(q)) {
        wrap.append(help);
        box.setAttribute('aria-describedby', ID_SYSTEM_HELP);
      }
    };
    box.addEventListener('input', () => { sysQuery = box.value; draw(); });
    draw();
    return wrap;
  }
  function systemResults(query: string): HTMLElement {
    const found = systemHits(query);
    if (found.length === 0) {
      const none = el('p', { cls: 'in-note', t: 'system-none', text: `No system matches ${query}.` });
      none.setAttribute('role', 'status');
      return none;
    }
    const list = el('div', { cls: 'in-rigs in-picks', t: 'system-results' });
    list.setAttribute('role', 'list'); list.setAttribute('aria-label', 'Systems that match');
    for (const [id, name, security] of found) {
      const row = el('div', { cls: 'in-rig', t: 'system-option' });
      row.setAttribute('data-id', String(id)); row.setAttribute('role', 'listitem');
      const pick = btn('system-pick', 'Choose', { on: () => { sysQuery = null; noSystem = false; restoreKey = ['system-search', null]; void edit(pickSystem(draft!, id, security)); } });
      pick.setAttribute('aria-label', `Choose ${name}, ${SEC_LABEL[security]}`);
      row.append(el('span', { cls: 'in-name', text: name }), el('span', { cls: 'in-dim', text: SEC_LABEL[security] }), pick);
      list.append(row);
    }
    return list;
  }
  /** A select of ids by name; the empty value is the placeholder and clears the field. */
  function idSelect(id: string, t: string, f: FacilityField, current: number | undefined, options: { value: string; label: string; t?: string }[], off = false): HTMLElement {
    const sel = el('select', { cls: 'in-input', t });
    sel.setAttribute('id', id);
    if (off) sel.setAttribute('disabled', '');
    for (const o of options) {
      const opt = el('option', { t: o.t, text: o.label });
      opt.setAttribute('value', o.value);
      if (current !== undefined && o.value === String(current)) opt.setAttribute('selected', '');
      sel.append(opt);
    }
    sel.addEventListener('change', () => { void change(f, sel.value === '' ? undefined : Number(sel.value)); });
    return sel;
  }
  function typeField(p: FacilityProfile): HTMLElement {
    const wrap = pickerField('type', 'Structure type', p.source.structureTypeId, ID_TYPE);
    const options: { value: string; label: string; t?: string }[] = [{ value: '', label: 'Choose a structure type' }, ...catalog.structures.map((s) => ({ value: String(s.typeId), label: s.name }))];
    // a stored type the engine does not know stays selected as one extra option: it is never replaced by the screen
    if (p.structureTypeId !== undefined && !catalog.structures.some((s) => s.typeId === p.structureTypeId))
      options.push({ value: String(p.structureTypeId), label: `${upwellHull(p.structureTypeId)?.name ?? `Structure type ${p.structureTypeId}`} (no bonuses in Industry)`, t: 'structure-type-other' });
    wrap.append(idSelect(ID_TYPE, 'structure-type-select', 'structureTypeId', p.structureTypeId, options));
    return wrap;
  }
  function stationField(p: FacilityProfile): HTMLElement {
    const wrap = pickerField('station', 'Station', p.source.stationId, ID_STATION);
    const st = p.systemId < 1 ? undefined : stationCache.get(p.systemId);
    const listed = st?.status === 'ok' || st?.status === 'partial';
    const options = listed
      ? [{ value: '', label: 'Choose a station' }, ...st.list.map((s) => ({ value: String(s.stationId), label: s.name }))]
      : [{ value: '', label: p.systemId < 1 ? 'Choose a system first' : st?.status === 'reading' ? 'Reading stations…' : 'No station to choose' }];
    // a stored station the list does not hold (or there is no list yet) stays selected
    if (p.stationId !== undefined && !(listed && st.list.some((s) => s.stationId === p.stationId))) options.push({ value: String(p.stationId), label: `Station ${p.stationId}` });
    wrap.append(idSelect(ID_STATION, 'station-select', 'stationId', p.stationId, options, !listed));
    const sys = systemName(p.systemId);
    const note = (n: HTMLElement, role: string, kind?: string): HTMLElement => { n.setAttribute('role', role); if (kind) n.setAttribute('data-k', kind); return n; };
    if (st?.status === 'reading') wrap.append(note(el('p', { cls: 'in-note', t: 'station-reading', text: `Reading stations in ${sys} from ESI…` }), 'status'));
    if (st?.status === 'none') wrap.append(note(el('p', { cls: 'in-note', t: 'station-none', text: `${sys} has no NPC station.` }), 'status'));
    if (st?.status === 'partial') wrap.append(note(el('p', { cls: 'in-note', t: 'station-partial', text: `Some stations in ${sys} could not be read from ESI, so the list may be incomplete.` }), 'status', 'warn'));
    if (st?.status === 'error') {
      const row = el('div', { cls: 'in-wchips' });
      row.append(btn('station-retry', 'Try again', { on: () => { void readStations(p.systemId); render(); } }));
      wrap.append(note(el('p', { cls: 'in-note', t: 'station-error', text: `Could not read the stations in ${sys} from ESI.` }), 'alert', 'bad'), row);
    }
    wrap.append(dockedBlock('station'));
    return wrap;
  }

  function resultRows(p: FacilityProfile): HTMLElement {
    const sec = el('div', { cls: 'in-fsec' });
    sec.append(el('span', { cls: 'in-lab', text: 'Resulting bonuses per product group, before blueprint and skills' }));
    if (results === 'pending') {
      sec.append(skeleton());
      return sec;
    }
    if (results === 'none' || results === 'failed') {
      const why = p.kind === 'structure' && p.structureTypeId !== undefined
        ? 'Industry has no bonuses for this structure type, so none are shown.' : 'Choose a structure type to see the bonuses of this profile.';
      sec.append(el('p', { cls: 'in-note', text: results === 'failed' ? 'The bonuses of this profile could not be worked out. Open the profile again.' : why }));
      return sec;
    }
    const pgs = el('div', { cls: 'in-pgs' });
    const rules = new Map<string, HTMLElement>();
    for (const g of GROUPS) {
      const row = results.get(g.id) ?? null;
      const r = el('div', { cls: 'in-pg', t: 'result-row' });
      r.setAttribute('data-id', g.id);
      const cells = row ? bonusCells(row) : { material: '—', time: '—' };
      const cost = row ? costCell(catalog, p.structureTypeId!, row.canBuild) : '—';
      const cell = (t: string, lab: string, v: string): HTMLElement => { const c = el('span', { cls: 'in-pgv', t }); c.setAttribute('data-id', g.id); c.append(el('i', { cls: 'in-lab', text: lab }), document.createTextNode(v)); return c; };
      const flags = el('span', { cls: 'in-pgc' });
      const notes = row ? rowNotes(row) : [];
      const cannot = notes.find((n) => n.hook === 'result-can');
      flags.append(row?.canBuild ? chip('result-can', 'ok', 'Can build') : chip('result-can', 'bad', cannot?.title ?? 'Cannot build'));
      for (const n of notes) if (n.hook === 'result-warn') flags.append(document.createTextNode(' '), chip('result-warn', n.kind, n.title));
      r.append(el('span', { cls: 'in-name', text: g.label }), cell('result-me', 'Material', cells.material), cell('result-te', 'Time', cells.time), cell('result-cost', 'Job cost', cost), flags);
      for (const n of notes) if (n.hook === 'result-unverified') r.append(((): HTMLElement => { const x = el('span', { cls: 'in-pgn' }); x.append(chip('result-unverified', 'warn', n.title)); return x; })());
      for (const w of row?.warnings ?? []) { const n = warningNote(w); if (n.hook.startsWith('rule-') && !rules.has(n.hook)) rules.set(n.hook, ruleBox(n)); }
      pgs.append(r);
    }
    sec.append(pgs, el('p', { cls: 'in-note', text: 'Worked out from the structure, the services and the rigs. Read-only.' }));
    for (const b of rules.values()) sec.append(b);
    return sec;
  }
  const ruleBox = (n: { hook: string; kind: string; title: string; text: string }): HTMLElement => {
    const b = el('div', { cls: 'in-ask2', t: n.hook });
    b.setAttribute('data-k', n.kind);
    b.append(el('b', { text: n.title }), el('span', { text: n.text }));
    return b;
  };

  function editorView(): HTMLElement {
    const p = draft!;
    const dirty = isDirty(saved, p);
    const ed = el('div', { cls: 'in-fed', t: 'editor' });
    ed.setAttribute('data-id', p.id);
    const head = el('div', { cls: 'in-wchips' });
    head.append(el('h3', { text: saved === null ? 'New profile' : p.label }));
    if (dirty) head.append(chip('unsaved-chip', 'warn', 'Unsaved change'));
    const read = (p.source.structureTypeId === 'esi' || p.source.structureId === 'esi') && p.prefilledAt !== undefined ? ageText(d.now(), p.prefilledAt) : '';
    const age = read === '' ? null : el('p', { cls: 'in-age', t: 'age-esi' });
    if (age !== null) aging(age, Date.parse(d.now()), (at) => setText(age, `Structures read ${ageText(new Date(at).toISOString(), p.prefilledAt!)}`));
    const grid = el('div', { cls: 'in-fgrid' });
    grid.append(field('label', 'Label', p.label, 'label', text, { invalid: notice?.label === true }), kindField(p));
    if (p.kind === 'structure') grid.append(typeField(p), ((f) => { f.append(dockedBlock('structure')); return f; })(field('structure', 'Structure ID', p.structureId === undefined ? '' : String(p.structureId), 'structureId', bigNum, { t: 'structure-id', id: ID_SID, help: { id: ID_SID_HELP, t: 'structure-id-help',
      text: "Optional. With it, Refresh from ESI reads the structure and fills its type and system, but not a field you set yourself. That needs the optional read-structures access and a place on the structure's access list." } })));
    else grid.append(stationField(p));
    grid.append(systemField(p),
      field('security', 'Security', saved === null && p.source.security === undefined ? '' : SEC_LABEL[p.security], 'security', parseSecurity));
    const hull = catalog.structures.find((x) => x.typeId === p.structureTypeId);
    const act: ActivityId = hull?.group === REACTOR_GROUP ? '11' : '1';
    const actName = act === '11' ? 'reactions' : 'manufacturing';
    const pct = (s: string): EditableValue | 'invalid' => percentToE4(s);
    const pctOf = (e4: number | undefined): string => (e4 === undefined ? '' : e4ToPercent(e4));
    const idx = p.costIndexE4?.[act];
    // An NPC station has no rigs, no structure bonus and a facility tax the game sets: its editor draws none of those fields, but it
    // keeps the optional cost index override (a board frame).
    if (p.kind === 'structure') grid.append(field('tax', `Facility tax, ${actName}`, pctOf(p.taxE4), 'taxE4', pct, { t: 'tax-field' }),
      field('acttax', `Activity tax, ${actName}`, pctOf(p.activityTaxE4?.[act]), 'activityTaxE4', pct, { apply: (v) => setActivityField(draft!, 'activityTaxE4', act, v as number | undefined) }));
    grid.append(
      field('index', idx === undefined ? 'Cost index override (optional)' : `Cost index override, ${actName} (optional)`, pctOf(idx), 'costIndexE4', pct,
        { t: 'index-field', apply: (v) => setActivityField(draft!, 'costIndexE4', act, v as number | undefined) }));
    const svc = el('div', { cls: 'in-fsec' });
    // the assets give the fitted modules whatever their state, so a heading over ESI services does not claim "online"
    svc.append(el('span', { cls: 'in-lab', text: p.source.services === 'esi' ? 'Services' : 'Services online' }));
    const on = p.services ?? [];
    const list = el('div', { cls: 'in-svc' });
    for (const [id, name] of SERVICES) list.append(checkItem(check('service-toggle', String(id), name, on.includes(id), () => { void change('services', on.includes(id) ? on.filter((x) => x !== id) : [...on, id]); }), id, name));
    svc.append(list);
    const rig = el('div', { cls: 'in-fsec' });
    const rigLab = el('span', { cls: 'in-lab', text: `Rigs (${p.rigTypeIds.length} of 3 slots)` });
    rigLab.append(sourceChip(p.source.rigTypeIds));
    rig.append(rigLab);
    const rigs = el('div', { cls: 'in-rigs' });
    for (let i = 0; i < 3; i++) {
      const id = p.rigTypeIds[i];
      const s = el('div', { cls: 'in-rig', t: 'rig-slot' });
      s.setAttribute('data-id', String(i + 1)); if (id === undefined) s.setAttribute('data-empty', '1');
      const name = id === undefined ? 'Empty' : catalog.rigs?.find((r) => r.typeId === id)?.name ?? 'Unknown rig';
      s.append(el('span', { cls: 'in-dim in-mono', text: `Slot ${i + 1}` }), id === undefined ? el('span', { cls: 'in-name', text: name }) : rigItem(id));
      if (id !== undefined && catalog.rigs?.some((r) => r.typeId === id) === true) s.append(el('span', { cls: 'in-dim in-mono', text: String(id) }));
      const pick = el('button', { cls: 'in-btn', text: id === undefined ? 'Add rig' : 'Change' });
      pick.type = 'button';
      pick.addEventListener('click', () => { pickSlot = pickSlot === i + 1 ? null : i + 1; render(); });
      if (id !== undefined || i === p.rigTypeIds.length) s.append(pick);
      if (id !== undefined) s.append(askSlot === i + 1 ? rigAsk(i + 1, p, name) : rigRemove(i + 1));
      rigs.append(s);
    }
    rig.append(rigs);
    if (pickSlot !== null) rig.append(rigPicker(p, hull?.rigSize, hull?.name, pickSlot));
    else if (removedRig !== null) {
      const note = el('p', { cls: 'in-note', t: 'rig-removed', text: `Removed from slot ${removedRig.slot}: ${removedRig.name}. Save to keep the change.` });
      note.setAttribute('role', 'status'); rig.append(note);
    } else {
      const note = rigNote(p);
      if (note) rig.append(note);
    }
    ed.append(head);
    if (age) ed.append(age);
    if (noSystem && p.systemId < 1) {
      const m = msg('error', 'msg-error', 'Cannot refresh: this profile has no system', 'Choose a system, then press Refresh from ESI. Nothing was read.');
      m.setAttribute('role', 'alert');
      ed.append(m);
    }
    if (prefillKind === 'prompt') ed.append(prefillPrompt(dirty));
    else if (prefillKind !== null) ed.append(prefillNote(prefillKind, named !== null && named.structureId === p.structureId ? named.name : ''));
    ed.append(grid);
    if (p.kind === 'structure' && p.taxE4 === undefined) ed.append(el('p', { cls: 'in-note', t: 'tax-assumed', text: 'Tax: not from ESI, 0% assumed.' }));
    if (idx !== undefined) ed.append(el('p', { cls: 'in-note', text: `A system has one cost index per activity. The override applies to every profile in ${systemName(p.systemId) || 'this system'} for ${actName}: two profiles that set different values are refused in the wizard.` }));
    if (p.kind === 'structure') ed.append(svc);
    if (p.structureTypeId === SOTIYO) {
      const sov = el('div', { cls: 'in-fsec' });
      const sovOn = p.sovUpgradeConfirmed === true;
      sov.append(checkItem(check('sov-confirm', String(SOV_UPGRADE), `${SOV_UPGRADE_NAME} upgrade is active in the system`, sovOn,
        () => { if (sovOn) void change('sovUpgradeConfirmed', false); else open('sov'); }), SOV_UPGRADE, SOV_UPGRADE_NAME));
      ed.append(sov);
    }
    if (p.kind === 'structure') ed.append(rig, resultRows(p));
    else {
      const facts = el('div', { cls: 'in-fsec', t: 'npc-facts' });
      facts.append(el('span', { cls: 'in-lab', text: 'NPC station' }), el('p', { cls: 'in-note', text: `NPC station: no rigs, no structure bonus, facility tax ${e4ToPercent(NPC_TAX_E4)} (set by the game). The system cost index still applies; set an override above if you need one.` }));
      ed.append(facts);
    }
    if (notice) ed.append(msg('error', 'msg-error', notice.title, notice.text));
    const bar = el('div', { cls: 'in-fsave' });
    const foot = el('span', { cls: 'in-dim', text: dirty ? '1 unsaved change' : 'No unsaved changes' });
    const discardBtn = btn('discard', 'Discard', { off: !dirty, on: () => { if (saved === null) { draft = null; results = 'none'; render(); } else { show(saved, true); render(); void recompute().then(render); } } });
    const saveBtn = btn('save', 'Save', { pri: true, off: !dirty, on: () => { void save(); } });
    const stored = profiles.find((x) => x.id === saved?.id);
    const unshareable = stored === undefined ? null : shareProblem(stored, catalog);
    const exportBtn = btn('export-profile', 'Export', { off: stored === undefined || unshareable !== null, on: () => { openShare({ kind: 'export', target: stored!.id, withId: true }); } });
    bar.append(foot, el('span', { cls: 'in-grow' }), btn('delete-profile', 'Delete profile', { bad: true, off: saved === null, on: () => { open('delete'); } }), exportBtn, discardBtn, saveBtn);
    live = { head, foot, save: saveBtn, discard: discardBtn };
    const wrap = el('div');
    wrap.append(ed, bar);
    if (unshareable !== null) wrap.append(el('p', { cls: 'in-note', text: unshareable }));
    if (dialog === null || dialog === 'bulk') return wrap;
    const stack = el('div', { cls: 'in-stack' });
    const under = el('div', { cls: 'in-under' });
    under.setAttribute('aria-hidden', 'true'); under.setAttribute('inert', '');
    under.append(wrap);
    stack.append(under, dialog === 'sov' ? sovDialog() : deleteDialog(dialog === 'leave'));
    return stack;
  }
  function dlgShell(t: string, role: string, aria: string, title: string, body: string): HTMLElement {
    const x = el('div', { cls: 'in-dlg', t });
    x.setAttribute('role', role); x.setAttribute('aria-modal', 'true'); x.setAttribute('aria-label', aria);
    x.append(el('h3', { text: title }), el('span', { text: body }));
    return x;
  }
  function sovDialog(): HTMLElement {
    const x = dlgShell('sov-dialog', 'dialog', 'Confirm sovereignty upgrade', 'Confirm the sovereignty upgrade',
      `ESI does not show sovereignty upgrades. Confirm that ${SOV_UPGRADE_NAME} is active in the system. Until you confirm it, Industry still computes the plan and shows a warning on titan and supercarrier jobs.`);
    const row = el('div', { cls: 'in-wchips' });
    const cancel = btn('sov-cancel', 'Cancel', { on: () => { shut(); render(); } });
    dlgFocus.el = cancel;
    row.append(cancel, btn('sov-accept', 'It is active', { pri: true, on: () => { shut(); void change('sovUpgradeConfirmed', true); } }));
    x.append(row);
    return x;
  }
  /** The delete question, or (leave) the question before a never-saved profile is left; the leave copy is a divergence from the board (see divergence.md). */
  function deleteDialog(leave = false): HTMLElement {
    const x = leave
      ? dlgShell('delete-dialog', 'alertdialog', 'Discard the new profile', 'Discard the new profile?', 'This profile was never saved, so leaving it loses what you typed. Keep editing, or discard it and move on.')
      : dlgShell('delete-dialog', 'alertdialog', 'Delete profile', `Delete ${draft!.label}?`,
        'The profile is removed from this computer. Plans that use it keep their numbers until you plan them again, and then pick another facility.');
    x.setAttribute('data-k', 'bad');
    const row = el('div', { cls: 'in-wchips' });
    const keep = btn('delete-cancel', leave ? 'Keep editing' : 'Keep it', { on: () => { shut(); render(); } });
    dlgFocus.el = keep;
    row.append(keep, btn('delete-confirm', leave ? 'Discard' : 'Delete', { bad: true, on: () => { if (leave) { const go = pendingNav; shut(); go?.(); } else void remove(); } }));
    x.append(row);
    return x;
  }
  /** The delete confirm for several profiles: the single dialog's hooks, a count line and the names (a board frame). */
  function bulkBox(): HTMLElement {
    const n = bulkIds.length, what = counted(n, 'profile');
    const x = el('div', { cls: 'in-box', t: 'delete-dialog' });
    x.setAttribute('data-k', 'bad'); x.setAttribute('role', 'alertdialog'); x.setAttribute('aria-modal', 'true'); x.setAttribute('aria-label', `Delete ${what}`);
    const names = el('ul', { cls: 'in-facts', t: 'delete-names' });
    for (const p of profiles.filter((q) => bulkIds.includes(q.id))) { const li = el('li', { t: 'delete-name', text: p.label }); li.setAttribute('data-id', p.id); names.append(li); }
    const row = el('div', { cls: 'in-bact' });
    const keep = btn('delete-cancel', 'Keep it', { on: () => { shut(); render(); } });
    dlgFocus.el = keep;
    row.append(keep, btn('delete-confirm', `Delete ${what}`, { bad: true, on: () => { void removeProfiles(bulkIds); } }));
    x.append(el('h3', { text: `Delete ${what}?` }),
      el('p', { cls: 'in-note', t: 'delete-count', text: `${n} of ${counted(profiles.length, 'profile')} will be removed from this computer. Plans that use ${n === 1 ? 'it' : 'them'} keep their numbers until you plan them again, and then pick another facility.` }), names, row);
    return x;
  }
  /** The notice after a delete: what went and Undo. */
  function deletedNotice(u: { labels: string[] }): HTMLElement {
    const l = u.labels, n = l.length;
    const list = n === 1 ? l[0]! : `${l.slice(0, -1).join(', ')} and ${l[n - 1]}`;
    return m7note('', 'delete-notice', `${counted(n, 'profile')} deleted`, `${list} ${n === 1 ? 'was' : 'were'} removed from this computer.`,
      [btn('delete-undo', 'Undo', { pri: true, on: () => { void restore(); } })]);
  }
  /** The board's scope prompt (prefill-prompt): Allow asks the host for the optional scope, Fill by hand leaves manual entry. */
  function prefillPrompt(dirty: boolean): HTMLElement {
    const b = el('div', { cls: 'in-ask2', t: 'prefill-prompt' });
    b.setAttribute('data-k', 'warn');
    const row = el('div', { cls: 'in-wchips' });
    row.append(btn('prefill-allow', 'Allow', { pri: true, on: allow }), btn('prefill-manual', 'Fill by hand', { on: byHand }));
    b.append(el('b', { text: 'Read the structure name and type from ESI?' }),
      el('span', { text: `Prefilling a structure needs one more permission for Industry: ${ALLOWS_STRUCTURE}. It is optional. ${nameNote('The name is shown live and never stored.')} You can fill the profile by hand instead.${dirty ? ' Allow reloads Industry, so your unsaved edits are lost; save them first.' : ''}` }), row);
    return b;
  }
  /** The line under the rig slots: where the rigs came from, or why ESI gave none; none when the user set rigs on a structure read from ESI. */
  function rigNote(p: FacilityProfile): HTMLElement | null {
    const fromList = p.source.services === 'esi', read = p.source.structureTypeId === 'esi';
    if (p.source.rigTypeIds === 'esi') return el('p', { cls: 'in-note', text: 'Rigs were read from the assets of your corporation.' });
    if ((fromList || read) && (p.source.rigTypeIds === 'user' || p.rigTypeIds.length > 0)) return null;
    if (!fromList && !read) return el('p', { cls: 'in-note', text: 'Rigs are picked by hand, not read from ESI.' });
    return el('p', { cls: 'in-note', t: 'rigs-not-given', text: fromList
      ? 'Rigs were not read from ESI: reading them needs the Director role, the assets permission and corporation data turned on in Settings > Characters. Services come from the structure list.'
      : 'Rigs and service modules were not read from ESI: that needs the Director role in the corporation that owns the structure.' });
  }
  /** What the structure read says about the name; a label that came from a corporation import or from Add structures you used is stored, so "never stored" would be false. */
  const nameNote = (live: string): string => (draft?.source.label === 'esi' ? 'This read does not store the name; the profile label holds the name saved when the structure was imported or added.' : live);
  /** The prefill note; the done note starts with the structure's live name when the read gave one (a copy divergence, see divergence.md). */
  function prefillNote(kind: 'done' | 'denied' | 'reauth', name: string): HTMLElement {
    const done = `Structure type and system were read from ESI. ${nameNote('The structure name is shown live and never stored.')}`;
    const n = el('p', { cls: 'in-note', t: 'prefill-note', text: kind === 'reauth'
      ? `This character's login does not yet allow Industry ${ALLOWS_STRUCTURE}: sign the character in again in Settings > Characters, then refresh. Until then, choose the structure type and system yourself.`
      : kind === 'denied'
      ? 'ESI forbade reading this structure (you are not on its access list), or you declined the extra permission. Choose the structure type and system yourself; nothing else changes.'
      : name === '' ? done : `${name}: ${done}` });
    if (kind !== 'done') n.setAttribute('data-k', 'warn');
    return n;
  }
  /** The Remove button of a fitted slot: it opens the question, it never removes. */
  function rigRemove(slot: number): HTMLElement {
    const b = el('button', { cls: 'in-btn', t: 'rig-remove', text: 'Remove' });
    b.type = 'button'; b.setAttribute('data-bad', '1'); b.setAttribute('data-id', String(slot)); b.setAttribute('aria-label', `Remove the rig in slot ${slot}`);
    b.addEventListener('click', () => { pickSlot = null; askSlot = slot; restoreKey = ['rig-remove-yes', String(slot)]; render(); });
    return b;
  }
  /** "Remove this rig?": Remove empties the slot as an unsaved change (Save or Discard still decide); Keep closes the question. */
  function rigAsk(slot: number, p: FacilityProfile, name: string): HTMLElement {
    const g = el('span', { cls: 'in-nact', t: 'rig-remove-confirm' });
    g.setAttribute('role', 'group'); g.setAttribute('data-id', String(slot)); g.setAttribute('aria-label', `Remove the rig in slot ${slot}?`);
    const yes = el('button', { cls: 'in-btn', t: 'rig-remove-yes', text: 'Remove' });
    yes.type = 'button'; yes.setAttribute('data-bad', '1'); yes.setAttribute('data-id', String(slot));
    yes.addEventListener('click', () => {
      const ids = [...p.rigTypeIds]; const typeId = ids[slot - 1];
      if (typeId === undefined) return;
      ids.splice(slot - 1, 1);
      askSlot = null; restoreKey = ['rig-slot', String(slot)]; removedRig = { slot, typeId, name };
      void change('rigTypeIds', ids);
    });
    const keep = el('button', { cls: 'in-btn', t: 'rig-remove-keep', text: 'Keep' });
    keep.type = 'button'; keep.setAttribute('data-id', String(slot));
    keep.addEventListener('click', () => { askSlot = null; restoreKey = ['rig-remove', String(slot)]; render(); });
    g.append(el('span', { cls: 'in-dim', text: 'Remove this rig?' }), yes, keep);
    return g;
  }
  /** The rig picker of one slot: the Catalog's rigs of the hull's rig size, each with a Fit button. */
  function rigPicker(p: FacilityProfile, size: number | undefined, hullName: string | undefined, slot: number): HTMLElement {
    const box = el('div', { cls: 'in-fsec', t: 'rig-picker' });
    box.setAttribute('data-id', String(slot));
    box.append(el('span', { cls: 'in-lab', text: `Pick a rig for slot ${slot}` }));
    const sizeName = size === undefined ? undefined : RIG_SIZES[size];
    const options = catalog.rigs?.filter((r) => r.size === size) ?? [];
    const list = el('div', { cls: 'in-rigs' });
    for (const r of options) {
      const row = el('div', { cls: 'in-rig', t: 'rig-option' });
      row.setAttribute('data-id', String(r.typeId));
      row.append(itemCell(icons, { typeId: r.typeId, name: r.name }), el('span', { cls: 'in-dim in-mono', text: String(r.typeId) }),
        btn('rig-pick', 'Fit', { on: () => { const ids = [...p.rigTypeIds]; if (slot - 1 < ids.length) ids[slot - 1] = r.typeId; else ids.push(r.typeId); pickSlot = null; removedRig = null; void change('rigTypeIds', ids); } }));
      list.append(row);
    }
    const byHand = p.source.structureTypeId === 'esi' ? '' : ' Rigs are picked by hand, not read from ESI.';
    box.append(list, el('p', { cls: 'in-note', text: (sizeName === undefined
      ? 'Pick a structure type first: the rig size follows the hull.'
      : `${hullName ?? 'This hull'} takes ${sizeName}-set rigs only, so only ${sizeName}-set rigs are listed.`) + byHand }));
    return box;
  }
  /** The board's trash icon: inline paths, not a sprite symbol. */
  function trash(): SVGSVGElement {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    for (const [k, v] of [['class', 'in-ico'], ['aria-hidden', 'true'], ['viewBox', '0 0 24 24'], ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '2'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round']] as const) svg.setAttribute(k, v);
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6');
    svg.append(path);
    return svg;
  }
  function listView(): HTMLElement {
    const l = el('div', { cls: 'in-flist', t: 'profile-list' });
    const selected = share === null ? saved?.id : share.kind === 'export' ? share.target : undefined;
    for (const p of profiles) {
      const row = el('div', { cls: 'in-prof', t: 'profile-row' });
      row.setAttribute('data-id', p.id); row.setAttribute('role', 'option'); row.setAttribute('aria-selected', String(selected === p.id));
      const kind = p.kind === 'npc' ? 'NPC station' : catalog.structures.find((s) => s.typeId === p.structureTypeId)?.name ?? String(p.structureTypeId);
      const chips = el('div', { cls: 'in-wchips' });
      const box = el('span', { cls: 'in-check', t: 'profile-select' });
      const on = picked.has(p.id);
      box.setAttribute('data-id', p.id); box.setAttribute('role', 'checkbox'); box.setAttribute('tabindex', '0'); box.setAttribute('aria-label', `Select ${p.label}`); box.setAttribute('aria-checked', String(on));
      box.append(el('i', { text: on ? '✓' : '' }));
      const flip = (): void => { if (picked.has(p.id)) picked.delete(p.id); else picked.add(p.id); render(); };
      box.addEventListener('click', (e) => { e.stopPropagation(); flip(); });
      box.addEventListener('keydown', (e) => { const k = (e as KeyboardEvent).key; if (k === ' ' || k === 'Enter') { e.preventDefault(); e.stopPropagation(); flip(); } });
      chips.append(box);
      const fromEsi = Object.values(p.source).includes('esi');
      chips.append(chip('field-source', fromEsi ? 'esi' : 'manual', fromEsi ? 'ESI' : 'Manual'));
      const bon = structureBonuses(catalog, p.structureTypeId);
      if (bon) chips.append(el('span', { cls: 'in-dim in-mono', text: `ME ${bon.me} · TE ${bon.te}` }));
      const del = el('button', { cls: 'in-btn', t: 'profile-delete' });
      del.type = 'button';
      del.setAttribute('aria-label', `Delete ${p.label}`); del.setAttribute('title', 'Delete');
      del.setAttribute('style', 'position:absolute;top:8px;right:12px;margin:0;width:22px;height:22px;padding:0;justify-content:center');
      del.setAttribute('data-bad', '1'); del.setAttribute('data-id', p.id);
      del.append(trash());
      del.addEventListener('click', (e) => { e.stopPropagation(); openBulk([p.id]); });
      row.setAttribute('style', 'position:relative');
      row.append(el('span', { cls: 'in-name', text: p.label }), el('span', { cls: 'in-dim in-mono', text: `${kind} · ${systemName(p.systemId)} · ${SEC_LABEL[p.security]}` }), del, chips);
      row.addEventListener('click', () => select(p));
      l.append(row);
    }
    const actions = el('div', { cls: 'in-flact', t: 'delete-tools' });
    const pickedNow = profiles.filter((p) => picked.has(p.id)).map((p) => p.id), corp = esiIds();
    actions.append(btn('delete-selected', `Delete selected (${pickedNow.length})`, { bad: true, off: pickedNow.length === 0, on: () => { openBulk(pickedNow); } }),
      btn('delete-corp', `Delete imported structures (${corp.length})`, { bad: true, off: corp.length === 0, on: () => { openBulk(corp); } }),
      el('p', { cls: 'in-note', t: 'delete-help', text: 'Delete removes profiles from this computer. Plans keep their numbers until you plan them again.' }),
      btn('new-profile', 'New profile', { ico: 'plus', on: create }), importButton());
    const bad = profiles.map((p) => shareProblem(p, catalog)).find((x) => x !== null);
    const tooMany = profiles.length > SHARE_PROFILES_MAX;
    const why = tooMany ? `You have ${counted(profiles.length, 'profile')}. A code holds at most ${SHARE_PROFILES_MAX}, so Export all is off. Export profiles one at a time.`
      : bad !== undefined ? `${bad} Export all is off. Export profiles one at a time.` : null;
    const all = btn('export-all', 'Export all', { off: profiles.length === 0 || why !== null, on: () => { openShare({ kind: 'export', target: 'all', withId: true }); } });
    actions.append(all, corpButton(), usedButton());
    if (why !== null) {
      const note = el('p', { cls: 'in-note', t: 'export-all-why', text: why });
      note.setAttribute('id', ID_EXPORT_ALL_WHY);
      all.setAttribute('aria-describedby', ID_EXPORT_ALL_WHY);
      actions.append(note);
    }
    appendImportWhy(actions);
    l.append(actions);
    return l;
  }
  /** Off until the engine catalog lists its rigs: without them every code with a rig would be refused. */
  const importButton = (): HTMLButtonElement => {
    const b = btn('import-open', 'Import', { off: catalog.rigs === undefined, on: openImport });
    if (catalog.rigs === undefined) b.setAttribute('aria-describedby', ID_IMPORT_WHY);
    return b;
  };
  const corpButton = (): HTMLButtonElement => btn('corp-import', 'Import from corporation', { off: importing(), on: openCorp });
  const usedButton = (): HTMLButtonElement => btn('used-open', 'Add structures you used', { off: importing() || (share?.kind === 'used' && share.busy), on: openUsed });
  const corpNote = (line: CorpLine): HTMLElement => {
    const n = el('p', { cls: 'in-note', t: line.t, text: line.text });
    if (line.k !== undefined) n.setAttribute('data-k', line.k);
    n.setAttribute('role', line.alert ? 'alert' : 'status');
    return n;
  };
  /** The board's scope question; Not now closes it and marks nothing refused, so "save them, then import again" holds. */
  function corpPrompt(v: CorpView): HTMLElement {
    const b = el('div', { cls: 'in-ask2', t: 'corp-prompt' });
    b.setAttribute('data-k', 'warn');
    const dirty = (saved !== null && draft !== null ? isDirty(saved, draft) : unsavedNew()) || drafts.size > 0;
    const need = v.need.length > 1
      ? `Importing needs two more permissions for Industry: ${v.need.map((x) => ALLOWS[x]).join(', and ')}. Both are optional and asked only now.`
      : `Importing needs one more permission for Industry: ${v.need.map((x) => ALLOWS[x]).join('')}. It is optional and asked only now.`;
    const reload = dirty ? ' Allow reloads Industry, so your unsaved edits are lost: press Not now, save them, then import again.' : ' Allow reloads Industry; then press Import from corporation again.';
    const row = el('div', { cls: 'in-wchips' });
    row.append(btn('corp-allow', 'Allow', { pri: true, on: () => { allowCorp(v); } }), btn('corp-decline', 'Not now', { on: closeShare }));
    b.append(el('b', { text: 'Read the structures of your corporation from ESI?' }),
      el('span', { text: `${need} The structure list also needs the in-game Station Manager role; rigs need the Director role. Each structure name is saved as the profile label on this computer.${reload}` }), row);
    return b;
  }
  function corpRowList(rows: CorpRow[]): HTMLElement {
    const list = el('div', { cls: 'in-cands' });
    list.setAttribute('role', 'list');
    for (const r of rows) {
      const row = el('div', { cls: 'in-cand', t: 'corp-row' });
      row.setAttribute('data-id', String(r.id)); row.setAttribute('role', 'listitem');
      const text = el('span');
      text.append(el('span', { cls: 'in-name', text: r.name }), el('span', { cls: 'in-ms', text: r.sub }));
      row.append(text, el('span', { cls: 'in-dim', text: r.status }));
      list.append(row);
    }
    return list;
  }
  /** The board's scope question for the used structures; Not now closes it and marks nothing refused. */
  function usedPrompt(v: UsedView): HTMLElement {
    const b = el('div', { cls: 'in-ask2', t: 'used-prompt' });
    b.setAttribute('data-k', 'warn');
    const dirty = (saved !== null && draft !== null ? isDirty(saved, draft) : unsavedNew()) || drafts.size > 0;
    const reload = dirty ? ' Allow reloads Industry, so your unsaved edits are lost: press Not now, save them, then press Add structures you used again.' : ' Allow reloads Industry; then press Add structures you used again.';
    const row = el('div', { cls: 'in-wchips' });
    row.append(btn('used-allow', 'Allow', { pri: true, on: () => { allowUsed(v); } }), btn('used-decline', 'Not now', { on: closeShare }));
    b.append(el('b', { text: 'Read the structures your jobs ran in?' }), el('span', { text: `Reading them needs one more permission for Industry: ${ALLOWS_STRUCTURE}. It is optional and asked only now.${reload}` }), row);
    return b;
  }
  function usedRow(v: UsedView, r: UsedShown): HTMLElement {
    const already = r.add === null || profiles.some((p) => p.structureId === r.id);
    const row = el('div', { cls: 'in-cand', t: 'used-row' });
    row.setAttribute('role', 'listitem'); row.setAttribute('data-id', String(r.id));
    const text = el('span');
    text.append(el('span', { cls: 'in-name', text: r.name }), el('span', { cls: 'in-ms', text: `${r.system} · ${r.type}${already ? ' · already a profile' : ''}` }));
    const add = btn('used-add', 'Add', { id: String(r.id), off: already || v.adding.has(r.id), on: () => { void addUsed(v, r); } });
    add.setAttribute('aria-label', `Add ${r.name}`);
    row.append(text, add);
    return row;
  }
  function usedResults(v: UsedView): HTMLElement[] {
    const out: HTMLElement[] = [];
    const stopped = (id: string, text: string, k: 'warn' | 'bad' = 'warn'): void => {
      const n = corpNote({ t: 'used-unavailable', text, k, ...(k === 'bad' ? { alert: true as const } : {}) });
      n.setAttribute('data-id', id);
      out.push(n);
    };
    if (v.stop !== undefined) stopped(v.stop, usedStopText(v.stop, v));
    if (v.unreadable > 0) out.push(corpNote(warn('used-no-access', `${counted(v.unreadable, 'structure')} not readable (no docking access).`)));
    if (v.failed > 0) out.push(corpNote(warn('used-unreadable', `${counted(v.failed, 'structure')} could not be read from ESI: ${v.failed === 1 ? 'it' : 'they'} may be gone, or ESI did not answer. Press Add structures you used to try again.`)));
    if (v.notIndustry > 0) stopped('not-industry', `${counted(v.notIndustry, 'structure')} of ${v.notIndustry === 1 ? 'a type' : 'types'} Industry does not use ${v.notIndustry === 1 ? 'is' : 'are'} not listed.`);
    const skipped = [
      ...(v.other > 0 ? [`${counted(v.other, 'job location')} that ${v.other === 1 ? 'is' : 'are'} neither a station nor a structure`] : []),
      ...(v.badRows > 0 ? [`${counted(v.badRows, 'job row')} with a value that is not valid`] : []),
    ];
    if (skipped.length > 0) stopped('skipped', `Skipped ${skipped.join(' and ')}.`);
    if (v.npc > 0) out.push(corpNote({ t: 'used-npc', text: `${counted(v.npc, 'NPC station')}; add ${v.npc === 1 ? 'it' : 'those'} with Kind NPC station.` }));
    if (usedState(v) === 'none') out.push(corpNote({ t: 'used-none', text: 'None of the industry jobs Industry has read ran in a structure.' }));
    if (v.addFailed !== null) stopped('add-failed', `The profile for ${v.addFailed} could not be saved. Press Add to try again.`, 'bad');
    if (v.rows.length > 0) {
      const list = el('div', { cls: 'in-cands', t: 'used-list' });
      list.setAttribute('role', 'list');
      list.append(...v.rows.map((r) => usedRow(v, r)));
      out.push(list);
    }
    if (v.busy) out.push(corpNote({ t: 'used-reading', text: 'Reading structures…' }));
    if (v.more !== null && READ_ON.includes(v.stop)) {
      if (v.stop === undefined) out.push(el('p', { cls: 'in-note', text: `${counted(v.rows.length, 'structure')} listed so far, more are not read yet.` }));
      const row = el('div', { cls: 'in-wchips' });
      row.append(btn('used-more', 'Read 15 more', { off: v.busy, on: () => { moreUsed(v); } }));
      out.push(row);
    }
    if (v.rows.length > 0) out.push(el('p', { cls: 'in-note', text: 'Add makes a profile with the structure name as its label, saved on this computer.' }),
      el('p', { cls: 'in-note', t: 'rigs-not-given', text: 'ESI does not give the rigs of a structure your corporation does not own.' }));
    return out;
  }
  function usedView(v: UsedView): HTMLElement {
    const x = el('div', { cls: 'in-fed in-share', t: 'used-panel' });
    x.setAttribute('data-id', usedState(v));
    x.append(el('h3', { text: 'Add structures you used' }), el('p', { cls: 'in-note', text: 'The list is built from the structures your industry jobs ran in.' }));
    if (v.state === 'ask') { x.append(usedPrompt(v)); return x; }
    if (v.state === 'reading') { x.append(corpNote({ t: 'used-reading', text: 'Reading structures…' })); return x; }
    if (v.state === 'refused') x.append(corpNote(warn('used-refused', 'You declined the extra permission, so no structure was read. Your profiles stay as they are. The permission is not asked for again until Industry restarts.')));
    else if (v.state === 'askfail') x.append(corpNote(bad('used-ask-failed', 'Could not ask for the permission. Try again later; no structure was read.')));
    else x.append(...usedResults(v));
    const row = el('div', { cls: 'in-wchips' });
    row.append(btn('used-done', 'Done', { pri: true, on: closeShare }));
    x.append(row);
    return x;
  }
  function corpView(v: CorpView): HTMLElement {
    const x = el('div', { cls: 'in-fed in-share', t: 'corp-panel' });
    x.setAttribute('data-id', v.state);
    x.append(el('h3', { text: 'Import from corporation' }));
    if (v.state === 'ask') { x.append(corpPrompt(v)); return x; }
    if (v.state === 'reading') {
      const at = v.page;
      const text = at === null ? 'Reading corporation structures…' : `Reading corporation assets, page ${at.k} of ${at.n}…`;
      x.append(corpNote({ t: 'corp-reading', text }));
      if (at !== null) {
        const prog = el('div', { cls: 'in-prog' });
        for (const [name, value] of [['role', 'progressbar'], ['aria-label', text], ['aria-valuemin', '0'], ['aria-valuemax', String(at.n)], ['aria-valuenow', String(at.k)]] as const) prog.setAttribute(name, value);
        const done = el('i');
        done.setAttribute('style', `width:${Math.round((at.k * 100) / at.n)}%`);
        prog.append(done);
        x.append(prog);
      }
      return x;
    }
    if (v.report !== null) {
      const r = v.report;
      x.append(corpNote({ t: 'corp-result', text: `Added ${r.added}, Updated ${r.updated}, Unchanged ${r.unchanged}, Skipped ${r.skipped}.` }),
        el('p', { cls: 'in-note', text: 'A re-import keeps the fields you typed. Nothing is deleted.' }));
    }
    x.append(...v.lines.map(corpNote));
    if (v.retry) {
      const again = el('div', { cls: 'in-wchips' });
      again.append(btn('corp-retry', 'Try again', { on: openCorp }));
      x.append(again);
    }
    if (v.rows.length > 0) x.append(corpRowList(v.rows));
    const row = el('div', { cls: 'in-wchips' });
    row.append(btn('corp-done', 'Done', { pri: true, on: closeShare }));
    x.append(row);
    return x;
  }
  /** The board's line saying why Import is off, appended to the box that holds the button or its row. */
  function appendImportWhy(box: HTMLElement): void {
    if (catalog.rigs !== undefined) return;
    const note = el('p', { cls: 'in-note', t: 'import-why', text: 'Import is off: this version of Industry has no list of rigs. Update Industry.' });
    note.setAttribute('id', ID_IMPORT_WHY);
    box.append(note);
  }
  /** The label and the box of one share code field. */
  function codeField(id: string, t: string, cls: string, rows: number, value: string): { box: HTMLElement; field: HTMLTextAreaElement } {
    const box = el('div', { cls: 'in-field' });
    const label = el('label', { cls: 'in-lab', text: 'Share code' });
    label.setAttribute('for', id);
    const field = el('textarea', { cls, t });
    field.setAttribute('id', id); field.setAttribute('rows', String(rows)); field.setAttribute('spellcheck', 'false');
    field.value = value;
    box.append(label, field);
    return { box, field };
  }
  function exportView(v: ExportView): HTMLElement {
    const all = v.target === 'all';
    const list = all ? profiles : profiles.filter((p) => p.id === v.target);
    const x = el('div', { cls: 'in-fed in-share', t: 'export-panel' });
    x.setAttribute('data-id', v.target);
    x.append(el('h3', { text: all ? `Export all ${list.length} profile${list.length === 1 ? '' : 's'}` : `Export ${list[0]!.label}` }),
      el('p', { cls: 'in-note', text: 'Press Select all, then Ctrl+C to copy the code. Send it to a friend, who pastes it into Import.' }),
      el('p', { cls: 'in-note', t: 'export-saved', text: `The code holds the saved profile${all ? 's' : ''}. Unsaved changes are not in it.` }));
    const done = btn('export-done', 'Done', { pri: true, on: closeShare });
    const row = el('div', { cls: 'in-wchips' });
    const r = exportCode(list, catalog, { omitStructureId: !v.withId });
    if (!r.ok) {
      const bad = el('p', { cls: 'in-note', text: r.error });
      bad.setAttribute('data-k', 'bad'); bad.setAttribute('role', 'alert');
      row.append(done); x.append(bad, row);
      return x;
    }
    const { box, field } = codeField(ID_EXPORT, 'export-code', 'in-copyf', 6, r.value);
    field.setAttribute('readonly', '');
    const check = el('label', { cls: 'in-check' });
    const withId = el('input', { t: 'export-id' });
    withId.type = 'checkbox'; withId.checked = v.withId;
    withId.addEventListener('change', () => { v.withId = withId.checked; render(); });
    check.append(withId, document.createTextNode('Include the structure ID'));
    // Label privacy: with the ID the labels travel as stored; without it share.ts replaces a label ESI filled, and the note says so.
    const many = list.length > 1;
    const idLeftOut = many ? 'The structure IDs are left out of this code.' : 'The structure ID is left out of this code.';
    const note = el('p', { cls: 'in-note', t: 'export-note', text: v.withId ? `The structure ${many ? 'IDs and the labels' : 'ID and the label'} are included. Anyone who has the code can read them.`
      : !list.some((p) => hidesLabel(p, true)) ? idLeftOut
        : `${idLeftOut} ${many ? 'Structure names read from ESI are replaced by their types and systems.' : 'The structure name read from ESI is replaced by its type and system.'}` });
    note.setAttribute('role', 'status');
    row.append(btn('export-select', 'Select all', { on: () => { focusField(field); } }), done);
    x.append(box, check, note, row);
    return x;
  }
  /**
   * One previewed profile as a line: system, security class, structure type, rigs. The class is the code's, as it will be imported;
   * where the bundled systems list gives another, the line says so.
   */
  function sharedLine(p: SharedProfile): string {
    const system = shareSystemName(p.systemId);
    const listed = SYSTEM_SECURITY.get(p.systemId);
    const sec = (SEC_LABEL as Partial<Record<string, string>>)[p.security] ?? 'Security unknown';
    const security = listed === undefined || listed === p.security ? sec : `${sec} as the code says; the systems list gives ${SEC_LABEL[listed]}`;
    const type = shareTypeName(p, catalog);
    const rigs = p.rigTypeIds.map((id) => catalog.rigs?.find((r) => r.typeId === id)?.name ?? `Rig ${id}`).join(', ');
    return `${system} · ${security} · ${type} · Rigs: ${rigs === '' ? 'no rigs' : rigs}`;
  }
  function previewView(list: SharedProfile[]): HTMLElement {
    const x = el('div', { cls: 'in-fsec', t: 'import-preview' });
    const rows = el('div', { cls: 'in-cands' });
    rows.setAttribute('role', 'list');
    list.forEach((p, i) => {
      const row = el('div', { cls: 'in-cand', t: 'import-row' });
      row.setAttribute('data-id', String(i + 1)); row.setAttribute('role', 'listitem');
      const text = el('span');
      text.append(el('span', { cls: 'in-name', text: p.label }), el('span', { cls: 'in-ms', text: sharedLine(p) }));
      row.append(text);
      rows.append(row);
    });
    x.append(el('span', { cls: 'in-lab', text: `${list.length} profile${list.length === 1 ? '' : 's'} in this code` }), rows,
      el('p', { cls: 'in-note', text: 'Import adds new profiles and changes none you have. A label you already use gets a suffix.' }));
    return x;
  }
  function importView(v: ImportView): HTMLElement {
    const x = el('div', { cls: 'in-fed in-share', t: 'import-panel' });
    const { box, field } = codeField(ID_IMPORT, 'import-code', 'in-input', 4, v.text);
    field.setAttribute('placeholder', 'evecyno-facilities:1:…');
    if (v.busy) field.setAttribute('readonly', '');
    if (v.error !== null && v.preview === null) field.setAttribute('aria-invalid', 'true');
    field.addEventListener('input', () => {
      if (share !== v || v.busy) return;
      v.text = field.value; v.preview = null; v.error = null;
      if (v.text.trim() !== '') {
        const r = decodeCode(v.text, catalog);
        if (r.ok) v.preview = r.value;
        else v.error = importError(boardReason(r.reason));
      }
      render();
    });
    x.append(el('h3', { text: 'Import profiles' }), box);
    if (v.error !== null) {
      const bad = el('p', { cls: 'in-note', t: 'import-error', text: v.error.text });
      if (v.error.id !== undefined) bad.setAttribute('data-id', v.error.id);
      bad.setAttribute('data-k', 'bad'); bad.setAttribute('role', 'alert');
      x.append(bad);
    }
    if (v.preview !== null) x.append(previewView(v.preview));
    else if (v.error === null) x.append(el('p', { cls: 'in-note', text: 'Paste the code a friend sent you. Nothing is saved until you press Import.' }));
    const row = el('div', { cls: 'in-wchips' });
    row.append(btn('import-cancel', 'Cancel', { off: v.busy, on: closeShare }),
      btn('import-confirm', 'Import', { pri: true, off: v.busy || v.preview === null, on: () => { void runImport(v); } }));
    x.append(row);
    return x;
  }

  function render(): void {
    // an open NPC-station profile with a system needs that system's stations; the list is asked for once, then on "Try again" or Refresh
    if (status === 'ready' && draft?.kind === 'npc' && draft.systemId > 0 && !stationCache.has(draft.systemId)) void readStations(draft.systemId);
    const dlgNow = root.querySelector('[data-t="sov-dialog"]') ?? root.querySelector('[data-t="delete-dialog"]');
    const heldKey = dialog !== null && dlgNow !== null && dlgNow.contains(document.activeElement) ? keyOf(document.activeElement) : null;
    const copyKey = dialog === null ? copyKeyOf(document.activeElement) : null;
    const keepKey = dialog === null && copyKey === null ? focusKey(document.activeElement) : null;
    const caret = keepKey === null ? null : caretOf(document.activeElement);
    dlgFocus.el = null; live = null;
    icons.release();
    const tools = el('div', { cls: 'in-tools' });
    // an export of a profile that is gone (deleted while the view was open) has nothing to show
    if (share?.kind === 'export' && share.target !== 'all' && !profiles.some((p) => p.id === (share as ExportView).target)) share = null;
    const closed = status === 'ready' && (share !== null || draft === null);
    const busy = draft !== null && (reading.has(draft.id) || (draft.kind === 'npc' && stationCache.get(draft.systemId)?.status === 'reading'));
    const again = btn('refresh', busy ? 'Reading from ESI…' : 'Refresh from ESI', { ico: 'clock', off: status === 'loading' || busy || closed, on: () => { void refresh(); } });
    if (closed) {
      const why = el('span', { cls: 'in-note in-rwhy', t: 'refresh-why', text: share === null ? 'Open or create a profile first.' : `Close the ${share.kind === 'used' ? 'list of used structures' : share.kind === 'corp' ? 'corporation import' : share.kind} first.` });
      why.setAttribute('id', ID_REFRESH_WHY);
      again.setAttribute('aria-describedby', ID_REFRESH_WHY);
      tools.append(why);
    }
    tools.append(again);
    let body: HTMLElement;
    if (status === 'loading') {
      body = skeleton();
    } else if (status === 'error') {
      body = msg('error', 'msg-error', 'Could not load the game data', 'Your profiles stay as they are.', btn('refresh', 'Try again', { on: () => { void init(); } }));
    } else if (share !== null) {
      const panel = share.kind === 'export' ? exportView(share) : share.kind === 'import' ? importView(share) : share.kind === 'corp' ? corpView(share) : usedView(share);
      if (profiles.length === 0 && draft === null) body = panel;
      else {
        body = el('div', { cls: 'in-fsplit' });
        body.append(listView(), panel);
      }
    } else if (profiles.length === 0 && draft === null) {
      const actions = el('div', { cls: 'in-wchips' });
      actions.append(btn('new-profile', 'New profile', { pri: true, ico: 'plus', on: create }), importButton(), corpButton(), usedButton());
      body = msg('empty', 'msg-empty', 'No facility profiles yet', 'Add the structures you build in. Without one, plans use the default facility per activity from Settings.', actions);
      appendImportWhy(body);
    } else {
      body = el('div', { cls: 'in-fsplit' });
      const right = el('div');
      if (draft) right.append(editorView());
      body.append(listView(), right);
    }
    const kids: HTMLElement[] = [];
    if (legal === null) kids.push(tools);
    else {
      const bar = el('div', { cls: 'in-bar', t: 'bar' });
      bar.append(el('span', { cls: 'in-title', text: 'Industry' }), el('span', { cls: 'in-sub', text: 'Facilities' }), tools);
      kids.push(bar);
    }
    if (undo !== null) kids.push(deletedNotice(undo));
    kids.push(body);
    if (dialog === 'bulk') {
      const ovl = el('div', { cls: 'in-ovl' });
      const under = el('div', { cls: 'in-ovl-under' });
      under.setAttribute('aria-hidden', 'true'); under.setAttribute('inert', '');
      under.append(...kids);
      ovl.append(under, bulkBox());
      root.replaceChildren(...(legal === null ? [ovl] : [ovl, legal]));
    } else root.replaceChildren(...kids, ...(legal === null ? [] : [legal]));
    if (dialog !== null) {
      // a redraw keeps focus on the button the user is on; a fresh dialog starts on its safe button
      const back = heldKey !== null ? Array.from(root.querySelectorAll(hookSel(heldKey[0]))).find((n) => n.getAttribute('data-id') === heldKey[1]) : undefined;
      ((back ?? dlgFocus.el) as HTMLElement | null)?.focus();
    } else if (restoreKey !== null) {
      const k = restoreKey; restoreKey = null;
      const back = findHook(k[0], k[1]);
      const target = k[0] === 'rig-slot' ? Array.from(back?.childNodes ?? []).find((c) => tagOf(c) === 'button') : back;
      (target as HTMLElement | null | undefined)?.focus();
    } else if (copyKey !== null) {
      (copiesOf(copyKey[0])[copyKey[1]] as HTMLElement | undefined)?.focus();
    } else if (keepKey !== null) {
      // any other redraw (a late ESI answer, a recompute) keeps focus where it was instead of dropping it to the body
      const host = findHook(keepKey[0], keepKey[1]);
      const target = keepKey[2] === '' || host === undefined ? host : descend(host).find((c) => tagOf(c) === keepKey[2] && !c.getAttribute('data-t')); // not a hooked one: the copy button of a rig row
      (target as HTMLElement | undefined)?.focus();
      if (caret !== null) (target as HTMLInputElement | undefined)?.setSelectionRange?.(caret[0], caret[1]);
    }
  }

  const ready = init();
  return { ready, refresh };
}
