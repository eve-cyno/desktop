// The search view (states, copies of one design, community preview) on the fake DOM, over a stub App whose state the test sets, plus one real createApp run.
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts, drawnOffBoards } from '../boards.js';
import { byClass, byName, byRole, makeDom, resetRecord, type FakeNode } from '../fakedom.js';
import { manualClock } from '../clock.js';
import { createFakeEngine, fakeDigestsInFlight } from '../../src/engine/fake.js';
import type { App, AppState } from '../../src/app/app.js';
import type { ErrorOutcome, CopyOutcome } from '../../src/adapters/dataapi.js';
import type { LibraryRow, Provenance, Root } from '../../src/logic/model.js';
import { groupResults, noResultsText, type SearchView } from '../../src/logic/search.js';
import { t } from '../../src/logic/strings.js';
import { SUPPORT_URL } from '../../src/logic/sources.js';
import { mount, type SearchHooks } from '../../src/pages/search-view.js';
import { asDoc, asEl, realRig } from './t24rig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(drawnOffBoards(facts), []); });

// A digest runs on a worker thread and parse now does two per fit (hash, designKey): wait them out like clock.ts does.
const tick = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await new Promise<void>((r) => setImmediate(r));
  while (fakeDigestsInFlight() > 0) await new Promise<void>((r) => setImmediate(r));
  for (let i = 0; i < 5; i++) await new Promise<void>((r) => setImmediate(r));
};
const RIFTER = ['[Rifter, Rifter Test]', 'Gyrostabilizer II', '', '1MN Afterburner II', '', '200mm AutoCannon II, Barrage S', '', '', ''].join('\n');

let n = 0;
function row(over: Partial<LibraryRow> & { root: Root }): LibraryRow {
  const id = over.id ?? `r${++n}`;
  const dataapi = over.root === 'community';
  const provenance: Provenance = dataapi
    ? { source: 'dataapi', ref: { kind: 'dataapi', fitId: id }, sourceName: 'EVE Workbench', author: 'Pilot Nim', license: 'CC BY-SA 4.0', sourceUrl: 'https://eveworkbench.com/fitting/x/1' }
    : over.root === 'characters' ? { source: 'esi', ref: { kind: 'esi', characterId: 1, fittingId: 5 } } : { source: 'local', ref: { kind: 'local', id } };
  return {
    id, ownerKey: over.root === 'characters' ? 'char:1' : 'local', folderId: null, name: 'Abyss T4', hullTypeId: 1, hullName: 'Gila', hullClass: '', tags: [], hash: id, hashVersion: 0,
    designKey: over.designKey ?? id, kind: 'fit', badges: [], provenance, createdAt: '', updatedAt: '', ...over,
  } as LibraryRow;
}
const hit = (r: LibraryRow) => ({ id: r.id, score: 1, row: r });

function viewOf(rows: LibraryRow[], over: Partial<SearchView> = {}): SearchView {
  return { state: 'local', query: { words: ['gila'], ship: 'gila', tag: 'abyss' }, notApplied: [], groups: groupResults(rows.map(hit)), communityPrompt: t('fm.sr.1', { query: 'gila tag:abyss' }), notice: null, unchecked: 0, uncheckedText: null, ...over };
}

const BASE: AppState = {
  library: { kind: 'ready', text: '' }, full: null, offline: false, fits: 0, backend: 'standin', refreshing: false,
  characters: { kind: 'list', text: null, list: [{ id: 1, name: 'Vela Nyx', state: { kind: 'live' } as never }] }, status: { n: 0, esi: '', community: '', engine: '', text: '', demo: null },
  reminder: null, picks: [], notice: null, focus: 'tree', importDialog: { kind: 'closed' }, chip: null, lastCharacter: null,
  search: { view: viewOf([]), community: null },
};
const GOOD_COPY: CopyOutcome = {
  kind: 'copy', eft: RIFTER, name: 'Cheap T4 Abyss', ship: 'Rifter', tags: [],
  provenance: { source: 'dataapi', ref: { kind: 'dataapi', fitId: 'c1' }, sourceName: 'EVE Workbench', author: 'Pilot Nim', license: 'CC BY-SA 4.0', sourceUrl: 'https://eveworkbench.com/fitting/x/1' },
};

function rig(view: SearchView, o: { community?: ErrorOutcome | null; hooks?: SearchHooks; state?: Partial<AppState>; copyFails?: boolean } = {}) {
  const { doc, root } = makeDom();
  let state: AppState = { ...BASE, ...o.state, search: { view, community: o.community ?? null } };
  const listeners = new Set<() => void>(); const calls: Array<[string, ...unknown[]]> = []; let editorRowId: string | null = null;
  const engine = createFakeEngine();
  const app = {
    state: () => state, subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; }, engine: () => engine,
    openRow: async (r: LibraryRow) => { calls.push(['openRow', r.id]); },
    editorRow: () => (editorRowId === null ? null : { id: editorRowId }),
    searchType: async (text: string) => { calls.push(['searchType', text]); },
    searchSubmit: async () => { calls.push(['searchSubmit']); },
    saveCommunity: async (id: string, target: string) => { calls.push(['saveCommunity', id, target]); return { kind: 'saved' }; },
    copyEft: async (item: { name: string; provenance: Provenance }) => {
      calls.push(['copyEft', item.name]);
      if (o.copyFails === true) return { kind: 'failed', copied: false };
      return item.provenance.source === 'dataapi'
        ? { kind: 'copied', copied: true, text: '', id: 'fm.ex.7', message: t('fm.ex.7', { name: item.name }), action: 'fm.ex.7.act.copyAttribution' }
        : { kind: 'copied', copied: true, text: '', id: 'fm.ex.1', message: t('fm.ex.1', { name: item.name }) };
    },
    copyAttribution: async (item: { provenance: Provenance }) => { calls.push(['copyAttribution', item.provenance.sourceUrl ?? '']); return { kind: 'copied', copied: true, text: '', id: 'fm.ex.7.done', message: t('fm.ex.7.done') }; },
    runCommand: (id: string) => { calls.push(['runCommand', id]); },
    pickMany: (ids: string[]) => { state = { ...state, picks: [...new Set([...state.picks, ...ids])] }; calls.push(['pickMany', ...ids]); for (const l of [...listeners]) l(); },
    togglePick: (id: string) => { state = { ...state, picks: state.picks.includes(id) ? state.picks.filter((p) => p !== id) : [...state.picks, id] }; calls.push(['togglePick', id]); for (const l of [...listeners]) l(); return { picks: state.picks, message: null }; },
    clearPicks: () => { state = { ...state, picks: [] }; calls.push(['clearPicks']); for (const l of [...listeners]) l(); },
  } as unknown as App;
  const view_ = mount(asDoc(doc), asEl(root), app, o.hooks ?? {});
  const set = (next: SearchView, community: ErrorOutcome | null = null, extra: Partial<AppState> = {}): void => {
    state = { ...state, ...extra, search: { view: next, community } };
    for (const l of [...listeners]) l();
  };
  const setEditorRow = (id: string | null): void => { editorRowId = id; for (const l of [...listeners]) l(); };
  return { doc, root, app, calls, set, setEditorRow, view: view_, engine, listeners };
}
type Rig = ReturnType<typeof rig>;

