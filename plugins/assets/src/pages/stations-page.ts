// The Stations dialog of the Orders tab: reads what the dialog shows and writes the watch list (store/stations.ts). An NPC station is added with its region from the
// universe pack (station -> system -> region); a structure only from "Where your orders are", with the system its name lookup gave (a structure the plugin
// cannot name has no system, so it is not offered). The station-book job of the first enabled character is made due after an add.
//
// A structure no character can read yet gets the ask to turn the group on. Its buttons are one user gesture each: when the user declined `structure markets` in the update prompt (plugin level,
// `permissions.get().declined`) the one-item ask `permissions.request` goes first, then, or when it was not declined, `characters.open({ characterId })` for that
// character: never `reauth: true`, which would ask every scope the character lacks.
import type { DocLike } from '../view/dom.js';
import { openStations, type StationLine, type StationsDialog, type StationsModel, type StructureAsk, type WhereLine } from '../view/stations.js';
import {
  STATION_JOB_KIND, STRUCTURE_MARKETS_SCOPE, stationStopQuery, addWatchStation, removeWatchStation, structureStatuses, watchedStations, type StructureStatus, type WatchKind,
} from '../store/stations.js';
import { orderOwnersQuery, orderPlacesQuery, stationAgeQuery } from '../store/queries-stations.js';
import { stationStopLine } from '../logic/ordermarks.js';
import { HUB_STATION_IDS } from '../logic/hubtable.js';
import { searchStations, stationPlace, type StationPacks } from '../logic/stationsearch.js';
import { fmtAge } from '../logic/format.js';
import { loadStructureRows } from '../sync/structures-run.js';
import { PLACE_TEXT, S49, S52 } from '../strings.js';
import type { Store } from '../store/store.js';
import type { HostPort } from '../ports.js';
import type { JobKind } from '../logic/scheduler.js';

export interface StationsPageDeps {
  doc: DocLike;
  store: Pick<Store, 'all' | 'write'>;
  host: Pick<HostPort, 'characters' | 'clock'> & Partial<Pick<HostPort, 'permissions'>>;
  /** The `.as` root and the live region the scrim goes before. */
  root: any;
  before?: any;
  packs(): Promise<StationPacks | null>;
  /** The dialog closed: the Orders tab reads again. */
  onClose(): void;
  /** Makes a job due now through the engine (Engine.nudge): an added station's station-book job. Required, so a caller cannot forget it. */
  nudge(kind: JobKind, ownerCharId: number, subjectId: number): Promise<void>;
  /** The engine's record of a `store` stop of the station-book job (see `outbidModel`); it overrides the meta stop. */
  bookStop?(): string | null;
}

/** A structure the plugin can name: its name and the system its lookup gave (an `ok` row of any enabled character). */
interface StructureInfo { name: string; systemId: number }

async function structureInfos(store: Pick<Store, 'all'>, enabled: ReadonlySet<number>): Promise<Map<number, StructureInfo>> {
  const out = new Map<number, StructureInfo>();
  for (const s of await loadStructureRows(store)) {
    if (!enabled.has(s.ownerCharId) || s.state !== 'ok' || s.name === null || s.systemId === null || out.has(s.structureId)) continue;
    out.set(s.structureId, { name: s.name, systemId: s.systemId });
  }
  return out;
}

/** `Kessra · Sample Region`: the system and region of a system id, or null when the universe pack does not know it. */
function systemPlace(packs: StationPacks, systemId: number): { sub: string; regionId: number } | null {
  const sys = packs.universe.system(systemId);
  return sys ? { sub: `${sys.name} · ${packs.universe.regionName(sys.regionId) ?? sys.regionId}`, regionId: sys.regionId } : null;
}

/** The state under a structure with no book: no character has the group on, or (a character has it on; no read yet; refused by every character), or not read yet. */
function structureState(status: StructureStatus | undefined, declined: boolean, name: string, names: ReadonlyMap<number, string>): StationLine['state'] {
  if (status?.kind === 'no_scope' || (status === undefined && declined)) return { tone: 'warn', icon: 'alert', text: S52.dialog.needsStructureMarkets };
  if (status?.kind === 'no_access') return { tone: 'warn', icon: 'alert', text: S52.dialog.noAccess };
  if (status?.kind === 'on') return { tone: 'own', icon: 'clock', text: S52.dialog.structureOn(names.get(status.characterId) ?? name) };
  return { tone: 'own', icon: 'clock', text: S52.dialog.notRead };
}

