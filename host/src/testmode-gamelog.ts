// --test=gamelog: game events (API 1.2.0, `eveCyno.gamelog`) end to end, against the fake EVE (tools/fake-eve) and the real cynod. test.sh runs a
// fake EVE of its own with `--logs` and `--control`, and gives the mode the control file (EVECYNO_GLT_CONTROL) and the pilot (EVECYNO_GLT_PILOT,
// default P01). The mode writes game lines through the control file (`log <pilot> <body>`) and watches what two fixture pages receive:
//   - page A (dev.evecyno.test.gamelog): grant `gameEvents` only, so it sees entity names as written;
//   - page B (a copy of it with `network` patched into its manifest): it can send data out, so it never gets a name.
// Checks run in order and the first failure ends the run: `TEST_FAIL <check>: <why>`. Output carries counts and codes only, never a pilot name,
// ticker or line text; GLT-no-names scans everything this process printed.
import fs from 'node:fs';
import path from 'node:path';
import { BaseWindow } from 'electron';
import type { Cynod } from './cynod';
import { PluginHost } from './plugins';
import { sharedPlugin } from './paths';
import { installNameGuard } from './nameguard';
import { allowAll, copyPlugin, done } from './testmodes';

const A = 'dev.evecyno.test.gamelog', B = 'dev.evecyno.test.gamelog.net';
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

// What the fixture page records per batch (main.js): flags and counts, never text.
type Batch = {
  kinds: string[]; amounts: (number | null)[]; hasEntity: boolean[]; entityIsPirate: boolean[]; entityIsPlayer: boolean[]; entityRef: (number | null)[];
  keyLen: number[]; keyHex: boolean[]; hasCharacterId: boolean[]; replay: boolean[]; replayEnd: boolean; dropped: number;
};

async function waitFor(what: string, ms: number, ok: () => boolean | Promise<boolean>): Promise<number> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await ok()) return Date.now() - t0; await sleep(50); }
  throw new Error(`${what} did not happen within ${ms} ms`);
}

