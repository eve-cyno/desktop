// The optional-permissions fixture. At start the page reads permissions.get; each mouse press in the page asks for the optional
// origin (permissions.request, one call per press); probe() fetches the origin, and the page's CSP report says whether the page may reach it. The results
// stay in window.__opt for the test to read. Nothing is sent anywhere else: the origin has no server.
const ORIGIN = 'https://optional.example.test';
const opt = window.__opt = { boot: Math.random().toString(36).slice(2), get: null, requests: [], violations: [] };
document.addEventListener('securitypolicyviolation', e => { opt.violations.push({ uri: String(e.blockedURI), directive: String(e.effectiveDirective) }); });
eveCyno.permissions.get().then(r => { opt.get = r; }, e => { opt.get = { error: String(e && e.code) }; });
window.addEventListener('mousedown', () => {
  const i = opt.requests.push('pending') - 1;
  eveCyno.permissions.request({ network: [ORIGIN] }).then(r => { opt.requests[i] = r; }, e => { opt.requests[i] = `ERR ${e && e.code}`; });
});
// A fetch the CSP refuses fails at once and the page hears a violation that names the origin; one the CSP lets through fails later (no such server), with none.
opt.probe = () => {
  const n = opt.violations.length;
  const timeout = new Promise(r => setTimeout(() => r('timeout'), 3000));
  return Promise.race([fetch(`${ORIGIN}/probe`).then(() => 'reached', () => 'failed'), timeout])
    .then(r => new Promise(done => setTimeout(() => done({ r, blocked: opt.violations.slice(n).some(v => v.uri.startsWith(ORIGIN)) }), 150)));
};
