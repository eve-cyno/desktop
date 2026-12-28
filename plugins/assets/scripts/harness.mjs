// Electron main for the headless checks of the Assets page (`--measure` is described below). The built page (dist/dev.evecyno.assets) loads from a
// custom app:// scheme under the plugin CSP, with a preload that fakes the host's `eveCyno` over IPC to the fakes of test/fakes (test/harness/world.mjs).
//   <electron> --ozone-platform=headless plugins/assets/scripts/harness.mjs --fixture first-run [--screens <dir>] [--timeout <seconds>]
// Build first: node plugins/assets/scripts/build.mjs. Exit 0: the page booted with no console error and the fixture's expected state (first-run: S01 with focus
// on Start, then S03 after Start) is in the DOM, and the host's call limit (100 a second, test/fakes/ratelimit.ts, applied in world.mjs makeDispatch) refused
// none of its calls. Exit 1: it did not (the reason is printed); 2: bad usage or no build. Screenshots: <screens>/<fixture>-<state>.png.
// No window reaches a screen (the window renders offscreen and is never shown); the profile is a throwaway directory. Run it under the memory cap:
//   systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 120 host/node_modules/electron/dist/electron --ozone-platform=headless plugins/assets/scripts/harness.mjs --fixture first-run
//
// --measure: the memory gate and the load timings on 1 000 000 rows. A manual command, NOT part of test.sh (it takes minutes and about 1.5 GB):
//   systemd-run --user --scope -q -p MemoryMax=4G -p MemorySwapMax=0 timeout 300 host/node_modules/electron/dist/electron --ozone-platform=headless plugins/assets/scripts/harness.mjs --fixture large --measure
// The fixture `large` (the default with --measure) writes 1 000 000 synthetic rows into the fake store (20 holders of 50 000), pauses the sync, and the real page
// loads them through the real list loader and the module Worker. One line `measure: <name> = <value>` per number, one line `gate: <name> PASS|FAIL` per gate; exit 1
// when a gate fails (or the load did not finish, or the Worker did not start). The numbers:
//   column set B/row   ColumnSet.allocatedBytes() / rows of the built Worker code (the Worker preallocates the typed arrays from the load-begin total); GATE <= 48
//   row elements       children of the grid's scroll box (header included) at the top, the middle and the end after the load; GATE <= 80
//   page heap growth   performance.memory.usedJSHeapSize after a forced gc, once the load is done minus when the first rows start to load; GATE <= 16 MB
//   renderer memory    working set of the renderer process before and after the load (recorded, not gated: it holds the Worker's columns too), per row
//   S14                the count-line texts seen while loading; S16 needs more than 2 000 000 rows and is not reached here (list-loader.test.ts covers it)
//   timings            load, first rows, window jump to the middle and to the end, two sorts, one search (page to Worker and back, polled in the page; the search
//                      includes its 150 ms debounce)
import { app, BrowserWindow, ipcMain, protocol } from 'electron';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadLimiter, loadWorld, makeDispatch, pumpClock } from '../test/harness/world.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pluginDir = join(root, 'dist', 'dev.evecyno.assets');
const args = process.argv.slice(1);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };

// The plugin CSP of the host (host/src/plugins.ts `csp`) with no network granted; `worker-src` falls back to script-src 'self' (module Worker, list lane).
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

// No CSS is injected here: the page sets its --as-* tokens from the fake `eveCyno.theme` (test/harness/preload.cjs, world.mjs), the same code path as in the host (src/theme.ts).
let finish = () => {};
function usage(msg) { console.error(`harness: ${msg}`); app.exit(2); }

