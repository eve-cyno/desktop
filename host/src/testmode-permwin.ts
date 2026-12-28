// --test=ui-permwin (test builds only): the permissions window  through the real renderer. The batchable asks are synthetic PromptViews put
// straight into the queue (as ui-prompt's optional-permission checks do), so each case reads the exact answer the queue resolves per entry: the page is the real renderer, the
// answer path is the real prompt.answerBatch (rules 1-9). The host's own rules are proved by selftest-hostui, the queue's by selftest-prompts, what startAll batches by
// selftest-loader. Every case uses plugin ids of its own (the renderer keeps ticks and open sections per plugin id while the id stays in the line).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { BrowserWindow } from 'electron';
import { clearWindowSpots, click, FIXTURE, loaded, booted, page, pageG, reporter, until } from './testmode-ui';
import { copyPlugin, done } from './testmodes';
import { ScriptedPrompter, ensureGrant } from './grants';
import type { Answer } from './grants';
import { IMP, LINES, SK } from './testmode-optprompt';
import type { StartProduct } from './testmode-tray';
import type { PermLine, PromptView } from '../shared/hostui';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const J = JSON.stringify;
const near = (a: number, b: number) => Math.abs(a - b) <= 2;
const ARMED = 700; // the window ignores its buttons for 500 ms after it shows (and after it regains the focus)