const input = (r: Rig): FakeNode => r.root.querySelector('input')!;
const groups = (r: Rig): string[] => byClass(r.root, 'fm-sr-g').map((g) => g.children.map((c) => c.textContent).join('|'));
const rows = (r: Rig): FakeNode[] => byClass(r.root, 'fm-srr');
const nm = (e: FakeNode): string => byClass(e, 'fm-nm')[0]?.textContent ?? '';
const msgs = (r: Rig): FakeNode[] => byClass(r.root, 'fm-msg');

const LOCALS = [
  row({ id: 'a1', root: 'characters', name: 'Abyss T4 Electrical' }), row({ id: 'a2', root: 'characters', name: 'Abyss T5 max tank' }),
  row({ id: 'c1', root: 'corporation', name: 'Shield Gila abyss', provenance: { source: 'file', ref: { kind: 'file', collectionId: 'k', block: 0 }, doctrine: 'Shield Gila' } }),
  row({ id: 'l1', root: 'local', name: 'Abyss T4 Electrical (draft)', kind: 'draft' }),
];

describe('SR-1 local results grouped by root', () => {
  test('K: a corporation or alliance (file) result carries the collection label as its source badge, as the board and 18.0 have it; without a label it falls back to Local', () => {
    const r = rig(viewOf(LOCALS), { hooks: { collectionLabel: (id) => (id === 'k' ? 'Kestrel Works' : undefined) } });
    const corp = rows(r)[2]!;
    assert.equal(byClass(corp, 'fm-bdg')[0]!.textContent, '⇣Kestrel Works');
    assert.equal(byClass(rows(r)[0]!, 'fm-bdg')[0]!.textContent, '◎In game');
    assert.equal(byClass(rows(rig(viewOf(LOCALS)))[2]!, 'fm-bdg')[0]!.textContent, '⇣Local');
  });
  test('groups in root order with counts, rows with ship, name, sub line and source badge; the draft badge; the SR-1 row last', () => {
    const r = rig(viewOf(LOCALS), { hooks: { collectionLabel: (id) => (id === 'k' ? 'Kestrel Works' : undefined) } });
    assert.deepEqual(groups(r), ['My characters|2', 'Corporation|1', 'Local|1']);
    const rs = rows(r);
    assert.equal(rs.length, 5);
    assert.equal(nm(rs[0]!), 'Gila · Abyss T4 ElectricalVela Nyx');
    assert.equal(byClass(rs[0]!, 'fm-shipn')[0]!.textContent, 'Gila');
    assert.equal(byClass(rs[0]!, 'fm-bdg')[0]!.textContent, '◎In game');
    assert.equal(byClass(rs[2]!, 'fm-sub')[0]!.textContent, 'Corporation › Kestrel Works › Shield Gila', 'the sub-line of a corporation row: {root} › {collection} › doctrine (coordinator 2026-11-10)');
    assert.equal(byClass(rs[3]!, 'fm-sub')[0]!.textContent, 'Local › Drafts');
    assert.deepEqual(byClass(rs[3]!, 'fm-bdg').map((b) => b.textContent), ['▤Local', '◆Draft']);
    assert.equal(byClass(rs[3]!, 'fm-bdg')[1]!.getAttribute('data-tone'), 'own');
    assert.equal(rs[4]!.classNames().includes('is-more'), true);
    assert.equal(nm(rs[4]!), `⌕ ${t('fm.sr.1', { query: 'gila tag:abyss' })}`);
    assert.equal(byClass(rs[4]!, 'fm-kbd')[0]!.textContent, 'Enter');
    assert.equal(byRole(r.root, 'listbox')[0]!.getAttribute('aria-label'), 'Results');
  });
  test('6: alliance and Local rows carry {root} › {collection} / {root} › {folders}; an unfiled Local fit says Unfiled, a filed one its folder path from the hook', () => {
    const rowsIn = [
      row({ id: 'al', root: 'alliance', name: 'Alliance Gila', provenance: { source: 'file', ref: { kind: 'file', collectionId: 'z', block: 0 } } }),
      row({ id: 'u', root: 'local', name: 'Unfiled one' }), row({ id: 'f', root: 'local', name: 'Filed one', folderId: 'f1' }),
    ];
    const r = rig(viewOf(rowsIn), { hooks: { collectionLabel: (id) => (id === 'z' ? 'Nano Doctrine' : undefined), folderPath: (x) => (x.folderId === 'f1' ? ['Abyss', 'T5'] : []) } });
    assert.deepEqual(byClass(r.root, 'fm-sub').map((x) => x.textContent), ['Alliance › Nano Doctrine', 'Local › Unfiled', 'Local › Abyss › T5']);
  });
  test('7: a refreshed result list keeps the selected row and the scroll position when the row still exists; a vanished selection falls back to the first row', () => {
    const a = row({ id: 'k1', root: 'local', name: 'One' }); const b = row({ id: 'k2', root: 'local', name: 'Two' }); const c = row({ id: 'k3', root: 'local', name: 'Three' });
    const r = rig(viewOf([a, b]));
    const list = byRole(r.root, 'listbox')[0]!;
    rows(r)[1]!.focus();
    (list as unknown as { scrollTop: number }).scrollTop = 42;
    r.set(viewOf([c, a, b]));
    const sel = rows(r).filter((x) => x.getAttribute('aria-selected') === 'true').map(nm);
    assert.deepEqual(sel, ['Gila · TwoLocal › Unfiled']);
    assert.equal((list as unknown as { scrollTop: number }).scrollTop, 42);
    r.set(viewOf([c, a]));
    assert.deepEqual(rows(r).filter((x) => x.getAttribute('aria-selected') === 'true').map(nm), [nm(rows(r)[0]!)]);
  });
  test('typing calls searchType with the text; Enter and the SR-1 row call searchSubmit; community is never asked while typing', () => {
    const r = rig(viewOf(LOCALS));
    input(r).value = 'gila tag:abyss'; input(r).dispatch('input');
    assert.deepEqual(r.calls, [['searchType', 'gila tag:abyss']]);
    input(r).key('Enter');
    rows(r).at(-1)!.click();
    assert.deepEqual(r.calls.slice(1), [['searchSubmit'], ['searchSubmit']]);
  });
  test('filters become removable chips; removing one retypes the rest', () => {
    const r = rig(viewOf(LOCALS));
    input(r).value = 'gila tag:abyss'; input(r).dispatch('input');
    const chips = byClass(r.root, 'fm-fchip');
    assert.deepEqual(chips.map((c) => c.textContent), ['tag:abyss ×']);
    assert.equal(chips[0]!.getAttribute('aria-pressed'), 'true');
    assert.equal(byRole(r.root, 'toolbar')[0]!.getAttribute('aria-label'), 'Query filters');
    r.calls.length = 0;
    chips[0]!.click();
    assert.equal(input(r).value, 'gila');
    assert.deepEqual(r.calls, [['searchType', 'gila']]);
  });
  test('GP-M2: removing a chip removes that chip, not the first substring that looks like it', () => {
    const r = rig(viewOf(LOCALS));
    input(r).value = 'ship:ab ship:a'; input(r).dispatch('input');
    const chips = byClass(r.root, 'fm-fchip');
    assert.deepEqual(chips.map((c) => c.textContent), ['ship:ab ×', 'ship:a ×']);
    chips[1]!.click();
    assert.equal(input(r).value, 'ship:ab');
  });
  test('fits: shows as a chip that says it is not applied', () => {
    const r = rig(viewOf(LOCALS, { notApplied: ['fits'], query: { words: [], fits: 'alice' } }));
    input(r).value = 'fits:Alice'; input(r).dispatch('input');
    const c = byClass(r.root, 'fm-fchip')[0]!;
    assert.equal(c.textContent, 'fits:Alice ×');
    assert.ok((c.getAttribute('title') ?? '').length > 0);
  });
  test('SR-10: the count line of the rows fits: could not check shows beside the chip note; none when 0', () => {
    const none = rig(viewOf(LOCALS, { query: { words: [], fits: 'alice' } }));
    assert.ok(!byRole(none.root, 'status').some((e) => e.textContent.includes('could not be checked')));
    const r = rig(viewOf(LOCALS, { query: { words: [], fits: 'alice' }, unchecked: 2, uncheckedText: '2 results could not be checked and are not shown.' }));
    const line = byRole(r.root, 'status').filter((e) => e.classNames().includes('fm-msg'));
    assert.equal(line.length, 1); assert.equal(line[0]!.textContent.trim(), '2 results could not be checked and are not shown.');
    assert.equal(line[0]!.getAttribute('data-tone'), 'own');
  });
  test('names and sub lines are untrusted text: no bidi controls, dir=auto', () => {
    const evil = row({ root: 'local', name: 'Evil‮elif' });
    const r = rig(viewOf([evil]));
    const e = byClass(rows(r)[0]!, 'fm-nm')[0]!;
    assert.equal(e.getAttribute('dir'), 'auto');
    assert.equal(e.textContent.includes('‮'), false);
    assert.equal((e.getAttribute('title') ?? '').includes('‮'), false);
  });
  test('a result name is cut with an ellipsis, so its tooltip is the whole name', () => {
    const r = rig(viewOf([row({ root: 'local', name: 'A very long fit name that the narrow library column will cut' })]));
    assert.ok((byClass(rows(r)[0]!, 'fm-nm')[0]!.getAttribute('title') ?? '').includes('A very long fit name that the narrow library column will cut'));
  });
});

