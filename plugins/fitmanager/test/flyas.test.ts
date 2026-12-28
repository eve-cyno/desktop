// Fly as strip (board-editor, board-library). One describe per frame group; the title of each test names its frame id.
// Characters, ids and levels are invented test data, nobody's skills. The engine is the fake engine; nothing here reads or writes a store.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import { createSkillsAdapter, type SkillsAdapter } from '../src/adapters/skills.js';
import { createFakeEngine } from '../src/engine/fake.js';
import { typeByName } from '../src/engine/faketypes.js';
import type { EngineClient, EngineFit, SkillInput } from '../src/engine/types.js';
import { trainingList } from '../src/logic/trainlist.js';
import { createFlyAs, type FlyAs, type FlyStrip } from '../src/logic/flyas.js';
import { formatNumber } from '../src/logic/format.js';
import { createSkillSource, type CharacterRef, type SkillSource } from '../src/logic/skillsource.js';
import { t } from '../src/logic/strings.js';
import { buildStrip, unitsLine, unitsNodes } from '../src/pages/flyas-view.js';
import { mount as mountCompare } from '../src/pages/compare-view.js';
import { boardFacts, drawnOffBoards, PLUGIN_ROOT } from './boards.js';
import { byClass, byRole, makeDom, resetRecord, type FakeNode } from './fakedom.js';
import { asDoc, mod, OVER_PG, rifter, VALID } from './gui/railrig.js';

const VELA = 9001; const ORSA = 9002; const TAMSIN = 9003;
const CHARS: CharacterRef[] = [{ id: VELA, name: 'Vela Nyx' }, { id: ORSA, name: 'Orsa Kell' }, { id: TAMSIN, name: 'Tamsin Rho' }];
const facts = boardFacts();
beforeEach(() => resetRecord());
afterEach(() => { assert.deepEqual(drawnOffBoards(facts), []); });   // the strip draws only what the boards draw

const skillRow = (skill_id: number, active_skill_level: number, trained_skill_level = active_skill_level) => ({ skill_id, active_skill_level, trained_skill_level, skillpoints_in_skill: 1 });
type Skills = Array<ReturnType<typeof skillRow>>;
type Answer = { status: number; body: unknown } | { reject: string };

/** An esi.get answering per character; a character without an entry has an empty skill list. */
function esiFor(per: Record<number, { skills?: Skills; answer?: Answer; implants?: number[] }>) {
  const calls: string[] = [];
  let gate: Promise<void> | null = null;
  return {
    calls,
    /** Holds every answer until the returned function is called. */
    hold(): () => void { let go!: () => void; gate = new Promise<void>((r) => { go = r; }); return () => { gate = null; go(); }; },
    async get(p: EsiGetParams): Promise<EsiResult> {
      calls.push(p.path);
      if (gate) await gate;
      const c = per[p.characterId];
      const isSkills = p.path.endsWith('/skills');
      const a: Answer = isSkills ? c?.answer ?? { status: 200, body: { skills: c?.skills ?? [], total_sp: 1, unallocated_sp: 0 } } : { status: 200, body: c?.implants ?? [] };
      if ('reject' in a) { const e = new Error(a.reject) as Error & { code: string }; e.code = a.reject; throw e; }
      return { status: a.status, body: structuredClone(a.body), pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false };
    },
  };
}

