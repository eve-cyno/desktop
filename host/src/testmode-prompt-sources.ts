// The Source line of --test=ui-prompt: the install and update prompts name where the plugin comes
// from above "Asks for": a private source's name (cut with an ellipsis, in full as the title) and the not-reviewed line, the official index's name alone, nothing for a manual
// copy; in the plain dialog, the compact one (`.dlg.cmp`, narrow window) and the pop-out window. The views are synthetic PromptViews put straight into the queue (as the
// optional-permission checks do): the host's own `sourceKind` and `sourceName` are checked by selftest-hostui-market, selftest-install and selftest-plugin-updates; a view
// with no `sourceKind` draws no Source row. Screenshots land in tmp/ui-src-shots.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { page, until } from './testmode-ui';
import { dialogTools, optView } from './testmode-optprompt';
import type { OptPromptCtx } from './testmode-optprompt';
import type { PromptView } from '../shared/hostui';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const J = JSON.stringify;
const NAME_LONG = 'Northern Logistics and Industry Alliance of New Eden and Beyond';

export async function promptSourcesChecks(c: OptPromptCtx & {
  /** A plugin of its own in a pop-out window of its own (its prompts go there), and a script run in that page. */
  popped?: () => Promise<{ id: string; run: <T>(js: string) => Promise<T> } | null>;
  /** Only the pop-out part (the main window's frames ran in the other call). */
  popOnly?: boolean;
}): Promise<void> {
  const { h, check } = c;
  const t = dialogTools(c);
  const out = path.join(__dirname, '..', '..', 'tmp', 'ui-src-shots');
  fs.mkdirSync(out, { recursive: true });
  const shot = async (name: string): Promise<void> => {
    await sleep(350);
    const img = await h.mainWindow.hostView()!.webContents.capturePage();
    const s = img.getSize();
    fs.writeFileSync(path.join(out, `${name}-${s.width}x${s.height}.png`), img.toPNG());
  };
  const view = (o: Partial<PromptView> = {}): PromptView => optView(c, { name: 'Market Watch', author: 'Vael Industries', version: '1.0.2', colorClass: 'c-rose', ...o });
  const rows = () => t.q<{ sl: string; val: string; bad: boolean; src: boolean }[]>(`[...document.querySelectorAll('.scrim .dlg .dlg-b .sum')].map(r => ({ sl: r.querySelector('.sl').textContent, val: [...r.children].slice(1).map(x => x.textContent).join(''), bad: r.classList.contains('bad'), src: r.dataset.src === 'true' }))`);
  // the first footer button is the refusal (Deny, Not now, Keep <version>, Don't allow)
  const deny = async (s: { answer: Promise<unknown> }): Promise<void> => { await t.q<boolean>(`(() => { const b = document.querySelector('.dlg-f .btn'); if (!b) return false; b.click(); return true; })()`); await Promise.race([s.answer, sleep(10_000)]); if (!(await t.quiet())) h.prompts.cancel(c.pluginId); };

  if (!c.popOnly) {
  // ---- the plain install prompt ------------------------------------------------------------------------------------------------------------------------
  await c.setSize(1280, 820);
  {
    const s = await t.show(view({ source: 'market', sourceKind: 'official', sourceName: 'EVE-Cyno Marketplace' })); // the official index: the Source row only, with the name the host sends
    const r = await rows();
    check('UI-src-prompt-official', s.up && J(r.map(x => x.sl)) === J(['Source', 'Asks for']) && r[0].val === 'EVE-Cyno Marketplace' && !r[0].bad && r[0].src && (await t.text('.dlg .pbox .sub')).endsWith('· signed'), J(r));
    await shot('s6-install-official');
    await deny(s);
  }
  {
    const s = await t.show(view({ source: 'market' })); // The host named no index: no Source row (the page never says "EVE-Cyno Marketplace" by default)
    const r = await rows();
    check('UI-src-prompt-unnamed-none', s.up && !r.some(x => x.src) && !r.some(x => x.sl === 'Not reviewed') && J(r.map(x => x.sl)) === J(['Asks for']), J(r));
    await deny(s);
  }
  {
    const s = await t.show(view({ kind: 'update', source: 'market', sourceKind: 'private', sourceName: 'a removed source', previousVersion: '1.0.1' })); // a source no longer listed: the fixed text and the not-reviewed line
    const r = await rows();
    check('UI-src-prompt-removed-source', s.up && J(r.map(x => x.sl)) === J(['Source', 'Not reviewed', 'New']) && r[0].val === 'a removed source' && r[1].bad, J(r));
    await deny(s);
  }
  {
    const s = await t.show(view({ source: 'market', sourceKind: 'private', sourceName: 'Vael Industries' })); // a private source: the Source row, then the not-reviewed line
    const r = await rows();
    check('UI-src-prompt-private', s.up && J(r.map(x => x.sl)) === J(['Source', 'Not reviewed', 'Asks for']) && r[0].val === 'Vael Industries' && r[1].bad
      && r[1].val === 'EVE-Cyno does not review plugins from this source. Its operators decide what it lists.' && (await t.text('.dlg .pbox .sub')).endsWith('· signed'), J(r));
    check('UI-src-prompt-source-title', await t.q<boolean>(`(() => { const s = document.querySelector('.dlg .sum[data-src] span span'); return s.title === 'Vael Industries' && getComputedStyle(s).textOverflow === 'ellipsis'; })()`));
    await shot('s6-install-private');
    await deny(s);
  }
  {
    const s = await t.show(view({ source: 'market', sourceKind: 'private', sourceName: NAME_LONG })); // the user's own text: cut with an ellipsis, the whole name as the title
    check('UI-src-prompt-long-name', s.up && await t.q<boolean>(`(() => { const s = document.querySelector('.dlg .sum[data-src] span span'); return s.title === ${J(NAME_LONG)} && s.textContent === ${J(NAME_LONG)} && s.scrollWidth > s.clientWidth && getComputedStyle(s).maxWidth === '360px'; })()`));
    await shot('s11-prompt-long-name');
    await deny(s);
  }
  {
    const s = await t.show(view({ source: 'manual', author: undefined })); // a manual copy has its own "Not signed" row and no Source row
    const r = await rows();
    check('UI-src-prompt-manual-none', s.up && !r.some(x => x.src) && r.some(x => x.sl === 'Not signed'), J(r));
    await deny(s);
  }
  {
    const s = await t.show(view({ source: 'bundled' })); // a bundled plugin names no source
    check('UI-src-prompt-bundled-none', s.up && !(await rows()).some(x => x.src));
    await deny(s);
  }
  {
    const s = await t.show(view({ kind: 'runtime', source: 'market', sourceKind: 'private', sourceName: 'Vael Industries' })); // only the install and update prompts carry it
    check('UI-src-prompt-runtime-none', s.up && !(await rows()).some(x => x.src));
    await deny(s);
  }
  // ---- the update prompt -------------------------------------------------------------------------------------------------------------------------------------
  {
    const s = await t.show(view({ kind: 'update', source: 'market', sourceKind: 'private', sourceName: 'Vael Industries', previousVersion: '1.0.1', keepVersion: '1.0.1' }));
    const r = await rows();
    check('UI-src-prompt-update', s.up && J(r.map(x => x.sl)) === J(['Source', 'Not reviewed', 'New']) && r[0].val === 'Vael Industries' && (await t.text('.dlg-h')).startsWith('Permission update'), J(r));
    await shot('s6-update-private');
    await deny(s);
  }
  // ---- the compact prompt: narrow window; the Source and not-reviewed rows stay above the scrolling list -------------------------------------------------
  await c.setSize(960, 640);
  {
    const s = await t.show(view({ source: 'market', sourceKind: 'private', sourceName: 'Brask Logistics', name: 'JF Transport', colorClass: 'c-jf' }));
    const info = await t.q<{ cmp: boolean; above: boolean; vis: boolean }>(`(() => { const d = document.querySelector('.scrim .dlg'); const list = d.querySelector('.dlg-l'); const src = d.querySelector('.sum[data-src]'); const bad = d.querySelector('.sum.bad');
      const r = x => x.getBoundingClientRect(); return { cmp: d.classList.contains('cmp'), above: !!list && !list.contains(src) && !list.contains(bad) && r(src).bottom <= r(list).top + 1, vis: r(src).height > 0 && r(bad).height > 0 && getComputedStyle(src).display !== 'none' }; })()`);
    check('UI-src-prompt-compact', s.up && info.cmp && info.above && info.vis, J(info));
    await shot('s6-compact');
    await deny(s);
  }
  // a short window: the Source row and the not-reviewed line stay shown
  await c.setSize(960, 420);
  {
    const s = await t.show(view({ source: 'market', sourceKind: 'private', sourceName: 'Brask Logistics', name: 'JF Transport', colorClass: 'c-jf' }));
    const info = await t.q<{ tiny: boolean; srcShown: boolean; badShown: boolean }>(`(() => { const d = document.querySelector('.scrim .dlg'); const src = d.querySelector('.sum[data-src]'); const bad = d.querySelector('.sum.bad');
      return { tiny: d.dataset.tiny === 'true', srcShown: !!src && getComputedStyle(src).display !== 'none', badShown: !!bad && getComputedStyle(bad).display !== 'none' }; })()`);
    check('UI-src-prompt-short-window', s.up && info.srcShown && info.badShown, J(info));
    await deny(s);
  }
  await c.setSize(1280, 800);
  }

  // ---- the pop-out window -------------------------------------------------------------------------------------------------------------------------------------
  const pp = c.popped ? await c.popped() : null;
  if (pp) {
    h.main()?.hide(); // the request is drawn where the user is: with the main window hidden, in the plugin's own window
    h.prompts.cancel(pp.id); // whatever an earlier check left in the queue
    await until(5_000, async () => h.prompts.current() === null);
    const v = view({ pluginId: pp.id, kind: 'update', previousVersion: '1.0.1', keepVersion: '1.0.1', source: 'market', sourceKind: 'private', sourceName: 'Brask Logistics', name: 'JF Transport', colorClass: 'c-jf' });
    const answer = h.prompts.enqueue(pp.id, v, v.id) as Promise<unknown>;
    answer.catch(() => undefined);
    const up = await until(10_000, async () => h.prompts.current()?.id === v.id) && await until(5_000, () => pp.run<boolean>(`!!document.querySelector('.scrim .dlg')`));
    await sleep(650);
    const r = await pp.run<{ sl: string; val: string }[]>(`[...document.querySelectorAll('.scrim .dlg .dlg-b .sum')].map(r => ({ sl: r.querySelector('.sl').textContent, val: [...r.children].slice(1).map(x => x.textContent).join('') }))`);
    check('UI-src-prompt-popout', up && J(r.map(x => x.sl)) === J(['Source', 'Not reviewed', 'New']) && r[0].val === 'Brask Logistics', J([up, h.prompts.current()?.id, v.id, r, await pp.run<string>(`document.querySelector('.scrim')?.outerHTML.slice(0, 300) + ' ' + innerWidth + 'x' + innerHeight + ' ' + document.body.innerText.slice(0, 160)`)]));
    const img = await h.popouts.hostView(pp.id)?.webContents.capturePage();
    if (img) { const sz = img.getSize(); fs.writeFileSync(path.join(out, `s6-popout-${sz.width}x${sz.height}.png`), img.toPNG()); }
    h.prompts.answer(v.id, { decision: 'deny' });
    await answer.catch(() => undefined);
    await t.quiet();
    h.main()?.show();
  }
  void page;
}