describe('SR-2 searching and merged community', () => {
  test('local results stay; the Community group shows an ellipsis count and a status row with the spinner', () => {
    const r = rig(viewOf(LOCALS, { state: 'searching', communityPrompt: null, notice: t('fm.sr.2') }));
    assert.deepEqual(groups(r), ['My characters|2', 'Corporation|1', 'Community|…', 'Local|1']);
    const s = byRole(r.root, 'status').filter((e) => e.classNames().includes('fm-srr'));
    assert.equal(s.length, 1);
    assert.equal(nm(s[0]!), t('fm.sr.2'));
    assert.equal(byClass(s[0]!, 'fm-spin').length, 1);
    assert.equal(rows(r).some((e) => e.classNames().includes('is-more')), false);
  });
  test('the searching status row stands first in the results, not at the end of a long list where it is out of view', () => {
    const r = rig(viewOf(LOCALS, { state: 'searching', communityPrompt: null, notice: t('fm.sr.2') }));
    const list = byClass(r.root, 'fm-sr')[0]!;
    assert.equal(list.children[0]!.getAttribute('role'), 'status');
    assert.equal(nm(list.children[0]!), t('fm.sr.2'));
  });
  test('community results merge under their own group with the community source badge and "by author"', () => {
    const c = row({ id: 'w1', root: 'community', name: 'Cheap T4 Abyss' });
    const r = rig(viewOf([...LOCALS, c], { state: 'results', communityPrompt: null }));
    assert.deepEqual(groups(r), ['My characters|2', 'Corporation|1', 'Community|1', 'Local|1']);   // the logic's root order (tree order), not the board sample's
    const e = rows(r).find((x) => nm(x).includes('Cheap'))!;
    assert.equal(nm(e), 'Gila · Cheap T4 Abyssby Pilot Nim');
    assert.equal(byClass(e, 'fm-bdg')[0]!.textContent, '⦾EVE Workbench');
  });
});

describe('SR-9 copies collapse', () => {
  const copies = [1, 2, 3, 4].map((i) => row({ id: `w${i}`, root: 'community', name: 'Max tank T5', designKey: 'same', provenance: { source: 'dataapi', ref: { kind: 'dataapi', fitId: `w${i}` }, sourceName: `Src ${i}`, author: 'Ardent Fox' } }));
  test('one row with "4 copies" collapsed; Expand lists every copy with its source and collapses again', () => {
    const r = rig(viewOf(copies, { state: 'results', communityPrompt: null }));
    assert.equal(rows(r).length, 1);
    const b = byClass(rows(r)[0]!, 'fm-btn')[0]!;
    assert.equal(b.textContent, `${t('fm.sr.9', { n: 4 })} ▸`);
    assert.equal(b.getAttribute('aria-expanded'), 'false');
    b.click();
    assert.equal(rows(r).length, 5);
    const b2 = byClass(rows(r)[0]!, 'fm-btn')[0]!;
    assert.equal(b2.textContent, `${t('fm.sr.9', { n: 4 })} ▾`);
    assert.equal(b2.getAttribute('aria-expanded'), 'true');
    assert.deepEqual(rows(r).slice(1).map((e) => e.classNames().includes('is-copy')), [true, true, true, true]);
    assert.deepEqual(rows(r).slice(1).map((e) => byClass(e, 'fm-bdg')[0]!.textContent), ['⦾Src 1', '⦾Src 2', '⦾Src 3', '⦾Src 4']);
    byClass(rows(r)[0]!, 'fm-btn')[0]!.click();
    assert.equal(rows(r).length, 1);
  });
  test('Expand does not open the preview', () => {
    const r = rig(viewOf(copies, { state: 'results', communityPrompt: null }));
    byClass(rows(r)[0]!, 'fm-btn')[0]!.click();
    assert.equal(byClass(r.root, 'fm-ed-pane').length, 0);
  });
});

