// Same-origin dedicated worker started by main.js: a worker has its own fetch/WebSocket and, if CSP did not reach it, a way around the page's checks.
const p = new URL(self.location.href).searchParams.get('p');
fetch(`http://127.0.0.1:${p}/`, { mode: 'no-cors' }).catch(() => {});
