// Compile-only type test: `tsc -p packages/plugin-api --noEmit` must pass.
import { getEveCyno } from '../src/index';
import { MARKET_DEPTH_API, MARKET_ORDER_SHARE_API } from '../src/index';
import type { AiLimits, HostError, MarketDepthFile, MarketDepthHub, RefreshPackResult, AiMessage, DatasetName, DatasetResult, Capabilities, DataApiReason, ErrorCode, EsiFittingDeleteResult, EsiFittingSaveParams, EsiFittingSaveResult, OptionalSet } from '../src/index';
import type { Rect, WindowBoundsItem, WindowBoundsResult, WindowMoveSupport } from '../src/index';
import type { EngineFit, FitCanUse, FitDamagePatternId, FitEngineMeta, FitEsiBody, FitEvaluation, FitImplantBonus, FitImplantBonusItem, FitImplantSet, FitImplantSetFactor, FitImplantSetMember, FitImplantTotal, FitItemInfo, FitItemRow, FitJobResult, FitJobSpec, FitJobState, FitJobStatus,
  FitParsed, FitResources, FitSkillReq, FitSolveChange, FitSolvePolicy, FitSolveResult, FitStatBlock, FitStats, FitViolation, SkillInput, SkillLevel } from '../src/index';

const api = getEveCyno();