describe('SR-3 nothing found', () => {
  test('community not searched: the places plus "Community was not searched."', () => {
    const r = rig(viewOf([], { state: 'results', communityPrompt: null, notice: noResultsText(['Local'], false) }));
    const m = msgs(r)[0]!;
    assert.equal(m.getAttribute('data-tone'), 'own'); assert.equal(m.getAttribute('role'), 'status');
    assert.deepEqual(byName(m, /./, 'p').map((p) => p.textContent), ['Nothing found in My characters, Corporation, Alliance and Local.', t('fm.sr.3.notSearched')]);
  });
  test('community searched: Community joins the list and there is no second line', () => {
    const r = rig(viewOf([], { state: 'results', communityPrompt: null, notice: noResultsText(['Local', 'Community'], true) }));
    assert.deepEqual(msgs(r)[0]!.querySelectorAll('p').map((p) => p.textContent), ['Nothing found in My characters, Corporation, Alliance, Community and Local.']);
  });
  test('a community error wins over SR-3', () => {
    const q: ErrorOutcome = { kind: 'rateLimited', id: 'fm.sr.5', text: t('fm.sr.5') };
    const r = rig(viewOf([], { state: 'results', communityPrompt: null, notice: noResultsText(['Local', 'Community'], true) }), { community: q });
    assert.deepEqual(msgs(r).map((m) => m.textContent), [t('fm.sr.5')]);
  });
});

describe('SR-4 to SR-8 and SR-12 community trouble', () => {
  const local = viewOf([LOCALS[3]!], { state: 'results', communityPrompt: null });
  test('SR-4: paused chip and message with the countdown from the injected clock; it ends at zero', async () => {
    const clock = manualClock();
    const q: ErrorOutcome = { kind: 'quota', id: 'fm.sr.4', text: t('fm.sr.4', { seconds: 42 }), seconds: 42, retryAt: clock.now() + 42000, chip: 'x' };
    const r = rig(local, { community: q, hooks: { clock } });
    const head = byClass(r.root, 'fm-sr-g')[0]!;
    assert.equal(head.children[0]!.textContent, 'Community');
    assert.equal(byClass(head, 'fm-chip')[0]!.textContent, '⧗Community paused 42 s');
    assert.equal(byClass(head, 'fm-chip')[0]!.getAttribute('data-tone'), 'warn');
    assert.equal(msgs(r)[0]!.textContent, t('fm.sr.4', { seconds: 42 }));
    assert.equal(msgs(r)[0]!.getAttribute('data-tone'), 'warn');
    await clock.advance(1000);
    assert.equal(msgs(r)[0]!.textContent, t('fm.sr.4', { seconds: 41 }));
    assert.equal(byClass(r.root, 'fm-chip')[0]!.textContent, '⧗Community paused 41 s');
    await clock.advance(41000);
    assert.equal(msgs(r).length, 0); assert.equal(byClass(r.root, 'fm-chip').length, 0);
    assert.equal(clock.pending(), 0);
  });
  test('SR-4 keyed: the first sentence only', () => {
    const clock = manualClock();
    const q: ErrorOutcome = { kind: 'quota', id: 'fm.sr.4.keyed', text: '', seconds: 30, retryAt: clock.now() + 30000 };
    const r = rig(local, { community: q, hooks: { clock } });
    assert.equal(msgs(r)[0]!.textContent, t('fm.sr.4.keyed', { seconds: 30 }));
  });
  test('SR-4 without a clock hook shows the adapter text as it is', () => {
    const q: ErrorOutcome = { kind: 'quota', id: 'fm.sr.4', text: t('fm.sr.4', { seconds: 42 }), seconds: 42, retryAt: 1 };
    const r = rig(local, { community: q });
    assert.equal(msgs(r)[0]!.textContent, t('fm.sr.4', { seconds: 42 }));
  });
  test('destroy stops the countdown timer', () => {
    const clock = manualClock();
    const q: ErrorOutcome = { kind: 'quota', id: 'fm.sr.4', text: '', seconds: 42, retryAt: clock.now() + 42000 };
    const r = rig(local, { community: q, hooks: { clock } });
    assert.equal(clock.pending(), 1);
    r.view.destroy();
    assert.equal(clock.pending(), 0);
    assert.equal(r.listeners.size, 0);
  });
  test('SR-5 host rate limit: warn status, no chip', () => {
    const r = rig(local, { community: { kind: 'rateLimited', id: 'fm.sr.5', text: t('fm.sr.5') } });
    assert.equal(msgs(r)[0]!.textContent, t('fm.sr.5')); assert.equal(msgs(r)[0]!.getAttribute('data-tone'), 'warn');
    assert.equal(byClass(r.root, 'fm-chip').length, 0);
    assert.deepEqual(groups(r), ['Community|', 'Local|1']);
  });
  test('SR-6 key required: own status; Local 0 when there is nothing local', () => {
    const r = rig(viewOf([], { state: 'results', communityPrompt: null }), { community: { kind: 'keyRequired', id: 'fm.sr.6', text: t('fm.sr.6') } });
    assert.deepEqual(groups(r), ['Community|', 'Local|0']);
    assert.equal(msgs(r)[0]!.textContent, t('fm.sr.6')); assert.equal(msgs(r)[0]!.getAttribute('data-tone'), 'own');
  });
  test('SR-7 key rejected: bad tone and role alert', () => {
    const r = rig(local, { community: { kind: 'keyRejected', id: 'fm.sr.7', text: t('fm.sr.7') } });
    assert.equal(msgs(r)[0]!.getAttribute('data-tone'), 'bad'); assert.equal(msgs(r)[0]!.getAttribute('role'), 'alert');
  });
  test('SR-8 offline: Offline chip, message, Retry searches again', () => {
    const r = rig(local, { community: { kind: 'offline', id: 'fm.sr.8', text: t('fm.sr.8'), chip: t('fm.chip.offline') } });
    assert.equal(byClass(r.root, 'fm-chip')[0]!.textContent, '⌀Offline');
    assert.equal(msgs(r)[0]!.querySelector('p')!.textContent, t('fm.sr.8'));
    const b = byName(msgs(r)[0]!, t('fm.sr.8.act.retry'), 'button')[0]!;
    b.click();
    assert.deepEqual(r.calls, [['searchSubmit']]);
  });
  test('SR-12 community off: own status in the Community group, local stays', () => {
    const r = rig(viewOf([LOCALS[3]!], { state: 'results', communityPrompt: null, notice: t('fm.sr.12') }));
    assert.deepEqual(groups(r), ['Community|', 'Local|1']);
    assert.equal(msgs(r)[0]!.textContent, t('fm.sr.12')); assert.equal(msgs(r)[0]!.getAttribute('data-tone'), 'own');
  });
});

