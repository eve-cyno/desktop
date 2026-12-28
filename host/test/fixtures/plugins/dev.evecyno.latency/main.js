// Measures gamelog line → plugin delivery time using the fake client's "ts=<epoch_ms>" suffix.
const N = 100;
const samples = [];
eveCyno.logs.onLine(d => {
  const m = / ts=(\d+)\s*$/.exec(d.line);
  if (!m) return;
  samples.push(Date.now() - Number(m[1]));
  if (samples.length === N) {
    const s = [...samples].sort((a, b) => a - b);
    eveCyno.test.report({
      p50: String(s[Math.floor(0.5 * N)]), p95: String(s[Math.floor(0.95 * N)]), max: String(s[N - 1]), n: String(N),
    });
  }
});
eveCyno.logs.subscribe({ kind: 'gamelogs' });