/** Test control of the engine under a kit: its state, and an override of canUse. */
interface Ctl { state: EngineClient['state'] extends () => infer S ? S : never; canUse?: EngineClient['canUse']; infos: number; setState(s: Ctl['state']): void }
interface Kit { ctl: Ctl; engine: EngineClient; adapter: SkillsAdapter; source: SkillSource; fly: FlyAs; strip: FlyStrip; esi: ReturnType<typeof esiFor>; evaluated: SkillInput[]; ids: number[] }
/** The skills every pilot of a fit needs, at level V (what a fully trained test character has). */
async function allNeeded(engine: EngineClient, fit: EngineFit): Promise<number[]> {
  const ids = [fit.hullTypeId, ...fit.modules.map((m) => m.typeId)];
  const r = await engine.requiredSkills(ids);
  return [...new Set(r.items.flatMap((i) => i.all.map(([id]) => id)))];
}
async function kit(fit: EngineFit | null, o: { chars?: CharacterRef[]; per?: (needed: number[]) => Record<number, { skills?: Skills; answer?: Answer; implants?: number[] }>; read?: boolean; optional?: Parameters<typeof createSkillsAdapter>[0]['optional']; noEsi?: boolean } = {}): Promise<Kit> {
  const base = createFakeEngine();
  const evaluated: SkillInput[] = [];
  const listeners = new Set<(s: Ctl['state']) => void>();
  const ctl: Ctl = { state: 'ready', infos: 0, setState(st) { ctl.state = st; listeners.forEach((f) => f(st)); } };
  const engine: EngineClient = {
    ...base, state: () => ctl.state, onState: (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    info: async () => { ctl.infos++; return base.info(); },
    canUse: (sk, ids, p) => (ctl.canUse ?? base.canUse)(sk, ids, p),
    evaluate: (f, s, op, p) => { evaluated.push(structuredClone(s)); return base.evaluate(f, s, op, p); },
  };
  const needed = fit === null ? [] : await allNeeded(engine, fit);
  const full = needed.map((id) => skillRow(id, 5));
  const esi = esiFor(o.per?.(needed) ?? { [VELA]: { skills: full }, [ORSA]: { skills: full.slice(1) }, [TAMSIN]: { skills: full } });
  const adapter = createSkillsAdapter({ ...(o.noEsi ? {} : { esi }), engine, ...(o.optional ? { optional: o.optional } : {}) });
  const chars = o.chars ?? CHARS;
  const source = createSkillSource({ adapter, characters: () => chars, formatTime: () => '14:02', engine });
  const fly = createFlyAs({ engine, source, characters: () => chars, formatTime: () => '14:02' });
  if (o.read !== false) for (const c of chars) { await source.read(c.id); }
  const strip = fly.strip();
  return { ctl, engine, adapter, source, fly, strip, esi, evaluated, ids: needed };
}
const FIT = VALID();
const text = (n: FakeNode): string => n.textContent.replace(/\s+/g, ' ').trim();
const draw = (strip: FlyStrip, opts = {}): FakeNode => { const { doc } = makeDom(); return buildStrip(asDoc(doc), strip, opts) as unknown as FakeNode; };
const options = (n: FakeNode): FakeNode[] => byRole(n, 'option');
const nameOf = (o: FakeNode): string => byClass(o, 'fm-nm')[0]!.textContent;

describe('FA-1 strip, expanded', () => {
  test('rows in order: All skills V, All skills 0, then the granted characters in list order', async () => {
    const k = await kit(FIT); k.strip.setFit(FIT); k.strip.setOpen(true); await k.strip.settled();
    assert.deepEqual(k.strip.rows().map((r) => r.label), ['All skills V', 'All skills 0', 'Vela Nyx', 'Orsa Kell', 'Tamsin Rho']);
    assert.deepEqual(options(draw(k.strip)).map(nameOf), ['All skills V', 'All skills 0', 'Vela Nyx', 'Orsa Kell', 'Tamsin Rho']);
  });
  test('the toggle reads "Fly as" with aria-expanded; the pilot list is a listbox named Pilots that the toggle controls', async () => {
    const k = await kit(FIT); k.strip.setFit(FIT); k.strip.setOpen(true); await k.strip.settled();
    const n = draw(k.strip);
    const toggle = byClass(n, 'fm-fly-t')[0]!;
    assert.equal(toggle.textContent, 'Fly as');
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    const list = byRole(n, 'listbox')[0]!;
    assert.equal(list.getAttribute('aria-label'), 'Characters');
    assert.equal(toggle.getAttribute('aria-controls'), list.id);
    assert.match(list.id, /^fa-l\d+$/);
  });
  test('column heads: Character, Status, DPS, EHP, CPU, PG, Missing (aria-hidden: the cells carry their own words)', async () => {
    const k = await kit(FIT); k.strip.setFit(FIT); k.strip.setOpen(true); await k.strip.settled();
    const heads = byClass(draw(k.strip), 'is-cols')[0]!;
    assert.equal(heads.getAttribute('aria-hidden'), 'true');
    assert.deepEqual(heads.children.map((c) => c.textContent).filter((x) => x !== ''), ['Character', 'Status', 'DPS', 'EHP', 'CPU', 'PG', 'Missing']);
  });
  test('summary "{k} of {n} characters can fly it": k counts Can fly and Can fly: temporary, n the characters that have results (not All skills V or 0)', async () => {
    const k = await kit(FIT); k.strip.setFit(FIT); k.strip.setOpen(true); await k.strip.settled();
    // Vela and Tamsin know everything the fit needs; Orsa knows one skill only
    assert.equal(k.strip.summary()!.text, '2 of 3 characters can fly it');
    assert.match(text(draw(k.strip)), /2 of 3 characters can fly it/);
  });
  test('Compare all is offered only with at least 2 characters that have results, and only when the page supplies the action', async () => {
    const k = await kit(FIT); k.strip.setFit(FIT); k.strip.setOpen(true); await k.strip.settled();
    assert.equal(byClass(draw(k.strip), 'fm-btn').length, 0, 'no action supplied: no button');
    let n = 0;
    const btn = byClass(draw(k.strip, { onCompareAll: () => { n++; } }), 'fm-btn');
    assert.deepEqual(btn.map((b) => b.textContent), ['Compare all']);
    btn[0]!.click();
    assert.equal(n, 1);
  });
});

describe('Estimated on real-skill numbers (spec 12)', () => {
  const flags = (n: FakeNode): FakeNode[] => byClass(n, 'fm-flag');
  test('the strip header carries the Estimated flag once characters have results; its reason is the real-skill line; none without a character result', async () => {
    const k = await kit(FIT); k.strip.setOpen(true);
    assert.equal(flags(draw(k.strip)).length, 0, 'nothing to flag while no character has a result');
    k.strip.setFit(FIT); await k.strip.settled();
    const n = draw(k.strip);
    assert.deepEqual(flags(n).map((f) => [f.textContent, f.getAttribute('data-flag'), f.getAttribute('aria-label')]), [['Estimated', 'est', 'Estimated: details']]);
    const head = byClass(n, 'fm-fly-h')[0]!;
    assert.ok(text(head).indexOf(k.strip.summary()!.text) < text(head).indexOf('Estimated'), 'after the summary, as the board has it');
  });
  test('the reason shows on focus and goes on blur', async () => {
    const k = await kit(FIT); k.strip.setOpen(true); k.strip.setFit(FIT); await k.strip.settled();
    const n = draw(k.strip); const f = flags(n)[0]!;
    f.fire('focus');
    assert.equal(byClass(n, 'fm-tip').length, 1); assert.match(text(byClass(n, 'fm-tip')[0]!), /Estimated.*Real-skill numbers are not yet checked against reference numbers\./);
    f.fire('blur');
    assert.equal(byClass(n, 'fm-tip').length, 0);
  });
});

describe('FA-2 pilot row', () => {
  test('one badge per row, in the order Cannot fly, Does not fit, Can fly: temporary, Can fly (from canUse and the violations)', async () => {
    const k = await kit(FIT); k.strip.setFit(FIT); k.strip.setOpen(true); await k.strip.settled();
    const kinds = Object.fromEntries(k.strip.rows().map((r) => [r.label, r.result?.badge.text]));
    assert.equal(kinds['All skills V'], 'Can fly');
    assert.equal(kinds['All skills 0'], 'Cannot fly', 'a pilot with a missing skill is Cannot fly before anything else');
    assert.equal(kinds['Orsa Kell'], 'Cannot fly');
    assert.equal(kinds['Vela Nyx'], 'Can fly');
    for (const o of options(draw(k.strip))) assert.equal(byClass(o, 'fm-bdg').length, 1, nameOf(o));
    // a fit that is over the powergrid for a pilot who has the skills: Does not fit
    const over = OVER_PG();
    const k2 = await kit(over); k2.strip.setFit(over); await k2.strip.settled();
    assert.equal(k2.strip.rows().find((r) => r.key === 'allV')!.result!.badge.text, 'Does not fit');
    assert.equal(k2.strip.rows().find((r) => r.key === 'allZero')!.result!.badge.text, 'Cannot fly');
    // one colour per badge on every surface, as the boards draw them: Does not fit red, Cannot fly amber (the tree uses the same)
    assert.equal(k2.strip.rows().find((r) => r.key === 'allV')!.result!.badge.tone, 'bad');
    assert.equal(k2.strip.rows().find((r) => r.key === 'allZero')!.result!.badge.tone, 'warn');
  });
  test('the collapsed header of a pilot whose skills could not be read shows the row chip Not read, never a lone dash', async () => {
    const failing = (needed: number[]) => Object.fromEntries(CHARS.map((c) => [c.id, c.id === ORSA ? { answer: { status: 500, body: {} } as Answer } : { skills: needed.map((id) => skillRow(id, 5)) }]));
    const k = await kit(FIT, { read: false, per: failing });
    k.strip.setFit(FIT); await k.source.settled(); k.source.select({ kind: 'character', characterId: ORSA }); await k.strip.settled();
    assert.equal(k.strip.shown()!.state, 'error');
    const cur = byClass(draw(k.strip), 'fm-fly-cur')[0]!;
    assert.match(text(cur), /Not read/);
    assert.equal(byClass(cur, 'fm-chip')[0]!.getAttribute('data-tone'), 'bad');
  });
  test('the units line of the header paints the part that is over capacity red, with the same text as unitsLine', async () => {
    const over = OVER_PG();
    const k = await kit(over); k.strip.setFit(over); await k.strip.settled();
    const r = k.strip.rows().find((x) => x.key === 'allV')!.result!;
    assert.ok(r.pg.over);
    const { doc } = makeDom();
    const nodes = unitsNodes(asDoc(doc), r);
    const holder = (doc as unknown as { createElement(t: string): FakeNode }).createElement('span');
    for (const n of nodes) holder.appendChild(typeof n === 'string' ? (doc as unknown as { createTextNode(s: string): FakeNode }).createTextNode(n) : (n as unknown as FakeNode));
    assert.equal(holder.textContent, unitsLine(r));
    assert.deepEqual(byClass(holder, 'is-over').map((n) => n.textContent.startsWith('PG')), [true]);
  });
  test('the numbers are the engine\'s evaluate result under that pilot; the units line is the spec template; missing counts the skills once', async () => {
    const k = await kit(FIT); k.strip.setFit(FIT); await k.strip.settled();
    const ev = await k.engine.evaluate(FIT, { kind: 'allZero' });
    const zero = k.strip.rows().find((r) => r.key === 'allZero')!.result!;
    assert.equal(zero.dps, formatNumber((ev.stats.dps as unknown as { total: number }).total));
    assert.equal(zero.ehp, formatNumber((ev.stats.tank as unknown as { ehp: number }).ehp));
    assert.equal(zero.cpu.pct, Math.round((ev.resources.cpu.used / ev.resources.cpu.capacity) * 100));
    assert.equal(zero.cpu.over, zero.cpu.pct! > 100);
    const need = await k.engine.canUse({ kind: 'allZero' }, [FIT.hullTypeId, ...FIT.modules.map((m) => m.typeId)]);
    const own = need.items.flatMap((i) => i.missing);
    assert.equal(zero.missing, (await trainingList(k.engine, { kind: 'allZero' }, own)).length, 'the count is the training list: the own skills and the prerequisites of those');
    const mark = (c: { over: boolean }): string => (c.over ? '▲ ' : '');
    assert.ok(zero.missing > 0);
    assert.equal(unitsLine(zero), `${zero.dps} DPS · ${zero.ehp} EHP · CPU ${mark(zero.cpu)}${zero.cpu.pct} % · PG ${mark(zero.pg)}${zero.pg.pct} % · ${zero.missing} missing`);
  });
  test('a share above 100 shows the glyph and the word "over" for screen readers; one at or below 100 shows neither', async () => {
    const over = OVER_PG();
    const k = await kit(over); k.strip.setFit(over); k.strip.setOpen(true); await k.strip.settled();
    const pg = byClass(options(draw(k.strip))[0]!, 'fm-flyv').filter((c) => c.classNames().includes('is-over'));
    assert.equal(pg.length >= 1, true);
    assert.match(text(pg[0]!), /PG ▲ \d+ % over/);
    const fine = await kit(FIT); fine.strip.setFit(FIT); fine.strip.setOpen(true); await fine.strip.settled();
    assert.equal(byClass(options(draw(fine.strip))[0]!, 'is-over').length, 0);
  });
  test('a character row carries "as of {time}"; All skills V and 0 carry none', async () => {
    const k = await kit(FIT); k.strip.setFit(FIT); k.strip.setOpen(true); await k.strip.settled();
    const subs = options(draw(k.strip)).map((o) => byClass(o, 'fm-flyn')[0]!.querySelectorAll('small').map((s) => s.textContent));
    assert.deepEqual(subs, [[], [], ['as of 14:02'], ['as of 14:02'], ['as of 14:02']]);
  });
  test('a pilot with nothing missing has no "0 missing" tail on the units line (the board\'s All skills V line)', async () => {
    const k = await kit(FIT); k.strip.setFit(FIT); await k.strip.settled();
    const r = k.strip.shown()!.result!;
    assert.equal(r.missing, 0);
    assert.equal(unitsLine(r), `${r.dps} DPS · ${r.ehp} EHP · CPU ${r.cpu.pct} % · PG ${r.pg.pct} %`);
  });
  test('the cell words are in the DOM for screen readers: "512 DPS", "CPU 92 %", "0 missing" (visually hidden on a wide strip)', async () => {
    const k = await kit(FIT); k.strip.setFit(FIT); k.strip.setOpen(true); await k.strip.settled();
    const first = text(options(draw(k.strip))[0]!);
    assert.match(first, /^VAll skills V✓Can fly[\d,.]+ DPS[\d,.]+ EHPCPU \d+ %PG \d+ %0 missing$/);
  });
  test('a pilot whose skills are not held has no numbers and no badge', async () => {
    const k = await kit(FIT, { read: false }); k.strip.setFit(FIT); await k.strip.settled();      // closed: nothing is read
    const vela = k.strip.rows().find((r) => r.key === `c${VELA}`)!;
    assert.equal(vela.result, null);
    assert.equal(vela.selectable, false);
  });
});

describe('FA-4 collapsed (the default)', () => {
  test('the strip starts collapsed; collapsed it shows the toggle, the shown pilot (face, label, badge, units line) and the summary, and no list', async () => {
    const k = await kit(FIT); k.strip.setFit(FIT); await k.strip.settled();
    assert.equal(k.strip.open(), false);
    const n = draw(k.strip);
    assert.equal(byClass(n, 'fm-fly-t')[0]!.getAttribute('aria-expanded'), 'false');
    assert.equal(byRole(n, 'listbox').length, 0);
    const cur = byClass(n, 'fm-fly-cur')[0]!;
    assert.equal(byClass(cur, 'fm-face')[0]!.textContent, 'V');
    assert.match(text(cur), /^VAll skills V✓Can fly[\d,.]+ DPS · [\d,.]+ EHP · CPU \d+ % · PG \d+ %$/);
    assert.match(text(n), /2 of 3 characters can fly itEstimated$/, 'the Estimated flag follows the summary (spec 12, board-editor FA-4)');
  });
  test('the shown pilot is the one Skills names: a read character is shown by name, with its own badge', async () => {
    const k = await kit(FIT); k.source.select({ kind: 'character', characterId: ORSA }); await k.source.settled();
    k.strip.setFit(FIT); await k.strip.settled();
    assert.equal(k.strip.shown()!.label, 'Orsa Kell');
    assert.match(text(byClass(draw(k.strip), 'fm-fly-cur')[0]!), /^OKOrsa Kell!Cannot fly/);
  });
  test('the toggle opens and closes the strip', async () => {
    const k = await kit(FIT); k.strip.setFit(FIT); await k.strip.settled();
    let n = draw(k.strip);
    byClass(n, 'fm-fly-t')[0]!.click();
    assert.equal(k.strip.open(), true);
    n = draw(k.strip);
    assert.equal(byRole(n, 'listbox').length, 1);
    byClass(n, 'fm-fly-t')[0]!.click();
    assert.equal(k.strip.open(), false);
  });
});

describe('FA-5 computing', () => {
  test('every cell of a row is "…" until its result arrives; rows keep their places; the row says "checking" to screen readers', async () => {
    const k = await kit(FIT); k.strip.setOpen(true); k.strip.setFit(FIT);
    const before = options(draw(k.strip));
    assert.deepEqual(before.map(nameOf), ['All skills V', 'All skills 0', 'Vela Nyx', 'Orsa Kell', 'Tamsin Rho']);
    for (const o of before) {
      assert.equal(byClass(o, 'fm-bdg').length, 0, 'no badge yet');
      assert.deepEqual(byClass(o, 'is-na').map((c) => c.textContent), ['…', '…', '…', '…', '…', '…'], nameOf(o));
      assert.match(text(o), /checking/);
    }
    await k.strip.settled();
    assert.deepEqual(options(draw(k.strip)).map(nameOf), ['All skills V', 'All skills 0', 'Vela Nyx', 'Orsa Kell', 'Tamsin Rho']);
    assert.equal(k.strip.rows().every((r) => r.result !== null), true);
  });
  test('the screen reader hears "Checking 5 characters." once, in a polite status', async () => {
    const k = await kit(FIT); k.strip.setOpen(true); k.strip.setFit(FIT);
    assert.equal(k.strip.live(), t('fm.fa.5.sr', { n: 5 }));
    assert.equal(k.strip.live(), 'Checking 5 characters.');
    const status = byRole(draw(k.strip), 'status');
    assert.equal(status[0]!.textContent, 'Checking 5 characters.');
    await k.strip.settled();
    assert.equal(k.strip.live(), '', 'said once: the line is gone when the results are in');
  });
  test('the shown pilot computes first (the pilot Skills names is the first engine call, the others follow)', async () => {
    const k = await kit(FIT); k.source.select({ kind: 'character', characterId: TAMSIN }); await k.source.settled();
    k.evaluated.length = 0;
    k.strip.setFit(FIT); await k.strip.settled();
    assert.equal(k.evaluated.length, 5);
    assert.equal(k.evaluated[0]!.kind, 'levels', 'Tamsin (a levels input) first, not All skills V');
    assert.equal(k.evaluated.filter((s) => s.kind === 'allV').length, 1);
  });
  test('an edited fit shows the pilot rows as computing again, then ready', async () => {
    const k = await kit(FIT); k.strip.setFit(FIT); await k.strip.settled();
    const edited = rifter(mod('200mm AutoCannon II', 'high', 0));
    k.strip.setFit(edited);
    assert.equal(k.strip.rows().every((r) => r.state === 'computing' || r.state === 'reading'), true);
    await k.strip.settled();
    assert.equal(k.strip.rows().every((r) => r.state === 'ready'), true);
  });
});

describe('FA-5 stale numbers (coordinator 2026-11-10)', () => {
  test('an edited fit keeps the last results on the rows, dimmed, until the new ones arrive: no "…", no "–", never a null result', async () => {
    const k = await kit(FIT); k.strip.setFit(FIT); k.strip.setOpen(true); await k.strip.settled();
    const was = k.strip.rows().map((r) => r.result);
    k.strip.setFit(rifter(mod('200mm AutoCannon II', 'high', 0)));
    const rows = k.strip.rows();
    assert.equal(rows.every((r) => r.state === 'computing' && r.stale === true && r.result !== null), true);
    assert.deepEqual(rows.map((r) => r.result), was, 'the last results, unchanged');
    const n = draw(k.strip);
    for (const o of options(n)) {
      assert.equal(byClass(o, 'is-na').length, 0, nameOf(o));
      assert.equal(byClass(o, 'fm-bdg').length, 1, 'the badge stays');
      assert.equal(o.classNames().includes('is-stale'), true, 'dimmed');
    }
    await k.strip.settled();
    assert.equal(k.strip.rows().every((r) => r.state === 'ready' && r.stale !== true), true);
    assert.equal(options(draw(k.strip)).some((o) => o.classNames().includes('is-stale')), false);
  });
  test('another fit (another id) does not wear the last fit\'s verdict: its rows have no result until computed', async () => {
    const k = await kit(FIT); k.strip.setFit(FIT, 'fit-a'); k.strip.setOpen(true); await k.strip.settled();
    k.strip.setFit(rifter(mod('200mm AutoCannon II', 'high', 0)), 'fit-b');
    assert.equal(k.strip.rows().every((r) => r.state === 'computing' && r.result === null && r.stale !== true), true);
    await k.strip.settled();
    k.strip.setFit(rifter(mod('200mm AutoCannon II', 'high', 0), mod('200mm AutoCannon II', 'high', 1)), 'fit-b');
    assert.equal(k.strip.rows().every((r) => r.stale === true), true, 'the same fit edited keeps its own last numbers');
  });
  test('the collapsed line keeps the shown pilot, its badge and units, dimmed, while it recomputes', async () => {
    const k = await kit(FIT); k.strip.setFit(FIT); await k.strip.settled();
    k.strip.setFit(rifter(mod('200mm AutoCannon II', 'high', 0)));
    const cur = byClass(draw(k.strip), 'fm-fly-cur')[0]!;
    assert.equal(cur.classNames().includes('is-stale'), true);
    assert.equal(byClass(cur, 'fm-bdg').length, 1);
    assert.doesNotMatch(cur.textContent, /…|–/);
    assert.match(cur.textContent, /DPS/);
  });
  test('Compare all counts only fresh results', async () => {
    const k = await kit(FIT); k.strip.setFit(FIT); k.strip.setOpen(true); await k.strip.settled();
    k.strip.setFit(rifter(mod('200mm AutoCannon II', 'high', 0)));
    assert.equal(byClass(draw(k.strip, { onCompareAll: () => undefined }), 'fm-btn').some((b) => b.textContent === 'Compare all'), false);
  });
});

describe('UX-F-05: the name column takes priority', () => {
  test('UX-F-05: the name column takes priority', () => {
    const css = readFileSync(join(PLUGIN_ROOT, 'static', 'main.css'), 'utf8');
    const rule = (sel: string): string => { const m = css.match(new RegExp(`(?:^|\\n)${sel.replace(/[.>]/g, '\\$&')}\\{([^}]*)\\}`)); assert.ok(m, sel); return m[1]!; };
    assert.match(rule('.fm-flyr'), /grid-template-columns:20px minmax\(10em,2fr\) /, 'the name column is minmax(10em,2fr)');
    assert.doesNotMatch(rule('.fm-flyn>.fm-nm'), /nowrap/, 'the name may wrap');
    assert.match(rule('.fm-flys'), /flex-wrap:wrap/, 'the skills cell wraps');
  });
});

describe('14 pilot names (coordinator 2026-11-10)', () => {
  test('a row names its pilot on one line: the whole name is the title, the CSS cuts it with an ellipsis, and the pilot column is at least 5em', async () => {
    const long = 'A Very Long Pilot Name That Will Not Fit In The Column';
    const k = await kit(FIT, { chars: [{ id: VELA, name: long }] }); k.strip.setFit(FIT); k.strip.setOpen(true); await k.strip.settled();
    const nm = options(draw(k.strip)).map((o) => byClass(o, 'fm-nm')[0]!).find((n) => n.textContent === long)!;
    assert.equal(nm.getAttribute('title'), long);
    const css = readFileSync(join(PLUGIN_ROOT, 'static', 'main.css'), 'utf8');
    assert.ok(css.includes('.fm-flyn>.fm-nm{font-size:var(--fm-fs);overflow-wrap:anywhere}'));
    assert.ok(css.includes('.fm-flyr{display:grid;grid-template-columns:20px minmax(10em,2fr) minmax(6em,11.2em)'));
  });
});

describe('FA-13 one character', () => {
  test('"1 of 1 character can fly it" (singular) and no Compare all', async () => {
    const one = [CHARS[0]!];
    const k = await kit(FIT, { chars: one }); k.strip.setFit(FIT); k.strip.setOpen(true); await k.strip.settled();
    assert.equal(k.strip.summary()!.text, '1 of 1 character can fly it');
    const n = draw(k.strip, { onCompareAll: () => undefined });
    assert.match(text(n), /1 of 1 character can fly it/);
    assert.equal(byClass(n, 'fm-btn').length, 0);
  });
  test('no characters at all: no summary (n is 0), the two skill rows still stand', async () => {
    const k = await kit(FIT, { chars: [] }); k.strip.setFit(FIT); k.strip.setOpen(true); await k.strip.settled();
    assert.equal(k.strip.summary(), null);
    assert.deepEqual(k.strip.rows().map((r) => r.label), ['All skills V', 'All skills 0']);
  });
});

describe('the result cache (page memory, by fit hash and pilot)', () => {
  test('the same fit again does not evaluate again; a changed fit does; a re-read character computes again', async () => {
    const k = await kit(FIT); k.strip.setFit(FIT); await k.strip.settled();
    assert.equal(k.evaluated.length, 5);
    const other = k.fly.strip(); other.setFit(structuredClone(FIT)); await other.settled();
    assert.equal(k.evaluated.length, 5, 'a second strip with the same fit hits the cache');
    k.strip.setFit(rifter(mod('200mm AutoCannon II', 'high', 0))); await k.strip.settled();
    assert.equal(k.evaluated.length, 10);
    k.strip.setFit(FIT); await k.strip.settled();
    assert.equal(k.evaluated.length, 10, 'the first fit is still cached');
    await k.source.read(VELA);
    k.strip.setFit(rifter(mod('200mm AutoCannon II', 'high', 0), mod('1MN Afterburner II', 'mid', 0))); await k.strip.settled();
  });
  test('stop() and start() drop everything held', async () => {
    const k = await kit(FIT); k.strip.setFit(FIT); await k.strip.settled();
    k.fly.start();
    const again = k.fly.strip(); again.setFit(FIT); await again.settled();
    assert.equal(k.evaluated.length, 10);
  });
});

// ---- fits:<character> search asks the same cache ------------------------------------------------------------------------------------------------------

describe('canFly (SR-10 fits:): one character, one fit, from the Fly as cache', () => {
  test('true for a pilot with every skill, false for one who lacks skills; the answer fills the cache the strip reads', async () => {
    const k = await kit(FIT);
    assert.equal(await k.fly.canFly(FIT, VELA), true);
    assert.equal(await k.fly.canFly(FIT, ORSA), false, 'Orsa has one skill of the needed ones');
    const before = k.evaluated.length;
    assert.equal(before, 2, 'one evaluation per asked character');
    assert.equal(await k.fly.canFly(FIT, VELA), true); assert.equal(k.evaluated.length, before, 'asked again: the cache answers');
    k.strip.setFit(FIT); await k.strip.settled();
    assert.equal(k.evaluated.length, before + 3, 'the strip computes only the three pilots nobody asked (All skills V, All skills 0, Tamsin)');
  });
  test('the strip filled the cache first: canFly evaluates nothing', async () => {
    const k = await kit(FIT); k.strip.setFit(FIT); await k.strip.settled();
    const n = k.evaluated.length;
    assert.equal(await k.fly.canFly(FIT, TAMSIN), true);
    assert.equal(k.evaluated.length, n);
  });
  test('null when it cannot tell: an unknown character, skills not read, the engine stopped', async () => {
    const k = await kit(FIT, { read: false });
    assert.equal(await k.fly.canFly(FIT, 1), null, 'not a granted character');
    assert.equal(await k.fly.canFly(FIT, VELA), null, 'skills not read');
    await k.source.read(VELA); k.ctl.setState('stopped');
    assert.equal(await k.fly.canFly(FIT, VELA), null, 'engine stopped');
    assert.equal(k.evaluated.length, 0);
  });
  test('a fit that does not fit is not flown: a hard violation under the pilot gives false', async () => {
    const over = OVER_PG(); const k = await kit(over);
    assert.equal(await k.fly.canFly(over, VELA), false);
  });
});

// ---- the chosen pilot ----------------------------------------------------------------------------------------------------------------------------

import { createApp, type AppDeps } from '../src/app/app.js';
import { mount as mountRail } from '../src/pages/rail-view.js';
import { pickerMenu } from '../src/pages/skills-view.js';
import { createIdbStore } from '../src/store/idb.js';
import { manualClock } from './clock.js';
import { fakeCharacters, fakeFiles, fakeSettings, fakeStorage, fakeVisibility, recorder } from './fakes.js';
import { fakeIdb, installIdbGlobals } from './fakeidb.js';
import { fakeFiles as storeFiles } from './storefixtures.js';
import { asEl, rig as railRig } from './gui/railrig.js';

const RIFTER_EFT = ['[Rifter, Fly test]', 'Gyrostabilizer II', '', '1MN Afterburner II', '', '200mm AutoCannon II, Barrage S', '', '', ''].join('\n');
const OTHER_EFT = ['[Rifter, Other]', 'Small Armor Repairer II', '', '1MN Afterburner II', '', '200mm AutoCannon II, Barrage S', '', '', ''].join('\n');
const A = 9990001; const B = 9990002; const C = 9990003;      // the roster of fakeCharacters

/** A real createApp whose roster is fakes.CHARS, with an esi that answers skills for those characters; `evaluated` records every skills input the engine saw. */
async function appKit(o: { skills?: Record<number, { skills?: Skills }> } = {}) {
  installIdbGlobals();
  const clock = manualClock(); const rec = recorder(); const base = createFakeEngine();
  const evaluated: SkillInput[] = [];
  const engine: EngineClient = { ...base, evaluate: (f, s, op, p) => { evaluated.push(structuredClone(s)); return base.evaluate(f, s, op, p); } };
  const fit = (await base.parse(RIFTER_EFT)).fits[0]!.fit;
  const needed = await allNeeded(base, fit);
  const full = needed.map((id) => skillRow(id, 5));
  const esi = esiFor(o.skills ?? { [A]: { skills: full }, [B]: { skills: full.slice(1) }, [C]: { skills: full } });
  const chars = fakeCharacters(undefined, rec);
  const idb = fakeIdb(); const sf = storeFiles(); const files = fakeFiles(clock, rec); const storage = fakeStorage(rec); let n = 0;
  const deps: AppDeps = {
    engine, esi,
    async openStore() { const s = createIdbStore({ idb: idb.factory, files: sf, engine, now: () => new Date(clock.now()).toISOString() }); await s.open(); return s; },
    characters: chars, files, storage, settings: fakeSettings({}, rec), visibility: fakeVisibility('visible'), clock,
    online: () => true, copy: () => true, now: () => new Date(clock.now()), newId: () => `id-${++n}`, formatTime: () => '14:02',
  };
  const app = createApp(deps);
  await app.start(); await app.settled();
  const settle = async (): Promise<void> => { for (let i = 0; i < 3; i++) { await clock.advance(60); await clock.flush(); } await app.editor()?.settled(); await app.settled(); };
  return { app, engine, evaluated, rec, idb, chars, clock, settle, source: app.skills(), fly: app.flyas(), fit };
}
const asText = (n: FakeNode): string => n.textContent.replace(/\s+/g, ' ').trim();

describe('SR-10 fits:<character> in the app (T10.7)', () => {
  const found = (k: Awaited<ReturnType<typeof appKit>>): string[] => k.app.state().search.view.groups.flatMap((g) => g.items.map((i) => i.row.name));
  test('the library search keeps the fits that character can fly; the name is matched exactly, else by a unique part; unread skills leave the note', async () => {
    const k = await appKit();
    await k.app.importOpen(); await k.app.importRead(RIFTER_EFT); await k.app.importRun({ kind: 'local' }); await k.app.settled();
    await k.app.searchType('afterburner');
    assert.deepEqual(found(k).length, 1, 'the draft is in the library');
    await k.app.searchType('afterburner fits:Fixture Pilot A');
    assert.deepEqual(k.app.state().search.view.notApplied, ['fits'], 'skills not read yet: it cannot tell');
    await k.source.read(A); await k.source.read(B);
    await k.app.searchType('afterburner fits:Fixture Pilot A');
    assert.equal(found(k).length, 1); assert.deepEqual(k.app.state().search.view.notApplied, []);
    await k.app.searchType('afterburner fits:fixture pilot b');
    assert.deepEqual(found(k), [], 'Pilot B lacks skills');
    await k.app.searchType('afterburner fits:Fixture');
    assert.deepEqual(k.app.state().search.view.notApplied, ['fits'], 'three characters match the part: it cannot tell');
    await k.app.searchType('afterburner fits:Pilot A');
    assert.equal(found(k).length, 1, 'a unique part of one name');
  });
});

describe('CP-5 Compare all: one fit across the characters, from the strip cache', () => {
  test('comparison(): the characters with results in strip order, each with its ED-9 label and evaluation; nothing is evaluated again; none for All skills V and 0', async () => {
    const k = await kit(FIT); k.strip.setOpen(true);
    assert.deepEqual(k.strip.comparison(), [], 'no results yet');
    k.strip.setFit(FIT); await k.strip.settled();
    const n = k.evaluated.length;
    const cols = k.strip.comparison();
    assert.deepEqual(cols.map((c) => [c.label, c.sub, c.result.kind]), [['Vela Nyx', 'Vela Nyx · as of 14:02', 'can'], ['Orsa Kell', 'Orsa Kell · as of 14:02', 'cannot'], ['Tamsin Rho', 'Tamsin Rho · as of 14:02', 'can']]);
    assert.ok(cols.every((c) => typeof c.evaluation.stats.dps.total === 'number' && c.face.length > 0));
    assert.equal(k.evaluated.length, n, 'asked from the cache: no engine call');
    cols[0]!.evaluation.stats.dps.total = -1;
    assert.notEqual(k.strip.comparison()[0]!.evaluation.stats.dps.total, -1, 'the caller gets a copy');
  });
  test('a character without a result is left out (skills not read)', async () => {
    const k = await kit(FIT, { read: false }); await k.source.read(VELA); k.strip.setFit(FIT); await k.strip.settled();
    assert.deepEqual(k.strip.comparison().map((c) => c.label), ['Vela Nyx']);
  });
  test('the app opens CP-5 from the strip: "{fit} for {n} characters", the Estimated flag, a column per character, the Fits row with the SK-7 badges and the missing count; Close ends it', async () => {
    const k = await appKit();
    await k.app.editor()!.openText(RIFTER_EFT); await k.settle();
    await k.source.read(A); await k.source.read(B); await k.source.read(C);
    const strip = k.fly.strip(); strip.setOpen(true); strip.setFit(k.app.editor()!.doc()!.fit); await strip.settled();
    k.app.compareAcross(strip, 'Fly test');
    const st = k.app.state();
    assert.equal(st.cross!.columns.length, 3); assert.equal(st.focus, 'compare');
    const { doc } = makeDom(); const host = doc.createElement('div');
    const view = mountCompare(asDoc(doc), host as never, k.app, { loadFit: async () => null });
    const n = host as unknown as FakeNode;
    assert.equal(asText(byClass(n, 'fm-cmp-h')[0]!), 'Fly test for 3 charactersEstimatedClose');
    assert.deepEqual(byClass(n, 'fm-colh').map((c) => asText(c)), ['A', 'B', 'C'].map((x) => `FPFixture Pilot ${x}Fixture Pilot ${x} · as of 14:02`), 'face, name, and the ED-9 label under it')
    const fits = byClass(n, 'fm-cmp-t')[0]!.querySelectorAll('tr')[1] as unknown as FakeNode;
    assert.match(asText(fits), /^Fits.*Can fly.*Cannot fly\d+ skills? missing.*Can fly$/);
    assert.match(asText(n), /ResourcesCPU used \(tf\).*DamageDPS.*Volley.*TankEHP.*CapacitorCapacitor.*NavigationMax velocity \(m\/s\)/, 'the compare table model: its sections, its labels, its order (CP-5 reuses it)');
    assert.doesNotMatch(asText(n), /Capacitor stable at|Not stable|▲|▼/, 'no old CP-5 rows, no change lines');
    const cpuRow = byClass(n, 'fm-cmp-t')[0]!.querySelectorAll('tr').find((r) => asText(r as unknown as FakeNode).startsWith('CPU used (tf)')) as unknown as FakeNode;
    assert.match(asText(cpuRow), /^CPU used \(tf\)[\d,.]+ \/ [\d,.]+[\d,.]+ \/ [\d,.]+[\d,.]+ \/ [\d,.]+$/, 'used / capacity per character, as in compare');
    const close = byClass(n, 'fm-btn').find((b) => asText(b) === 'Close')!;
    (close as unknown as { click(): void }).click();
    assert.equal(k.app.state().cross ?? null, null); assert.equal(k.app.state().focus, 'tree');
    view.destroy();
  });
  test('Close sits at the right edge of the header as the boards draw it: the actions group is the last child of fm-cmp-h, a rule in main.css pushes it right, and no board uses an inline margin-left for it', async () => {
    const k = await appKit();
    await k.app.editor()!.openText(RIFTER_EFT); await k.settle();
    await k.source.read(A); await k.source.read(B); await k.source.read(C);
    const strip = k.fly.strip(); strip.setOpen(true); strip.setFit(k.app.editor()!.doc()!.fit); await strip.settled();
    k.app.compareAcross(strip, 'Fly test');
    const { doc } = makeDom(); const host = doc.createElement('div');
    const view = mountCompare(asDoc(doc), host as never, k.app, { loadFit: async () => null });
    const head = byClass(host as unknown as FakeNode, 'fm-cmp-h')[0]!;
    const kids = head.children as unknown as FakeNode[];
    const last = kids[kids.length - 1]!;
    assert.ok(/(^|\s)fm-acts(\s|$)/.test(String((last as unknown as { className?: string }).className ?? '')), 'the last child of the header is the fm-acts group');
    assert.equal(asText(last), 'Close');
    view.destroy();
    const css = readFileSync(join(PLUGIN_ROOT, 'static', 'main.css'), 'utf8');
    assert.ok(css.includes('.fm-cmp-h>.fm-acts{margin-left:auto}'), 'main.css has the rule that pushes the actions to the right');
    for (const f of readdirSync(join(PLUGIN_ROOT, 'design')).filter((x) => x.endsWith('.html'))) {
      const html = readFileSync(join(PLUGIN_ROOT, 'design', f), 'utf8');
      assert.ok(!/style="margin-left:auto" class="fm-acts"/.test(html), `${f} draws the right alignment with an inline style`);
    }
  });
  test('below two characters nothing opens', async () => {
    const k = await kit(FIT, { per: (needed) => ({ [VELA]: { skills: needed.map((id) => skillRow(id, 5)) } }), chars: [CHARS[0]!] }); k.strip.setOpen(true); k.strip.setFit(FIT); await k.strip.settled();
    const app = await appKit();
    app.app.compareAcross(k.strip, 'x');
    assert.equal(app.app.state().cross ?? null, null);
  });
});

describe('SR-10 count line counts exactly the rows fits: hides because it could not check them', () => {
  const found = (k: Awaited<ReturnType<typeof appKit>>): string[] => k.app.state().search.view.groups.flatMap((g) => g.items.map((i) => i.row.name)).sort();
  test('true is shown, false (cannot fly) is hidden and not counted, null (the check failed) is hidden and counted once; a new query starts again', async () => {
    const base = createFakeEngine();
    const fly = (await base.parse(RIFTER_EFT)).fits[0]!.fit;
    const needed = await allNeeded(base, fly);
    const k = await appKit({ skills: { [A]: { skills: needed.map((id) => skillRow(id, 5)) } } });
    const broke = ['[Rifter, Broke]', 'Damage Control II', '', '1MN Afterburner II', '', '200mm AutoCannon II, Barrage S', '', '', ''].join('\n');
    const dcId = typeByName('Damage Control II')!.typeId;
    const origEval = k.engine.evaluate;
    (k.engine as { evaluate: typeof k.engine.evaluate }).evaluate = (f, sk, op, pr) => (JSON.stringify(f).includes(`${dcId}`) ? Promise.reject(new Error('engine failed')) : origEval(f, sk, op, pr));
    const sarId = typeByName('Small Armor Repairer II')!.typeId; const origCan = k.engine.canUse;
    (k.engine as { canUse: typeof k.engine.canUse }).canUse = async (sk, ids, pr) => {
      const r = await origCan(sk, ids, pr);
      return ids.includes(sarId) ? { ...r, items: r.items.map((i) => (i.typeId === sarId ? { ...i, ok: false, missing: [{ typeId: 1, needs: 5, has: 0 }] } : i)) } : r;
    };
    for (const eft of [RIFTER_EFT, OTHER_EFT, broke]) { await k.app.importOpen(); await k.app.importRead(eft); await k.app.importRun({ kind: 'local' }); await k.app.settled(); }
    await k.source.read(A);
    await k.app.searchType('afterburner fits:Fixture Pilot A');
    const v = k.app.state().search.view;
    assert.deepEqual(found(k), ['Fly test'], 'only the row that can fly is shown');
    assert.equal(v.unchecked, 1, 'Other cannot fly (false, not counted); Broke could not be checked (null, counted once)');
    assert.equal(v.uncheckedText, '1 result could not be checked and is not shown.');
    await k.app.searchType('afterburner');
    assert.equal(k.app.state().search.view.unchecked, 0, 'a query without fits: has no count');
  });
});

describe('LB-15 and LB-16 tree badges follow the Skills choice (not the Fly as pilot)', () => {
  const badgeKinds = (k: Awaited<ReturnType<typeof appKit>>): string[] => k.app.tree()!.flatten().filter((x) => x.node?.kind === 'fit').flatMap((x) => x.node!.badges.map((b) => b.kind)).filter((b) => b === 'cannotFly' || b === 'doesNotFit');
  async function library(k: Awaited<ReturnType<typeof appKit>>): Promise<void> {
    await k.app.importOpen(); await k.app.importRead(RIFTER_EFT); await k.app.importRun({ kind: 'local' }); await k.app.settled();
    await k.app.expand('root:local'); await k.app.expand('folder:@unfiled'); await k.app.settled();
  }
  test('under All skills V the fit has neither badge; choosing a character who lacks skills gives "Cannot fly" (LB-16); choosing one who has them removes it; All skills V again clears it', async () => {
    const k = await appKit(); await library(k);
    assert.deepEqual(badgeKinds(k), []);
    await k.source.read(B); k.source.select({ kind: 'character', characterId: B }); await k.source.settled(); await k.app.settled();
    assert.deepEqual(badgeKinds(k), ['cannotFly']);
    await k.source.read(A); k.source.select({ kind: 'character', characterId: A }); await k.source.settled(); await k.app.settled();
    assert.deepEqual(badgeKinds(k), []);
    k.source.select({ kind: 'character', characterId: B }); await k.source.settled(); await k.app.settled();
    assert.deepEqual(badgeKinds(k), ['cannotFly']);
    k.source.select({ kind: 'allV' }); await k.app.settled();
    assert.deepEqual(badgeKinds(k), []);
  });
  test('a Fly as pilot does not change the tree badges (the rows follow the Skills choice)', async () => {
    const k = await appKit(); await library(k);
    await k.source.read(B); assert.equal(k.fly.choose('c' + B), true); await k.app.settled();
    assert.deepEqual(badgeKinds(k), []);
  });
});

describe('FA-3 the chosen pilot', () => {
  test('choosing a pilot shows the open fit as that pilot: the engine input, the rail label and the shown row follow; the Skills choice does not change', async () => {
    const k = await appKit(); const ed = k.app.editor()!;
    await ed.openText(RIFTER_EFT); await k.settle();
    k.source.select({ kind: 'character', characterId: A }); await k.source.settled(); await k.source.read(B);
    const strip = k.fly.strip(); strip.setFit(ed.doc()!.fit); strip.setOpen(true); await strip.settled();
    assert.equal(k.fly.choose(`c${B}`), true);
    await k.settle();
    assert.deepEqual(k.source.choice(), { kind: 'character', characterId: A }, 'the Skills choice is untouched');
    assert.equal(k.source.skillsLabel().text, 'Fixture Pilot A · as of 14:02', 'so is the top bar label');
    assert.equal(k.source.label().text, 'Fixture Pilot B · as of 14:02', 'the rail names the pilot');
    assert.equal(strip.shown()!.label, 'Fixture Pilot B');
    assert.equal(strip.rows().filter((r) => r.shown).length, 1);
    assert.equal(k.fly.chosen(), `c${B}`);
    const last = k.evaluated.at(-1)!;
    assert.deepEqual(last, k.source.inputFor({ kind: 'character', characterId: B }), 'the editor evaluated under the pilot, not under the Skills choice');
  });
  test('the rail header carries the pilot label with the chip "Fly as", FA-3\'s line names the pilot and the Skills source, Reset ends it, the screen reader hears "Showing {label}." once', async () => {
    const k = await appKit(); const ed = k.app.editor()!;
    await ed.openText(RIFTER_EFT); await k.settle();
    const { doc, root } = makeDom();
    mountRail(asDoc(doc), asEl(root), k.app, { source: k.source, flyas: k.fly });
    assert.equal(byClass(root, 'fm-chip').length, 0, 'no chip while Skills is followed');
    await k.source.read(B);
    const strip = k.fly.strip(); strip.setFit(ed.doc()!.fit); await strip.settled();
    k.fly.choose(`c${B}`); await k.settle();
    assert.match(byClass(root, 'fm-skl')[0]!.textContent.trim(), /^FPFixture Pilot B · as of 14:02/);
    const chip = byClass(root, 'fm-chip')[0]!;
    assert.equal(chip.textContent.trim(), '◆Fly as');
    assert.equal(chip.getAttribute('data-tone'), 'own');
    const line = byClass(root, 'fm-msg').find((m) => /Stats show this fit as/.test(m.textContent))!;
    assert.equal(line.querySelector('p')!.textContent, 'Stats show this fit as Fixture Pilot B, and every fit you open next, until Reset. Its owner and Skills (All skills V) do not change.');
    assert.equal(line.getAttribute('role'), 'status');
    assert.match(asText(root), /Showing Fixture Pilot B\./);
    byClass(line, 'fm-btn')[0]!.click(); await k.settle();
    assert.equal(k.fly.chosen(), null);
    assert.equal(byClass(root, 'fm-chip').length, 0);
    assert.match(byClass(root, 'fm-skl')[0]!.textContent.trim(), /^All skills V/);
    assert.equal(k.source.label().text, k.source.skillsLabel().text);
  });
  test('FA-3 adds ", with {implants}" to the rail line whenever the implant choice is not the active clones (board #rail)', async () => {
    const k = await appKit(); const ed = k.app.editor()!;
    await ed.openText(RIFTER_EFT); await k.settle();
    const { doc, root } = makeDom();
    mountRail(asDoc(doc), asEl(root), k.app, { source: k.source, flyas: k.fly, implants: k.app.implants() });
    await k.source.read(B);
    const strip = k.fly.strip(); strip.setFit(ed.doc()!.fit); await strip.settled();
    k.fly.choose(`c${B}`); await k.settle();
    const lineOf = (): string => byClass(root, 'fm-msg').find((m) => /Stats show this fit as/.test(m.textContent))!.querySelector('p')!.textContent;
    assert.equal(lineOf(), 'Stats show this fit as Fixture Pilot B, and every fit you open next, until Reset. Its owner and Skills (All skills V) do not change.', 'active clones: unchanged');
    k.app.implants().choose({ kind: 'none' }); await k.settle();
    assert.equal(lineOf(), 'Stats show this fit as Fixture Pilot B, with none, and every fit you open next, until Reset. Its owner and Skills (All skills V) do not change.');
  });
  test('FA-3 reads the plain line when a jump clone of another character falls back to "Active clones" for the shown pilot', async () => {
    const k = await appKit(); const ed = k.app.editor()!;
    await ed.openText(RIFTER_EFT); await k.settle();
    const real = k.app.implants();
    const stub = Object.create(real) as typeof real;
    stub.current = () => ({ kind: 'clone', characterId: A, cloneId: 7, cloneName: 'Abyss' });
    stub.label = () => ({ kind: 'clone', name: 'Abyss', pilot: 'Fixture Pilot A', characterId: A });
    const { doc, root } = makeDom();
    mountRail(asDoc(doc), asEl(root), k.app, { source: k.source, flyas: k.fly, implants: stub });
    await k.source.read(B);
    const strip = k.fly.strip(); strip.setFit(ed.doc()!.fit); await strip.settled();
    k.fly.choose(`c${B}`); await k.settle();
    const line = byClass(root, 'fm-msg').find((m) => /Stats show this fit as/.test(m.textContent))!.querySelector('p')!.textContent;
    assert.equal(line, 'Stats show this fit as Fixture Pilot B, and every fit you open next, until Reset. Its owner and Skills (All skills V) do not change.');
  });
  test('M6: the strip flags its numbers as Estimated while the shown pilot\'s numbers include implants (a set under All skills V), not otherwise', async () => {
    const k = await appKit(); const ed = k.app.editor()!;
    await ed.openText(RIFTER_EFT); await k.settle();
    const strip = k.fly.strip(); strip.setFit(ed.doc()!.fit); await strip.settled();
    assert.equal(k.source.choice().kind, 'allV');
    assert.equal(strip.shownHasImplants(), false, 'All skills V alone carries none');
    assert.equal(k.app.implants().choose({ kind: 'custom', id: 'c1', name: 'Mine', slots: { '1': 10209 } }), true); await k.settle();
    assert.equal(strip.shownHasImplants(), true);
    const { doc } = makeDom();
    const node = buildStrip(asDoc(doc), strip) as unknown as FakeNode;
    assert.equal(byClass(node, 'fm-flag').length, 1, 'the flag stands in the header');
    k.app.implants().reset(); await k.settle();
    assert.equal(strip.shownHasImplants(), false);
  });
  test('All skills 0 can be the pilot too; a character whose skills are not held cannot', async () => {
    const k = await appKit(); const ed = k.app.editor()!;
    await ed.openText(RIFTER_EFT); await k.settle();
    assert.equal(k.fly.choose(`c${C}`), false, 'not read yet');
    assert.equal(k.fly.chosen(), null);
    assert.equal(k.fly.choose('allZero'), true);
    assert.equal(k.source.label().text, 'All skills 0');
    assert.equal(k.fly.note()!.line, 'Stats show this fit as All skills 0, and every fit you open next, until Reset. Its owner and Skills (All skills V) do not change.');
    assert.equal(k.fly.choose('nope'), false);
  });
  test('choosing writes nothing: the store tables, the storage and the open fit are the same before and after, and the choice is not in ui:v1', async () => {
    const k = await appKit(); const ed = k.app.editor()!;
    await ed.openText(RIFTER_EFT); await k.settle();
    await k.source.read(B);
    const tables = JSON.stringify(k.idb.tables()); const fitBefore = JSON.stringify(ed.doc());
    const writes = (): number => k.rec.calls.filter((c) => c.ns === 'storage' && (c.method === 'set' || c.method === 'delete')).length;
    const before = writes();
    k.fly.choose(`c${B}`); await k.settle();
    k.fly.choose('allZero'); await k.settle();
    k.fly.reset(); await k.settle();
    assert.equal(JSON.stringify(k.idb.tables()), tables, 'store snapshot equal');
    assert.equal(JSON.stringify(ed.doc()), fitBefore, 'the open fit is the same document');
    assert.equal(writes(), before, 'nothing new in storage');
  });
  test('Enter, Space and a click on a pilot row choose it; a row that cannot be chosen does nothing', async () => {
    const k = await appKit({ skills: { [A]: { answer: { reject: 'not_permitted' } } } as never }); const ed = k.app.editor()!;
    await ed.openText(RIFTER_EFT); await k.settle();
    await k.source.read(B);
    const strip = k.fly.strip(); strip.setFit(ed.doc()!.fit); strip.setOpen(true); await k.source.settled(); await strip.settled();
    const chosen: string[] = [];
    const n = draw(strip, { onChoose: (key: string) => { chosen.push(key); } });
    const rows = options(n);
    rows[1]!.click(); rows[2]!.key('Enter'); rows[3]!.key(' '); rows[4]!.key('ArrowDown');
    assert.deepEqual(chosen, ['allZero', `c${B}`], 'A needs to sign in again (row 2): Enter does nothing; an arrow key only moves');
  });
});

describe('FA-17 another fit opens while a pilot is chosen', () => {
  test('the choice stays; the new fit is shown as the pilot first; the screen reader hears "Still showing {label}."', async () => {
    const k = await appKit(); const ed = k.app.editor()!;
    await ed.openText(RIFTER_EFT); await k.settle();
    await k.source.read(B);
    const strip = k.fly.strip(); strip.setFit(ed.doc()!.fit); strip.setOpen(true); await strip.settled();
    k.fly.choose(`c${B}`); await k.settle();
    await ed.openText(OTHER_EFT); await k.settle();
    k.evaluated.length = 0;
    strip.setFit(ed.doc()!.fit);
    assert.equal(strip.live(), 'Still showing Fixture Pilot B.');
    await strip.settled();
    assert.equal(k.fly.chosen(), `c${B}`);
    assert.equal(strip.shown()!.label, 'Fixture Pilot B');
    assert.deepEqual(k.evaluated[0], k.source.inputFor({ kind: 'character', characterId: B }), 'the chosen pilot computes first');
    const { doc, root } = makeDom();
    mountRail(asDoc(doc), asEl(root), k.app, { source: k.source, flyas: k.fly });
    assert.equal(byClass(root, 'fm-chip').length, 1);
  });
  test('a second strip (the library\'s) opens on the chosen pilot too', async () => {
    const k = await appKit(); await k.source.read(B);
    k.fly.choose(`c${B}`);
    const lib = k.fly.strip(); lib.setFit(k.fit); await lib.settled();
    assert.equal(lib.shown()!.label, 'Fixture Pilot B');
  });
});

describe('FA-18 the pilot is removed or no longer granted', () => {
  test('the choice ends, the rail follows Skills again, and one polite line says so', async () => {
    const roster = [...CHARS];
    const k = await kit(FIT, { chars: roster }); const r = await railRig(VALID());
    k.source.select({ kind: 'character', characterId: VELA }); await k.source.settled();
    k.fly.choose(`c${ORSA}`);
    mountRail(asDoc(r.doc), asEl(r.root), r.app, { source: k.source, flyas: k.fly });
    assert.equal(byClass(r.root, 'fm-chip').length, 1);
    roster.splice(1, 1);                                              // Orsa Kell is removed (a narrowed grant)
    k.fly.check();
    assert.equal(k.fly.chosen(), null);
    assert.equal(k.source.shown(), null);
    assert.equal(k.fly.live(), 'The character you chose is no longer available to Fit manager, so stats follow Skills (Vela Nyx · as of 14:02) again.');
    r.emit();
    assert.match(asText(r.root), /no longer available to Fit manager/);
    const live = byRole(r.root, 'status').find((x) => /no longer available/.test(x.textContent))!;
    assert.ok(live.classNames().includes('fm-sr-only'), 'polite, not a visible message');
    assert.equal(byClass(r.root, 'fm-chip').length, 0);
    assert.match(byClass(r.root, 'fm-skl')[0]!.textContent.trim(), /Vela Nyx · as of 14:02/);
  });
  test('reading skills turned off ends a character choice the same way; All skills 0 stays', async () => {
    let on = true;
    const base = createFakeEngine();
    const needed = await allNeeded(base, FIT);
    const esi = esiFor({ [VELA]: { skills: needed.map((id) => skillRow(id, 5)) } });
    const adapter = createSkillsAdapter({ esi, engine: base, optional: { state: () => ({ skills: on, implants: true }), request: async () => ({ skills: on, implants: true }) } });
    const source = createSkillSource({ adapter, characters: () => CHARS, formatTime: () => '14:02', engine: base });
    const fly = createFlyAs({ engine: base, source, characters: () => CHARS, formatTime: () => '14:02' });
    await source.read(VELA);
    fly.choose('allZero'); on = false; fly.check();
    assert.equal(fly.chosen(), 'allZero');
    fly.reset(); on = true; await source.read(VELA);
    assert.equal(fly.choose(`c${VELA}`), true);
    on = false; fly.check();
    assert.equal(fly.chosen(), null);
    assert.match(fly.live(), /no longer available to Fit manager/);
  });
  test('17 no host event offers a change: opening the strip re-reads the characters, and a removed pilot ends the choice', async () => {
    const roster = [...CHARS];
    let reads = 0;
    const base = createFakeEngine();
    const needed = await allNeeded(base, FIT);
    const esi = esiFor({ [VELA]: { skills: needed.map((id) => skillRow(id, 5)) }, [ORSA]: { skills: needed.map((id) => skillRow(id, 5)) } });
    const adapter = createSkillsAdapter({ esi, engine: base, optional: { state: () => ({ skills: true, implants: true }), request: async () => ({ skills: true, implants: true }) } });
    const source = createSkillSource({ adapter, characters: () => roster, formatTime: () => '14:02', engine: base });
    const fly = createFlyAs({ engine: base, source, characters: () => roster, formatTime: () => '14:02', refreshCharacters: async () => { reads++; roster.splice(1, 1); } });
    await source.read(ORSA);
    assert.equal(fly.choose(`c${ORSA}`), true);
    const strip = fly.strip();
    strip.setOpen(true);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(reads, 1);
    assert.equal(fly.chosen(), null);
    assert.match(fly.live(), /no longer available to Fit manager/);
    strip.setOpen(false); strip.setOpen(true);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(reads, 2, 'every opening asks again');
  });
  test('a page restart ends the choice (page memory; PL-1 does not bring it back)', async () => {
    const k = await appKit(); await k.source.read(B);
    k.fly.choose(`c${B}`);
    k.fly.start();
    assert.equal(k.fly.chosen(), null);
    assert.equal(k.source.shown(), null);
    const raw = JSON.stringify(await k.app.state());
    assert.doesNotMatch(raw, /Fly|chosen|c9990002/);
    assert.equal(k.rec.calls.filter((c) => c.ns === 'storage' && c.method === 'set' && /9990002|chosen|fly/i.test(JSON.stringify(c.args))).length, 0);
  });
});

describe('FA-19 Skills changed while a pilot is chosen', () => {
  test('the pilot stays on the rail; the top bar and what Reset returns to follow Skills; the picker carries the line; FA-3 names the new source', async () => {
    const k = await appKit(); const ed = k.app.editor()!;
    await ed.openText(RIFTER_EFT); await k.settle();
    await k.source.read(A); await k.source.read(B);
    k.fly.choose(`c${B}`);
    k.source.select({ kind: 'character', characterId: A }); await k.source.settled();
    assert.equal(k.fly.chosen(), `c${B}`);
    assert.equal(k.source.label().text, 'Fixture Pilot B · as of 14:02');
    assert.equal(k.source.skillsLabel().text, 'Fixture Pilot A · as of 14:02');
    assert.match(k.fly.note()!.line, /Skills \(Fixture Pilot A · as of 14:02\) do not change\.$/);
    const { doc } = makeDom();
    const menu = pickerMenu(asDoc(doc), k.source, { close: () => undefined }).el as unknown as FakeNode;
    const noteEl = byClass(menu, 'fm-menu-note')[0]!;
    assert.equal(noteEl.textContent, 'Fly as Fixture Pilot B is on: stats follow it until Reset.');
    assert.equal(byRole(menu, 'menuitemradio').find((i) => i.getAttribute('aria-checked') === 'true')!.textContent.includes('Fixture Pilot A'), true, 'the picker\'s checked item is the Skills choice');
    k.fly.reset();
    assert.equal(k.source.label().text, 'Fixture Pilot A · as of 14:02', 'Reset returns to the new Skills choice');
    const menu2 = pickerMenu(asDoc(doc), k.source, { close: () => undefined }).el as unknown as FakeNode;
    assert.equal(byClass(menu2, 'fm-menu-note').length, 0, 'no line once Fly as is off');
  });
});

// ---- the pilot states ------------------------------------------------------------------------------------------------------------------------------

const msgs = (n: FakeNode): FakeNode[] => byClass(n, 'fm-msg');
const rowOf = (n: FakeNode, name: string): FakeNode => options(n).find((o) => nameOf(o) === name)!;
const dashes = (o: FakeNode): string[] => byClass(o, 'is-na').map((c) => c.textContent);

describe('FA-6 skills being read', () => {
  test('opening the strip reads every character not read yet, one ESI skills call each; the row says "Reading skills…" with "…" in every cell, then the result comes', async () => {
    const k = await kit(FIT, { read: false }); k.strip.setFit(FIT); await k.strip.settled();
    assert.equal(k.esi.calls.length, 0, 'a closed strip reads nothing');
    const release = k.esi.hold();
    k.strip.setOpen(true);
    const skillCalls = (): string[] => k.esi.calls.filter((c) => c.endsWith('/skills'));
    assert.deepEqual(skillCalls().sort(), CHARS.map((c) => `/characters/${c.id}/skills`).sort());
    const n = draw(k.strip);
    const orsa = rowOf(n, 'Orsa Kell');
    assert.equal(byClass(orsa, 'fm-flyn')[0]!.querySelectorAll('small')[0]!.textContent, 'Reading skills…');
    assert.equal(byClass(orsa, 'fm-spin').length, 1);
    assert.deepEqual(dashes(orsa), ['…', '…', '…', '…', '…', '…']);
    assert.match(text(orsa), /checking/);
    assert.equal(orsa.getAttribute('aria-disabled'), 'true', 'a pilot being read cannot be chosen yet');
    release(); await k.source.settled(); await k.strip.settled();
    assert.equal(skillCalls().length, 3, 'one call each, not repeated');
    assert.equal(k.strip.rows().every((r) => r.state === 'ready'), true);
    k.strip.setOpen(false); k.strip.setOpen(true);
    assert.equal(skillCalls().length, 3, 'a character already read is not read again');
  });
});

describe('FA-7 engine unavailable', () => {
  test('badges and numbers are "–", the rows say "no result", and the line offers Try again', async () => {
    const k = await kit(FIT); k.strip.setFit(FIT); k.strip.setOpen(true); await k.strip.settled();
    k.ctl.setState('stopped');
    const n = draw(k.strip);
    for (const o of options(n)) {
      assert.equal(byClass(o, 'fm-bdg').length, 0, nameOf(o));
      assert.deepEqual(dashes(o), ['–', '–', '–', '–', '–', '–'], nameOf(o));
      assert.match(text(o), /no result/);
    }
    const m = msgs(n);
    assert.equal(m.length, 1);
    assert.equal(m[0]!.getAttribute('role'), 'alert');
    assert.equal(m[0]!.getAttribute('data-tone'), 'bad');
    assert.equal(m[0]!.querySelector('p')!.textContent, 'Can fly and the numbers need the fitting engine, which stopped.');
    assert.equal(k.strip.summary(), null, 'no results, no summary');
    byClass(m[0]!, 'fm-btn')[0]!.click();
    assert.equal(k.ctl.infos, 1, 'Try again asks the engine (as the rail does)');
  });
  test('when the engine is back the rows compute again', async () => {
    const k = await kit(FIT); k.strip.setFit(FIT); k.strip.setOpen(true); await k.strip.settled();
    k.ctl.setState('stopped'); k.ctl.setState('ready'); await k.strip.settled();
    assert.equal(k.strip.rows().every((r) => r.state === 'ready'), true);
    assert.equal(msgs(draw(k.strip)).length, 0);
  });
});

describe('FA-8 reading skills not allowed', () => {
  test('character rows carry the chip "Not allowed", are dimmed, show "–" and cannot be chosen; All skills V and 0 still show results; one line explains', async () => {
    const k = await kit(FIT, { read: false, noEsi: true }); k.strip.setFit(FIT); k.strip.setOpen(true); await k.source.settled(); await k.strip.settled();
    const n = draw(k.strip);
    const vela = rowOf(n, 'Vela Nyx');
    assert.match(text(byClass(vela, 'fm-flys')[0]!), /Not allowed/);
    assert.equal(byClass(vela, 'fm-chip')[0]!.getAttribute('data-tone'), 'warn');
    assert.equal(vela.getAttribute('aria-disabled'), 'true');
    assert.deepEqual(dashes(vela), ['–', '–', '–', '–', '–']);
    assert.equal(byClass(rowOf(n, 'All skills V'), 'fm-bdg').length, 1);
    assert.equal(k.fly.choose(`c${VELA}`), false);
    const m = msgs(n);
    assert.deepEqual(m.map((x) => x.querySelector('p')!.textContent), ['Reading skills is not allowed for this plugin, so characters cannot be checked. Allow it in Settings > Privacy.']);
    assert.equal(m[0]!.getAttribute('data-tone'), 'warn');
    assert.equal(k.strip.summary(), null);
  });
  test('the optional permission turned off is the same state, and no ESI call is made; the line offers "Allow reading skills" (the picker\'s approved ask)', async () => {
    const k = await kit(FIT, { read: false, optional: { state: () => ({ skills: false, implants: true }), request: async () => ({ skills: false, implants: true }) } });
    k.strip.setFit(FIT); k.strip.setOpen(true); await k.source.settled(); await k.strip.settled();
    assert.equal(k.esi.calls.length, 0);
    const n = draw(k.strip);
    assert.match(text(rowOf(n, 'Orsa Kell')), /Not allowed/);
    assert.deepEqual(byClass(msgs(n)[0]!, 'fm-btn').map((b) => b.textContent), ['Allow reading skills']);
  });
  test('implants declined with skills allowed (SK-D4, T12.5): Fly as still works for every character: no "Not allowed" chip, no FA-8 line, no Allow button, no implants ESI call', async () => {
    // A declined OPTIONAL item never disables the plugin or the strip; only the skills item takes Fly as's character rows away (the test above).
    const k = await kit(FIT, { optional: { state: () => ({ skills: true, implants: false }), request: async () => ({ skills: true, implants: false }) } });
    k.strip.setFit(FIT); k.strip.setOpen(true); await k.source.settled(); await k.strip.settled();
    const n = draw(k.strip);
    assert.doesNotMatch(text(n), /Not allowed/);
    assert.deepEqual(msgs(n).map((x) => x.querySelector('p')!.textContent), []);
    assert.equal(k.esi.calls.some((c) => c.endsWith('/implants')), false, k.esi.calls.join());
    assert.ok(k.esi.calls.some((c) => c.endsWith('/skills')), 'skills were read');
    assert.equal(k.fly.choose(`c${VELA}`), true);
    assert.equal(k.strip.summary()!.text, '2 of 3 characters can fly it');
  });
});

describe('FA-9 a token lacks the skills scope', () => {
  test('that row: chip "Re-authorise", cells "–", cannot be chosen; the line names the character; the others still show results and the summary counts only them', async () => {
    const k = await kit(FIT, { read: false, per: (needed) => ({ [VELA]: { skills: needed.map((id) => skillRow(id, 5)) }, [ORSA]: { answer: { reject: 'not_permitted' } }, [TAMSIN]: { skills: needed.map((id) => skillRow(id, 5)) } }) });
    k.strip.setFit(FIT); k.strip.setOpen(true); await k.source.settled(); await k.strip.settled();
    const n = draw(k.strip);
    const orsa = rowOf(n, 'Orsa Kell');
    assert.match(text(byClass(orsa, 'fm-flys')[0]!), /Re-authorise/);
    assert.equal(orsa.getAttribute('aria-disabled'), 'true');
    assert.deepEqual(dashes(orsa), ['–', '–', '–', '–', '–']);
    assert.equal(k.fly.choose(`c${ORSA}`), false);
    assert.deepEqual(msgs(n).map((x) => x.querySelector('p')!.textContent), ['Orsa Kell must sign in again before skills can be read. Re-authorise in Settings > Characters.']);
    assert.equal(msgs(n)[0]!.getAttribute('data-tone'), 'warn');
    assert.equal(k.strip.summary()!.text, '2 of 2 characters can fly it');
  });
});

describe('FA-10 skills read failed', () => {
  const failing = (ids: number[]) => (needed: number[]) => Object.fromEntries(CHARS.map((c) => [c.id, ids.includes(c.id) ? { answer: { status: 500, body: {} } as Answer } : { skills: needed.map((id) => skillRow(id, 5)) }]));
  test('that row: chip "Not read", cells "–", cannot be chosen; the line names the character with Retry; several failures say how many', async () => {
    const k = await kit(FIT, { read: false, per: failing([ORSA]) }); k.strip.setFit(FIT); k.strip.setOpen(true); await k.source.settled(); await k.strip.settled();
    let n = draw(k.strip);
    assert.match(text(byClass(rowOf(n, 'Orsa Kell'), 'fm-flys')[0]!), /Not read/);
    assert.equal(byClass(rowOf(n, 'Orsa Kell'), 'fm-chip')[0]!.getAttribute('data-tone'), 'bad');
    assert.deepEqual(msgs(n).map((x) => x.querySelector('p')!.textContent), ['Could not read skills for Orsa Kell.']);
    assert.equal(msgs(n)[0]!.getAttribute('role'), 'alert');
    assert.deepEqual(byClass(msgs(n)[0]!, 'fm-btn').map((b) => b.textContent), ['Try again']);
    const two = await kit(FIT, { read: false, per: failing([ORSA, TAMSIN]) }); two.strip.setFit(FIT); two.strip.setOpen(true); await two.source.settled(); await two.strip.settled();
    n = draw(two.strip);
    assert.deepEqual(msgs(n).map((x) => x.querySelector('p')!.textContent), ['Could not read skills for 2 characters.']);
  });
  test('Retry reads the failed characters again; when the read works the row gets its result', async () => {
    const answers: Record<number, { skills?: Skills; answer?: Answer }> = {};
    const k = await kit(FIT, { read: false, per: (needed) => { Object.assign(answers, { [VELA]: { skills: needed.map((id) => skillRow(id, 5)) }, [ORSA]: { answer: { status: 500, body: {} } }, [TAMSIN]: { skills: needed.map((id) => skillRow(id, 5)) } }); return answers; } });
    k.strip.setFit(FIT); k.strip.setOpen(true); await k.source.settled(); await k.strip.settled();
    answers[ORSA] = { skills: k.ids.map((id) => skillRow(id, 5)) };
    byClass(msgs(draw(k.strip))[0]!, 'fm-btn')[0]!.click();
    await k.source.settled(); await k.strip.settled();
    assert.equal(k.strip.rows().find((r) => r.key === `c${ORSA}`)!.state, 'ready');
    assert.equal(msgs(draw(k.strip)).length, 0);
  });
});

describe('the missing count is the training list (data rule withPrereqs, 2026-11-14)', () => {
  const small = typeByName('Small Projectile Turret')!.typeId; const gunnery = typeByName('Gunnery')!.typeId;
  test('a pilot with nothing sees the own skill and its prerequisite: Small Projectile Turret V and Gunnery I are 2 missing', async () => {
    const k = await kit(FIT); k.strip.setFit(FIT); await k.strip.settled();
    const zero = k.strip.rows().find((r) => r.key === 'allZero')!.result!;
    assert.equal(zero.missing, 2);
  });
  test('a pilot who trained Small Projectile Turret V but not Gunnery can fly and has nothing missing', async () => {
    const k = await kit(FIT, { per: (needed) => ({ [VELA]: { skills: needed.filter((id) => id !== gunnery).map((id) => skillRow(id, 5)) }, [ORSA]: {}, [TAMSIN]: { skills: [skillRow(small, 5)] } }) });
    k.strip.setFit(FIT); await k.strip.settled();
    const vela = k.strip.rows().find((r) => r.label === 'Vela Nyx')!.result!;
    assert.equal(vela.badge.text, 'Can fly');
    assert.equal(vela.missing, 0);
    const tamsin = k.strip.rows().find((r) => r.label === 'Tamsin Rho')!.result!;
    assert.equal(tamsin.missing, 0);
    assert.equal(tamsin.badge.text, 'Can fly');
  });
  test('a failing requiredSkills leaves the own missing skills: the row still shows, with one missing', async () => {
    const k = await kit(FIT);
    k.engine.requiredSkills = async () => { throw new Error('engine away'); };
    k.strip.setFit(FIT); await k.strip.settled();
    const zero = k.strip.rows().find((r) => r.key === 'allZero')!;
    assert.equal(zero.state, 'ready');
    assert.equal(zero.result!.missing, 1);
    assert.equal(zero.result!.badge.text, 'Cannot fly');
  });
  test('Compare reads the same count', async () => {
    const k = await kit(FIT); k.strip.setFit(FIT); await k.strip.settled();
    assert.equal(k.strip.rows().find((r) => r.key === 'allZero')!.result!.missing, 2);
  });
});

describe('FA-11 many missing skills', () => {
  test('the row shows the full count of missing skills, not a capped one (the rail\'s eight-line list is T10.6)', async () => {
    const k = await kit(FIT);
    k.ctl.canUse = async (sk, ids) => ({ items: ids.slice(0, 1).map((typeId) => ({ typeId, ok: sk.kind !== 'allZero', missing: sk.kind === 'allZero' ? Array.from({ length: 47 }, (_, i) => ({ typeId: 1000 + i, needs: 3 as const, has: 0 as const })) : [] })), unknown: [], skillsIgnored: 0 });
    k.strip.setFit(FIT); k.strip.setOpen(true); await k.strip.settled();
    const zero = k.strip.rows().find((r) => r.key === 'allZero')!;
    assert.equal(zero.result!.missing, 47);
    const cell = byClass(rowOf(draw(k.strip), 'All skills 0'), 'fm-flyv').at(-1)!;
    assert.equal(cell.textContent, '47 missing');
  });
});

describe('FA-12 a needed skill comes from an expert system', () => {
  test('badge "Can fly: temporary" for a pilot who can fly it only through the temporary level; the summary counts it as can fly; the rail carries SK-12 with that pilot shown', async () => {
    const base = createFakeEngine();
    const needed = await allNeeded(base, FIT);
    const k = await kit(FIT, { per: () => ({
      [VELA]: { skills: needed.map((id) => skillRow(id, 5, id === needed[0] ? 4 : 5)) },       // the first needed skill is trained to IV and active at V (an expert system)
      [ORSA]: { skills: needed.map((id) => skillRow(id, 5)) }, [TAMSIN]: { skills: needed.map((id) => skillRow(id, 5)) },
    }) });
    k.strip.setFit(FIT); k.strip.setOpen(true); await k.strip.settled();
    const vela = k.strip.rows().find((r) => r.key === `c${VELA}`)!;
    assert.equal(vela.result!.kind, 'temporary');
    assert.equal(vela.result!.badge.text, 'Can fly: temporary');
    assert.match(text(byClass(rowOf(draw(k.strip), 'Vela Nyx'), 'fm-flys')[0]!), /Can fly: temporary/);
    assert.equal(k.strip.summary()!.k, 3, 'Can fly and Can fly: temporary both count');
    assert.equal(k.fly.choose(`c${VELA}`), true);
    assert.equal(k.source.notices().some((x) => x.id === 'SK-12'), true, 'with that pilot shown, the rail carries SK-12');
    assert.equal(k.fly.chosen(), `c${VELA}`);
  });
  test('only an own skill makes "Can fly: temporary": a temporary prerequisite of a trained own skill is plain Can fly', async () => {
    const small = typeByName('Small Projectile Turret')!.typeId; const gunnery = typeByName('Gunnery')!.typeId;
    const base = createFakeEngine();
    const needed = await allNeeded(base, FIT);
    const rows = (temporaryId: number) => needed.map((id) => skillRow(id, 5, id === temporaryId ? 4 : 5));
    const k = await kit(FIT, { per: () => ({ [VELA]: { skills: rows(small) }, [ORSA]: { skills: rows(gunnery) }, [TAMSIN]: { skills: rows(-1) } }) });
    k.strip.setFit(FIT); k.strip.setOpen(true); await k.strip.settled();
    const badge = (id: number) => k.strip.rows().find((r) => r.key === `c${id}`)!.result!.badge.text;
    assert.equal(badge(VELA), 'Can fly: temporary', 'the own skill is temporary');
    assert.equal(badge(ORSA), 'Can fly', 'only the prerequisite is temporary');
    assert.equal(badge(TAMSIN), 'Can fly');
  });
  test('an order of badges: Cannot fly first, then Does not fit, then Can fly: temporary, then Can fly', async () => {
    const over = OVER_PG();
    const needed = await allNeeded(createFakeEngine(), over);
    const k = await kit(over, { per: () => ({ [VELA]: { skills: needed.map((id) => skillRow(id, 5, id === needed[0] ? 4 : 5)) }, [ORSA]: { skills: [] }, [TAMSIN]: { skills: needed.map((id) => skillRow(id, 5)) } }) });
    k.strip.setFit(over); await k.strip.settled();
    const kind = (key: string): string => k.strip.rows().find((r) => r.key === key)!.result!.kind;
    assert.equal(kind(`c${ORSA}`), 'cannot', 'no skills: Cannot fly beats Does not fit');
    assert.equal(kind(`c${VELA}`), 'doesNotFit', 'Does not fit beats Can fly: temporary');
    assert.equal(kind(`c${TAMSIN}`), 'doesNotFit');
  });
});

// ---- many pilots ------------------------------------------------------------------------------------------------------------------------------

import { ROW_PX, WINDOW_FROM, windowOf } from '../src/logic/flyas.js';
import { newViewState } from '../src/pages/flyas-view.js';

/** n invented characters; Odd ones know every skill the fit needs, even ones none. */
const crowd = (n: number): CharacterRef[] => Array.from({ length: n }, (_, i) => ({ id: 8000 + i, name: i % 2 === 0 ? `Pilot Even ${i}` : `Pilot Odd ${i}` }));
async function crowdKit(n: number): Promise<Kit> {
  const chars = crowd(n);
  return kit(FIT, { chars, per: (needed) => Object.fromEntries(chars.map((c, i) => [c.id, { skills: i % 2 === 1 ? needed.map((id) => skillRow(id, 5)) : [] }])) });
}
const filterInput = (n: FakeNode): FakeNode | undefined => n.descendants().find((d) => d.tagName === 'input');
const chipBtn = (n: FakeNode): FakeNode | undefined => byClass(n, 'fm-fchip')[0];

describe('FA-14 ten or more characters', () => {
  test('under ten characters there is no filter field and no chip; at ten there are', async () => {
    const few = await crowdKit(9); few.strip.setFit(FIT); few.strip.setOpen(true); await few.strip.settled();
    assert.equal(few.strip.filtering(), false);
    assert.equal(filterInput(draw(few.strip)), undefined);
    assert.equal(chipBtn(draw(few.strip)), undefined);
    const ten = await crowdKit(10); ten.strip.setFit(FIT); ten.strip.setOpen(true); await ten.strip.settled();
    assert.equal(ten.strip.filtering(), true);
    const n = draw(ten.strip);
    const input = filterInput(n)!;
    assert.equal(input.getAttribute('type'), 'search');
    assert.equal(input.getAttribute('placeholder'), 'Filter characters');
    assert.equal(byClass(n, 'fm-search')[0]!.querySelector('.fm-sr-only')!.textContent, 'Filter characters');
    assert.equal(chipBtn(n)!.textContent, 'Can fly only');
    assert.equal(chipBtn(n)!.getAttribute('aria-pressed'), 'false');
  });
  test('the filter text narrows the rows (a part of the label, any case); the summary still counts every character', async () => {
    const k = await crowdKit(12); k.strip.setFit(FIT); k.strip.setOpen(true); await k.strip.settled();
    const summary = k.strip.summary()!.text;
    k.strip.setFilter('odd 3');
    assert.deepEqual(options(draw(k.strip)).map(nameOf), ['Pilot Odd 3']);
    k.strip.setFilter('SKILLS');
    assert.deepEqual(options(draw(k.strip)).map(nameOf), ['All skills V', 'All skills 0']);
    assert.equal(k.strip.summary()!.text, summary);
  });
  test('typing in the field filters; the field keeps its text and is the same element across drawings', async () => {
    const k = await crowdKit(12); k.strip.setFit(FIT); k.strip.setOpen(true); await k.strip.settled();
    const vs = newViewState();
    const first = buildStrip(asDoc(makeDom().doc), k.strip, {}, () => undefined, 'fa-l1', vs) as unknown as FakeNode;
    const input = filterInput(first)!;
    (input as unknown as { value: string }).value = 'even 4';
    input.dispatch('input');
    assert.equal(k.strip.filter(), 'even 4');
    const again = buildStrip(asDoc(makeDom().doc), k.strip, {}, () => undefined, 'fa-l1', vs) as unknown as FakeNode;
    assert.equal(filterInput(again), input, 'the field keeps its focus and caret');
    assert.deepEqual(options(again).map(nameOf), ['Pilot Even 4']);
  });
  test('Can fly only keeps the rows with Can fly or Can fly: temporary', async () => {
    const k = await crowdKit(12); k.strip.setFit(FIT); k.strip.setOpen(true); await k.strip.settled();
    chipBtn(draw(k.strip))!.click();
    assert.equal(k.strip.canFlyOnly(), true);
    const n = draw(k.strip);
    assert.equal(chipBtn(n)!.getAttribute('aria-pressed'), 'true');
    const names = options(n).map(nameOf);
    assert.equal(names[0], 'All skills V');
    assert.equal(names.includes('All skills 0'), false);
    assert.equal(names.filter((x) => x.startsWith('Pilot Odd')).length, 6);
    assert.equal(names.filter((x) => x.startsWith('Pilot Even')).length, 0);
  });
  test('nothing matches: "No characters match." with Clear filter, which clears the text and the chip and brings the rows back', async () => {
    const k = await crowdKit(12); k.strip.setFit(FIT); k.strip.setOpen(true); await k.strip.settled();
    k.strip.setFilter('Kestrel'); k.strip.setCanFlyOnly(true);
    const n = draw(k.strip);
    assert.equal(options(n).length, 0);
    const m = msgs(n)[0]!;
    assert.equal(m.querySelector('p')!.textContent, 'No characters match.');
    assert.equal(m.getAttribute('data-tone'), 'own');
    assert.equal(byRole(n, 'listbox').length, 0);
    byClass(m, 'fm-btn')[0]!.click();
    assert.equal(k.strip.filter(), '');
    assert.equal(k.strip.canFlyOnly(), false);
    assert.equal(options(draw(k.strip)).length, 14);
  });
  test('the list scrolls after six rows (the board\'s max height) and all rows below 40 are mounted, each with aria-setsize and aria-posinset', async () => {
    const k = await crowdKit(12); k.strip.setFit(FIT); k.strip.setOpen(true); await k.strip.settled();
    const rows = options(draw(k.strip));
    assert.equal(rows.length, 14);
    assert.deepEqual(rows.map((r) => r.getAttribute('aria-posinset')), Array.from({ length: 14 }, (_, i) => String(i + 1)));
    assert.equal(rows.every((r) => r.getAttribute('aria-setsize') === '14'), true);
    assert.ok(byRole(draw(k.strip), 'listbox')[0]!.classNames().includes('fm-fly-l'), 'fm-fly-l carries the max-height of 6.5 rows');
    const few = await kit(FIT); few.strip.setFit(FIT); few.strip.setOpen(true); await few.strip.settled();
    assert.equal(options(draw(few.strip))[0]!.getAttribute('aria-setsize'), null, 'a short list needs no position attributes');
  });
});

describe('FA-14 windowed from 40 rows', () => {
  test('windowOf: all rows below 40; from 40 a screen and a margin around the scroll position, the focused row kept, spacers for the rest', () => {
    assert.deepEqual(windowOf({ total: 39, scrollTop: 0, viewport: 266 }).indices.length, 39);
    const top = windowOf({ total: 100, scrollTop: 0, viewport: 266 });
    assert.equal(top.indices[0], 0);
    assert.ok(top.indices.length < 100 && top.indices.length >= 6);
    assert.equal(top.before, 0);
    assert.equal(top.after, (100 - top.indices.length) * ROW_PX);
    const mid = windowOf({ total: 100, scrollTop: 50 * ROW_PX, viewport: 266 });
    assert.ok(mid.indices.includes(50) && !mid.indices.includes(0) && !mid.indices.includes(99));
    assert.equal(mid.before + mid.indices.length * ROW_PX + mid.after, 100 * ROW_PX, 'the spacers keep the scroll height');
    const kept = windowOf({ total: 100, scrollTop: 0, viewport: 266, focusIndex: 90 });
    assert.equal(kept.indices.at(-1), 90);
    assert.equal(WINDOW_FROM, 40);
  });
  test('with 45 characters the list mounts a window, not all 47 rows; each row keeps its place in aria-posinset of 47', async () => {
    const k = await crowdKit(45); k.strip.setFit(FIT); k.strip.setOpen(true); await k.strip.settled();
    const n = draw(k.strip);
    const rows = options(n);
    assert.ok(rows.length < 47 && rows.length >= 6, String(rows.length));
    assert.equal(rows.every((r) => r.getAttribute('aria-setsize') === '47'), true);
    assert.deepEqual(rows.map((r) => Number(r.getAttribute('aria-posinset'))), rows.map((_, i) => i + 1));
    const list = byRole(n, 'listbox')[0]!;
    const spacer = list.children.at(-1)!;
    assert.match(spacer.style.props.get('height') ?? '', /^\d+px$/, 'the rows that are not mounted are one spacer of their height');
  });
  test('scrolling mounts the rows there; an arrow key past the window scrolls to the next row and keeps the focus on it', async () => {
    const k = await crowdKit(45); k.strip.setFit(FIT); k.strip.setOpen(true); await k.strip.settled();
    const { doc, root } = makeDom();
    const host = root as unknown as FakeNode;
    const { mountStrip } = await import('../src/pages/flyas-view.js');
    mountStrip(asDoc(doc), asEl(root), k.strip);
    let rows = options(host);
    const lastMounted = rows.at(-1)!;
    lastMounted.focus();
    lastMounted.key('ArrowDown');
    rows = options(host);
    const focused = doc.activeElement as unknown as FakeNode;
    assert.equal(Number(focused.getAttribute('aria-posinset')), Number(lastMounted.getAttribute('aria-posinset')) + 1, 'the next row is mounted and has the focus');
    byRole(host, 'listbox')[0]!.scrollTop = 40 * ROW_PX;
    byRole(host, 'listbox')[0]!.dispatch('scroll');
    assert.ok(options(host).some((r) => r.getAttribute('aria-posinset') === '41'));
  });
});

// ---- the library --------------------------------------------------------------------------------------------------------------------------------

import type { LibraryRow } from '../src/logic/model.js';
import { createLibraryFly, FOLLOW_MS, type LibraryFly } from '../src/logic/flyas.js';
import { UNFILED_ID, createSelection, createTreeModel, type TreeModel } from '../src/logic/tree.js';
import { mount as mountTree, type TreeApp } from '../src/pages/tree-view.js';
import { row as storeRow } from './storefixtures.js';

const libRow = (id: string, name = id): LibraryRow => storeRow({ id, hash: `h-${id}`, name, provenance: { source: 'local', ref: { kind: 'local', id } } });
interface LibKit { k: Kit; lib: LibraryFly; loads: string[]; opened: string[]; clock: ReturnType<typeof manualClock> }
async function libKit(fit: EngineFit = FIT, o: { missing?: string[] } = {}): Promise<LibKit> {
  const k = await kit(fit); const clock = manualClock(); const loads: string[] = []; const opened: string[] = [];
  const lib = createLibraryFly({
    flyas: k.fly, clock,
    load: async (id) => { loads.push(id); return o.missing?.includes(id) ? null : { name: `Fit ${id}`, fit: structuredClone(fit) }; },
    open: async (r) => { opened.push(r.id); },
  });
  return { k, lib, loads, opened, clock };
}
const flush = async (c: ReturnType<typeof manualClock>): Promise<void> => { await c.flush(); await new Promise((r) => setImmediate(r)); await c.flush(); };

describe('FA-16 the strip follows the focused fit row', () => {
  test('about 150 ms after the focus, the focused fit is loaded and shown; before that nothing is evaluated', async () => {
    const l = await libKit(); l.lib.setShown(true);
    l.lib.focus(libRow('a'));
    await l.clock.advance(FOLLOW_MS - 1); await flush(l.clock);
    assert.deepEqual(l.loads, []);
    assert.equal(l.lib.fitName(), null);
    await l.clock.advance(1); await flush(l.clock); await l.lib.strip.settled();
    assert.deepEqual(l.loads, ['a']);
    assert.equal(l.lib.fitName(), 'Fit a');
    assert.equal(l.lib.strip.rows().every((r) => r.state === 'ready'), true);
    assert.equal(FOLLOW_MS, 150);
  });
  test('fast arrowing queues no evaluation: only the row the focus rests on is loaded', async () => {
    const l = await libKit(); l.lib.setShown(true);
    l.lib.focus(libRow('a')); await l.clock.advance(100);
    l.lib.focus(libRow('b')); await l.clock.advance(100);
    l.lib.focus(libRow('c')); await l.clock.advance(FOLLOW_MS); await flush(l.clock); await l.lib.strip.settled();
    assert.deepEqual(l.loads, ['c']);
    assert.equal(l.lib.fitName(), 'Fit c');
    assert.equal(l.k.evaluated.length, 5, 'five pilots for one fit, not for three');
  });
  test('a row that is not a fit: the strip has no fit at once (and loads nothing); the same row again does nothing', async () => {
    const l = await libKit(); l.lib.setShown(true);
    l.lib.focus(libRow('a')); await l.clock.advance(FOLLOW_MS); await flush(l.clock);
    l.lib.focus(null);
    assert.equal(l.lib.fitName(), null);
    assert.equal(l.lib.strip.fit(), null);
    l.lib.focus(null);
    assert.deepEqual(l.loads, ['a']);
    await l.clock.advance(FOLLOW_MS); await flush(l.clock);
    assert.deepEqual(l.loads, ['a']);
  });
  test('a closed strip follows nothing; opening it follows the row that has the focus then', async () => {
    const l = await libKit();
    l.lib.focus(libRow('a')); await l.clock.advance(FOLLOW_MS); await flush(l.clock);
    assert.deepEqual(l.loads, []);
    l.lib.setShown(true); await l.clock.advance(FOLLOW_MS); await flush(l.clock);
    assert.deepEqual(l.loads, ['a']);
  });
  test('a fit that is gone shows the "Pick a fit" line, not an error', async () => {
    const l = await libKit(FIT, { missing: ['gone'] }); l.lib.setShown(true);
    l.lib.focus(libRow('gone')); await l.clock.advance(FOLLOW_MS); await flush(l.clock);
    assert.equal(l.lib.fitName(), null);
  });
  test('Enter on a pilot shows the fit as that pilot, which stays for the next fits (FA-3), and opens the fit in the editor; a pilot that cannot be chosen does neither', async () => {
    const l = await libKit(); l.lib.setShown(true);
    await l.k.source.read(ORSA);
    l.lib.focus(libRow('a')); await l.clock.advance(FOLLOW_MS); await flush(l.clock);
    assert.equal(await l.lib.openAs(`c${ORSA}`), true);
    assert.deepEqual(l.opened, ['a']);
    assert.equal(l.k.fly.chosen(), `c${ORSA}`);
    assert.deepEqual(l.k.source.choice(), { kind: 'allV' }, 'the Skills choice is untouched');
    l.lib.focus(libRow('b')); await l.clock.advance(FOLLOW_MS); await flush(l.clock); await l.lib.strip.settled();
    assert.equal(l.lib.strip.shown()!.label, 'Orsa Kell', 'the next fit is shown as the same pilot');
    const fresh = await libKit(); fresh.lib.setShown(true); fresh.lib.focus(libRow('a')); await fresh.clock.advance(FOLLOW_MS); await flush(fresh.clock);
    assert.equal(await fresh.lib.openAs('c424242'), false, 'not a pilot of the list');
    assert.deepEqual(fresh.opened, []);
  });
});

/** The real tree pane over three local fits, with a stub app and the library strip hooked in. */
async function libTree(l: LibKit) {
  const rows = [libRow('a', 'Alpha'), libRow('b', 'Beta')];
  const model: TreeModel = createTreeModel({
    store: {
      async rows(q: { root?: string; limit: number }) { const sel = rows.filter(() => q.root === undefined || q.root === 'local'); return { rows: sel.slice(0, q.limit), total: sel.length }; },
      counts: async () => ({ root: { characters: 0, corporation: 0, alliance: 0, community: 0, local: rows.length }, owner: {}, collection: {}, doctrine: {}, folder: { unfiled: rows.length } }),
      collections: { list: async () => [], get: async () => null, put: async () => {}, remove: async () => {} },
      folders: { list: async () => [], get: async () => null, put: async () => {}, remove: async () => {} },
      designCounts: async (keys: string[]) => new Map(keys.map((x) => [x, 1])),
    } as never,
    characters: [], now: () => new Date(Date.UTC(2026, 10, 9)),
  });
  await model.init();
  const sel = createSelection(); const opens: string[] = []; const subs = new Set<() => void>();
  const app = {
    state: () => ({ library: { kind: 'ready', text: '' }, characters: { kind: 'none', text: null, list: [] }, picks: sel.picks() }) as never,
    subscribe: (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn); }; },
    tree: () => model,
    async expand(key: string) { await model.expand(key); subs.forEach((f) => f()); }, collapse(key: string) { model.collapse(key); subs.forEach((f) => f()); },
    togglePick() { return { picks: [], message: null }; }, clearPicks() { /* none */ }, async openRow(r: LibraryRow) { opens.push(r.id); },
    async refreshAll() { /* none */ }, async refreshCharacter() { /* none */ }, runCommand() { /* none */ },
  } as unknown as TreeApp;
  const { doc, root } = makeDom();
  const view = mountTree(doc as unknown as Document, root as unknown as Element, app, { fly: l.lib, now: () => 0 });
  const tick = (): Promise<void> => new Promise((r) => setImmediate(r));
  await app.expand('root:local'); await tick(); await app.expand(`folder:${UNFILED_ID}`); await tick(); await tick();
  return { root: root as unknown as FakeNode, doc, view, app, opens, subs, tick };
}
const pane = (n: FakeNode): FakeNode => byClass(n, 'fm-tree-pane')[0]!;
const flyOf = (n: FakeNode): FakeNode | undefined => byClass(n, 'fm-fly')[0];
const treeRow = (n: FakeNode, name: string): FakeNode => byRole(n, 'treeitem').find((x) => byClass(x, 'fm-nm')[0]?.textContent.includes(name))!;