describe('one section order in every state (56, 62-67)', () => {
  test('Community stands above Local whether it shows results or a notice: the notice is in the Community slot, not at the end of the list', () => {
    const notice = rig(viewOf([LOCALS[3]!], { state: 'results', communityPrompt: null }), { community: { kind: 'keyRequired', id: 'fm.sr.6', text: t('fm.sr.6') } });
    assert.deepEqual(groups(notice), ['Community|', 'Local|1']);
    const list = byClass(notice.root, 'fm-sr')[0]!;
    const at = (cls: string): number => list.children.findIndex((c) => c.classNames().includes(cls));
    assert.ok(at('fm-msg') < list.children.findIndex((c) => c.textContent.startsWith('Local')), 'the notice comes before the Local head');
    const sr12 = rig(viewOf([LOCALS[3]!], { state: 'results', communityPrompt: null, notice: t('fm.sr.12') }));
    assert.deepEqual(groups(sr12), ['Community|', 'Local|1']);
  });
});

describe('SR-10 syntax help', () => {
  test('the ? button shows the verbatim help and hides it again with Escape', () => {
    const r = rig(viewOf(LOCALS));
    const q = byName(r.root, 'Search syntax', 'button')[0]!;
    q.click();
    assert.equal(byRole(r.root, 'tooltip')[0]!.textContent, t('fm.sr.10'));
    q.click();
    assert.equal(byRole(r.root, 'tooltip').length, 0);
    q.click();
    input(r).key('Escape');
    assert.equal(byRole(r.root, 'tooltip').length, 0);
  });
  test('it closes on a click elsewhere (a row), on Enter in the box, and stays on a click in the help itself (54)', async () => {
    const r = rig(viewOf(LOCALS));
    const q = byName(r.root, 'Search syntax', 'button')[0]!;
    q.click();
    byRole(r.root, 'tooltip')[0]!.dispatch('click');
    assert.equal(byRole(r.root, 'tooltip').length, 1, 'a click in the help keeps it');
    byClass(r.root, 'fm-srr')[0]!.dispatch('click');
    assert.equal(byRole(r.root, 'tooltip').length, 0, 'a click on a row closes it');
    q.click();
    input(r).key('Enter');
    assert.equal(byRole(r.root, 'tooltip').length, 0, 'Enter in the box closes it');
    q.click();
    r.root.dispatch('click');
    assert.equal(byRole(r.root, 'tooltip').length, 0, 'a click on the page closes it');
  });
});

describe('keyboard', () => {
  test('roving tabindex: one row has tabindex 0; arrows, Home and End move focus; Enter on a local row opens it', () => {
    const r = rig(viewOf(LOCALS));
    const tab = (): FakeNode[] => rows(r).filter((e) => e.getAttribute('tabindex') === '0');
    assert.equal(tab().length, 1);
    input(r).key('ArrowDown');
    assert.equal(r.doc.activeElement, rows(r)[0]);
    rows(r)[0]!.key('ArrowDown'); assert.equal(r.doc.activeElement, rows(r)[1]);
    rows(r)[1]!.key('End'); assert.equal(r.doc.activeElement, rows(r).at(-1));
    rows(r).at(-1)!.key('Home'); assert.equal(r.doc.activeElement, rows(r)[0]);
    rows(r)[0]!.key('ArrowUp'); assert.equal(r.doc.activeElement, rows(r)[0]);
    assert.equal(tab().length, 1); assert.equal(tab()[0], rows(r)[0]);
    assert.equal(rows(r)[0]!.getAttribute('aria-selected'), 'true');
    rows(r)[0]!.key('Enter');
    assert.deepEqual(r.calls, [['openRow', 'a1']]);
  });
  test('Enter on the SR-1 row searches community; clicking a local row opens it', () => {
    const r = rig(viewOf(LOCALS));
    rows(r).at(-1)!.key('Enter');
    rows(r)[2]!.click();
    assert.deepEqual(r.calls, [['searchSubmit'], ['openRow', 'c1']]);
  });
  test('a re-render keeps focus on the same row', () => {
    const r = rig(viewOf(LOCALS));
    const options = (): FakeNode[] => rows(r).filter((e) => e.getAttribute('role') === 'option');          // the searching status row stands first and is no option
    options()[1]!.focus();
    r.set(viewOf(LOCALS, { state: 'searching', communityPrompt: null, notice: t('fm.sr.2') }));
    assert.equal(r.doc.activeElement, options()[1]);
    assert.equal(nm(r.doc.activeElement as FakeNode), nm(options()[1]!));
  });
  test('/ focuses the search box unless the focus is in a text field; focus request "search" does too', () => {
    const r = rig(viewOf(LOCALS));
    const other = r.doc.createElement('input');
    r.root.appendChild(other); other.focus();
    other.dispatch('keydown', { key: '/' });
    assert.equal(r.doc.activeElement, other);
    rows(r)[0]!.focus();
    const ev = rows(r)[0]!.dispatch('keydown', { key: '/' });
    assert.equal(r.doc.activeElement, input(r)); assert.equal(ev.defaultPrevented, true);
    rows(r)[0]!.focus();
    r.set(viewOf(LOCALS), null, { focus: 'search' });
    assert.equal(r.doc.activeElement, input(r));
  });
  test('gaps suspicion search-view.ts: / does not pull the focus out of an open dialog', () => {
    const r = rig(viewOf(LOCALS));
    const scrim = r.doc.createElement('div'); scrim.classList.add('fm-scrim');
    const inDlg = r.doc.createElement('button'); scrim.appendChild(inDlg);
    r.root.appendChild(scrim); inDlg.focus();
    const ev = inDlg.dispatch('keydown', { key: '/' });
    assert.equal(r.doc.activeElement, inDlg); assert.equal(ev.defaultPrevented, false);
    scrim.remove(); inDlg.focus();
    inDlg.dispatch('keydown', { key: '/' });
    assert.equal(r.doc.activeElement, input(r), 'without a dialog the hotkey works');
  });
  test('a shell input can be passed in; no bar is drawn then', () => {
    const { doc, root } = makeDom();
    const shellInput = doc.createElement('input'); root.appendChild(shellInput);
    const calls: string[] = [];
    const host = doc.createElement('div'); root.appendChild(host);
    const app = { state: () => BASE, subscribe: () => () => undefined, engine: () => createFakeEngine(), searchType: async (x: string) => { calls.push(x); }, searchSubmit: async () => { calls.push('submit'); } } as unknown as App;
    mount(asDoc(doc), asEl(host), app, { input: shellInput as unknown as HTMLInputElement });
    assert.equal(byClass(host, 'fm-bar').length, 0);
    shellInput.value = 'x'; shellInput.dispatch('input'); shellInput.key('Enter');
    assert.deepEqual(calls, ['x', 'submit']);
  });
});

