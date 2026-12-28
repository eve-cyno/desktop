// One contract suite for any EngineClient: it runs on the fake now (bottom of the file) and on the real `fit` namespace too.
// Names are the game's; ids are looked up through searchItems so the suite never hard-codes an id.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EngineClient, EngineFit, EsiFitting, FitSolvePolicy, ModuleState, SlotGroup } from '../src/engine/types.js';
import { createFakeEngine } from '../src/engine/fake.js';

export const RIFTER = `[Rifter, Rifter Brawler]
// doctrine: Frigate screen
// role: tackle

Damage Control II
Gyrostabilizer II
Gyrostabilizer II

1MN Afterburner II
Warp Scrambler II
Stasis Webifier II

200mm AutoCannon II, Hail S
200mm AutoCannon II, Hail S
200mm AutoCannon II, Hail S
Rocket Launcher II, Scourge Rocket

Small Capacitor Control Circuit I
Small Projectile Burst Aerator I
Small Core Defense Field Extender I


Hail S x400
Scourge Rocket x200
`;

export const HAWK = `[Hawk, Hawk Missile]

Ballistic Control System II
Damage Control II

1MN Afterburner II
Warp Scrambler II
Small Shield Extender II
Small Capacitor Booster II, Cap Booster 25

Light Missile Launcher II, Scourge Light Missile
Light Missile Launcher II, Scourge Light Missile
Light Missile Launcher II, Scourge Light Missile
Light Missile Launcher II, Scourge Light Missile

Small Warhead Calefaction Catalyst I
Small Warhead Calefaction Catalyst I
Small Core Defense Field Extender I

Scourge Light Missile x500
Cap Booster 25 x10
`;

export const TENGU = `[Tengu, Tengu Missiles]

Damage Control II
Magnetic Field Stabilizer II

Medium Shield Extender II
Medium Shield Extender II
Sensor Booster II

Heavy Missile Launcher II, Scourge Heavy Missile
Heavy Missile Launcher II, Scourge Heavy Missile
Heavy Missile Launcher II, Scourge Heavy Missile
Heavy Missile Launcher II, Scourge Heavy Missile
Heavy Missile Launcher II, Scourge Heavy Missile
Heavy Missile Launcher II, Scourge Heavy Missile
Small Energy Neutralizer II

Medium Core Defense Field Extender I
Medium Capacitor Control Circuit I

Tengu Defensive - Amplification Node
Tengu Offensive - Accelerated Ejection Bay
Tengu Core - Electronic Efficiency Gate
Tengu Propulsion - Fuel Catalyst

Hobgoblin II x3
Nanite Repair Paste x50
Low-grade Snake Alpha
`;

export const VEXOR = `[Vexor, Vexor Drones]
Hammerhead II x5
Hobgoblin I x2
`;

type Fit = EngineFit;
const without_implants = (f: EngineFit): EngineFit => ({ ...f, implants: [] });
const POLICY: FitSolvePolicy = { gates: [], baseline: 'flown', allowT2toT1: false, allowRigChanges: false, from: 'request' };
const OFFICER = "Tobias' Modified Heat Sink";
const ALL_V = { kind: 'allV' } as const;
const norm = (f: Fit): Fit => ({   // the losses of an EFT round trip: slot positions, mutation marks
  ...f,
  modules: f.modules.map((m) => { const { mutated: _m, ...rest } = m; return { ...rest, index: null }; }),
});

