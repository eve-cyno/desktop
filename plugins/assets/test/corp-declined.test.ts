// With the corporation grant declined, the only corporation-related call is the public GET /characters/{id}
// (`char_public`, 86400 s), so the scope menu can list a player corporation as off and offer `Allow corporation data` (the frame with a corporation switched off); no corporation route is read, and no job, row or
// reconcile beyond the link exists. With no player corporation (the other frame) the menu draws no Allow.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rig, IDS, NPC_CORP, CORP_A, CORP_B, CORP_ALL, MEMBER_A, MEMBER_B } from './helpers/corp-rig.js';
import { entityNamesRunner } from '../src/sync/entity-names-run.js';
import { readCorporations } from '../src/pages/corp-feed.js';
import { openScopeMenu } from '../src/view/scope.js';
import { makeDom, byClass } from './fakes/dom.js';
import { el } from '../src/view/dom.js';
import { textsOf } from './helpers/boards.js';
import { S22 } from '../src/strings.js';

test('declined grant: only /characters/{id} is read; the corporation is listed as off with the one Allow action; no corporation job row, no reader, no data', async () => {
  const r = await rig({ declined: true });
  const paths = r.h.esi.requests.map((q) => q.path.replace(/\d+/g, '#'));
  assert.ok(paths.length > 0, 'the public page was read');
  assert.deepEqual([...new Set(paths)], ['/characters/#'], 'no corporation route, no roles call');
  assert.ok(paths.length <= IDS.length, 'once per character');
  const kinds = (r.h.db.raw.prepare('SELECT DISTINCT kind FROM sync_state').all() as { kind: string }[]).map((x) => x.kind).sort();
  assert.deepEqual(kinds.filter((k) => k !== 'char_public'), [], kinds.join());
  assert.equal((r.h.db.raw.prepare('SELECT count(*) AS n FROM corp_link WHERE is_reader = 1').get() as { n: number }).n, 0, 'reconcile waits for the grant');
  assert.ok((r.h.db.raw.prepare('SELECT count(*) AS n FROM corp_link').get() as { n: number }).n > 0, 'the link is stored');
  const w = await readCorporations(r.store, r.chars, true);
  assert.ok(w.entries.length > 0 && w.entries.every((c) => c.state === 'off'));
  assert.ok(w.entries.some((c) => c.id === CORP_A));
  // the menu: each corporation disabled, one Allow action
  const { doc, root } = makeDom();
  const anchor = el(doc, 'button', { type: 'button' }, ['All']);
  root.appendChild(anchor);
  openScopeMenu(doc, { host: root, before: null, anchor, view: 'items', all: true, groups: [], saved: [], characters: r.chars, checked: 'all', corporations: w.entries.map((c) => ({ id: c.id, name: c.name, state: c.state, reader: null, enabled: [], dataAt: null })), declined: true, onPick: () => undefined, onClose: () => undefined } as never);
  const all = textsOf(root as never);
  assert.equal(all.filter((t) => t === S22.allow).length, 1);
  assert.ok(all.some((t) => t.includes('corporation data is off for its characters')));
  r.engine.stop?.();
  void NPC_CORP;
});

test('declined grant, no player corporation: no corporation in S22 and no Allow action (M3-6b)', async () => {
  const { doc, root } = makeDom();
  const anchor = el(doc, 'button', { type: 'button' }, ['All']);
  root.appendChild(anchor);
  openScopeMenu(doc, { host: root, before: null, anchor, view: 'items', all: true, groups: [], saved: [], characters: [{ id: 1, name: 'Aster Quill' }], checked: 'all', corporations: [], declined: true, onPick: () => undefined, onClose: () => undefined } as never);
  assert.ok(!textsOf(root as never).includes(S22.allow));
  assert.equal(byClass(root as never, 'as-mhelp').length, 0);
});

// The declined grant still names the corporations (S22 skips a corporation without a stored name), but never asks for an NPC corporation, and only for the ones S22 lists.
test('declined grant: the names lookup asks for the player corporations S22 lists, deduplicated, and never for the NPC corporation', async () => {
  const asked: number[][] = [];
  const r = await rig({
    declined: true, runners: [entityNamesRunner],
    before: (h) => {
      h.esi.account(MEMBER_B, { scopes: CORP_ALL, corporationId: NPC_CORP, roles: [] });
      for (const [id, name] of [[CORP_A, 'Testcorp Alpha'], [CORP_B, 'Testcorp Beta'], [NPC_CORP, 'Npc Corp']] as const) h.esi.universe(id, name, 'corporation');
      const lookup = h.esi.lookup.bind(h.esi);
      h.esi.lookup = async (p) => { if (p.kind === 'universe_names') asked.push([...(p.ids as number[])]); return lookup(p); };
    },
  });
  void MEMBER_A;
  assert.ok(asked.length > 0, 'the names job ran');
  const listed = new Set((await readCorporations(r.store, r.chars, true)).entries.map((c) => c.id));
  assert.ok(listed.has(CORP_A) && !listed.has(NPC_CORP));
  for (const ids of asked) {
    assert.equal(new Set(ids).size, ids.length, `no id twice in one lookup: ${ids.join()}`);
    assert.ok(ids.every((id) => listed.has(id)), `only listed corporations are asked: ${ids.join()}`);
  }
  r.engine.stop?.();
});

// A character that left its corporation while the grant is off still loses its rows of it (a local delete), so S22 has no member to hang Clear on.
test('declined grant: a character whose link no longer names a corporation loses its hidden rows of it at the next char_public run', async () => {
  const r = await rig({ declined: true });
  const raw = r.h.db.raw;
  const GONE = 98_000_999;
  raw.prepare("INSERT INTO corp_link (owner_char_id, corporation_id, is_reader, roles, roles_checked_at) VALUES (?, ?, 1, '[]', 1)").run(MEMBER_A, GONE);
  raw.prepare("INSERT INTO asset VALUES (?, 'corp', ?, 7000000001, 34, 1, 60003760, 'station', 'CorpSAG1', 0, 0, NULL, 60003760, 'station', 0)").run(MEMBER_A, GONE);
  raw.prepare("UPDATE sync_state SET next_due_at = 1 WHERE kind = 'char_public' AND owner_char_id = ?").run(MEMBER_A);
  for (let t = 0; t < 120_000; t += 1000) await r.h.clock.advance(1000);
  const n = (sql: string): number => Number((raw.prepare(sql).get() as { n: number }).n);
  assert.equal(n(`SELECT count(*) AS n FROM asset WHERE holder_id = ${GONE}`), 0, 'the orphan rows are gone');
  r.engine.stop?.();
});