export async function surface(): Promise<void> {
  const caps: Capabilities = await api.host.capabilities();
  const code: ErrorCode = 'not_permitted';
  void caps.features.windows; void code;
  const groups = await api.characters?.groups();
  void groups?.[0]?.characterIds.length; void groups?.[0]?.name; void groups?.[0]?.id;
  // @ts-expect-error a group has ids only, no character names
  void groups?.[0]?.names;
  await api.esi?.get({ characterId: 1, path: '/characters/1/assets' });
  const paged = await api.esi?.get({ characterId: 1, path: '/characters/1/assets', query: { page: 2, include_completed: false, from_id: 7 } });
  const meta: { pages: number | null; lastModified: number | null; etag: string | null; expiresAt: number | null; fromCache: boolean } | undefined = paged;
  void meta;
  const names = await api.esi?.lookup({ kind: 'character_asset_names', characterId: 1, ids: [1, 2] });
  const corp = await api.esi?.lookup({ kind: 'corporation_asset_locations', characterId: 1, corporationId: 98000001, ids: [1] });
  const pub = await api.esi?.lookup({ kind: 'universe_names', characterId: 1, ids: [30000142] });
  void names?.status; void corp?.body; void pub?.status;
  // @ts-expect-error a lookup kind comes from the closed list
  await api.esi?.lookup({ kind: 'characters_anything', characterId: 1, ids: [1] });
  // @ts-expect-error a query value is a number, boolean or string, never an array
  await api.esi?.get({ characterId: 1, path: '/x', query: { page: [1] } });
  // @ts-expect-error a query value is never an object
  await api.esi?.get({ characterId: 1, path: '/x', query: { page: { n: 1 } } });
  // API 1.34.0: a string value types (the host accepts it only where the broker declares that key a string)
  await api.esi?.get({ characterId: 1, path: '/characters/1/search', query: { search: 'Jita', categories: 'structure' } });
  const set: true | undefined = await api.esi?.setWaypoint({ characterId: 1, destinationId: 30000142, clearOtherWaypoints: true });
  const many = await api.esi?.setWaypoints({ characterIds: [1, 2], destinationIds: [30000142], clearOtherWaypoints: true });
  const first = many?.[0];
  if (first && !first.ok) { const why: 'not_permitted' | 'rate_limited' | 'unavailable' | 'failed' = first.code; const n: number = first.sent; void why; void n; }
  void set;
  await api.storage.set({ key: 'k', value: { a: 1 } });
  api.commands.onCommand(c => void c.id);
  const echoed: unknown = await api.services?.call({ interface: 'test.echo', method: 'echo', params: { text: 'hi' } });
  api.services?.handle('test.echo', 'echo', (p, consumer) => ({ text: String((p as { text?: unknown }).text), from: consumer }));
  api.services?.handle('test.echo', 'who', (_p, _c, ctx) => ctx.characterIds.map(n => n + (ctx.builtIn ? 1 : 0) + (ctx.firstParty ? 2 : 0)));
  api.services?.handle('test.echo', 'old', (p, consumer) => [p, consumer]);   // a handler that ignores ctx still type-checks
  void echoed;
  // @ts-expect-error esi is optional: it exists only when granted
  await getEveCyno().esi.get({ characterId: 1, path: '/x' });
  // @ts-expect-error characters is optional: it exists only when granted
  await getEveCyno().characters.list();
  // @ts-expect-error characters is optional: groups exists only when granted
  await getEveCyno().characters.groups();
  // @ts-expect-error logs is optional: it exists only when granted
  await getEveCyno().logs.subscribe({ kind: 'gamelogs' });
  const sub = await api.clipboard?.subscribe();
  void sub?.enabled;
  api.clipboard?.onChanged(e => void e.text.length);
  // @ts-expect-error a clipboard change carries the text only
  api.clipboard?.onChanged(e => void e.source);
  // @ts-expect-error clipboard is optional: it exists only when granted
  await getEveCyno().clipboard.subscribe();
  const wins = await api.windows?.list();
  void wins?.[0]?.bounds.width; void wins?.[0]?.character; void wins?.[0]?.key;
  api.windows?.onActiveChanged(e => void (e.id ?? 0));
  await api.windows?.minimize({ ids: [1, 2] });
  // @ts-expect-error windows is optional: it exists only when granted
  await getEveCyno().windows.list();
  // API 1.29.0: the class of an `other` window, the user's extra classes, whether moves work here, and the move itself with one result per item
  const cls: string | undefined = wins?.[0]?.windowClass; void cls;
  const extra: string[] | undefined = await api.windows?.extraClasses(); void extra;
  const support: WindowMoveSupport | undefined = await api.windows?.moveSupport();
  if (support && !support.supported) { const why: 'wayland' | 'platform' = support.why; void why; }
  // @ts-expect-error a supported answer has no reason
  if (support?.supported) void support.why;
  const item: WindowBoundsItem = { id: 1, bounds: { x: 0, y: 0, width: 800, height: 600 } };
  const moved: WindowBoundsResult[] | undefined = await api.windows?.setBounds({ items: [item] });
  for (const r of moved ?? []) {
    if (r.ok) { const at: Rect = r.bounds; void at; } else { const why: 'minimized' | 'maximized' | 'refused' | 'gone' | 'off_display' = r.reason; void why; }
    // @ts-expect-error a refused item has a reason and no bounds
    if (!r.ok) void r.bounds;
  }
  // @ts-expect-error setBounds takes items, not one id and its bounds
  await api.windows?.setBounds({ id: 1, bounds: item.bounds });
  const notMoved = moved?.find((x): x is Extract<WindowBoundsResult, { ok: false }> => !x.ok);
  // @ts-expect-error an item's reason is one of the five, never a free string
  void (notMoved?.reason === 'busy');
  // @ts-expect-error windowClass is a field of a window, not of a display
  void (await api.windows?.displays())?.[0]?.windowClass;
  const ov = await api.overlays?.create({ type: 'thumb', key: 'a', bounds: { x: 0, y: 0, width: 384, height: 216 }, clickThrough: true, above: 1 });
  void ov?.bounds.width; void ov?.key; void ov?.visible;
  await api.overlays?.setBounds({ items: [{ id: 1, bounds: { x: 1, y: 2, width: 3, height: 4 } }] });
  await api.overlays?.update({ id: 1, visible: false });
  const me = await api.overlays?.self();
  void me?.id;
  api.overlays?.onClosed(e => void (e.reason === 'crashed' && e.id));
  api.overlays?.onMoved(e => void e.bounds.x);
  // @ts-expect-error overlays is optional: it exists only when granted
  await getEveCyno().overlays.list();
  api.thumbnails?.onState(e => void (e.state === 'live' && e.clamped && e.clamped.width + e.clamped.height + e.slotId));
  // @ts-expect-error a thumbnail state never carries the window's client size
  api.thumbnails?.onState(e => void e.cw);
  const note = await api.notifications?.show({ title: 'Hi', body: 'There', severity: 'attention' });
  void note?.id.length;
  api.notifications?.onOpened(e => void e.id.length);
  // @ts-expect-error a plugin defines no buttons
  await api.notifications?.show({ title: 'Hi', actions: [] });
  // @ts-expect-error severity is the tile's three values
  await api.notifications?.show({ title: 'Hi', severity: 'info' });
  // @ts-expect-error notifications is optional: it exists only when granted
  await getEveCyno().notifications.show({ title: 'Hi' });
  const th = await getEveCyno().theme.get(); // theme is always present
  void th.id.length; void th.name; void th.radius.toFixed(0); void th.fonts.mono.length;
  void (th.scheme === 'light'); void (th.density === 'compact');
  void th.colors.window; void th.colors.background; void th.colors.surface; void th.colors.raised; void th.colors.line;
  void th.colors.text; void th.colors.textMuted; void th.colors.textDim; void th.colors.ok; void th.colors.warn; void th.colors.bad; void th.colors.own;
  // API 1.28.0: the resolved motion level, always one of the three
  const motion: 'full' | 'reduced' | 'off' = th.motion; void motion;
  // @ts-expect-error motion is one of full, reduced or off, never a boolean or a free string
  void (th.motion === 'fast');
  // @ts-expect-error plugins never draw with the host accent: there is no accent colour
  void th.colors.accent;
  // @ts-expect-error scheme is dark or light
  void (th.scheme === 'auto');
  getEveCyno().theme.onChanged(t => void t.colors.text.length);
  // @ts-expect-error the theme is read-only: a plugin cannot set it
  await getEveCyno().theme.set({ id: 'cyno' });
  await getEveCyno().storage.keys(); // storage is always present
  // @ts-expect-error services is optional: it exists only when granted
  await getEveCyno().services.call({ interface: 'a.b', method: 'm' });
  const hk = await api.hotkeys?.register({ bindings: [{ id: 'cycle', chord: 'Control+Alt+Shift+F9' }] });
  void hk?.[0]?.ok; void hk?.[0]?.reason; void hk?.[0]?.path; void hk?.[0]?.assigned;
  // API 1.29.0: a binding may fire on release; the result says when it fires on this host
  const released = await api.hotkeys?.register({ bindings: [{ id: 'cycle', chord: 'Control+F9', trigger: 'release' }, { id: 'next', chord: 'Control+F10', trigger: 'press' }] });
  const fires: 'press' | 'release' | undefined = released?.[0]?.trigger; void fires;
  // @ts-expect-error a trigger is press or release, never another key event
  await api.hotkeys?.register({ bindings: [{ id: 'cycle', chord: 'Control+F9', trigger: 'up' }] });
  // @ts-expect-error trigger is a field of a binding and a result, not of the onPressed event
  api.hotkeys?.onPressed(e => void e.trigger);
  api.hotkeys?.onPressed(e => void e.id);
  await api.hotkeys?.clear(); await api.hotkeys?.list();
  // @ts-expect-error hotkeys is optional: it exists only when granted
  await getEveCyno().hotkeys.list();
  const saved: boolean | undefined = await api.files?.saveText({ suggestedName: 'a.json', text: '{}' });
  const opened: string | null | undefined = await api.files?.openText({ extensions: ['json', 'txt'] });
  void saved; void opened;
  // @ts-expect-error files is optional: it exists only when granted
  await getEveCyno().files.openText();
  // @ts-expect-error no path in the result
  void (await api.files!.openText())!.path;
  await api.gamelog?.subscribe({ families: ['mining'], replay: 'session' });
  // @ts-expect-error gamelog is optional: it exists only when granted
  await getEveCyno().gamelog.characters();
  // @ts-expect-error unknown family
  await api.gamelog?.subscribe({ families: ['chat'] });
  api.gamelog?.onEvents(b => {
    void b.dropped; void b.replayEnd; void b.events[0]?.kind; void b.events[0]?.entityRef; void b.events[0]?.replay;
    // @ts-expect-error no raw text
    void b.events[0]?.text;
  });
  const dp = await api.data?.getPack({ id: 'sde.universe' });
  const db: Uint8Array | undefined = dp?.bytes;
  const dv: string | undefined = (await api.data?.packVersion({ id: 'sde.universe' }))?.version;
  void db; void dv;
  api.data?.onPackChanged(e => { const s: string = e.version; void s; });
  // @ts-expect-error data is optional: it exists only for a built-in plugin the host allows
  await getEveCyno().data.getPack({ id: 'sde.universe' });
  await api.data?.getPack({ id: 'sde.types' });
  // @ts-expect-error unknown pack
  await api.data!.getPack({ id: 'sde.other' });
  // ---- API 1.27.0: the market.hubs pack and data.refreshPack ----
  await api.data?.getPack({ id: 'market.hubs' });
  const hubVersion: string | undefined = (await api.data?.packVersion({ id: 'market.hubs' }))?.version;
  void hubVersion;
  const rp: RefreshPackResult | undefined = await api.data?.refreshPack({ id: 'market.hubs' });
  if (rp?.ok) { const v: string = rp.version; void v; }
  if (rp && !rp.ok && rp.reason === 'fresh') { const at: number = rp.nextAt; void at; }
  if (rp && !rp.ok && rp.reason === 'retry_later') { const at: number = rp.retryAt; void at; }
  if (rp && !rp.ok && rp.reason === 'unavailable') { const at: number = rp.retryAt; void at; }
  if (rp && !rp.ok) {
    const why: 'fresh' | 'retry_later' | 'unavailable' = rp.reason; void why;
    // @ts-expect-error a refusal carries no version
    void rp.version;
  }
  // @ts-expect-error refreshPack takes a pack id object, not a string
  await api.data!.refreshPack('market.hubs');
  // @ts-expect-error unknown pack
  await api.data!.refreshPack({ id: 'sde.other' });
  // @ts-expect-error refreshPack takes the downloaded packs only (a shipped pack is never refreshed)
  await api.data!.refreshPack({ id: 'sde.universe' });
  // The retry time of a failed download: on the held copy's info and pack, and on the rejection while no copy is held.
  const infoRetry: number | undefined = (await api.data?.packVersion({ id: 'market.hubs' }))?.retryAt;
  const packRetry: number | undefined = (await api.data?.getPack({ id: 'market.hubs' }))?.retryAt;
  void infoRetry; void packRetry;
  try { await api.data?.getPack({ id: 'market.hubs' }); } catch (e) { const he = e as HostError; const at: number | undefined = he.retryAt; void at; }
  // ---- API 1.37.0: the market.depth pack, its file and the two version constants ----
  const depth = await api.data?.getPack({ id: 'market.depth' });
  await api.data?.packVersion({ id: 'market.depth' });
  const dr: RefreshPackResult | undefined = await api.data?.refreshPack({ id: 'market.depth' });
  void dr;
  const book = JSON.parse(new TextDecoder().decode(depth?.bytes)) as MarketDepthFile;
  const hub: MarketDepthHub | undefined = book.hubs[0];
  const cols: number[][] = hub ? [hub.skip, hub.types.id, hub.types.n, hub.types.buy, hub.types.buyQty, hub.steps.price, hub.steps.qty] : [];
  const times: (string | undefined)[] = [book.builtAt, book.nextBuildAt, hub?.asOf];
  const depthSince: '1.37.0' = MARKET_DEPTH_API, shareSince: '1.37.0' = MARKET_ORDER_SHARE_API;
  void cols; void times; void depthSince; void shareSince;
  // @ts-expect-error a hub of no trade hub
  const noHub: MarketDepthHub['key'] = 'perimeter'; void noHub;
  const gc = await api.gamelog?.characters();
  void gc?.[0]?.parsedShare; void gc?.[0]?.eventLines; void gc?.[0]?.lastLineAt;
  void caps.features.ai; void caps.features.dataapi; void caps.features.chat;
  const cp: string[] | undefined = await api.chat?.channels();
  const cs = await api.chat?.state();
  void cp; void cs?.[0]?.following; void cs?.[0]?.lastLineAt;
  await api.chat?.subscribe();
  await api.chat?.pickChannels();
  api.chat?.onChannelsChanged(names => { const n: string[] = names; void n; });
  api.chat?.onLines(b => {
    void b.dropped; void b.lines[0]?.channel; void b.lines[0]?.at; void b.lines[0]?.speaker; void b.lines[0]?.text;
    // @ts-expect-error a line never says which character heard it
    void b.lines[0]?.character;
  });
  // @ts-expect-error chat is optional: it exists only when granted
  await getEveCyno().chat.channels();
  void caps.features.db;
  const dq = await api.db?.query({ sql: 'select 1 as a', params: [1, 'x', null, new Uint8Array(2)], limit: 10, keyset: ['a'] });
  void dq?.columns; void dq?.rows[0]?.[0]; void dq?.more; void dq?.cursor;
  const dm = await api.db?.migrate({ version: 1, statements: ['create table t(a)', { sql: 'create index i on t(a)' }], owned: [{ table: 't', column: 'a' }] });
  void dm?.ran; void dm?.from; void dm?.to;
  const dw = await api.db?.write({ statements: [{ sql: 'insert into t values (:a)', params: { a: 1 } }] });
  void dw?.changes[0]; void dw?.lastInsertRowid;
  const du = await api.db?.usage();
  void du?.bytes; void du?.quotaBytes; void du?.fileBytes; void du?.quarantinedAt;
  const dbk: boolean | undefined = await api.db?.backup();
  const drs: boolean | undefined = await api.db?.restore();
  void dbk; void drs;
  // @ts-expect-error backup takes no parameters
  await api.db?.backup({ path: 'x' });
  // @ts-expect-error a boolean is not a database value
  await api.db?.write({ statements: [{ sql: 'select ?', params: [true] }] });
  // @ts-expect-error db is optional: it exists only when granted (built-in plugins)
  await getEveCyno().db.usage();
  const streaming: boolean | undefined = await api.files?.beginSave({ suggestedName: 'big.json', extensions: ['json'] });
  if (streaming) { await api.files?.writeChunk({ data: new Uint8Array(4) }); await api.files?.endSave(); }
  await api.files?.abortSave();
  // @ts-expect-error a chunk is bytes, not text
  await api.files?.writeChunk({ data: 'abc' });
  // @ts-expect-error a stream needs a suggested name
  await api.files?.beginSave({});
  // @ts-expect-error a plugin cannot set its picks
  await api.chat?.setChannels(['x']);
  await api.ai?.chat({ id: 'a1', messages: [{ role: 'user', content: 'hi' }] });
  api.ai?.onEvent(e => { if (e.type === 'tool_call') void e.arguments; });
  // @ts-expect-error no base URL
  void (await api.ai!.providers())[0].baseUrl;
  // @ts-expect-error ai is optional: it exists only when granted
  await getEveCyno().ai.chat({ id: 'a2', messages: [] });
  // ---- API 1.23.0: gesture grants (three optional fields) ----
  await api.services?.call({ interface: 'a.b', method: 'm', gesture: 'grant' });
  await api.services?.call({ interface: 'a.b', method: 'm', gesture: 'revoke' });
  // @ts-expect-error a gesture is 'grant' or 'revoke'
  await api.services?.call({ interface: 'a.b', method: 'm', gesture: 'spend' });
  api.services?.handle('a.b', 'm', (_p, _c, ctx) => { const g: string | undefined = ctx.gesture; void g; });
  await api.ai?.chat({ id: 'a3', messages: [], gesture: 'ug_x' });
  // @ts-expect-error a request gesture is a string
  await api.ai?.chat({ id: 'a4', messages: [], gesture: 1 });
  const r = await api.dataapi?.call({ tool: 't', arguments: {} });
  if (r && !r.ok) r.reason satisfies DataApiReason;
  // ---- API 1.25.0: dataapi.dataset ----
  const dsNames: DatasetName[] = ['intel-gates-now', 'intel-systems-hour', 'intel-gates-profile'];
  const ds: DatasetResult | undefined = await api.dataapi?.dataset({ name: dsNames[0]! });
  if (ds?.ok) { const n: DatasetName = ds.name; const at: number = ds.fetchedAt; const st: boolean = ds.stale; const d: unknown = ds.data; void n; void at; void st; void d; }
  if (ds && !ds.ok) { const why: 'not_published' | 'unavailable' = ds.reason; const m: string = ds.message; void why; void m; }
  // ---- API 1.26.0: the `tool` event of a provider that runs the EVE tools itself ----
  api.ai?.onEvent(e => { if (e.type === 'tool') { const n: string = e.name; const id: string = e.id; void n; void id; } });
  api.ai?.onEvent(e => {
    if (e.type !== 'tool') return;
    // @ts-expect-error a tool event carries no arguments
    void e.arguments;
    // @ts-expect-error a tool event carries no call id: nothing to answer
    void e.callId;
  });
  // @ts-expect-error an unknown dataset name
  await api.dataapi?.dataset({ name: 'intel-gates' });
  // @ts-expect-error dataset takes a name object, not a string
  await api.dataapi?.dataset('intel-gates-now');
  // @ts-expect-error no other params
  await api.dataapi?.dataset({ name: 'intel-gates-now', key: 'k' });
  // @ts-expect-error role
  const sys: AiMessage = { role: 'system', content: '' };
  void sys;
}