export function engineContract(label: string, factory: () => EngineClient | Promise<EngineClient>): void {
  const t = (name: string, fn: (e: EngineClient, id: (n: string) => Promise<number>) => Promise<void>): void => {
    test(`engine contract [${label}]: ${name}`, async () => {
      const e = await factory();
      const cache = new Map<string, number>();
      const id = async (n: string): Promise<number> => {
        if (!cache.has(n)) {
          const r = await e.searchItems({ query: n, limit: 50 });
          const row = r.items.find((i) => i.name === n);
          assert.ok(row, `item "${n}" is in the engine's table`);
          cache.set(n, row.typeId);
        }
        return cache.get(n)!;
      };
      await fn(e, id);
    });
  };
  const one = async (e: EngineClient, text: string): Promise<{ name: string; fit: Fit; comments: string[]; unresolved: Array<{ line: number; text: string }> }> => {
    const r = await e.parse(text);
    assert.equal(r.fits.length, 1);
    return r.fits[0];
  };
  const mod = (group: SlotGroup, typeId: number, extra: { chargeTypeId?: number; state?: ModuleState; index?: number | null } = {}): Fit['modules'][number] =>
    ({ group, index: extra.index ?? null, typeId, state: extra.state ?? 'online', ...(extra.chargeTypeId ? { chargeTypeId: extra.chargeTypeId } : {}) });

  t('parse reads the header, comments, slots, charges and cargo of a Rifter', async (e, id) => {
    const p = await one(e, RIFTER);
    assert.equal(p.name, 'Rifter Brawler');
    assert.equal(p.fit.hullTypeId, await id('Rifter'));
    assert.deepEqual(p.unresolved, []);
    assert.ok(p.comments.some((c) => c.includes('doctrine: Frigate screen')));
    assert.ok(p.comments.some((c) => c.includes('role: tackle')));
    const by = (g: SlotGroup): number => p.fit.modules.filter((m) => m.group === g).length;
    assert.deepEqual([by('high'), by('mid'), by('low'), by('rig')], [4, 3, 3, 3]);
    const hail = await id('Hail S');
    assert.equal(p.fit.modules.filter((m) => m.chargeTypeId === hail).length, 3);
    assert.deepEqual(p.fit.cargo.map((c) => [c.typeId, c.quantity]).sort(), [[hail, 400], [await id('Scourge Rocket'), 200]].sort());
    assert.deepEqual(p.fit.implants, []);
  });

  t('parse reads the Hawk, and the Tengu with subsystems, drones, cargo and an implant', async (e, id) => {
    const h = await one(e, HAWK);
    assert.equal(h.fit.hullTypeId, await id('Hawk'));
    assert.equal(h.fit.modules.length, 13);
    assert.equal(h.unresolved.length, 0);
    const g = await one(e, TENGU);
    assert.equal(g.fit.modules.filter((m) => m.group === 'subsystem').length, 4);
    assert.equal(g.fit.modules.filter((m) => m.group === 'high').length, 7);
    assert.deepEqual(g.fit.drones.map((d) => [d.typeId, d.quantity]), [[await id('Hobgoblin II'), 3]]);
    assert.deepEqual(g.fit.cargo.map((c) => [c.typeId, c.quantity]), [[await id('Nanite Repair Paste'), 50]]);
    assert.deepEqual(g.fit.implants, [await id('Low-grade Snake Alpha')]);
  });

  t('parse(render(x)) equals x, losing only slot positions and mutation marks', async (e) => {
    for (const text of [RIFTER, HAWK, TENGU, VEXOR]) {
      const p = await one(e, text);
      const back = await one(e, await e.render(p.fit, p.name));
      assert.deepEqual(norm(back.fit), norm(p.fit));
      assert.equal(back.name, p.name);
      assert.deepEqual(back.unresolved, []);
    }
  });

  t('render of a fit with positions and a mutated module still parses back (positions and mutation marks are the listed losses)', async (e, id) => {
    const ac = await id('200mm AutoCannon II');
    const fit: Fit = { hullTypeId: await id('Rifter'), modules: [{ ...mod('high', ac, { index: 2 }), mutated: true }, mod('high', ac, { index: 0 })], drones: [], cargo: [], implants: [] };
    const back = await one(e, await e.render(fit, 'Gaps'));
    assert.equal(back.name, 'Gaps');
    assert.equal(back.fit.modules.length, 2);
    assert.ok(back.fit.modules.every((m) => m.typeId === ac && !m.mutated));
  });

  t('parse: Name xN on a slot line expands, /OFFLINE and /OVERHEAT set the state, [MUTATED] is noted, placeholders are skipped', async (e, id) => {
    const p = await one(e, `[Rifter, States]
[Empty Low slot]
1MN Afterburner II /OFFLINE
Warp Scrambler II /OVERHEAT
[Empty Mid slot]
200mm AutoCannon II x2
200mm AutoCannon I [MUTATED]
`);
    const states = p.fit.modules.map((m) => [m.typeId, m.state]);
    assert.deepEqual(states.sort(), [
      [await id('1MN Afterburner II'), 'offline'], [await id('Warp Scrambler II'), 'overheat'],
      [await id('200mm AutoCannon II'), 'online'], [await id('200mm AutoCannon II'), 'online'], [await id('200mm AutoCannon I'), 'online'],
    ].sort());
    assert.deepEqual(p.unresolved, []);
  });

  t('parse: many fits in one text, each starting at its [Hull, Name] line; the name is everything after the first comma', async (e, id) => {
    const r = await e.parse(`${RIFTER}\n\n${HAWK}\n[Rifter, Name, with commas]\n1MN Afterburner II\n`);
    assert.deepEqual(r.fits.map((f) => f.name), ['Rifter Brawler', 'Hawk Missile', 'Name, with commas']);
    assert.equal(r.fits[2].fit.hullTypeId, await id('Rifter'));
    assert.ok(r.fits[1].comments.every((c) => !c.includes('Frigate screen')), 'comments stay with their own fit');
  });

  t('parse: unknown names go to unresolved with 1-based line numbers, known lines still parse', async (e) => {
    const p = await one(e, `[Rifter, Unknowns]
1MN Afterburner II
Totally Fake Module
Warp Scrambler II
`);
    assert.deepEqual(p.unresolved, [{ line: 3, text: 'Totally Fake Module' }]);
    assert.equal(p.fit.modules.length, 2);
  });

  // The EFT header rule of the real engine (cynod/internal/engine/parse.go, fit/eftlines.go), mirrored by src/logic/eftlines.ts.
  t('parse header rule: a bare [Title] line is not a header, a comment between fits stays with the next fit, the comma is required', async (e, id) => {
    const r = await e.parse(`[Title]\n// author: A\n[Rifter, X]\n1MN Afterburner II\n// author: B\n[Hawk, Y\nWarp Scrambler II\n`);
    assert.equal(r.fits.length, 2);
    assert.deepEqual(r.fits.map((f) => f.name), ['X', 'Y']);
    assert.equal(r.fits[0].fit.hullTypeId, await id('Rifter'));
    assert.equal(r.fits[1].fit.hullTypeId, await id('Hawk'));
    assert.deepEqual(r.fits[0].unresolved, [{ line: 1, text: '[Title]' }]);
    assert.deepEqual(r.fits[0].comments, ['author: A', 'author: B'], 'comments before the first header go to the first fit, later ones to the fit above them');
    assert.deepEqual(r.fits[1].comments, []);
    assert.deepEqual(r.fits.map((f) => f.line), [3, 6]);
  });

  t('parse header rule: a header may omit the closing bracket; text after it stays in the name (eftNameRE)', async (e, id) => {
    const r = await e.parse(`[Rifter, No bracket\n1MN Afterburner II\n[Hawk, Trailing] some text\nWarp Scrambler II\n`);
    assert.deepEqual(r.fits.map((f) => f.name), ['No bracket', 'Trailing] some text']);
    assert.equal(r.fits[0].fit.hullTypeId, await id('Rifter'));
    assert.equal(r.fits[1].fit.hullTypeId, await id('Hawk'));
    assert.deepEqual(r.fits.map((f) => f.line), [1, 3]);
  });

  t('parse header rule: code fences are skipped, [Empty ... slot] is never a header, lines count from 1 through blanks', async (e, id) => {
    const r = await e.parse('```eft\n\n[Rifter, Fenced]\n[Empty High slot]\n[Empty Low slot]\n1MN Afterburner II\n```\n\n[Hawk, Next]\nWarp Scrambler II\n');
    assert.equal(r.fits.length, 2);
    assert.deepEqual(r.fits.map((f) => f.line), [3, 9]);
    assert.deepEqual(r.fits[0].unresolved, []);
    assert.equal(r.fits[0].fit.modules.length, 1);
    assert.equal(r.fits[1].fit.hullTypeId, await id('Hawk'));
  });

  t('parse header rule: an empty hull before the comma is not a header, so the line is an item line', async (e) => {
    const r = await e.parse('[Rifter, A]\n[ , B]\n1MN Afterburner II\n');
    assert.equal(r.fits.length, 1);
    assert.deepEqual(r.fits[0].unresolved, [{ line: 2, text: '[ , B]' }]);
  });

  t('parse: text without a header gives no fits', async (e) => {
    const r = await e.parse('1MN Afterburner II\nWarp Scrambler II\n');
    assert.deepEqual(r.fits, []);
  });

  // API 1.15.0: the engine hands back the hashes the fit manager used to compute with several calls.
  t('parse: a resolved hull carries hash, hashVersion and designKey, an unresolved hull carries none of them', async (e) => {
    const r = await e.parse(`${RIFTER}\n[Unknown Hull, Nope]\n1MN Afterburner II\n`);
    assert.equal(r.fits.length, 2);
    const [a, b] = r.fits;
    assert.equal(a.line, 1);
    assert.equal(a.hash, (await e.hash(a.fit)).hash);
    assert.equal(a.hashVersion, (await e.hash(a.fit)).hashVersion);
    assert.equal(a.designKey, (await e.hash(a.fit)).designKey);
    assert.match(a.designKey!, /^[a-z0-9]+:[0-9a-f]{64}$/);
    assert.equal(b.fit.hullTypeId, 0);
    assert.equal(b.hash, undefined);
    assert.equal(b.hashVersion, undefined);
    assert.equal(b.designKey, undefined);
  });

  t('hash: designKey equals the three-call chain toEsi, fromEsi (fitting_id 0), hash', async (e) => {
    for (const text of [RIFTER, HAWK, TENGU, VEXOR]) {
      const p = await one(e, text);
      const saved = await e.toEsi(p.fit, p.name, '');
      const body = JSON.parse(JSON.stringify(saved.body)) as { name: string; description: string; ship_type_id: number; items: EsiFitting['items'] };
      const game = await e.fromEsi({ fitting_id: 0, name: body.name, description: body.description, ship_type_id: body.ship_type_id, items: body.items });
      const chain = (await e.hash(game.fit)).hash;
      const h = await e.hash(p.fit);
      assert.equal(h.designKey, chain);
      if (text === RIFTER) assert.notEqual(h.designKey, h.hash, 'the design key ignores module states and whether a charge sits in a module or in the cargo, the plain hash does not');
    }
  });

  t('fromEsi: carries hash, hashVersion and designKey of the fit it returns', async (e, id) => {
    const game = await e.fromEsi({ fitting_id: 7, name: 'g', description: '', ship_type_id: await id('Rifter'), items: [
      { type_id: await id('1MN Afterburner II'), flag: 'MedSlot0', quantity: 1 }, { type_id: await id('200mm AutoCannon II'), flag: 'HiSlot0', quantity: 1 },
      { type_id: await id('Hail S'), flag: 'Cargo', quantity: 1 }] });
    const h = await e.hash(game.fit);
    assert.equal(game.hash, h.hash);
    assert.equal(game.hashVersion, h.hashVersion);
    assert.equal(game.designKey, h.designKey);
  });

  t('hash: prefix, version, item order, name and stack splits do not change it', async (e, id) => {
    const p = await one(e, RIFTER);
    const h = await e.hash(p.fit);
    assert.match(h.hash, /^[a-z0-9]+:[0-9a-f]{64}$/);
    assert.equal(typeof h.hashVersion, 'number');
    const shuffled: Fit = { ...p.fit, modules: [...p.fit.modules].reverse(), cargo: [...p.fit.cargo].reverse() };
    assert.equal((await e.hash(shuffled)).hash, h.hash);
    const withNew = await e.parse((await e.render(p.fit, 'Another name')));
    assert.equal((await e.hash(withNew.fits[0].fit)).hash, h.hash);
    const hail = await id('Hail S');
    const split: Fit = { ...p.fit, cargo: [{ typeId: hail, quantity: 150 }, { typeId: hail, quantity: 250 }, ...p.fit.cargo.filter((c) => c.typeId !== hail)] };
    assert.equal((await e.hash(split)).hash, h.hash);
    const v = await one(e, VEXOR);
    const hv = (await e.hash(v.fit)).hash;
    const hamm = await id('Hammerhead II');
    const vs: Fit = { ...v.fit, drones: [{ typeId: hamm, quantity: 2, active: 2 }, { typeId: hamm, quantity: 3, active: 3 }, ...v.fit.drones.filter((d) => d.typeId !== hamm)] };
    assert.equal((await e.hash(vs)).hash, hv);
  });

  t('hash: a module, charge, state, drone or cargo change does change it', async (e, id) => {
    const v = await one(e, `${RIFTER.replace('Hail S x400', 'Hail S x400\nHobgoblin I x1')}`);
    const base = (await e.hash(v.fit)).hash;
    const differs = async (f: Fit, what: string): Promise<void> => assert.notEqual((await e.hash(f)).hash, base, what);
    const m0 = v.fit.modules.findIndex((m) => m.group === 'mid');
    const swap = (i: number, patch: Partial<Fit['modules'][number]>): Fit => ({ ...v.fit, modules: v.fit.modules.map((m, k) => (k === i ? { ...m, ...patch } : m)) });
    await differs(swap(m0, { typeId: await id('Warp Disruptor II') }), 'module type');
    await differs(swap(m0, { state: 'offline' }), 'state');
    await differs(swap(m0, { state: 'overheat' }), 'overheat');
    const hi = v.fit.modules.findIndex((m) => m.group === 'high' && m.chargeTypeId);
    await differs(swap(hi, { chargeTypeId: await id('Barrage S') }), 'charge');
    await differs(swap(hi, { chargeTypeId: undefined }), 'charge removed');
    await differs({ ...v.fit, drones: [{ typeId: await id('Hobgoblin I'), quantity: 2, active: 1 }] }, 'drone');
    await differs({ ...v.fit, cargo: [...v.fit.cargo, { typeId: await id('Cap Booster 25'), quantity: 1 }] }, 'cargo');
    await differs({ ...v.fit, hullTypeId: await id('Slasher') }, 'hull');
  });

  t('toEsi / fromEsi: flags follow E17, a loaded charge becomes a Cargo item of quantity 1, state, implants and pairing are lost', async (e, id) => {
    const p = await one(e, TENGU);
    const withState: Fit = { ...p.fit, modules: p.fit.modules.map((m, i) => (i === 0 ? { ...m, state: 'offline' as const } : m)) };
    const out = await e.toEsi(withState, 'Tengu Missiles', 'a description');
    const body = out.body as { name: string; description: string; ship_type_id: number; items: Array<{ type_id: number; flag: string; quantity: number }> };
    assert.equal(body.ship_type_id, await id('Tengu'));
    const flags = new Set(body.items.map((i) => i.flag));
    for (const f of ['HiSlot0', 'HiSlot6', 'MedSlot0', 'MedSlot2', 'LoSlot0', 'LoSlot1', 'RigSlot0', 'RigSlot1', 'SubSystemSlot3', 'DroneBay', 'Cargo']) assert.ok(flags.has(f), f);
    assert.deepEqual(out.dropped.map((d) => d.typeId), [await id('Low-grade Snake Alpha')], 'dropped implants');
    const sid = await id('Scourge Heavy Missile');
    const scourge = body.items.filter((i) => i.type_id === sid);
    assert.equal(scourge.reduce((n, i) => n + i.quantity, 0), 6);
    assert.ok(scourge.every((i) => i.flag === 'Cargo'));
    const game = await e.fromEsi({ fitting_id: 7, name: 'x', description: '', ship_type_id: body.ship_type_id, items: body.items });
    assert.deepEqual(game.unmapped, []);
    assert.ok(game.fit.modules.every((m) => m.state === 'online' && m.chargeTypeId === undefined));
    assert.deepEqual(game.fit.implants, []);
    assert.equal(game.fit.modules.length, p.fit.modules.length);
    assert.ok(game.fit.modules.every((m) => m.index !== null), 'positions come from the flags');
  });

  t('toEsi: over-range modules are dropped, name is cut to 50 and description to 500 with the flags set', async (e, id) => {
    const ac = await id('200mm AutoCannon II');
    const fit: Fit = { hullTypeId: await id('Rifter'), modules: [mod('high', ac, { index: 0 }), mod('high', ac, { index: 9 })], drones: [], cargo: [], implants: [] };
    const out = await e.toEsi(fit, 'n'.repeat(60), 'd'.repeat(600));
    const body = out.body as { name: string; description: string; items: Array<{ flag: string }> };
    assert.equal(body.name.length, 50);
    assert.equal(body.description.length, 500);
    assert.deepEqual(out.truncated, { name: true, description: true });
    assert.deepEqual(out.dropped.map((d) => d.typeId), [ac]);
    assert.deepEqual(body.items.map((i) => i.flag), ['HiSlot0']);
    const short = await e.toEsi(fit, 'ok', '');
    assert.deepEqual(short.truncated, { name: false, description: false });
  });

  t('fromEsi: unknown flags are reported as unmapped', async (e, id) => {
    const r = await e.fromEsi({ fitting_id: 1, name: 'g', description: 'dd', ship_type_id: await id('Rifter'),
      items: [{ type_id: await id('1MN Afterburner II'), flag: 'MedSlot0', quantity: 1 }, { type_id: await id('Hobgoblin I'), flag: 'FighterBay', quantity: 2 }] });
    assert.deepEqual(r.unmapped, [{ typeId: await id('Hobgoblin I'), flag: 'FighterBay' }]);
    assert.equal(r.name, 'g');
    assert.equal(r.description, 'dd');
    assert.equal(r.fit.modules.length, 1);
  });

  t('designKey: the EFT fit equals the game fit that ESI returns for it', async (e, id) => {
    for (const text of [RIFTER, HAWK, TENGU]) {
      const p = await one(e, text);
      const saved = await e.toEsi(p.fit, p.name, '');
      const body = JSON.parse(JSON.stringify(saved.body)) as { ship_type_id: number; items: EsiFitting['items'] };
      const game = await e.fromEsi({ fitting_id: 99, name: p.name, description: '', ship_type_id: body.ship_type_id, items: body.items });
      assert.equal((await e.hash(p.fit)).designKey, (await e.hash(game.fit)).hash);
      assert.notEqual((await e.hash(p.fit)).hash, (await e.hash(game.fit)).hash, 'the plain hashes differ: module states and positions are lost in ESI (the charges move to the cargo)');
    }
    // A game fit written by hand: the charge sits in the cargo, the module has no charge.
    const hand: EsiFitting = { fitting_id: 5, name: 'hand', description: '', ship_type_id: await id('Rifter'), items: [
      { type_id: await id('1MN Afterburner II'), flag: 'MedSlot0', quantity: 1 }, { type_id: await id('200mm AutoCannon II'), flag: 'HiSlot0', quantity: 1 },
      { type_id: await id('Hail S'), flag: 'Cargo', quantity: 1 }] };
    const g = (await e.fromEsi(hand)).fit;
    const eft: Fit = { hullTypeId: await id('Rifter'), modules: [mod('mid', await id('1MN Afterburner II'), { state: 'overheat' }), mod('high', await id('200mm AutoCannon II'), { chargeTypeId: await id('Hail S') })], drones: [], cargo: [], implants: [] };
    assert.equal((await e.hash(eft)).designKey, (await e.hash(g)).hash);
  });

  const violationCodes = async (e: EngineClient, fit: Fit): Promise<string[]> => (await e.validate(fit, ALL_V)).violations.map((v) => v.code).sort();

  t('E18: a fit that is legal has no violations; the Rifter, Hawk and Tengu examples are legal', async (e) => {
    for (const text of [RIFTER, HAWK, TENGU]) assert.deepEqual(await violationCodes(e, (await one(e, text)).fit), []);
  });

  t('E18 calibration: three medium rigs on a frigate exceed 400', async (e, id) => {
    const rig = await id('Medium Core Defense Field Extender I');
    const fit: Fit = { hullTypeId: await id('Rifter'), modules: [mod('rig', rig), mod('rig', rig), mod('rig', rig)], drones: [], cargo: [], implants: [] };
    const v = await e.validate(fit, ALL_V);
    const c = v.violations.find((x) => x.code === 'calibration');
    assert.ok(c);
    assert.equal(c.severity, 'hard');
    assert.deepEqual(c.use, { used: 450, capacity: 400 });
    assert.deepEqual(v.resources.calibration, { used: 450, capacity: 400 });
  });

  t('E18 turrets: four turrets on a hull with three', async (e, id) => {
    const ac = await id('200mm AutoCannon II');
    const fit: Fit = { hullTypeId: await id('Rifter'), modules: [0, 1, 2, 3].map((i) => mod('high', ac, { index: i })), drones: [], cargo: [], implants: [] };
    const v = await e.validate(fit, ALL_V);
    assert.ok(v.violations.some((x) => x.code === 'turrets' && x.severity === 'hard' && x.use?.used === 4 && x.use.capacity === 3));
  });

  t('E18 launchers: seven launchers on the Tengu with the Accelerated Ejection Bay (six hardpoints); the sixth is legal', async (e, id) => {
    const p = (await one(e, TENGU)).fit;
    const hml = await id('Heavy Missile Launcher II');
    const sixth = await e.validate(p, ALL_V);
    assert.deepEqual(sixth.resources.launchers, { used: 6, capacity: 6 });
    const seven: Fit = { ...p, modules: p.modules.map((m) => (m.typeId === (p.modules.find((x) => x.group === 'high' && x.typeId !== hml)?.typeId) ? { ...m, typeId: hml } : m)) };
    const v = await e.validate(seven, ALL_V);
    assert.ok(v.violations.some((x) => x.code === 'launchers' && x.severity === 'hard' && x.use?.used === 7 && x.use.capacity === 6));
  });

  t('E18 charge: a T2-only charge in a tech I gun, and a medium charge in a small gun, are illegal; cap boosters are not size-checked', async (e, id) => {
    const rifter = await id('Rifter');
    const gun = (typeId: number, chargeTypeId: number): Fit => ({ hullTypeId: rifter, modules: [mod('high', typeId, { chargeTypeId })], drones: [], cargo: [], implants: [] });
    assert.deepEqual(await violationCodes(e, gun(await id('200mm AutoCannon I'), await id('Hail S'))), ['charge']);
    assert.deepEqual(await violationCodes(e, gun(await id('200mm AutoCannon II'), await id('Hail M'))), ['charge']);
    assert.deepEqual(await violationCodes(e, gun(await id('200mm AutoCannon II'), await id('Hail S'))), []);
    assert.deepEqual(await violationCodes(e, gun(await id('Rocket Launcher II'), await id('Hail S'))), ['charge']);
    const v = await e.validate(gun(await id('200mm AutoCannon I'), await id('Hail S')), ALL_V);
    assert.equal(v.violations[0].severity, 'hard');
    assert.equal(v.violations[0].subject?.typeId, await id('200mm AutoCannon I'));
    const booster: Fit = { hullTypeId: await id('Hawk'), modules: [mod('mid', await id('Small Capacitor Booster II'), { chargeTypeId: await id('Navy Cap Booster 400') })], drones: [], cargo: [], implants: [] };
    assert.deepEqual(await violationCodes(e, booster), []);
  });

  t('validate: power grid over is reported with its consumers', async (e, id) => {
    const ext = await id('Large Shield Extender II');
    const fit: Fit = { hullTypeId: await id('Rifter'), modules: [0, 1, 2].map((i) => mod('mid', ext, { index: i })), drones: [], cargo: [], implants: [] };
    const v = await e.validate(fit, ALL_V);
    const pg = v.violations.find((x) => x.code === 'pg');
    assert.ok(pg);
    assert.ok(pg.use && pg.use.used > pg.use.capacity);
    assert.equal(pg.severity, 'hard');
    assert.ok((pg.consumers?.length ?? 0) > 0);
  });

  t('evaluate: resources, per-module rows, stats and flags have the shape of spec 6.2', async (e) => {
    const p = (await one(e, HAWK)).fit;
    const ev = await e.evaluate(p, ALL_V);
    assert.equal(ev.skills, 'allV');
    assert.equal(typeof ev.engine.hashVersion, 'number');
    assert.equal(ev.perModule.length, p.modules.length);
    for (const k of ['cpu', 'pg', 'calibration', 'turrets', 'launchers', 'droneBandwidth', 'droneBay'] as const) assert.ok(ev.resources[k].capacity >= 0, k);
    assert.deepEqual(Object.keys(ev.resources.slots).sort(), ['high', 'low', 'mid', 'rig', 'service', 'subsystem']);
    assert.equal(typeof ev.stats.volley, 'number');
    assert.ok(ev.stats.volley > 0);
    assert.ok(Array.isArray(ev.flags.estimated) && Array.isArray(ev.flags.unmodelled));
    assert.deepEqual(ev.violations, []);
  });

  t('evaluate: the same fit gives the same answer twice', async (e) => {
    const p = (await one(e, TENGU)).fit;
    assert.deepEqual(await e.evaluate(p, ALL_V), await e.evaluate(p, ALL_V));
  });

  t('implants (E9): the pilot\'s implants count, the fit\'s own implant lines never do, an implant the engine does not know is counted and flagged Not modelled', async (e, id) => {
    const tengu = (await one(e, TENGU)).fit;
    assert.ok(tengu.implants.length > 0, 'the fixture fit carries an implant line');
    const own = await e.evaluate(tengu, ALL_V);
    const without = await e.evaluate({ ...tengu, implants: [] }, ALL_V);
    assert.deepEqual(own, without, 'a fit implant line changes nothing and is no unmodelled entry');
    assert.ok(!own.flags.unmodelled.some((u) => /implant/i.test(u.what)));
    const snake = await id('Low-grade Snake Alpha');
    const worn = await e.evaluate(without_implants(tengu), { kind: 'allV', implants: [snake] });
    assert.ok(worn.stats.dps.total > without.stats.dps.total, 'the pilot\'s implant applies');
    assert.equal(worn.skillsIgnored, 0);
    assert.ok(!worn.flags.unmodelled.some((u) => /implant/i.test(u.what)));
    const odd = await e.evaluate(without_implants(tengu), { kind: 'allV', implants: [snake, 1] });
    assert.equal(odd.skillsIgnored, 1);
    assert.ok(odd.flags.unmodelled.some((u) => /implant/i.test(u.what)));
    await assert.rejects(e.evaluate(tengu, { kind: 'allV', implants: Array.from({ length: 11 }, (_, i) => snake + i) }), { code: 'bad_params' });
  });

  t('searchItems: a ship row carries its SDE race name; a module row has none', async (e, id) => {
    const rows = (await e.searchItems({ category: 'ship', limit: 200 })).items;
    const raceOf = (n: string): string | undefined => rows.find((r) => r.name === n)?.race;
    assert.equal(raceOf('Rifter'), 'Minmatar'); assert.equal(raceOf('Kestrel'), 'Caldari'); assert.equal(raceOf('Punisher'), 'Amarr'); assert.equal(raceOf('Thorax'), 'Gallente');
    const mods = await e.searchItems({ query: 'Gyrostabilizer II', limit: 5 });
    assert.ok(mods.items.length > 0 && mods.items.every((i) => i.race === undefined));
    void id;
  });
  t('searchItems: query, slot, category, limit and cursor page through without repeats', async (e, id) => {
    const rig = await e.searchItems({ query: 'rifter', limit: 10 });
    assert.ok(rig.items.some((i) => i.typeId === 587 || i.name === 'Rifter'));
    const lows = await e.searchItems({ slot: 'low', limit: 200 });
    assert.ok(lows.items.length > 3 && lows.items.every((i) => i.slot === 'low'));
    assert.equal(lows.cursor, undefined);
    const seen: number[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 100; i++) {
      const page = await e.searchItems({ slot: 'low', limit: 3, ...(cursor ? { cursor } : {}) });
      assert.ok(page.items.length <= 3);
      seen.push(...page.items.map((x) => x.typeId));
      cursor = page.cursor;
      if (!cursor) break;
    }
    assert.deepEqual(seen, lows.items.map((x) => x.typeId));
    const rigs = await e.searchItems({ category: 'Ship', limit: 200 });
    assert.ok(rigs.items.length >= 10);
    const t1 = await e.searchItems({ slot: 'mid', metaGroups: [2], limit: 100 });
    assert.ok(t1.items.length > 0 && t1.items.every((i) => i.metaTier === 2));
    const fitsRifter = await e.searchItems({ slot: 'rig', fitsHull: await id('Rifter'), limit: 100 });
    assert.ok(fitsRifter.items.length > 0 && fitsRifter.items.every((i) => i.name.startsWith('Small')));
  });

  t('itemInfo: slot, hardpoint, rig size, legal charges and meta tier of known items; unknown ids are absent', async (e, id) => {
    const ac2 = await id('200mm AutoCannon II');
    const m = await e.itemInfo([ac2, await id('Small Capacitor Control Circuit I'), 1]);
    assert.equal(m.size, 2);
    const a = m.get(ac2)!;
    assert.equal(a.slot, 'high');
    assert.equal(a.hardpoint, 'turret');
    assert.ok(a.chargeTypeIds.includes(await id('Hail S')) && !a.chargeTypeIds.includes(await id('Hail M')));
    assert.ok(!(await e.itemInfo([await id('200mm AutoCannon I')])).get(await id('200mm AutoCannon I'))!.chargeTypeIds.includes(await id('Hail S')));
    const r = m.get(await id('Small Capacitor Control Circuit I'))!;
    assert.equal(r.slot, 'rig');
    assert.equal(r.rigSize, 1);
    assert.equal(a.metaTier, 2);
    assert.equal(typeof a.canOverheat, 'boolean');
    assert.equal(typeof a.alphaLegal, 'boolean');
  });

  // ---- 1.16.0: skills, solve, jobs
  const fitOf = async (e: EngineClient, id: (n: string) => Promise<number>, hull: string, names: Array<[SlotGroup, string]>): Promise<Fit> =>
    ({ hullTypeId: await id(hull), modules: await Promise.all(names.map(async ([g, n]) => mod(g, await id(n)))), drones: [], cargo: [], implants: [] });

  t('requiredSkills: direct first, the closure once per skill, unknown ids listed, over 512 ids too_large', async (e, id) => {
    const ac = await id('425mm AutoCannon II');
    const r = await e.requiredSkills([ac, await id('Rifter'), 1]);
    assert.deepEqual(r.unknown, [1]);
    const item = r.items.find((i) => i.typeId === ac)!;
    assert.ok(item.direct.length > 0);
    assert.deepEqual(item.all.slice(0, item.direct.length), item.direct, 'direct requirements come first');
    assert.equal(new Set(item.all.map(([s]) => s)).size, item.all.length, 'each skill once');
    assert.ok(item.all.length > item.direct.length, 'the prerequisites of the skill follow');
    assert.deepEqual(r.items.find((i) => i.typeId === 587)?.direct, [], 'a hull with no requirement in the table');
    await assert.rejects(e.requiredSkills(Array.from({ length: 513 }, (_, i) => i + 1)), { code: 'too_large' });
  });

  t('canUse: allV can, allZero cannot, a skill missing from levels counts 0 (never V), missing lists each skill once', async (e, id) => {
    const ac = await id('200mm AutoCannon II'); const small = await id('Small Projectile Turret'); const gun = await id('Gunnery');
    const v = await e.canUse(ALL_V, [ac]);
    assert.deepEqual(v.items.map((i) => [i.ok, i.missing.length]), [[true, 0]]);
    const zero = (await e.canUse({ kind: 'allZero' }, [ac])).items[0]!;
    assert.equal(zero.ok, false);
    assert.ok(zero.missing.every((m) => m.has === 0 && m.needs > 0));
    const none = (await e.canUse({ kind: 'levels', levels: [] }, [ac])).items[0]!;
    assert.deepEqual(none.missing, zero.missing, 'an empty levels list is allZero, never allV');
    assert.equal(new Set(none.missing.map((m) => m.typeId)).size, none.missing.length);
    const part = (await e.canUse({ kind: 'levels', levels: [[small, 3], [gun, 5]] }, [ac])).items[0]!;
    assert.equal(part.ok, false);
    assert.deepEqual(part.missing.map((m) => [m.typeId, m.has]), [[small, 3]]);
    const full = await e.canUse({ kind: 'levels', levels: [[small, 5], [gun, 1]] }, [ac, 1]);
    assert.equal(full.items[0]!.ok, true);
    assert.deepEqual(full.unknown, [1]);
  });

  t('canUse names only the type\'s own skills: a pilot who trained a skill is not asked for its prerequisites (data 102b8f3, owner ruling 2026-11-14); requiredSkills keeps the closure', async (e, id) => {
    const ac = await id('425mm AutoCannon II'); const medium = await id('Medium Projectile Turret'); const small = await id('Small Projectile Turret'); const gun = await id('Gunnery');
    const zero = (await e.canUse({ kind: 'allZero' }, [ac])).items[0]!;
    assert.deepEqual(zero.missing.map((m) => m.typeId), [medium], 'only the item\'s own skill');
    const held = (await e.canUse({ kind: 'levels', levels: [[medium, 4]] }, [ac])).items[0]!;
    assert.equal(held.ok, true, 'Gunnery and Small Projectile Turret are not checked');
    assert.deepEqual(held.missing, []);
    const req = (await e.requiredSkills([ac])).items[0]!;
    assert.deepEqual(req.direct.map(([s]) => s), [medium]);
    assert.ok(req.all.some(([s]) => s === gun) && req.all.some(([s]) => s === small), 'the training list keeps the prerequisites');
  });

  t('skills input base (API 1.18.0): allV counts an unlisted skill as V, the listed pairs override; base on another kind or another value is bad_params', async (e, id) => {
    const gun = await id('Small Projectile Turret'); const ac = await id('200mm AutoCannon II');
    const zero = await e.canUse({ kind: 'levels', levels: [] }, [ac]);
    const zeroBase = await e.canUse({ kind: 'levels', levels: [], base: 'allZero' }, [ac]);
    const allV = await e.canUse({ kind: 'levels', levels: [], base: 'allV' }, [ac]);
    assert.deepEqual(zeroBase.items, zero.items, 'allZero is the default');
    assert.equal(allV.items[0]!.missing.length, 0, 'every skill at V: nothing missing');
    const over = await e.canUse({ kind: 'levels', levels: [[gun, 0]], base: 'allV' }, [ac]);
    assert.ok(over.items[0]!.missing.some((m) => m.typeId === gun), 'a listed pair overrides the base');
    for (const bad of [{ kind: 'allV', base: 'allV' }, { kind: 'levels', levels: [], base: 'allX' }, { kind: 'levels', levels: [], base: 5 }] as unknown as never[]) {
      await assert.rejects(e.canUse(bad, [ac]), { code: 'bad_params' });
    }
  });

  t('skills input: an unknown skill id is ignored and counted; a repeated id, a level over V or over 1,000 pairs is bad_params', async (e, id) => {
    const gun = await id('Gunnery'); const ac = await id('200mm AutoCannon II');
    assert.equal((await e.canUse({ kind: 'levels', levels: [[gun, 5], [1, 5]] }, [ac])).skillsIgnored, 1);
    const fit = await fitOf(e, id, 'Rifter', [['high', '200mm AutoCannon II']]);
    assert.equal((await e.validate(fit, { kind: 'levels', levels: [[1, 3]] })).skillsIgnored, 1);
    assert.equal((await e.evaluate(fit, { kind: 'levels', levels: [[1, 3]] })).skillsIgnored, 1);
    await assert.rejects(e.canUse({ kind: 'levels', levels: [[gun, 5], [gun, 4]] }, [ac]), { code: 'bad_params' });
    await assert.rejects(e.canUse({ kind: 'levels', levels: [[gun, 6 as never]] }, [ac]), { code: 'bad_params' });
    await assert.rejects(e.canUse({ kind: 'levels', levels: Array.from({ length: 1001 }, (_, i) => [i + 1, 1] as [number, 1]) }, [ac]), { code: 'bad_params' });
  });

  t('validate and evaluate under levels: a line the pilot cannot use is a hard skill violation; allV has none', async (e, id) => {
    const fit = await fitOf(e, id, 'Rifter', [['high', '200mm AutoCannon II']]);
    assert.ok(!(await e.validate(fit, ALL_V)).violations.some((v) => v.code === 'skill'));
    const v = (await e.validate(fit, { kind: 'levels', levels: [] })).violations.find((x) => x.code === 'skill');
    assert.ok(v && v.severity === 'hard' && v.skill && v.skill.has === 0 && v.skill.needs > 0);
    assert.equal(v.subject?.typeId, fit.modules[0]!.typeId);
    assert.ok((await e.evaluate(fit, { kind: 'levels', levels: [] })).violations.some((x) => x.code === 'skill'));
  });

  t('solve refit: nothing to change gives ok, no changes and warnings as an empty list', async (e, id) => {
    const fit = await fitOf(e, id, 'Rifter', [['low', 'Damage Control II'], ['mid', '1MN Afterburner II'], ['high', '200mm AutoCannon II']]);
    const r = await e.solve({ kind: 'refit', fit, skills: ALL_V, policy: POLICY });
    assert.equal(r.status, 'ok');
    assert.deepEqual(r.changes, []);
    assert.deepEqual(r.warnings, []);
    assert.ok(Array.isArray(r.warnings), 'warnings is always there');
    assert.equal(r.skillsIgnored, 0);
    assert.equal(r.baseline.used, 'flown');
    assert.deepEqual(r.policy, POLICY);
    assert.equal(typeof r.engine.sdeVersion, 'string');
  });

  t('solve: an Officer module in the chosen fit is an officer warning with its line', async (e, id) => {
    const fit = await fitOf(e, id, 'Rifter', [['low', OFFICER]]);
    const r = await e.solve({ kind: 'refit', fit, skills: ALL_V, policy: POLICY });
    assert.equal(r.status, 'ok');
    const w = r.warnings.filter((x) => x.code === 'officer');
    assert.equal(w.length, 1);
    assert.deepEqual([w[0]!.code === 'officer' && w[0]!.group, w[0]!.code === 'officer' && w[0]!.typeId], ['low', await id(OFFICER)]);
    assert.ok(w[0]!.message.length > 0);
    assert.ok(!r.warnings.some((x) => x.code === 'capacitor'));
  });

  t('solve: a capacitor worse than the flown fit\'s is a capacitor warning with at most 3 train lines', async (e, id) => {
    // Two neutralizers drain the capacitor; the recharger the pilot cannot use goes, so the capacitor runs out sooner than the flown fit's.
    const fit = await fitOf(e, id, 'Rifter', [['high', 'Small Energy Neutralizer I'], ['high', 'Small Energy Neutralizer I'], ['mid', 'Cap Recharger II']]);
    const mgmt = await id('Capacitor Management');
    const r = await e.solve({ kind: 'refit', fit, skills: { kind: 'levels', levels: [[mgmt, 0]] }, policy: POLICY });
    assert.equal(r.status, 'ok_with_downgrades');
    assert.deepEqual(r.changes.map((c) => [c.group, c.from, c.to, c.downgrade]), [['mid', await id('Cap Recharger II'), null, true]]);
    const w = r.warnings.find((x) => x.code === 'capacitor');
    assert.ok(w && w.code === 'capacitor');
    assert.ok(w.message.length > 0);
    assert.ok(w.train.length >= 1 && w.train.length <= 3);
    assert.ok(w.train.some((l) => l.skillTypeId === mgmt && l.level >= 1 && l.level <= 5));
    assert.ok(!r.warnings.some((x) => x.code === 'officer'));
  });

  t('solve convert: the target is required for convert and refused for the others; the fit moves onto the hull', async (e, id) => {
    const fit = await fitOf(e, id, 'Rifter', [['low', 'Damage Control II']]);
    await assert.rejects(e.solve({ kind: 'convert', fit, skills: ALL_V, policy: POLICY }), { code: 'bad_params' });
    await assert.rejects(e.solve({ kind: 'refit', fit, skills: ALL_V, policy: POLICY, target: { hullTypeId: await id('Slasher') } }), { code: 'bad_params' });
    const r = await e.solve({ kind: 'convert', fit, skills: ALL_V, policy: POLICY, target: { hullTypeId: await id('Slasher') } });
    assert.equal(r.fit?.hullTypeId, await id('Slasher'));
    assert.ok(Array.isArray(r.warnings));
  });

  const jobFits = async (e: EngineClient, id: (n: string) => Promise<number>): Promise<Array<{ ref: string; fit: Fit }>> => [
    { ref: 'plain', fit: await fitOf(e, id, 'Rifter', [['low', 'Damage Control II']]) },
    { ref: 'officer', fit: await fitOf(e, id, 'Rifter', [['low', OFFICER]]) },
  ];

  t('jobs: start, status, pages by cursor with acknowledgement, and warnings kept on every job result', async (e, id) => {
    const hulls = [await id('Slasher'), await id('Incursus'), await id('Merlin')];
    const spec = { kind: 'convert' as const, fits: await jobFits(e, id), hulls, skills: ALL_V, policy: POLICY };
    const s = await e.jobStart(spec);
    assert.equal(s.pairs, 6);
    assert.ok(typeof s.jobId === 'string' && s.estimateMs >= 0);
    const st = await e.jobStatus(s.jobId);
    assert.equal(st.total, 6);
    assert.ok(['queued', 'running', 'done'].includes(st.state));
    const results: Array<{ ref: string; hullTypeId: number; solve: Record<string, unknown> }> = [];
    let cursor: string | undefined;
    for (let guard = 0; guard < 20; guard++) {
      const page = await e.jobPage(s.jobId, 4, cursor);
      assert.equal(typeof page.cursor, 'string');
      results.push(...page.results);
      cursor = page.cursor;
      if (results.length >= 6) break;
    }
    assert.equal(results.length, 6, 'every pair, once');
    assert.deepEqual(results.map((r) => [r.ref, r.hullTypeId]), [['plain', hulls[0]], ['plain', hulls[1]], ['plain', hulls[2]], ['officer', hulls[0]], ['officer', hulls[1]], ['officer', hulls[2]]], 'fits outer, hulls inner');
    for (const r of results) {
      assert.ok(Array.isArray(r.solve.warnings), 'warnings is never dropped from a job page');
      assert.ok(!('engine' in r.solve) && !('closest' in r.solve));
    }
    assert.ok((results.find((r) => r.ref === 'officer')!.solve.warnings as Array<{ code: string }>).some((w) => w.code === 'officer'));
    assert.deepEqual((results.find((r) => r.ref === 'plain')!.solve.warnings as unknown[]), []);
    const last = await e.jobPage(s.jobId, 0, cursor);        // limit 0 with the last cursor acknowledges the last page
    assert.deepEqual(last.results, []);
    assert.equal(last.cursor, cursor);
    assert.equal((await e.jobStatus(s.jobId)).unread, 0);
  });

  t('jobPage: no cursor serves the first unacknowledged result again; a stale or unknown cursor is bad_params; an unknown job is not_found', async (e, id) => {
    const s = await e.jobStart({ kind: 'convert', fits: await jobFits(e, id), hulls: [await id('Slasher'), await id('Incursus')], skills: ALL_V, policy: POLICY });
    const first = await e.jobPage(s.jobId, 2);
    assert.equal(first.results.length, 2);
    const again = await e.jobPage(s.jobId, 2);
    assert.deepEqual(again.results, first.results, 'nothing was acknowledged');
    const second = await e.jobPage(s.jobId, 2, first.cursor);
    assert.notDeepEqual(second.results, first.results);
    await assert.rejects(e.jobPage(s.jobId, 2, first.cursor), { code: 'bad_params' });   // stale: the page after it was already asked
    await assert.rejects(e.jobPage(s.jobId, 2, 'nope'), { code: 'bad_params' });
    await assert.rejects(e.jobPage(s.jobId, 51), { code: 'bad_params' });
    await assert.rejects(e.jobStatus('no-such-job'), { code: 'not_found' });
    await assert.rejects(e.jobPage('no-such-job', 1), { code: 'not_found' });
    await assert.rejects(e.jobCancel('no-such-job'), { code: 'not_found' });
    const c = await e.jobCancel(s.jobId);
    assert.ok(['done', 'cancelled'].includes(c.state));
  });

  t('jobStart: a bad spec is bad_params, a job over 5,000 pairs is too_large', async (e, id) => {
    const fit = await fitOf(e, id, 'Rifter', []);
    const sl = await id('Slasher');
    const base = { kind: 'convert' as const, fits: [{ ref: 'a', fit }], hulls: [sl], skills: ALL_V, policy: POLICY };
    await assert.rejects(e.jobStart({ ...base, fits: [{ ref: 'a', fit }, { ref: 'a', fit }] }), { code: 'bad_params' });
    await assert.rejects(e.jobStart({ ...base, fits: [{ ref: '', fit }] }), { code: 'bad_params' });
    await assert.rejects(e.jobStart({ ...base, hulls: [1] }), { code: 'bad_params' });
    await assert.rejects(e.jobStart({ ...base, fits: Array.from({ length: 51 }, (_, i) => ({ ref: `f${i}`, fit })), hulls: Array<number>(100).fill(sl) }), { code: 'too_large' });
  });

  // ---- 1.31.0: damage presets and custom weights ----
  t('damage split (API 1.31.0): a weight split is normalised, uniform and an equal split agree, a preset is a split, a different split moves the EHP', async (e, id) => {
    const fit = await fitOf(e, id, 'Rifter', [['low', 'Damage Control II']]);
    const ehp = async (options?: Parameters<EngineClient['evaluate']>[2]) => (await e.evaluate(fit, ALL_V, options)).stats.tank.ehp;
    const uniform = await ehp();
    assert.equal(await ehp({ damagePattern: 'uniform' }), uniform);
    assert.equal(await ehp({ damageWeights: { em: 1, thermal: 1, kinetic: 1, explosive: 1 } }), uniform, 'equal weights are the uniform split');
    assert.equal(await ehp({ damageWeights: { em: 40, thermal: 30, kinetic: 20, explosive: 10 } }), await ehp({ damageWeights: { em: 4, thermal: 3, kinetic: 2, explosive: 1 } }), 'only the ratio counts');
    assert.notEqual(await ehp({ damageWeights: { em: 0, thermal: 0, kinetic: 0, explosive: 1 } }), uniform, 'another split moves the EHP');
    assert.equal(await ehp({ damageWeights: { em: 0, thermal: 0, kinetic: 0, explosive: 5 } }), await ehp({ damagePattern: 'explosive' }), 'one type is the single-type preset');
    for (const p of ['abyssTriglavian', 'pvpVoid', 'angel', 'rogueDrones'] as const) assert.ok((await ehp({ damagePattern: p })) > 0, p);
  });

  t('damage split (API 1.31.0): a sum of 0, a negative or non-finite weight, both fields and an unknown id are bad_params, on evaluate, solve and jobStart', async (e, id) => {
    const fit = await fitOf(e, id, 'Rifter', []);
    const sl = await id('Slasher');
    const w = (o: Partial<Record<'em' | 'thermal' | 'kinetic' | 'explosive', number>>) => ({ em: 1, thermal: 1, kinetic: 1, explosive: 1, ...o });
    const bad = [
      { damageWeights: { em: 0, thermal: 0, kinetic: 0, explosive: 0 } },
      { damageWeights: w({ em: -1 }) }, { damageWeights: w({ thermal: Number.NaN }) }, { damageWeights: w({ kinetic: Number.POSITIVE_INFINITY }) },
      { damagePattern: 'thermal', damageWeights: w({}) }, { damagePattern: 'npc' },
    ] as unknown as Array<NonNullable<Parameters<EngineClient['evaluate']>[2]>>;
    for (const options of bad) {
      await assert.rejects(e.evaluate(fit, ALL_V, options), { code: 'bad_params' }, JSON.stringify(options));
      await assert.rejects(e.solve({ kind: 'refit', fit, skills: ALL_V, policy: POLICY, options }), { code: 'bad_params' }, JSON.stringify(options));
      await assert.rejects(e.jobStart({ kind: 'convert', fits: [{ ref: 'a', fit }], hulls: [sl], skills: ALL_V, policy: POLICY, options }), { code: 'bad_params' }, JSON.stringify(options));
    }
  });

  // ---- 1.20.0: implant slots and sets ----
  const GRADE_RANK: Record<string, number> = { high: 0, mid: 1, low: 2 };
  t('implantSets: ids, grades, names, slots and members have the wire shape, in family then grade order', async (e) => {
    const { sets } = await e.implantSets();
    assert.ok(sets.length >= 2, 'at least two sets');
    const ids = new Set<string>();
    sets.forEach((s, i) => {
      const m = /^(\d+):(high|mid|low|none)$/.exec(s.id);
      assert.ok(m, `id ${s.id} is "<key>:<grade>"`);
      assert.ok(!ids.has(s.id), `id ${s.id} once`);
      ids.add(s.id);
      assert.equal(s.grade, m[2] === 'none' ? null : m[2], s.id);
      assert.ok(s.family.length > 0 && s.name.length > 0, s.id);
      assert.equal(s.name, s.grade === null ? s.family : `${s.grade[0]!.toUpperCase()}${s.grade.slice(1)}-grade ${s.family}`, s.id);
      assert.ok(s.members.length > 0, s.id);
      assert.deepEqual(s.slots, [...new Set(s.members.map((x) => x.slot))], `${s.id}: slots are the members' slots, ascending`);
      assert.ok(s.slots.every((n, k) => Number.isInteger(n) && n >= 1 && n <= 10 && (k === 0 || n > s.slots[k - 1]!)), s.id);
      for (const x of s.members) {
        assert.ok(Number.isInteger(x.typeId) && x.name.length > 0 && typeof x.modelled === 'boolean', `${s.id} member ${x.typeId}`);
        assert.ok(s.slots.includes(x.slot), `${s.id}: member slot ${x.slot}`);
      }
      assert.deepEqual(s.members.map((x) => x.slot), s.members.map((x) => x.slot).sort((a, b) => a - b), `${s.id}: members by slot`);
      if (i > 0) {
        const p = sets[i - 1]!;
        assert.ok(p.family <= s.family, `${p.id} before ${s.id}: family order`);
        if (p.family === s.family) assert.ok((p.grade === null ? 3 : GRADE_RANK[p.grade]!) <= (s.grade === null ? 3 : GRADE_RANK[s.grade]!), `${p.id} before ${s.id}: grade high, mid, low`);
      }
    });
  });

  t('implantSets: every member resolves, with the slot the set names, and the same call answers the same', async (e) => {
    const a = await e.implantSets();
    assert.deepEqual(await e.implantSets(), a);
    const ids = a.sets.flatMap((s) => s.members.map((x) => x.typeId));
    const info = await e.itemInfo(ids);
    for (const s of a.sets) for (const x of s.members) {
      const it = info.get(x.typeId);
      assert.ok(it, `${x.name} resolves`);
      assert.equal(it.name, x.name);
      assert.equal(it.category, 'Implant');
      assert.equal(it.implantSlot, x.slot, `${x.name}: itemInfo implantSlot`);
    }
  });

  t('searchItems: the implantSlot filter returns implants of that slot, each row says so, and a value outside 1 to 10 is bad_params', async (e) => {
    const { sets } = await e.implantSets();
    const slot = sets[0]!.slots[sets[0]!.slots.length - 1]!;
    const r = await e.searchItems({ category: 'implant', implantSlot: slot, limit: 200 });
    assert.ok(r.items.length > 0);
    for (const row of r.items) assert.equal(row.implantSlot, slot, row.name);
    for (const x of sets[0]!.members.filter((m) => m.slot === slot)) assert.ok(r.items.some((row) => row.typeId === x.typeId), `${x.name} is in slot ${slot}`);
    const other = await e.searchItems({ category: 'implant', implantSlot: slot === 1 ? 2 : 1, limit: 200 });
    assert.ok(other.items.every((row) => row.implantSlot !== slot));
    const plain = await e.searchItems({ query: 'Rifter', category: 'ship', limit: 5 });
    assert.ok(plain.items.length > 0 && plain.items.every((row) => row.implantSlot === undefined), 'a ship row carries no implantSlot');
    for (const bad of [0, 11, -1, 1.5]) await assert.rejects(e.searchItems({ implantSlot: bad, limit: 1 }), { code: 'bad_params' });
  });

  // ---- 1.21.0: implant bonuses ----
  t('implantBonuses: a whole set answers items in request order with the wire shape, one total per attribute and target set and a set factor', async (e) => {
    const { sets } = await e.implantSets();
    const set = sets.find((s) => s.family === 'Crystal' && s.grade === 'mid' && s.members.length === 6)!;
    assert.ok(set, 'a Crystal set of 6');
    const ids = set.members.map((m) => m.typeId);
    const r = await e.implantBonuses(ids);
    assert.deepEqual(r.items.map((i) => i.typeId), ids, 'request order');
    assert.deepEqual(r.unknown, []);
    assert.deepEqual(r.ignored, []);
    for (const [k, it] of r.items.entries()) {
      assert.equal(it.name, set.members[k]!.name);
      assert.equal(it.slot, set.members[k]!.slot);
      assert.equal(it.modelled, true);
      for (const b of it.bonuses) {
        assert.ok(Number.isInteger(b.attributeId) && typeof b.name === 'string' && typeof b.unit === 'string', `${it.name} bonus shape`);
        assert.ok(b.unitId === null || Number.isInteger(b.unitId), 'unitId is an int or null');
        assert.ok(Number.isFinite(b.base) && Number.isFinite(b.value) && typeof b.setKey === 'boolean');
      }
    }
    assert.ok(r.items.some((i) => i.bonuses.some((b) => b.setKey)), 'one member carries the set key');
    assert.ok(r.totals.length > 0);
    const seen = new Set<string>();
    for (const tot of r.totals) {
      const key = `${tot.attributeId}|${JSON.stringify(tot.targets)}`;
      assert.ok(!seen.has(key), 'one total per attribute and target set');
      seen.add(key);
      assert.ok(Array.isArray(tot.targets) && tot.targets.every((g) => ['ship', 'pilot', 'group', 'skill'].includes(g.kind) && (g.kind === 'group' || g.kind === 'skill' ? typeof g.name === 'string' && g.name !== '' : g.name === undefined)), 'targets are structured');
      assert.ok(['sum', 'percent', 'product'].includes(tot.combine), tot.combine);
      assert.ok(tot.unitId === null || Number.isInteger(tot.unitId));
      assert.ok(Number.isFinite(tot.value) && tot.typeIds.length > 0 && tot.typeIds.every((x) => ids.includes(x)));
    }
    assert.equal(r.sets.length, 1);
    const f = r.sets[0]!;
    assert.ok(Number.isInteger(f.setKey) && f.family === 'Crystal' && f.factor > 1 && f.typeIds.length > 0 && f.typeIds.every((x) => ids.includes(x)));
    assert.deepEqual(await e.implantBonuses(ids), r, 'the same call answers the same');
  });

  t('implantBonuses: an unknown id and a booster are unknown once each, a second implant of a used slot is ignored, and the rest are still answered', async (e, id) => {
    const { sets } = await e.implantSets();
    const set = sets.find((s) => s.family === 'Crystal' && s.grade === 'mid')!;
    const one = set.members[0]!.typeId;
    const other = sets.find((s) => s.family === 'Crystal' && s.grade === 'low')!.members[0]!.typeId;
    const booster = await id('Standard Blue Pill Booster');
    const r = await e.implantBonuses([2147483647, one, other, booster, 2147483647, booster]);
    assert.deepEqual(r.unknown, [2147483647, booster]);
    assert.deepEqual(r.ignored, [other], 'same slot as the first');
    assert.deepEqual(r.items.map((i) => i.typeId), [one]);
    assert.ok((await e.implantBonuses([2147483647])).items.length === 0);
    assert.deepEqual((await e.implantBonuses([2147483647])).unknown, [2147483647]);
  });

  t('implantBonuses: an implant the engine does not model is a row with no bonuses and a repeat of it is ignored', async (e, id) => {
    const snake = await id('Low-grade Snake Alpha');
    const r = await e.implantBonuses([snake, snake]);
    assert.equal(r.items.length, 1);
    assert.equal(r.items[0]!.modelled, false);
    assert.deepEqual(r.items[0]!.bonuses, []);
    assert.deepEqual(r.ignored, [snake]);
    assert.deepEqual([r.totals, r.sets], [[], []]);
  });

  t('implantBonuses: an empty list, eleven ids and an id that is no positive int32 are bad_params', async (e) => {
    const { sets } = await e.implantSets();
    const ok = sets[0]!.members[0]!.typeId;
    await assert.rejects(e.implantBonuses([]), { code: 'bad_params' });
    await assert.rejects(e.implantBonuses(Array<number>(11).fill(ok)), { code: 'bad_params' });
    for (const bad of [0, -1, 1.5, 2147483648, Number.NaN]) await assert.rejects(e.implantBonuses([ok, bad]), { code: 'bad_params' }, String(bad));
    assert.ok((await e.implantBonuses(Array<number>(10).fill(ok))).items.length === 1, 'ten is allowed');
  });

  t('searchItems: the subsystemSlot filter implies slot subsystem, combines with fitsHull, and a value outside the four is bad_params', async (e, id) => {
    const tengu = await id('Tengu');
    const all = await e.searchItems({ category: 'subsystem', limit: 200 });
    let total = 0;
    for (const kind of ['core', 'defensive', 'offensive', 'propulsion'] as const) {
      const r = await e.searchItems({ subsystemSlot: kind, limit: 200 });
      assert.ok(r.items.length > 0, kind);
      total += r.items.length;
      for (const row of r.items) assert.equal(row.slot, 'subsystem', row.name);
      const h = await e.searchItems({ subsystemSlot: kind, fitsHull: tengu, limit: 200 });
      assert.ok(h.items.length > 0 && h.items.every((x) => x.name.startsWith('Tengu ') && r.items.some((y) => y.typeId === x.typeId)), kind);
    }
    assert.equal(total, all.items.length, 'the four kinds partition the subsystems');
    assert.equal((await e.searchItems({ subsystemSlot: 'core', fitsHull: await id('Rifter'), limit: 5 })).items.length, 0);
    for (const bad of ['Core', 'high', '']) if (bad) await assert.rejects(e.searchItems({ subsystemSlot: bad as 'core', limit: 1 }), { code: 'bad_params' });
  });

  t('itemInfo: implantSlot is null for a type that is no implant', async (e, id) => {
    const info = await e.itemInfo([await id('Rifter'), await id('200mm AutoCannon II')]);
    for (const it of info.values()) assert.equal(it.implantSlot, null, it.name);
  });

  t('info: the solver figures, when the engine reports them, are numbers', async (e) => {
    const i = await e.info();
    for (const k of ['evalMs', 'workers', 'maxJobMs'] as const) assert.ok(i[k] === undefined || (typeof i[k] === 'number' && i[k]! > 0), k);
    if (i.evaluationsPerSolve) assert.deepEqual(Object.keys(i.evaluationsPerSolve).sort(), ['convert', 'downgrade', 'refit']);
  });
}

