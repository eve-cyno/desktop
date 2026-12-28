// Collects every windows event on window.__ev as {type, data}; the host's test mode drives everything else through evalIn.
window.__ev = [];
const w = eveCyno.windows;
if (w) {
  w.onChanged(data => window.__ev.push({ type: 'changed', data }));
  w.onActiveChanged(data => window.__ev.push({ type: 'activeChanged', data }));
  w.onDisplaysChanged(data => window.__ev.push({ type: 'displaysChanged', data }));
}
document.getElementById('out').textContent = w ? 'windows ready' : 'no windows namespace';