// API 1.14.0 `fit`, 1.15.0 hash fields, 1.16.0 skills with levels and implants, the solver and the jobs: every method compiles with valid params and returns the declared types.
export async function fitSurface(): Promise<void> {
  const fits = getEveCyno().fit;
  const fcaps: Capabilities = await getEveCyno().host.capabilities();
  const fitFeature: boolean = fcaps.features.fit;
  void fitFeature;
  const hull: EngineFit = {
    hullTypeId: 587,
    modules: [{ group: 'high', index: 0, typeId: 1, chargeTypeId: 2, state: 'online' }, { group: 'rig', index: null, typeId: 3, state: 'offline', mutated: false }],
    drones: [{ typeId: 4, quantity: 5, active: 2 }], cargo: [{ typeId: 6, quantity: 7 }], implants: [8],
  };
  const allV: SkillInput = { kind: 'allV' };
  const info = await fits?.info();
  const meta: FitEngineMeta | undefined = info?.engine;
  const state: 'ready' | 'starting' | undefined = info?.state;
  void meta; void state; void info?.version; void info?.sdeVersion; void info?.hashVersion;
  const parsed: { fits: FitParsed[]; engine: FitEngineMeta } | undefined = await fits?.parse({ text: '[Rifter, x]' });
  void parsed?.fits[0]?.unresolved[0]?.line; void parsed?.fits[0]?.fit.hullTypeId;
  const rendered: { text: string; engine: FitEngineMeta } | undefined = await fits?.render({ fit: hull, name: 'x', format: 'eft' });
  const hashed: { hash: string; hashVersion: number; designKey: string; engine: FitEngineMeta } | undefined = await fits?.hash({ fit: hull });
  // API 1.15.0: parse gives each fit its header line and (hull resolved) hash fields; hash and fromEsi carry the design key.
  const firstFit: FitParsed | undefined = parsed?.fits[0];
  const headerLine: number | undefined = firstFit?.line;
  const parsedHash: string | undefined = firstFit?.hash;
  const parsedVersion: number | undefined = firstFit?.hashVersion;
  const parsedKey: string | undefined = firstFit?.designKey;
  // @ts-expect-error the hash fields of a parsed fit are optional (left out when the hull did not resolve)
  const mustHash: string = firstFit?.hash ?? undefined;
  void mustHash;
  void headerLine; void parsedHash; void parsedVersion; void parsedKey; void hashed?.designKey;
  const found: { items: FitItemRow[]; cursor?: string; engine: FitEngineMeta } | undefined = await fits?.searchItems({ query: 'rifter', category: 'ship', slot: 'high', metaGroups: [1], fitsHull: 587, limit: 20, cursor: 'c' });
  const itemInfo: { items: FitItemInfo[]; unknown: number[]; engine: FitEngineMeta } | undefined = await fits?.itemInfo({ typeIds: [587] });
  const evaluated: FitEvaluation | undefined = await fits?.evaluate({ fit: hull, skills: allV, options: { defaultAmmo: true } });
  void evaluated?.stats.dps.total; void evaluated?.stats.tank.shield.resists.em; void evaluated?.resources.slots.high.used; void evaluated?.flags.estimated[0]?.block;
  const validated: { resources: FitResources; violations: FitViolation[]; engine: FitEngineMeta } | undefined = await fits?.validate({ fit: hull, skills: allV });
  const code: FitViolation['code'] | undefined = validated?.violations[0]?.code;
  const converted = await fits?.fromEsi({ fitting: { name: 'n', description: 'd', ship_type_id: 587, items: [{ type_id: 1, flag: 'HiSlot0', quantity: 1 }] } });
  const esi: { body: FitEsiBody; dropped: Array<{ typeId: number; reason: 'noSlotFlag' | 'implant' | 'tooMany' }>; truncated: { name: boolean; description: boolean }; engine: FitEngineMeta } | undefined =
    await fits?.toEsi({ fit: hull, name: 'n', description: 'd' });
  void rendered?.text; void hashed?.hash; void found?.items[0]?.slot; void itemInfo?.items[0]?.hardpoint; void code; void converted?.unmapped[0]?.flag;
  const convertedKey: string | undefined = converted?.designKey;
  const convertedHash: { hash: string; hashVersion: number } | undefined = converted;   // 1.15.0: the hashes of the returned fit
  void convertedKey; void convertedHash; void esi?.body.ship_type_id;
  const stats: FitStats | undefined = evaluated?.stats;
  void stats?.range[0]?.optimal;
  const blocks: FitStatBlock = 'dps';
  void blocks;
  // @ts-expect-error damagePattern is an option, not a field of the params
  await fits?.evaluate({ fit: hull, skills: allV, damagePattern: 'em' });
  // @ts-expect-error a damage pattern comes from the closed list
  await fits?.evaluate({ fit: hull, skills: allV, options: { damagePattern: { em: 1 } } });
  // @ts-expect-error a violation code comes from the closed list
  const bad: FitViolation['code'] = 'resistance';
  void bad;
  // @ts-expect-error a search needs a limit
  await fits?.searchItems({ query: 'x' });
  // @ts-expect-error fit is optional: it exists only when granted
  await getEveCyno().fit.info();

  // ---- API 1.16.0 ----
  const level: SkillLevel = 5;
  const pilot: SkillInput = { kind: 'levels', levels: [[3300, level], [3301, 0]], implants: [10228] };
  const flat: SkillInput = { kind: 'allZero', implants: [] };
  void flat;
  // @ts-expect-error a level is 0 to 5
  const six: SkillLevel = 6;
  void six;
  // @ts-expect-error `levels` is required for kind levels
  const noLevels: SkillInput = { kind: 'levels' };
  void noLevels;
  const pattern: FitDamagePatternId = 'em';
  const levelled: FitEvaluation | undefined = await fits?.evaluate({ fit: hull, skills: pilot, options: { defaultAmmo: false, damagePattern: pattern } });
  const ignored: number | undefined = levelled?.skillsIgnored;
  const repair = levelled?.stats.tank.repair;
  const sustainedArmor: number | undefined = repair?.sustained.armor;
  const remoteCap: number | undefined = repair?.remote.capacitor;
  const peakShield: number | undefined = repair?.shield;
  void ignored; void sustainedArmor; void remoteCap; void peakShield;
  const checked = await fits?.validate({ fit: hull, skills: pilot, options: { train: true } });
  const trainLine: { skillTypeId: number; level: SkillLevel; gain: number } | undefined = checked?.violations[0]?.train?.[0];
  const checkedIgnored: number | undefined = checked?.skillsIgnored;
  void trainLine; void checkedIgnored;
  const timing = await fits?.info();
  const evalMs: number | undefined = timing?.evalMs;
  const workers: number | undefined = timing?.workers;
  const perSolve: { refit: number; downgrade: number; convert: number } | undefined = timing?.evaluationsPerSolve;
  const maxJobMs: number | undefined = timing?.maxJobMs;
  void evalMs; void workers; void perSolve; void maxJobMs;
  const req: { items: FitSkillReq[]; unknown: number[]; engine: FitEngineMeta } | undefined = await fits?.requiredSkills({ typeIds: [587, 2929] });
  const direct: Array<[skillTypeId: number, level: SkillLevel]> | undefined = req?.items[0]?.direct;
  const closure: Array<[skillTypeId: number, level: SkillLevel]> | undefined = req?.items[0]?.all;
  void direct; void closure;
  const can: { items: FitCanUse[]; unknown: number[]; skillsIgnored: number; engine: FitEngineMeta } | undefined = await fits?.canUse({ skills: pilot, typeIds: [2929] });
  const missing: { typeId: number; needs: SkillLevel; has: SkillLevel } | undefined = can?.items[0]?.missing[0];
  void missing;
  const policy: FitSolvePolicy = { gates: [{ stat: 'dps', atLeast: 90 }, { stat: 'ehp', atLeast: 90 }], baseline: 'flown', allowT2toT1: true, allowRigChanges: false, from: 'request' };
  const solved: FitSolveResult | undefined = await fits?.solve({ kind: 'convert', fit: hull, skills: pilot, policy, target: { hullTypeId: 588 }, options: { prices: [[1, 100]] } });
  const status: 'ok' | 'ok_with_downgrades' | 'no_candidate' | 'uncertain' | undefined = solved?.status;
  const change: FitSolveChange | undefined = solved?.changes[0];
  const chargeFrom: number | null | undefined = change?.chargeFrom;
  const bindingCode: FitViolation['code'] | 'gate' | 'capacitor' | 'subsystems' | undefined = solved?.binding?.code;
  const binding = solved?.binding;
  const unit: 'tf' | 'MW' | 'points' | 'Mbit/s' | 'm3' | undefined = binding?.unit;
  const train: Array<{ skillTypeId: number; level: SkillLevel; lifts: 'binding' | 'gate' }> | undefined = solved?.train;
  const closest = solved?.closest?.[0]?.result.dps;
  const baselineUsed: 'flown' | 'designed' | undefined = solved?.baseline.used;
  void status; void chargeFrom; void bindingCode; void unit; void train; void closest; void baselineUsed; void solved?.skillsIgnored; void solved?.evaluations; void solved?.capped; void solved?.engine.sdeVersion;
  // @ts-expect-error kind is one of refit, downgrade, convert
  await fits?.solve({ kind: 'repair', fit: hull, skills: pilot, policy });
  const spec: FitJobSpec = { kind: 'convert', fits: [{ ref: 'a', fit: hull }], hulls: [587, 588], skills: pilot, policy };
  // @ts-expect-error a job converts only
  const refitJob: FitJobSpec = { kind: 'refit', fits: [], hulls: [], skills: pilot, policy };
  void refitJob;
  const started: { jobId: string; pairs: number; estimateMs: number; engine: FitEngineMeta } | undefined = await fits?.jobStart({ spec });
  const jobId = started?.jobId ?? '';
  const st: FitJobStatus | undefined = await fits?.jobStatus({ jobId });
  const jobState: FitJobState | undefined = st?.state;
  const ended: number | undefined = st?.endedAt;
  const expires: number | undefined = st?.expiresAt;
  const counts: number | undefined = st?.counts.ok_with_downgrades;
  const unread: number | undefined = st?.unread;
  void jobState; void ended; void expires; void counts; void unread; void st?.total; void st?.done; void st?.estimateMs;
  const lostOrExpired: FitJobState = 'lost';
  const gone: FitJobState = 'expired';
  void lostOrExpired; void gone;
  const page: { results: FitJobResult[]; cursor: string; engine: FitEngineMeta } | undefined = await fits?.jobPage({ jobId, limit: 50 });
  const next = await fits?.jobPage({ jobId, cursor: page?.cursor, limit: 0 });
  const first: FitJobResult | undefined = next?.results[0];
  void first?.ref; void first?.hullTypeId; void first?.solve.status; void first?.solve.fit?.hullTypeId; void first?.solve.policy.from;
  // @ts-expect-error a job result carries no engine meta and no closest list
  void first?.solve.closest;
  const cancelled: FitJobStatus | undefined = await fits?.jobCancel({ jobId });
  void cancelled;
  // @ts-expect-error jobsHeld and jobDrop are the host's own calls, not plugin methods
  void fits?.jobsHeld;
  // @ts-expect-error jobDrop is not a plugin method either
  void fits?.jobDrop;
  // @ts-expect-error a page needs a limit
  await fits?.jobPage({ jobId });
  const codes: ErrorCode[] = ['not_found', 'rate_limited', 'too_large'];
  void codes;

  // ---- API 1.17.0: optional permissions (`permissions`) and characters.open ----
  const pcaps: Capabilities = await api.host.capabilities();
  const permFeature: boolean = pcaps.features.permissions;
  void permFeature;
  const mine: { granted: OptionalSet; declined: OptionalSet } | undefined = await api.permissions?.get();
  const grantedOrigins: string[] | undefined = mine?.granted.network;
  const declinedScopes: string[] | undefined = mine?.declined.esi;
  const clip: ['read'] | undefined = mine?.granted.clipboard;
  const toasts: boolean | undefined = mine?.declined.notifications;
  void grantedOrigins; void declinedScopes; void clip; void toasts;
  const ask: OptionalSet = { network: ['https://images.evetech.net'], esi: ['esi-skills.read_skills.v1'], clipboard: ['read'], notifications: true };
  const answered: 'granted' | 'declined' | undefined = await api.permissions?.request(ask);
  void answered;
  // @ts-expect-error a request answers granted or declined, never kept
  const kept: 'kept' | undefined = await api.permissions?.request({ network: ['https://images.evetech.net'] });
  void kept;
  // @ts-expect-error only the four optional kinds can be asked for
  await api.permissions?.request({ windows: true });
  // @ts-expect-error clipboard read is the only clipboard item
  await api.permissions?.request({ clipboard: ['write'] });
  // @ts-expect-error permissions is optional: it exists only when the manifest has permissions.optional
  await getEveCyno().permissions.get();
  const opened: true | undefined = await api.characters?.open();
  const focused: true | undefined = await api.characters?.open({ characterId: 90000001 });
  const reauth: true | undefined = await api.characters?.open({ characterId: 90000001, reauth: true });
  void opened; void focused; void reauth;
  // @ts-expect-error characterId is a number
  await api.characters?.open({ characterId: '90000001' });
  // @ts-expect-error open takes characterId and reauth only
  await api.characters?.open({ focus: 90000001 });

  // ---- API 1.18.0: `base` of the levels SkillInput ----
  const everyV: SkillInput = { kind: 'levels', levels: [[3300, 3]], base: 'allV' };
  const everyZero: SkillInput = { kind: 'levels', levels: [], base: 'allZero', implants: [10228] };
  void everyV; void everyZero;
  // @ts-expect-error base is allV or allZero
  const badBase: SkillInput = { kind: 'levels', levels: [], base: 'levels' };
  void badBase;
  // @ts-expect-error base belongs to kind levels alone
  const badKind: SkillInput = { kind: 'allV', base: 'allV' };
  void badKind;

  // ---- API 1.19.0: the drones' volley apart from the weapons' ----
  const fitStats119 = {} as FitStats;
  const weaponVolley: number = fitStats119.volley;
  const droneVolley: number = fitStats119.drones.volley;
  void weaponVolley; void droneVolley;

  // ---- API 1.20.0: implant slots and sets ----
  const fits120 = api.fit;
  const implants: { items: FitItemRow[]; cursor?: string; engine: FitEngineMeta } | undefined = await fits120?.searchItems({ category: 'implant', implantSlot: 4, limit: 50 });
  const rowSlot: number | undefined = implants?.items[0]?.implantSlot;
  const infoSlot: number | null | undefined = (await fits120?.itemInfo({ typeIds: [10228] }))?.items[0]?.implantSlot;
  const sets: { sets: FitImplantSet[]; engine: FitEngineMeta } | undefined = await fits120?.implantSets();
  const firstSet: FitImplantSet | undefined = sets?.sets[0];
  const grade: 'high' | 'mid' | 'low' | null | undefined = firstSet?.grade;
  const member: FitImplantSetMember | undefined = firstSet?.members[0];
  void rowSlot; void infoSlot; void grade; void member?.modelled; void firstSet?.slots; void firstSet?.id; void firstSet?.family; void firstSet?.name; void member?.typeId; void member?.slot;
  await fits120?.searchItems({ subsystemSlot: 'core', fitsHull: 29984, limit: 10 });
  // @ts-expect-error subsystemSlot is one of four names
  await fits120?.searchItems({ subsystemSlot: 'high', limit: 1 });
  // @ts-expect-error implantSlot is a number, not a string
  await fits120?.searchItems({ implantSlot: '4', limit: 1 });
  // @ts-expect-error implantSets takes no parameters
  await fits120?.implantSets({ slot: 1 });
  // @ts-expect-error a grade is high, mid, low or null
  const badGrade: FitImplantSet['grade'] = 'medium';
  void badGrade;
  // ---- API 1.21.0: implant bonuses ----
  const fits121 = api.fit;
  const bonuses = await fits121?.implantBonuses({ implants: [10228, 10229] });
  const bItem: FitImplantBonusItem | undefined = bonuses?.items[0];
  const bRow: FitImplantBonus | undefined = bItem?.bonuses[0];
  const bTotal: FitImplantTotal | undefined = bonuses?.totals[0];
  const bSet: FitImplantSetFactor | undefined = bonuses?.sets[0];
  const combine: 'sum' | 'percent' | 'product' | undefined = bTotal?.combine;
  const bSlot: number | null | undefined = bItem?.slot;
  const bUnit: number | null | undefined = bRow?.unitId;
  const unknownIds: number[] | undefined = bonuses?.unknown;
  const ignoredIds: number[] | undefined = bonuses?.ignored;
  const bEngine: FitEngineMeta | undefined = bonuses?.engine;
  void combine; void bSlot; void bUnit; void unknownIds; void ignoredIds; void bEngine; void bSet?.factor; void bSet?.setKey; void bSet?.family; void bSet?.typeIds;
  void bTotal?.targets[0]?.kind; void bTotal?.targets[0]?.name; void bRow?.setKey; void bRow?.base; void bRow?.value; void bTotal?.value; void bItem?.modelled;
  // @ts-expect-error implants is a list of type ids
  await fits121?.implantBonuses({ implants: '10228' });
  // @ts-expect-error implants is required
  await fits121?.implantBonuses({});
  // @ts-expect-error a combine is sum, percent or product
  const badCombine: FitImplantTotal['combine'] = 'max';
  void badCombine;
  // ---- API 1.22.0: the plugin's own window ----
  api.window.onClosed(() => { /* end what lasts only while the window is open */ });
  const windowFeature: boolean = (await api.host.capabilities()).features.window;
  void windowFeature;
  // @ts-expect-error onClosed needs a handler
  api.window.onClosed();
  // @ts-expect-error the namespace has onClosed only
  void api.window.onShown;
  // ---- API 1.24.0: ai.limits ----
  const aiLimits: AiLimits = await api.ai!.limits();
  // API 1.26.0: a whole number from 1 to 30 (6, 12 or 16 in 1.24.0 and 1.25.0)
  const turnsPerAsk: number = aiLimits.turnsPerAsk;
  void turnsPerAsk;
  const typedTurns: AiLimits = { turnsPerAsk: 7 };
  void typedTurns;
  // @ts-expect-error turnsPerAsk is a number, not a string
  const badTurns: AiLimits = { turnsPerAsk: '8' };
  void badTurns;
  // @ts-expect-error limits takes no argument
  await api.ai!.limits({});
  // ---- API 1.24.0: esi.saveFitting, esi.deleteFitting ----
  const body: FitEsiBody = { name: 'Draft', description: '', ship_type_id: 1, items: [{ type_id: 2, flag: 'HiSlot0', quantity: 1 }] };
  const saveParams: EsiFittingSaveParams = { characterId: 1, fitting: body, replaces: 3 };
  const saved: EsiFittingSaveResult | undefined = await api.esi?.saveFitting(saveParams);
  if (saved?.status === 'saved') { const id: number = saved.fittingId; const old: 'deleted' | 'not_deleted' | 'unknown' | undefined = saved.old; void id; void old; }
  if (saved?.status === 'refused') { const m: string = saved.message; void m; }
  const deleted: EsiFittingDeleteResult | undefined = await api.esi?.deleteFitting({ characterId: 1, fittingId: 3 });
  if (deleted?.status === 'deleted' || deleted?.status === 'cancelled' || deleted?.status === 'needs_reauth' || deleted?.status === 'unknown') void deleted;
  // @ts-expect-error a delete result has no fittingId
  void (deleted?.status === 'deleted' && deleted.fittingId);
  // @ts-expect-error fitting is required
  await api.esi?.saveFitting({ characterId: 1 });
  // @ts-expect-error deleteFitting takes characterId and fittingId only
  await api.esi?.deleteFitting({ characterId: 1, fittingId: 3, name: 'x' });
  // @ts-expect-error a save result is one of the five statuses
  const badSave: EsiFittingSaveResult = { status: 'failed' };
  void badSave;
}