engineContract('fake', () => createFakeEngine());

// Properties only the fake promises.
test('fake engine: the implant set fixture is Amulet and Crystal at high, mid, low on slots 1 to 6, then the ungraded Genolution set; the answer is a copy', async () => {
  const e = createFakeEngine();
  const { sets } = await e.implantSets();
  assert.deepEqual(sets.map((s) => s.id), ['864:high', '864:mid', '864:low', '838:high', '838:mid', '838:low', '1799:none']);
  assert.deepEqual(sets.map((s) => s.name), ['High-grade Amulet', 'Mid-grade Amulet', 'Low-grade Amulet', 'High-grade Crystal', 'Mid-grade Crystal', 'Low-grade Crystal', 'Genolution']);
  assert.deepEqual(sets.map((s) => s.grade), ['high', 'mid', 'low', 'high', 'mid', 'low', null]);
  for (const s of sets.slice(0, 6)) {
    assert.deepEqual(s.slots, [1, 2, 3, 4, 5, 6], s.id);
    assert.deepEqual(s.members.map((m) => m.name.split(' ').pop()), ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Omega'], s.id);
  }
  assert.deepEqual(sets[6]!.slots, [1, 2, 3, 4]);
  assert.equal(sets.reduce((n, s) => n + s.members.length, 0), 40);
  const mid = sets[4]!.members[0]!;
  assert.equal(mid.name, 'Mid-grade Crystal Alpha', 'the implant the fixture had before is a member');
  sets[0]!.members.length = 0; sets[0]!.name = 'x';
  assert.equal((await e.implantSets()).sets[0]!.members.length, 6, 'a caller cannot change the fixture');
  const booster = await e.searchItems({ query: 'Blue Pill', limit: 5 });
  assert.equal(booster.items[0]!.implantSlot, undefined, 'a booster has no slot');
});

test('fake engine: implantBonuses gives a Crystal set of 6 its values, factor and total, and the answer is a copy', async () => {
  const e = createFakeEngine();
  const mid = (await e.implantSets()).sets.find((s) => s.id === '838:mid')!;
  const r = await e.implantBonuses(mid.members.map((m) => m.typeId));
  assert.deepEqual(r.sets, [{ setKey: 838, family: 'Crystal', typeIds: [mid.members[5]!.typeId], factor: 1.25 }]);
  assert.deepEqual(r.items[5]!.bonuses, [{ attributeId: 1550, name: '', unitId: null, unit: '', base: 1.25, value: 1.25, setKey: true }]);
  assert.deepEqual(r.items[0]!.bonuses, [{ attributeId: 20, name: 'Ship Velocity Bonus', unitId: 105, unit: '%', base: 2, value: 2.5, setKey: false }]);
  const ids = mid.members.map((m) => m.typeId);
  const vel = { attributeId: 20, name: 'Ship Velocity Bonus', unitId: 105, unit: '%', combine: 'percent' };
  assert.deepEqual(r.totals, [
    { ...vel, value: 7.6891, typeIds: [ids[0], ids[2], ids[4]], targets: [{ kind: 'ship' }] },
    { ...vel, value: 5.0625, typeIds: [ids[1], ids[3]], targets: [{ kind: 'skill', name: 'Drones' }, { kind: 'skill', name: 'Drone Interfacing' }] },
  ], 'one attribute, two totals told apart by target: odd slots act on the ship, even slots on the drone skills');
  const w = await e.implantBonuses(mid.members.slice(0, 2).map((m) => m.typeId));
  assert.deepEqual(w.sets, [], 'no key carrier, no factor');
  assert.equal(w.items[0]!.bonuses[0]!.value, 2);
  r.items.length = 0; r.totals[0]!.value = 0;
  assert.equal((await e.implantBonuses(mid.members.map((m) => m.typeId))).items.length, 6, 'a caller cannot change the fixture');
});

test('fake engine: meta().demo is true, numbers repeat, validate needs no timer', async () => {
  const e = createFakeEngine();
  assert.equal(e.meta()?.demo, true);
  assert.equal(e.meta()?.hashVersion, 0);
  assert.equal(e.state(), 'ready');
  assert.equal((await e.info()).state, 'ready');
  const p = (await e.parse(RIFTER)).fits[0].fit;
  assert.match((await e.hash(p)).hash, /^f0:[0-9a-f]{64}$/);
  const realSet = globalThis.setTimeout;
  (globalThis as { setTimeout: unknown }).setTimeout = () => { throw new Error('timer used'); };
  try { await e.validate(p, ALL_V); await e.evaluate(p, ALL_V); } finally { (globalThis as { setTimeout: unknown }).setTimeout = realSet; }
});

test('fake engine: cpu over by at most 5 % is soft, more is hard', async () => {
  const e = createFakeEngine();
  const find = async (n: string): Promise<number> => (await e.searchItems({ query: n, limit: 50 })).items.find((i) => i.name === n)!.typeId;
  const lows = ['Damage Control II', 'Gyrostabilizer II', 'Gyrostabilizer II'];
  const mids = ['Sensor Booster II', 'Sensor Booster II', 'Sensor Booster II'];
  const build = async (his: string[]): Promise<EngineFit> => ({
    hullTypeId: await find('Rifter'), drones: [], cargo: [], implants: [],
    modules: [
      ...(await Promise.all(lows.map(async (n) => ({ group: 'low' as const, index: null, typeId: await find(n), state: 'online' as const })))),
      ...(await Promise.all(mids.map(async (n) => ({ group: 'mid' as const, index: null, typeId: await find(n), state: 'online' as const })))),
      ...(await Promise.all(his.map(async (n) => ({ group: 'high' as const, index: null, typeId: await find(n), state: 'online' as const })))),
    ],
  });
  const soft = (await e.validate(await build(['Rocket Launcher II']), ALL_V)).violations.find((v) => v.code === 'cpu');
  assert.equal(soft?.severity, 'soft');
  const hard = (await e.validate(await build(['Rocket Launcher II', 'Rocket Launcher II', 'Rocket Launcher II', 'Rocket Launcher II']), ALL_V)).violations.find((v) => v.code === 'cpu');
  assert.equal(hard?.severity, 'hard');
});

test('fake engine: a figure it cannot compute is 0 and flagged', async () => {
  const e = createFakeEngine();
  const find = async (n: string): Promise<number> => (await e.searchItems({ query: n, limit: 50 })).items.find((i) => i.name === n)!.typeId;
  const ev = await e.evaluate({ hullTypeId: await find('Rifter'), drones: [], cargo: [], implants: [], modules: [] }, ALL_V);
  const flagged = (b: string): boolean => ev.flags.estimated.some((f) => f.block === b && f.reason === 'not computable for this fit');
  assert.equal(ev.stats.navigation.alignTime, 0);
  assert.equal(ev.stats.targeting.scanResolution, 0);
  assert.ok(flagged('navigation') && flagged('targeting'));
  assert.ok(ev.stats.capacitor.rechargeSec > 0 && ev.stats.capacitor.capacity > 0);
});

test('fake engine: [MUTATED] is noted in warnings and on the module', async () => {
  const e = createFakeEngine();
  const p = (await e.parse('[Rifter, M]\n200mm AutoCannon I [MUTATED]\n')).fits[0];
  assert.equal(p.fit.modules[0].mutated, true);
  assert.ok(p.warnings.some((w) => /mutated/i.test(w)));
});

test('fake engine: slot overflow, unknown items and the table', async () => {
  const e = createFakeEngine();
  const find = async (n: string): Promise<number> => (await e.searchItems({ query: n, limit: 50 })).items.find((i) => i.name === n)!.typeId;
  const dc = await find('Damage Control II');
  const fit: EngineFit = { hullTypeId: await find('Rifter'), drones: [], cargo: [], implants: [],
    modules: [0, 1, 2, 3].map((i) => ({ group: 'low' as const, index: i, typeId: dc, state: 'online' as const })).concat([{ group: 'low', index: 4, typeId: 999999999, state: 'online' }]) };
  const codes = (await e.validate(fit, ALL_V)).violations.map((v) => v.code);
  assert.ok(codes.includes('slots'));
  assert.ok(codes.includes('unknownItem'));
  const all = await e.searchItems({ limit: 200 });
  // 111 types before API 1.20.0; the implant set fixture adds 39; the subsystems work raised the cap to 190, both together need 200.
  assert.ok(all.items.length >= 80 && all.items.length <= 200, `table size ${all.items.length}`);
  assert.equal(new Set(all.items.map((i) => i.typeId)).size, all.items.length);
  assert.equal(new Set(all.items.map((i) => i.name)).size, all.items.length);
  await assert.rejects(e.itemInfo(Array.from({ length: 513 }, (_, i) => i)), { code: 'too_large' });
  await assert.rejects(e.searchItems({ limit: 0 }), { code: 'bad_params' });
});

// ---- fake-only: the pieces a real engine decides for itself.
test('fake engine: jobs stay queued until advanced; one job at a time; cancel; expired and lost', async () => {
  const e = createFakeEngine({ manualJobs: true });
  const find = async (n: string): Promise<number> => (await e.searchItems({ query: n, limit: 50 })).items.find((i) => i.name === n)!.typeId;
  const fit: EngineFit = { hullTypeId: await find('Rifter'), modules: [], drones: [], cargo: [], implants: [] };
  const spec = { kind: 'convert' as const, fits: [{ ref: 'a', fit }, { ref: 'b', fit }], hulls: [await find('Slasher'), await find('Merlin')], skills: ALL_V, policy: POLICY };
  const s = await e.jobStart(spec);
  assert.equal((await e.jobStatus(s.jobId)).state, 'queued');
  await assert.rejects(e.jobStart(spec), { code: 'rate_limited' });
  e.advanceJobs(1);
  let st = await e.jobStatus(s.jobId);
  assert.deepEqual([st.state, st.done, st.unread], ['running', 1, 1]);
  assert.equal(st.endedAt, undefined);
  e.advanceJobs();
  st = await e.jobStatus(s.jobId);
  assert.deepEqual([st.state, st.done, st.counts.ok], ['done', 4, 4]);
  assert.ok(st.endedAt !== undefined && st.expiresAt === st.endedAt + 30 * 60_000);
  const s2 = await e.jobStart(spec);                    // the first one ended: a new job may start
  const c = await e.jobCancel(s2.jobId);
  assert.equal(c.state, 'cancelled');
  const s3 = await e.jobStart(spec);
  e.endJobs('lost');
  assert.equal((await e.jobStatus(s3.jobId)).state, 'lost');
  await assert.rejects(e.jobPage(s3.jobId, 5), { code: 'not_found' });
});

test('fake engine: a pair that fails ends the job as failed with its pair in the message', async () => {
  const e = createFakeEngine();
  const find = async (n: string): Promise<number> => (await e.searchItems({ query: n, limit: 50 })).items.find((i) => i.name === n)!.typeId;
  const ok: EngineFit = { hullTypeId: await find('Rifter'), modules: [], drones: [], cargo: [], implants: [] };
  const s = await e.jobStart({ kind: 'convert', fits: [{ ref: 'a', fit: ok }, { ref: 'b', fit: { ...ok, hullTypeId: 1 } }], hulls: [await find('Slasher')], skills: ALL_V, policy: POLICY });
  const st = await e.jobStatus(s.jobId);
  assert.equal(st.state, 'failed');
  assert.match(st.failure ?? '', /^pair 2 \(fits\[1\]\): bad_params: /);
  assert.equal(st.done, 1);
});

test('fake engine: resource violations are hard under levels and under implants, soft (within 5 %) only for allV and allZero without implants; validate train names the skill that lifts one', async () => {
  const e = createFakeEngine();
  const find = async (n: string): Promise<number> => (await e.searchItems({ query: n, limit: 50 })).items.find((i) => i.name === n)!.typeId;
  const m = async (n: string): Promise<Fit['modules'][number]> => ({ group: n === 'Damage Control II' || n === 'Gyrostabilizer II' ? 'low' : n === 'Sensor Booster II' ? 'mid' : 'high', index: null, typeId: await find(n), state: 'online' });
  const names = ['Damage Control II', 'Gyrostabilizer II', 'Gyrostabilizer II', 'Sensor Booster II', 'Sensor Booster II', 'Sensor Booster II', 'Rocket Launcher II'];   // 205 cpu on a 200 cpu hull
  const fit: Fit = { hullTypeId: await find('Rifter'), drones: [], cargo: [], implants: [], modules: await Promise.all(names.map(m)) };
  const sev = async (s: Parameters<EngineClient['validate']>[1]): Promise<string | undefined> => (await e.validate(fit, s)).violations.find((v) => v.code === 'cpu')?.severity;
  assert.equal(await sev(ALL_V), 'soft');
  assert.equal(await sev({ kind: 'allZero' }), 'hard', 'allZero has no CPU Management: the capacity is 20 % lower, 207 is not within 5 % of 160');
  assert.equal(await sev({ kind: 'allV', implants: [await find('Low-grade Snake Alpha')] }), 'hard');
  assert.equal(await sev({ kind: 'levels', levels: [[await find('CPU Management'), 5]] }), 'hard');
  const cpuSkill = await find('CPU Management');
  const lifted: Fit = { ...fit, modules: await Promise.all(['Damage Control II', 'Gyrostabilizer II', 'Sensor Booster II', 'Sensor Booster II', 'Sensor Booster II'].map(m)) };   // 175 cpu: over at CPU Management I (168), clear at II (176)
  const withTrain = await e.validate(lifted, { kind: 'levels', levels: [[cpuSkill, 1]] }, undefined, { train: true });
  const v = withTrain.violations.find((x) => x.code === 'cpu')!;
  assert.deepEqual(v.train?.map((x) => [x.skillTypeId, x.level]), [[cpuSkill, 2]]);
  assert.ok(v.train![0]!.gain > 0);
  assert.equal((await e.validate(lifted, { kind: 'levels', levels: [[cpuSkill, 1]] })).violations.find((x) => x.code === 'cpu')!.train, undefined, 'train only when asked');
  assert.equal((await e.validate(fit, { kind: 'levels', levels: [[cpuSkill, 1]] }, undefined, { train: true })).violations.find((x) => x.code === 'cpu')!.train, undefined, 'no skill level lifts a fit that is over at V');
});

test('fake engine: downgrade steps lines down, a gate that is missed binds, a convert drops what the slots cannot hold', async () => {
  const e = createFakeEngine();
  const find = async (n: string): Promise<number> => (await e.searchItems({ query: n, limit: 50 })).items.find((i) => i.name === n)!.typeId;
  const mk = async (hull: string, g: SlotGroup, n: string, count = 1): Promise<Fit> => {
    const typeId = await find(n);
    return { hullTypeId: await find(hull), drones: [], cargo: [], implants: [], modules: Array.from({ length: count }, () => ({ group: g, index: null, typeId, state: 'online' as const })) };
  };
  const d = await e.solve({ kind: 'downgrade', fit: await mk('Rifter', 'low', 'Heat Sink II'), skills: ALL_V, policy: POLICY });
  assert.equal(d.status, 'ok', 'no lower line of the group to step to: nothing changes');
  const dd = await e.solve({ kind: 'downgrade', fit: await mk('Rifter', 'high', '200mm AutoCannon II'), skills: ALL_V, policy: POLICY });
  assert.equal(dd.status, 'ok_with_downgrades');
  assert.deepEqual(dd.changes.map((c) => [c.from, c.to]), [[await find('200mm AutoCannon II'), await find('200mm AutoCannon I')]]);
  const gated = await e.solve({ kind: 'downgrade', fit: await mk('Rifter', 'high', '200mm AutoCannon II'), skills: ALL_V, policy: { ...POLICY, gates: [{ stat: 'dps', atLeast: 100 }] } });
  assert.equal(gated.status, 'no_candidate');
  assert.equal(gated.binding?.code, 'gate');
  assert.equal(gated.binding?.stat, 'dps');
  assert.ok((gated.binding?.reached ?? 100) < 100);
  assert.deepEqual(gated.warnings, [], 'warnings are there on every status');
  const five = await mk('Rifter', 'low', 'Heat Sink II', 3);
  const conv = await e.solve({ kind: 'convert', fit: five, skills: ALL_V, policy: POLICY, target: { hullTypeId: await find('Slasher') } });
  assert.equal(conv.fit?.modules.length, 2, 'the Slasher has two low slots');
  assert.deepEqual(conv.changes.map((c) => [c.group, c.to]), [['low', null]]);
  await assert.rejects(e.solve({ kind: 'refit', fit: five, skills: ALL_V, policy: { ...POLICY, gates: [{ stat: 'dps', atLeast: 101 }] } }), { code: 'bad_params' });
  await assert.rejects(e.solve({ kind: 'refit', fit: five, skills: ALL_V, policy: { ...POLICY, gates: [{ stat: 'dps', atLeast: 50 }, { stat: 'dps', atLeast: 60 }] } }), { code: 'bad_params' });
});
