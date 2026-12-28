// Collects every windows event on window.__ev as {type, data}; the host's test mode drives everything else through evalIn.
window.__ev = [];
const w = eveCyno.windows;
if (w) {
  w.onChanged(data => window.__ev.push({ type: 'changed', data }));
  w.onActiveChanged(data => window.__ev.push({ type: 'activeChanged', data }));
  w.onDisplaysChanged(data => window.__ev.push({ type: 'displaysChanged', data }));
}
document.getElementById('out').textContent = w ? 'windows ready' : 'no windows namespace';
// Overlay events of this plugin (the main page hears them).
window.__ov = [];
if (eveCyno.overlays) {
  eveCyno.overlays.onClosed(data => window.__ov.push({ type: 'closed', data }));
  eveCyno.overlays.onMoved(data => window.__ov.push({ type: 'moved', data }));
}

// Hotkeys: `cycle` focuses the client after the active one (in id order, wrapping); `charN` focuses the Nth client in id order. The press
// is the user gesture that pays for windows.focus. The host's test mode registers the bindings (`__hkRegister`) and counts `focuses`.
window.__hk = { results: null, pressed: [], focuses: 0, err: null };
const hk = eveCyno.hotkeys;
const clients = async () => (await eveCyno.windows.list()).filter(x => x.kind === 'client').sort((a, b) => a.id - b.id);
async function onPressed(id) {
  const list = await clients();
  if (list.length === 0) return;
  let target;
  if (id === 'cycle') {
    const i = list.findIndex(x => x.active);
    target = i < 0 ? list[0] : list[(i + 1) % list.length];
  } else {
    target = list[Number(id.slice(4)) - 1];
  }
  if (!target) return;
  window.__hk.focuses++;
  await eveCyno.windows.focus({ id: target.id });
}
if (hk) {
  hk.onPressed(e => {
    window.__hk.pressed.push(e.id);
    onPressed(e.id).catch(x => { window.__hk.err = 'focus: ' + (x && x.code); });
  });
}
window.__hkRegister = async bindings => (window.__hk.results = await hk.register({ bindings }));

// The demo set-up of the multiclient-demo test mode: one overlay (the overlay page attaches its slot) and one chord per client, plus the
// cycle chord. Keys 1 to 9 and 0 are bound on every layout (F13 to F24 often have no keysym on Linux).
window.demo = async () => {
  let list = await clients();
  for (let i = 0; i < 5 && list.length === 0; i++) { await new Promise(r => setTimeout(r, 1000)); list = await clients(); } // real EVE may still be starting
  if (list.length === 0) throw { code: 'no_clients' };
  window.__demoOverlays = [];
  for (const w of list) window.__demoOverlays.push((await eveCyno.overlays.create({ type: 'thumb', key: w.key })).id);
  const digits = '1234567890';
  const bindings = [{ id: 'cycle', chord: 'Control+Alt+Shift+F9' }, ...list.slice(0, 10).map((w, i) => ({ id: 'char' + (i + 1), chord: 'Control+Alt+Shift+' + digits[i] }))];
  const results = await window.__hkRegister(bindings);
  return { overlays: list.length, hotkeys: results.filter(r => r.ok).length };
};