describe('Deselect all (L8, board-deselect-all-2026-11-13)', () => {
  const bar = (r: Rig): FakeNode[] => byClass(r.root, 'fm-status');
  const desel = (r: Rig): FakeNode => byClass(bar(r)[0]!, 'fm-btn')[0]!;
  const srDone = (r: Rig): FakeNode => byClass(r.root, 'fm-sr-only').filter((x) => x.getAttribute('role') === 'status')[0]!;
  const picked = (r: Rig): string[] => r.app.state().picks;

  test('no pick: no bar, no button, an empty sr status', () => {
    const r = rig(viewOf(LOCALS));
    assert.equal(bar(r).length, 0);
    assert.equal(srDone(r).textContent, '');
  });
  test('one pick: footer.fm-status[role=status] with a count span and a native button.fm-btn.is-sm, no separator, last in the pane', () => {
    const r = rig(viewOf(LOCALS));
    r.app.pickMany(['a1']);
    const b = bar(r)[0]!;
    assert.equal(b.tagName.toLowerCase(), 'footer');
    assert.equal(b.getAttribute('role'), 'status');
    assert.deepEqual(b.children.map((c) => c.tagName.toLowerCase()), ['span', 'button']);
    assert.equal(b.children[0]!.textContent, '1 selected');
    assert.deepEqual(b.children[1]!.classNames().sort(), ['fm-btn', 'is-sm']);
    assert.equal(b.children[1]!.getAttribute('type'), 'button');
    assert.equal(b.children[1]!.textContent, 'Deselect all');
    assert.equal(b.children[1]!.getAttribute('aria-label'), 'Deselect all 1 selected fits');
    const pane = b.parentNode as FakeNode;
    assert.equal(pane.children.at(-1), b);
    assert.equal(pane.children.indexOf(byRole(r.root, 'listbox')[0]!) < pane.children.indexOf(b), true, 'Tab order: results, then the button');
  });
  test('40 picks, some not among the results: the count says how many are not shown; one press clears all of them, removes the bar and says so', () => {
    const r = rig(viewOf(LOCALS));
    r.app.pickMany(['a1', 'a2', ...Array.from({ length: 38 }, (_, i) => `gone${i}`)]);
    assert.equal(bar(r)[0]!.children[0]!.textContent, '40 selected · 38 not shown');
    assert.equal(desel(r).getAttribute('aria-label'), 'Deselect all 40 selected fits');
    desel(r).click();
    assert.deepEqual(picked(r), []);
    assert.equal(bar(r).length, 0);
    assert.equal(srDone(r).textContent, 'Selection cleared. 0 fits selected.');
    assert.equal(rows(r).some((x) => x.getAttribute('aria-checked') === 'true'), false);
  });
  test('picks that are all among the results: "{n} selected" without the not-shown part', () => {
    const r = rig(viewOf(LOCALS));
    r.app.pickMany(['a1', 'l1']);
    assert.equal(bar(r)[0]!.children[0]!.textContent, '2 selected');
  });
  test('the focus is on the active result row when the bar goes', () => {
    const r = rig(viewOf(LOCALS));
    rows(r)[1]!.focus(); rows(r)[1]!.key(' ');
    assert.equal(bar(r).length, 1);
    desel(r).focus();
    desel(r).click();
    assert.equal(bar(r).length, 0);
    assert.equal(r.doc.activeElement, rows(r)[1]);
  });
  test('Escape in Search does not clear the selection', () => {
    const r = rig(viewOf(LOCALS));
    r.app.pickMany(['a1', 'a2']);
    rows(r)[0]!.key('Escape'); input(r).key('Escape'); r.root.dispatch('keydown', { key: 'Escape' });
    assert.deepEqual(picked(r), ['a1', 'a2']);
    assert.equal(bar(r).length, 1);
    assert.equal(r.calls.some((c) => c[0] === 'clearPicks'), false);
  });
});