export async function runGamelogTest(cynod: Cynod) {
  setTimeout(() => done(false, 'timeout'), 120_000); // armed first: nothing below may hang the run
  const CONTROL = process.env.EVECYNO_GLT_CONTROL ?? '';
  const PILOT = process.env.EVECYNO_GLT_PILOT ?? 'P01';
  if (CONTROL === '') return done(false, 'EVECYNO_GLT_CONTROL names no control file');

  // Everything this process prints is kept (GLT-no-names scans it); the name guard sits on top of that.
  const printed: string[] = [];
  for (const k of ['log', 'warn', 'error', 'info'] as const) {
    const orig = console[k].bind(console);
    console[k] = (...a: unknown[]) => { printed.push(a.map(String).join(' ')); orig(...a); };
  }
  const leaks = installNameGuard();

  const win = new BaseWindow({ width: 400, height: 200, title: 'EVE-Cyno gamelog' });
  const host = new PluginHost(win, cynod, () => {}, { prompter: allowAll() });
  const dirA = copyPlugin(sharedPlugin(A), A);
  const dirB = copyPlugin(sharedPlugin(A), B);
  const mfB = path.join(dirB, 'plugin.json');
  const manifestB = JSON.parse(fs.readFileSync(mfB, 'utf8'));
  manifestB.permissions = { ...manifestB.permissions, network: ['https://data.eve-cyno.dev'] };
  fs.writeFileSync(mfB, JSON.stringify(manifestB, null, 2));

  const call = (id: string, expr: string): Promise<unknown> =>
    host.evalIn(id, `(async () => { try { return await (${expr}); } catch (e) { return 'ERR ' + (e && e.code); } })()`);
  const batches = async (id: string): Promise<Batch[]> => (await host.evalIn(id, 'window.__gl')) as Batch[];
  const clear = (id: string) => host.evalIn(id, 'window.__gl.length = 0');
  const count = (all: Batch[], kind: string): number => all.reduce((n, b) => n + b.kinds.filter(k => k === kind).length, 0);
  // A control line is written to a temp file and renamed into place (the fake EVE never reads half a line), once the last one was consumed.
  const log = async (body: string): Promise<void> => {
    await waitFor('the control file free', 3000, () => !fs.existsSync(CONTROL));
    fs.writeFileSync(`${CONTROL}.tmp`, `log ${PILOT} ${body}\n`);
    fs.renameSync(`${CONTROL}.tmp`, CONTROL);
  };
  const ready = async (id: string): Promise<void> => { await waitFor(`${id} page ready`, 15_000, async () => (await call(id, `typeof window.sub === 'function'`)) === true); };

  const MINE = '(mining) You mined <b>63</b> units of <b>Veldspar</b>';
  const HIT = '(combat) 50 from Test Pirate[BAD.] - Rifter - 200mm AutoCannon II - Hits';
  let replayBatches: Batch[] = [];

  const checks: [string, () => Promise<void>][] = [
    // The namespace exists for a plugin with `gameEvents` and only that: no characters, no logs.
    ['GLT-namespace', async () => {
      const opened = await host.open(dirA, { x: 0, y: 0, width: 400, height: 200 });
      if (opened === null) throw new Error('fixture plugin did not load');
      await ready(A);
      const s = await call(A, 'window.shape()') as { gamelog: string; characters: string; logs: string };
      if (s.gamelog !== 'object' || s.characters !== 'undefined' || s.logs !== 'undefined') throw new Error(`gamelog=${s.gamelog} characters=${s.characters} logs=${s.logs}`);
      const fam = await call(A, `window.sub('none')`);
      if (fam !== 'mining,combat') throw new Error(`subscribe answered ${String(fam).slice(0, 40)}`);
      // The tail is on once the host asked cynod for events, and listening once cynod has read a line of the fake pilot's log.
      await waitFor('the host asking cynod for events', 5000, () => host.tailWant().events);
      if (host.tailWant().lines) throw new Error('lines are tailed although no page asked for them');
      const ms = await waitFor('cynod reading the fake pilot log', 20_000, async () => {
        const r = await call(A, 'eveCyno.gamelog.characters()');
        return Array.isArray(r) && r.length >= 1;
      });
      console.log(`INFO GLT-namespace ready in ${ms} ms`);
    }],
    // One mining line, one MiningYield: amount 63, a 32-hex key, no characterId (the fake pilot is not in the vault), within 3 s.
    ['GLT-live-event', async () => {
      await clear(A);
      const t0 = Date.now();
      await log(MINE);
      await waitFor('a MiningYield', 3000, async () => count(await batches(A), 'MiningYield') >= 1);
      const ms = Date.now() - t0;
      await sleep(600); // a second event would show in the next batch windows
      const all = await batches(A);
      const events = all.flatMap(b => b.kinds.map((k, i) => ({ k, amount: b.amounts[i], hex: b.keyHex[i], len: b.keyLen[i], cid: b.hasCharacterId[i], replay: b.replay[i] })));
      const mining = events.filter(e => e.k === 'MiningYield');
      if (events.length !== 1 || mining.length !== 1) throw new Error(`${events.length} events, ${mining.length} MiningYield (want 1, 1)`);
      const e = mining[0];
      if (e.amount !== 63) throw new Error(`amount ${e.amount} (want 63)`);
      if (!e.hex || e.len !== 32) throw new Error(`key length ${e.len}, hex ${e.hex}`);
      if (e.cid) throw new Error('characterId on a character outside the vault');
      if (e.replay) throw new Error('a live event carries replay');
      console.log(`INFO GLT-live-event in ${ms} ms`);
    }],
    // A plugin that cannot send data out gets the entity as written.
    ['GLT-names-rule', async () => {
      await clear(A);
      await log(HIT);
      await waitFor('a DamageIn', 3000, async () => count(await batches(A), 'DamageIn') >= 1);
      const e = (await batches(A)).flatMap(b => b.kinds.map((k, i) => ({ k, has: b.hasEntity[i], pirate: b.entityIsPirate[i], player: b.entityIsPlayer[i], ref: b.entityRef[i] }))).filter(x => x.k === 'DamageIn');
      if (e.length !== 1) throw new Error(`${e.length} DamageIn (want 1)`);
      if (!e[0].has || !e[0].pirate) throw new Error(`page A: entity present ${e[0].has}, expected entity ${e[0].pirate}`);
      if (!e[0].player) throw new Error('page A: entityIsPlayer is false for a player');
      // Page B, the copy that can send data out, opens and asks for the session history. Its events carry no entity, only entityRef 1.
      const opened = await host.open(dirB, { x: 0, y: 0, width: 400, height: 200 });
      if (opened === null) throw new Error('page B (network copy) did not load');
      await ready(B);
      const fam = await call(B, `window.sub('session')`);
      if (fam !== 'mining,combat') throw new Error(`page B: subscribe answered ${String(fam).slice(0, 40)}`);
      await waitFor('the end of the replay', 15_000, async () => (await batches(B)).some(b => b.replayEnd));
      replayBatches = await batches(B);
      // The names rule holds in the replay too: no entity, a player flag, a counter.
      const hit = replayBatches.flatMap(b => b.kinds.map((k, i) => ({ k, has: b.hasEntity[i], player: b.entityIsPlayer[i], ref: b.entityRef[i] }))).find(x => x.k === 'DamageIn');
      if (hit === undefined) throw new Error('page B: no DamageIn in the replay');
      if (hit.has) throw new Error('page B: a replayed event carries an entity although the plugin can send data out');
      if (!hit.player || hit.ref !== 1) throw new Error(`page B: replayed entityIsPlayer ${hit.player}, entityRef ${hit.ref} (want true, 1)`);
    }],
    // The replay: history first (every event flagged), then replayEnd, then the next live line without the flag.
    ['GLT-replay', async () => {
      const endAt = replayBatches.findIndex(b => b.replayEnd);
      if (endAt !== replayBatches.length - 1) throw new Error(`replayEnd is batch ${endAt + 1} of ${replayBatches.length} (want the last)`);
      const hist = replayBatches.flatMap(b => b.kinds.map((k, i) => ({ k, replay: b.replay[i], hex: b.keyHex[i] })));
      if (hist.some(e => !e.replay)) throw new Error('an event of the replay is not flagged replay');
      if (hist.filter(e => e.k === 'MiningYield').length !== 1 || hist.filter(e => e.k === 'DamageIn').length !== 1) throw new Error(`replay held ${hist.length} events, want one MiningYield and one DamageIn`);
      if (hist.some(e => !e.hex)) throw new Error('a replayed key is not 32 hex');
      // The next live line comes without the flag, to both pages.
      await clear(A); await clear(B);
      await log(HIT);
      await waitFor('the live DamageIn on page B', 3000, async () => count(await batches(B), 'DamageIn') >= 1);
      await waitFor('the live DamageIn on page A', 3000, async () => count(await batches(A), 'DamageIn') >= 1);
      const live = (await batches(B)).flatMap(b => b.kinds.map((k, i) => ({ k, replay: b.replay[i], end: b.replayEnd, has: b.hasEntity[i], player: b.entityIsPlayer[i], ref: b.entityRef[i] })));
      if (live.length !== 1 || live[0].replay) throw new Error(`page B live: ${live.length} events, replay flag ${live[0]?.replay}`);
      if (live[0].has || !live[0].player || live[0].ref !== 1) throw new Error(`names rule, page B live: entity ${live[0].has}, entityIsPlayer ${live[0].player}, entityRef ${live[0].ref} (want false, true, 1)`);
      if ((await batches(B)).some(b => b.replayEnd)) throw new Error('replayEnd came again after the replay');
      const a = (await batches(A)).flatMap(b => b.kinds.map((k, i) => ({ k, has: b.hasEntity[i], pirate: b.entityIsPirate[i], replay: b.replay[i] })));
      if (a.length !== 1 || !a[0].has || !a[0].pirate || a[0].replay) throw new Error(`page A live: ${a.length} events, entity ${a[0]?.has}, replay ${a[0]?.replay}`);
      console.log(`INFO GLT-replay ${replayBatches.length} batch(es), ${hist.length} events`);
    }],
    // Every page closed: the host asks cynod to stop tailing.
    ['GLT-tail-stops', async () => {
      if (!host.tailWant().events) throw new Error('the tail was already off while two pages listened');
      await host.stop(A);
      await host.stop(B);
      await waitFor('the tail stopping', 5000, () => { const w = host.tailWant(); return !w.lines && !w.events; });
    }],
    // Nothing this process printed holds a pilot name, a ticker or an entity.
    ['GLT-no-names', async () => {
      const text = printed.join('\n');
      const hit = [[PILOT, 'the pilot'], ['Test Pirate', 'the entity'], ['BAD.', 'the ticker'], ['Veldspar', 'a log line']].filter(([s]) => text.includes(s)).map(([, what]) => what);
      if (hit.length) throw new Error(`the output holds ${hit.join(', ')}`);
      const l = leaks();
      if (l.length) throw new Error(`${l.length} name guard hit(s)`);
    }],
  ];

  let current = '';
  try {
    for (const [name, fn] of checks) { current = name; await fn(); console.log(`PASS ${name}`); }
  } catch (e) {
    return done(false, `${current}: ${(e as Error).message}`);
  }
  done(true);
}