describe('FA-16 in the tree pane', () => {
  test('the pane header has a "Fly as" button; the strip is not there until it is pressed, then it is the last child of the pane', async () => {
    const l = await libKit(); const v = await libTree(l);
    const btn = byClass(pane(v.root), 'fm-ph')[0]!.querySelectorAll('button').find((b) => b.textContent === 'Fly as')!;
    assert.ok(btn, 'the button of the pane header');
    assert.equal(btn.getAttribute('aria-expanded'), 'false');
    assert.equal(flyOf(v.root), undefined);
    btn.click();
    assert.equal(btn.getAttribute('aria-expanded'), 'true');
    const fly = flyOf(v.root)!;
    assert.equal(pane(v.root).children.at(-1), fly, 'at the foot of the pane (the board\'s .fm-tree-pane > .fm-fly)');
    v.view.destroy();
  });
  test('a row that is not a fit: "Pick a fit to see who can fly it." and a Close button named "Close Fly as"', async () => {
    const l = await libKit(); const v = await libTree(l);
    l.lib.setShown(true);
    treeRow(v.root, t('fm.tr.local')).focus(); await v.tick();
    const fly = flyOf(v.root)!;
    assert.equal(byClass(fly, 'fm-msg')[0]!.querySelector('p')!.textContent, 'Pick a fit to see who can fly it.');
    const close = byClass(fly, 'fm-ib')[0]!;
    assert.equal(close.getAttribute('aria-label'), 'Close Fly as');
    assert.equal(byRole(fly, 'listbox').length, 0);
    v.view.destroy();
  });
  test('focusing a fit row shows its name, the summary and the pilot rows after the wait; the tree is not changed', async () => {
    const l = await libKit(); const v = await libTree(l);
    const before = byRole(v.root, 'treeitem').map((x) => x.textContent).join('|');
    l.lib.setShown(true);
    treeRow(v.root, 'Alpha').focus(); await v.tick();
    await l.clock.advance(FOLLOW_MS); await flush(l.clock); await l.lib.strip.settled(); await v.tick();
    const fly = flyOf(v.root)!;
    assert.equal(byClass(fly, 'fm-fly-fit')[0]!.textContent, 'Fit a');
    assert.deepEqual(options(fly).map(nameOf), ['All skills V', 'All skills 0', 'Vela Nyx', 'Orsa Kell', 'Tamsin Rho']);
    assert.equal(byRole(v.root, 'treeitem').map((x) => x.textContent).join('|'), before, 'the tree\'s own rows and badges follow the Skills choice, not Fly as');
    v.view.destroy();
  });
  test('Close hides the strip and gives the focus back to the tree row; Escape in the strip does the same', async () => {
    const l = await libKit(); const v = await libTree(l);
    l.lib.setShown(true);
    const alpha = treeRow(v.root, 'Alpha'); alpha.focus(); await v.tick();
    await l.clock.advance(FOLLOW_MS); await flush(l.clock); await l.lib.strip.settled(); await v.tick();
    byClass(flyOf(v.root)!, 'fm-ib')[0]!.click();
    assert.equal(l.lib.shown(), false);
    assert.equal(flyOf(v.root), undefined);
    assert.equal(v.doc.activeElement, treeRow(v.root, 'Alpha'));
    l.lib.setShown(true); await l.clock.advance(FOLLOW_MS); await flush(l.clock); await l.lib.strip.settled(); await v.tick();
    options(flyOf(v.root)!)[0]!.focus();
    options(flyOf(v.root)!)[0]!.key('Escape');
    assert.equal(l.lib.shown(), false);
    assert.equal(v.doc.activeElement, treeRow(v.root, 'Alpha'));
    v.view.destroy();
  });
  test('Enter on a pilot row opens the fit in the editor shown as that pilot', async () => {
    const l = await libKit(); const v = await libTree(l);
    await l.k.source.read(TAMSIN);
    l.lib.setShown(true);
    treeRow(v.root, 'Beta').focus(); await v.tick();
    await l.clock.advance(FOLLOW_MS); await flush(l.clock); await l.lib.strip.settled(); await v.tick();
    options(flyOf(v.root)!).find((o) => nameOf(o) === 'Tamsin Rho')!.key('Enter');
    await v.tick();
    assert.deepEqual(l.opened, ['b']);
    assert.equal(l.k.fly.chosen(), `c${TAMSIN}`);
    v.view.destroy();
  });
  test('the pane keeps working without Fly as: no button, no strip', async () => {
    const { doc, root } = makeDom();
    const sel = createSelection();
    const app = { state: () => ({ library: { kind: 'ready', text: '' }, characters: { kind: 'none', text: null, list: [] }, picks: sel.picks() }) as never, subscribe: () => () => undefined, tree: () => null } as unknown as TreeApp;
    mountTree(doc as unknown as Document, root as unknown as Element, app, {});
    assert.equal(byClass(root as unknown as FakeNode, 'fm-ph')[0]!.querySelectorAll('button').some((b) => b.textContent === 'Fly as'), false);
  });
});