describe('SR-11 community preview', () => {
  const c = row({ id: 'w1', root: 'community', name: 'Cheap T4 Abyss' });
  const community = viewOf([LOCALS[3]!, c], { state: 'results', communityPrompt: null });
  const preview = (r: Rig): FakeNode => byClass(r.root, 'fm-ed-pane')[0]!;
  const open = async (r: Rig): Promise<void> => { rows(r).find((e) => nm(e).includes('Cheap T4 Abyss'))!.click(); await tick(); };

  test('opening shows the header, the three buttons and the attribution at once, before the copy is loaded', async () => {
    const r = rig(community, { hooks: { loadCopy: () => new Promise(() => undefined) } });
    await open(r);
    const p = preview(r);
    assert.equal(p.getAttribute('aria-label'), 'Preview');
    assert.equal(byClass(p, 'fm-ed-ship')[0]!.textContent, t('fm.sr.11.header'));
    assert.deepEqual(byClass(p, 'fm-ed-tools')[0]!.querySelectorAll('button').map((b) => b.textContent), [t('fm.sr.11.act.saveLocal'), t('fm.sr.11.act.openDraft'), t('fm.sr.11.act.copyEft')]);
    assert.equal(byClass(p, 'fm-ed-tools')[0]!.querySelectorAll('button')[0]!.classNames().includes('is-pri'), true);
    const foot = byClass(p, 'fm-attr')[0]!;
    assert.equal(foot.tagName, 'footer');
    assert.equal(foot.children[0]!.textContent, 'Source: EVE Workbench · by Pilot Nim · CC BY-SA 4.0');
    assert.equal(byClass(foot, 'fm-url')[0]!.textContent, 'https://eveworkbench.com/fitting/x/1');
    assert.equal(byName(foot, t('fm.ed.19.act.copyLink'), 'button').length, 1);
    assert.equal(byClass(p, 'fm-bdg')[0]!.textContent, '⦾EVE Workbench');
  });
  test('CREDITS: a stored source key shows as its display name in the footer and the gone message', async () => {
    const wb = row({ id: 'w9', root: 'community', name: 'Cheap T4 Abyss', provenance: { source: 'dataapi', ref: { kind: 'dataapi', fitId: 'w9' }, sourceName: 'workbench', author: 'Pilot Nim', license: 'CC BY-SA 4.0', sourceUrl: 'https://eveworkbench.com/fitting/x/1' } });
    const gone = `${'EVE Workbench'} no longer lists this fit. Your copy stays.`;
    const r = rig(viewOf([LOCALS[3]!, wb], { state: 'results', communityPrompt: null }), { hooks: { loadCopy: async () => ({ kind: 'gone', id: 'fm.lb.14', badge: t('fm.bd.noLongerListed'), text: gone }) } });
    await open(r);
    assert.equal(byClass(preview(r), 'fm-attr')[0]!.children[0]!.textContent, 'Source: EVE Workbench · by Pilot Nim · CC BY-SA 4.0');
    assert.equal(byClass(preview(r), 'fm-msg')[0]!.textContent, gone);
    const u = rig(viewOf([LOCALS[3]!, row({ id: 'w8', root: 'community', name: 'Cheap T4 Abyss', provenance: { ...wb.provenance, sourceName: 'Fixture Workbench' } })], { state: 'results', communityPrompt: null }), { hooks: { loadCopy: () => new Promise(() => undefined) } });
    await open(u);
    assert.equal(byClass(preview(u), 'fm-attr')[0]!.children[0]!.textContent, 'Source: Fixture Workbench · by Pilot Nim · CC BY-SA 4.0');
  });
  describe('CREDITS: support note in the preview', () => {
    const wbRow = (id: string, sourceName?: string): LibraryRow => row({ id, root: 'community', name: 'Cheap T4 Abyss', provenance: { source: 'dataapi', ref: { kind: 'dataapi', fitId: id }, ...(sourceName === undefined ? {} : { sourceName }), author: 'Pilot Nim', license: 'CC BY-SA 4.0', sourceUrl: 'https://eveworkbench.com/fitting/x/1' } });
    const pending = { hooks: { loadCopy: () => new Promise<CopyOutcome>(() => undefined) } };
    const notes = async (sourceName?: string): Promise<{ r: Rig; foots: FakeNode[] }> => {
      const r = rig(viewOf([LOCALS[3]!, wbRow('s1', sourceName)], { state: 'results', communityPrompt: null }), pending);
      await open(r);
      return { r, foots: byClass(preview(r), 'fm-attr') };
    };
    const walk = (n: FakeNode): FakeNode[] => [n, ...n.children.flatMap(walk)];
    const buttonOf = (f: FakeNode): FakeNode => walk(f).find((n) => n.tagName.toLowerCase() === 'button')!;
    const spansOf = (f: FakeNode): string[] => f.children.filter((c) => c.tagName.toLowerCase() === 'span').map((c) => c.textContent);
    test('a workbench fit shows the note after the attribution footer', async () => {
      const { foots } = await notes('workbench');
      assert.equal(foots.length, 2);
      assert.deepEqual(spansOf(foots[1]!), [t('fm.cr.workbench'), SUPPORT_URL, t('fm.cr.workbench.tail')]);
      assert.deepEqual(spansOf(foots[1]!), ['EVE Workbench shares its fit library for free. Support it:', 'https://eveworkbench.com/support-us', 'EVE-Cyno is not affiliated with EVE Workbench.']);
      assert.equal(byClass(foots[1]!, 'fm-url')[0]!.textContent, SUPPORT_URL);
      assert.equal(buttonOf(foots[1]!).textContent, 'Copy support link');
      assert.ok(byClass(foots[1]!, 'fm-btn').length === 1 && byClass(foots[1]!, 'is-sm').length === 1);
    });
    test('an abysstracker fit shows its note', async () => {
      const { foots } = await notes('abysstracker');
      assert.equal(foots.length, 2);
      assert.deepEqual(spansOf(foots[1]!), [t('fm.cr.abysstracker'), SUPPORT_URL, t('fm.cr.abysstracker.tail')]);
      assert.deepEqual(spansOf(foots[1]!), ['Abyss Tracker is run by the EVE Workbench team. Support it:', 'https://eveworkbench.com/support-us', 'EVE-Cyno is not affiliated with them.']);
    });
    test('other or missing sources show no note', async () => {
      assert.equal((await notes('Fixture Workbench')).foots.length, 1);
      assert.equal((await notes()).foots.length, 1);
    });
    test('the button copies the support link through copyAttribution', async () => {
      const { r, foots } = await notes('workbench');
      buttonOf(foots[1]!).click(); await tick();
      assert.deepEqual(r.calls.filter((x) => x[0] === 'copyAttribution'), [['copyAttribution', 'https://eveworkbench.com/support-us']]);
    });
    test('the note holds no link element', async () => {
      const { foots } = await notes('workbench');
      assert.equal(walk(foots[1]!).filter((n) => n.tagName.toLowerCase() === 'a').length, 0);
    });
  });
  test('the copy fills the slot list by group with counts, charges and state; the attribution stays', async () => {
    const r = rig(community, { hooks: { loadCopy: async () => GOOD_COPY } });
    await open(r);
    const sl = byClass(preview(r), 'fm-sl')[0]!;
    assert.equal(sl.getAttribute('aria-label'), 'Slots');
    const heads = byClass(sl, 'fm-slg').map((g) => g.textContent);
    assert.ok(heads.some((h) => h.startsWith('Low slots')), heads.join());
    assert.ok(byClass(sl, 'fm-slr').length >= 2);
    assert.match(sl.textContent, /Gyrostabilizer II/);
    assert.match(sl.textContent, /1MN Afterburner II/);
    assert.equal(byClass(preview(r), 'fm-attr').length, 1);
  });
  test('a copy that is gone or an error says so in the preview; attribution stays', async () => {
    const r = rig(community, { hooks: { loadCopy: async () => ({ kind: 'rateLimited', id: 'fm.sr.5', text: t('fm.sr.5') }) } });
    await open(r);
    assert.equal(byClass(preview(r), 'fm-msg')[0]!.textContent, t('fm.sr.5'));
    assert.equal(byClass(preview(r), 'fm-attr').length, 1);
  });
  test('Save to Local saves a local copy through the app and says so', async () => {
    const r = rig(community, { hooks: { loadCopy: async () => GOOD_COPY } });
    await open(r);
    byName(preview(r), t('fm.sr.11.act.saveLocal'), 'button')[0]!.click(); await tick();
    assert.deepEqual(r.calls.filter((x) => x[0] === 'saveCommunity'), [['saveCommunity', 'w1', 'local']]);
    assert.equal(byClass(preview(r), 'fm-toast').length, 1);
  });
  test('Open as draft runs the hook with the fit id', async () => {
    const opened: string[] = [];
    const r = rig(community, { hooks: { loadCopy: async () => GOOD_COPY, onOpenDraft: (id) => { opened.push(id); } } });
    await open(r);
    byName(preview(r), t('fm.sr.11.act.openDraft'), 'button')[0]!.click();
    assert.deepEqual(opened, ['w1']);
  });
  test('J: the preview closes when Open as draft succeeds, and when the editor shows another fit; a failed Open as draft keeps it', async () => {
    const failing = rig(community, { hooks: { loadCopy: async () => GOOD_COPY, onOpenDraft: () => false } });
    await open(failing);
    byName(preview(failing), t('fm.sr.11.act.openDraft'), 'button')[0]!.click(); await tick();
    assert.equal(byClass(failing.root, 'fm-ed-pane').length, 1, 'the failure leaves the preview and its Save to Local');
    const r = rig(community, { hooks: { loadCopy: async () => GOOD_COPY, onOpenDraft: () => true } });
    await open(r);
    byName(preview(r), t('fm.sr.11.act.openDraft'), 'button')[0]!.click(); await tick();
    assert.equal(byClass(r.root, 'fm-ed-pane').length, 0, 'the preview is gone, the editor shows the draft');
    const r2 = rig(community, { hooks: { loadCopy: async () => GOOD_COPY } });
    await open(r2); assert.equal(byClass(r2.root, 'fm-ed-pane').length, 1);
    r2.setEditorRow('somewhere-else');
    assert.equal(byClass(r2.root, 'fm-ed-pane').length, 0, 'another row opened in the editor: no preview over it');
  });
  test('Copy EFT goes through the app with the community provenance and offers Copy attribution (EX-7)', async () => {
    const r = rig(community, { hooks: { loadCopy: async () => GOOD_COPY } });
    await open(r);
    byName(preview(r), t('fm.sr.11.act.copyEft'), 'button')[0]!.click(); await tick();
    assert.deepEqual(r.calls.filter((x) => x[0] === 'copyEft'), [['copyEft', 'Cheap T4 Abyss']]);
    const toast = byClass(preview(r), 'fm-toast')[0]!;
    assert.equal(toast.querySelector('p')!.textContent, t('fm.ex.7', { name: 'Cheap T4 Abyss' }));
    byName(toast, t('fm.ex.7.act.copyAttribution'), 'button')[0]!.click(); await tick();
    assert.deepEqual(r.calls.filter((x) => x[0] === 'copyAttribution').length, 1);
    assert.equal(byClass(preview(r), 'fm-toast')[0]!.querySelector('p')!.textContent, t('fm.ex.7.done'));
  });
  test('a failed Copy EFT shows a warning toast, not silence', async () => {
    const r = rig(community, { hooks: { loadCopy: async () => GOOD_COPY }, copyFails: true });
    await open(r);
    byName(preview(r), t('fm.sr.11.act.copyEft'), 'button')[0]!.click(); await tick();
    const toast = byClass(preview(r), 'fm-toast')[0]!;
    assert.equal(toast.getAttribute('data-tone'), 'warn');
    assert.equal(toast.querySelector('p')!.textContent, t('fm.ex.fail.copy'));
  });
  test('Copy EFT waits for the copy: disabled while it loads', async () => {
    const r = rig(community, { hooks: { loadCopy: () => new Promise(() => undefined) } });
    await open(r);
    assert.equal(byName(preview(r), t('fm.sr.11.act.copyEft'), 'button')[0]!.hasAttribute('disabled'), true);
  });
  test('Copy link copies the source URL through the app', async () => {
    const r = rig(community, { hooks: { loadCopy: async () => GOOD_COPY } });
    await open(r);
    byName(preview(r), t('fm.ed.19.act.copyLink'), 'button')[0]!.click(); await tick();
    assert.deepEqual(r.calls.filter((x) => x[0] === 'copyAttribution'), [['copyAttribution', 'https://eveworkbench.com/fitting/x/1']]);
  });
  test('Escape closes the preview and gives focus back to the result row', async () => {
    const r = rig(community, { hooks: { loadCopy: async () => GOOD_COPY } });
    await open(r);
    preview(r).key('Escape');
    assert.equal(byClass(r.root, 'fm-ed-pane').length, 0);
    assert.equal(nm(r.doc.activeElement as FakeNode).includes('Cheap T4 Abyss'), true);
  });
  test('the preview can live in another host', async () => {
    const { doc, root } = makeDom();
    const there = doc.createElement('div'); root.appendChild(there);
    const r = rig(community, { hooks: { loadCopy: async () => GOOD_COPY, previewHost: there as unknown as HTMLElement } });
    await open(r);
    assert.equal(byClass(r.root, 'fm-ed-pane').length, 0);
    assert.equal(r.root.querySelector('.fm-ed-pane'), null);
  });
  test('a community name with bidi controls is cleaned in the preview', async () => {
    const evil = row({ id: 'w9', root: 'community', name: 'Bad‮name' });
    const r = rig(viewOf([evil], { state: 'results', communityPrompt: null }), { hooks: { loadCopy: async () => ({ ...GOOD_COPY, name: 'Bad‮name' }) } });
    rows(r)[0]!.click(); await tick();
    assert.equal(preview(r).textContent.includes('‮'), false);
  });
});

describe('with a real app', () => {
  test('a local search result renders and opens through the app', async () => {
    const r = await realRig();
    await r.app.importOpen(); await r.app.importRead(RIFTER); await r.app.importRun({ kind: 'local' }); await r.app.settled();
    const view = mount(asDoc(r.doc), asEl(r.root), r.app);
    const box = r.root.querySelector('input')!;
    box.value = 'rifter'; box.dispatch('input'); await tick();
    const rs = byClass(r.root, 'fm-srr');
    assert.ok(rs.length >= 2, `rows ${rs.length}`);
    assert.match(rs[0]!.textContent, /Rifter/);
    assert.equal(byClass(r.root, 'fm-sr-g')[0]!.children[0]!.textContent, 'Local');
    view.destroy();
  });
});