/** What the dialog shows now: the watched stations and structures with their book age or state, the asks, and the places of open orders not added yet. */
export async function stationsModel(d: Pick<StationsPageDeps, 'store' | 'host'> & Partial<Pick<StationsPageDeps, 'bookStop'>>, packs: StationPacks | null, declined = false): Promise<StationsModel> {
  const [watched, ages, places, owners, chars, stop] = await Promise.all([
    watchedStations(d.store), d.store.all(stationAgeQuery), d.store.all(orderPlacesQuery), d.store.all(orderOwnersQuery), d.host.characters.list(), d.store.all(stationStopQuery),
  ]);
  // A stopped cycle (one meta key) shows on every added station, whatever its book or state
  const stopped = stationStopLine(d.bookStop?.() ?? (typeof stop.rows[0]?.[0] === 'string' ? stop.rows[0][0] : null));
  const [infos, status] = await Promise.all([structureInfos(d.store, new Set(chars.map((c) => c.id))), structureStatuses(d.store)]);
  const age = new Map(ages.rows.map((r) => [Number(r[0]), Number(r[1])]));
  const names = new Map(chars.map((c) => [c.id, c.name]));
  const now = d.host.clock.now();
  const have = new Set(watched.map((w) => w.locationId));
  const asks: StructureAsk[] = [];
  const lines: StationLine[] = watched.map((w): StationLine => {
    const line = stationLine(w);
    return stopped === null ? line : { ...line, state: { tone: 'warn', icon: 'alert', text: stopped } };
  });
  function stationLine(w: (typeof watched)[number]): StationLine {
    const asOf = age.get(w.locationId);
    const book: StationLine['state'] | null = asOf === undefined ? null : { tone: 'ok', icon: 'check', text: S52.dialog.book(S49.hubAge(fmtAge(asOf * 1000, now))) };
    if (w.kind === 'station') {
      const pl = packs ? stationPlace(packs, w.locationId) : null;
      return { id: w.locationId, name: pl?.name ?? String(w.locationId), sub: pl?.sub ?? '', state: book ?? { tone: 'own', icon: 'clock', text: S52.dialog.notRead } };
    }
    const info = infos.get(w.locationId);
    const sp = info && packs ? systemPlace(packs, info.systemId) : null;
    const name = info?.name ?? PLACE_TEXT.noAccess(w.locationId);
    const st = status.get(w.locationId);
    // No character has the group on (the last cycle found none, or the user declined it and no cycle has run). The characters named are those with orders there.
    if (book === null && (st?.kind === 'no_scope' || (st === undefined && declined))) {
      const at = new Set(owners.rows.filter((r) => Number(r[0]) === w.locationId).map((r) => Number(r[1])));
      const some = chars.filter((c) => at.has(c.id));
      asks.push({ id: w.locationId, name, characters: some.length > 0 ? some : chars });
    }
    return { id: w.locationId, name, sub: sp ? `${sp.sub} · ${S52.dialog.structure}` : S52.dialog.structure, state: book ?? structureState(st, declined, name, names) };
  }
  const where: WhereLine[] = packs ? places.rows.flatMap((r) => {
    const id = Number(r[0]);
    if (HUB_STATION_IDS.has(id) || have.has(id)) return [];
    const orders = S52.dialog.orders(Number(r[1]));
    const pl = stationPlace(packs, id);
    if (pl) return [{ id, name: pl.name, sub: `${pl.sub} · ${orders}`, n: Number(r[1]) }];
    const info = infos.get(id);
    const sp = info ? systemPlace(packs, info.systemId) : null;
    return info && sp ? [{ id, name: info.name, sub: `${sp.sub} · ${S52.dialog.structure} · ${orders}`, n: Number(r[1]) }] : [];
  }).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)).map(({ n: _n, ...x }) => x) : [];
  return { watched: lines, where, ...(asks.length > 0 ? { asks } : {}) };
}

export async function openStationsDialog(d: StationsPageDeps): Promise<StationsDialog & { refresh(): Promise<void> }> {
  const packs = await d.packs();
  /** Plugin level: the user declined `structure markets` in the update prompt (`permissions.get`). Read with each model, never inside a click (a gesture is short-lived). */
  let declined = false;
  const readDeclined = async (): Promise<void> => {
    try { declined = d.host.permissions ? ((await d.host.permissions.get()).declined.esi ?? []).includes(STRUCTURE_MARKETS_SCOPE) : false; } catch { declined = false; }
  };
  await readDeclined();
  let model = await stationsModel(d, packs, declined);
  let held = new Set(model.watched.map((w) => w.id));
  const refresh = async (): Promise<StationsModel> => { await readDeclined(); model = await stationsModel(d, packs, declined); held = new Set(model.watched.map((w) => w.id)); return model; };
  const dlg = openStations(d.doc, {
    host: d.root, ...(d.before !== undefined ? { before: d.before } : {}), model,
    suggest: (q) => (packs ? searchStations(packs, q, held) : []),
    async onAdd(id) {
      const chars = await d.host.characters.list();
      const pl = packs ? stationPlace(packs, id) : null;
      let target: { kind: WatchKind; regionId: number } | null = pl ? { kind: 'station', regionId: pl.regionId } : null;
      if (!target && packs) {
        const info = (await structureInfos(d.store, new Set(chars.map((c) => c.id)))).get(id);
        const sp = info ? systemPlace(packs, info.systemId) : null;
        if (sp) target = { kind: 'structure', regionId: sp.regionId };
      }
      if (target) {
        // The station-book job of the first enabled character does the reads (sync/stationbook-run.ts); with no character there is no job to make due.
        const owner = chars[0]?.id ?? null;
        const r = await addWatchStation(d.store, { locationId: id, kind: target.kind, regionId: target.regionId, now: d.host.clock.now() });
        // A failed nudge leaves the station watched: the next orders sync runs the job.
        if (r.ok && owner !== null) await d.nudge(STATION_JOB_KIND, owner, 0).catch(() => undefined);
      }
      return refresh();
    },
    async onRemove(id) { await removeWatchStation(d.store, id); return refresh(); },
    onTurnOn(_structureId, characterId) {
      // One gesture: the one-item ask first when the user declined the scope, then the Characters page for this character (a Turn on there asks only
      // `structure_markets`). An Allow normally restarts the page, so the promise does not settle and nothing follows; on a host whose ask settles
      // `granted`, the Characters page opens next. A decline opens nothing. Never `reauth: true`.
      const open = (): Promise<unknown> => Promise.resolve(d.host.characters.open?.({ characterId })).catch(() => undefined);
      if (declined && d.host.permissions) {
        void d.host.permissions.request({ esi: [STRUCTURE_MARKETS_SCOPE] }).then((r) => (r === 'granted' ? open() : undefined), () => undefined);
      } else void open();
    },
    onClose: d.onClose,
  });
  return Object.assign(dlg, { async refresh(): Promise<void> { dlg.update(await refresh()); } });
}
