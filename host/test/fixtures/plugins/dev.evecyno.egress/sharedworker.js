// Same-origin SharedWorker started by main.js: it outlives no page here, but it is its own global with its own fetch, so CSP,
// webRequest and the proxy must reach it as they reach the page. The target is a remote address (192.0.2.1, TEST-NET-1).
const q = new URL(self.location.href).searchParams;
fetch(`http://${q.get('h')}:${q.get('p')}/sw`, { mode: 'no-cors' }).catch(() => {});
self.onconnect = e => e.ports[0].postMessage('up');
