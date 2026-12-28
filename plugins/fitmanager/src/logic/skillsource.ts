// The skill source: which pilot the numbers are computed for (All skills V, All skills 0, a character, What if), the reading state of
// each character, the rail label, the notices under it and the SkillInput that goes to the engine. Everything here is PAGE MEMORY: the choice, the
// reading states and the snapshots (held by the skills adapter) are never stored, logged or sent anywhere but to the engine in a call.
import type { EngineWait, SkillSnapshot, SkillsAdapter, SkillsRead } from '../adapters/skills.js';
import type { EngineClient, EngineFit, Evaluation, SkillInput, SkillLevel } from '../engine/types.js';
import type { ImplantChoiceService } from './implantchoice.js';
import { t } from './strings.js';

export type SourceChoice = { kind: 'allV' } | { kind: 'allZero' } | { kind: 'character'; characterId: number } | { kind: 'whatIf' };
export interface CharacterRef { id: number; name: string }
/** `idle`: chosen, nothing read. `reading`: a read is running. `ok`: a snapshot is held. `reauth`: sign in again. `notAllowed`: the host gives the plugin no esi access. `error`: the read failed (`retry`: trying again can help). */
export type ReadState = { kind: 'declined' } | { kind: 'idle' } | { kind: 'reading' } | { kind: 'ok' } | { kind: 'reauth' } | { kind: 'notAllowed' } | { kind: 'error'; retry: boolean };
export interface Label { text: string; face: string | null }
export interface NoticeAction { label: string; primary: boolean; run(): void }
/** A line of the rail under the header. `id` names the board frame it comes from. */
export interface Notice {
  id: 'SK-D2' | 'SK-D3' | 'SK-D4' | 'SK-2' | 'SK-3' | 'SK-4' | 'SK-5' | 'SK-6' | 'SK-8' | 'SK-10' | 'SK-12';
  tone: 'own' | 'warn' | 'bad'; role: 'status' | 'alert'; text: string; spin: boolean; action: NoticeAction | null;
}
export interface PickerItems {
  allV: { checked: boolean }; allZero: { checked: boolean }; whatIf: { checked: boolean };
  characters: Array<{ id: number; name: string; face: string; sub: string; checked: boolean; disabled: boolean }>;
  /** `granted`: reading skills is allowed. `declined`: the user turned it off. `refused`: it was asked again and answered no. */
  access: Access;
}
export type Access = 'granted' | 'declined' | 'refused';
/** What if: the base is a character id, or null for All skills V; the overrides are the levels the user changed, and only those. */
export interface WhatIf {
  base(): number | null;
  /** The base's name for the banner and the column head: the character, or All skills V. */
  baseName(): string;
  /** How many skills differ from the base. */
  changed(): number;
  baseLevel(skillTypeId: number): SkillLevel;
  /** The level in the what-if: the override, else the base's. */
  level(skillTypeId: number): SkillLevel;
  /** Sets a skill's level; the base's own level is no override. */
  set(skillTypeId: number, level: SkillLevel): void;
  reset(): void;
}
export interface WhatIfRow { id: number; name: string }
export interface SkillSourceDeps {
  adapter: SkillsAdapter;
  /** The engine's requiredSkills and itemInfo: the rows of the what-if table are the skills the open fit needs. Without it there are no rows. */
  engine?: Pick<EngineClient, 'requiredSkills' | 'itemInfo'>;
  /** The granted characters, in the order of characters.list(). */
  characters(): readonly CharacterRef[];
  formatTime(ms: number): string;
  /** A character was chosen with `select` (the Skills menu): the app keeps its id as the last character. Not called for All skills V, All skills 0 or What if. */
  onPick?(characterId: number): void;
  /** For a sign-in-again notice: opens Settings > Characters to sign the character in again. Without it that notice has no action. */
  reauthorise?(characterId: number): void;
  /**
   * The implant choice (page memory). Without it every pilot keeps today's implants. With it, a choice other than `active` replaces the implants
   * of every pilot flown (`input`, `inputFor`, the what-if) except that a jump clone applies only to its owner's row; the tree's badges (`choiceInput`, `baseInputFor`) never follow it. A change of the choice is a change of the source.
   */
  implants?: ImplantChoiceService;
}
export interface SkillSource {
  /** The Skills choice: the top bar, the picker and the tree follow it. With a Fly as pilot shown (`shown()`), `label`, `input`, `notices` and `evaluable` follow the pilot instead. */
  choice(): SourceChoice;
  /** Chooses a source. A character that is not read yet starts its read at once. */
  select(choice: SourceChoice): void;
  state(characterId: number): ReadState;
  /** The Fly as pilot the rail shows (All skills V, All skills 0 or a character), or null to follow Skills. Page memory only; it never changes `choice()`. */
  setShown(pilot: SourceChoice | null): void;
  shown(): SourceChoice | null;
  /** The label of the Skills choice whatever pilot is shown: the top bar button and the {source} of the Fly as texts. */
  skillsLabel(): Label;
  /** The plain name of the shown Fly as pilot ("Orsa Kell", "All skills 0"), or null. */
  shownLabel(): string | null;
  /** The engine input of a pilot (not What if); null for a character whose skills are not held. No implants while that item is off. */
  inputFor(pilot: SourceChoice): SkillInput | null;
  /** The same input WITHOUT the implant choice (the pilot's own implants): what the tree badges and the Can fly check use. */
  baseInputFor(pilot: SourceChoice): SkillInput | null;
  /** The snapshot held for a character (while reading skills is allowed), for its time and its expert-system skills. */
  snapshot(characterId: number): SkillSnapshot | null;
  /** Reads (or re-reads) a character's skills; resolves when the read has ended. Never rejects. */
  read(characterId: number): Promise<void>;
  /** Drops the snapshot of a character: it reads as not read yet. */
  forget(characterId: number): void;
  /** The optional permission of reading skills (the implants item is separate; page memory: `refused` is forgotten at the page start). */
  access(): Access;
  /** Asks the user to allow it (call inside a click). Granted: the chosen character is read again. Resolves when that is done. Never rejects. */
  allow(): Promise<void>;
  /** Resolves when no read is in flight. */
  settled(): Promise<void>;
  /** The label of the rail: the shown Fly as pilot, else the Skills choice. */
  label(): Label;
  /** The what-if of the chosen source, or null when What if is not chosen. */
  whatIf(): WhatIf | null;
  /** The skills `fit` needs (hull, modules, charges, drones; direct requirements first, each skill once), or null while they load; a change is announced when they arrive. */
  whatIfRows(fit: EngineFit): WhatIfRow[] | null;
  pickerItems(): PickerItems;
  /** The engine input of the Skills choice whatever pilot Fly as shows: the tree's row badges (Does not fit, Cannot fly) follow it. */
  choiceInput(): SkillInput;
  /** The engine input of the current source. A character without a snapshot gives All skills V: the numbers stay at V until the skills are read. */
  input(): SkillInput;
  /** Resolves when the engine is ready; the input is the source's at that time. */
  evaluable(): Promise<{ kind: 'ready'; input: SkillInput } | { kind: 'engineDown' }>;
  ready(): Promise<EngineWait>;
  /** The notices under the rail header. `ev`: the numbers on screen; the implant notice comes only from an `unmodelled` entry about an implant in them. */
  notices(ev?: Evaluation | null): Notice[];
  onChange(fn: () => void): () => void;
  start(): void;
  stop(): void;
}

