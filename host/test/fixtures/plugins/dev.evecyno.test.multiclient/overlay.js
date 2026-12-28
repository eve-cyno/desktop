// The overlay page: reports who it is (`overlays.self()`) so the host's test mode can check it through evalInOverlay, and carries one
// thumbnail slot of the EVE window whose per-plugin key is the overlay's key. Like a real plugin it draws around the slot (a 2 px
// border, an 18 px label strip at the bottom, both painted by overlay.html), focuses the window on a left click, minimizes it on Ctrl+click, moves the overlay on a
// right-button drag, resizes the overlay and its slot by 10 % a wheel notch, and points the slot (`update`) at the window that holds
// its key when that window comes back after a `closed` state or a restarted client lists a new one. A slot that reports `unavailable`
// (its capture stopped) is pointed at its window again 2 s later, which restarts it.
window.__self = null;
window.__th = { slotId: null, windowId: null, downs: 0, moves: 0, ev: [], states: [], closed: false, err: null, rect: null };
const th = window.__th;
const o = eveCyno.overlays;
const slotRect = b => ({ x: 2, y: 2, width: b.width - 4, height: b.height - 4 - 18 });
const note = (what, e) => { th.err = what + ': ' + (e && e.code) + (e && e.message ? ' ' + e.message : ''); };

async function init() {
  const self = await o.self();
  window.__self = self;
  document.getElementById('out').textContent = self ? 'overlay ' + self.id : 'overlay ?';
  const t = eveCyno.thumbnails, w = eveCyno.windows;
  if (!self || !t || !w) return;
  let drag = null, resizing = false;
  // The slot must stay inside the overlay: a shrink moves the slot first, a growth the overlay first. A slot the host refuses (larger
  // than its window: no magnification) puts the overlay back.
  async function resize(f) {
    const s = await o.self();
    if (!s || th.slotId === null) return;
    const b = s.bounds, next = { x: b.x, y: b.y, width: Math.round(b.width * f), height: Math.round(b.height * f) };
    if (next.width < 160 || next.height < 90) return;
    const r = slotRect(next);
    if (f < 1) await t.update({ slotId: th.slotId, rect: r });
    await o.setBounds({ items: [{ id: s.id, bounds: next }] });
    if (f > 1) {
      try { await t.update({ slotId: th.slotId, rect: r }); } catch (x) { await o.setBounds({ items: [{ id: s.id, bounds: b }] }); throw x; }
    }
    th.rect = r;
  }
  // A slot's overlay must lie fully on one display: a drag that would straddle two puts the overlay fully on the display under the
  // pointer instead, so an overlay of any size crosses to another monitor as soon as the pointer does.
  let displays = null;
  w.onDisplaysChanged(() => { displays = null; });
  async function place(want, px, py) {
    if (!displays) displays = await w.displays();
    const holds = (d, r) => r.x >= d.bounds.x && r.y >= d.bounds.y && r.x + r.width <= d.bounds.x + d.bounds.width && r.y + r.height <= d.bounds.y + d.bounds.height;
    let r = want;
    if (!displays.some(d => holds(d, want))) {
      const d = displays.find(d => holds(d, { x: px, y: py, width: 1, height: 1 }));
      if (!d || want.width > d.bounds.width || want.height > d.bounds.height) return;
      r = { x: Math.min(Math.max(want.x, d.bounds.x), d.bounds.x + d.bounds.width - want.width),
        y: Math.min(Math.max(want.y, d.bounds.y), d.bounds.y + d.bounds.height - want.height), width: want.width, height: want.height };
    }
    await o.setBounds({ items: [{ id: self.id, bounds: r }] });
  }
  t.onState(e => {
    th.states.push(e);
    if (e.state === 'closed') th.closed = true;
    if (e.state === 'unavailable') {
      setTimeout(() => {
        if (th.slotId !== e.slotId || th.closed || th.windowId === null) return; // gone, or the window left: onChanged points it again
        // not_found: the host detached the slot (its overlay was relocated) or the window is no longer listed
        t.update({ slotId: e.slotId, windowId: th.windowId }).catch(x => { if (!x || x.code !== 'not_found') note('retry', x); });
      }, 2000);
    }
  });
  t.onPointer(e => {
    if (th.ev.length < 500) th.ev.push(e.type + (e.type === 'down' || e.type === 'up' ? ':' + e.button : '')); // every pointer event the slot reports (the badge probes read it)
    if (e.type === 'wheel') {
      if (resizing || !e.deltaY) return;
      resizing = true;
      resize(e.deltaY < 0 ? 1.1 : 1 / 1.1).catch(x => note('resize', x)).finally(() => { resizing = false; });
      return;
    }
    if (e.type === 'move') {
      th.moves++;
      if (drag && (e.buttons & 2)) {
        place({ x: drag.x + e.screenX - drag.sx, y: drag.y + e.screenY - drag.sy, width: drag.width, height: drag.height }, e.screenX, e.screenY).catch(x => note('setBounds', x));
      }
      return;
    }
    if (e.type === 'up' && e.button === 2) drag = null;
    if (e.type !== 'down') return;
    th.downs++;
    if (e.button === 0) {
      (e.ctrl ? w.minimize({ ids: [th.windowId] }) : w.focus({ id: th.windowId })).catch(x => note(e.ctrl ? 'minimize' : 'focus', x));
    } else if (e.button === 2) {
      o.self().then(s => { if (s) drag = { x: s.bounds.x, y: s.bounds.y, width: s.bounds.width, height: s.bounds.height, sx: e.screenX, sy: e.screenY }; });
    }
  });
  // The slot follows the character, not the window: a restarted client is a new window (new id) with the same key.
  w.onChanged(list => {
    const now = list.find(x => x.key === self.key);
    if (th.slotId === null || !now || (!th.closed && now.id === th.windowId)) return;
    th.closed = false;
    th.windowId = now.id;
    t.update({ slotId: th.slotId, windowId: now.id }).catch(x => { th.closed = true; note('update', x); });
  });
  await w.subscribe();
  const me = (await w.list()).find(x => x.key === self.key);
  if (!me) { th.err = 'no window for the key'; return; }
  th.windowId = me.id;
  th.rect = slotRect(self.bounds);
  th.slotId = (await t.attach({ overlayId: self.id, windowId: me.id, rect: th.rect })).slotId;
}
if (o) init().catch(e => note('init', e));