const measure = args.includes('--measure');
const frames = args.includes('--frames'); // 200 000 rows, fast scrolling, the longest frame: `--frames [--no-images]`
if (!existsSync(join(pluginDir, 'main.html'))) { usage('the plugin is not built (node plugins/assets/scripts/build.mjs)'); }
else {
  if (measure) {
    // performance.memory with exact numbers, and gc() in the page for the heap readings.
    app.commandLine.appendSwitch('enable-precise-memory-info');
    app.commandLine.appendSwitch('js-flags', '--expose-gc');
  }
  protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
  const profile = mkdtempSync(join(tmpdir(), 'assets-harness-'));
  app.setPath('userData', profile);
  app.disableHardwareAcceleration();
  void main().catch((e) => { console.error(`harness: ${String(e?.message).startsWith('FAIL ') ? e.message : (e?.stack ?? e)}`); end(1); });
  function end(code) { finish(); try { rmSync(profile, { recursive: true, force: true }); } catch { /* Chromium may still hold a file */ } app.exit(code); }

  async function main() {
    const fixtureName = opt('--fixture') ?? (measure ? 'large' : frames ? 'frames' : 'first-run');
    const screens = opt('--screens') ?? join(profile, 'screens');
    const limitMs = Number(opt('--timeout') ?? (measure ? 280 : 60)) * 1000;
    mkdirSync(screens, { recursive: true });
    const world = await loadWorld(fixtureName);
    const stopPump = pumpClock(world.host);
    // The host's call limit (100 a second per plugin): the page paces itself under it, so a fixture fails when anything was refused.
    const limiter = await loadLimiter();
    const dispatch = makeDispatch(world.host, limiter);
    finish = stopPump;
    const killer = setTimeout(() => { console.error(`harness: FAIL timeout after ${limitMs / 1000} s`); end(1); }, limitMs);
    ipcMain.handle('assets-harness:call', (_e, method, params) => dispatch(method, params));

    await app.whenReady();
    protocol.handle('app', (req) => {
      const u = new URL(req.url);
      const rel = normalize(decodeURIComponent(u.pathname === '/' ? '/main.html' : u.pathname)).replace(/^[/\\]+/, '');
      const file = join(pluginDir, rel);
      if (!file.startsWith(pluginDir + sep) || !existsSync(file)) return new Response('not found', { status: 404 });
      return new Response(readFileSync(file), { headers: { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream', 'Content-Security-Policy': CSP } });
    });

    const width = world.fixture.widths?.[0] ?? 1280;
    const win = new BrowserWindow({
      width, height: 800, show: false, useContentSize: true,
      webPreferences: { preload: join(root, 'test', 'harness', 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, offscreen: true },
    });
    const problems = [];
    win.webContents.on('console-message', (e, ...rest) => {
      const level = e.level ?? rest[0], message = e.message ?? rest[1];
      if (level === 'error' || level === 3) problems.push(`console error: ${message}`);
    });
    win.webContents.on('render-process-gone', (_e, d) => problems.push(`renderer gone: ${d.reason}`));
    win.webContents.on('did-fail-load', (_e, code, desc, url) => problems.push(`load failed: ${desc} (${code}) ${url}`));
    win.setContentSize(width, 800); // the headless platform gives a window 1x1 until told
    await win.loadURL('app://assets/main.html');

    const inPage = (src) => win.webContents.executeJavaScript(src, true);
    // Fails fast: a state that is not in the DOM after `limitMs` (15 s) is reported with what the page shows; the 60 s killer stays as a backstop.
    const waitFor = async (what, src, stateLimitMs = 15_000) => {
      const t0 = Date.now();
      for (;;) {
        if (problems.length > 0) throw new Error(problems.join('; '));
        if (await inPage(src)) return;
        if (Date.now() - t0 > stateLimitMs) {
          const seen = await inPage(`JSON.stringify([document.querySelector('.as-count')?.textContent ?? null, document.querySelector('.as-status')?.textContent ?? null, document.querySelectorAll('.as-grid .as-row:not(.as-head)').length])`);
          const [count, status, rows] = JSON.parse(seen);
          throw new Error(`FAIL ${what} not reached in ${stateLimitMs / 1000} s (count "${count ?? ''}", status "${status ?? ''}", rows ${rows})`);
        }
        await new Promise((r) => setTimeout(r, 50));
      }
    };
    let lastPng = null; // the picture before this one
    // `fresh`: the page must look different from the picture before (another tab or width). A capture can still show the frame before the last change, so ask until it does not.
    const shot = async (state, fresh = false) => {
      const t0 = Date.now();
      let png = await capture();
      while (fresh && lastPng?.equals(png)) {
        if (Date.now() - t0 > 5000) throw new Error(`FAIL screenshot ${state} is the same picture as the one before it`);
        png = await capture();
      }
      lastPng = png;
      const f = join(screens, `${fixtureName}-${state}.png`);
      writeFileSync(f, png);
      if (png.length < 2000) throw new Error(`screenshot ${state} is blank (${png.length} bytes)`);
      console.log(`harness: screenshot ${f} (${png.length} bytes)`);
    };
    const capture = async () => {
      // The page has laid out and drawn its present DOM when the second animation frame starts.
      await inPage('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))');
      // An offscreen page captures blank until it has painted: ask for a frame and wait for it.
      await new Promise((r) => { const t = setTimeout(r, 2000); win.webContents.once('paint', () => { clearTimeout(t); r(); }); win.webContents.invalidate(); });
      // Right after a resize the compositor can refuse a capture (UnknownVizError): ask again.
      let img = null;
      for (let tries = 0; img === null; tries++) {
        try { img = await win.webContents.capturePage(); } catch (e) {
          if (tries >= 20 || e?.message !== 'UnknownVizError') throw e;
          await new Promise((r) => setTimeout(r, 100));
        }
      }
      return img.toPNG();
    };

    if (measure) {
      const failed = await runMeasure({ inPage, problems, world, waitFor });
      clearTimeout(killer);
      end(failed ? 1 : 0);
      return;
    }

    if (frames) {
      await waitFor('grid', `!!document.querySelector('.as-grid[role=grid]')`, 60_000);
      await waitFor('all rows', `/ items$/.test(document.querySelector('.as-count')?.textContent ?? '') && !/ of /.test(document.querySelector('.as-count').textContent) && Number(document.querySelector('.as-count').textContent.replace(/\\D/g, '')) === 200000`, 60_000);
      // A hidden window may not run animation frames, so a frame is one scroll step: set scrollTop, dispatch the scroll event, force layout, time it. Steps follow each other through setTimeout 0 for 4 s.
      const res = await inPage(`new Promise((resolve) => {
        const vp = document.querySelector('.as-grid[role=grid] .as-vp'); const max = vp.scrollHeight - vp.clientHeight; const ds = []; const t0 = performance.now(); let y = 0, n = 0;
        const step = () => {
          const a = performance.now(); y = (y + 9973 * 28 + (n++ % 7) * 1234) % max; vp.scrollTop = y; vp.dispatchEvent(new Event('scroll')); void vp.getBoundingClientRect().height; ds.push(performance.now() - a);
          if (performance.now() - t0 < 4000) setTimeout(step, 0); else { ds.sort((p, q) => p - q); resolve({ n: ds.length, p50: ds[Math.floor(ds.length / 2)], p99: ds[Math.floor(ds.length * 0.99)], max: ds[ds.length - 1], pics: document.querySelectorAll('.as-pic[data-s="ready"]').length }); }
        };
        step();
      })`);
      console.log(`frames: ${args.includes('--no-images') ? 'no images' : 'images'}: ${res.n} steps in 4 s, p50 ${res.p50.toFixed(2)} ms, p99 ${res.p99.toFixed(2)} ms, longest ${res.max.toFixed(2)} ms, ready pictures at the end ${res.pics}`);
      clearTimeout(killer);
      end(0);
      return;
    }

    // The states of the fixtures. Each probe is a page expression: true when the DOM shows the state.
    const STATES = {
      // S01: the welcome with Start focused (a first run starts nothing before it)
      s01: { id: 'S01', probe: `!!document.getElementById('as-welcome-t') && document.activeElement?.classList.contains('primary') && document.activeElement.tagName === 'BUTTON'`, act: null },
      // S02: nobody signed in
      s02: { id: 'S02', probe: `!!document.querySelector('.as-intro') && !document.getElementById('as-welcome-t') && !document.getElementById('as-fs-t')`, act: null },
      // S03: after Start, the first sync's progress
      s03: { id: 'S03', probe: `!!document.getElementById('as-fs-t')`, act: `document.querySelector('.as-intro .as-btn.primary').click()` },
      // open: one character's first sync is done, which enables the progress screen's Open Assets button
      open: { id: 'open', probe: `!!document.getElementById('as-fs-t') && !document.querySelector('.as-fs-h .as-btn.primary').disabled`, act: null },
      // S06: the list after the first sync: the count line and at least one data row (the module Worker answered, or the page fell back to its own engine).
      // Reached from the progress screen by Open Assets; a fixture that boots into the shell has no such button.
      s06: { id: 'S06', probe: `/^\\d+ items$/.test(document.querySelector('.as-count')?.textContent ?? '') && document.querySelectorAll('.as-grid .as-row:not(.as-head)').length > 0`, act: `document.querySelector('.as-fs-h .as-btn.primary')?.click()` },
      // S29: the prune question at 82 % of the quota, and after Delete the rows and the date with no size line (the fake size does not fall)
      prune: { id: 'S29', probe: `[...document.querySelectorAll('.as-banner')].some((b) => b.textContent.includes('Assets uses 840 MB of its 1,024 MB.') && b.textContent.includes('Delete history older than'))
        && ![...document.querySelectorAll('.as-banner')].some((b) => b.textContent.includes('Older history will need deleting soon'))`, act: null },
      'prune-done': { id: 'S29 after Delete', probe: `[...document.querySelectorAll('.as-banner')].some((b) => /^Deleted 1,000 old rows from before .+\\.$/.test(b.querySelector('p')?.textContent ?? ''))`,
        act: `[...document.querySelectorAll('.as-banner .as-btn.danger')].find((b) => b.textContent === 'Delete')?.click()` },
    };
    const steps = world.fixture.steps ?? [world.fixture.expect, world.fixture.then].filter(Boolean);
    for (const key of steps) {
      const s = STATES[key];
      if (s.act) await inPage(s.act);
      await waitFor(s.id, s.probe);
      await shot(s.id);
      console.log(`harness: ${s.id} is in the DOM`);
    }
    if (world.fixture.widths) await checkTabs({ win, world, inPage, waitFor, shot });
    if (steps.at(-1) === 's06') {
      // Which engine answered: the status line carries the fallback note only when the module Worker could not be used.
      const fallback = await inPage(`(document.querySelector('.as-status')?.textContent ?? '').includes('Lists respond slower')`);
      console.log(`harness: list engine: ${fallback ? 'page fallback (the module Worker did not start)' : 'module Worker'}`);
    }
    if (problems.length > 0) throw new Error(problems.join('; '));
    const refused = limiter.log.refused.map((c) => c.method);
    console.log(`harness: host calls ${limiter.log.calls.length}, refused by the call limit ${refused.length}`);
    if (refused.length > 0) throw new Error(`FAIL the host's call limit refused ${refused.length} calls (${[...new Set(refused)].join(', ')})`);
    clearTimeout(killer);
    console.log(`harness: OK fixture ${fixtureName}`);
    end(0);
  }

  // Every tab at every width of the fixture, under the host's layout rules (host/src/testmode-layout-rules.ts, as in the walks of testmode-assets-shots.ts): no control
  // with cut text (a column heading is one), none outside its box, no number in a table cut, and no sideways scroll but in a table (`as-hs`) whose columns do not fit: below
  // 1228 px every table may, from 1228 px (the main window at its default size) only the two of SIDEWAYS (Orders without its Market column fits), in the narrow layout none. Every cell stands under its heading, and
  // the menu of an Items row stays inside the page at the right and the bottom edge. All problems of the walk are reported together.
  async function checkTabs({ win, world, inPage, waitFor, shot }) {
    const src = stripTypeScriptTypes(readFileSync(join(root, '..', '..', 'host', 'src', 'testmode-layout-rules.ts'), 'utf8'));
    const { LAYOUT_KIT } = await import(`data:text/javascript,${encodeURIComponent(src)}`);
    const press = (sel, text) => `[...document.querySelectorAll('${sel}')].find((b) => (b.getAttribute('aria-label') ?? b.textContent).startsWith('${text}'))?.click()`;
    // The tab, a heading of its table that shows at every width (null: the tab has no table), and the button that opens that table, pressed until the heading shows.
    const VIEWS = [
      ['Items', 'Item'], ['Tree', null], ['Worth', null], ['History', 'Time', '.as-hswap', 'Show as table'], ['Orders', 'Kind'], ['Jobs', 'Activity'], ['Blueprints', 'Name'],
      ['Wallet', 'Amount', '.as-stab', 'Journal'], ['Wallet', 'Total', '.as-stab', 'Transactions'], ['Contracts', 'Title'], ['Stockpiles', 'Target'],
    ];
    const SIDEWAYS = ['Contracts', 'Transactions'];
    // The character has not allowed blueprint details: the tab names the missing permission and offers it, and no job is stopped for the session.
    const PROBES = { Blueprints: `[...document.querySelectorAll('.as-banner')].some((b) => b.textContent.includes('1 character shows no ME, TE or runs.') && b.textContent.includes('Allow blueprint details'))
      && !document.querySelector('.as').textContent.includes('is stopped for this session')` };
    const cut = [];
    const widths = opt('--widths')?.split(',').map(Number) ?? world.fixture.widths;
    // The second pass is the compact density (22 px rows, 16 px pictures): the host sets it, the page reads it when it is built, so the page is loaded again. Only the tabs with a picture, at the widest and the narrowest page.
    for (const compactPass of [false, true]) {
      if (compactPass) {
        world.host.theme.set({ ...world.host.theme.current, density: 'compact' });
        await win.loadURL('app://assets/main.html');
        await waitFor('the page again', `document.querySelectorAll('.as-tab').length > 0`, 30_000);
      }
    for (const w of compactPass ? [widths[0], widths.at(-1)] : widths) {
      win.setContentSize(w, 800);
      await waitFor(`${w} px`, `innerWidth === ${w}`);
      for (const [tab, head, sel, button] of VIEWS) {
        if (compactPass && !['Items', 'Tree', 'Orders', 'Blueprints'].includes(tab)) continue;
        const name = `${tab}${button ? ` (${button})` : ''} at ${w} px${compactPass ? ' compact' : ''}`;
        await inPage(press('.as-tab', tab));
        await waitFor(name, head === null ? `document.querySelector('.as-main').textContent.trim() !== ''`
          : `([...document.querySelectorAll('.as-hc')].some((h) => h.textContent.startsWith('${head}')) && document.querySelectorAll('.as-grid .as-row:not(.as-head)').length > 0) || !!${button ? press(sel, button) : null}`);
        if (PROBES[tab]) await waitFor(`${name}, the banner`, PROBES[tab]);
        const wide = (w < 1228 || SIDEWAYS.includes(button ?? tab)) && w >= 480 ? ['.as-hs .as-vp', '.as-hs'] : [];
        const r = await inPage(`(() => { const kit = ${LAYOUT_KIT}; const at = document.querySelector('.as'), wide = ${JSON.stringify(wide)};
          return { heads: [...at.querySelectorAll('.as-hc')].filter(kit.drawn).map((h) => h.textContent), problems: [...[...at.querySelectorAll('.as-row:not(.as-head) > .as-cell[data-num]')].filter((c) => kit.drawn(c) && c.textContent !== '' && c.scrollWidth > c.clientWidth + 1)
              .map((c) => ({ msg: 'number cut: ' + (at.querySelectorAll('.as-head > .as-cell')[Number(c.getAttribute('aria-colindex')) - 1]?.textContent ?? '') + ' ' + c.textContent })),
            ...[...at.querySelectorAll('.as-row:not(.as-head) > .as-cell')].filter(kit.drawn).flatMap((c) => {
              const h = c.closest('.as-grid')?.querySelector('.as-head > .as-cell[aria-colindex="' + c.getAttribute('aria-colindex') + '"]');
              if (!h) return []; // the Tree has no headings
              const a = h.getBoundingClientRect(), b = c.getBoundingClientRect();
              return Math.abs(a.left - b.left) > 1 || Math.abs(a.right - b.right) > 1 ? [{ msg: 'not under its heading: ' + h.textContent + ' ' + Math.round(a.left) + '-' + Math.round(a.right) + ', "' + c.textContent + '" ' + Math.round(b.left) + '-' + Math.round(b.right) }] : [];
            }).slice(0, 3), ...kit.controls(at, { scrollers: wide }), ...kit.scrollersSideways(at, wide), ...kit.rootSideways(at)].map((p) => p.msg) }; })()`);
        // Item pictures (plugin API 1.34, the fake host gives generated pictures): the tabs that name an item show a slot in every item cell, a picture arrives, the slot is the size of the
        // picture, rows keep their height (28 px, the Tree in the narrow layout 40 px) and a short item name is not cut.
        const PIC_TABS = ['Items', 'Tree', 'Orders', 'Jobs', 'Blueprints', 'Transactions', 'Stockpiles'];
        const picTab = PIC_TABS.includes(button ?? tab);
        if (tab === 'Tree') { await inPage(press('.as-btn', 'Expand all')); await inPage('new Promise((r) => setTimeout(r, 300))'); }
        if (picTab) {
          const arrived = await inPage(`new Promise((res) => { const t0 = performance.now(); const tick = () => { if (document.querySelector('.as-pic[data-s="ready"]') && !document.querySelector('.as-pic[data-s="wait"]')) res(true); /* every slot, not the first */ else if (performance.now() - t0 > 6000) res(false); else setTimeout(tick, 100); }; tick(); })`);
          if (!arrived) cut.push(`${name}: no item picture arrived`);
        }
        const pics = await inPage(`(() => { const at = document.querySelector('.as'); const rows = [...at.querySelectorAll('.as-grid .as-row:not(.as-head)')].filter((r) => r.getBoundingClientRect().height > 0);
          const heights = [...new Set(rows.map((r) => Math.round(r.getBoundingClientRect().height)))];
          const slots = [...at.querySelectorAll('.as-pic')].filter((p) => p.getBoundingClientRect().width > 0);
          const sizes = [...new Set(slots.map((p) => Math.round(p.getBoundingClientRect().width) + 'x' + Math.round(p.getBoundingClientRect().height)))];
          const cutNames = [...at.querySelectorAll('.as-row:not(.as-head) > .as-cell')].filter((c) => c.querySelector(':scope > .as-pic') && c.textContent.length <= 14 && c.scrollWidth > c.clientWidth + 1).map((c) => c.textContent);
          // The baseline of every text cell of the first rows (a zero-size inline-block at the end of the cell sits on its baseline): the item cell, with its picture, stands on the line of the others.
          const base = (c) => { const m = document.createElement('span'); m.style.cssText = 'display:inline-block;width:0;height:0'; c.appendChild(m); const y = m.getBoundingClientRect().bottom; m.remove(); return y; };
          const skew = rows.slice(0, 4).map((r) => { const cells = [...r.querySelectorAll(':scope > .as-cell:not(.as-tcell)')].filter((c) => c.getBoundingClientRect().width > 0 && c.textContent.trim() !== '' && !c.hasAttribute('data-num') && !c.querySelector('button,input'));
            const own = cells.find((c) => c.querySelector(':scope > .as-pic')); if (!own || cells.length < 2) return 0; const b = base(own); return Math.max(...cells.filter((c) => c !== own).map((c) => Math.abs(base(c) - b))); });
          const bareBp = rows.filter((r) => /Blueprint/.test(r.querySelector(':scope > .as-cell:has(> .as-pic)')?.textContent ?? '') && r.querySelector(':scope > .as-cell > .as-pic')?.getAttribute('data-s') !== 'ready').length; // a blueprint row without its picture (the host has no plain icon for a blueprint)
          return { bareBp, heights, sizes, n: slots.length, cutNames, rows: rows.length, skew: Math.max(0, ...skew), compact: at.getAttribute('data-density') === 'compact' }; })()`);
        console.log(`harness: ${name}: pictures ${pics.n} (${pics.sizes.join(', ') || '-'}), row heights ${pics.heights.join(', ') || '-'}, baseline skew ${pics.skew.toFixed(2)} px${pics.compact ? ' (compact)' : ''}`);
        const rowH = pics.compact ? 22 : 28, picPx = pics.compact ? 16 : 20;
        const okH = tab === 'Tree' && w < 480 ? [rowH, 40, 78] : [rowH];
        if (pics.bareBp > 0) cut.push(`${name}: ${pics.bareBp} blueprint row(s) without a picture`);
        if (pics.skew > 0.6) cut.push(`${name}: the item cell stands ${pics.skew.toFixed(1)} px off the baseline of its row`);
        if (pics.heights.some((h) => !okH.includes(h))) cut.push(`${name}: a row is not ${okH.join(' or ')} px high (${pics.heights.join(', ')})`);
        if (picTab && pics.n === 0 && pics.rows > 0) cut.push(`${name}: no picture slot`);
        if (pics.sizes.some((z) => z !== `${picPx}x${picPx}`)) cut.push(`${name}: a picture slot is not ${picPx}x${picPx} (${pics.sizes.join(', ')})`);
        if (pics.cutNames.length > 0) cut.push(`${name}: item names cut: ${pics.cutNames.slice(0, 3).join(', ')}`);
        await shot(name.replace(/[^A-Za-z0-9]+/g, '-'), true);
        if (tab === 'Contracts') {
          // The items panel of the contract (it holds a blueprint copy): its lines carry a picture, the copy's is the `bpc` one.
          const opened = await inPage(`new Promise((res) => { document.querySelector('.as-grid .as-row:not(.as-head) .as-cell')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); const t0 = performance.now();
            const tick = () => { const l = document.querySelector('.as-sect-l .as-pic[data-s="ready"]'); if (l) res(true); else if (performance.now() - t0 > 6000) res(false); else setTimeout(tick, 100); }; tick(); })`);
          if (!opened) cut.push(`${name}: the contract items show no picture`);
          await shot(name.replace(/[^A-Za-z0-9]+/g, '-') + '-items', true);
          await inPage(press('.as-btn', 'Close'));
        }
        console.log(`harness: ${name}: ${r.problems.length === 0 ? 'nothing cut' : r.problems.join(' | ')} (headings ${r.heads.join(', ')})`);
        cut.push(...r.problems.map((p) => `${name}: ${p}`));
        if (tab === 'Items') {
          for (const [edge, x, y] of [['right', 'innerWidth - 4', '200'], ['bottom', '100', 'innerHeight - 4']]) {
            const out = await inPage(`(() => { const grid = () => { const g = document.querySelector('.as-grid').getBoundingClientRect(); return [g.left, g.top].join(); }, before = grid();
              const row = document.querySelector('.as-grid .as-row:not(.as-head)'); row.click(); // the row is selected first, as a user's menu opens on a row they act on
              row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: ${x}, clientY: ${y} }));
              const m = document.querySelector('.as-menu')?.getBoundingClientRect();
              if (grid() !== before) return 'the page scrolled to show it: ' + before + ' -> ' + grid() + ' ' + [...document.querySelectorAll('*')].filter((n) => n.scrollLeft || n.scrollTop).map((n) => n.className + ':' + n.scrollLeft + ',' + n.scrollTop).join(';'); // the focus brings a menu outside into view
              return !m ? 'no menu' : m.left >= 0 && m.top >= 0 && m.right <= innerWidth && m.bottom <= innerHeight ? '' : [m.left, m.right, m.top, m.bottom].map(Math.round).join(); })()`);
            await shot(`Items-menu-${edge}-at-${w}-px`, true);
            if (out !== '') cut.push(`${name}: the row menu at the ${edge} edge leaves the page (${out})`);
            await inPage(`document.querySelector('.as-menu')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
          }
        }
      }
    }
    }
    if (cut.length > 0) throw new Error(`FAIL layout: ${cut.join('; ')}`);
  }

  // ---- --measure: returns true when a gate failed
  async function runMeasure({ inPage, problems, world, waitFor }) {
    const GATES = { bytesPerRow: 48, rowElements: 80, heapGrowthMB: 16 };
    const rows = world.bulkRows;
    const out = (name, value) => console.log(`measure: ${name} = ${value}`);
    const fails = [];
    const gate = (name, value, limit, unit) => {
      const ok = value <= limit;
      console.log(`gate: ${name} ${ok ? 'PASS' : 'FAIL'} (${value}${unit} <= ${limit}${unit})`);
      if (!ok) fails.push(name);
    };
    const mb = (n) => (n / 1e6).toFixed(1);
    if (rows !== 1_000_000) throw new Error(`the fixture holds ${rows} rows, not 1000000`);
    out('rows in the store', rows);

    // Memory of the renderer process (the module Worker lives in it) in bytes, and of all processes together.
    const procs = () => {
      const m = app.getAppMetrics();
      return { renderer: m.filter((p) => p.type === 'Tab').reduce((s, p) => s + p.memory.workingSetSize * 1024, 0), all: m.reduce((s, p) => s + p.memory.workingSetSize * 1024, 0) };
    };
    const heap = () => inPage('(() => { gc(); gc(); return performance.memory.usedJSHeapSize; })()');
    // Runs `act` in the page, then polls `cond` every millisecond; resolves with the elapsed ms, or -1 after `limit` ms.
    const timed = (act, cond, limit = 10_000) => inPage(`new Promise((resolve) => {
      const t0 = performance.now();
      ${act};
      const tick = () => { if (${cond}) resolve(performance.now() - t0); else if (performance.now() - t0 > ${limit}) resolve(-1); else setTimeout(tick, 1); };
      tick();
    })`);
    const VP = `document.querySelector('.as-grid[role=grid] .as-vp')`;
    const DATA = `[...document.querySelectorAll('.as-grid[role=grid] .as-vp > .as-row:not(.as-head)')]`;
    const FILLED = `${DATA}.length > 0 && ${DATA}.every((r) => r.firstChild && r.firstChild.textContent !== '')`;
    const firstRow = () => inPage(`Number(${DATA}[0]?.getAttribute('aria-rowindex') ?? 0)`);
    const firstCell = () => inPage(`${DATA}[0]?.firstChild?.textContent ?? ''`);
    const countText = () => inPage(`document.querySelector('.as-count')?.textContent ?? ''`);
    const digits = (s) => Number(String(s).replace(/\D/g, ''));

    // The column set: the Worker preallocates ColumnSet(total), so rows x BYTES_PER_ROW; read from the built class.
    const { ColumnSet } = await import(pathToFileURL(join(root, 'build', 'src', 'worker', 'columns.js')).href);
    const probe = new ColumnSet(1000);
    const bytesPerRow = probe.allocatedBytes() / 1000;

    // ---- load: from the moment the grid exists (rows start to arrive) to the count line showing all rows
    // With 1M rows the grid can take longer than the default 15 s; the 280 s killer stays the backstop.
    await waitFor('grid', `!!document.querySelector('.as-grid[role=grid]')`, 240_000);
    const loadStart = Date.now();
    const heapBefore = await heap();
    const procBefore = procs();
    const seen = [];
    let firstRowsMs = -1, last = '';
    for (;;) {
      if (problems.length > 0) throw new Error(problems.join('; '));
      const text = await countText();
      if (text !== last) { seen.push({ at: Date.now() - loadStart, text }); last = text; }
      if (firstRowsMs < 0 && (await inPage(FILLED))) firstRowsMs = Date.now() - loadStart;
      if (/ items$/.test(text) && !/ of /.test(text) && digits(text) === rows) break;
      if (Date.now() - loadStart > 240_000) throw new Error(`the load did not finish in 240 s (count line: "${text}")`);
      await new Promise((r) => setTimeout(r, 100));
    }
    const loadMs = Date.now() - loadStart;
    const heapAfter = await heap();
    const procAfter = procs();
    const fallback = await inPage(`(document.querySelector('.as-status')?.textContent ?? '').includes('Lists respond slower')`);
    const loading = seen.filter((s) => s.text.startsWith('Loading'));

    out('list engine', fallback ? 'page fallback (the module Worker did not start)' : 'module Worker');
    out('column set bytes per row', bytesPerRow);
    out('column set total', `${mb(bytesPerRow * rows)} MB`);
    out('load time (rows arriving to ready)', `${loadMs} ms (sampled every 100 ms)`);
    out('first rows drawn after', `${firstRowsMs} ms (sampled every 100 ms)`);
    out('page JS heap before load', `${mb(heapBefore)} MB`);
    out('page JS heap after load', `${mb(heapAfter)} MB`);
    out('page JS heap growth', `${mb(heapAfter - heapBefore)} MB`);
    out('renderer working set before / after', `${mb(procBefore.renderer)} / ${mb(procAfter.renderer)} MB`);
    out('renderer working set growth per row', `${((procAfter.renderer - procBefore.renderer) / rows).toFixed(1)} B (Worker columns + page, not gated)`);
    out('all processes working set after', `${mb(procAfter.all)} MB`);
    out('S14 states seen', `${loading.length} distinct count-line texts while loading`);
    for (const s of [loading[0], loading[Math.floor(loading.length / 2)], loading.at(-1)].filter(Boolean)) out('S14 sample', `${s.at} ms "${s.text}"`);
    out('S16', 'not reached: it shows above 2 000 000 rows (list-loader.test.ts covers it)');

    // ---- row elements and windows at the middle and the end
    const rowEls = () => inPage(`${VP}.childNodes.length`);
    const counts = { top: await rowEls() };
    const topRow = await firstRow();
    const ariaRows = await inPage(`Number(document.querySelector('.as-grid[role=grid]').getAttribute('aria-rowcount'))`);
    out('aria-rowcount', ariaRows);
    // The scroll event is dispatched by hand: a hidden offscreen window may not run the rendering steps that deliver it.
    const scrollTo = (expr) => `{ ${VP}.scrollTop = ${expr}; ${VP}.dispatchEvent(new Event('scroll')); }`;
    const middleMs = await timed(scrollTo(`(${VP}.scrollHeight - ${VP}.clientHeight) / 2`), `${FILLED} && Number(${DATA}[0].getAttribute('aria-rowindex')) > ${topRow + 1000}`);
    counts.middle = await rowEls();
    const middleRow = await firstRow();
    const endMs = await timed(scrollTo(`${VP}.scrollHeight`), `${FILLED} && Number(${DATA}.at(-1).getAttribute('aria-rowindex')) === ${rows + 1}`);
    counts.end = await rowEls();
    out('window to the middle', `${middleMs} ms (first row ${middleRow - 1} of ${rows})`);
    out('window to the end', `${endMs} ms (last row reachable: ${endMs >= 0})`);
    out('row elements top / middle / end', `${counts.top} / ${counts.middle} / ${counts.end}`);

    // ---- sort and search (the engine runs in the Worker; the count line and the first row show the answer)
    const topMs = await timed(scrollTo('0'), `${FILLED} && Number(${DATA}[0].getAttribute('aria-rowindex')) === 2`, 5000);
    // The answer shows as a different first row, so the two sorts are ordered to change it: the start (Value, ties in load order) -> Quantity high first -> Item A to Z.
    const sortBy = async (label) => {
      const before = await firstCell();
      return timed(`[...document.querySelectorAll('.as-grid[role=grid] .as-hc')].find((b) => b.textContent.trim() === ${JSON.stringify(label)}).click()`, `${FILLED} && ${DATA}[0].firstChild.textContent !== ${JSON.stringify(before)}`);
    };
    const sortQty = await sortBy('Quantity');
    const sortName = await sortBy('Item');
    out('sort by Quantity (1 key)', `${sortQty} ms`);
    out('sort by Item (1 key)', `${sortName} ms`);
    const searchMs = await timed(`(() => { const i = document.querySelector('input[type=search]'); i.value = 'trit'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`, `/ of [\\d,.\\s]+ items$/.test(document.querySelector('.as-count')?.textContent ?? '')`);
    out('search "trit"', `${searchMs} ms incl. the 150 ms debounce, result "${await countText()}"`);
    const heapEnd = await heap();
    out('page JS heap after sort and search', `${mb(heapEnd)} MB`);
    if (problems.length > 0) throw new Error(problems.join('; '));

    // ---- gates
    if (fallback) { console.log('gate: module Worker FAIL (the page fell back to its own engine)'); fails.push('worker'); }
    gate('column set bytes per row', bytesPerRow, GATES.bytesPerRow, ' B');
    gate('row elements', Math.max(counts.top, counts.middle, counts.end), GATES.rowElements, '');
    gate('page JS heap growth', Number(mb(heapAfter - heapBefore)), GATES.heapGrowthMB, ' MB');
    if (Math.min(topMs, sortName, sortQty, searchMs, middleMs, endMs) < 0) { console.log('gate: answers FAIL (a window, the scroll back to the top, a sort or search did not answer in time)'); fails.push('answers'); }
    console.log(fails.length === 0 ? 'harness: OK measure (all gates met)' : `harness: FAIL measure (${fails.join(', ')})`);
    return fails.length > 0;
  }
}
