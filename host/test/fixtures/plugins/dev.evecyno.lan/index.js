// The local-network fixture. The test (host/src/testmode-egress-lan.ts) writes the origins of its own listeners into the manifest and calls these
// functions. `boot` differs in every page load, so the test sees a restart.
const lan = window.__lan = { boot: Math.random().toString(36).slice(2), first: '', ended: '' };
// The answer as text: `200 <body>`, or `<status>` of a refused http request, or `failed` when fetch rejects (a refused https request).
// `cache`: the fetch cache mode; a test of the HTTP cache passes 'default'.
lan.get = (url, cache = 'no-store') => fetch(url, { cache }).then(async r => (r.ok ? `${r.status} ${await r.text()}` : String(r.status)), () => 'failed');
lan.denial = origin => eveCyno.host.networkDenial({ origin }).then(r => (r ? r.reason : null), e => `error:${e && e.code}`);
// Starts a response that does not end; `first` holds its first part.
lan.slow = url => { fetch(url, { cache: 'no-store' }).then(async r => {
  const rd = r.body.getReader(), dec = new TextDecoder();
  for (;;) { const c = await rd.read(); if (c.done) break; lan.first += dec.decode(c.value); }
  lan.ended = 'done';
}).catch(() => { lan.ended = 'failed'; }); };
// Two ways out that are not a fetch. `violations` counts what the page policy refused, so the test sees that the policy let an attempt through.
lan.violations = 0;
document.addEventListener('securitypolicyviolation', () => { lan.violations++; });
lan.img = url => new Promise(r => { const i = new Image(); i.onload = () => r('loaded'); i.onerror = () => r('failed'); i.src = url; });
lan.wt = url => { try { return new WebTransport(url).ready.then(() => 'ready', () => 'failed'); } catch (e) { return `threw ${e.name}`; } };
