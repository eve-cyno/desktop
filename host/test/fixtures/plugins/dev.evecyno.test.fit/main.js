// Test fixture for --test=fit (host/src/testmode-fit.ts), not product UI. It parses the pasted EFT text, evaluates the first fit with
// all skills at V and prints a few numbers. `window.__fitLine()` does the same without the DOM so the test can compare the two.
const out = document.getElementById('out');
const line = async (text) => {
  const parsed = await eveCyno.fit.parse({ text });
  const first = parsed.fits[0];
  if (!first) return 'no fit';
  const ev = await eveCyno.fit.evaluate({ fit: first.fit, skills: { kind: 'allV' } });
  return [`name=${first.name}`, `dps=${ev.stats.dps.total}`, `ehp=${ev.stats.tank.ehp}`, `cpu=${ev.resources.cpu.used}/${ev.resources.cpu.capacity}`,
    `pg=${ev.resources.pg.used}/${ev.resources.pg.capacity}`, `violations=${ev.violations.length}`, `sde=${ev.engine.sdeVersion}`].join(' ');
};
window.__fitLine = line;
window.__fitCode = async (text) => { try { await line(text); return 'ok'; } catch (e) { return String(e && e.code || e); } };
document.getElementById('go').addEventListener('click', () => {
  out.textContent = 'working';
  line(document.getElementById('eft').value).then(s => { out.textContent = s; }, e => { out.textContent = 'error ' + String(e && e.code || e); });
});