/** The initials of a name for the face: the first letters of its first two words. */
export function faceOf(name: string): string {
  const words = name.trim().split(/\s+/).filter((w) => w !== '');
  return words.slice(0, 2).map((w) => [...w][0]!.toUpperCase()).join('');
}

export function createSkillSource(deps: SkillSourceDeps): SkillSource {
  const { adapter } = deps;
  let picked: SourceChoice = { kind: 'allV' };
  let fly: SourceChoice | null = null;                         // The Fly as pilot the rail shows; the Skills choice (`picked`) is never touched by it
  const states = new Map<number, ReadState>();
  const reads = new Set<Promise<void>>();
  const listeners = new Set<() => void>();
  const emit = (): void => { for (const f of [...listeners]) f(); };
  let refused = false;                                         // the ask was answered no: this page does not ask in the text again
  let wiBase: number | null = null;                          // What if: the character it started from, null = All skills V
  const overrides = new Map<number, SkillLevel>();
  let rowsKey = ''; let rowsHeld: WhatIfRow[] | null = null;
  const access = (): Access => (adapter.optionalState() === 'granted' ? 'granted' : refused ? 'refused' : 'declined');
  /** The snapshot of a character: none while reading skills is off (a snapshot read before is not used, and not shown). */
  const implantsOff = (): boolean => adapter.implantsState() !== 'granted';
  /** The engine input of a snapshot: no implants while reading implants is off (a snapshot read before is not used for them). */
  const inputOf = (snap: SkillSnapshot): SkillInput => {
    const i = snap.input();
    if (!implantsOff() || i.kind !== 'levels') return i;
    const { implants: _drop, ...rest } = i;
    return rest;
  };
  const snapOf = (id: number): SkillSnapshot | null => (access() === 'granted' ? adapter.get(id) : null);
  /** The input with the implant choice applied (not `active`: that keeps the input as it is). No implants key when the choice gives none. */
  const withChoice = (i: SkillInput, pilot: SourceChoice): SkillInput => {
    const ch = deps.implants;
    if (ch === undefined || ch.current().kind === 'active') return i;
    const ids = ch.implantsFor(pilot, i.implants ?? []);
    const { implants: _drop, ...rest } = i;
    return (ids.length === 0 ? rest : { ...rest, implants: ids }) as SkillInput;
  };
  const find = (id: number): CharacterRef | undefined => deps.characters().find((c) => c.id === id);

  /** A chosen character that left the list is no longer chosen. */
  function choice(): SourceChoice {
    if (picked.kind === 'character' && find(picked.characterId) === undefined) picked = { kind: 'allV' };
    return picked;
  }
  /** What the numbers follow: the Fly as pilot while one is shown (a character that left the list ends it), else the Skills choice. */
  function effective(): SourceChoice {
    if (fly !== null) {
      if (fly.kind !== 'character' || find(fly.characterId) !== undefined) return fly;
      fly = null;
    }
    return choice();
  }
  function stateOf(id: number): ReadState {
    if (access() !== 'granted') return { kind: 'declined' };
    const was = states.get(id);
    if (was !== undefined && was.kind !== 'ok') return was;
    return snapOf(id) !== null ? { kind: 'ok' } : { kind: 'idle' };
  }
  const outcome = (r: SkillsRead): ReadState =>
    r.kind === 'ok' ? { kind: 'ok' } : r.kind === 'declined' ? { kind: 'idle' } : r.kind === 'error' ? { kind: 'error', retry: r.retry } : { kind: r.kind };

  function read(id: number): Promise<void> {
    if (stateOf(id).kind === 'reading') return settled();
    states.set(id, { kind: 'reading' });
    const p: Promise<void> = adapter.read(id).then((r) => { states.set(id, outcome(r)); }, () => { states.set(id, { kind: 'error', retry: true }); }).then(() => {
      reads.delete(p); emit();
    });
    reads.add(p);
    emit();
    return p;
  }
  async function settled(): Promise<void> {
    while (reads.size > 0) await Promise.all([...reads]);
  }

  /** The ask runs inside settled(): a caller that waits for the reads waits for the answer too. */
  function allow(): Promise<void> {
    const p: Promise<void> = ask().then(() => { reads.delete(p); });
    reads.add(p);
    return p;
  }
  async function ask(): Promise<void> {
    let after: 'granted' | 'declined' = 'declined';
    try { after = await adapter.request(); } catch { after = adapter.optionalState(); }
    refused = after === 'declined';
    emit();
    const c = choice();
    if (after === 'granted' && c.kind === 'character') await read(c.characterId);
  }
  const chosen = (): { ref: CharacterRef; state: ReadState } | null => {
    const c = effective();
    if (c.kind !== 'character') return null;
    const ref = find(c.characterId);
    return ref === undefined ? null : { ref, state: stateOf(c.characterId) };
  };

  function labelOf(c: SourceChoice): Label {
    if (c.kind === 'allZero') return { text: t('fm.ed.9.allZero'), face: null };
    if (c.kind === 'whatIf') { const b = wiRef(); return { text: t('fm.ed.9.whatIf', { name: b ? b.name : t('fm.ed.9.allV') }), face: b ? faceOf(b.name) : null }; }
    const ref = c.kind === 'character' ? find(c.characterId) : undefined;
    if (ref !== undefined && stateOf(ref.id).kind === 'reading') return { text: ref.name, face: faceOf(ref.name) };
    if (ref !== undefined && stateOf(ref.id).kind === 'ok') {
      const snap = snapOf(ref.id);
      if (snap !== null) return { text: t('fm.ed.9.char', { name: ref.name, time: deps.formatTime(snap.asOf) }), face: faceOf(ref.name) };
    }
    return { text: t('fm.ed.9.allV'), face: null };
  }
  const label = (): Label => labelOf(effective());

  /** The character a what-if starts from: only one whose snapshot is held (else the base is All skills V). */
  function wiRef(): CharacterRef | null {
    const ref = wiBase === null ? undefined : find(wiBase);
    return ref !== undefined && snapOf(ref.id) !== null ? ref : null;
  }
  const baseLevelOf = (id: number): SkillLevel => { const r = wiRef(); return r === null ? 5 : snapOf(r.id)!.levelOf(id); };
  const isLevels = (i: SkillInput): i is Extract<SkillInput, { kind: 'levels' }> => i.kind === 'levels';
  function whatIfInput(applyChoice = true): SkillInput {
    const i = whatIfBase();
    const ref = wiRef();     // the what-if follows its base character (a jump clone applies to its owner only)
    return applyChoice ? withChoice(i, ref === null ? { kind: 'allV' } : { kind: 'character', characterId: ref.id }) : i;
  }
  function whatIfBase(): SkillInput {
    const ref = wiRef();
    if (ref === null) {
      if (overrides.size === 0) return { kind: 'allV' };
      // All skills V as the base (API 1.18.0 `base`): every skill counts V, the overrides (an override to 0 included) are the listed pairs.
      return { kind: 'levels', levels: [...overrides].sort((a, b) => a[0] - b[0]), base: 'allV' };
    }
    const base = inputOf(snapOf(ref.id)!);
    const map = new Map<number, SkillLevel>(isLevels(base) ? base.levels : []);
    for (const [id, l] of overrides) { if (l === 0) map.delete(id); else map.set(id, l); }
    return { kind: 'levels', levels: [...map].sort((a, b) => a[0] - b[0]), implants: [...(base.implants ?? [])] };
  }

  /** `applyChoice` false: the Skills choice's own input, without the implant choice (the tree's badges). */
  function inputWith(c: SourceChoice, applyChoice: boolean): SkillInput | null {
    let i: SkillInput;
    if (c.kind === 'allZero') i = { kind: 'allZero' };
    else if (c.kind === 'allV') i = { kind: 'allV' };
    else if (c.kind === 'whatIf') return null;
    else {
      const snap = snapOf(c.characterId);
      if (snap === null) return null;
      i = inputOf(snap);
    }
    return applyChoice ? withChoice(i, c) : i;
  }
  const inputFor = (c: SourceChoice): SkillInput | null => inputWith(c, true);
  const baseInputFor = (c: SourceChoice): SkillInput | null => inputWith(c, false);
  function input(): SkillInput {
    const c = effective();
    if (c.kind === 'whatIf') return whatIfInput();
    return inputFor(c) ?? { kind: 'allV' };
  }

  function choiceInput(): SkillInput {
    const c = choice();
    return c.kind === 'whatIf' ? whatIfInput(false) : inputWith(c, false) ?? { kind: 'allV' };
  }

  const IMPLANT = /\bimplants?\b/i;
  /** The Alpha and expert system notices (the snapshot of the chosen character) and the implant notice (an unmodelled implant entry in the numbers on screen). */
  function lasting(ev: Evaluation | null | undefined): Notice[] {
    const out: Notice[] = [];
    const c = effective();
    const snap = c.kind === 'character' ? snapOf(c.characterId) : c.kind === 'whatIf' && wiRef() !== null ? snapOf(wiRef()!.id) : null;
    if (snap !== null && snap.belowTrained.length > 0) {
      const n = snap.belowTrained.length;
      out.push({ id: 'SK-10', tone: 'warn', role: 'status', text: t(n === 1 ? 'fm.sk.10.one' : 'fm.sk.10.other', { n }), spin: false, action: null });
    }
    if (snap !== null && snap.temporary.length > 0) {
      const n = snap.temporary.length;
      out.push({ id: 'SK-12', tone: 'own', role: 'status', text: t(n === 1 ? 'fm.sk.12.one' : 'fm.sk.12.other', { n }), spin: false, action: null });
    }
    if (snap !== null && implantsOff() && (deps.implants === undefined || deps.implants.current().kind === 'active')) out.push({ id: 'SK-D4', tone: 'own', role: 'status', text: t('fm.sk.d4'), spin: false, action: null });
    if (ev?.flags.unmodelled.some((u) => IMPLANT.test(u.what))) out.push({ id: 'SK-8', tone: 'own', role: 'status', text: t('fm.sk.8'), spin: false, action: null });
    return out;
  }

  function notices(ev?: Evaluation | null): Notice[] {
    return [...reading(), ...lasting(ev)];
  }
  function reading(): Notice[] {
    const ch = chosen();
    if (ch === null) return [];
    const { ref, state } = ch;
    const name = ref.name;
    const act = (label: string, primary: boolean): NoticeAction => ({ label, primary, run: () => { void read(ref.id); } });
    switch (state.kind) {
      case 'declined': return access() === 'refused'
        ? [{ id: 'SK-D3', tone: 'warn', role: 'status', text: t('fm.sk.d3'), spin: false, action: null }]
        : [{ id: 'SK-D2', tone: 'warn', role: 'status', text: t('fm.sk.d2'), spin: false, action: { label: t('fm.sk.d.act.allow'), primary: true, run: () => { void allow(); } } }];
      case 'idle': return [{ id: 'SK-2', tone: 'own', role: 'status', text: t('fm.sk.2', { name }), spin: false, action: act(t('fm.sk.2.act.read'), true) }];
      case 'reading': return [{ id: 'SK-3', tone: 'own', role: 'status', text: t('fm.sk.3'), spin: true, action: null }];
      case 'error': return [{ id: 'SK-4', tone: 'bad', role: 'alert', text: t('fm.sk.4', { name }), spin: false, action: state.retry ? act(t('fm.sk.4.act.retry'), false) : null }];
      case 'reauth': return [{ id: 'SK-5', tone: 'warn', role: 'status', text: t('fm.sk.5', { name }), spin: false, action: deps.reauthorise ? { label: t('fm.sk.5.act'), primary: false, run: () => { deps.reauthorise!(ref.id); } } : null }];
      case 'notAllowed': return [{ id: 'SK-6', tone: 'warn', role: 'status', text: t('fm.sk.6'), spin: false, action: null }];
      default: return [];
    }
  }

  const offOptional = adapter.onOptionalChange(() => { if (access() === 'granted') refused = false; emit(); });
  const offImplants = deps.implants?.onChanged(emit);     // a new implant choice is a new source: the Fly as results go stale and compute again
  return {
    choice,
    setShown(pilot) { fly = pilot; emit(); },
    shown: () => (fly !== null && effective() === fly ? fly : null),
    skillsLabel: () => labelOf(choice()),
    shownLabel() {
      const c = effective();
      if (fly === null || c !== fly) return null;
      return c.kind === 'allV' ? t('fm.ed.9.allV') : c.kind === 'allZero' ? t('fm.ed.9.allZero') : c.kind === 'character' ? find(c.characterId)?.name ?? null : null;
    },
    inputFor, baseInputFor,
    snapshot: snapOf,
    access,
    allow,
    select(next) {
      if (next.kind === 'character' && access() !== 'granted') return;     // reading skills is off: a character cannot be chosen
      if (next.kind === 'character') deps.onPick?.(next.characterId);
      if (next.kind === 'whatIf' && choice().kind !== 'whatIf') {            // What if starts from the chosen character, once its skills are read
        const c = choice();
        wiBase = c.kind === 'character' && snapOf(c.characterId) !== null ? c.characterId : null;
        overrides.clear();
      }
      if (next.kind !== 'whatIf') { wiBase = null; overrides.clear(); }
      picked = next;
      const k = next.kind === 'character' && find(next.characterId) !== undefined ? stateOf(next.characterId).kind : 'ok';
      if (next.kind === 'character' && k !== 'ok' && k !== 'reading') void read(next.characterId);   // choosing a character reads it (a failed one is tried again)
      else emit();
    },
    state: stateOf,
    read,
    forget(id) { states.delete(id); adapter.forget(id); emit(); },
    settled,
    label,
    whatIf() {
      if (choice().kind !== 'whatIf') return null;
      return {
        base: () => wiRef()?.id ?? null,
        baseName: () => wiRef()?.name ?? t('fm.ed.9.allV'),
        changed: () => overrides.size,
        baseLevel: baseLevelOf,
        level: (id) => overrides.get(id) ?? baseLevelOf(id),
        set(id, level) { if (level === baseLevelOf(id)) overrides.delete(id); else overrides.set(id, level); emit(); },
        reset() { overrides.clear(); emit(); },
      };
    },
    whatIfRows(fit) {
      const key = JSON.stringify([fit.hullTypeId, fit.modules.map((m) => [m.typeId, m.chargeTypeId]), fit.drones.map((d) => d.typeId)]);
      if (key === rowsKey) return rowsHeld;
      rowsKey = key; rowsHeld = null;
      const ids = [...new Set([fit.hullTypeId, ...fit.modules.flatMap((m) => (m.chargeTypeId === undefined ? [m.typeId] : [m.typeId, m.chargeTypeId])), ...fit.drones.map((d) => d.typeId)])];
      const p: Promise<void> = (async () => {
        let rows: WhatIfRow[] = [];
        try {
          if (deps.engine) {
            const need = await deps.engine.requiredSkills(ids);
            const order: number[] = [];
            for (const item of need.items) for (const [sid] of item.all) if (!order.includes(sid)) order.push(sid);
            const info = order.length === 0 ? new Map() : await deps.engine.itemInfo(order);
            rows = order.map((id) => ({ id, name: info.get(id)?.name ?? String(id) }));
          }
        } catch { rows = []; }
        if (rowsKey === key) { rowsHeld = rows; }
      })().then(() => { reads.delete(p); emit(); });
      reads.add(p);
      return null;
    },
    pickerItems() {
      const c = choice();
      return {
        allV: { checked: c.kind === 'allV' }, allZero: { checked: c.kind === 'allZero' }, whatIf: { checked: c.kind === 'whatIf' },
        characters: deps.characters().map((ref) => {
          const snap = snapOf(ref.id);
          return {
            id: ref.id, name: ref.name, face: faceOf(ref.name), checked: c.kind === 'character' && c.characterId === ref.id,
            disabled: access() !== 'granted',
            sub: access() !== 'granted' ? t('fm.sk.d1.sub') : snap !== null ? t('fm.sk.1.asOf', { time: deps.formatTime(snap.asOf) }) : t('fm.sk.1.notRead'),
          };
        }),
        access: access(),
      };
    },
    input, choiceInput,
    ready: () => adapter.engineReady(),
    async evaluable() {
      if ((await adapter.engineReady()) === 'down') return { kind: 'engineDown' };
      return { kind: 'ready', input: input() };
    },
    notices,
    onChange(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    start() { adapter.start(); deps.implants?.start(); states.clear(); refused = false; emit(); },
    stop() { offOptional(); offImplants?.(); deps.implants?.stop(); adapter.stop(); states.clear(); reads.clear(); },
  };
}
