// Exit check of the second milestone: builds once, then checks each exit criterion headlessly and prints one line per criterion (runner: exit-run.mjs).
//   systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 1800 node plugins/assets/scripts/m2-exit.mjs
// PASS / FAIL / NOT BUILT as in m1-exit.mjs; exit code 1 on any FAIL or NOT BUILT. The tests run the real plugin code against the store fake over the real
// engine, the ESI broker fake and the fake-DOM page; the `fake ESI world` line also starts tools/fake-assets-esi/server.mjs for real.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { runExit, repoRoot } from './exit-run.mjs';

// Starts the fake ESI (its second world) on a free port and checks the business routes over HTTP.
async function fakeWorld() {
  const child = spawn(process.execPath, [join(repoRoot, 'tools', 'fake-assets-esi', 'server.mjs'), '--port=0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const port = await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('fake ESI did not start in 20 s')), 20000);
      let buf = '';
      child.stdout.on('data', d => { buf += d; const m = /FAKE_ASSETS_ESI_READY (\d+)/.exec(buf); if (m) { clearTimeout(t); res(Number(m[1])); } });
      child.on('exit', c => rej(new Error(`fake ESI exited early (${c})`)));
    });
    const get = async p => { const r = await fetch(`http://127.0.0.1:${port}${p}`); return { status: r.status, pages: r.headers.get('x-pages'), body: await r.json().catch(() => null) }; };
    const world = (await get('/__world')).body;
    const ids = Object.keys(world);
    if (ids.length === 0) throw new Error('/__world is empty');
    let history = 0, items = 0, gone = 0, forbidden = 0;
    for (const id of ids) {
      const w = world[id];
      if (w.history <= 0 || w.items <= 0) throw new Error(`pilot ${id}: history ${w.history}, items ${w.items}`);
      history += w.history; items += w.items;
      const h = await get(`/characters/${id}/orders/history`);
      if (h.status !== 200 || !h.pages || !Array.isArray(h.body) || h.body.length === 0) throw new Error(`orders/history answered ${h.status}`);
      const open = new Set((await get(`/characters/${id}/orders`)).body.map(o => o.order_id));
      for (const o of h.body) if (open.has(o.order_id)) throw new Error(`history order ${o.order_id} is also open`);
      for (let page = 2; page <= Number(h.pages); page++) if ((await get(`/characters/${id}/orders/history?page=${page}`)).status !== 200) throw new Error(`orders/history page ${page}`);
      let cpage = 1, cpages = 1;
      for (; cpage <= cpages; cpage++) {
        const c = await get(`/characters/${id}/contracts?page=${cpage}`);
        cpages = Number(c.pages || 1);
        for (const k of c.body) {
          const r = await get(`/characters/${id}/contracts/${k.contract_id}/items`);
          if (r.status === 404) gone++; else if (r.status === 403) forbidden++;
          else if (r.status !== 200 || !Array.isArray(r.body)) throw new Error(`contract ${k.contract_id} items answered ${r.status}`);
        }
      }
    }
    if (gone === 0) throw new Error('no contract answers 404');
    return `${ids.length} pilots, ${history} closed orders, ${items} item rows, ${gone} gone (404), ${forbidden} refused (403)`;
  } finally { child.kill(); }
}

const criteria = [
  { name: 'no new scope: manifest unchanged (six scopes, no network)', files: ['manifest', 'manifest-contract'] },
  { name: 'prune S29: 80 % rule, rows and bytes freed, asks first, value points stay', files: ['prune', 'i20-prune', 'design-prune'] },
  { name: 'U21: History ranges, buckets, table, tooltips', files: ['history', 'queries-history', 'history-page', 'design-history', 'design-history-chart'] },
  { name: 'U22: contract items pacer (100 per 15 min, 900 s), wanted first, 403/404 gone', files: ['contractpace', 'contract-items-run'] },
  { name: 'U23: order states and closed orders from orders_history', files: ['orderstate', 'orders-history-run'] },
  { name: 'U24: stockpile math (fitted slots excluded, job units from the sde.types pack)', files: ['stockpile', 'stockpile-store', 'stockpile-editor', 'stockpiles-page', 'design-stockpiles'] },
  { name: 'U25: shopping list', files: ['shopping'] },
  { name: 'U26: fitted-ship view', files: ['shipview', 'design-ship'] },
  { name: 'I21: Worth values contracts by their items', files: ['worth', 'fixture-worth'] },
  { name: 'B-1: closed orders keep Worth answering (open orders only; the Worker takes any state word; a refused request shows the note)', files: ['design-worth', 'protocol', 'worker-worth', 'list-fixes'] },
  { name: 'for_corporation contracts are listed and not counted in Worth', files: ['corp-contracts'] },
  { name: 'business scope and filters (Orders, Jobs, Wallet)', files: ['scope', 'business-filter', 'design-business', 'design-filters', 'design-scope'] },
  { name: 'L20: history windows on 30 owners x 365 days (large)', files: ['l20-history.large'], large: true },
  { name: 'business filter on large tables (large)', files: ['business-filter.large'], large: true },
  { name: 'A20: keyboard', files: ['keyboard'] },
  { name: 'regression P1/P3: privacy, no character id in local rows', files: ['privacy'] },
  { name: 'regression SV: services', files: ['service-worth', 'service-owned'] },
  { name: 'fake ESI M2 world: fakes agree with the plugin', files: ['fake-esi-m2'] },
  { name: 'fake ESI M2 world: server routes (history, contract items, 404 gone)', run: fakeWorld },
];

await runExit({ title: 'M2 exit', criteria });