export async function runUiPermwinTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const check = reporter(failed);
  const timer = setTimeout(() => done(false, 'timeout'), 300_000);
  try {
    clearWindowSpots();
    const run = Date.now().toString(36);
    const h = await start({ hidden: false, dirs: [], characters: () => [{ id: 9101, name: 'Pilot One' }, { id: 9102, name: 'Pilot Two' }] });
    const host = h.host;
    check('UI-load', await until(15_000, () => loaded(h)) && await until(10_000, () => booted(h)));
    const main = h.main()!;
    const wc = () => h.mainWindow.hostView()!.webContents;

    // ---- helpers ----------------------------------------------------------------------------------------------------------------------------------------------
    const got = new Map<string, Answer | 'gone'>();
    const pid = (tag: string) => `dev.evecyno.test.pw${tag}${run}`;
    const req = (kind: PermLine['kind'], title: string): PermLine => ({ kind, title, detail: `${title}.`, mono: [] });
    const view = (tag: string, o: Partial<PromptView> = {}): PromptView => ({
      id: h.prompts.reserve(), pluginId: pid(tag), name: `Plug ${tag.toUpperCase()}`, author: 'Vael Industries', version: '1.0.0', colorClass: 'c-fit', kind: 'install', source: 'bundled',
      lines: [req('files', 'Save and open files you pick')], unchanged: [], charactersAsked: false, ...o,
    });
    const post = (vs: PromptView[]): void => {
      for (const v of vs) {
        got.delete(v.id);
        h.prompts.enqueue(v.pluginId, v, v.id, { batchable: true }).then(a => { got.set(v.id, a); }, () => { got.set(v.id, 'gone'); });
      }
    };
    const batchIds = () => h.prompts.currentBatch()?.ids ?? [];
    const q = <T>(js: string) => page<T>(h, js);
    const qG = <T>(js: string) => pageG<T>(h, js);
    const count = (sel: string) => q<number>(`document.querySelectorAll(${J(sel)}).length`);
    const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
    const text = (sel: string) => q<string>(`(document.querySelector(${J(sel)})?.textContent ?? '').trim()`);
    const labels = () => q<string[]>(`[...document.querySelectorAll('.dlg-f .btn')].filter(b => !b.hidden && getComputedStyle(b).display !== 'none').map(b => b.textContent.trim())`);
    const btnJs = (label: string) => `[...document.querySelectorAll('.dlg-f .btn')].find(b => b.textContent.trim() === ${J(label)})`;
    const btnDis = (label: string) => q<boolean>(`!!${btnJs(label)}?.classList.contains('dis')`);
    const btnFind = (prefix: string) => q<string | null>(`([...document.querySelectorAll('.dlg-f .btn')].find(b => !b.hidden && b.textContent.trim().startsWith(${J(prefix)})))?.textContent.trim() ?? null`);
    const clickBtn = (label: string) => qG<boolean>(`(() => { const b = ${btnJs(label)}; if (!b) return false; b.click(); return true; })()`); // a real press carries a user gesture (rule 9)
    const fk = (key: string) => `[data-fk="${key}"]`;
    const tickOf = (v: PromptView) => fk(`t:${v.id}`);
    const detOf = (v: PromptView) => fk(`d:${v.id}`);
    const checked = (sel: string) => q<string | null>(`document.querySelector(${J(sel)})?.getAttribute('aria-checked') ?? null`);
    const rowsN = () => count('.dlg .pa-row');
    const note = () => text('.dlg-f .pa-note');
    /** The window shows these members (the queue's batch and the drawn rows), past its 500 ms lock. */
    const up = async (vs: PromptView[], arm = true): Promise<boolean> => {
      const ok = await until(10_000, async () => J(batchIds()) === J(vs.map(v => v.id)) && await rowsN() === vs.length);
      if (arm) await sleep(ARMED);
      return ok;
    };
    const quiet = () => until(10_000, async () => h.prompts.current() === null && h.prompts.currentBatch() === null && !(await exists('.scrim')));
    const settled = (vs: PromptView[]) => until(5_000, () => vs.every(v => got.has(v.id)));
    const dec = (v: PromptView) => { const a = got.get(v.id); return a === undefined ? 'pending' : a === 'gone' ? 'gone' : a.decision; };
    const decs = (vs: PromptView[]) => J(vs.map(dec));
    /** Drops what a case left behind, so the next one starts from an empty line. */
    const clear = async (vs: PromptView[]): Promise<void> => {
      for (const v of vs) h.prompts.cancel(v.pluginId);
      await quiet();
    };
    const setSize = async (width: number, height: number): Promise<boolean> => {
      main.setBounds({ x: 100, y: 100, width, height });
      return until(5_000, () => near(main.getContentBounds().width, width) && near(main.getContentBounds().height, height));
    };
    await setSize(1280, 820);

    // ---- (a) five built-ins at once: one window, N rows, Allow all (N), one answer each ----------------------------------------------------------------------
    {
      const vs = ['a1', 'a2', 'a3', 'a4', 'a5'].map(t => view(t));
      post(vs);
      const shown = await up(vs);
      const labs = await labels();
      check('PW-a-one-window', shown && await rowsN() === 5 && await count('.scrim .dlg') === 1 && h.prompts.current() === null, J({ ids: batchIds().length, labs }));
      check('PW-a-allow-all-label', labs.includes('Allow all (5)') && labs.includes('Refuse all') && !labs.some(l => l.startsWith('Allow selected')), J(labs));
      check('PW-a-bundled-start-ticked-closed', (await Promise.all(vs.map(v => checked(tickOf(v))))).every(s => s === 'true') && await count('.pa-open') === 0 && await count('.pa-st:not([hidden])') === 0);
      await clickBtn('Allow all (5)');
      check('PW-a-each-gets-an-answer', await settled(vs) && decs(vs) === J(vs.map(() => 'allow')) && vs.every(v => { const a = got.get(v.id) as Answer; return a.selected === undefined && a.declined === undefined; }), decs(vs));
      check('PW-a-closes', await quiet());
    }

    // ---- (b) Refuse all: every plugin denied, the note names "Needs permission." for a partial refusal --------------------------------------------------------
    {
      const vs = ['b1', 'b2', 'b3'].map(t => view(t));
      post(vs);
      await up(vs);
      await q<boolean>(`(() => { document.querySelector(${J(tickOf(vs[1]))}).click(); return true; })()`);
      check('PW-b-note-needs-permission', (await note()) === '1 plugin will be refused. Home shows “Needs permission.” on it.', await note());
      await clickBtn('Refuse all');
      check('PW-b-all-deny', await settled(vs) && decs(vs) === J(['deny', 'deny', 'deny']), decs(vs));
      check('PW-b-closes', await quiet());
    }

    // ---- (c) an untick: Allow all skips that plugin, the label and the counts follow ------------------------------------------------------------------------------
    {
      const vs = ['c1', 'c2', 'c3'].map(t => view(t));
      post(vs);
      await up(vs);
      check('PW-c-before', (await labels()).includes('Allow all (3)'), J(await labels()));
      await click(h, tickOf(vs[1]));
      const labs = await labels();
      check('PW-c-label-and-counts', labs.includes('Allow all (2)') && labs.includes('Allow selected (2)') && await checked(tickOf(vs[1])) === 'false'
        && await exists(`${tickOf(vs[1])}`) && await q<boolean>(`!document.querySelector('.pa-row.off .pa-st')?.hidden`), J(labs));
      await click(h, tickOf(vs[1])); // ticked again: back to three
      check('PW-c-retick', (await labels()).includes('Allow all (3)') && !(await labels()).some(l => l.startsWith('Allow selected')), J(await labels()));
      await click(h, tickOf(vs[1]));
      await clickBtn('Allow all (2)');
      check('PW-c-answers', await settled(vs) && decs(vs) === J(['allow', 'deny', 'allow']), decs(vs));
      await quiet();
    }

    // ---- (d) an optional switch off: the declined key goes in the grant ----------------------------------------------------------------------------------------
    {
      const optSk: PermLine = { ...LINES.skills }, optIm: PermLine = { ...LINES.implants };
      const vs = [view('d1', { lines: [req('files', 'Save and open files you pick'), optSk, optIm] }), view('d2')];
      post(vs);
      await up(vs);
      await click(h, detOf(vs[0]));
      const sw = `.pa-row .tog[data-key="esi:${SK}"]`;
      check('PW-d-switch-shown', await up(vs, false) && await exists(sw) && await count('.pa-row .tog[data-key]') === 2, `${await count('.pa-row .tog')}`);
      await click(h, sw);
      check('PW-d-switch-off', await q<string | null>(`document.querySelector(${J(sw)}).getAttribute('aria-checked')`) === 'false' && (await note()).includes('1 optional item is off.'), await note());
      await clickBtn((await btnFind('Allow all')) ?? 'Allow all (2)');
      check('PW-d-declined-in-grant', await settled(vs) && decs(vs) === J(['allow', 'allow'])
        && J((got.get(vs[0].id) as Answer).declined) === J({ esi: [SK] }) && (got.get(vs[1].id) as Answer).declined === undefined, J(got.get(vs[0].id)));
      await quiet();
    }

    // ---- (e) a plugin that is not bundled: section open, tick off, scroll-to-end gate, never covered by Allow all --------------------------------------------------
    {
      await setSize(1000, 560);
      const many: PermLine[] = Array.from({ length: 16 }, (_, i) => req('files', `Row number ${i + 1} of the long list`));
      const a = view('e1'), b = view('e2', { source: 'manual', name: 'Plug Outside', author: 'Somebody', lines: many });
      post([a, b]);
      await up([a, b]);
      check('PW-e-open-unticked', await checked(tickOf(b)) === 'false' && await exists(`.pa-row:not(:first-child) .pa-open`) && (await count('.pa-open')) === 1 && await checked(tickOf(a)) === 'true' && await count('.pa-grp') === 2);
      check('PW-e-label-from-eve-cyno', !(await labels()).some(l => l.startsWith('Allow selected')) && (await labels()).includes('Allow all from EVE-Cyno (1)'), J(await labels())); // defaults: nothing customised, so no Allow selected
      await click(h, tickOf(b));
      check('PW-e-gate-blocks-tick', await checked(tickOf(b)) === 'false' && (await note()) === 'Plug Outside: read the whole list to tick it.', await note());
      await q<boolean>(`(() => { const l = document.querySelector('.dlg-l'); const i = l.querySelector('.in'); l.dispatchEvent(new WheelEvent('wheel', { deltaY: 4000, bubbles: true, cancelable: true })); l.scrollTop = l.scrollHeight; l.dispatchEvent(new Event('scroll')); return true; })()`);
      // The gate moves `.in` by `top`; drive it to the end by wheel steps until the tick takes.
      let ticked = false;
      for (let i = 0; i < 40 && !ticked; i++) {
        await q<boolean>(`(() => { const l = document.querySelector('.dlg-l'); l.dispatchEvent(new WheelEvent('wheel', { deltaY: 600, bubbles: true, cancelable: true })); return true; })()`);
        await sleep(60);
        await click(h, tickOf(b));
        ticked = await checked(tickOf(b)) === 'true';
      }
      check('PW-e-tick-after-reading', ticked, await note());
      const labs = await labels();
      check('PW-e-allow-selected-shown', labs.includes('Allow selected (2)') && labs.includes('Allow all from EVE-Cyno (1)'), J(labs));
      await clickBtn('Allow all from EVE-Cyno (1)');
      check('PW-e-allow-all-never-covers-it', await settled([a, b]) && decs([a, b]) === J(['allow', 'deny']), decs([a, b]));
      await quiet();
      // And Allow selected carries the tick (rule 7) for the one the user ticked.
      const c = view('e3'), d = view('e4', { source: 'manual', name: 'Plug Outside', author: 'Somebody', lines: [req('files', 'One short row')] });
      post([c, d]);
      await up([c, d]);
      await click(h, tickOf(d)); // the list fits: it is read
      check('PW-e-short-list-ticks', await checked(tickOf(d)) === 'true', await note());
      await clickBtn('Allow selected (2)');
      check('PW-e-allow-selected-ticked', await settled([c, d]) && decs([c, d]) === J(['allow', 'allow']), decs([c, d]));
      await quiet();
      await setSize(1280, 820);
    }

    // ---- (f) Escape does nothing; the game window keeps the focus ---------------------------------------------------------------------------------------------
    {
      // A stand-in game window takes the focus first; the batch must not pull it away. Under Xvfb without a window manager getFocusedWindow() can stay null
      // even after focus(): then the assertion degrades to "still the same value (null) after the batch", the best this environment can show.
      const game = new BrowserWindow({ width: 320, height: 200, show: true, title: 'EVE - stand-in game window' });
      await game.loadURL('data:text/html,<title>game</title>');
      game.focus();
      await sleep(300);
      const before = BrowserWindow.getFocusedWindow()?.id ?? null;
      const vs = ['f1', 'f2'].map(t => view(t));
      post(vs);
      await up(vs);
      for (const type of ['keyDown', 'keyUp'] as const) wc().sendInputEvent({ type, keyCode: 'Escape' });
      await sleep(400);
      check('PW-f-escape-nothing', J(batchIds()) === J(vs.map(v => v.id)) && await rowsN() === 2 && vs.every(v => !got.has(v.id)), J(batchIds()));
      check('PW-f-focus-not-taken', (BrowserWindow.getFocusedWindow()?.id ?? null) === before && (before === null || before === game.id), `${before} (game ${game.id}) -> ${BrowserWindow.getFocusedWindow()?.id ?? null}`);
      game.destroy();
      await clear(vs);
    }

    // ---- (g) a first run with bundled Intel (choose mode, no picks) -------------------------------------------------------------------------------------------
    {
      const intel = view('g1', { name: 'Intel', charactersAsked: true, charactersLevel: 'selected', lines: [req('files', 'Read your game logs')] });
      const other = view('g2');
      post([intel, other]);
      await up([intel, other]);
      const labs = await labels();
      check('PW-g-allow-all-enabled', labs.includes('Allow all (1)') && !(await btnDis('Allow all (1)')), J(labs));
      check('PW-g-note', (await note()) === 'Intel: no characters chosen, it will be refused.', await note());
      await clickBtn('Allow all (1)');
      check('PW-g-one-click-intel-denied', await settled([intel, other]) && decs([intel, other]) === J(['deny', 'allow']), decs([intel, other]));
      await quiet();
    }

    // ---- (h) an optional-only entry with every switch off goes out as a refusal and is not counted ---------------------------------------------------------------
    // Defensive, renderer-only: the product never builds this batch (isBatchable excludes optionalOnly entries), so this checks that the window itself stays
    // correct if one ever arrives; it is not a product path.
    {
      const optOnly = view('h1', { kind: 'update', previousVersion: '0.9.0', optionalOnly: true, lines: [{ ...LINES.skills, new: true }, { ...LINES.implants, new: true }] });
      const other = view('h2');
      post([optOnly, other]);
      await up([optOnly, other]);
      check('PW-h-counted-before', (await labels()).includes('Allow all (2)'), J(await labels()));
      await click(h, detOf(optOnly));
      await up([optOnly, other], false);
      for (const key of [`esi:${SK}`, `esi:${IMP}`]) await click(h, `.pa-row .tog[data-key="${key}"]`);
      check('PW-h-excluded-from-counts', (await labels()).includes('Allow all (1)'), J(await labels()));
      await clickBtn('Allow all (1)');
      check('PW-h-sent-as-deny', await settled([optOnly, other]) && decs([optOnly, other]) === J(['deny', 'allow']), decs([optOnly, other]));
      await quiet();
    }

    // ---- (i) Tab and Space on .pa-chk toggle while the main window is focused ---------------------------------------------------------------------------------
    {
      const vs = ['i1', 'i2'].map(t => view(t));
      post(vs);
      await up(vs);
      main.focus();
      // a window manager grants focus asynchronously (KWin on Wayland); a key sent before that is dropped
      for (let n = 0; n < 50 && !(main.isFocused() && wc().isFocused()); n++) { wc().focus(); await sleep(100); }
      // a window that gains focus arms the dialog again for ARM_MS: presses before the page time in data-prompt-armed are ignored
      for (let n = 0; n < 50 && !(await q<boolean>(`performance.now() >= Number(document.body.dataset.promptArmed || 0)`)); n++) await sleep(100);
      await sleep(100);
      const key = (keyCode: string) => {
        wc().sendInputEvent({ type: 'keyDown', keyCode });
        if (keyCode === 'Space') wc().sendInputEvent({ type: 'char', keyCode: ' ' }); // a real desktop's page activates a checkbox on the character event
        wc().sendInputEvent({ type: 'keyUp', keyCode });
      };
      await q<boolean>(`(() => { document.querySelector(${J(tickOf(vs[0]))}).focus(); return true; })()`);
      key('Space');
      await sleep(200);
      check('PW-i-space-unticks', await checked(tickOf(vs[0])) === 'false', await q<string>(`document.activeElement?.dataset?.fk ?? ''`));
      key('Space');
      await sleep(200);
      check('PW-i-space-reticks', await checked(tickOf(vs[0])) === 'true');
      key('Tab');
      await sleep(200);
      const at = await q<string>(`document.activeElement?.dataset?.fk ?? ''`);
      check('PW-i-tab-moves', at !== '' && at !== `t:${vs[0].id}` && await q<boolean>(`!!document.activeElement.closest('.dlg')`), at);
      await q<boolean>(`(() => { document.querySelector(${J(tickOf(vs[1]))}).focus(); return true; })()`);
      key('Space');
      await sleep(200);
      check('PW-i-space-second-row', await checked(tickOf(vs[1])) === 'false' && await checked(tickOf(vs[0])) === 'true');
      await clear(vs);
    }

    // ---- (j) batch to single and back leaves no stuck layer or scrim ------------------------------------------------------------------------------------------
    {
      const vs = ['j1', 'j2'].map(t => view(t));
      post(vs);
      await up(vs);
      h.prompts.cancel(vs[0].pluginId); // a batch of two minus one is a single prompt
      check('PW-j-becomes-single', await until(10_000, async () => h.prompts.currentBatch() === null && h.prompts.current()?.id === vs[1].id && await rowsN() === 0 && await exists('.scrim .dlg')), J(batchIds()));
      check('PW-j-one-scrim', await count('.scrim') === 1);
      h.prompts.cancel(vs[1].pluginId);
      check('PW-j-nothing-stuck', await quiet() && await count('.scrim') === 0 && await count('.dlg') === 0 && await q<boolean>(`!document.body.classList.contains('prompting') && !document.querySelector('.layer .scrim')`));
      const ws = ['j3', 'j4'].map(t => view(t));
      post(ws);
      check('PW-j-and-back', await up(ws) && await count('.scrim') === 1 && await rowsN() === 2);
      await clear(ws);
      check('PW-j-clean-again', await count('.scrim') === 0);
    }

    // ---- (k) an update row: the "New" tag and the summary on one line; the status shows and hides with the tick ------------------------------------------------------
    {
      const upd = view('k1', { kind: 'update', previousVersion: '0.9.0', lines: [{ ...req('files', 'Save and open files you pick'), new: true }], unchanged: [req('fit', 'Use the fitting engine')] });
      const upd2 = view('k2', { kind: 'update', previousVersion: '0.9.0', lines: [{ ...req('files', 'Save and open files you pick'), new: true }] });
      post([upd, upd2]);
      await up([upd, upd2]);
      const info = await q<{ tag: string; line: string; oneLine: boolean; head: string }>(`(() => { const s = document.querySelector('.pa-row .pa-m .s'); const t = s.querySelector('.tag'); const r = s.getBoundingClientRect(); const tr = t.getBoundingClientRect();
        return { tag: t.textContent.trim(), line: s.textContent.trim(), oneLine: tr.height > 0 && r.height < tr.height * 2.2, head: document.querySelector('.dlg h2').textContent + '|' + document.querySelector('.dlg-f .btn.n').textContent }; })()`);
      check('PW-k-new-tag-and-summary', info.tag === 'New' && info.line.length > 'New'.length + 2 && info.oneLine && info.head === 'Permissions|Don’t allow', J(info));
      check('PW-k-allow-all-updates', (await labels()).includes('Allow all updates (2)'), J(await labels()));
      const hidden = () => q<boolean>(`document.querySelector('.pa-row .pa-st').hidden`);
      check('PW-k-st-hidden-ticked', await hidden());
      await click(h, tickOf(upd));
      check('PW-k-st-shown-unticked', !(await hidden()) && (await text('.pa-row .pa-st')) === 'Will be refused', await text('.pa-row .pa-st'));
      await click(h, tickOf(upd));
      check('PW-k-st-hidden-again', await hidden());
      await clear([upd, upd2]);
    }

    // ---- (l) 150 % text size: the footer buttons are not clipped -----------------------------------------------------------------------------------------------
    {
      await h.appearance.set({ textSize: 150 });
      await setSize(1100, 760);
      const vs = ['l1', 'l2', 'l3'].map(t => view(t, { name: `Plugin with a rather long name ${t}` }));
      vs[1] = { ...vs[1], source: 'manual', author: 'Somebody' };
      post(vs);
      await up(vs);
      await click(h, tickOf(vs[2])); // a customised window shows all three footer buttons
      await sleep(250);
      const fit = await q<{ n: number; bad: string[] }>(`(() => { const d = document.querySelector('.dlg').getBoundingClientRect(); const bad = [];
        const btns = [...document.querySelectorAll('.dlg-f .btn')].filter(b => !b.hidden && getComputedStyle(b).display !== 'none');
        for (const b of btns) { const r = b.getBoundingClientRect(); if (r.left < d.left - 0.5 || r.right > d.right + 0.5 || r.bottom > d.bottom + 0.5 || r.width < 20 || b.scrollWidth > b.clientWidth + 1) bad.push(b.textContent.trim() + ' ' + Math.round(r.left) + '..' + Math.round(r.right) + ' of ' + Math.round(d.left) + '..' + Math.round(d.right)); }
        const f = document.querySelector('.dlg-f'); if (f.scrollWidth > f.clientWidth + 1) bad.push('footer overflows'); return { n: btns.length, bad }; })()`);
      check('PW-l-footer-buttons-fit-150', fit.n >= 2 && fit.bad.length === 0, J(fit));
      await clear(vs);
      await h.appearance.set({ textSize: 100 });
      await setSize(1280, 820);
    }

    // ---- (m) a resize redraw keeps the ticks and the open sections -------------------------------------------------------------------------------------------
    {
      const vs = ['m1', 'm2', 'm3'].map(t => view(t));
      post(vs);
      await up(vs);
      await click(h, tickOf(vs[1]));
      await click(h, detOf(vs[0]));
      const stamp = await q<number>(`window.__pw = Math.random()`);
      const before = J([await checked(tickOf(vs[0])), await checked(tickOf(vs[1])), await checked(tickOf(vs[2])), await count('.pa-open')]);
      await setSize(1100, 700);
      await sleep(600);
      const after = J([await checked(tickOf(vs[0])), await checked(tickOf(vs[1])), await checked(tickOf(vs[2])), await count('.pa-open')]);
      check('PW-m-resize-keeps-state', before === after && before === J(['true', 'false', 'true', 1]) && await q<boolean>(`window.__pw === ${stamp}`) && await rowsN() === 3, `${before} -> ${after}`);
      check('PW-m-labels-kept', (await labels()).includes('Allow all (2)'), J(await labels()));
      await setSize(1280, 820);
      await clear(vs);
    }

    // ---- (n) the 500 ms lock re-arms on a new batch id ---------------------------------------------------------------------------------------------------------
    {
      const vs = ['n1', 'n2', 'n3'].map(t => view(t));
      post(vs);
      await up(vs);
      const id0 = h.prompts.currentBatch()!.id;
      check('PW-n-armed-before', !(await btnDis('Allow all (3)')) && !(await btnDis('Refuse all')));
      h.prompts.cancel(vs[2].pluginId); // the window loses a member and gets a new id
      const second = [vs[0], vs[1]];
      const redrawn = await until(10_000, async () => h.prompts.currentBatch()?.id !== id0 && J(batchIds()) === J(second.map(v => v.id)) && await rowsN() === 2);
      const locked = await btnDis('Allow all (2)') && await btnDis('Refuse all') && (await note()) === 'Allow unlocks in a moment.';
      check('PW-n-relocks-on-new-id', redrawn && locked, `${redrawn} ${await note()}`);
      await clickBtn('Allow all (2)'); // a press inside the lock does nothing
      await sleep(100);
      check('PW-n-press-ignored-while-locked', !second.some(v => got.has(v.id)) && J(batchIds()) === J(second.map(v => v.id)));
      await sleep(ARMED);
      check('PW-n-unlocks-after', !(await btnDis('Allow all (2)')) && (await note()) === '');
      await clear(second);
    }

    // ---- (o) a second start of a granted plugin shows no window --------------------------------------------------------------------------------------------------
    {
      const id = pid('o1');
      const dst = copyPlugin(FIXTURE, id);
      const mf = JSON.parse(fs.readFileSync(path.join(dst, 'plugin.json'), 'utf8')) as Record<string, unknown>;
      mf.id = id; mf.name = 'Plug O';
      fs.writeFileSync(path.join(dst, 'plugin.json'), JSON.stringify(mf, null, 2));
      const added = host.registry.addPluginDir(dst).ok;
      await ensureGrant(host.grants, new ScriptedPrompter([{ decision: 'allow' }]), host.registry.manifestOf(id)!, {});
      void host.registry.activate(id).catch(() => {});
      await sleep(1_500);
      check('PW-o-second-start-no-window', added && h.prompts.current() === null && h.prompts.currentBatch() === null && !(await exists('.scrim')) && !h.prompts.has(id));
    }

    // ---- (p) the real start-up pass: several changed plugins give one window in the update state; one changed plugin stays single -----------------------------------
    // Granted at 1.0.0, then the manifest asks for more at 1.1.0 and startAll settles every entry (the only caller that sets the batch hint).
    {
      const grantOld = async (tag: string): Promise<string> => {
        const id = pid(tag);
        const dst = copyPlugin(FIXTURE, id);
        const mf = JSON.parse(fs.readFileSync(path.join(dst, 'plugin.json'), 'utf8')) as Record<string, unknown>;
        mf.id = id; mf.name = `Plug ${tag.toUpperCase()}`; mf.version = '1.0.0'; mf.contributes = {}; mf.permissions = { notifications: true };
        fs.writeFileSync(path.join(dst, 'plugin.json'), JSON.stringify(mf, null, 2));
        if (!host.registry.addPluginDir(dst).ok) throw new Error(`addPluginDir ${tag}`);
        await ensureGrant(host.grants, new ScriptedPrompter([{ decision: 'allow' }]), host.registry.manifestOf(id)!, {});
        mf.version = '1.1.0'; mf.permissions = { notifications: true, network: ['https://permwin-update.example'] };
        fs.writeFileSync(path.join(dst, 'plugin.json'), JSON.stringify(mf, null, 2));
        if (!host.registry.addPluginDir(dst).ok) throw new Error(`addPluginDir 1.1.0 ${tag}`);
        return id;
      };
      const ids = [await grantOld('p1'), await grantOld('p2'), await grantOld('p3')];
      void host.registry.startAll().catch(() => {});
      const shown = await until(15_000, () => batchIds().length >= 3 && ids.every(i => h.prompts.has(i)));
      await until(5_000, async () => (await rowsN()) >= 3);
      await sleep(ARMED);
      const labs = await labels();
      check('PW-p-update-one-window', shown && await count('.scrim .dlg') === 1 && h.prompts.current() === null && await exists('.pa-row'), J({ n: batchIds().length, labs }));
      check('PW-p-update-labels', labs.includes('Allow all updates (3)') && labs.includes('Don’t allow') && (await text('.dlg h2')) === 'Permissions', J(labs));
      await clickBtn('Don’t allow');
      check('PW-p-closes', await until(10_000, () => ids.every(i => !h.prompts.has(i))) && await quiet(), J(ids.map(i => h.prompts.has(i))));
      // one changed plugin: a single update prompt, no window
      const one = await grantOld('p4');
      void host.registry.startAll().catch(() => {});
      const single = await until(15_000, () => h.prompts.current()?.item.pluginId === one);
      check('PW-p-one-changed-single', single && h.prompts.currentBatch() === null && !(await exists('.pa-row')) && h.prompts.current()?.item.kind === 'update', J({ cur: h.prompts.current()?.item.kind, batch: h.prompts.currentBatch()?.ids.length }));
      h.prompts.cancel(one);
      await quiet();
    }
  } catch (e) {
    check('UI-permwin-ran', false, String((e as Error)?.stack ?? e));
  }
  clearTimeout(timer);
  done(failed.length === 0, failed.length === 0 ? undefined : `failed: ${failed.join(', ')}`);
}
