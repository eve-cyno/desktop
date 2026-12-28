// The end marker of a selftest (docs: the runners require one `SELFTEST OK <name> <n> checks` line from every selftest-* step, because a
// promise that never settles drains the Node event loop and the script then exits 0). Test-only: not in the product package.
//   const t = selftest('<step name without selftest->');  t.check(label, ok, extra?);  ...  t.end();
// end() is the last statement after the last await, never in an exit hook, a finally or a catch. It does not exit. A check-bearing
// promise that nobody awaits can still be dropped unseen: await every one of them before end().
// end() overwrites process.exitCode, so a failure before end() must go through check/count(false) or process.exit(1); a bare
// `process.exitCode = 1` or a local failure counter is lost.
export function selftest(name: string) {
  let total = 0, failed = 0, ended = false;
  process.exitCode = 1; // red until end(): also outside the runner
  const late = (what: string) => {
    console.log(`FAIL ${what} after the end of selftest ${name}`);
    process.exitCode = 1;
  };
  const count = (ok: boolean) => {
    total++;
    if (!ok) failed++;
  };
  return {
    check(label: string, ok: boolean, extra = ''): void {
      if (ended) return late(`check "${label}"`);
      count(ok);
      console.log(ok ? `PASS ${label}` : `FAIL ${label}${extra ? ' ' + extra : ''}`);
    },
    // For a file that keeps its own printer.
    count(ok: boolean): void {
      if (ended) return late('count');
      count(ok);
    },
    // zeroReason (ASCII): why there is nothing to check on this platform; without one, 0 checks is a failure.
    end(zeroReason?: string): void {
      if (ended) return late('end()');
      ended = true;
      const ok = failed === 0 && (total > 0 || !!zeroReason);
      console.log(!ok ? `SELFTEST FAILED ${name} ${failed} of ${total} checks`
        : `SELFTEST OK ${name} ${total} checks${total === 0 ? ': ' + zeroReason : ''}`);
      process.exitCode = ok ? 0 : 1;
    },
  };
}
