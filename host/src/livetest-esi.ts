// Opt-in live check of the ESI broker, NOT part of test.sh; nothing runs it by itself:
//   EVE_CYNO_LIVETEST_ESI=1 npm --prefix host run livetest:esi
// It refuses to run without EVE_CYNO_LIVETEST_ESI=1. Two parts, both through the real broker code (cynod, Go):
//   1. EXACTLY ONE public, unauthenticated ESI request (GET /status, default compatibility date, the broker's User-Agent) via Broker.Get; the Go test
//      refuses a second request in its transport. It prints which of Expires, Cache-Control, Date, ETag, Last-Modified and X-Pages the answer carries and
//      the expiresAt the broker computes. No token, no account, no character.
//   2. LOCAL measurement, loopback only (a Go httptest server stands in for ESI): bytes and wall time (median of 5) of an esi.get answer with a 1000-entry
//      asset page and of esi.lookup answers (1000 names; 5 calls of 1000; 5000 names as one body) over cynod's stdio JSON-RPC, plus the host-side cost
//      of JSON.parse and of structuredClone (the plugin hop) on each reply line.
// Open fact this does NOT settle: the asset page size / X-Pages of the real assets route. It needs an authenticated call, so it is not made here.
// The Go tests run in a private systemd scope with a 2 GB cap when systemd-run is available.
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const CYNOD = path.resolve(__dirname, '..', '..', 'cynod');

function goTest(pkg: string, run: string, env: Record<string, string>): { ok: boolean; out: string } {
  const args = ['test', '-tags', 'livetest', '-count=1', '-v', '-run', run, pkg];
  const hasScope = spawnSync('systemd-run', ['--version'], { stdio: 'ignore' }).status === 0;
  const cmd = hasScope ? 'systemd-run' : 'timeout';
  const full = hasScope
    ? ['--user', '--scope', '-q', '-p', 'MemoryMax=2G', '-p', 'MemorySwapMax=0', 'timeout', '300', 'go', ...args]
    : ['300', 'go', ...args];
  const r = spawnSync(cmd, full, { cwd: CYNOD, env: { ...process.env, ...env, GOWORK: 'off' }, encoding: 'utf8', maxBuffer: 64 << 20 });
  return { ok: r.status === 0, out: (r.stdout ?? '') + (r.stderr ?? '') };
}

const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

function main(): number {
  if (process.env.EVE_CYNO_LIVETEST_ESI !== '1') {
    console.log('REFUSED set EVE_CYNO_LIVETEST_ESI=1 to send the one public ESI request (GET /status) and run the local measurement');
    return 2;
  }
  let failed = 0;
  const env = { EVE_CYNO_LIVETEST_ESI: '1' };

  // ---- 1. the one public request ----
  const pub = goTest('./internal/broker', '^TestLiveESI_PublicStatusHeaders$', env);
  for (const l of pub.out.split('\n')) if (/LIVE |^(--- |ok|FAIL|panic)/.test(l)) console.log(l.trim());
  if (!pub.ok) { failed++; console.log('FAIL LIVE-public: the one public request did not complete'); }

  // ---- 2. local IPC measurement ----
  const dump = fs.mkdtempSync(path.join(os.tmpdir(), 'livetest-esi-'));
  try {
    const ipc = goTest('./cmd/cynod', '^TestLiveIPC_AssetPageAndLookupSize$', { ...env, EVE_CYNO_LIVETEST_DUMP: dump });
    for (const l of ipc.out.split('\n')) if (/IPC .* MEDIAN|^(--- |ok|FAIL|panic)/.test(l)) console.log(l.trim());
    if (!ipc.ok) { failed++; console.log('FAIL LIVE-ipc: the local measurement did not complete'); console.log(ipc.out.slice(-1500)); }
    for (const f of fs.readdirSync(dump).sort()) {
      const line = fs.readFileSync(path.join(dump, f), 'utf8').trimEnd();
      const parse: number[] = [], clone: number[] = [];
      for (let i = 0; i < 5; i++) {
        let t = process.hrtime.bigint();
        const msg = JSON.parse(line) as { result: unknown };
        parse.push(Number(process.hrtime.bigint() - t) / 1e6);
        t = process.hrtime.bigint();
        structuredClone(msg.result);
        clone.push(Number(process.hrtime.bigint() - t) / 1e6);
      }
      console.log(`HOST ${f.replace(/\.json$/, '')} bytes=${Buffer.byteLength(line)} parse_ms=${median(parse).toFixed(2)} structuredClone_ms=${median(clone).toFixed(2)}`);
    }
  } finally { fs.rmSync(dump, { recursive: true, force: true }); }
  console.log('OPEN-FACT asset page size / X-Pages of the assets route: needs an authenticated call, not made here');
  return failed > 0 ? 1 : 0;
}

const code = main();
console.log(code === 0 ? 'LIVE_PASS' : code === 2 ? 'LIVE_REFUSED' : 'LIVE_FAIL');
process.exitCode = code;
